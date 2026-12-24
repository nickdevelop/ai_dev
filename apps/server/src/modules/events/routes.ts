import { Hono } from "hono";
import type { UnifiedEventBus } from "./bus.ts";
import { apiError } from "../../infra/http.ts";

export function createEventBusRoutes(bus: UnifiedEventBus): Hono {
  const app = new Hono();

  app.get("/bus/:uuid", (c) => {
    const uuid = c.req.param("uuid");
    if (!uuid) return apiError(c, 400, "invalid_request", "Missing bus uuid");

    const encoder = new TextEncoder();
    let keepalive: ReturnType<typeof setInterval> | null = null;
    let closed = false;
    let clientRef: object | undefined;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closed = true;
            if (keepalive) clearInterval(keepalive);
            bus.detach(uuid, clientRef);
          }
        };

        const close = () => {
          if (closed) return;
          closed = true;
          if (keepalive) clearInterval(keepalive);
          try {
            controller.close();
          } catch {
            // ignore
          }
        };

        clientRef = bus.attach(uuid, send, close);

        keepalive = setInterval(() => {
          send(": ping\n\n");
        }, 25_000);
      },
      cancel() {
        closed = true;
        if (keepalive) clearInterval(keepalive);
        bus.detach(uuid, clientRef);
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  });

  app.post("/bus/:uuid/subscriptions", async (c) => {
    const uuid = c.req.param("uuid");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.channel !== "string" || typeof body.targetId !== "string") {
      return apiError(c, 400, "invalid_request", "channel and targetId are required");
    }
    const res = await bus.subscribe(uuid, body.channel, body.targetId, {
      projectId: typeof body.projectId === "number" ? body.projectId : undefined,
      lastEventId: typeof body.lastEventId === "number" ? body.lastEventId : undefined,
      extra: body.extra,
    });
    return c.json(res);
  });

  app.delete("/bus/:uuid/subscriptions/:channel/:targetId", (c) => {
    const uuid = c.req.param("uuid");
    const channel = c.req.param("channel");
    const targetId = c.req.param("targetId");
    bus.unsubscribe(uuid, channel, targetId);
    return c.json({ success: true });
  });

  return app;
}
