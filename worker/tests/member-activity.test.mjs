import assert from "node:assert/strict";
import test from "node:test";
import handler from "../dist/index.js";
import { BattleRoom } from "../dist/battle-room.js";
import {
  MEMBER_ACTIVITY_OBJECT,
  MEMBER_ACTIVITY_STORAGE_KEY,
  MemberActivityLedger,
} from "../dist/member-activity-ledger.js";
import { adminMemberFollowUp, memberFollowUp, recordMemberActivity } from "../dist/member-activity.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-10T12:00:00Z");
const SESSION_TOKEN = "A".repeat(43);
const mark = (letter) => letter.repeat(43);

function storage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    async get(key) { return structuredClone(data.get(key)); },
    async put(key, value) { data.set(key, structuredClone(value)); },
    async deleteAll() { data.clear(); },
    async setAlarm(value) { data.set("alarm", value); },
  };
}

function record(body) {
  return new Request("https://ledger.internal/record", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("ledger counts each member once per milestone and keeps no account id", async () => {
  const store = storage();
  const ledger = new MemberActivityLedger(store, () => NOW);
  const first = await ledger.fetch(record({ milestone: "played", mark: mark("a"), signupDate: "2026-12-09" }));
  assert.deepEqual(await first.json(), { counted: true });
  const repeat = await ledger.fetch(record({ milestone: "played", mark: mark("a"), signupDate: "2026-12-09" }));
  assert.deepEqual(await repeat.json(), { counted: false });
  await ledger.fetch(record({ milestone: "returned", mark: mark("a"), signupDate: "2026-12-09" }));
  await ledger.fetch(record({ milestone: "played", mark: mark("b"), signupDate: "2026-12-09" }));
  await ledger.fetch(record({ milestone: "played", mark: mark("c"), signupDate: "2026-12-04" }));

  const summary = await (await ledger.fetch(new Request("https://ledger.internal/summary"))).json();
  assert.deepEqual(summary, {
    since: "2026-12-10",
    cohorts: { "2026-12-09": { returned: 1, played: 2 }, "2026-12-04": { returned: 0, played: 1 } },
  });
  const saved = store.data.get(MEMBER_ACTIVITY_STORAGE_KEY);
  assert.equal(saved.kind, "member-activity");
  assert.equal(saved.marks[`played:${mark("a")}`], Date.parse("2026-12-17T00:00:00Z"));
});

test("ledger ignores activity outside the first seven days and rejects bad input", async () => {
  const ledger = new MemberActivityLedger(storage(), () => NOW);
  for (const signupDate of ["2026-12-02", "2026-12-11"]) {
    assert.deepEqual(await (await ledger.fetch(record({ milestone: "played", mark: mark("a"), signupDate }))).json(), { counted: false });
  }
  for (const body of [
    "not json",
    { milestone: "won", mark: mark("a"), signupDate: "2026-12-09" },
    { milestone: "played", mark: "short", signupDate: "2026-12-09" },
    { milestone: "played", mark: mark("a"), signupDate: "9 December" },
    { milestone: "played", mark: mark("a"), signupDate: "2026-13-45" },
  ]) {
    assert.equal((await ledger.fetch(record(body))).status, 400);
  }
  assert.equal((await ledger.fetch(new Request("https://ledger.internal/other"))).status, 404);
  assert.deepEqual(await ledger.summary(), { since: null, cohorts: {} });
});

test("ledger drops expired marks and old cohorts, and stops at its size cap", async () => {
  const marks = { [`played:${mark("x")}`]: NOW - 1 };
  for (let index = 0; index < 20_000; index += 1) marks[`returned:${String(index).padStart(43, "0")}`] = NOW + DAY;
  const store = storage({
    [MEMBER_ACTIVITY_STORAGE_KEY]: {
      kind: "member-activity",
      since: "2026-01-01",
      cohorts: { "2026-01-01": { returned: 3, played: 3 }, "2026-12-08": { returned: 1, played: 0 } },
      marks,
    },
  });
  const ledger = new MemberActivityLedger(store, () => NOW);
  // The expired mark is pruned, which leaves the ledger exactly at its cap.
  assert.deepEqual(await (await ledger.fetch(record({ milestone: "played", mark: mark("y"), signupDate: "2026-12-08" }))).json(), { counted: false });
  assert.equal((await ledger.summary()).cohorts["2026-12-08"].played, 0);

  delete marks[`returned:${"0".repeat(43)}`];
  const roomy = storage({ [MEMBER_ACTIVITY_STORAGE_KEY]: { ...store.data.get(MEMBER_ACTIVITY_STORAGE_KEY), marks } });
  const next = new MemberActivityLedger(roomy, () => NOW);
  assert.deepEqual(await (await next.fetch(record({ milestone: "played", mark: mark("y"), signupDate: "2026-12-08" }))).json(), { counted: true });
  const saved = roomy.data.get(MEMBER_ACTIVITY_STORAGE_KEY);
  assert.deepEqual(saved.cohorts, { "2026-12-08": { returned: 1, played: 1 } });
  assert.equal(saved.marks[`played:${mark("x")}`], undefined);
});

test("room objects keep the ledger apart from games", async () => {
  const ledgerStore = storage({ [MEMBER_ACTIVITY_STORAGE_KEY]: { kind: "member-activity", since: "2026-12-10", cohorts: {}, marks: {} } });
  const ledgerRoom = new BattleRoom({ storage: ledgerStore, getWebSockets: () => [] });
  assert.equal((await ledgerRoom.fetch(new Request("https://x.internal/init", { method: "POST", body: "{}" }))).status, 409);
  assert.equal((await ledgerRoom.fetch(new Request("https://x.internal/know-me/state", { method: "POST", body: "{}" }))).status, 409);
  const ok = await ledgerRoom.fetch(new Request("https://x.internal/member-activity/summary"));
  assert.equal(ok.status, 200);

  for (const initial of [
    { room: { phase: "lobby" } },
    { "know-me-room": { kind: "know-me" } },
    { "word-duel-room": { kind: "word-duel" } },
  ]) {
    const room = new BattleRoom({ storage: storage(initial), getWebSockets: () => [] });
    assert.equal((await room.fetch(new Request("https://x.internal/member-activity/summary"))).status, 409);
  }
});

function ledgerNamespace(store, calls = []) {
  return {
    idFromName(name) { calls.push(name); return name; },
    get(id) {
      assert.equal(id, MEMBER_ACTIVITY_OBJECT);
      return new BattleRoom({ storage: store, getWebSockets: () => [] });
    },
  };
}

function env({ role = "USER", createdAt = new Date(Date.now() - 2 * DAY).toISOString(), store = storage(), extra = {} } = {}) {
  const queries = [];
  return {
    queries,
    store,
    IP_HASH_SALT: "ip-hash-salt-longer-than-24-characters",
    PASSWORD_PEPPER: "password-pepper-longer-than-24-characters",
    ALLOWED_ORIGINS: "https://riddlearabia.com",
    STATIC_ORIGIN: "https://riddlearabia.com",
    BATTLE_ROOMS: ledgerNamespace(store),
    DB: {
      prepare(sql) {
        return {
          values: [],
          bind(...values) { this.values = values; return this; },
          async first() {
            queries.push({ sql, values: this.values });
            if (sql.includes("FROM sessions s") && sql.includes("JOIN users u")) {
              return { id: "member-1", username: "member", email: null, avatar: "👤", role, is_banned: 0, token_hash: "h", sessionCreatedAt: new Date().toISOString(), adminLastActiveAt: null };
            }
            if (sql.includes("SELECT created_at AS createdAt FROM users")) return createdAt === null ? null : { createdAt };
            if (sql.includes("INSERT INTO rate_limits")) return { count: 1 };
            if (sql.includes("FROM schema_meta")) return { value: "10" };
            if (sql.includes("FROM admin_totp")) return { credential_id: "c" };
            if (sql.includes("FROM admin_mfa_sessions")) return { verified_at: new Date().toISOString() };
            if (sql.includes("EXISTS")) return { count: 2 };
            if (sql.includes("FROM users WHERE role = 'USER'")) return { count: 5 };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { success: true }; },
        };
      },
    },
    ...extra,
  };
}

function activity(kind) {
  return new Request("https://api.riddlearabia.com/api/user/activity", {
    method: "POST",
    headers: {
      cookie: `__Host-jakh_session=${SESSION_TOKEN}`,
      "cf-connecting-ip": "203.0.113.90",
      origin: "https://riddlearabia.com",
      "content-type": "application/json",
    },
    body: JSON.stringify({ kind }),
  });
}

test("a member's visit on a later day and first game are each counted once", async () => {
  const environment = env();
  for (const kind of ["visit", "play", "play", "visit"]) {
    const response = await handler.fetch(activity(kind), environment);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { counting: true });
  }
  const summary = await (await environment.BATTLE_ROOMS.get(MEMBER_ACTIVITY_OBJECT).fetch(new Request("https://x.internal/member-activity/summary"))).json();
  const signupDate = new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10);
  assert.deepEqual(summary.cohorts, { [signupDate]: { returned: 1, played: 1 } });
  assert.doesNotMatch(JSON.stringify(environment.store.data.get(MEMBER_ACTIVITY_STORAGE_KEY)), /member-1/u);
});

