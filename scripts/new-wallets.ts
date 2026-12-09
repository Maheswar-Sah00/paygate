import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

/** Creates testnet-only demo wallets in .env (never committed). Fund the agent at https://faucet.circle.com (Base Sepolia, USDC and EURC). */
const file = ".env";
let env = existsSync(file) ? readFileSync(file, "utf8") : readFileSync(".env.example", "utf8");
const get = (k: string) => env.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1]?.trim() ?? "";
const set = (k: string, v: string) => {
  env = new RegExp(`^${k}=`, "m").test(env) ? env.replace(new RegExp(`^${k}=.*$`, "m"), `${k}=${v}`) : `${env.trimEnd()}\n${k}=${v}\n`;
};

if (!get("AGENT_PRIVATE_KEY")) set("AGENT_PRIVATE_KEY", generatePrivateKey());
if (!get("MERCHANT_PAY_TO")) set("MERCHANT_PAY_TO", privateKeyToAccount(generatePrivateKey()).address);
writeFileSync(file, env);

const agent = privateKeyToAccount(get("AGENT_PRIVATE_KEY") as `0x${string}`);
console.log(`Agent wallet (testnet only): ${agent.address}`);
console.log(`Merchant receives at:       ${get("MERCHANT_PAY_TO")}`);
console.log(`Fund the agent with Base Sepolia USDC and EURC: https://faucet.circle.com`);
