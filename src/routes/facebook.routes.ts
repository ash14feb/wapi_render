import { Router } from "express";
import { authenticate } from "../middleware/auth";
import {
  facebookCallback,
  facebookCommentReply,
  facebookComments,
  facebookConnect,
  facebookConversations,
  facebookDisconnect,
  facebookMarkRead,
  facebookResubscribe,
  facebookSendMessage,
  facebookStatus,
  facebookThread,
  receiveFacebook,
  verifyFacebook,
} from "../controllers/facebook.controller";

export const facebookRouter = Router();

// Public Meta webhooks (challenge + HMAC inside controller).
facebookRouter.get("/webhooks/facebook", verifyFacebook);
facebookRouter.post("/webhooks/facebook", receiveFacebook);

// Facebook Login for Business connect flow.
facebookRouter.get("/integrations/facebook/status", authenticate, facebookStatus);
facebookRouter.post("/integrations/facebook/connect", authenticate, facebookConnect);
facebookRouter.delete("/integrations/facebook/disconnect", authenticate, facebookDisconnect);
// Public: Facebook redirects the client back here after login.
facebookRouter.get("/integrations/facebook/callback", facebookCallback);
facebookRouter.post("/integrations/facebook/resubscribe", authenticate, facebookResubscribe);

// Page Messenger inbox.
facebookRouter.get("/integrations/facebook/conversations", authenticate, facebookConversations);
facebookRouter.get("/integrations/facebook/conversations/:id", authenticate, facebookThread);
facebookRouter.post("/integrations/facebook/conversations/:id/messages", authenticate, facebookSendMessage);
facebookRouter.post("/integrations/facebook/conversations/:id/read", authenticate, facebookMarkRead);

// Page comments (feed webhook, separate from DMs).
facebookRouter.get("/integrations/facebook/comments", authenticate, facebookComments);
facebookRouter.post("/integrations/facebook/comments/:id/reply", authenticate, facebookCommentReply);
