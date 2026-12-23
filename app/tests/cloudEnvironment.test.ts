import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildFailureReason, canEditEnvironment, cloudEnvironmentWords, environmentBadgeSummary, environmentFailedWarning,
  idleWord, isDefaultEnvironment, parseCloudEnvironment, parseRunPower, recipeProblem, runEnvironmentSummary,
  templateDetailLine, templateStatus,
} from "../src/model/cloudEnvironment.ts";

const PROJECT = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const BUILD = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c";
const USER = "2e3d4c5b-6a7f-4e8d-9c0b-1a2f3e4d5c6b";
const RUN = "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";

const sampleAnswer = (patch: Record<string, unknown> = {}) => ({
  environment: {
    project: PROJECT,
    installSteps: ["npm ci", "npm run build"],
    envNames: ["DATABASE_URL", "STRIPE_TEST_KEY"],
    missingNames: ["STRIPE_TEST_KEY"],
    services: ["postgres", "redis"],
    idleSleepMinutes: 15,
    idleSleepDefault: false,
    suggested: {
      installSteps: ["npm ci"],
      envNames: ["DATABASE_URL"],
      services: ["postgres"],
      at: "2026-12-20T12:00:00Z",
    },
    updatedBy: USER,
    updatedByName: "Ada",
    updatedAt: "2026-12-20T14:00:00Z",
    template: {
      build: BUILD,
      sizeBytes: 1_500_000_000,
      expiresAt: "2026-12-27T14:00:00Z",
      stepSeconds: [18, 42],
      builtBy: USER,
      builtByName: "Ada",
      builtAt: "2026-12-20T14:05:00Z",
      costMilli: 12_500,
      usable: true,
      stale: false,
    },
    lastBuild: null,
    templatesAvailable: true,
    sleepAvailable: true,
    ...patch,
  },
});

test("parseCloudEnvironment reads the server's exact contract and drops malformed items", () => {
  const env = parseCloudEnvironment(sampleAnswer({
    installSteps: ["npm ci", "bad && step", "npm run build"],
    envNames: ["DATABASE_URL", "bad-name", "REDIS_URL"],
    services: ["postgres", "sqlite", "redis"],
  }));
  assert.equal(env.project, PROJECT);
  assert.deepEqual(env.installSteps, ["npm ci", "npm run build"]);
  assert.deepEqual(env.envNames, ["DATABASE_URL", "REDIS_URL"]);
  assert.deepEqual(env.missingNames, ["STRIPE_TEST_KEY"]);
  assert.deepEqual(env.services, ["postgres", "redis"]);
  assert.equal(env.idleSleepMinutes, 15);
  assert.equal(env.idleSleepDefault, false);
  assert.deepEqual(env.template?.stepSeconds, [18, 42]);
  assert.equal(env.template?.usable, true);
  assert.equal(env.suggested?.installSteps[0], "npm ci");
  assert.equal(env.templatesAvailable, true);
  assert.equal(env.sleepAvailable, true);
  assert.equal(isDefaultEnvironment(env), false);
  assert.throws(() => parseCloudEnvironment({}), { reason: "invalid_answer" });
  assert.throws(() => parseCloudEnvironment({ environment: { project: "bad" } }), { reason: "invalid_answer" });
});

test("recipeProblem enforces exact server bounds for steps, variable names, services and idle minutes", () => {
  assert.equal(recipeProblem({ installSteps: ["npm ci"], envNames: ["DATABASE_URL"], services: ["postgres"], idleSleepMinutes: 15 }), null);
  assert.equal(recipeProblem({ installSteps: [], envNames: [], services: [], idleSleepMinutes: null }), null);
  assert.equal(recipeProblem({ installSteps: [], envNames: [], services: [], idleSleepMinutes: 0 }), null);
  assert.ok(recipeProblem({ installSteps: ["npm ci && id"], envNames: [], services: [] }));
  assert.ok(recipeProblem({ installSteps: ["npm ci", "npm ci"], envNames: [], services: [] }));
  assert.ok(recipeProblem({ installSteps: Array.from({ length: 9 }, (_, i) => `echo s${i}`), envNames: [], services: [] }));
  assert.ok(recipeProblem({ installSteps: [], envNames: ["lowercase"], services: [] }));
  assert.ok(recipeProblem({ installSteps: [], envNames: ["A", "A"], services: [] }));
  assert.ok(recipeProblem({ installSteps: [], envNames: Array.from({ length: 51 }, (_, i) => `V_${i}`), services: [] }));
  assert.ok(recipeProblem({ installSteps: [], envNames: [], services: [], idleSleepMinutes: 4 }));
  assert.ok(recipeProblem({ installSteps: [], envNames: [], services: [], idleSleepMinutes: 121 }));
});

