import { adminAutopilot, updateAdminAutopilot, claimAutopilot, reportAutopilot, reserveAutopilotRelease, authorizeAutopilotRelease } from "./autopilot.js";
import { connectBattle, createBattle } from "./battle.js";
import { BattleRoom } from "./battle-room.js";
import { routeWordDuel } from "./word-duel.js";
import { routeKnowMe } from "./know-me.js";
import {
  ApiError,
  json,
  originIsAllowed,
  preflight,
  redirectToHttps,
  withCors,
} from "./http.js";
import { PasswordHasher } from "./password-hasher.js";
import { adminReleaseHealth, adminSearchPerformance } from "./admin-insights.js";
import { adminMemberFollowUp, recordMemberActivity } from "./member-activity.js";
import { adminMfaStatus, beginAdminMfa, cleanupExpiredMfaSetup, confirmAdminMfa, verifyAdminMfa } from "./admin-mfa.js";
import { liftExpiredBans, presentsAgentKey } from "./agent-keys.js";
import {
  adminAgentKeys,
  createAgentKey,
  revokeAgentKey,
  adminOverview,
  adminContent,
  adminContentRevisions,
  adminAudit,
  adminSecurity,
  adminSuggestions,
  adminUsers,
  reauthenticateAdmin,
  revokeNonOwnerSessions,
  updateSuggestion,
  unlockUserAuthenticator,
  updateUserBan,
  updateUserRole,
  publishAdminContent,
  restoreAdminContentRevision,
  saveAdminContent,
  unpublishAdminContent,
} from "./admin.js";
import { publishedContent } from "./content.js";
import { cleanupExpiredSecurityState } from "./db.js";
import {
  cleanupPrivacyRetentionState,
  deleteAccount,
  exportAccountData,
  getPrivacyPreferences,
  updatePrivacyPreferences,
} from "./privacy.js";
import {
  analytics,
  authSession,
  avatar,
  changePassword,
  deleteProgress,
  favorite,
  health,
  login,
  logout,
  privacyRequest,
  profile,
  register,
  requireSchemaFeature,
  resetPasswordWithRecovery,
  rotateRecoveryCode,
  saveProgress,
  streak,
  suggestion,
  syncUserData,
} from "./routes.js";
import { requireSecrets } from "./security.js";
import {
  cleanupExpiredVerifiedChallenges,
  createVerifiedChallenge,
  discardServerCheckedChallenge,
  submitVerifiedChallenge,
  verifiedLeaderboard,
} from "./verified-scoring.js";
import type { Env } from "./types.js";

export { BattleRoom, PasswordHasher };

function withWorkerVersion(response: Response, env: Env): Response {
  // A Cloudflare 101 carries the accepted WebSocket. Reconstructing it would
  // reject the status or detach the socket; BattleRoom stamps that response
  // at creation time using trusted metadata forwarded by connectBattle.
  if (response.status === 101) return response;
  const versionId = env.CF_VERSION_METADATA?.id;
  if (!versionId) return response;
  const wrapped = new Response(response.body, response);
  wrapped.headers.set("x-jakh-worker-version", versionId);
  return wrapped;
}

const MAINTENANCE_JOBS = Object.freeze([
  { name: "security-state", run: cleanupExpiredSecurityState },
  { name: "mfa-setup", run: cleanupExpiredMfaSetup },
  { name: "privacy-retention", run: cleanupPrivacyRetentionState },
  { name: "server-checked-challenges", run: cleanupExpiredVerifiedChallenges },
  { name: "timed-suspensions", run: liftExpiredBans },
] as const);

export class ScheduledMaintenanceError extends Error {
  readonly code = "SCHEDULED_MAINTENANCE_FAILED";

  constructor(readonly failedJobs: readonly string[]) {
    super(`SCHEDULED_MAINTENANCE_FAILED jobs=${failedJobs.join(",")}`);
    this.name = "ScheduledMaintenanceError";
  }
}

