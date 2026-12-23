import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { crateLicences, npmLicences, shippedPackages } from "../lib/shipped.mjs";
import { allows, linkedCrates, packageTexts, render } from "../build-notices.mjs";

test("npm allows exact lockfile expressions, only crates get the four additional licences", () => {
  const common = ["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "OFL-1.1"];
  assert.deepEqual([...npmLicences], [...common, "Apache-2.0 OR MIT"]);
  assert.deepEqual([...crateLicences], [...common, "Unicode-3.0", "Zlib", "CDLA-Permissive-2.0", "MPL-2.0"]);
  assert.deepEqual(shippedPackages({
    app: {}, "node_modules/x": { link: true }, "node_modules/y": { dev: true }, "app/node_modules/z": { version: "1" },
  }), [["app/node_modules/z", { version: "1" }]]);
});

test("a whole alternative must be allowed, including nested requirements", () => {
  const unicode = "(MIT OR Apache-2.0) AND Unicode-3.0";
  assert.ok(allows(unicode, crateLicences));
  assert.ok(!allows(unicode, npmLicences));
  assert.ok(!allows(unicode, new Set(["Apache-2.0"])));
  assert.ok(allows("MIT OR ISC AND Unknown", crateLicences));
  assert.ok(!allows("(MIT OR ISC) AND Unknown", crateLicences));
  assert.ok(allows("Unknown / (MIT AND (ISC OR Unknown))", crateLicences));
  assert.ok(!allows("Apache-2.0 WITH LLVM-exception", crateLicences));
  assert.ok(allows("Apache-2.0 WITH LLVM-exception OR MIT", crateLicences));
  for (const bad of ["", "MIT OR", "(MIT", "MIT)", "MIT AND OR MIT", "MIT | ISC", "MIT WITH", "MIT MIT"]) {
    assert.throws(() => allows(bad, crateLicences), /Invalid/);
  }
});

test("only follow normal edges, including libraries with build scripts, never host-only subtrees", () => {
  const edge = (pkg, ...kinds) => ({ pkg, dep_kinds: kinds.map(kind => ({ kind })) });
  const graph = {
    root: [edge("lib", "build", null), edge("macro", null), edge("tool", "build"), edge("test", "dev")],
    lib: [edge("shared", null)], macro: [edge("helper", null)], tool: [edge("shared", null), edge("helper", null)],
    test: [], shared: [], helper: [],
  };
  const packages = Object.keys(graph).map(id => ({
    id, targets: (id === "macro" ? ["proc-macro"] : ["lib", "custom-build"]).map(kind => ({ kind: [kind] })),
  }));
  const nodes = Object.entries(graph).map(([id, deps]) => ({ id, deps }));
  assert.deepEqual(linkedCrates({ packages, resolve: { root: "root", nodes } }).map(p => p.id), ["lib", "shared"]);
});

function scratch(t) {
  const dir = mkdtempSync("notices-test-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a notice alone cannot replace the licence, and standard texts require a complete alternative", t => {
  const dir = scratch(t);
  const pkg = { name: "sample", version: "1", dir, kind: "crate", license: "MIT" };
  writeFileSync(join(dir, "NOTICE"), "credits");
  assert.throws(() => packageTexts(pkg), /sample/);
  assert.throws(() => packageTexts({ ...pkg, license: "MIT AND Apache-2.0" }), /sample/);
  assert.throws(() => packageTexts({ ...pkg, license: "Unknown" }), /Unknown/);
  assert.equal(packageTexts({ ...pkg, license: "MIT OR Apache-2.0" }).taken, "Apache-2.0");
  assert.equal(packageTexts({ ...pkg, license: "MPL-2.0" }).taken, "MPL-2.0");
  assert.throws(() => packageTexts({ ...pkg, kind: "npm", license: "MPL-2.0" }), /MPL/);
  writeFileSync(join(dir, "licence.md"), "terms");
  writeFileSync(join(dir, "copying"), "more");
  assert.deepEqual(packageTexts(pkg).texts.sort(), ["credits", "more", "terms"]);
});

test("stable index and references, preserving leading space, blank lines and different holders", () => {
  const a = { name: "alpha", version: "1", kind: "npm", license: "MIT", texts: ["A  \r\nbody\t\r\n", "A\nbody"] };
  const b = { ...a, name: "beta", texts: ["B\nbody", "A\nbody", " A\nbody", "A\n\nbody"] };
  const text = render([b, a]);
  assert.equal(text, render([a, b]));
  assert.ok(text.indexOf("alpha") < text.indexOf("beta"));
  assert.equal(text.match(/^Text \d+$/gm).length, 4);
  assert.match(text, /alpha.*\n  MIT · Text 1\n/);
  assert.match(text, /beta.*\n  MIT · .*Text 1/);
});

test("Vix Code's own licence comes first, as Text 1, whatever the packages are called", () => {
  const pkg = { name: "aardvark", version: "1", kind: "npm", license: "MIT", texts: ["MIT text"] };
  const own = { name: "Vix Code", version: "0.1.0", kind: "app", license: "AGPL-3.0-only", texts: ["AGPL text"] };
  const text = render([pkg], own);
  assert.ok(text.startsWith("Vix Code 0.1.0 (app)\n  AGPL-3.0-only · Text 1\n\naardvark 1 (npm)\n  MIT · Text 2"));
  assert.match(text, /^Text 1\n\nAGPL text$/m);
  assert.equal(render([pkg]).startsWith("aardvark"), true);
});

test("--check rejects a stale file without writing it", t => {
  const cwd = scratch(t);
  mkdirSync(join(cwd, "src-tauri/src"), { recursive: true });
  writeFileSync(join(cwd, "src-tauri/Cargo.toml"), '[package]\nname="fixture"\nversion="0.1.0"\nedition="2021"\n');
  writeFileSync(join(cwd, "src-tauri/src/lib.rs"), "");
  writeFileSync(join(cwd, "src-tauri/Cargo.lock"), 'version = 4\n[[package]]\nname = "fixture"\nversion = "0.1.0"\n');
  writeFileSync(join(cwd, "package-lock.json"), '{"packages":{}}');
  mkdirSync(join(cwd, "app/src/generated"), { recursive: true });
  const file = join(cwd, "app/src/generated/licences.txt");
  writeFileSync(file, "stale");
  const result = spawnSync(process.execPath, [join(process.cwd(), "scripts/build-notices.mjs"), "--check"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^[^\n]*npm run notices\n$/);
  assert.equal(readFileSync(file, "utf8"), "stale");
});

test("the MPL note appears once and the target list only narrows a partial distribution", () => {
  const pkg = { name: "a", version: "1", kind: "crate", license: "MPL-2.0", texts: ["Mozilla terms"], taken: "MPL-2.0" };
  const text = render([{ ...pkg, platforms: ["mac"] }, { ...pkg, name: "b", platforms: ["mac", "windows", "linux"] }]);
  assert.match(text, /a 1 \(crate\) · mac\n  MPL-2.0 · taken under MPL-2.0/);
  assert.match(text, /b 1 \(crate\)\n/);
  assert.equal(text.match(/Used unmodified/g).length, 1);
  assert.match(text, /Used unmodified; the source of each is the published crate at the version named\.\n\nMozilla terms/);
});
