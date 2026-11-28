import { Router } from "express";
import { authenticate } from "../middleware/auth";
import {
  googleCallback,
  googleConnect,
  googleDisconnect,
  googleLocations,
  googleMediaCreate,
  googleMediaDelete,
  googleMediaList,
  googleReply,
  googleReviewsList,
  googleReviewsSync,
  googleStatus,
  googleSync,
} from "../controllers/google.controller";

export const googleRouter = Router();

googleRouter.get("/integrations/google/status", authenticate, googleStatus);
googleRouter.post("/integrations/google/connect", authenticate, googleConnect);
googleRouter.delete("/integrations/google/disconnect", authenticate, googleDisconnect);
googleRouter.post("/integrations/google/sync", authenticate, googleSync);
googleRouter.get("/integrations/google/locations", authenticate, googleLocations);
googleRouter.get("/integrations/google/reviews", authenticate, googleReviewsList);
googleRouter.post("/integrations/google/reviews/sync", authenticate, googleReviewsSync);
googleRouter.post("/integrations/google/reviews/reply", authenticate, googleReply);
googleRouter.get("/integrations/google/media", authenticate, googleMediaList);
googleRouter.post("/integrations/google/media", authenticate, googleMediaCreate);
googleRouter.delete("/integrations/google/media", authenticate, googleMediaDelete);
// Public: Google OAuth redirect back into the app.
googleRouter.get("/integrations/google/callback", googleCallback);
