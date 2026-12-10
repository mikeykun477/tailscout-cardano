//// Settings read helpers: resolve the datum from a reference input and check
//// continuation outputs. See `docs/settings/spec.md` §4.a and §5.b–§5.c.

use aiken/collection/list
use cardano/assets.{AssetName, PolicyId, has_nft_strict, match}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use contracts_library/settings/types.{SettingsDatum}

/// Extract a SettingsDatum from the reference input that holds the settings
/// NFT (identified by `settings_token_name` under `settings_policy`).
///
/// > [!CAUTION]
/// > The UTxO is located **only by the NFT** (first match, address unchecked).
/// > It is authentic only if `settings_policy` is the genuine settings
/// > validator's policy, which mints the NFT once and keeps it locked at the
/// > settings script. Pass `settings_policy` / `settings_token_name` as
/// > validator **parameters**, never from a datum or redeemer: under any other
/// > policy, whoever can mint the token chooses the datum.
///
/// > [!WARNING]
/// > The settings UTxO must be a **reference input** holding **only** the NFT
/// > and ada (`has_nft_strict`), with an inline `SettingsDatum`; otherwise the
/// > transaction **fails**. `current` is opaque `Data` — see
/// > [`SettingsDatum`](./types.html#SettingsDatum).
pub fn get_settings_datum(
  self: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> SettingsDatum {
  let Transaction { reference_inputs, .. } = self
  let settings_input = list.expect_find(
    reference_inputs,
    fn(input) {
      has_nft_strict(input.output.value, settings_policy, settings_token_name)
    },
  )
  expect InlineDatum(datum) = settings_input.output.datum
  expect settings_datum: SettingsDatum = datum
  settings_datum
}

/// Validate a continuation output for propose/apply operations.
///
/// Finds the own input and continuation output at `out_ix`, then checks the
/// address, preserves the non-ADA value exactly, does not reduce lovelace, and
/// requires an inline datum with no reference script. Returns the raw datum
/// for the caller to cast.
///
/// > [!CAUTION]
/// > Nothing binds `out_ix` to a single input: two inputs at the same address
/// > with equal non-ADA value can name the same output and **both pass**
/// > (double satisfaction). This is safe only when each spent UTxO carries a
/// > unique token, as the settings NFT does. The returned datum is not
/// > validated; the caller must check it.
pub fn expect_continuation(
  inputs: List<Input>,
  outputs: List<Output>,
  own_ref: OutputReference,
  out_ix: Int,
) -> Data {
  expect Some(cont_output) = list.at(outputs, out_ix)
  expect Some(own_input) = find_input(inputs, own_ref)

  expect  
      Output {
        address: cont_addr,
        value,
        datum: InlineDatum(cont_datum),
        reference_script: None,
      }
    = cont_output

  expect cont_addr == own_input.output.address
  expect match(value, own_input.output.value, >=)

  cont_datum
}
