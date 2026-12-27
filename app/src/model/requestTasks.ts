// A request's agents as the tasks they do, for the panel beside its conversation: what each one is for, and which of a few
// plain groups it stands in. Every word comes from the request; nothing is guessed. Pure.

import { plainLine } from "./markdown.ts";
import { byTask } from "./plan.ts";
import { firstLine } from "./queue.ts";
import { isFinalPass, laneStage, type Lane, type Request } from "./request.ts";

export type TaskGroupID = "needs" | "working" | "next" | "stopped" | "done";

const GROUPS: { id: TaskGroupID; label: string }[] = [
  { id: "needs", label: "Needs you" }, { id: "working", label: "Working" }, { id: "next", label: "Next" },
  { id: "stopped", label: "Stopped" }, { id: "done", label: "Done" },
];
const GROUP_OF: Record<ReturnType<typeof laneStage>, TaskGroupID> = {
  "needs-you": "needs", failed: "needs", running: "working", ready: "next", waiting: "next", blocked: "next",
  stopped: "stopped", review: "done", done: "done",
};

export const groupOf = (request: Pick<Request, "lanes">, lane: Lane): TaskGroupID => GROUP_OF[laneStage(lane, request.lanes)];

export interface TaskGroup { id: TaskGroupID; label: string; lanes: Lane[] }

/** The groups that hold something, in order; inside one, the pinned first and then the request's own order. */
export function taskGroups(request: Pick<Request, "lanes">): TaskGroup[] {
  const lanes = [...request.lanes].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  return GROUPS.map((group) => ({ ...group, lanes: lanes.filter((lane) => groupOf(request, lane) === group.id) }))
    .filter((group) => group.lanes.length > 0);
}

/** A piece of the request, and who works on it: one agent mostly, several when the planner gave it more. */
export interface RequestTask { id: string; title: string; lanes: Lane[] }

/** The final pass puts the others' work in order, and one that looks again checks what was put right: agents, not more tasks. */
export function requestTasks(request: Pick<Request, "lanes">): RequestTask[] {
  return byTask(request.lanes.filter((lane) => !isFinalPass(lane) && !lane.rechecks)).map(({ task, agents }) => ({
    id: agents[0]!.id, lanes: agents, title: task ?? taskTitle(request, agents[0]!),
  }));
}

/** Where a task with several agents stands: with the person if one of them is, else at work while any is, else what's left. */
export function tasksByGroup(request: Pick<Request, "lanes">): { id: TaskGroupID; label: string; tasks: RequestTask[] }[] {
  const at = (task: RequestTask): TaskGroupID => {
    const groups = new Set(task.lanes.map((lane) => groupOf(request, lane)));
    return GROUPS.find(({ id }) => groups.has(id))!.id;
  };
  const tasks = requestTasks(request).sort((a, b) => Number(b.lanes.some((lane) => lane.pinned)) - Number(a.lanes.some((lane) => lane.pinned)));
  return GROUPS.map((group) => ({ ...group, tasks: tasks.filter((task) => at(task) === group.id) })).filter((group) => group.tasks.length > 0);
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
  const agents = request.lanes.filter((lane) => !lane.leftOut).flatMap((lane) => {
    const files = [...new Set(lane.thread?.written ?? [])];
    const task = lane.thread?.task;
    return files.length || task?.files ? [{ lane, files, added: task?.added ?? 0, removed: task?.removed ?? 0 }] : [];
  });
  const named = agents.every(({ lane, files }) => files.length >= (lane.thread?.task?.files ?? 0));
  return { agents, count: named ? new Set(agents.flatMap(({ files }) => files)).size : null };
}
