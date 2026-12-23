// The update feed for macOS releases (scripts/release-mac.sh, docs/releasing.md): versions, the updater's public key,
// the signature Tauri's signer writes, and `latest.json` in Tauri's static format. Pure functions plus a small command
// line for the shell script. It reads public data only: a public key, a signature, a feed. Never a private key.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Where releases are published, and the feed every release build reads. */
export const RELEASES_REPOSITORY = "Vixentio/vix-code-releases";
export const FEED_URL = `https://github.com/${RELEASES_REPOSITORY}/releases/latest/download/latest.json`;

// MARK: Versions

const IDENT = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const SEMVER = new RegExp(`^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${IDENT}(?:\\.${IDENT})*))?$`);

/** A release version: semver without a leading "v" and without build metadata (Tauri compares versions as semver). */
export function parseVersion(text) {
  const match = SEMVER.exec(String(text));
  if (!match) throw new Error(`"${text}" isn't a release version (like 0.2.0 or 0.2.0-beta.1).`);
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? [] : match[4].split("."),
  };
}

/** Semver precedence: negative, zero or positive. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i += 1) {
    if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  }
  // A release outranks its pre-releases.
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i += 1) {
    if (i >= x.pre.length) return -1;
    if (i >= y.pre.length) return 1;
    const [p, q] = [x.pre[i], y.pre[i]];
    const [pn, qn] = [/^\d+$/.test(p), /^\d+$/.test(q)];
    if (pn && qn) {
      if (Number(p) !== Number(q)) return Number(p) - Number(q);
    } else if (pn !== qn) {
      return pn ? -1 : 1;
    } else if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return 0;
}

/** Refuses a version that isn't greater than the last released one (none: the first release). */
export function requireNewer(version, previous) {
  parseVersion(version);
  if (previous === null || previous === undefined || previous === "") return;
  if (compareVersions(version, previous) <= 0) {
    throw new Error(`${version} isn't greater than ${previous}, the version the feed already offers.`);
  }
}

/** The version a published `latest.json` announces. */
export function feedVersion(text) {
  let feed;
  try {
    feed = JSON.parse(text);
  } catch {
    throw new Error("The published feed isn't JSON.");
  }
  const version = String(feed?.version ?? "").replace(/^v/, "");
  parseVersion(version);
  return version;
}

// MARK: Keys and signatures (minisign, as Tauri's signer writes them; parsed here, never made)

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeBase64Text(text, what) {
  const clean = String(text).trim();
  if (!BASE64.test(clean)) throw new Error(`${what} isn't base64.`);
  return Buffer.from(clean, "base64").toString("utf8");
}

function decodeLine(line, what) {
  if (!line || !BASE64.test(line.trim())) throw new Error(`${what} isn't base64.`);
  return Buffer.from(line.trim(), "base64");
}

/** The key id (hex, as minisign prints it) of an updater public key in Tauri's form: base64 of the `.pub` file's lines. */
export function publicKeyId(text) {
  const lines = decodeBase64Text(text, "The updater public key").split(/\r?\n/).filter((line) => line !== "");
  if (lines.length !== 2 || !lines[0].startsWith("untrusted comment:")) {
    throw new Error("The updater public key isn't a minisign public key (two lines, the first a comment).");
  }
  const key = decodeLine(lines[1], "The updater public key's second line");
  if (key.length !== 42 || key.subarray(0, 2).toString("latin1") !== "Ed") {
    throw new Error("The updater public key isn't an Ed25519 minisign key.");
  }
  return keyIdText(key.subarray(2, 10));
}

// minisign stores the id little-endian and prints it as a big-endian number.
function keyIdText(bytes) {
  return Buffer.from(bytes).reverse().toString("hex").toUpperCase();
}

/** What a `.sig` file (base64 of a minisign signature) says: its key id and its trusted comment's fields. */
export function readSignature(text) {
  const lines = decodeBase64Text(text, "The signature").split(/\r?\n/).filter((line) => line !== "");
  if (lines.length !== 4 || !lines[0].startsWith("untrusted comment:") || !lines[2].startsWith("trusted comment: ")) {
    throw new Error("The signature isn't a minisign signature.");
  }
  const signature = decodeLine(lines[1], "The signature's second line");
  const algorithm = signature.subarray(0, 2).toString("latin1");
  if (signature.length !== 74 || (algorithm !== "Ed" && algorithm !== "ED")) {
    throw new Error("The signature isn't an Ed25519 minisign signature.");
  }
  if (decodeLine(lines[3], "The global signature").length !== 64) throw new Error("The global signature is malformed.");
  const fields = {};
  for (const field of lines[2].slice("trusted comment: ".length).split("\t")) {
    const at = field.indexOf(":");
    if (at > 0) fields[field.slice(0, at)] = field.slice(at + 1);
  }
  return { keyId: keyIdText(signature.subarray(2, 10)), fields };
}

