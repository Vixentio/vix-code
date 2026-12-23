// A team page's HTML made safe to show (docs/team-pages.md). The same file is in Vix Code (app/src/model/pageHtml.ts) and
// on the website (src/editor/pages/pageHtml.ts); keep them the same.
//
// The page is whatever an agent or a teammate wrote. What keeps it harmless is the frame it's shown in: no script runs
// there, nothing connects, its origin is nobody's, and the window around it refuses to let the frame go anywhere. This
// takes out what couldn't work there anyway, for two reasons. Before a page is shared, what leaves the computer is then
// what the person sees: no scripts and no notes hidden in the file. And before it's shown, whatever a client sent, there
// is nothing to press that would go anywhere and no field to type a password into.

/** The server's limit, in bytes of UTF-8. */
export const PAGE_BYTES = 400_000;

/** Said by the page itself too, first in its head, beside the frame's own. */
export const PAGE_POLICY = "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

export interface PageHtml {
  html: string;
  bytes: number;
  /** The page's own title, or "". */
  title: string;
  /** What was taken out or won't show, in words. */
  missing: string[];
}

/** Run, load, navigate, or hold a document of their own. The last ones are SVG's animations, which can set an address. */
const GONE = "script, noscript, base, link, meta, iframe, frame, frameset, fencedframe, object, embed, applet, portal, template, animate, set, animateMotion, animateTransform";
const FIELDS = "input, textarea, select, button";
/** Attributes that act, open, or name something elsewhere. */
const ACTS = new Set(["action", "formaction", "ping", "srcdoc", "srcset", "imagesrcset", "http-equiv", "manifest", "target", "download", "nonce", "is",
  "autofocus", "autoplay", "contenteditable", "background", "cite", "longdesc", "profile", "codebase", "archive", "data", "usemap", "lowsrc", "dynsrc",
  "attributionsrc", "commandfor", "popovertarget", "slot"]);
const MEDIA = /^data:(?:image|audio|video)\//i;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

interface Found { scripts: number; files: number; links: number; fields: number }

function clean(source: string, found: Found): Document {
  const page = new DOMParser().parseFromString(source.replace(/\r\n?/g, "\n").replace(CONTROL, " ").replace(/\p{Surrogate}/gu, "\ufffd"), "text/html");
  const notes = page.createTreeWalker(page, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION);
  const hidden: ChildNode[] = [];
  while (notes.nextNode()) hidden.push(notes.currentNode as ChildNode);
  for (const note of hidden) note.remove();

  for (const each of page.querySelectorAll(GONE)) {
    const name = each.localName;
    if (name === "script") found.scripts += 1;
    else if (["iframe", "frame", "object", "embed", "applet", "portal"].includes(name) || (name === "link" && /\b(?:stylesheet|icon)\b/i.test(each.getAttribute("rel") ?? ""))) found.files += 1;
    each.remove();
  }
  // A form's fields stay to be looked at, in a plain box; nobody can fill them in.
  for (const form of page.querySelectorAll("form")) {
    const box = page.createElement("div");
    for (const { name, value } of form.attributes) if (name === "class" || name === "id" || name === "style") box.setAttribute(name, value);
    box.append(...form.childNodes);
    form.replaceWith(box);
  }
  for (const field of page.querySelectorAll(FIELDS)) {
    if (!field.hasAttribute("disabled")) found.fields += 1;
    field.setAttribute("disabled", "");
  }
  for (const each of page.querySelectorAll("*")) {
    for (const { name, value } of [...each.attributes]) {
      const plain = name.toLowerCase().replace(/^.*:/, "");
      const address = value.trim();
      if (plain === "href") {
        // A place on the same page, or a picture an SVG carries inside itself.
        if (address.startsWith("#") || (/^(?:image|feimage)$/i.test(each.localName) && MEDIA.test(address))) continue;
        if (each.localName === "a" || each.localName === "area") found.links += 1;
        else found.files += 1;
      } else if (plain === "src" || plain === "poster") {
        if (MEDIA.test(address)) continue;
        if (address) found.files += 1;
      } else if (!plain.startsWith("on") && !ACTS.has(plain)) continue;
      each.removeAttribute(name);
    }
  }
  return page;
}

/** What the page's styles ask for that isn't in the page. */
function styleFiles(page: Document): number {
  const styles = [...page.querySelectorAll("style")].map((each) => each.textContent ?? "").concat([...page.querySelectorAll("[style]")].map((each) => each.getAttribute("style") ?? "")).join("\n");
  return [...styles.matchAll(/url\(\s*["']?\s*(?!["']?\s*(?:data:|#))[^)\s]/gi)].length + [...styles.matchAll(/@import\s+["']/gi)].length;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The page as it can be shown, whole, or null when nothing of it is left to see. */
export function pageHtml(source: string): PageHtml | null {
  const found: Found = { scripts: 0, files: 0, links: 0, fields: 0 };
  let html = source;
  // What a parser reads back can differ from what was written out (SVG and MathML), so it's cleaned until it stays the same.
  for (let round = 0; round < 6; round += 1) {
    const page = clean(html, round ? { scripts: 0, files: 0, links: 0, fields: 0 } : found);
    if (!page.body || !(page.body.textContent?.trim() || page.body.querySelector("img, svg, video, audio, input, textarea, select, button, hr, [style], [class]"))) return null;
    if (!round) found.files += styleFiles(page);
    const policy = page.createElement("meta");
    policy.setAttribute("http-equiv", "Content-Security-Policy");
    policy.setAttribute("content", PAGE_POLICY);
    const charset = page.createElement("meta");
    charset.setAttribute("charset", "utf-8");
    page.head.prepend(charset, policy);
    const written = `<!doctype html>\n${page.documentElement.outerHTML}`;
    if (written === html) {
      return {
        html, bytes: new TextEncoder().encode(html).byteLength, title: page.title.replace(/\s+/g, " ").trim().slice(0, 120),
        missing: [
          ...(found.scripts ? [`${count(found.scripts, "script")}, with anything ${found.scripts === 1 ? "it draws or does" : "they draw or do"}`] : []),
          ...(found.files ? [`${count(found.files, "picture, style or other file", "pictures, styles or other files")} kept outside this page`] : []),
          ...(found.links ? [`${count(found.links, "link")} to other pages (the words stay)`] : []),
          ...(found.fields ? [`${count(found.fields, "field or button", "fields and buttons")}, which can be seen but not used`] : []),
        ],
      };
    }
    html = written;
  }
  return null;
}
