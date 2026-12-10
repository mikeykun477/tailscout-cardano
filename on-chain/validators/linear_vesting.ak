//// TailVest's vesting contract: the ContractsLibrary linear-vesting
//// reference validator, used as-is (the library's "Use" layer). A thin
//// wrapper that dispatches on the redeemer and delegates to the reusable
//// logic in `contracts_library/vesting/linear.ak`.
////
//// TailVest composes this contract by setting the vesting datum's
//// `beneficiary` to the `score_gate` script credential: claims then need
//// the gate's withdraw-0 approval, which only passes with a fresh,
//// passing TailScout attestation. The vesting schedule, continuation and
//// recovery invariants are inherited from the library unchanged.

use cardano/transaction.{OutputReference, Transaction, find_input}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{Cancel, Claim, VestingDatum, VestingRedeemer}

validator linear_vesting {
  spend(
    datum: Option<VestingDatum>,
    redeemer: VestingRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(vesting_datum) = datum
    when redeemer is {
      Claim -> {
        expect Some(own_input) = find_input(self.inputs, own_ref)
        linear.validate_claim(vesting_datum, own_input.output, self)
      }
      Cancel -> linear.validate_cancel(vesting_datum, self)
    }
  }

  else(_) {
    fail
  }
}
