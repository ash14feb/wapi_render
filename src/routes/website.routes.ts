import express, { Router } from "express";
import { authenticate } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { widgetApiRateLimiter, widgetSendRateLimiter } from "../middleware/publicRateLimit";
import {
  websiteChannelsHandler,
  websiteConversationsHandler,
  websiteCreateChannelHandler,
  websiteDeleteChannelHandler,
  websiteMarkReadHandler,
  websiteSendMessageHandler,
  websiteThreadHandler,
  websiteUpdateChannelHandler,
  widgetConfigHandler,
  widgetPollHandler,
  widgetSendHandler,
  widgetSessionHandler,
} from "../controllers/website.controller";

const adminOnly = requireRole("OWNER", "ADMIN");

/** Authenticated management API — mounted at /api/v1. */
export const websiteRouter = Router();

websiteRouter.get("/website/channels", authenticate, websiteChannelsHandler);
websiteRouter.post("/website/channels", authenticate, adminOnly, websiteCreateChannelHandler);
websiteRouter.patch("/website/channels/:id", authenticate, adminOnly, websiteUpdateChannelHandler);
websiteRouter.delete("/website/channels/:id", authenticate, adminOnly, websiteDeleteChannelHandler);

websiteRouter.get("/website/conversations", authenticate, websiteConversationsHandler);
websiteRouter.get("/website/conversations/:id", authenticate, websiteThreadHandler);
websiteRouter.post("/website/conversations/:id/messages", authenticate, websiteSendMessageHandler);
websiteRouter.post("/website/conversations/:id/read", authenticate, websiteMarkReadHandler);

/** Public widget API — mounted at /api/public/widget, before the app CORS policy. */
export const widgetRouter = Router();
widgetRouter.use(express.json({ limit: "16kb" }), widgetApiRateLimiter);

widgetRouter.get("/config", widgetConfigHandler);
widgetRouter.post("/session", widgetSessionHandler);
widgetRouter.get("/messages", widgetPollHandler);
widgetRouter.post("/messages", widgetSendRateLimiter, widgetSendHandler);
