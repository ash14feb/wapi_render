import { Router } from "express";
import { authenticate } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import {
  socialBrandLogoUploadHandler,
  socialBrandingHandler,
  socialCreatePostHandler,
  socialGalleryHandler,
  socialListPostsHandler,
  socialMediaAuthHandler,
  socialTargetsHandler,
} from "../controllers/social.controller";

export const socialRouter = Router();

const adminOnly = requireRole("OWNER", "ADMIN");

socialRouter.get("/social/targets", authenticate, socialTargetsHandler);
socialRouter.get("/social/media/auth", authenticate, socialMediaAuthHandler);
socialRouter.get("/social/gallery", authenticate, socialGalleryHandler);
socialRouter.get("/social/branding", authenticate, socialBrandingHandler);
socialRouter.post("/social/branding/logo", authenticate, adminOnly, socialBrandLogoUploadHandler);
socialRouter.post("/social/posts", authenticate, socialCreatePostHandler);
socialRouter.get("/social/posts", authenticate, socialListPostsHandler);
