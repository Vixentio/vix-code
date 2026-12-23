// Until the website's shared package exists (design § 10.4), packages/ui/src/semantic.css is a byte-for-byte copy of
// the website's src/styles/semantic.css. This says whether they still match.
// Usage: node scripts/check-token-drift.mjs <path to a website checkout>
import { readFileSync } from "node:fs";
import { join } from "node:path";

const website = process.argv[2];
if (!website) {
  console.error("usage: node scripts/check-token-drift.mjs <website checkout>");
  process.exit(64);
}
const ours = readFileSync(new URL("../packages/ui/src/semantic.css", import.meta.url), "utf8");
const theirs = readFileSync(join(website, "src/styles/semantic.css"), "utf8");
if (ours !== theirs) {
  console.error("packages/ui/src/semantic.css differs from the website's src/styles/semantic.css: copy it again.");
  process.exit(1);
}
console.log("Tokens match the website.");
