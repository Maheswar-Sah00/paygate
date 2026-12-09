import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export type CmcMode = "live" | "record" | "replay";

export interface CmcStatus {
  timestamp: string;
  error_code: number | string;
  error_message: string | null;
  elapsed?: number;
  credit_count?: number;
  notice?: string | null;
}

export interface CmcCall {
  at: string;
  endpoint: string;
  params: Record<string, string>;
  access: "keyed" | "keyless" | "replay";
  httpStatus: number;
  cmcTimestamp: string | null;
  creditCount: number | null;
  errorCode: string | null;
  ms: number;
}

export interface CmcResponse<T> {
  data: T;
  status: CmcStatus;
  call: CmcCall;
}

export class CmcError extends Error {
  constructor(
    message: string,
    readonly call: CmcCall,
  ) {
    super(message);
  }
}

const KEYED_BASE = "https://pro-api.coinmarketcap.com";
const KEYLESS_BASE = "https://pro-api.coinmarketcap.com/public-api";

// Endpoints CMC serves without a key (docs: Keyless Public API).
const KEYLESS_PATHS = new Set([
  "/v2/simple/price",
  "/v3/cryptocurrency/quotes/latest",
  "/v3/cryptocurrency/listings/latest",
  "/v2/cryptocurrency/info",
  "/v1/cryptocurrency/map",
  "/v2/tools/price-conversion",
  "/v1/global-metrics/quotes/latest",
  "/v1/dex/token",
]);

export interface CmcClientOptions {
  apiKey?: string;
  mode?: CmcMode;
  fixturesDir?: string;
  evidenceFile?: string;
  fetchImpl?: typeof fetch;
  onCall?: (call: CmcCall) => void;
}

export class CmcClient {
  private readonly apiKey?: string;
  readonly mode: CmcMode;
  private readonly fixturesDir: string;
  private readonly evidenceFile?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly listeners: Array<(call: CmcCall) => void> = [];
  readonly recent: CmcCall[] = [];
  /** After a keyless 1022 the client waits this long before calling CMC again, instead of hammering the limit. */
  private keylessCoolUntil = 0;
  static readonly KEYLESS_COOLDOWN_MS = 90_000;

  constructor(opts: CmcClientOptions = {}) {
    this.apiKey = opts.apiKey || undefined;
    this.mode = opts.mode ?? "live";
    this.fixturesDir = opts.fixturesDir ?? path.resolve("fixtures/cmc");
    this.evidenceFile = opts.evidenceFile;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    if (opts.onCall) this.listeners.push(opts.onCall);
  }

  /** Seconds until keyless calls resume after a 1022, or 0. */
  get coolingSeconds(): number {
    return Math.max(0, Math.ceil((this.keylessCoolUntil - Date.now()) / 1000));
  }

  get access(): "keyed" | "keyless" {
    return this.apiKey ? "keyed" : "keyless";
  }

  onCall(listener: (call: CmcCall) => void): void {
    this.listeners.push(listener);
  }

  async get<T>(endpoint: string, params: Record<string, string | number | undefined>): Promise<CmcResponse<T>> {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") clean[k] = String(v);

    if (this.mode === "replay") return this.replay<T>(endpoint, clean);

    try {
      const res = await this.live<T>(endpoint, clean);
      if (this.mode === "record") await this.saveFixture(endpoint, clean, res.status, res.data, res.call);
      return res;
    } catch (err) {
      // Record definitive CMC answers (e.g. 400 "not found") so replays reproduce them; never record rate limits.
      if (this.mode === "record" && err instanceof CmcError && err.call.httpStatus >= 400 && err.call.httpStatus < 500 && err.call.httpStatus !== 429) {
        await this.saveFixture(endpoint, clean, { timestamp: err.call.cmcTimestamp ?? "", error_code: err.call.errorCode ?? "", error_message: err.message }, null, err.call);
      }
      throw err;
    }
  }

