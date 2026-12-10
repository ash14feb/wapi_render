import { Router } from "express";
import { dashboardSummaryHandler, dashboardUnreadHandler } from "../controllers/dashboard.controller";
import { authenticate } from "../middleware/auth";

export const dashboardRouter = Router();

dashboardRouter.get("/dashboard/summary", authenticate, dashboardSummaryHandler);
dashboardRouter.get("/dashboard/unread", authenticate, dashboardUnreadHandler);
