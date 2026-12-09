import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { createPayGate, DEMO_RAILS } from "../src/index.js";

test("createPayGate: admin token guards pull and restore; agents can read the preflight", async () => {
  const pg = await createPayGate({
    merchant: { name: "Test Seller" },
    payTo: "0x0000000000000000000000000000000000000001",
    products: [{ method: "GET", path: "/api/x", priceUsd: 0.01, description: "x" }],
    rails: DEMO_RAILS,
    cmcMode: "replay",
    dataDir: mkdtempSync(path.join(tmpdir(), "paygate-pg-")),
    adminToken: "t0ken",
    log: () => undefined,
  });
  const app = express();
  app.use(express.json(), pg.middleware, pg.router);
  app.get("/api/x", (_req, res) => res.json({ ok: true }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const post = (p: string, token?: string) =>
      fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: "{}" });
    assert.equal((await post("/rails/usdc-base-sepolia/pause")).status, 401);
    assert.equal((await post("/rails/usdc-base-sepolia/pause", "wrong")).status, 401);
    assert.equal((await post("/rails/usdc-base-sepolia/pause", "t0ken")).status, 200);

    const pre = (await (await fetch(base + "/.well-known/paygate.json")).json()) as { refusing: Array<{ symbol: string; reason: string }> };
    assert.match(pre.refusing.find((r) => r.symbol === "USDC")!.reason, /paused by hand/);

    // No coin is healthy yet (no CMC sample in this test), so the sale is declined instead of taking a broken coin.
    assert.equal((await fetch(base + "/api/x")).status, 503);
    assert.equal((await fetch(base + "/healthz")).status, 200);
    assert.match(await (await fetch(base + "/metrics")).text(), /paygate_rail_accepting\{rail="usdc-base-sepolia",symbol="USDC"\} 0/);
  } finally {
    server.close();
    pg.stop();
  }
});
