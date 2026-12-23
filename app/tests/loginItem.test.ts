import assert from "node:assert/strict";
import { test } from "node:test";

import { loginItemState, loginItemWords } from "../src/model/loginItem.ts";

test("the core's answer reads as one of four states, anything else as none", () => {
  for (const state of ["on", "off", "approval", "unavailable"] as const) assert.equal(loginItemState({ state }), state);
  for (const value of [null, undefined, "on", {}, { state: "enabled" }, { state: 1 }]) assert.equal(loginItemState(value), null);
});

test("the switch says what the system will do: off by default, on while waiting for approval with the way to allow it", () => {
  assert.deepEqual(loginItemWords("off"), { on: false, enabled: true, detail: null, openSettings: false });
  assert.equal(loginItemWords("on").on, true);
  const waiting = loginItemWords("approval");
  assert.equal(waiting.on, true);
  assert.equal(waiting.openSettings, true);
  assert.match(waiting.detail ?? "", /System Settings › General › Login Items/);
  const unavailable = loginItemWords("unavailable");
  assert.equal(unavailable.enabled, false);
  assert.equal(unavailable.on, false);
});
