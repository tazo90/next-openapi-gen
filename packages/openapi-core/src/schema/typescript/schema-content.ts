import type {
  OpenAPIDefinition,
  OpenApiExampleMap,
  OpenApiRequestBody,
  OpenApiSchemaLike,
  ParamSchema,
  SchemaType,
} from "../../shared/types.js";
import {
  createFormDataSchema,
  createMultipartEncoding,
  detectContentType,
  getExampleForParam,
} from "./helpers.js";

export function createMultipleResponsesSchema(
  responses: Record<string, any>,
  defaultDescription?: string,
): Record<string, any> {
  const result: Record<string, any> = {};

  Object.entries(responses).forEach(([code, response]) => {
    if (typeof response === "string") {
      result[code] = { $ref: `#/components/responses/${response}` };
    } else {
      result[code] = {
        description: response.description || defaultDescription || "Response",
        content: {
          "application/json": {
            schema: response.schema || response,
          },
        },
      };
    }
  });

  return result;
}

export function createDefaultPathParamsSchema(paramNames: string[]): ParamSchema[] {
  return paramNames.map((paramName) => {
    const schema: OpenApiSchemaLike = { type: "string" };
    const param: ParamSchema = {
      name: paramName,
      in: "path",
      required: true,
      schema,
      description: `Path parameter: ${paramName}`,
    };
    const example = getExampleForParam(paramName, schema);
    if (example !== undefined) {
      param.example = example;
    }

    return param;
  });
}

export function createRequestParamsSchema(
  params: OpenAPIDefinition,
  isPathParam: boolean = false,
  forcedIn?: "query" | "path" | "header" | "cookie",
): ParamSchema[] {
  const queryParams: ParamSchema[] = [];
  const requiredProperties = new Set(Array.isArray(params.required) ? params.required : []);

  if (params.properties) {
    for (const [name, value] of Object.entries(params.properties)) {
      const resolvedIn = forcedIn
        ? forcedIn
        : typeof value.in === "string"
          ? value.in
          : isPathParam
            ? "path"
            : "query";
      const isPathLike = resolvedIn === "path";
      const param: ParamSchema = {
        in: resolvedIn,
        name,
        required: isPathLike
          ? true
          : (requiredProperties.has(name) || !!value.required) && value.default === undefined,
      };

      if (value.content) {
        param.content = structuredClone(value.content) as Record<string, any>;
      } else {
        param.schema = createParameterSchema(value);
      }

      if (typeof value.style === "string") {
        param.style = value.style;
      }

      if (typeof value.explode === "boolean") {
        param.explode = value.explode;
      }

      if (typeof value.allowReserved === "boolean") {
        param.allowReserved = value.allowReserved;
      }

      if (value.description) {
        param.description = value.description;
        if (param.schema) {
          param.schema.description = value.description;
        }
      }

      if (
        param.in === "query" &&
        !param.content &&
        typeof param.style === "undefined" &&
        isDeepObjectCandidate(value)
      ) {
        param.style = "deepObject";
        param.explode = true;
      }

      // `example` and `examples` are mutually exclusive on a Parameter Object, so
      // authored `examples` win over a single or synthesized `example`.
      if (value.examples && typeof value.examples === "object" && !Array.isArray(value.examples)) {
        param.examples = structuredClone(value.examples) as ParamSchema["examples"];
      } else if (typeof value.example !== "undefined") {
        param.example = value.example;
      } else if (param.schema) {
        const example = getExampleForParam(name, param.schema);
        if (example !== undefined) {
          param.example = example;
        }
      }

      queryParams.push(param);
    }
  }

  return queryParams;
}

function createParameterSchema(value: OpenApiSchemaLike): OpenApiSchemaLike {
  if (value.schema) {
    return structuredClone(value.schema) as OpenApiSchemaLike;
  }

  const schema = structuredClone(value);
  delete schema.in;
  delete schema.name;
  delete schema.required;
  delete schema.example;
  delete schema.content;
  delete schema.style;
  delete schema.explode;
  delete schema.allowReserved;
  if (!hasSchemaKeywords(schema)) {
    schema.type = "string";
  }
  return schema;
}

function hasSchemaKeywords(schema: OpenApiSchemaLike): boolean {
  return [
    "$ref",
    "type",
    "properties",
    "items",
    "prefixItems",
    "allOf",
    "anyOf",
    "oneOf",
    "additionalProperties",
    "enum",
    "const",
    "format",
    "contentEncoding",
    "contentMediaType",
  ].some((key) => typeof schema[key] !== "undefined");
}

export function createRequestBodySchema(
  body: OpenAPIDefinition,
  description?: string,
  contentType?: string,
  examples?: OpenApiExampleMap,
): OpenApiRequestBody {
  const detectedContentType = detectContentType(getPrimarySchemaType(body?.type), contentType);
  const schema = detectedContentType === "multipart/form-data" ? createFormDataSchema(body) : body;
  const encoding =
    detectedContentType === "multipart/form-data" ? createMultipartEncoding(body) : undefined;
  const requestBody: OpenApiRequestBody = {
    content: {
      [detectedContentType]: {
        schema,
        ...(examples ? { examples } : {}),
        ...(encoding ? { encoding } : {}),
      },
    },
  };

  if (description) {
    requestBody.description = description;
  }

  return requestBody;
}

function isDeepObjectCandidate(value: OpenApiSchemaLike): boolean {
  if (value.type === "object") {
    return true;
  }

  if (value.properties || value.additionalProperties) {
    return true;
  }

  return false;
}

