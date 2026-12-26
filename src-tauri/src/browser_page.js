// Vix Code's lane browser: what an agent's call does in a page (src-tauri/src/browser.rs). Run by WebKit's
// callAsyncJavaScript in the main frame, in a content world of Vix Code's own ("VixCodeBrowser"), so the page's scripts
// share the DOM but can't see, replace or call anything here. Fixed text: Rust passes only `op` and plain data
// arguments (the origin it checked, refs, a key word, the agent's text, numbers). It answers by returning a JSON string; it never calls the
// app, opens anything, reads the page's storage, or reads a password or payment field's value.
const state = (globalThis.vixCodeBrowser ??= { refs: new Map(), page: null, ours: new WeakSet(), overlay: null });

// Refs are held strongly. This world's wrappers for the page's elements are its own: with only a weak reference WebKit
// may collect a wrapper between two calls even though the element is still on the page, and every ref would read as
// gone. The list is bounded (one ref per snapshot line) and replaced by every snapshot; a new document or address
// drops it, so an old page's elements are never kept or acted on.
// `state` lives in this world's global, which lasts only while Rust keeps the world object (browser.rs `OWN_WORLD`)
// and only for one document: a navigation or reload gives the next document a new, empty global. The document check
// below covers a document that keeps its global (the first blank page's), and the address check covers pushState.
// Both are stable between calls: `state.page` holds the document's wrapper, so this world answers the same one.
const MAX_REFS = 600;
const pageKey = () => document.URL.split("#")[0];
function forgetRefs() {
  state.refs = new Map();
  state.page = { document, key: pageKey() };
}
if (!state.page || state.page.document !== document || state.page.key !== pageKey()) forgetRefs();

// Fields an agent never types into and whose values a snapshot never reads: passwords, payment cards, one-time codes.
const SECRET_WORDS = /pass(word|code|phrase)?|pwd|card.?(number|num|no)|cc.?(num|number|csc|cvc|exp)|cvc|cvv|csc|security.?code|iban|routing|account.?number|ssn|social.?security|one.?time|otp|2fa|totp|\bpin\b/i;
const SECRET_AUTOCOMPLETE = /password|cc-|one-time-code/;

function labelText(element) {
  const parts = [];
  const by = element.getAttribute && element.getAttribute("aria-labelledby");
  if (by) for (const id of by.split(/\s+/)) { const found = document.getElementById(id); if (found) parts.push(found.textContent || ""); }
  if (element.labels) for (const label of element.labels) parts.push(label.textContent || "");
  return parts.join(" ");
}

function isSecret(element) {
  const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
    || element.isContentEditable;
  if (!field) return false;
  if (element instanceof HTMLInputElement && element.type === "password") return true;
  if (SECRET_AUTOCOMPLETE.test((element.getAttribute("autocomplete") || "").toLowerCase())) return true;
  const words = [element.getAttribute("name"), element.id, element.getAttribute("aria-label"), element.getAttribute("placeholder"), labelText(element)];
  return SECRET_WORDS.test(words.filter(Boolean).join(" "));
}

const TEXT_INPUTS = new Set(["", "text", "search", "email", "url", "tel", "number", "date", "datetime-local", "month", "week", "time"]);
function editable(element) {
  if (element instanceof HTMLTextAreaElement) return !element.disabled && !element.readOnly;
  if (element instanceof HTMLInputElement) return TEXT_INPUTS.has(element.type) && !element.disabled && !element.readOnly;
  return element.isContentEditable;
}

const oneLine = (text, max) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function hidden(element) {
  if (state.ours.has(element)) return true;
  if (typeof element.checkVisibility === "function") return !element.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
  const style = getComputedStyle(element);
  return style.display === "none" || style.visibility === "hidden";
}

const IMPLICIT = { A: "link", BUTTON: "button", SELECT: "combobox", TEXTAREA: "textbox", NAV: "navigation", MAIN: "main", HEADER: "banner",
  FOOTER: "contentinfo", FORM: "form", UL: "list", OL: "list", LI: "listitem", TABLE: "table", TR: "row", TD: "cell", TH: "columnheader",
  DIALOG: "dialog", SUMMARY: "button", ASIDE: "complementary", IMG: "img", IFRAME: "iframe", LABEL: "label", OPTION: "option" };
