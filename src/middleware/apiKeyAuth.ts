import type { NextFunction, Request, Response } from "express";
import { sendError } from "../utils/response";
import { verifyApiKey, type ApiKeyScope } from "../services/api-keys/api-key.service";

/**
 * Public API guard. Accepts only `Authorization: Bearer ul_live_...` /
 * `ul_test_...`; JWT access tokens are explicitly rejected so dashboard
 * sessions can never be used against the public surface.
 */
export async function apiKeyAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    sendError(res, "API_KEY_REQUIRED", "Provide an API key as a Bearer token", 401);
    return;
  }
  const raw = header.slice(7).trim();
  if (!raw.startsWith("ul_")) {
    sendError(res, "INVALID_API_KEY", "API key required; dashboard login tokens are not accepted here", 401);
    return;
  }
  try {
    const principal = await verifyApiKey(raw);
    if (!principal) {
      sendError(res, "INVALID_API_KEY", "Invalid, expired, or revoked API key", 401);
      return;
    }
    req.apiKey = principal;
    next();
  } catch {
    sendError(res, "INTERNAL_ERROR", "Unable to verify API key", 500);
  }
}

/** Route-level scope check. Must run after `apiKeyAuth`. */
export function requireScope(...scopes: ApiKeyScope[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.apiKey) {
      sendError(res, "API_KEY_REQUIRED", "Provide an API key as a Bearer token", 401);
      return;
    }
    const missing = scopes.filter((scope) => !req.apiKey!.scopes.includes(scope));
    if (missing.length > 0) {
      sendError(
        res,
        "INSUFFICIENT_SCOPE",
        `This API key is missing scope(s): ${missing.join(", ")}`,
        403,
      );
      return;
    }
    next();
  };
}