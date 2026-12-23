/**
 * Gzip response compression middleware for the platform's Hono HTTP gateway.
 *
 * Mirrors the conservative behavior of the legacy Go `internal/transport/http/compress.go`:
 * - Uses Web Standard `CompressionStream("gzip")` so it runs identically on Bun and Electron Node.js
 *   with zero native `.node` or `.wasm` dependencies.
 * - Negotiates `Accept-Encoding` per RFC 9110 (honoring `q=0` and `*`, explicit `gzip` wins over `*`).
 * - Streams without buffering the body, preserving SSE and large-file latency.
 * - Skips SSE, WebSocket upgrades, Range requests, non-2xx / 204 / 205 / 206, already-encoded
 *   responses, responses with `ETag` or `Cache-Control: no-transform`, non-textual MIME types,
 *   HEAD/empty bodies, and responses with a known `Content-Length < 1024`.
 */
import type { MiddlewareHandler } from "hono";

/**
 * Smallest known body worth compressing. A gzip stream adds ~20 bytes of framing,
 * so tiny static assets are returned uncompressed. Dynamic responses without a
 * known `Content-Length` are compressed as a stream without buffering.
 */
export const MIN_COMPRESS_BYTES = 1024;

export function compressMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    if (
      c.req.method === "HEAD" ||
      !acceptsGzip(c.req.header("accept-encoding")) ||
      isUpgradeRequest(c.req.raw.headers) ||
      Boolean(c.req.header("range"))
    ) {
      await next();
      return;
    }

    await next();

    const res = c.res;
    if (!res || !res.body) {
      return;
    }

    if (
      res.status < 200 ||
      res.status >= 300 ||
      res.status === 204 ||
      res.status === 205 ||
      res.status === 206
    ) {
      return;
    }

    const encoding = res.headers.get("content-encoding");
    if (encoding && encoding.trim().toLowerCase() !== "identity") {
      return;
    }

    // Compressing a response with a strong validator would invalidate it.
    if (res.headers.get("etag") || hasNoTransform(res.headers)) {
      return;
    }

    if (!compressibleContentType(res.headers.get("content-type"))) {
      return;
    }

    const rawLength = res.headers.get("content-length");
    if (rawLength !== null && rawLength !== "") {
      const size = Number.parseInt(rawLength, 10);
      if (Number.isFinite(size) && size < MIN_COMPRESS_BYTES) {
        return;
      }
    }

    const headers = new Headers(res.headers);
    headers.set("Content-Encoding", "gzip");
    headers.delete("Content-Length");
    // A compressed resource is not byte-addressable with the same offsets.
    headers.delete("Accept-Ranges");
    const nextVary = mergeVary(headers.get("vary"), "Accept-Encoding");
    headers.set("Vary", nextVary);

    const compressed = res.body.pipeThrough(new CompressionStream("gzip"));
    const nextRes = new Response(compressed, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
    c.res = nextRes;
    // Hono's `c.res` setter merges previous response headers back in; re-apply
    // mutated Vary/Content-Length/Accept-Ranges so existing Vary (e.g. Origin)
    // does not overwrite `Accept-Encoding`.
    c.res.headers.set("Vary", nextVary);
    c.res.headers.delete("Content-Length");
    c.res.headers.delete("Accept-Ranges");
  };
}

/**
 * Parses `Accept-Encoding` per RFC 9110.
 * An explicit `gzip` entry wins over `*`.
 */
export function acceptsGzip(header: string | null | undefined): boolean {
  if (!header) return false;

  let explicit = false;
  let wildcard = false;
  let explicitQ = 0;
  let wildcardQ = 0;

  for (const part of header.split(",")) {
    const fields = part.split(";");
    const coding = (fields[0] ?? "").trim().toLowerCase();
    let q = 1;

    for (let i = 1; i < fields.length; i++) {
      const param = fields[i] ?? "";
      const eq = param.indexOf("=");
      if (eq < 0) continue;
      const key = param.slice(0, eq).trim().toLowerCase();
      if (key !== "q") continue;
      const parsed = Number.parseFloat(param.slice(eq + 1).trim());
      if (Number.isFinite(parsed)) {
        q = parsed;
      }
    }

    if (coding === "gzip") {
      explicit = true;
      explicitQ = q;
    } else if (coding === "*") {
      wildcard = true;
      wildcardQ = q;
    }
  }

  if (explicit) return explicitQ > 0;
  return wildcard && wildcardQ > 0;
}

function isUpgradeRequest(headers: Headers): boolean {
  if (headers.get("upgrade")) {
    return true;
  }
  const connection = headers.get("connection");
  if (!connection) return false;
  for (const token of connection.split(",")) {
    if (token.trim().toLowerCase() === "upgrade") {
      return true;
    }
  }
  return false;
}

/**
 * Accepts textual representations plus JSON/XML/SVG/WASM.
 * SSE (`text/event-stream`) is explicitly excluded so frames are never buffered.
 */
export function compressibleContentType(value: string | null | undefined): boolean {
  if (!value) return false;
  const mediaType = value.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!mediaType || mediaType === "text/event-stream") {
    return false;
  }
  if (mediaType.startsWith("text/")) {
    return true;
  }
  if (mediaType.endsWith("+json") || mediaType.endsWith("+xml")) {
    return true;
  }
  switch (mediaType) {
    case "application/json":
    case "application/javascript":
    case "application/xml":
    case "application/xhtml+xml":
    case "application/x-ndjson":
    case "image/svg+xml":
    case "application/wasm":
      return true;
    default:
      return false;
  }
}

function hasNoTransform(headers: Headers): boolean {
  const cc = headers.get("cache-control");
  if (!cc) return false;
  for (const directive of cc.split(",")) {
    if (directive.trim().toLowerCase() === "no-transform") {
      return true;
    }
  }
  return false;
}

function mergeVary(existing: string | null, value: string): string {
  if (!existing) return value;
  const items = existing.split(",").map((s) => s.trim()).filter(Boolean);
  for (const item of items) {
    if (item === "*" || item.toLowerCase() === value.toLowerCase()) {
      return existing;
    }
  }
  return [...items, value].join(", ");
}
