//// Settings spend rules: propose, apply and close.
//// See `docs/settings/spec.md` §3.d, §5.b–§5.d and §6.c–§6.d.

use aiken/collection/dict
use aiken/interval.{Finite}
use cardano/address.{Credential, Script}
use cardano/assets
use cardano/transaction.{OutputReference, Transaction, find_input}
use contracts_library/authorization.{is_authorized}
use contracts_library/settings/types.{SettingsDatum}
use contracts_library/settings/utils.{expect_continuation}

/// Validate a proposal to change settings.
///
/// The delay floor is anchored to the validity range's *upper* bound: the
/// ledger only includes a transaction whose range covers the actual slot, so
/// the upper bound cannot be chosen before the proposal lands on-chain
/// (spec §5.b, §6.a).
///
/// > [!WARNING]
/// > The validity range must have a **finite upper bound**, and the
/// > continuation datum must carry both `next` and `next_apply`; otherwise the
/// > transaction **fails**.
///
/// > [!CAUTION]
/// > `validate_datum` is the only shape check on proposed values: a permissive
/// > predicate lets governance commit a value that consumers' `expect` casts
/// > then reject. `apply_delay` is trusted as given (a negative delay allows an
/// > immediate apply), and a pending proposal is silently overwritten.
pub fn validate_propose(
  auth: Credential,
  apply_delay: Int,
  datum: Option<SettingsDatum>,
  out_ix: Int,
  own_ref: OutputReference,
  self: Transaction,
  validate_datum: fn(Data) -> Bool,
) {
  let Transaction { inputs, outputs, validity_range, .. } = self

  expect Finite(upper) = validity_range.upper_bound.bound_type

  expect Some(input_datum) = datum
  let SettingsDatum { current, .. } = input_datum

  let cont_datum = expect_continuation(inputs, outputs, own_ref, out_ix)

  let correct_datum = {
    expect cont_datum: SettingsDatum = cont_datum
    expect Some(next_data) = cont_datum.next
    expect Some(next_apply_time) = cont_datum.next_apply
    cont_datum.current == current && next_apply_time >= upper + apply_delay && validate_datum(
      next_data,
    ) && next_data != current
  }

  and {
    is_authorized(auth, self.extra_signatories, self.withdrawals),
    correct_datum,
  }
}

/// Validate applying a previously proposed setting.
///
/// > [!WARNING]
/// > The validity range must have a **finite lower bound** and the input must
/// > hold a pending proposal (`next` and `next_apply`); otherwise the
/// > transaction **fails**.
pub fn validate_apply(
  auth: Credential,
  datum: Option<SettingsDatum>,
  out_ix: Int,
  own_ref: OutputReference,
  self: Transaction,
  validate_datum: fn(Data) -> Bool,
) {
  let Transaction { inputs, outputs, validity_range, .. } = self

  expect Finite(now) = validity_range.lower_bound.bound_type

  expect Some(input_datum) = datum
  let SettingsDatum { next, next_apply, .. } = input_datum

  expect Some(next_data) = next
  expect Some(next_apply_time) = next_apply
  let correct_apply_time = now >= next_apply_time

  let cont_datum = expect_continuation(inputs, outputs, own_ref, out_ix)

  let correct_datum = {
    let expected_datum: Data = SettingsDatum {
      current: next_data,
      next: None,
      next_apply: None,
    }
    cont_datum == expected_datum && validate_datum(next_data)
  }

  and {
    is_authorized(auth, self.extra_signatories, self.withdrawals),
    correct_datum,
    correct_apply_time,
  }
}

/// Validate closing the settings contract by burning the NFT.
///
/// > [!WARNING]
/// > Closing burns the one-shot NFT, and the instance can never be relaunched:
/// > every consumer that reads it (`get_settings_datum`, `get_registry`,
/// > forwarders, migrations) **fails permanently**. Never close a settings
/// > instance others depend on.
pub fn validate_close(
  auth: Credential,
  own_ref: OutputReference,
  self: Transaction,
) {
  let Transaction { inputs, mint, .. } = self
  expect Some(own_input) = find_input(inputs, own_ref)
  expect Script(own_hash) = own_input.output.address.payment_credential

  let correct_burn = {
    expect [Pair(_, quantity)] = mint
      |> assets.tokens(own_hash)
      |> dict.to_pairs()
    quantity < 0
  }

  and {
    is_authorized(auth, self.extra_signatories, self.withdrawals),
    correct_burn,
  }
}
