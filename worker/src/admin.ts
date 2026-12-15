import { enforceRateLimit, requireUser, reservePasswordRecheckSlot, touchPrivilegedSession } from "./db.js";
import { validateCard } from "./catalog.js";
import { ApiError, json, parseJson } from "./http.js";
import { verifyPasswordInHasher } from "./password-hasher.js";
import { authenticatorLockouts, clearAuthenticatorLockout, requireAdminMfa } from "./admin-mfa.js";
import { clientIp, sha256, validatePassword } from "./security.js";
import {
  AGENT_BAN_MAX_DAYS,
  AGENT_KEY_DEFAULT_DAYS,
  AGENT_KEY_MAX_DAYS,
  AGENT_SCOPES,
  agentKeyUser,
  agentKeysAvailable,
  isAgentScope,
  mintAgentKey,
  parseStoredScopes,
  revokeAccountKeysStatement,
  type AgentScope,
} from "./agent-keys.js";
import type {
  Env,
  SessionUser,
} from "./types.js";

type AssignableRole = "ADMIN" | "USER";
type AdminUserRole = AssignableRole | "OWNER";
type SuggestionStatus = "new" | "reviewed" | "implemented" | "rejected";
type ContentWorkflowStatus = "DRAFT" | "IN_REVIEW" | "PUBLISHED";

interface ContentSource {
  title: string;
  publisher: string;
  url: string;
}

interface ContentSnapshot {
  question: { en: string; ar: string };
  answer: { en: string; ar: string };
  explanation: { en: string; ar: string };
  sources: ContentSource[];
}

interface ContentEditRow {
  questionId: string;
  categorySlug: string;
  draftJson: string;
  workflowStatus: ContentWorkflowStatus;
  version: number;
  publishedVersion: number | null;
  publishedSnapshotJson: string | null;
  editorUserId: string | null;
  editorUsername: string | null;
  reviewerUsername: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

interface ContentRevisionRow {
  id: string;
  questionId: string;
  categorySlug: string;
  version: number;
  action: string;
  snapshotJson: string;
  actorUsername: string | null;
  createdAt: string;
}

interface AdminUserRow {
  id: string;
  username: string;
  email: string | null;
  role: AdminUserRole;
  isBanned: number;
  bannedUntil: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

interface RecentUserRow {
  username: string;
  email: string | null;
  role: AdminUserRole;
  createdAt: string;
}

interface SuggestionRow {
  id: string;
  text: string;
  email: string | null;
  status: SuggestionStatus;
  createdAt: string;
}

interface SuggestionNoteRow {
  suggestionId: string;
  reason: string;
  authorUsername: string | null;
  createdAt: string;
}

type RecentContentEditRow = Pick<ContentEditRow,
  "questionId" | "categorySlug" | "workflowStatus" | "version" | "publishedVersion" | "editorUsername" | "updatedAt"
>;

interface StepUpRow {
  verifiedAt: string;
}

interface PasswordRow {
  password_hash: string;
  password_salt: string;
  password_iterations: number;
}

const STEP_UP_MAX_AGE_MS = 10 * 60 * 1_000;
const AUDIT_REASON_MAX_LENGTH = 280;
const ASSIGNABLE_ROLES = new Set<AssignableRole>(["USER", "ADMIN"]);
const SUGGESTION_STATUSES = new Set<SuggestionStatus>(["new", "reviewed", "implemented", "rejected"]);
const CONTENT_WORKFLOW_STATUSES = new Set<ContentWorkflowStatus>(["DRAFT", "IN_REVIEW", "PUBLISHED"]);
const CONTENT_ID_PATTERN = /^[A-Za-z0-9_-]{2,96}$/u;
const CONTENT_CATEGORY_PATTERN = /^[a-z0-9-]{2,64}$/u;
const CONTENT_TEXT_MAX_LENGTH = 4_000;
const CONTENT_SOURCE_LIMIT = 8;
function timestamp(): string {
  return new Date().toISOString();
}

function auditStatement(
  env: Env,
  actor: SessionUser,
  action: string,
  targetType: string,
  targetId: string,
  detail: unknown,
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO admin_audit_log (id, actor_user_id, action, target_type, target_id, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    actor.id,
    action,
    targetType,
    targetId,
    detail === "" ? "" : JSON.stringify(withAgentKey(actor, detail)),
    timestamp(),
  );
}

// Actions taken with an agent key are recorded under the agent's account and
// also name the key, so the owner can see which key did what.
function withAgentKey(actor: SessionUser, detail: unknown): unknown {
  if (!actor.agentKeyId) return detail;
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    return { ...(detail as Record<string, unknown>), agentKeyId: actor.agentKeyId };
  }
  return { value: detail, agentKeyId: actor.agentKeyId };
}

/**
 * An administrator for this request. With a scope, a scoped agent key that
 * holds that scope is also accepted; without one, agent keys are refused.
 */
export async function requireAdmin(request: Request, env: Env, scope?: AgentScope): Promise<SessionUser> {
  const agent = await agentKeyUser(request, env);
  if (agent) {
    if (!scope || !agent.agentScopes?.includes(scope)) {
      throw new ApiError(403, "This agent key does not allow this action", undefined, "AGENT_SCOPE_DENIED");
    }
    return agent;
  }
  const user = await requireUser(request, env);
  if (user.role !== "ADMIN" && user.role !== "OWNER") {
    throw new ApiError(403, "Administrator access is required", undefined, "ADMIN_REQUIRED");
  }
  await touchPrivilegedSession(env, user);
  await requireAdminMfa(env, user);
  return user;
}

async function requireOwner(request: Request, env: Env): Promise<SessionUser> {
  const user = await requireAdmin(request, env);
  if (user.role !== "OWNER") {
    throw new ApiError(403, "Owner access is required", undefined, "OWNER_REQUIRED");
  }
  return user;
}

async function rateLimitAdmin(request: Request, env: Env, user: SessionUser, action: string): Promise<void> {
  const key = await sha256(`${env.IP_HASH_SALT}:admin:${action}:${user.id}:${clientIp(request)}`);
  await enforceRateLimit(env, key, 60, 60 * 60);
}

function boundedLimit(request: Request, defaultLimit = 50): number {
  const raw = new URL(request.url).searchParams.get("limit");
  if (raw === null) return defaultLimit;
  if (!/^\d{1,3}$/u.test(raw)) {
    throw new ApiError(400, "Invalid limit", undefined, "ADMIN_LIMIT_INVALID");
  }
  return Math.min(Math.max(Number(raw), 1), 100);
}

function boundedOffset(request: Request): number {
  const raw = new URL(request.url).searchParams.get("offset");
  if (raw === null) return 0;
  if (!/^\d{1,5}$/u.test(raw)) {
    throw new ApiError(400, "Invalid offset", undefined, "ADMIN_OFFSET_INVALID");
  }
  return Math.min(Number(raw), 10_000);
}

function redactEmail<T extends { email: string | null }>(row: T, canViewEmail: boolean): T {
  return canViewEmail ? row : { ...row, email: null };
}

function optionalAuditReason(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new ApiError(
      400,
      `Reason must be a 1–${AUDIT_REASON_MAX_LENGTH} character human-readable message`,
      undefined,
      "AUDIT_REASON_INVALID",
    );
  }
  const reason = value.trim();
  if (
    !reason
    || reason.length > AUDIT_REASON_MAX_LENGTH
    || /[\u0000-\u001F\u007F-\u009F]/u.test(reason)
  ) {
    throw new ApiError(
      400,
      `Reason must be a 1–${AUDIT_REASON_MAX_LENGTH} character human-readable message`,
      undefined,
      "AUDIT_REASON_INVALID",
    );
  }
  return reason;
}

