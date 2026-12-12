import type { Request, Response } from "express";
import { prisma } from "../config/prisma";
import { sendTemplate, WhatsappServiceError } from "../services/whatsapp/whatsapp.service";
import { listTemplates } from "../services/whatsapp/templates.service";
import { listConversations, listMessages } from "../services/whatsapp/conversations.service";
import { upload, uploadMedia } from "../services/whatsapp/media.service";
import { publicSendTemplateSchema, type PublicSendTemplateInput } from "../validators/public.validator";
import { sendTemplateSchema } from "../validators/whatsapp.validator";
import { createContactSchema, updateContactSchema } from "../validators/contacts.validator";
import {
  contactDetailsSelect,
  ensureGroup,
  setContactLabels,
} from "../services/contacts/contacts.service";
import { sendError, sendSuccess } from "../utils/response";

function serviceFailure(res: Response, err: unknown, fallbackCode: string, fallbackMessage: string): void {
  if (err instanceof WhatsappServiceError) {
    sendError(res, err.code, err.message, err.status, err.details);
    return;
  }
  sendError(res, fallbackCode, fallbackMessage, 500);
}

function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Maps tenant-friendly aliases (variables, headerMedia) onto Meta components. */
function buildComponents(input: PublicSendTemplateInput): Array<Record<string, unknown>> {
  const components = [...(input.components ?? [])] as Array<Record<string, unknown>>;

  const hasBody = components.some((c) => c.type === "body");
  if (!hasBody && input.variables && input.variables.length > 0) {
    components.push({
      type: "body",
      parameters: input.variables.map((text) => ({ type: "text", text })),
    });
  }

  const hasHeader = components.some((c) => c.type === "header");
  if (!hasHeader && input.headerMedia) {
    const { type, link, id, filename } = input.headerMedia;
    const media: Record<string, unknown> = link ? { link } : { id };
    if (type === "document" && filename) media.filename = filename;
    components.push({ type: "header", parameters: [{ type, [type]: media }] });
  }

  return components;
}

async function resolveAccountId(tenantId: string, phoneNumberId?: string): Promise<string | undefined> {
  if (!phoneNumberId) return undefined;
  const account = await prisma.whatsappAccount.findFirst({
    where: { tenantId, phoneNumberId },
    select: { id: true },
  });
  if (!account) {
    throw new WhatsappServiceError(
      "WHATSAPP_ACCOUNT_NOT_FOUND",
      `No connected WhatsApp number with phoneNumberId ${phoneNumberId}`,
      404,
    );
  }
  return account.id;
}

export async function publicMeHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: principal.tenantId },
      select: { name: true },
    });
    sendSuccess(res, {
      tenant: { name: tenant?.name ?? null },
      key: {
        name: principal.keyName,
        environment: principal.environment,
        scopes: principal.scopes,
      },
    });
  } catch {
    sendError(res, "INTERNAL_ERROR", "Unable to load workspace", 500);
  }
}

export async function publicListNumbersHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  try {
    const items = await prisma.whatsappAccount.findMany({
      where: { tenantId: principal.tenantId },
      select: { phoneNumberId: true, displayPhoneNumber: true, businessName: true, status: true },
      orderBy: { createdAt: "asc" },
    });
    sendSuccess(res, { items });
  } catch {
    sendError(res, "INTERNAL_ERROR", "Unable to list numbers", 500);
  }
}

export async function publicListTemplatesHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  try {
    const templates = await listTemplates(principal.tenantId);
    sendSuccess(res, {
      items: templates.map((t) => ({
        name: t.name,
        language: t.language,
        category: t.category,
        status: t.status,
        components: parseJson(t.componentsJson),
      })),
    });
  } catch {
    sendError(res, "INTERNAL_ERROR", "Unable to list templates", 500);
  }
}

export async function publicSendTemplateHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  const parsed = publicSendTemplateSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }

  try {
    const accountId = await resolveAccountId(principal.tenantId, parsed.data.phoneNumberId);
    const components = buildComponents(parsed.data);
    const input = sendTemplateSchema.safeParse({
      to: parsed.data.to,
      templateName: parsed.data.templateName,
      language: parsed.data.language,
      ...(components.length > 0 ? { components } : {}),
      ...(accountId ? { whatsappAccountId: accountId } : {}),
    });
    if (!input.success) {
      sendError(res, "VALIDATION_ERROR", "Invalid template parameters", 400, input.error.flatten());
      return;
    }
    const result = await sendTemplate(principal.tenantId, input.data);
    sendSuccess(res, result, 201);
  } catch (err) {
    serviceFailure(res, err, "WHATSAPP_SEND_FAILED", "Unable to send WhatsApp message");
  }
}

