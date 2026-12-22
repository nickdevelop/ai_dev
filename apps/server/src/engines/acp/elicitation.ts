export type PermissionDecision = "once" | "always" | "reject";
export type FormReplyAction = "accept" | "decline" | "cancel";

export interface PendingPermission {
  id: string;
  sessionId: string;
  action: string;
  resources: string[];
  message?: string;
}

export interface PendingForm {
  id: string;
  sessionId: string;
  title: string;
  fields?: unknown;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export class InteractionCoordinator {
  private permissions = new Map<
    string,
    { info: PendingPermission; deferred: Deferred<{ decision: PermissionDecision; message?: string }> }
  >();
  private forms = new Map<
    string,
    {
      info: PendingForm;
      deferred: Deferred<{ action: FormReplyAction; answer: Record<string, unknown> }>;
    }
  >();

  waitForPermission(
    info: PendingPermission,
    signal?: AbortSignal,
  ): Promise<{ decision: PermissionDecision; message?: string }> {
    const deferred = createDeferred<{ decision: PermissionDecision; message?: string }>();
    this.permissions.set(info.id, { info, deferred });

    if (signal) {
      const onAbort = () => {
        if (this.permissions.delete(info.id)) {
          deferred.resolve({ decision: "reject", message: "aborted" });
        }
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    return deferred.promise;
  }

  replyPermission(
    requestId: string,
    decision: PermissionDecision,
    message?: string,
  ): PendingPermission | null {
    const entry = this.permissions.get(requestId);
    if (!entry) return null;
    this.permissions.delete(requestId);
    entry.deferred.resolve({ decision, message });
    return entry.info;
  }

  waitForForm(
    info: PendingForm,
    signal?: AbortSignal,
  ): Promise<{ action: FormReplyAction; answer: Record<string, unknown> }> {
    const deferred = createDeferred<{ action: FormReplyAction; answer: Record<string, unknown> }>();
    this.forms.set(info.id, { info, deferred });

    if (signal) {
      const onAbort = () => {
        if (this.forms.delete(info.id)) {
          deferred.resolve({ action: "cancel", answer: {} });
        }
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    return deferred.promise;
  }

  replyForm(
    formId: string,
    answer: Record<string, unknown>,
    action: FormReplyAction = "accept",
  ): PendingForm | null {
    const entry = this.forms.get(formId);
    if (!entry) return null;
    this.forms.delete(formId);
    entry.deferred.resolve({ action, answer });
    return entry.info;
  }

  getSnapshot(sessionId: string): { permissions: PendingPermission[]; forms: PendingForm[] } {
    const permissions: PendingPermission[] = [];
    for (const entry of this.permissions.values()) {
      if (entry.info.sessionId === sessionId) permissions.push(entry.info);
    }
    const forms: PendingForm[] = [];
    for (const entry of this.forms.values()) {
      if (entry.info.sessionId === sessionId) forms.push(entry.info);
    }
    return { permissions, forms };
  }

  countPending(sessionId: string): number {
    const snap = this.getSnapshot(sessionId);
    return snap.permissions.length + snap.forms.length;
  }

  cancelSession(sessionId: string): void {
    for (const [id, entry] of this.permissions.entries()) {
      if (entry.info.sessionId === sessionId) {
        this.permissions.delete(id);
        entry.deferred.resolve({ decision: "reject", message: "session stopped" });
      }
    }
    for (const [id, entry] of this.forms.entries()) {
      if (entry.info.sessionId === sessionId) {
        this.forms.delete(id);
        entry.deferred.resolve({ action: "cancel", answer: {} });
      }
    }
  }
}
