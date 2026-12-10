# TailVest protocol

> Score-gated linear vesting for Cardano token launches: a token's vested
> tranches unlock only while a fresh TailScout risk attestation rates the
> token at or above a threshold chosen at lock time.

## Overview

**TailScout** scores Cardano native tokens from public on-chain data (Koios)
and publishes an evidence brief per score. The **scoring agent** anchors a
score on-chain as an *attestation*: a token minted under the
`attestation_policy` minting policy, held in a UTxO whose inline datum
carries the score, the SHA-256 of the brief, and an expiry.

**TailVest** locks launch tokens in the ContractsLibrary *linear vesting*
contract with the **score gate** — a withdraw validator — as the vesting
beneficiary credential. A claim then needs the gate's withdraw-0 approval,
which the gate grants only when the beneficiary key co-signs, a gated vesting
UTxO is being spent, and a reference input carries a fresh attestation for
the vested token scoring at or above the gate's threshold. If the token's
on-chain health drops below the threshold, further tranches simply cannot
unlock until a new attestation clears the bar again; the locker can still
recover the remainder after the recovery time.

## Actors

| Actor | Role |
|---|---|
| Scoring agent | Runs TailScout, publishes briefs, mints/burns attestations. Its payment key hash parameterises the attestation policy; only it can issue or revoke. |
| Locker | Locks tokens under vesting terms (schedule, threshold via the gate). Recovers the remainder after `recovery_time` via Cancel. |
| Beneficiary | The real recipient key. Co-signs every claim (the gate requires its signature) and receives the vested tranches. |
| Anyone | Can verify a score from its brief (the brief hash is on-chain) and can submit a claim transaction, but only the beneficiary's signature makes it valid. |

## Assets

- **Attestation token**: one native token per attestation, under
  `attestation_policy(agent)`. Its asset name is the first 29 bytes of
  SHA-256(`token_policy ++ token_name`) of the scored token — the on-chain
  `attestation_name` computes `bytearray.slice(sha2_256(...), 0, 28)` and
  Aiken's `slice` end index is inclusive, so the compiled script yields 29
  bytes (the on-chain comment says 28; the script is authoritative). The
  name cryptographically binds an attestation to one token identity. The
  token sits at the agent's address with an inline `AttestationDatum`.
- **Vested token**: the launch token locked in the vesting UTxO (plus the
  min-ada the UTxO needs to exist).
- **Vesting UTxO**: value at the `linear_vesting` script address with an
  inline `VestingDatum` whose `beneficiary` is the score-gate script
  credential.

## Validators

### `attestation_policy` (minting policy)

Parameter: `agent: VerificationKeyHash` — the scoring agent's payment key.

Redeemer: `Action = Mint | Burn` (constructors 0 and 1).

Rules (both actions): the agent key must be among the transaction's
signatories, and exactly one asset name under this policy is minted/burned.

