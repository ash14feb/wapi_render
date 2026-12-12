import ExcelJS from "exceljs";
import { prisma } from "../../config/prisma";
import { ensureGroup, ensureLabel, normalizeImportPhone, phoneVariants } from "./contacts.service";

const MAX_IMPORT_ROWS = 5000;
const CHUNK = 400;

export interface ContactImportSummary {
  created: number;
  updated: number;
  skipped: number;
  errors: string[];
}

interface ParsedRow {
  rowNumber: number;
  phone: string;
  name?: string;
  email?: string;
  groups: string[];
  labels: string[];
}

const SOURCE_LABELS: Record<string, string> = {
  MANUAL: "Manual",
  INBOUND: "Inbound message",
  API: "Public API",
  DASHBOARD: "Dashboard",
  CAMPAIGN: "Campaign",
  IMPORT: "Excel import",
  STORE_QR: "Store QR",
};

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const obj = value as { text?: unknown; richText?: Array<{ text?: unknown }>; result?: unknown };
    if (typeof obj.text === "string") return obj.text.trim();
    if (Array.isArray(obj.richText)) {
      return obj.richText.map((part) => (typeof part.text === "string" ? part.text : "")).join("").trim();
    }
    if (obj.result !== undefined) return cellText(obj.result as ExcelJS.CellValue);
  }
  return String(value).trim();
}

interface ColumnIndex {
  phone: number;
  name?: number;
  email?: number;
  group?: number;
  labels?: number;
}

function headerIndex(sheet: ExcelJS.Worksheet): ColumnIndex | null {
  const byName = new Map<string, number>();
  sheet.getRow(1).eachCell((cell, col) => {
    const key = cellText(cell.value).toLowerCase().replace(/\s+/g, " ");
    if (key) byName.set(key, col);
  });
  const phone = byName.get("phone") ?? byName.get("phone number") ?? byName.get("whatsapp number") ?? byName.get("mobile");
  if (!phone) return null;
  return {
    phone,
    name: byName.get("name") ?? byName.get("full name") ?? byName.get("customer name"),
    email: byName.get("email") ?? byName.get("email address"),
    group: byName.get("groups") ?? byName.get("group") ?? byName.get("group name"),
    labels: byName.get("labels") ?? byName.get("label") ?? byName.get("tags"),
  };
}

function splitNames(raw: string, maxLength: number): string[] {
  return [...new Set(
    raw
      .split(/[,;|]/)
      .map((part) => part.trim().slice(0, maxLength))
      .filter(Boolean),
  )].slice(0, 20);
}

function splitLabels(raw: string): string[] {
  return splitNames(raw, 60);
}

function splitGroups(raw: string): string[] {
  return splitNames(raw, 80);
}

export async function parseContactsWorkbook(
  buffer: Buffer,
): Promise<{ rows: ParsedRow[]; errors: string[] }> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error("The workbook has no sheets");
  const idx = headerIndex(sheet);
  if (!idx) throw new Error('Missing "Phone" column in the first row');

  const rows: ParsedRow[] = [];
  const errors: string[] = [];
  const totalDataRows = Math.max(0, sheet.rowCount - 1);
  if (totalDataRows > MAX_IMPORT_ROWS) {
    errors.push(`Only the first ${MAX_IMPORT_ROWS} of ${totalDataRows} rows were imported`);
  }
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    if (rows.length >= MAX_IMPORT_ROWS) return;
    const phone = normalizeImportPhone(cellText(row.getCell(idx.phone).value));
    if (!phone) {
      errors.push(`Row ${rowNumber}: invalid phone number`);
      return;
    }
    const email = idx.email ? cellText(row.getCell(idx.email).value) : "";
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.push(`Row ${rowNumber}: invalid email "${email}"`);
      return;
    }
    rows.push({
      rowNumber,
      phone,
      name: idx.name ? cellText(row.getCell(idx.name).value).slice(0, 120) || undefined : undefined,
      email: email ? email.slice(0, 255) : undefined,
      groups: idx.group ? splitGroups(cellText(row.getCell(idx.group).value)) : [],
      labels: idx.labels ? splitLabels(cellText(row.getCell(idx.labels).value)) : [],
    });
  });
  return { rows, errors };
}

