import type { FastifyInstance } from "fastify";
import {
  authenticateUser,
  bridgeSupabaseIdentity,
  EmailAlreadyRegisteredError,
  InvalidCredentialsError,
  registerUser,
  revokeSession,
  SupabaseTokenVerificationError,
  verifyPassword,
  verifySupabaseAccessToken,
} from "@orbintu/auth";
import { ExternalIdentityEmailConflictError } from "@orbintu/db";
import { deleteAccountWithImpactReport } from "@orbintu/orbi-core";
import { repos } from "../db.js";
import { clearSessionCookie, SESSION_COOKIE_NAME, setSessionCookie } from "../auth.js";

/**
 * PR55 — the real identity boundary. `POST /auth/register` and
 * `POST /auth/login` are the only two ways a real session is ever
 * created; both set the same real, httpOnly session cookie
 * (`setSessionCookie`) — a client never sees or handles the raw
 * session token directly. `GET /auth/me` and `POST /auth/logout`
 * require a real session (enforced by `registerAuthGate`, not by
 * anything in this file); `GET /auth/csrf-token` is the one public
 * route that hands out the real `_csrf` cookie + token every other
 * mutating request (including register/login themselves) must present.
 */
export async function authRoutes(app: FastifyInstance) {
  app.get("/auth/csrf-token", async (_request, reply) => {
    const csrfToken = reply.generateCsrf();
    return { csrfToken };
  });

  app.post<{ Body: { email: string; password: string } }>("/auth/register", async (request, reply) => {
    const { email, password } = request.body ?? {};
    if (typeof email !== "string" || email.trim().length === 0 || typeof password !== "string" || password.length < 8) {
      reply.code(400);
      return { error: "email and a password of at least 8 characters are required" };
    }

    try {
      const result = await registerUser(repos, email.trim(), password);
      setSessionCookie(reply, result.token);
      reply.code(201);
      return { userId: result.session.userId, workspaceId: result.workspaceId };
    } catch (error) {
      if (error instanceof EmailAlreadyRegisteredError) {
        reply.code(409);
        return { error: error.message };
      }
      throw error;
    }
  });

  app.post<{ Body: { email: string; password: string } }>("/auth/login", async (request, reply) => {
    const { email, password } = request.body ?? {};
    if (typeof email !== "string" || typeof password !== "string") {
      reply.code(400);
      return { error: "email and password are required" };
    }

    try {
      const result = await authenticateUser(repos, email.trim(), password);
      setSessionCookie(reply, result.token);
      return { userId: result.session.userId };
    } catch (error) {
      if (error instanceof InvalidCredentialsError) {
        reply.code(401);
        return { error: error.message };
      }
      throw error;
    }
  });

  /**
   * PLATFORM-02 — the real Supabase Auth bridge. Orbintu-App
   * authenticates against Supabase directly and never sees this
   * system's session token from that; it presents the resulting
   * Supabase access token here exactly once, this route verifies it
   * against `SUPABASE_JWT_SECRET` (fails closed — no secret configured
   * means this route is unusable, never an unverified bypass), then
   * establishes the same real httpOnly session cookie register/login
   * use. `apps/web` and its password login are untouched by this route
   * existing.
   */
  app.post<{ Body: { accessToken: string } }>("/auth/supabase-bridge", async (request, reply) => {
    const { accessToken } = request.body ?? {};
    if (typeof accessToken !== "string" || accessToken.length === 0) {
      reply.code(400);
      return { error: "accessToken is required" };
    }

    const jwtSecret = process.env.SUPABASE_JWT_SECRET || undefined;
    const supabaseUrl = process.env.SUPABASE_URL || undefined;
    if (!jwtSecret && !supabaseUrl) {
      reply.code(503);
      return { error: "Supabase identity bridge is not configured" };
    }

    try {
      const identity = await verifySupabaseAccessToken(accessToken, { jwtSecret, supabaseUrl });
      const result = await bridgeSupabaseIdentity(repos, identity);
      setSessionCookie(reply, result.token);
      reply.code(result.firstLogin ? 201 : 200);
      return { userId: result.session.userId, workspaceId: result.workspaceId };
    } catch (error) {
      if (error instanceof SupabaseTokenVerificationError) {
        reply.code(401);
        return { error: error.message };
      }
      if (error instanceof ExternalIdentityEmailConflictError) {
        reply.code(409);
        return { error: error.message };
      }
      throw error;
    }
  });

  app.post("/auth/logout", async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE_NAME];
    if (token) await revokeSession({ sessions: repos.sessions }, token);
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.post("/auth/logout-everywhere", async (request, reply) => {
    const revokedCount = await repos.sessions.revokeAllForUser(request.userId!);
    clearSessionCookie(reply);
    return { revokedCount };
  });

  app.get("/auth/me", async (request) => {
    const user = await repos.users.getById(request.userId!);
    return { userId: request.userId, workspaceId: request.workspaceId, email: user?.email };
  });

  /**
   * PR58 release-gate remediation: the real "right to erasure" gap the
   * revalidated readiness review named. Irreversible, so requires the
   * caller's current real password as confirmation — a stolen/replayed
   * session cookie plus a forged CSRF token is not enough on its own
   * to erase an account; the password must also be presented again.
   * Drives `@orbintu/orbi-core`'s `deleteAccountWithImpactReport`
   * (genuinely removes every real workspace-scoped row, not merely the
   * account record) and clears the now-meaningless session cookie.
   */
  app.delete<{ Body: { password: string } }>("/account", async (request, reply) => {
    const { password } = request.body ?? {};
    if (typeof password !== "string" || password.length === 0) {
      reply.code(400);
      return { error: "password is required to confirm account deletion" };
    }

    const user = await repos.users.getById(request.userId!);
    if (!user || !user.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
      reply.code(401);
      return { error: "password is incorrect" };
    }

    const impact = await deleteAccountWithImpactReport(repos, request.userId!);
    clearSessionCookie(reply);
    return { impact };
  });
}
