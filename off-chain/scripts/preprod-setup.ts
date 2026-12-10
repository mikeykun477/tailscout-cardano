// One-off preprod demo setup: creates beneficiary + locker wallets, funds
// them from the agent wallet, and mints the demo token (TAIL) to the locker.
// Writes off-chain/.env.local (gitignored) and prints a JSON summary.
// Mnemonics are written to the secrets file passed via SECRETS_OUT (mode 600)
// before any funds move, and never printed.
import { writeFileSync } from "node:fs";

import {
  generateMnemonic,
  MeshTxBuilder,
  MeshWallet,
  mint,
  output,
  resolveNativeScriptHash,
  resolvePaymentKeyHash,
  TxBuilder,
} from "@meshsdk/core";

import {
  createProvider,
  loadEnv,
  resolveNetwork,
  waitForTx,
} from "../src/node.js";

const FUND_LOVELACE = 300_000_000; // 300 tADA per role wallet
const DEMO_SUPPLY = 10_000_000n;
const DEMO_NAME_HEX = Buffer.from("TAIL").toString("hex");

async function main(): Promise<void> {
  const loaded = loadEnv();
  if (!loaded.ok) throw new Error(`missing env: ${loaded.missing.join(", ")}`);
  const env = loaded.env;
  const provider = createProvider(env);
  const network = await resolveNetwork(env, provider);

  const agent = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonics.agent },
  });
  await agent.init();
  const agentAddress = await agent.getChangeAddress();

  const roles: Record<string, { mnemonic: string; address: string }> = {};
  for (const role of ["beneficiary", "locker"] as const) {
    const words = generateMnemonic();
    const wallet = new MeshWallet({
      networkId: env.networkId,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: words.split(" ") },
    });
    await wallet.init();
    roles[role] = {
      mnemonic: words,
      address: await wallet.getChangeAddress(),
    };
  }

  const secretsOut = process.env.SECRETS_OUT;
  const persist = (extra: Record<string, unknown>) => {
    if (!secretsOut) return;
    writeFileSync(
      secretsOut,
      JSON.stringify(
        { beneficiary: roles.beneficiary, locker: roles.locker, ...extra },
        null,
        2,
      ),
      { mode: 0o600 },
    );
  };
  persist({});

  // Fund both role wallets from the agent.
  const fundTx = new MeshTxBuilder({ fetcher: provider, submitter: provider });
  for (const role of ["beneficiary", "locker"] as const) {
    fundTx.txOut(roles[role].address, [
      { unit: "lovelace", quantity: String(FUND_LOVELACE) },
    ]);
  }
  fundTx.changeAddress(agentAddress).selectUtxosFrom(await agent.getUtxos());
  const fundHash = await agent.submitTx(
    await agent.signTx(await fundTx.complete()),
  );
  await waitForTx(provider, fundHash, roles.locker.address);
  console.log(`fund tx: ${fundHash}`);

  // Mint the demo token to the locker under a one-signature native script.
  const locker = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: roles.locker.mnemonic.split(" ") },
  });
  await locker.init();
  const demoScript = {
    type: "sig",
    keyHash: resolvePaymentKeyHash(roles.locker.address),
  } as const;
  const tokenPolicy = resolveNativeScriptHash(demoScript);
  const tokenUnit = tokenPolicy + DEMO_NAME_HEX;
  const mintBuilder = new TxBuilder({ network, provider });
  const mintTx = await mintBuilder.build(
    [
      mint.native({
        script: demoScript,
        assets: { [DEMO_NAME_HEX]: DEMO_SUPPLY },
        label: "demoMint",
      }),
      output({
        address: roles.locker.address,
        value: { lovelace: 2_000_000n, [tokenUnit]: DEMO_SUPPLY },
        label: "demoTokens",
      }),
    ],
    { payer: locker },
  );
  await mintTx.sign();
  await mintTx.submit();
  await waitForTx(provider, mintTx.txHash, roles.locker.address);
  console.log(`mint tx: ${mintTx.txHash}`);
  console.log(`demo token policy: ${tokenPolicy}`);
  console.log(`demo token name hex: ${DEMO_NAME_HEX}`);

  persist({
    fundTx: fundHash,
    mintTx: mintTx.txHash,
    demoPolicy: tokenPolicy,
    demoNameHex: DEMO_NAME_HEX,
    network,
  });
  writeFileSync(
    ".env.local",
    [
      "NETWORK=preprod",
      `AGENT_MNEMONIC=${env.mnemonics.agent.join(" ")}`,
      `BENEFICIARY_MNEMONIC=${roles.beneficiary.mnemonic}`,
      `LOCKER_MNEMONIC=${roles.locker.mnemonic}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  console.log("wrote .env.local");
}

await main();
