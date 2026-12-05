# Mixed Schema Types Example

This example demonstrates using **multiple schema types simultaneously** with next-openapi-gen:

- **Zod schemas** (`src/schemas/zod-schemas.ts`)
- **Valibot schemas** (`src/schemas/valibot-schemas.ts`)
- **TypeScript types** (`src/schemas/typescript-types.ts`)
- **Custom OpenAPI YAML files** (`src/schemas/custom-schemas.yaml`)

## Features Demonstrated

### 1. Zod Schemas

- `UserSchema`, `CreateUserSchema`, `UpdateUserSchema`
- `ProductSchema`, `CreateProductSchema`
- Used in `/api/users` and `/api/products` endpoints

### 2. Valibot Schemas

- `TicketSchema`, `CreateTicketSchema`, `TicketUpdateSchema` (a `v.variant`), `TicketQuerySchema`
- Used in `/api/support/tickets` and `/api/support/tickets/{ticketId}`; request bodies are inferred from the `v.parse` / `v.safeParse` calls in the handlers
- `TicketQuerySchema.limit` transforms a query string into a number, so the query parameter is documented as a string and `TicketQuerySchemaOutput` holds the parsed shape

### 3. TypeScript Types

- `Order`, `OrderItem`, `OrderStatus`
- `PaginationParams`, `PaginatedResponse<T>`
- Used in `/api/orders` endpoint

### 4. Custom YAML Schemas (from external source, e.g., protobuf)

- `Role`, `Permission`
- `ApiMetadata`
- Used in `/api/roles` and `/api/metadata` endpoints

## Configuration

The `openapi-gen.config.json` config shows how to enable multiple schema types:

```json
{
  "schemaType": ["zod", "valibot", "typescript"],
  "schemaFiles": ["./src/schemas/custom-schemas.yaml"],
  "schemaDir": "./src/schemas"
}
```

## Priority System

Schemas are resolved with automatic priority:

1. **Custom files** (highest) - from `schemaFiles`
2. **Valibot schemas** - from `schemaDir` with `.ts` extension
3. **Zod schemas** - from `schemaDir` with `.ts` extension
4. **TypeScript types** (lowest/fallback) - from `schemaDir` with `.ts` extension

## Getting Started

This example is part of the repository pnpm workspace. Run `pnpm install` from the repository root before starting the example.

```bash
# Install dependencies
pnpm install

# Generate OpenAPI documentation
pnpm openapi:generate

# Start development server
pnpm dev
```

Then visit:

- **Home**: http://localhost:3000
- **API Docs**: http://localhost:3000/api-docs
- **OpenAPI Spec**: http://localhost:3000/openapi.json

## Use Cases

This setup is perfect for:

- Projects migrating from TypeScript to Zod gradually
- Using external API schemas (protobuf, GraphQL, etc.)
- Combining hand-written and generated schemas
- Large codebases with mixed schema sources
