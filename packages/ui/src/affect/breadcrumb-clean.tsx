// affectUI · breadcrumb-clean (free, MIT): https://www.affectui.com/r/breadcrumb-clean.json. License: LICENSE-affectui.md in this folder.
// Vixentio's changes: the CSS on a constructed stylesheet (AffectStyle, ./style.ts) for the app's CSP; the theme's own
// tokens; a file's path: the last crumb, the file, is never cut and the folders give way to it; the folded crumbs in the
// app's own Menu; crumbs are buttons, never links; no icons; the window it's drawn in, not the main one.
"use client";

import { Ellipsis } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { Menu, MenuItem } from "../Menu.tsx";
import { useWindow } from "../window.ts";
import { AffectStyle } from "./style.ts";

/*
 * Breadcrumb (Clean). The trail from the top of a hierarchy to where you are: names with a quiet slash between them and
 * the current one last, in ink. A long trail folds its middle into a … button that opens the hidden crumbs as a menu –
 * past maxItems (the first and the last ones stay), and on its own when the row gets too narrow for them.
 */

export type BreadcrumbItem = {
  label: string;
  /** Makes the crumb a button; without it the crumb is only words. */
  onClick?: () => void;
};

export type BreadcrumbProps = {
  /** From the top down; the last one is where you are. */
  items: BreadcrumbItem[];
  /** The most crumbs shown before the middle folds into …. */
  maxItems?: number;
  /** What the trail is, for screen readers. */
  label?: string;
  /** The folded crumbs' button, for screen readers. */
  moreLabel?: (count: number) => string;
  className?: string;
};

export function Breadcrumb({ items, maxItems = 6, label = "Breadcrumb", moreLabel = (n) => `Show ${n} more`, className }: BreadcrumbProps) {
  const win = useWindow();
  const list = useRef<HTMLOListElement>(null);
  const n = items.length;
  // Folded by count: everything past maxItems, taken from just after the first crumb
  const byCount = Math.max(0, n - Math.max(2, maxItems));
  // Folded by width: one more each time the row doesn't fit, the first one last, until only the current is left
  const [extra, setExtra] = useState(0);
  const [, setWidth] = useState(0);
  const sig = items.map((item) => item.label).join("\u0000") + `|${maxItems}`;
  const [seen, setSeen] = useState(sig);
  if (seen !== sig) {
    setSeen(sig);
    setExtra(0);
  }
  const hidden = Math.min(Math.max(0, n - 1), byCount + extra);
  const start = hidden === n - 1 ? 0 : 1;

  // Before paint: still too tight for every crumb at a readable width – fold one more
  useLayoutEffect(() => {
    const ol = list.current;
    if (!ol || hidden >= n - 1) return;
    if (need(ol) > ol.clientWidth + 1) setExtra((e) => e + 1);
  });

  // A narrower or wider row starts over from the folding by count
  useEffect(() => {
    const ol = list.current;
    if (!ol) return;
    let width = ol.clientWidth;
    const ro = new win.ResizeObserver(() => {
      if (Math.abs(ol.clientWidth - width) < 1) return;
      width = ol.clientWidth;
      setExtra(0);
      setWidth(width);
    });
    ro.observe(ol);
    return () => ro.disconnect();
  }, [win, n === 0]); // eslint-disable-line react-hooks/exhaustive-deps

  if (n === 0) return null;
  const folded = items.slice(start, start + hidden);
  const sep = <li className="ui-bcrc__sep" role="presentation" aria-hidden="true">/</li>;
  const nodes: ReactNode[] = [];
  items.forEach((item, i) => {
    if (i >= start && i < start + hidden) {
      if (i === start) nodes.push(
        <Fragment key="more">
          {start > 0 && sep}
          <li className="ui-bcrc__item">
            <Menu trigger={<Ellipsis size={14} aria-hidden />} label={moreLabel(folded.length)} triggerClassName="ui-bcrc__more" panelLabel={label}>
              {folded.map((one, at) => (
                <MenuItem key={at} disabled={!one.onClick} onClick={one.onClick}>{one.label}</MenuItem>
              ))}
            </Menu>
          </li>
        </Fragment>,
      );
      return;
    }
    const last = i === n - 1;
    nodes.push(
      <Fragment key={`${i}-${item.label}`}>
        {i > 0 && sep}
        <li className="ui-bcrc__item" data-current={last || undefined}><Crumb item={item} current={last} /></li>
      </Fragment>,
    );
  });
  return (
    <nav aria-label={label} className={["ui-bcrc", className].filter(Boolean).join(" ")}>
      <AffectStyle id="ui-breadcrumb-clean" css={css} />
      <ol ref={list} className="ui-bcrc__list">{nodes}</ol>
    </nav>
  );
}