export async function importContactsWorkbook(
  tenantId: string,
  buffer: Buffer,
): Promise<ContactImportSummary> {
  const { rows, errors } = await parseContactsWorkbook(buffer);
  const seen = new Set<string>();
  const unique = rows.filter((row) => (seen.has(row.phone) ? false : (seen.add(row.phone), true)));
  const skippedDuplicates = rows.length - unique.length;

  const groupIds = new Map<string, string>();
  for (const name of new Set(unique.flatMap((row) => row.groups))) {
    groupIds.set(name, (await ensureGroup(tenantId, name)).id);
  }
  const labelIds = new Map<string, string>();
  for (const name of new Set(unique.flatMap((row) => row.labels))) {
    labelIds.set(name, (await ensureLabel(tenantId, name)).id);
  }

  const variants = [...new Set(unique.flatMap((row) => phoneVariants(row.phone)))];
  const existingByVariant = new Map<string, { id: string; phone: string }>();
  for (let i = 0; i < variants.length; i += CHUNK) {
    const found = await prisma.contact.findMany({
      where: { tenantId, phone: { in: variants.slice(i, i + CHUNK) } },
      select: { id: true, phone: true },
    });
    for (const contact of found) {
      for (const variant of phoneVariants(contact.phone)) existingByVariant.set(variant, contact);
    }
  }

  const toCreate: Array<{
    tenantId: string;
    phone: string;
    name: string | null;
    email: string | null;
    source: string;
    updatedAt: Date;
  }> = [];
  const toUpdate: Array<{ id: string; row: ParsedRow }> = [];
  for (const row of unique) {
    const existing = existingByVariant.get(row.phone);
    if (existing) {
      toUpdate.push({ id: existing.id, row });
    } else {
      toCreate.push({
        tenantId,
        phone: row.phone,
        name: row.name ?? null,
        email: row.email ?? null,
        source: "IMPORT",
        updatedAt: new Date(),
      });
    }
  }

  const created = toCreate.length > 0 ? await prisma.contact.createMany({ data: toCreate, skipDuplicates: true }) : { count: 0 };

  if (toCreate.length > 0) {
    const createdVariants = [...new Set(toCreate.flatMap((row) => phoneVariants(row.phone)))];
    for (let i = 0; i < createdVariants.length; i += CHUNK) {
      const found = await prisma.contact.findMany({
        where: { tenantId, phone: { in: createdVariants.slice(i, i + CHUNK) } },
        select: { id: true, phone: true },
      });
      for (const contact of found) {
        for (const variant of phoneVariants(contact.phone)) existingByVariant.set(variant, contact);
      }
    }
  }

  let updated = 0;
  for (const { id, row } of toUpdate) {
    const data: { name?: string; email?: string } = {};
    if (row.name) data.name = row.name;
    if (row.email) data.email = row.email;
    if (Object.keys(data).length === 0) {
      if (row.groups.length > 0 || row.labels.length > 0) updated += 1;
      continue;
    }
    await prisma.contact.update({ where: { id }, data });
    updated += 1;
  }

  const groupLinks: Array<{ contactId: string; groupId: string }> = [];
  const groupKeys = new Set<string>();
  for (const row of unique) {
    if (row.groups.length === 0) continue;
    const contact = existingByVariant.get(row.phone);
    if (!contact) continue;
    for (const name of row.groups) {
      const groupId = groupIds.get(name);
      if (!groupId) continue;
      const key = `${contact.id}:${groupId}`;
      if (groupKeys.has(key)) continue;
      groupKeys.add(key);
      groupLinks.push({ contactId: contact.id, groupId });
    }
  }
  for (let i = 0; i < groupLinks.length; i += CHUNK) {
    await prisma.contactGroupLink.createMany({ data: groupLinks.slice(i, i + CHUNK), skipDuplicates: true });
  }

  const links: Array<{ contactId: string; labelId: string }> = [];
  const linkKeys = new Set<string>();
  for (const row of unique) {
    if (row.labels.length === 0) continue;
    const contact = existingByVariant.get(row.phone);
    if (!contact) continue;
    for (const label of row.labels) {
      const labelId = labelIds.get(label);
      if (!labelId) continue;
      const key = `${contact.id}:${labelId}`;
      if (linkKeys.has(key)) continue;
      linkKeys.add(key);
      links.push({ contactId: contact.id, labelId });
    }
  }
  for (let i = 0; i < links.length; i += CHUNK) {
    await prisma.contactLabelLink.createMany({ data: links.slice(i, i + CHUNK), skipDuplicates: true });
  }

  return {
    created: created.count,
    updated,
    skipped: errors.length + skippedDuplicates + (unique.length - created.count - toUpdate.length),
    errors: errors.slice(0, 50),
  };
}

