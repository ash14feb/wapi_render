import { Router } from "express";
import {
  dashboardCommentsSeenHandler,
  dashboardSummaryHandler,
  dashboardUnreadHandler,
} from "../controllers/dashboard.controller";
import { authenticate } from "../middleware/auth";

export const dashboardRouter = Router();

dashboardRouter.get("/dashboard/summary", authenticate, dashboardSummaryHandler);
dashboardRouter.get("/dashboard/unread", authenticate, dashboardUnreadHandler);
dashboardRouter.post("/dashboard/comments/seen", authenticate, dashboardCommentsSeenHandler);
