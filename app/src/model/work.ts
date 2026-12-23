// The team's work, from the `sharing` function's `workList` (the server's `private.work_json`) and the `chat`
// function's `teams`. Only the fields the list and a team request's page show are kept; anything malformed is dropped,
// never guessed. The server lists only what the person may see (`private.work_visible`), restricted requests included.

export interface WorkItem {
  id: string;
  share: string;
  title: string;
  state: string;
  project?: string;
  projectName: string;
  teamTitle: string;
  updatedAt: string;
  /** The request's own words, as its author wrote them (Markdown; content, never HTML). */
  brief?: string;
  /** Who asked: their id (to say "You") and display name, when the server knows them. */
  createdBy?: string | null;
  createdByName?: string;
  createdAt?: string;
  stateChangedAt?: string;
  /** What someone said should happen next, and whose it is (a person's words, up to 200 characters). */
  nextAction?: string;
  nextActionOwner?: string;
  /** Only some of the team can see it (`audience.kind === "restricted"`). */
  restricted?: boolean;
  /** The request's revision, which a change names (`expected`); only when the row carries one. */
  revision?: number;
  /** Who does the next step and who owns the outcome, by id (to say "you" and to keep one when the other changes). */
  nextActionOwnerId?: string;
  outcomeOwnerId?: string;
  outcomeOwner?: string;
}

export interface Team {
  share: string;
  title: string;
  role: string;
}

const string = (value: unknown, limit = 300): string | null => (typeof value === "string" && value.length <= limit * 4 ? value.slice(0, limit) : null);
const words = (value: unknown, limit: number): string => (typeof value === "string" ? value.trim().slice(0, limit) : "");
const userID = (value: unknown): string | null =>
  typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value) ? value.toLowerCase() : null;

const optional = <K extends string>(key: K, value: string | null): { [P in K]?: string } =>
  (value ? { [key]: value } : {}) as { [P in K]?: string };

export function workItems(answer: unknown): WorkItem[] {
  const work = (answer as { work?: unknown } | null)?.work;
  if (!Array.isArray(work)) return [];
  return work.flatMap((value) => {
    const row = (value ?? {}) as Record<string, unknown>;
    const id = string(row.id, 64);
    const title = string(row.title);
    const state = string(row.state, 64);
    if (!id || title === null || !state || row.archived === true) return [];
    return [{
      id,
      share: string(row.share, 64) ?? "",
      title: title.trim() || "Untitled request",
      state,
      ...(typeof row.project === "string" ? { project: row.project.toLowerCase() } : {}),
      projectName: string(row.projectName) ?? "",
      teamTitle: string(row.teamTitle) ?? "",
      updatedAt: string(row.updatedAt, 64) ?? string(row.createdAt, 64) ?? "",
      brief: words(row.brief, 20_000),
      createdBy: userID(row.createdBy),
      createdByName: words(row.createdByName, 100),
      createdAt: string(row.createdAt, 64) ?? "",
      stateChangedAt: string(row.stateChangedAt, 64) ?? "",
      nextAction: words(row.nextAction, 200),
      nextActionOwner: words(row.nextActionOwnerName, 100),
      restricted: (row.audience as { kind?: unknown } | null)?.kind === "restricted",
      ...(typeof row.revision === "number" && Number.isSafeInteger(row.revision) && row.revision > 0 ? { revision: row.revision } : {}),
      ...optional("nextActionOwnerId", userID(row.nextActionOwner)),
      ...optional("outcomeOwnerId", userID(row.outcomeOwner)),
      ...optional("outcomeOwner", words(row.outcomeOwnerName, 100)),
    }];
  });
}

export function teams(answer: unknown): Team[] {
  const list = (answer as { teams?: unknown } | null)?.teams;
  if (!Array.isArray(list)) return [];
  return list.flatMap((value) => {
    const row = (value ?? {}) as Record<string, unknown>;
    const share = string(row.share, 64);
    const title = string(row.title);
    return share && title !== null ? [{ share, title, role: string(row.role, 32) ?? "viewer" }] : [];
  });
}

/** Whether a request waits on someone (an answer, a review, a failure to look at), runs, or is anything else. */
export type WorkAttention = "needs" | "running" | "rest";
const ATTENTION: Record<string, WorkAttention> = {
  needs_input: "needs", changes_requested: "needs", needs_review: "needs", failed: "needs",
  in_progress: "running", ready: "running",
};
export function workAttention(state: string): WorkAttention {
  return ATTENTION[state] ?? "rest";
}
const RANK: Record<WorkAttention, number> = { needs: 0, running: 1, rest: 2 };

/**
 * Grouped by team, in the order teams first appear newest first; inside a team, what needs someone first, then what
 * runs, then the rest, each newest first.
 */
export function byTeam(items: WorkItem[]): { team: string; items: WorkItem[] }[] {
  const time = (item: WorkItem) => Date.parse(item.updatedAt || "0") || 0;
  const newest = [...items].sort((a, b) => time(b) - time(a));
  const sorted = newest.map((item, index) => ({ item, index }))
    .sort((a, b) => RANK[workAttention(a.item.state)] - RANK[workAttention(b.item.state)] || a.index - b.index)
    .map(({ item }) => item);
  const order = [...new Set(newest.map((item) => item.teamTitle || "Your work"))];
  const groups = new Map<string, WorkItem[]>();
  for (const item of sorted) {
    const key = item.teamTitle || "Your work";
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return order.map((team) => ({ team, items: groups.get(team) ?? [] }));
}

/** The list's latest read of a request that's open, else the row it was opened with (the list may not hold it). */
export function currentWork(items: WorkItem[], opened: WorkItem): WorkItem {
  return items.find((item) => item.id === opened.id && item.share === opened.share) ?? opened;
}
