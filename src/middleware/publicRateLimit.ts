import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { sendError } from "../utils/response";

/** Per-key budget for the public API (in-memory, per process). */
export const publicApiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.apiKey?.keyId ?? ipKeyGenerator(req.ip ?? ""),
  handler: (_req, res) => {
    sendError(res, "RATE_LIMITED", "Too many requests for this API key. Retry shortly.", 429);
  },
});