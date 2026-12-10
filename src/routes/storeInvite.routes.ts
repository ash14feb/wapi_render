import { Router } from "express";
import { authenticate } from "../middleware/auth";
import { publicInviteRateLimiter } from "../middleware/publicRateLimit";
import {
  createStoreInviteHandler,
  deleteStoreInviteHandler,
  listInviteContactsHandler,
  listStoreInvitesHandler,
  publicStoreInviteHandler,
  submitInviteContactHandler,
} from "../controllers/storeInvite.controller";

export const storeInviteRouter = Router();

storeInviteRouter.get("/store-invites", authenticate, listStoreInvitesHandler);
storeInviteRouter.post("/store-invites", authenticate, createStoreInviteHandler);
storeInviteRouter.delete("/store-invites/:id", authenticate, deleteStoreInviteHandler);
storeInviteRouter.get("/store-invites/contacts", authenticate, listInviteContactsHandler);

// Public: scanned QR landing form (no auth, IP rate limited).
storeInviteRouter.get("/public/store-invites/:slug", publicInviteRateLimiter, publicStoreInviteHandler);
storeInviteRouter.post(
  "/public/store-invites/:slug/contacts",
  publicInviteRateLimiter,
  submitInviteContactHandler,
);
