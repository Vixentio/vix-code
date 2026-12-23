// Vix Code goes public under AGPL-3.0-only, so it may hold only code it can redistribute under that licence. The website uses affectUI Pro
// components, licensed to Vixentio but not for redistribution (its THIRD_PARTY_LICENSES.md): none may come here, and
// neither may anything else that says it's licensed to Vixentio alone. This fails when a tracked source file does.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { npmLicences, shippedPackages } from "./lib/shipped.mjs";

const files = execFileSync("git", ["ls-files", "app", "packages", "src-tauri/src", "scripts"], { encoding: "utf8" })
  .split("\n")
  .filter((path) => /\.(ts|tsx|js|jsx|mjs|css|rs|html)$/.test(path) && !path.endsWith("check-licences.mjs"));
// Pro items say "(Pro, licensed to Vixentio)" in their first line. affectUI's free items are MIT and may stay, with
// their notice: a file that names affectUI must say "free, MIT" in its first two lines.
const markers = [/licensed to vixentio/i, /\(pro, licensed/i];
const found = files.filter((path) => {
  const text = readFileSync(path, "utf8");
  if (markers.some((marker) => marker.test(text))) return true;
  return /affectui/i.test(text) && !/free, MIT/.test(text.split("\n").slice(0, 2).join("\n"));
});
// The agents' marks (THIRD_PARTY_NOTICES.md) are their vendors' trademarks, not AGPL: they live in one file, which says
// so in its header, and nowhere else. A path's opening coordinates are enough to recognise each mark.
const MARKS_FILE = "app/src/ui/AgentMarks.tsx";
const markPaths = [
  "M4.709 15.955", "M20.998 10.949", "M9.064 3.344", "M22.106 5.68", "M141.201 4.886",
  // OpenCode, Qwen, Goose, GitHub Copilot, Kiro, DeepSeek and Amp's three paths.
  "M16 6H8v12h8V6", "M19.713 2.825", "M21.595 23.61", "M19.245 5.364", "M4.594 6.677", "M23.748 4.482", "M15.087 23.18", "M19.505 18.762",
  "M23.893 14.374",
  // Kimi, Pi, Kilo Code, Cline, Devin, OpenClaw, Z.ai, MiniMax, Antigravity, Mistral, Junie, Grok, OpenHands, Muse, CodeBuddy.
  "M21.846 0a1.923", "M11.065 11.199l", "M1 1h16.5v11H12", "M17.5 12H23v11h", "M0 0v24h24V0H0z", "M17.035 3.991c2",
  "M12.054 5.558a2", "M2.033 9.867l2.", "M15.943 10.607a", "M14.848 18.265l", "M9.046 7.104a.5", "M15.376 7.104a.",
  "M16.877 1.912c.", "M.395 13.118c-.", "M21.193 9.753c2", "M12.105 2L9.927", "M16.278 2c1.156", "M21.751 22.607c",
  "M3.428 3.4h3.42", "M24 9.333C24 18", "M9.27 15.29l7.9", "M4.75 5.937c.21", "M8.912 3.873a.3", "M5.91 3.869C6.7",
  "M18.777 1.647c.", "M12.139 18.2a1.",
];
// The integrations' marks (`BrandKind` in packages/ui/src/brands/brandFor.ts) are their owners' too: one file, with
// SOURCES.md beside it, and nowhere else.
const BRANDS_FILE = "packages/ui/src/brands/BrandMark.tsx";
const brandPaths = ["M13.09 23.549", "M12 .297c-6.63", "M57.5 0 115 100H0z", "M8,46v16l18.35", "M32,20c-6.63,0-12", "M15.806 7.522", "M4.459 4.208", "M2.886 4.18A11.982",
  // Google Drive, Docs, Sheets, Tasks, Analytics and Search Console, Teams, OneDrive, Supabase's two, Stripe, Sentry, Todoist.
  "M128.33,122l7.59", "M58 98h76v14h", "M116,8L160,52", "M147.34,34.66", "M174,162c0,13.03", "M11.081 30.527", "M15.122 6.003L12.18",
  "M9.46 8.43l3.51", "M63.7076 110.284", "M45.317 2.07103", "M64 0h384a64", "M144.9,65.43a13.75", "M4.00024 0H28.0002",
  // Asana, Trello, Confluence, monday.com, Intercom, Airtable, Calendly, Figma.
  "M18.78 12.653c", "M162 24686C", "M162 930C162", "M26.1249 89.4621", "M31.171 20.31c0", "M90.039 12.367", "M21.9318 21.0618",
  "M11.9999 52.0001",
];
// Every mark is looked for: a fingerprint BRANDS_FILE no longer holds means the list wasn't kept with it.
const stale = brandPaths.filter((mark) => !readFileSync(BRANDS_FILE, "utf8").includes(mark));
if (stale.length > 0) found.push(`scripts/check-licences.mjs (brandPaths no longer in ${BRANDS_FILE}: ${stale.join(", ")})`);
for (const path of files) {
  const text = readFileSync(path, "utf8");
  if (path === MARKS_FILE) {
    if (!/THIRD_PARTY_NOTICES\.md/.test(text.split("\n").slice(0, 6).join("\n"))) found.push(`${path} (its header must point to THIRD_PARTY_NOTICES.md)`);
  } else if (markPaths.some((mark) => text.includes(mark))) {
    found.push(`${path} (an agent's mark belongs in ${MARKS_FILE})`);
  }
  if (path === BRANDS_FILE) {
    if (!/THIRD_PARTY_NOTICES\.md/.test(text.split("\n").slice(0, 6).join("\n"))) found.push(`${path} (its header must point to THIRD_PARTY_NOTICES.md)`);
  } else if (brandPaths.some((mark) => text.includes(mark))) {
    found.push(`${path} (an integration's mark belongs in ${BRANDS_FILE})`);
  }
}
if (found.length > 0) {
  console.error(`Code that can't be redistributed under AGPL-3.0:\n${found.map((path) => `  ${path}`).join("\n")}`);
  process.exit(1);
}

// What ships in the window (the lockfile's packages that aren't dev-only) must be under a licence that lets an AGPL-3.0
// app redistribute it (each allowed licence is compatible with AGPL-3.0; lib/shipped.mjs). The fonts are OFL. highlight.js (code blocks' highlighting, through lowlight) is BSD-3-Clause.
const lock = JSON.parse(readFileSync("package-lock.json", "utf8")).packages ?? {};
const shipped = shippedPackages(lock);
const refused = shipped.filter(([, entry]) => !npmLicences.has(entry.license));
if (refused.length > 0) {
  console.error(`Dependencies whose licence isn't one an AGPL-3.0 app can ship:\n${refused.map(([path, entry]) =>
    `  ${path.replace(/.*node_modules\//, "")} (${entry.license ?? "none stated"})`).join("\n")}`);
  process.exit(1);
}
// The highlighter must stay these two, so a lowlight update can't swap in a grammar package under another licence.
for (const [name, licence] of [["lowlight", "MIT"], ["highlight.js", "BSD-3-Clause"]]) {
  if (lock[`node_modules/${name}`]?.license !== licence) {
    console.error(`${name} should be ${licence}; the lockfile says ${lock[`node_modules/${name}`]?.license ?? "it isn't installed"}.`);
    process.exit(1);
  }
}

console.log(`${files.length} source files checked: none is licensed to Vixentio alone.`);
console.log(`${shipped.length} shipped dependencies checked: each is under ${[...npmLicences].join(", ")}.`);
