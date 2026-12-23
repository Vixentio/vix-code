import assert from "node:assert/strict";
import { test } from "node:test";

import type { PlanContext } from "../src/ipc.ts";
import { createStore, type Ports } from "../src/store.ts";

const SHARE = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const localProject = { id: "p-local", name: "acme-web", root: "/work/acme-web" };

function ports(memory: (body: Record<string, unknown>) => unknown, linked: boolean) {
  const planned: (PlanContext | undefined)[] = [];
  let seq = 1, clock = 1_000;
  const value: Ports = {
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [localProject],
    workList: async () => ({ work: [] }),
    async sharing(action, body) {
      if (action === "teamProjects") {
        return { projects: [{ share: SHARE, project: PROJECT, name: "acme-web", teamTitle: "Acme", role: "editor", ...(linked ? { localProjectIds: ["p-local"] } : {}) }] };
      }
      if (action === "memoryRead") {
        const answer = memory(body);
        if (answer instanceof Error || (answer && typeof answer === "object" && "reason" in answer)) throw answer;
        return answer;
      }
      if (action === "teamMembers") return { members: [] };
      return {};
    },
    planRequest: async (_project, _instruction, context) => {
      planned.push(context);
      throw { reason: "plannerUnreachable", message: "unreachable" };
    },
    start: async () => ({}),
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    newID: () => `bbbbbbbb-bbbb-4bbb-8bbb-${String(seq++).padStart(12, "0")}`,
    now: () => (clock += 100),
  };
  return { value, planned };
}

const saved = { memory: { full: true, counts: { saved: 2, asked: 1 }, items: [
  { id: "6c1d2e3f-4a5b-4c6d-8e7f-000000000001", kind: "rule", text: "Keep commits small", state: "saved", createdAt: "2026-12-19T10:00:00Z" },
  { id: "6c1d2e3f-4a5b-4c6d-8e7f-000000000002", kind: "fact", topic: "location", text: "Webhooks live in the api package", state: "saved",
    anchors: { paths: ["packages/api/webhooks.ts"], components: ["WebhookQueue"] }, createdAt: "2026-12-18T10:00:00Z" },
  { id: "6c1d2e3f-4a5b-4c6d-8e7f-000000000003", kind: "fact", text: "Not decided yet", state: "asked", createdAt: "2026-12-19T11:00:00Z" },
] }, protocol: { capabilities: ["teamMemoryWriteV1"] } };

test("a team project's planner is given the team's saved facts and rules, in words and never paths", async () => {
  const { value, planned } = ports(() => saved, true);
  const store = createStore(value);
  await store.load();
  await store.startRequest(localProject, "Add webhook retries.", "auto");
  const context = planned[0]!;
  assert.equal(context.title, "acme-web");
  assert.match(context.text!, /The team's approved memory for this project:/);
  assert.match(context.text!, /- \[rule\] Keep commits small/);
  assert.match(context.text!, /- \[location\] Webhooks live in the api package \(applies to: WebhookQueue\)/);
  assert.doesNotMatch(context.text!, /Not decided yet|packages\/api/);
  assert.equal("team" in context, false, "the plan isn't billed to the team because of its memory");
});

test("another project, or memory that can't be read, plans as before", async () => {
  const other = ports(() => saved, false);
  const store = createStore(other.value);
  await store.load();
  await store.startRequest(localProject, "Add webhook retries.", "auto");
  assert.equal(other.planned[0], undefined);

  const old = ports(() => ({ reason: "unknown_action" }), true);
  const second = createStore(old.value);
  await second.load();
  await second.startRequest(localProject, "Add webhook retries.", "auto");
  assert.equal(old.planned[0], undefined);
});
