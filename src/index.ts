/** Public API: add PayGate to any Express x402 seller. See examples/minimal-seller.ts. */
export { createPayGate, type PayGate, type PayGateOptions } from "./paygate.js";
export { DEFAULT_POLICY, HealthEngine, assess, type HealthPolicy, type Assessment, type Check, type Sample } from "./health.js";
export { STRESS_OVERRIDES, judgeStress, type MarketReading } from "./marketStress.js";
export { verifyReceipt, type Receipt } from "./receipts.js";
export { signRestoreToken, verifyRestoreToken } from "./alerts.js";
export { BASE_SEPOLIA, DEMO_RAILS, type Rail } from "./rails.js";
export type { Product } from "./checkout.js";
export { CmcClient } from "./cmc/client.js";
