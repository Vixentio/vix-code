import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { ASSIGNMENT, defineInsteadOfAssign } from "../frozenPrototype.ts";

const require = createRequire(import.meta.url);
const xterm = join(dirname(require.resolve("@xterm/xterm/package.json")), "lib", "xterm.mjs");

/** Loads a module in a fresh process whose Object.prototype is frozen first, as Tauri freezes the window's. */
function loadFrozen(file: string): string {
  const script = `Object.freeze(Object.prototype);
    try { const m = await import(${JSON.stringify(pathToFileURL(file).href)}); new m.Terminal(); console.log("ok"); }
    catch (error) { console.log(String(error)); }`;
  return execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" }).trim();
}

test("xterm.js loads under a frozen Object.prototype only with the build's fix", () => {
  const folder = mkdtempSync(join(tmpdir(), "vix-frozen-"));
  try {
    const source = readFileSync(xterm, "utf8");
    // As shipped it fails in Vix Code's window: this is the failure the fix exists for.
    assert.match(loadFrozen(xterm), /read.?only property/i);
    const fixed = join(folder, "xterm.mjs");
    writeFileSync(fixed, defineInsteadOfAssign(source));
    assert.equal(loadFrozen(fixed), "ok");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a module that changed is refused, not passed through", () => {
  assert.throws(() => defineInsteadOfAssign("export const Terminal = 1;"), /xterm\.js changed/);
  assert.throws(() => defineInsteadOfAssign(ASSIGNMENT + ASSIGNMENT), /found it 2 times/);
});
