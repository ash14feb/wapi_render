import { prisma } from "../../config/prisma";

export type ContactSource =
  | "MANUAL"
  | "INBOUND"
  | "API"
  | "DASHBOARD"
  | "CAMPAIGN"
  | "IMPORT"
  | "STORE_QR";

export const STORE_QR_GROUP = "Store QR";

export const contactDetailsSelect = {
  id: true,
  phone: true,
  name: true,
  profileName: true,
  email: true,
  tags: true,
  source: true,
  sourceTemplateName: true,
  groupId: true,
  createdAt: true,
  group: { select: { id: true, name: true, kind: true } },
  labelLinks: { select: { label: { select: { id: true, name: true, color: true } } } },
} as const;

/** Trims, de-duplicates (case-insensitive) and caps label names for storage. */
export function cleanLabelNames(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const name = raw.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 20) break;
  }
  return out;
}

export function ensureGroup(tenantId: string, name: string, kind = "CUSTOM") {
  return prisma.contactGroup.upsert({
    where: { tenantId_name: { tenantId, name } },
    update: {},
    create: { tenantId, name, kind },
  });
}

export function ensureStoreQrGroup(tenantId: string) {
  return prisma.contactGroup.upsert({
    where: { tenantId_name: { tenantId, name: STORE_QR_GROUP } },
    update: { kind: "STORE_QR" },
    create: { tenantId, name: STORE_QR_GROUP, kind: "STORE_QR" },
  });
}

export function ensureLabel(tenantId: string, name: string) {
  return prisma.contactLabel.upsert({
    where: { tenantId_name: { tenantId, name } },
    update: {},
    create: { tenantId, name },
  });
}

/** Replaces the contact's label set with exactly `names`. */
export async function setContactLabels(
  tenantId: string,
  contactId: string,
  names: string[],
): Promise<void> {
  await prisma.contactLabelLink.deleteMany({ where: { contactId } });
  if (names.length === 0) return;
  const labels = await Promise.all(names.map((name) => ensureLabel(tenantId, name)));
  await prisma.contactLabelLink.createMany({
    data: labels.map((label) => ({ contactId, labelId: label.id })),
    skipDuplicates: true,
  });
}

/** Phone spellings to match against the contacts table (stored with and without +). */
export function phoneVariants(raw: string): string[] {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return [];
  return [...new Set([trimmed, digits, `+${digits}`])];
}

/** Digits-only E.164-ish normalization for imports. Returns null when unusable. */
export function normalizeImportPhone(raw: string): string | null {
  const trimmed = String(raw ?? "").trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!/^[1-9]\d{6,14}$/.test(digits)) return null;
  return trimmed.startsWith("+") ? `+${digits}` : digits;
}

/**
 * Upserts the audience contact behind a store-invite submission and places it
 * in the auto-managed "Store QR" group. Existing contacts keep their name and
 * group; only missing fields are filled.
 */
export async function ensureInviteContact(
  tenantId: string,
  input: { phone: string; name: string; templateName?: string | null },
) {
  const group = await ensureStoreQrGroup(tenantId);
  // Older rows may store the number with or without the leading "+".
  const existing = await prisma.contact.findFirst({
    where: { tenantId, phone: { in: phoneVariants(input.phone) } },
    select: { id: true, name: true, groupId: true, sourceTemplateName: true },
  });
  if (existing) {
    return prisma.contact.update({
      where: { id: existing.id },
      data: {
        name: existing.name ?? input.name,
        groupId: group.id,
        sourceTemplateName:
          existing.sourceTemplateName ?? input.templateName?.slice(0, 255) ?? undefined,
      },
    });
  }
  return prisma.contact.create({
    data: {
      tenantId,
      phone: input.phone,
      name: input.name,
      source: "STORE_QR",
      sourceTemplateName: input.templateName?.slice(0, 255) ?? null,
      groupId: group.id,
    },
  });
}

/** First BODY text parameter of a template send — used as the contact name. */
export function firstTemplateText(components: unknown): string | undefined {
  if (!Array.isArray(components)) return undefined;
  for (const component of components) {
    if (!component || typeof component !== "object") continue;
    const typed = component as { type?: unknown; parameters?: unknown };
    if (typed.type !== "body" || !Array.isArray(typed.parameters)) continue;
    const first = typed.parameters[0] as { type?: unknown; text?: unknown } | undefined;
    if (first?.type === "text" && typeof first.text === "string" && first.text.trim()) {
      return first.text.trim().replace(/\s+/g, " ").slice(0, 120);
    }
  }
  return undefined;
}