function detailWithReason<T extends Record<string, unknown>>(detail: T, reason: string | undefined): T & { reason?: string } {
  return reason === undefined ? detail : { ...detail, reason };
}

async function suggestionResponses(env: Env, rows: SuggestionRow[], canViewEmail: boolean) {
  if (!rows.length) return [];
  // Reuse the durable audit reason, exposing only the latest suggestion note.
  // The JSON guard also supports older audit entries with an empty detail value.
  const notes = await env.DB.prepare(
    `WITH candidate_notes AS (
       SELECT rowid AS auditSequence, target_id AS suggestionId, actor_user_id, created_at AS createdAt,
              CASE WHEN json_valid(detail) THEN json_extract(detail, '$.reason') END AS reason
         FROM admin_audit_log
        WHERE target_type = 'suggestion'
          AND action IN ('suggestion.status_changed', 'suggestion.note_added')
          AND target_id IN (${rows.map(() => "?").join(", ")})
     ), ranked_notes AS (
       SELECT *, ROW_NUMBER() OVER (PARTITION BY suggestionId ORDER BY createdAt DESC, auditSequence DESC) AS noteRank
         FROM candidate_notes
        WHERE typeof(reason) = 'text'
          AND length(trim(reason)) BETWEEN 1 AND ${AUDIT_REASON_MAX_LENGTH}
          AND instr(reason, char(0)) = 0
          AND reason NOT GLOB '*[' || char(1) || '-' || char(31) || char(127) || '-' || char(159) || ']*'
     )
     SELECT n.suggestionId, n.reason, author.username AS authorUsername, n.createdAt
       FROM ranked_notes n
       LEFT JOIN users author ON author.id = n.actor_user_id
      WHERE n.noteRank = 1`,
  ).bind(...rows.map((row) => row.id)).all<SuggestionNoteRow>();
  const bySuggestion = new Map<string, { text: string; authorUsername: string | null; createdAt: string }>();
  for (const note of notes.results) {
    try {
      const text = optionalAuditReason(note.reason);
      if (text) bySuggestion.set(note.suggestionId, { text, authorUsername: note.authorUsername, createdAt: note.createdAt });
    } catch {
      // A malformed legacy reason is not a resolution note.
    }
  }
  return rows.map((row) => ({ ...redactEmail(row, canViewEmail), resolutionNote: bySuggestion.get(row.id) || null }));
}

function contentText(value: unknown, label: string, { required = true } = {}): string {
  if (typeof value !== "string") {
    throw new ApiError(400, `${label} must be text`, undefined, "CONTENT_TEXT_INVALID");
  }
  const normalized = value.trim().replace(/\r\n?/gu, "\n");
  if ((required && !normalized) || normalized.length > CONTENT_TEXT_MAX_LENGTH) {
    throw new ApiError(
      400,
      `${label} must be ${required ? "1" : "0"}–${CONTENT_TEXT_MAX_LENGTH} characters`,
      undefined,
      "CONTENT_TEXT_INVALID",
    );
  }
  return normalized;
}

function contentLanguagePair(value: unknown, label: string, { required = true } = {}): { en: string; ar: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, `${label} must include English and Arabic text`, undefined, "CONTENT_LANGUAGE_PAIR_INVALID");
  }
  const pair = value as Record<string, unknown>;
  return {
    en: contentText(pair.en, `${label}.en`, { required }),
    ar: contentText(pair.ar, `${label}.ar`, { required }),
  };
}

function contentSources(value: unknown): ContentSource[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > CONTENT_SOURCE_LIMIT) {
    throw new ApiError(400, `Sources must contain at most ${CONTENT_SOURCE_LIMIT} entries`, undefined, "CONTENT_SOURCES_INVALID");
  }
  const seenUrls = new Set<string>();
  return value.map((candidate, index) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new ApiError(400, `Source ${index + 1} is invalid`, undefined, "CONTENT_SOURCE_INVALID");
    }
    const source = candidate as Record<string, unknown>;
    const title = contentText(source.title, `sources[${index}].title`);
    const publisher = contentText(source.publisher, `sources[${index}].publisher`);
    let url: URL;
    try {
      url = new URL(String(source.url || ""));
    } catch {
      throw new ApiError(400, `Source ${index + 1} URL is invalid`, undefined, "CONTENT_SOURCE_URL_INVALID");
    }
    if (url.protocol !== "https:" || seenUrls.has(url.href)) {
      throw new ApiError(400, `Source ${index + 1} must use a unique HTTPS URL`, undefined, "CONTENT_SOURCE_URL_INVALID");
    }
    seenUrls.add(url.href);
    return { title, publisher, url: url.href };
  });
}

function contentSnapshot(value: unknown): ContentSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "Content payload is invalid", undefined, "CONTENT_PAYLOAD_INVALID");
  }
  const body = value as Record<string, unknown>;
  return {
    question: contentLanguagePair(body.question, "question"),
    answer: contentLanguagePair(body.answer, "answer"),
    explanation: body.explanation === undefined
      ? { en: "", ar: "" }
      : contentLanguagePair(body.explanation, "explanation", { required: false }),
    sources: contentSources(body.sources),
  };
}

function parseStoredSnapshot(value: string | null): ContentSnapshot | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as ContentSnapshot;
  } catch {
    return null;
  }
}

function contentEditResponse(row: ContentEditRow) {
  return {
    questionId: row.questionId,
    categorySlug: row.categorySlug,
    draft: parseStoredSnapshot(row.draftJson),
    workflowStatus: row.workflowStatus,
    version: row.version,
    publishedVersion: row.publishedVersion,
    hasPublishedVersion: Boolean(row.publishedSnapshotJson),
    editorUserId: row.editorUserId,
    editorUsername: row.editorUsername,
    reviewerUsername: row.reviewerUsername,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    publishedAt: row.publishedAt,
  };
}

async function requireContentStudioSchema(env: Env): Promise<void> {
  const schema = await env.DB.prepare(
    "SELECT value FROM schema_meta WHERE key = 'schema_version'",
  ).first<{ value: string }>();
  if (Number(schema?.value || 0) < 9) {
    throw new ApiError(
      503,
      "Content Studio is temporarily unavailable during a database upgrade",
      { "retry-after": "300" },
      "CONTENT_STUDIO_UNAVAILABLE",
    );
  }
}

async function optionalReasonFromRequest(request: Request): Promise<string | undefined> {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("application/json") || request.body === null) return undefined;
  if (request.headers.get("content-length") === "0") return undefined;
  const body = await parseJson<{ reason?: unknown }>(request, 1_024);
  return optionalAuditReason(body.reason);
}

async function requiredAuditReasonFromRequest(
  request: Request,
  message: string,
  code: string,
): Promise<string> {
  const reason = await optionalReasonFromRequest(request);
  if (reason) return reason;
  throw new ApiError(400, message, undefined, code);
}

async function currentStepUp(env: Env, user: SessionUser): Promise<{ verifiedAt: string | null; expiresAt: string | null }> {
  const row = await env.DB.prepare(
    "SELECT verified_at AS verifiedAt FROM admin_step_ups WHERE token_hash = ? AND user_id = ?",
  ).bind(user.tokenHash, user.id).first<StepUpRow>();
  const verifiedMs = Date.parse(row?.verifiedAt || "");
  if (!Number.isFinite(verifiedMs) || verifiedMs + STEP_UP_MAX_AGE_MS <= Date.now()) {
    return { verifiedAt: null, expiresAt: null };
  }
  return {
    verifiedAt: row?.verifiedAt || null,
    expiresAt: new Date(verifiedMs + STEP_UP_MAX_AGE_MS).toISOString(),
  };
}

