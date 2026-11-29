const errorResponse = {
  description: "Request failed",
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/Error" },
    },
  },
};

function ok(schema: Record<string, unknown>, description = "Success") {
  return {
    description,
    content: { "application/json": { schema } },
  };
}

const cursorParam = {
  name: "cursor",
  in: "query",
  required: false,
  description: "Opaque cursor returned as nextCursor by the previous page.",
  schema: { type: "string" },
};

const limitParam = {
  name: "limit",
  in: "query",
  required: false,
  schema: { type: "integer", minimum: 1, maximum: 50, default: 25 },
};

const messageSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    direction: { type: "string", enum: ["INBOUND", "OUTBOUND"] },
    type: { type: "string" },
    text: { type: ["string", "null"] },
    mediaId: { type: ["string", "null"] },
    mediaUrl: { type: ["string", "null"] },
    status: { type: "string" },
    whatsappMessageId: { type: ["string", "null"] },
    timestamp: { type: ["string", "null"], format: "date-time" },
  },
};

const contactSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    phone: { type: "string" },
    name: { type: ["string", "null"] },
    profileName: { type: ["string", "null"] },
    email: { type: ["string", "null"] },
    tags: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
  },
};

export const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "UnifyLead Public API",
    version: "1.0.0",
    description:
      "Send WhatsApp template messages, manage contacts and read conversations for your workspace. " +
      "Authenticate every request with a tenant API key created in Settings → API Keys. " +
      "Keys are server-side credentials; never embed them in browser code.",
  },
  servers: [{ url: "https://unifylead.com/api/public/v1", description: "Production" }],
  security: [{ bearerAuth: [] }],
  tags: [
    { name: "Workspace" },
    { name: "Messaging" },
    { name: "Conversations" },
    { name: "Contacts" },
    { name: "Analytics" },
  ],
  paths: {
    "/me": {
      get: {
        tags: ["Workspace"],
        summary: "Identify the workspace and key",
        operationId: "getMe",
        responses: {
          "200": ok({
            type: "object",
            properties: {
              success: { type: "boolean" },
              data: {
                type: "object",
                properties: {
                  tenant: { type: "object", properties: { name: { type: "string" } } },
                  key: {
                    type: "object",
                    properties: {
                      name: { type: "string" },
                      environment: { type: "string", enum: ["live", "test"] },
                      scopes: { type: "array", items: { type: "string" } },
                    },
                  },
                },
              },
            },
          }),
          "401": errorResponse,
        },
      },
    },
    "/numbers": {
      get: {
        tags: ["Workspace"],
        summary: "List connected WhatsApp numbers",
        operationId: "listNumbers",
        responses: {
          "200": ok({
            type: "object",
            properties: {
              success: { type: "boolean" },
              data: {
                type: "object",
                properties: {
                  items: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        phoneNumberId: { type: "string" },
                        displayPhoneNumber: { type: ["string", "null"] },
                        businessName: { type: ["string", "null"] },
                        status: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
          }),
          "401": errorResponse,
          "403": errorResponse,
        },
      },
    },
    "/templates": {
      get: {
        tags: ["Messaging"],
        summary: "List synced message templates",
        operationId: "listTemplates",
        responses: {
          "200": ok({
            type: "object",
            properties: {
              success: { type: "boolean" },
              data: {
                type: "object",
                properties: {
                  items: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        name: { type: "string" },
                        language: { type: "string" },
                        category: { type: ["string", "null"] },
                        status: { type: "string" },
                        components: { type: ["array", "null"], items: { type: "object", additionalProperties: true } },
                      },
                    },
                  },
                },
              },
            },
          }),
          "401": errorResponse,
          "403": errorResponse,
        },
      },
    },
    "/messages/template": {
      post: {
        tags: ["Messaging"],
        summary: "Send a template message",
        operationId: "sendTemplate",
        description:
          "Send an approved template to a recipient. Omit variables for templates without placeholders; " +
          "pass headerMedia for templates with an image/video/document header. " +
          "Templates are required to start a conversation; free-form text is only allowed inside the 24-hour customer service window.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/SendTemplateRequest" },
              examples: {
                noVariables: {
                  summary: "No variables, no attachment",
                  value: { to: "919986439557", templateName: "hello_world", language: "en_US" },
                },
                withVariables: {
                  summary: "Two body variables",
                  value: {
                    to: "919986439557",
                    templateName: "order_update",
                    language: "en_US",
                    variables: ["Asha", "ORD-1042"],
                  },
                },
                withAttachment: {
                  summary: "Image header from a public URL",
                  value: {
                    to: "919986439557",
                    templateName: "product_launch",
                    language: "en_US",
                    headerMedia: { type: "image", link: "https://cdn.example.com/launch.jpg" },
                  },
                },
              },
            },
          },
        },
        responses: {
          "201": ok({
            type: "object",
            properties: {
              success: { type: "boolean" },
              data: {
                type: "object",
                properties: {
                  whatsappMessageId: { type: "string" },
                  messageId: { type: "string" },
                },
              },
            },
          }),
          "400": errorResponse,
          "401": errorResponse,
          "403": errorResponse,
          "404": errorResponse,
          "429": errorResponse,
          "502": errorResponse,
        },
      },
    },
    "/media": {
      post: {
        tags: ["Messaging"],
        summary: "Upload an attachment and get a media ID",
        operationId: "uploadMedia",
        description:
          "Multipart upload (field `file`). Use the returned mediaId as headerMedia.id when sending a template. " +
          "Alternatively pass a public HTTPS URL as headerMedia.link and skip this call.",
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                required: ["file"],
                properties: {
                  file: { type: "string", format: "binary" },
                  phoneNumberId: {
                    type: "string",
                    description: "Optional when the workspace has one number",
                  },
                },
              },
            },
          },
        },
        responses: {
          "201": ok({
            type: "object",
            properties: {
              success: { type: "boolean" },
              data: {
                type: "object",
                properties: {
                  mediaId: { type: "string" },
                  mimeType: { type: "string" },
                  size: { type: "integer" },
                },
              },
            },
          }),
          "400": errorResponse,
          "401": errorResponse,
          "403": errorResponse,
          "404": errorResponse,
        },
      },
    },
    "/conversations": {
      get: {
        tags: ["Conversations"],
        summary: "List conversations",
        operationId: "listConversations",
        parameters: [
          {
            name: "search",
            in: "query",
            required: false,
            description: "Phone or name prefix.",
            schema: { type: "string" },
          },
          cursorParam,
          limitParam,
        ],
        responses: {
          "200": ok({
            type: "object",
            properties: {
              success: { type: "boolean" },
              data: {
                type: "object",
                properties: {
                  items: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        status: { type: "string" },
                        lastMessageAt: { type: ["string", "null"], format: "date-time" },
                        contact: {
                          type: "object",
                          properties: {
                            phone: { type: "string" },
                            name: { type: ["string", "null"] },
                            profileName: { type: ["string", "null"] },
                          },
                        },
                        number: {
                          type: "object",
                          properties: {
                            displayPhoneNumber: { type: ["string", "null"] },
                            businessName: { type: ["string", "null"] },
                          },
                        },
                        lastMessage: { type: ["object", "null"] },
                        unreadCount: { type: "integer" },
                      },
                    },
                  },
                  nextCursor: { type: ["string", "null"] },
                },
              },
            },
          }),
          "401": errorResponse,
          "403": errorResponse,
        },
      },
    },
    "/conversations/{id}/messages": {
      get: {
        tags: ["Conversations"],
        summary: "List messages in a conversation",
        operationId: "listMessages",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            description: "Conversation id from GET /conversations.",
            schema: { type: "string" },
          },
          cursorParam,
          limitParam,
        ],
        responses: {
          "200": ok({
            type: "object",
            properties: {
              success: { type: "boolean" },
              data: {
                type: "object",
                properties: {
                  items: { type: "array", items: messageSchema },
                  nextCursor: { type: ["string", "null"] },
                },
              },
            },
          }),
          "401": errorResponse,
          "403": errorResponse,
          "404": errorResponse,
        },
      },
    },
    "/analytics/summary": {
      get: {
        tags: ["Analytics"],
        summary: "Workspace summary",
        operationId: "getSummary",
        responses: {
          "200": ok({
            type: "object",
            properties: {
              success: { type: "boolean" },
              data: {
                type: "object",
                properties: {
                  messagesToday: { type: "integer" },
                  deliveredToday: { type: "integer" },
                  openConversations: { type: "integer" },
                  totalContacts: { type: "integer" },
                },
              },
            },
          }),
          "401": errorResponse,
          "403": errorResponse,
        },
      },
    },
    "/contacts": {
      get: {
        tags: ["Contacts"],
        summary: "List contacts",
        operationId: "listContacts",
        parameters: [
          {
            name: "search",
            in: "query",
            required: false,
            description: "Phone or name prefix.",
            schema: { type: "string" },
          },
          cursorParam,
        ],
        responses: {
          "200": ok({
            type: "object",
            properties: {
              success: { type: "boolean" },
              data: {
                type: "object",
                properties: {
                  items: { type: "array", items: contactSchema },
                  nextCursor: { type: ["string", "null"] },
                },
              },
            },
          }),
          "401": errorResponse,
          "403": errorResponse,
        },
      },
      post: {
        tags: ["Contacts"],
        summary: "Create a contact",
        operationId: "createContact",
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/ContactInput" } },
          },
        },
        responses: {
          "201": ok(contactSchema, "Created"),
          "400": errorResponse,
          "401": errorResponse,
          "403": errorResponse,
          "409": errorResponse,
        },
      },
    },
    "/contacts/{id}": {
      put: {
        tags: ["Contacts"],
        summary: "Update a contact",
        operationId: "updateContact",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/ContactInput" } },
          },
        },
        responses: {
          "200": ok(contactSchema),
          "400": errorResponse,
          "401": errorResponse,
          "403": errorResponse,
          "404": errorResponse,
          "409": errorResponse,
        },
      },
      delete: {
        tags: ["Contacts"],
        summary: "Delete a contact",
        operationId: "deleteContact",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": ok({
            type: "object",
            properties: { success: { type: "boolean" }, data: { type: "object" } },
          }),
          "401": errorResponse,
          "403": errorResponse,
          "404": errorResponse,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "ul_live_... / ul_test_...",
        description: "Tenant API key created in Settings → API Keys.",
      },
    },
    schemas: {
      Error: {
        type: "object",
        properties: {
          success: { type: "boolean", const: false },
          error: {
            type: "object",
            properties: {
              code: { type: "string" },
              message: { type: "string" },
              details: {},
            },
          },
        },
      },
      SendTemplateRequest: {
        type: "object",
        required: ["to", "templateName"],
        properties: {
          to: { type: "string", example: "919986439557", description: "Recipient in E.164 format." },
          templateName: { type: "string", example: "order_update" },
          language: { type: "string", default: "en", example: "en_US" },
          phoneNumberId: {
            type: "string",
            description: "Meta phone number ID. Defaults to the oldest active number on the workspace.",
          },
          variables: {
            type: "array",
            maxItems: 20,
            items: { type: "string" },
            description: "Body variables in order: {{1}}, {{2}}, ...",
          },
          headerMedia: {
            type: "object",
            required: ["type"],
            description: "Attachment for templates whose header is image, video or document.",
            properties: {
              type: { type: "string", enum: ["image", "video", "document"] },
              link: { type: "string", format: "uri", description: "Public HTTPS URL Meta can fetch." },
              id: { type: "string", description: "Media ID returned by POST /media." },
              filename: { type: "string", description: "Document filename (document only)." },
            },
          },
          components: {
            type: "array",
            maxItems: 10,
            description: "Raw Meta components for full control (buttons, per-parameter values).",
            items: { type: "object", additionalProperties: true },
          },
        },
      },
      ContactInput: {
        type: "object",
        properties: {
          phone: { type: "string", example: "919986439557" },
          name: { type: "string" },
          profileName: { type: "string" },
          email: { type: "string" },
          tags: { type: "string", description: "Comma-separated tags; `optout` blocks sends." },
        },
      },
    },
  },
};