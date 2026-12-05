# JSDoc Reference

This guide collects the route-level JSDoc tags supported by
`next-openapi-gen`, along with the most common patterns for documenting
handlers.

## Core rule

Use explicit tags when you want stable, predictable output. In particular,
explicit `@response` metadata always wins over inferred responses.

## Tag reference

| Tag                       | Purpose                                                                                                                          |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `@description`            | Operation description                                                                                                            |
| `@summary`                | Operation summary (overrides the first JSDoc line)                                                                               |
| `@operationId`            | Override the generated operation ID                                                                                              |
| `@path`                   | Path parameter schema or type (`in: path`). `@pathParams` remains an alias.                                                      |
| `@query`                  | Query parameter schema or type (`in: query`). `@params` and `@queryParams` remain aliases.                                       |
| `@querystring`            | OpenAPI `3.2` querystring schema with an optional parameter name                                                                 |
| `@header`                 | Header parameter schema or type (`in: header`)                                                                                   |
| `@cookie`                 | Cookie parameter schema or type (`in: cookie`)                                                                                   |
| `@requestBody`            | Request body schema or type. `@body` remains an alias. Append `required` to set `requestBody.required`.                          |
| `@requestBodyDescription` | Request body description. `@bodyDescription` remains an alias.                                                                   |
| `@examples`               | Inline, serialized, external, or exported examples (`request`, `response`, `querystring`, `query`, `header`, `cookie`)           |
| `@response`               | Response schema, code, and optional description                                                                                  |
| `@responseDescription`    | Response description without redefining the schema                                                                               |
| `@responseSummary`        | OpenAPI `3.2` response summary (`[status] text`)                                                                                 |
| `@responseContentType`    | Override the response media type                                                                                                 |
| `@responseHeader`         | Add a response header (`status name type [description]`)                                                                         |
| `@itemSchema`             | Sequential media `itemSchema`. Default is the response; use `request:Type` for request bodies. `@responseItem` remains an alias. |
| `@itemEncoding`           | Sequential media `itemEncoding`. `@responseItemEncoding` remains an alias.                                                       |
| `@prefixEncoding`         | Sequential media `prefixEncoding`. `@responsePrefixEncoding` remains an alias.                                                   |
| `@responseSet`            | Use a named response set from `openapi-gen.config.ts`                                                                            |
| `@add`                    | Add extra responses to the operation                                                                                             |
| `@requestContentType`     | Request content type such as `multipart/form-data`. `@contentType` remains an alias.                                             |
| `@auth`                   | Operation security requirement(s) via preset names                                                                               |
| `@security`               | Explicit security requirements (`Scheme1, Scheme2:scope1\|scope2`)                                                               |
| `@link`                   | OpenAPI response link (`status name operationId\|#/components/...`)                                                              |
| `@callback`               | OpenAPI callback (`name runtimeExpression [reference]`)                                                                          |
| `@webhook`                | Mark the handler as a webhook (optional webhook name)                                                                            |
| `@servers`                | Operation-level servers (comma-separated URLs)                                                                                   |
| `@externalDocs`           | Operation-level external documentation (`url [description]`)                                                                     |
| `@tag`                    | Operation tag                                                                                                                    |
| `@tags`                   | Additional operation tags (comma-separated)                                                                                      |
| `@tagSummary`             | OpenAPI `3.2` tag summary                                                                                                        |
| `@tagDescription`         | Tag Object `description`                                                                                                         |
| `@tagKind`                | OpenAPI `3.2` tag kind                                                                                                           |
| `@tagParent`              | OpenAPI `3.2` tag parent                                                                                                         |
| `@deprecated`             | Mark the operation as deprecated (optional reason on same line)                                                                  |
| `@openapi`                | Explicitly include the operation when `includeOpenApiRoutes` is enabled                                                          |
| `@openapi-override`       | Deep-merge extra OpenAPI fields onto the operation (JSON object)                                                                 |
| `@ignore`                 | Exclude the operation from generation                                                                                            |
| `@method`                 | Required HTTP method tag for Pages Router handlers                                                                               |
| `@id`                     | Override the generated OpenAPI component name for TypeScript types, interfaces, and enums                                        |

## Common patterns

### Path parameters

```ts
const UserParams = z.object({
  id: z.string().describe("User ID"),
});

/**
 * Get a user
 * @path UserParams
 * @response UserResponse
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
```