async function requireRecentStepUp(env: Env, user: SessionUser): Promise<void> {
  const stepUp = await currentStepUp(env, user);
  if (!stepUp.verifiedAt) {
    throw new ApiError(
      401,
      "Recent password confirmation is required",
      undefined,
      "STEP_UP_REQUIRED",
    );
  }
}

function optionalRole(request: Request): AdminUserRole | null {
  const role = new URL(request.url).searchParams.get("role");
  if (role === null || role === "") return null;
  if (role !== "USER" && role !== "ADMIN" && role !== "OWNER") {
    throw new ApiError(400, "Invalid role filter", undefined, "ADMIN_ROLE_FILTER_INVALID");
  }
  return role;
}

function optionalBanState(request: Request): number | null {
  const status = new URL(request.url).searchParams.get("status");
  if (status === null || status === "") return null;
  if (status === "active") return 0;
  if (status === "suspended") return 1;
  throw new ApiError(400, "Invalid status filter", undefined, "ADMIN_STATUS_FILTER_INVALID");
}

function optionalSuggestionStatus(request: Request): SuggestionStatus | null {
  const status = new URL(request.url).searchParams.get("status");
  if (status === null || status === "") return null;
  if (!SUGGESTION_STATUSES.has(status as SuggestionStatus)) {
    throw new ApiError(400, "Invalid suggestion status", undefined, "SUGGESTION_STATUS_INVALID");
  }
  return status as SuggestionStatus;
}

const DAY_MS = 24 * 60 * 60 * 1000;

interface WeeklyCountRow {
  current: number;
  previous: number;
}

export async function adminOverview(request: Request, env: Env): Promise<Response> {
  const admin = await requireAdmin(request, env, "overview:read");
  const schema = await env.DB.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'")
    .first<{ value: string }>();
  const editorialAvailable = Number(schema?.value || 0) >= 9;
  // Week-over-week trend windows: the last seven days and the seven days before them.
  const now = Date.now();
  const weekStart = new Date(now - 7 * DAY_MS).toISOString();
  const previousWeekStart = new Date(now - 14 * DAY_MS).toISOString();
  const [users, admins, solves, pendingSuggestions, activeSessions, suspendedUsers, recentUsers, suggestions, editorial, recentEdits, weeklyUsers, weeklySolves] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS count FROM users").first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE role IN ('ADMIN', 'OWNER')").first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM progress WHERE status NOT LIKE 'wrong-%'").first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM suggestions WHERE status = 'new'").first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM sessions WHERE expires_at > ?").bind(timestamp()).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE is_banned = 1").first<{ count: number }>(),
    env.DB.prepare("SELECT username, email, role, created_at AS createdAt FROM users ORDER BY created_at DESC LIMIT 8").all<RecentUserRow>(),
    env.DB.prepare("SELECT id, text, email, status, created_at AS createdAt FROM suggestions ORDER BY created_at DESC LIMIT 8").all<SuggestionRow>(),
    editorialAvailable ? env.DB.prepare(
      `SELECT COUNT(CASE WHEN workflow_status = 'DRAFT' THEN 1 END) AS drafts,
              COUNT(CASE WHEN workflow_status = 'IN_REVIEW' THEN 1 END) AS inReview,
              COUNT(published_snapshot_json) AS publishedOverrides
         FROM content_question_edits`,
    ).first<{ drafts: number; inReview: number; publishedOverrides: number }>() : null,
    editorialAvailable ? env.DB.prepare(
      `SELECT e.question_id AS questionId, e.category_slug AS categorySlug,
              e.workflow_status AS workflowStatus, e.version, e.published_version AS publishedVersion,
              editor.username AS editorUsername, e.updated_at AS updatedAt
         FROM content_question_edits e
         LEFT JOIN users editor ON editor.id = e.editor_user_id
        ORDER BY e.updated_at DESC, e.question_id ASC LIMIT 8`,
    ).all<RecentContentEditRow>() : { results: [] },
    env.DB.prepare(
      `SELECT COUNT(CASE WHEN created_at >= ? THEN 1 END) AS current,
              COUNT(CASE WHEN created_at >= ? AND created_at < ? THEN 1 END) AS previous
         FROM users WHERE created_at >= ?`,
    ).bind(weekStart, previousWeekStart, weekStart, previousWeekStart).first<WeeklyCountRow>(),
    env.DB.prepare(
      `SELECT COUNT(CASE WHEN first_correct_at >= ? THEN 1 END) AS current,
              COUNT(CASE WHEN first_correct_at >= ? AND first_correct_at < ? THEN 1 END) AS previous
         FROM progress WHERE first_correct_at >= ?`,
    ).bind(weekStart, previousWeekStart, weekStart, previousWeekStart).first<WeeklyCountRow>(),
  ]);
  const canViewEmail = admin.role === "OWNER";
  return json({
    metrics: {
      users: users?.count || 0,
      administrators: admins?.count || 0,
      solved: solves?.count || 0,
      pendingSuggestions: pendingSuggestions?.count || 0,
      activeSessions: activeSessions?.count || 0,
      suspendedUsers: suspendedUsers?.count || 0,
    },
    trends: {
      newMembers: { current: weeklyUsers?.current || 0, previous: weeklyUsers?.previous || 0 },
      correctSolves: { current: weeklySolves?.current || 0, previous: weeklySolves?.previous || 0 },
    },
    editorialAvailable,
    editorial: editorialAvailable ? editorial || { drafts: 0, inReview: 0, publishedOverrides: 0 } : null,
    recentEdits: recentEdits.results,
    recentUsers: recentUsers.results.map((row) => redactEmail(row, canViewEmail)),
    recentSuggestions: suggestions.results.map((row) => redactEmail(row, canViewEmail)),
    permissions: { canViewEmail },
  });
}

export async function adminUsers(request: Request, env: Env): Promise<Response> {
  const admin = await requireAdmin(request, env, "users:read");
  const url = new URL(request.url);
  const search = (url.searchParams.get("search") || "").trim().slice(0, 64);
  const query = search ? `%${search.replaceAll("%", "\\%").replaceAll("_", "\\_")}%` : "%";
  const role = optionalRole(request);
  const banState = optionalBanState(request);
  const limit = boundedLimit(request, 40);
  const offset = boundedOffset(request);
  const canViewEmail = admin.role === "OWNER";
  const filters = [
    canViewEmail
      ? "(username LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')"
      : "username LIKE ? ESCAPE '\\'",
  ];
  const values: (string | number)[] = canViewEmail ? [query, query] : [query];
  if (role) {
    filters.push("role = ?");
    values.push(role);
  }
  if (banState !== null) {
    filters.push("is_banned = ?");
    values.push(banState);
  }
  const bannedUntilColumn = (await agentKeysAvailable(env)) ? "banned_until" : "NULL";
  const rows = await env.DB.prepare(
    `SELECT id, username, email, role, is_banned AS isBanned, ${bannedUntilColumn} AS bannedUntil,
            created_at AS createdAt, last_login_at AS lastLoginAt
       FROM users WHERE ${filters.join(" AND ")}
      ORDER BY created_at DESC LIMIT ? OFFSET ?`,
  ).bind(...values, limit + 1, offset).all<AdminUserRow>();
  const hasMore = rows.results.length > limit;
  const users = rows.results.slice(0, limit);
  // Only the owner can clear an authenticator lockout, so only the owner sees
  // which privileged accounts are locked out.
  const lockouts = admin.role === "OWNER"
    ? await authenticatorLockouts(env, users.filter((row) => row.role !== "USER").map((row) => row.id))
    : null;
  return json({
    users: users.map((row) => ({
      ...redactEmail(row, canViewEmail),
      ...(lockouts ? { authenticatorLocked: (lockouts.get(row.id)?.length || 0) > 0 } : {}),
    })),
    nextOffset: hasMore ? offset + limit : null,
    permissions: { canViewEmail },
  });
}