| Redeemer | Must hold |
|---|---|
| `Mint` | Amount is exactly +1, and some output at the agent's payment credential holds that token with an inline `AttestationDatum` that is well-formed (score 0–100, `expires_at > issued_at`, 32-byte `brief_hash`) and whose `(token_policy, token_name)` hashes to the minted asset name. |
| `Burn` | Amount is exactly −1 (the agent's revocation path). |

`AttestationDatum = { token_policy, token_name, score, brief_hash,
issued_at, expires_at }` (times in POSIX ms), encoded as constructor 0 with
fields in that order.

### `linear_vesting` (spending validator)

The ContractsLibrary linear-vesting reference validator, used as-is (the
library's "Use" layer): a thin wrapper dispatching `Claim`/`Cancel` to
`contracts_library/vesting/linear.ak`. Its script hash is
`22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1`; the off-chain
`@contracts-library/meshjs` builders pin the same script, and the test suite
asserts the blueprint and library hashes agree.

Datum: `VestingDatum { beneficiary, locker, vesting, start_time, end_time,
recovery_time }` (POSIX ms), where `vesting` is the original bundle
(`VestedAsset { policy, name, total }` list, keys strictly ascending).
Redeemer: `Claim` (0) or `Cancel` (1).

- **Claim**: the beneficiary credential must be satisfied (key signature, or
  a script credential invoked via withdraw-0); the schedule must satisfy
  `start_time < end_time`; "now" is the validity range's finite lower bound;
  the amount released per asset is at most
  `total × (now − start) / (end − start)` (floored, full at `end_time`);
  before `end_time`, continuing outputs at the same full address with the
  same inline datum must each hold the full unvested remainder (one per
  spent instance).
- **Cancel**: the locker credential must be satisfied,
  `start_time < end_time < recovery_time`, and the validity range must lie
  entirely after `recovery_time`. No output is constrained: the locker
  recovers everything that remains, including vested-but-unclaimed value.

Locks must use an **inline** datum with `start_time < end_time <
recovery_time`; a datum hash or malformed schedule can lock funds
permanently (the off-chain lock builder rejects both).

### `score_gate` (withdraw + publish validator)

Parameters: `attestation_policy: PolicyId`, `threshold: Int`,
`token_policy: PolicyId`, `token_name: AssetName`,
`beneficiary: VerificationKeyHash`, `vesting_script: ByteArray` (the
linear-vesting script hash). One gate instance is bound to one token, one
threshold, and one beneficiary key.

**Withdraw** (the withdraw-0 approval a claim needs; redeemer is ignored
`Data`). All of the following must hold:

1. `beneficiary` is among the transaction's signatories — the vesting
   contract lets claimed value go anywhere, so the beneficiary's own
   signature ties the payout to the beneficiary.
2. The validity range has a finite lower bound `now` (the same "now"
   convention the vesting contract uses; an unbounded range can never prove
   freshness).
3. At least one spent input is a vesting UTxO: payment credential
   `Script(vesting_script)` with an inline `VestingDatum` whose beneficiary
   is `Script(own_hash)` — the gate cannot be invoked for unrelated work.
4. Some reference input holds exactly 1 attestation token named
   `attestation_name(token_policy, token_name)` under `attestation_policy`,
   with a well-formed inline `AttestationDatum` for that token, with
   `score ≥ threshold`, `issued_at ≤ now`, and `expires_at > now`.

**Publish**: accepts `RegisterCredential` and `UnregisterCredential`
certificates for its own stake credential when `0 ≤ threshold ≤ 100`, and
refuses everything else. Registration (Conway certificate with deposit) is
required once per gate before any withdrawal can run.

## Transactions

### Attest (agent)

| | |
|---|---|
| Inputs | Agent funding UTxOs (existing attestation UTxOs are excluded from selection). |
| Mint | +1 `attestation_name(token)` under `attestation_policy(agent)`, redeemer `Mint`. |
| Outputs | 2 ADA + the attestation token to the agent's address, inline `AttestationDatum`. |
| Signatories | Agent (required). Validity from `issued_at`. |

Burn is symmetric: spend the attestation UTxO, mint −1 with redeemer `Burn`.

### Register gate (any payer)

| | |
|---|---|
| Certificates | `RegisterCredential` for the gate script credential (deposit = `keyDeposit`), witnessed by the gate's `publish` handler. |

### Lock (locker)

| | |
|---|---|
| Inputs | Locker funding UTxOs (must hold the vested token). |
| Outputs | The bundle (ada floored to min-ada) at the `linear_vesting` address, inline `VestingDatum { beneficiary: Script(gate), locker: VerificationKey(locker), … }`. No script runs. |

### Claim (beneficiary)

| | |
|---|---|
| Inputs | The vesting UTxO (redeemer `Claim`); beneficiary funding/collateral. |
| Reference inputs | The attestation UTxO (fresh, passing). |
| Withdrawals | 0 lovelace from the gate's reward account (runs `score_gate.withdraw`). |
| Signatories | Beneficiary (required signer). |
| Validity | Finite lower bound `now` — the vesting/freshness clock. |
| Outputs | The vested tranche to the beneficiary (change); before `end_time`, a continuation at the vesting address with the same datum holding the unvested remainder. |

### Cancel (locker)

| | |
|---|---|
| Inputs | The vesting UTxO (redeemer `Cancel`); locker funding. |
| Validity | Entirely after `recovery_time`. |
| Outputs | The full remainder to the locker (change). No continuation. |

## Scoring methodology (`tailscout-score-v1`)

Computed by the off-chain scout from Koios data only (`asset_info`,
`asset_addresses`, `asset_txs`, `tip`); "now" is the tip's block time, so a
scan is reproducible from chain state. Five subscores (0–100):

| Subscore | Weight | Definition |
|---|---:|---|
| Holder breadth | 25% | `100 × min(1, log10(1 + holders) / 3)` — holders aggregated by stake address when known; 999 holders → 100. |
| Concentration | 25% | `100 × (1 − top-holder share of total supply)`. |
| Tx activity trend | 20% | `100 × (0.6 × min(1, txs30d/30) + 0.4 × min(1, ((txs30d+1)/(txsPrev30d+1))/2))` over the last vs prior 30 days. |
| Asset age | 15% | `100 × min(1, ageDays / 90)` since first mint (`creation_time`). |
| Metadata completeness | 15% | name 25, ticker 15, description 20, url 15, logo/image 15, any recognised metadata 10 — searched across token-registry, CIP-68, and CIP-25 (label 721) metadata. |

Composite = weighted sum, rounded. Verdict bands: ≥70 `PAPER_BUY`, 45–69
`WATCH`, <45 `AVOID`. The evidence brief (canonical JSON: token, chain time,
subscores, weights, metrics, sampling caps) is rendered as Markdown for
humans; its SHA-256 is the `brief_hash` anchored in the attestation datum.
Holder reads cap at 5,000 rows and tx reads at the newest 1,000; the brief
records when a cap was hit (metrics are then lower bounds).

## Invariants

1. **Attestation authenticity.** Only the agent key can mint or burn
   attestations, and a minted attestation's datum must name the token its
   asset name is bound to. No one can forge or transplant a score.
2. **Gate binding.** A claim releases value only if the gate named in the
   vesting datum approves, and the gate approves only for its own token,
   threshold, beneficiary, and vesting script — all fixed as script
   parameters at lock time, never read from a datum or redeemer.
3. **Freshness.** An attestation unlocks claims only inside
   `[issued_at, expires_at)` at the transaction's validity lower bound. A
   stale score never unlocks vesting.
4. **Schedule integrity** (inherited from ContractsLibrary): claims release
   at most the linearly vested amount; unvested remainders stay locked in
   continuations that reproduce the datum verbatim; instances cannot merge.
5. **Beneficiary binding.** Every claim carries the beneficiary key's
   signature, so claimed value is released only with the beneficiary's
   consent, to outputs the beneficiary's transaction chooses.
6. **Recovery.** After `recovery_time` the locker can always recover the
   remainder, whatever the token's score — a permanently failing token
   cannot trap the locker's funds forever (it can only delay the
   beneficiary's tranches until recovery).
7. **Score verifiability.** `brief_hash` binds each attestation to the exact
   published brief; anyone can recompute the score from the brief's metrics
   and check it against the datum.

## Trust assumptions and limits

- The scoring agent is trusted for the *truth* of a score (it can mint a
  wrong one), but not for custody: it cannot move vested funds, change a
  gate's threshold, or attest for a token under a name bound to another.
  Verifiability (invariant 7) makes a wrong score publicly detectable, and
  the burn path revokes it. A production deployment would decentralise the
  agent (e.g. a multisig or staked scorer set); the policy parameter is the
  seam.
- The gate reads the attestation from a reference input the claim provides;
  it checks the token, datum, score, and freshness, but the attestation UTxO
  remains spendable by the agent (burning it revokes future claims that
  would reference it).
- Value locked beyond the datum's scheduled totals is not
  schedule-protected (library semantics); the lock builder rejects it
  unless explicitly opted in.
- Scores are only as good as Koios' indexed data and the methodology above;
  they are a risk signal, not investment advice. `PAPER_BUY` means "passes
  the published heuristics", nothing more.

## Implementation

- Validators: `on-chain/` (Aiken) — `attestation_policy.ak`, `score_gate.ak`,
  `linear_vesting.ak`, shared types in `lib/tailvest_types.ak`.
- Compiled validators: `blueprint/plutus.json` (CIP-57 blueprint).
- Transactions and scoring: `off-chain/` (MeshJS + `@contracts-library/meshjs`
  vesting builders; Koios client in `src/scout/`).
- End-to-end proof: `off-chain/src/tailvest.integration.test.ts` on the Yaci
  devnet (`just test`).
