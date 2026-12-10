import { vestingScript } from "@contracts-library/meshjs";
import { resolveScriptHash } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  getBundledValidators,
  hasBundledBlueprint,
  LANGUAGE_VERSION,
  TailVestScripts,
} from "./blueprint.js";

// The blueprint is bundled before tests run (the npm "pretest" hook calls
// scripts/bundle-blueprint.mjs), so these run only once the on-chain component
// has been built. Script parameterisation is pure — no wallet or network.
const bundled = hasBundledBlueprint();

// Fixed test keys (28-byte hashes). The pinned hashes below are regression
// anchors: they change only if the on-chain validators or the parameter
// encoding change, which is exactly when off-chain bindings must be reviewed.
const AGENT = "aa".repeat(28);
const BENEFICIARY = "bb".repeat(28);
const TOKEN_POLICY = "cc".repeat(28);
const TOKEN_NAME = "5441494c"; // "TAIL"

describe("TailVest blueprint bindings", () => {
  it.runIf(bundled)("bundles the three TailVest validators", () => {
    const validators = getBundledValidators();
    expect(validators.attestationPolicy.length).toBeGreaterThan(0);
    expect(validators.scoreGate.length).toBeGreaterThan(0);
    expect(validators.linearVesting.length).toBeGreaterThan(0);
  });

  it.runIf(bundled)(
    "derives the same vesting script hash as @contracts-library/meshjs",
    () => {
      const scripts = new TailVestScripts();
      const libraryHash = resolveScriptHash(vestingScript().code, LANGUAGE_VERSION);
      // The library's lock/claim/cancel builders run its pinned validator;
      // the gate's vesting_script parameter comes from our blueprint. The two
      // must be the same script or claims can never satisfy the gate.
      expect(scripts.vestingScriptHash()).toBe(libraryHash);
      expect(scripts.vestingScriptHash()).toBe(
        "22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1",
      );
    },
  );

  it.runIf(bundled)("parameterises the attestation policy by agent key", () => {
    const scripts = new TailVestScripts();
    const policy = scripts.attestationPolicyFor(AGENT);
    expect(policy.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(policy.policyId).toBe(
      "860ecf1f5d7083f2a7413ce8d0b5b48c0f70591cc907f0a2d8ce0bf2",
    );
    // A different agent is a different policy; the same agent is stable.
    expect(scripts.attestationPolicyFor(BENEFICIARY).policyId).not.toBe(policy.policyId);
    expect(scripts.attestationPolicyFor(AGENT).policyId).toBe(policy.policyId);
  });

  it.runIf(bundled)("parameterises the score gate to the expected script hash", () => {
    const scripts = new TailVestScripts();
    const { policyId } = scripts.attestationPolicyFor(AGENT);
    const gate = scripts.scoreGateFor({
      attestationPolicy: policyId,
      threshold: 60,
      tokenPolicy: TOKEN_POLICY,
      tokenName: TOKEN_NAME,
      beneficiaryKeyHash: BENEFICIARY,
      vestingScriptHash: scripts.vestingScriptHash(),
    });
    expect(gate.hash).toBe("88e66100c44e078842a6ca71eee98cc3c3601e1a23ef31cb43dbc379");
    expect(resolveScriptHash(gate.script, LANGUAGE_VERSION)).toBe(gate.hash);
  });

  it.runIf(bundled)("binds the gate hash to every parameter", () => {
    const scripts = new TailVestScripts();
    const { policyId } = scripts.attestationPolicyFor(AGENT);
    const base = {
      attestationPolicy: policyId,
      threshold: 60,
      tokenPolicy: TOKEN_POLICY,
      tokenName: TOKEN_NAME,
      beneficiaryKeyHash: BENEFICIARY,
      vestingScriptHash: scripts.vestingScriptHash(),
    };
    const hash = scripts.scoreGateFor(base).hash;
    expect(scripts.scoreGateFor({ ...base, threshold: 61 }).hash).not.toBe(hash);
    expect(scripts.scoreGateFor({ ...base, tokenName: "4f54484552" }).hash).not.toBe(hash);
    expect(scripts.scoreGateFor({ ...base, beneficiaryKeyHash: AGENT }).hash).not.toBe(hash);
    expect(scripts.scoreGateFor(base).hash).toBe(hash);
  });

  it.runIf(bundled)("rejects malformed parameters", () => {
    const scripts = new TailVestScripts();
    expect(() => scripts.attestationPolicyFor("xyz")).toThrow(/28-byte/);
    expect(() =>
      scripts.scoreGateFor({
        attestationPolicy: AGENT,
        threshold: 101,
        tokenPolicy: TOKEN_POLICY,
        tokenName: TOKEN_NAME,
        beneficiaryKeyHash: BENEFICIARY,
        vestingScriptHash: scripts.vestingScriptHash(),
      }),
    ).toThrow(/threshold/);
  });
});