export async function updateUserRole(request: Request, env: Env, targetId: string): Promise<Response> {
  const owner = await requireOwner(request, env);
  await rateLimitAdmin(request, env, owner, "role");
  await requireRecentStepUp(env, owner);
  const body = await parseJson<{ role?: unknown; reason?: unknown }>(request, 1_024);
  if (!ASSIGNABLE_ROLES.has(body.role as AssignableRole)) {
    throw new ApiError(400, "Invalid role", undefined, "ROLE_INVALID");
  }
  const reason = optionalAuditReason(body.reason);
  const target = await env.DB.prepare("SELECT id, role, is_banned AS isBanned FROM users WHERE id = ?")
    .bind(targetId).first<Pick<AdminUserRow, "id" | "role" | "isBanned">>();
  if (!target) throw new ApiError(404, "User not found", undefined, "USER_NOT_FOUND");
  if (target.role === "OWNER") throw new ApiError(403, "Owner role cannot be changed", undefined, "OWNER_PROTECTED");
  const role = body.role as AssignableRole;
  if (target.role === role) return json({ success: true, changed: false });
  const now = timestamp();
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?").bind(role, now, targetId),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId),
    ...((await agentKeysAvailable(env)) ? [revokeAccountKeysStatement(env, targetId, now)] : []),
    auditStatement(env, owner, "user.role_changed", "user", targetId, detailWithReason({
      from: target.role,
      to: role,
    }, reason)),
  ]);
  return json({ success: true, changed: true, sessionsRevoked: true });
}

const OWNER_BAN_MAX_DAYS = 365;

// How long a new suspension lasts, in days; null means no end date. Anyone
// but the owner (human administrators and agent keys alike) may only suspend
// for 1 to 7 days. Longer suspensions and ones with no end date are the
// owner's alone.
function banDays(value: unknown, banned: boolean, isOwner: boolean): number | null {
  if (!banned) {
    if (value !== undefined && value !== null) {
      throw new ApiError(400, "Days only apply when suspending", undefined, "BAN_DAYS_INVALID");
    }
    return null;
  }
  if (value === undefined || value === null) {
    if (!isOwner) {
      throw new ApiError(
        403,
        `Only the owner can suspend without an end date. Choose 1 to ${AGENT_BAN_MAX_DAYS} days.`,
        undefined,
        "BAN_LENGTH_OWNER_ONLY",
      );
    }
    return null;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > OWNER_BAN_MAX_DAYS) {
    throw new ApiError(400, `Days must be a whole number from 1 to ${OWNER_BAN_MAX_DAYS}`, undefined, "BAN_DAYS_INVALID");
  }
  if (value > AGENT_BAN_MAX_DAYS && !isOwner) {
    throw new ApiError(
      403,
      `Only the owner can suspend for more than ${AGENT_BAN_MAX_DAYS} days`,
      undefined,
      "BAN_LENGTH_OWNER_ONLY",
    );
  }
  return value;
}

export async function updateUserBan(request: Request, env: Env, targetId: string): Promise<Response> {
  const admin = await requireAdmin(request, env, "users:ban");
  await rateLimitAdmin(request, env, admin, "ban");
  // An agent key cannot confirm a password; the owner confirmed theirs when
  // creating the key, and the key itself only allows short suspensions.
  if (!admin.agentKeyId) await requireRecentStepUp(env, admin);
  const body = await parseJson<{ banned?: unknown; reason?: unknown; days?: unknown }>(request, 1_024);
  if (typeof body.banned !== "boolean") throw new ApiError(400, "Invalid ban state", undefined, "BAN_STATE_INVALID");
  const reason = optionalAuditReason(body.reason);
  const isOwner = admin.role === "OWNER";
  const days = banDays(body.days, body.banned, isOwner);
  const timedBans = await agentKeysAvailable(env);
  if (days !== null && !timedBans) {
    throw new ApiError(
      503,
      "Timed suspensions are temporarily unavailable during a database upgrade",
      { "retry-after": "300" },
      "FEATURE_UNAVAILABLE",
    );
  }
  const target = await env.DB.prepare(
    `SELECT id, role, is_banned AS isBanned, ${timedBans ? "banned_until" : "NULL"} AS bannedUntil
       FROM users WHERE id = ?`,
  ).bind(targetId).first<Pick<AdminUserRow, "id" | "role" | "isBanned" | "bannedUntil">>();
  if (!target) throw new ApiError(404, "User not found", undefined, "USER_NOT_FOUND");
  if (target.role === "OWNER" || target.id === admin.id) {
    throw new ApiError(403, "This account is protected", undefined, "ACCOUNT_PROTECTED");
  }
  if (target.role === "ADMIN" && !isOwner) {
    throw new ApiError(403, "Only an owner can manage an administrator", undefined, "ADMIN_PROTECTED");
  }
  const now = new Date();
  const nowIso = now.toISOString();

  if (body.banned) {
    // Only the owner changes a suspension that is already in place, so a
    // short suspension can't be used to cut a longer one down.
    if (target.isBanned && !isOwner) return json({ success: true, changed: false });
    const bannedUntil = days === null ? null : new Date(now.getTime() + days * DAY_MS).toISOString();
    await env.DB.batch([
      timedBans
        ? env.DB.prepare("UPDATE users SET is_banned = 1, banned_until = ?, updated_at = ? WHERE id = ?")
          .bind(bannedUntil, nowIso, targetId)
        : env.DB.prepare("UPDATE users SET is_banned = 1, updated_at = ? WHERE id = ?").bind(nowIso, targetId),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId),
      ...(timedBans && target.role === "ADMIN" ? [revokeAccountKeysStatement(env, targetId, nowIso)] : []),
      auditStatement(env, admin, "user.banned", "user", targetId, detailWithReason({
        from: Boolean(target.isBanned),
        to: true,
        days,
        bannedUntil,
      }, reason)),
    ]);
    return json({ success: true, changed: true, sessionsRevoked: true, bannedUntil });
  }

  if (!target.isBanned) return json({ success: true, changed: false });
  if (!isOwner) {
    const untilMs = target.bannedUntil === null ? Number.NaN : Date.parse(target.bannedUntil);
    if (!Number.isFinite(untilMs) || untilMs - now.getTime() > AGENT_BAN_MAX_DAYS * DAY_MS) {
      throw new ApiError(
        403,
        "Only the owner can lift this suspension",
        undefined,
        "BAN_LIFT_OWNER_ONLY",
      );
    }
  }
  await env.DB.batch([
    timedBans
      ? env.DB.prepare("UPDATE users SET is_banned = 0, banned_until = NULL, updated_at = ? WHERE id = ?")
        .bind(nowIso, targetId)
      : env.DB.prepare("UPDATE users SET is_banned = 0, updated_at = ? WHERE id = ?").bind(nowIso, targetId),
    auditStatement(env, admin, "user.unbanned", "user", targetId, detailWithReason({
      from: true,
      to: false,
      bannedUntil: target.bannedUntil,
    }, reason)),
  ]);
  return json({ success: true, changed: true, sessionsRevoked: false });
}

