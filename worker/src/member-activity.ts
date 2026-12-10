import { enforceRateLimit, requireUser } from "./db.js";
import { requireAdmin } from "./admin.js";
import { ApiError, json, parseJson } from "./http.js";
import {
  MEMBER_ACTIVITY_OBJECT,
  type MemberCohort,
  type MemberMilestone,
} from "./member-activity-ledger.js";
import { sha256 } from "./security.js";
import type { Env } from "./types.js";

const DAY_MS = 86_400_000;
export const FOLLOW_UP_WINDOW_DAYS = 28;

function ledger(env: Env) {
  return env.BATTLE_ROOMS.get(env.BATTLE_ROOMS.idFromName(MEMBER_ACTIVITY_OBJECT));
}

/**
 * A signed-in page reports, at most once a day per kind, that a member visited
 * (`visit`) or opened a game or activity (`play`). Only the first seven days
 * after sign-up count; after that the reply tells the browser to stop asking.
 */
export async function recordMemberActivity(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  if (user.role !== "USER") return json({ counting: false });
  await enforceRateLimit(env, await sha256(`${env.IP_HASH_SALT}:member-activity:${user.id}`), 30, 60 * 60);
  const body = await parseJson<{ kind?: unknown }>(request, 1_024);
  if (body.kind !== "visit" && body.kind !== "play") throw new ApiError(400, "Invalid activity");

  const account = await env.DB.prepare("SELECT created_at AS createdAt FROM users WHERE id = ?")
    .bind(user.id).first<{ createdAt: string }>();
  const created = Date.parse(account?.createdAt ?? "");
  if (!Number.isFinite(created)) return json({ counting: false });
  const signupDate = new Date(created).toISOString().slice(0, 10);
  const now = Date.now();
  const daysSince = Math.floor(now / DAY_MS) - Math.floor(created / DAY_MS);
  if (daysSince > 7) return json({ counting: false });

  const milestone: MemberMilestone | null = body.kind === "play"
    ? "played"
    : daysSince >= 1 ? "returned" : null;
  if (milestone) {
    const mark = await sha256(`${env.IP_HASH_SALT}:member-milestone:${milestone}:${user.id}`);
    try {
      await ledger(env).fetch(new Request("https://member-activity.internal/member-activity/record", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ milestone, mark, signupDate }),
      }));
    } catch {
      // Counting is best effort and must never break a member's page.
    }
  }
  return json({ counting: true });
}

export interface MemberFollowUp {
  windowDays: number;
  countingSince: string | null;
  joined: number;
  returned: number | null;
  played: number | null;
  answered: number;
}

/**
 * Members who joined in the last 28 days and what they did in their first
 * seven days. `answered` comes from saved topic progress in D1; `returned` and
 * `played` come from the ledger and are null when it cannot be read.
 */
export async function memberFollowUp(env: Env, nowMs = Date.now()): Promise<MemberFollowUp> {
  const start = new Date((Math.floor(nowMs / DAY_MS) - (FOLLOW_UP_WINDOW_DAYS - 1)) * DAY_MS);
  const startDate = start.toISOString().slice(0, 10);
  const [joinedRow, answeredRow, summary] = await Promise.all([
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM users WHERE role = 'USER' AND created_at >= ?",
    ).bind(start.toISOString()).first<{ count: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM users u
        WHERE u.role = 'USER' AND u.created_at >= ?
          AND EXISTS (
            SELECT 1 FROM progress p
             WHERE p.user_id = u.id
               AND julianday(p.created_at) - julianday(u.created_at) < 7
          )`,
    ).bind(start.toISOString()).first<{ count: number }>(),
    Promise.resolve()
      .then(() => ledger(env).fetch(new Request("https://member-activity.internal/member-activity/summary")))
      .then(response => response.ok
        ? response.json() as Promise<{ since: string | null; cohorts: Record<string, MemberCohort> }>
        : null)
      .catch(() => null),
  ]);
  let returned: number | null = null;
  let played: number | null = null;
  if (summary && summary.cohorts && typeof summary.cohorts === "object") {
    returned = 0;
    played = 0;
    for (const [date, cohort] of Object.entries(summary.cohorts)) {
      if (date < startDate) continue;
      returned += Number(cohort?.returned) || 0;
      played += Number(cohort?.played) || 0;
    }
  }
  return {
    windowDays: FOLLOW_UP_WINDOW_DAYS,
    countingSince: summary?.since ?? null,
    joined: Number(joinedRow?.count) || 0,
    returned,
    played,
    answered: Number(answeredRow?.count) || 0,
  };
}

export async function adminMemberFollowUp(request: Request, env: Env): Promise<Response> {
  await requireAdmin(request, env);
  return json(await memberFollowUp(env));
}
