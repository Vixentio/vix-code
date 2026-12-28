import { useWindow } from "@vixentio/ui/window";
import { Button, OBJECT, PICKER_SM, Segmented, Select, StateGlyph, StatusDot, type Tone } from "@vixentio/ui";
import { ArrowUpRight, ChevronDown, ChevronRight, Cloud, Laptop } from "lucide-react";
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";

import {
  CAP_RANGE, CREDIT_NAME, formatVix, modelLabel, modelsForBackend, PLAN_BACKENDS, planAddsIntegration,
  planCapSummary, regionLabel, runOnState,
  type CloudAccess, type PlanAgentCloudSettings, type PlanBackend, type TeamProject,
} from "../model/cloud.ts";
import { agentState, modelsForAgent } from "../model/agents.ts";
import { laneAgentChoice, type Request } from "../model/request.ts";
import { AgentPicker, ModelPicker, useAgents } from "./AgentPicker.tsx";
import { MODES, THIS_HOST } from "../model/words.ts";
import { Composer } from "./Composer.tsx";
import { COPYABLE, CopyMessage } from "./CopyMessage.tsx";
import { Markdown } from "./Markdown.tsx";
import { Voice } from "./Voice.tsx";
import { PlanCost } from "./PlanCost.tsx";
import { PlanThinking, Said } from "./PlanThinking.tsx";
import { Tries } from "./RunProgress.tsx";
import { byTask, planReason, type PlannedAgent } from "../model/plan.ts";
import { useAppeared } from "./motion.ts";
import { agentNameFor, CLOUD_HOST, HOST } from "./selectors.ts";
import { toMessageBox } from "./messageBox.ts";
import { useActions, useStoreValue } from "./useStore.ts";
import { newAgentsBlocked } from "../model/engineHealth.ts";

const teamKeyOf = (project: TeamProject) => `${project.share}:${project.project}`;
const CAP_REFUSAL_REASONS = new Set([
  "credit_insufficient",
  "member_run_cap",
  "credit_cap_out_of_range",
  "request_limit_exceeded",
  "plan_budget_exceeded",
  "budget_limit",
]);

/** Only the first visible action group may take approval keys. Never authorize a hidden button. */
export function useActionKeys(enabled: boolean) {
  const win = useWindow();
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!enabled) return;
    function onKey(event: KeyboardEvent) {
      if (event.repeat || event.isComposing || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target instanceof win.Element && event.target.closest("textarea,input,select,[contenteditable],[data-code-editor]")) return;
      const key = event.key.toLowerCase();
      if (key !== "a" && key !== "d") return;
      const button = actions.current?.querySelector<HTMLButtonElement>(`[data-key="${key}"]`);
      if (!button) return;
      const rect = button.getBoundingClientRect();
      if (!button.contains(win.document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) return;
      event.preventDefault();
      button.click();
    }
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  }, [enabled, win]);
  return actions;
}

/** Who goes first and who then works at the same time, from who waits for whom. */
export function wavesOf<A extends Pick<PlannedAgent, "name" | "dependsOn">>(agents: readonly A[]): { label: string; agents: A[] }[] {
  const waves: A[][] = [];
  for (let left = [...agents]; left.length;) {
    const ready = left.filter(({ dependsOn }) => !left.some(({ name }) => dependsOn.includes(name)));
    // Agents that wait for each other would never come up.
    waves.push(ready.length ? ready : left);
    left = ready.length ? left.filter((agent) => !ready.includes(agent)) : [];
  }
  return waves.map((wave, index) => ({ agents: wave, label: waves.length === 1 ? "All at the same time" : `${index ? "Then" : "First"}${wave.length > 1 ? ", at the same time" : ""}` }));
}

/** A brief longer than this takes more than two lines. */
const BRIEF = 140;

