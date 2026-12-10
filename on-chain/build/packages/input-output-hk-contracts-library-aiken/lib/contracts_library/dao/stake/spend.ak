//// Stake-position spend rules: deposit, delegate, withdraw, close, and the
//// proposal actions (create, cosign, vote). See `docs/dao/spec.md` §3.d and
//// §5.b–§5.j.
////
//// The stake validator's own hash doubles as the stake NFT policy id, so the
//// position UTxO holds one NFT under `own_hash`. Governance actions
//// (`CreateProposal`, `CosignProposal`, `VoteProposal`) record locks that
//// freeze the committed stake until the relevant proposal phase ends; the
//// governance parameters (`settings`) are resolved from the settings UTxO by
//// the validator wrapper, which dispatches the redeemer to the matching
//// function below.
////
//// > [!WARNING]
//// > Every action but `ClosePosition` resolves its continuation as the **first** output at the
//// > position's address (`find_continuation_output`) and then requires it to
//// > carry this position's NFT, so only **one position per address** can be
//// > spent in a transaction.

use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Address, Credential, Script}
use cardano/assets.{AssetName, Assets, PolicyId, has_nft, quantity_of}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, resolve_input,
}
use contracts_library/authorization.{is_authorized}
use contracts_library/dao/locks.{Lock, free_stake, has_proposal, prune_expired}
use contracts_library/dao/types.{
  DaoSettings, ProposalDatum, ProposalStatus, StakePositionDatum,
}
use contracts_library/dao/utils.{
  find_continuation_output, get_unique_token_name, token_name_from_ref,
}

/// Resolve the stake position's identity: its address, value, policy id, NFT
/// name, and staked-token balance.
fn position(
  staked_token_policy: PolicyId,
  staked_token_name: AssetName,
  own_ref: OutputReference,
  self: Transaction,
) -> (Address, Assets, PolicyId, AssetName, Int) {
  let Transaction { inputs, .. } = self
  let own_input = resolve_input(inputs, own_ref)
  let Output { address: own_addr, value: own_value, .. } = own_input
  expect Script(own_hash) = own_addr.payment_credential
  let nft = get_unique_token_name(own_value, own_hash)
  let in_stake = quantity_of(own_value, staked_token_policy, staked_token_name)
  (own_addr, own_value, own_hash, nft, in_stake)
}

/// `Deposit`: the owner adds staked tokens to the position; expired locks are
/// pruned.
///
/// > [!WARNING]
/// > Requires a **finite validity lower bound**, or the transaction **fails**.
pub fn validate_stake_deposit(
  staked_token_policy: PolicyId,
  staked_token_name: AssetName,
  datum: StakePositionDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (own_addr, _, own_hash, nft, in_stake) = position(
    staked_token_policy,
    staked_token_name,
    own_ref,
    self,
  )
  let  
      Transaction {
        outputs,
        extra_signatories,
        withdrawals,
        validity_range,
        ..
      }
    = self
  expect Finite(now) = validity_range.lower_bound.bound_type
  let out = find_continuation_output(outputs, own_addr)
  expect  
      Output {
        value: out_value,
        datum: InlineDatum(cont),
        reference_script: None,
        ..
      }
    = out
  let expected: Data = StakePositionDatum {
    owner: datum.owner,
    delegatee: datum.delegatee,
    locks: prune_expired(datum.locks, now),
  }
  and {
    is_authorized(datum.owner, extra_signatories, withdrawals),
    cont == expected,
    quantity_of(out_value, staked_token_policy, staked_token_name) >= in_stake,
    quantity_of(out_value, own_hash, nft) == 1,
    list.length(assets.flatten(out_value)) == 3,
  }
}

/// `DelegateTo`: the owner sets or clears the credential that cosigns and votes
/// on the position's behalf.
pub fn validate_stake_delegate(
  staked_token_policy: PolicyId,
  staked_token_name: AssetName,
  datum: StakePositionDatum,
  delegatee: Option<Credential>,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (own_addr, own_value, _, _, _) = position(
    staked_token_policy,
    staked_token_name,
    own_ref,
    self,
  )
  let Transaction { outputs, extra_signatories, withdrawals, .. } = self
  let out = find_continuation_output(outputs, own_addr)
  expect  
      Output {
        value: out_value,
        datum: InlineDatum(cont),
        reference_script: None,
        ..
      }
    = out
  let expected: Data = StakePositionDatum {
    owner: datum.owner,
    delegatee,
    locks: datum.locks,
  }
  and {
    is_authorized(datum.owner, extra_signatories, withdrawals),
    cont == expected,
    assets.match(out_value, own_value, >=),
  }
}

