# TailVest demo video — shot list + overlay script

Format: screen recording with text overlays (no AI voice). If Mikey wants a
voiceover, record the **VO** lines in his own voice; the overlays alone also
carry the story. Target length: 2–3 minutes. Record at 1080p, browser zoom
125%, terminal font ≥16px. All transactions are real preprod transactions —
show CardanoScan pages, not mockups.

## Scene 1 — Problem (0:00–0:20)
- **Screen:** TailVest frontend hero (hosted demo URL).
- **Overlay:** "Token launches vest on a calendar. But a token can be illiquid, concentrated, or abandoned — and allocations keep unlocking."
- **VO:** "Linear vesting only checks the clock. TailVest also checks the token."

## Scene 2 — Score (0:20–0:50)
- **Screen:** terminal: `just scout-scan 10b27219c8647da0d54c5c45604c864bf118e2d6d22aef21b4ebd174 5441494c` → brief prints. Cut to the frontend Token brief section.
- **Overlay:** "TailScout scores TAIL 15/100 — AVOID. 2 holders, top holder 90%, brand-new. Every metric is recomputable from public Koios data."
- **VO:** "The scout scores from on-chain evidence: holder breadth, concentration, activity, age, metadata."

## Scene 3 — Attest (0:50–1:10)
- **Screen:** CardanoScan attestation mint tx `b038bde8…ad668e`, highlight the inline datum (score 15, brief SHA-256, expiry).
- **Overlay:** "The score is anchored on-chain as an attestation — brief hash included, so the evidence can't be swapped later."
- **VO:** "The agent mints the attestation. The brief hash binds the score to its evidence."

## Scene 4 — Lock + blocked claim (1:10–1:45)
- **Screen:** frontend Launches → strict gate card (threshold 60, 1,000,000 TAIL locked). Terminal: claim attempt fails at script evaluation. Gate simulator: score 15 vs threshold 60 → CLAIM REJECTED with the failing check highlighted.
- **Overlay:** "Threshold 60. Score 15. The gate rejects the claim — no transaction is even submitted. The allocation stays locked."
- **VO:** "This is the point of TailVest: a deteriorating token pauses its own unlocks."

## Scene 5 — Lenient gate claims (1:45–2:15)
- **Screen:** lenient gate card (threshold 10). CardanoScan: partial claim `16376742…` (390,000 vested, continuation re-locked), then full claim `5ca153b5…` (2,000,000 / 2,000,000). Gate simulator at score 80 → CLAIM AUTHORIZED.
- **Overlay:** "Same token, threshold 10: tranches release on schedule. Healthy tokens unlock; unhealthy ones wait."
- **VO:** "The locker picks the bar at lock time. The gate enforces it every tranche."

## Scene 6 — Architecture + close (2:15–2:40)
- **Screen:** README architecture diagram / frontend flow strip; repo file tree (on-chain Aiken validators, off-chain MeshJS, devnet e2e).
- **Overlay:** "ContractsLibrary linear vesting, used as-is. TailVest composes it with an attestation policy and a score gate. 26/26 tests green, deployed on preprod."
- **VO:** "TailVest: vesting that reacts to evidence, not just the calendar."

## Recording checklist
- [ ] `just build` + `just test` green before recording
- [ ] Frontend deployed (GitHub Pages) and loading live Koios state
- [ ] CardanoScan tabs pre-opened: attestation mint, strict lock, partial claim, full claim
- [ ] No wallet seed phrases, mnemonics, or `.env.local` contents on screen
- [ ] End card: repo URL + hosted demo URL on screen for ≥3 s