export async function runScheduledMaintenance(env: Env): Promise<void> {
  const results = await Promise.allSettled(
    MAINTENANCE_JOBS.map(({ run }) => Promise.resolve().then(() => run(env))),
  );
  const failedJobs: string[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") return;
    const job = MAINTENANCE_JOBS[index]?.name || "unknown";
    failedJobs.push(job);
    console.error("Scheduled maintenance job failed", {
      job,
      error: result.reason instanceof Error ? result.reason.message : String(result.reason),
    });
  });
  if (failedJobs.length > 0) throw new ScheduledMaintenanceError(failedJobs);
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/u, "") || "/";
  const method = request.method.toUpperCase();

  if (path === "/api/health" && method === "GET") return health(env);
  requireSecrets(env.PASSWORD_PEPPER, env.IP_HASH_SALT);

  if (path === "/ws/battle" && method === "GET") return connectBattle(request, env);
  if (path === "/api/auth/register" && method === "POST") {
    await requireSchemaFeature(env, "registration");
    return register(request, env);
  }
  if (path === "/api/auth/login" && method === "POST") return login(request, env);
  if (path === "/api/auth/session" && method === "GET") return authSession(request, env);
  if (path === "/api/auth/recovery/reset" && method === "POST") {
    await requireSchemaFeature(env, "accountRecovery");
    return resetPasswordWithRecovery(request, env);
  }
  if (path === "/api/auth/logout" && method === "POST") return logout(request, env);
  if (path === "/api/user/profile" && method === "GET") return profile(request, env);
  if (path === "/api/user/export" && method === "GET") return exportAccountData(request, env);
  if (path === "/api/user/privacy" && method === "GET") return getPrivacyPreferences(request, env);
  if (path === "/api/user/privacy" && method === "PUT") return updatePrivacyPreferences(request, env);
  if (path === "/api/user/account" && method === "DELETE") {
    await requireSchemaFeature(env, "accountDeletion");
    return deleteAccount(request, env);
  }
  if (path === "/api/user/avatar" && method === "PUT") return avatar(request, env);
  if (path === "/api/auth/recovery/rotate" && method === "POST") {
    await requireSchemaFeature(env, "accountRecovery");
    return rotateRecoveryCode(request, env);
  }
  if (path === "/api/user/password" && method === "POST") return changePassword(request, env);
  if (path === "/api/user/security" && method === "GET") return adminMfaStatus(request, env);
  if (path === "/api/user/security/setup" && method === "POST") return beginAdminMfa(request, env);
  if (path === "/api/user/security/confirm" && method === "POST") return confirmAdminMfa(request, env);
  if (path === "/api/user/security/verify" && method === "POST") return verifyAdminMfa(request, env);
  if (path === "/api/user/progress" && method === "POST") return saveProgress(request, env);
  if (path === "/api/user/progress" && method === "DELETE") return deleteProgress(request, env);
  if (path === "/api/user/favorite" && method === "POST") return favorite(request, env);
  if (path === "/api/user/sync" && method === "POST") return syncUserData(request, env);
  if (path === "/api/user/streak" && method === "POST") return streak(request, env);
  if (path === "/api/user/activity" && method === "POST") return recordMemberActivity(request, env);
  if (path === "/api/analytics/time" && method === "POST") return analytics(request, env);
  if (path === "/api/leaderboard" && method === "GET") return verifiedLeaderboard(request, env);
  if (path === "/api/content/questions" && method === "GET") return publishedContent(request, env);
  if (path === "/api/scores/server-checked/challenge" && method === "DELETE") {
    return discardServerCheckedChallenge(request, env);
  }
  if (
    (path === "/api/scores/server-checked/challenge"
      || path === "/api/scores/verified/challenge")
    && method === "POST"
  ) {
    return createVerifiedChallenge(request, env);
  }
  if (
    (path === "/api/scores/server-checked/submit"
      || path === "/api/scores/verified/submit")
    && method === "POST"
  ) {
    return submitVerifiedChallenge(request, env);
  }
  if (path === "/api/suggestions" && method === "POST") return suggestion(request, env);
  if (path === "/api/privacy/requests" && method === "POST") return privacyRequest(request, env);
  if (path === "/api/admin/autopilot" && method === "GET") return adminAutopilot(request, env);
  if (path === "/api/admin/autopilot" && method === "POST") return updateAdminAutopilot(request, env);
  if (path === "/api/internal/autopilot/claim" && method === "POST") return claimAutopilot(request, env);
  if (path === "/api/internal/autopilot/report" && method === "POST") return reportAutopilot(request, env);
  if (path === "/api/internal/autopilot/release" && method === "POST") return reserveAutopilotRelease(request, env);
  if (path === "/api/internal/autopilot/authorize-release" && method === "POST") return authorizeAutopilotRelease(request, env);
  if (path === "/api/admin/overview" && method === "GET") return adminOverview(request, env);
  if (path === "/api/admin/release-health" && method === "GET") return adminReleaseHealth(request, env);
  if (path === "/api/admin/member-follow-up" && method === "GET") return adminMemberFollowUp(request, env);
  if (path === "/api/admin/search-performance" && method === "GET") return adminSearchPerformance(request, env);
  if (path === "/api/admin/content" && method === "GET") return adminContent(request, env);
  if (path === "/api/admin/users" && method === "GET") return adminUsers(request, env);
  if (path === "/api/admin/suggestions" && method === "GET") return adminSuggestions(request, env);
  if (path === "/api/admin/audit" && method === "GET") return adminAudit(request, env);
  if (path === "/api/admin/security" && method === "GET") return adminSecurity(request, env);
  if (path === "/api/admin/security/reauthenticate" && method === "POST") {
    return reauthenticateAdmin(request, env);
  }
  if (path === "/api/admin/security/revoke-non-owner-sessions" && method === "POST") {
    return revokeNonOwnerSessions(request, env);
  }
  if (path === "/api/admin/agent-keys" && method === "GET") return adminAgentKeys(request, env);
  if (path === "/api/admin/agent-keys" && method === "POST") return createAgentKey(request, env);
  const agentKeyRevokeMatch = /^\/api\/admin\/agent-keys\/([0-9a-f]{16})\/revoke$/u.exec(path);
  if (agentKeyRevokeMatch && method === "POST") return revokeAgentKey(request, env, agentKeyRevokeMatch[1] || "");
  const roleMatch = /^\/api\/admin\/users\/([A-Za-z0-9-]{36})\/role$/u.exec(path);
  if (roleMatch && method === "PATCH") return updateUserRole(request, env, roleMatch[1] || "");
  const banMatch = /^\/api\/admin\/users\/([A-Za-z0-9-]{36})\/ban$/u.exec(path);
  if (banMatch && method === "PATCH") return updateUserBan(request, env, banMatch[1] || "");
  const unlockMatch = /^\/api\/admin\/users\/([A-Za-z0-9-]{36})\/authenticator-unlock$/u.exec(path);
  if (unlockMatch && method === "POST") return unlockUserAuthenticator(request, env, unlockMatch[1] || "");
  // General feedback uses an 18-byte base64url token; privacy requests use UUIDs.
  const suggestionMatch = /^\/api\/admin\/suggestions\/([A-Za-z0-9_-]{24}|[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{12})$/u.exec(path);
  if (suggestionMatch && method === "PATCH") return updateSuggestion(request, env, suggestionMatch[1] || "");
  const contentRevisionsMatch = /^\/api\/admin\/content\/([A-Za-z0-9_-]{2,96})\/revisions$/u.exec(path);
  if (contentRevisionsMatch && method === "GET") {
    return adminContentRevisions(request, env, contentRevisionsMatch[1] || "");
  }
  const contentPublishMatch = /^\/api\/admin\/content\/([A-Za-z0-9_-]{2,96})\/publish$/u.exec(path);
  if (contentPublishMatch && method === "POST") {
    return publishAdminContent(request, env, contentPublishMatch[1] || "");
  }
  const contentUnpublishMatch = /^\/api\/admin\/content\/([A-Za-z0-9_-]{2,96})\/unpublish$/u.exec(path);
  if (contentUnpublishMatch && method === "POST") {
    return unpublishAdminContent(request, env, contentUnpublishMatch[1] || "");
  }
  const contentRestoreMatch = /^\/api\/admin\/content\/([A-Za-z0-9_-]{2,96})\/restore$/u.exec(path);
  if (contentRestoreMatch && method === "POST") {
    return restoreAdminContentRevision(request, env, contentRestoreMatch[1] || "");
  }
  const contentMatch = /^\/api\/admin\/content\/([A-Za-z0-9_-]{2,96})$/u.exec(path);
  if (contentMatch && method === "PUT") return saveAdminContent(request, env, contentMatch[1] || "");
  if (path.startsWith("/api/word-duel/")) return routeWordDuel(request, env);
  if (path.startsWith("/api/know-me/")) return routeKnowMe(request, env);
  if (path === "/api/battle/create" && method === "POST") return createBattle(request, env);
  return json({ error: "Not found", code: "NOT_FOUND" }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const redirect = redirectToHttps(request, env.STATIC_ORIGIN);
    if (redirect) return withWorkerVersion(redirect, env);
    if (request.method === "OPTIONS") {
      return withWorkerVersion(
        withCors(preflight(request, env.ALLOWED_ORIGINS), request, env.ALLOWED_ORIGINS),
        env,
      );
    }
    const machineRequest = request.method === "POST" && !request.headers.has("origin")
      && /^\/api\/internal\/autopilot\/(claim|report|release|authorize-release)$/u.test(new URL(request.url).pathname);
    // Agent keys are sent by servers, never browsers: no Origin header, an
    // admin path and a key in the Authorization header. The key is checked in
    // full by the handler, and a request that does carry an Origin is refused.
    const agentKeyRequest = !request.headers.has("origin")
      && new URL(request.url).pathname.startsWith("/api/admin/")
      && presentsAgentKey(request);
    if (!machineRequest && !agentKeyRequest && !originIsAllowed(request, env.ALLOWED_ORIGINS)) {
      return withWorkerVersion(
        withCors(
          json({ error: "Origin is not allowed", code: "ORIGIN_NOT_ALLOWED" }, 403),
          request,
          env.ALLOWED_ORIGINS,
        ),
        env,
      );
    }

    try {
      const response = await route(request, env);
      return withWorkerVersion(withCors(response, request, env.ALLOWED_ORIGINS), env);
    } catch (error) {
      if (error instanceof ApiError) {
        return withWorkerVersion(
          withCors(
            json({ error: error.message, code: error.code }, error.status, error.headers),
            request,
            env.ALLOWED_ORIGINS,
          ),
          env,
        );
      }
      console.error("Unhandled API error", error);
      return withWorkerVersion(
        withCors(
          json({ error: "Internal server error", code: "INTERNAL_SERVER_ERROR" }, 500),
          request,
          env.ALLOWED_ORIGINS,
        ),
        env,
      );
    }
  },
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const maintenance = runScheduledMaintenance(env);
    ctx.waitUntil(maintenance);
    await maintenance;
  },
} satisfies ExportedHandler<Env>;
