import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { KoiosClient, KOIOS_BASES, type KoiosNetwork } from "./scout/koios.js";

// Node-only helpers: environment configuration, providers, and wallets.
// Importing this in a browser bundle would pull in `node:fs` (via dotenv);
// frontends import the package root, which carries the bundled blueprint and
// the transaction builders, and construct their own wallet.
//
// Configuration seam (see ../AGENTS.md): the shared ../.env carries the
// connection details a local devnet publishes (INDEXER_URL, YACI_ADMIN_URL);
// secrets live in the gitignored .env.local. Everything is read through the
// environment — this module never names the tool that wrote a value.

export type TailVestNetwork = "preprod" | "preview" | "mainnet" | "devnet";
export type WalletRole = "agent" | "beneficiary" | "locker";

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; projectId: string }
  | { kind: "koios"; url: string };

export type TailVestEnv = {
  network: TailVestNetwork;
  networkId: 0 | 1;
  /** Koios base URL for the scout (public networks; may be set for devnet). */
  koiosUrl: string;
  provider: ProviderConfig;
  mnemonics: Partial<Record<WalletRole, string[]>>;
  /** Default score-gate threshold for new locks. */
  threshold: number;
  /** Default attestation lifetime in ms. */
  attestTtlMs: number;
};

export type EnvResult =
  | { ok: true; env: TailVestEnv }
  | { ok: false; missing: string[] };

const NETWORKS: Record<string, { networkId: 0 | 1; koios?: KoiosNetwork }> = {
  preprod: { networkId: 0, koios: "preprod" },
  preview: { networkId: 0, koios: "preview" },
  mainnet: { networkId: 1, koios: "mainnet" },
  devnet: { networkId: 0 },
};

function words(raw: string | undefined): string[] | undefined {
  const trimmed = (raw ?? "").trim();
  return trimmed === "" ? undefined : trimmed.split(/\s+/);
}

/**
 * Load configuration from the environment. Reads the shared ../.env (the
 * connection seam) and the gitignored .env.local (secrets) without overriding
 * anything already set in `process.env`.
 *
 * - NETWORK: preprod (default) | preview | mainnet | devnet. When unset, a
 *   published INDEXER_URL means devnet, otherwise preprod.
 * - Provider: devnet → Yaci (INDEXER_URL, required); public networks →
 *   Blockfrost when BLOCKFROST_KEY is set, otherwise the free public Koios
 *   provider (KOIOS_URL overrides the base).
 * - Wallets: AGENT_MNEMONIC / BENEFICIARY_MNEMONIC / LOCKER_MNEMONIC, each
 *   falling back to MNEMONIC. A command that needs a wallet reports the
 *   missing variable by name (see `requireMnemonic`).
 */
export function loadEnv(envFiles = ["../.env", ".env.local", ".env"]): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
  const rawNetwork = (
    process.env.NETWORK ?? (indexerUrl ? "devnet" : "preprod")
  ).toLowerCase();
  const missing: string[] = [];
  const networkInfo = NETWORKS[rawNetwork];
  if (!networkInfo) {
    missing.push("NETWORK (one of preprod|preview|mainnet|devnet)");
  }
  const network = (networkInfo ? rawNetwork : "preprod") as TailVestNetwork;

  let provider: ProviderConfig;
  if (network === "devnet") {
    if (!indexerUrl) {
      missing.push("INDEXER_URL (start a devnet: just -f ../devnet/Justfile dev)");
    }
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else {
    const blockfrostKey = (
      process.env.BLOCKFROST_KEY ??
      process.env.BLOCKFROST_PROJECT_ID ??
      ""
    ).trim();
    provider = blockfrostKey
      ? { kind: "blockfrost", projectId: blockfrostKey }
      : { kind: "koios", url: koiosUrlFor(network) };
  }

  const threshold = Number(process.env.THRESHOLD ?? "60");
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 100) {
    missing.push("THRESHOLD (integer 0..100)");
  }
  const attestTtlMs = Number(process.env.ATTEST_TTL_MS ?? "86400000");
  if (!Number.isFinite(attestTtlMs) || attestTtlMs <= 0) {
    missing.push("ATTEST_TTL_MS (positive milliseconds)");
  }

  if (missing.length > 0) return { ok: false, missing };

  const fallback = words(process.env.MNEMONIC);
  return {
    ok: true,
    env: {
      network,
      networkId: networkInfo!.networkId,
      koiosUrl: koiosUrlFor(network),
      provider,
      mnemonics: {
        agent: words(process.env.AGENT_MNEMONIC) ?? fallback,
        beneficiary: words(process.env.BENEFICIARY_MNEMONIC) ?? fallback,
        locker: words(process.env.LOCKER_MNEMONIC) ?? fallback,
      },
      threshold,
      attestTtlMs,
    },
  };
}

function koiosUrlFor(network: TailVestNetwork): string {
  const override = (process.env.KOIOS_URL ?? "").trim();
  if (override) return override.replace(/\/+$/, "");
  const koios = NETWORKS[network]?.koios;
  return koios ? KOIOS_BASES[koios] : KOIOS_BASES.preprod;
}

