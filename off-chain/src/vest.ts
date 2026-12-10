import {
  cancelParts,
  claimParts,
  lockParts,
  sortVestingBundle,
  type VestingDatum,
  vestingScriptAddress,
} from "@contracts-library/meshjs";
import {
  type BuiltTx,
  certificate,
  guard,
  mConStr0,
  type NetworkInput,
  referenceInput,
  resolvePaymentKeyHash,
  serializeRewardAddress,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";

import type { TailVestProvider } from "./attest.js";
import {
  LANGUAGE_VERSION,
  type ScoreGateScripts,
  TailVestScripts,
} from "./blueprint.js";
import { decodeVestingDatum } from "./datum.js";

// Vesting transactions: ContractsLibrary linear vesting whose beneficiary is
// the score-gate script credential. Locking is a plain output; claiming runs
// the gate as a withdraw-0 (via the library's ScriptAuthorizer) with the
// beneficiary key co-signing and a fresh attestation attached as a reference
// input; cancelling is the locker's recovery after `recoveryTime`. The gate's
// stake credential must be registered once before any claim (withdrawals need
// a registered reward account) — `buildRegisterGateTx` does that.

/** Everything that identifies one score-gated vesting instance's gate. */
export type GateContext = {
  attestationPolicy: string;
  threshold: number;
  tokenPolicy: string;
  tokenName: string;
  beneficiaryKeyHash: string;
  vestingScriptHash: string;
  /** Parameterised gate script + its hash (the beneficiary credential). */
  gate: ScoreGateScripts;
};

export type GateParams = {
  agentKeyHash: string;
  threshold: number;
  tokenPolicy: string;
  tokenName: string;
  beneficiaryKeyHash: string;
};

/** Derive the gate context for a token/beneficiary pair from the blueprint. */
export function deriveGateContext(
  scripts: TailVestScripts,
  params: GateParams,
): GateContext {
  const { policyId } = scripts.attestationPolicyFor(params.agentKeyHash);
  const vestingScriptHash = scripts.vestingScriptHash();
  const gate = scripts.scoreGateFor({
    attestationPolicy: policyId,
    threshold: params.threshold,
    tokenPolicy: params.tokenPolicy,
    tokenName: params.tokenName,
    beneficiaryKeyHash: params.beneficiaryKeyHash,
    vestingScriptHash,
  });
  return {
    attestationPolicy: policyId,
    threshold: params.threshold,
    tokenPolicy: params.tokenPolicy.toLowerCase(),
    tokenName: params.tokenName.toLowerCase(),
    beneficiaryKeyHash: params.beneficiaryKeyHash.toLowerCase(),
    vestingScriptHash,
    gate,
  };
}

export type VestInput = {
  provider: TailVestProvider;
  network: NetworkInput;
  /** 0 for test networks (preprod/devnet), 1 for mainnet. */
  networkId: number;
  scripts?: TailVestScripts;
};

export class Vesting {
  private readonly provider: TailVestProvider;
  private readonly networkId: number;
  private readonly builder: TxBuilder;
  readonly scripts: TailVestScripts;

  constructor(input: VestInput) {
    this.provider = input.provider;
    this.networkId = input.networkId;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.scripts = input.scripts ?? new TailVestScripts();
  }

  /** The vesting script address locks and continuations sit at. */
  vestingAddress(): string {
    return vestingScriptAddress(this.networkId);
  }

  /** The gate's reward (stake) address, for display and registration checks. */
  gateRewardAddress(gate: GateContext): string {
    return String(
      serializeRewardAddress(gate.gate.hash, true, this.networkId as 0 | 1),
    );
  }

  /**
   * Register the gate's stake credential (Conway registration certificate
   * with deposit, witnessed by the gate's `publish` handler). Required once
   * per gate before claims can withdraw. Any funded wallet may pay.
   */
  async buildRegisterGateTx(payer: TxWallet, gate: GateContext): Promise<BuiltTx> {
    return this.builder.build(
      [
        certificate.stakeRegistration({
          stake: { type: "SCRIPT", value: gate.gate.hash },
          witness: {
            plutus: { code: gate.gate.script, version: LANGUAGE_VERSION },
            redeemer: { data: mConStr0([]) },
          },
          label: "gateRegistration",
        }),
      ],
      { payer },
    );
  }

  /**
   * Lock `amount` of the gate's token under linear vesting with the gate as
   * beneficiary and the payer (the locker) as recovery credential. Returns
   * the built transaction and the datum it locks with.
   */
  async buildLockTx(
    lockerWallet: TxWallet,
    gate: GateContext,
    terms: { amount: bigint; startTime: number; endTime: number; recoveryTime: number },
  ): Promise<{ built: BuiltTx; datum: VestingDatum }> {
    const lockerKeyHash = resolvePaymentKeyHash(
      await lockerWallet.getChangeAddress(),
    );
    const datum: VestingDatum = {
      beneficiary: { kind: "script", hash: gate.gate.hash },
      locker: { kind: "key", hash: lockerKeyHash },
      vesting: sortVestingBundle([
        { policyId: gate.tokenPolicy, assetName: gate.tokenName, total: terms.amount },
      ]),
      startTime: terms.startTime,
      endTime: terms.endTime,
      recoveryTime: terms.recoveryTime,
    };
    const built = await this.builder.build(
      // 3 ADA floor: the inline vesting datum + token bundle needs ~1.7 ADA
      // of min-coin, above the library's 1.5 ADA default.
      lockParts({ datum, networkId: this.networkId, minUtxoLovelace: 3_000_000n }),
      { payer: lockerWallet },
    );
    return { built, datum };
  }

  /**
   * Claim the vested portion of a vesting UTxO. The beneficiary wallet pays
   * and signs (the gate requires its key among the signatories); the gate
   * runs as a withdraw-0 and reads `attestationUtxo` as a reference input.
   * Building fails during script evaluation when the attestation is missing,
   * stale, or below the gate's threshold — that failure is the gate working.
   */
  async buildClaimTx(
    beneficiaryWallet: TxWallet,
    gate: GateContext,
    args: {
      vestingUtxo: UTxO;
      datum: VestingDatum;
      attestationUtxo?: UTxO;
      /** POSIX ms the transaction is valid from (the on-chain "now"). */
      validFrom: number;
    },
  ): Promise<BuiltTx> {
    const beneficiaryKeyHash = resolvePaymentKeyHash(
      await beneficiaryWallet.getChangeAddress(),
    );
    if (beneficiaryKeyHash !== gate.beneficiaryKeyHash) {
      throw new Error(
        `beneficiary wallet key ${beneficiaryKeyHash} does not match the gate's ` +
          `beneficiary ${gate.beneficiaryKeyHash}`,
      );
    }
    return this.builder.build(
      [
        ...claimParts({
          vestingUtxo: args.vestingUtxo,
          datum: args.datum,
          validFrom: args.validFrom,
          authorizer: {
            scriptCbor: gate.gate.script,
            redeemer: mConStr0([]),
            version: LANGUAGE_VERSION,
          },
          // Same min-coin floor as the lock, for the continuation output.
          minUtxoLovelace: 3_000_000n,
        }),
        guard.pubKey({ keyHash: beneficiaryKeyHash }),
        ...(args.attestationUtxo
          ? [referenceInput({ utxo: args.attestationUtxo, label: "attestation" })]
          : []),
      ],
      { payer: beneficiaryWallet },
    );
  }

  /**
   * Cancel a vesting instance after its `recoveryTime`: the locker recovers
   * whatever remains. `validFrom` must be strictly after `recoveryTime` (the
   * validator requires the validity range to lie entirely after it).
   */
  async buildCancelTx(
    lockerWallet: TxWallet,
    args: { vestingUtxo: UTxO; datum: VestingDatum; validFrom: number },
  ): Promise<BuiltTx> {
    return this.builder.build(
      cancelParts({
        vestingUtxo: args.vestingUtxo,
        datum: args.datum,
        validFrom: args.validFrom,
      }),
      { payer: lockerWallet },
    );
  }

  /**
   * The vesting UTxO produced by a lock (or claim-continuation) transaction:
   * the output at the vesting address carrying an inline datum.
   */
  async findVestingUtxo(txHash: string): Promise<UTxO | undefined> {
    const address = this.vestingAddress();
    const utxos = await this.provider.fetchUTxOs(txHash);
    return utxos.find(
      (u) => u.output.address === address && u.output.plutusData !== undefined,
    );
  }

  /**
   * The live vesting UTxO for a datum: an unspent output at the vesting
   * address whose decoded datum equals `datum`. Follows continuations across
   * partial claims.
   */
  async findLiveVestingUtxo(datum: VestingDatum): Promise<UTxO | undefined> {
    const utxos = await this.provider.fetchAddressUTxOs(this.vestingAddress());
    return utxos.find((u) => {
      if (u.output.plutusData === undefined) return false;
      try {
        return vestingDatumsEqual(decodeVestingDatum(u.output.plutusData), datum);
      } catch {
        return false;
      }
    });
  }
}

/** Structural equality of two vesting datums (the continuation identity). */
export function vestingDatumsEqual(a: VestingDatum, b: VestingDatum): boolean {
  return (
    a.beneficiary.kind === b.beneficiary.kind &&
    a.beneficiary.hash === b.beneficiary.hash &&
    a.locker.kind === b.locker.kind &&
    a.locker.hash === b.locker.hash &&
    a.startTime === b.startTime &&
    a.endTime === b.endTime &&
    a.recoveryTime === b.recoveryTime &&
    a.vesting.length === b.vesting.length &&
    a.vesting.every(
      (asset, i) =>
        asset.policyId === b.vesting[i]!.policyId &&
        asset.assetName === b.vesting[i]!.assetName &&
        asset.total === b.vesting[i]!.total,
    )
  );
}
