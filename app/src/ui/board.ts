// The board: the project's requests as columns, read from the state they are really in (model/request.ts, the pull
// request's live status, the team's work list). There is no column to keep: a card moves when its request does. Only
// To do holds something of its own, the drafts written there (model/todo.ts).
import type { PullSnapshot } from "../model/pullStatus.ts";
import { summariseRequest, type Request } from "../model/request.ts";
import type { WorkItem } from "../model/work.ts";
import type { Todo } from "../model/todo.ts";
import { pullRequestRows, requestRows, type TaskRow } from "./taskRows.ts";

export type BoardColumn = "todo" | "working" | "needs" | "review" | "done";

export const BOARD_COLUMNS: readonly { id: BoardColumn; label: string; empty: string }[] = [
  { id: "todo", label: "To do", empty: "Write a request now and start it later." },
  { id: "working", label: "Working", empty: "No agent is working." },
  { id: "needs", label: "Needs you", empty: "Nothing waits on you." },
  { id: "review", label: "In review", empty: "No change waits for review." },
  { id: "done", label: "Done", empty: "Nothing finished yet." },
];

/** How many finished cards a board draws; the Requests tab lists them all. */
export const DONE_SHOWN = 30;

export const WORK_COLUMNS: Record<string, BoardColumn> = {
  draft: "todo", ready: "todo", in_progress: "working", needs_input: "needs", changes_requested: "needs", failed: "needs", needs_review: "review",
  accepted: "done", delivered: "done", closed: "done", cancelled: "done",
};

/** Where a request on this computer stands. Work comes first (a follow-up on a published change is working again),
 *  then what waits on the person, then its pull request. */
export function requestColumn(request: Request, pull?: Pick<TaskRow, "live" | "words">): BoardColumn {
  const { tone } = summariseRequest(request).state;
  if (request.lanes.some((lane) => lane.thread?.task?.attention === "publishOnWeb")) return "review";
  if (tone === "running" || tone === "waiting" || tone === "draft") return "working";
  if (tone === "needs-you" || tone === "failed") return "needs";
  if (pull) {
    if (pull.live?.state === "merged" || pull.live?.state === "closed") return "done";
    return pull.words?.needsYou ? "needs" : "review";
  }
  return tone === "review" ? "review" : "done";
}

export interface BoardCards {
  columns: Record<BoardColumn, TaskRow[]>;
  /** Finished cards past `DONE_SHOWN`. */
  olderDone: number;
}

/** The cards of each column, newest first: this computer's requests that aren't archived and the team's work. */
export function boardCards(requests: readonly Request[], work: readonly WorkItem[], me: string | null, statuses: PullSnapshot["statuses"],
  keep: (row: TaskRow) => boolean = () => true): BoardCards {
  const byID = new Map(requests.map((request) => [request.id, request]));
  const pulls = new Map<string, TaskRow>();
  for (const row of pullRequestRows(requests, [], me, statuses)) {
    const id = row.key.split(":")[1]!;
    if (!pulls.has(id)) pulls.set(id, row);
  }
  const columns: BoardCards["columns"] = { todo: [], working: [], needs: [], review: [], done: [] };
  for (const row of requestRows(requests, work, me)) {
    if (row.open.kind === "work") {
      const column = WORK_COLUMNS[row.open.item.state] ?? "working";
      if (keep(row)) columns[column].push(row);
      continue;
    }
    const request = row.open.kind === "request" ? byID.get(row.open.id) : undefined;
    // `requestRows` leaves out the team's copy of a request that's here, archived or not, so it's asked for all of them.
    if (!request || request.archived) continue;
    const pull = pulls.get(request.id);
    const column = requestColumn(request, pull);
    // Published and quiet: the card says what its pull request says ("Open", "Checks failing"), and carries its number.
    const card: TaskRow = pull && (column === "review" || column === "done" || pull.words?.needsYou)
      ? { ...row, number: pull.number, state: pull.words?.conflict ?? pull.words?.checks.find((word) => word.tone === "failed") ?? pull.state }
      : pull ? { ...row, number: pull.number } : row;
    if (keep(card)) columns[column].push(card);
  }
  const olderDone = Math.max(0, columns.done.length - DONE_SHOWN);
  columns.done = columns.done.slice(0, DONE_SHOWN);
  return { columns, olderDone };
}

/** The drafts a project filter and a search keep. A removed project's wait for its folder, unseen. */
export function boardTodos(todos: readonly Todo[], projects: readonly { id: string }[], project: string | null, query: string): Todo[] {
  const words = query.trim().toLowerCase();
  return todos.filter((todo) => projects.some(({ id }) => id === todo.project) && (!project || todo.project === project) && (!words || todo.text.toLowerCase().includes(words)));
}