### Query parameters

```ts
const UsersQueryParams = z.object({
  page: z.number().optional().describe("Page number"),
  limit: z.number().optional().describe("Results per page"),
});

/**
 * List users
 * @query UsersQueryParams
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
```

When the schema referenced by `@query` already carries OpenAPI parameter
serialization fields, `next-openapi-gen` lifts them onto the generated
parameter object:

```ts
export const SearchParams = {
  type: "object",
  properties: {
    filter: {
      type: "object",
      properties: {
        status: {
          type: "string",
        },
      },
    },
    search: {
      type: "string",
      style: "form",
      explode: false,
      allowReserved: true,
    },
  },
};
```

Serialization notes:

- object-shaped query params default to `style: "deepObject"` and `explode: true`
  when you do not set an explicit style
- explicit `style`, `explode`, and `allowReserved` stay on the parameter object
  instead of being duplicated inside `schema`
- this behavior applies to OpenAPI `3.0`, `3.1`, and `3.2`; it is separate from
  the `3.2`-only `@querystring` tag

### Request bodies

```ts
const CreateUserBody = z.object({
  name: z.string(),
  email: z.string().email(),
});

/**
 * Create a user
 * @requestBody CreateUserBody required
 * @requestBodyDescription User registration payload
 * @response 201:UserResponse
 * @openapi
 */
export async function POST() {
  return Response.json({ ok: true }, { status: 201 });
}
```

### Responses

```ts
/**
 * Get a user
 * @response UserResponse
 * @responseDescription Returns the user record
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
```

Alternative forms:

- `@response UserResponse`
- `@response 201:UserResponse`
- `@response UserResponse:Returns the user profile`
- `@response 201:UserResponse:User created successfully`

### Authentication

```ts
/**
 * Get a protected resource
 * @auth bearer
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
```

Comma-separated values produce alternative security requirements (OR). Semicolons
combine schemes in one requirement (AND). For example, `@auth bearer,SessionCookie`
accepts either scheme, and `@auth bearer;SessionCookie` requires both.

When a built-in preset is referenced and `components.securitySchemes` does not
already define that name, the generator emits a default scheme object. Custom
OAuth, OIDC, cookie names, and other advanced scheme fields stay in
`components` or `schemaFiles`.

**Built-in presets** map the following lowercase keywords to scheme names and
default objects:

| Keyword  | Default scheme name |
| -------- | ------------------- |
| `bearer` | `BearerAuth`        |
| `basic`  | `BasicAuth`         |
| `apikey` | `ApiKeyAuth`        |

You can override these or add new presets via the `authPresets` config option:

```ts
// openapi-gen.config.ts
export default defineConfig({
  authPresets: {
    bearer: "JwtAuth", // override default BearerAuth
    oauth2: "OAuth2Auth", // add a new preset
  },
  components: {
    securitySchemes: {
      JwtAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      OAuth2Auth: {
        type: "oauth2",
        flows: {/* ... */},
      },
    },
  },
});
```

`@auth none` (or `@security none`) marks an operation as public by emitting
`security: []`, which overrides a document-level `security` requirement.
`@auth bearer,none` makes authentication optional (`[{ BearerAuth: [] }, {}]`).
Operations without `@auth` or `@security` emit no `security` field and inherit
the document-level requirement.

Unknown values (e.g. `@auth MyCustomScheme`) are passed through unchanged
regardless of preset configuration. Default objects are emitted only for the
three built-in presets (or their remapped names) when they are referenced and
missing.

### File uploads

```ts
const FileUploadSchema = z.object({
  file: z.custom<File>().describe("Image file"),
  description: z.string().optional(),
});

/**
 * Upload a file
 * @requestBody FileUploadSchema
 * @requestContentType multipart/form-data
 * @response UploadResponse
 * @openapi
 */
export async function POST() {
  return Response.json({ ok: true });
}
```

For simple single-file uploads, `@requestContentType multipart/form-data` can be used
without `@requestBody`. Mutation routes then receive a required multipart request body
with a binary `file` field. Prefer an explicit `@body` schema when the form has
additional fields, examples, or per-part typing that should appear in generated
clients.

`@requestContentType multipart/form-data` also enables multipart-specific request-body
encoding output. The generator derives per-part `encoding` entries from the body
schema:

