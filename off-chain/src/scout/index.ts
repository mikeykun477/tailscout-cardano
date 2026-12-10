import {
  type Brief,
  briefHashHex,
  buildBrief,
  canonicalJson,
  renderBriefMarkdown,
} from "./brief.js";
import type { KoiosClient } from "./koios.js";
import { type ScoreResult, scoreToken } from "./score.js";

export * from "./koios.js";
export * from "./score.js";
export * from "./brief.js";

/** A completed scan: the score, its evidence brief, and the brief's hash. */
export type ScanResult = {
  result: ScoreResult;
  brief: Brief;
  /** Canonical JSON of the brief (the hashed evidence). */
  briefJson: string;
  briefMarkdown: string;
  /** SHA-256 of `briefJson` — anchored in the attestation datum. */
  briefHash: string;
};

/**
 * Scan one token: read its Koios data, score it, and render the evidence
 * brief. Throws when Koios does not know the asset.
 */
export async function scanToken(
  client: KoiosClient,
  policyId: string,
  assetName: string,
): Promise<ScanResult> {
  const [tip, info, holders, txs] = await Promise.all([
    client.tip(),
    client.assetInfo(policyId, assetName),
    client.assetAddresses(policyId, assetName),
    client.assetTxs(policyId, assetName),
  ]);
  if (info === null) {
    throw new Error(
      `Koios has no asset ${policyId}/${assetName} on ${client.baseUrl} — ` +
        "check the policy id and hex asset name, and the network.",
    );
  }
  const result = scoreToken({
    info,
    holders: holders.rows,
    txs: txs.rows,
    nowSec: tip.block_time,
  });
  const brief = buildBrief({
    info,
    result,
    chainTimeSec: tip.block_time,
    holdersCapped: holders.capped,
    txsCapped: txs.capped,
  });
  return {
    result,
    brief,
    briefJson: canonicalJson(brief),
    briefMarkdown: renderBriefMarkdown(brief),
    briefHash: briefHashHex(brief),
  };
}
