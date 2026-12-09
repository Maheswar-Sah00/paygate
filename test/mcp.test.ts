import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../src/mcp.js";

test("MCP tools let an agent check and pull coins, but never restore one", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = buildServer();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["paygate_evidence", "paygate_preflight", "paygate_pull_coin", "paygate_receipts", "paygate_score_cmc_offer", "paygate_status"]);
  assert.ok(!names.some((n) => /restore/.test(n)), "no tool can put a coin back on sale");
  assert.equal(tools.find((t) => t.name === "paygate_pull_coin")?.annotations?.destructiveHint, true);
  await client.close();
});