function Crumb({ item, current }: { item: BreadcrumbItem; current: boolean }) {
  const words = <span className="ui-bcrc__label" data-label="" dir="auto">{item.label}</span>;
  if (current) return <span className="ui-bcrc__current" aria-current="page" onPointerEnter={fullTitle(item.label)}>{words}</span>;
  if (item.onClick) return <button type="button" className="ui-bcrc__link" onClick={item.onClick} onPointerEnter={fullTitle(item.label)}>{words}</button>;
  return <span className="ui-bcrc__link" data-static="" onPointerEnter={fullTitle(item.label)}>{words}</span>;
}

/** The full name as a title – only while it is cut short. */
const fullTitle = (label: string) => (e: MouseEvent<HTMLElement>) => {
  const text = e.currentTarget.querySelector<HTMLElement>("[data-label]");
  if (!text) return;
  if (text.scrollWidth > text.clientWidth + 1) e.currentTarget.title = label;
  else e.currentTarget.removeAttribute("title");
};

/** The width the crumbs want: each folder at its full name, but no more than a label may take; the file whole. */
function need(ol: HTMLElement) {
  let sum = 0;
  for (const li of Array.from(ol.children) as HTMLElement[]) {
    const label = li.querySelector<HTMLElement>("[data-label]");
    const box = li.getBoundingClientRect().width;
    const most = li.dataset.current ? Infinity : CAP;
    sum += label ? box - label.getBoundingClientRect().width + Math.min(label.scrollWidth, most) : box;
  }
  return sum;
}
const CAP = 200;

const css = /* css */ `
.ui-bcrc { display: block; min-width: 0; font-size: 13px; line-height: 20px; color: var(--vx-text-tertiary); }

/* One line; the folders give way before the file does */
.ui-bcrc__list { display: flex; align-items: center; min-width: 0; margin: 0; padding: 0; list-style: none; white-space: nowrap; }
.ui-bcrc__item { display: flex; flex: none; align-items: center; min-width: 0; }
.ui-bcrc__item[data-current] { max-width: 100%; }
.ui-bcrc__sep { flex: none; padding: 0 5px; color: var(--vx-text-tertiary); user-select: none; -webkit-user-select: none; }

.ui-bcrc__link, .ui-bcrc__current { display: inline-flex; min-width: 0; max-width: 100%; border-radius: 4px; }
.ui-bcrc__link:not([data-static]):hover { color: var(--vx-text-primary); }
.ui-bcrc__link:focus-visible { outline: 2px solid var(--vx-focus); outline-offset: 2px; }
.ui-bcrc__current { font-weight: var(--font-weight-medium, 550); color: var(--vx-text-primary); }
.ui-bcrc__label { min-width: 0; max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-bcrc__current .ui-bcrc__label { max-width: none; }

.ui-bcrc__more { display: grid; place-items: center; width: 24px; height: 20px; border-radius: 4px; color: var(--vx-text-tertiary); }
.ui-bcrc__more:hover, details[open] > .ui-bcrc__more { background: var(--vx-hover-wash); color: var(--vx-text-primary); }
`;
