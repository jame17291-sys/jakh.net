import { enforceRateLimit, reserveFailureSlot } from "./db.js";
import { ApiError } from "./http.js";
import { clientIp, constantTimeEqual, randomToken, sha256 } from "./security.js";
import type { Env, SessionUser } from "./types.js";

/**
 * Scoped agent keys.
 *
 * An agent key lets an AI agent use a narrow part of the admin API without a
 * browser session. Each key belongs to one ADMIN account, carries an explicit
 * list of scopes and expires. A handler that does not name a scope never
 * accepts a key, so new admin endpoints stay closed to agents by default.
 *
 * Owner-only steps (role changes, authenticator unlocks, signing everyone out,
 * the activity log, Autopilot, publishing, bans longer than 7 days and key
 * management itself) have no scope and can never be reached with a key.
 */
export const AGENT_SCOPES = Object.freeze([
  "overview:read",
  "users:read",
  "users:ban",
  "feedback:read",
  "feedback:write",
  "content:read",
  "content:write",
] as const);

export type AgentScope = (typeof AGENT_SCOPES)[number];

export const AGENT_KEY_PREFIX = "ra_agent_";
export const AGENT_BAN_MAX_DAYS = 7;
export const AGENT_KEY_MAX_DAYS = 90;
export const AGENT_KEY_DEFAULT_DAYS = 30;
export const AGENT_KEYS_MIN_SCHEMA = 11;

const KEY_PATTERN = /^ra_agent_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/u;
const KEY_FAILURE_LIMIT = 20;
const KEY_FAILURE_WINDOW_SECONDS = 60 * 60;
const KEY_USE_LIMIT = 600;
const LAST_USED_REFRESH_MS = 5 * 60 * 1_000;

interface AgentKeyRow {
  id: string;
  secretHash: string;
  scopes: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  userId: string;
  username: string;
  email: string | null;
  avatar: string;
  role: string;
  isBanned: number;
}

export function isAgentScope(value: unknown): value is AgentScope {
  return typeof value === "string" && (AGENT_SCOPES as readonly string[]).includes(value);
}

export function parseStoredScopes(value: string): AgentScope[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(isAgentScope) : [];
  } catch {
    return [];
  }
}

/** True when the request presents an agent key, valid or not. */
export function presentsAgentKey(request: Request): boolean {
  const header = request.headers.get("authorization") || "";
  return header.startsWith(`Bearer ${AGENT_KEY_PREFIX}`);
}

async function secretHash(env: Env, id: string, secret: string): Promise<string> {
  return sha256(`${env.PASSWORD_PEPPER}:agent-key:${id}:${secret}`);
}

