import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  FEED_URL,
  assetUrl,
  checkSignature,
  compareVersions,
  feedVersion,
  latestJson,
  parseVersion,
  publicKeyId,
  readSignature,
  requireNewer,
} from "../lib/release-feed.mjs";

const CLI = fileURLToPath(new URL("../lib/release-feed.mjs", import.meta.url));
const COMMITTED_KEY = fileURLToPath(new URL("../../src-tauri/updater.key.pub", import.meta.url));

// Synthetic minisign structures: fixed bytes in the right layout. No key pair is made, so nothing here can sign.
const ID = Buffer.from([0x09, 0xb5, 0x9c, 0x44, 0xda, 0xca, 0x72, 0xc8]); // prints as C872CADA449CB509
const OTHER_ID = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
const b64 = (text) => Buffer.from(text).toString("base64");
const fill = (length, byte) => Buffer.alloc(length, byte);

function publicKey(id = ID) {
  const line = Buffer.concat([Buffer.from("Ed"), id, fill(32, 7)]).toString("base64");
  return b64(`untrusted comment: minisign public key: test\n${line}\n`);
}

function signature({ id = ID, comment = "timestamp:1766180000\tfile:Vix-Code.app.tar.gz\tversion:0.2.0" } = {}) {
  const sig = Buffer.concat([Buffer.from("ED"), id, fill(64, 3)]).toString("base64");
  return b64(`untrusted comment: signature from tauri secret key\n${sig}\ntrusted comment: ${comment}\n${fill(64, 5).toString("base64")}\n`);
}

