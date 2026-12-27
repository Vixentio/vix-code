import { ChevronDown } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { claimedKeys, SEQUENCE_MS } from "./shortcuts.ts";
import { isMenuKey, isTypedKey, revealScrolls, treeNavKey, typeAheadReach, TYPE_AHEAD_MS, type TreeRow } from "./treeKeys.ts";

// The sidebar's tree for assistive technology and the keyboard (WAI-ARIA's tree pattern): `role="tree"` with
// `treeitem`s that hold their row and, when they have children, a `role="group"`. One tab stop (roving tabindex);
// the keys are treeKeys.ts's. Rows look as they did: a `.tree-row` inside each item.

interface Handlers { setOpen?: (open: boolean) => void; activate?: () => void }

interface TreeContext {
  isOpen: (key: string, fallback: boolean) => boolean;
  setOpen: (key: string, open: boolean) => void;
  register: (key: string, handlers: Handlers) => () => void;
}

const Context = createContext<TreeContext | null>(null);

const ITEM = "[role=treeitem]";

/** The tree's items on screen, in reading order (an item inside a closed group isn't). */
function shownItems(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(ITEM)].filter((item) => !item.parentElement?.closest("[role=group][hidden]"));
}

/** Whether every closed group around an item is one type-ahead looks inside (its item has `reach`: a project's "n more"). */
function reachable(root: HTMLElement, item: HTMLElement): boolean {
  for (let group = item.parentElement?.closest<HTMLElement>("[role=group]"); group && root.contains(group);
    group = group.parentElement?.closest<HTMLElement>("[role=group]")) {
    if (group.hidden && !group.parentElement?.hasAttribute("data-reach")) return false;
  }
  return true;
}

/**
 * Whether the person has pressed a key or the pointer in the window since it opened: until then (the launch, its
 * restore, a demo's own steps) the tree keeps its top in view and never scrolls to the open row by itself. The window's,
 * not one tree's: the sidebar's tree is made again when the sidebar comes back.
 */
let acted = false;
let watching = false;

function watchActing() {
  if (acted || watching) return;
  watching = true;
  const mark = () => {
    acted = true;
    window.removeEventListener("keydown", mark, { capture: true });
    window.removeEventListener("pointerdown", mark, { capture: true });
  };
  window.addEventListener("keydown", mark, { capture: true });
  window.addEventListener("pointerdown", mark, { capture: true });
}

