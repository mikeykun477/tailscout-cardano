//// Shared DAO helpers: unique token names, continuation lookup, redeemer
//// extraction and settings reads. See `docs/dao/spec.md` §3.d, §4 and §5.

use aiken/builtin
use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{blake2b_256}
use cardano/address.{Address}
use cardano/assets.{AssetName, Assets, PolicyId, has_any_nft, has_nft_strict}
use cardano/transaction.{Input, Output, OutputReference, Spend, Transaction}
use contracts_library/dao/types.{DaoSettings}
use contracts_library/settings/utils.{get_settings_datum}

/// Get the AssetName of the only token of a value under `policy`.
///
/// > [!WARNING]
/// > Fails the transaction unless `value` holds **exactly one** token under
/// > `policy`, with quantity `1`. Applied to `self.mint`, any other mint or
/// > burn under the same policy in the transaction also makes it fail.
pub fn get_unique_token_name(value: Assets, policy: PolicyId) -> AssetName {
  expect [Pair(name, 1)] = value
    |> assets.tokens(policy)
    |> dict.to_pairs()
  name
}

/// The **first** output paid to `own_addr`.
///
/// > [!CAUTION]
/// > Does not check that the output is unique or carries the caller's NFT.
/// > The caller must check the output's value (e.g. its NFT) to avoid double
/// > satisfaction.
///
/// > [!WARNING]
/// > **Fails the transaction** when no output pays to `own_addr`. Every input
/// > at the same address resolves to the same output, so two UTxOs at one
/// > address cannot both continue in one transaction.
pub fn find_continuation_output(
  outputs: List<Output>,
  own_addr: Address,
) -> Output {
  let out = list.expect_find(outputs, fn(o) { o.address == own_addr })
  out
}

/// The redeemer data attached to the spend of the input at `ref`. Lets one
/// script confirm that a sibling UTxO was consumed with a specific action,
/// delegating the detailed checks to that sibling's own validator.
///
/// > [!CAUTION]
/// > The redeemer only means something if the input at `ref` is locked by the
/// > validator you expect: check that input's address, or rely on a token
/// > that can only live there.
///
/// > [!WARNING]
/// > **Fails the transaction** if `ref` is not spent in this transaction
/// > (e.g. it is only a reference input).
pub fn spend_redeemer(self: Transaction, ref: OutputReference) -> Data {
  expect Some(r) = pairs.get_first(self.redeemers, Spend(ref))
  r
}

/// Locate the first input holding a quantity-1 token under `policy` (any
/// name).
///
/// > [!CAUTION]
/// > Returns only the **first** match, which may hold other tokens too, and
/// > does not check its address. Other inputs under the same policy are
/// > ignored.
///
/// > [!WARNING]
/// > **Fails the transaction** when no input matches.
pub fn find_input_by_policy(inputs: List<Input>, policy: PolicyId) -> Input {
  let input = list.expect_find(
    inputs,
    fn(input) { has_any_nft(input.output.value, policy) },
  )
  input
}

/// A unique Token name derived from a consumed output reference. Because an
/// output reference is spent at most once, forcing the policy to use its hashing
/// as AssetName and mint at most one of it while consuming the output in the
/// same transaction, we can generate an NFT
///
/// > [!CAUTION]
/// > Only hashes `ref`. The name is unique only if the caller also checks that
/// > `ref` is **spent in the same transaction** and that **exactly one** token
/// > with this name is minted under the policy.
pub fn token_name_from_ref(ref: OutputReference) -> AssetName {
  blake2b_256(builtin.serialise_data(ref))
}

/// Locate the spent proposal UTxO among the inputs by its NFT.
///
/// > [!WARNING]
/// > **Fails the transaction** unless an input holds exactly the proposal NFT
/// > and lovelace, with no other tokens. The input's address is not checked;
/// > check it yourself if needed.
pub fn find_proposal_input(
  inputs: List<Input>,
  own_policy: PolicyId,
  token_name: AssetName,
) -> Input {
  let proposal_input = list.expect_find(
    inputs,
    fn(input) { has_nft_strict(input.output.value, own_policy, token_name) },
  )
  proposal_input
}

/// Read the DAO settings from the settings UTxO located by its NFT (the
/// settings token name under the settings script's own policy), casting the
/// settings contract's opaque `current` datum to `DaoSettings`.
///
/// > [!WARNING]
/// > Casts the settings `current` value to
/// > [`DaoSettings`](./types.html#DaoSettings); a value of another shape
/// > **fails the transaction**. The settings UTxO must be a reference input;
/// > see [`get_settings_datum`](../settings/utils.html#get_settings_datum),
/// > which also explains how `settings_policy` must be sourced.
pub fn get_dao_settings(
  self: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> DaoSettings {
  let settings_datum = get_settings_datum(
    self,
    settings_policy,
    settings_token_name,
  )
  expect dao_settings: DaoSettings = settings_datum.current
  dao_settings
}
