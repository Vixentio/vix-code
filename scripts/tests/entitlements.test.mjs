// scripts/check-entitlements.sh, the release's check that only the voice helper has an entitlement, and only the
// microphone. Signed stand-ins on a Mac; skipped elsewhere, where there is no codesign.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const run = (command, ...args) => spawnSync(command, args, { encoding: "utf8" });
const MICROPHONE = "com.apple.security.device.audio-input";
const HELPER = "Helpers/Vix Code Voice.app/Contents/MacOS/vix-code-voice";

test("only the voice helper has an entitlement, and only the microphone", { skip: process.platform !== "darwin" }, () => {
  const work = mkdtempSync(join(tmpdir(), "vix-entitlements-"));
  try {
    const app = join(work, "Vix Code.app");
    const contents = join(app, "Contents");
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    mkdirSync(join(contents, "Helpers/Vix Code Voice.app/Contents/MacOS"), { recursive: true });
    const sign = (name, keys) => {
      const file = join(contents, name);
      copyFileSync("/usr/bin/true", file);
      const list = join(work, "entitlements.plist");
      writeFileSync(list, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${keys.map((key) => `<key>${key}</key><true/>`).join("")}</dict></plist>`);
      const signed = run("codesign", "--force", "--sign", "-", ...(keys.length ? ["--entitlements", list] : []), file);
      assert.equal(signed.status, 0, signed.stderr);
    };
    const check = () => run("sh", join(root, "scripts/check-entitlements.sh"), app);
    const others = ["MacOS/vix-code", "MacOS/vixentio-sidecar", "MacOS/vixentio-agent-guard"];
    for (const name of others) sign(name, []);
    assert.match(check().stderr, /The voice helper isn't in the app/);
    sign(HELPER, []);
    assert.match(check().stderr, /The voice helper's entitlements are none/);
    sign(HELPER, [MICROPHONE]);
    assert.equal(check().status, 0, check().stderr);
    sign(HELPER, [MICROPHONE, "com.apple.security.device.camera"]);
    assert.match(check().stderr, /it has the microphone and nothing else/);
    sign(HELPER, [MICROPHONE]);
    for (const name of others) {
      sign(name, [MICROPHONE]);
      const refused = check();
      assert.notEqual(refused.status, 0, name);
      assert.match(refused.stderr, /has entitlements .* a release adds none without a decision/);
      sign(name, []);
    }
    assert.equal(check().status, 0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
