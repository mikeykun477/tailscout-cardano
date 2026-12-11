// TailVest frontend configuration.
// Copy .env.example values here if you deploy your own instance.
window.TAILVEST_CONFIG = {
  network: "preprod",
  koiosUrl: "https://preprod.koios.rest/api/v1",
  explorerTx: "https://preprod.cardanoscan.io/transaction/",
  explorerAddress: "https://preprod.cardanoscan.io/address/",
  repoUrl: "https://github.com/mikeykun477/tailscout-cardano",
  contracts: {
    vesting: {
      label: "Linear vesting (ContractsLibrary)",
      hash: "22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1",
      address: "addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq",
    },
    attestationPolicy: {
      label: "Attestation policy (TailVest)",
      policyId: "623b8055219eeec35652ae75fb514e7b132b5f5f9e57aac9f8ccdfa6",
    },
    gate60: {
      label: "Score gate — threshold 60",
      hash: "f856adf603276d7a39befe733a717a4d091964469d4f658606db6f30",
      stakeAddress: "stake_test17ru9dt0kqvnk673ehml8xwn30fxsjxtyg6w57evxqmdk7vq8f9p5k",
      threshold: 60,
    },
    gate10: {
      label: "Score gate — threshold 10",
      hash: "e1cfb514c8b8cc88ac4eed69799fe1620e04cbff27f2dde0b790ef97",
      stakeAddress: "stake_test17rsuldg5ezuvez9vfmkkj7vlu93qupxtlunl9h0qk7gwl9cez4zku",
      threshold: 10,
    },
  },
  demoToken: {
    ticker: "TAIL",
    policyId: "10b27219c8647da0d54c5c45604c864bf118e2d6d22aef21b4ebd174",
    assetNameHex: "5441494c",
    fingerprint: "asset1uw0m322kuyzdnkux725f5as9nvvsqpcyhyeq0y",
    totalSupply: "10000000",
  },
  // Snapshot from the 10 Dec 2026 preprod run (off-chain/briefs + DEPLOYMENT.md).
  // The page re-fetches live chain state from Koios and falls back to this.
  snapshot: {
    scoredAt: "2026-12-10T15:11:47Z",
    score: 15,
    verdict: "AVOID",
    briefHash: "142753b396c39fabbdaaf5e08f296553c908fb44528c4e47d7b70f94f7c3523b",
    subscores: { breadth: 16, concentration: 10, activity: 44, age: 0, metadata: 0 },
    weights: { breadth: 25, concentration: 25, activity: 20, age: 15, metadata: 15 },
    metrics: {
      holders: 2,
      totalSupply: "10000000",
      topHolderShare: 90.0,
      top10Share: 100.0,
      txs30d: 2,
      txsPrev30d: 0,
      ageDays: 0,
      metadataFields: "none",
    },
  },
  launches: [
    {
      id: "strict",
      title: "TAIL launch vesting — strict gate",
      gate: "gate60",
      threshold: 60,
      locked: "1000000",
      claimed: "0",
      status: "blocked",
      statusText:
        "Claim blocked at script evaluation: attestation score 15 < threshold 60. The 1,000,000 TAIL stay locked until a fresh attestation clears 60 or the locker recovers them after the recovery time.",
      txs: [
        ["Gate registration", "5dfb7a4769682f58347e1551051fd811318cf670bdcc26b931da0a87b598a708"],
        ["Vesting lock — 1,000,000 TAIL", "033584f2a6c7909b54c1f002062104a6656606395053d64c56f21bdcabd91cb5"],
      ],
    },
    {
      id: "lenient",
      title: "TAIL launch vesting — lenient gate",
      gate: "gate10",
      threshold: 10,
      locked: "2000000",
      claimed: "2000000",
      status: "complete",
      statusText:
        "Score 15 clears threshold 10, so tranches released on schedule: a partial claim of 390,000 mid-schedule (continuation re-locked), then the full 2,000,000 / 2,000,000 at schedule end.",
      txs: [
        ["Gate registration", "c867a9751f5bfafd39eb8d26d9cf210066758a3260e6aa3f5c4f81b75cdbd4dd"],
        ["Vesting lock — 2,000,000 TAIL / 600 s", "c37a62ab24e137663286a01598986862cd4ccfe8ed6323212c0322b27862a095"],
        ["Partial claim — 390,000 vested", "1637674297270da624c0acbb94eb315b8f813460cf4bfd87e1143d29e19005cf"],
        ["Full claim — 2,000,000 / 2,000,000", "5ca153b5dfd7fc29cdf6a4544cd74dfc3ed7c21b3a10690807790be541115e17"],
      ],
    },
  ],
  evidence: [
    ["Demo token minted (TAIL)", "fba531b60e9f93dac4acb763f3f31fa4e5f20084df0f56cdf8f8de1ba1d4cd07"],
    ["Attestation mint — score 15 + brief hash anchored", "b038bde893c1c073a857c4c6a92888337cc14935847378ce54e6f3aa20ad668e"],
  ],
};
