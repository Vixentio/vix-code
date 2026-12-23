import { useWindow } from "@vixentio/ui/window";
import { LaneFaces } from "./Team.tsx";
import { Button, OBJECT, PICKER_SM, Segmented, Select, StatusDot, type Tone } from "@vixentio/ui";
import { ArrowUpRight, ChevronDown, Cloud, Laptop } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  CAP_RANGE, CREDIT_NAME, formatVix, modelLabel, modelsForBackend, PLAN_BACKENDS, planAddsIntegration,
  planCapSummary, regionLabel, runOnState,
  type CloudAccess, type PlanAgentCloudSettings, type PlanBackend, type TeamProject,
} from "../model/cloud.ts";
import { agentKindOf, agentState, modelsForAgent } from "../model/agents.ts";
import { laneAgent, laneAgentChoice, type Lane, type Request } from "../model/request.ts";
import { dollarWords } from "../model/usage.ts";
import { plainLine } from "../model/markdown.ts";
import { AgentPicker, ModelPicker, useAgents } from "./AgentPicker.tsx";
import { MODES, THIS_HOST } from "../model/words.ts";
import { requestLayout } from "../store.ts";
import { Composer } from "./Composer.tsx";
import { Elapsed } from "./Elapsed.tsx";
import { InlineMarkdown, Markdown } from "./Markdown.tsx";
import { AgentMark, ProductMark } from "./AgentMarks.tsx";
import { canUseGrid, ViewSwitch } from "./grid/index.ts";
import { useAppeared } from "./motion.ts";
import { MessageTime } from "./Events.tsx";
import { agentNameFor, CLOUD_HOST, HOST, laneClock, laneHost, laneRow, laneSpend, planColumns } from "./selectors.ts";
import { useStore } from "./useStore.ts";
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
      if (event.target instanceof win.Element && event.target.closest("textarea,input,select,[contenteditable]")) return;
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