```ts
export const UploadBody = {
  type: "object",
  properties: {
    avatarFile: {
      type: "object",
      description: "Avatar file",
    },
    upload: {
      type: "object",
      description: "Avatar upload",
      contentMediaType: "image/png",
    },
  },
};
```

Multipart encoding rules:

- `contentMediaType` on a part wins and becomes `encoding.<part>.contentType`
- `type: "string"` with `format: "binary"` maps to
  `application/octet-stream`
- object-shaped parts whose property name or description contains `file`
  are treated as binary uploads and also map to `application/octet-stream`
- the same encoding generation applies when `@body` points at a reusable
  component schema rather than an inline definition

### Deprecation and custom operation IDs

```ts
/**
 * Legacy endpoint
 * @deprecated
 * @operationId getLegacyUser
 * @response UserResponse
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
```

### Pages Router handlers

For Pages Router, add `@method` so the generator can map the exported handler to
an HTTP verb:

```ts
/**
 * @method GET
 * @response UserResponse
 * @openapi
 */
export default function handler() {
  return;
}
```

## Examples

`@examples` supports several styles and these targets:

- `request` (alias `body`) — request body media
- `response` — response media
- `querystring` — the OpenAPI 3.2 querystring parameter
- `query`, `header`, `cookie` — exploded parameters; the example name should match the parameter name, or the value can be an object keyed by parameter name

- inline JSON values
- serialized wire-format payloads
- external URLs
- exported typed references

Example:

```ts
export const streamQueryExamples = [
  {
    name: "filters",
    value: { status: "active" },
  },
];

/**
 * @examples querystring:streamQueryExamples
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
```

## Header and cookie parameters

Use `@header` and `@cookie` to document request headers and cookies. The
referenced schema is emitted as one OpenAPI parameter per property, with `in`
set to `header` or `cookie`.

```ts
const RequestHeaders = z.object({
  "X-Api-Key": z.string().describe("API key"),
  "X-Request-Id": z.string().uuid().optional(),
});

const SessionCookies = z.object({
  session: z.string().describe("Opaque session cookie"),
});

/**
 * @header RequestHeaders
 * @cookie SessionCookies
 * @response UserResponse
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
```

## Servers, external docs, and security

Operation-level `servers`, `externalDocs`, and `security` requirements can be
declared directly on the route.

```ts
/**
 * Subscribe to events
 * @servers https://api.example.com, https://staging.example.com
 * @externalDocs https://docs.example.com/events Event docs
 * @security BearerAuth, ApiKeyAuth:read:events|write:events
 * @openapi
 */
export async function POST() {
  return Response.json({ ok: true });
}
```

`@security` uses the same grammar as `@auth`: comma separates alternatives (OR),
semicolon combines schemes (AND), and `Scheme:scope1|scope2` or
`Scheme:scope1,scope2` attaches scopes. The first `:` starts the scope list, so
`read:events` is a single scope. Multiple `@security` tags are also OR.
`@auth` remains the preset shortcut for `bearer`, `basic`, and `apikey`.

## Response headers and links

Document response headers with `@responseHeader` and add OpenAPI links with
`@link`. Both annotations attach to the response identified by the status code.

```ts
/**
 * Create a user
 * @response 201:UserResponse
 * @responseHeader 201 Location string Newly created user URL
 * @responseHeader 429 Retry-After integer Seconds to wait
 * @link 201 GetUser #/components/links/GetUser
 * @openapi
 */
export async function POST() {
  return Response.json({ ok: true }, { status: 201 });
}
```

## Webhooks and callbacks

Mark a handler as a webhook (OpenAPI `3.1`+ `webhooks` section) with
`@webhook`, and declare operation-level callbacks with `@callback`.

```ts
/**
 * @webhook newEvent
 * @requestBody EventPayload
 * @openapi
 */
export async function POST() {
  return Response.json({ ok: true });
}

/**
 * Subscribe with a callback URL
 * @requestBody SubscriptionRequest
 * @callback onEvent {$request.body#callbackUrl} EventPayload
 * @openapi
 */
export async function POST() {
  return Response.json({ ok: true });
}
```

## Wildcard and default status codes

`@response` accepts OpenAPI `3.x` wildcard status codes and `default`.

```ts
/**
 * @response 2XX:UserResponse Any successful response
 * @response 4XX:ErrorResponse Any client error
 * @response default:ErrorResponse Fallback
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
```

## TypeScript property comments