test("only the team owner may edit, and default detection checks all four fields", () => {
  assert.equal(canEditEnvironment("owner"), true);
  assert.equal(canEditEnvironment("editor"), false);
  assert.equal(canEditEnvironment("commenter"), false);
  assert.equal(canEditEnvironment("viewer"), false);

  const empty = parseCloudEnvironment(sampleAnswer({
    installSteps: [],
    envNames: [],
    services: [],
    idleSleepMinutes: 10,
    idleSleepDefault: true,
    template: null,
  }));
  assert.equal(isDefaultEnvironment(empty), true);
  assert.equal(idleWord(0), "Never");
  assert.equal(idleWord(10, true), "After 10 idle minutes (default)");
  assert.equal(idleWord(60), "After 1 idle hour");
  assert.equal(idleWord(120), "After 2 idle hours");
});

test("failed template builds produce clear warnings for Settings and New request", () => {
  const failed = parseCloudEnvironment(sampleAnswer({
    template: null,
    lastBuild: {
      build: BUILD,
      state: "failed",
      failure: "install_failed",
      failedStep: 2,
      startedBy: USER,
      startedByName: "Ada",
      startedAt: "2026-12-20T15:00:00Z",
      finishedAt: "2026-12-20T15:02:00Z",
      costMilli: 3_200,
    },
  }));
  assert.deepEqual(templateStatus(failed), { tone: "failed", word: "Build failed" });
  assert.equal(buildFailureReason(failed.lastBuild!), "Install step 2 failed");
  assert.match(templateDetailLine(failed), /Install step 2 failed/);
  const warning = environmentFailedWarning(failed, "acme-web");
  assert.ok(warning);
  assert.match(warning!, /acme-web/);
  assert.match(warning!, /Install step 2 failed/);
  assert.equal(environmentBadgeSummary(failed), "Build failed · installs from scratch");

  // Healthy template produces no New request warning.
  const healthy = parseCloudEnvironment(sampleAnswer());
  assert.equal(environmentFailedWarning(healthy, "acme-web"), null);
  assert.deepEqual(templateStatus(healthy), { tone: "review", word: "Ready" });
  assert.match(environmentBadgeSummary(healthy), /Template ready/);
});

test("parseRunPower and runEnvironmentSummary link a cloud run to its project environment", () => {
  const power = parseRunPower({
    power: {
      run: RUN,
      power: "awake",
      sleepCapable: true,
      previewAvailable: false,
      awakeSeconds: 185,
      timeoutSeconds: 3600,
      sessions: 1,
      fromTemplate: true,
      idleSleepMinutes: 15,
      costMilli: null,
      canWake: false,
    },
  });
  assert.equal(power.run, RUN);
  assert.equal(power.fromTemplate, true);
  const env = parseCloudEnvironment(sampleAnswer());
  assert.match(runEnvironmentSummary(power, env)!, /Started from template/);
  assert.match(runEnvironmentSummary({ ...power, fromTemplate: false }, env)!, /Installed from scratch/);
  assert.equal(cloudEnvironmentWords({ reason: "cloud_owner_only" }), "Only the team’s owner can change this project’s cloud environment.");
  assert.equal(cloudEnvironmentWords({ reason: "cloud_not_enabled" }), "Cloud runs aren’t turned on for this project yet.");
});
