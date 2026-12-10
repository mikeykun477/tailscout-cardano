// A minimal Koios client for the TailScout scoring engine.
//
// Koios is a free, public Cardano query layer (no API key needed for the
// endpoints used here). The response shapes below were verified against the
// live preprod API (https://preprod.koios.rest/api/v1):
//
//   GET  /tip                                    -> [{ block_time, abs_slot, … }]
//   GET  /asset_list?limit&offset                -> [{ policy_id, asset_name, asset_name_ascii, fingerprint }]
//   POST /asset_info {_asset_list:[[pol,name]]}  -> [{ …, total_supply, creation_time, minting_tx_metadata, token_registry_metadata, cip68_metadata }]
//   GET  /asset_addresses?_asset_policy&_asset_name&limit&offset
//                                                -> [{ payment_address, stake_address, quantity }]
//   GET  /asset_txs?_asset_policy&_asset_name&limit
//                                                -> [{ tx_hash, block_height, block_time }] (newest first)
//
// Quantities and supplies are decimal strings (they can exceed 2^53).

/** One row of `/asset_list`. */
export type KoiosAssetListItem = {
  policy_id: string;
  asset_name: string;
  asset_name_ascii: string | null;
  fingerprint: string;
};

/** One row of `/asset_info`. Metadata fields are free-form JSON or null. */
export type KoiosAssetInfo = {
  policy_id: string;
  asset_name: string;
  asset_name_ascii: string | null;
  fingerprint: string;
  minting_tx_hash: string | null;
  total_supply: string;
  mint_cnt: number;
  burn_cnt: number;
  creation_time: number;
  minting_tx_metadata: unknown;
  token_registry_metadata: unknown;
  cip68_metadata: unknown;
};

/** One row of `/asset_addresses`: an address holding the asset. */
export type KoiosAssetAddress = {
  payment_address: string;
  stake_address: string | null;
  quantity: string;
};

/** One row of `/asset_txs`. */
export type KoiosAssetTx = {
  tx_hash: string;
  epoch_no: number;
  block_height: number;
  block_time: number;
};

/** The `/tip` row: the chain's current tip. */
export type KoiosTip = {
  hash: string;
  epoch_no: number;
  abs_slot: number;
  block_height: number;
  block_time: number;
};

/** Default Koios bases per network (all free, no key required). */
export const KOIOS_BASES = {
  preprod: "https://preprod.koios.rest/api/v1",
  preview: "https://preview.koios.rest/api/v1",
  mainnet: "https://api.koios.rest/api/v1",
} as const;

export type KoiosNetwork = keyof typeof KOIOS_BASES;

type FetchFn = typeof fetch;

export class KoiosClient {
  readonly baseUrl: string;
  private readonly fetchFn: FetchFn;

  constructor(baseUrl: string, fetchFn: FetchFn = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetchFn = fetchFn;
  }

  /** A client for a named network's public Koios instance. */
  static forNetwork(network: KoiosNetwork, fetchFn: FetchFn = fetch): KoiosClient {
    return new KoiosClient(KOIOS_BASES[network], fetchFn);
  }

  private async get<T>(path: string): Promise<T> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(`Koios GET ${path} failed: HTTP ${res.status} ${await res.text()}`);
    }
    return (await res.json()) as T;
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(`Koios POST ${path} failed: HTTP ${res.status} ${await res.text()}`);
    }
    return (await res.json()) as T;
  }

  /** The chain tip; `block_time` (seconds) is the scoring engine's "now". */
  async tip(): Promise<KoiosTip> {
    const rows = await this.get<KoiosTip[]>("/tip");
    const tip = rows[0];
    if (!tip) throw new Error("Koios /tip returned no rows");
    return tip;
  }

  /** A page of the asset registry (used by `scout scan` with no token). */
  async assetList(limit = 10, offset = 0): Promise<KoiosAssetListItem[]> {
    return this.get<KoiosAssetListItem[]>(`/asset_list?limit=${limit}&offset=${offset}`);
  }

  /** Full info for one asset, or null when Koios does not know it. */
  async assetInfo(policyId: string, assetName: string): Promise<KoiosAssetInfo | null> {
    const rows = await this.post<KoiosAssetInfo[]>("/asset_info", {
      _asset_list: [[policyId, assetName]],
    });
    return rows[0] ?? null;
  }

  /**
   * Every address holding the asset, paged 1000 at a time up to `maxHolders`
   * rows. The cap keeps a scan bounded for very widely held assets; the brief
   * records when it was hit.
   */
  async assetAddresses(
    policyId: string,
    assetName: string,
    maxHolders = 5000,
  ): Promise<{ rows: KoiosAssetAddress[]; capped: boolean }> {
    const pageSize = 1000;
    const rows: KoiosAssetAddress[] = [];
    let offset = 0;
    for (;;) {
      const page = await this.get<KoiosAssetAddress[]>(
        `/asset_addresses?_asset_policy=${policyId}&_asset_name=${assetName}` +
          `&limit=${pageSize}&offset=${offset}`,
      );
      rows.push(...page);
      if (page.length < pageSize) return { rows, capped: false };
      if (rows.length >= maxHolders) return { rows: rows.slice(0, maxHolders), capped: true };
      offset += pageSize;
    }
  }

  /**
   * The newest transactions touching the asset (newest first), up to `limit`.
   * `capped` is true when the page came back full, so older activity may exist
   * beyond the window the activity subscore can see.
   */
  async assetTxs(
    policyId: string,
    assetName: string,
    limit = 1000,
  ): Promise<{ rows: KoiosAssetTx[]; capped: boolean }> {
    const rows = await this.get<KoiosAssetTx[]>(
      `/asset_txs?_asset_policy=${policyId}&_asset_name=${assetName}&limit=${limit}`,
    );
    // Koios returns newest first; sort anyway so the engine never depends on it.
    rows.sort((a, b) => b.block_time - a.block_time);
    return { rows, capped: rows.length >= limit };
  }
}
