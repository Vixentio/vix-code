// The agent and model a bot runs on, in the New bot sheet and the bot's Settings: the pickers a new request has, with the
// one rule a bot adds (an agent that works without asking gets no bot that reads what strangers write).

import { Select, SELECT_TRIGGER } from "@vixentio/ui";

import { agentLimitLine, agentName, agentState, modelsForAgent } from "../model/agents.ts";
import { agentReadsWords, botAgentRefusal, SANDBOXED_REFUSED, type BotAgentChoice } from "../model/botAgents.ts";
import type { BotSource } from "../model/localBots.ts";
import { AgentPicker, modelSelect, useAgentModels, useAgents } from "./AgentPicker.tsx";

/** A Select as wide as its column, its arrow at the right. */
export const WIDE_SELECT = "flex! w-full min-w-0 [&>svg]:ml-auto";
/** A picker as wide as its column, in the look of the Selects beside it. */
const WIDE = `${SELECT_TRIGGER} flex! h-7 w-full min-w-0 hover:bg-fill-hover`;

export function BotAgentPicker({ value, sources, choose }: { value: BotAgentChoice; sources: readonly BotSource[]; choose: (choice: BotAgentChoice) => void }) {
  const agents = useAgents();
  return (
    <AgentPicker value={value.agent} agents={agents} triggerClassName={WIDE} refuse={(kind) => botAgentRefusal(kind, agents, sources)} refused={SANDBOXED_REFUSED}
      choose={(agent) => { if (agent !== value.agent) choose({ agent, model: "" }); }} />
  );
}

export function BotModelPicker({ value, choose, disabled }: { value: BotAgentChoice; choose: (choice: BotAgentChoice) => void; disabled?: boolean }) {
  const agents = useAgents(false);
  useAgentModels(value.agent);
  return (
    <Select label="Model" className={WIDE_SELECT} disabled={disabled} value={value.model} onChange={(model) => choose({ ...value, model })}
      {...modelSelect(modelsForAgent(value.agent, agents), value.model)} />
  );
}

/** Under the two: why this agent can't run this bot, or can't run here, or what it works from. Nothing for Claude Code. */
export function BotAgentLine({ value, sources }: { value: BotAgentChoice; sources: readonly BotSource[] }) {
  const agents = useAgents(false);
  const refusal = botAgentRefusal(value.agent, agents, sources);
  const state = agentState(value.agent, agents);
  const problem = refusal ?? (agents && !state.usable ? state.note ?? agentLimitLine(value.agent, agents) ?? `${agentName(value.agent, agents)} can’t run here.` : null);
  const words = problem ?? agentReadsWords(value.agent, agents);
  return words ? <p role={problem ? "alert" : undefined} className={`text-xs leading-4 ${problem ? "text-fg" : "text-fg-tertiary"}`}>{words}</p> : null;
}
