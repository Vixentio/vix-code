// Vixentio's style adapter for the free, MIT affectUI items in this folder. They add their CSS as a React 19
// <style href precedence> element, which the app's CSP (`style-src 'self'`) blocks; `AffectStyle` puts the same CSS
// on a constructed stylesheet instead (CSSOM, which the CSP allows), once per id and window, for the page's life.

import { useWindow, type AppWindow } from "../window.ts";

const adopted = new WeakMap<Document, Set<string>>();

function adopt(id: string, css: string, { document, CSSStyleSheet }: AppWindow) {
  if (typeof document === "undefined" || typeof CSSStyleSheet === "undefined") return;
  const here = adopted.get(document) ?? new Set();
  if (here.has(id)) return;
  // A sheet belongs to the document whose window made it: another window's can't be shared.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  adopted.set(document, here.add(id));
}

/** Adds `css` once under `id` to the window it's drawn in; renders nothing. */
export function AffectStyle({ id, css }: { id: string; css: string }): null {
  adopt(id, css, useWindow());
  return null;
}
