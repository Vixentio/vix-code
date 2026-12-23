import assert from "node:assert/strict";
import { test } from "node:test";

import { cloudEnvKey, createCloudEnvironment, emptyCloudEnvironment, type CloudEnvironmentState } from "../src/cloudEnvironmentStore.ts";
import type { AccountSummary } from "../src/ipc.ts";

const SHARE = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const PROJECT = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const RUN = "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";
const account: AccountSummary = { signedIn: true, userId: "u-1", email: "ada@example.test" };

function harness(answer: (action: string, body: Record<string, unknown>) => unknown | Promise<unknown>) {
  const calls: { action: string; body: Record<string, unknown> }[] = [];
  let state: { cloudEnvironment: CloudEnvironmentState; account: AccountSummary | null } = {
    cloudEnvironment: emptyCloudEnvironment,
    account,
  };
  let ops = 0;
  let clock = 1_000;
  const controls = createCloudEnvironment(
    {
      sharing: async (action, body) => {
        calls.push({ action, body });
        return answer(action, body);
      },
      newID: () => `11111111-1111-4111-8111-00000000000${++ops}`,
      now: () => clock,
    },
    () => state,
    (change) => { state = { ...state, cloudEnvironment: { ...state.cloudEnvironment, ...change } }; },
  );
  return {
    controls,
    calls,
    entry: () => state.cloudEnvironment.projects[cloudEnvKey(SHARE, PROJECT)],
    run: () => state.cloudEnvironment.runs[RUN],
    tick: (ms: number) => { clock += ms; },
  };
}

const envReply = (patch: Record<string, unknown> = {}) => ({
  environment: {
    project: PROJECT,
    installSteps: ["npm ci"],
    envNames: ["DATABASE_URL"],
    missingNames: [],
    services: ["postgres"],
    idleSleepMinutes: 15,
    idleSleepDefault: false,
    suggested: null,
    updatedBy: null,
    updatedAt: null,
    template: null,
    lastBuild: null,
    templatesAvailable: true,
    sleepAvailable: true,
    ...patch,
  },
});

test("load reads a project's cloud environment and caches it while fresh", async () => {
  const h = harness(() => envReply());
  await h.controls.load(SHARE, PROJECT);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0], { action: "cloudEnvironmentRead", body: { share: SHARE, project: PROJECT } });
  assert.deepEqual(h.entry()?.env?.installSteps, ["npm ci"]);
  await h.controls.load(SHARE, PROJECT);
  assert.equal(h.calls.length, 1, "cached while fresh");
  h.tick(40_000);
  await h.controls.load(SHARE, PROJECT);
  assert.equal(h.calls.length, 2, "reloaded after stale");
});

test("save validates locally, sends exact fields, and reset sends empty defaults", async () => {
  const h = harness((action, body) => {
    if (action === "cloudEnvironmentSet") {
      return envReply({
        installSteps: body.installSteps,
        envNames: body.envNames,
        services: body.services,
        idleSleepMinutes: body.idleSleepMinutes ?? 10,
        idleSleepDefault: body.idleSleepMinutes === null,
      });
    }
    return envReply();
  });

  // Invalid step stopped before calling the server.
  const bad = await h.controls.save(SHARE, PROJECT, {
    installSteps: ["npm ci && id"],
    envNames: [],
    services: [],
    idleSleepMinutes: null,
  });
  assert.equal(bad, false);
  assert.equal(h.calls.length, 0);
  assert.match(h.entry()?.problem ?? "", /plain words/);

  const ok = await h.controls.save(SHARE, PROJECT, {
    installSteps: ["npm ci", "npm run build"],
    envNames: ["DATABASE_URL"],
    services: ["postgres"],
    idleSleepMinutes: 30,
  });
  assert.equal(ok, true);
  assert.deepEqual(h.calls[0], {
    action: "cloudEnvironmentSet",
    body: {
      share: SHARE,
      project: PROJECT,
      installSteps: ["npm ci", "npm run build"],
      envNames: ["DATABASE_URL"],
      services: ["postgres"],
      idleSleepMinutes: 30,
    },
  });
  assert.equal(h.entry()?.notice, "Saved.");

  const resetOk = await h.controls.reset(SHARE, PROJECT);
  assert.equal(resetOk, true);
  assert.deepEqual(h.calls[1], {
    action: "cloudEnvironmentSet",
    body: {
      share: SHARE,
      project: PROJECT,
      installSteps: [],
      envNames: [],
      services: [],
      idleSleepMinutes: null,
    },
  });
  assert.equal(h.entry()?.env?.idleSleepDefault, true);
  assert.equal(h.entry()?.notice, "Reset to default.");
});

test("buildTemplate reuses the same operation id on retry after failure and refreshes after success", async () => {
  let fail = true;
  const h = harness(() => {
    if (fail) throw { reason: "server" };
    return envReply({
      lastBuild: { build: RUN, state: "building", failure: null, failedStep: null, startedAt: "2026-12-20T15:00:00Z" },
    });
  });
  assert.equal(await h.controls.buildTemplate(SHARE, PROJECT), false);
  const firstOp = h.calls[0]!.body.operation;
  fail = false;
  assert.equal(await h.controls.buildTemplate(SHARE, PROJECT), true);
  assert.equal(h.calls[1]!.body.operation, firstOp, "same operation id on retry");
  assert.equal(h.entry()?.env?.lastBuild?.state, "building");
  assert.equal(h.entry()?.buildOperation, null);
});

test("handles non-owner refusal, cloud_not_enabled, older server and loadRunPower", async () => {
  const h = harness((action) => {
    if (action === "cloudEnvironmentSet") throw { reason: "cloud_owner_only" };
    if (action === "cloudEnvironmentRead") throw { reason: "cloud_not_enabled" };
    if (action === "cloudRunPowerRead") {
      return {
        power: { run: RUN, power: "awake", sleepCapable: true, previewAvailable: false, awakeSeconds: 60, timeoutSeconds: 3600, sessions: 1, fromTemplate: true },
      };
    }
    return {};
  });
  await h.controls.load(SHARE, PROJECT);
  assert.equal(h.entry()?.disabled, true);
  assert.equal(await h.controls.save(SHARE, PROJECT, { installSteps: [], envNames: [], services: [], idleSleepMinutes: null }), false);
  assert.equal(h.entry()?.problem, "Only the team’s owner can change this project’s cloud environment.");
  await h.controls.loadRunPower(RUN);
  assert.equal(h.run()?.power?.fromTemplate, true);

  const old = harness(() => { throw { reason: "unknown_action" }; });
  await old.controls.load(SHARE, PROJECT);
  assert.equal(old.entry()?.unavailable, true);
});
