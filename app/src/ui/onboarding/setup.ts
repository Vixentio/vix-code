// What setup shows, from what the engine reports (`agents.list`, `agents.profiles` and each CLI's own models). Only
// agents already on this computer: setup never installs one or signs in to one. Pure.

import { agentStatus, modelsForAgent, modelSupport, type AgentInfo } from "../../model/agents.ts";
import { agentRank } from "../../model/agentRegistry.ts";
import { effortLabel, type AgentProfiles } from "../../model/laneOptions.ts";

/** `signIn`: it's here, and no sign-in of its own was found. It can still be picked. */
export type SetupAgentState = "ready" | "signIn";
export interface SetupModel { id: string; name: string; detail?: string; efforts: readonly { id: string; name: string }[] }
export interface SetupAgent { id: string; name: string; version: string | null; state: SetupAgentState; models: readonly SetupModel[] }

function signedIn(kind: string, profiles: readonly AgentProfiles[] | null): boolean {
  const list = profiles?.find((entry) => entry.agent === kind);
  // An agent that doesn't say counts as ready, as in Getting started; so does a company's cloud no one has checked.
  return !list || list.profiles.some((profile) => profile.signedIn || (profile.provider && !profile.check));
}

/** The agents Vix Code can run here, ready ones first; null until the engine answered. */
export function setupAgents(agents: readonly AgentInfo[] | null, profiles: readonly AgentProfiles[] | null): SetupAgent[] | null {
  if (!agents) return null;
  return agents.filter((agent) => agent.installed && agent.supported && agentStatus(agent.kind, agents) === "runs").map((agent): SetupAgent => ({
    id: agent.kind, name: agent.name, version: agent.version, state: signedIn(agent.kind, profiles) ? "ready" : "signIn",
    models: modelsForAgent(agent.kind, agents).filter((model) => !model.older).map((model): SetupModel => {
      const { efforts } = modelSupport(agent.kind, agents, model.id || null);
      const auto = !model.id && agent.claudeModels;
      return {
        id: model.id, name: model.id || auto ? model.label : "Default",
        ...(auto ? { detail: "Picks a model for each step of the work." } : model.id ? {} : { detail: `Whatever ${agent.name} is set to.` }),
        efforts: efforts.length ? [{ id: "", name: "Default" }, ...efforts.map((id) => ({ id, name: effortLabel(id) }))] : [],
      };
    }),
  })).sort((a, b) => Number(b.state === "ready") - Number(a.state === "ready") || agentRank(a.id) - agentRank(b.id));
}
