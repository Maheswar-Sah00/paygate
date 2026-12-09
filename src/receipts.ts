import { createHmac } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { HealthEngine } from "./health.js";
import type { Ledger, LedgerEntry } from "./ledger.js";
import type { VerifiedRail } from "./rails.js";

/**
 * A receipt for every settled payment, carrying the CoinMarketCap evidence PayGate accepted the coin on:
 * the price, the CMC response timestamp, the on-chain reading and every check. Signed, so the seller can show
 * an accountant or a disputing buyer exactly why that coin was taken at that moment.
 */
export interface Receipt {
  id: string;
  at: string;
  tx: string | null;
  payer: string | null;
  network: string | null;
  rail: { id: string; symbol: string; asset: string; cmcId: number | null };
  amount: number;
  usd: number | null;
  cmc: {
    price: number | null;
    endpoint: string | null;
    cmcTimestamp: string | null;
    sampledAt: string | null;
    onChain: { price: number | null; liquidityUsd: number | null; pricedAt: string | null } | null;
  };
  verdict: { status: string; checks: Array<{ id: string; level: string; value: string; limit: string }> };
  sig: string;
}

export function signReceipt(secret: string, r: Omit<Receipt, "sig">): string {
  return createHmac("sha256", secret).update(canonical(r)).digest("hex");
}

export function verifyReceipt(secret: string, r: Receipt): boolean {
  const { sig, ...rest } = r;
  return signReceipt(secret, rest) === sig;
}

/** Stable JSON: keys sorted at every level, so the signature does not depend on key order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export class Receipts {
  readonly list: Receipt[] = [];

  constructor(
    private readonly secret: string,
    private readonly file?: string,
  ) {
    if (file) {
      try {
        for (const line of readFileSync(file, "utf8").split("\n")) if (line.trim()) this.list.push(JSON.parse(line) as Receipt);
      } catch {
        // No receipts yet.
      }
    }
  }

  /** Watch the ledger and issue a receipt for every settled payment. */
  follow(ledger: Ledger, engine: HealthEngine, rails: VerifiedRail[]): void {
    ledger.on("entry", (e: LedgerEntry) => {
      if (e.type !== "payment_settled") return;
      const rail = rails.find((r) => r.id === e.railId);
      if (!rail) return;
      this.issue(e, rail, engine);
    });
  }

  issue(e: LedgerEntry, rail: VerifiedRail, engine: HealthEngine): Receipt {
    const st = engine.state(rail.id);
    const s = st?.sample ?? null;
    const d = e.data ?? {};
    const body: Omit<Receipt, "sig"> = {
      id: `rcpt_${e.at.replace(/\D/g, "").slice(0, 14)}_${e.seq}`,
      at: e.at,
      tx: (d.tx as string) ?? null,
      payer: (d.payer as string) ?? null,
      network: (d.network as string) ?? rail.network,
      rail: { id: rail.id, symbol: rail.symbol, asset: rail.asset, cmcId: rail.cmcId },
      amount: Number(d.amount ?? 0),
      usd: d.usd == null ? null : Number(d.usd),
      cmc: {
        price: s?.price ?? null,
        endpoint: s?.evidence?.endpoint ?? null,
        cmcTimestamp: s?.evidence?.cmcTimestamp ?? null,
        sampledAt: s?.at ?? null,
        onChain: s?.dex ? { price: s.dex.price, liquidityUsd: s.dex.liquidityUsd, pricedAt: s.dex.pricedAt } : null,
      },
      verdict: { status: st?.status ?? "unknown", checks: (st?.assessment?.checks ?? []).map((c) => ({ id: c.id, level: c.level, value: c.value, limit: c.limit })) },
    };
    const receipt: Receipt = { ...body, sig: signReceipt(this.secret, body) };
    this.list.push(receipt);
    if (this.list.length > 5000) this.list.shift();
    if (this.file) {
      const f = this.file;
      void mkdir(path.dirname(f), { recursive: true })
        .then(() => appendFile(f, JSON.stringify(receipt) + "\n"))
        .catch(() => undefined);
    }
    return receipt;
  }

  get(id: string): Receipt | undefined {
    return this.list.find((r) => r.id === id);
  }

  verify(r: Receipt): boolean {
    return verifyReceipt(this.secret, r);
  }

  /** Receipts as CSV, for the seller's books. */
  csv(): string {
    const head = "id,at,symbol,amount,usd,cmc_price,cmc_timestamp,onchain_price,tx,payer";
    const rows = this.list.map((r) =>
      [r.id, r.at, r.rail.symbol, r.amount, r.usd ?? "", r.cmc.price ?? "", r.cmc.cmcTimestamp ?? "", r.cmc.onChain?.price ?? "", r.tx ?? "", r.payer ?? ""].join(","),
    );
    return [head, ...rows].join("\n") + "\n";
  }
}
