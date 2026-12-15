import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import handler from "../dist/index.js";
import {
  adminAgentKeys,
  adminAudit,
  adminSecurity,
  adminUsers,
  createAgentKey,
  publishAdminContent,
  revokeAgentKey,
  revokeNonOwnerSessions,
  updateUserBan,
  updateUserRole,
} from "../dist/admin.js";
import { liftExpiredBans } from "../dist/agent-keys.js";

const OWNER_TOKEN = "O".repeat(43);
const ADMIN_TOKEN = "A".repeat(43);
const ORIGIN = "https://riddlearabia.com";
const DAY_MS = 24 * 60 * 60 * 1000;

const tokenHash = (token) => createHash("sha256").update(token).digest("base64url");

async function fixture(t, { stepUp = true } = {}) {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  database.exec("PRAGMA foreign_keys = ON");
  const migrationsDirectory = new URL("../migrations/", import.meta.url);
  const migrations = (await readdir(migrationsDirectory)).filter((name) => /^\d{4}_.+\.sql$/u.test(name)).sort();
  for (const name of migrations) database.exec(await readFile(new URL(name, migrationsDirectory), "utf8"));
  const now = new Date().toISOString();
  const addUser = (id, username, role) => database.prepare(
    `INSERT INTO users (id, username, username_key, email, password_hash, password_salt,
                        password_iterations, role, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'private-hash', 'private-salt', 600000, ?, ?, ?)`,
  ).run(id, username, username, `${username}@example.test`, role, now, now);
  const ids = {
    owner: "00000000-0000-4000-8000-000000000001",
    agent: "00000000-0000-4000-8000-000000000002",
    member: "00000000-0000-4000-8000-000000000003",
    otherAdmin: "00000000-0000-4000-8000-000000000004",
  };
  addUser(ids.owner, "owner", "OWNER");
  addUser(ids.agent, "agent-support", "ADMIN");
  addUser(ids.member, "member", "USER");
  addUser(ids.otherAdmin, "editor", "ADMIN");
  for (const [userId, token] of [[ids.owner, OWNER_TOKEN], [ids.otherAdmin, ADMIN_TOKEN]]) {
    database.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(tokenHash(token), userId, now, new Date(Date.now() + 60 * 60_000).toISOString());
    database.prepare("INSERT INTO admin_totp (user_id, credential_id, secret_ciphertext, enabled_at) VALUES (?, ?, 'ciphertext', ?)")
      .run(userId, `credential-${userId}`, now);
    database.prepare("INSERT INTO admin_mfa_sessions (token_hash, user_id, credential_id, verified_at) VALUES (?, ?, ?, ?)")
      .run(tokenHash(token), userId, `credential-${userId}`, now);
    if (stepUp) {
      database.prepare("INSERT INTO admin_step_ups (token_hash, user_id, verified_at) VALUES (?, ?, ?)")
        .run(tokenHash(token), userId, now);
    }
  }
  const env = {
    PASSWORD_PEPPER: "password-pepper-longer-than-24-characters",
    IP_HASH_SALT: "ip-hash-salt-longer-than-24-characters",
    ALLOWED_ORIGINS: ORIGIN,
    STATIC_ORIGIN: ORIGIN,
    BATTLE_ROOMS: {},
    PASSWORD_HASHERS: {},
    DB: {
      prepare(sql) {
        const statement = database.prepare(sql);
        return {
          values: [],
          bind(...values) { this.values = values; return this; },
          async first() { return statement.get(...this.values) || null; },
          async all() { return { results: statement.all(...this.values), success: true }; },
          async run() { return { meta: statement.run(...this.values), success: true }; },
        };
      },
      async batch(statements) {
        database.exec("BEGIN");
        try {
          const results = [];
          for (const statement of statements) results.push(await statement.run());
          database.exec("COMMIT");
          return results;
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      },
    },
  };
  return { database, env, ids };
}

function ownerRequest(path, method = "GET", body) {
  return new Request(`https://api.riddlearabia.com${path}`, {
    method,
    headers: {
      cookie: `__Host-jakh_session=${OWNER_TOKEN}`,
      origin: ORIGIN,
      "cf-connecting-ip": "203.0.113.10",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function adminRequest(path, method = "GET", body) {
  return new Request(`https://api.riddlearabia.com${path}`, {
    method,
    headers: {
      cookie: `__Host-jakh_session=${ADMIN_TOKEN}`,
      origin: ORIGIN,
      "cf-connecting-ip": "203.0.113.11",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function agentRequest(key, path, method = "GET", body, extraHeaders = {}) {
  return new Request(`https://api.riddlearabia.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      "cf-connecting-ip": "198.51.100.20",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...extraHeaders,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function createKey(env, ids, scopes, extra = {}) {
  const response = await createAgentKey(
    ownerRequest("/api/admin/agent-keys", "POST", { userId: ids.agent, label: "Support agent", scopes, ...extra }),
    env,
  );
  assert.equal(response.status, 201);
  return response.json();
}

const code = (expected, status) => (error) => error?.code === expected && (status === undefined || error.status === status);

test("the owner creates a key that is shown once and stored only as a hash", async (t) => {
  const { database, env, ids } = await fixture(t);
  const created = await createKey(env, ids, ["users:read", "users:ban", "users:read"]);
  assert.match(created.key, /^ra_agent_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/u);
  assert.deepEqual(created.scopes, ["users:ban", "users:read"]);
  const stored = database.prepare("SELECT * FROM admin_agent_keys").get();
  assert.equal(stored.user_id, ids.agent);
  assert.equal(stored.created_by, ids.owner);
  assert.doesNotMatch(JSON.stringify(stored), new RegExp(created.key.slice(-43)));
  const audit = database.prepare("SELECT action, detail FROM admin_audit_log").all();
  assert.deepEqual(audit.map((row) => row.action), ["agent_key.created"]);
  assert.doesNotMatch(audit[0].detail, new RegExp(created.key.slice(-43)));
  const expiresInDays = (Date.parse(created.expiresAt) - Date.now()) / DAY_MS;
  assert.ok(expiresInDays > 29.9 && expiresInDays <= 30);

  const listed = await (await adminAgentKeys(ownerRequest("/api/admin/agent-keys"), env)).json();
  assert.equal(listed.keys.length, 1);
  assert.equal(listed.keys[0].active, true);
  assert.equal(listed.keys[0].username, "agent-support");
  assert.deepEqual(listed.accounts.map((row) => row.username).sort(), ["agent-support", "editor"]);
  assert.doesNotMatch(JSON.stringify(listed), /secret|private-hash/u);
});

test("only the owner manages keys, with a recent password check, for active admin accounts", async (t) => {
  const { env, ids } = await fixture(t);
  await assert.rejects(adminAgentKeys(adminRequest("/api/admin/agent-keys"), env), code("OWNER_REQUIRED", 403));
  await assert.rejects(
    createAgentKey(ownerRequest("/api/admin/agent-keys", "POST", { userId: ids.member, label: "x", scopes: ["users:read"] }), env),
    code("AGENT_KEY_ACCOUNT_INVALID", 400),
  );
  await assert.rejects(
    createAgentKey(ownerRequest("/api/admin/agent-keys", "POST", { userId: ids.owner, label: "x", scopes: ["users:read"] }), env),
    code("AGENT_KEY_ACCOUNT_INVALID", 400),
  );
  for (const scopes of [[], ["users:write"], ["audit:read"], "users:read"]) {
    await assert.rejects(
      createAgentKey(ownerRequest("/api/admin/agent-keys", "POST", { userId: ids.agent, label: "x", scopes }), env),
      code("AGENT_KEY_SCOPES_INVALID", 400),
    );
  }
  for (const days of [0, 91, 1.5, "30"]) {
    await assert.rejects(
      createAgentKey(ownerRequest("/api/admin/agent-keys", "POST", { userId: ids.agent, label: "x", scopes: ["users:read"], days }), env),
      code("AGENT_KEY_DAYS_INVALID", 400),
    );
  }

  const noStepUp = await fixture(t, { stepUp: false });
  await assert.rejects(
    createAgentKey(ownerRequest("/api/admin/agent-keys", "POST", { userId: noStepUp.ids.agent, label: "x", scopes: ["users:read"] }), noStepUp.env),
    code("STEP_UP_REQUIRED", 401),
  );
});

test("a key reaches only the endpoints its scopes name, and only without a browser origin", async (t) => {
  const { env, ids } = await fixture(t);
  const { key } = await createKey(env, ids, ["users:read"]);

  const listed = await handler.fetch(agentRequest(key, "/api/admin/users"), env);
  assert.equal(listed.status, 200);
  const body = await listed.json();
  assert.ok(body.users.length >= 4);
  assert.ok(body.users.every((row) => row.email === null), "agent accounts never see member emails");

  const fromBrowser = await handler.fetch(agentRequest(key, "/api/admin/users", "GET", undefined, { origin: ORIGIN }), env);
  assert.equal(fromBrowser.status, 403);
  assert.equal((await fromBrowser.json()).code, "AGENT_KEY_ORIGIN");

  const ban = await handler.fetch(agentRequest(key, `/api/admin/users/${ids.member}/ban`, "PATCH", { banned: true, days: 1 }), env);
  assert.equal(ban.status, 403);
  assert.equal((await ban.json()).code, "AGENT_SCOPE_DENIED");

  const overview = await handler.fetch(agentRequest(key, "/api/admin/overview"), env);
  assert.equal(overview.status, 403);
});

test("owner-only and publishing steps are never reachable with a key, whatever its scopes", async (t) => {
  const { env, ids } = await fixture(t);
  const { key } = await createKey(env, ids, [
    "overview:read", "users:read", "users:ban", "feedback:read", "feedback:write", "content:read", "content:write",
  ]);
  const denied = code("AGENT_SCOPE_DENIED", 403);
  await assert.rejects(adminAudit(agentRequest(key, "/api/admin/audit"), env), denied);
  await assert.rejects(adminSecurity(agentRequest(key, "/api/admin/security"), env), denied);
  await assert.rejects(adminAgentKeys(agentRequest(key, "/api/admin/agent-keys"), env), denied);
  await assert.rejects(
    createAgentKey(agentRequest(key, "/api/admin/agent-keys", "POST", { userId: ids.agent, label: "x", scopes: ["users:read"] }), env),
    denied,
  );
  await assert.rejects(
    updateUserRole(agentRequest(key, `/api/admin/users/${ids.member}/role`, "PATCH", { role: "ADMIN" }), env, ids.member),
    denied,
  );
  await assert.rejects(
    publishAdminContent(agentRequest(key, "/api/admin/content/science-001/publish", "POST"), env, "science-001"),
    denied,
  );
  await assert.rejects(
    revokeNonOwnerSessions(agentRequest(key, "/api/admin/security/revoke-non-owner-sessions", "POST"), env),
    denied,
  );
  const autopilot = await handler.fetch(agentRequest(key, "/api/admin/autopilot", "POST", { enabled: false }), env);
  // Autopilot has its own owner and origin checks; a key never gets past them.
  assert.ok([401, 403].includes(autopilot.status));
});

test("an agent suspends members for 1 to 7 days and its actions name the key", async (t) => {
  const { database, env, ids } = await fixture(t);
  const { key, id } = await createKey(env, ids, ["users:ban"]);
  const ban = (body, target = ids.member) => updateUserBan(
    agentRequest(key, `/api/admin/users/${target}/ban`, "PATCH", body),
    env,
    target,
  );

  await assert.rejects(ban({ banned: true }), code("BAN_LENGTH_OWNER_ONLY", 403));
  await assert.rejects(ban({ banned: true, days: 8 }), code("BAN_LENGTH_OWNER_ONLY", 403));
  await assert.rejects(ban({ banned: true, days: 0 }), code("BAN_DAYS_INVALID", 400));
  await assert.rejects(ban({ banned: true, days: 3 }, ids.otherAdmin), code("ADMIN_PROTECTED", 403));
  await assert.rejects(ban({ banned: true, days: 3 }, ids.owner), code("ACCOUNT_PROTECTED", 403));
  await assert.rejects(ban({ banned: true, days: 3 }, ids.agent), code("ACCOUNT_PROTECTED", 403));

  const response = await (await ban({ banned: true, days: 7, reason: "Spam in feedback" })).json();
  assert.equal(response.changed, true);
  const row = database.prepare("SELECT is_banned, banned_until FROM users WHERE id = ?").get(ids.member);
  assert.equal(row.is_banned, 1);
  const days = (Date.parse(row.banned_until) - Date.now()) / DAY_MS;
  assert.ok(days > 6.9 && days <= 7);

  const audit = database.prepare("SELECT actor_user_id, detail FROM admin_audit_log WHERE action = 'user.banned'").get();
  assert.equal(audit.actor_user_id, ids.agent);
  assert.deepEqual(
    { ...JSON.parse(audit.detail), bannedUntil: undefined },
    { from: false, to: true, days: 7, bannedUntil: undefined, reason: "Spam in feedback", agentKeyId: id },
  );

  // A second suspension does not change one already in place.
  assert.equal((await (await ban({ banned: true, days: 1 })).json()).changed, false);
  assert.equal(database.prepare("SELECT banned_until FROM users WHERE id = ?").get(ids.member).banned_until, row.banned_until);

  assert.equal((await (await ban({ banned: false })).json()).changed, true);
  assert.deepEqual(
    { ...database.prepare("SELECT is_banned, banned_until FROM users WHERE id = ?").get(ids.member) },
    { is_banned: 0, banned_until: null },
  );
});

test("suspensions longer than 7 days or with no end date belong to the owner", async (t) => {
  const { database, env, ids } = await fixture(t);
  const ownerBan = (body) => updateUserBan(ownerRequest(`/api/admin/users/${ids.member}/ban`, "PATCH", body), env, ids.member);
  const adminBan = (body) => updateUserBan(adminRequest(`/api/admin/users/${ids.member}/ban`, "PATCH", body), env, ids.member);

  await assert.rejects(adminBan({ banned: true }), code("BAN_LENGTH_OWNER_ONLY", 403));
  await assert.rejects(adminBan({ banned: true, days: 30 }), code("BAN_LENGTH_OWNER_ONLY", 403));

  await ownerBan({ banned: true });
  assert.equal(database.prepare("SELECT banned_until FROM users WHERE id = ?").get(ids.member).banned_until, null);
  await assert.rejects(adminBan({ banned: false }), code("BAN_LIFT_OWNER_ONLY", 403));

  await ownerBan({ banned: false });
  await ownerBan({ banned: true, days: 30 });
  await assert.rejects(adminBan({ banned: false }), code("BAN_LIFT_OWNER_ONLY", 403));
  const { key } = await createKey(env, ids, ["users:ban"]);
  await assert.rejects(
    updateUserBan(agentRequest(key, `/api/admin/users/${ids.member}/ban`, "PATCH", { banned: false }), env, ids.member),
    code("BAN_LIFT_OWNER_ONLY", 403),
  );
  await ownerBan({ banned: false });

  await adminBan({ banned: true, days: 2 });
  assert.equal((await (await adminBan({ banned: false })).json()).changed, true);
});

test("expired suspensions are lifted by the hourly clean-up and at sign-in", async (t) => {
  const { database, env, ids } = await fixture(t);
  const past = new Date(Date.now() - 60_000).toISOString();
  const future = new Date(Date.now() + DAY_MS).toISOString();
  database.prepare("UPDATE users SET is_banned = 1, banned_until = ? WHERE id = ?").run(past, ids.member);
  database.prepare("UPDATE users SET is_banned = 1, banned_until = ? WHERE id = ?").run(future, ids.otherAdmin);
  database.prepare("UPDATE users SET is_banned = 1, banned_until = NULL WHERE id = ?").run(ids.agent);
  await liftExpiredBans(env);
  const state = Object.fromEntries(database.prepare("SELECT id, is_banned FROM users").all().map((row) => [row.id, row.is_banned]));
  assert.equal(state[ids.member], 0);
  assert.equal(state[ids.otherAdmin], 1);
  assert.equal(state[ids.agent], 1);
});

test("revoked, expired, wrong and demoted keys stop working", async (t) => {
  const { database, env, ids } = await fixture(t);
  const invalid = async (key) => {
    const response = await handler.fetch(agentRequest(key, "/api/admin/users"), env);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, "AGENT_KEY_INVALID");
  };

  const first = await createKey(env, ids, ["users:read"]);
  await invalid(`${first.key.slice(0, -1)}${first.key.endsWith("A") ? "B" : "A"}`);
  await invalid("ra_agent_0123456789abcdef_short");

  await revokeAgentKey(ownerRequest(`/api/admin/agent-keys/${first.id}/revoke`, "POST"), env, first.id);
  await invalid(first.key);
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM admin_audit_log WHERE action = 'agent_key.revoked'").get().count,
    1,
  );

  const second = await createKey(env, ids, ["users:read"]);
  database.prepare("UPDATE admin_agent_keys SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1_000).toISOString(), second.id);
  await invalid(second.key);

  const third = await createKey(env, ids, ["users:read"]);
  assert.equal((await handler.fetch(agentRequest(third.key, "/api/admin/users"), env)).status, 200);
  await updateUserRole(ownerRequest(`/api/admin/users/${ids.agent}/role`, "PATCH", { role: "USER" }), env, ids.agent);
  await invalid(third.key);
  assert.notEqual(database.prepare("SELECT revoked_at FROM admin_agent_keys WHERE id = ?").get(third.id).revoked_at, null);
});

test("signing everyone out also switches off every agent key", async (t) => {
  const { database, env, ids } = await fixture(t);
  const { key } = await createKey(env, ids, ["users:read"]);
  const result = await (await revokeNonOwnerSessions(
    ownerRequest("/api/admin/security/revoke-non-owner-sessions", "POST"),
    env,
  )).json();
  assert.equal(result.revokedAgentKeys, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM admin_agent_keys WHERE revoked_at IS NULL").get().count, 0);
  const response = await adminUsers(agentRequest(key, "/api/admin/users"), env).catch((error) => error);
  assert.equal(response.code, "AGENT_KEY_INVALID");
});

test("the users list reports when a suspension ends", async (t) => {
  const { env, ids } = await fixture(t);
  await updateUserBan(ownerRequest(`/api/admin/users/${ids.member}/ban`, "PATCH", { banned: true, days: 5 }), env, ids.member);
  const body = await (await adminUsers(ownerRequest("/api/admin/users"), env)).json();
  const member = body.users.find((row) => row.id === ids.member);
  assert.equal(member.isBanned, 1);
  assert.ok(Date.parse(member.bannedUntil) > Date.now() + 4 * DAY_MS);
});
