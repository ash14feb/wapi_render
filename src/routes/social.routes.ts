import { Router } from "express";
import { authenticate } from "../middleware/auth";
import {
  socialCreatePostHandler,
  socialListPostsHandler,
  socialMediaAuthHandler,
  socialTargetsHandler,
} from "../controllers/social.controller";

export const socialRouter = Router();

socialRouter.get("/social/targets", authenticate, socialTargetsHandler);
socialRouter.get("/social/media/auth", authenticate, socialMediaAuthHandler);
socialRouter.post("/social/posts", authenticate, socialCreatePostHandler);
socialRouter.get("/social/posts", authenticate, socialListPostsHandler);