/// `Withdraw`: the owner takes up to the position's free (unlocked) stake;
/// expired locks are pruned.
///
/// > [!WARNING]
/// > Requires a **finite validity lower bound**, or the transaction **fails**.
/// > Withdrawing the whole balance (`amount == in_stake`) is **rejected**: the
/// > continuation must still hold staked tokens. Use `ClosePosition` to exit.
pub fn validate_stake_withdraw(
  staked_token_policy: PolicyId,
  staked_token_name: AssetName,
  datum: StakePositionDatum,
  amount: Int,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (own_addr, _, own_hash, nft, in_stake) = position(
    staked_token_policy,
    staked_token_name,
    own_ref,
    self,
  )
  let  
      Transaction {
        outputs,
        extra_signatories,
        withdrawals,
        validity_range,
        ..
      }
    = self
  expect Finite(now) = validity_range.lower_bound.bound_type
  let pruned = prune_expired(datum.locks, now)
  let free = free_stake(in_stake, pruned)
  let out = find_continuation_output(outputs, own_addr)
  expect  
      Output {
        value: out_value,
        datum: InlineDatum(cont),
        reference_script: None,
        ..
      }
    = out
  let expected: Data = StakePositionDatum {
    owner: datum.owner,
    delegatee: datum.delegatee,
    locks: pruned,
  }
  and {
    amount >= 0,
    amount <= free,
    is_authorized(datum.owner, extra_signatories, withdrawals),
    cont == expected,
    quantity_of(out_value, staked_token_policy, staked_token_name) == in_stake - amount,
    quantity_of(out_value, own_hash, nft) == 1,
    list.length(assets.flatten(out_value)) == 3,
  }
}

/// `ClosePosition`: the owner closes the position once every lock has expired,
/// burning its NFT.
///
/// > [!WARNING]
/// > Requires a **finite validity lower bound**, or the transaction **fails**.
pub fn validate_stake_close_position(
  staked_token_policy: PolicyId,
  staked_token_name: AssetName,
  datum: StakePositionDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (_, _, own_hash, nft, _) = position(
    staked_token_policy,
    staked_token_name,
    own_ref,
    self,
  )
  let Transaction { mint, extra_signatories, withdrawals, validity_range, .. } = self
  expect Finite(now) = validity_range.lower_bound.bound_type
  let all_locks_expired = prune_expired(datum.locks, now) == []
  let must_burn_stake_nft = quantity_of(mint, own_hash, nft) == -1
  and {
    all_locks_expired,
    must_burn_stake_nft,
    is_authorized(datum.owner, extra_signatories, withdrawals),
  }
}

/// `CreateProposal`: the owner creates a proposal backed by this position,
/// which is locked until the end of the draft phase.
///
/// > [!WARNING]
/// > Requires a **finite validity upper bound**, or the transaction **fails**.
pub fn validate_stake_create_proposal(
  settings: DaoSettings,
  staked_token_policy: PolicyId,
  staked_token_name: AssetName,
  datum: StakePositionDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (own_addr, own_value, _, _, in_stake) = position(
    staked_token_policy,
    staked_token_name,
    own_ref,
    self,
  )
  let  
      Transaction {
        outputs,
        mint,
        extra_signatories,
        withdrawals,
        validity_range,
        ..
      }
    = self
  // The lock anchors to the create transaction's validity upper bound (which
  // the ledger forces to cover the inclusion slot), so it can never be
  // pre-expired by backdating the range — mirroring `validate_create_proposal`.
  expect Finite(upper) = validity_range.upper_bound.bound_type
  let p_id = token_name_from_ref(own_ref)
  let new_lock = Lock {
    proposal_id: p_id,
    unlock_time: upper + settings.timings.draft_length,
    stake: in_stake,
  }
  let out = find_continuation_output(outputs, own_addr)
  expect  
      Output {
        value: out_value,
        datum: InlineDatum(cont),
        reference_script: None,
        ..
      }
    = out
  let expected: Data = StakePositionDatum {
    owner: datum.owner,
    delegatee: datum.delegatee,
    locks: list.push(datum.locks, new_lock),
  }
  and {
    is_authorized(datum.owner, extra_signatories, withdrawals),
    quantity_of(mint, settings.proposal_validator, p_id) == 1,
    cont == expected,
    assets.match(out_value, own_value, >=),
  }
}