// Lets the owner clear another account's authenticator lockout (both the app
// code and recovery code budgets) after confirming their own password.
export async function unlockUserAuthenticator(request: Request, env: Env, targetId: string): Promise<Response> {
  const owner = await requireOwner(request, env);
  await rateLimitAdmin(request, env, owner, "authenticator-unlock");
  await requireRecentStepUp(env, owner);
  const reason = await optionalReasonFromRequest(request);
  if (targetId === owner.id) {
    throw new ApiError(403, "Use one of your recovery codes to clear your own lockout", undefined, "UNLOCK_OWN_ACCOUNT");
  }
  const target = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(targetId).first<Pick<AdminUserRow, "id">>();
  if (!target) throw new ApiError(404, "User not found", undefined, "USER_NOT_FOUND");
  const locked = (await authenticatorLockouts(env, [targetId])).get(targetId) || [];
  if (!locked.length) return json({ success: true, changed: false });
  await env.DB.batch([
    await clearAuthenticatorLockout(env, targetId),
    auditStatement(env, owner, "security.authenticator_unlocked", "user", targetId, detailWithReason({
      method: "owner",
      locked,
    }, reason)),
  ]);
  return json({ success: true, changed: true });
}

export async function adminSuggestions(request: Request, env: Env): Promise<Response> {
  const admin = await requireAdmin(request, env, "feedback:read");
  const status = optionalSuggestionStatus(request);
  const limit = boundedLimit(request, 40);
  const offset = boundedOffset(request);
  const rows = status
    ? await env.DB.prepare(
      "SELECT id, text, email, status, created_at AS createdAt FROM suggestions WHERE status = ? ORDER BY created_at DESC LIMIT ? OFFSET ?",
    ).bind(status, limit + 1, offset).all<SuggestionRow>()
    : await env.DB.prepare(
      "SELECT id, text, email, status, created_at AS createdAt FROM suggestions ORDER BY created_at DESC LIMIT ? OFFSET ?",
    ).bind(limit + 1, offset).all<SuggestionRow>();
  const hasMore = rows.results.length > limit;
  return json({
    suggestions: await suggestionResponses(env, rows.results.slice(0, limit), admin.role === "OWNER"),
    nextOffset: hasMore ? offset + limit : null,
    permissions: { canViewEmail: admin.role === "OWNER" },
  });
}

export async function updateSuggestion(request: Request, env: Env, suggestionId: string): Promise<Response> {
  const admin = await requireAdmin(request, env, "feedback:write");
  await rateLimitAdmin(request, env, admin, "suggestion");
  const body = await parseJson<{ status?: unknown; reason?: unknown }>(request, 1_024);
  if (!SUGGESTION_STATUSES.has(body.status as SuggestionStatus)) {
    throw new ApiError(400, "Invalid suggestion status", undefined, "SUGGESTION_STATUS_INVALID");
  }
  const reason = optionalAuditReason(body.reason);
  const suggestion = await env.DB.prepare("SELECT id, status FROM suggestions WHERE id = ?")
    .bind(suggestionId).first<Pick<SuggestionRow, "id" | "status">>();
  if (!suggestion) throw new ApiError(404, "Suggestion not found", undefined, "SUGGESTION_NOT_FOUND");
  const status = body.status as SuggestionStatus;
  if (suggestion.status === status) {
    if (!reason) return json({ success: true, changed: false });
    await env.DB.batch([
      auditStatement(env, admin, "suggestion.note_added", "suggestion", suggestionId, { status, reason }),
    ]);
    return json({ success: true, changed: true, noteSaved: true });
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE suggestions SET status = ? WHERE id = ?").bind(status, suggestionId),
    auditStatement(env, admin, "suggestion.status_changed", "suggestion", suggestionId, detailWithReason({
      from: suggestion.status,
      to: status,
    }, reason)),
  ]);
  return json({ success: true, changed: true, noteSaved: Boolean(reason) });
}

