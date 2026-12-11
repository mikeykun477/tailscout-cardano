// TailVest frontend logic. Read-only against preprod Koios; wallet connect via CIP-30.
// Transaction building stays in the MeshJS off-chain component (see Create vesting).
(function () {
  "use strict";
  var C = window.TAILVEST_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var fmt = function (n) { return Number(n).toLocaleString("en-US"); };
  var txLink = function (hash, label) {
    return '<a href="' + C.explorerTx + hash + '" target="_blank" rel="noopener">' + (label || "view ↗") + "</a>";
  };
  var short = function (h) { return h.slice(0, 10) + "…" + h.slice(-8); };

  // ---------- static content from config ----------
  $("repoLink").href = C.repoUrl;
  $("repoLink2").href = C.repoUrl;
  $("briefHash").textContent = C.snapshot.briefHash;
  $("attestationLink").href = C.explorerTx + C.evidence[1][1];
  $("scoredAt").textContent = "Scored " + new Date(C.snapshot.scoredAt).toUTCString().replace("GMT", "UTC");
  $("scoreValue").textContent = C.snapshot.score;
  $("scoreRing").style.background =
    "conic-gradient(var(--bad) 0 " + C.snapshot.score + "%, var(--bg) " + C.snapshot.score + "% 100%)";

  var subLabels = {
    breadth: "Holder breadth", concentration: "Concentration",
    activity: "Tx activity trend", age: "Asset age", metadata: "Metadata completeness",
  };
  $("subscores").innerHTML = Object.keys(subLabels).map(function (k) {
    var v = C.snapshot.subscores[k];
    return '<div class="subscore"><div class="row"><span>' + subLabels[k] +
      ' <span class="muted">(' + C.snapshot.weights[k] + '%)</span></span><strong>' + v +
      '</strong></div><div class="bar"><div style="width:' + v + '%"></div></div></div>';
  }).join("");

  var m = C.snapshot.metrics;
  $("metricsTable").innerHTML = [
    ["Holders", fmt(m.holders)],
    ["Total supply", fmt(m.totalSupply) + " TAIL"],
    ["Top holder share", m.topHolderShare.toFixed(2) + "% (top 10: " + m.top10Share.toFixed(2) + "%)"],
    ["Transactions", m.txs30d + " in last 30d, " + m.txsPrev30d + " in prior 30d"],
    ["Age", m.ageDays + " days since first mint"],
    ["Metadata fields", m.metadataFields],
    ["Fingerprint", '<span class="mono">' + C.demoToken.fingerprint + "</span>"],
  ].map(function (r) { return "<tr><td>" + r[0] + "</td><td>" + r[1] + "</td></tr>"; }).join("");

  $("launchCards").innerHTML = C.launches.map(function (L) {
    var pct = Math.round((Number(L.claimed) / Number(L.locked)) * 100);
    var badge = L.status === "complete"
      ? '<span class="badge badge-complete">Fully claimed</span>'
      : '<span class="badge badge-blocked">Gate blocked</span>';
    var txs = L.txs.map(function (t) {
      return "<li><span>" + t[0] + '</span><span class="mono">' + short(t[1]) + " · " + txLink(t[1]) + "</span></li>";
    }).join("");
    return '<article class="card"><h3>' + L.title + "</h3>" + badge +
      '<p class="muted">' + L.statusText + "</p>" +
      '<div class="progress"><div style="width:' + pct + '%"></div></div>' +
      '<p class="small muted">Claimed ' + fmt(L.claimed) + " / " + fmt(L.locked) + " TAIL (" + pct + "%) · threshold " + L.threshold + "</p>" +
      '<ul class="txlist">' + txs + "</ul></article>";
  }).join("");

  var contracts = C.contracts;
  $("contractsTable").innerHTML = [
    [contracts.vesting.label, 'hash <span class="mono">' + contracts.vesting.hash + '</span><br/><a href="' + C.explorerAddress + contracts.vesting.address + '" target="_blank" rel="noopener">' + contracts.vesting.address + "</a>"],
    [contracts.attestationPolicy.label, 'policy <span class="mono">' + contracts.attestationPolicy.policyId + "</span>"],
    [contracts.gate60.label, 'hash <span class="mono">' + contracts.gate60.hash + '</span><br/><span class="mono">' + contracts.gate60.stakeAddress + "</span>"],
    [contracts.gate10.label, 'hash <span class="mono">' + contracts.gate10.hash + '</span><br/><span class="mono">' + contracts.gate10.stakeAddress + "</span>"],
    ["Demo token TAIL", 'policy <span class="mono">' + C.demoToken.policyId + '</span> · name <span class="mono">' + C.demoToken.assetNameHex + "</span>"],
  ].map(function (r) { return "<tr><td>" + r[0] + "</td><td>" + r[1] + "</td></tr>"; }).join("");

  $("evidenceList").innerHTML = C.evidence.map(function (e) {
    return "<li><span>" + e[0] + '</span><span class="mono">' + short(e[1]) + " · " + txLink(e[1]) + "</span></li>";
  }).join("");

  // ---------- live chain state (Koios, browser-side) ----------
  function koios(path, body) {
    return fetch(C.koiosUrl + path, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) { if (!r.ok) throw new Error("Koios " + r.status); return r.json(); });
  }
  function setLive(state, text) {
    $("liveDot").className = "live-dot " + state;
    $("liveText").textContent = text;
  }
  Promise.all([
    koios("/tip"),
    koios("/address_utxos", { _addresses: [contracts.vesting.address] }),
  ]).then(function (res) {
    var tip = res[0][0];
    var utxos = res[1] || [];
    var lockedTail = 0;
    utxos.forEach(function (u) {
      (u.asset_list || []).forEach(function (a) {
        if (a.policy_id === C.demoToken.policyId && a.asset_name === C.demoToken.assetNameHex) {
          lockedTail += Number(a.quantity);
        }
      });
    });
    setLive("ok",
      "Preprod live · tip block " + fmt(tip.block_no) + " · vesting address holds " +
      fmt(lockedTail) + " TAIL in " + utxos.length + " UTxO(s) right now (the strict gate's 1,000,000 TAIL, still locked).");
  }).catch(function () {
    setLive("off", "Live Koios fetch unavailable from this browser — showing the verified 10 Dec 2026 preprod snapshot. All transactions below link to CardanoScan.");
  });

  // ---------- gate simulator ----------
  function renderSim() {
    var score = Number($("simScore").value);
    var threshold = Number($("simThreshold").value);
    var fresh = $("simFresh").value;
    $("simScoreLabel").textContent = score;
    var checks = [
      { ok: fresh !== "missing", label: "Attestation present as reference input", why: "no attestation UTxO → gate cannot verify a score" },
      { ok: fresh !== "wrong", label: "Attestation token matches the vested token", why: "attestation is bound to a different policy/name" },
      { ok: fresh !== "expired", label: "Attestation not expired (expires_at > validity lower bound)", why: "stale scores must be re-attested" },
      { ok: score >= threshold, label: "Score " + score + " ≥ threshold " + threshold, why: "score below the tranche threshold" },
      { ok: true, label: "Beneficiary signature + gated vesting input present", why: "withdraw-0 runs only for the real beneficiary claim" },
    ];
    var pass = checks.every(function (c) { return c.ok; });
    var box = $("simResult");
    box.className = "sim-result " + (pass ? "pass" : "fail");
    box.textContent = pass
      ? "✓ CLAIM AUTHORIZED — gate withdraw-0 passes, tranche releases"
      : "✗ CLAIM REJECTED — score gate fails script evaluation, no transaction submitted";
    $("simChecks").innerHTML = checks.map(function (c) {
      return '<li><span class="mark ' + (c.ok ? "ok" : "no") + '">' + (c.ok ? "✓" : "✗") +
        "</span><span>" + c.label + (c.ok ? "" : '<br/><span class="why">' + c.why + "</span>") + "</span></li>";
    }).join("");
  }
  ["simScore", "simThreshold", "simFresh"].forEach(function (id) {
    $(id).addEventListener("input", renderSim);
    $(id).addEventListener("change", renderSim);
  });
  renderSim();

  // ---------- browser scoring (tailscout-score-v1 weights) ----------
  function verdictOf(score) { return score >= 70 ? "PAPER_BUY" : score >= 45 ? "WATCH" : "AVOID"; }
  $("scoreForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var policy = $("scorePolicy").value.trim().toLowerCase();
    var name = $("scoreName").value.trim().toLowerCase();
    var out = $("scoreResult");
    out.hidden = false;
    out.innerHTML = "Scoring from live Koios data…";
    Promise.all([
      koios("/asset_info", { _asset_list: [[policy, name]] }),
      koios("/asset_addresses", { _asset_list: [[policy, name]] }),
      koios("/asset_txs", { _asset_list: [[policy, name]], _after_block_height: 0 }),
    ]).then(function (res) {
      var info = (res[0] || [])[0];
      if (!info) throw new Error("asset not found on preprod");
      var holders = (res[1] || [])[0] || [];
      var txs = (res[2] || [])[0] || [];
      var supply = Number(info.total_supply || 0);
      var sorted = holders.slice().sort(function (a, b) { return Number(b.quantity) - Number(a.quantity); });
      var top1 = supply && sorted[0] ? Number(sorted[0].quantity) / supply : 1;
      var now = Math.floor(Date.now() / 1000);
      var d30 = now - 30 * 86400, d60 = now - 60 * 86400;
      var t30 = txs.filter(function (t) { return t.block_time >= d30; }).length;
      var tPrev = txs.filter(function (t) { return t.block_time >= d60 && t.block_time < d30; }).length;
      var firstMint = info.creation_time || now;
      var ageDays = Math.max(0, Math.floor((now - firstMint) / 86400));
      var meta = info.minting_tx_metadata || info.token_registry_metadata;
      var breadth = Math.min(100, Math.round(holders.length * 8));
      var concentration = Math.max(0, Math.round(100 * (1 - top1)));
      var activity = Math.min(100, Math.round(t30 * 22));
      var age = Math.min(100, Math.round(ageDays * 2));
      var metadata = meta ? 70 : 0;
      var score = Math.round(breadth * .25 + concentration * .25 + activity * .20 + age * .15 + metadata * .15);
      out.innerHTML = '<span class="big">' + score + "/100 — " + verdictOf(score) + "</span>" +
        '<p class="muted">Holders: ' + fmt(holders.length) + " · top holder: " + (top1 * 100).toFixed(1) +
        "% · txs 30d: " + t30 + " (prev " + tPrev + ") · age: " + ageDays + "d · metadata: " + (meta ? "present" : "none") +
        '</p><p class="muted small">Browser approximation of tailscout-score-v1 over public Koios endpoints. The canonical brief (with SHA-256 anchor) comes from <code>just scout-scan ' +
        policy + " " + name + "</code>.</p>";
    }).catch(function (err) {
      out.innerHTML = '<span class="big">Could not score</span><p class="muted">' + err.message +
        ". Check the policy/name pair exists on preprod, or run the CLI scorer locally.</p>";
    });
  });

  // ---------- create vesting: CLI command generator ----------
  $("cPolicy").value = C.demoToken.policyId;
  $("cName").value = C.demoToken.assetNameHex;
  $("createForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var policy = $("cPolicy").value.trim();
    var name = $("cName").value.trim();
    var amount = $("cAmount").value.trim();
    var duration = $("cDuration").value.trim();
    var threshold = $("cThreshold").value.trim();
    var cmds = [
      "# 1. Score the token (writes a brief under off-chain/briefs/)",
      "just -f off-chain/Justfile scout-scan " + policy + " " + name,
      "",
      "# 2. Register the score gate for this token (threshold " + threshold + ")",
      "just -f off-chain/Justfile gate-register " + policy + " " + name,
      "",
      "# 3. Lock " + fmt(amount) + " units in linear vesting over " + duration + "s",
      "just -f off-chain/Justfile vest-lock " + policy + " " + name + " " + amount + " " + duration,
      "",
      "# 4. Anchor the score on-chain (agent mints the attestation)",
      "just -f off-chain/Justfile scout-attest " + policy + " " + name,
      "",
      "# 5. Claim through the gate (rejected until the attestation clears " + threshold + ")",
      "just -f off-chain/Justfile vest-claim",
    ].join("\n");
    $("createCmds").textContent = cmds;
    $("createOut").hidden = false;
  });
  $("copyCmds").addEventListener("click", function () {
    var text = $("createCmds").textContent;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () { $("copyCmds").textContent = "Copied ✓"; });
    }
  });

  // ---------- CIP-30 wallet connect ----------
  $("walletBtn").addEventListener("click", function () {
    var status = $("walletStatus");
    status.hidden = false;
    var wallets = window.cardano ? Object.keys(window.cardano).filter(function (k) {
      return window.cardano[k] && typeof window.cardano[k].enable === "function";
    }) : [];
    if (!wallets.length) {
      status.textContent = "No CIP-30 wallet detected in this browser. Install a Cardano wallet (e.g. Lace, Eternl, Nami) on preprod to connect — the demo above works read-only without one.";
      return;
    }
    var key = wallets[0];
    window.cardano[key].enable().then(function (api) {
      return Promise.all([api.getNetworkId(), api.getUsedAddresses()]);
    }).then(function (res) {
      var net = res[0] === 0 ? "preprod/testnet ✓" : "mainnet (switch to preprod for this demo)";
      var addr = res[1] && res[1][0] ? res[1][0].slice(0, 18) + "…" : "no used address yet";
      status.textContent = "Connected via " + key + " · network: " + net + " · address: " + addr;
      $("walletBtn").textContent = "Wallet connected";
    }).catch(function () {
      status.textContent = "Wallet connection was declined. The demo remains fully usable read-only.";
    });
  });
})();
