import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { compareStaticApiEvidence, verifyStaticApiRelease } from "./static-api-release-gate.mjs";
import { loadProductionQuarantine } from "./publication-quarantine.mjs";

const EXPECTED_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OTHER_COMMIT = "89abcdef0123456789abcdef0123456789abcdef";
const VERSION_A = "11111111-1111-4111-8111-111111111111";
const VERSION_B = "22222222-2222-4222-8222-222222222222";
const quarantine = loadProductionQuarantine();

function deployment({
  commit = EXPECTED_COMMIT,
  schema = "11",
  runId = "987654321",
  message = `JAKH final ${commit} schema ${schema} run ${runId}`,
  versions = [{ version_id: VERSION_A, percentage: 100 }],
} = {}) {
  return {
    id: "deployment-verified",
    annotations: { "workers/message": message },
    versions,
  };
}

function health(overrides = {}) {
  return {
    ok: true,
    service: "jakh-api",
    version: "1.5.0",
    workerVersionId: VERSION_A,
    schema: "11",
    targetSchema: "11",
    compatibleSchemas: ["8", "9", "10", "11"],
    features: {
      registration: true,
      accountRecovery: true,
      accountDeletion: true,
      contentStudio: true,
      adminMfa: true,
      agentKeys: true,
      timedSuspensions: true,
    },
    contentPublication: {
      state: "safety-quarantine-active",
      quarantinedCategories: [...quarantine.categorySlugs],
      quarantinedQuestions: quarantine.manifest.totalCards,
      publicQuestions: 3_398,
      manifestSha256: quarantine.policySha256,
    },
    ...overrides,
  };
}

function verify(overrides = {}) {
  return verifyStaticApiRelease({
    deployment: deployment(),
    health: health(),
    httpStatus: "200",
    expectedCommit: EXPECTED_COMMIT,
    expectedSchema: "11",
    ...overrides,
  });
}

test("accepts one 100% Worker with the exact final message and schema-11 health", () => {
  const result = verify();
  assert.deepEqual(result.errors, []);
  assert.equal(result.evidence.activeVersion, VERSION_A);
  assert.equal(result.evidence.apiReleaseRunId, "987654321");
});

test("rejects an active API deployed from a different source commit", () => {
  const result = verify({ deployment: deployment({ commit: OTHER_COMMIT }) });
  assert.match(result.errors.join("\n"), /source commit was .* expected/u);
});

test("rejects the wrong deployment or live health schema", () => {
  const wrongMessageSchema = verify({ deployment: deployment({ schema: "7" }) });
  assert.match(wrongMessageSchema.errors.join("\n"), /deployment schema was 7, expected 11/u);

  const wrongHealthSchema = verify({ health: health({ schema: "7" }) });
  assert.match(wrongHealthSchema.errors.join("\n"), /health schema was 7, expected 11/u);
});

test("rejects split traffic even when the release message and health are otherwise valid", () => {
  const result = verify({
    deployment: deployment({
      versions: [
        { version_id: VERSION_A, percentage: 90 },
        { version_id: VERSION_B, percentage: 10 },
      ],
    }),
  });
  assert.match(result.errors.join("\n"), /exactly one active Worker version serving 100%/u);
});

test("binds health to Wrangler and rejects API identity drift across a static release", () => {
  assert.match(
    verify({ health: health({ workerVersionId: VERSION_B }) }).errors.join("\n"),
    /health Worker version/u,
  );
  const before = {
    result: "verified",
    checkedAt: "before",
    expectedCommit: EXPECTED_COMMIT,
    expectedSchema: "11",
    activeVersion: VERSION_A,
    deploymentId: "deployment-verified",
    deploymentMessage: `JAKH final ${EXPECTED_COMMIT} schema 11 run 987654321`,
    apiReleaseRunId: "987654321",
    health: health(),
  };
  assert.deepEqual(compareStaticApiEvidence(before, { ...before, checkedAt: "after" }).errors, []);
  const changed = compareStaticApiEvidence(before, {
    ...before,
    checkedAt: "after",
    activeVersion: VERSION_B,
    health: health({ workerVersionId: VERSION_B }),
  });
  assert.match(changed.errors.join("\n"), /activeVersion changed/u);
});

test("rejects malformed or inexact deployment messages", () => {
  const malformedMessages = [
    `JAKH final ${EXPECTED_COMMIT} schema 11`,
    `JAKH final ${EXPECTED_COMMIT.slice(0, 12)} schema 11 run 987654321`,
    `prefix JAKH final ${EXPECTED_COMMIT} schema 11 run 987654321`,
    `JAKH final ${EXPECTED_COMMIT} schema 11 run release-987654321`,
    `JAKH compatibility ${EXPECTED_COMMIT} target schema 11 run 987654321`,
  ];
  for (const message of malformedMessages) {
    const result = verify({ deployment: deployment({ message }) });
    assert.match(result.errors.join("\n"), /must exactly match/u, message);
  }
});

