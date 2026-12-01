import { FIDELITY_CODES } from "@tangebricks/assembler";
import type { IntegrationOperationParam, IntegrationPagination } from "@tangebricks/assembler";
import type { ReportCollector } from "./report.ts";
import { flattenResponseSchema, jsonSchemaOfResponse } from "./response.ts";
import { derefObject, isPlainObject } from "./util.ts";

/** Auto-detected pagination fetches this many pages at most when a run opts in with `followPages`. */
const AUTO_PAGINATION_MAX_PAGES = 5;

const PARAM_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export interface OpenApiPaginationContext {
  readonly spec: Record<string, unknown>;
  readonly responsesRaw: unknown;
  readonly params: readonly IntegrationOperationParam[];
  readonly operationId: string;
  readonly pointer: string;
  readonly report: ReportCollector | undefined;
}

/**
 * Story 6.14: detect an OpenAPI operation's pagination from the same signals the fidelity measure flags (`has_more`,
 * `next_cursor`, `nextPageToken`, `next` in the 2xx schema, or a `Link` response header) plus the request parameter
 * that carries the cursor. A signal without a usable parameter or item list is left unmodelled (the measure keeps
 * flagging it). Detected pagination never follows pages on its own: `followPages: false` makes a run fetch one page and
 * expose `nextCursor`, and a run that opts in follows at most AUTO_PAGINATION_MAX_PAGES pages.
 */
export function detectOpenApiPagination(ctx: OpenApiPaginationContext): IntegrationPagination | undefined {
  const { spec, params } = ctx;
  const responses = isPlainObject(ctx.responsesRaw) ? ctx.responsesRaw : {};
  const twoXx = Object.keys(responses)
    .filter((k) => /^2(\d\d|XX)$/i.test(k))
    .sort((a, b) => a.localeCompare(b));

  let hasLink = false;
  let schema: unknown;
  for (const key of twoXx) {
    const resp = derefObject(spec, responses[key]).target;
    if (isPlainObject(resp.headers) && Object.keys(resp.headers).some((h) => h.toLowerCase() === "link")) hasLink = true;
    const found = schema === undefined ? jsonSchemaOfResponse(resp) : undefined;
    if (found && !found.nonJsonOnly) schema = found.schema;
  }

  const flat = schema !== undefined ? flattenResponseSchema(spec, schema) : { properties: [] as Array<[string, unknown]>, required: new Set<string>() };
  const props = new Map(flat.properties);
  const typeOf = (value: unknown): unknown => {
    const t = derefObject(spec, value).target;
    return Array.isArray(t.type) ? t.type.find((x) => x !== "null") : t.type;
  };
  const rootType = schema !== undefined ? typeOf(schema) : undefined;
  const arrayProps = flat.properties.filter(([, v]) => typeOf(v) === "array").map(([k]) => k);
  const listPath = arrayProps.includes("data") ? "data" : arrayProps.includes("items") ? "items" : arrayProps[0];

  const queryParam = (wire: string): IntegrationOperationParam | undefined =>
    params.find((p) => p.in === "query" && (p.wireName ?? p.name) === wire && PARAM_IDENTIFIER.test(wire));

  const base = { maxPages: AUTO_PAGINATION_MAX_PAGES, followPages: false } as const;
  let pagination: IntegrationPagination | undefined;

  if (hasLink && (rootType === "array" || listPath)) {
    pagination = { style: "link", responsePath: rootType === "array" ? "." : listPath!, ...base };
  } else if (props.has("has_more") && listPath) {
    if (queryParam("starting_after")) {
      pagination = { style: "lastItemCursor", paramName: "starting_after", responsePath: listPath, itemIdPath: "id", hasMorePath: "has_more", ...base };
    } else if (queryParam("offset")) {
      pagination = { style: "offset", paramName: "offset", responsePath: listPath, hasMorePath: "has_more", ...base };
    } else if (queryParam("page")?.dataType === "number") {
      pagination = { style: "page", paramName: "page", responsePath: listPath, nextCursorPath: "has_more", ...base };
    }
  } else if (props.has("next_cursor") && listPath && queryParam("cursor")) {
    pagination = { style: "cursor", paramName: "cursor", responsePath: listPath, nextCursorPath: "next_cursor", ...base };
  } else if (props.has("nextPageToken") && listPath && queryParam("pageToken")) {
    pagination = { style: "cursor", paramName: "pageToken", responsePath: listPath, nextCursorPath: "nextPageToken", ...base };
  } else if (props.has("next") && listPath && typeOf(props.get("next")) === "string") {
    const cursorParam = queryParam("cursor");
    const nextSchema = derefObject(spec, props.get("next")).target;
    if (cursorParam) {
      pagination = { style: "cursor", paramName: "cursor", responsePath: listPath, nextCursorPath: "next", ...base };
    } else if (nextSchema.format === "uri" || nextSchema.format === "url") {
      pagination = { style: "bodyNextUrl", responsePath: listPath, nextUrlPath: "next", ...base };
    }
  }

  if (pagination) {
    ctx.report?.mapped({
      op: ctx.operationId,
      element: "pagination",
      code: FIDELITY_CODES.PAGINATION_MAPPED.code,
      pointer: ctx.pointer,
      to: pagination,
      blocking: false,
    });
  }
  return pagination;
}