/**
 * A signature made with the key the app trusts and bound to the version the feed will announce. The app checks the
 * Ed25519 signature itself; this catches the mistakes made before publishing: another key, or a signature made
 * without `--app-version` (the app's `requireSignedVersion` refuses those).
 */
export function checkSignature(signatureText, publicKeyText, version) {
  const signature = readSignature(signatureText);
  if (signature.keyId !== publicKeyId(publicKeyText)) {
    throw new Error("The update was signed with a different key from the one the app trusts.");
  }
  if (signature.fields.version === undefined) {
    throw new Error("The signature doesn't name a version (sign with --app-version).");
  }
  const signed = signature.fields.version.replace(/^v/, "");
  if (!SEMVER.test(signed) || compareVersions(signed, version) !== 0) {
    throw new Error(`The signature was made for ${signature.fields.version}, not ${version}.`);
  }
}

// MARK: latest.json

/** Tauri's platform keys for the builds this script can make. */
export const PLATFORMS = new Set(["darwin-aarch64", "darwin-x86_64"]);

/** Where a release's file is downloaded from. */
export function assetUrl(version, file) {
  parseVersion(version);
  if (!/^[A-Za-z0-9._-]+$/.test(file)) throw new Error(`"${file}" isn't a plain file name.`);
  return `https://github.com/${RELEASES_REPOSITORY}/releases/download/v${version}/${file}`;
}

/**
 * `latest.json` in Tauri's static format. `platforms` maps a platform key to `{ url, signature }`. An unsigned feed
 * exists only for a dry run and is never uploaded (`unsigned: true` writes an empty signature, which every app refuses).
 */
export function latestJson({ version, notes, pubDate, platforms, unsigned = false }) {
  parseVersion(version);
  const date = new Date(pubDate);
  if (Number.isNaN(date.getTime())) throw new Error("pub_date isn't a date.");
  const entries = Object.entries(platforms ?? {});
  if (entries.length === 0) throw new Error("latest.json needs at least one platform.");
  const out = {};
  for (const [platform, { url, signature }] of entries) {
    if (!PLATFORMS.has(platform)) throw new Error(`Unknown platform "${platform}".`);
    const address = new URL(url);
    if (address.protocol !== "https:" || address.username || address.password || address.hash) {
      throw new Error(`${platform}: the download must be a plain https address.`);
    }
    if (unsigned) {
      out[platform] = { signature: "", url };
    } else {
      readSignature(signature);
      out[platform] = { signature: String(signature).trim(), url };
    }
  }
  const text = notes === undefined || String(notes).trim() === "" ? `Vix Code ${version}` : String(notes).trim();
  return {
    version,
    notes: text,
    pub_date: date.toISOString().replace(/\.\d{3}Z$/, "Z"),
    platforms: out,
  };
}

// MARK: Command line (used by scripts/release-mac.sh)

function main([command, ...args]) {
  switch (command) {
    case "feed-url":
      return console.log(FEED_URL);
    case "asset-url": // <version> <file>
      return console.log(assetUrl(args[0], args[1]));
    case "check-version": // <version> [previous]
      return requireNewer(args[0], args[1]);
    case "feed-version": // <latest.json file>
      return console.log(feedVersion(readFileSync(args[0], "utf8")));
    case "key-id": // <public key file>
      return console.log(publicKeyId(readFileSync(args[0], "utf8")));
    case "check-signature": // <.sig file> <public key file> <version>
      return checkSignature(readFileSync(args[0], "utf8"), readFileSync(args[1], "utf8"), args[2]);
    case "write": {
      // <out> <version> <notes file or ""> <platform> <url> <.sig file or --unsigned>
      const [out, version, notesFile, platform, url, sig] = args;
      const unsigned = sig === "--unsigned";
      const feed = latestJson({
        version,
        notes: notesFile ? readFileSync(notesFile, "utf8") : undefined,
        pubDate: new Date(),
        platforms: { [platform]: { url, signature: unsigned ? "" : readFileSync(sig, "utf8") } },
        unsigned,
      });
      return writeFileSync(out, `${JSON.stringify(feed, null, 2)}\n`);
    }
    default:
      throw new Error(`Unknown command "${command}".`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
