# Deployment

Status: **deployed and exercised on Cardano preprod** (10 Dec 2026). The
full TailVest flow — score a token, anchor the attestation, lock vesting,
watch a claim get blocked below the threshold, then claim through a gate
the score clears — was executed against preprod with the transactions
below. Explorer links use the preprod CardanoScan.

## Scripts (preprod)

- Network: Cardano preprod (Koios `https://preprod.koios.rest/api/v1`)
- Linear vesting (ContractsLibrary): script hash
  `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1`, address
  `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq`
- Attestation policy (parameterised by the agent key): policy ID
  `623b8055219eeec35652ae75fb514e7b132b5f5f9e57aac9f8ccdfa6`
- Score gate, threshold 60: script hash
  `f856adf603276d7a39befe733a717a4d091964469d4f658606db6f30`, stake address
  `stake_test17ru9dt0kqvnk673ehml8xwn30fxsjxtyg6w57evxqmdk7vq8f9p5k`
- Score gate, threshold 10: script hash
  `e1cfb514c8b8cc88ac4eed69799fe1620e04cbff27f2dde0b790ef97`, stake address
  `stake_test17rsuldg5ezuvez9vfmkkj7vlu93qupxtlunl9h0qk7gwl9cez4zku`

## Demo token

`TAIL` (name hex `5441494c`) under the one-signature native policy
`10b27219c8647da0d54c5c45604c864bf118e2d6d22aef21b4ebd174`, minted for the
demo: [mint tx](https://preprod.cardanoscan.io/transaction/fba531b60e9f93dac4acb763f3f31fa4e5f20084df0f56cdf8f8de1ba1d4cd07).

## Evidence transactions

1. **Score + attestation.** The scout scored TAIL at **15/100 (AVOID)** —
   a brand-new, single-holder token — and the agent anchored the brief
   (SHA-256 `142753b396c39fabbdaaf5e08f296553c908fb44528c4e47d7b70f94f7c3523b`):
   [attestation mint](https://preprod.cardanoscan.io/transaction/b038bde893c1c073a857c4c6a92888337cc14935847378ce54e6f3aa20ad668e).
2. **Strict gate (threshold 60) — claim blocked.**
   [Gate registration](https://preprod.cardanoscan.io/transaction/5dfb7a4769682f58347e1551051fd811318cf670bdcc26b931da0a87b598a708),
   [vesting lock of 1,000,000 TAIL](https://preprod.cardanoscan.io/transaction/033584f2a6c7909b54c1f002062104a6656606395053d64c56f21bdcabd91cb5).
   A claim attempt then failed at script evaluation — the score gate
   rejected it (score 15 < threshold 60) and no transaction was submitted.
   The 1,000,000 TAIL remain locked behind the strict gate.
3. **Lenient gate (threshold 10) — claims succeed.**
   [Gate registration](https://preprod.cardanoscan.io/transaction/c867a9751f5bfafd39eb8d26d9cf210066758a3260e6aa3f5c4f81b75cdbd4dd),
   [vesting lock of 2,000,000 TAIL over 600 s](https://preprod.cardanoscan.io/transaction/c37a62ab24e137663286a01598986862cd4ccfe8ed6323212c0322b27862a095),
   [partial claim: 390,000 vested, continuation locked](https://preprod.cardanoscan.io/transaction/1637674297270da624c0acbb94eb315b8f813460cf4bfd87e1143d29e19005cf),
   [full claim at schedule end: 2,000,000 / 2,000,000](https://preprod.cardanoscan.io/transaction/5ca153b5dfd7fc29cdf6a4544cd74dfc3ed7c21b3a10690807790be541115e17).

## How to reproduce

```sh
just build
cp off-chain/.env.example off-chain/.env.local   # fill in the three mnemonics
just -f off-chain/Justfile scout-scan <policy> <nameHex>
just -f off-chain/Justfile gate-register <policy> <nameHex>
just -f off-chain/Justfile vest-lock <policy> <nameHex> <amount> <durationSec>
just -f off-chain/Justfile scout-attest <policy> <nameHex>
just -f off-chain/Justfile vest-claim
```

`off-chain/scripts/preprod-setup.ts` recreates the demo wallets and token
(funds role wallets from the agent, mints TAIL to the locker).
