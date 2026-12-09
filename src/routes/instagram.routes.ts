import { Router } from "express";
import { authenticate } from "../middleware/auth";
import {
  instagramCallback,
  instagramCommentReply,
  instagramComments,
  instagramConnect,
  instagramConversations,
  instagramDisconnect,
  instagramMarkRead,
  instagramResubscribe,
  instagramSendMessage,
  instagramStatus,
  instagramThread,
  receiveInstagram,
  verifyInstagram,
} from "../controllers/instagram.controller";

export const instagramRouter = Router();

// Public Meta webhooks (challenge + HMAC inside controller).
instagramRouter.get("/webhooks/instagram", verifyInstagram);
instagramRouter.post("/webhooks/instagram", receiveInstagram);

// Unified Login connect flow.
instagramRouter.get("/integrations/instagram/status", authenticate, instagramStatus);
instagramRouter.post("/integrations/instagram/connect", authenticate, instagramConnect);
instagramRouter.delete("/integrations/instagram/disconnect", authenticate, instagramDisconnect);
// Public: Facebook redirects the client back here after login.
instagramRouter.get("/integrations/instagram/callback", instagramCallback);

// Standalone Instagram inbox.
instagramRouter.get("/integrations/instagram/conversations", authenticate, instagramConversations);
instagramRouter.get("/integrations/instagram/conversations/:id", authenticate, instagramThread);
instagramRouter.post("/integrations/instagram/conversations/:id/messages", authenticate, instagramSendMessage);
instagramRouter.post("/integrations/instagram/conversations/:id/read", authenticate, instagramMarkRead);

// Instagram comments (webhook feed separate from DMs).
instagramRouter.get("/integrations/instagram/comments", authenticate, instagramComments);
instagramRouter.post("/integrations/instagram/comments/:id/reply", authenticate, instagramCommentReply);
instagramRouter.post("/integrations/instagram/resubscribe", authenticate, instagramResubscribe);