Property descriptions on TypeScript `type` and `interface` declarations come
from comments. Both styles are supported and can be mixed freely in the same
type:

```ts
type LoginBody = {
  /** User email address */
  email: string;

  password: string; // user password
};
```

- **Leading** (`/** ... */` or `// ...` on the line above the property) —
  canonical JSDoc style; takes precedence when both are present on the same
  property.
- **Trailing** (`prop: T; // ...`) — concise inline form; used as a fallback
  when no leading comment is attached.

Both forms support the same set of JSDoc tags:

| Tag        | Effect on the generated property schema                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| `@example` | Sets `example` — JSON-parsed when possible (strings, numbers, booleans, objects)                           |
| `@format`  | Sets `format` (e.g. `date-time`, `email`, `uri`); `int32` / `int64` on a `number` also set `type: integer` |

```ts
type Health = {
  /** @example "alive" */
  status: string;

  /** Process uptime in seconds @example 123.45 */
  uptime: number;

  /** @format date-time @example "2025-11-26T22:00:00.000Z" */
  startedAt: string;

  // Trailing comments parse the same tags
  region: string; // @example "eu-central-1"
};
```

For Zod schemas, use `.describe()` / `.meta()` instead — see the
[README](../README.md#add-openapi-metadata-directly-in-zod-schemas).

## Escape hatch: openapi-override

`@openapi-override` takes a JSON object that is deep-merged onto the final
operation definition. Use this sparingly for vendor extensions or fields not
covered by a dedicated tag.

```ts
/**
 * Priority endpoint
 * @response UserResponse
 * @openapi-override {"x-internal": true, "x-rate-limit": 100}
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
```

`@openapi-override` also works at the property level inside TypeScript type
declarations — the JSON object is merged onto the property schema after
inference, so it is the officially supported escape hatch for attributes the
generator cannot infer (custom formats, vendor extensions, tightened
constraints, etc.):

```ts
type User = {
  id: string;
  /**
   * @openapi-override { "format": "email", "maxLength": 320 }
   */
  email: string;
};
```

## Automatic inference

The generator infers OpenAPI fields from the schema where possible, so you do
not have to annotate them explicitly.

- `z.discriminatedUnion("kind", [...])` emits `discriminator.propertyName` and
  a `mapping` built from each variant's literal `kind` value when variants are
  stored as `$ref`.
- `z.readonly()` and TypeScript `Readonly<T>` emit `readOnly: true` on the
  schema.
- `z.object({ file: z.custom<File>() })` combined with
  `@requestContentType multipart/form-data` produces per-part `encoding` entries that
  map file properties to `application/octet-stream` or the declared
  `contentMediaType`.
- Typed `NextResponse.json(...)` and `Response.json(...)` returns in App
  Router handlers are inferred as response schemas when `@response` is absent.

## OpenAPI 3.2 features

When targeting OpenAPI `3.2`, you can model richer route metadata directly from
JSDoc:

```ts
/**
 * Stream events
 * @tag Events
 * @tagSummary Event navigation
 * @tagDescription Event stream operations
 * @tagKind nav
 * @querystring SearchFilter as advancedQuery
 * @responseContentType text/event-stream
 * @itemSchema EventChunk
 * @itemEncoding {"headers":{"content-type":"application/json"}}
 * @responseSummary Event stream
 * @openapi
 */
export async function GET() {
  return new Response(null, { status: 200 });
}
```

These `3.2`-specific fields are version-aware and are stripped or downgraded for
older OpenAPI targets where appropriate.

For version-neutral behavior such as multipart request-body encoding and query
parameter serialization, see the earlier sections in this guide. For the full
version matrix, see [OpenAPI version coverage](./openapi-version-coverage.md).

For a runnable checked-in example, see the event routes in
[`../apps/next-app-zod/src/app/api/events`](../apps/next-app-zod/src/app/api/events).

## Response sets and extra responses

If you use `responseSets` in `openapi-gen.config.ts`, routes can opt into them with
`@responseSet` and extend them with `@add`:

```ts
/**
 * Update a user
 * @response UserResponse
 * @responseSet auth
 * @add 429:RateLimitResponse
 * @openapi
 */
export async function PUT() {
  return Response.json({ ok: true });
}
```

## Inference notes

- If `@response` is present, it is authoritative.
- If `@response` is absent, App Router handlers can infer typed
  `NextResponse.json(...)` or `Response.json(...)` returns.
- An inferred instantiated generic such as `Page<Note>` is expanded inline with its
  type arguments applied; the bare generic name is never emitted as a `$ref`.
- Inference is best-effort, not a replacement for explicit documentation when
  you need exact component names and response metadata.

## Component naming

By default, component names in the OpenAPI spec are derived from the export identifier. Use the following
mechanisms to decouple the component name from the source identifier — useful when migrating from
another generator or when enforcing consistent PascalCase naming.

### Zod — `.meta({ id })`

Use the Zod v4 `.meta({ id })` field to set the component name explicitly:

```ts
export const audioSchema = z
  .object({
    url: z.url(),
    title: z.string().nullable().optional(),
  })
  .meta({ id: "Audio" });
```

The value of `id` becomes the key in `components.schemas`. Existing `@requestBody audioSchema` or
`@response audioSchema` references in route handlers continue to work — the generator resolves them
transparently to the override name.

The `id` field is **not** emitted into the schema body.

### TypeScript — `@id`

Add `/** @id ComponentName */` as a leading JSDoc comment on any `interface`, `type`, or `enum`
declaration:

```ts
/** @id Audio */
export interface AudioInterface {
  url: string;
  title?: string | null;
}
```

An inline trailing comment is also supported:

```ts
export interface AudioInterface {
  // @id Audio
  url: string;
}
```

In both cases, the component is registered as `Audio` and cross-type references resolve correctly
to `#/components/schemas/Audio`.

### Zod — request and response shapes

A Zod schema can accept a different value than it produces. A field with `.default()` or
`.prefault()` may be left out of a request but is always present after parsing, and a
`.pipe()` or `z.coerce` schema can accept one type and return another. The generator follows
Zod's own `z.toJSONSchema(schema, { io: "input" | "output" })`:

- Request bodies, query, path, header and cookie parameters use the **input** shape: a
  defaulted field is not `required`.
- Responses use the **output** shape: a defaulted field is `required`, including
  `.optional().default(x)`. `.default(x).optional()` stays optional.

When the two shapes of a schema are the same, it stays one component. When they differ, the
schema's name holds the input shape and `<Name>Output` holds the output shape:

```ts
export const SettingsSchema = z.object({
  theme: z.string().default("light"),
  locale: z.string(),
});
// components.schemas.SettingsSchema        → required: ["locale"]           (request bodies)
// components.schemas.SettingsSchemaOutput  → required: ["theme", "locale"]  (responses)
```

The split follows the schema, not where it is used, so adding a request body later never
renames a response component. A response-only schema whose shapes differ is therefore
referenced as `<Name>Output`. A schema that references a split schema, or extends one, is
split the same way, and `.meta({ id })` and `z.infer` type alias names get the same suffix.

## Excluding internal schemas from components

Inline Zod or TypeScript schemas used only as route-internal implementation details (path/query param
shapes, bulk-payload bounds, etc.) are emitted into `components/schemas` by default. Two mechanisms
let you suppress them.

### Per-schema: `@internal` JSDoc tag

Add `/** @internal */` as a leading comment on any Zod `const` declaration or TypeScript
`type`/`interface`:

```ts
/** @internal */
const productIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

/** @internal */
export type ProductIdParams = z.infer<typeof productIdParamsSchema>;
```

Both forms suppress the schema from `components/schemas`. If the schema is still referenced by a
route (e.g. via `@path`), the `$ref` is automatically replaced with the inlined schema content
so the generated spec remains valid.

`@schema false` is accepted as an alias for `@internal`.

### Project-wide: `excludeSchemas` config

Add `excludeSchemas` to your `openapi-gen.config.ts` (or `next.openapi.json`) to exclude schemas by
exact name or simple glob (`*`):

```ts
// openapi-gen.config.ts
export default defineConfig({
  // ...
  excludeSchemas: ["*Params", "productBulkSchema"],
});
```

| Pattern                   | Matches                           |
| ------------------------- | --------------------------------- |
| `"productIdParamsSchema"` | Exact name                        |
| `"*Params"`               | Any name ending with `Params`     |
| `"Internal*"`             | Any name starting with `Internal` |

References to excluded schemas in route operations are inlined automatically.

## Related guides

- [Getting started and configuration](./getting-started.md)
- [Workflows and integrations](./workflows-and-integrations.md)
- [OpenAPI version coverage](./openapi-version-coverage.md)
