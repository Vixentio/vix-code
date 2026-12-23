// xterm.js writes its theme and cell metrics into <style> elements it creates. Vix Code's content security policy
// has no 'unsafe-inline' for styles (design § 11), so the webview refuses those. Constructed style sheets aren't
// inline markup and aren't blocked: this mirrors each of xterm's <style> elements into one, adopted by the document,
// for as long as the terminal is mounted. Only xterm's own text is mirrored, from inside the terminal's element.

import { windowOf } from "@vixentio/ui/window";

export function mirrorStyles(root: HTMLElement): () => void {
  // The terminal's own window: a sheet belongs to the document whose window made it.
  const { document, CSSStyleSheet, MutationObserver } = windowOf(root);
  const sheets = new Map<HTMLStyleElement, CSSStyleSheet>();
  const adopt = () => {
    const ours = new Set(sheets.values());
    const others = document.adoptedStyleSheets.filter((sheet) => !ours.has(sheet));
    document.adoptedStyleSheets = [...others, ...ours];
  };
  const sync = () => {
    const present = new Set(root.querySelectorAll("style"));
    let changed = false;
    for (const [element, sheet] of sheets) {
      if (!present.has(element)) {
        sheets.delete(element);
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet);
      }
    }
    for (const element of present) {
      let sheet = sheets.get(element);
      if (!sheet) {
        sheet = new CSSStyleSheet();
        sheets.set(element, sheet);
        changed = true;
      }
      sheet.replaceSync(element.textContent ?? "");
    }
    if (changed) adopt();
  };
  const observer = new MutationObserver(sync);
  observer.observe(root, { subtree: true, childList: true, characterData: true });
  sync();
  return () => {
    observer.disconnect();
    const ours = new Set(sheets.values());
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => !ours.has(sheet));
    sheets.clear();
  };
}
