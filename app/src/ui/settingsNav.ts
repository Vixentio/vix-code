import type { SettingsSection, View } from "../store.ts";
import { nameOf, SETTINGS_INDEX, wordsOf, type SettingName } from "./settingsIndex.ts";

// Settings' own column (Settings.tsx), in order and groups: General first, then Agents,
// Connections, Workspace and App. The settings search finds a page by
// its name, its group's, and the settings on it (settingsIndex.ts), and lists those settings. Pure, for the tests.

/** A place in Settings' column: one of its pages, or Usage, which opens the Usage page. */
export type SettingsPlace = SettingsSection | "usage";

export interface SettingsNavItem {
  id: SettingsPlace;
  label: string;
  /** Words that find the page and aren't a setting's own (those are in settingsIndex.ts). */
  terms?: readonly string[];
}

export interface SettingsNavGroup {
  /** Null for the first, ungrouped place (General). */
  title: string | null;
  items: readonly SettingsNavItem[];
}

export const SETTINGS_NAV: readonly SettingsNavGroup[] = [
  { title: null, items: [
    { id: "general", label: "General" },
    { id: "profile", label: "Account", terms: ["My account", "Profile"] },
    { id: "shortcuts", label: "Shortcuts", terms: ["Keyboard shortcuts", "Keys", "Reset all", "Hotkeys"] },
  ] },
  { title: "Agents", items: [
    { id: "agents", label: "Agents", terms: ["New requests", "Default agent", "Agent presets", "New preset", "Permissions", "Never ask", "Run without asking", "Installed", "Refresh", "Not installed", "More agents", "Install", "Version", "Agent updates", "Keep agents up to date", "Asks first", "Sandboxed", "Add an agent"] },
    { id: "accounts", label: "AI accounts", terms: ["Sign-in", "Its own sign-in", "This month", "Reported", "Plan", "Limits", "Usage by request"] },
  ] },
  { title: "Connections", items: [
    { id: "hosting", label: "Hosting" },
    { id: "connectors", label: "Connectors" },
    { id: "slack", label: "Slack" },
    { id: "account", label: "Teams" },
  ] },
  { title: "Workspace", items: [
    { id: "projects", label: "Projects" },
    { id: "workspaces", label: "Workspaces" },
    { id: "team", label: "Team setup" },
  ] },
  { title: "App", items: [
    { id: "usage", label: "Usage", terms: ["Time", "Cost", "Today", "Reported"] },
    { id: "licences", label: "Licences", terms: ["Open-source licences", "Notices", "Packages", "Third party"] },
    { id: "about", label: "About" },
  ] },
];

/** Every place, in the column's order (arrow keys walk it). */
export const SETTINGS_PLACES: readonly SettingsNavItem[] = SETTINGS_NAV.flatMap((group) => group.items);

/** The page a view opens: the hosting view is Hosting's page. */
export function settingsSection(view: View): SettingsSection | null {
  if (view.kind === "hosting") return "hosting";
  return view.kind === "settings" ? view.section : null;
}

export function settingsLabel(section: SettingsSection): string {
  return SETTINGS_PLACES.find((item) => item.id === section)?.label ?? "General";
}

/** The search's one rule: a plain, case-insensitive substring of the words, after trimming the query. */
export function matchesQuery(query: string, text: string): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || text.toLowerCase().includes(needle);
}

/** What each page lists today beside its settings: the agents, the project folders, the shortcuts. */
export type ListedToday = Partial<Record<SettingsPlace, readonly SettingName[]>>;

/** The places a query finds: by their name, the group they sit in, their own words, the settings on them, or the names
 *  they list today. Every place for an empty query. */
export function searchSettings(query: string, extra: ListedToday = {}): SettingsPlace[] {
  return SETTINGS_NAV.flatMap((group) => group.items.filter((item) => [
    item.label, group.title ?? "", ...(item.terms ?? []), ...(extra[item.id] ?? []).flatMap(wordsOf),
    ...(SETTINGS_INDEX[item.id] ?? []).flatMap((each) => [each.group, ...each.rows].flatMap(wordsOf)),
  ].some((text) => text && matchesQuery(query, text))).map((item) => item.id));
}

/** One line of the search's list: a setting (or a whole page, `group` and `name` alike null) and where it is. */
export interface SettingFound {
  place: SettingsPlace;
  /** What the line says: the setting's name, or the page's. */
  label: string;
  /** The page's name, under a setting; the column's group, under a page. */
  under: string;
  /** The row or heading to show on the page; null for the page itself. */
  name: string | null;
  /** The heading of the group the row is in, shown when the row isn't on the page right now. */
  group: string | null;
}

/** The settings a query finds, for the search's list: names that start with it, then names that hold it, then those
 *  found by another word, each in the column's order. A page is listed itself when its own name matches, or when nothing
 *  on it has a name to show. */
export function findSettings(query: string, extra: ListedToday = {}): SettingFound[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const pages = new Set(searchSettings(query, extra));
  const found = SETTINGS_NAV.flatMap(({ title, items }) => items.filter((item) => pages.has(item.id)).flatMap((item) => {
    const here = (setting: SettingName, group: string | null): SettingFound[] => wordsOf(setting).some((word) => matchesQuery(query, word))
      ? [{ place: item.id, label: nameOf(setting), under: item.label, name: nameOf(setting), group }] : [];
    const settings = [
      ...(SETTINGS_INDEX[item.id] ?? []).flatMap(({ group, rows }) => [...here(group, null), ...rows.flatMap((row) => here(row, nameOf(group)))]),
      ...(extra[item.id] ?? []).flatMap((each) => here(each, null)),
    ].filter((each, at, all) => each.label !== item.label && all.findIndex((other) => other.label === each.label) === at);
    const page: SettingFound = { place: item.id, label: item.label, under: title ?? "Settings", name: null, group: null };
    return matchesQuery(query, item.label) || !settings.length ? [page, ...settings] : settings;
  }));
  const rank = ({ label }: SettingFound) => { const at = label.toLowerCase().indexOf(needle); return at < 0 ? 2 : Math.min(at, 1); };
  return found.sort((a, b) => rank(a) - rank(b));
}

/** A name cut at the part the query matches, to mark it; null when another word matched. */
export function matchParts(query: string, text: string): [before: string, match: string, after: string] | null {
  const needle = query.trim().toLowerCase();
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  return at < 0 ? null : [text.slice(0, at), text.slice(at, at + needle.length), text.slice(at + needle.length)];
}

/** Where Back to app, Escape and the close button go: the view the person had before Settings, or New request when there
 *  was none, it was Settings itself, or its request is gone. */
export function leaveSettings(last: View | null, requests: Readonly<Record<string, unknown>>): View {
  if (!last || settingsSection(last)) return { kind: "new" };
  if (last.kind === "thread") return requests[last.id] ? { kind: "thread", id: last.id } : { kind: "new" };
  return last;
}
