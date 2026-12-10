import {
  type BuiltTx,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  mConStr1,
  mint,
  guard,
  type NetworkInput,
  output,
  resolvePaymentKeyHash,
  spend,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";

import {
  type AttestationPolicyScripts,
  LANGUAGE_VERSION,
  TailVestScripts,
} from "./blueprint.js";
import {
  type AttestationDatum,
  attestationDatumToData,
  attestationNameHex,
  attestationUnit,
  decodeAttestationDatum,
} from "./datum.js";

// Attestation transactions: mint (and burn) TailScout score attestations
// under the agent-parameterised minting policy. The policy enforces on-chain
// what this module builds: exactly one token, named after the scored token,
// landing at the agent's address with a well-formed inline datum, signed by
// the agent key.

/** Where transactions read chain state and are submitted. */
export type TailVestProvider = IFetcher & ISubmitter;

/** Lovelace carried by an attestation UTxO (comfortably above min-ada). */
export const ATTESTATION_LOVELACE = 2_000_000n;

export type AttestInput = {
  provider: TailVestProvider;
  network: NetworkInput;
  /** The scoring agent's wallet: pays, signs, and holds attestations. */
  agentWallet: TxWallet;
  scripts?: TailVestScripts;
};

export type AttestParams = {
  tokenPolicy: string;
  tokenName: string;
  score: number;
  /** SHA-256 of the evidence brief (64 hex chars). */
  briefHash: string;
  /** POSIX ms the attestation is issued at (usually the chain time). */
  issuedAt: number;
  /** POSIX ms it stops unlocking claims. */
  expiresAt: number;
};

/** An attestation UTxO on chain, with its decoded datum. */
export type AttestationUtxo = {
  utxo: UTxO;
  datum: AttestationDatum;
};

export class Attester {
  private readonly provider: TailVestProvider;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly scripts: TailVestScripts;

  constructor(input: AttestInput) {
    this.provider = input.provider;
    this.wallet = input.agentWallet;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.scripts = input.scripts ?? new TailVestScripts();
  }

  /** The agent's payment key hash — the policy parameter. */
  async agentKeyHash(): Promise<string> {
    return resolvePaymentKeyHash(await this.wallet.getChangeAddress());
  }

  /** The parameterised policy for this agent. */
  async policy(): Promise<AttestationPolicyScripts> {
    return this.scripts.attestationPolicyFor(await this.agentKeyHash());
  }

  /**
   * Build the transaction that mints one attestation. Returns the built,
   * UNSIGNED transaction: `await built.sign()` then `await built.submit()`.
   */
  async buildAttestTx(params: AttestParams): Promise<BuiltTx> {
    const agentAddress = await this.wallet.getChangeAddress();
    const agentKeyHash = resolvePaymentKeyHash(agentAddress);
    const { script, policyId } = this.scripts.attestationPolicyFor(agentKeyHash);
    const nameHex = attestationNameHex(params.tokenPolicy, params.tokenName);
    const unit = policyId + nameHex;
    const datum: AttestationDatum = {
      tokenPolicy: params.tokenPolicy.toLowerCase(),
      tokenName: params.tokenName.toLowerCase(),
      score: params.score,
      briefHash: params.briefHash.toLowerCase(),
      issuedAt: params.issuedAt,
      expiresAt: params.expiresAt,
    };

    return this.builder.build(
      [
        mint.plutus({
          script: { code: script, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([]) }, // Action::Mint
          assets: { [nameHex]: 1n },
          label: "attestationMint",
        }),
        output({
          address: agentAddress,
          value: { lovelace: ATTESTATION_LOVELACE, [unit]: 1n },
          datum: { type: "inline", data: attestationDatumToData(datum) },
          label: "attestation",
        }),
        guard.pubKey({ keyHash: agentKeyHash }),
        // Short validity window: it only has to cover inclusion. A long
        // window exceeds a devnet node's forecast horizon (300 slots on
        // Yaci) and the node refuses the tx with TimeTranslationPastHorizon;
        // the attestation's own lifetime is the datum's expiresAt, not this.
        validity({ from: params.issuedAt, until: params.issuedAt + 180_000 }),
      ],
      {
        payer: this.wallet,
        // Never spend an existing attestation UTxO as funding: the policy
        // looks for an output holding exactly one attestation token with a
        // well-formed datum, and a recycled attestation in change could be
        // mistaken for it.
        canSelect: (utxo) => utxo.value[unit] === undefined,
      },
    );
  }

  /**
   * Build the transaction that burns (revokes) an attestation: spend its UTxO
   * and burn the token. The agent's revocation path for a wrong score.
   */
  async buildBurnTx(attestation: AttestationUtxo): Promise<BuiltTx> {
    const agentKeyHash = await this.agentKeyHash();
    const { script, policyId } = this.scripts.attestationPolicyFor(agentKeyHash);
    const nameHex = attestationNameHex(
      attestation.datum.tokenPolicy,
      attestation.datum.tokenName,
    );
    void policyId;
    return this.builder.build(
      [
        spend.pubKey({ utxo: attestation.utxo, label: "attestation" }),
        mint.plutus({
          script: { code: script, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) }, // Action::Burn
          assets: { [nameHex]: -1n },
          label: "attestationBurn",
        }),
        guard.pubKey({ keyHash: agentKeyHash }),
      ],
      { payer: this.wallet },
    );
  }

  /** Every attestation UTxO the agent currently holds, datums decoded. */
  async listAttestations(): Promise<AttestationUtxo[]> {
    const { policyId } = await this.policy();
    const address = await this.wallet.getChangeAddress();
    return listAttestations(this.provider, address, policyId);
  }
}

/**
 * Every UTxO at `agentAddress` holding an attestation token under
 * `attestationPolicy` with a decodable attestation datum.
 */
export async function listAttestations(
  fetcher: IFetcher,
  agentAddress: string,
  attestationPolicy: string,
): Promise<AttestationUtxo[]> {
  const utxos = await fetcher.fetchAddressUTxOs(agentAddress);
  const found: AttestationUtxo[] = [];
  for (const utxo of utxos) {
    const holds = utxo.output.amount.some(
      (asset) =>
        asset.unit.startsWith(attestationPolicy) && asset.quantity === "1",
    );
    if (!holds || utxo.output.plutusData === undefined) continue;
    try {
      found.push({ utxo, datum: decodeAttestationDatum(utxo.output.plutusData) });
    } catch {
      // A token under the policy without a well-formed datum is not an
      // attestation the gate would accept; skip it.
    }
  }
  return found;
}

/**
 * The attestation a claim should reference for a token at `nowMs`: the
 * freshest (latest `issuedAt`) well-formed, unexpired attestation bound to
 * that token — the same freshness rules the score gate checks on-chain. The
 * score itself is the gate's call; this only picks the current attestation.
 */
export function selectAttestation(
  attestations: AttestationUtxo[],
  tokenPolicy: string,
  tokenName: string,
  nowMs: number,
): AttestationUtxo | undefined {
  const name = attestationNameHex(tokenPolicy, tokenName);
  return attestations
    .filter(
      ({ utxo, datum }) =>
        datum.tokenPolicy === tokenPolicy.toLowerCase() &&
        datum.tokenName === tokenName.toLowerCase() &&
        datum.issuedAt <= nowMs &&
        datum.expiresAt > nowMs &&
        utxo.output.amount.some((asset) => asset.unit.endsWith(name)),
    )
    .sort((a, b) => b.datum.issuedAt - a.datum.issuedAt)[0];
}

export { attestationUnit };
