import express from "express";
import cors from "cors";
import helmet from "helmet";
import { config } from "./config/env";
import { healthRouter } from "./routes/health.routes";
import { authRouter } from "./routes/auth.routes";
import { campaignsRouter } from "./routes/campaigns.routes";
import { contactsRouter } from "./routes/contacts.routes";
import { dashboardRouter } from "./routes/dashboard.routes";
import { whatsappRouter } from "./routes/whatsapp.routes";
import { conversationsRouter } from "./routes/conversations.routes";
import { mediaRouter } from "./routes/media.routes";
import { realtimeRouter } from "./routes/realtime.routes";
import { webhookRouter } from "./routes/webhook.routes";
import { botsRouter } from "./routes/bots.routes";
import { shopifyRouter } from "./routes/shopify.routes";
import { googleRouter } from "./routes/google.routes";
import { instagramRouter } from "./routes/instagram.routes";
import { facebookRouter } from "./routes/facebook.routes";
import { socialRouter } from "./routes/social.routes";
import { flowsRouter } from "./routes/flows.routes";
import { aiRouter } from "./routes/ai.routes";
import { apiKeysRouter } from "./routes/apiKeys.routes";
import { storeInviteRouter } from "./routes/storeInvite.routes";
import { reviewRouter } from "./routes/review.routes";
import { publicRouter } from "./routes/public.routes";
import { publicDocsRouter } from "./routes/publicDocs.routes";
import { internalRouter } from "./routes/internal.routes";
import { websiteRouter, widgetRouter } from "./routes/website.routes";
import { mobileRouter } from "./routes/mobile.routes";
import { widgetCors } from "./middleware/widgetCors";
import { widgetScriptHandler } from "./controllers/website.controller";
import { errorHandler } from "./middleware/errorHandler";

export function createApp(): express.Express {
  const app = express();

  // Behind Vercel/most reverse proxies req.ip is the socket address unless
  // Express is told to trust the single forwarding hop.
  app.set("trust proxy", 1);
  app.use(helmet());

  // Website widget: served from arbitrary customer domains, so it must be
  // registered before the strict app-origin CORS policy below.
  app.get("/widget.js", widgetScriptHandler);
  // Reverse proxies commonly forward only /api/* to the backend; this alias
  // keeps the embed working when the site root is served by a static host.
  app.get("/api/widget.js", widgetScriptHandler);
  app.use("/api/public/widget", widgetCors, widgetRouter);

  const allowedOrigins = config.frontendUrl
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow non-browser requests (no Origin header, e.g. webhooks/health checks)
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin)) return callback(null, true);
        return callback(new Error(`CORS blocked for origin: ${origin}`));
      },
      credentials: true,
    }),
  );
  // Raw body captured ONLY for webhook signature verification (Meta + Shopify).
  app.use(
    "/api/v1/webhooks",
    express.json({
      limit: "1mb",
      verify: (req: import("express").Request & { rawBody?: Buffer }, _res, buf) => {
        req.rawBody = Buffer.from(buf);
      },
    }),
  );
  app.use(
    "/api/v1/integrations/shopify/webhooks",
    express.json({
      limit: "1mb",
      verify: (req: import("express").Request & { rawBody?: Buffer }, _res, buf) => {
        req.rawBody = Buffer.from(buf);
      },
    }),
  );
  app.use(express.json({ limit: "256kb" }));

  app.use(healthRouter);
  app.use("/api/v1", healthRouter);
  app.use("/api/v1", authRouter);
  app.use("/api/v1", campaignsRouter);
  app.use("/api/v1", contactsRouter);
  app.use("/api/v1", dashboardRouter);
  app.use("/api/v1", whatsappRouter);
  app.use("/api/v1", conversationsRouter);
  app.use("/api/v1", mediaRouter);
  app.use("/api/v1", realtimeRouter);
  app.use("/api/v1", webhookRouter);
  app.use("/api/v1", botsRouter);
  app.use("/api/v1", shopifyRouter);
  app.use("/api/v1", googleRouter);
  app.use("/api/v1", instagramRouter);
  app.use("/api/v1", facebookRouter);
  app.use("/api/v1", socialRouter);
  app.use("/api/v1", flowsRouter);
  app.use("/api/v1", aiRouter);
  app.use("/api/v1", apiKeysRouter);
  app.use("/api/v1", storeInviteRouter);
  app.use("/api/v1", reviewRouter);
  app.use("/api/v1", websiteRouter);
  app.use("/api/v1", mobileRouter);

  // Public tenant API — API-key auth only, isolated from /api/v1.
  app.use("/api/public", publicDocsRouter);
  app.use("/api/public/v1", publicRouter);

  // Undocumented internal OTP sender — not part of the public API surface.
  app.use("/api/internal", internalRouter);

  app.use(errorHandler);

  return app;
}