/// `CosignProposal`: the owner (or delegatee) cosigns a draft proposal, locking
/// the position until the end of the draft phase.
///
/// > [!CAUTION]
/// > The position is locked whenever the proposal NFT is among the inputs; its
/// > stake is not necessarily counted. The proposal side counts only the
/// > **first** stake input (see
/// > [`validate_cosign`](../proposal/spend.html#validate_cosign)), so spend
/// > one cosigning position per transaction.
pub fn validate_stake_cosign(
  settings: DaoSettings,
  staked_token_policy: PolicyId,
  staked_token_name: AssetName,
  datum: StakePositionDatum,
  proposal_id: AssetName,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (own_addr, own_value, _, _, in_stake) = position(
    staked_token_policy,
    staked_token_name,
    own_ref,
    self,
  )
  let Transaction { inputs, outputs, extra_signatories, withdrawals, .. } = self
  let proposal = proposal_datum(
    inputs,
    settings.proposal_validator,
    proposal_id,
  )
  let new_lock = Lock {
    proposal_id,
    unlock_time: proposal.start_time + proposal.timing_config.draft_length,
    stake: in_stake,
  }
  let out = find_continuation_output(outputs, own_addr)
  expect  
      Output {
        value: out_value,
        datum: InlineDatum(cont),
        reference_script: None,
        ..
      }
    = out
  let expected: Data = StakePositionDatum {
    owner: datum.owner,
    delegatee: datum.delegatee,
    locks: list.concat(datum.locks, [new_lock]),
  }
  and {
    is_authorized(vote_auth(datum), extra_signatories, withdrawals),
    !has_proposal(datum.locks, proposal_id),
    cont == expected,
    assets.match(out_value, own_value, >=),
  }
}

/// `VoteProposal`: the owner (or delegatee) votes on a proposal in its voting
/// phase, minting a vote and locking the position until voting ends.
///
/// > [!WARNING]
/// > The proposal must be a **reference input** (not spent), and the validity
/// > range must have **finite** lower and upper bounds; otherwise the
/// > transaction **fails**.
pub fn validate_stake_vote(
  settings: DaoSettings,
  staked_token_policy: PolicyId,
  staked_token_name: AssetName,
  datum: StakePositionDatum,
  proposal_id: AssetName,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (own_addr, own_value, _, _, in_stake) = position(
    staked_token_policy,
    staked_token_name,
    own_ref,
    self,
  )
  let  
      Transaction {
        reference_inputs,
        outputs,
        mint,
        extra_signatories,
        withdrawals,
        validity_range,
        ..
      }
    = self
  expect Finite(now) = validity_range.lower_bound.bound_type
  expect Finite(upper) = validity_range.upper_bound.bound_type
  let proposal = proposal_datum(
    reference_inputs,
    settings.proposal_validator,
    proposal_id,
  )
  let unlock = proposal.start_time + proposal.timing_config.draft_length + proposal.timing_config.voting_length
  let new_lock = Lock { proposal_id, unlock_time: unlock, stake: in_stake }
  let out = find_continuation_output(outputs, own_addr)
  expect  
      Output {
        value: out_value,
        datum: InlineDatum(cont),
        reference_script: None,
        ..
      }
    = out
  let expected: Data = StakePositionDatum {
    owner: datum.owner,
    delegatee: datum.delegatee,
    locks: list.concat(prune_expired(datum.locks, now), [new_lock]),
  }
  and {
    is_authorized(vote_auth(datum), extra_signatories, withdrawals),
    proposal.status == ProposalStatus.Voting,
    in_stake >= proposal.thresholds.vote,
    !has_proposal(datum.locks, proposal_id),
    upper <= unlock,
    cont == expected,
    assets.match(out_value, own_value, >=),
    quantity_of(mint, settings.vote_validator, token_name_from_ref(own_ref)) == 1,
  }
}

/// The credential authorized to co-sign/vote: the delegatee if set, else the owner.
fn vote_auth(datum: StakePositionDatum) -> Credential {
  when datum.delegatee is {
    Some(d) -> d
    None -> datum.owner
  }
}

fn proposal_datum(
  inputs: List<Input>,
  policy: PolicyId,
  proposal_id: AssetName,
) -> ProposalDatum {
  let input = list.expect_find(
    inputs,
    fn(input) { has_nft(input.output.value, policy, proposal_id) },
  )
  expect InlineDatum(d) = input.output.datum
  expect pd: ProposalDatum = d
  pd
}
