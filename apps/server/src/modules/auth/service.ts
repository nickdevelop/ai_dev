import { randomBytes, timingSafeEqual } from "node:crypto";
import { getAppConfig, setAppConfig, type AppDb } from "../../db/index.ts";
import { hashPassword, verifyPassword } from "../../infra/runtime.ts";

const PASSWORD_HASH_KEY = "auth.password_hash";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 500;
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_MAX_FAILURES = 10;

export interface AuthSession {
  id: string;
  csrfToken: string;
  expiresAt: number;
}

export interface AuthStatus {
  authenticated: boolean;
  expiresAt?: string;
  csrfToken: string;
  needsSetup: boolean;
}

export class AuthService {
  private sessions = new Map<string, AuthSession>();
  private loginFailures = new Map<string, { count: number; resetAt: number }>();
  private envPassword: string;

  constructor(private appDb: AppDb, envPassword?: string) {
    this.envPassword = (envPassword ?? process.env.ADMIN_PASSWORD ?? "").trim();
  }

  private pruneExpiredSessions(now = Date.now()): void {
    for (const [id, session] of this.sessions.entries()) {
      if (now > session.expiresAt) {
        this.sessions.delete(id);
      }
    }
    if (this.sessions.size > MAX_SESSIONS) {
      const overflow = this.sessions.size - MAX_SESSIONS;
      let removed = 0;
      for (const id of this.sessions.keys()) {
        this.sessions.delete(id);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }

  checkLoginRateLimit(clientKey: string): { allowed: boolean; retryAfterSec?: number } {
    const now = Date.now();
    const rec = this.loginFailures.get(clientKey);
    if (!rec) return { allowed: true };
    if (now >= rec.resetAt) {
      this.loginFailures.delete(clientKey);
      return { allowed: true };
    }
    if (rec.count >= LOGIN_MAX_FAILURES) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)) };
    }
    return { allowed: true };
  }

  recordLoginFailure(clientKey: string): void {
    const now = Date.now();
    // Periodically sweep expired buckets
    if (this.loginFailures.size > 256) {
      for (const [k, v] of this.loginFailures.entries()) {
        if (now >= v.resetAt) this.loginFailures.delete(k);
      }
    }
    const existing = this.loginFailures.get(clientKey);
    if (!existing || now >= existing.resetAt) {
      this.loginFailures.set(clientKey, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
      return;
    }
    existing.count += 1;
  }

  clearLoginFailures(clientKey: string): void {
    this.loginFailures.delete(clientKey);
  }

  private getStoredHash(): string {
    return getAppConfig<string>(this.appDb, PASSWORD_HASH_KEY, "");
  }

  needsSetup(): boolean {
    if (this.envPassword.length > 0) return false;
    return this.getStoredHash().length === 0;
  }

  async setupPassword(password: string): Promise<AuthSession> {
    if (!this.needsSetup()) {
      throw new Error("already_configured");
    }
    if (!password || password.length < 4) {
      throw new Error("password_too_short");
    }
    const hash = await hashPassword(password);
    setAppConfig(this.appDb, PASSWORD_HASH_KEY, hash);
    return this.createSession();
  }

  async login(password: string): Promise<AuthSession | null> {
    if (this.needsSetup()) {
      return null;
    }
    if (this.envPassword.length > 0) {
      const a = Buffer.from(password);
      const b = Buffer.from(this.envPassword);
      if (a.length === b.length && timingSafeEqual(a, b)) {
        return this.createSession();
      }
      // Also allow stored hash if user previously set one
      const stored = this.getStoredHash();
      if (stored && (await verifyPassword(password, stored))) {
        return this.createSession();
      }
      return null;
    }
    const stored = this.getStoredHash();
    if (!stored) return null;
    const ok = await verifyPassword(password, stored);
    if (!ok) return null;
    return this.createSession();
  }

  createSession(): AuthSession {
    this.pruneExpiredSessions();
    const id = randomBytes(32).toString("hex");
    const csrfToken = randomBytes(24).toString("hex");
    const session: AuthSession = {
      id,
      csrfToken,
      expiresAt: Date.now() + SESSION_TTL_MS,
    };
    this.sessions.set(id, session);
    return session;
  }

  issueAnonCsrf(): string {
    return randomBytes(24).toString("hex");
  }

  getSession(sessionId?: string | null): AuthSession | null {
    if (!sessionId) return null;
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    if (Date.now() > s.expiresAt) {
      this.sessions.delete(sessionId);
      return null;
    }
    return s;
  }

  deleteSession(sessionId?: string | null): void {
    if (sessionId) this.sessions.delete(sessionId);
  }

  verifyCsrf(cookieToken: string | undefined, headerToken: string | undefined): boolean {
    if (!cookieToken || !headerToken) return false;
    const a = Buffer.from(cookieToken);
    const b = Buffer.from(headerToken);
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }
}
