export interface EventEnvelope<T = unknown> {
  id: number;
  busId: string;
  channel: string;
  targetId: string;
  eventType: string;
  timestamp: number;
  payload: T;
}

export type SnapshotProvider = (
  targetId: string,
  opts?: { projectId?: number; lastEventId?: number; extra?: unknown },
) => Promise<unknown> | unknown;

interface BusClient {
  busId: string;
  send: (chunk: string) => void;
  close: () => void;
  subscriptions: Set<string>;
}

function subKey(channel: string, targetId: string): string {
  return `${channel}:${targetId}`;
}

export class UnifiedEventBus {
  private clients = new Map<string, BusClient>();
  private snapshotProviders = new Map<string, SnapshotProvider>();
  private seq = 0;

  registerSnapshotProvider(channel: string, provider: SnapshotProvider): void {
    this.snapshotProviders.set(channel, provider);
  }

  attach(busId: string, send: (chunk: string) => void, close: () => void): void {
    const existing = this.clients.get(busId);
    const subs = existing ? new Set(existing.subscriptions) : new Set<string>();
    if (existing) {
      try {
        existing.close();
      } catch {
        // ignore
      }
    }
    this.clients.set(busId, { busId, send, close, subscriptions: subs });
    this.writeRaw(busId, `event: ready\ndata: ${JSON.stringify({ busId })}\n\n`);
  }

  detach(busId: string): void {
    this.clients.delete(busId);
  }

  async subscribe(
    busId: string,
    channel: string,
    targetId: string,
    opts?: { projectId?: number; lastEventId?: number; extra?: unknown },
  ): Promise<{ channel: string; targetId: string; snapshot?: unknown }> {
    let client = this.clients.get(busId);
    if (!client) {
      // Allow pre-subscribing slightly before EventSource finishes opening
      client = {
        busId,
        send: () => {},
        close: () => {},
        subscriptions: new Set<string>(),
      };
      this.clients.set(busId, client);
    }
    client.subscriptions.add(subKey(channel, targetId));

    const provider = this.snapshotProviders.get(channel);
    const snapshot = provider ? await provider(targetId, opts) : undefined;
    return { channel, targetId, ...(snapshot !== undefined ? { snapshot } : {}) };
  }

  unsubscribe(busId: string, channel: string, targetId: string): void {
    const client = this.clients.get(busId);
    if (!client) return;
    client.subscriptions.delete(subKey(channel, targetId));
  }

  publish<T = unknown>(
    channel: string,
    targetId: string,
    eventType: string,
    payload: T,
  ): EventEnvelope<T> {
    const id = ++this.seq;
    const timestamp = Date.now();
    const key = subKey(channel, targetId);
    const wildcard = subKey(channel, "*");

    for (const client of this.clients.values()) {
      if (client.subscriptions.has(key) || client.subscriptions.has(wildcard)) {
        const envelope: EventEnvelope<T> = {
          id,
          busId: client.busId,
          channel,
          targetId,
          eventType,
          timestamp,
          payload,
        };
        const frame = `id: ${id}\nevent: ${eventType}\ndata: ${JSON.stringify(envelope)}\n\n`;
        this.writeRaw(client.busId, frame);
      }
    }

    return {
      id,
      busId: "",
      channel,
      targetId,
      eventType,
      timestamp,
      payload,
    };
  }

  private writeRaw(busId: string, frame: string): void {
    const client = this.clients.get(busId);
    if (!client) return;
    try {
      client.send(frame);
    } catch {
      this.clients.delete(busId);
    }
  }
}