export function publicUploadMediaHandler(req: Request, res: Response): void {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  const single = upload.single("file");
  single(req, res, (err: unknown) => {
    void (async () => {
      if (err) {
        sendError(res, "VALIDATION_ERROR", err instanceof Error ? err.message : "Upload failed", 400);
        return;
      }
      if (!req.file) {
        sendError(res, "VALIDATION_ERROR", "Attach a file as multipart field 'file'", 400);
        return;
      }
      try {
        const phoneNumberId =
          typeof req.body?.phoneNumberId === "string" ? req.body.phoneNumberId : undefined;
        const accountId = await resolveAccountId(principal.tenantId, phoneNumberId);
        const result = await uploadMedia(principal.tenantId, req.file, accountId, "send");
        sendSuccess(
          res,
          { mediaId: result.handle, mimeType: result.mimeType, size: result.size },
          201,
        );
      } catch (e) {
        serviceFailure(res, e, "MEDIA_UPLOAD_FAILED", "Unable to upload media");
      }
    })();
  });
}

export async function publicListConversationsHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  const search = typeof req.query.search === "string" ? req.query.search : undefined;
  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
  const rawLimit = typeof req.query.limit === "string" ? Number(req.query.limit) : 25;
  const limit = Number.isFinite(rawLimit) ? rawLimit : 25;
  try {
    const result = await listConversations(principal.tenantId, search, cursor, limit);
    sendSuccess(res, {
      items: result.items.map((c) => ({
        id: c.id,
        status: c.status,
        lastMessageAt: c.lastMessageAt,
        contact: { phone: c.contact.phone, name: c.contact.name, profileName: c.contact.profileName },
        number: {
          displayPhoneNumber: c.whatsappAccount.displayPhoneNumber,
          businessName: c.whatsappAccount.businessName,
        },
        lastMessage: c.lastMessage
          ? {
              direction: c.lastMessage.direction,
              type: c.lastMessage.messageType,
              text: c.lastMessage.textContent,
              status: c.lastMessage.status,
              timestamp: c.lastMessage.messageTimestamp,
            }
          : null,
        unreadCount: c.unreadCount,
      })),
      nextCursor: result.nextCursor,
    });
  } catch (err) {
    serviceFailure(res, err, "CONVERSATIONS_FAILED", "Unable to list conversations");
  }
}

export async function publicListMessagesHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
  const rawLimit = typeof req.query.limit === "string" ? Number(req.query.limit) : 50;
  const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
  try {
    const result = await listMessages(principal.tenantId, req.params.id, cursor, limit);
    sendSuccess(res, {
      items: result.items.map((m) => ({
        id: m.id,
        direction: m.direction,
        type: m.messageType,
        text: m.textContent,
        mediaId: m.mediaId,
        mediaUrl: m.mediaUrl,
        status: m.status,
        whatsappMessageId: m.whatsappMessageId,
        timestamp: m.messageTimestamp,
      })),
      nextCursor: result.nextCursor,
    });
  } catch (err) {
    serviceFailure(res, err, "MESSAGES_FAILED", "Unable to list messages");
  }
}

export async function publicAnalyticsSummaryHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  try {
    const [messagesToday, deliveredToday, openConversations, totalContacts] = await Promise.all([
      prisma.message.count({ where: { tenantId: principal.tenantId, createdAt: { gte: startOfDay } } }),
      prisma.message.count({
        where: { tenantId: principal.tenantId, status: "DELIVERED", createdAt: { gte: startOfDay } },
      }),
      prisma.conversation.count({ where: { tenantId: principal.tenantId, status: "OPEN" } }),
      prisma.contact.count({ where: { tenantId: principal.tenantId } }),
    ]);
    sendSuccess(res, { messagesToday, deliveredToday, openConversations, totalContacts });
  } catch {
    sendError(res, "INTERNAL_ERROR", "Unable to load analytics", 500);
  }
}

