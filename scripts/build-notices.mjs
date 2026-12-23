// Third-party assets include affectUI (free, MIT). All inputs are local, including Cargo's locked cache.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { crateLicences, npmLicences, shippedPackages } from "./lib/shipped.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = "app/src/generated/licences.txt";
const targets = ["aarch64-apple-darwin", "x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu"];

// WITH qualifies one identifier. AND binds more tightly than OR (also written / in old Cargo manifests).
// Consume both operands even when the first decides the result, so malformed alternatives always fail.
export function allows(expression, allowed) {
  const tokens = expression.match(/[\w.+-]+|[^\s]/g) ?? [];
  let at = 0;
  function invalid() {
    throw new Error(`Invalid licence expression: ${expression}`);
  }
  function take(word) {
    if (tokens[at] !== word) return false;
    at++;
    return true;
  }
  function identifier() {
    const id = tokens[at++];
    if (!id || !/^[A-Za-z0-9][\w.+-]*$/.test(id) || ["WITH", "AND", "OR"].includes(id)) invalid();
    return id;
  }
  function term() {
    if (take("(")) {
      const ok = alternatives();
      if (!take(")")) invalid();
      return ok;
    }
    const id = identifier();
    return allowed.has(take("WITH") ? `${id} WITH ${identifier()}` : id);
  }
  function requirements() {
    let ok = term();
    while (take("AND")) ok = term() && ok;
    return ok;
  }
  function alternatives() {
    let ok = requirements();
    while (take("OR") || take("/")) ok = requirements() || ok;
    return ok;
  }
  const ok = alternatives();
  if (at !== tokens.length) invalid();
  return ok;
}

// Build dependencies and proc macros run on the host. A library that has its own build script still ships,
// as does a host tool's dependency if another normal path reaches it. Cargo already filtered by target.
export function linkedCrates({ packages, resolve }) {
  const byId = new Map(packages.map(pkg => [pkg.id, pkg]));
  const nodes = new Map(resolve.nodes.map(node => [node.id, node]));
  const linked = new Set([resolve.root]);
  for (const id of linked) {
    for (const dep of nodes.get(id).deps) {
      if (!dep.dep_kinds.some(edge => edge.kind === null)) continue;
      if (byId.get(dep.pkg).targets.some(target => target.kind.includes("proc-macro"))) continue;
      linked.add(dep.pkg);
    }
  }
  linked.delete(resolve.root);
  return [...linked].map(id => byId.get(id));
}

function crates() {
  const union = new Map();
  for (const target of targets) {
    const metadata = execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", "--offline", "--filter-platform", target],
      { cwd: "src-tauri", encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: "pipe" });
    for (const { id, name, version, license, manifest_path } of linkedCrates(JSON.parse(metadata))) {
      if (!union.has(id)) union.set(id, { name, version, license, kind: "crate", dir: dirname(manifest_path), platforms: [] });
      union.get(id).platforms.push(target);
    }
  }
  return [...union.values()];
}

function read(path) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
}

function licenceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(file => file.isFile() && /^(licen[cs]e|copying|notice)/i.test(file.name))
    .map(file => file.name).sort();
}

export function packageTexts(pkg) {
  const { name, version, kind, license, dir } = pkg;
  const label = `${name} ${version}`;
  if (!license || !(kind === "npm" ? npmLicences.has(license) : allows(license, crateLicences))) {
    throw new Error(`${label}: disallowed licence (${license ?? "none stated"})`);
  }
  const files = licenceFiles(dir);
  const texts = files.map(file => read(join(dir, file)));
  if (texts.some(text => !text.trim())) throw new Error(`${label}: empty licence or notice`);
  // dunce ships only the CC0 alternative. Keep that file and supply the terms of the permitted choice.
  if (files.some(file => !/^notice/i.test(file)) && !(name === "dunce" && version === "1.0.5" && kind === "crate")) return { texts };

  for (const id of ["Apache-2.0", "MPL-2.0"]) {
    if (allows(license, new Set([id]))) {
      texts.push(read(join(root, "licences/standard", id + ".txt")));
      return { texts, taken: id };
    }
  }
  const upstream = join(root, "licences/upstream", `${name}-${version}`);
  if (kind === "crate" && existsSync(upstream)) {
    const sources = licenceFiles(upstream).filter(file => !/^notice/i.test(file)).map(file => read(join(upstream, file)));
    if (sources.length && sources.every(text => text.trim())) return { texts: [...texts, ...sources] };
  }
  throw new Error(`${label}: missing licence text (${license})`);
}

