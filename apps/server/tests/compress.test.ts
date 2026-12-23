import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Hono } from "hono";
import { createApp } from "../src/app.ts";
import {
  acceptsGzip,
  compressMiddleware,
  compressibleContentType,
  MIN_COMPRESS_BYTES,
} from "../src/infra/compress.ts";

const largeJsonBody = JSON.stringify({
  items: Array.from({ length: 80 }, (_, i) => ({
    id: i,
    name: `item-${i}`,
    desc: "repeated payload for gzip compression test",
  })),
});

function buildTestRouter() {
  const app = new Hono();
  app.use("*", compressMiddleware());

  app.get("/json", (c) =>
    new Response(largeJsonBody, {
      headers: { "Content-Type": "application/json; charset=utf-8" },
    }),
  );

  app.get("/small", (c) =>
    new Response('{"ok":true}', {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": "11",
      },
    }),
  );

  app.get("/sse", () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: hello\n\n"));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "text/event-stream; charset=utf-8" },
    });
  });

  app.get("/pre-encoded", () =>
    new Response(largeJsonBody, {
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "br",
      },
    }),
  );

  app.get("/etag", () =>
    new Response(largeJsonBody, {
      headers: {
        "Content-Type": "application/json",
        ETag: '"abc123"',
      },
    }),
  );

  app.get("/no-transform", () =>
    new Response(largeJsonBody, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, no-transform",
      },
    }),
  );

  app.get("/empty", () => new Response(null, { status: 204 }));

  app.get("/binary", () =>
    new Response(new Uint8Array(2048), {
      headers: { "Content-Type": "application/octet-stream" },
    }),
  );

  app.get("/vary", () =>
    new Response(largeJsonBody, {
      headers: {
        "Content-Type": "application/json",
        Vary: "Origin",
      },
    }),
  );

  return app;
}

async function decodeGzip(res: Response): Promise<string> {
  const compressed = new Uint8Array(await res.arrayBuffer());
  return gunzipSync(compressed).toString("utf8");
}

describe("compressMiddleware", () => {
  test("compresses JSON when client accepts gzip", async () => {
    const app = buildTestRouter();
    const res = await app.request("/json", {
      headers: { "Accept-Encoding": "gzip, deflate, br" },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("content-length")).toBeNull();
    expect(res.headers.get("accept-ranges")).toBeNull();
    expect(res.headers.get("vary")).toContain("Accept-Encoding");

    const raw = new Uint8Array(await res.arrayBuffer());
    expect(raw.byteLength).toBeLessThan(largeJsonBody.length);
    expect(gunzipSync(raw).toString("utf8")).toBe(largeJsonBody);
  });

  test("negotiates Accept-Encoding per RFC 9110", () => {
    expect(acceptsGzip("gzip")).toBe(true);
    expect(acceptsGzip("GZIP")).toBe(true);
    expect(acceptsGzip("br, gzip;q=0.8")).toBe(true);
    expect(acceptsGzip("gzip;q=0")).toBe(false);
    expect(acceptsGzip("*")).toBe(true);
    expect(acceptsGzip("gzip;q=0, *;q=1")).toBe(false);
    expect(acceptsGzip("identity")).toBe(false);
    expect(acceptsGzip(undefined)).toBe(false);
  });

  test("skips SSE, Range, Upgrade, pre-encoded, ETag, no-transform, empty, binary, and small responses", async () => {
    const app = buildTestRouter();
    const ae = { "Accept-Encoding": "gzip" };

    expect((await app.request("/sse", { headers: ae })).headers.get("content-encoding")).toBeNull();
    expect(
      (await app.request("/json", { headers: { ...ae, Range: "bytes=0-10" } })).headers.get(
        "content-encoding",
      ),
    ).toBeNull();
    expect(
      (
        await app.request("/json", {
          headers: { ...ae, Connection: "Upgrade", Upgrade: "websocket" },
        })
      ).headers.get("content-encoding"),
    ).toBeNull();
    expect((await app.request("/pre-encoded", { headers: ae })).headers.get("content-encoding")).toBe(
      "br",
    );
    expect((await app.request("/etag", { headers: ae })).headers.get("content-encoding")).toBeNull();
    expect(
      (await app.request("/no-transform", { headers: ae })).headers.get("content-encoding"),
    ).toBeNull();
    expect((await app.request("/empty", { headers: ae })).headers.get("content-encoding")).toBeNull();
    expect((await app.request("/binary", { headers: ae })).headers.get("content-encoding")).toBeNull();
    expect((await app.request("/small", { headers: ae })).headers.get("content-encoding")).toBeNull();
  });

  test("preserves existing Vary header and avoids duplicates", async () => {
    const app = buildTestRouter();
    const res = await app.request("/vary", {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("vary")).toContain("Origin");
    expect(res.headers.get("vary")).toContain("Accept-Encoding");
  });

  test("classifies compressible content types", () => {
    expect(compressibleContentType("application/json; charset=utf-8")).toBe(true);
    expect(compressibleContentType("text/html; charset=utf-8")).toBe(true);
    expect(compressibleContentType("application/javascript")).toBe(true);
    expect(compressibleContentType("application/vnd.api+json")).toBe(true);
    expect(compressibleContentType("image/svg+xml")).toBe(true);
    expect(compressibleContentType("application/wasm")).toBe(true);
    expect(compressibleContentType("text/event-stream; charset=utf-8")).toBe(false);
    expect(compressibleContentType("image/png")).toBe(false);
    expect(compressibleContentType("font/woff2")).toBe(false);
    expect(compressibleContentType(undefined)).toBe(false);
  });

  test("production app compresses /api/health and large static assets while skipping small files", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "dev-platform-compress-data-"));
    const webDistDir = mkdtempSync(join(tmpdir(), "dev-platform-compress-web-"));
    try {
      const largeJs = "console.log('hello world');\n".repeat(120);
      const smallJs = "export const x = 1;\n";
      expect(largeJs.length).toBeGreaterThanOrEqual(MIN_COMPRESS_BYTES);
      expect(smallJs.length).toBeLessThan(MIN_COMPRESS_BYTES);

      writeFileSync(join(webDistDir, "index.html"), "<!doctype html><html><body>ok</body></html>");
      writeFileSync(join(webDistDir, "large.js"), largeJs);
      writeFileSync(join(webDistDir, "small.js"), smallJs);

      const runtime = createApp({ dataDir, webDistDir });
      try {
        const healthRes = await runtime.app.request("/api/health", {
          headers: { "Accept-Encoding": "gzip" },
        });
        expect(healthRes.status).toBe(200);
        expect(healthRes.headers.get("content-encoding")).toBe("gzip");
        const healthJson = JSON.parse(await decodeGzip(healthRes)) as { status: string };
        expect(healthJson.status).toBe("ok");

        const largeRes = await runtime.app.request("/large.js", {
          headers: { "Accept-Encoding": "gzip" },
        });
        expect(largeRes.status).toBe(200);
        expect(largeRes.headers.get("content-encoding")).toBe("gzip");
        expect(await decodeGzip(largeRes)).toBe(largeJs);

        const smallRes = await runtime.app.request("/small.js", {
          headers: { "Accept-Encoding": "gzip" },
        });
        expect(smallRes.status).toBe(200);
        expect(smallRes.headers.get("content-encoding")).toBeNull();
        expect(await smallRes.text()).toBe(smallJs);
      } finally {
        runtime.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(webDistDir, { recursive: true, force: true });
    }
  });
});
