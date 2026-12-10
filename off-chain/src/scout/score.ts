import type {
  KoiosAssetAddress,
  KoiosAssetInfo,
  KoiosAssetTx,
} from "./koios.js";

// The TailScout scoring engine: a deterministic 0–100 composite of five
// subscores, computed only from public Koios data. Same inputs → same score,
// always: the function is pure (no clock, no randomness), and "now" is the
// chain tip's block time passed in by the caller. The methodology is versioned
// (METHODOLOGY_VERSION) and recorded in every brief, so a score can always be
// reproduced from the brief's inputs.
//
// Subscores (each 0–100) and weights:
//   holder breadth       25%  log-scaled holder count (1000 holders → 100)
//   concentration        25%  100 × (1 − top-holder share of supply)
//   tx activity trend    20%  30-day activity level + trend vs the prior 30 days
//   asset age            15%  linear to 100 at 90 days since first mint
//   metadata completeness 15% registry / CIP-68 / CIP-25 fields present
//
// Verdict bands: ≥70 PAPER_BUY, 45–69 WATCH, <45 AVOID. (The score gate's
// unlock threshold is a separate, per-vesting choice — 60 by default.)

export const METHODOLOGY_VERSION = "tailscout-score-v1";

export const WEIGHTS = {
  breadth: 0.25,
  concentration: 0.25,
  activity: 0.2,
  age: 0.15,
  metadata: 0.15,
} as const;

export type Subscores = {
  breadth: number;
  concentration: number;
  activity: number;
  age: number;
  metadata: number;
};

export type Verdict = "PAPER_BUY" | "WATCH" | "AVOID";

/** Everything the engine reads. Assembled by `scanToken` from Koios rows. */
export type ScoreInputs = {
  info: KoiosAssetInfo;
  /** Holder rows from `/asset_addresses` (possibly capped; see brief). */
  holders: KoiosAssetAddress[];
  /** Newest-first tx rows from `/asset_txs` (possibly capped). */
  txs: KoiosAssetTx[];
  /** Chain tip block time, seconds — the engine's "now". */
  nowSec: number;
};

/** The metrics behind the subscores, recorded verbatim in the brief. */
export type ScoreMetrics = {
  holderCount: number;
  totalSupply: string;
  topHolderShare: number;
  top10Share: number;
  txs30d: number;
  txsPrev30d: number;
  ageDays: number;
  metadataFields: string[];
};

export type ScoreResult = {
  score: number;
  verdict: Verdict;
  subscores: Subscores;
  metrics: ScoreMetrics;
};

const DAY = 86_400;

function clamp100(x: number): number {
  return Math.max(0, Math.min(100, Math.round(x)));
}

/** Aggregate holder rows by stake address when known, else payment address. */
export function aggregateHolders(
  rows: KoiosAssetAddress[],
): { key: string; quantity: bigint }[] {
  const byKey = new Map<string, bigint>();
  for (const row of rows) {
    const key = row.stake_address ?? row.payment_address;
    byKey.set(key, (byKey.get(key) ?? 0n) + BigInt(row.quantity));
  }
  return [...byKey.entries()]
    .map(([key, quantity]) => ({ key, quantity }))
    .sort((a, b) => (b.quantity > a.quantity ? 1 : b.quantity < a.quantity ? -1 : 0));
}

/** Holder breadth: 100 × min(1, log10(1 + holders) / 3). */
export function breadthScore(holderCount: number): number {
  return clamp100((100 * Math.log10(1 + holderCount)) / 3);
}

/** Concentration: 100 × (1 − top-holder share). */
export function concentrationScore(topShare: number): number {
  return clamp100(100 * (1 - topShare));
}

/**
 * Activity: 60% level (30+ txs in 30 days → full) + 40% trend (recent 30 days
 * at least double the prior 30 → full; flat → half).
 */
export function activityScore(txs30d: number, txsPrev30d: number): number {
  const level = Math.min(1, txs30d / 30);
  const trend = Math.min(1, (txs30d + 1) / (txsPrev30d + 1) / 2);
  return clamp100(100 * (0.6 * level + 0.4 * trend));
}

/** Age: linear to 100 at 90 days. */
export function ageScore(ageDays: number): number {
  return clamp100((100 * ageDays) / 90);
}

type MetadataBag = Record<string, unknown>;

