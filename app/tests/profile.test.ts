import assert from "node:assert/strict";
import { test } from "node:test";

import { createProfile, EMPTY_PROFILE, parsePicture, passwordProblem, type ProfilePort } from "../src/profileStore.ts";
import type { State } from "../src/store.ts";

function setUp(port: Partial<ProfilePort>) {
  let state = { account: { signedIn: true, userId: "ada", email: null }, profile: EMPTY_PROFILE } as unknown as State;
  const sent: string[] = [];
  const profile = createProfile({ profile: port as ProfilePort }, () => state, (change) => { state = { ...state, profile: { ...state.profile, ...change } }; },
    (error) => ({ reason: "server", message: (error as Error).message }));
  return { profile, sent, get: () => state.profile, become: (userId: string) => { state = { ...state, account: { signedIn: true, userId, email: null }, profile: EMPTY_PROFILE } as State; } };
}

test("the account's name and picture are read, and only a picture Rust drew is shown", async () => {
  const image = "data:image/png;base64,AAAA";
  const { profile, get } = setUp({ read: async () => ({ name: "Ada", picture: { source: "upload", image } }) });
  await profile.load();
  assert.deepEqual(get(), { loaded: true, name: "Ada", picture: { source: "upload", image }, problem: null });
  assert.deepEqual(parsePicture({ source: "upload", image: "https://tracker.test/x.png" }), { source: "upload", image: null });
  assert.deepEqual(parsePicture(null), { source: "initials", image: null });
});

test("an answer for the account before this one is dropped", async () => {
  let answer: (value: unknown) => void = () => {};
  const { profile, get, become } = setUp({ read: () => new Promise((resolve) => { answer = resolve; }) });
  const reading = profile.load();
  become("grace");
  answer({ name: "Ada", picture: null });
  await reading;
  assert.deepEqual(get(), EMPTY_PROFILE);
});

test("a refusal is said in Rust's words and changes nothing", async () => {
  const { profile, get } = setUp({ setName: async () => { throw new Error("Your name wasn't saved."); }, setPassword: async () => undefined });
  assert.equal(await profile.setName("Grace"), "Your name wasn't saved.");
  assert.equal(get().name, null);
  assert.equal(await profile.setPassword("a long new one"), null);
  assert.ok(!JSON.stringify(get()).includes("a long new one"), "the password isn't kept");
});

test("a new password is checked before it's sent", () => {
  assert.match(passwordProblem("short", "short")!, /at least 8/u);
  assert.match(passwordProblem("long enough", "long enoug")!, /don’t match/u);
  assert.match(passwordProblem("é".repeat(37), "é".repeat(37))!, /too long/u);
  assert.equal(passwordProblem("long enough", "long enough"), null);
});
