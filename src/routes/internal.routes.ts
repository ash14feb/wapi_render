import { timingSafeEqual } from "crypto";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { verifyApiKey } from "../services/api-keys/api-key.service";
import { sendTemplate, WhatsappServiceError } from "../services/whatsapp/whatsapp.service";
import { sendTemplateSchema } from "../validators/whatsapp.validator";
import { sendError, sendSuccess } from "../utils/response";

/**
 * Internal, undocumented OTP endpoint for the approved `login_otpcode`
 * template. Deliberately outside /api/public and absent from OpenAPI/Postman.
 * Rotate this key and move it to an env var if this file is ever public.
 */
const OTP_SENDER_KEY =
  "ul_live_bb5fcaba68a52a178a_ct57S_VJQ2DjR2VcdNkf_vhU8_A6924uevkzPjT_M9E";

const TEMPLATE_NAME = "login_otpcode";
const TEMPLATE_LANGUAGE = "en";

const otpRequestSchema = z.object({
  phone: z
    .string()
    .trim()
    .regex(/^\+?[1-9]\d{7,14}$/, "Phone must be E.164 digits, e.g. 919986439557"),
  otp: z.string().trim().regex(/^\d{4,8}$/, "OTP must be 4-8 digits"),
});

const otpRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMITED", message: "Too many OTP requests" },
  },
});

/** Optional second wall: set INTERNAL_OTP_SECRET and send X-Internal-Otp-Secret. */
function sharedSecretOk(provided: string | undefined): boolean {
  const expected = process.env.INTERNAL_OTP_SECRET;
  if (!expected) return true;
  const a = Buffer.from(provided ?? "");
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const internalRouter = Router();

internalRouter.post("/otp", otpRateLimiter, async (req, res) => {
  if (!sharedSecretOk(req.header("x-internal-otp-secret"))) {
    sendError(res, "UNAUTHORIZED", "Invalid internal secret", 401);
    return;
  }

  const parsed = otpRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }

  const principal = await verifyApiKey(OTP_SENDER_KEY);
  if (!principal) {
    sendError(res, "OTP_SENDER_UNAVAILABLE", "OTP sender key is invalid, revoked or expired", 503);
    return;
  }
  if (!principal.scopes.includes("messages:send")) {
    sendError(res, "OTP_SENDER_UNAVAILABLE", "OTP sender key lacks messages:send", 503);
    return;
  }

  const { phone, otp } = parsed.data;
  const input = sendTemplateSchema.safeParse({
    to: phone,
    templateName: TEMPLATE_NAME,
    language: TEMPLATE_LANGUAGE,
    components: [
      { type: "body", parameters: [{ type: "text", text: otp }] },
      {
        type: "button",
        sub_type: "url",
        index: "0",
        parameters: [{ type: "text", text: otp }],
      },
    ],
  });
  if (!input.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid template parameters", 400, input.error.flatten());
    return;
  }

  try {
    const result = await sendTemplate(principal.tenantId, input.data);
    sendSuccess(res, result, 201);
  } catch (err) {
    if (err instanceof WhatsappServiceError) {
      sendError(res, err.code, err.message, err.status);
      return;
    }
    sendError(res, "WHATSAPP_SEND_FAILED", "Unable to send OTP", 500);
  }
});