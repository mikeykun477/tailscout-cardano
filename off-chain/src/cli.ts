import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import type { BuiltTx } from "@meshsdk/core";
import { resolvePaymentKeyHash } from "@meshsdk/core";
import { vestedQuantity, type VestingDatum } from "@contracts-library/meshjs";

import { Attester, selectAttestation } from "./attest.js";
import {
  getBundledValidators,
  hasBundledBlueprint,
  TailVestScripts,
} from "./blueprint.js";
import { sha256Hex } from "./sha256.js";
import { scanToken } from "./scout/index.js";
import {
  type ChainProvider,
  chainTime,
  createKoiosClient,
  createProvider,
  createWallet,
  loadEnv,
  resolveNetwork,
  type TailVestEnv,
  topupOnDevnet,
  waitForTx,
} from "./node.js";
import { deriveGateContext, type GateContext, Vesting } from "./vest.js";

// Runnable entry point for TailVest commands (`npm start`, the off-chain
// Justfile). It submits real transactions when the blueprint is bundled and
// the required environment is present, and degrades to guidance otherwise.
//
//   npm start                                   # status
//   npx tsx src/cli.ts scout scan [policy nameHex]
//   npx tsx src/cli.ts scout attest <policy> <nameHex> [--score N] [--ttl-ms N]
//   npx tsx src/cli.ts gate register <policy> <nameHex> [threshold]
//   npx tsx src/cli.ts vest lock <policy> <nameHex> <amount> <durationSec> [recoveryDelaySec] [threshold]
//   npx tsx src/cli.ts vest claim [lockTxHash]
//   npx tsx src/cli.ts vest cancel [lockTxHash]
//
// `vest lock` saves the public lock terms to tailvest-state.json; claim and
// cancel read it (the datum itself is re-read from the chain UTxO).

const STATE_FILE = "tailvest-state.json";

type LockState = {
  tokenPolicy: string;
  tokenName: string;
  threshold: number;
  lockTxHash: string;
  datum: {
    beneficiary: { kind: "key" | "script"; hash: string };
    locker: { kind: "key" | "script"; hash: string };
    vesting: { policyId: string; assetName: string; total: string }[];
    startTime: number;
    endTime: number;
    recoveryTime: number;
  };
};

function saveState(state: LockState): void {
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

function loadState(): LockState | null {
  if (!existsSync(STATE_FILE)) return null;
  return JSON.parse(readFileSync(STATE_FILE, "utf-8")) as LockState;
}

function stateDatum(state: LockState): VestingDatum {
  return {
    beneficiary: state.datum.beneficiary,
    locker: state.datum.locker,
    vesting: state.datum.vesting.map((a) => ({ ...a, total: BigInt(a.total) })),
    startTime: state.datum.startTime,
    endTime: state.datum.endTime,
    recoveryTime: state.datum.recoveryTime,
  };
}

function requireEnv(): TailVestEnv {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: " +
        "just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. See .env.example.`,
    );
  }
  return env.env;
}

type Connected = {
  env: TailVestEnv;
  provider: ChainProvider;
  scripts: TailVestScripts;
  vesting: Vesting;
};

async function connect(): Promise<Connected> {
  const env = requireEnv();
  const provider = createProvider(env);
  const network = await resolveNetwork(env, provider);
  const scripts = new TailVestScripts();
  return {
    env,
    provider,
    scripts,
    vesting: new Vesting({ provider, network, networkId: env.networkId, scripts }),
  };
}

/** Derive the gate context; needs the agent and beneficiary key hashes. */
async function gateFor(
  { env, provider, scripts }: Connected,
  tokenPolicy: string,
  tokenName: string,
  threshold: number,
): Promise<GateContext> {
  const agent = await createWallet(env, provider, "agent");
  const beneficiary = await createWallet(env, provider, "beneficiary");
  return deriveGateContext(scripts, {
    agentKeyHash: resolvePaymentKeyHash(await agent.getChangeAddress()),
    threshold,
    tokenPolicy,
    tokenName,
    beneficiaryKeyHash: resolvePaymentKeyHash(await beneficiary.getChangeAddress()),
  });
}