function asBag(value: unknown): MetadataBag {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as MetadataBag)
    : {};
}

function firstString(bags: MetadataBag[], keys: string[]): string | undefined {
  for (const bag of bags) {
    for (const key of keys) {
      const value = bag[key];
      if (typeof value === "string" && value.trim() !== "") return value;
    }
  }
  return undefined;
}

/**
 * Metadata completeness (100 points): name 25, ticker 15, description 20,
 * url 15, logo/image 15, any recognised metadata present 10. Fields are
 * searched across the token registry, CIP-68 and CIP-25 (label 721) metadata;
 * the first source that has a field wins.
 */
export function metadataScore(info: KoiosAssetInfo): { score: number; fields: string[] } {
  const registry = asBag(info.token_registry_metadata);
  const cip68 = asBag(asBag(info.cip68_metadata)["222"] ?? info.cip68_metadata);
  const minting = asBag(info.minting_tx_metadata);
  const cip25Policy = asBag(asBag(minting["721"])[info.policy_id]);
  const cip25 = asBag(
    cip25Policy[info.asset_name_ascii ?? ""] ?? Object.values(cip25Policy)[0],
  );
  const bags = [registry, cip68, cip25];

  const found: [string, string | undefined, number][] = [
    ["name", firstString(bags, ["name"]), 25],
    ["ticker", firstString(bags, ["ticker"]), 15],
    ["description", firstString(bags, ["description"]), 20],
    ["url", firstString(bags, ["url", "website"]), 15],
    ["logo", firstString(bags, ["logo", "image"]), 15],
  ];
  const fields = found.filter(([, v]) => v !== undefined).map(([k]) => k);
  const anyMetadata =
    info.token_registry_metadata !== null ||
    info.cip68_metadata !== null ||
    Object.keys(cip25).length > 0;
  const score =
    found.reduce((sum, [, v, points]) => sum + (v !== undefined ? points : 0), 0) +
    (anyMetadata ? 10 : 0);
  return { score: clamp100(score), fields };
}

export function verdictFor(score: number): Verdict {
  if (score >= 70) return "PAPER_BUY";
  if (score >= 45) return "WATCH";
  return "AVOID";
}

/** Score one token from its Koios data. Pure and deterministic. */
export function scoreToken(inputs: ScoreInputs): ScoreResult {
  const { info, holders, txs, nowSec } = inputs;

  const aggregated = aggregateHolders(holders);
  const holderCount = aggregated.length;
  const heldTotal = aggregated.reduce((sum, h) => sum + h.quantity, 0n);
  const supply = BigInt(info.total_supply || "0");
  const denominator = supply > 0n ? supply : heldTotal;
  const share = (quantity: bigint): number =>
    denominator > 0n ? Number((quantity * 1_000_000n) / denominator) / 1_000_000 : 0;
  const topHolderShare = share(aggregated[0]?.quantity ?? 0n);
  const top10Share = share(
    aggregated.slice(0, 10).reduce((sum, h) => sum + h.quantity, 0n),
  );

  const recentFrom = nowSec - 30 * DAY;
  const prevFrom = nowSec - 60 * DAY;
  const txs30d = txs.filter((tx) => tx.block_time > recentFrom).length;
  const txsPrev30d = txs.filter(
    (tx) => tx.block_time > prevFrom && tx.block_time <= recentFrom,
  ).length;

  const ageDays = Math.max(0, Math.floor((nowSec - info.creation_time) / DAY));
  const metadata = metadataScore(info);

  const subscores: Subscores = {
    breadth: breadthScore(holderCount),
    concentration: concentrationScore(topHolderShare),
    activity: activityScore(txs30d, txsPrev30d),
    age: ageScore(ageDays),
    metadata: metadata.score,
  };
  const score = clamp100(
    WEIGHTS.breadth * subscores.breadth +
      WEIGHTS.concentration * subscores.concentration +
      WEIGHTS.activity * subscores.activity +
      WEIGHTS.age * subscores.age +
      WEIGHTS.metadata * subscores.metadata,
  );

  return {
    score,
    verdict: verdictFor(score),
    subscores,
    metrics: {
      holderCount,
      totalSupply: info.total_supply,
      topHolderShare,
      top10Share,
      txs30d,
      txsPrev30d,
      ageDays,
      metadataFields: metadata.fields,
    },
  };
}
