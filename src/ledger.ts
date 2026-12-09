import { EventEmitter } from "node:events";
import { appendFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";

export type LedgerType =
  | "offer"
  | "payment_refused"
  | "payment_settled"
  | "payment_failed"
  | "rail_paused"
  | "rail_watch"
  | "rail_active"
  | "rail_awaiting_restore"
  | "rail_restored"
  | "rail_verified"
  | "rail_rejected"
  | "cmc_call"
  | "notice";

export interface LedgerEntry {
  seq: number;
  at: string;
  type: LedgerType;
  railId?: string;
  message: string;
  data?: Record<string, unknown>;
}

/** Append-only record of every decision PayGate made, streamed to the dashboard and written to disk. */
export class Ledger extends EventEmitter {
  private seq = 0;
  readonly entries: LedgerEntry[] = [];

  constructor(private readonly file?: string) {
    super();
    // Pick up where the last run left off, so totals and history survive a restart.
    if (file) {
      try {
        for (const line of readFileSync(file, "utf8").split("\n")) {
          if (!line.trim()) continue;
          const e = JSON.parse(line) as LedgerEntry;
          this.entries.push(e);
          this.seq = Math.max(this.seq, e.seq);
        }
        if (this.entries.length > 2000) this.entries.splice(0, this.entries.length - 2000);
      } catch {
        // No ledger yet.
      }
    }
  }

  add(type: LedgerType, message: string, extra: { railId?: string; data?: Record<string, unknown>; at?: string } = {}): LedgerEntry {
    const entry: LedgerEntry = { seq: ++this.seq, at: extra.at ?? new Date().toISOString(), type, message, railId: extra.railId, data: extra.data };
    this.entries.push(entry);
    if (this.entries.length > 2000) this.entries.shift();
    this.emit("entry", entry);
    if (this.file) {
      void mkdir(path.dirname(this.file), { recursive: true })
        .then(() => appendFile(this.file!, JSON.stringify(entry) + "\n"))
        .catch(() => undefined);
    }
    return entry;
  }

  totals(): { settled: number; refused: number; settledUsd: number; byRail: Record<string, { settled: number; usd: number }> } {
    let settled = 0;
    let refused = 0;
    let settledUsd = 0;
    const byRail: Record<string, { settled: number; usd: number }> = {};
    for (const e of this.entries) {
      if (e.type === "payment_settled") {
        settled++;
        const u = Number(e.data?.usd ?? 0);
        settledUsd += u;
        const k = e.railId ?? "?";
        byRail[k] ??= { settled: 0, usd: 0 };
        byRail[k].settled++;
        byRail[k].usd += u;
      } else if (e.type === "payment_refused") refused++;
    }
    return { settled, refused, settledUsd, byRail };
  }
}
