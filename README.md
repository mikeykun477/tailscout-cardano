# tailscout-cardano — TailVest

**Score-gated linear vesting for Cardano token launches.** TailScout scores
Cardano native tokens from public on-chain data (Koios) and publishes an
evidence brief per score. The scoring agent anchors a score on-chain as an
*attestation*. TailVest locks launch tokens in the ContractsLibrary linear
vesting contract with a **score gate** as beneficiary: vested tranches unlock
only while a fresh attestation rates the token at or above the threshold
chosen at lock time. If the token's on-chain health drops, tranches pause —
they resume when a new attestation clears the bar, and the locker can always
recover the remainder after the recovery time.

Built for the Cardano DevX hackathon (alwaystrue × IOG) on a
[cardano-init](https://github.com/input-output-hk/cardano-init) scaffold
(Aiken + MeshJS + Yaci DevKit + ContractsLibrary). Full protocol
specification: [`spec/tailvest.md`](spec/tailvest.md).

**Team:** TailVest (solo) — Mikey (mikeykun477@gmail.com). Pitch:
[`docs/TailVest-Pitch.pdf`](docs/TailVest-Pitch.pdf).

## How it works

```
Koios ──▶ TailScout scout ──▶ score 0–100 + evidence brief (SHA-256)
                                    │
              agent mints attestation (inline datum: score, brief hash, expiry)
                                    │
locker ──▶ linear vesting UTxO, beneficiary = score-gate script credential
                                    │
beneficiary claim ──▶ gate withdraw-0 checks: beneficiary signature +
                      gated vesting input + fresh attestation ≥ threshold
                      (reference input) ──▶ tranche released, remainder re-locked
```

- **On-chain** (`on-chain/`, Aiken): `attestation_policy` (agent-only mint,
  token name bound to the scored token), `score_gate` (withdraw/publish),
  `linear_vesting` (ContractsLibrary reference validator, used as-is).
- **Off-chain** (`off-chain/`, MeshJS): Koios client + deterministic scoring
  engine (`tailscout-score-v1`), attestation mint/burn, vesting
  lock/claim/cancel via `@contracts-library/meshjs`, and a CLI.
- **Devnet** (`devnet/`, Yaci DevKit): ephemeral chain for the end-to-end
  test — mint a demo token, register the gate, lock, prove claims fail
  without/below-threshold attestations, partial-claim, cancel, full-claim.
- **Frontend** (`frontend/`): static dApp page — live preprod launches and
  vesting state via Koios, the anchored token brief, an interactive gate
  simulator mirroring `score_gate`'s reject matrix, a browser scorer for any
  preprod token, a create-vesting command generator, and CIP-30 wallet
  connect. Hosted demo: https://mikeykun477.github.io/tailscout-cardano/

## Quick start

```bash
just build    # on-chain (Aiken → blueprint/plutus.json), off-chain (tsc), frontend
just test     # Aiken checks + off-chain unit tests + Yaci devnet e2e + frontend checks
just frontend # serve the TailVest dApp page at http://localhost:5173
just clean    # remove build artifacts
```

## Using TailVest

Configuration lives in `off-chain/.env.local` (see `off-chain/.env.example`):
`NETWORK` (`preprod` default, or `devnet` with a local Yaci devnet),
`KOIOS_URL`, and the `AGENT_MNEMONIC` / `BENEFICIARY_MNEMONIC` /
`LOCKER_MNEMONIC` throwaway wallets. On public networks transactions go
through the free Koios provider (or Blockfrost when `BLOCKFROST_KEY` is set).

```bash
cd off-chain
just scout-scan <policy> <nameHex>          # score a token, print its brief
just scout-attest <policy> <nameHex>        # score + mint the attestation
just gate-register <policy> <nameHex> 60    # register the gate (once per gate)
just vest-lock <policy> <nameHex> 1000 3600 # lock 1000 tokens, 1 h schedule
just vest-claim                             # claim the vested tranche
just vest-cancel                            # recover after recovery time
```

The same flows are importable as a library (`Attester`, `Vesting`,
`scanToken`, `TailVestScripts` from the package root; environment helpers
behind the `/node` subpath).

## Scoring (`tailscout-score-v1`)

Five subscores from Koios data only, "now" = chain tip block time (so scans
are reproducible): holder breadth 25% (log-scaled), top-holder concentration
25%, 30-day tx activity trend 20%, asset age 15% (linear to 90 days),
metadata completeness 15% (registry/CIP-68/CIP-25 fields). Verdicts: ≥70
`PAPER_BUY`, 45–69 `WATCH`, <45 `AVOID`. The brief's SHA-256 is anchored in
the attestation datum — anyone can recompute the score from the brief and
check it. Details and invariants: [`spec/tailvest.md`](spec/tailvest.md).

## Architecture

```
tailscout-cardano/
├── Justfile                    # Task orchestration (build/test/clean)
├── AGENTS.md                   # Guidance for AI coding agents
├── on-chain/                   # Aiken validators (produces the blueprint)
├── off-chain/                  # MeshJS: scout, attestations, vesting, CLI
├── devnet/                     # Yaci DevKit local chain + integration test
├── blueprint/                  # CIP-57 Plutus blueprint (plutus.json after build)
├── spec/                       # Protocol specification (plain Markdown)
└── README.md
```

Components compose only through `blueprint/plutus.json` and the shared
`.env` connection seam (see `AGENTS.md`). `just -f devnet/Justfile dev`
starts a persistent devnet and publishes `INDEXER_URL` to `.env`; off-chain
commands then target it automatically.

## Deployment

Deployed and exercised on preprod (10 Dec 2026): vesting script
`addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq`,
attestation policy `623b8055219eeec35652ae75fb514e7b132b5f5f9e57aac9f8ccdfa6`.
The demo scored its token 15/100, a threshold-60 gate blocked the claim,
and a threshold-10 gate let partial and full claims through. Full script
addresses, policy IDs and transaction links: [`DEPLOYMENT.md`](DEPLOYMENT.md).

## Trust model

The scoring agent is trusted for the *truth* of a score, not for custody: it
cannot move vested funds or change a gate's terms, and every score is
publicly verifiable against its brief hash. Attestations expire (24 h by
default), so a stale score never unlocks vesting. ContractsLibrary is
pre-release and unaudited; versions are pinned (Aiken package and
`@contracts-library/meshjs` 0.2.0 move together).

## Mainnet path

Run the attestation agent as a production service with scheduled
re-scoring (attestations already expire, so freshness is enforced
on-chain), add DEX pool depth from Minswap/Sundae APIs to the liquidity
signal, and let launch communities govern their own thresholds. The
validators are network-agnostic: the same blueprint deploys to mainnet
with a mainnet agent key and a Blockfrost/Koios mainnet provider in
`.env`.
