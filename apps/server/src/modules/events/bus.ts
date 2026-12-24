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

const PENDING_CLIENT_TTL_MS = 60 * 1000;
const MAX_PENDING_CLIENTS = 256;

interface BusClient {
  busId: string;
  send: (chunk: string) => void;
  close: () => void;
  subscriptions: Set<string>;
  connected: boolean;
  createdAt: number;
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

  private prunePendingClients(now = Date.now()): void {
    let pendingCount = 0;
    for (const [id, client] of this.clients.entries()) {
      if (!client.connected) {
        if (now - client.createdAt > PENDING_CLIENT_TTL_MS) {
          this.clients.delete(id);
        } else {
          pendingCount += 1;
        }
      }
    }
    if (pendingCount > MAX_PENDING_CLIENTS) {
      let toDrop = pendingCount - MAX_PENDING_CLIENTS;
      for (const [id, client] of this.clients.entries()) {
        if (!client.connected) {
          this.clients.delete(id);
          toDrop -= 1;
          if (toDrop <= 0) break;
        }
      }
    }
  }

  attach(busId: string, send: (chunk: string) => void, close: () => void): object {
    const existing = this.clients.get(busId);
    const subs = existing ? new Set(existing.subscriptions) : new Set<string>();
    if (existing) {
      try {
        existing.close();
      } catch {
        // ignore
      }
    }
    const client: BusClient = {
      busId,
      send,
      close,
      subscriptions: subs,
      connected: true,
      createdAt: Date.now(),
    };
    this.clients.set(busId, client);
    this.writeRaw(busId, `event: ready\ndata: ${JSON.stringify({ busId })}\n\n`);
    return client;
  }

  /**
   * Detaches a client. When `clientRef` is provided, only removes the entry
   * if it still matches that exact connection instance (prevents a late cancel
   * from a superseded stream from evicting the newly attached client).
   */
  detach(busId: string, clientRef?: object): void {
    const existing = this.clients.get(busId);
    if (!existing) return;
    if (clientRef && existing !== clientRef) return;
    this.clients.delete(busId);
  }

  getClientCount(): number {
    return this.clients.size;
  }

  async subscribe(
    busId: string,
    channel: string,
    targetId: string,
    opts?: { projectId?: number; lastEventId?: number; extra?: unknown },
  ): Promise<{ channel: string; targetId: string; snapshot?: unknown }> {
    this.prunePendingClients();
    let client = this.clients.get(busId);
    if (!client) {
      // Allow pre-subscribing slightly before EventSource finishes opening
      client = {
        busId,
        send: () => {},
        close: () => {},
        subscriptions: new Set<string>(),
        connected: false,
        createdAt: Date.now(),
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
