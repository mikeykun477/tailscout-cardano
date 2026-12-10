//// Proposal lifecycle spend rules: cosign, draft acceptance/rejection,
//// voting-stage transitions, tally and end. See `docs/dao/spec.md` §3.d and
//// §5.g–§5.n.
////
//// The proposal validator's own hash is the proposal NFT policy id, so the
//// UTxO carries one NFT under `own_hash`. The validator wrapper dispatches the
//// redeemer to the matching function below.
////
//// > [!CAUTION]
//// > Continuing actions resolve the continuation as the **first** output at
//// > the proposal's address and only require it to keep the NFT: its lovelace
//// > is not compared with the input's. Most transitions are permissionless,
//// > so whoever submits one can take any lovelace above the minimum UTxO;
//// > `RejectDraft` and `EndProposal` release the whole UTxO. Only **one
//// > proposal per address** can continue in a transaction.

use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use cardano/address.{Address, Script}
use cardano/assets.{
  AssetName, PolicyId, from_asset, has_any_nft, match, quantity_of,
}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, resolve_input,
}
use contracts_library/dao/proposal/winner.{winner}
use contracts_library/dao/types.{
  CosignProposal, ProposalDatum, ProposalStatus, StakeRedeemer, TallyVote,
  VoteDatum, VoteRedeemer,
}
use contracts_library/dao/utils.{
  find_continuation_output, find_input_by_policy, get_unique_token_name,
  spend_redeemer,
}

/// Resolve the proposal's identity: its address, policy id, and NFT name.
fn proposal_own(
  self: Transaction,
  own_ref: OutputReference,
) -> (Address, PolicyId, AssetName) {
  let own_input = resolve_input(self.inputs, own_ref)
  let own_addr = own_input.address
  expect Script(own_hash) = own_addr.payment_credential
  let p_id = get_unique_token_name(own_input.value, own_hash)
  (own_addr, own_hash, p_id)
}

/// `Cosign`: a stake position spent with `CosignProposal` adds its stake to a
/// draft's cosigning total, before the draft phase ends.
///
/// > [!CAUTION]
/// > Only the **first** input holding a token under `stake_policy` is counted.
/// > Other positions cosigning in the same transaction are locked by their
/// > own validator but not added to `cosigning_stake`.
pub fn validate_cosign(
  stake_policy: PolicyId,
  staked_token_policy: PolicyId,
  staked_token_name: AssetName,
  datum: ProposalDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (own_addr, own_hash, p_id) = proposal_own(self, own_ref)
  let Transaction { inputs, outputs, validity_range, .. } = self
  expect ProposalStatus.Draft { cosigning_stake: n } = datum.status
  expect Finite(upper) = validity_range.upper_bound.bound_type
  let cont = continuation_datum(outputs, own_addr, own_hash, p_id)
  let stake_input = find_input_by_policy(inputs, stake_policy)
  let s = quantity_of(
    stake_input.output.value,
    staked_token_policy,
    staked_token_name,
  )
  let cosigning = {
    expect action: StakeRedeemer = spend_redeemer(
      self,
      stake_input.output_reference,
    )
    action == CosignProposal { proposal_id: p_id }
  }
  and {
    cosigning,
    s >= datum.thresholds.cosign,
    upper <= datum.start_time + datum.timing_config.draft_length,
    cont.status == ProposalStatus.Draft { cosigning_stake: n + s },
    immutables_ok(cont, datum),
  }
}

/// `AcceptDraft`: a draft whose cosigning stake reached the `accept` threshold
/// moves to `Voting`, before the draft phase ends.
pub fn validate_accept_draft(
  datum: ProposalDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (own_addr, own_hash, p_id) = proposal_own(self, own_ref)
  let Transaction { outputs, validity_range, .. } = self
  expect ProposalStatus.Draft { cosigning_stake: n } = datum.status
  expect Finite(upper) = validity_range.upper_bound.bound_type
  let cont = continuation_datum(outputs, own_addr, own_hash, p_id)
  let draft_end = datum.start_time + datum.timing_config.draft_length
  and {
    n >= datum.thresholds.accept,
    upper <= draft_end,
    cont.status == ProposalStatus.Voting,
    immutables_ok(cont, datum),
  }
}

/// `RejectDraft`: a draft still pending once the draft phase is over is
/// closed, burning its NFT.
pub fn validate_reject_draft(
  datum: ProposalDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (_, own_hash, p_id) = proposal_own(self, own_ref)
  let Transaction { mint, validity_range, .. } = self
  expect ProposalStatus.Draft { .. } = datum.status
  expect Finite(lower) = validity_range.lower_bound.bound_type
  let draft_end = datum.start_time + datum.timing_config.draft_length
  and {
    lower >= draft_end,
    quantity_of(mint, own_hash, p_id) == -1,
  }
}

/// `EndVotingStage`: once the voting phase is over, the proposal moves to
/// `Tally` with every option's count at zero.
pub fn validate_end_voting_stage(
  datum: ProposalDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (own_addr, own_hash, p_id) = proposal_own(self, own_ref)
  let Transaction { outputs, validity_range, .. } = self
  expect ProposalStatus.Voting = datum.status
  expect Finite(lower) = validity_range.lower_bound.bound_type
  let cont = continuation_datum(outputs, own_addr, own_hash, p_id)
  let voting_end = datum.start_time + datum.timing_config.draft_length + datum.timing_config.voting_length
  and {
    lower >= voting_end,
    cont.status == ProposalStatus.Tally {
      votes: list.repeat(0, list.length(datum.results)),
    },
    immutables_ok(cont, datum),
  }
}

