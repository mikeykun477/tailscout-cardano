import { describe, expect, it } from "vitest";

import { briefHashHex, buildBrief, canonicalJson } from "./brief.js";
import { KoiosClient, type KoiosAssetInfo } from "./koios.js";
import {
  activityScore,
  ageScore,
  breadthScore,
  concentrationScore,
  scoreToken,
  verdictFor,
} from "./score.js";

// Fixtures mirror the live Koios shapes verified against preprod
// (asset_info / asset_addresses / asset_txs). The engine is pure, so these
// run offline.

const NOW = 1_796_905_576; // chain tip block_time (seconds)
const DAY = 86_400;

function info(overrides: Partial<KoiosAssetInfo> = {}): KoiosAssetInfo {
  return {
    policy_id: "cc".repeat(28),
    asset_name: "5441494c",
    asset_name_ascii: "TAIL",
    fingerprint: "asset1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq",
    minting_tx_hash: "ab".repeat(32),
    total_supply: "1000000",
    mint_cnt: 1,
    burn_cnt: 0,
    creation_time: NOW - 200 * DAY,
    minting_tx_metadata: null,
    token_registry_metadata: null,
    cip68_metadata: null,
    ...overrides,
  };
}

function holders(count: number, each: string) {
  return Array.from({ length: count }, (_, i) => ({
    payment_address: `addr_test1q${i}`,
    stake_address: `stake_test1u${i}`,
    quantity: each,
  }));
}

function txs(count: number, ageDays: number) {
  return Array.from({ length: count }, (_, i) => ({
    tx_hash: `${i}`.padStart(64, "0"),
    epoch_no: 300,
    block_height: 5_000_000 - i,
    block_time: NOW - ageDays * DAY - i * 3600,
  }));
}

describe("subscores", () => {
  it("breadth is log-scaled in holder count", () => {
    expect(breadthScore(0)).toBe(0);
    expect(breadthScore(9)).toBe(33); // log10(10)/3
    expect(breadthScore(99)).toBe(67); // log10(100)/3
    expect(breadthScore(999)).toBe(100);
    expect(breadthScore(50_000)).toBe(100);
  });

  it("concentration falls with the top holder's share", () => {
    expect(concentrationScore(0)).toBe(100);
    expect(concentrationScore(0.5)).toBe(50);
    expect(concentrationScore(1)).toBe(0);
  });

  it("activity rewards level and growth", () => {
    expect(activityScore(0, 0)).toBe(20); // trend 1/1/2 = 0.5 → 40% × 0.5
    expect(activityScore(30, 30)).toBe(80); // full level, flat trend
    expect(activityScore(60, 10)).toBe(100); // full level, growing
    expect(activityScore(2, 40)).toBe(5); // dying: level 2/30, trend (3/41)/2
  });

  it("age is linear to 90 days", () => {
    expect(ageScore(0)).toBe(0);
    expect(ageScore(45)).toBe(50);
    expect(ageScore(90)).toBe(100);
    expect(ageScore(400)).toBe(100);
  });

  it("verdict bands", () => {
    expect(verdictFor(70)).toBe("PAPER_BUY");
    expect(verdictFor(69)).toBe("WATCH");
    expect(verdictFor(45)).toBe("WATCH");
    expect(verdictFor(44)).toBe("AVOID");
  });
});

