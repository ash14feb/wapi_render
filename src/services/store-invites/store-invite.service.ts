import QRCode from "qrcode";
import { prisma } from "../../config/prisma";
import { primaryFrontendUrl } from "../../config/env";
import { sendTemplate } from "../whatsapp/whatsapp.service";
import { ensureInviteContact } from "../contacts/contacts.service";
import type { CreateStoreInviteInput } from "../../validators/storeInvite.validator";

export class StoreInviteServiceError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "StoreInviteServiceError";
    this.code = code;
    this.status = status;
  }
}

export interface StoreInviteView {
  id: string;
  name: string;
  slug: string;
  welcomeMessage: string | null;
  sendTemplate: boolean;
  templateName: string | null;
  templateLanguage: string | null;
  status: string;
  createdAt: Date;
  publicUrl: string;
  qrDataUrl: string;
  contactCount: number;
}

export interface InviteContactView {
  id: string;
  name: string;
  phoneNumber: string;
  status: string;
  errorMessage: string | null;
  createdAt: Date;
  sentAt: Date | null;
  invite: { id: string; name: string };
}

export function slugify(value: string, fallback = "store"): string {
  const base = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${base || fallback}-${suffix}`;
}

export function storeInvitePublicUrl(slug: string): string {
  return `${primaryFrontendUrl()}/store-invite/${slug}`;
}

export async function qrFor(url: string): Promise<string> {
  return QRCode.toDataURL(url, {
    width: 480,
    margin: 1,
    errorCorrectionLevel: "M",
    color: { dark: "#0f172a", light: "#ffffff" },
  });
}

function toView(
  row: {
    id: string;
    name: string;
    slug: string;
    welcomeMessage: string | null;
    sendTemplate: boolean;
    templateName: string | null;
    templateLanguage: string | null;
    status: string;
    createdAt: Date;
    _count?: { contacts: number };
  },
  publicUrl: string,
  qrDataUrl: string,
): StoreInviteView {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    welcomeMessage: row.welcomeMessage,
    sendTemplate: row.sendTemplate,
    templateName: row.templateName,
    templateLanguage: row.templateLanguage,
    status: row.status,
    createdAt: row.createdAt,
    publicUrl,
    qrDataUrl,
    contactCount: row._count?.contacts ?? 0,
  };
}

export async function listStoreInvites(tenantId: string): Promise<StoreInviteView[]> {
  const rows = await prisma.storeInvite.findMany({
    where: { tenantId },
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { contacts: true } } },
  });
  return Promise.all(
    rows.map(async (row) => {
      const publicUrl = storeInvitePublicUrl(row.slug);
      return toView(row, publicUrl, await qrFor(publicUrl));
    }),
  );
}

export async function createStoreInvite(
  tenantId: string,
  input: CreateStoreInviteInput,
): Promise<StoreInviteView> {
  let slug = slugify(input.name);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const clash = await prisma.storeInvite.findUnique({ where: { slug }, select: { id: true } });
    if (!clash) break;
    slug = slugify(input.name);
  }

  const row = await prisma.storeInvite.create({
    data: {
      tenantId,
      name: input.name,
      slug,
      welcomeMessage: input.welcomeMessage ?? null,
      sendTemplate: input.sendTemplate,
      templateName: input.sendTemplate ? input.templateName ?? null : null,
      templateLanguage: input.sendTemplate ? input.templateLanguage ?? null : null,
    },
    include: { _count: { select: { contacts: true } } },
  });
  const publicUrl = storeInvitePublicUrl(row.slug);
  return toView(row, publicUrl, await qrFor(publicUrl));
}

export async function deleteStoreInvite(tenantId: string, id: string): Promise<void> {
  const removed = await prisma.storeInvite.deleteMany({ where: { id, tenantId } });
  if (removed.count === 0) {
    throw new StoreInviteServiceError("STORE_INVITE_NOT_FOUND", "Store invite not found", 404);
  }
}

export async function listInviteContacts(
  tenantId: string,
  inviteId?: string,
): Promise<InviteContactView[]> {
  const rows = await prisma.inviteContact.findMany({
    where: { tenantId, ...(inviteId ? { storeInviteId: inviteId } : {}) },
    orderBy: { createdAt: "desc" },
    take: 500,
    include: { invite: { select: { id: true, name: true } } },
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    phoneNumber: row.phoneNumber,
    status: row.status,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
    sentAt: row.sentAt,
    invite: row.invite,
  }));
}

export async function getPublicStoreInvite(slug: string) {
  const invite = await prisma.storeInvite.findFirst({
    where: { slug, status: "ACTIVE" },
    select: {
      name: true,
      welcomeMessage: true,
      tenant: { select: { name: true } },
    },
  });
  if (!invite) {
    throw new StoreInviteServiceError("STORE_INVITE_NOT_FOUND", "This invite link is not active", 404);
  }
  return {
    name: invite.name,
    welcomeMessage: invite.welcomeMessage,
    businessName: invite.tenant.name,
  };
}

/** E.164-ish: keep digits, require 8-15 of them, always store with leading +. */
export function normalizeInvitePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) {
    throw new StoreInviteServiceError("INVITE_PHONE_INVALID", "Enter a valid phone number with country code", 422);
  }
  // Local Indian mobile entry: customers type 10 digits, we add the country code.
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

/** Body params for a template's {{1}}..{{n}} placeholders (customer name repeated). */
async function templateComponents(
  tenantId: string,
  templateName: string,
  language: string,
  customerName: string,
) {
  const template = await prisma.messageTemplate.findFirst({
    where: { tenantId, name: templateName, language },
    select: { componentsJson: true },
  });
  if (!template?.componentsJson) return undefined;
  try {
    const components = JSON.parse(template.componentsJson) as Array<{ type?: string; text?: string }>;
    const body = components.find((c) => String(c.type ?? "").toUpperCase() === "BODY");
    if (!body?.text) return undefined;
    const indexes = [...body.text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    const count = indexes.length > 0 ? Math.max(...indexes) : 0;
    if (count === 0) return undefined;
    return [
      {
        type: "body" as const,
        parameters: Array.from({ length: count }, () => ({ type: "text" as const, text: customerName })),
      },
    ];
  } catch {
    return undefined;
  }
}

export async function submitInviteContact(
  slug: string,
  input: { name: string; phone: string },
): Promise<{ id: string; status: string }> {
  const invite = await prisma.storeInvite.findFirst({
    where: { slug, status: "ACTIVE" },
  });
  if (!invite) {
    throw new StoreInviteServiceError("STORE_INVITE_NOT_FOUND", "This invite link is not active", 404);
  }

  const phoneNumber = normalizeInvitePhone(input.phone);
  const contact = await prisma.inviteContact.create({
    data: {
      tenantId: invite.tenantId,
      storeInviteId: invite.id,
      name: input.name,
      phoneNumber,
      status: invite.sendTemplate && invite.templateName ? "PENDING" : "RECEIVED",
    },
  });

  // Every QR registration lands in the tenant's Contacts directory under the
  // auto-managed "Store QR" group, whether or not the template send succeeds.
  await ensureInviteContact(invite.tenantId, {
    phone: phoneNumber,
    name: input.name,
    templateName: invite.templateName,
  }).catch(() => undefined);

  if (invite.sendTemplate && invite.templateName) {
    try {
      const components = await templateComponents(
        invite.tenantId,
        invite.templateName,
        invite.templateLanguage ?? "en",
        input.name,
      );
      await sendTemplate(invite.tenantId, {
        to: phoneNumber,
        templateName: invite.templateName,
        language: invite.templateLanguage ?? "en",
        ...(components ? { components } : {}),
      });
      await prisma.inviteContact.update({
        where: { id: contact.id },
        data: { status: "SENT", sentAt: new Date(), errorMessage: null },
      });
      return { id: contact.id, status: "SENT" };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Invite message failed";
      await prisma.inviteContact
        .update({
          where: { id: contact.id },
          data: { status: "FAILED", errorMessage: message.slice(0, 2000) },
        })
        .catch(() => undefined);
      return { id: contact.id, status: "FAILED" };
    }
  }

  return { id: contact.id, status: contact.status };
}
