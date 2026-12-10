import {
  type Data,
  deserializeDatum,
  mConStr0,
  serializeData,
} from "@meshsdk/core";

// deserializeDatum returns PlutusData (constructor/bytes/int/list shapes);
// the decode helpers below read it structurally.
type PlutusConstr = { constructor: bigint | number; fields: unknown[] };
type PlutusBytes = { bytes: string };
type PlutusInt = { int: bigint };
type PlutusList = { list: unknown[] };
import type { Credential, VestingDatum } from "@contracts-library/meshjs";

import { bytesToHex, hexToBytes, sha256Bytes } from "./sha256.js";

// Datum encodings shared by the off-chain builders. The attestation datum
// mirrors `AttestationDatum` in the Aiken `tailvest_types` module field for
// field; the vesting datum is encoded by @contracts-library/meshjs and only
// decoded here (a claim or cancel reads the terms back off the chain).

/**
 * A TailScout risk attestation for one native token, anchored on-chain as the
 * inline datum of the UTxO holding the attestation token. Times are POSIX
 * milliseconds.
 */
export type AttestationDatum = {
  /** Policy id of the scored token (hex). */
  tokenPolicy: string;
  /** Asset name of the scored token (hex). */
  tokenName: string;
  /** TailScout composite score, 0–100. */
  score: number;
  /** SHA-256 of the published evidence brief (64 hex chars). */
  briefHash: string;
  /** When the attestation was issued (POSIX ms). */
  issuedAt: number;
  /** When it stops unlocking claims (POSIX ms); must be after `issuedAt`. */
  expiresAt: number;
};

/**
 * The attestation token name for a scored token: SHA-256(policy_id ++
 * asset_name) truncated by the on-chain `attestation_name` in
 * `tailvest_types.ak`, hex. That function is
 * `bytearray.slice(sha2_256(...), 0, 28)`, and Aiken's `slice` end index is
 * INCLUSIVE (`slice_bytearray(start, end - start + 1, ...)`), so the name
 * is the first **29** bytes of the digest, not 28 as the on-chain comment
 * states. The off-chain side must mirror the compiled script exactly —
 * a 28-byte name is rejected by the minting policy. Binding the name to
 * the token identity means an attestation for one token can never be
 * presented as one for another.
 */
export function attestationNameHex(tokenPolicy: string, tokenName: string): string {
  const digest = sha256Bytes(
    new Uint8Array([...hexToBytes(tokenPolicy), ...hexToBytes(tokenName)]),
  );
  return bytesToHex(digest.slice(0, 29));
}

/** The attestation asset unit (policy id + token name) for a scored token. */
export function attestationUnit(
  attestationPolicy: string,
  tokenPolicy: string,
  tokenName: string,
): string {
  return attestationPolicy + attestationNameHex(tokenPolicy, tokenName);
}

/** Encode an attestation datum as Plutus data: `Constr 0 [fields…]`. */
export function attestationDatumToData(datum: AttestationDatum): Data {
  assertAttestationDatum(datum);
  return mConStr0([
    datum.tokenPolicy.toLowerCase(),
    datum.tokenName.toLowerCase(),
    datum.score,
    datum.briefHash.toLowerCase(),
    datum.issuedAt,
    datum.expiresAt,
  ]);
}

/** The CBOR hex of an attestation datum (its inline-datum bytes). */
export function attestationDatumCbor(datum: AttestationDatum): string {
  return serializeData(attestationDatumToData(datum));
}

/**
 * The well-formedness rules the minting policy and the score gate both check
 * (`datum_well_formed` in `tailvest_types.ak`). Enforced off-chain too, so a
 * malformed attestation is refused before a transaction is built.
 */
export function assertAttestationDatum(datum: AttestationDatum): void {
  if (!Number.isInteger(datum.score) || datum.score < 0 || datum.score > 100) {
    throw new Error(`attestation score must be an integer in 0..100, got ${datum.score}`);
  }
  if (!/^[0-9a-fA-F]{64}$/.test(datum.briefHash)) {
    throw new Error("briefHash must be a SHA-256 digest (64 hex chars)");
  }
  if (!(datum.expiresAt > datum.issuedAt)) {
    throw new Error("attestation expiresAt must be after issuedAt");
  }
}

/** Decode an attestation datum from its inline-datum CBOR. */
export function decodeAttestationDatum(cborHex: string): AttestationDatum {
  const fields = constrFields(deserializeDatum(cborHex), 0, 6, "AttestationDatum");
  const datum: AttestationDatum = {
    tokenPolicy: asBytes(fields[0], "tokenPolicy"),
    tokenName: asBytes(fields[1], "tokenName"),
    score: Number(asInt(fields[2], "score")),
    briefHash: asBytes(fields[3], "briefHash"),
    issuedAt: Number(asInt(fields[4], "issuedAt")),
    expiresAt: Number(asInt(fields[5], "expiresAt")),
  };
  assertAttestationDatum(datum);
  return datum;
}

/**
 * Decode a ContractsLibrary `VestingDatum` from its inline-datum CBOR — the
 * inverse of `vestingDatumToData` from @contracts-library/meshjs. Claims and
 * cancels read the locked terms this way instead of trusting local state.
 */
export function decodeVestingDatum(cborHex: string): VestingDatum {
  const fields = constrFields(deserializeDatum(cborHex), 0, 6, "VestingDatum");
  const vestingList = fields[2] as PlutusList;
  if (!Array.isArray(vestingList?.list)) {
    throw new Error("VestingDatum.vesting is not a list");
  }
  return {
    beneficiary: decodeCredential(fields[0], "beneficiary"),
    locker: decodeCredential(fields[1], "locker"),
    vesting: vestingList.list.map((entry, i) => {
      const asset = constrFields(entry, 0, 3, `vesting[${i}]`);
      return {
        policyId: asBytes(asset[0], `vesting[${i}].policy`),
        assetName: asBytes(asset[1], `vesting[${i}].name`),
        total: asInt(asset[2], `vesting[${i}].total`),
      };
    }),
    startTime: Number(asInt(fields[3], "startTime")),
    endTime: Number(asInt(fields[4], "endTime")),
    recoveryTime: Number(asInt(fields[5], "recoveryTime")),
  };
}

function decodeCredential(value: unknown, name: string): Credential {
  const cred = value as PlutusConstr;
  const index = Number(cred?.constructor);
  if (index !== 0 && index !== 1) {
    throw new Error(`${name} is not a Credential (constructor ${String(cred?.constructor)})`);
  }
  const hash = asBytes(cred.fields?.[0], `${name}.hash`);
  return index === 0 ? { kind: "key", hash } : { kind: "script", hash };
}

function constrFields(
  value: unknown,
  index: number,
  count: number,
  name: string,
): unknown[] {
  const constr = value as PlutusConstr;
  if (Number(constr?.constructor) !== index || !Array.isArray(constr?.fields)) {
    throw new Error(`${name} is not constructor ${index}`);
  }
  if (constr.fields.length !== count) {
    throw new Error(`${name} has ${constr.fields.length} fields, expected ${count}`);
  }
  return constr.fields;
}

function asBytes(value: unknown, name: string): string {
  const bytes = (value as PlutusBytes | undefined)?.bytes;
  if (typeof bytes !== "string") throw new Error(`${name} is not a byte string`);
  return bytes.toLowerCase();
}

function asInt(value: unknown, name: string): bigint {
  const int = (value as PlutusInt | undefined)?.int;
  if (typeof int !== "bigint") throw new Error(`${name} is not an integer`);
  return int;
}
