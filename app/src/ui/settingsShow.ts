// The search's list and the page beside it: walking the list, and showing the setting chosen in it. A page may still be
// reading what it shows, so the row is waited for a moment; when it isn't there (signed out, nothing of its kind yet),
// its group's heading is shown instead.

import type { KeyboardEvent } from "react";

const WAIT = 1500;
/** As long as app.css's `vx-marked`. */
const MARKED = 2000;

function find(page: HTMLElement, name: string): HTMLElement | null {
  const all = [...page.querySelectorAll<HTMLElement>("[data-setting]")];
  // "Rules for Acme on this Mac" is "Rules" in the list.
  const row = all.find((each) => each.dataset.setting === name) ?? all.find((each) => each.dataset.setting?.startsWith(`${name} `));
  // A page's own rows (the agents) have a heading and no name to be found by.
  return row ?? [...page.querySelectorAll("h3")].find((each) => each.textContent?.trim() === name)?.parentElement ?? null;
}

/** Scrolls the first of these names that the page has into view, gives it the focus, so Tab goes on to its control, and
 *  marks it for two seconds. Returns what stops it. */
export function showSetting(page: HTMLElement, names: readonly (string | null)[]): () => void {
  const view = page.ownerDocument.defaultView!;
  const wanted = names.filter((name): name is string => !!name);
  let marked: HTMLElement | null = null;
  let timer = 0;
  const show = (row: HTMLElement) => {
    watch.disconnect();
    view.clearTimeout(timer);
    marked = row;
    row.scrollIntoView({ block: row.matches("section") ? "start" : "center" });
    if (row.tabIndex < 0) row.tabIndex = -1;
    row.focus({ preventScroll: true });
    row.dataset.marked = "";
    timer = view.setTimeout(() => { delete row.dataset.marked; }, MARKED);
  };
  const look = () => { const row = find(page, wanted[0]!); if (row) show(row); };
  const watch = new view.MutationObserver(look);
  watch.observe(page, { childList: true, subtree: true });
  timer = view.setTimeout(() => {
    const row = wanted.map((name) => find(page, name)).find(Boolean);
    if (row) show(row); else watch.disconnect();
  }, WAIT);
  look();
  return () => { watch.disconnect(); view.clearTimeout(timer); if (marked) delete marked.dataset.marked; };
}

/** Up and Down in the list of matches; Up from the first goes back to the field. */
export function stepResult(event: KeyboardEvent<HTMLElement>) {
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
  const at = all.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLElement);
  if (event.key === "ArrowUp" && at <= 0) event.currentTarget.closest("nav")?.querySelector("input")?.focus();
  else all[Math.min(all.length - 1, at + (event.key === "ArrowDown" ? 1 : -1))]?.focus();
}
