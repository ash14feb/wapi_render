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

/** Website widget API: per-IP budget covering polling and messages. */
export const widgetApiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  handler: (_req, res) => {
    sendError(res, "RATE_LIMITED", "Too many requests. Please wait a moment.", 429);
  },
});

/** Outbound visitor messages are capped tighter than background polling. */
export const widgetSendRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  handler: (_req, res) => {
    sendError(res, "RATE_LIMITED", "You are sending messages too quickly. Please wait a minute.", 429);
  },
});

/** Anonymous store-invite QR form: per-IP budget for reads and submissions. */
export const publicInviteRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  handler: (_req, res) => {
    sendError(res, "RATE_LIMITED", "Too many requests. Please wait a minute and try again.", 429);
  },
});