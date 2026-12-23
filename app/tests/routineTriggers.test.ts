import assert from "node:assert/strict";
import { test } from "node:test";

import {
  deliveryOutcomeWord, deliveryTone, eventTriggerConfigBody, eventTriggerProblem, eventTriggerRights,
  parseOneTimeSecret, parseProjectTriggers, triggerFilterSummary, triggerPausedLine, webhookCurlExample,
  webhookEndpoint,
} from "../src/model/routineTriggers.ts";

const SHARE = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const PROJECT = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";
const T1 = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c";
const T2 = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3d";
const E1 = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const ME = "2e3d4c5b-6a7f-4e8d-9c0b-1a2f3e4d5c6b";
const OTHER = "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";

test("parseProjectTriggers reads event triggers, deliveries, repository and webhookBase", () => {
  const list = parseProjectTriggers({
    repository: "acme/web",
    canEdit: true,
    canAutoStart: false,
    webhookBase: "https://api.vixentio.test/functions/v1/routine-webhook/",
    triggers: [
      { id: T1, kind: "github_issue", enabled: true, owner: ME, ownerName: "Ada", config: { label: "vixentio", mentions: true }, today: { made: 2, skipped: 1 } },
      { id: T2, kind: "webhook", enabled: false, owner: OTHER, ownerName: "Mira", hasSecret: true, pausedBy: ME, pausedByName: "Ada", config: { title: "Deploy alert", brief: "Check deploy." } },
      // Schedule routines are ignored in the event triggers list.
      { id: E1, kind: "schedule", enabled: true, owner: ME, config: { cadence: "daily", hour: 9, title: "Sweep", brief: "x" } },
    ],
    events: [
      { id: E1, trigger: T1, kind: "github_issue", outcome: "refused", code: "trigger_actor_not_linked", source: { label: "#42" }, at: "2026-12-20T10:00:00Z" },
    ],
  }, SHARE, PROJECT);

  assert.equal(list.repository, "acme/web");
  assert.equal(list.webhookBase, "https://api.vixentio.test/functions/v1/routine-webhook");
  assert.equal(list.triggers.length, 2);
  assert.equal(triggerFilterSummary(list.triggers[0]!), "Issues labeled vixentio, and @vixentio comments");
  assert.equal(triggerPausedLine(list.triggers[1]!), "Paused by Ada");
  assert.equal(list.deliveries.length, 1);
  assert.equal(deliveryOutcomeWord(list.deliveries[0]!), "Skipped: trigger actor not linked");
  assert.equal(deliveryTone(list.deliveries[0]!), "waiting");
  assert.equal(webhookEndpoint(list.webhookBase, T2), `https://api.vixentio.test/functions/v1/routine-webhook/${T2}`);
  assert.match(webhookCurlExample(`https://api.vixentio.test/functions/v1/routine-webhook/${T2}`), /\$VIXENTIO_ROUTINE_SECRET/);
});

test("eventTriggerProblem enforces GitHub repository requirement and server config rules", () => {
  assert.ok(eventTriggerProblem({ kind: "github_issue", config: { label: "vixentio", mentions: true } }, null));
  assert.equal(eventTriggerProblem({ kind: "github_issue", config: { label: "vixentio", mentions: true } }, "acme/web"), null);
  assert.ok(eventTriggerProblem({ kind: "github_issue", config: { label: "  ", mentions: true } }, "acme/web"));
  assert.ok(eventTriggerProblem({ kind: "github_issue", config: { label: "a".repeat(51), mentions: true } }, "acme/web"));
  assert.equal(eventTriggerProblem({ kind: "ci_failure", config: { branches: "pull_requests" } }, "acme/web"), null);
  assert.equal(eventTriggerProblem({ kind: "review_comments", config: { includeComments: true } }, "acme/web"), null);
  // Webhooks do not need a GitHub repository.
  assert.equal(eventTriggerProblem({ kind: "webhook", config: { title: "Alert", brief: "Investigate." } }, null), null);
  assert.ok(eventTriggerProblem({ kind: "webhook", config: { title: "  ", brief: "Investigate." } }, null));
  assert.ok(eventTriggerProblem({ kind: "webhook", config: { title: "Alert", brief: "  " } }, null));
  assert.deepEqual(
    eventTriggerConfigBody({ kind: "github_issue", config: { label: " vixentio ", mentions: false } }),
    { label: "vixentio", mentions: false },
  );
});

test("parseOneTimeSecret only accepts the exact 47-character vxr_ server format", () => {
  const good = `vxr_${"A".repeat(43)}`;
  assert.equal(parseOneTimeSecret({ secret: good }), good);
  assert.equal(parseOneTimeSecret({ secret: "vxr_short" }), null);
  assert.equal(parseOneTimeSecret({ secret: "other_prefix" }), null);
  assert.equal(parseOneTimeSecret({}), null);
});

test("eventTriggerRights enforces viewer, editor, owner and autoStart boundaries", () => {
  const list = parseProjectTriggers({
    repository: "acme/web",
    canEdit: true,
    triggers: [
      { id: T1, kind: "github_issue", enabled: true, owner: ME, config: { label: "vixentio", mentions: true } },
      { id: T2, kind: "webhook", enabled: true, owner: OTHER, config: { title: "Alert", brief: "Check." } },
    ],
    events: [],
  }, SHARE, PROJECT);
  const mine = list.triggers[0]!;
  const theirs = list.triggers[1]!;

  // Viewer cannot edit anything.
  assert.equal(eventTriggerRights(mine, "viewer", ME, false).canEdit, false);
  assert.equal(eventTriggerRights(mine, "viewer", ME, false).canPause, false);
  // Owner of trigger can edit, pause, delete.
  assert.equal(eventTriggerRights(mine, "editor", ME, true).canEdit, true);
  assert.equal(eventTriggerRights(mine, "editor", ME, true).canPause, true);
  // Editor who doesn't own a webhook can still pause it (routine_pause), but cannot edit/rotate/delete.
  const otherWebhook = eventTriggerRights(theirs, "editor", ME, true);
  assert.equal(otherWebhook.canPause, true);
  assert.equal(otherWebhook.canEdit, false);
  assert.equal(otherWebhook.canRotateSecret, false);
  // Team owner can edit, rotate, delete anyone's trigger.
  const teamOwner = eventTriggerRights(theirs, "owner", ME, true);
  assert.equal(teamOwner.canEdit, true);
  assert.equal(teamOwner.canRotateSecret, true);
  // Auto-start trigger cannot be edited or resumed from Vix Code.
  const autoRights = eventTriggerRights({ ...theirs, autoStart: { target: "cloud", capMilli: 200_000, playbookTitle: "" } }, "owner", ME, true);
  assert.equal(autoRights.canEdit, false);
  assert.equal(autoRights.canRotateSecret, true);
  assert.equal(autoRights.canDelete, true);
});
