import { appendFileSync, existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  MeshWallet,
  mint,
  output,
  resolveNativeScriptHash,
  resolvePaymentKeyHash,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";
import { vestedQuantity } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { Attester, selectAttestation } from "./attest.js";
import { hasBundledBlueprint, TailVestScripts } from "./blueprint.js";
import { sha256Hex } from "./sha256.js";
import {
  chainTime,
  resolveNetwork,
  type TailVestEnv,
  waitForTx,
  waitUntil,
} from "./node.js";
import { deriveGateContext, Vesting } from "./vest.js";

// End-to-end TailVest test against a real local devnet (Yaci DevKit):
// fund wallets, mint a demo token, register the score gate, lock two vesting
// instances, prove claims fail without / below-threshold attestations, then
// partial-claim, cancel the second instance after recovery, and full-claim.
// Gated so it runs ONLY when a devnet is available and the blueprint is built:
//
//   • INDEXER_URL — written to ../.env by `just -f devnet/Justfile dev`, or
//     exported by the devnet component's ephemeral `just test`.
//   • a bundled blueprint — produced by the on-chain `just build`.
//
// Otherwise it skips, so `just test` stays green with no devnet. Validity
// windows are fixed from chain time (never the wall clock) and every claim's
// expected amount is computed with the library's own `vestedQuantity`, so the
// assertions are exact rather than approximate.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("TailVest on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Optional progress log (TAILVEST_E2E_LOG=/path): vitest buffers test output
// until the test ends, so on a slow devnet this is the only way to see which
// step a long run is on.
function step(name: string): void {
  const path = process.env.TAILVEST_E2E_LOG;
  if (path) appendFileSync(path, `${new Date().toISOString()} ${name}\n`);
}

async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    try {
      // A provider call can stall on a loaded devnet; bound each attempt so
      // the poll retries instead of hanging on one hung request.
      last = await Promise.race([
        fn(),
        wait(20_000).then(() => {
          throw new Error("poll attempt timed out");
        }),
      ]);
      if (ok(last)) return last;
    } catch {
      // stalled or not ready yet — retry
    }
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

const TOKEN_NAME = "5441494c"; // "TAIL"
const THRESHOLD = 60;

(canRun ? describe : describe.skip)("TailVest on a Yaci devnet", () => {
  it("gates vesting claims on fresh, passing attestations", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const env: TailVestEnv = {
      network: "devnet",
      networkId: 0,
      koiosUrl: "https://preprod.koios.rest/api/v1",
      provider: { kind: "yaci", url: indexerUrl, adminUrl },
      mnemonics: {},
      threshold: THRESHOLD,
      attestTtlMs: 3_600_000,
    };
    const now = () => chainTime(env, provider);

    // Three fresh throwaway wallets, funded from the devnet faucet (amounts
    // in ADA): a small UTxO usable as collateral + large ones to spend.
    async function fundedWallet(): Promise<MeshWallet> {
      const brewed = MeshWallet.brew();
      const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words },
      });
      await wallet.init();
      const address = await wallet.getChangeAddress();
      // The faucet occasionally answers 500 when topups arrive back-to-back
      // (its own inputs are still settling), and a topup request can also
      // stall waiting for inclusion on a loaded devnet; bound each attempt
      // and retry until the UTxO lands.
      const topup = async (ada: string, expectedUtxos: number) => {
        for (let attempt = 1; attempt <= 15; attempt++) {
          try {
            await Promise.race([
              provider.addressTopup(address, ada),
              wait(60_000).then(() => {
                throw new Error("topup attempt timed out");
              }),
            ]);
            await poll(
              () => provider.fetchAddressUTxOs(address),
              (utxos) => utxos.length >= expectedUtxos,
              10,
              1000,
            );
            return;
          } catch {
            await wait(3000);
          }
        }
        throw new Error(`faucet topup of ${ada} ADA to ${address} kept failing`);
      };
      await topup("10", 1);
      await topup("10000", 2);
      await topup("10000", 3);
      return wallet;
    }

    step("funding wallets");
    const agent = await fundedWallet();
    const beneficiary = await fundedWallet();
    const locker = await fundedWallet();
    const agentAddress = await agent.getChangeAddress();
    const beneficiaryAddress = await beneficiary.getChangeAddress();
    const lockerAddress = await locker.getChangeAddress();
    const lockerKeyHash = resolvePaymentKeyHash(lockerAddress);

    const network = await resolveNetwork(env, provider);
    const scripts = new TailVestScripts();
    const vesting = new Vesting({ provider, network, networkId: 0, scripts });
    const attester = new Attester({ provider, network, agentWallet: agent, scripts });

    const tokenBalance = async (address: string, unit: string): Promise<bigint> => {
      const assets = await provider.fetchAddressAssets(address);
      return BigInt(assets[unit] ?? "0");
    };

    step("wallets funded; minting demo token");
    // 1. Mint the demo token under a native signature script (the locker).
    const demoScript = { type: "sig", keyHash: lockerKeyHash } as const;
    const tokenPolicy = resolveNativeScriptHash(demoScript);
    const tokenUnit = tokenPolicy + TOKEN_NAME;
    const mintBuilder = new TxBuilder({ network, provider });
    const mintTx = await mintBuilder.build(
      [
        mint.native({
          script: demoScript,
          assets: { [TOKEN_NAME]: 10_000n },
          label: "demoMint",
        }),
        output({
          address: lockerAddress,
          value: { lovelace: 2_000_000n, [tokenUnit]: 10_000n },
          label: "demoTokens",
        }),
      ],
      { payer: locker },
    );
    await waitForTx(provider, await signAndSubmit(mintTx), lockerAddress);
    expect(await tokenBalance(lockerAddress, tokenUnit)).toBe(10_000n);

    step("token minted; registering gate");
    // 2. Derive the gate and register its stake credential.
    const gate = deriveGateContext(scripts, {
      agentKeyHash: resolvePaymentKeyHash(agentAddress),
      threshold: THRESHOLD,
      tokenPolicy,
      tokenName: TOKEN_NAME,
      beneficiaryKeyHash: resolvePaymentKeyHash(beneficiaryAddress),
    });
    const registerTx = await vesting.buildRegisterGateTx(locker, gate);
    await waitForTx(provider, await signAndSubmit(registerTx), lockerAddress);

    step("gate registered; locking");
    // 3. Lock two vesting instances: a 3-minute schedule claimed in tranches,
    //    and a short one recovered by cancel.
    const t0 = await now();
    const lock1 = await vesting.buildLockTx(locker, gate, {
      amount: 1000n,
      startTime: t0,
      endTime: t0 + 180_000,
      recoveryTime: t0 + 300_000,
    });
    const lock1Tx = await signAndSubmit(lock1.built);
    await waitForTx(provider, lock1Tx, lockerAddress);
    const vestingUtxo1 = await vesting.findVestingUtxo(lock1Tx);
    expect(vestingUtxo1, "lock 1 should produce a vesting UTxO").toBeDefined();

    const lock2 = await vesting.buildLockTx(locker, gate, {
      amount: 500n,
      startTime: t0,
      endTime: t0 + 30_000,
      recoveryTime: t0 + 75_000,
    });
    const lock2Tx = await signAndSubmit(lock2.built);
    await waitForTx(provider, lock2Tx, lockerAddress);
    const vestingUtxo2 = await vesting.findVestingUtxo(lock2Tx);
    expect(vestingUtxo2, "lock 2 should produce a vesting UTxO").toBeDefined();
    expect(await tokenBalance(lockerAddress, tokenUnit)).toBe(8_500n);

    const claim1 = (attestationUtxo: Parameters<Vesting["buildClaimTx"]>[2]["attestationUtxo"], validFrom: number) =>
      vesting.buildClaimTx(beneficiary, gate, {
        vestingUtxo: vestingUtxo1!,
        datum: lock1.datum,
        attestationUtxo,
        validFrom,
      });

    step("locked; claim without attestation should fail");
    // 4. No attestation: the gate refuses (script evaluation fails the build).
    await expect(claim1(undefined, await now())).rejects.toThrow();

    step("no-attestation claim refused; attesting 45");
    // 5. A below-threshold attestation (45 < 60): still refused.
    const attest = async (score: number) => {
      const issuedAt = await now();
      const built = await attester.buildAttestTx({
        tokenPolicy,
        tokenName: TOKEN_NAME,
        score,
        briefHash: sha256Hex(`tailvest-e2e-brief-${score}`),
        issuedAt,
        expiresAt: issuedAt + 3_600_000,
      });
      const txHash = await signAndSubmit(built);
      await waitForTx(provider, txHash, agentAddress);
      const selected = selectAttestation(
        await attester.listAttestations(),
        tokenPolicy,
        TOKEN_NAME,
        await now(),
      );
      expect(selected?.datum.score).toBe(score);
      return selected!;
    };

    const att45 = await attest(45);
    await expect(claim1(att45.utxo, await now())).rejects.toThrow();

    step("45 refused; attesting 82 and partial-claiming");
    // 6. A passing attestation (82 ≥ 60): partial claim at ~1/3 vested.
    const att82 = await attest(82);
    await waitUntil(env, provider, t0 + 60_000);
    const partialFrom = await now();
    const expectedVested = vestedQuantity(
      1000n,
      lock1.datum.startTime,
      lock1.datum.endTime,
      partialFrom,
    );
    expect(expectedVested).toBeGreaterThan(0n);
    expect(expectedVested).toBeLessThan(1000n);

    const partialTx = await signAndSubmit(await claim1(att82.utxo, partialFrom));
    await waitForTx(provider, partialTx, beneficiaryAddress);
    expect(await tokenBalance(beneficiaryAddress, tokenUnit)).toBe(expectedVested);

    // The remainder stays locked in a continuation with the same datum.
    const continuation = await vesting.findVestingUtxo(partialTx);
    expect(continuation, "partial claim should leave a continuation").toBeDefined();
    const continuationAssets = await provider.fetchAddressAssets(
      continuation!.output.address,
    );
    expect(BigInt(continuationAssets[tokenUnit] ?? "0")).toBeGreaterThanOrEqual(
      1000n - expectedVested,
    );

    step("partial claim done; cancelling instance 2");
    // 7. Cancel instance 2 after its recovery time: the locker recovers 500.
    await waitUntil(env, provider, lock2.datum.recoveryTime + 2_000);
    const cancelTx = await vesting.buildCancelTx(locker, {
      vestingUtxo: vestingUtxo2!,
      datum: lock2.datum,
      validFrom: await now(),
    });
    await waitForTx(provider, await signAndSubmit(cancelTx), lockerAddress);
    expect(await tokenBalance(lockerAddress, tokenUnit)).toBe(9_000n);

    step("cancel done; full claim");
    // 8. Full claim after endTime: the beneficiary takes the whole remainder,
    //    and no continuation is left behind.
    await waitUntil(env, provider, lock1.datum.endTime + 2_000);
    const fullTx = await vesting.buildClaimTx(beneficiary, gate, {
      vestingUtxo: continuation!,
      datum: lock1.datum,
      attestationUtxo: att82.utxo,
      validFrom: await now(),
    });
    const fullTxHash = await signAndSubmit(fullTx);
    await waitForTx(provider, fullTxHash, beneficiaryAddress);
    expect(await tokenBalance(beneficiaryAddress, tokenUnit)).toBe(1000n);
    expect(await vesting.findVestingUtxo(fullTxHash)).toBeUndefined();
    expect(await vesting.findLiveVestingUtxo(lock1.datum)).toBeUndefined();
    step("all assertions passed");
  }, 1_800_000);
});
