# Changelog

This package shares one version with the rest of
[ContractsLibrary](https://github.com/input-output-hk/contracts-library): a
release `v<version>` here is pinned by the reference validators and targeted by
`@contracts-library/meshjs@<version>`. The full release notes for each version
(contracts, SDK, testing) are in the
[contracts-library CHANGELOG](https://github.com/input-output-hk/contracts-library/blob/main/CHANGELOG.md).
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Pre-audit releases are previews. While on 0.x, any change that alters a
compiled script hash of the reference validators is at least a minor bump;
from 1.0 on it is a major bump. A patch release never changes a script hash.

## [Unreleased]

## [0.2.0] - 2026-12-06

No on-chain changes: the compiled scripts are the same as in 0.1.0. This
release keeps the version in step with `@contracts-library/meshjs@0.2.0`.

### Changed

- API docs now flag preconditions with CAUTION and WARNING alerts: CAUTION
  where misuse still validates but enforces less, WARNING where it fails the
  transaction or breaks the protocol. Prose that contradicted them is fixed.
- README and the smart wallet and DAO module docs gained usage warnings.

## [0.1.0] - 2026-11-29

First preview release of the on-chain library, extracted from
`contracts-library/onchain/lib` with its history.

> **Not audited.** Use for evaluation and testnets.

### Added

- Validation predicates and types for six contracts, all under the
  `contracts_library/` namespace:
  - `contracts_library/vesting`: linear vesting.
  - `contracts_library/dao`: proposal, stake and vote logic, stake locks.
  - `contracts_library/settings`: settings NFT mint, spend and reference reads
    (any value or typed values).
  - `contracts_library/smart_wallet`: M-of-N wallet logic and the predicates
    behind its 13 withdraw-0 scripts (spending limits, spending window, fee
    cap, recipient, asset and deposit allow/deny lists, recipient datum check).
  - `contracts_library/event_triggered`: tokenized bond (vault, vault NFT,
    coupons, schedule) and the CIP-113 issuance, transfer and third-party logic.
  - `contracts_library/upgradeability`: registry, delegation, forwarding and
    migration predicates.
- Shared helpers: `contracts_library/authorization` (key or script
  credentials) and `contracts_library/withdraw_zero`.
- Unit and property tests (`aiken-lang/fuzz`), with property-label coverage
  enforced in CI and a nightly 1,000-sample run.
- API docs at <https://input-output-hk.github.io/contracts-library-aiken/>.

### Requirements

- Aiken v1.1.24, Plutus V3.
- `aiken-lang/stdlib` v4.0.0 and `aiken-lang/fuzz` v3.0.0.

[Unreleased]: https://github.com/input-output-hk/contracts-library-aiken/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/input-output-hk/contracts-library-aiken/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/input-output-hk/contracts-library-aiken/releases/tag/v0.1.0
