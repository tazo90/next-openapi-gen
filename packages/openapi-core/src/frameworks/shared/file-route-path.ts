/**
 * File-route naming conventions understood by {@link convertFileRoutePath}.
 *
 * - `sveltekit`, `nuxt`, `astro`: folders and `[param]` brackets; dots in names are literal.
 * - `remix`: Remix v2 / React Router v7 flat routes (`.` separates segments, `$param`).
 * - `tanstack`: TanStack Router file routes (`.` or `/` separate segments, `$param`).
 */
export type FileRoutePathConvention = "astro" | "nuxt" | "remix" | "sveltekit" | "tanstack";

export type FileRouteSegment = {
  /** OpenAPI path segment, e.g. `users` or `{id}`. */
  value: string;
  /** The route also matches without this segment. */
  optional: boolean;
};

export type FileRoutePathOptions = {
  /** Drop `(group)` folders. Ignored for `remix`, where parentheses mark optional segments. */
  routeGroups?: boolean | undefined;
};

const FLAT_CONVENTIONS = new Set<FileRoutePathConvention>(["remix", "tanstack"]);

/**
 * Converts a route file path, relative to the API directory and without its file extension,
 * into OpenAPI path segments.
 *
 * OpenAPI path parameters are always required, so optional segments are returned with
 * `optional: true` and {@link expandFileRouteSegments} turns them into one path per variant.
 */
export function convertFileRoutePath(
  relativePath: string,
  convention: FileRoutePathConvention,
  options: FileRoutePathOptions = {},
): FileRouteSegment[] {
  const flat = FLAT_CONVENTIONS.has(convention);
  const rawSegments = relativePath
    .split("/")
    .flatMap((segment) => (flat ? splitFlatSegment(segment) : [segment]))
    .filter(Boolean);

  // `index` (and the `route` module of a folder route) name the parent path.
  if (rawSegments.at(-1) === "index") {
    rawSegments.pop();
  }
  if (flat && rawSegments.at(-1) === "route") {
    rawSegments.pop();
  }

  const routeGroups = options.routeGroups !== false;
  return rawSegments.flatMap((segment) => {
    const converted = flat
      ? convertFlatSegment(segment, convention, routeGroups)
      : convertBracketSegment(segment, convention, routeGroups);
    return converted ? [converted] : [];
  });
}

export type FileRoutePathVariant = {
  routePath: string;
  /** Optional segments left out of this path, e.g. `["{lang}"]`. */
  omitted: string[];
};

/**
 * Expands optional segments into concrete paths. The first path keeps every segment;
 * earlier optional segments vary slowest.
 */
export function expandFileRouteSegments(segments: FileRouteSegment[]): FileRoutePathVariant[] {
  let variants: Array<{ values: string[]; omitted: string[] }> = [{ values: [], omitted: [] }];
  for (const segment of segments) {
    variants = variants.flatMap((variant) => {
      const withSegment = { ...variant, values: [...variant.values, segment.value] };
      return segment.optional
        ? [withSegment, { ...variant, omitted: [...variant.omitted, segment.value] }]
        : [withSegment];
    });
  }

  return variants.map(({ values, omitted }) => ({ routePath: `/${values.join("/")}`, omitted }));
}

/** Splits `a.b[.]c.$d` on dots that are not escaped with brackets. */
function splitFlatSegment(segment: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const char of segment) {
    if (char === "[") depth += 1;
    if (char === "]") depth = Math.max(0, depth - 1);
    if (char === "." && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

function convertFlatSegment(
  segment: string,
  convention: FileRoutePathConvention,
  routeGroups: boolean,
): FileRouteSegment | null {
  const parenthesized = /^\((.+)\)$/.exec(segment);
  if (parenthesized) {
    if (convention === "remix") {
      // Remix / React Router optional segment: `($lang)` or `(en)`.
      const inner = convertFlatSegment(parenthesized[1]!, convention, routeGroups);
      return inner ? { ...inner, optional: true } : null;
    }
    if (routeGroups) {
      // TanStack route group: `(admin)`.
      return null;
    }
  }

  if (convention === "tanstack") {
    const optionalParam = /^\{-\$([^}]+)\}$/.exec(segment);
    if (optionalParam) {
      return { value: `{${optionalParam[1]}}`, optional: true };
    }
  }

  // A leading `_` marks a pathless layout (`_auth`, `_layout`, `_index`, `__root`),
  // unless the underscore is escaped (`[_]auth`).
  if (segment.startsWith("_")) {
    return null;
  }

  let value = segment;
  // A trailing `_` opts out of layout nesting (`users_`), unless escaped (`users[_]`).
  if (value.endsWith("_")) {
    value = value.slice(0, -1);
  }

  if (value === "$") {
    // Splat: Remix / React Router expose it as `params["*"]`, TanStack as `params._splat`.
    return { value: convention === "tanstack" ? "{_splat}" : "{splat}", optional: false };
  }
  if (value.startsWith("$")) {
    return { value: `{${unescapeFlat(value.slice(1))}}`, optional: false };
  }
  if (convention === "tanstack") {
    // Prefix/suffix params: `prefix{$name}suffix`, and the braced splat `{$}`.
    value = value.replace(/\{\$\}/g, "{_splat}").replace(/\{\$([^}]+)\}/g, "{$1}");
  }

  return { value: unescapeFlat(value), optional: false };
}

function unescapeFlat(value: string): string {
  return value.replace(/\[([^\]]*)\]/g, "$1");
}

function convertBracketSegment(
  segment: string,
  convention: FileRoutePathConvention,
  routeGroups: boolean,
): FileRouteSegment | null {
  if (routeGroups && /^\(.+\)$/.test(segment)) {
    return null;
  }

  // Optional parameter: `[[lang]]`, `[[lang=locale]]` (SvelteKit). Nitro has no optional
  // parameters, so `[[slug]]` in Nuxt server routes is read the same way.
  const optionalParam = /^\[\[(?:\.\.\.)?([^\]=]+)(?:=[^\]]+)?\]\]$/.exec(segment);
  if (optionalParam) {
    return { value: `{${optionalParam[1]}}`, optional: true };
  }

  // Rest parameter: `[...path]`, `[...path=matcher]`. SvelteKit and Astro also match
  // the path without it; Nitro needs at least one segment.
  const restParam = /^\[\.\.\.([^\]=]*)(?:=[^\]]+)?\]$/.exec(segment);
  if (restParam) {
    // Nitro names an unnamed catch-all `[...]` as `_`.
    const name = restParam[1] || "_";
    return { value: `{${name}}`, optional: convention === "sveltekit" || convention === "astro" };
  }

  const value = segment
    // SvelteKit character escapes: `[x+2e]` (hex) and `[u+1f600]` (code point).
    .replace(/\[x\+([0-9a-f]{2})\]/gi, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\[u\+([0-9a-f]{4,6})\]/gi, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    // Parameters, also inside a segment (`[from]-[to]`); a matcher (`=integer`) is dropped.
    .replace(/\[(?:\.\.\.)?([^\]=]+)(?:=[^\]]+)?\]/g, "{$1}");

  return { value, optional: false };
}