export async function publicListContactsHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
  try {
    const take = 50;
    const items = await prisma.contact.findMany({
      where: {
        tenantId: principal.tenantId,
        ...(search
          ? { OR: [{ phone: { startsWith: search } }, { name: { startsWith: search } }] }
          : {}),
      },
      select: contactDetailsSelect,
      orderBy: { createdAt: "desc" },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: take + 1,
    });
    const hasMore = items.length > take;
    const page = (hasMore ? items.slice(0, take) : items).map(({ labelLinks, ...rest }) => ({
      ...rest,
      labels: labelLinks.map((link) => link.label),
    }));
    sendSuccess(res, { items: page, nextCursor: hasMore ? page[page.length - 1].id : null });
  } catch {
    sendError(res, "CONTACTS_FAILED", "Unable to list contacts", 500);
  }
}

export async function publicCreateContactHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  const parsed = createContactSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    const { group, labels, ...rest } = parsed.data;
    const groupName = group?.trim();
    const groupId = groupName ? (await ensureGroup(principal.tenantId, groupName)).id : null;
    const contact = await prisma.contact.create({
      data: {
        tenantId: principal.tenantId,
        phone: rest.phone,
        name: rest.name,
        profileName: rest.profileName,
        email: rest.email || undefined,
        tags: rest.tags,
        source: "API",
        groupId,
      },
      select: { id: true },
    });
    if (labels && labels.length > 0) {
      await setContactLabels(principal.tenantId, contact.id, labels);
    }
    const hydrated = await prisma.contact.findUnique({
      where: { id: contact.id },
      select: contactDetailsSelect,
    });
    sendSuccess(
      res,
      hydrated
        ? (({ labelLinks, ...rest2 }) => ({ ...rest2, labels: labelLinks.map((link) => link.label) }))(hydrated)
        : contact,
      201,
    );
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      sendError(res, "CONTACT_EXISTS", "A contact with this phone number already exists", 409);
      return;
    }
    sendError(res, "CONTACT_FAILED", "Unable to create contact", 500);
  }
}

export async function publicUpdateContactHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  const parsed = updateContactSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    const existing = await prisma.contact.findFirst({
      where: { id: req.params.id, tenantId: principal.tenantId },
      select: { id: true },
    });
    if (!existing) {
      sendError(res, "CONTACT_NOT_FOUND", "Contact not found", 404);
      return;
    }
    const { group, labels, ...rest } = parsed.data;
    const data: {
      phone?: string;
      name?: string;
      profileName?: string;
      email?: string | null;
      tags?: string;
      groupId?: string | null;
    } = {};
    if (rest.phone !== undefined) data.phone = rest.phone;
    if (rest.name !== undefined) data.name = rest.name;
    if (rest.profileName !== undefined) data.profileName = rest.profileName;
    if (rest.email !== undefined) data.email = rest.email === "" ? null : rest.email;
    if (rest.tags !== undefined) data.tags = rest.tags;
    if (group !== undefined) {
      const groupName = group?.trim();
      data.groupId = groupName ? (await ensureGroup(principal.tenantId, groupName)).id : null;
    }
    await prisma.contact.update({ where: { id: existing.id }, data });
    if (labels !== undefined) {
      await setContactLabels(principal.tenantId, existing.id, labels);
    }
    const hydrated = await prisma.contact.findUnique({
      where: { id: existing.id },
      select: contactDetailsSelect,
    });
    sendSuccess(
      res,
      hydrated
        ? (({ labelLinks, ...rest2 }) => ({ ...rest2, labels: labelLinks.map((link) => link.label) }))(hydrated)
        : { id: existing.id },
    );
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      sendError(res, "CONTACT_EXISTS", "A contact with this phone number already exists", 409);
      return;
    }
    sendError(res, "CONTACT_FAILED", "Unable to update contact", 500);
  }
}

export async function publicDeleteContactHandler(req: Request, res: Response): Promise<void> {
  const principal = req.apiKey;
  if (!principal) {
    sendError(res, "UNAUTHORIZED", "API key required", 401);
    return;
  }
  try {
    const existing = await prisma.contact.findFirst({
      where: { id: req.params.id, tenantId: principal.tenantId },
      select: { id: true },
    });
    if (!existing) {
      sendError(res, "CONTACT_NOT_FOUND", "Contact not found", 404);
      return;
    }
    await prisma.contact.delete({ where: { id: existing.id } });
    sendSuccess(res, { deleted: true });
  } catch {
    sendError(res, "CONTACT_FAILED", "Unable to delete contact", 500);
  }
}