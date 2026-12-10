import { createHash } from "node:crypto";

import { serializeData } from "@meshsdk/core";
import { vestingDatumToData, type VestingDatum } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  type AttestationDatum,
  attestationDatumCbor,
  attestationNameHex,
  decodeAttestationDatum,
  decodeVestingDatum,
} from "./datum.js";
import { sha256Hex } from "./sha256.js";

const TOKEN_POLICY = "cc".repeat(28);
const TOKEN_NAME = "5441494c";

describe("sha256", () => {
  it("matches the FIPS 180-4 test vectors", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex("a".repeat(1000))).toBe(
      createHash("sha256").update("a".repeat(1000)).digest("hex"),
    );
  });
});

describe("attestation name", () => {
  it("is the first 29 bytes of SHA-256(policy ++ name)", () => {
    // 29, not 28: the on-chain attestation_name uses Aiken's
    // bytearray.slice(sha, 0, 28), whose end index is inclusive.
    const expected = createHash("sha256")
      .update(Buffer.from(TOKEN_POLICY + TOKEN_NAME, "hex"))
      .digest("hex")
      .slice(0, 58);
    expect(attestationNameHex(TOKEN_POLICY, TOKEN_NAME)).toBe(expected);
    expect(attestationNameHex(TOKEN_POLICY, TOKEN_NAME)).toMatch(/^[0-9a-f]{58}$/);
  });

  it("binds the name to the token identity", () => {
    expect(attestationNameHex(TOKEN_POLICY, "4f54484552")).not.toBe(
      attestationNameHex(TOKEN_POLICY, TOKEN_NAME),
    );
  });
});

describe("attestation datum", () => {
  const datum: AttestationDatum = {
    tokenPolicy: TOKEN_POLICY,
    tokenName: TOKEN_NAME,
    score: 82,
    briefHash: "dd".repeat(32),
    issuedAt: 1_796_905_576_000,
    expiresAt: 1_796_991_976_000,
  };

  it("round-trips through CBOR", () => {
    expect(decodeAttestationDatum(attestationDatumCbor(datum))).toEqual(datum);
  });

  it("encodes as constructor 0 with six fields", () => {
    // d879 = tag 121 (constructor 0), 9f = indefinite list start.
    expect(attestationDatumCbor(datum).startsWith("d8799f")).toBe(true);
  });

  it("rejects malformed datums before encoding", () => {
    expect(() => attestationDatumCbor({ ...datum, score: 101 })).toThrow(/score/);
    expect(() => attestationDatumCbor({ ...datum, briefHash: "abcd" })).toThrow(
      /briefHash/,
    );
    expect(() =>
      attestationDatumCbor({ ...datum, expiresAt: datum.issuedAt }),
    ).toThrow(/expiresAt/);
  });
});

describe("vesting datum", () => {
  it("decodes what @contracts-library/meshjs encodes", () => {
    const datum: VestingDatum = {
      beneficiary: { kind: "script", hash: "11".repeat(28) },
      locker: { kind: "key", hash: "bb".repeat(28) },
      vesting: [
        { policyId: "", assetName: "", total: 5_000_000n },
        { policyId: TOKEN_POLICY, assetName: TOKEN_NAME, total: 1000n },
      ],
      startTime: 1_796_905_576_000,
      endTime: 1_796_905_756_000,
      recoveryTime: 1_796_905_876_000,
    };
    const cbor = serializeData(vestingDatumToData(datum));
    expect(decodeVestingDatum(cbor)).toEqual(datum);
  });
});
