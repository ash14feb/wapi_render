import type { Request, Response } from "express";
import multer from "multer";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import {
  contactGroupSchema,
  createContactSchema,
  updateContactSchema,
} from "../validators/contacts.validator";
import { sendError, sendSuccess } from "../utils/response";
import {
  cleanGroupNames,
  contactDetailsSelect,
  ensureGroup,
  setContactGroups,
  setContactLabels,
} from "../services/contacts/contacts.service";
import {
  buildContactsTemplate,
  buildContactsWorkbook,
  importContactsWorkbook,
} from "../services/contacts/contact-excel";

type ContactWithDetails = Prisma.ContactGetPayload<{ select: typeof contactDetailsSelect }>;

interface ContactFilters {
  search: string;
  groupId?: string;
  label?: string;
  source?: string;
  from?: Date;
  to?: Date;
}

function toContactView(row: ContactWithDetails) {
  const { labelLinks, groupLinks, ...rest } = row;
  return {
    ...rest,
    labels: labelLinks.map((link) => link.label),
    groups: groupLinks.map((link) => link.group),
  };
}

function queryString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function queryDate(value: unknown): Date | undefined {
  const raw = queryString(value);
  if (!raw) return undefined;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function readFilters(req: Request): ContactFilters {
  return {
    search: queryString(req.query.search),
    groupId: queryString(req.query.groupId) || undefined,
    label: queryString(req.query.label) || undefined,
    source: queryString(req.query.source) || undefined,
    from: queryDate(req.query.from),
    to: queryDate(req.query.to),
  };
}

function buildWhere(tenantId: string, filters: ContactFilters): Prisma.ContactWhereInput {
  const and: Prisma.ContactWhereInput[] = [];
  if (filters.search) {
    and.push({
      OR: [
        { phone: { contains: filters.search } },
        { name: { contains: filters.search } },
        { profileName: { contains: filters.search } },
        { email: { contains: filters.search } },
      ],
    });
  }
  if (filters.groupId === "none") and.push({ groupLinks: { none: {} } });
  else if (filters.groupId) and.push({ groupLinks: { some: { groupId: filters.groupId } } });
  if (filters.label) and.push({ labelLinks: { some: { label: { name: filters.label } } } });
  if (filters.source) and.push({ source: filters.source });
  if (filters.from || filters.to) {
    and.push({
      createdAt: {
        ...(filters.from ? { gte: filters.from } : {}),
        ...(filters.to ? { lte: filters.to } : {}),
      },
    });
  }
  return { tenantId, ...(and.length > 0 ? { AND: and } : {}) };
}

const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});

/** GET /api/v1/contacts?search=&groupId=&label=&source=&from=&to=&cursor= */
export async function listContactsHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const filters = readFilters(req);
  const cursor = queryString(req.query.cursor) || undefined;
  const requestedTake = Number(queryString(req.query.take));
  const take = Number.isFinite(requestedTake) && requestedTake > 0 ? Math.min(Math.floor(requestedTake), 500) : 50;
  const items = await prisma.contact.findMany({
    where: buildWhere(req.auth.tenantId, filters),
    select: contactDetailsSelect,
    orderBy: { createdAt: "desc" },
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: take + 1,
  });
  const hasMore = items.length > take;
  const page = (hasMore ? items.slice(0, take) : items).map(toContactView);
  sendSuccess(res, { items: page, nextCursor: hasMore ? page[page.length - 1].id : null });
}

/** POST /api/v1/contacts */
export async function createContactHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = createContactSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    const { groups, labels, ...rest } = parsed.data;
    const created = await prisma.contact.create({
      data: {
        tenantId: req.auth.tenantId,
        phone: rest.phone,
        name: rest.name,
        profileName: rest.profileName,
        email: rest.email || undefined,
        tags: rest.tags,
        source: "MANUAL",
      },
    });
    if (groups !== undefined) {
      await setContactGroups(req.auth.tenantId, created.id, cleanGroupNames(groups));
    }
    if (labels && labels.length > 0) {
      await setContactLabels(req.auth.tenantId, created.id, labels);
    }
    const hydrated = await prisma.contact.findUnique({
      where: { id: created.id },
      select: contactDetailsSelect,
    });
    sendSuccess(res, hydrated ? toContactView(hydrated) : created, 201);
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      sendError(res, "CONTACT_EXISTS", "A contact with this phone number already exists", 409);
      return;
    }
    sendError(res, "CONTACT_FAILED", "Unable to create contact", 500);
  }
}

/** PUT /api/v1/contacts/:id */
export async function updateContactHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = updateContactSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    const existing = await prisma.contact.findFirst({
      where: { id: req.params.id, tenantId: req.auth.tenantId },
      select: { id: true },
    });
    if (!existing) {
      sendError(res, "CONTACT_NOT_FOUND", "Contact not found", 404);
      return;
    }
    const { groups, labels, ...rest } = parsed.data;
    const data: Prisma.ContactUncheckedUpdateInput = {};
    if (rest.phone !== undefined) data.phone = rest.phone;
    if (rest.name !== undefined) data.name = rest.name;
    if (rest.profileName !== undefined) data.profileName = rest.profileName;
    if (rest.email !== undefined) data.email = rest.email === "" ? null : rest.email;
    if (rest.tags !== undefined) data.tags = rest.tags;
    await prisma.contact.update({ where: { id: existing.id }, data });
    if (groups !== undefined) {
      await setContactGroups(req.auth.tenantId, existing.id, cleanGroupNames(groups));
    }
    if (labels !== undefined) {
      await setContactLabels(req.auth.tenantId, existing.id, labels);
    }
    const hydrated = await prisma.contact.findUnique({
      where: { id: existing.id },
      select: contactDetailsSelect,
    });
    sendSuccess(res, hydrated ? toContactView(hydrated) : { id: existing.id });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      sendError(res, "CONTACT_EXISTS", "A contact with this phone number already exists", 409);
      return;
    }
    sendError(res, "CONTACT_FAILED", "Unable to update contact", 500);
  }
}

