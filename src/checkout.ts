import type { NextFunction, Request, RequestHandler, Response } from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import type { HealthEngine } from "./health.js";
import type { Ledger } from "./ledger.js";
import { railKey, type VerifiedRail } from "./rails.js";

export interface Product {
  method: "GET" | "POST";
  path: string;
  priceUsd: number;
  description: string;
}

export interface CheckoutOptions {
  rails: VerifiedRail[];
  engine: HealthEngine;
  ledger: Ledger;
  payTo: string;
  products: Product[];
  facilitatorUrl?: string;
  /** Override for tests: build the x402 resource server yourself. */
  resourceServer?: x402ResourceServer;
}

/** Token amount (atomic units, rounded up so the seller is never short) for a USD price on a rail. */
export function quoteRail(rail: VerifiedRail, priceUsd: number, railPriceUsd: number | null): string | null {
  let tokens: number;
  if (rail.kind === "usd-stable") tokens = priceUsd;
  else {
    if (!railPriceUsd || railPriceUsd <= 0) return null;
    tokens = priceUsd / railPriceUsd;
  }
  const scale = 10 ** rail.decimals;
  return String(Math.ceil(tokens * scale - 1e-9));
}

/**
 * The checkout guard. Every request is served the x402 offer for the rails that are healthy
 * right now, and the verify/settle hooks refuse a coin that was pulled while a payment was in flight.
 * Buyers need no changes: a refused buyer gets a fresh 402 listing only healthy rails.
 */
export function createCheckout(opts: CheckoutOptions): { middleware: RequestHandler; resourceServer: x402ResourceServer; activeRails: () => VerifiedRail[] } {
  const { rails, engine, ledger, payTo, products } = opts;
  const byKey = new Map(rails.map((r) => [railKey(r.network, r.asset), r]));

  const resourceServer =
    opts.resourceServer ??
    new x402ResourceServer(new HTTPFacilitatorClient({ url: opts.facilitatorUrl ?? "https://x402.org/facilitator" }));
  for (const network of new Set(rails.map((r) => r.network))) resourceServer.register(network as `${string}:${string}`, new ExactEvmScheme());

  const guard = (stage: "verify" | "settle") => async (ctx: { requirements: { network: string; asset: string } }) => {
    const rail = byKey.get(railKey(ctx.requirements.network, ctx.requirements.asset));
    if (!rail) {
      ledger.add("payment_refused", `Refused at ${stage}: ${ctx.requirements.asset} is not a rail this seller accepts`);
      return { abort: true as const, reason: "paygate_unknown_rail", message: "This asset is not accepted here." };
    }
    if (!rail.verified || !engine.isAccepting(rail.id)) {
      const st = engine.state(rail.id);
      ledger.add("payment_refused", `Refused ${rail.symbol} at ${stage}: ${st?.reason ?? rail.verifyReason}`, { railId: rail.id, data: { stage } });
      return { abort: true as const, reason: "paygate_rail_paused", message: `${rail.symbol} is paused: ${st?.reason ?? rail.verifyReason}. Retry to get a fresh offer.` };
    }
    return undefined;
  };
  resourceServer.onBeforeVerify(guard("verify"));
  resourceServer.onBeforeSettle(guard("settle"));
  resourceServer.onAfterSettle(async (ctx) => {
    const rail = byKey.get(railKey(ctx.requirements.network, ctx.requirements.asset));
    const amount = Number(ctx.requirements.amount) / 10 ** (rail?.decimals ?? 6);
    const price = rail ? engine.state(rail.id)?.sample?.price ?? null : null;
    const usd = rail?.kind === "usd-stable" ? amount : price ? amount * price : null;
    ledger.add("payment_settled", `Paid ${amount} ${rail?.symbol ?? "?"}${usd !== null ? ` (≈$${usd.toFixed(4)})` : ""}`, {
      railId: rail?.id,
      data: { tx: ctx.result.transaction, payer: ctx.result.payer, network: ctx.result.network, amount, usd },
    });
  });

  const middlewares = new Map<string, RequestHandler>();
  const activeRails = () => rails.filter((r) => r.verified && engine.isAccepting(r.id));

  const build = (active: VerifiedRail[]): RequestHandler => {
    const routes: Record<string, { accepts: unknown[]; description: string; mimeType: string }> = {};
    for (const p of products) {
      routes[`${p.method} ${p.path}`] = {
        description: p.description,
        mimeType: "application/json",
        accepts: active.map((rail) => ({
          scheme: "exact",
          network: rail.network,
          payTo,
          maxTimeoutSeconds: 120,
          price: () => {
            const amount = quoteRail(rail, p.priceUsd, engine.state(rail.id)?.sample?.price ?? null);
            if (amount === null) throw new Error(`no CMC price for ${rail.symbol}`);
            return { asset: rail.asset, amount, extra: { name: rail.eip712.name, version: rail.eip712.version } };
          },
        })),
      };
    }
    return paymentMiddleware(routes as never, resourceServer) as RequestHandler;
  };

  const middleware: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    const product = products.find((p) => p.method === req.method && p.path === req.path);
    if (!product) return next();

    const sig = req.header("PAYMENT-SIGNATURE") ?? req.header("X-PAYMENT");
    if (sig) {
      try {
        const accepted = decodePaymentSignatureHeader(sig).accepted;
        const rail = byKey.get(railKey(accepted.network, accepted.asset));
        if (rail && !engine.isAccepting(rail.id)) {
          ledger.add("payment_refused", `Refused a ${rail.symbol} payment: ${engine.state(rail.id)?.reason}. Buyer was sent a fresh offer.`, {
            railId: rail.id,
            data: { stage: "offer" },
          });
        }
      } catch {
        // Malformed headers are rejected by x402 itself.
      }
    }

    const active = activeRails();
    if (active.length === 0) {
      ledger.add("notice", `No healthy rail for ${product.path}; sale declined instead of taking a broken coin`);
      res.status(503).json({ error: "paygate_all_rails_paused", rails: engine.snapshot().map((s) => ({ rail: s.railId, status: s.status, reason: s.reason })) });
      return;
    }
    const key = active.map((r) => r.id).sort().join(",");
    let mw = middlewares.get(key);
    if (!mw) {
      mw = build(active);
      middlewares.set(key, mw);
    }
    return mw(req, res, next);
  };

  return { middleware, resourceServer, activeRails };
}
