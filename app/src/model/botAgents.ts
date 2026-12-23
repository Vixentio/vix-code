// The agent and model a bot runs on (engine `botAgentsV1`; the engine's BotAgents.swift, src-tauri/src/bots.rs). Claude
// Code works in the bot's project and reads its files. Every other agent gets no project and no tools: it writes from the
// words Vix Code read for it. An agent that works without asking keeps the internet open, so it never gets a bot that
// reads what strangers write; the engine and Rust refuse that too, this only says it before.

import { agentLevel, agentName, DEFAULT_AGENT, modelsForAgent, type AgentInfo, type AgentKind } from "./agents.ts";
import { modelLabel } from "./cloud.ts";
import { resetWords } from "./laneOptions.ts";

export interface BotAgentChoice { agent: AgentKind; model: string }
type Sources = readonly { kind: string }[];
type Agents = readonly AgentInfo[] | null | undefined;

/** Sources that hold other people's words: an account's mail, a pull request, an issue. */
const readsStrangers = (sources: Sources) => sources.some((source) => source.kind === "account" || source.kind === "github");

export const agentNotForAccounts = (name: string) =>
  `${name} works without asking, so it can’t run a bot that reads connected accounts or GitHub. Choose another agent, or remove them from the bot.`;

/** The one line under the list when some of its agents can't run this bot. */
export const SANDBOXED_REFUSED = "Sandboxed agents work without asking and can use the internet, so they can’t run a bot that reads connected accounts or GitHub.";

/** Why an agent can't run a bot with these sources, or null. Unknown until the engine has said the agent's level. */
export const botAgentRefusal = (kind: AgentKind, agents: Agents, sources: Sources): string | null =>
  agentLevel(kind, agents) === "sandboxed" && readsStrangers(sources) ? agentNotForAccounts(agentName(kind, agents)) : null;

/** What another agent than Claude Code works from; null for Claude Code. */
export const agentReadsWords = (kind: AgentKind, agents: Agents): string | null =>
  kind === DEFAULT_AGENT ? null : `${agentName(kind, agents)} gets what Vix Code reads for it, not the project’s files.`;

/** Who wrote a message: "Codex · GPT-6"; null for one from before bots had a choice. */
export function writtenBy(message: { agent?: string; model?: string }, agents: Agents): string | null {
  if (!message.agent) return null;
  const { agent, model } = message;
  // A provider's model is a bare id in the list (`provider/model`): its name reads better here.
  const label = model && (model.includes("/") ? modelLabel(model) : modelsForAgent(agent, agents).find((option) => option.id === model)?.label ?? modelLabel(model));
  return label ? `${agentName(agent, agents)} · ${label}` : agentName(agent, agents);
}

/** What the engine kept beside the reason: one short, redacted line of the agent's own error, and when its limit resets. */
export interface AgentWhy { said?: string; resetsAt?: number }

export function parseWhy(value: Record<string, unknown>): AgentWhy {
  const said = typeof value.problemSaid === "string" ? value.problemSaid.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 240) : "";
  const at = value.problemResetsAt;
  return { ...(said && { said }), ...(typeof at === "number" && Number.isFinite(at) && at > 0 && { resetsAt: at }) };
}

/** The agent's company doesn't serve this account with it. The engine says the same for a request (`AgentRefusal`). */
const accountUnsupported = (name: string) => name === "Gemini CLI"
  ? "Google no longer lets personal accounts use Gemini CLI. Choose another agent."
  : `${name} doesn’t accept this account any more. Use another account, or choose another agent.`;

/** Why the bot's agent couldn't run, naming that agent; null for a reason that isn't the agent's. */
export function agentProblem(reason: string, name: string, why: AgentWhy = {}, now = Date.now()): string | null {
  const said = why.said ? ` It said: “${why.said}”` : "";
  switch (reason) {
    case "accountUnsupported": return accountUnsupported(name);
    case "agentDidNotStart": return `${name} ended before it started.${said}`;
    case "failed": return said ? `${name} stopped with an error.${said}` : null;
    case "agentNotInstalled": return `${name} isn’t installed on this computer. This bot runs on it: install it, or choose another agent in its Settings.`;
    case "agentNeedsUpdate": return `${name} needs an update before a bot can run on it.`;
    case "agentUnavailable": return `${name} isn’t available right now. Check that it’s signed in, then try again.`;
    case "notSignedIn": return `${name} isn’t signed in. Sign in to it in Settings › AI accounts, then try again.`;
    case "usageLimited": return `Your ${name} usage limit is reached. ${why.resetsAt && why.resetsAt > now ? `It resets ${resetWords(why.resetsAt, now)}.` : "Try again when it resets."}`;
    case "noCredit": return why.said ?? `${name} says this account has no credit or quota left. Add credit there, or choose another model.`;
    case "modelUnavailable": return `${name} says this bot’s model isn’t available to you. Choose another in its Settings.${said}`;
    case "agentNotForAccounts": return agentNotForAccounts(name);
    case "usedTool": return `${name} tried to use a tool, which a bot may not do. It was stopped and nothing it wrote was kept.`;
    case "noAnswer": return `${name} finished without an answer.`;
    default: return null;
  }
}
