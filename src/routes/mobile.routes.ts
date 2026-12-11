import { Router } from "express";
import { authenticate } from "../middleware/auth";
import {
  mobileDevicesHandler,
  mobileRegisterDeviceHandler,
  mobileUnregisterDeviceHandler,
} from "../controllers/mobile.controller";

/** Mobile-app-only endpoints. Keep new handset-specific APIs in this router. */
export const mobileRouter = Router();

mobileRouter.get("/mobile/devices", authenticate, mobileDevicesHandler);
mobileRouter.post("/mobile/devices", authenticate, mobileRegisterDeviceHandler);
mobileRouter.delete("/mobile/devices", authenticate, mobileUnregisterDeviceHandler);
