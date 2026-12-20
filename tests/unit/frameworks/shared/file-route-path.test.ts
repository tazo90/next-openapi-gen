import { describe, expect, it } from "vitest";

import {
  convertFileRoutePath,
  expandFileRouteSegments,
} from "@workspace/openapi-core/frameworks/shared/file-route-path.js";

describe("convertFileRoutePath", () => {
  it("keeps parenthesized segments when route groups are disabled", () => {
    expect(convertFileRoutePath("/(admin)/stats", "tanstack", { routeGroups: false })).toEqual([
      { value: "(admin)", optional: false },
      { value: "stats", optional: false },
    ]);
    expect(convertFileRoutePath("/(admin)/stats", "nuxt", { routeGroups: false })).toEqual([
      { value: "(admin)", optional: false },
      { value: "stats", optional: false },
    ]);
  });

  it("drops an optional Remix segment that wraps a pathless one", () => {
    expect(convertFileRoutePath("/(_layout).about", "remix")).toEqual([
      { value: "about", optional: false },
    ]);
  });

  it("keeps escaped underscores and unbalanced brackets literal in flat routes", () => {
    expect(convertFileRoutePath("/users[_].[_]private.a]b", "remix")).toEqual([
      { value: "users_", optional: false },
      { value: "_private", optional: false },
      { value: "a]b", optional: false },
    ]);
  });
});

describe("expandFileRouteSegments", () => {
  it("returns the root path for an empty route", () => {
    expect(expandFileRouteSegments([])).toEqual([{ routePath: "/", omitted: [] }]);
  });

  it("lists every combination of optional segments, full path first", () => {
    expect(
      expandFileRouteSegments([
        { value: "{lang}", optional: true },
        { value: "docs", optional: false },
        { value: "{page}", optional: true },
      ]),
    ).toEqual([
      { routePath: "/{lang}/docs/{page}", omitted: [] },
      { routePath: "/{lang}/docs", omitted: ["{page}"] },
      { routePath: "/docs/{page}", omitted: ["{lang}"] },
      { routePath: "/docs", omitted: ["{lang}", "{page}"] },
    ]);
  });
});
