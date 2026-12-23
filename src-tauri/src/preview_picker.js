// Vix Code's element picker (preview_window.rs). It runs as the body of an async function, through WebKit's
// `callAsyncJavaScript` in a content world of its own: the page's scripts share the DOM but can't see, replace or call
// anything here. It takes no arguments. It outlines the element under the pointer and answers, on a real click, a small
// JSON description of it (a string), or null on Escape, after 60 seconds or when the page goes away. It removes
// everything it added before it answers, except one attribute on the picked element, `data-vixentio-picked`, whose
// random value the answer carries: the component reader (preview_source.js) finds the element by it and removes it.
// Rust treats the answer as the page's words: parsed, bounded and cleaned again.

const LIMIT_MS = 60000;
const MARK = "data-vixentio-picked";
// The computed styles a pick carries (preview_design.rs STYLE_NAMES keeps only these).
const STYLES = [
  "display", "position", "width", "height", "flex-direction", "align-items", "justify-content", "gap", "margin", "padding",
  "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-align", "color", "background-color",
  "border", "border-radius", "box-shadow", "opacity",
];
const doc = document;
const root = doc.documentElement;
if (!root) return null;

const cut = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function describe(element) {
  const own = (name) => cut(element.getAttribute(name), 200);
  const labelled = (own("aria-labelledby").split(" ").map((id) => id && doc.getElementById(id)?.textContent).filter(Boolean).join(" "));
  const label = element.labels && element.labels[0] ? element.labels[0].textContent : "";
  const rect = element.getBoundingClientRect();
  const path = [];
  for (let node = element; node && node.nodeType === 1 && path.length < 6; node = node.parentElement) {
    let step = node.localName;
    if (node.id) {
      path.unshift(cut(step + "#" + node.id, 60));
      break;
    }
    if (node.classList.length) step += "." + cut(node.classList[0], 40);
    const parent = node.parentElement;
    if (parent) {
      const same = [...parent.children].filter((child) => child.localName === node.localName);
      if (same.length > 1) step += ":nth-of-type(" + (same.indexOf(node) + 1) + ")";
    }
    path.unshift(cut(step, 60));
    if (node === root) break;
  }
  const attributes = {};
  let count = 0;
  for (const attribute of element.attributes) {
    const name = attribute.name;
    if (count < 4 && name !== MARK && (name === "data-source" || name === "data-component" || name.startsWith("data-vixentio-"))) {
      attributes[cut(name, 60)] = cut(attribute.value, 120);
      count += 1;
    }
  }
  const computed = getComputedStyle(element);
  const styles = {};
  for (const name of STYLES) {
    const value = cut(computed.getPropertyValue(name), 80);
    if (value) styles[name] = value;
  }
  const mark = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  element.setAttribute(MARK, mark);
  return JSON.stringify({
    tag: cut(element.localName, 32),
    id: cut(element.id, 100),
    classes: [...element.classList].slice(0, 6).map((name) => cut(name, 60)),
    role: own("role").slice(0, 40),
    name: cut(own("aria-label") || labelled || own("alt") || own("title") || label, 120),
    text: cut(element.innerText ?? element.textContent, 200),
    box: {
      x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
    },
    path,
    attributes,
    styles,
    mark,
  });
}

return await new Promise((resolve) => {
  const host = doc.createElement("div");
  host.style.cssText = "all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;";
  const shadow = host.attachShadow({ mode: "closed" });
  const outline = doc.createElement("div");
  outline.style.cssText = "position: fixed; display: none; box-sizing: border-box; pointer-events: none; " +
    "border: 2px solid Highlight; background: color-mix(in srgb, Highlight 14%, transparent); border-radius: 2px;";
  const hint = doc.createElement("div");
  hint.textContent = "Click an element to send it to the agent. Esc cancels.";
  hint.style.cssText = "position: fixed; top: 8px; left: 50%; transform: translateX(-50%); pointer-events: none; " +
    "font: 12px -apple-system, system-ui, sans-serif; color: HighlightText; background: Highlight; padding: 4px 10px; border-radius: 6px;";
  shadow.append(outline, hint);
  root.append(host);

  let current = null;
  let done = false;
  const under = (event) => {
    const element = doc.elementFromPoint(event.clientX, event.clientY);
    return element instanceof Element && element !== host ? element : null;
  };
  const draw = () => {
    if (!current || !current.isConnected) {
      outline.style.display = "none";
      return;
    }
    const rect = current.getBoundingClientRect();
    outline.style.display = "block";
    outline.style.left = rect.left + "px";
    outline.style.top = rect.top + "px";
    outline.style.width = rect.width + "px";
    outline.style.height = rect.height + "px";
  };
  const move = (event) => {
    if (!event.isTrusted) return;
    current = under(event);
    draw();
  };
  const block = (event) => {
    if (!event.isTrusted) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === "click" && event.button === 0) {
      const element = under(event) ?? current;
      finish(element ? describe(element) : null);
    }
  };
  const key = (event) => {
    if (!event.isTrusted || event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    finish(null);
  };
  const leave = () => finish(null);
  const blocked = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "contextmenu"];
  const timer = setTimeout(leave, LIMIT_MS);

  function finish(value) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("scroll", draw, true);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("pagehide", leave, true);
    for (const type of blocked) window.removeEventListener(type, block, true);
    host.remove();
    resolve(value);
  }

  window.addEventListener("pointermove", move, true);
  window.addEventListener("scroll", draw, true);
  window.addEventListener("keydown", key, true);
  window.addEventListener("pagehide", leave, true);
  for (const type of blocked) window.addEventListener(type, block, true);
});
