use aiken/interval
use aiken/crypto.{VerificationKeyHash}
use cardano/address
use cardano/assets.{add, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use tailvest_types.{AttestationDatum, attestation_name}

/// Test fixtures shared by the TailVest validator tests. All hashes are
/// dummy values; the validators under test only compare them for equality.

pub const test_agent: VerificationKeyHash =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const test_beneficiary: VerificationKeyHash =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const test_locker: VerificationKeyHash =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const test_gate_hash =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

pub const test_vesting_script =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

pub const test_attestation_policy =
  #"11111111111111111111111111111111111111111111111111111111"

pub const test_token_policy =
  #"22222222222222222222222222222222222222222222222222222222"

pub const test_token_name = "TAIL"

pub const test_threshold = 60

pub const test_now = 1_700_000_000_000

pub fn mock_output_reference(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: index,
  }
}

pub fn mock_attestation_datum(score: Int, expires_at: Int) -> AttestationDatum {
  AttestationDatum {
    token_policy: test_token_policy,
    token_name: test_token_name,
    score,
    brief_hash: #"3333333333333333333333333333333333333333333333333333333333333333",
    issued_at: test_now - 1_000,
    expires_at,
  }
}

/// A reference input carrying the attestation token + datum for the test
/// token, held at the agent's address.
pub fn mock_attestation_input(score: Int, expires_at: Int) -> Input {
  Input {
    output_reference: mock_output_reference(1),
    output: Output {
      address: address.from_verification_key(test_agent),
      value: from_lovelace(2_000_000)
        |> add(
          test_attestation_policy,
          attestation_name(test_token_policy, test_token_name),
          1,
        ),
      datum: InlineDatum(mock_attestation_datum(score, expires_at)),
      reference_script: None,
    },
  }
}

/// A vesting UTxO at the vesting script address whose beneficiary is the
/// score gate.
pub fn mock_vesting_input() -> Input {
  let datum: Data =
    VestingDatum {
      beneficiary: address.Script(test_gate_hash),
      locker: address.VerificationKey(test_locker),
      vesting: [
        VestedAsset {
          policy: test_token_policy,
          name: test_token_name,
          total: 1_000_000,
        },
      ],
      start_time: test_now - 10_000,
      end_time: test_now + 10_000,
      recovery_time: test_now + 20_000,
    }
  Input {
    output_reference: mock_output_reference(2),
    output: Output {
      address: address.from_script(test_vesting_script),
      value: from_lovelace(2_000_000)
        |> add(test_token_policy, test_token_name, 1_000_000),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

/// A claim transaction: spends the gated vesting UTxO, references the
/// attestation, and is signed by the beneficiary. Tests mutate one aspect
/// at a time from this happy path.
pub fn mock_claim_tx(score: Int, expires_at: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [mock_vesting_input()],
    reference_inputs: [mock_attestation_input(score, expires_at)],
    extra_signatories: [test_beneficiary],
    validity_range: interval.between(test_now, test_now + 1_000),
  }
}

pub fn mock_plain_input() -> Input {
  Input {
    output_reference: mock_output_reference(3),
    output: Output {
      address: address.from_verification_key(test_beneficiary),
      value: from_lovelace(5_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}
