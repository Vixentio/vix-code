// What an agent's one-line row in a conversation says: what it's doing now, or what it waits for, in a few plain words.
// Every word comes from the lane; nothing is guessed. Pure.

import { firstLine } from "../model/queue.ts";
import { changedNothing, type Lane, type Request } from "../model/request.ts";
import { plainLine } from "../model/markdown.ts";
import { formatNameList, laneSummary } from "./laneSummary.ts";
import { GONE, laneRow } from "./selectors.ts";
import { callWords } from "../model/steps.ts";
import type { StateWord } from "../model/words.ts";

/** A tool's verb as it reads while it happens. */
const DOING: Record<string, string> = {
  read: "Reading", edit: "Editing", write: "Writing", run: "Running", search: "Searching for", create: "Creating",
  delete: "Deleting", update: "Updating", check: "Checking", open: "Opening", test: "Testing",
};
const FILE_VERBS = new Set(["read", "edit", "write", "create", "delete", "update"]);

export interface AgentRowFacts {
  name: string;
  state: StateWord;
  /** The words, then a command or a file's name in mono when the step has one. */
  doing: string;
  code: string | null;
  /** Lines it changed, or null while it changed none. */
  added: number;
  removed: number;
}

const fileName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

export function agentRow(request: Request, lane: Lane, paused = false): AgentRowFacts {
  const summary = laneSummary(lane.thread, lane, { allLanes: request.lanes });
  const { status } = laneRow(request, lane);
  // Of an agent that went on, what it changed for this message.
  const facts = { name: lane.name, state: status, code: null, added: Math.max(0, summary.added - (lane.wentOn?.added ?? 0)), removed: Math.max(0, summary.removed - (lane.wentOn?.removed ?? 0)) };
  const says = (doing: string, code: string | null = null): AgentRowFacts => ({ ...facts, doing, code });
  if (lane.leftOut) return { ...says(status.word), added: 0, removed: 0 };
  if (lane.gone) return says(GONE.word);
  if (paused) return says("Paused");
  if (lane.baseConflict) return says("The changes it starts from conflict");
  if (status.tone === "needs-you") {
    return says(lane.thread?.task?.attention === "planApproval" ? "Its plan waits for your approval"
      : lane.thread?.task?.attention === "reviewOnWeb" ? "Waits for a review on the web" : "Waiting for your answer");
  }
  if (!lane.thread) {
    if (summary.blocked) return says(`Can’t start: ${formatNameList(summary.waitingFor)} didn’t finish`);
    if (summary.waitingFor.length) return says(`Starts after ${formatNameList(summary.waitingFor)}`);
    return says(summary.currentStep);
  }
  if (summary.live && summary.currentStepAction) {
    const verb = summary.currentStepAction.toLowerCase();
    const target = summary.currentStepTarget;
    if (FILE_VERBS.has(verb) && !/\s/u.test(target)) return says(`${DOING[verb]} ${fileName(target)}`);
    const tool = lane.thread.items.findLast((item) => item.kind === "tool");
    if (verb !== "search" && tool?.kind === "tool") return says(callWords(tool, "Running"));
    return says(DOING[verb] ?? summary.currentStepAction, target);
  }
  if (status.tone === "review" || status.tone === "done") {
    // Finished: its own last words say what it did.
    const last = lane.thread.items.findLast((item) => item.kind === "agent");
    const words = last?.kind === "agent" ? plainLine(firstLine(last.text)) : "";
    if (words) return says(words);
    return says(changedNothing(lane) ? "Finished without changing a file" : summary.currentStep);
  }
  return says(summary.currentStepAction ? `${summary.currentStepAction} ${summary.currentStepTarget}` : summary.currentStep);
}

/** A question's words with the agent named by its work: the engine says its program ("Claude Code wants to run `x`"), or
 *  only what it asks, which the name then leads. What would run reads as code. */
export function askTitle(summary: string, name: string): string {
  const wants = /^(?:Claude Code|Claude|Codex|Gemini(?: CLI)?|OpenCode|Copilot|Cursor|The agent) (wants to |asks )/u.exec(summary);
  const words = wants ? `${name} ${wants[1]}${summary.slice(wants[0].length)}` : `${name}: ${summary}`;
  return words.replace(/ wants to run ([^`\n]+)$/u, " wants to run `$1`");
}