async function submitAndWait(
  provider: ChainProvider,
  built: BuiltTx,
  address?: string,
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

async function printStatus(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log("Build the on-chain component first:  just -f ../on-chain/Justfile build");
    return;
  }
  const validators = getBundledValidators();
  const scripts = new TailVestScripts(validators);
  console.log("Bundled on-chain blueprint (TailVest):");
  console.log(`  attestation_policy (mint):     ${validators.attestationPolicy.length} hex chars`);
  console.log(`  score_gate (withdraw/publish): ${validators.scoreGate.length} hex chars`);
  console.log(`  linear_vesting (spend):        ${validators.linearVesting.length} hex chars`);
  console.log(`  vesting script hash:           ${scripts.vestingScriptHash()}`);
  console.log("");

  const env = loadEnv();
  if (!env.ok) {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }
  console.log(`Network: ${env.env.network} (provider: ${env.env.provider.kind})`);
  console.log(`Koios:   ${env.env.koiosUrl}`);
  for (const role of ["agent", "beneficiary", "locker"] as const) {
    console.log(`  ${role} wallet: ${env.env.mnemonics[role] ? "configured" : "not configured"}`);
  }
  const state = loadState();
  if (state) {
    console.log("");
    console.log(`Lock state (${STATE_FILE}): token ${state.tokenPolicy}/${state.tokenName}`);
    console.log(`  lock tx: ${state.lockTxHash}, threshold ${state.threshold}`);
  }
}

