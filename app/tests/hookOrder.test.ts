import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// React counts a component's hooks: one below an early return is there in one draw and not in another, and the whole
// window stops. The preview answers at once, so it rarely draws the early return; the app always does.

const ROOTS = ["../src", "../../packages/ui/src"].map((path) => fileURLToPath(new URL(path, import.meta.url)));

/** Hooks called at a function's own level after a line there that may have returned already. */
function late(text: string): string[] {
  const found: string[] = [];
  let returned = false, block = false;
  for (const [at, line] of text.split("\n").entries()) {
    if (/^\S/u.test(line)) returned = block = false;
    if (/^ {2}if \(.*\) return\b/u.test(line) || (block && /^ {4}return\b/u.test(line))) returned = true;
    if (/^ {2}if \(.*\{$/u.test(line)) block = true;
    else if (/^ {2}\}/u.test(line)) block = false;
    if (returned && /^ {2}(?:const [^=]+= |let [^=]+= )?use[A-Z]\w*(?:<.*>)?\(/u.test(line)) found.push(`${at + 1}: ${line.trim()}`);
  }
  return found;
}

test("no component calls a hook after it may have returned", () => {
  const wrong = ROOTS.flatMap((root) => readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx"))
    .flatMap((file) => late(readFileSync(join(root, file), "utf8")).map((line) => `${relative(root, join(root, file))}:${line}`)));
  assert.deepEqual(wrong, []);
});

test("the guard sees the slips it is for", () => {
  assert.equal(late("function A() {\n  if (!x) return null;\n  const [all, setAll] = useState(false);\n}").length, 1);
  assert.equal(late("function A() {\n  if (!x) {\n    return <p />;\n  }\n  useEffect(() => {}, []);\n}").length, 1);
  assert.deepEqual(late("function A() {\n  const s = useStore();\n  if (!x) return null;\n  const y = used(s);\n}\nfunction B() {\n  const s = useStore();\n}"), []);
});
