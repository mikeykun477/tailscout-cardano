# Deployment

Status: **preprod deployment pending.** The validators are built and the
full flow (register gate → lock → attest → gated claim → cancel) is proven
end-to-end on a local Yaci devnet by `just test`; the preprod run with
transaction links will be recorded here once it is executed.

## What will be recorded

- Network: Cardano preprod (Koios `https://preprod.koios.rest/api/v1`)
- Script hashes: `attestation_policy(agent)`, `score_gate(...)`,
  `linear_vesting` (from `blueprint/plutus.json`)
- Transactions: gate stake registration, vesting lock, attestation mint,
  gated partial claim, full claim — each with its preprod explorer link

## How to reproduce

```sh
just build
cp off-chain/.env.example off-chain/.env   # fill in the three mnemonics
just -f off-chain/Justfile scout-scan <policy> <nameHex>
just -f off-chain/Justfile gate-register <policy> <nameHex>
just -f off-chain/Justfile vest-lock <policy> <nameHex> <amount> <durationSec>
just -f off-chain/Justfile scout-attest <policy> <nameHex>
just -f off-chain/Justfile vest-claim
```
