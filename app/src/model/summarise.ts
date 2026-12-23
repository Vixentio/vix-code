// Make room in a long conversation (engine `summariseV1`, gap row 2.21): between turns the lane's own agent summarises
// what it holds, in the same session, the way its protocol documents (Claude Code's /compact, Codex's compact). It
// changes no file and asks nothing. Pure: summariseStore.ts applies these.

import { agentName, type AgentKind } from "./agents.ts";
import { canSteer, laneWorking } from "./steering.ts";
import type { Lane } from "./request.ts";

/** The agents that have a documented way to be asked. The others keep the meter's advice. */
const ABLE = new Set<AgentKind>(["claudeCode", "codex"]);

/** The meter's popover offers it: a lane here, at rest, that its agent can go on with. */
export function offersSummary(lane: Pick<Lane, "gone" | "thread" | "cloud">, agent: AgentKind, followUp: boolean): boolean {
  const thread = lane.thread;
  return !!thread?.task && !thread.cloud && !lane.cloud && !thread.summarising && ABLE.has(agent) && !laneWorking(thread) && canSteer(lane, followUp);
}

export const SUMMARISE = "Summarise to make room";
export const summariseMeans = (agent: AgentKind) =>
  `${agentName(agent)} replaces what it holds with its own summary and goes on in this conversation. No file changes. It uses your ${agentName(agent)} limit.`;
export const summarising = (agent: AgentKind) => `${agentName(agent)} is summarising this conversation to make room. What you send waits until it’s done.`;
export const WAITS_FOR_SUMMARY = "The agent is summarising the conversation. Send this once it’s done.";

const SAME = "The conversation is as it was.";
const REASONS: Record<string, string> = {
  stopped: `Summarising was stopped. ${SAME}`,
  timedOut: `The summary took too long and was stopped. ${SAME}`,
  notSignedIn: `The agent isn’t signed in, so it couldn’t summarise. ${SAME}`,
  accountUnsupported: `The agent doesn’t accept this account any more, so it couldn’t summarise. ${SAME}`,
  usageLimited: `The agent reached its usage limit, so it couldn’t summarise. ${SAME}`,
  noCredit: `The account has no credit or quota left, so the agent couldn’t summarise. ${SAME}`,
  modelUnavailable: `The agent’s model isn’t available, so it couldn’t summarise. ${SAME}`,
};

/** How it went, from `thread.summary`, as the conversation's own line; null for a message that isn't one. */
export function summaryLine(params: Record<string, unknown>, agent: AgentKind): { tone: "info" | "failed"; text: string } | null {
  switch (params.state) {
    case "summarised": return { tone: "info", text: `${agentName(agent)} summarised the conversation to make room. It goes on from the summary; the whole chat stays here.` };
    case "unchanged": return { tone: "info", text: `${agentName(agent)} didn’t summarise. There may be too little to summarise yet. ${SAME}` };
    case "failed": {
      const words = typeof params.reason === "string" && Object.hasOwn(REASONS, params.reason) ? REASONS[params.reason]! : `The conversation couldn’t be summarised. ${SAME}`;
      return { tone: params.reason === "stopped" ? "info" : "failed", text: words };
    }
    default: return null;
  }
}
