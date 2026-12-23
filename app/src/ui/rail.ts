import type { View } from "../store.ts";

// The left rail's places (Rail.tsx): Projects (the sidebar's tree and what it opens), Activity
// (the sidebar's list of what waits on you), Tasks, Automations, More (Needs you, Usage, Team work, keyboard shortcuts)
// and, at the bottom, Settings. Pure, for the tests.

export type RailSection = "projects" | "activity" | "tasks" | "automations" | "more" | "settings";

/** What the sidebar shows: the tree of bots and projects, or Activity's list. The work area keeps its own view. */
export type SidebarPlace = "projects" | "activity";

/** The rail's place a view belongs to. Needs you is one of More's pages; Activity is the sidebar's, not a view's. */
export function railSection(view: View): RailSection {
  switch (view.kind) {
    case "tasks": case "pull": return "tasks";
    case "automations": return "automations";
    case "asks": case "usage": case "pages": case "page": return "more";
    case "settings": case "hosting": return "settings";
    default: return "projects";
  }
}

/** Tasks and Automations are pages of their own beside the rail (wide tables): the sidebar steps aside for them. */
export function railPage(view: View): boolean {
  return view.kind === "tasks" || view.kind === "pull" || view.kind === "automations";
}

/** Whether the sidebar shows: the person's own choice (⌃⌘S), and never beside a rail page. */
export function sidebarShown(view: View, hidden: boolean): boolean {
  return !hidden && !railPage(view);
}

/** Where Projects goes from another place: the request, bot or page last open there (a review opens as its request),
 *  or New request when there was none or the request is gone. */
export function returnToProjects(last: View | null, requests: Readonly<Record<string, unknown>>): View {
  if (!last || railSection(last) !== "projects") return { kind: "new" };
  if (last.kind === "thread") return requests[last.id] ? { kind: "thread", id: last.id } : { kind: "new" };
  return last;
}

/** The place the rail marks as current: a page of its own (Tasks, Automations, More's, Settings), else what the sidebar
 *  shows beside what it opened (Projects' tree or Activity's list). */
export function railCurrent(view: View, place: SidebarPlace): RailSection {
  const section = railSection(view);
  return section === "projects" ? place : section;
}

/** Where the work area goes when Activity is pressed: nowhere (it keeps what it shows), unless a full page leaves the
 *  sidebar no room; then where Projects would go. */
export function activityView(view: View, last: View | null, requests: Readonly<Record<string, unknown>>): View | null {
  // Settings is a full page too: Activity leaves it as Projects would.
  return railPage(view) || view.kind === "settings" || view.kind === "hosting" ? returnToProjects(last, requests) : null;
}
