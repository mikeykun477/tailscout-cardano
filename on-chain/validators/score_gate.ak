use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address
use cardano/address.{Credential, Script}
use aiken/crypto.{VerificationKeyHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{
  Certificate, RegisterCredential, UnregisterCredential,
}
use cardano/assets.{add, from_lovelace}
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use contracts_library/vesting/types.{VestingDatum}
use helpers.{
  mock_attestation_input, mock_claim_tx, mock_plain_input,
  test_attestation_policy, test_beneficiary, test_gate_hash, test_now,
  test_threshold, test_token_name, test_token_policy, test_vesting_script,
}
use tailvest_types.{AttestationDatum, attestation_name, datum_well_formed}

/// The score gate: the script credential that acts as the beneficiary of a
/// ContractsLibrary linear-vesting instance.
///
/// The vesting contract authorizes a `Claim` when its beneficiary credential
/// is satisfied. When that credential is this script, authorization means
/// this withdraw validator runs (the withdraw-0 pattern) and it approves
/// only when ALL of the following hold:
///
/// 1. the real beneficiary key co-signed the transaction — the vesting
///    contract lets claimed value go anywhere, so the beneficiary's own
///    signature is what ties the payout to the beneficiary;
/// 2. the transaction actually spends a vesting UTxO whose datum names this
///    gate as beneficiary (the gate cannot be invoked for unrelated work);
/// 3. a reference input carries a fresh TailScout attestation for the
///    vested token — right token, well-formed datum, `score >= threshold`,
///    issued in the past and not yet expired at the transaction's validity
///    lower bound.
///
/// A token whose on-chain health drops below the threshold simply cannot
/// unlock further tranches until a new attestation clears the bar again.
validator score_gate(
  attestation_policy: PolicyId,
  threshold: Int,
  token_policy: PolicyId,
  token_name: AssetName,
  beneficiary: VerificationKeyHash,
  vesting_script: ByteArray,
) {
  withdraw(_redeemer: Data, account: Credential, tx: Transaction) {
    expect Script(own_hash) = account
    let Transaction {
      inputs,
      reference_inputs,
      extra_signatories,
      validity_range,
      ..
    } = tx

    // (1) The beneficiary key must co-sign.
    expect True = list.has(extra_signatories, beneficiary)

    // "Now" is the validity lower bound, the same convention the vesting
    // contract uses. An unbounded range can never prove freshness.
    expect Finite(now) = validity_range.lower_bound.bound_type

    // (2) At least one spent input is a vesting UTxO gated by this script.
    expect True =
      list.any(inputs, fn(input) { is_gated_vesting(input, vesting_script, own_hash) })

    // (3) A fresh, passing attestation is present as a reference input.
    list.any(
      reference_inputs,
      fn(input) {
        attestation_passes(input, attestation_policy, token_policy, token_name, threshold, now)
      },
    )
  }

  // Stake registration/deregistration for the withdraw-0 credential. The
  // threshold must be a real score bound; anything else is a misconfigured
  // gate and must never register.
  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    expect True = threshold >= 0 && threshold <= 100
    when certificate is {
      RegisterCredential { .. } -> True
      UnregisterCredential { .. } -> True
      _ -> False
    }
  }

  else(_) {
    fail
  }
}

fn is_gated_vesting(
  input: Input,
  vesting_script: ByteArray,
  own_hash: ByteArray,
) -> Bool {
  if input.output.address.payment_credential != Script(vesting_script) {
    False
  } else {
    when input.output.datum is {
      InlineDatum(data) -> {
        expect datum: VestingDatum = data
        datum.beneficiary == Script(own_hash)
      }
      _ -> False
    }
  }
}

fn attestation_passes(
  input: Input,
  attestation_policy: PolicyId,
  token_policy: PolicyId,
  token_name: AssetName,
  threshold: Int,
  now: Int,
) -> Bool {
  let name = attestation_name(token_policy, token_name)
  if assets.quantity_of(input.output.value, attestation_policy, name) != 1 {
    False
  } else {
    when input.output.datum is {
      InlineDatum(data) -> {
        expect datum: AttestationDatum = data
        datum_well_formed(datum) && datum.token_policy == token_policy && datum.token_name == token_name && datum.score >= threshold && datum.issued_at <= now && datum.expires_at > now
      }
      _ -> False
    }
  }
}

// --------------------------------- TESTS --------------------------------------

fn run_gate(tx: Transaction) -> Bool {
  score_gate.withdraw(
    test_attestation_policy,
    test_threshold,
    test_token_policy,
    test_token_name,
    test_beneficiary,
    test_vesting_script,
    "",
    address.Script(test_gate_hash),
    tx,
  )
}

test gate_accepts_fresh_passing_attestation() {
  run_gate(mock_claim_tx(82, test_now + 10_000))
}

test gate_accepts_score_exactly_at_threshold() {
  run_gate(mock_claim_tx(test_threshold, test_now + 10_000))
}

test gate_rejects_below_threshold() fail {
  run_gate(mock_claim_tx(test_threshold - 1, test_now + 10_000))
}

test gate_rejects_expired_attestation() fail {
  run_gate(mock_claim_tx(90, test_now - 1))
}

test gate_rejects_missing_attestation() fail {
  run_gate(
    Transaction { ..mock_claim_tx(90, test_now + 10_000), reference_inputs: [] },
  )
}

test gate_rejects_without_beneficiary_signature() fail {
  run_gate(
    Transaction { ..mock_claim_tx(90, test_now + 10_000), extra_signatories: [] },
  )
}

test gate_rejects_without_vesting_input() fail {
  run_gate(
    Transaction { ..mock_claim_tx(90, test_now + 10_000), inputs: [mock_plain_input()] },
  )
}

test gate_rejects_wrong_token_attestation() fail {
  // Attestation minted for a different token name: the bound name differs,
  // so the gate must not find a passing attestation.
  let other =
    Input {
      ..mock_attestation_input(95, test_now + 10_000),
      output: Output {
        ..mock_attestation_input(95, test_now + 10_000).output,
        value: from_lovelace(2_000_000)
          |> add(
            test_attestation_policy,
            attestation_name(test_token_policy, "OTHER"),
            1,
          ),
      },
    }
  run_gate(
    Transaction { ..mock_claim_tx(95, test_now + 10_000), reference_inputs: [other] },
  )
}
