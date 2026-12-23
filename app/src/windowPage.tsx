// The extra windows themselves (docs/architecture.md › More than one window): the main window's page opens each at
// `window.html`, an empty page of the app's own with no script, gives it the same styles and draws into it.

import { extraWindows, WindowContext, type AppWindow } from "@vixentio/ui/window";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { onDrag } from "./windowDrag.ts";

/** How long a new window's empty page may take to load. */
const LOAD_MS = 10_000;

export const PAGE = "/window.html";

/** Opens it. The core reads the id and the kind of page, and refuses every other address. */
export function openPage(id: string, kind: string): AppWindow | null {
  return window.open(`${PAGE}?w=${id}&kind=${kind}`, "", "popup,width=960,height=760") as AppWindow | null;
}

/** Resolves once the window shows its own page: until then it has an empty one the browser throws away. */
function loaded(win: AppWindow): Promise<HTMLElement> {
  const until = performance.now() + LOAD_MS;
  return new Promise((resolve, reject) => {
    const look = () => {
      const root = win.document?.readyState === "complete" ? win.document.getElementById("root") : null;
      if (root) resolve(root);
      else if (win.closed || performance.now() > until) reject(new Error("The window's page didn't load."));
      else setTimeout(look, 8);
    };
    look();
  });
}

/** The main window's styles, theme and zoom, now and as they change. */
function follow(page: Document): () => void {
  const copies = new Map<Node, Node>();
  const styles = () => {
    const from = [...document.head.querySelectorAll<HTMLElement>("style, link[rel=stylesheet]")];
    for (const [source, copy] of copies) if (!from.includes(source as HTMLElement)) { (copy as Element).remove(); copies.delete(source); }
    for (const source of from) {
      const copy = copies.get(source);
      if (copy) {
        if (copy.textContent !== source.textContent) copy.textContent = source.textContent;
        continue;
      }
      const made = page.importNode(source, true);
      copies.set(source, made);
      page.head.append(made);
    }
  };
  const root = () => {
    const { dataset } = document.documentElement;
    for (const key of Object.keys(page.documentElement.dataset)) if (!(key in dataset)) delete page.documentElement.dataset[key];
    Object.assign(page.documentElement.dataset, dataset);
    page.documentElement.style.setProperty("--font-mono", document.documentElement.style.getPropertyValue("--font-mono"));
  };
  styles();
  root();
  const head = new MutationObserver(styles);
  head.observe(document.head, { childList: true, subtree: true, characterData: true });
  const attributes = new MutationObserver(root);
  attributes.observe(document.documentElement, { attributes: true });
  return () => { head.disconnect(); attributes.disconnect(); };
}

/** The styles have arrived, so the first picture isn't bare. */
async function styled(page: Document) {
  const links = [...page.head.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")].filter((link) => !link.sheet);
  await Promise.all(links.map((link) => new Promise((done) => {
    link.addEventListener("load", done, { once: true });
    link.addEventListener("error", done, { once: true });
  })));
}

export interface PageEvents {
  /** The person closed it (the core says so too). */
  gone(): void;
  /** It got the keyboard, or gave it away. */
  focus(on: boolean): void;
  /** Someone works in it (a key, a click, the wheel). */
  active(): void;
  /** Its empty top row was pressed: the window moves, or zooms on a double click. */
  drag(action: "move" | "zoom"): void;
}

/** Draws `children` into the window; the answer takes it all away again. */
export async function drawPage(win: AppWindow, children: ReactNode, events: PageEvents): Promise<() => void> {
  const element = await loaded(win);
  const page = win.document;
  const unfollow = follow(page);
  await styled(page);
  extraWindows.add(win);
  const root = createRoot(element, { identifierPrefix: "w-" });
  root.render(<StrictMode><WindowContext value={win}>{children}</WindowContext></StrictMode>);
  // The core's word that it closed comes after; this one comes with the page.
  win.addEventListener("pagehide", () => events.gone(), { once: true });
  win.addEventListener("focus", () => events.focus(true));
  win.addEventListener("blur", () => events.focus(false));
  for (const name of ["keyup", "click", "wheel"]) win.addEventListener(name, () => events.active(), { passive: true });
  onDrag(win, events.drag);
  return () => {
    extraWindows.delete(win);
    unfollow();
    // Taken down once React isn't in the middle of drawing (an action in this very window can close it).
    setTimeout(() => root.unmount(), 0);
  };
}

/** The main window's page is going away (a reload): what is drawn here can't act any more, and says so. */
export function farewell(win: AppWindow) {
  const words = win.document.createElement("p");
  words.setAttribute("role", "alert");
  words.className = "flex h-screen items-center justify-center bg-surface-content px-8 text-center text-fg-secondary";
  words.textContent = "The main window is reloading, so this window closes. What you typed is kept.";
  win.document.body.replaceChildren(words);
}

/** The extra window with the keyboard, or null for the main one. */
export function frontPage(): AppWindow | null {
  for (const win of extraWindows) if (!win.closed && win.document.hasFocus()) return win;
  return null;
}