describe("scoreToken", () => {
  it("scores a healthy, widely held, documented token as PAPER_BUY", () => {
    const result = scoreToken({
      info: info({
        token_registry_metadata: {
          name: "Tail Token",
          ticker: "TAIL",
          description: "A long-tail token",
          url: "https://example.invalid",
          logo: "iVBORw0KGgo=",
        },
      }),
      holders: holders(1000, "1000"),
      txs: [...txs(40, 1), ...txs(10, 40)],
      nowSec: NOW,
    });
    expect(result.metrics.holderCount).toBe(1000);
    expect(result.metrics.topHolderShare).toBeCloseTo(0.001);
    expect(result.subscores).toEqual({
      breadth: 100,
      concentration: 100,
      activity: 100,
      age: 100,
      metadata: 100,
    });
    expect(result.score).toBe(100);
    expect(result.verdict).toBe("PAPER_BUY");
  });

  it("scores a brand-new single-holder token as AVOID", () => {
    const result = scoreToken({
      info: info({ creation_time: NOW - DAY, total_supply: "1000" }),
      holders: holders(1, "1000"),
      txs: txs(1, 0),
      nowSec: NOW,
    });
    expect(result.subscores.concentration).toBe(0);
    expect(result.subscores.metadata).toBe(0);
    expect(result.score).toBeLessThan(45);
    expect(result.verdict).toBe("AVOID");
  });

  it("is deterministic: same inputs, same score and brief hash", () => {
    const inputs = {
      info: info(),
      holders: holders(50, "20000"),
      txs: txs(10, 5),
      nowSec: NOW,
    };
    const a = scoreToken(inputs);
    const b = scoreToken(inputs);
    expect(b).toEqual(a);
    const briefA = buildBrief({
      info: inputs.info,
      result: a,
      chainTimeSec: NOW,
      holdersCapped: false,
      txsCapped: false,
    });
    const briefB = buildBrief({
      info: inputs.info,
      result: b,
      chainTimeSec: NOW,
      holdersCapped: false,
      txsCapped: false,
    });
    expect(briefHashHex(briefB)).toBe(briefHashHex(briefA));
    expect(briefHashHex(briefA)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("brief hash changes when the score changes", () => {
    const base = { info: info(), holders: holders(50, "20000"), nowSec: NOW };
    const quiet = scoreToken({ ...base, txs: txs(1, 5) });
    const busy = scoreToken({ ...base, txs: txs(50, 5) });
    expect(busy.score).toBeGreaterThan(quiet.score);
    const hash = (result: typeof quiet) =>
      briefHashHex(
        buildBrief({
          info: base.info,
          result,
          chainTimeSec: NOW,
          holdersCapped: false,
          txsCapped: false,
        }),
      );
    expect(hash(busy)).not.toBe(hash(quiet));
  });

  it("canonical JSON is key-order independent", () => {
    expect(canonicalJson({ b: 1, a: { d: 4, c: 3 } })).toBe(
      canonicalJson({ a: { c: 3, d: 4 }, b: 1 }),
    );
  });
});

describe("KoiosClient", () => {
  function stubFetch(routes: Record<string, unknown>) {
    return (async (url: string) => {
      const path = Object.keys(routes).find((r) => url.includes(r));
      if (!path) throw new Error(`unexpected fetch: ${url}`);
      return {
        ok: true,
        status: 200,
        json: async () => routes[path],
        text: async () => "",
      };
    }) as typeof fetch;
  }

  it("reads asset info via POST and returns null for unknown assets", async () => {
    const client = new KoiosClient(
      "https://preprod.koios.rest/api/v1",
      stubFetch({ "/asset_info": [info()] }),
    );
    expect((await client.assetInfo("cc".repeat(28), "5441494c"))?.asset_name_ascii).toBe(
      "TAIL",
    );
    const empty = new KoiosClient(
      "https://preprod.koios.rest/api/v1",
      stubFetch({ "/asset_info": [] }),
    );
    expect(await empty.assetInfo("00".repeat(28), "")).toBeNull();
  });

  it("pages asset addresses until a short page", async () => {
    let calls = 0;
    const pagingFetch = (async (url: string) => {
      calls++;
      const offset = Number(new URL(url).searchParams.get("offset"));
      const rows =
        offset === 0
          ? Array.from({ length: 1000 }, (_, i) => ({
              payment_address: `a${i}`,
              stake_address: null,
              quantity: "1",
            }))
          : [{ payment_address: "last", stake_address: null, quantity: "1" }];
      return { ok: true, status: 200, json: async () => rows, text: async () => "" };
    }) as typeof fetch;
    const client = new KoiosClient("https://preprod.koios.rest/api/v1", pagingFetch);
    const { rows, capped } = await client.assetAddresses("cc".repeat(28), "5441494c");
    expect(rows.length).toBe(1001);
    expect(capped).toBe(false);
    expect(calls).toBe(2);
  });
});
