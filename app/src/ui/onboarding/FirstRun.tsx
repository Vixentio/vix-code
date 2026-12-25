import { useEffect, useMemo } from "react";

import { comfortStore } from "../../comfortStore.ts";
import { useAgents } from "../AgentPicker.tsx";
import { useStore } from "../useStore.ts";
import { useAccountPorts } from "./accountPorts.ts";
import { Onboarding, type SetupResult } from "./Onboarding.tsx";
import { setupAgents } from "./setup.ts";

/** Setup in the app: shown once on a first open, and again from Settings › General. */
export function FirstRun() {
  const [state, store] = useStore();
  const { ports, enter } = useAccountPorts();
  const infos = useAgents();
  const agents = useMemo(() => setupAgents(infos, state.profiles), [infos, state.profiles, state.agentModels]);
  const ready = state.engine.state === "ready";
  const here = agents?.map((agent) => agent.id).join() ?? "";
  useEffect(() => { if (ready) void store.refreshProfiles(); }, [ready, here, store]);
  // Each CLI says which models it offers; asked once for the ones that can answer.
  const asks = ready && state.engine.features?.agentModels === "available";
  const answering = agents?.filter((agent) => agent.state === "ready").map((agent) => agent.id).join() ?? "";
  useEffect(() => { if (asks && answering) for (const agent of answering.split(",")) void store.askModels(agent); }, [asks, answering, store]);

  function finish(result: SetupResult) {
    if (result.agent) comfortStore.setUp({ agents: result.agents, agent: result.agent, model: result.model, effort: result.effort || null });
    store.finishSetup();
    if (result.start === "look") return;
    store.newProject.open({ way: result.start === "folder" ? "open" : result.start === "clone" ? "clone" : "create" });
    if (result.start === "folder") void store.newProject.openFolder();
  }

  const account = state.account?.signedIn ? state.account.email ?? "" : null;
  return <Onboarding agents={agents} account={account} ports={{ ...ports, entered: enter, check: () => void store.refreshAgents(true), finish }} />;
}
