import { createContext, use, useSyncExternalStore } from "react";

import { mergePlace } from "../model/mergeRequest.ts";
import type { PullPage } from "../model/pullPage.ts";
import type { State, View } from "../store.ts";
import { pageOf, type OverName, type OwnWindow, type Windows } from "../windowStore.ts";

/** Every window, and which of them this is drawn in (null: the main one). */
export const WindowsContext = createContext<{ windows: Windows; own: OwnWindow | null } | null>(null);

const never = () => () => undefined;
const zero = () => 0;

/** The windows as this one sees them. Without them (a test, a build that can't) there is only the main window. */
export function useWindows() {
  const context = use(WindowsContext);
  const windows = context?.windows;
  const own = context?.own ?? null;
  useSyncExternalStore(windows?.subscribe ?? never, windows?.version ?? zero, zero);
  return {
    windows,
    own,
    /** Whether this window shows what is asked or said over the page. */
    over: (name: OverName) => windows?.over(name, own?.id ?? "") ?? true,
    /** The extra window that has this page, seen from the main one. */
    holder: (view: View) => (own ? undefined : windows?.holder(view)),
  };
}

/** Why the page in front can't open in a window of its own, or that it can (`words` null). */
export function windowReason(view: View, windows: Windows | undefined, own: OwnWindow | null): { words: string | null; held: boolean } {
  if (!windows?.supported()) return { words: "Only on a Mac for now", held: false };
  if (own) return { words: "Already in its own window", held: false };
  if (!pageOf(view)) return { words: "Open a request, a terminal, a pull request or Tasks first", held: false };
  return { words: null, held: !!windows.holder(view) };
}

/** What an extra window is called in the system's window list. `pull`: the pull request's own page, once it's read. */
export function windowTitle(view: View, state: Pick<State, "requests" | "terminalPages">, title: (id: string) => string,
  pull?: Pick<PullPage, "number" | "title"> | null): string {
  if (view.kind === "thread") return state.requests[view.id] ? title(view.id) : "Request";
  if (view.kind === "terminal") return state.terminalPages.find((page) => page.id === view.id)?.title ?? "Terminal";
  const merge = view.kind === "pull" ? mergePlace(view.url) : null;
  if (merge) return `Merge request !${merge.number}`;
  if (view.kind === "pull") return pull ? `#${pull.number} ${pull.title}` : "Pull request";
  return "Tasks";
}
