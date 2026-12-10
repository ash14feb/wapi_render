import { Router } from "express";
import { apiKeyAuth, requireScope } from "../middleware/apiKeyAuth";
import { apiUsageLog } from "../middleware/apiUsageLog";
import { publicApiRateLimiter } from "../middleware/publicRateLimit";
import {
  publicAnalyticsSummaryHandler,
  publicCreateContactHandler,
  publicDeleteContactHandler,
  publicListContactsHandler,
  publicListConversationsHandler,
  publicListMessagesHandler,
  publicListNumbersHandler,
  publicListTemplatesHandler,
  publicMeHandler,
  publicSendTemplateHandler,
  publicUpdateContactHandler,
  publicUploadMediaHandler,
} from "../controllers/public.controller";

/**
 * Tenant-facing public API. API-key auth only; every handler derives the
 * tenant from the key. Internal dashboard routes live under /api/v1 and are
 * never mounted here.
 */
export const publicRouter = Router();

publicRouter.use(apiKeyAuth, apiUsageLog, publicApiRateLimiter);

publicRouter.get("/me", publicMeHandler);

publicRouter.get("/numbers", requireScope("whatsapp:read"), publicListNumbersHandler);
publicRouter.get("/templates", requireScope("templates:read"), publicListTemplatesHandler);

publicRouter.post("/messages/template", requireScope("messages:send"), publicSendTemplateHandler);
publicRouter.post("/media", requireScope("media:write"), publicUploadMediaHandler);

publicRouter.get("/conversations", requireScope("conversations:read"), publicListConversationsHandler);
publicRouter.get(
  "/conversations/:id/messages",
  requireScope("conversations:read"),
  publicListMessagesHandler,
);

publicRouter.get("/analytics/summary", requireScope("analytics:read"), publicAnalyticsSummaryHandler);

publicRouter.get("/contacts", requireScope("contacts:read"), publicListContactsHandler);
publicRouter.post("/contacts", requireScope("contacts:write"), publicCreateContactHandler);
publicRouter.put("/contacts/:id", requireScope("contacts:write"), publicUpdateContactHandler);
publicRouter.delete("/contacts/:id", requireScope("contacts:write"), publicDeleteContactHandler);