test("versions are semver without a v or build metadata", () => {
  assert.deepEqual(parseVersion("0.2.0"), { core: [0, 2, 0], pre: [] });
  assert.deepEqual(parseVersion("1.0.0-beta.2"), { core: [1, 0, 0], pre: ["beta", "2"] });
  for (const bad of ["v0.2.0", "0.2", "0.2.0+5", "01.2.0", "0.2.0-", "0.2.0-01", "", "latest"]) {
    assert.throws(() => parseVersion(bad), /isn't a release version/, bad);
  }
});

test("versions compare by semver precedence", () => {
  const ordered = ["0.1.0", "0.1.1", "0.2.0-alpha", "0.2.0-alpha.1", "0.2.0-alpha.beta", "0.2.0-beta.2", "0.2.0-beta.11", "0.2.0", "0.10.0", "1.0.0"];
  for (let i = 0; i < ordered.length - 1; i += 1) {
    assert.ok(compareVersions(ordered[i], ordered[i + 1]) < 0, `${ordered[i]} < ${ordered[i + 1]}`);
    assert.ok(compareVersions(ordered[i + 1], ordered[i]) > 0, `${ordered[i + 1]} > ${ordered[i]}`);
  }
  assert.equal(compareVersions("0.2.0", "0.2.0"), 0);
});

test("a release must be greater than the version the feed offers", () => {
  requireNewer("0.1.0", null); // the first release
  requireNewer("0.1.0", "");
  requireNewer("0.2.0", "0.1.9");
  requireNewer("0.2.0", "0.2.0-beta.3");
  assert.throws(() => requireNewer("0.2.0", "0.2.0"), /isn't greater than 0.2.0/);
  assert.throws(() => requireNewer("0.1.9", "0.2.0"), /isn't greater/);
  assert.throws(() => requireNewer("0.2.0-rc.1", "0.2.0"), /isn't greater/);
  assert.throws(() => requireNewer("bad", null), /isn't a release version/);
});

test("the published feed's version is read, and a broken feed refuses", () => {
  assert.equal(feedVersion(JSON.stringify({ version: "0.3.1", platforms: {} })), "0.3.1");
  assert.equal(feedVersion(JSON.stringify({ version: "v0.3.1" })), "0.3.1");
  assert.throws(() => feedVersion("<html>"), /isn't JSON/);
  assert.throws(() => feedVersion("{}"), /isn't a release version/);
});

test("a public key is read in Tauri's base64 form, and anything else refuses", () => {
  assert.equal(publicKeyId(publicKey()), "C872CADA449CB509");
  assert.throws(() => publicKeyId("not base64!"), /isn't base64/);
  assert.throws(() => publicKeyId(b64("just one line")), /isn't a minisign public key/);
  const short = b64(`untrusted comment: x\n${Buffer.concat([Buffer.from("Ed"), ID]).toString("base64")}\n`);
  assert.throws(() => publicKeyId(short), /isn't an Ed25519 minisign key/);
});

test("the committed public key is the owner's updater key", () => {
  assert.equal(publicKeyId(readFileSync(COMMITTED_KEY, "utf8")), "C872CADA449CB509");
});

test("a signature must come from the trusted key and name the released version", () => {
  assert.deepEqual(readSignature(signature()), {
    keyId: "C872CADA449CB509",
    fields: { timestamp: "1766180000", file: "Vix-Code.app.tar.gz", version: "0.2.0" },
  });
  checkSignature(signature(), publicKey(), "0.2.0");
  assert.throws(() => checkSignature(signature({ id: OTHER_ID }), publicKey(), "0.2.0"), /different key/);
  assert.throws(() => checkSignature(signature(), publicKey(), "0.2.1"), /made for 0.2.0, not 0.2.1/);
  assert.throws(
    () => checkSignature(signature({ comment: "timestamp:1\tfile:x" }), publicKey(), "0.2.0"),
    /doesn't name a version/,
  );
  assert.throws(() => readSignature(b64("untrusted comment: x\nAAAA\n")), /isn't a minisign signature/);
});

test("latest.json is Tauri's static format", () => {
  const url = assetUrl("0.2.0", "Vix-Code-0.2.0-aarch64.app.tar.gz");
  assert.equal(url, "https://github.com/Vixentio/vix-code-releases/releases/download/v0.2.0/Vix-Code-0.2.0-aarch64.app.tar.gz");
  assert.equal(FEED_URL, "https://github.com/Vixentio/vix-code-releases/releases/latest/download/latest.json");
  const feed = latestJson({
    version: "0.2.0",
    notes: "  Faster threads.\n",
    pubDate: "2026-12-19T21:30:00.123Z",
    platforms: { "darwin-aarch64": { url, signature: `${signature()}\n` } },
  });
  assert.deepEqual(feed, {
    version: "0.2.0",
    notes: "Faster threads.",
    pub_date: "2026-12-19T21:30:00Z",
    platforms: { "darwin-aarch64": { signature: signature(), url } },
  });
  assert.equal(latestJson({ version: "0.2.0", pubDate: 0, platforms: feed.platforms }).notes, "Vix Code 0.2.0");
});

test("latest.json refuses what an app couldn't use", () => {
  const ok = { url: assetUrl("0.2.0", "a.tar.gz"), signature: signature() };
  const base = { version: "0.2.0", pubDate: "2026-12-19T00:00:00Z" };
  assert.throws(() => latestJson({ ...base, platforms: {} }), /at least one platform/);
  assert.throws(() => latestJson({ ...base, platforms: { "linux-x86_64": ok } }), /Unknown platform/);
  assert.throws(() => latestJson({ ...base, platforms: { "darwin-aarch64": { ...ok, url: "http://x.test/a" } } }), /plain https/);
  assert.throws(() => latestJson({ ...base, platforms: { "darwin-aarch64": { ...ok, signature: "" } } }), /isn't base64/);
  assert.throws(() => latestJson({ ...base, pubDate: "never", platforms: { "darwin-aarch64": ok } }), /isn't a date/);
  assert.throws(() => assetUrl("0.2.0", "../x"), /plain file name/);
  // A dry run's feed carries an empty signature, which every app refuses; it's never uploaded.
  assert.equal(latestJson({ ...base, unsigned: true, platforms: { "darwin-aarch64": { ...ok, signature: "" } } }).platforms["darwin-aarch64"].signature, "");
});

test("the command line writes latest.json and checks versions and signatures", () => {
  const dir = mkdtempSync(join(tmpdir(), "release-feed-"));
  try {
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
    writeFileSync(join(dir, "a.sig"), signature());
    writeFileSync(join(dir, "key.pub"), publicKey());
    writeFileSync(join(dir, "notes.md"), "Fixes.\n");
    const url = assetUrl("0.2.0", "Vix-Code-0.2.0-aarch64.app.tar.gz");
    const out = join(dir, "latest.json");
    assert.equal(run("write", out, "0.2.0", join(dir, "notes.md"), "darwin-aarch64", url, join(dir, "a.sig")).status, 0);
    const feed = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(feed.version, "0.2.0");
    assert.equal(feed.notes, "Fixes.");
    assert.equal(feed.platforms["darwin-aarch64"].signature, signature());
    assert.equal(run("feed-version", out).stdout.trim(), "0.2.0");

    assert.equal(run("check-version", "0.2.1", "0.2.0").status, 0);
    const refused = run("check-version", "0.2.0", "0.2.0");
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /isn't greater than 0.2.0/);
    assert.equal(run("check-version", "0.1.0").status, 0);

    assert.equal(run("check-signature", join(dir, "a.sig"), join(dir, "key.pub"), "0.2.0").status, 0);
    assert.equal(run("check-signature", join(dir, "a.sig"), join(dir, "key.pub"), "0.3.0").status, 1);
    assert.equal(run("key-id", join(dir, "key.pub")).stdout.trim(), "C872CADA449CB509");
    assert.equal(run("feed-url").stdout.trim(), FEED_URL);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