/** The nearest ancestor that scrolls the tree: the sidebar's column. */
function scroller(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

function rowOf(item: HTMLElement): TreeRow {
  const expanded = item.getAttribute("aria-expanded");
  return { level: Number(item.getAttribute("aria-level")) || 1, expanded: expanded === null ? null : expanded === "true", name: item.getAttribute("aria-label") ?? "" };
}

/**
 * Levels, set sizes and positions from where each item sits, and the one tab stop: the item focused last, else the
 * open one, else the first. Run on every change to the items (they come and go as state changes).
 */
function arrange(root: HTMLElement, last: string | null) {
  const siblings = new Map<Element, HTMLElement[]>();
  for (const item of root.querySelectorAll<HTMLElement>(ITEM)) {
    const parent = item.parentElement?.closest("[role=group],[role=tree]");
    if (!parent) continue;
    siblings.set(parent, [...(siblings.get(parent) ?? []), item]);
  }
  for (const [parent, items] of siblings) {
    let level = 1;
    for (let at = parent.parentElement?.closest("[role=group]"); at && root.contains(at); at = at.parentElement?.closest("[role=group]")) level++;
    if (parent.getAttribute("role") === "group") level++;
    items.forEach((item, index) => {
      item.setAttribute("aria-level", String(level));
      item.setAttribute("aria-setsize", String(items.length));
      item.setAttribute("aria-posinset", String(index + 1));
    });
  }
  const shown = shownItems(root);
  const stop = shown.find((item) => item.dataset.treeKey === last) ?? shown.find((item) => item.getAttribute("aria-current") === "page") ?? shown[0];
  for (const item of root.querySelectorAll<HTMLElement>(ITEM)) item.tabIndex = item === stop ? 0 : -1;
}

/**
 * The tree. `reveal` changes when the open item does: the groups around it open and it scrolls into view.
 */
export function Tree({ label, reveal, className = "", children }: { label: string; reveal?: unknown; className?: string; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const handlers = useRef(new Map<string, Handlers>());
  const last = useRef<string | null>(null);
  const typed = useRef({ query: "", at: 0 });
  const sequenceAt = useRef(0);
  // A row type-ahead found behind a fold: focused once its fold has opened.
  const pending = useRef<string | null>(null);

  useEffect(watchActing, []);

  const isOpen = useCallback((key: string, fallback: boolean) => folds[key] ?? fallback, [folds]);
  const setOpen = useCallback((key: string, open: boolean) => setFolds((now) => (now[key] === open ? now : { ...now, [key]: open })), []);
  const register = useCallback((key: string, item: Handlers) => {
    handlers.current.set(key, item);
    return () => { if (handlers.current.get(key) === item) handlers.current.delete(key); };
  }, []);
  const context = useMemo(() => ({ isOpen, setOpen, register }), [isOpen, setOpen, register]);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    arrange(element, last.current);
    const observer = new MutationObserver(() => {
      arrange(element, last.current);
      const key = pending.current;
      const item = key === null ? null : shownItems(element).find((candidate) => candidate.dataset.treeKey === key);
      if (item) { pending.current = null; item.focus(); }
    });
    observer.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "aria-current"] });
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = root.current;
    const current = element?.querySelector<HTMLElement>(`${ITEM}[aria-current=page]`);
    if (!element || !current) return;
    let opened = false;
    for (let item = current.parentElement?.closest<HTMLElement>(ITEM); item && element.contains(item); item = item.parentElement?.closest<HTMLElement>(ITEM)) {
      if (item.getAttribute("aria-expanded") === "false") { handlers.current.get(item.dataset.treeKey ?? "")?.setOpen?.(true); opened = true; }
    }
    // Only once the person has acted, and only when the row is out of view (after the folds around it opened).
    const scroll = () => {
      const view = scroller(element);
      const row = current.querySelector<HTMLElement>(":scope > .tree-row") ?? current;
      if (view && revealScrolls({ acted, row: row.getBoundingClientRect(), view: view.getBoundingClientRect() })) {
        row.scrollIntoView?.({ block: "nearest" });
      }
    };
    if (!opened) { scroll(); return; }
    const frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [reveal]);

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const item = event.target as HTMLElement;
    if (item.getAttribute("role") !== "treeitem" || event.nativeEvent.isComposing) return;
    const items = shownItems(event.currentTarget);
    const rows = items.map(rowOf);
    const index = items.indexOf(item);
    const now = Date.now();
    const searching = typed.current.query !== "" && now - typed.current.at < TYPE_AHEAD_MS;
    // G starts a sequence (G I, G T, G B): the key right after it is the shortcut's, not a search for a row.
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
    const afterG = !searching && plain && now - sequenceAt.current < SEQUENCE_MS;
    sequenceAt.current = !searching && plain && event.key.toLowerCase() === "g" ? now : 0;
    if (afterG) return;
    if (isTypedKey(event, searching, claimedKeys())) {
      const query = (searching ? typed.current.query : "") + event.key;
      // The rows on screen, and those a project's "n more" keeps folded: a name there is found too, and shown.
      const root = event.currentTarget;
      const candidates = [...root.querySelectorAll<HTMLElement>(ITEM)].filter((candidate) => reachable(root, candidate));
      const on = new Set(items);
      const at = typeAheadReach(candidates.map((candidate) => ({ ...rowOf(candidate), shown: on.has(candidate) })), candidates.indexOf(item), query);
      if (at === null) { typed.current = { query: "", at: 0 }; return; }
      typed.current = { query, at: now };
      event.preventDefault();
      const found = candidates[at]!;
      if (on.has(found)) { found.focus(); return; }
      pending.current = found.dataset.treeKey ?? null;
      for (let owner = found.parentElement?.closest<HTMLElement>(ITEM); owner && root.contains(owner); owner = owner.parentElement?.closest<HTMLElement>(ITEM)) {
        if (owner.getAttribute("aria-expanded") === "false") handlers.current.get(owner.dataset.treeKey ?? "")?.setOpen?.(true);
      }
      return;
    }
    const action = treeNavKey(event.key, rows, index);
    if (!action) return;
    event.preventDefault();
    if ("focus" in action) items[action.focus]!.focus();
    else if ("expand" in action) handlers.current.get(items[action.expand]!.dataset.treeKey ?? "")?.setOpen?.(action.open);
    else handlers.current.get(items[action.activate]!.dataset.treeKey ?? "")?.activate?.();
  }

  function onFocus(event: React.FocusEvent<HTMLDivElement>) {
    const item = (event.target as HTMLElement).closest<HTMLElement>(ITEM);
    if (!item || item.dataset.treeKey === last.current) return;
    last.current = item.dataset.treeKey ?? null;
    arrange(event.currentTarget, last.current);
  }

  return (
    <Context.Provider value={context}>
      <div ref={root} role="tree" aria-label={label} className={className} onKeyDown={onKeyDown} onFocus={onFocus}>{children}</div>
    </Context.Provider>
  );
}

