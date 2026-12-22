import { Hono, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AuthService } from "./service.ts";
import { apiError } from "../../infra/http.ts";

export const SESSION_COOKIE = "platform_session";
export const CSRF_COOKIE = "platform_csrf";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function setAuthCookies(
  c: Parameters<MiddlewareHandler>[0],
  sessionId: string,
  csrfToken: string,
  expiresAt: number,
) {
  const maxAge = Math.max(60, Math.floor((expiresAt - Date.now()) / 1000));
  setCookie(c, SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    maxAge,
  });
  setCookie(c, CSRF_COOKIE, csrfToken, {
    httpOnly: false,
    sameSite: "Lax",
    path: "/",
    maxAge,
  });
}

export function createAuthRoutes(auth: AuthService): Hono {
  const app = new Hono();

  app.get("/session", (c) => {
    const sid = getCookie(c, SESSION_COOKIE);
    const session = auth.getSession(sid);
    if (session) {
      setCookie(c, CSRF_COOKIE, session.csrfToken, {
        httpOnly: false,
        sameSite: "Lax",
        path: "/",
      });
      return c.json({
        authenticated: true,
        expiresAt: new Date(session.expiresAt).toISOString(),
        csrfToken: session.csrfToken,
        needsSetup: false,
      });
    }

    let csrf = getCookie(c, CSRF_COOKIE);
    if (!csrf) {
      csrf = auth.issueAnonCsrf();
      setCookie(c, CSRF_COOKIE, csrf, {
        httpOnly: false,
        sameSite: "Lax",
        path: "/",
      });
    }
    return c.json({
      authenticated: false,
      csrfToken: csrf,
      needsSetup: auth.needsSetup(),
    });
  });

  app.post("/setup", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    const password = typeof body?.password === "string" ? body.password : "";
    try {
      const session = await auth.setupPassword(password);
      setAuthCookies(c, session.id, session.csrfToken, session.expiresAt);
      return c.json({
        authenticated: true,
        expiresAt: new Date(session.expiresAt).toISOString(),
        csrfToken: session.csrfToken,
        needsSetup: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "setup_failed";
      if (msg === "already_configured") {
        return apiError(c, 409, "already_configured", "管理员密码已设置");
      }
      return apiError(c, 400, "invalid_password", "密码长度不能少于 4 位");
    }
  });

  app.post("/login", async (c) => {
    const body = await c.req.json<any>().catch(() => null);
    const password = typeof body?.password === "string" ? body.password : "";
    if (!password) {
      return apiError(c, 400, "invalid_credentials", "请输入密码");
    }
    const session = await auth.login(password);
    if (!session) {
      return apiError(c, 401, "invalid_credentials", "密码错误");
    }
    setAuthCookies(c, session.id, session.csrfToken, session.expiresAt);
    return c.json({
      authenticated: true,
      expiresAt: new Date(session.expiresAt).toISOString(),
      csrfToken: session.csrfToken,
      needsSetup: false,
    });
  });

  app.post("/logout", (c) => {
    const sid = getCookie(c, SESSION_COOKIE);
    auth.deleteSession(sid);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    const csrf = auth.issueAnonCsrf();
    setCookie(c, CSRF_COOKIE, csrf, {
      httpOnly: false,
      sameSite: "Lax",
      path: "/",
    });
    return c.json({
      authenticated: false,
      csrfToken: csrf,
      needsSetup: auth.needsSetup(),
    });
  });

  return app;
}

export function createAuthMiddleware(auth: AuthService): MiddlewareHandler {
  return async (c, next) => {
    const path = c.req.path;
    // Public endpoints
    if (
      path === "/api/health" ||
      path === "/api/auth/session" ||
      path === "/api/auth/login" ||
      path === "/api/auth/setup" ||
      path === "/api/auth/logout" ||
      path.includes("/files/preview/")
    ) {
      return next();
    }

    // Check Bearer token (used by automated tests / desktop sidecar)
    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      const session = auth.getSession(token);
      if (session) {
        return next();
      }
    }

    // Check session cookie
    const sid = getCookie(c, SESSION_COOKIE);
    const session = auth.getSession(sid);
    if (!session) {
      return apiError(c, 401, "unauthorized", "请先登录");
    }

    // Double-submit CSRF check on mutating requests
    if (MUTATING.has(c.req.method.toUpperCase())) {
      const cookieCsrf = getCookie(c, CSRF_COOKIE);
      const headerCsrf = c.req.header("X-CSRF-Token");
      if (!auth.verifyCsrf(cookieCsrf, headerCsrf)) {
        return apiError(c, 403, "csrf_mismatch", "CSRF 校验失败，请刷新页面后重试");
      }
    }

    return next();
  };
}