  private async live<T>(endpoint: string, params: Record<string, string>): Promise<CmcResponse<T>> {
    const keyed = Boolean(this.apiKey);
    if (!keyed && !KEYLESS_PATHS.has(endpoint)) {
      throw new Error(`${endpoint} needs a CoinMarketCap API key (set CMC_API_KEY); it is not on the keyless list.`);
    }
    if (!keyed && Date.now() < this.keylessCoolUntil) {
      const wait = Math.ceil((this.keylessCoolUntil - Date.now()) / 1000);
      throw new Error(`CMC keyless limit reached (error 1022); waiting ${wait}s before the next call. Set CMC_API_KEY to avoid this.`);
    }
    const base = keyed ? KEYED_BASE : KEYLESS_BASE;
    const url = `${base}${endpoint}?${new URLSearchParams(params)}`;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (keyed) headers["X-CMC_PRO_API_KEY"] = this.apiKey!;

    let attempt = 0;
    for (;;) {
      const started = Date.now();
      const http = await this.fetchImpl(url, { headers });
      const body = (await http.json().catch(() => ({}))) as { data?: T; status?: CmcStatus };
      const status: CmcStatus = body.status ?? { timestamp: new Date().toISOString(), error_code: http.status, error_message: http.statusText };
      const call = this.record(endpoint, params, keyed ? "keyed" : "keyless", http.status, status, Date.now() - started);

      if (String(status.error_code) === "1022") {
        this.keylessCoolUntil = Date.now() + CmcClient.KEYLESS_COOLDOWN_MS;
        throw new CmcError("CMC keyless limit reached (error 1022). Set CMC_API_KEY, or run with CMC_MODE=replay to use recorded responses.", call);
      }
      if (http.status === 429 && attempt < 4) {
        await sleep(1000 * 2 ** attempt++);
        continue;
      }
      if (!http.ok || String(status.error_code) !== "0") {
        throw new CmcError(`CMC ${endpoint} failed: HTTP ${http.status} ${status.error_code} ${status.error_message ?? ""}`.trim(), call);
      }
      return { data: body.data as T, status, call };
    }
  }

  private record(endpoint: string, params: Record<string, string>, access: CmcCall["access"], httpStatus: number, status: CmcStatus, ms: number): CmcCall {
    const call: CmcCall = {
      at: new Date().toISOString(),
      endpoint,
      params,
      access,
      httpStatus,
      cmcTimestamp: status.timestamp ?? null,
      creditCount: status.credit_count ?? null,
      errorCode: status.error_code === undefined ? null : String(status.error_code),
      ms,
    };
    this.recent.unshift(call);
    this.recent.length = Math.min(this.recent.length, 200);
    for (const l of this.listeners) l(call);
    if (this.evidenceFile) {
      void mkdir(path.dirname(this.evidenceFile), { recursive: true })
        .then(() => appendFile(this.evidenceFile!, JSON.stringify(call) + "\n"))
        .catch(() => undefined);
    }
    return call;
  }

  fixturePath(endpoint: string, params: Record<string, string>): string {
    const sorted = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join("&");
    const hash = createHash("sha1").update(`${endpoint}?${sorted}`).digest("hex").slice(0, 10);
    const slug = endpoint.replace(/^\//, "").replace(/[^a-z0-9]+/gi, "_");
    return path.join(this.fixturesDir, `${slug}__${hash}.json`);
  }

  private async saveFixture(endpoint: string, params: Record<string, string>, status: CmcStatus, data: unknown, call: CmcCall): Promise<void> {
    const file = this.fixturePath(endpoint, params);
    await mkdir(path.dirname(file), { recursive: true });
    const fixture = { request: { endpoint, params, recordedAt: call.at, access: call.access }, response: { httpStatus: call.httpStatus, status, data } };
    await writeFile(file, JSON.stringify(fixture, null, 1));
  }

  private async replay<T>(endpoint: string, params: Record<string, string>): Promise<CmcResponse<T>> {
    const file = this.fixturePath(endpoint, params);
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch {
      throw new Error(`No recorded CMC response for ${endpoint} ${JSON.stringify(params)} (expected ${file}). Run once with CMC_MODE=record.`);
    }
    const fx = JSON.parse(raw) as { response: { httpStatus?: number; status: CmcStatus; data: T } };
    const httpStatus = fx.response.httpStatus ?? 200;
    const call = this.record(endpoint, params, "replay", httpStatus, fx.response.status, 0);
    if (httpStatus >= 400) throw new CmcError(`CMC ${endpoint} failed (recorded): HTTP ${httpStatus} ${fx.response.status.error_message ?? ""}`.trim(), call);
    return { data: fx.response.data, status: fx.response.status, call };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
