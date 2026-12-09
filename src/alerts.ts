import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RailEvent } from "./health.js";

/**
 * Tells the seller the moment a coin is pulled or is ready to come back, with a one-tap Restore link.
 * Channels: email through Resend (RESEND_API_KEY + ALERT_EMAIL_TO) and any Slack/Discord-style webhook
 * (ALERT_WEBHOOK_URL). With neither set, alerts are only recorded in the ledger and shown on the dashboard.
 */
export interface AlertConfig {
  publicUrl: string;
  merchantName: string;
  resendApiKey?: string;
  emailTo?: string;
  emailFrom?: string;
  webhookUrl?: string;
  secret: string;
  fetchImpl?: typeof fetch;
}

export interface SentAlert {
  at: string;
  railId: string;
  kind: "pulled" | "ready";
  channel: "email" | "webhook";
  ok: boolean;
  detail: string;
}

export interface AlertMessage {
  subject: string;
  text: string;
  html: string;
  restoreUrl: string | null;
}

/** Restore links last 24 hours and only work for the rail they were made for. */
const LINK_TTL_MS = 24 * 60 * 60_000;

export function signRestoreToken(secret: string, railId: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ r: railId, e: now + LINK_TTL_MS })).toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyRestoreToken(secret: string, token: string, now = Date.now()): { railId: string } | { error: string } {
  const [body, sig] = token.split(".");
  if (!body || !sig) return { error: "This restore link is malformed." };
  const want = createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { error: "This restore link was not issued by this PayGate." };
  const { r, e } = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { r: string; e: number };
  if (now > e) return { error: "This restore link has expired. Open the dashboard to restore the coin." };
  return { railId: r };
}

/** A stable secret for signing links, kept on disk so links survive a restart. PAYGATE_SECRET overrides it. */
export function loadSecret(file: string, fromEnv?: string): string {
  if (fromEnv) return fromEnv;
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const s = randomBytes(32).toString("hex");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, s);
  return s;
}

export function composeAlert(cfg: Pick<AlertConfig, "publicUrl" | "merchantName" | "secret">, e: RailEvent, symbol: string): AlertMessage | null {
  const base = cfg.publicUrl.replace(/\/$/, "");
  const price = e.sample?.price != null ? `$${e.sample.price.toFixed(4)}` : "no price";
  const checks = (e.assessment?.checks ?? []).filter((c) => c.level !== "ok").map((c) => c.message);
  if (e.type === "rail_paused") {
    const subject = `${symbol} pulled from ${cfg.merchantName}'s checkout`;
    const lines = [
      `PayGate stopped accepting ${symbol} at ${e.at}.`,
      `Why: ${e.reason}`,
      `CoinMarketCap price: ${price}`,
      ...(checks.length ? [`Failed checks: ${checks.join("; ")}`] : []),
      `Agents are still being served; they are offered your other coins.`,
      `You'll get another message when ${symbol} is healthy again. Dashboard: ${base}/`,
    ];
    return { subject, text: lines.join("\n"), html: htmlOf(subject, lines, null), restoreUrl: null };
  }
  if (e.type === "rail_awaiting_restore") {
    const restoreUrl = `${base}/restore/${signRestoreToken(cfg.secret, e.railId)}`;
    const subject = `${symbol} is healthy again. Restore it?`;
    const lines = [
      `${symbol} has passed every CoinMarketCap check again (${e.reason}).`,
      `CoinMarketCap price: ${price}`,
      `It stays out of your checkout until you say so.`,
    ];
    return { subject, text: [...lines, `Restore ${symbol}: ${restoreUrl}`].join("\n"), html: htmlOf(subject, lines, { href: restoreUrl, label: `Restore ${symbol}` }), restoreUrl };
  }
  return null;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function htmlOf(subject: string, lines: string[], cta: { href: string; label: string } | null): string {
  return `<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;color:#0a0a0a">
<h2 style="font-size:20px;margin:0 0 12px">${esc(subject)}</h2>
${lines.map((l) => `<p style="margin:0 0 8px;line-height:1.5">${esc(l)}</p>`).join("\n")}
${cta ? `<p style="margin:20px 0"><a href="${esc(cta.href)}" style="background:#0a0a0a;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:500">${esc(cta.label)}</a></p><p style="font-size:12px;color:#737373">The link works once the coin is waiting for restore, for 24 hours.</p>` : ""}
<p style="font-size:12px;color:#737373;margin-top:24px">Sent by PayGate, using CoinMarketCap data.</p></div>`;
}

export class Alerter {
  readonly sent: SentAlert[] = [];
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly cfg: AlertConfig) {
    this.fetchImpl = cfg.fetchImpl ?? fetch;
  }

  get channels(): Array<"email" | "webhook"> {
    const c: Array<"email" | "webhook"> = [];
    if (this.cfg.resendApiKey && this.cfg.emailTo) c.push("email");
    if (this.cfg.webhookUrl) c.push("webhook");
    return c;
  }

  /** Sends what the event calls for. Never throws: a failed alert must not affect the checkout. */
  async handle(e: RailEvent, symbol: string): Promise<SentAlert[]> {
    const msg = composeAlert(this.cfg, e, symbol);
    if (!msg) return [];
    const kind = e.type === "rail_paused" ? "pulled" : "ready";
    const out: SentAlert[] = [];
    if (this.cfg.resendApiKey && this.cfg.emailTo) out.push(await this.attempt(e.railId, kind, "email", () => this.email(msg)));
    if (this.cfg.webhookUrl) out.push(await this.attempt(e.railId, kind, "webhook", () => this.webhook(msg)));
    this.sent.unshift(...out);
    this.sent.length = Math.min(this.sent.length, 50);
    return out;
  }

  private async attempt(railId: string, kind: SentAlert["kind"], channel: SentAlert["channel"], fn: () => Promise<string>): Promise<SentAlert> {
    const at = new Date().toISOString();
    try {
      return { at, railId, kind, channel, ok: true, detail: await fn() };
    } catch (err) {
      return { at, railId, kind, channel, ok: false, detail: (err as Error).message };
    }
  }

  private async email(msg: AlertMessage): Promise<string> {
    const res = await this.fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${this.cfg.resendApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: this.cfg.emailFrom ?? "PayGate <onboarding@resend.dev>", to: [this.cfg.emailTo], subject: msg.subject, html: msg.html, text: msg.text }),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) throw new Error(`Resend ${res.status}: ${body.message ?? res.statusText}`);
    return `email ${body.id ?? "sent"} to ${this.cfg.emailTo}`;
  }

  private async webhook(msg: AlertMessage): Promise<string> {
    const text = `*${msg.subject}*\n${msg.text}`;
    const res = await this.fetchImpl(this.cfg.webhookUrl!, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // `text` is read by Slack, `content` by Discord.
      body: JSON.stringify({ text, content: text.slice(0, 1900) }),
    });
    if (!res.ok) throw new Error(`webhook ${res.status} ${res.statusText}`);
    return `webhook ${res.status}`;
  }
}
