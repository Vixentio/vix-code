// The coding agents' updates (src-tauri/src/agent_updates.rs), in the two places they show: Settings › Agents (the switch,
// and a line on each installed agent) and the one-time card above New request's composer, by the agent picker. Nothing
// updates by itself until that card, or the switch, was answered.

import { Button, BusyRing, OBJECT } from "@vixentio/ui";
import { RefreshCw } from "lucide-react";
import { useEffect, useId, useSyncExternalStore } from "react";

import { createAgentUpdates } from "../agentUpdatesStore.ts";
import { agentUpdates as ports, isFailure } from "../ipc.ts";
import { agentName } from "../model/agents.ts";
import { agentUpdateWords, cardAgents, namesList, type AgentUpdate, type AgentUpdateWords } from "../model/agentUpdates.ts";
import { Setting, SettingsGroup, SettingSwitch } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

export const agentUpdates = createAgentUpdates(ports, (error) => (isFailure(error) ? error.message : "Something went wrong."));

/** `settings`: the page is Settings, where a look is what the person came for. */
export function useAgentUpdates(settings = false) {
  const state = useSyncExternalStore(agentUpdates.subscribe, agentUpdates.get);
  useEffect(() => { void agentUpdates.open(settings); }, [settings]);
  return state;
}

/** An agent's update as its row in Settings draws it: its words, and why Vix Code refused the last Update, or null. */
export function useAgentUpdate(agent: string): { update: AgentUpdate; words: AgentUpdateWords; refused: string | null } | null {
  const { updates, problem } = useAgentUpdates();
  const update = updates?.agents.find((each) => each.agent === agent);
  return update ? { update, words: agentUpdateWords(update), refused: problem?.agent === agent ? problem.words : null } : null;
}

/** Where its update stands, beside its version. */
export function AgentUpdateState({ words }: { words: AgentUpdateWords }) {
  return (
    <span role="status" className={`flex min-w-0 items-center gap-1.5 text-xs ${words.tone === "danger" ? "text-danger" : "text-fg-secondary"}`}>
      {words.tone === "busy" && <BusyRing />}{words.state}
    </span>
  );
}

/** Update, in the row's own line, when there's one Vix Code can run. */
export function AgentUpdateButton({ update, words, name }: { update: AgentUpdate; words: AgentUpdateWords; name: string }) {
  if (!words.button) return null;
  return (
    <Button size="sm" aria-label={`Update ${name}`} onClick={() => void agentUpdates.update(update.agent)}>
      {update.state === "failed" ? "Try again" : "Update"}
    </Button>
  );
}

/** Settings › Agents: the switch, and Check now. */
export function AgentUpdatesGroup() {
  const { updates, problem } = useAgentUpdates(true);
  if (!updates) return null;
  const on = updates.automatic;
  return (
    <SettingsGroup title="Agent updates" terms={["Keep agents up to date", "Update", "Version", "Check now"]}
      footer={problem?.agent === null ? <span role="alert" className="text-danger">{problem.words}</span> : undefined}>
      <Setting label="Keep agents up to date" search="Keep agents up to date update version check now"
        detail="Updates with the tool that installed it, when nothing is using it."
        more="About once a day, Vix Code asks npm or Homebrew for the newest version.">
        <Button variant="plain" size="sm" disabled={updates.checking} aria-busy={updates.checking} onClick={() => void agentUpdates.check()}>
          <RefreshCw aria-hidden size={13} />{updates.checking ? "Checking…" : "Check now"}
        </Button>
        <SettingSwitch label="Keep agents up to date" on={on} onChange={(next) => void agentUpdates.setAutomatic(next)} />
      </Setting>
    </SettingsGroup>
  );
}

/** Shown once, above the composer the agent is picked in, before anything is updated. */
export function AgentUpdatesCard() {
  const { updates, problem } = useAgentUpdates();
  const [{ agents }] = useStore();
  const title = useId();
  const names = cardAgents(updates).map((agent) => agentName(agent, agents));
  if (!names.length) return null;
  return (
    <section aria-labelledby={title} className={`${OBJECT} mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5`}>
      <div className="min-w-0 flex-1 basis-64">
        <h2 id={title} className="font-medium text-fg">Your agents stay up to date</h2>
        <p className="mt-0.5 text-xs text-fg-secondary">
          Vix Code updates {namesList(names)} when nothing is using {names.length > 1 ? "them" : "it"}, so new models show up soon.
        </p>
        {problem?.agent === null && <p role="alert" className="mt-1 text-xs text-danger">{problem.words}</p>}
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="plain" onClick={() => void agentUpdates.setAutomatic(false)}>Turn off</Button>
        <Button size="sm" onClick={() => void agentUpdates.setAutomatic(true)}>Got it</Button>
      </div>
    </section>
  );
}