async function scoutScan(policyId?: string, assetName?: string): Promise<void> {
  const env = requireEnv();
  const client = createKoiosClient(env);
  if (policyId && assetName) {
    const scan = await scanToken(client, policyId, assetName);
    console.log(scan.briefMarkdown);
    console.log(`Brief SHA-256: ${scan.briefHash}`);
    return;
  }
  const assets = await client.assetList(5, 0);
  console.log("Scanning the first assets in the Koios registry…\n");
  for (const asset of assets) {
    try {
      const scan = await scanToken(client, asset.policy_id, asset.asset_name);
      console.log(
        `${(asset.asset_name_ascii ?? asset.asset_name).padEnd(24)} ` +
          `score ${String(scan.result.score).padStart(3)}  ${scan.result.verdict}`,
      );
    } catch (err) {
      console.log(
        `${asset.asset_name}: scan failed (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }
}

async function scoutAttest(
  policyId: string,
  assetName: string,
  options: { score?: number; ttlMs?: number },
): Promise<void> {
  const { env, provider, scripts } = await connect();
  const network = await resolveNetwork(env, provider);
  const agentWallet = await createWallet(env, provider, "agent");
  const agentAddress = await agentWallet.getChangeAddress();
  if (await topupOnDevnet(provider, agentAddress, "10000")) {
    console.log(`Funded ${agentAddress.slice(0, 20)}… from the devnet faucet.`);
  }

  // Score from Koios when reachable; --score overrides (and is required on a
  // devnet, where Koios does not know the token). The brief is saved either
  // way: its hash is what the attestation anchors.
  let score = options.score;
  let briefHash: string;
  let briefJson: string;
  let briefMarkdown: string;
  if (score === undefined) {
    const scan = await scanToken(createKoiosClient(env), policyId, assetName);
    score = scan.result.score;
    briefHash = scan.briefHash;
    briefJson = scan.briefJson;
    briefMarkdown = scan.briefMarkdown;
    console.log(`Scout score: ${score} (${scan.result.verdict})`);
  } else {
    briefJson = JSON.stringify({
      methodology: "manual-override",
      token: { policyId, assetName },
      score,
    });
    briefHash = sha256Hex(briefJson);
    briefMarkdown = `# TailScout brief (manual score)\n\nToken ${policyId}/${assetName}: score ${score}/100 (manual override).\n`;
    console.log(`Manual score: ${score}`);
  }

  const issuedAt = await chainTime(env, provider);
  const expiresAt = issuedAt + (options.ttlMs ?? env.attestTtlMs);
  const attester = new Attester({ provider, network, agentWallet, scripts });
  const built = await attester.buildAttestTx({
    tokenPolicy: policyId,
    tokenName: assetName,
    score,
    briefHash,
    issuedAt,
    expiresAt,
  });
  const txHash = await submitAndWait(provider, built, agentAddress);

  mkdirSync("briefs", { recursive: true });
  const stem = `briefs/${policyId.slice(0, 12)}-${assetName}-${issuedAt}`;
  writeFileSync(`${stem}.json`, `${briefJson}\n`);
  writeFileSync(`${stem}.md`, briefMarkdown);

  const { policyId: attestationPolicy } = await attester.policy();
  console.log("Attestation minted.");
  console.log(`  tx: ${txHash}`);
  console.log(`  attestation policy: ${attestationPolicy}`);
  console.log(`  score: ${score}, brief SHA-256: ${briefHash}`);
  console.log(`  expires: ${new Date(expiresAt).toISOString()}`);
  console.log(`  brief saved: ${stem}.json / .md`);
}

async function gateRegister(
  policyId: string,
  assetName: string,
  threshold: number,
): Promise<void> {
  const connected = await connect();
  const gate = await gateFor(connected, policyId, assetName, threshold);
  const payer = await createWallet(connected.env, connected.provider, "locker");
  const payerAddress = await payer.getChangeAddress();
  if (await topupOnDevnet(connected.provider, payerAddress, "10000")) {
    console.log(`Funded ${payerAddress.slice(0, 20)}… from the devnet faucet.`);
  }
  const built = await connected.vesting.buildRegisterGateTx(payer, gate);
  const txHash = await submitAndWait(connected.provider, built, payerAddress);
  console.log("Score gate stake credential registered.");
  console.log(`  tx: ${txHash}`);
  console.log(`  gate hash: ${gate.gate.hash}`);
  console.log(`  reward address: ${connected.vesting.gateRewardAddress(gate)}`);
}

async function vestLock(
  policyId: string,
  assetName: string,
  amount: bigint,
  durationSec: number,
  recoveryDelaySec: number,
  threshold: number,
): Promise<void> {
  const connected = await connect();
  const { env, provider, vesting } = connected;
  const gate = await gateFor(connected, policyId, assetName, threshold);
  const locker = await createWallet(env, provider, "locker");
  const lockerAddress = await locker.getChangeAddress();
  if (await topupOnDevnet(provider, lockerAddress, "10000")) {
    console.log(`Funded ${lockerAddress.slice(0, 20)}… from the devnet faucet.`);
  }

  const startTime = await chainTime(env, provider);
  const endTime = startTime + durationSec * 1000;
  const recoveryTime = endTime + recoveryDelaySec * 1000;
  const { built, datum } = await vesting.buildLockTx(locker, gate, {
    amount,
    startTime,
    endTime,
    recoveryTime,
  });
  const txHash = await submitAndWait(provider, built, lockerAddress);

  saveState({
    tokenPolicy: policyId.toLowerCase(),
    tokenName: assetName.toLowerCase(),
    threshold,
    lockTxHash: txHash,
    datum: {
      beneficiary: datum.beneficiary,
      locker: datum.locker,
      vesting: datum.vesting.map((a) => ({ ...a, total: a.total.toString() })),
      startTime: datum.startTime,
      endTime: datum.endTime,
      recoveryTime: datum.recoveryTime,
    },
  });

  console.log(`Locked ${amount} of ${policyId}/${assetName} under score-gated vesting.`);
  console.log(`  tx: ${txHash}`);
  console.log(`  vesting address: ${vesting.vestingAddress()}`);
  console.log(`  gate hash (beneficiary): ${gate.gate.hash}, threshold ${threshold}`);
  console.log(`  schedule: ${new Date(startTime).toISOString()} → ${new Date(endTime).toISOString()}`);
  console.log(`  recovery after: ${new Date(recoveryTime).toISOString()}`);
  console.log(`  state saved to ${STATE_FILE}`);
  console.log("Register the gate once (if not done), attest, then claim:");
  console.log(`  npx tsx src/cli.ts gate register ${policyId} ${assetName} ${threshold}`);
  console.log(`  npx tsx src/cli.ts scout attest ${policyId} ${assetName}`);
  console.log("  npx tsx src/cli.ts vest claim");
}

async function vestClaim(lockTxHashArg?: string): Promise<void> {
  const connected = await connect();
  const { env, provider, vesting, scripts } = connected;
  const state = loadState();
  const lockTxHash = lockTxHashArg ?? state?.lockTxHash;
  if (!lockTxHash || !state) {
    throw new Error(
      `No lock state (${STATE_FILE} missing). Run \`vest lock\` first, or pass a lock tx hash with state present.`,
    );
  }
  const gate = await gateFor(connected, state.tokenPolicy, state.tokenName, state.threshold);
  const datum = stateDatum(state);
  const vestingUtxo =
    (await vesting.findLiveVestingUtxo(datum)) ??
    (await vesting.findVestingUtxo(lockTxHash));
  if (!vestingUtxo) {
    throw new Error("No live vesting UTxO found for the locked datum (fully claimed or cancelled?).");
  }

  const network = await resolveNetwork(env, provider);
  const agentWallet = await createWallet(env, provider, "agent");
  const attester = new Attester({ provider, network, agentWallet, scripts });
  const now = await chainTime(env, provider);
  const attestation = selectAttestation(
    await attester.listAttestations(),
    state.tokenPolicy,
    state.tokenName,
    now,
  );
  if (!attestation) {
    throw new Error(
      "No fresh attestation for this token. Run `scout attest` first — the gate " +
        "rejects claims without one.",
    );
  }
  console.log(
    `Attestation: score ${attestation.datum.score} (threshold ${state.threshold}), ` +
      `expires ${new Date(attestation.datum.expiresAt).toISOString()}`,
  );

  const beneficiary = await createWallet(env, provider, "beneficiary");
  const beneficiaryAddress = await beneficiary.getChangeAddress();
  if (await topupOnDevnet(provider, beneficiaryAddress, "10000")) {
    console.log(`Funded ${beneficiaryAddress.slice(0, 20)}… from the devnet faucet.`);
  }

  let built: BuiltTx;
  try {
    built = await vesting.buildClaimTx(beneficiary, gate, {
      vestingUtxo,
      datum,
      attestationUtxo: attestation.utxo,
      validFrom: now,
    });
  } catch (err) {
    throw new Error(
      `Claim rejected during script evaluation — the score gate did not approve ` +
        `(score ${attestation.datum.score} vs threshold ${state.threshold}, or the ` +
        `attestation is stale). Builder said: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const txHash = await submitAndWait(provider, built, beneficiaryAddress);
  const asset = datum.vesting[0]!;
  const vested = vestedQuantity(asset.total, datum.startTime, datum.endTime, now);
  const continuation = await vesting.findVestingUtxo(txHash);
  console.log("Claim succeeded.");
  console.log(`  tx: ${txHash}`);
  console.log(`  vested so far: ${vested} of ${asset.total}`);
  console.log(
    continuation
      ? `  continuation locked: ${continuation.input.txHash}#${continuation.input.outputIndex}`
      : "  fully vested — no continuation (vesting complete)",
  );
}

async function vestCancel(lockTxHashArg?: string): Promise<void> {
  const connected = await connect();
  const { env, provider, vesting } = connected;
  const state = loadState();
  const lockTxHash = lockTxHashArg ?? state?.lockTxHash;
  if (!lockTxHash || !state) {
    throw new Error(`No lock state (${STATE_FILE} missing). Run \`vest lock\` first.`);
  }
  const datum = stateDatum(state);
  const vestingUtxo =
    (await vesting.findLiveVestingUtxo(datum)) ??
    (await vesting.findVestingUtxo(lockTxHash));
  if (!vestingUtxo) throw new Error("No live vesting UTxO found for the locked datum.");

  const now = await chainTime(env, provider);
  if (now <= datum.recoveryTime) {
    throw new Error(
      `Cannot cancel yet: recovery time is ${new Date(datum.recoveryTime).toISOString()} ` +
        `(chain time ${new Date(now).toISOString()}).`,
    );
  }
  const locker = await createWallet(env, provider, "locker");
  const lockerAddress = await locker.getChangeAddress();
  const built = await vesting.buildCancelTx(locker, {
    vestingUtxo,
    datum,
    validFrom: now,
  });
  const txHash = await submitAndWait(provider, built, lockerAddress);
  console.log("Vesting cancelled; the remainder returned to the locker.");
  console.log(`  tx: ${txHash}`);
}

function parseScoreOptions(args: string[]): { score?: number; ttlMs?: number } {
  const options: { score?: number; ttlMs?: number } = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--score") options.score = Number(args[++i]);
    else if (args[i] === "--ttl-ms") options.ttlMs = Number(args[++i]);
    else throw new Error(`Unknown option "${args[i]}" (use --score N / --ttl-ms N)`);
  }
  if (options.score !== undefined && (!Number.isInteger(options.score) || options.score < 0 || options.score > 100)) {
    throw new Error("--score must be an integer in 0..100");
  }
  return options;
}

async function main(): Promise<void> {
  const [command, sub, ...args] = process.argv.slice(2);

  if (command === undefined || command === "status") return printStatus();

  if (command === "scout" && sub === "scan") {
    return scoutScan(args[0], args[1]);
  }
  if (command === "scout" && sub === "attest") {
    if (args.length < 2) throw new Error("usage: scout attest <policy> <nameHex> [--score N] [--ttl-ms N]");
    return scoutAttest(args[0]!, args[1]!, parseScoreOptions(args.slice(2)));
  }
  if (command === "gate" && sub === "register") {
    if (args.length < 2) throw new Error("usage: gate register <policy> <nameHex> [threshold]");
    const env = requireEnv();
    return gateRegister(args[0]!, args[1]!, args[2] ? Number(args[2]) : env.threshold);
  }
  if (command === "vest" && sub === "lock") {
    if (args.length < 4) {
      throw new Error("usage: vest lock <policy> <nameHex> <amount> <durationSec> [recoveryDelaySec] [threshold]");
    }
    const env = requireEnv();
    const durationSec = Number(args[3]);
    return vestLock(
      args[0]!,
      args[1]!,
      BigInt(args[2]!),
      durationSec,
      args[4] ? Number(args[4]) : durationSec,
      args[5] ? Number(args[5]) : env.threshold,
    );
  }
  if (command === "vest" && sub === "claim") return vestClaim(args[0]);
  if (command === "vest" && sub === "cancel") return vestCancel(args[0]);

  throw new Error(
    `Unknown command "${[command, sub].filter(Boolean).join(" ")}". ` +
      "Use: status | scout scan | scout attest | gate register | vest lock | vest claim | vest cancel",
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