function getPrimarySchemaType(type: string | string[] | undefined): string {
  if (Array.isArray(type)) {
    return type.find((entry) => entry !== "null") || type[0] || "string";
  }

  return type || "string";
}

export function createResponseSchema(responses: OpenAPIDefinition, description?: string): any {
  return {
    200: {
      description: description || "Successful response",
      content: {
        "application/json": {
          schema: responses,
        },
      },
    },
  };
}

type GetSchemaContentOptions = {
  tag: OpenAPIDefinition;
  paramsType?: string;
  querystringType?: string;
  pathParamsType?: string;
  bodyType?: string;
  responseType?: string;
};

type GetSchemaContentContext = {
  openapiDefinitions: Record<string, OpenAPIDefinition>;
  schemaTypes: SchemaType[];
  findSchemaDefinition: (schemaName: string, contentType: string) => OpenAPIDefinition;
};

export function getSchemaContent(
  {
    tag,
    paramsType,
    querystringType,
    pathParamsType,
    bodyType,
    responseType,
  }: GetSchemaContentOptions,
  context: GetSchemaContentContext,
): {
  tag: OpenAPIDefinition;
  params: OpenAPIDefinition;
  querystring: OpenAPIDefinition;
  pathParams: OpenAPIDefinition;
  body: OpenAPIDefinition;
  responses: OpenAPIDefinition;
} {
  const stripArrayNotation = (typeName: string | undefined): string | undefined => {
    if (!typeName) {
      return typeName;
    }
    let baseType = typeName;
    while (baseType.endsWith("[]")) {
      baseType = baseType.slice(0, -2);
    }
    return baseType;
  };

  const baseBodyType = stripArrayNotation(bodyType);
  const baseQuerystringType = stripArrayNotation(querystringType);
  const baseResponseType = stripArrayNotation(responseType);

  if (paramsType && !context.openapiDefinitions[paramsType]) {
    context.findSchemaDefinition(paramsType, "params");
  }

  if (baseQuerystringType && !context.openapiDefinitions[baseQuerystringType]) {
    context.findSchemaDefinition(baseQuerystringType, "params");
  }

  if (pathParamsType && !context.openapiDefinitions[pathParamsType]) {
    context.findSchemaDefinition(pathParamsType, "pathParams");
  }

  if (baseBodyType && !context.openapiDefinitions[baseBodyType]) {
    context.findSchemaDefinition(baseBodyType, "body");
  }

  if (baseResponseType && !context.openapiDefinitions[baseResponseType]) {
    context.findSchemaDefinition(baseResponseType, "response");
  }

  const params = resolveParameterObject(
    paramsType ? context.openapiDefinitions[paramsType] || {} : {},
    "params",
    context,
  );
  const querystring = resolveParameterObject(
    baseQuerystringType ? context.openapiDefinitions[baseQuerystringType] || {} : {},
    "params",
    context,
  );
  let pathParams = resolveParameterObject(
    pathParamsType ? context.openapiDefinitions[pathParamsType] || {} : {},
    "pathParams",
    context,
  );
  const body = baseBodyType ? context.openapiDefinitions[baseBodyType] || {} : {};
  const responses = baseResponseType ? context.openapiDefinitions[baseResponseType] || {} : {};

  if (
    pathParamsType &&
    (!pathParams.properties || Object.keys(pathParams.properties).length === 0)
  ) {
    context.findSchemaDefinition(pathParamsType, "pathParams");
    pathParams = resolveParameterObject(
      context.openapiDefinitions[pathParamsType] || pathParams,
      "pathParams",
      context,
    );
  }

  return {
    tag,
    params,
    querystring,
    pathParams,
    body,
    responses,
  };
}

const SCHEMA_REF_PREFIX = "#/components/schemas/";

/**
 * Resolves the object schema that parameters are read from. Follows `$ref`
 * aliases (`const AliasParams = BaseParams`) and merges the object members of an
 * `allOf` (`z.intersection(A, B)`, `A.and(B)`) so every property becomes a
 * parameter. Branches that are not objects contribute nothing.
 */
function resolveParameterObject(
  schema: OpenAPIDefinition,
  contentType: string,
  context: Pick<GetSchemaContentContext, "openapiDefinitions" | "findSchemaDefinition">,
  seenRefs: Set<string> = new Set(),
): OpenAPIDefinition {
  let resolved = schema;
  while (
    typeof resolved.$ref === "string" &&
    resolved.$ref.startsWith(SCHEMA_REF_PREFIX) &&
    !resolved.properties &&
    !seenRefs.has(resolved.$ref)
  ) {
    seenRefs.add(resolved.$ref);
    const refName = resolved.$ref.slice(SCHEMA_REF_PREFIX.length);
    if (!context.openapiDefinitions[refName]) {
      context.findSchemaDefinition(refName, contentType);
    }
    resolved = context.openapiDefinitions[refName] || {};
  }

  if (!Array.isArray(resolved.allOf) || resolved.allOf.length === 0) {
    return resolved;
  }

  const properties: Record<string, OpenApiSchemaLike> = { ...resolved.properties };
  const required = new Set<string>(Array.isArray(resolved.required) ? resolved.required : []);
  for (const branch of resolved.allOf) {
    const member = resolveParameterObject(branch, contentType, context, new Set(seenRefs));
    Object.assign(properties, member.properties);
    if (Array.isArray(member.required)) {
      member.required.forEach((name: string) => required.add(name));
    }
  }

  const merged: OpenAPIDefinition = { ...resolved, type: "object", properties };
  delete merged.allOf;
  if (required.size > 0) {
    merged.required = [...required];
  } else {
    delete merged.required;
  }
  return merged;
}
