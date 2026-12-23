// The project terminals in the window's own tab strip (TerminalPage.tsx): beside which page they stand, which tab is
// next, which project a new one opens in, and what a terminal is called there. Pure, for the tests: the store keeps the
// list (`terminalPages`) and the core owns the shells (src-tauri/src/terminal_page.rs).

import type { MachineAddress } from "../terminal/machines.ts";
import { placeExists, type Place, type Places, type ViewHistory } from "./history.ts";
import { clipAtWord } from "./treeText.ts";

/** One terminal of the person's: a tab of the strip, in a project's folder or on another machine. */
export interface TerminalPage {
  id: string;
  /** The registered project whose folder it's in. */
  project?: string;
  /** The machine it's on, reached over SSH (terminal/machines.ts). */
  machine?: string;
  /** The address its terminal started with, while the machine has another one now. */
  address?: MachineAddress;
  title: string;
}

/** The terminal page that has nothing to open in: no project yet. */
export const NO_TERMINAL = "";

const isTerminal = (view: Place) => view.kind === "terminal";

/** The page the terminal tabs stand beside: the one on screen, or while a terminal is, the last one that wasn't. */
export function besideView<V extends Place>(view: V, history: ViewHistory<V>, places: Places, fallback: V): V {
  if (!isTerminal(view)) return view;
  for (let index = history.back.length - 1; index >= 0; index -= 1) {
    const left = history.back[index]!;
    if (!isTerminal(left) && placeExists(left, places)) return left;
  }
  return fallback;
}

/** The strip's next or previous tab from `view`: the page, then the terminals in order, round again. Null with one tab. */
export function stepTab<V extends Place>(view: V, beside: V, pages: readonly TerminalPage[], delta: 1 | -1, terminal: (id: string) => V): V | null {
  if (!pages.length) return null;
  const tabs: V[] = [beside, ...pages.map((page) => terminal(page.id))];
  const at = isTerminal(view) ? Math.max(0, pages.findIndex((page) => page.id === view.id) + 1) : 0;
  return tabs[(at + delta + tabs.length) % tabs.length]!;
}

/** Where the window goes when the terminal on screen closes: the tab after it, else the one before, else the page. */
export function afterClosing<V extends Place>(closed: string, before: readonly TerminalPage[], left: readonly TerminalPage[], beside: V, terminal: (id: string) => V): V {
  const at = before.findIndex((page) => page.id === closed);
  const still = (page: TerminalPage | undefined) => page && left.some((other) => other.id === page.id);
  const next = before.slice(at + 1).find(still) ?? before.slice(0, Math.max(0, at)).reverse().find(still);
  return next ? terminal(next.id) : beside;
}

/** What choosing a project for a new terminal looks at. */
export interface ProjectChoice {
  projects: readonly { id: string }[];
  requests: Readonly<Record<string, { projectId: string } | undefined>>;
  terminalPages: readonly TerminalPage[];
  /** New request's project, as last chosen there. */
  composing: string | null;
}

/** The project a new terminal opens in: the terminal's or the open request's own, else New request's, else the first.
 *  Null with no project on this computer. */
export function terminalProject(view: Place, beside: Place, choice: ProjectChoice): string | null {
  const known = (id: string | null | undefined) => (id && choice.projects.some((project) => project.id === id) ? id : null);
  if (isTerminal(view)) {
    const own = known(choice.terminalPages.find((page) => page.id === view.id)?.project);
    if (own) return own;
  }
  const request = beside.kind === "thread" && beside.id ? choice.requests[beside.id]?.projectId : null;
  return known(request) ?? known(choice.composing) ?? choice.projects[0]?.id ?? null;
}

/** A lane's name, short enough for a terminal's tab. */
export function shortCopyName(name: string | undefined): string {
  return clipAtWord((name ?? "").trim(), 22) || "Copy";
}

/** A tab's name in a lane's terminal. A shell nobody named is called after the lane, as a terminal app names a tab after
 *  its folder: the folder itself is a long id. */
export function copyTabTitle(title: string, copy: string): string {
  const number = /^Shell(?: (\d+))?$/.exec(title);
  return number ? `${copy}${number[1] ? ` ${number[1]}` : ""}` : title;
}

/** A folder as people read it: the home folder is ~. */
export function shownFolder(root: string): string {
  return root.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}