test("sign-up day visits, older members, staff and bad input are not counted", async () => {
  const sameDay = env({ createdAt: new Date().toISOString() });
  assert.deepEqual(await (await recordMemberActivity(activity("visit"), sameDay)).json(), { counting: true });
  assert.equal(sameDay.store.data.size, 0);

  const older = env({ createdAt: new Date(Date.now() - 9 * DAY).toISOString() });
  assert.deepEqual(await (await recordMemberActivity(activity("play"), older)).json(), { counting: false });
  const missing = env({ createdAt: null });
  assert.deepEqual(await (await recordMemberActivity(activity("play"), missing)).json(), { counting: false });
  const staff = env({ role: "ADMIN" });
  assert.deepEqual(await (await recordMemberActivity(activity("play"), staff)).json(), { counting: false });
  assert.equal(staff.store.data.size, 0);

  await assert.rejects(recordMemberActivity(activity("cheat"), env()), (error) => error.status === 400);
  const broken = env({ extra: { BATTLE_ROOMS: { idFromName: (name) => name, get: () => ({ fetch: async () => { throw new Error("down"); } }) } } });
  assert.deepEqual(await (await recordMemberActivity(activity("play"), broken)).json(), { counting: true });
});

test("admin follow-up sums the last 28 days of cohorts with D1 counts", async () => {
  const today = Math.floor(NOW / DAY);
  const date = (daysAgo) => new Date((today - daysAgo) * DAY).toISOString().slice(0, 10);
  const store = storage({
    [MEMBER_ACTIVITY_STORAGE_KEY]: {
      kind: "member-activity",
      since: "2026-11-01",
      cohorts: { [date(0)]: { returned: 0, played: 1 }, [date(27)]: { returned: 2, played: 1 }, [date(28)]: { returned: 9, played: 9 } },
      marks: {},
    },
  });
  const environment = env({ store });
  assert.deepEqual(await memberFollowUp(environment, NOW), {
    windowDays: 28, countingSince: "2026-11-01", joined: 5, returned: 2, played: 2, answered: 2,
  });
  const joinedQuery = environment.queries.find(query => query.sql.includes("FROM users WHERE role = 'USER'"));
  assert.deepEqual(joinedQuery.values, [`${date(27)}T00:00:00.000Z`]);

  const unavailable = env({ extra: { BATTLE_ROOMS: undefined } });
  const result = await memberFollowUp(unavailable, NOW);
  assert.equal(result.returned, null);
  assert.equal(result.played, null);
  assert.equal(result.countingSince, null);
  const failing = env({ extra: { BATTLE_ROOMS: { idFromName: (name) => name, get: () => ({ fetch: async () => new Response("no", { status: 500 }) }) } } });
  assert.equal((await memberFollowUp(failing, NOW)).returned, null);
});

test("follow-up route needs an administrator and the activity route needs a session", async () => {
  const adminRequest = new Request("https://api.riddlearabia.com/api/admin/member-follow-up", {
    headers: { cookie: `__Host-jakh_session=${SESSION_TOKEN}`, "cf-connecting-ip": "203.0.113.90" },
  });
  await assert.rejects(adminMemberFollowUp(adminRequest, env({ role: "USER" })), (error) => error.status === 403);
  const response = await handler.fetch(adminRequest, env({ role: "ADMIN" }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).windowDays, 28);

  const anonymous = new Request("https://api.riddlearabia.com/api/user/activity", {
    method: "POST",
    headers: { origin: "https://riddlearabia.com", "content-type": "application/json", "cf-connecting-ip": "203.0.113.90" },
    body: JSON.stringify({ kind: "visit" }),
  });
  assert.equal((await handler.fetch(anonymous, env())).status, 401);
});
