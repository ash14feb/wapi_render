import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { sendTemplateSchema } from "../validators/whatsapp.validator";
import { sendTemplate, WhatsappServiceError } from "../services/whatsapp/whatsapp.service";
import { listTemplates, syncTemplates } from "../services/whatsapp/templates.service";
import { completeOnboarding, onboardingConfig } from "../services/whatsapp/onboarding.service";
import { completeOnboardingSchema } from "../validators/onboarding.validator";
import { createTemplate, createTemplateDraft, createTemplateSchema, submitTemplate } from "../services/whatsapp/templates.service";
import { sendError, sendSuccess } from "../utils/response";

export async function sendTemplateHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth;
  if (!auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }

  const parsed = sendTemplateSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }

  try {
    const result = await sendTemplate(auth.tenantId, parsed.data, { source: "DASHBOARD" });
    sendSuccess(res, result, 201);
  } catch (err) {
    if (err instanceof WhatsappServiceError) {
      sendError(res, err.code, err.message, err.status);
      return;
    }
    sendError(res, "WHATSAPP_SEND_FAILED", "Unable to send WhatsApp message", 502);
  }
}

const syncTemplatesSchema = z.object({
  whatsappAccountId: z.string().min(1).max(64).optional(),
});

export async function syncTemplatesHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = syncTemplatesSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    sendSuccess(res, await syncTemplates(req.auth.tenantId, parsed.data.whatsappAccountId));
  } catch (err) {
    if (err instanceof WhatsappServiceError) sendError(res, err.code, err.message, err.status, err.details);
    else sendError(res, "TEMPLATE_SYNC_FAILED", "Unable to sync templates", 502);
  }
}

export async function listTemplatesHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  sendSuccess(res, await listTemplates(req.auth.tenantId));
}

/** GET /api/v1/whatsapp/accounts — tenant's numbers. Never includes tokens. */
export async function listAccountsHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  sendSuccess(
    res,
    await prisma.whatsappAccount.findMany({
      where: { tenantId: req.auth.tenantId },
      select: {
        id: true,
        businessName: true,
        displayPhoneNumber: true,
        wabaId: true,
        phoneNumberId: true,
        status: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    }),
  );
}

/** GET /api/v1/whatsapp/onboarding/config — public halves for the Embedded Signup popup. */
export function onboardingConfigHandler(req: Request, res: Response): void {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  sendSuccess(res, onboardingConfig());
}

/** POST /api/v1/whatsapp/onboarding/complete — exchange signup code, connect numbers. */
export async function completeOnboardingHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = completeOnboardingSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    sendSuccess(res, await completeOnboarding(req.auth.tenantId, parsed.data), 201);
  } catch (err) {
    if (err instanceof WhatsappServiceError) {
      sendError(res, err.code, err.message, err.status);
      return;
    }
    console.error("[whatsapp.onboarding] unexpected failure:", err);
    const detail = err instanceof Error ? err.message : "unknown error";
    sendError(res, "ONBOARDING_FAILED", `Unable to complete WhatsApp onboarding: ${detail}`.slice(0, 400), 502);
  }
}

export async function createTemplateHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = createTemplateSchema.safeParse(req.body);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => ({
      field: i.path.join(".") || "body",
      message: i.message,
    }));
    const message = issues[0] ? `${issues[0].field}: ${issues[0].message}` : "Invalid request body";
    sendError(res, "VALIDATION_ERROR", message, 400, { issues });
    return;
  }
  try {
    sendSuccess(res, await createTemplate(req.auth.tenantId, parsed.data), 201);
  } catch (err) {
    if (err instanceof WhatsappServiceError) sendError(res, err.code, err.message, err.status, err.details);
    else sendError(res, "TEMPLATE_CREATE_FAILED", "Unable to create template", 502);
  }
}

/** POST /api/v1/whatsapp/templates/drafts — persist an editable draft; never calls Meta. */
export async function createTemplateDraftHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = createTemplateSchema.safeParse(req.body);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => ({
      field: i.path.join(".") || "body",
      message: i.message,
    }));
    const message = issues[0] ? `${issues[0].field}: ${issues[0].message}` : "Invalid request body";
    sendError(res, "VALIDATION_ERROR", message, 400, { issues });
    return;
  }
  try {
    sendSuccess(res, await createTemplateDraft(req.auth.tenantId, parsed.data), 201);
  } catch (err) {
    if (err instanceof WhatsappServiceError) sendError(res, err.code, err.message, err.status, err.details);
    else sendError(res, "TEMPLATE_DRAFT_SAVE_FAILED", "Unable to save the template draft", 502);
  }
}

/** POST /api/v1/whatsapp/templates/:id/submit — submits a saved draft to Meta for review. */
export async function submitTemplateHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    sendSuccess(res, await submitTemplate(req.auth.tenantId, req.params.id), 201);
  } catch (err) {
    if (err instanceof WhatsappServiceError) sendError(res, err.code, err.message, err.status, err.details);
    else sendError(res, "TEMPLATE_SUBMIT_FAILED", "Unable to submit the template", 502);
  }
}