/** What a long plan folds away, one press away. */
export function WholePlan({ open, toggle, controls }: { open: boolean; toggle: () => void; controls: string }) {
  return (
    <button type="button" aria-expanded={open} aria-controls={controls} onClick={toggle} className="-ml-1 flex h-6 shrink-0 items-center gap-1 rounded-control pr-1.5 pl-1 text-xs text-fg-secondary hover:bg-hover hover:text-fg">
      <ChevronRight size={14} aria-hidden className={`shrink-0 text-fg-tertiary transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
      {open ? "Show less" : "Show the whole plan"}
    </button>
  );
}

/** What the plan says in words, where its planner said nothing itself. A plan to approve shows its own order. */
export function planSaid({ proposal, phase }: Pick<Request, "proposal" | "phase">): string {
  return !proposal || proposal.status === "unclear" ? "" : [proposal.summary, phase === "awaitingApproval" ? "" : planReason(proposal)].filter(Boolean).join(" ");
}

/** `past`: the plan of an earlier message, which nothing can be done about any more. `later`: there was work before it, so the
 *  message box under the conversation takes answers. `row`: its name for find. */
export function RequestPlan({ request, past = false, later = false, row }: { request: Request; past?: boolean; later?: boolean; row?: string }) {
  const store = useActions();
  // An earlier one shows nothing of the state, so it isn't drawn again when that changes.
  const state = useStoreValue((now) => (past ? null : now)) ?? store.get();
  const { proposal, phase, id } = request;
  const actions = useActionKeys(phase === "awaitingApproval");
  const [whole, setWhole] = useState(false);
  const list = useId();
  useAgents(phase === "awaitingApproval");
  // The plan moves in once when it arrives, not when the request opens.
  const planArrived = useAppeared(!!proposal);

  const [hostChoice, setHostChoice] = useState<"local" | "cloud" | null>(null);
  const [teamKey, setTeamKey] = useState<string | null>(null);
  const [agentSettings, setAgentSettings] = useState<Record<string, PlanAgentCloudSettings>>({});
  const [accessState, setAccessState] = useState<{ key: string; loading: boolean; access: CloudAccess | null }>({
    key: "",
    loading: false,
    access: null,
  });

  const localProject = state.projects.find((p) => p.id === request.projectId)
    ?? state.projects.find((p) => p.name.toLowerCase() === request.projectName.toLowerCase())
    ?? state.projects[0]
    ?? null;
  const signedIn = !!state.account?.signedIn && !state.localOnly;
  const teamProject = state.teamProjects.find((p) => teamKeyOf(p) === teamKey)
    ?? (request.cloud
      ? state.teamProjects.find((p) => p.share === request.cloud?.share && p.project === request.projectId)
      : undefined)
    ?? state.teamProjects.find((p) => p.name.toLowerCase() === request.projectName.toLowerCase())
    ?? state.teamProjects[0]
    ?? null;
  const selectedTeamKey = teamProject ? teamKeyOf(teamProject) : "";

  const host: "local" | "cloud" = hostChoice === "cloud" && signedIn && teamProject
    ? "cloud"
    : hostChoice === "local" && localProject
      ? "local"
      : request.cloud && signedIn && teamProject
        ? "cloud"
        : localProject
          ? "local"
          : signedIn && teamProject
            ? "cloud"
            : "local";

  useEffect(() => {
    if (phase !== "awaitingApproval" || !signedIn || !teamProject) {
      setAccessState({ key: "", loading: false, access: null });
      return;
    }
    const key = teamKeyOf(teamProject);
    let active = true;
    setAccessState({ key, loading: true, access: null });
    void store.cloudAccess(teamProject).then((access) => {
      if (active) setAccessState({ key, loading: false, access });
    });
    return () => { active = false; };
  }, [phase, signedIn, selectedTeamKey, state.teamProjects, store]);

  const accessForSelected = accessState.key === selectedTeamKey ? accessState.access : null;
  const checkingAccess = !!selectedTeamKey && (accessState.key !== selectedTeamKey || accessState.loading);
  // While the engine's child reaper isn't running it starts nothing new: Approve says so instead of failing.
  const engineBlocked = newAgentsBlocked(state.engine);
  const runOn = runOnState({
    signedIn: !!state.account?.signedIn,
    localOnly: state.localOnly,
    hasLocalProject: !!localProject,
    engineReady: state.engine.state === "ready" && !engineBlocked,
    engineMessage: engineBlocked ?? state.engine.message,
    teamProjects: state.teamProjects,
    selectedTeamProject: teamProject,
    teamError: state.teamError,
    checkingAccess,
    access: accessForSelected,
  });

  if (phase === "cancelled") return (
    <li className="message">
      <p className="selectable text-fg-secondary">Plan cancelled.</p>
      {!request.cloud && !past && <Button className="mt-3" data-retry="" onClick={() => void store.retryPlan(id)}>Try again</Button>}
    </li>
  );
  if (phase === "failed") return (
    <li className="message">
      <p role={past ? undefined : "status"} className="selectable text-fg-secondary">{request.planError?.message}</p>
      {past ? null : request.cloud ? localProject && state.engine.state === "ready" && !engineBlocked && (
        <Button variant="primary" className="mt-3" onClick={() => void store.startOne(id, localProject)}>{`Start one agent on ${HOST}`}</Button>
      ) : <Button variant="primary" className="mt-3" data-retry="" onClick={() => void store.retryPlan(id)}>Try again</Button>}
    </li>
  );
  if (!proposal && phase !== "planning") return null;

  const isCloudApproval = phase === "awaitingApproval" && host === "cloud";
  const isLocalApproval = phase === "awaitingApproval" && host === "local";
  const plannedAgents = proposal?.status === "planned" ? proposal.agents : [];
  const folds = plannedAgents.some(({ brief }) => brief.length > BRIEF), folded = folds && !whole;
  const addsIntegration = isCloudApproval && planAddsIntegration(plannedAgents);
  const writerNames = plannedAgents.filter((a) => a.writes).map((a) => a.name);
  const defaultCapVix = Math.round((accessForSelected?.defaultCapMilli ?? CAP_RANGE.default * 1000) / 1000);
  const cloudRegion = accessForSelected ? regionLabel(accessForSelected.region) : "US East";
  const capResult = isCloudApproval && accessForSelected?.modelAccess !== "own_key"
    ? planCapSummary(plannedAgents, agentSettings, accessForSelected)
    : { summary: null, problem: null };
  const taskCount = byTask(plannedAgents).length + (isCloudApproval && addsIntegration ? 1 : 0);
  const hasCustomCaps = Object.values(agentSettings).some((entry) => Boolean(entry.cap?.trim()));
  const unusableRow = isLocalApproval && plannedAgents.some((agent) => !agentState(laneAgentChoice(request, agent.slug).agent, state.agents, request.mode).usable);
  const onItsWay = state.startingCloud?.request === id;
  const approveDisabled = onItsWay || (host === "cloud"
    ? (!!state.startingCloud || !runOn.cloud.enabled || !!capResult.problem)
    : !runOn.local.enabled || unusableRow);

  const updateAgentSetting = (slug: string, patch: Partial<PlanAgentCloudSettings>) => {
    store.clearCloudApprovalError(id);
    setAgentSettings((prev) => ({
      ...prev,
      [slug]: { ...prev[slug], ...patch },
    }));
  };

  const resetCaps = () => {
    store.clearCloudApprovalError(id);
    setAgentSettings((prev) => {
      const next: Record<string, PlanAgentCloudSettings> = {};
      for (const [slug, setting] of Object.entries(prev)) {
        next[slug] = { ...setting, cap: "" };
      }
      return next;
    });
  };

  return (
    <li className="message" data-key={row}>
      <Voice at={request.proposalAt} />
      {(!proposal || request.herePlan?.words) && <div className={proposal ? "mb-3" : ""}>
        <PlanThinking request={request} past={past} trailing={<Button size="sm" variant="plain" onClick={(event) => { toMessageBox(event.currentTarget); store.cancelRequest(id); }}>Cancel</Button>} />
      </div>}
      <div className={planArrived ? "animate-vx-enter" : undefined}>
      {!proposal ? null : proposal.status === "unclear" ? (
        <>
          <div className={COPYABLE}><Markdown className="selectable md-talk" text={proposal.question} /><CopyMessage text={proposal.question} /></div>
          <div className="mt-3 flex flex-wrap gap-2">
            {proposal.choices.map((choice) => (
              <Button key={choice.label} variant={choice.recommended ? "primary" : "quiet"} className="h-auto! py-1"
                onClick={(event) => { toMessageBox(event.currentTarget); void store.clarify(id, choice.label); }}>{choice.label}</Button>
            ))}
            {!proposal.choices.length && !later && <div className="w-full">
              <Composer placeholder="Your answer" disabled={false} onSend={(text) => void store.clarify(id, text)} />
            </div>}
            <Button variant="plain" onClick={(event) => { toMessageBox(event.currentTarget); store.cancelRequest(id); }}>Cancel</Button>
          </div>
        </>
      ) : (
        <>
          {proposal.status === "one_agent" && proposal.title && !request.herePlan?.words && <h2 className="selectable font-medium">{proposal.title}</h2>}
          {/* Its planner said how it got here, above; one that didn't leaves the plan to say it. */}
          {!request.herePlan?.words && <Said arrived={planArrived} text={planSaid(request)} />}
          {proposal.status === "planned" && <>
            {phase === "awaitingApproval" && <PlanHeading title="Plan" count={`${taskCount} ${taskCount === 1 ? "task" : "tasks"}`}><PlanCost request={request} /></PlanHeading>}
            {phase === "awaitingApproval" ? (
              // The proposal waiting for Approve is one object: its agents as rows, then where it runs and the buttons.
              <div className={`${OBJECT} mt-1 px-4`} data-find-skip="">
                <ol id={list} className="divide-y divide-hairline **:scroll-mb-16">
                  {wavesOf(proposal.agents).flatMap(({ label, agents: wave }, at, waves) => byTask(wave).flatMap(({ task, agents }) =>
                    agents.map((agent, index) => ({ agent, task, on: agents.length, index, label: waves.length > 1 && agent === wave[0] && label, before: waves[at - 1]?.agents ?? [] })))).map(({ agent, task, on, index, label, before }) => {
                    const setting = agentSettings[agent.slug] ?? {};
                    const backend: PlanBackend = setting.backend ?? "claude-code";
                    const availableModels = modelsForBackend(backend, accessForSelected);
                    const modelValue = setting.model ?? "";
                    const capValue = setting.cap ?? "";
                    const local = laneAgentChoice(request, agent.slug);
                    const localState = agentState(local.agent, state.agents, request.mode);
                    return (
                      <Fragment key={agent.slug}>
                      {label && <li className="border-b-0 pt-3 text-xs text-fg-secondary">{label}</li>}
                      {on > 1 && index === 0 && <li className="flex items-baseline gap-2 border-b-0 pt-3">
                        <strong className="min-w-0 flex-1 font-semibold">{task}</strong>
                        <span className="shrink-0 text-xs text-fg-secondary">{on} agents</span>
                      </li>}
                      <li className={`flex items-start gap-2 py-3 ${on > 1 ? `pl-5 ${index < on - 1 ? "border-b-0 pb-1" : ""}` : ""}`}>
                        <span className="pt-[3px]"><StateGlyph kind="waiting" /></span>
                        <div className="selectable min-w-0 flex-1">
                          <div className="flex gap-2">
                            <strong className="font-medium">{agent.name}</strong>
                            <span className="ml-auto shrink-0 text-xs text-fg-secondary">{agent.writes ? "Writes" : "Read only"}</span>
                          </div>
                          <div className={folded ? "line-clamp-2" : undefined}><Markdown text={agent.brief} /></div>
                          <p className="mt-0.5 text-xs text-fg-secondary empty:hidden">
                            {/* Said only where the heading over it doesn't: it waits for some of those before it, or for earlier ones. */}
                            {[agent.dependsOn.length && (agent.dependsOn.length !== before.length || before.some(({ name }) => !agent.dependsOn.includes(name))) ? "Waits for " + agent.dependsOn.join(", ") : "",
                              ...(folded ? [] : agent.areas)].filter(Boolean).join(" · ")}
                          </p>
                          {isLocalApproval && (
                            <div className="mt-1.5 -ml-1.5 flex flex-wrap items-center gap-1 text-xs text-fg-secondary">
                              <AgentPicker compact value={local.agent} agents={state.agents} mode={request.mode} label={`Agent for ${agent.name}`}
                                choose={(kind) => store.chooseLaneAgent(id, agent.slug, { agent: kind, model: null })} />
                              <span aria-hidden className="text-fg-tertiary">·</span>
                              <ModelPicker compact options={modelsForAgent(local.agent)} value={local.model ?? ""} agent={local.agent}
                                choose={(model) => store.chooseLaneAgent(id, agent.slug, { agent: local.agent, model })} />
                              {localState.note && <span className="basis-full pl-1.5 text-fg-tertiary">{localState.note}</span>}
                            </div>
                          )}
                          {isCloudApproval && (
                            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
                              <Select<PlanBackend> label={`Agent for ${agent.name}`} title={`Agent for ${agent.name}`} value={backend} width="w-44"
                                triggerClassName={PICKER_SM} trigger={<><span className="text-fg">{agentNameFor(backend)}</span><ChevronDown size={11} /></>}
                                onChange={(nextBackend) => {
                                  const nextModels = modelsForBackend(nextBackend, accessForSelected);
                                  const keepModel = modelValue && nextModels.includes(modelValue) ? modelValue : "";
                                  updateAgentSetting(agent.slug, { backend: nextBackend, model: keepModel });
                                }}
                                options={PLAN_BACKENDS.map((item) => ({ value: item, label: agentNameFor(item) }))} />
                              <span aria-hidden className="text-fg-tertiary">·</span>
                              <Select label={`Model for ${agent.name}`} title={`Model for ${agent.name}`} value={modelValue} mono width="w-44"
                                triggerClassName={PICKER_SM} trigger={<><code className="max-w-36 truncate font-mono text-xs text-fg">{modelLabel(modelValue)}</code><ChevronDown size={11} /></>}
                                onChange={(model) => updateAgentSetting(agent.slug, { model })}
                                options={[{ value: "", label: "Auto" }, ...availableModels.map((modelId) => ({ value: modelId, label: modelLabel(modelId) }))]} />
                              {accessForSelected?.modelAccess !== "own_key" && (
                                <label className="ml-auto flex h-6 items-center gap-1 rounded-control border border-hairline bg-surface-content px-2 focus-within:border-control"
                                  title={`Optional cap for ${agent.name} in ${CREDIT_NAME}. Leave blank for the server default.`}>
                                  <span className="text-fg-tertiary">Cap</span>
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    aria-label={`Cap for ${agent.name} in ${CREDIT_NAME}`}
                                    placeholder={String(defaultCapVix)}
                                    maxLength={4}
                                    value={capValue}
                                    onChange={(e) => updateAgentSetting(agent.slug, { cap: e.target.value.replace(/[^\d]/g, "") })}
                                    className="w-10 bg-transparent font-mono text-xs text-fg outline-none placeholder:text-fg-tertiary"
                                  />
                                  <span className="text-fg-tertiary">{CREDIT_NAME}</span>
                                </label>
                              )}
                            </div>
                          )}
                        </div>
                      </li>
                      </Fragment>
                    );
                  })}
                  {addsIntegration && (
                    <li className="flex items-start gap-2 py-3 text-fg-secondary">
                      <span className="pt-[3px]"><StateGlyph kind="waiting" /></span>
                      <div className="selectable min-w-0 flex-1">
                        <div className="flex gap-2">
                          <strong className="font-medium text-fg">Integrate</strong>
                          <span className="ml-auto shrink-0 text-xs text-fg-secondary">Added by Vixentio</span>
                        </div>
                        <p className="text-fg-secondary">Combines the writers’ changes into one result so you review one change.</p>
                        <p className="mt-0.5 text-xs text-fg-tertiary">
                          {[
                            writerNames.length ? `Waits for ${writerNames.join(", ")}` : "",
                            "Claude Code",
                            "Auto",
                            accessForSelected?.modelAccess !== "own_key" ? `Cap ${defaultCapVix} ${CREDIT_NAME}` : "",
                          ].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                    </li>
                  )}
                </ol>
                {folds && <div className="border-t border-hairline py-2"><WholePlan open={whole} toggle={() => setWhole(!whole)} controls={list} /></div>}
                {isCloudApproval && (
                  <div className="mt-3 border-t border-hairline pt-3 text-xs">
                    {checkingAccess ? (
                      <p className="text-fg-secondary">Checking cloud runs…</p>
                    ) : !runOn.cloud.enabled && runOn.cloud.reason ? (
                      <p className="text-warning">{runOn.cloud.reason}</p>
                    ) : accessForSelected?.modelAccess === "own_key" ? (
                      <p className="text-fg-secondary">Runs in Vixentio’s cloud ({cloudRegion}) with the team’s own provider key.</p>
                    ) : capResult.problem ? (
                      <p className="text-warning">{capResult.problem}</p>
                    ) : capResult.summary ? (
                      <p className="text-fg-secondary" data-testid="plan-cap-summary">
                        <span className="text-fg">{capResult.summary.line}</span>{" "}
                        Costs what each agent uses in Vixentio’s cloud ({cloudRegion}).
                      </p>
                    ) : null}
                  </div>
                )}
                {host === "local" && !!proposal.tries?.length && <div className="border-t border-hairline pt-2 pb-3 text-xs text-fg-secondary"><Tries tries={proposal.tries} /></div>}
                {/* However long the plan is, its answers stay in view under it. */}
                <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-end gap-2 rounded-b-card border-t border-hairline bg-surface-raised px-4 py-3" ref={actions}>
                  <div className="mr-auto flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
                    <Segmented label="Run plan on" value={host} onChange={(next) => { setHostChoice(next); store.clearCloudApprovalError(id); }}
                      options={[
                        { value: "local", label: HOST, icon: <Laptop size={12} />, disabled: !runOn.local.enabled, title: runOn.local.reason ?? `Run the plan on ${HOST}` },
                        { value: "cloud", label: CLOUD_HOST, icon: <Cloud size={12} />, disabled: !signedIn || !teamProject, title: runOn.cloud.reason ?? `Run the plan on ${CLOUD_HOST}` },
                      ]} />
                    {host === "cloud" && teamProject ? (
                      state.teamProjects.length > 1 ? (
                        <Select label="Team project for cloud plan" title={`${teamProject.name} · ${teamProject.teamTitle}`} value={selectedTeamKey} width="w-64"
                          triggerClassName={PICKER_SM}
                          trigger={<><span className="max-w-36 truncate text-fg">{teamProject.name}</span><span className="text-fg-tertiary">· {teamProject.teamTitle}</span><ChevronDown size={11} /></>}
                          onChange={(key) => { setTeamKey(key); store.clearCloudApprovalError(id); }}
                          options={state.teamProjects.map((project) => ({ value: teamKeyOf(project), label: `${project.name} (${project.teamTitle})`, text: project.name }))} />
                      ) : (
                        <span>{teamProject.name} · {teamProject.teamTitle}</span>
                      )
                    ) : (
                      <span className={request.mode === "bypassPermissions" ? "text-warning" : undefined}>
                        {MODES.find((mode) => mode.id === request.mode)?.word} · Each agent works in its own copy
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                  <Button variant="plain" disabled={onItsWay} onClick={(event) => { toMessageBox(event.currentTarget); store.cancelRequest(id); }}>Cancel</Button>
                  <Button
                    variant="primary"
                    data-key="a"
                    data-command="approve-plan"
                    disabled={approveDisabled}
                    title={host === "local" && engineBlocked ? engineBlocked : undefined}
                    onClick={(event) => {
                      toMessageBox(event.currentTarget);
                      if (host === "cloud" && teamProject) {
                        void store.approveCloudPlan(id, teamProject, { agents: agentSettings });
                      } else {
                        void store.approveRequest(id, localProject ?? undefined);
                      }
                    }}
                  >
                    {onItsWay ? "Starting…" : <>Approve <kbd>A</kbd></>}
                  </Button>
                  </div>
                </div>
                {isLocalApproval && engineBlocked && <p role="status" className="pb-3 text-xs text-fg-secondary">{engineBlocked}</p>}
                {host === "cloud" && request.cloudApprovalError && (
                  <div role="alert" className="flex flex-wrap items-center gap-3 pb-3 text-xs text-danger">
                    <p className="min-w-0 flex-1">{request.cloudApprovalError.message}</p>
                    {hasCustomCaps && CAP_REFUSAL_REASONS.has(request.cloudApprovalError.reason) && (
                      <Button variant="quiet" onClick={resetCaps}>Use default caps</Button>
                    )}
                    {runOn.local.enabled && localProject && (
                      <Button
                        variant="quiet"
                        onClick={() => {
                          setHostChoice("local");
                          void store.approveRequest(id, localProject);
                        }}
                      >
                        Run the plan on {HOST}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              // Started: how its agents get on is said once, under this (RunProgress), and they are beside the conversation.
              <PlanFacts request={request} />
            )}
          </>}
        </>
      )}
      </div>
    </li>
  );
}

/** The plan's line above its rows: its title, a count, then whatever the request adds (the place, the cap, Grid). One
 *  line at every width: the title and the count never break inside a word; in a narrow pane the rest gives way first. */
export function PlanHeading({ title, count, children }: { title: string; count?: string; children?: ReactNode }) {
  return (
    <div className="mt-4 mb-1.5 flex min-w-0 items-center gap-2 whitespace-nowrap text-xs text-fg-secondary">
      <h2 className="title-pane shrink-0 text-fg">{title}</h2>
      {count && <span className="shrink-0">{count}</span>}
      {children}
    </div>
  );
}

type Columns = { clock: boolean; spend: boolean };

/** The plan's columns, shared by every row (a subgrid): the mark, the agent's name over its latest words, then from 480 px
 *  of pane the host, the state, the clock and the spend, each as wide as its widest row. Columns no row fills are left
 *  out, so the words get what the row can spare and nothing shifts between rows. Literal classes, for Tailwind. */
function planGrid({ clock, spend }: Columns) {
  const narrow = "grid-cols-[auto_minmax(0,1fr)_auto]";
  if (clock && spend) return `${narrow} @[480px]:grid-cols-[auto_minmax(0,1fr)_auto_auto_minmax(44px,auto)_auto]`;
  if (clock) return `${narrow} @[480px]:grid-cols-[auto_minmax(0,1fr)_auto_auto_minmax(44px,auto)]`;
  if (spend) return `${narrow} @[480px]:grid-cols-[auto_minmax(0,1fr)_auto_auto_auto]`;
  return `${narrow} @[480px]:grid-cols-[auto_minmax(0,1fr)_auto_auto]`;
}

/** The plan's rows: a request's lanes, or a team request's run. They move in once when they arrive (`entering`). */
export function PlanRows({ columns, entering = false, cards = false, children }: { columns: Columns; entering?: boolean;
  /** In a conversation each agent is a one-line card (the design day's objects); elsewhere the rows stay rows. */
  cards?: boolean; children: ReactNode }) {
  return (
    <div className={`@container ${cards ? "mt-1" : "-mx-2.5"}${entering ? " animate-vx-enter" : ""}`}>
      <ol className={`grid gap-x-2 ${cards ? "gap-y-1.5" : ""} ${planGrid(columns)}`}>{children}</ol>
    </div>
  );
}

/** Small words under a started plan's agents: what the plan may cost in the cloud. What planning it cost is with the plan,
 *  one press away (RunProgress), and in Usage. */
function PlanFacts({ request }: { request: Request }) {
  const cap = request.cloud?.planCapMilli;
  return cap ? <p className="mt-2 text-xs text-fg-tertiary">Up to {formatVix(cap)} in the cloud</p> : null;
}

/** One row of the plan, as the Workbench mockups draw it: a mark, a name over its current step, then the host, the state,
 *  the time and the spend in aligned columns (from 480 px of pane; narrower, the state alone). A row that opens something
 *  is a button; one that only says something isn't. */
export function PlanRow({ mark, name, nameAfter, brief, step, host, status, statusWordClassName = "", clock, spend, columns, title, pressed, onClick, card = false }: {
  mark: ReactNode;
  name: string;
  nameAfter?: ReactNode;
  /** What it was asked to do, under its name. */
  brief?: string;
  step: ReactNode;
  host: { icon: ReactNode; text: string } | null;
  /** The row's state; left out where the page already says it (a team request's run). */
  status?: { tone: Tone; word: string };
  statusWordClassName?: string;
  clock?: ReactNode;
  spend?: ReactNode;
  columns: Columns;
  title?: string;
  pressed?: boolean;
  onClick?: () => void;
  /** Drawn as a one-line card (in a conversation): an edge, the raised surface, an arrow that says the row follows. */
  card?: boolean;
}) {
  // A card is one line, as a started worker reads in a conversation: its mark, its name, an arrow to its pane, its state
  // and its time. What it does now is in its pane, its title and for screen readers; the host is the pane's too.
  const row = `col-span-full grid grid-cols-subgrid items-center gap-x-2 text-left text-xs text-fg-secondary ${
    card ? `${OBJECT} min-h-9 px-3 py-1 aria-pressed:border-control` : "min-h-12 rounded-row px-2.5 py-[5px]"}`;
  const loud = status?.tone === "needs-you" || status?.tone === "failed";
  const cells = <>
    <span className={card ? "" : "self-start pt-0.5"}>{mark}</span>
    <span className="min-w-0">
      <span className="flex min-w-0 items-center gap-2">
        <strong className="truncate text-[13px] font-medium text-fg">{name}</strong>
        {card && onClick && <ArrowUpRight size={13} aria-hidden className="shrink-0 text-fg-tertiary" />}
        {nameAfter}
      </span>
      {brief && <span className="line-clamp-2">{brief}</span>}
      {card ? <span className="sr-only">{step}</span> : step}
    </span>
    <span className={card ? "hidden" : "hidden min-w-0 items-center gap-1.5 pl-3 @[480px]:flex"}>
      {host && !card && <>{host.icon}<span className="truncate">{host.text}</span></>}
    </span>
    {status ? <StatusDot {...status} className="whitespace-nowrap @[480px]:pl-3" wordClassName={card && !loud ? "sr-only" : statusWordClassName} /> : <span />}
    {columns.clock && <span className="hidden pl-3 text-right tabular-nums @[480px]:block">{clock}</span>}
    {columns.spend && <span className="hidden truncate pl-3 text-right text-fg @[480px]:block">{spend}</span>}
  </>;
  return (
    <li className="col-span-full grid grid-cols-subgrid gap-x-2">
      {onClick ? (
        <button className={`${row} hover:bg-hover aria-pressed:bg-selection`} aria-pressed={pressed} onClick={onClick} title={title}>{cells}</button>
      ) : <div className={row} title={title}>{cells}</div>}
    </li>
  );
}
