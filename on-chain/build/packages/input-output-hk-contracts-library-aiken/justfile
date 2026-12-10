# Task runner: every command CI runs is a recipe here, so local runs and CI
# cannot drift. Needs aiken (v1.1.24, see aiken.toml) and node (see .nvmrc).

set shell := ["bash", "-uc"]

default:
    @just --list

# Rewrite formatting in place.
fmt:
    aiken fmt

# Check formatting without writing.
fmt-check:
    aiken fmt --check

# PR-strength tests: aiken check + property label coverage.
check: (pbt-coverage "100")

# Nightly-strength property tests, as .github/workflows/pbt-nightly.yml runs.
pbt: (pbt-coverage "1000")

# aiken check at `samples`; fail on a failed test or an unreached property label.
pbt-coverage samples="100":
    #!/usr/bin/env bash
    set -uo pipefail
    report=build/test-report.json
    mkdir -p build
    aiken check --max-success={{samples}} > "$report"
    status=$?
    node scripts/pbt-coverage.mjs "$report" || status=1
    exit $status

# Generate the HTML API docs under docs/.
docs:
    aiken docs

# Everything the PR CI workflow runs.
ci: fmt-check check docs
