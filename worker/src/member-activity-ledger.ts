/**
 * Sign-up follow-up counts for the admin overview, kept in one Durable Object
 * (`member-activity:v1`) so they ship with a normal API release and need no D1
 * migration.
 *
 * The ledger never sees an account id. The API Worker sends a salted hash per
 * account and milestone, used only to count each member once, and it expires
 * eight days after sign-up. What stays is a count per sign-up date:
 * how many members came back on a later day and how many opened a game or
 * activity within their first seven days.
 */

export const MEMBER_ACTIVITY_STORAGE_KEY = "member-activity";
export const MEMBER_ACTIVITY_OBJECT = "member-activity:v1";
export const MEMBER_MILESTONES = Object.freeze(["returned", "played"] as const);
export type MemberMilestone = (typeof MEMBER_MILESTONES)[number];

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const MARK_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const DAY_MS = 86_400_000;
const COHORT_RETENTION_DAYS = 120;
const MAX_MARKS = 20_000;

export interface MemberCohort {
  returned: number;
  played: number;
}

export interface MemberActivityState {
  kind: "member-activity";
  since: string;
  cohorts: Record<string, MemberCohort>;
  marks: Record<string, number>;
}

interface StorageLike {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

export class MemberActivityLedger {
  constructor(private readonly storage: StorageLike, private readonly clock: () => number = Date.now) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/record" && request.method === "POST") return this.record(request);
    if (path === "/summary" && request.method === "GET") return reply(await this.summary());
    return reply({ error: "Not found" }, 404);
  }

  private async load(): Promise<MemberActivityState | undefined> {
    const state = await this.storage.get<MemberActivityState>(MEMBER_ACTIVITY_STORAGE_KEY);
    return state?.kind === "member-activity" ? state : undefined;
  }

  private async record(request: Request): Promise<Response> {
    let body: { milestone?: unknown; mark?: unknown; signupDate?: unknown };
    try {
      body = await request.json();
    } catch {
      return reply({ error: "Invalid body" }, 400);
    }
    const milestone = body.milestone;
    const mark = body.mark;
    const signupDate = body.signupDate;
    if (
      !MEMBER_MILESTONES.includes(milestone as MemberMilestone)
      || typeof mark !== "string" || !MARK_PATTERN.test(mark)
      || typeof signupDate !== "string" || !DATE_PATTERN.test(signupDate)
      || !Number.isFinite(dayNumber(signupDate))
    ) {
      return reply({ error: "Invalid body" }, 400);
    }

    const now = this.clock();
    const today = Math.floor(now / DAY_MS);
    const signupDay = dayNumber(signupDate);
    if (signupDay > today || today - signupDay > 7) return reply({ counted: false });

    const state = await this.load() ?? {
      kind: "member-activity",
      since: new Date(now).toISOString().slice(0, 10),
      cohorts: {},
      marks: {},
    } satisfies MemberActivityState;

    for (const [key, expiresAt] of Object.entries(state.marks)) {
      if (expiresAt <= now) delete state.marks[key];
    }
    for (const date of Object.keys(state.cohorts)) {
      if (today - dayNumber(date) > COHORT_RETENTION_DAYS) delete state.cohorts[date];
    }

    const key = `${milestone}:${mark}`;
    if (state.marks[key]) return reply({ counted: false });
    if (Object.keys(state.marks).length >= MAX_MARKS) return reply({ counted: false });
    state.marks[key] = (signupDay + 8) * DAY_MS;
    const cohort = state.cohorts[signupDate] ?? { returned: 0, played: 0 };
    cohort[milestone as MemberMilestone] += 1;
    state.cohorts[signupDate] = cohort;
    await this.storage.put(MEMBER_ACTIVITY_STORAGE_KEY, state);
    return reply({ counted: true });
  }

  async summary(): Promise<{ since: string | null; cohorts: Record<string, MemberCohort> }> {
    const state = await this.load();
    return { since: state?.since ?? null, cohorts: state?.cohorts ?? {} };
  }
}