/** A group's fold: the tree's own (open by default or not), or one the caller keeps (as the store keeps Published). */
export function useFold(key: string, fallback: boolean): { open: boolean; set: (open: boolean) => void } {
  const tree = useContext(Context);
  return { open: tree ? tree.isOpen(key, fallback) : fallback, set: (open: boolean) => tree?.setOpen(key, open) };
}

export interface TreeItemProps {
  /** Unique in the tree: how its keys and folds find it. */
  id: string;
  /** Its words in reading order (`rowName`): name, then state, then count. */
  name: string;
  /** The row's look, as the `.tree-row` it was. */
  rowClassName?: string;
  title?: string;
  current?: boolean;
  disabled?: boolean;
  /** What a click, Enter or Space does; a foldable item without one opens and closes. */
  onActivate?: () => void;
  /** Present on an item that folds. */
  fold?: { open: boolean; set: (open: boolean) => void };
  /** Opening it leaves its fold alone: its row has a control of its own for that (a project's chevron). */
  foldsApart?: boolean;
  /** The row's content. */
  row: ReactNode;
  /** The items under it, in a `role="group"`. */
  children?: ReactNode;
  className?: string;
  /** The look of the `role="group"` its children sit in (a group of projects indents its projects). */
  groupClassName?: string;
  /** Type-ahead looks inside it while it's folded, and opens it to show the row it finds (a project's "n more"). */
  reach?: boolean;
  /** Its own keys, before the tree's (a request's ⌥⇧↑ and ⌥⇧↓ move it). */
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  /** Drag and drop on its row (a request is moved among its project's). */
  rowProps?: Pick<React.HTMLAttributes<HTMLDivElement>, "draggable" | "onDragStart" | "onDragOver" | "onDragLeave" | "onDrop" | "onDragEnd">;
  /** Its menu, asked for with a right click on its row, or with Shift+F10 or the Menu key while it has the focus: where
   *  it opens. */
  onMenu?: (at: { x: number; y: number }) => void;
}

/** Where a menu asked for from the keyboard opens: at the row's words, just under them. */
function under(item: HTMLElement) {
  const row = (item.querySelector(":scope > .tree-row") ?? item).getBoundingClientRect();
  return { x: row.left + 16, y: row.bottom };
}

export function TreeItem({ id, name, rowClassName = "", title, current, disabled, onActivate, fold, foldsApart = false, row, children, className = "", groupClassName = "", reach, onKeyDown, onMenu, rowProps }: TreeItemProps) {
  const tree = useContext(Context);
  // A row with its own action (a request with lanes, Team work) has no chevron: opening it also unfolds it, so one
  // folded from the keyboard can always be opened again with the pointer.
  const activate = disabled ? undefined
    : onActivate ? () => { if (fold && !fold.open && !foldsApart) fold.set(true); onActivate(); }
    : fold ? () => fold.set(!fold.open) : undefined;
  const latest = useRef({ activate, fold });
  latest.current = { activate, fold };
  useEffect(() => tree?.register(id, {
    setOpen: (open) => latest.current.fold?.set(open),
    activate: () => latest.current.activate?.(),
  }), [tree, id]);
  return (
    <div role="treeitem" data-tree-key={id} aria-label={name} aria-expanded={fold ? fold.open : undefined}
      aria-current={current ? "page" : undefined} aria-selected={current ? true : undefined} aria-disabled={disabled || undefined}
      data-reach={reach || undefined} tabIndex={-1} className={`tree-item ${className}`}
      aria-haspopup={onMenu ? "menu" : undefined}
      onKeyDown={onKeyDown || onMenu ? (event) => {
        if (event.target !== event.currentTarget) return;
        if (!onMenu || !isMenuKey(event)) return onKeyDown?.(event);
        event.preventDefault();
        event.stopPropagation();
        onMenu(under(event.currentTarget));
      } : undefined}>
      <div {...rowProps} className={`tree-row ${rowClassName}`} title={title} onClick={activate}
        onContextMenu={onMenu ? (event) => { event.preventDefault(); onMenu({ x: event.clientX, y: event.clientY }); } : undefined}>{row}</div>
      {children !== undefined && <div role="group" hidden={fold ? !fold.open : undefined} className={groupClassName || undefined}>{children}</div>}
    </div>
  );
}

/** A group's chevron, turned while the group is closed (as `details` turned it). */
export function Chevron({ open, size }: { open: boolean; size: number }) {
  return <ChevronDown aria-hidden size={size} className={open ? "" : "-rotate-90"} />;
}
