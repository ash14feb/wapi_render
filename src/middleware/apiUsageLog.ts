import type { NextFunction, Request, Response } from "express";
import { prisma } from "../config/prisma";

/** `+919876543210` → `+91••••••3210`; never stores the full number. */
function maskRecipient(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const digits = value.replace(/\D/g, "");
  if (digits.length < 4) return null;
  const country = digits.length > 10 ? digits.slice(0, digits.length - 10) : digits.slice(0, Math.min(2, digits.length - 4));
  return `+${country}••••••${digits.slice(-4)}`;
}

/**
 * Metadata-only usage log for the public API. Mount after `apiKeyAuth`.
 * Writes after the response finishes so it never adds latency; failures are
 * swallowed because an audit row must not break an API call.
 */
export function apiUsageLog(req: Request, res: Response, next: NextFunction): void {
  const principal = req.apiKey;
  if (!principal) {
    next();
    return;
  }
  const startedAt = Date.now();
  res.on("finish", () => {
    const recipient = req.path === "/messages/template" ? maskRecipient((req.body as { to?: unknown } | undefined)?.to) : null;
    void prisma.apiUsageLog
      .create({
        data: {
          tenantId: principal.tenantId,
          apiKeyId: principal.keyId,
          keyName: principal.keyName,
          keyPrefix: principal.keyPrefix,
          method: req.method,
          path: req.originalUrl.split("?")[0].slice(0, 191),
          statusCode: res.statusCode,
          durationMs: Math.min(Date.now() - startedAt, 2_147_483_647),
          ip: req.ip ? req.ip.slice(0, 64) : null,
          userAgent: req.get("user-agent")?.slice(0, 512) ?? null,
          recipientMasked: recipient,
        },
      })
      .catch(() => undefined);
  });
  next();
}