export async function adminContent(request: Request, env: Env): Promise<Response> {
  await requireAdmin(request, env, "content:read");
  await requireContentStudioSchema(env);
  const url = new URL(request.url);
  const category = (url.searchParams.get("category") || "").trim();
  const status = (url.searchParams.get("status") || "").trim().toUpperCase();
  const search = (url.searchParams.get("search") || "").trim().slice(0, 96);
  if (category && !CONTENT_CATEGORY_PATTERN.test(category)) {
    throw new ApiError(400, "Invalid content category", undefined, "CONTENT_CATEGORY_INVALID");
  }
  if (status && !CONTENT_WORKFLOW_STATUSES.has(status as ContentWorkflowStatus)) {
    throw new ApiError(400, "Invalid content status", undefined, "CONTENT_STATUS_INVALID");
  }
  const filters: string[] = [];
  const values: (string | number)[] = [];
  if (category) {
    filters.push("e.category_slug = ?");
    values.push(category);
  }
  if (status) {
    filters.push("e.workflow_status = ?");
    values.push(status);
  }
  if (search) {
    filters.push("(e.question_id LIKE ? ESCAPE '\\' OR e.draft_json LIKE ? ESCAPE '\\')");
    const query = `%${search.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    values.push(query, query);
  }
  const limit = boundedLimit(request, 50);
  const offset = boundedOffset(request);
  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
  const rows = await env.DB.prepare(
    `SELECT e.question_id AS questionId, e.category_slug AS categorySlug,
            e.draft_json AS draftJson, e.workflow_status AS workflowStatus,
            e.version, e.published_version AS publishedVersion,
            e.published_snapshot_json AS publishedSnapshotJson,
            e.editor_user_id AS editorUserId,
            editor.username AS editorUsername, reviewer.username AS reviewerUsername,
            e.created_at AS createdAt, e.updated_at AS updatedAt, e.published_at AS publishedAt
       FROM content_question_edits e
       LEFT JOIN users editor ON editor.id = e.editor_user_id
       LEFT JOIN users reviewer ON reviewer.id = e.reviewer_user_id
       ${where}
      ORDER BY e.updated_at DESC, e.question_id ASC
      LIMIT ? OFFSET ?`,
  ).bind(...values, limit + 1, offset).all<ContentEditRow>();
  const hasMore = rows.results.length > limit;
  return json({
    edits: rows.results.slice(0, limit).map(contentEditResponse),
    nextOffset: hasMore ? offset + limit : null,
  });
}

export async function adminContentRevisions(
  request: Request,
  env: Env,
  questionId: string,
): Promise<Response> {
  await requireAdmin(request, env, "content:read");
  await requireContentStudioSchema(env);
  if (!CONTENT_ID_PATTERN.test(questionId)) {
    throw new ApiError(400, "Invalid question ID", undefined, "CONTENT_QUESTION_ID_INVALID");
  }
  const rows = await env.DB.prepare(
    `SELECT r.id, r.question_id AS questionId, r.category_slug AS categorySlug,
            r.version, r.action, r.snapshot_json AS snapshotJson,
            u.username AS actorUsername, r.created_at AS createdAt
       FROM content_question_revisions r
       LEFT JOIN users u ON u.id = r.actor_user_id
      WHERE r.question_id = ?
      ORDER BY r.created_at DESC, r.rowid DESC
      LIMIT ?`,
  ).bind(questionId, boundedLimit(request, 50)).all<ContentRevisionRow>();
  return json({
    revisions: rows.results.map((row) => ({
      id: row.id,
      questionId: row.questionId,
      categorySlug: row.categorySlug,
      version: row.version,
      action: row.action,
      snapshot: parseStoredSnapshot(row.snapshotJson),
      actorUsername: row.actorUsername,
      createdAt: row.createdAt,
    })),
  });
}

export async function saveAdminContent(
  request: Request,
  env: Env,
  questionId: string,
): Promise<Response> {
  const admin = await requireAdmin(request, env, "content:write");
  await requireContentStudioSchema(env);
  await rateLimitAdmin(request, env, admin, "content-save");
  if (!CONTENT_ID_PATTERN.test(questionId)) {
    throw new ApiError(400, "Invalid question ID", undefined, "CONTENT_QUESTION_ID_INVALID");
  }
  const body = await parseJson<{
    categorySlug?: unknown;
    content?: unknown;
    workflowStatus?: unknown;
  }>(request, 32_768);
  const requestedCategory = typeof body.categorySlug === "string" ? body.categorySlug.trim() : "";
  if (!CONTENT_CATEGORY_PATTERN.test(requestedCategory)) {
    throw new ApiError(400, "Invalid content category", undefined, "CONTENT_CATEGORY_INVALID");
  }
  // Drafts are always saved under the card's current topic, even when the
  // editor still lists it under a topic a recorded merge moved it out of.
  const { categoryId: categorySlug } = await validateCard(env, questionId, requestedCategory);
  const workflowStatus = String(body.workflowStatus || "DRAFT").toUpperCase();
  if (workflowStatus !== "DRAFT" && workflowStatus !== "IN_REVIEW") {
    throw new ApiError(400, "Drafts may only be saved or submitted for review", undefined, "CONTENT_STATUS_INVALID");
  }
  const snapshot = contentSnapshot(body.content);
  const snapshotJson = JSON.stringify(snapshot);
  const existing = await env.DB.prepare(
    `SELECT question_id AS questionId, category_slug AS categorySlug, version
       FROM content_question_edits WHERE question_id = ?`,
  ).bind(questionId).first<Pick<ContentEditRow, "questionId" | "categorySlug" | "version">>();
  const version = (existing?.version || 0) + 1;
  const now = timestamp();
  const action = existing
    ? (workflowStatus === "IN_REVIEW" ? "SUBMITTED" : "UPDATED")
    : (workflowStatus === "IN_REVIEW" ? "SUBMITTED" : "CREATED");
  const revisionId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO content_question_edits (
         question_id, category_slug, draft_json, workflow_status, version,
         editor_user_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(question_id) DO UPDATE SET
         category_slug = excluded.category_slug,
         draft_json = excluded.draft_json,
         workflow_status = excluded.workflow_status,
         version = excluded.version,
         editor_user_id = excluded.editor_user_id,
         updated_at = excluded.updated_at`,
    ).bind(questionId, categorySlug, snapshotJson, workflowStatus, version, admin.id, now, now),
    env.DB.prepare(
      `INSERT INTO content_question_revisions (
         id, question_id, category_slug, version, action, snapshot_json, actor_user_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(revisionId, questionId, categorySlug, version, action, snapshotJson, admin.id, now),
    auditStatement(env, admin, `content.${action.toLowerCase()}`, "question", questionId, {
      categorySlug,
      version,
      workflowStatus,
    }),
  ]);
  return json({ success: true, questionId, categorySlug, version, workflowStatus, revisionId });
}

export async function publishAdminContent(
  request: Request,
  env: Env,
  questionId: string,
): Promise<Response> {
  const admin = await requireAdmin(request, env);
  await requireContentStudioSchema(env);
  await rateLimitAdmin(request, env, admin, "content-publish");
  await requireRecentStepUp(env, admin);
  if (!CONTENT_ID_PATTERN.test(questionId)) {
    throw new ApiError(400, "Invalid question ID", undefined, "CONTENT_QUESTION_ID_INVALID");
  }
  const edit = await env.DB.prepare(
    `SELECT question_id AS questionId, category_slug AS categorySlug, draft_json AS draftJson,
            workflow_status AS workflowStatus, version, published_version AS publishedVersion,
            editor_user_id AS editorUserId
       FROM content_question_edits WHERE question_id = ?`,
  ).bind(questionId).first<Pick<ContentEditRow,
    "questionId" | "categorySlug" | "draftJson" | "workflowStatus" | "version" | "publishedVersion" | "editorUserId"
  >>();
  if (!edit) throw new ApiError(404, "Content draft not found", undefined, "CONTENT_NOT_FOUND");
  if (edit.workflowStatus === "PUBLISHED" && edit.publishedVersion === edit.version) {
    return json({ success: true, changed: false, version: edit.version });
  }
  if (edit.workflowStatus !== "IN_REVIEW") {
    throw new ApiError(
      409,
      "Content must be submitted for review before publication",
      undefined,
      "CONTENT_REVIEW_REQUIRED",
    );
  }
  const isSelfAuthored = edit.editorUserId === admin.id;
  if (isSelfAuthored && admin.role !== "OWNER") {
    throw new ApiError(
      403,
      "An independent administrator must publish content you authored",
      undefined,
      "CONTENT_SELF_PUBLISH_FORBIDDEN",
    );
  }
  const publishReason = isSelfAuthored
    ? await requiredAuditReasonFromRequest(
      request,
      "Owners must record a reason when overriding independent review",
      "CONTENT_OWNER_OVERRIDE_REASON_REQUIRED",
    )
    : await optionalReasonFromRequest(request);
  const reviewedSnapshot = parseStoredSnapshot(edit.draftJson);
  if (!reviewedSnapshot?.sources.length) {
    throw new ApiError(
      409,
      "At least one authoritative HTTPS source is required before publication",
      undefined,
      "CONTENT_SOURCES_REQUIRED",
    );
  }
  await validateCard(env, questionId, edit.categorySlug);
  const now = timestamp();
  const revisionId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE content_question_edits
          SET workflow_status = 'PUBLISHED', published_version = version,
              published_snapshot_json = draft_json, reviewer_user_id = ?,
              published_at = ?, updated_at = ?
        WHERE question_id = ?`,
    ).bind(admin.id, now, now, questionId),
    env.DB.prepare(
      `INSERT INTO content_question_revisions (
         id, question_id, category_slug, version, action, snapshot_json, actor_user_id, created_at
       ) VALUES (?, ?, ?, ?, 'PUBLISHED', ?, ?, ?)`,
    ).bind(revisionId, questionId, edit.categorySlug, edit.version, edit.draftJson, admin.id, now),
    auditStatement(env, admin, "content.published", "question", questionId, detailWithReason({
      categorySlug: edit.categorySlug,
      version: edit.version,
      reviewMode: isSelfAuthored ? "owner_override" : "independent",
    }, publishReason)),
  ]);
  return json({ success: true, changed: true, version: edit.version, publishedAt: now });
}

