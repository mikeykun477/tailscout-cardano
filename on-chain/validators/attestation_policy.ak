use aiken/collection/dict
use aiken/collection/list
use cardano/address
use cardano/address.{VerificationKey}
use aiken/crypto.{VerificationKeyHash}
use cardano/assets.{PolicyId, add, from_asset, from_lovelace}
use cardano/transaction.{InlineDatum, Output, Transaction, placeholder}
use helpers.{
  mock_attestation_datum, test_agent, test_attestation_policy, test_beneficiary,
  test_now, test_token_name, test_token_policy,
}
use tailvest_types.{AttestationDatum, attestation_name, datum_well_formed}

/// Redeemer for the attestation minting policy.
pub type Action {
  Mint
  Burn
}

/// Mints TailScout risk attestations.
///
/// Only the scoring agent (a fixed verification key, the policy parameter)
/// can mint or burn. A mint creates exactly one attestation token, named
/// after the scored token (see `tailvest_types.attestation_name`), and the
/// token must land in an output at the agent's own address carrying a
/// well-formed inline `AttestationDatum`. Burning is the agent's revocation
/// path for attestations that turn out to be wrong.
validator attestation_policy(agent: VerificationKeyHash) {
  mint(rdmr: Action, policy_id: PolicyId, tx: Transaction) {
    let Transaction { mint, outputs, extra_signatories, .. } = tx

    // Only the agent issues or revokes attestations.
    expect True = list.has(extra_signatories, agent)

    // Exactly one asset name under this policy per transaction.
    expect [Pair(asset_name, amount)] =
      mint
        |> assets.tokens(policy_id)
        |> dict.to_pairs()

    when rdmr is {
      Mint -> {
        expect True = amount == 1
        // The minted token must sit in an output at the agent's address
        // whose inline datum is a well-formed attestation for the token
        // the asset name is bound to.
        expect Some(output) =
          list.find(outputs, fn(o) { holds_attestation(o, policy_id, asset_name, agent) })
        let datum = attestation_datum(output)
        datum_well_formed(datum) && asset_name == attestation_name(
          datum.token_policy,
          datum.token_name,
        )
      }
      Burn -> amount == -1
    }
  }

  else(_) {
    fail
  }
}

fn holds_attestation(
  output: Output,
  policy_id: PolicyId,
  asset_name: ByteArray,
  agent: VerificationKeyHash,
) -> Bool {
  assets.quantity_of(output.value, policy_id, asset_name) == 1 && output.address.payment_credential == VerificationKey(
    agent,
  )
}

fn attestation_datum(output: Output) -> AttestationDatum {
  expect InlineDatum(data) = output.datum
  expect datum: AttestationDatum = data
  datum
}

// --------------------------------- TESTS --------------------------------------

fn mock_mint_tx(amount: Int, score: Int, signatory: VerificationKeyHash) -> Transaction {
  let datum = mock_attestation_datum(score, test_now + 10_000)
  Transaction {
    ..placeholder,
    mint: from_asset(
      test_attestation_policy,
      attestation_name(test_token_policy, test_token_name),
      amount,
    ),
    outputs: [
      Output {
        address: address.from_verification_key(test_agent),
        value: from_lovelace(2_000_000)
          |> add(
            test_attestation_policy,
            attestation_name(test_token_policy, test_token_name),
            1,
          ),
        datum: InlineDatum(datum),
        reference_script: None,
      },
    ],
    extra_signatories: [signatory],
  }
}

test policy_mints_valid_attestation() {
  attestation_policy.mint(
    test_agent,
    Mint,
    test_attestation_policy,
    mock_mint_tx(1, 82, test_agent),
  )
}

test policy_rejects_non_agent_mint() fail {
  attestation_policy.mint(
    test_agent,
    Mint,
    test_attestation_policy,
    mock_mint_tx(1, 82, test_beneficiary),
  )
}

test policy_rejects_double_mint() fail {
  attestation_policy.mint(
    test_agent,
    Mint,
    test_attestation_policy,
    mock_mint_tx(2, 82, test_agent),
  )
}

test policy_rejects_out_of_range_score() fail {
  attestation_policy.mint(
    test_agent,
    Mint,
    test_attestation_policy,
    mock_mint_tx(1, 101, test_agent),
  )
}

test policy_burns_for_agent() {
  attestation_policy.mint(
    test_agent,
    Burn,
    test_attestation_policy,
    mock_mint_tx(-1, 82, test_agent),
  )
}