function normalize(text) {
  return text.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trimEnd();
}

// The viewer indexes the package lines before "Licence texts". Assign numbers at first use in that stable order.
// `own`, Vix Code's own licence (kind "app"), comes first, so its text is Text 1; the packages follow, sorted.
export function render(entries, own) {
  const texts = new Map();
  const rows = [];
  let mpl;
  const key = pkg => `${pkg.name.toLowerCase()} ${pkg.name} ${pkg.version} ${pkg.kind}`;
  for (const pkg of [...(own ? [own] : []), ...entries.toSorted((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)]) {
    const refs = new Set();
    for (const source of pkg.texts) {
      const text = normalize(source);
      if (!texts.has(text)) texts.set(text, `Text ${texts.size + 1}`);
      if (pkg.license === "MPL-2.0") mpl ??= text;
      refs.add(texts.get(text));
    }
    const where = pkg.platforms && pkg.platforms.length < targets.length ? " · " + pkg.platforms.join(", ") : "";
    const taken = pkg.taken ? ` · taken under ${pkg.taken}` : "";
    rows.push(`${pkg.name} ${pkg.version ? pkg.version + " " : ""}(${pkg.kind})${where}\n  ${pkg.license}${taken} · ${[...refs].join(", ")}`);
  }
  const sections = [...texts].map(([text, ref]) => {
    const note = text === mpl ? "Used unmodified; the source of each is the published crate at the version named.\n\n" : "";
    return `${ref}\n\n${note}${text}`;
  });
  return rows.join("\n\n") + "\n\nLicence texts\n\n" + sections.join("\n\n") + "\n";
}

function build() {
  const lock = JSON.parse(read("package-lock.json")).packages;
  const npm = shippedPackages(lock).map(([dir, { version, license }]) => {
    const name = dir.replace(/.*node_modules\//, "");
    const installed = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (installed.version !== version || installed.name !== name) throw new Error(`Expected ${name} ${version} in ${dir}`);
    return { name, version, license, kind: "npm", dir };
  });
  const packages = [...npm, ...crates()].map(pkg => ({ ...pkg, ...packageTexts(pkg) }));
  // Vix Code itself: the repository's LICENSE, under the licence its manifest declares.
  const manifest = JSON.parse(read(join(root, "package.json")));
  const own = { name: "Vix Code", version: manifest.version, kind: "app", license: manifest.license, texts: [read(join(root, "LICENSE"))] };
  return render([
    ...packages,
    { name: "affectUI", kind: "asset", license: "MIT", texts: [read(join(root, "packages/ui/src/affect/LICENSE-affectui.md"))] },
    { name: "lobe-icons", kind: "asset", license: "MIT", texts: [read(join(root, "licences/upstream/lobe-icons/LICENSE"))] },
    { name: "Vendor marks, Google sign-in images and bot avatars", kind: "asset", license: "Trademarks; the avatars are Vixentio's own images, not AGPL",
      texts: [read(join(root, "THIRD_PARTY_NOTICES.md")), read(join(root, "TRADEMARKS.md"))] },
  ], own);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const text = build();
    if (process.argv.includes("--check")) {
      if (!existsSync(output) || read(output).replace(/\r\n/g, "\n") !== text) throw new Error(`${output} is missing or stale. Run npm run notices`);
    } else {
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, text);
    }
  } catch (error) {
    console.error(error.message.replace(/\s+/g, " "));
    process.exitCode = 1;
  }
}
