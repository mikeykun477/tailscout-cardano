//// Smart wallet — the `lovelace_spending_limit` withdrawal script's logic: bounds the
//// wallet's net lovelace outflow to a fixed `bound`.

use aiken/collection/list
use cardano/address.{Credential}
use cardano/assets.{AssetName, Assets, Lovelace}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/checks.{sum_at_credential}

/// Spending-limit check: the net lovelace outflow `input - output` stays
/// strictly below `bound`.
///
/// `input` and `output` are the aggregate values a caller has summed over the
/// wallet's inputs and outputs; the delegated withdrawal script passes those in
/// and asserts the outflow is bounded.
pub fn lovelace_delta_below_bound(
  input: Assets,
  output: Assets,
  bound: Lovelace,
) -> Bool {
  assets.lovelace_of(input) - assets.lovelace_of(output) < bound
}

/// Whole-transaction spending-limit check: sums the value on NFT-bearing UTxOs
/// at `wallet` across the inputs and outputs and bounds the net outflow with
/// `lovelace_delta_below_bound`. NFT-less outputs at the wallet address are not
/// wallet funds and are ignored.
///
/// > [!CAUTION]
/// > Only UTxOs at `wallet` carrying the `wallet_token_name` NFT count. If
/// > `wallet` / `wallet_token_name` do not identify the wallet being spent,
/// > nothing matches, the net outflow is zero and the check **passes
/// > vacuously** — it enforces nothing while the transaction still validates.
///
/// > [!WARNING]
/// > `wallet` must be a `Script` credential: the check `expect`s `Script(_)`
/// > and fails otherwise.
pub fn within_lovelace_spending_limit(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  bound: Lovelace,
) -> Bool {
  let input = sum_at_credential(
    list.map(self.inputs, fn(input) { input.output }),
    wallet,
    wallet_token_name,
  )
  let output = sum_at_credential(self.outputs, wallet, wallet_token_name)
  lovelace_delta_below_bound(input, output, bound)
}