export async function schemaNumber(env: Env): Promise<number> {
  try {
    const row = await env.DB.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'")
      .first<{ value: string }>();
    const value = Number(row?.value);
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

export async function agentKeysAvailable(env: Env): Promise<boolean> {
  return (await schemaNumber(env)) >= AGENT_KEYS_MIN_SCHEMA;
}

/** A new key. The full key is returned once; only its hash is stored. */
export async function mintAgentKey(env: Env): Promise<{ id: string; key: string; secretHash: string }> {
  const id = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
  const secret = randomToken(32);
  return { id, key: `${AGENT_KEY_PREFIX}${id}_${secret}`, secretHash: await secretHash(env, id, secret) };
}

function denied(): ApiError {
  return new ApiError(401, "Agent key is not valid", undefined, "AGENT_KEY_INVALID");
}

/**
 * The admin account behind an agent key, or null when the request carries no
 * agent key. A key that is malformed, unknown, expired, revoked, sent from a
 * browser, or whose account is no longer an active ADMIN is refused.
 */
export async function agentKeyUser(request: Request, env: Env): Promise<SessionUser | null> {
  if (!presentsAgentKey(request)) return null;
  // Keys are for servers and scheduled agents. A browser always sends an
  // Origin header on cross-site and mutating requests, so refusing it keeps a
  // web page from replaying a key it somehow obtained.
  if (request.headers.has("origin")) {
    throw new ApiError(403, "Agent keys cannot be used from a browser", undefined, "AGENT_KEY_ORIGIN");
  }
  if (!(await agentKeysAvailable(env))) throw denied();

  const failureKey = await sha256(`${env.IP_HASH_SALT}:agent-key-failure:${clientIp(request)}`);
  const releaseFailureSlot = await reserveFailureSlot(env, failureKey, KEY_FAILURE_LIMIT, KEY_FAILURE_WINDOW_SECONDS);

  const presented = (request.headers.get("authorization") || "").slice("Bearer ".length).trim();
  const match = KEY_PATTERN.exec(presented);
  if (!match) throw denied();
  const [, id = "", secret = ""] = match;
  const row = await env.DB.prepare(
    `SELECT k.id, k.secret_hash AS secretHash, k.scopes, k.expires_at AS expiresAt,
            k.last_used_at AS lastUsedAt, k.revoked_at AS revokedAt,
            u.id AS userId, u.username, u.email, u.avatar, u.role, u.is_banned AS isBanned
       FROM admin_agent_keys k
       JOIN users u ON u.id = k.user_id
      WHERE k.id = ?`,
  ).bind(id).first<AgentKeyRow>();
  const expected = row?.secretHash || "x".repeat(43);
  const matches = constantTimeEqual(await secretHash(env, id, secret), expected);
  if (!row || !matches) throw denied();
  const now = Date.now();
  const expiresMs = Date.parse(row.expiresAt);
  if (
    row.revokedAt !== null
    || !Number.isFinite(expiresMs)
    || expiresMs <= now
    || row.role !== "ADMIN"
    || row.isBanned
  ) {
    throw denied();
  }
  await releaseFailureSlot();

  const useKey = await sha256(`${env.IP_HASH_SALT}:agent-key-use:${row.id}`);
  await enforceRateLimit(env, useKey, KEY_USE_LIMIT, 60 * 60);

  const lastUsedMs = row.lastUsedAt === null ? 0 : Date.parse(row.lastUsedAt);
  if (!Number.isFinite(lastUsedMs) || now - lastUsedMs >= LAST_USED_REFRESH_MS) {
    await env.DB.prepare("UPDATE admin_agent_keys SET last_used_at = ? WHERE id = ?")
      .bind(new Date(now).toISOString(), row.id).run();
  }

  return {
    id: row.userId,
    username: row.username,
    email: row.email,
    avatar: row.avatar,
    role: row.role,
    // Never matches a browser session, so step-up confirmation is never met.
    tokenHash: `agent:${row.id}`,
    sessionCreatedAt: new Date(now).toISOString(),
    adminLastActiveAt: null,
    agentKeyId: row.id,
    agentScopes: parseStoredScopes(row.scopes),
  };
}

/** Revokes every active key of one account (used when its role or access changes). */
export function revokeAccountKeysStatement(env: Env, userId: string, now: string): D1PreparedStatement {
  return env.DB.prepare(
    "UPDATE admin_agent_keys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
  ).bind(now, userId);
}

/**
 * Lifts suspensions whose end date has passed. Runs hourly; sign-in also
 * lifts an expired suspension straight away.
 */
export async function liftExpiredBans(env: Env): Promise<void> {
  if (!(await agentKeysAvailable(env))) return;
  const now = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE users SET is_banned = 0, banned_until = NULL, updated_at = ?
      WHERE is_banned = 1 AND banned_until IS NOT NULL AND banned_until <= ?`,
  ).bind(now, now).run();
}

/** Lifts one account's suspension if its end date has passed. Returns true when lifted. */
export async function liftExpiredBanFor(env: Env, userId: string): Promise<boolean> {
  if (!(await agentKeysAvailable(env))) return false;
  const now = new Date().toISOString();
  const result = await env.DB.prepare(
    `UPDATE users SET is_banned = 0, banned_until = NULL, updated_at = ?
      WHERE id = ? AND is_banned = 1 AND banned_until IS NOT NULL AND banned_until <= ?`,
  ).bind(now, userId, now).run();
  return Number(result.meta?.changes || 0) > 0;
}
