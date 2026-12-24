// A request's agents as the tasks they do, for the panel beside its conversation: what each one is for, and which of a few
// plain groups it stands in. Every word comes from the request; nothing is guessed. Pure.

import { plainLine } from "./markdown.ts";
import { firstLine } from "./queue.ts";
import { laneStage, type Lane, type Request } from "./request.ts";

export type TaskGroupID = "needs" | "working" | "next" | "stopped" | "done";

const GROUPS: { id: TaskGroupID; label: string }[] = [
  { id: "needs", label: "Needs you" }, { id: "working", label: "Working" }, { id: "next", label: "Next" },
  { id: "stopped", label: "Stopped" }, { id: "done", label: "Done" },
];
const GROUP_OF: Record<ReturnType<typeof laneStage>, TaskGroupID> = {
  "needs-you": "needs", failed: "needs", running: "working", ready: "next", waiting: "next", blocked: "next",
  stopped: "stopped", review: "done", done: "done",
};

export interface TaskGroup { id: TaskGroupID; label: string; lanes: Lane[] }

/** The groups that hold something, in order; inside one, the pinned first and then the request's own order. */
export function taskGroups(request: Pick<Request, "lanes">): TaskGroup[] {
  const lanes = [...request.lanes].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  return GROUPS.map((group) => ({ ...group, lanes: lanes.filter((lane) => GROUP_OF[laneStage(lane, request.lanes)] === group.id) }))
    .filter((group) => group.lanes.length > 0);
}

/** Where a sentence turns from the task to how it's done: a list's own commas aren't that. */
const MANNER = /,\s(?=(?:with|without|so|while|including|keeping|covering|using|then|and then)\s)/u;

/** What the agent was asked to do, as its first sentence up to how; its name when nobody wrote one, or when several got the same
 *  words (a race). */
export function taskTitle(request: Pick<Request, "lanes">, lane: Lane): string {
  const brief = lane.brief.trim();
  if (!brief || request.lanes.some((other) => other !== lane && other.brief.trim() === brief)) return lane.name;
  const line = plainLine(firstLine(brief));
  const sentence = /^.{12,}?[.!?](?=\s)/u.exec(line)?.[0] ?? line;
  return sentence.split(MANNER)[0]!.replace(/[.:]$/u, "") || lane.name;
}

export interface AgentChanges { lane: Lane; files: string[]; added: number; removed: number }

/** The files each agent changed, by agent. `count`: how many they are together, or null when an agent changed more than it
 *  named. */
export function changesByAgent(request: Pick<Request, "lanes">): { agents: AgentChanges[]; count: number | null } {
  const agents = request.lanes.flatMap((lane) => {
    const files = [...new Set(lane.thread?.written ?? [])];
    const task = lane.thread?.task;
    return files.length || task?.files ? [{ lane, files, added: task?.added ?? 0, removed: task?.removed ?? 0 }] : [];
  });
  const named = agents.every(({ lane, files }) => files.length >= (lane.thread?.task?.files ?? 0));
  return { agents, count: named ? new Set(agents.flatMap(({ files }) => files)).size : null };
}