export async function unpublishAdminContent(
  request: Request,
  env: Env,
  questionId: string,
): Promise<Response> {
  const admin = await requireAdmin(request, env);
  await requireContentStudioSchema(env);
  await rateLimitAdmin(request, env, admin, "content-unpublish");
  await requireRecentStepUp(env, admin);
  const edit = await env.DB.prepare(
    `SELECT question_id AS questionId, category_slug AS categorySlug, draft_json AS draftJson,
            version, published_snapshot_json AS publishedSnapshotJson
       FROM content_question_edits WHERE question_id = ?`,
  ).bind(questionId).first<Pick<ContentEditRow,
    "questionId" | "categorySlug" | "draftJson" | "version" | "publishedSnapshotJson"
  >>();
  if (!edit) throw new ApiError(404, "Content draft not found", undefined, "CONTENT_NOT_FOUND");
  if (!edit.publishedSnapshotJson) return json({ success: true, changed: false, version: edit.version });
  const reason = await requiredAuditReasonFromRequest(
    request,
    "A reason is required before unpublishing content",
    "CONTENT_UNPUBLISH_REASON_REQUIRED",
  );
  const version = edit.version + 1;
  const now = timestamp();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE content_question_edits
          SET workflow_status = 'DRAFT', version = ?, published_version = NULL,
              published_snapshot_json = NULL, reviewer_user_id = NULL,
              published_at = NULL, editor_user_id = ?, updated_at = ?
        WHERE question_id = ?`,
    ).bind(version, admin.id, now, questionId),
    env.DB.prepare(
      `INSERT INTO content_question_revisions (
         id, question_id, category_slug, version, action, snapshot_json, actor_user_id, created_at
       ) VALUES (?, ?, ?, ?, 'UNPUBLISHED', ?, ?, ?)`,
    ).bind(crypto.randomUUID(), questionId, edit.categorySlug, version, edit.draftJson, admin.id, now),
    auditStatement(env, admin, "content.unpublished", "question", questionId, detailWithReason({
      categorySlug: edit.categorySlug,
      version,
    }, reason)),
  ]);
  return json({ success: true, changed: true, version });
}

export async function restoreAdminContentRevision(
  request: Request,
  env: Env,
  questionId: string,
): Promise<Response> {
  const admin = await requireAdmin(request, env);
  await requireContentStudioSchema(env);
  await rateLimitAdmin(request, env, admin, "content-restore");
  const body = await parseJson<{ revisionId?: unknown; reason?: unknown }>(request, 1_024);
  const revisionId = typeof body.revisionId === "string" ? body.revisionId : "";
  if (!/^[A-Za-z0-9-]{36}$/u.test(revisionId)) {
    throw new ApiError(400, "Invalid revision ID", undefined, "CONTENT_REVISION_ID_INVALID");
  }
  const reason = optionalAuditReason(body.reason);
  if (!reason) {
    throw new ApiError(
      400,
      "A reason is required before restoring a content revision",
      undefined,
      "CONTENT_RESTORE_REASON_REQUIRED",
    );
  }
  const [edit, revision] = await Promise.all([
    env.DB.prepare(
      "SELECT category_slug AS categorySlug, version FROM content_question_edits WHERE question_id = ?",
    ).bind(questionId).first<Pick<ContentEditRow, "categorySlug" | "version">>(),
    env.DB.prepare(
      `SELECT category_slug AS categorySlug, snapshot_json AS snapshotJson
         FROM content_question_revisions WHERE id = ? AND question_id = ?`,
    ).bind(revisionId, questionId).first<Pick<ContentRevisionRow, "categorySlug" | "snapshotJson">>(),
  ]);
  if (!edit || !revision) throw new ApiError(404, "Content revision not found", undefined, "CONTENT_REVISION_NOT_FOUND");
  const version = edit.version + 1;
  const now = timestamp();
  const restoredRevisionId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE content_question_edits
          SET category_slug = ?, draft_json = ?, workflow_status = 'DRAFT',
              version = ?, editor_user_id = ?, updated_at = ?
        WHERE question_id = ?`,
    ).bind(revision.categorySlug, revision.snapshotJson, version, admin.id, now, questionId),
    env.DB.prepare(
      `INSERT INTO content_question_revisions (
         id, question_id, category_slug, version, action, snapshot_json, actor_user_id, created_at
       ) VALUES (?, ?, ?, ?, 'RESTORED', ?, ?, ?)`,
    ).bind(restoredRevisionId, questionId, revision.categorySlug, version, revision.snapshotJson, admin.id, now),
    auditStatement(env, admin, "content.restored", "question", questionId, detailWithReason({
      fromRevisionId: revisionId,
      version,
    }, reason)),
  ]);
  return json({ success: true, questionId, version, revisionId: restoredRevisionId });
}

export async function adminAudit(request: Request, env: Env): Promise<Response> {
  await requireOwner(request, env);
  const rows = await env.DB.prepare(
    `SELECT a.id, a.action, a.target_type AS targetType, a.target_id AS targetId,
            a.detail, a.created_at AS createdAt, COALESCE(u.username, 'Deleted account') AS actorUsername
       FROM admin_audit_log a
       LEFT JOIN users u ON u.id = a.actor_user_id
      ORDER BY a.created_at DESC, a.rowid DESC
      LIMIT ?`,
  ).bind(boundedLimit(request)).all();
  return json({ events: rows.results });
}

export async function adminSecurity(request: Request, env: Env): Promise<Response> {
  const admin = await requireAdmin(request, env);
  const stepUp = await currentStepUp(env, admin);
  return json({
    role: admin.role,
    stepUp: {
      ...stepUp,
      maxAgeSeconds: STEP_UP_MAX_AGE_MS / 1_000,
      requiredFor: ["role changes", "access suspension", "global session revocation"],
    },
    controls: {
      revokeNonOwnerSessions: admin.role === "OWNER",
      agentKeys: admin.role === "OWNER" && await agentKeysAvailable(env),
    },
  });
}

export async function reauthenticateAdmin(request: Request, env: Env): Promise<Response> {
  const admin = await requireAdmin(request, env);
  await rateLimitAdmin(request, env, admin, "reauthenticate");
  const body = await parseJson<{ password?: unknown }>(request, 1_024);
  const password = validatePassword(body.password, "Password");
  const account = await env.DB.prepare(
    "SELECT password_hash, password_salt, password_iterations FROM users WHERE id = ?",
  ).bind(admin.id).first<PasswordRow>();
  const releaseRecheck = await reservePasswordRecheckSlot(env, admin.id);
  const valid = account && await verifyPasswordInHasher(
    env,
    password,
    account.password_hash,
    account.password_salt,
    account.password_iterations,
  );
  if (!valid) {
    throw new ApiError(401, "Password confirmation failed", undefined, "STEP_UP_INVALID");
  }
  await releaseRecheck();
  const verifiedAt = timestamp();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO admin_step_ups (token_hash, user_id, verified_at) VALUES (?, ?, ?)
       ON CONFLICT(token_hash) DO UPDATE SET user_id = excluded.user_id, verified_at = excluded.verified_at`,
    ).bind(admin.tokenHash, admin.id, verifiedAt),
    auditStatement(env, admin, "security.password_reconfirmed", "session", "current-session", { verifiedAt }),
  ]);
  return json({
    success: true,
    stepUp: {
      verifiedAt,
      expiresAt: new Date(Date.parse(verifiedAt) + STEP_UP_MAX_AGE_MS).toISOString(),
      maxAgeSeconds: STEP_UP_MAX_AGE_MS / 1_000,
    },
  });
}

export async function revokeNonOwnerSessions(request: Request, env: Env): Promise<Response> {
  const owner = await requireOwner(request, env);
  await rateLimitAdmin(request, env, owner, "revoke-non-owner-sessions");
  await requireRecentStepUp(env, owner);
  const reason = await optionalReasonFromRequest(request);
  const count = await env.DB.prepare(
    `SELECT COUNT(*) AS count
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE u.role <> 'OWNER'`,
  ).first<{ count: number }>();
  const revokedSessions = count?.count || 0;
  const keysAvailable = await agentKeysAvailable(env);
  const activeKeys = keysAvailable
    ? await env.DB.prepare("SELECT COUNT(*) AS count FROM admin_agent_keys WHERE revoked_at IS NULL")
      .first<{ count: number }>()
    : null;
  const revokedAgentKeys = activeKeys?.count || 0;
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM sessions
        WHERE user_id IN (SELECT id FROM users WHERE role <> 'OWNER')`,
    ),
    // Signing everyone out also switches off every agent key.
    ...(keysAvailable
      ? [env.DB.prepare("UPDATE admin_agent_keys SET revoked_at = ? WHERE revoked_at IS NULL").bind(timestamp())]
      : []),
    auditStatement(
      env,
      owner,
      "security.non_owner_sessions_revoked",
      "session",
      "non-owner",
      detailWithReason({ revokedSessions, revokedAgentKeys }, reason),
    ),
  ]);
  return json({ success: true, revokedSessions, revokedAgentKeys });
}