/// `TallyVotes`: votes for this proposal spent with `TallyVote` are added to
/// the running tally and their NFTs burned, before the tally phase ends.
///
/// > [!WARNING]
/// > The number of distinct vote tokens minted or burned in the transaction
/// > must equal the votes counted for this proposal, and at least one vote is
/// > required: tally **one proposal per transaction**, with no vote `Cancel`
/// > mixed in, or the tally is rejected.
pub fn validate_tally_votes(
  vote_policy: PolicyId,
  datum: ProposalDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (own_addr, own_hash, p_id) = proposal_own(self, own_ref)
  let Transaction { inputs, outputs, mint, validity_range, .. } = self
  expect ProposalStatus.Tally { votes } = datum.status
  expect Finite(upper) = validity_range.upper_bound.bound_type
  let cont = continuation_datum(outputs, own_addr, own_hash, p_id)
  let (counted, vote_count) = fold_votes(self, vote_policy, p_id, inputs, votes)
  let burned = mint |> assets.tokens(vote_policy) |> dict.to_pairs()
  let tally_end = datum.start_time + datum.timing_config.draft_length + datum.timing_config.voting_length + datum.timing_config.tally_length
  and {
    upper <= tally_end,
    // every consumed vote's NFT is burned; the number of burns must match
    // the votes counted for this proposal so none slip through (each vote
    // validator enforces its own lovelace refund)
    vote_count > 0,
    list.length(burned) == vote_count,
    cont.status == ProposalStatus.Tally { votes: counted },
    immutables_ok(cont, datum),
  }
}

/// `EndProposal`: once the tally phase is over, the poll is closed and its NFT
/// burned; `declared` must match the winner computed from the tally.
///
/// > [!WARNING]
/// > When a winner reaches the `execute` threshold, its effect script's
/// > withdraw-0 **must** be in the transaction. A winning effect whose stake
/// > credential is not registered makes the proposal **impossible to end**.
pub fn validate_end_proposal(
  declared: Option<ScriptHash>,
  datum: ProposalDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let (_, own_hash, p_id) = proposal_own(self, own_ref)
  let Transaction { mint, validity_range, .. } = self
  expect ProposalStatus.Tally { votes } = datum.status
  expect Finite(lower) = validity_range.lower_bound.bound_type
  let tally_end = datum.start_time + datum.timing_config.draft_length + datum.timing_config.voting_length + datum.timing_config.tally_length
  let time_ok = lower >= tally_end
  let burned = quantity_of(mint, own_hash, p_id) == -1
  // the redeemer declares the winner; the declaration must match the tally:
  // the effect bound to the strict winner above the `execute` threshold, or
  // `None` when no outcome qualifies for execution. A declared effect must
  // run as its withdraw-0; guarding losers against executing is each
  // candidate's own job (the `am_i_the_winner` library), not the proposal's.
  let expected = when winner(votes) is {
    Some((option, tally_votes)) ->
      if tally_votes >= datum.thresholds.execute {
        list.at(datum.results, option)
      } else {
        None
      }
    None -> None
  }
  let execution = declared == expected && when declared is {
    Some(effect) -> pairs.has_key(self.withdrawals, Script(effect))
    None -> True
  }
  and {
    time_ok,
    burned,
    execution,
  }
}

/// The continuing proposal output: verifies the NFT is preserved and returns
/// its datum.
fn continuation_datum(
  outputs: List<Output>,
  own_addr: Address,
  own_hash: PolicyId,
  p_id: AssetName,
) -> ProposalDatum {
  let out = find_continuation_output(outputs, own_addr)
  expect Output { value, datum: InlineDatum(d), reference_script: None, .. } = out
  expect match(value, from_asset(own_hash, p_id, 1), >=)
  expect cd: ProposalDatum = d
  cd
}

/// Immutable proposal fields must be preserved across a status transition.
fn immutables_ok(cont: ProposalDatum, datum: ProposalDatum) -> Bool {
  and {
    cont.thresholds == datum.thresholds,
    cont.timing_config == datum.timing_config,
    cont.start_time == datum.start_time,
    cont.results == datum.results,
  }
}

/// Fold the transaction inputs once: each consumed vote is decoded exactly
/// once, then (if it belongs to this proposal) tallied and counted. Returns (tally, vote_count).
fn fold_votes(
  self: Transaction,
  vote_policy: PolicyId,
  p_id: AssetName,
  inputs: List<Input>,
  prior: List<Int>,
) -> (List<Int>, Int) {
  list.reduce(
    inputs,
    (prior, 0),
    fn(acc, input) {
      let (tally, count) = acc
      if has_any_nft(input.output.value, vote_policy) {
        expect InlineDatum(d) = input.output.datum
        expect vote: VoteDatum = d
        if vote.proposal == p_id {
          expect action: VoteRedeemer = spend_redeemer(
            self,
            input.output_reference,
          )
          expect TallyVote { .. } = action
          (upsert(tally, vote.voted_option, vote.stake), count + 1)
        } else {
          acc
        }
      } else {
        acc
      }
    },
  )
}

/// Add `weight` to the vote total at index `option`, leaving other entries
/// untouched. Out-of-range options are ignored.
fn upsert(votes: List<Int>, option: Int, weight: Int) -> List<Int> {
  list.indexed_map(
    votes,
    fn(index, total) {
      if index == option {
        total + weight
      } else {
        total
      }
    },
  )
}