const ROLE_ENV: Record<WalletRole, string> = {
  agent: "AGENT_MNEMONIC",
  beneficiary: "BENEFICIARY_MNEMONIC",
  locker: "LOCKER_MNEMONIC",
};

/** The mnemonic for a role, or a named-configuration error. */
export function requireMnemonic(env: TailVestEnv, role: WalletRole): string[] {
  const mnemonic = env.mnemonics[role];
  if (!mnemonic) {
    throw new Error(
      `Missing ${ROLE_ENV[role]} (or MNEMONIC) — set it in .env.local; see .env.example.`,
    );
  }
  return mnemonic;
}

/** Any chain provider TailVest talks to. */
export type ChainProvider = BlockfrostProvider | YaciProvider | KoiosProvider;

/** Construct the chain provider described by the resolved environment. */
export function createProvider(env: TailVestEnv): ChainProvider {
  const config = env.provider;
  if (config.kind === "yaci") {
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  if (config.kind === "blockfrost") return new BlockfrostProvider(config.projectId);
  // Construct KoiosProvider by network name, not by base URL: MeshJS's
  // URL-string constructor attaches a bogus Authorization header
  // ("Bearer undefined") that the public Koios tier rejects with 403,
  // which the provider then swallows as empty results. A custom
  // KOIOS_URL still applies to the scout client; the transaction
  // provider always uses the canonical public endpoint for the network.
  return new KoiosProvider(env.network === "mainnet" ? "api" : env.network);
}

/** A Koios client for the scout, pointed at the environment's Koios base. */
export function createKoiosClient(env: TailVestEnv): KoiosClient {
  return new KoiosClient(env.koiosUrl);
}

/**
 * The network to build transactions for. A public network is known by name. A
 * local devnet is described as a `customNetwork` with its own slot clock (it
 * restarts with a new genesis): slot length and epoch length from the
 * indexer's `/genesis` when served (else 1 s slots), start derived from the
 * latest block's time and slot.
 */
export async function resolveNetwork(
  env: TailVestEnv,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network as NetworkInput;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/**
 * Wire up a mnemonic-backed MeshWallet for a role. The wallet and the
 * contracts must share one provider object: MeshWallet reads UTxOs through
 * the provider's shared cache (10 s), and a submit clears that cache, so the
 * next build sees the UTxOs the last one spent as gone.
 */
export async function createWallet(
  env: TailVestEnv,
  provider: ChainProvider,
  role: WalletRole,
): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: requireMnemonic(env, role) },
  });
  await wallet.init();
  return wallet;
}

/**
 * The chain's "now": the latest block's time (POSIX ms). Validity ranges built
 * from it never start ahead of the slot the node checks them against.
 */
export async function chainTime(
  env: TailVestEnv,
  provider: ChainProvider,
): Promise<number> {
  if (provider instanceof KoiosProvider) {
    return (await createKoiosClient(env).tip()).block_time * 1000;
  }
  const block = await provider.get("blocks/latest");
  return Number(block.time) * 1000;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Race a provider call against a timeout. Provider fetches have no timeout of
 * their own, and a devnet admin/indexer endpoint can accept a connection and
 * then stall under load — without this, one hung request blocks a polling
 * loop forever instead of being retried.
 */
async function withTimeout<T>(call: Promise<T>, ms = 20_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("provider call timed out")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Wait until a submitted tx is on chain (its outputs are queryable). Indexers
 * return 404 for a not-yet-included tx, so errors are retried. With `address`,
 * also wait until that address lists the tx's outputs: a public indexer can
 * serve a tx before its address index catches up, and the next command would
 * see a stale wallet.
 */
export async function waitForTx(
  provider: ChainProvider,
  txHash: string,
  address?: string,
  timeoutMs = 600_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (
        (await withTimeout(provider.fetchUTxOs(txHash))).length > 0 &&
        (address === undefined ||
          (await withTimeout(provider.fetchAddressUTxOs(address))).some(
            (u) => u.input.txHash === txHash,
          ))
      )
        return;
    } catch {
      // not indexed yet, or the provider call stalled — retry
    }
    await wait(2000);
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

/**
 * Wait until the chain (its latest block) reaches `time` (POSIX ms), so a
 * validity range starting there is accepted.
 */
export async function waitUntil(
  env: TailVestEnv,
  provider: ChainProvider,
  time: number,
  timeoutMs = 600_000,
): Promise<void> {
  const ms = time - Date.now();
  if (ms > 0) await wait(ms);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let reached = false;
    try {
      reached = (await withTimeout(chainTime(env, provider))) >= time;
    } catch {
      // provider call stalled — retry until the deadline
    }
    if (reached) return;
    if (Date.now() > deadline) throw new Error("the chain did not advance in time");
    await wait(2000);
  }
}

/**
 * On a local Yaci devnet, fund an address from the built-in faucet so a fresh
 * wallet has something to spend. No-op elsewhere. `ada` is in ADA (Yaci's
 * topup unit), not lovelace.
 */
export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
