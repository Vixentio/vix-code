// The list of the Needs you page (NeedsYou.tsx): what waits on the person, bots that wrote since they were last
// opened, and finished work to review. Built from what Needs you already computes (inboxItems) and the bots' unread
// counts; pure, for the tests.

import type { LocalBot } from "../model/localBots.ts";
import type { InboxItem } from "./selectors.ts";

export type ActivityGroup = "waiting" | "bots" | "finished";

export const ACTIVITY_GROUPS: readonly { id: ActivityGroup; label: string }[] = [
  { id: "waiting", label: "Waiting on you" },
  { id: "bots", label: "Bots" },
  { id: "finished", label: "Finished" },
];

export type ActivityRow =
  | { kind: "ask"; id: string; at?: number; item: InboxItem }
  | { kind: "bot"; id: string; at?: number; bot: LocalBot };

export interface ActivitySection {
  group: ActivityGroup;
  label: string;
  rows: ActivityRow[];
}

/** Newest first; rows without a time keep their order after the dated ones. */
function newestFirst(rows: ActivityRow[]): ActivityRow[] {
  return rows.map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.at === undefined ? 1 : 0) - (b.row.at === undefined ? 1 : 0) || (b.row.at ?? 0) - (a.row.at ?? 0) || a.index - b.index)
    .map(({ row }) => row);
}

/** The list's groups in order, empty ones left out. A finished change to review is Finished; every other ask waits. */
export function activitySections(items: readonly InboxItem[], bots: readonly LocalBot[]): ActivitySection[] {
  const ask = (item: InboxItem): ActivityRow => ({ kind: "ask", id: item.id, item, ...(item.at === undefined ? {} : { at: item.at }) });
  const rows: Record<ActivityGroup, ActivityRow[]> = {
    waiting: items.filter((item) => item.group !== "reviews").map(ask),
    bots: bots.filter((bot) => bot.unread > 0)
      .map((bot): ActivityRow => ({ kind: "bot", id: `bot:${bot.id}`, bot, ...(bot.lastRunAt == null ? {} : { at: bot.lastRunAt }) })),
    finished: items.filter((item) => item.group === "reviews").map(ask),
  };
  return ACTIVITY_GROUPS.flatMap(({ id, label }) => rows[id].length ? [{ group: id, label, rows: newestFirst(rows[id]) }] : []);
}

/** How much waits on the person: the sidebar's count, the page's first group. */
export const waitingOnYou = (items: readonly InboxItem[]) => items.filter((item) => item.group !== "reviews").length;

/** What Mark as seen takes off: finished work and stops (as `e` does on Needs you), and bots' news. Questions, plans and
 *  this Mac's asks stay until they're answered. */
export function activityClearable(sections: readonly ActivitySection[]): { done: string[]; bots: string[] } {
  const rows = sections.flatMap((section) => section.rows);
  return {
    done: rows.flatMap((row) => row.kind === "ask" && (row.item.group === "reviews" || row.item.group === "stopped") ? [row.id] : []),
    bots: rows.flatMap((row) => row.kind === "bot" ? [row.bot.id] : []),
  };
}