export async function buildContactsTemplate(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Contacts");
  sheet.columns = [
    { header: "Phone", key: "phone", width: 22 },
    { header: "Name", key: "name", width: 26 },
    { header: "Email", key: "email", width: 30 },
    { header: "Groups", key: "groups", width: 26 },
    { header: "Labels", key: "labels", width: 26 },
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];

  const guide = workbook.addWorksheet("How to use");
  guide.columns = [{ width: 100 }];
  const lines = [
    "How to import audience contacts",
    "",
    "1. Fill the Contacts sheet. Keep the header row unchanged.",
    "2. Phone is required: digits with country code, e.g. 919986439557 or +919986439557.",
    "3. Groups are optional. Separate multiple groups with commas, e.g. VIP, repeat buyer.",
    "   Unknown group names are created automatically as custom groups.",
    "4. Labels are optional. Separate multiple labels with commas, e.g. vip, repeat buyer.",
    "5. Save as .xlsx and upload it on the Contacts page. Existing phone numbers are updated.",
    `6. Up to ${MAX_IMPORT_ROWS} rows are imported per file.`,
  ];
  lines.forEach((line, index) => {
    const row = guide.getRow(index + 1);
    row.getCell(1).value = line;
    if (index === 0) row.font = { bold: true, size: 13 };
  });

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export interface ExportContactRow {
  phone: string;
  name: string | null;
  email: string | null;
  createdAt: Date;
  source: string;
  sourceTemplateName: string | null;
  groupLinks: Array<{ group: { name: string } }>;
  labelLinks: Array<{ label: { name: string } }>;
}

export async function buildContactsWorkbook(rows: ExportContactRow[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Contacts");
  sheet.columns = [
    { header: "Phone", key: "phone", width: 22 },
    { header: "Name", key: "name", width: 26 },
    { header: "Email", key: "email", width: 30 },
    { header: "Groups", key: "groups", width: 26 },
    { header: "Labels", key: "labels", width: 28 },
    { header: "Source", key: "source", width: 18 },
    { header: "Source Template", key: "template", width: 26 },
    { header: "Added At", key: "added", width: 20 },
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  for (const row of rows) {
    const added = sheet.addRow({
      phone: row.phone,
      name: row.name ?? "",
      email: row.email ?? "",
      groups: row.groupLinks.map((link) => link.group.name).join(", "),
      labels: row.labelLinks.map((link) => link.label.name).join(", "),
      source: SOURCE_LABELS[row.source] ?? row.source,
      template: row.sourceTemplateName ?? "",
      added: row.createdAt,
    });
    added.getCell("added").numFmt = "yyyy-mm-dd hh:mm";
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
