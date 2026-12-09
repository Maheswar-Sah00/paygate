import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HealthEngine, RailEvent, RailStatus } from "./health.js";

type Saved = Record<string, { status: RailStatus; reason: string; since: string }>;

/**
 * Remembers each rail's status on disk so a restart keeps pulled coins pulled.
 * Without this, a pulled coin would come back on the first healthy check after a restart, skipping the seller's restore.
 */
export function persistRailStatus(engine: HealthEngine, file: string): { restored: string[] } {
  let saved: Saved = {};
  try {
    saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
  } catch {
    // First run, or unreadable file: every rail starts closed anyway.
  }
  const restored: string[] = [];
  for (const r of engine.rails) {
    const s = saved[r.id];
    if (s && (s.status === "paused" || s.status === "awaiting-restore") && !s.reason.startsWith("waiting for first")) {
      engine.resume(r.id, s);
      restored.push(r.id);
    }
  }
  const write = () => {
    const out: Saved = {};
    for (const st of engine.snapshot()) out[st.railId] = { status: st.status, reason: st.reason, since: st.since };
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(out, null, 1));
    } catch {
      // Disk errors must not stop the checkout; the in-memory state still guards sales.
    }
  };
  engine.on("event", (e: RailEvent) => {
    if (e.type !== "rail_sample") write();
  });
  return { restored };
}
