import type { NextFunction, Request, Response } from "express";
import { prisma } from "../config/prisma";
import { isOriginAllowed } from "../services/website/website.service";

/**
 * CORS for the public widget API. Unlike the app API, the allowed origin is
 * per-channel (configured in Settings), so the site key is read from ?key=,
 * which is also present on preflight requests.
 */
export async function widgetCors(req: Request, res: Response, next: NextFunction): Promise<void> {
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Site-Key");
  res.setHeader("Access-Control-Max-Age", "86400");
  // Helmet defaults this to same-origin, which would block the cross-site widget.
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");

  const origin = req.headers.origin;
  if (origin) {
    const siteKey = typeof req.query.key === "string" ? req.query.key : req.get("x-site-key") ?? "";
    const channel = siteKey
      ? await prisma.websiteChannel
          .findUnique({
            where: { siteKey },
            select: { enabled: true, allowedOrigins: true },
          })
          .catch(() => null)
      : null;
    if (channel && channel.enabled && isOriginAllowed(origin, channel.allowedOrigins)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
    } else if (req.method === "OPTIONS") {
      res.status(403).end();
      return;
    }
  }

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
}
