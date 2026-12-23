import assert from "node:assert/strict";
import { test } from "node:test";

import { parseTeamSecrets, secretNameProblem, secretValueProblem, seesSecrets, severalLines, teamSecretWords } from "../src/model/teamSecrets.ts";
import { createTeamSetup, emptyTeamSetup, envKey, type TeamSetupState } from "../src/teamSetupStore.ts";

const SHARE = "50000000-0000-4000-a000-000000000001";
const PROJECT = "60000000-0000-4000-a000-000000000001";
/** A test value, not a secret. */
const VALUE = "marker-value-one";
const row = (name: string, more = {}) => ({ name, keptBy: "approvers", setByName: "Ada Park", updatedAt: "2026-12-21T09:00:00Z", onComputers: false, ...more });

test("a secrets answer reads as names and who set them, never a value", () => {
  const read = parseTeamSecrets({ canEdit: true, secrets: [row("STRIPE_TEST_KEY", { value: VALUE, last4: "-one", onComputers: true }), row("STRIPE_TEST_KEY"),
    row("lower"), { name: "OLD", keptBy: "editors" }, null] });
  assert.deepEqual(read, { canEdit: true, secrets: [
    { name: "STRIPE_TEST_KEY", setByName: "Ada Park", updatedAt: "2026-12-21T09:00:00Z", approvers: true, onComputers: true },
    { name: "OLD", setByName: null, updatedAt: null, approvers: false, onComputers: false },
  ] });
  assert.ok(!JSON.stringify(read).includes("one"));
  assert.deepEqual(parseTeamSecrets(null), { canEdit: false, secrets: [] });
});

test("names and values follow the server's bounds, and a refusal never repeats the value", () => {
  for (const good of ["A", "_X", "STRIPE_TEST_KEY", "A".repeat(64)]) assert.equal(secretNameProblem(good), null, good);
  for (const bad of ["", "lower", "1A", "A-B", "A".repeat(65)]) assert.notEqual(secretNameProblem(bad), null, bad);
  assert.equal(secretValueProblem(VALUE), null);
  assert.equal(secretValueProblem("x".repeat(32_768)), null);
  assert.equal(secretValueProblem(""), "Type the value.");
  // Bytes, not characters.
  assert.equal(secretValueProblem("é".repeat(16_385)), "Keep the value under 32 KB.");
  assert.ok(severalLines("one\ntwo") && !severalLines("one\n") && !severalLines("one"));
  assert.ok(seesSecrets("owner") && seesSecrets("editor") && !seesSecrets("commenter") && !seesSecrets("viewer"));
  assert.match(teamSecretWords({ reason: "secret_set_by_owner" })!, /owner keeps this one/);
  assert.equal(teamSecretWords({ reason: "not_in_team" }), null);
});

function setup(answer: (action: string, body: Record<string, unknown>) => unknown) {
  const sent: [string, Record<string, unknown>][] = [];
  const seen: string[] = [];
  let state = { teamSetup: emptyTeamSetup, account: { signedIn: true, userId: "u1", email: null } as { signedIn: boolean; userId: string | null; email: string | null } | null };
  const store = createTeamSetup({
    sharing: async (action, body) => { sent.push([action, body ?? {}]); return answer(action, body ?? {}); },
    newID: () => "id", now: () => 1_000,
  }, () => state, (change: Partial<TeamSetupState>) => {
    state = { ...state, teamSetup: { ...state.teamSetup, ...change } };
    seen.push(JSON.stringify(state));
  });
  return { store, sent, seen, secrets: () => state.teamSetup.secrets[envKey(SHARE, PROJECT)], leave: () => { state = { ...state, account: null }; } };
}

test("a value goes to the server once and is in no state on the way", async () => {
  const { store, sent, seen, secrets } = setup((action) => ({ canEdit: true, secrets: action === "teamSecretSet" ? [row("KEY_A")] : [] }));
  await store.loadSecrets(SHARE, PROJECT);
  assert.equal(await store.setSecret(SHARE, PROJECT, "KEY_A", VALUE), true);
  assert.deepEqual(sent.map(([action]) => action), ["teamSecrets", "teamSecretSet"]);
  assert.deepEqual(sent[1]![1], { share: SHARE, project: PROJECT, name: "KEY_A", value: VALUE });
  assert.deepEqual(secrets()!.list!.secrets.map((each) => each.name), ["KEY_A"]);
  assert.equal(await store.removeSecret(SHARE, PROJECT, "KEY_A"), true);
  assert.deepEqual(sent[2], ["teamSecretRemove", { share: SHARE, project: PROJECT, name: "KEY_A" }]);
  assert.ok(seen.length > 0 && seen.every((state) => !state.includes(VALUE)));
});

test("a refusal says why beside the secret and never the value; a bad name or value isn't sent", async () => {
  const { store, sent, seen, secrets } = setup(() => { throw { reason: "team_secret_approvers_only", message: VALUE }; });
  assert.equal(await store.setSecret(SHARE, PROJECT, "KEY_A", VALUE), false);
  assert.deepEqual(secrets()!.problem, { id: "KEY_A", words: "Only the team’s owner and the approvers they named change secrets." });
  assert.equal(secrets()!.pending, null);
  assert.equal(await store.setSecret(SHARE, PROJECT, "key", VALUE), false);
  assert.equal(await store.setSecret(SHARE, PROJECT, "KEY_A", ""), false);
  assert.equal(sent.length, 1);
  assert.ok(seen.every((state) => !state.includes(VALUE)));
  store.clearSecretProblem(SHARE, PROJECT);
  assert.equal(secrets()!.problem, null);
});

test("an older server leaves secrets out, and an answer after signing out is dropped", async () => {
  const old = setup(() => { throw { reason: "invalid_action" }; });
  await old.store.loadSecrets(SHARE, PROJECT);
  await old.store.loadSecrets(SHARE, PROJECT, true);
  assert.equal(old.secrets()!.unavailable, true);
  assert.equal(old.sent.length, 1);

  let release = (_: unknown) => {};
  const slow = setup(() => new Promise((resolve) => { release = resolve; }));
  const saving = slow.store.setSecret(SHARE, PROJECT, "KEY_A", VALUE);
  slow.leave();
  release({ canEdit: true, secrets: [row("KEY_A")] });
  assert.equal(await saving, false);
  assert.equal(slow.secrets()!.list, null);
});
