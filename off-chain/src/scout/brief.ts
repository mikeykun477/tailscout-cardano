import { sha256Hex } from "../sha256.js";
import type { KoiosAssetInfo } from "./koios.js";
import {
  METHODOLOGY_VERSION,
  type ScoreResult,
  WEIGHTS,
} from "./score.js";

// The evidence brief: the human- and machine-readable record behind a score.
// Its SHA-256 is anchored in the on-chain attestation datum, so anyone can
// recompute the score from the brief's inputs and check it matches. The brief
// is anchored to chain time (the tip's block time), never the wall clock, so
// re-scanning the same chain state reproduces the same brief and hash.

export type Brief = {
  methodology: string;
  token: {
    policyId: string;
    assetName: string;
    assetNameAscii: string | null;
    fingerprint: string;
  };
  /** Chain tip block time (seconds) the score was computed at. */
  chainTimeSec: number;
  score: number;
  verdict: string;
  subscores: ScoreResult["subscores"];
  weights: typeof WEIGHTS;
  metrics: ScoreResult["metrics"];
  /** True when holder/tx reads hit their caps (metrics are then lower bounds). */
  sampling: { holdersCapped: boolean; txsCapped: boolean };
};

export function buildBrief(args: {
  info: KoiosAssetInfo;
  result: ScoreResult;
  chainTimeSec: number;
  holdersCapped: boolean;
  txsCapped: boolean;
}): Brief {
  return {
    methodology: METHODOLOGY_VERSION,
    token: {
      policyId: args.info.policy_id,
      assetName: args.info.asset_name,
      assetNameAscii: args.info.asset_name_ascii,
      fingerprint: args.info.fingerprint,
    },
    chainTimeSec: args.chainTimeSec,
    score: args.result.score,
    verdict: args.result.verdict,
    subscores: args.result.subscores,
    weights: WEIGHTS,
    metrics: args.result.metrics,
    sampling: { holdersCapped: args.holdersCapped, txsCapped: args.txsCapped },
  };
}

/** JSON with recursively sorted keys — the canonical form that gets hashed. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
  return `{${entries.join(",")}}`;
}

/** SHA-256 of the brief's canonical JSON — the value anchored on-chain. */
export function briefHashHex(brief: Brief): string {
  return sha256Hex(canonicalJson(brief));
}

function pct(share: number): string {
  return `${(share * 100).toFixed(2)}%`;
}

/** The brief as Markdown, for humans. The JSON form is the hashed evidence. */
export function renderBriefMarkdown(brief: Brief): string {
  const m = brief.metrics;
  const s = brief.subscores;
  const name = brief.token.assetNameAscii ?? brief.token.assetName;
  const when = new Date(brief.chainTimeSec * 1000).toISOString();
  return [
    `# TailScout brief — ${name}`,
    "",
    `- Token: \`${brief.token.policyId}\` / \`${brief.token.assetName}\` (${brief.token.fingerprint})`,
    `- Scored at chain time: ${when} (tip block time ${brief.chainTimeSec})`,
    `- Methodology: ${brief.methodology}`,
    `- **Score: ${brief.score}/100 — ${brief.verdict}**`,
    "",
    "| Subscore | Value | Weight |",
    "|---|---:|---:|",
    `| Holder breadth | ${s.breadth} | 25% |`,
    `| Concentration | ${s.concentration} | 25% |`,
    `| Tx activity trend | ${s.activity} | 20% |`,
    `| Asset age | ${s.age} | 15% |`,
    `| Metadata completeness | ${s.metadata} | 15% |`,
    "",
    "## Metrics",
    "",
    `- Holders: ${m.holderCount}${brief.sampling.holdersCapped ? " (capped sample)" : ""}`,
    `- Total supply: ${m.totalSupply}`,
    `- Top holder share: ${pct(m.topHolderShare)}; top 10: ${pct(m.top10Share)}`,
    `- Transactions: ${m.txs30d} in the last 30d, ${m.txsPrev30d} in the prior 30d${brief.sampling.txsCapped ? " (tx window capped)" : ""}`,
    `- Age: ${m.ageDays} days since first mint`,
    `- Metadata fields found: ${m.metadataFields.join(", ") || "none"}`,
    "",
    "Verdict bands: ≥70 PAPER_BUY, 45–69 WATCH, <45 AVOID. This brief's SHA-256",
    "is anchored in the on-chain attestation datum; recompute the score from the",
    "metrics above to verify it.",
    "",
  ].join("\n");
}
