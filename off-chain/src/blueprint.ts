import {
  applyCborEncoding,
  applyParamsToScript,
  resolveScriptHash,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

// Blueprint bindings for TailVest. The CIP-57 blueprint produced by the
// on-chain `aiken build` (blueprint/plutus.json) is the contract between the
// on-chain and off-chain components: this module is the only place that reads
// validator code out of it, and every script the off-chain code runs is
// derived here by parameterising the blueprint's compiled code. The blueprint
// is inlined at build time by scripts/bundle-blueprint.mjs, so consumers never
// supply plutus.json themselves. This module has no Node-only dependencies.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Shape of the CIP-57 blueprint produced by the on-chain `aiken build`. Only
 * the fields this library reads are named; the index signatures tolerate the
 * many other fields a real plutus.json carries (preamble, redeemer, datum, …).
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** The three compiled validators TailVest composes. */
export type TailVestValidators = {
  /** `attestation_policy` minting policy (parameter: agent key hash). */
  attestationPolicy: string;
  /** `score_gate` withdraw/publish validator (six parameters, see below). */
  scoreGate: string;
  /** `linear_vesting` spend validator (ContractsLibrary reference, no params). */
  linearVesting: string;
};

// Aiken prefixes validator titles with their module name, e.g.
// "score_gate.score_gate.withdraw". We match on the "<validator>.<purpose>"
// suffix so the lookup is independent of the module (file) name.
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(
      `Validator "${suffix}" not found in blueprint. Available: ${known}`,
    );
  }
  return validator.compiledCode;
}

/** Pull the three TailVest validators out of a blueprint. */
export function getTailVestValidators(blueprint: Blueprint): TailVestValidators {
  return {
    attestationPolicy: findValidator(blueprint, "attestation_policy.mint"),
    scoreGate: findValidator(blueprint, "score_gate.withdraw"),
    linearVesting: findValidator(blueprint, "linear_vesting.spend"),
  };
}

/** The blueprint inlined at build time, or null if none was bundled. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * The TailVest validators bundled at build time. Throws if none was bundled —
 * build the on-chain component and run the off-chain `just build`.
 */
export function getBundledValidators(): TailVestValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return getTailVestValidators(bundledBlueprint);
}

/** A parameterised attestation minting policy and its policy id. */
export type AttestationPolicyScripts = {
  /** Parameterised script (double-CBOR-encoded, ready for a TxBuilder). */
  script: string;
  /** Policy id of the parameterised script (56 hex chars). */
  policyId: string;
};

/**
 * Parameters of one score-gate instance. The gate is bound to exactly one
 * vested token and one beneficiary key; a different token, threshold or
 * beneficiary is a different gate (and a different stake credential).
 */
export type ScoreGateParams = {
  /** Policy id of the parameterised attestation policy. */
  attestationPolicy: string;
  /** Minimum attestation score that unlocks a claim, 0–100. */
  threshold: number;
  /** Policy id of the vested token. */
  tokenPolicy: string;
  /** Asset name of the vested token, hex. */
  tokenName: string;
  /** Payment key hash of the real beneficiary, who must co-sign claims. */
  beneficiaryKeyHash: string;
  /** Script hash of the linear-vesting validator (from this blueprint). */
  vestingScriptHash: string;
};

/** A parameterised score gate and its script (stake credential) hash. */
export type ScoreGateScripts = {
  /** Parameterised script (double-CBOR-encoded, ready for a TxBuilder). */
  script: string;
  /** Script hash — the beneficiary credential written into vesting datums. */
  hash: string;
};

const HEX_28 = /^[0-9a-fA-F]{56}$/;
const HEX_EVEN = /^[0-9a-fA-F]*$/;

function assertKeyHash(name: string, value: string): void {
  if (!HEX_28.test(value)) {
    throw new Error(`${name} must be a 28-byte hash in hex (56 chars), got "${value}"`);
  }
}

function assertTokenName(value: string): void {
  if (!HEX_EVEN.test(value) || value.length % 2 !== 0 || value.length > 64) {
    throw new Error(
      `tokenName must be an even-length hex string of at most 32 bytes, got "${value}"`,
    );
  }
}

/**
 * Derives TailVest's parameterised scripts from the blueprint validators.
 * Pure: no wallet or network access, so it is safe to call from a frontend to
 * preview policy ids and gate hashes.
 */
export class TailVestScripts {
  private readonly validators: TailVestValidators;

  constructor(validators: TailVestValidators = getBundledValidators()) {
    this.validators = validators;
  }

  /**
   * The linear-vesting script hash, derived from the blueprint. The
   * `@contracts-library/meshjs` vesting builders pin the same validator; the
   * test suite asserts the two hashes agree so the layers cannot drift.
   */
  vestingScriptHash(): string {
    return resolveScriptHash(
      applyCborEncoding(this.validators.linearVesting),
      LANGUAGE_VERSION,
    );
  }

  /** The linear-vesting script in the form MeshJS expects. */
  vestingScript(): { code: string; version: typeof LANGUAGE_VERSION } {
    return {
      code: applyCborEncoding(this.validators.linearVesting),
      version: LANGUAGE_VERSION,
    };
  }

  /**
   * Parameterise the attestation policy with the scoring agent's payment key
   * hash. Only that key can mint or burn attestations under the result.
   */
  attestationPolicyFor(agentKeyHash: string): AttestationPolicyScripts {
    assertKeyHash("agentKeyHash", agentKeyHash);
    const script = applyParamsToScript(this.validators.attestationPolicy, [
      agentKeyHash.toLowerCase(),
    ]);
    return { script, policyId: resolveScriptHash(script, LANGUAGE_VERSION) };
  }

  /**
   * Parameterise the score gate. Parameter order matches the Aiken validator:
   * (attestation_policy, threshold, token_policy, token_name, beneficiary,
   * vesting_script). Byte-array parameters are hex strings; the integer
   * threshold is a bigint (Mesh's parameter encoding rejects plain numbers).
   */
  scoreGateFor(params: ScoreGateParams): ScoreGateScripts {
    assertKeyHash("attestationPolicy", params.attestationPolicy);
    assertKeyHash("tokenPolicy", params.tokenPolicy);
    assertTokenName(params.tokenName);
    assertKeyHash("beneficiaryKeyHash", params.beneficiaryKeyHash);
    assertKeyHash("vestingScriptHash", params.vestingScriptHash);
    if (
      !Number.isInteger(params.threshold) ||
      params.threshold < 0 ||
      params.threshold > 100
    ) {
      throw new Error(
        `threshold must be an integer in 0..100, got ${params.threshold}`,
      );
    }
    const script = applyParamsToScript(this.validators.scoreGate, [
      params.attestationPolicy.toLowerCase(),
      BigInt(params.threshold),
      params.tokenPolicy.toLowerCase(),
      params.tokenName.toLowerCase(),
      params.beneficiaryKeyHash.toLowerCase(),
      params.vestingScriptHash.toLowerCase(),
    ]);
    return { script, hash: resolveScriptHash(script, LANGUAGE_VERSION) };
  }
}
