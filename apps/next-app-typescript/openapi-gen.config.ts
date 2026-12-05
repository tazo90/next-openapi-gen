import { defineConfig } from "next-openapi-gen";

export default defineConfig({
  openapi: "3.1.0",
  info: {
    title: "API Documentation",
    version: "1.0.0",
    description: "This is the OpenAPI specification for your project.",
  },
  servers: [
    {
      url: "http://localhost:3000/api",
      description: "Local development server",
    },
  ],
  components: {
    securitySchemes: {
      BearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
      },
      ApiKeyAuth: {
        type: "apiKey",
        in: "header",
        name: "X-API-Key",
      },
      PartnerToken: {
        type: "apiKey",
        in: "header",
        name: "X-Partner-Token",
      },
    },
    headers: {
      RateLimit: {
        description: "Remaining quota for the current window (IETF RateLimit header)",
        schema: { type: "string", example: '"default";r=42;t=30' },
      },
      "RateLimit-Policy": {
        description: "Quota policy that applies to this request",
        schema: { type: "string", example: '"default";q=100;w=60' },
      },
    },
  },
  defaultResponseSet: "common",
  responseSets: {
    common: ["400", "500"],
    auth: ["401"],
  },
  errorConfig: {
    template: {
      type: "object",
      properties: {
        success: {
          type: "boolean",
          example: false,
        },
        error: {
          type: "string",
          example: "{{ERROR_MESSAGE}}",
        },
      },
    },
    codes: {
      invalid_product: {
        description: "Bad request",
        httpStatus: 400,
        variables: {
          ERROR_MESSAGE: "Validation error",
        },
      },
      auth: {
        description: "Unauthorized",
        httpStatus: 401,
        variables: {
          ERROR_MESSAGE: "Unathorized",
        },
      },
      server_error: {
        description: "Internal server error",
        httpStatus: 500,
        variables: {
          ERROR_MESSAGE: "Something went wrong",
        },
      },
    },
  },
  apiDir: "./src/app/api",
  schemaDir: "./src/types",
  docsUrl: "api-docs",
  schemaType: "typescript",
  ui: "scalar",
  outputFile: "openapi.json",
  outputDir: "./public",
  includeOpenApiRoutes: false,
  debug: true,
});