const INTERACTIVE = new Set(["link", "button", "textbox", "searchbox", "checkbox", "radio", "combobox", "slider", "spinbutton", "switch",
  "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "clickable", "file"]);

// A role the page wrote counts only as a plain word: it stands in the snapshot unquoted.
const ROLE = /^[a-z][a-z-]{0,30}$/;

function roleOf(element) {
  const explicit = (element.getAttribute("role") || "").trim().split(/\s+/)[0].toLowerCase();
  if (ROLE.test(explicit)) return explicit;
  const tag = element.tagName;
  if (/^H[1-6]$/.test(tag)) return "heading";
  if (tag === "A") return element.hasAttribute("href") ? "link" : null;
  if (tag === "INPUT") {
    const type = element.type;
    if (type === "hidden") return null;
    if (type === "file") return "file";
    if (["button", "submit", "reset", "image"].includes(type)) return "button";
    if (type === "checkbox" || type === "radio") return type;
    if (type === "range") return "slider";
    if (type === "search") return "searchbox";
    return "textbox";
  }
  if (element.isContentEditable && element.parentElement && !element.parentElement.isContentEditable) return "textbox";
  if (IMPLICIT[tag]) return IMPLICIT[tag];
  if (element.tabIndex >= 0 && element.hasAttribute("tabindex")) return "clickable";
  if (getComputedStyle(element).cursor === "pointer" && !(element.parentElement && getComputedStyle(element.parentElement).cursor === "pointer")) return "clickable";
  return null;
}

function nameOf(element, role) {
  const aria = element.getAttribute("aria-label") || labelText(element) || element.getAttribute("alt") || element.getAttribute("title");
  if (aria) return oneLine(aria, 100);
  if (["textbox", "searchbox", "combobox"].includes(role)) return oneLine(element.getAttribute("placeholder"), 100);
  if (["link", "button", "heading", "clickable", "tab", "menuitem", "option", "cell", "columnheader", "listitem", "label"].includes(role)) return oneLine(element.innerText ?? element.textContent, 100);
  return "";
}

// Whether it's checked, for what can be: `[checked]`, `[not checked]` or `[partly checked]`.
function checkedWord(element, role) {
  const native = element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio");
  const aria = element.getAttribute("aria-checked") ?? element.getAttribute("aria-pressed");
  if (native ? element.indeterminate : aria === "mixed") return "[partly checked]";
  if (native ? element.checked : aria === "true") return "[checked]";
  return native || aria === "false" || ["checkbox", "radio", "switch"].includes(role) ? "[not checked]" : null;
}

const isDisabled = (element) => element.matches(":disabled") || element.getAttribute("aria-disabled") === "true";

// A drop-down list's options as the agent reads them (they have no refs: `select` takes one by its label or value).
const MAX_OPTIONS = 40;
const optionOff = (option) => option.disabled || !!option.closest("optgroup")?.disabled;
function optionLines(element) {
  const options = [...element.options];
  const chosen = options.findIndex((option) => option.selected);
  // A long list keeps its first options and the chosen one, and says how many it leaves out.
  const shown = options.filter((option, index) => index < MAX_OPTIONS || index === chosen);
  const lines = shown.map((option) => {
    const label = oneLine(option.label, 100);
    const parts = ["- option", JSON.stringify(label)];
    if (option.value !== label) parts.push(`[value=${JSON.stringify(oneLine(option.value, 100))}]`);
    if (option.selected) parts.push("[selected]");
    if (optionOff(option)) parts.push("[disabled]");
    return parts.join(" ");
  });
  if (shown.length < options.length) lines.push(`- ${options.length - shown.length} more options not listed`);
  return lines;
}

// A heading's level: 1 to 9 as the page says, else its tag's, else 2.
function levelOf(element) {
  const said = (element.getAttribute("aria-level") || "").trim();
  return /^[1-9]$/.test(said) ? said : /^H([1-6])$/.exec(element.tagName)?.[1] ?? "2";
}

// Every string of the page's in a line goes through JSON.stringify, so a page can't write a line, a ref or a state of
// its own; the rest are Vix Code's words, numbers, a plain role word and a level's one digit.
function snapshot() {
  forgetRefs();
  const lines = [];
  let chars = 0;
  let truncated = false;
  const push = (depth, text) => {
    if (lines.length >= 600 || chars > 24000) { truncated = true; return false; }
    const entry = "  ".repeat(Math.min(depth, 20)) + text;
    lines.push(entry);
    chars += entry.length + 1;
    return true;
  };
  const walk = (node, depth) => {
    if (truncated) return;
    for (const child of node.childNodes) {
      if (truncated) return;
      if (child.nodeType === Node.TEXT_NODE) {
        const words = oneLine(child.textContent, 160);
        if (words && !(node instanceof Element && INTERACTIVE.has(roleOf(node) || ""))) push(depth, `- text ${JSON.stringify(words)}`);
        continue;
      }
      if (!(child instanceof Element) || ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "svg"].includes(child.tagName) || hidden(child)) continue;
      const role = roleOf(child);
      if (role && role !== "label") {
        const parts = [`- ${role}`];
        const name = nameOf(child, role);
        if (name) parts.push(JSON.stringify(name));
        if (role === "heading") parts.push(`[level=${levelOf(child)}]`);
        const secret = isSecret(child);
        if (secret) parts.push("[secret field: typing refused]");
        else if ((child instanceof HTMLInputElement || child instanceof HTMLTextAreaElement || child instanceof HTMLSelectElement) && editable(child) || child instanceof HTMLSelectElement) {
          const value = oneLine(child.value, 100);
          if (value) parts.push(`[value=${JSON.stringify(value)}]`);
        }
        if (role === "file") parts.push("[file chooser: the person's]");
        const checked = checkedWord(child, role);
        if (checked) parts.push(checked);
        if (child.getAttribute("aria-expanded") === "true") parts.push("[expanded]");
        if (child.getAttribute("aria-selected") === "true") parts.push("[selected]");
        if (isDisabled(child)) parts.push("[disabled]");
        if (INTERACTIVE.has(role) && state.refs.size < MAX_REFS) {
          const ref = `e${state.refs.size + 1}`;
          state.refs.set(ref, child);
          parts.push(`[ref=${ref}]`);
        }
        if (!push(depth, parts.join(" "))) return;
        if (role === "iframe") continue;
        if (child instanceof HTMLSelectElement) {
          if (!secret) for (const line of optionLines(child)) if (!push(depth + 1, line)) return;
          continue;
        }
        if (!INTERACTIVE.has(role) || role === "clickable") walk(child.shadowRoot ?? child, depth + 1);
      } else {
        walk(child.shadowRoot ?? child, depth);
      }
    }
  };
  if (document.body) walk(document.body, 0);
  return { text: lines.join("\n"), refs: state.refs.size, truncated };
}

function target(ref) {
  const element = state.refs.get(String(ref));
  return element instanceof Element && element.isConnected ? element : null;
}

// A ring where the agent clicked or typed, drawn over the page for a moment: it takes no pointer events and is
// removed before any picture is taken.
function highlight(element) {
  clearOverlay();
  const rect = element.getBoundingClientRect();
  const host = document.createElement("div");
  state.ours.add(host);
  const root = host.attachShadow({ mode: "closed" });
  const ring = document.createElement("div");
  const size = 28;
  Object.assign(host.style, { position: "fixed", inset: "0", pointerEvents: "none", zIndex: "2147483647" });
  Object.assign(ring.style, { position: "fixed", left: `${rect.left + rect.width / 2 - size / 2}px`, top: `${rect.top + rect.height / 2 - size / 2}px`,
    width: `${size}px`, height: `${size}px`, borderRadius: "50%", border: "3px solid #3B82F6", background: "rgba(59,130,246,0.18)",
    boxShadow: "0 0 0 4px rgba(59,130,246,0.25)" });
  root.append(ring);
  (document.body || document.documentElement).append(host);
  state.overlay = host;
  setTimeout(() => { if (state.overlay === host) clearOverlay(); }, 900);
}

function clearOverlay() {
  if (state.overlay) { state.overlay.remove(); state.overlay = null; }
}

function center(element) {
  element.scrollIntoView({ block: "center", inline: "center" });
  const rect = element.getBoundingClientRect();
  return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
}

function click(element) {
  const at = center(element);
  highlight(element);
  const options = { bubbles: true, cancelable: true, composed: true, button: 0, ...at };
  element.dispatchEvent(new PointerEvent("pointerdown", { ...options, pointerType: "mouse", isPrimary: true }));
  element.dispatchEvent(new MouseEvent("mousedown", options));
  element.focus?.({ preventScroll: true });
  element.dispatchEvent(new PointerEvent("pointerup", { ...options, pointerType: "mouse", isPrimary: true }));
  element.dispatchEvent(new MouseEvent("mouseup", options));
  element.click();
}

// Moves the pointer onto the element as scripts see it (menus and tooltips that open on mouseenter or mouseover). The
// real pointer stays the person's, so styles that only CSS `:hover` shows don't appear.
function hover(element) {
  const options = { cancelable: true, composed: true, ...center(element) };
  const before = state.hovered?.isConnected && state.hovered !== element ? state.hovered : null;
  const mouse = { pointerType: "mouse", pointerId: 1, isPrimary: true };
  const chain = (from, until) => { const all = []; for (let at = from; at && !(until && at.contains(until)); at = at.parentElement) all.push(at); return all; };
  if (before) {
    before.dispatchEvent(new PointerEvent("pointerout", { ...options, ...mouse, bubbles: true, relatedTarget: element }));
    before.dispatchEvent(new MouseEvent("mouseout", { ...options, bubbles: true, relatedTarget: element }));
    for (const left of chain(before, element)) {
      left.dispatchEvent(new PointerEvent("pointerleave", { ...options, ...mouse, relatedTarget: element }));
      left.dispatchEvent(new MouseEvent("mouseleave", { ...options, relatedTarget: element }));
    }
  }
  if (state.hovered !== element) {
    element.dispatchEvent(new PointerEvent("pointerover", { ...options, ...mouse, bubbles: true, relatedTarget: before }));
    element.dispatchEvent(new MouseEvent("mouseover", { ...options, bubbles: true, relatedTarget: before }));
    for (const entered of chain(element, before).reverse()) {
      entered.dispatchEvent(new PointerEvent("pointerenter", { ...options, ...mouse, relatedTarget: before }));
      entered.dispatchEvent(new MouseEvent("mouseenter", { ...options, relatedTarget: before }));
    }
  }
  element.dispatchEvent(new PointerEvent("pointermove", { ...options, ...mouse, bubbles: true }));
  element.dispatchEvent(new MouseEvent("mousemove", { ...options, bubbles: true }));
  state.hovered = element;
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// Drags one element onto another: the browser's own drag events for an element that's `draggable`, else a pressed
// pointer that moves there in steps (sortable lists, sliders and canvases listen for that).
async function drag(from, to) {
  const start = center(from);
  highlight(from);
  const native = from.closest('[draggable="true"]') ?? (from.draggable ? from : null);
  const mouse = { pointerType: "mouse", pointerId: 1, isPrimary: true };
  const send = (element, name, at, buttons) => {
    const options = { bubbles: true, cancelable: true, composed: true, button: 0, buttons, ...at };
    element.dispatchEvent(new PointerEvent(`pointer${name}`, { ...options, ...mouse }));
    element.dispatchEvent(new MouseEvent(`mouse${name}`, options));
  };
  send(from, "down", start, 1);
  const visible = (rect) => rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
  if (!visible(to.getBoundingClientRect())) to.scrollIntoView({ block: "center", inline: "center" });
  const rect = to.getBoundingClientRect();
  const end = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
  if (native) {
    const dataTransfer = new DataTransfer();
    const fire = (element, name, at) => element.dispatchEvent(new DragEvent(name, { bubbles: true, cancelable: true, composed: true, dataTransfer, ...at }));
    if (!fire(native, "dragstart", start)) return false;
    await pause(20);
    fire(to, "dragenter", end);
    // A drop happens only where the page accepts one, by cancelling dragover.
    const accepted = !fire(to, "dragover", end);
    await pause(20);
    fire(to, accepted ? "drop" : "dragleave", end);
    fire(native, "dragend", end);
    return accepted;
  }
  const steps = 8;
  for (let step = 1; step <= steps; step += 1) {
    const at = { clientX: start.clientX + ((end.clientX - start.clientX) * step) / steps, clientY: start.clientY + ((end.clientY - start.clientY) * step) / steps };
    send(document.elementFromPoint(at.clientX, at.clientY) ?? document.body, "move", at, 1);
    await pause(20);
  }
  send(document.elementFromPoint(end.clientX, end.clientY) ?? to, "up", end, 0);
  return true;
}

// Chooses one option of a drop-down list by its label, else by its value, as a person's choice does: the page sees
// `input` and `change`.
function choose(element, wanted) {
  const options = [...element.options];
  const same = (text) => oneLine(text, 1000) === oneLine(wanted, 1000);
  const alike = options.filter((option) => oneLine(option.label, 1000).toLowerCase() === oneLine(wanted, 1000).toLowerCase());
  const found = options.find((option) => same(option.label)) ?? options.find((option) => option.value === wanted) ?? (alike.length === 1 ? alike[0] : null);
  if (!found) return "noOption";
  if (optionOff(found)) return "disabled";
  center(element);
  highlight(element);
  element.focus({ preventScroll: true });
  if (element.selectedIndex === found.index && element.selectedOptions.length === 1) return null;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex").set.call(element, found.index);
  element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return null;
}

function setValue(element, value) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, value);
  element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: value }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