/** DELETE /api/v1/contacts/:id (cascades conversations, messages, campaign links). */
export async function deleteContactHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const existing = await prisma.contact.findFirst({
    where: { id: req.params.id, tenantId: req.auth.tenantId },
  });
  if (!existing) {
    sendError(res, "CONTACT_NOT_FOUND", "Contact not found", 404);
    return;
  }
  await prisma.contact.delete({ where: { id: existing.id } });
  sendSuccess(res, { deleted: true });
}

/** GET /api/v1/contacts/groups */
export async function listContactGroupsHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const groups = await prisma.contactGroup.findMany({
    where: { tenantId: req.auth.tenantId },
    include: { _count: { select: { contactLinks: true } } },
    orderBy: [{ kind: "desc" }, { name: "asc" }],
  });
  sendSuccess(res, {
    items: groups.map((group) => ({
      id: group.id,
      name: group.name,
      kind: group.kind,
      contactCount: group._count.contactLinks,
      createdAt: group.createdAt,
    })),
  });
}

/** POST /api/v1/contacts/groups */
export async function createContactGroupHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = contactGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Enter a group name of 1-80 characters", 400);
    return;
  }
  try {
    const group = await ensureGroup(req.auth.tenantId, parsed.data.name);
    sendSuccess(res, { id: group.id, name: group.name, kind: group.kind, contactCount: 0 }, 201);
  } catch {
    sendError(res, "GROUP_FAILED", "Unable to create group", 500);
  }
}

/** DELETE /api/v1/contacts/groups/:id — system groups cannot be removed. */
export async function deleteContactGroupHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const group = await prisma.contactGroup.findFirst({
    where: { id: req.params.id, tenantId: req.auth.tenantId },
    select: { id: true, kind: true, name: true },
  });
  if (!group) {
    sendError(res, "GROUP_NOT_FOUND", "Group not found", 404);
    return;
  }
  if (group.kind === "STORE_QR") {
    sendError(res, "GROUP_PROTECTED", "The Store QR group is managed automatically and cannot be deleted", 400);
    return;
  }
  await prisma.contactGroup.delete({ where: { id: group.id } });
  sendSuccess(res, { deleted: true });
}

/** GET /api/v1/contacts/labels */
export async function listContactLabelsHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const labels = await prisma.contactLabel.findMany({
    where: { tenantId: req.auth.tenantId },
    include: { _count: { select: { contactLinks: true } } },
    orderBy: { name: "asc" },
  });
  sendSuccess(res, {
    items: labels.map((label) => ({
      id: label.id,
      name: label.name,
      color: label.color,
      contactCount: label._count.contactLinks,
    })),
  });
}

function sendWorkbook(res: Response, buffer: Buffer, filename: string): void {
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Content-Length", String(buffer.length));
  res.send(buffer);
}

/** GET /api/v1/contacts/import/template — blank .xlsx with instructions. */
export async function contactImportTemplateHandler(_req: Request, res: Response): Promise<void> {
  const buffer = await buildContactsTemplate();
  sendWorkbook(res, buffer, "unifylead-contacts-template.xlsx");
}

/** POST /api/v1/contacts/import — multipart field `file` with an .xlsx workbook. */
export function importContactsHandler(req: Request, res: Response): void {
  importUpload.single("file")(req, res, (err: unknown) => {
    if (!req.auth) {
      sendError(res, "UNAUTHORIZED", "Authentication required", 401);
      return;
    }
    if (err) {
      const message = err instanceof Error ? err.message : "Upload failed";
      sendError(res, "UPLOAD_ERROR", message, 400);
      return;
    }
    const file = req.file;
    if (!file) {
      sendError(res, "FILE_REQUIRED", "Attach an .xlsx contact file", 400);
      return;
    }
    if (!/\.xlsx$/i.test(file.originalname)) {
      sendError(res, "UNSUPPORTED_FILE", "Only .xlsx workbooks are supported. Download the template and fill it in.", 400);
      return;
    }
    void importContactsWorkbook(req.auth.tenantId, file.buffer)
      .then((summary) => sendSuccess(res, summary))
      .catch((cause) => {
        sendError(
          res,
          "IMPORT_FAILED",
          cause instanceof Error ? cause.message : "Unable to read the workbook",
          400,
        );
      });
  });
}

/** GET /api/v1/contacts/export?<same filters> — xlsx download of the filtered audience. */
export async function exportContactsHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const filters = readFilters(req);
  const rows = await prisma.contact.findMany({
    where: buildWhere(req.auth.tenantId, filters),
    select: {
      phone: true,
      name: true,
      email: true,
      createdAt: true,
      source: true,
      sourceTemplateName: true,
      groupLinks: { select: { group: { select: { name: true } } } },
      labelLinks: { select: { label: { select: { name: true } } } },
    },
    orderBy: { createdAt: "desc" },
    take: 20000,
  });
  const buffer = await buildContactsWorkbook(rows);
  const stamp = new Date().toISOString().slice(0, 10);
  sendWorkbook(res, buffer, `unifylead-contacts-${stamp}.xlsx`);
}
