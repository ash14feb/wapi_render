import { Router } from "express";
import {
  contactImportTemplateHandler,
  createContactGroupHandler,
  createContactHandler,
  deleteContactGroupHandler,
  deleteContactHandler,
  exportContactsHandler,
  importContactsHandler,
  listContactGroupsHandler,
  listContactLabelsHandler,
  listContactsHandler,
  updateContactHandler,
} from "../controllers/contacts.controller";
import { authenticate } from "../middleware/auth";

export const contactsRouter = Router();

contactsRouter.get("/contacts", authenticate, listContactsHandler);
contactsRouter.post("/contacts", authenticate, createContactHandler);

contactsRouter.get("/contacts/groups", authenticate, listContactGroupsHandler);
contactsRouter.post("/contacts/groups", authenticate, createContactGroupHandler);
contactsRouter.delete("/contacts/groups/:id", authenticate, deleteContactGroupHandler);

contactsRouter.get("/contacts/labels", authenticate, listContactLabelsHandler);

contactsRouter.get("/contacts/import/template", authenticate, contactImportTemplateHandler);
contactsRouter.post("/contacts/import", authenticate, importContactsHandler);
contactsRouter.get("/contacts/export", authenticate, exportContactsHandler);

contactsRouter.put("/contacts/:id", authenticate, updateContactHandler);
contactsRouter.delete("/contacts/:id", authenticate, deleteContactHandler);
