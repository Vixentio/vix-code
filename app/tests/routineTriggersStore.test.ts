import assert from "node:assert/strict";
import { test } from "node:test";

import type { AccountSummary } from "../src/ipc.ts";
import {
  createRoutineTriggers, emptyRoutineTriggers, triggersKey, type RoutineTriggersState,
} from "../src/routineTriggersStore.ts";

const SHARE = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const PROJECT = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const T1 = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c";
const SECRET = `vxr_${"a".repeat(43)}`;
const account: AccountSummary = { signedIn: true, userId: "u-1", email: "ada@example.test" };

function harness(answer: (action: string, body: Record<string, unknown>) => unknown | Promise<unknown>) {
  const calls: { action: string; body: Record<string, unknown> }[] = [];
  let state: { routineTriggers: RoutineTriggersState; account: AccountSummary | null } = {
    routineTriggers: emptyRoutineTriggers,
    account,
  };
  const controls = createRoutineTriggers(
    {
      sharing: async (action, body) => {
        calls.push({ action, body });
        return answer(action, body);
      },
      newID: () => T1,
      now: () => 5_000,
    },
    () => state,
    (change) => { state = { ...state, routineTriggers: { ...state.routineTriggers, ...change } }; },
  );
  return {
    controls,
    calls,
    state: () => state.routineTriggers,
    entry: () => state.routineTriggers.projects[triggersKey(SHARE, PROJECT)],
  };
}

test("creating a webhook captures its one-time secret in memory and clearSecret wipes it", async () => {
  const h = harness((action) => {
    if (action === "triggerList") {
      return {
        repository: "acme/web",
        canEdit: true,
        webhookBase: "https://api.vixentio.test/functions/v1/routine-webhook",
        triggers: [{ id: T1, kind: "webhook", enabled: true, owner: "u-1", hasSecret: true, config: { title: "Deploy alert", brief: "Investigate." } }],
        events: [],
      };
    }
    if (action === "triggerSet") {
      return {
        trigger: { id: T1, kind: "webhook", enabled: true, config: { title: "Deploy alert", brief: "Investigate." } },
        secret: SECRET,
        webhookBase: "https://api.vixentio.test/functions/v1/routine-webhook",
      };
    }
    return {};
  });

  const saved = await h.controls.save(SHARE, PROJECT, { kind: "webhook", config: { title: "Deploy alert", brief: "Investigate." } }, null);
  assert.equal(saved, true);
  assert.equal(h.state().secretReveal?.secret, SECRET);
  assert.equal(h.state().secretReveal?.endpoint, `https://api.vixentio.test/functions/v1/routine-webhook/${T1}`);
  h.controls.clearSecret();
  assert.equal(h.state().secretReveal, null);
});

test("pausing a webhook uses routinePause while pausing a GitHub trigger uses triggerSet with enabled=false", async () => {
  const h = harness((action) => {
    if (action === "triggerList") {
      return {
        repository: "acme/web",
        canEdit: true,
        triggers: [
          { id: T1, kind: "github_issue", enabled: true, owner: "u-1", config: { label: "vixentio", mentions: true } },
        ],
        events: [],
      };
    }
    return { trigger: { id: T1, kind: "github_issue", enabled: false, config: { label: "vixentio", mentions: true } } };
  });

  await h.controls.load(SHARE, PROJECT);
  const gh = h.entry()!.data!.triggers[0]!;
  await h.controls.pause(SHARE, PROJECT, gh);
  assert.equal(h.calls[1]?.action, "triggerSet");
  assert.equal(h.calls[1]?.body.enabled, false);

  await h.controls.pause(SHARE, PROJECT, { ...gh, kind: "webhook", config: { title: "Alert", brief: "x" } });
  assert.equal(h.calls[3]?.action, "routinePause");
  assert.deepEqual(h.calls[3]?.body, { routine: T1 });
});

test("rotateSecret reveals the new secret once and delete removes the trigger", async () => {
  const h = harness((action) => {
    if (action === "triggerList") {
      return {
        repository: "acme/web",
        canEdit: true,
        webhookBase: "https://api.vixentio.test/functions/v1/routine-webhook",
        triggers: [{ id: T1, kind: "webhook", enabled: true, owner: "u-1", hasSecret: true, config: { title: "Alert", brief: "x" } }],
        events: [],
      };
    }
    if (action === "routineWebhookRotate") {
      return {
        trigger: { id: T1, kind: "webhook", enabled: true, hasSecret: true, config: { title: "Alert", brief: "x" } },
        secret: SECRET,
        webhookBase: "https://api.vixentio.test/functions/v1/routine-webhook",
      };
    }
    return { deleted: true };
  });

  await h.controls.load(SHARE, PROJECT);
  const webhook = h.entry()!.data!.triggers[0]!;
  assert.equal(await h.controls.rotateSecret(SHARE, PROJECT, webhook), true);
  assert.equal(h.state().secretReveal?.secret, SECRET);

  assert.equal(await h.controls.remove(SHARE, PROJECT, webhook), true);
  assert.equal(h.state().secretReveal, null, "deleting clears any open secret reveal for that trigger");
  assert.ok(h.calls.some((c) => c.action === "triggerDelete" && c.body.trigger === T1));
});
