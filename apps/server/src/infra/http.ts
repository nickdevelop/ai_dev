import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export function apiError(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  detail?: string,
) {
  return c.json(
    detail ? { code, detail, error: { code, message: detail } } : { code, error: { code, message: code } },
    status,
  );
}