const FOCUSABLE = "a[href], button, input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex='-1']), [contenteditable='true']";

function press(key) {
  const element = document.activeElement && document.activeElement !== document.documentElement ? document.activeElement : document.body;
  if (!element) return;
  const names = { Space: " " };
  const init = { key: names[key] ?? key, code: key, bubbles: true, cancelable: true, composed: true };
  const proceed = element.dispatchEvent(new KeyboardEvent("keydown", init));
  if (proceed) {
    const field = (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && editable(element);
    if (key === "Enter") {
      if (element instanceof HTMLInputElement && element.form) element.form.requestSubmit();
      else if (element instanceof HTMLButtonElement || element instanceof HTMLAnchorElement) element.click();
    } else if (key === "Space" && (element instanceof HTMLButtonElement || (element instanceof HTMLInputElement && ["checkbox", "radio", "button", "submit"].includes(element.type)))) {
      element.click();
    } else if (key === "Tab") {
      const all = [...document.querySelectorAll(FOCUSABLE)].filter((item) => !hidden(item) && !item.disabled);
      const next = all[(all.indexOf(element) + 1) % Math.max(all.length, 1)];
      next?.focus();
    } else if ((key === "Backspace" || key === "Delete") && field && !isSecret(element)) {
      const value = element.value;
      const start = element.selectionStart ?? value.length;
      const end = element.selectionEnd ?? value.length;
      const from = start !== end ? start : key === "Backspace" ? Math.max(0, start - 1) : start;
      const to = start !== end ? end : key === "Backspace" ? start : Math.min(value.length, end + 1);
      setValue(element, value.slice(0, from) + value.slice(to));
    } else if (!field) {
      const step = { ArrowDown: [0, 40], ArrowUp: [0, -40], ArrowRight: [40, 0], ArrowLeft: [-40, 0], PageDown: [0, innerHeight * 0.85],
        PageUp: [0, -innerHeight * 0.85], Space: [0, innerHeight * 0.85], Home: [0, -1e9], End: [0, 1e9] }[key];
      if (step) scrollBy(step[0], step[1]);
    }
  }
  element.dispatchEvent(new KeyboardEvent("keyup", init));
}

const answer = (value) => JSON.stringify(value);

// The tab can go to another page between Rust's check and this script: then nothing is read or done here.
if (new URL(document.URL).origin !== origin) return answer({ error: "moved" });

// How far the page scrolls sideways and what reaches out furthest: what a page that doesn't fit its width is told by.
function sideways() {
  const root = document.scrollingElement ?? document.documentElement;
  const overflow = (element) => (element ? getComputedStyle(element).overflowX : "visible");
  const whole = overflow(document.documentElement);
  // What the page itself cuts off at its edge, such as a decoration, nobody can scroll to.
  const over = /hidden|clip/.test(whole === "visible" ? overflow(document.body) : whole) ? 0 : Math.max(0, root.scrollWidth - root.clientWidth);
  if (over < 2) return { sideways: 0, widest: "" };
  let widest = null, edge = root.clientWidth + 1, left = 5000;
  const walk = (parent) => {
    for (const element of parent.children) {
      if (left-- <= 0) return;
      const { width, height, right } = element.getBoundingClientRect();
      if (width && height && right + root.scrollLeft > edge) [widest, edge] = [element, right + root.scrollLeft];
      // A box that scrolls or cuts off by itself keeps what is in it.
      if (overflow(element) === "visible") walk(element);
    }
  };
  if (document.body) walk(document.body);
  const name = widest && widest.localName + (widest.id ? `#${widest.id}` : widest.classList[0] ? `.${widest.classList[0]}` : "");
  return { sideways: over, widest: oneLine(name, 60) };
}

// The app's own pages this one links to. A place on a page isn't one, unless the app keeps its pages behind the #.
const pages = () => [...new Set([...document.links].filter((link) => link.origin === new URL(document.URL).origin && !link.hasAttribute("download"))
  .map((link) => (link.hash.startsWith("#/") ? link.href : link.href.split("#")[0])))].slice(0, 40);

switch (op) {
  case "snapshot":
    return answer(snapshot());
  case "click": {
    const element = target(ref);
    if (!element) return answer({ error: "stale" });
    if (element instanceof HTMLInputElement && element.type === "file") return answer({ error: "file" });
    if (element instanceof HTMLSelectElement) return answer({ error: "useSelect" });
    click(element);
    return answer({ ok: true });
  }
  case "type": {
    const element = target(ref);
    if (!element) return answer({ error: "stale" });
    if (isSecret(element)) return answer({ error: "secret" });
    if (element instanceof HTMLSelectElement) return answer({ error: "useSelect" });
    if (!editable(element)) return answer({ error: "notEditable" });
    center(element);
    highlight(element);
    element.focus({ preventScroll: true });
    if (element.isContentEditable && !(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
      document.getSelection()?.selectAllChildren(element);
      document.execCommand("insertText", false, String(text));
    } else {
      setValue(element, String(text));
    }
    if (submit === "true") press("Enter");
    return answer({ ok: true });
  }
  case "select": {
    const element = target(ref);
    if (!element) return answer({ error: "stale" });
    if (isSecret(element)) return answer({ error: "secret" });
    if (!(element instanceof HTMLSelectElement)) return answer({ error: "notSelect" });
    if (isDisabled(element)) return answer({ error: "disabled" });
    const problem = choose(element, String(option));
    return answer(problem ? { error: problem } : { ok: true });
  }
  case "hover": {
    const element = target(ref);
    if (!element) return answer({ error: "stale" });
    hover(element);
    return answer({ ok: true });
  }
  case "drag": {
    const element = target(ref);
    const onto = target(to);
    if (!element || !onto) return answer({ error: "stale" });
    return answer((await drag(element, onto)) ? { ok: true } : { error: "noDrop" });
  }
  case "viewport":
    return answer({ width: innerWidth, height: innerHeight, ...sideways(), pages: pages() });
  case "press":
    press(String(key));
    return answer({ ok: true });
  case "scroll": {
    if (ref) {
      const element = target(ref);
      if (!element) return answer({ error: "stale" });
      element.scrollIntoView({ block: "center", inline: "center" });
    } else {
      const screens = Math.min(Math.max(Number(amount) || 1, 1), 10);
      const step = { up: [0, -innerHeight], down: [0, innerHeight], left: [-innerWidth, 0], right: [innerWidth, 0] }[direction] ?? [0, 0];
      scrollBy(step[0] * 0.85 * screens, step[1] * 0.85 * screens);
    }
    return answer({ ok: true });
  }
  case "hasText":
    return answer({ met: !!document.body && document.body.innerText.includes(String(text)) });
  case "clear":
    clearOverlay();
    return answer({ ok: true });
  default:
    return answer({ error: "unknown" });
}
