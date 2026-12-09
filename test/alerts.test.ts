import { test } from "node:test";
import assert from "node:assert/strict";
import { Alerter, composeAlert, signRestoreToken, verifyRestoreToken } from "../src/alerts.js";
import type { RailEvent } from "../src/health.js";

const secret = "s3cret";
const cfg = { publicUrl: "https://paygate.example/", merchantName: "Priya's Pinpoint Weather", secret };
const sample = { at: "2026-12-09T00:00:00Z", price: 0.9712, volume24h: 1e9, marketCap: 1e10, pctChange1h: -2.1, lastUpdated: "2026-12-09T00:00:00Z", source: "live" as const };
const pulled: RailEvent = {
  type: "rail_paused",
  railId: "usdc-base-sepolia",
  at: sample.at,
  status: "paused",
  reason: "USDC is 2.88% off $1 ($0.9712)",
  sample,
  assessment: { level: "pause", headline: "x", checks: [{ id: "peg", level: "pause", value: "$0.9712", limit: "±0.50%", message: "USDC is 2.88% off $1 ($0.9712)" }] },
};
const ready: RailEvent = { ...pulled, type: "rail_awaiting_restore", status: "awaiting-restore", reason: "healthy for 3 samples" };

test("restore tokens verify, reject tampering, other secrets and expiry", () => {
  const t = signRestoreToken(secret, "usdc-base-sepolia", 1000);
  assert.deepEqual(verifyRestoreToken(secret, t, 2000), { railId: "usdc-base-sepolia" });
  assert.ok("error" in verifyRestoreToken("other", t, 2000));
  const [body, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ r: "eurc-base-sepolia", e: 9e15 })).toString("base64url");
  assert.ok("error" in verifyRestoreToken(secret, `${forged}.${sig}`, 2000));
  assert.ok("error" in verifyRestoreToken(secret, `${body}.${sig}`, 1000 + 25 * 3600_000));
  assert.ok("error" in verifyRestoreToken(secret, "garbage", 2000));
});

test("a pull alert says why, with no restore link; a ready alert carries one", () => {
  const a = composeAlert(cfg, pulled, "USDC")!;
  assert.match(a.subject, /USDC pulled/);
  assert.match(a.text, /2\.88% off \$1/);
  assert.equal(a.restoreUrl, null);
  const b = composeAlert(cfg, ready, "USDC")!;
  assert.ok(b.restoreUrl!.startsWith("https://paygate.example/restore/"));
  assert.match(b.html, /Restore USDC/);
  assert.equal(composeAlert(cfg, { ...pulled, type: "rail_watch" }, "USDC"), null);
});

test("alerter sends email through Resend and a webhook, and never throws on failure", async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    if (url.includes("hooks")) return new Response("nope", { status: 500, statusText: "Server Error" });
    return new Response(JSON.stringify({ id: "em_1" }), { status: 200 });
  }) as unknown as typeof fetch;
  const al = new Alerter({ ...cfg, resendApiKey: "re_x", emailTo: "priya@example.com", webhookUrl: "https://hooks.example/x", fetchImpl });
  assert.deepEqual(al.channels, ["email", "webhook"]);
  const sent = await al.handle(pulled, "USDC");
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  assert.deepEqual(calls[0].body.to, ["priya@example.com"]);
  assert.equal(sent[0].ok, true);
  assert.equal(sent[1].ok, false);
  assert.match(sent[1].detail, /500/);
});