export function RequestPlan({ request }: { request: Request }) {
  const [state, store] = useStore();
  const { proposal, phase, id } = request;
  const canGrid = canUseGrid(request.lanes.length);
  // What happened, plainly: a plan may have started without the person approving it, and some agents wait on others.
  const startedLanes = request.lanes.filter((lane) => lane.started).length;
  const started = phase !== "active" || request.cloud || !startedLanes ? "" : startedLanes < request.lanes.length ? `Started ${startedLanes} of ` : "Started ";
  const layout = requestLayout(state, id);
  const actions = useActionKeys(phase === "awaitingApproval");
  useAgents(phase === "awaitingApproval");
  // The plan moves in once when it arrives, and its agents' rows once when they start; not when the request opens.
  const planArrived = useAppeared(!!proposal);
  const lanesArrived = useAppeared(phase === "active");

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

  if (phase === "cancelled") return <li className="message text-fg-secondary">Plan cancelled.</li>;
  if (phase === "failed") return (
    <li className="message">
      <p role="status" className="text-fg-secondary">{request.planError?.message}</p>
      {localProject && state.engine.state === "ready" && !engineBlocked && (
        <Button variant="primary" className="mt-3" onClick={() => void store.startOne(id, localProject)}>
          {request.cloud ? `Start one agent on ${HOST}` : "Start one agent"}
        </Button>
      )}
      {!request.cloud && <Button variant="quiet" className="mt-3" onClick={() => void store.retryPlan(id)}>Try again</Button>}
    </li>
  );
  if (!proposal && phase !== "planning") return null;

  const isCloudApproval = phase === "awaitingApproval" && host === "cloud";
  const isLocalApproval = phase === "awaitingApproval" && host === "local";
  const plannedAgents = proposal?.status === "planned" ? proposal.agents : [];
  const addsIntegration = isCloudApproval && planAddsIntegration(plannedAgents);
  const writerNames = plannedAgents.filter((a) => a.writes).map((a) => a.name);
  const defaultCapVix = Math.round((accessForSelected?.defaultCapMilli ?? CAP_RANGE.default * 1000) / 1000);
  const cloudRegion = accessForSelected ? regionLabel(accessForSelected.region) : "US East";
  const capResult = isCloudApproval && accessForSelected?.modelAccess !== "own_key"
    ? planCapSummary(plannedAgents, agentSettings, accessForSelected)
    : { summary: null, problem: null };
  const agentCountLabel = phase === "active"
    ? request.lanes.length
    : isCloudApproval && addsIntegration
      ? plannedAgents.length + 1
      : plannedAgents.length;
  const hasCustomCaps = Object.values(agentSettings).some((entry) => Boolean(entry.cap?.trim()));
  const unusableRow = isLocalApproval && plannedAgents.some((agent) => !agentState(laneAgentChoice(request, agent.slug).agent, state.agents, request.mode).usable);
  const approveDisabled = host === "cloud"
    ? (state.startingCloud || !runOn.cloud.enabled || !!capResult.problem)
    : !runOn.local.enabled || unusableRow;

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
    <li className="message">
      {/* The planner's voice after the person's: a quiet line in ink with its mark (the time for screen readers). */}
      <p className="mb-1.5 flex items-center gap-1.5 text-xs text-fg-secondary"><AgentMark />Claude · plans and follows
        {proposal && <span className="sr-only"><MessageTime at={request.proposalAt} /></span>}</p>
      <div className={planArrived ? "animate-vx-enter" : undefined}>
      {!proposal ? (
        <div>
          <p role="status" className="text-fg-secondary">
            {request.cloud ? "Reading the repository in the cloud…"
              : request.herePlan ? `Claude Code on ${THIS_HOST.inSentence} is working out whether this needs one agent or several…`
              : "Working out whether this needs one agent or several…"}
          </p>
          <div className="mt-3 flex items-center gap-2">
            {!request.cloud && localProject && state.engine.state === "ready" && !engineBlocked && (
              <Button variant="quiet" onClick={() => void store.startOne(id, localProject)}>Start one agent now</Button>
            )}
            <Button variant={request.cloud ? "quiet" : "plain"} onClick={() => store.cancelRequest(id)}>Cancel</Button>
          </div>
        </div>
      ) : proposal.status === "unclear" ? (
        <>
          <Markdown className="selectable md-talk" text={proposal.question} />
          <div className="mt-3 flex flex-wrap gap-2">
            {proposal.choices.map((choice) => (
              <Button key={choice.label} variant={choice.recommended ? "primary" : "quiet"} className="h-auto! py-1"
                onClick={() => void store.clarify(id, choice.label)}>{choice.label}</Button>
            ))}
            {!proposal.choices.length && <div className="w-full">
              <Composer placeholder="Answer Claude…" disabled={false} onSend={(text) => void store.clarify(id, text)} />
            </div>}
            <Button variant="plain" onClick={() => store.cancelRequest(id)}>Cancel</Button>
          </div>
        </>
      ) : (
        <>
          {proposal.status === "one_agent" && proposal.title && <h2 className="font-medium">{proposal.title}</h2>}
          <Markdown className="selectable md-talk" text={proposal.summary || (proposal.status === "one_agent" ? "One agent can handle this request." : "")} />
          {proposal.status === "planned" && <>
            {/* One line at every width: the title and the count never break inside a word; in a narrow pane the cap
                gives way first, then the place. */}
            <PlanHeading title="Plan" count={`${started}${agentCountLabel} ${agentCountLabel === 1 ? "agent" : "agents"}`}>
              <PlanCost request={request} />
              {phase === "active" && request.cloud && (
                <>
                  <span aria-hidden className="shrink-0">·</span>
                  <span className="inline-flex shrink-0 items-center gap-1"><Cloud size={12} />{CLOUD_HOST}</span>
                  {typeof request.cloud.planCapMilli === "number" && request.cloud.planCapMilli > 0 && (
                    <span className="min-w-0 truncate">· Up to <span className="font-mono text-[11px] tabular-nums">{formatVix(request.cloud.planCapMilli)}</span></span>
                  )}
                </>
              )}
              {canGrid && (
                <ViewSwitch
                  className="ml-auto"
                  view={layout}
                  available={canGrid}
                  onChange={(next) => store.setLayout(id, next)}
                />
              )}
            </PlanHeading>
            {phase === "awaitingApproval" ? (
              // The proposal waiting for Approve is one object: its agents as rows, then where it runs and the buttons.
              <div className={`${OBJECT} mt-1 px-4 pb-3`}>
                <ol className="divide-y divide-hairline">
                  {proposal.agents.map((agent) => {
                    const setting = agentSettings[agent.slug] ?? {};
                    const backend: PlanBackend = setting.backend ?? "claude-code";
                    const availableModels = modelsForBackend(backend, accessForSelected);
                    const modelValue = setting.model ?? "";
                    const capValue = setting.cap ?? "";
                    const local = laneAgentChoice(request, agent.slug);
                    const localState = agentState(local.agent, state.agents, request.mode);
                    return (
                      <li key={agent.slug} className="flex items-start gap-2 py-3">
                        <span className="pt-0.5">{isLocalApproval ? <ProductMark kind={local.agent} />
                          : isCloudApproval ? <ProductMark kind={agentKindOf(backend) ?? ""} /> : <AgentMark />}</span>
                        <div className="selectable min-w-0 flex-1">
                          <div className="flex gap-2">
                            <strong className="font-medium">{agent.name}</strong>
                            <span className="ml-auto shrink-0 text-xs text-fg-secondary">{agent.writes ? "Writes" : "Read only"}</span>
                          </div>
                          <Markdown text={agent.brief} />
                          <p className="mt-0.5 text-xs text-fg-secondary">
                            {[agent.dependsOn.length ? "Waits for " + agent.dependsOn.join(", ") : "", ...agent.areas].filter(Boolean).join(" · ")}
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
                    );
                  })}
                  {addsIntegration && (
                    <li className="flex items-start gap-2 py-3 text-fg-secondary">
                      <span className="pt-0.5"><AgentMark /></span>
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
                <div className="-mx-4 flex flex-wrap items-center justify-end gap-2 border-t border-hairline px-4 pt-3" ref={actions}>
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
                  <Button variant="plain" disabled={state.startingCloud} onClick={() => store.cancelRequest(id)}>Cancel</Button>
                  <Button
                    variant="primary"
                    data-key="a"
                    data-command="approve-plan"
                    disabled={approveDisabled}
                    title={host === "local" && engineBlocked ? engineBlocked : undefined}
                    onClick={() => {
                      if (host === "cloud" && teamProject) {
                        void store.approveCloudPlan(id, teamProject, { agents: agentSettings });
                      } else {
                        void store.approveRequest(id, localProject ?? undefined);
                      }
                    }}
                  >
                    {state.startingCloud && host === "cloud" ? "Starting…" : <>Approve <kbd>A</kbd></>}
                  </Button>
                </div>
                {isLocalApproval && engineBlocked && <p role="status" className="mt-3 text-xs text-fg-secondary">{engineBlocked}</p>}
                {host === "cloud" && request.cloudApprovalError && (
                  <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 text-xs text-danger">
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
              <PlanRows columns={planColumns(request)} entering={lanesArrived} cards>
                {request.lanes.map((lane) => <LiveLane key={lane.id} request={request} lane={lane} columns={planColumns(request)} brief />)}
              </PlanRows>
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

/** What planning on this computer cost, after a plan's count; nothing when no run said. */
export function PlanCost({ request }: { request: Request }) {
  if (!request.planCosts?.length) return null;
  const cost = dollarWords(request.planCosts.reduce((total, each) => total + each.costUSD, 0));
  return <><span aria-hidden className="shrink-0">·</span>
    <span className="min-w-0 truncate"><span className="font-mono text-[11px] tabular-nums">{cost}</span> to plan, as Claude Code reported it</span></>;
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
    {status ? <StatusDot {...status} shape className="whitespace-nowrap @[480px]:pl-3" wordClassName={card && !loud ? "sr-only" : statusWordClassName} /> : <span />}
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

/** A lane's row: its agent's mark, its name and faces over its current step, its host, state, clock and spend. */
export function LiveLane({ request, lane, columns, brief = false }: { request: Request; lane: Lane; columns: Columns;
  /** Say what the plan gave it to do: the person may not have read the plan before it started. */
  brief?: boolean }) {
  const [, store] = useStore();
  const { facts, status, steps, step, code } = laneRow(request, lane);
  const clock = facts && laneClock(facts, !!lane.gone);
  const host = laneHost(request, lane);
  const spend = laneSpend(request, lane);
  return (
    <PlanRow
      mark={<ProductMark kind={laneAgent(lane)} size={16} />}
      name={lane.name}
      nameAfter={request.cloud && <LaneFaces lane={lane} />}
      brief={brief ? lane.brief : undefined}
      step={<span className={code ? "block truncate font-mono" : "block truncate"}>{code ? step : <InlineMarkdown compact text={step} />}</span>}
      host={{ icon: host === CLOUD_HOST ? <Cloud size={14} /> : <Laptop size={14} />, text: host }}
      status={status}
      // While agents work in a pane from 480 to 600 px, the clock and the ring say "working" and the agent's words keep
      // the room; below 480 px the clock isn't drawn, so the word comes back. A state that needs the person always keeps
      // its word.
      statusWordClassName={columns.clock && status.tone === "running" ? "@[480px]:sr-only @[600px]:not-sr-only" : ""}
      clock={clock && <span className="font-mono text-[11px] text-fg-secondary"><Elapsed facts={clock} /></span>}
      // "Local" says who pays (the person's own sign-in), not an amount: it stays quiet beside the host column instead of
      // being the brightest word in the row.
      // An amount is a number: mono 11 px in the secondary ink, as ages and models are, never the row's brightest words.
      spend={spend === "Local" ? <span className="text-fg-tertiary">{spend}</span> : <span className="font-mono text-[11px] text-fg-secondary tabular-nums">{spend}</span>}
      columns={columns}
      title={[lane.name, code ? step : plainLine(step), facts ? `${steps} ${steps === 1 ? "step" : "steps"}` : "", ...lane.areas].filter(Boolean).join(" · ")}
      pressed={lane.threadId === request.followed}
      onClick={() => store.follow(request.id, lane.threadId)}
      card
    />
  );
}