test("rejects unhealthy or partially ready schema-11 responses", () => {
  assert.match(
    verify({ httpStatus: "503" }).errors.join("\n"),
    /HTTP status was 503/u,
  );
  assert.match(
    verify({ health: health({ features: { registration: true, accountRecovery: true, accountDeletion: false, contentStudio: true } }) })
      .errors.join("\n"),
    /accountDeletion was not ready/u,
  );
  assert.match(
    verify({ health: health({ contentPublication: { state: "inactive" } }) }).errors.join("\n"),
    /content publication state|question total|manifest SHA-256|quarantined categories/u,
  );
});

test("static workflow builds once, tests that artifact, and gates deployment on live API evidence", async () => {
  const workflow = await readFile(new URL("../.github/workflows/static-site.yml", import.meta.url), "utf8");
  const buildPosition = workflow.indexOf("npm run build:site");
  const browserPosition = workflow.indexOf("npm run test:browser:matrix");
  const accessibilityPosition = workflow.indexOf("npm run test:a11y");
  const routeAuthorityPosition = workflow.indexOf("Verify Cloudflare static-route authority");
  const apiGatePosition = workflow.indexOf("id: api_before");
  const deployPosition = workflow.indexOf("id: deploy");
  const postGatePosition = workflow.indexOf("id: api_after");
  const runtimeMonitorPosition = workflow.indexOf("id: runtime_monitor");

  assert.ok(buildPosition > 0 && buildPosition < browserPosition);
  assert.ok(buildPosition < accessibilityPosition);
  assert.equal(workflow.match(/npm run build:site/gu)?.length, 1);
  assert.match(workflow, /JAKH_SITE_ROOT: \$\{\{ github\.workspace \}\}\/site-worker\/dist/u);
  assert.match(workflow, /JAKH_SITE_MANIFEST: \$\{\{ github\.workspace \}\}\/site-worker\/generated\/site-manifest\.json/u);
  assert.match(workflow, /CLOUDFLARE_API_RELEASE_READ_TOKEN/u);
  assert.match(workflow, /zones\/\$CLOUDFLARE_ROUTE_ZONE_ID\/workers\/routes/u);
  assert.match(workflow, /Grant Zone > Workers Routes: Edit/u);
  assert.ok(apiGatePosition > accessibilityPosition && apiGatePosition < deployPosition);
  assert.ok(routeAuthorityPosition > 0 && routeAuthorityPosition < deployPosition);
  assert.ok(postGatePosition > deployPosition);
  assert.ok(runtimeMonitorPosition > postGatePosition);
  assert.match(workflow, /static-api-release-gate\.mjs verify/gu);
  assert.match(workflow, /--expected-commit "\$GITHUB_SHA" \\\n\s+--expected-schema 11/gu);
  assert.match(workflow, /candidate-artifact-inventory\.json/u);
  assert.match(workflow, /JAKH_MONITOR_RESULT_PATH:.*runtime-monitor\.json/u);
  assert.match(workflow, /steps\.runtime_monitor\.outcome != 'success'/u);
  assert.match(workflow, /domain_cutover:/u);
  assert.match(workflow, /inputs\.domain_cutover != true/u);
  assert.match(workflow, /https:\/\/api\.riddlearabia\.com\/api\/health/u);
  assert.match(workflow, /--legacy-site-origins none/u);
  assert.match(workflow, /JAKH_MONITOR_LEGACY_SITE_ORIGINS: "none"/u);
  assert.match(workflow, /JAKH_MONITOR_SITE_CONTRACT: release-baseline/u);
  assert.doesNotMatch(workflow, /https:\/\/(?:api\.|www\.)?jakh\.net\b/u);
  assert.match(workflow, /API dry-run artifact: inventoried only; it is not evidence of a live API release/u);
  assert.doesNotMatch(workflow, /Cross-artifact release SHA/u);
});

test("no parallel EC2 or nondeterministic artifact path can bypass the guarded release lanes", async () => {
  const workflowDirectory = new URL("../.github/workflows/", import.meta.url);
  const workflowNames = (await readdir(workflowDirectory)).filter((name) => /\.ya?ml$/u.test(name));
  for (const name of workflowNames) {
    const workflow = await readFile(new URL(name, workflowDirectory), "utf8");
    assert.doesNotMatch(workflow, /\bssh(?:-keyscan)?\b|systemctl\s+reload\s+nginx|git\s+pull\s+--ff-only\s+origin\s+main/u, `${name} contains an unmanaged server deployment path`);
  }

  const retiredPaths = [
    "../.github/workflows/deploy.yml",
    "../scripts/build.js",
    "../scripts/generate-sitemap.js",
    "../game.html",
    "../api/src/routes/tts.ts",
    "../nginx/jakh.net.conf",
  ];
  for (const path of retiredPaths) {
    await assert.rejects(
      readFile(new URL(path, import.meta.url)),
      (error) => error?.code === "ENOENT",
      `${path} must remain outside the production release tree`,
    );
  }

  const rootPackage = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(rootPackage.scripts?.build, undefined, "the retired EC2 builder must not become the default production build");
  assert.equal(rootPackage.devDependencies?.esbuild, undefined, "unreviewed esbuild must not enter the release dependency graph");
});
