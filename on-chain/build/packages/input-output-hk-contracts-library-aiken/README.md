# contracts-library-aiken

[![CI](https://github.com/input-output-hk/contracts-library-aiken/actions/workflows/ci.yml/badge.svg)](https://github.com/input-output-hk/contracts-library-aiken/actions/workflows/ci.yml)

**_Reusable, parameterized on-chain validation logic for Cardano, as an Aiken package._**

This is the on-chain library of [ContractsLibrary](https://github.com/input-output-hk/contracts-library). It holds the validation predicates for each contract, written so they avoid global assumptions about transaction shape and compose freely in shared transactions.

The reference validators, off-chain builders (MeshJS, Tx3), specs and formal proofs live in [contracts-library](https://github.com/input-output-hk/contracts-library), which consumes this package. Comments here that cite `docs/<contract>/spec.md` refer to that repository.

> **Status: pre-release.** No contract here has been audited. Versions below `1.0.0` may change behavior and script hashes between minor releases.

## Install

Add the package to your `aiken.toml`, pinned to a release tag:

```toml
[[dependencies]]
name = "aiken-lang/stdlib"
version = "v4.0.0"
source = "github"

[[dependencies]]
name = "input-output-hk/contracts-library-aiken"
version = "v0.2.0"
source = "github"
```

The package does not re-export its own `aiken-lang/stdlib` dependency, so your
project must depend on it directly — a project created with `aiken new` already
does. Without it, `aiken build` fails with an `unknown module` error.

Then run `aiken packages fetch` (or just `aiken build`).

## Usage

Every module lives under `contracts_library/`:

```aiken
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestingDatum, VestingRedeemer}
```

Wrap the predicates in your own validator, or compose them with other logic. The reference validators in [`contracts-library/onchain/validators`](https://github.com/input-output-hk/contracts-library/tree/main/onchain/validators) show the intended wiring.

## Modules

| Contract | Modules | Spec |
|---|---|---|
| Linear vesting | `contracts_library/vesting/*` | [spec](https://github.com/input-output-hk/contracts-library/blob/main/docs/vesting/spec.md) |
| DAO | `contracts_library/dao/*` | [spec](https://github.com/input-output-hk/contracts-library/blob/main/docs/dao/spec.md) |
| Settings | `contracts_library/settings/*` | [spec](https://github.com/input-output-hk/contracts-library/blob/main/docs/settings/spec.md) |
| Smart wallet | `contracts_library/smart_wallet/*` | [spec](https://github.com/input-output-hk/contracts-library/blob/main/docs/smart-wallet/spec.md) |
| Event-triggered assets (CIP-113) | `contracts_library/event_triggered/*` | [spec](https://github.com/input-output-hk/contracts-library/blob/main/docs/event-triggered-assets/spec.md) |
| Upgradeability | `contracts_library/upgradeability/*` | [spec](https://github.com/input-output-hk/contracts-library/blob/main/docs/upgradeability/spec.md) |
| Shared helpers | `contracts_library/authorization`, `contracts_library/withdraw_zero` | |

## Development

```sh
just check      # aiken check + property label coverage (100 samples)
just pbt        # same at 1,000 samples, as the nightly job runs
just fmt-check  # aiken fmt --check
just docs       # HTML API docs under docs/
```

Tests live next to the code they cover in `*.test.ak` files. See the property-testing conventions in the [contracts-library on-chain README](https://github.com/input-output-hk/contracts-library/blob/main/onchain/README.md#property-based-tests).

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[Apache-2.0](LICENSE)
