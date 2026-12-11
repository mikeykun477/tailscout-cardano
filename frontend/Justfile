# TailVest frontend — static dApp page (read-only Koios + CIP-30 connect).
# Component contract: build/test/clean terminate; dev serves locally.

default:
    @just --list

# Assemble the static site into dist/ (what GitHub Pages publishes).
build:
    @echo '▶ frontend · building · static site'
    rm -rf dist
    mkdir -p dist
    cp index.html style.css config.js app.js dist/
    @echo '✓ frontend/dist ready'

# Syntax-check the JS and verify every referenced asset exists.
test:
    @echo '▶ frontend · testing'
    node --check config.js
    node --check app.js
    @for f in index.html style.css config.js app.js; do test -f $f || { echo "missing $f"; exit 1; }; done
    @echo '✓ frontend checks passed'

clean:
    rm -rf dist

# Serve the page locally for development (per-component dev mode).
dev:
    @echo 'TailVest frontend at http://localhost:5173'
    python3 -m http.server 5173
