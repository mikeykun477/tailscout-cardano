//// Settings NFT mint/burn rules: launch (mint) and close (burn).
//// See `docs/settings/spec.md` §3.d, §5.a, §5.d and §6.c–§6.d.

use aiken/collection/dict
use aiken/collection/list
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId, has_nft_strict, tokens}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, find_input,
}
use contracts_library/authorization.{is_authorized}
use contracts_library/settings/types.{SettingsDatum}

/// Validate a settings NFT mint.
///
/// Requires exactly one token with the correct name to be minted,
/// the seed UTxO to be spent, the continuation output at `out_ix`
/// to carry the NFT with the expected address, a valid initial
/// datum, and the caller to be authorized.
///
/// > [!CAUTION]
/// > `seed_utxo` and `settings_token_name` must be **parameters** of the
/// > validator, so the policy can mint only once. Taken from a redeemer, the
/// > policy can mint again and consumers that locate the settings by NFT can
/// > be handed a forged datum.
///
/// > [!WARNING]
/// > The NFT is sent to `Script(own_policy)`: the mint and spend handlers must
/// > be the **same validator**, or the settings UTxO lands at a script that
/// > cannot spend it and can never be updated. Only the payment credential is
/// > checked; the stake credential is free and permanent.
pub fn validate_mint(
  seed_utxo: OutputReference,
  auth: Credential,
  out_ix: Int,
  own_policy: PolicyId,
  self: Transaction,
  settings_token_name: AssetName,
  validate_datum: fn(Data) -> Bool,
) {
  let Transaction { inputs, outputs, mint, .. } = self

  let correct_mint = {
    expect [Pair(minted_token_name, quantity)] = mint
      |> tokens(own_policy)
      |> dict.to_pairs()
    quantity == 1 && minted_token_name == settings_token_name
  }

  // seed utxo is spent
  expect Some(_) = find_input(inputs, seed_utxo)

  expect Some(settings_output) = list.at(outputs, out_ix)

  // checks for settings output
  expect  
      Output {
        address: addr,
        value,
        datum: InlineDatum(datum),
        reference_script: None,
      }
    = settings_output

  let correct_addr = addr.payment_credential == Script(own_policy)

  let correct_value = has_nft_strict(value, own_policy, settings_token_name)

  let correct_datum = {
    expect SettingsDatum { current, next, next_apply } = datum
    and {
      validate_datum(current),
      next == None,
      next_apply == None,
    }
  }
  and {
    is_authorized(auth, self.extra_signatories, self.withdrawals),
    correct_mint,
    correct_addr,
    correct_value,
    correct_datum,
  }
}

/// Validate a settings NFT burn.
///
/// Requires exactly one token to be burned under the own policy.
///
/// > [!CAUTION]
/// > No authorization and no token-name check: whoever holds a token under
/// > `own_policy` may burn it. This is safe only while the token is locked at
/// > a script whose spend path requires authorization (settings `Close`).
pub fn validate_burn(own_policy: PolicyId, self: Transaction) {
  let Transaction { mint, .. } = self

  let correct_burn = {
    expect [Pair(_, quantity)] = mint
      |> tokens(own_policy)
      |> dict.to_pairs()
    quantity == -1
  }

  correct_burn
}