interface AgentKeyListRow {
  id: string;
  userId: string;
  username: string | null;
  label: string;
  scopes: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const AGENT_KEY_LABEL_MAX_LENGTH = 60;
const AGENT_KEY_ID_PATTERN = /^[0-9a-f]{16}$/u;
const AGENT_KEYS_ACTIVE_LIMIT = 20;

async function requireAgentKeysSchema(env: Env): Promise<void> {
  if (await agentKeysAvailable(env)) return;
  throw new ApiError(
    503,
    "Agent keys are temporarily unavailable during a database upgrade",
    { "retry-after": "300" },
    "FEATURE_UNAVAILABLE",
  );
}

function agentKeyLabel(value: unknown): string {
  const label = typeof value === "string" ? value.trim() : "";
  if (!label || label.length > AGENT_KEY_LABEL_MAX_LENGTH || /[\u0000-\u001F\u007F-\u009F]/u.test(label)) {
    throw new ApiError(
      400,
      `Label must be 1–${AGENT_KEY_LABEL_MAX_LENGTH} characters`,
      undefined,
      "AGENT_KEY_LABEL_INVALID",
    );
  }
  return label;
}

function agentKeyScopes(value: unknown): AgentScope[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isAgentScope)) {
    throw new ApiError(
      400,
      `Scopes must be a list drawn from: ${AGENT_SCOPES.join(", ")}`,
      undefined,
      "AGENT_KEY_SCOPES_INVALID",
    );
  }
  return [...new Set(value)].sort() as AgentScope[];
}

function agentKeyDays(value: unknown): number {
  if (value === undefined || value === null) return AGENT_KEY_DEFAULT_DAYS;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > AGENT_KEY_MAX_DAYS) {
    throw new ApiError(
      400,
      `Days must be a whole number from 1 to ${AGENT_KEY_MAX_DAYS}`,
      undefined,
      "AGENT_KEY_DAYS_INVALID",
    );
  }
  return value;
}

// Lists agent keys (never their secrets) and the admin accounts a new key can
// belong to. Owner only, from a browser session.
export async function adminAgentKeys(request: Request, env: Env): Promise<Response> {
  await requireOwner(request, env);
  await requireAgentKeysSchema(env);
  const [keys, accounts] = await Promise.all([
    env.DB.prepare(
      `SELECT k.id, k.user_id AS userId, u.username, k.label, k.scopes, k.created_at AS createdAt,
              k.expires_at AS expiresAt, k.last_used_at AS lastUsedAt, k.revoked_at AS revokedAt
         FROM admin_agent_keys k
         LEFT JOIN users u ON u.id = k.user_id
        ORDER BY k.created_at DESC, k.rowid DESC
        LIMIT 100`,
    ).all<AgentKeyListRow>(),
    env.DB.prepare(
      "SELECT id, username FROM users WHERE role = 'ADMIN' AND is_banned = 0 ORDER BY username_key ASC LIMIT 100",
    ).all<{ id: string; username: string }>(),
  ]);
  const now = Date.now();
  return json({
    scopes: [...AGENT_SCOPES],
    limits: { banMaxDays: AGENT_BAN_MAX_DAYS, keyMaxDays: AGENT_KEY_MAX_DAYS, keyDefaultDays: AGENT_KEY_DEFAULT_DAYS },
    accounts: accounts.results,
    keys: keys.results.map((row) => ({
      id: row.id,
      userId: row.userId,
      username: row.username,
      label: row.label,
      scopes: parseStoredScopes(row.scopes),
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      lastUsedAt: row.lastUsedAt,
      revokedAt: row.revokedAt,
      active: row.revokedAt === null && Date.parse(row.expiresAt) > now,
    })),
  });
}

// Creates a key for one ADMIN account. The key is in this response only.
export async function createAgentKey(request: Request, env: Env): Promise<Response> {
  const owner = await requireOwner(request, env);
  await requireAgentKeysSchema(env);
  await rateLimitAdmin(request, env, owner, "agent-key-create");
  await requireRecentStepUp(env, owner);
  const body = await parseJson<{
    userId?: unknown;
    label?: unknown;
    scopes?: unknown;
    days?: unknown;
    reason?: unknown;
  }>(request, 2_048);
  if (typeof body.userId !== "string" || !/^[A-Za-z0-9-]{36}$/u.test(body.userId)) {
    throw new ApiError(400, "Choose an administrator account", undefined, "AGENT_KEY_ACCOUNT_INVALID");
  }
  const label = agentKeyLabel(body.label);
  const scopes = agentKeyScopes(body.scopes);
  const days = agentKeyDays(body.days);
  const reason = optionalAuditReason(body.reason);
  const account = await env.DB.prepare("SELECT id, role, is_banned AS isBanned FROM users WHERE id = ?")
    .bind(body.userId).first<{ id: string; role: string; isBanned: number }>();
  if (!account || account.role !== "ADMIN" || account.isBanned) {
    throw new ApiError(
      400,
      "Agent keys can only belong to an active administrator account",
      undefined,
      "AGENT_KEY_ACCOUNT_INVALID",
    );
  }
  const nowIso = timestamp();
  const active = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM admin_agent_keys WHERE revoked_at IS NULL AND expires_at > ?",
  ).bind(nowIso).first<{ count: number }>();
  if ((active?.count || 0) >= AGENT_KEYS_ACTIVE_LIMIT) {
    throw new ApiError(409, "Revoke an unused key before creating another", undefined, "AGENT_KEY_LIMIT");
  }
  const minted = await mintAgentKey(env);
  const expiresAt = new Date(Date.now() + days * DAY_MS).toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO admin_agent_keys (id, user_id, label, secret_hash, scopes, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(minted.id, account.id, label, minted.secretHash, JSON.stringify(scopes), owner.id, nowIso, expiresAt),
    auditStatement(env, owner, "agent_key.created", "agent_key", minted.id, detailWithReason({
      userId: account.id,
      label,
      scopes,
      expiresAt,
    }, reason)),
  ]);
  return json(
    { success: true, id: minted.id, key: minted.key, label, scopes, expiresAt },
    201,
  );
}

export async function revokeAgentKey(request: Request, env: Env, keyId: string): Promise<Response> {
  const owner = await requireOwner(request, env);
  await requireAgentKeysSchema(env);
  await rateLimitAdmin(request, env, owner, "agent-key-revoke");
  if (!AGENT_KEY_ID_PATTERN.test(keyId)) {
    throw new ApiError(400, "Invalid key", undefined, "AGENT_KEY_NOT_FOUND");
  }
  const reason = await optionalReasonFromRequest(request);
  const key = await env.DB.prepare("SELECT id, revoked_at AS revokedAt FROM admin_agent_keys WHERE id = ?")
    .bind(keyId).first<{ id: string; revokedAt: string | null }>();
  if (!key) throw new ApiError(404, "Key not found", undefined, "AGENT_KEY_NOT_FOUND");
  if (key.revokedAt !== null) return json({ success: true, changed: false });
  await env.DB.batch([
    env.DB.prepare("UPDATE admin_agent_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .bind(timestamp(), keyId),
    auditStatement(env, owner, "agent_key.revoked", "agent_key", keyId, detailWithReason({}, reason)),
  ]);
  return json({ success: true, changed: true });
}
