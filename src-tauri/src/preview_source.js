// Vix Code's component reader (preview_window.rs). Run once after a pick, as the body of an async function through
// WebKit's `callAsyncJavaScript`, with one argument, `mark`: the random value the picker (preview_picker.js) left on the
// picked element in `data-vixentio-picked`. It runs in the page's own world because that is where a React dev build
// keeps its fibers (another world sees the DOM, not the page's own properties on it), so the page could change what
// this answers: Rust treats the answer as the page's words, bounded and cleaned again, and shows a source path only
// when it is a file inside the lane's copy. It only reads own data properties (never calls a getter or anything of the
// page's), removes the mark and answers a small JSON string: the component's name, up to three components around it
// and where its JSX is (React's `_debugSource`, or the dev build's stack in React 19), or null.

const MARK = "data-vixentio-picked";
if (typeof mark !== "string" || !/^[0-9a-f]{32}$/.test(mark)) return null;
const element = document.querySelector("[" + MARK + '="' + mark + '"]');
if (!element) return null;

// An own data property's value; a getter (or anything else) is never run.
function own(object, key) {
  if (object === null || (typeof object !== "object" && typeof object !== "function")) return undefined;
  const found = Object.getOwnPropertyDescriptor(object, key);
  return found && "value" in found ? found.value : undefined;
}

const text = (value, max) => (typeof value === "string" ? value.slice(0, max) : undefined);
const count = (value) => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined);

function nameOf(type, depth = 0) {
  if (typeof type === "function") return text(own(type, "displayName"), 60) ?? text(own(type, "name"), 60);
  if (type && typeof type === "object" && depth < 3) {
    return text(own(type, "displayName"), 60) ?? nameOf(own(type, "render") ?? own(type, "type"), depth + 1);
  }
  return undefined;
}

// Where the JSX that made this fiber is: React's own record (React 18 and earlier with the dev JSX transform), else the
// first frame of the dev build's stack (React 19) that isn't React's or a dependency's.
function sourceOf(fiber) {
  const record = own(fiber, "_debugSource");
  const file = text(own(record, "fileName"), 500);
  if (file) return { file, line: count(own(record, "lineNumber")), column: count(own(record, "columnNumber")), approximate: false };
  const stack = text(own(own(fiber, "_debugStack"), "stack"), 4000);
  if (!stack) return undefined;
  for (const frame of stack.split("\n").slice(0, 20)) {
    const found = /((?:https?|file|webpack-internal|webpack):\/\/[^\s()]+?):(\d+):(\d+)\)?\s*$/.exec(frame);
    if (!found || /node_modules|\/\.vite\/deps\/|react-dom|jsx-dev-runtime|jsx-runtime/.test(found[1])) continue;
    return { file: found[1].slice(0, 500), line: Number(found[2]), column: Number(found[3]), approximate: true };
  }
  return undefined;
}

try {
  const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$") || name.startsWith("__reactInternalInstance$"));
  const host = key === undefined ? undefined : own(element, key);
  if (!host) return null;
  const names = [];
  let nearest;
  for (let fiber = own(host, "return"), steps = 0; fiber && steps < 200 && names.length < 4; fiber = own(fiber, "return"), steps += 1) {
    const type = own(fiber, "type");
    if (!type || typeof type === "string") continue;
    const name = nameOf(type);
    if (!name) continue;
    names.push(name);
    nearest ??= fiber;
  }
  const source = sourceOf(host) ?? (nearest && sourceOf(nearest));
  return JSON.stringify({ component: names[0], owners: names.slice(1), source });
} catch {
  return null;
} finally {
  element.removeAttribute(MARK);
}
