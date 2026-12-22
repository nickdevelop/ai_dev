import { Hono } from "hono";
import type { PiEngine } from "../../engines/pi/engine.ts";
import { apiError } from "../../infra/http.ts";
import type { PureChatService } from "./service.ts";

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function createChatRoutes(svc: PureChatService, piEngine: PiEngine): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    const limit = Number(c.req.query("limit")) || undefined;
    const offset = Number(c.req.query("offset")) || 0;
    const groupIdRaw = c.req.query("groupId");
    const groupId = groupIdRaw !== undefined ? Number(groupIdRaw) : undefined;
    return c.json(svc.listChats({ limit, offset, groupId }));
  });

  app.post("/", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.text !== "string") {
      return apiError(c, 400, "invalid_request", "text is required");
    }
    const created = svc.createChat({
      groupId: typeof body.groupId === "number" ? body.groupId : undefined,
      modelId: Number(body.modelId) || 0,
      text: body.text,
      images: Array.isArray(body.images) ? body.images : undefined,
    });
    return c.json(created, 201);
  });

  app.post("/ephemeral/stream", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
      return apiError(c, 400, "invalid_request", "messages array is required");
    }
    const messages = body.messages as Array<{ role: "user" | "assistant"; text: string }>;
    const lastMsg = messages[messages.length - 1];
    const history = messages.slice(0, -1);

    const groups = svc.listGroups();
    const grp = groups.find((g) => g.id === Number(body.groupId));
    const systemPrompt = [grp?.systemPrompt ?? "", typeof body.context === "string" ? body.context : ""]
      .filter(Boolean)
      .join("\n\n");

    const encoder = new TextEncoder();
    const abort = new AbortController();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          await piEngine.runTurn({
            mode: "pi-chat",
            sessionId: `ephemeral_${Date.now()}`,
            prompt: lastMsg.text,
            modelSelector: grp?.defaultModelId,
            systemPrompt: systemPrompt || undefined,
            history,
            signal: abort.signal,
            onEvent: (ev) => {
              if (ev.type === "message" && !ev.final && ev.text) {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text: ev.text })}\n\n`));
              }
            },
          });
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ done: true })}\n\n`));
        } catch (err) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ error: err instanceof Error ? err.message : String(err) })}\n\n`,
            ),
          );
        } finally {
          controller.close();
        }
      },
      cancel() {
        abort.abort();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  });

  app.get("/:id", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const chat = svc.getChat(id);
    if (!chat) return apiError(c, 404, "not_found");
    return c.json(chat);
  });

  app.put("/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const updated = svc.updateChat(id, body);
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  app.delete("/:id", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    svc.deleteChat(id);
    return c.body(null, 204);
  });

  app.post("/:id/messages", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.text !== "string") {
      return apiError(c, 400, "invalid_request", "text is required");
    }
    const updated = svc.sendMessage(id, {
      modelId: body.modelId ? Number(body.modelId) : undefined,
      text: body.text,
      images: Array.isArray(body.images) ? body.images : undefined,
    });
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  app.post("/:id/stop", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    svc.stopChat(id);
    return c.body(null, 204);
  });

  app.post("/:id/regenerate", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const updated = svc.regenerate(id);
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  app.post("/:id/messages/:messageId/edit", async (c) => {
    const id = parseId(c.req.param("id"));
    const msgId = parseId(c.req.param("messageId"));
    if (!id || !msgId) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body || typeof body.text !== "string") return apiError(c, 400, "invalid_request");
    const updated = svc.editMessage(id, msgId, body.text, body.images);
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  return app;
}

export function createChatGroupRoutes(svc: PureChatService): Hono {
  const app = new Hono();

  app.get("/", (c) => c.json({ groups: svc.listGroups() }));

  app.post("/", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    if (!body?.name) return apiError(c, 400, "invalid_request", "name is required");
    return c.json(svc.createGroup(body), 201);
  });

  app.put("/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const body = await c.req.json<any>().catch(() => null);
    if (!body) return apiError(c, 400, "invalid_request");
    const updated = svc.updateGroup(id, body);
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  app.delete("/:id", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    svc.deleteGroup(id);
    return c.body(null, 204);
  });

  app.post("/:id/reset-prompt", (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return apiError(c, 400, "invalid_id");
    const updated = svc.resetGroupPrompt(id);
    if (!updated) return apiError(c, 404, "not_found");
    return c.json(updated);
  });

  return app;
}
