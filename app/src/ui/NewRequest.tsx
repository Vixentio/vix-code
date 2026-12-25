import { Button, MenuItem, Select, SwitchTrack, closeMenu } from "@vixentio/ui";
import { ChevronDown, ChevronRight, CircleDot, Cloud, Columns3, CornerDownRight, Folder, FolderPlus, GitBranch, GitPullRequest, Network, Plus, SquarePen, Tag, Users, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useComfort } from "../comfortStore.ts";
import {
  applyDefaultPreset,
  applyPresetSelection,
  presetNeedsConfirmation,
  presetSummary,
  validatePreset,
  type AgentPreset,
} from "../model/presets.ts";

import {
  CLOUD_MODELS, CREDIT_NAME, modelLabel, optionProblem, regionLabel, runOnState,
  type CloudAccess, type TeamProject,
} from "../model/cloud.ts";
import { HERE, toldComputers } from "../model/computerNotes.ts";
import { agentPick, askedMode, computersOption, type AgentPick } from "../model/computers.ts";
import { projectKey } from "../computerStore.ts";
import { agentLimitLine, agentName, agentState, DEFAULT_AGENT, listedAgents, modelsForAgent, modelSupport, startModel, usableChoice, type AgentKind } from "../model/agents.ts";
import { raceCount } from "../model/race.ts";
import { clampLimit, COORDINATOR_AGENTS, LIMIT_RANGES, limitsLine, type LimitName } from "../model/coordinator.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { ACROSS_MOST, ASKED_LIMIT } from "../model/across.ts";
import { isScratch, NEW_PROJECT, NO_PROJECT, projectSections } from "../model/projectGroups.ts";
import { useGoalForRequest } from "./GoalBlock.tsx";
import { useLinkedText } from "./LinkedText.tsx";
import { AlsoChangeRows } from "./Across.tsx";
import { AgentHint } from "./AgentRecord.tsx";
import { LessonsBlock, LessonWaiting } from "./Lessons.tsx";
import { StartPointSheet } from "./StartPointSheet.tsx";
import { IssueSheet } from "./IssueSheet.tsx";
import { branchFor, closesLine, issueLine, issueRequestText, suggestedBranch, type IssueRef } from "../model/issues.ts";
import { changedFiles } from "../model/commitFix.ts";
import { bringsLine } from "../model/continueHere.ts";
import { sourceName, startSource, withTitle, type ChangeCounts, type StartPoint } from "../model/startPoint.ts";
import { cleanName, matchedTeam, TITLE_LENGTH } from "../model/request.ts";
import { attachOff, textOff, WORDS as ATTACHMENT_WORDS, type Attachment } from "../model/attachments.ts";
import { alsoChangeMode, newRequestMode } from "../model/runWithoutAsking.ts";
import { shownFolder } from "../model/terminalTabs.ts";
import { MODES, THIS_HOST, type ModeID } from "../model/words.ts";
import { remoteStore } from "../remote/live.ts";
import { CAN_REACH_MACHINES } from "../terminal/actions.ts";
import { machineStore } from "../terminal/live.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { AgentPicker, ComputerAgent, ModelPicker, useAgents } from "./AgentPicker.tsx";
import { AgentUpdatesCard } from "./AgentUpdates.tsx";
import { StartOptionsPicker } from "./LaneOptions.tsx";
import { DEFAULT_CHOICE, fitChoice, optionsParam, type LaneChoice } from "../model/laneOptions.ts";
import { CloudEnvNewRequestNotice } from "./CloudEnvironment.tsx";
import { COMPOSER_CONTROL, Composer, RunOn, type RunHost, type RunOnProps } from "./Composer.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { AGENT, composerStart, HOST } from "./selectors.ts";
import { useStore } from "./useStore.ts";
import { useTeamOf, useTeamPrompts } from "./useTeamPrompts.ts";
import { slashConfig } from "./SlashPrompts.tsx";
import { newAgentsBlocked } from "../model/engineHealth.ts";
import { usePromptHistory } from "./PromptHistory.tsx";
import { AgentList, ModeList, NoAgents } from "./FirstRequest.tsx";
import {
  AGENT_HINT, fillExample, isFirstRequest, MODE_HINT, modelHint, noAgentReady, pickerHints, rememberPickerHints,
  REQUEST_EXAMPLES, whatHappensNext, type Preferences, type RequestExample,
} from "./firstRun.ts";

const teamKeyOf = (project: TeamProject) => `${project.share}:${project.project}`;

/** The page's one reading width: the words in the middle and the box at the foot line up, centred. */
const COLUMN = "mx-auto w-full max-w-[920px]";

/** The app's preferences, as the store keeps them (main.tsx's `preferences` port is the webview's storage). */
function preferences(): Preferences | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/** How often New request reads the team's computers again while it's on screen. */
const COMPUTERS_EVERY = 30_000;
const ANOTHER_COMPUTER_WORDS = "Another computer gets your words only. Describe what’s needed instead.";

/** After an example fills the field, typing continues where its blank is. */
function placeCaret(caret: number) {
  requestAnimationFrame(() => {
    const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Request"]');
    if (!field) return;
    field.focus();
    field.setSelectionRange(caret, caret);
  });
}

export function NewRequest() {
  const [state, store] = useStore();
  const [picking, setPicking] = useState(false);
  // From an issue (gap 1.5): the issue the words came from, for the pull request's "Closes #N", and whether to assign
  // the person on GitHub when the request starts.
  const [issuePicking, setIssuePicking] = useState(false);
  const [issue, setIssue] = useState<{ project: string; ref: IssueRef; assign: boolean } | null>(null);
  // Race N agents (gap 4.7), from the + menu: 2 to 4 lanes of the same words, each slot's agent; null lets the planner decide.
  const [race, setRace] = useState<number | null>(null);
  const [raceAgents, setRaceAgents] = useState<(AgentKind | null)[]>([null, null, null, null]);
  // One change across repositories (model/across.ts): the other projects, and what is asked of each.
  const [also, setAlso] = useState<{ project: string; asked: string }[]>([]);
  // Opened from a goal's Coordinate (gap 4.2, 4.3): Claude Code plans, starts lanes on the agents allowed here and steers
  // them, within limits. Any other request is split by its planner, with nothing to choose here.
  const [coordinate, setCoordinate] = useState(!!state.requestPrefill?.goal?.coordinate);
  const [coordinatorAgents, setCoordinatorAgents] = useState<AgentKind[]>([DEFAULT_AGENT]);
  const [limitDrafts, setLimitDrafts] = useState<Record<LimitName, string>>({ lanes: "4", messages: "20", minutes: "60" });
  const [coordinatorModel, setCoordinatorModel] = useState("");
  const [source, setSource] = useState<{ project: string; point?: StartPoint; title?: string; into?: string; brings?: ChangeCounts } | undefined>(() => startSource(state.requestPrefill));
  // Opened after a commit failed: the copy starts with the person's changes to these files (model/commitFix.ts).
  const [changes] = useState(state.requestPrefill?.changes ? { project: state.requestPrefill.project, paths: state.requestPrefill.changes } : null);
  useSyncExternalStore(machineStore.subscribe, machineStore.version);
  const overSsh = CAN_REACH_MACHINES ? machineStore.list().map(({ id, address }) => ({ id, host: address.host })) : [];
  const [hostChoice, setHostChoice] = useState<RunHost | null>(null);
  const [computerKey, setComputerKey] = useState<string | null>(null);
  const [computerAgent, setComputerAgent] = useState<AgentPick | null>(null);
  // A bot's suggestion fills the project and the words; the person reads, edits and sends them like any request. Else it
  // opens in the project whose folder was clicked last, on whichever page that was.
  const [projectID, setProjectID] = useState<string | null>(composerStart(state));
  // A click on a project's folder in the sidebar and the Project menu below both pick it here (and on this computer).
  const picked = state.composerProject;
  const [pickedSeq, setPickedSeq] = useState(picked?.seq ?? 0);
  const [teamKey, setTeamKey] = useState<string | null>(null);
  // The request's own pick; until there is one its mode follows the Never ask switch and the project's and agent's settings.
  const [modePick, setModePick] = useState<ModeID | null>(null);
  /** The request's own pick; until there is one it starts with the agent chosen in Settings › Agents. */
  const [botAgent] = useState(state.requestPrefill?.agent ?? null);
  const [agentChoice, setAgentChoice] = useState<AgentKind | null>(botAgent?.kind ?? null);
  const [modelPick, setLocalModel] = useState<string | null>(botAgent ? botAgent.model ?? "" : null);
  // Effort, thinking and fast mode for the first turn (`laneOptionsV1`); only what the chosen agent takes is sent.
  const [optionsPick, setLocalOptions] = useState<LaneChoice | null>(botAgent ? DEFAULT_CHOICE : null);
  // Named agent presets (comfortStore, made in Settings › Agents): active preset id, and any pending Bypass confirmation
  // on a project default.
  const comfort = useComfort();
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [pendingPresetBypass, setPendingPresetBypass] = useState<AgentPreset | null>(null);
  const appliedDefaultFor = useRef<string | null>(null);
  const [cloudModel, setCloudModel] = useState("");
  const [cloudCap, setCloudCap] = useState("");
  const [cloudPlan, setCloudPlan] = useState(false);
  const [draft, setDraft] = useState(state.requestPrefill?.text ?? state.newRequestDraft);
  const fromLink = useLinkedText(draft, setDraft);
  // Leaving New request without starting forgets the suggestion this page opened with (never a newer one).
  const [opened] = useState(state.requestPrefill?.suggestion ?? null);
  // Opened from To do: the store drops the draft once the request starts; left without starting, it keeps the words as
  // they were changed here.
  const [todo] = useState(state.requestPrefill?.todo ?? null);
  const latest = useRef(draft);
  latest.current = draft;
  useEffect(() => () => { if (todo) store.todo.edit(todo, latest.current); }, [store, todo]);
  // A moment later, so React's development remount doesn't count as leaving.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      queueMicrotask(() => { if (!here.current && opened && store.get().requestPrefill?.suggestion === opened) store.clearPrefill(); });
    };
  }, [store, opened]);
  // The name the person gives it: its title, its branch's words and the pull request's first title.
  const [nameDraft, setNameDraft] = useState("");
  const name = cleanName(nameDraft);
  const [naming, setNaming] = useState(false);
  // Another tab of the strip beside this page: the words wait here, and a terminal's output can be added to them meanwhile.
  // Left any other way, the page starts empty again as before.
  const words = useRef(draft);
  words.current = draft;
  useEffect(() => () => store.keepNewRequest(store.links.keeps() || ["terminal", "browser"].includes(store.get().view.kind) ? words.current : ""), [store]);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [showHints, setShowHints] = useState(() => pickerHints(preferences()));
  const [accessState, setAccessState] = useState<{ key: string; loading: boolean; access: CloudAccess | null }>({
    key: "", loading: false, access: null,
  });

  if (picked && picked.seq !== pickedSeq) {
    setPickedSeq(picked.seq);
    if (picked.id !== projectID) {
      setProjectID(picked.id);
      setRefusal(null);
      setDraft(text => withTitle(text, "", source?.title));
      setSource(undefined);
    }
    setHostChoice("local");
  }
  const localProject = state.projects.find((p) => p.id === projectID) ?? state.projects[0] ?? null;
  // A new terminal opens in the project chosen here (model/terminalTabs.ts).
  const composing = localProject?.id ?? null;
  useEffect(() => { store.composing(composing); }, [store, composing]);
  // The person's groups as headings over their projects, in the tree's order (model/projectGroups.ts).
  const projectOptions = useMemo(() => projectSections(state.projects, state.projectGroups).flatMap(({ group, projects }) => projects.map((p) => ({
    value: p.id, text: p.name, group: group?.name,
    label: <span title={p.root}>{p.name} <span className="font-mono text-xs text-fg-tertiary">{shownFolder(p.root)}</span></span>,
  }))), [state.projects, state.projectGroups]);
  const signedIn = !!state.account?.signedIn && !state.localOnly;
  const teamProject = state.teamProjects.find((p) => teamKeyOf(p) === teamKey)
    ?? (localProject ? matchedTeam(localProject.id, state.teamProjects) : undefined)
    ?? (localProject ? state.teamProjects.find((p) => p.name.toLowerCase() === localProject.name.toLowerCase()) : undefined)
    ?? state.teamProjects[0]
    ?? null;
  const selectedTeamKey = teamProject ? teamKeyOf(teamProject) : "";
  const localTeamShare = useTeamOf(localProject?.id);

  useEffect(() => {
    if (!signedIn || !teamProject) {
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
  }, [signedIn, selectedTeamKey, state.teamProjects, store]);

  // The team project's other computers, read again while New request is on screen: who is online changes under it.
  const canAsk = signedIn && !!teamProject && (teamProject.role === "editor" || teamProject.role === "owner");
  useEffect(() => {
    if (!canAsk || !teamProject) return;
    void store.computers.load(teamProject);
    const timer = window.setInterval(() => { if (!document.hidden) void store.computers.load(teamProject, true); }, COMPUTERS_EVERY);
    return () => window.clearInterval(timer);
  }, [canAsk, selectedTeamKey, store]);
  const shared = teamProject ? state.computers.hosts[projectKey(teamProject)] : undefined;
  const computer = shared?.list?.find((each) => each.key === computerKey) ?? null;

  const accessForSelected = accessState.key === selectedTeamKey ? accessState.access : null;
  const checkingAccess = !!selectedTeamKey && (accessState.key !== selectedTeamKey || accessState.loading);
  // While the engine's child reaper isn't running it starts nothing new: say so before Send, not after.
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
    computers: computersOption({
      signedIn: !!state.account?.signedIn, localOnly: state.localOnly, teamError: state.teamError, project: teamProject,
      list: shared?.list ?? null, failure: shared?.failure ?? null,
    }),
  });

  const host: RunHost = hostChoice && hostChoice !== "local" && signedIn && teamProject
    ? hostChoice
    : hostChoice === "local" && localProject
      ? "local"
      : localProject
        ? "local"
        : signedIn && teamProject
          ? "cloud"
          : "local";
  // The `/` offers the team's prompts: the team project's in the cloud, the team that keeps this folder on this computer.
  const teamPrompts = useTeamPrompts(host !== "local" ? teamProject?.share ?? null : signedIn ? localTeamShare : null);

  const promptHistory = usePromptHistory(host === "local" ? localProject?.id : teamProject?.project);
  const agents = useAgents(host === "local" && !!localProject);
  const presets = comfort.settings.presets;
  const projectDefaultPresetId = localProject ? comfort.settings.projectPresets[localProject.id] ?? null : null;
  const activePreset = activePresetId ? presets.find((p) => p.id === activePresetId) ?? null : null;
  const own = host === "local" && changes && changes.project === localProject?.id ? changes.paths : null;
  // A cloud result's change starts one agent in one copy, for this person only (model/continueHere.ts).
  const taking = host === "local" && source?.point?.kind === "change" && source.project === localProject?.id;
  /** Its copy starts with files already changed: one agent, for this person only. */
  const begun = !!own || taking;
  const scratch = host === "local" && !!localProject && isScratch(localProject);
  // A goal's tasks go to a coordinator only on an engine that has one (`coordinateV1`), on this computer.
  const coordinating = !begun && host === "local" && coordinate && laneFeature(state.engine, "coordinate");
  const activePresetValidation = host === "local" && !coordinating && activePreset ? validatePreset(activePreset, agents) : null;
  const presetProblem = activePresetValidation && !activePresetValidation.ok ? activePresetValidation.message : null;
  // A choice that stops being usable (uninstalled since) falls back in Vixentio's order, never silently to a worse one.
  const agent = usableChoice(agentChoice ?? comfort.settings.defaultAgent, agents);
  const modelOptions = modelsForAgent(agent, agents);
  // Until something is picked for this request, the agent's own default (setup, Settings › Agents).
  const agentDefault = comfort.settings.agentDefaults[agent];
  const localModel = modelPick ?? agentDefault?.model ?? "";
  const localOptions = optionsPick ?? (modelPick === null && agentDefault?.effort ? { ...DEFAULT_CHOICE, effort: agentDefault.effort } : DEFAULT_CHOICE);
  const model = startModel(agent, localModel, agents) ?? "";
  const hasAnyTarget = host !== "local" ? !!teamProject : !!localProject;
  const headingProject = host !== "local" ? teamProject?.name : localProject?.name;
  const cloudProblem = host === "cloud" ? optionProblem({ cap: cloudCap, model: cloudModel }) : null;
  const cloudModels = accessForSelected?.models.length ? accessForSelected.models : [...CLOUD_MODELS];
  const cloudRegion = accessForSelected ? regionLabel(accessForSelected.region) : "US East";
  // A folder that is one team project's (Rust matched its repository fingerprint) starts the team's request.
  const localTeam = host === "local" && localProject && signedIn ? matchedTeam(localProject.id, state.teamProjects) : undefined;
  const sharing = !begun && !!localTeam && !!localProject && state.shareRequests[localProject.id] !== false;
  const baseProjectMode = newRequestMode({ pick: null, project: localProject?.id ?? null, agent, settings: state.runWithoutAsking, team: sharing });
  const mode = newRequestMode({ pick: modePick, project: localProject?.id ?? null, agent, settings: state.runWithoutAsking, team: sharing });
  // Sandboxed agents work without asking, so none can start in Always Ask: the choice stays and the line under it says why.
  const agentUsable = agentState(agent, agents, mode).usable;

  // Apply the project's default preset when switching projects (or once agents load). Never silently selects Bypass or
  // loosens a stricter permission mode.
  useEffect(() => {
    if (host !== "local" || !localProject || !agents) return;
    const key = `${localProject.id}:${projectDefaultPresetId ?? ""}`;
    if (appliedDefaultFor.current === key) return;
    // Opened from a bot: its own agent and model, not the project's preset (until the person picks another project).
    const fromBot = appliedDefaultFor.current === null && !!botAgent;
    appliedDefaultFor.current = key;
    if (fromBot) return;
    if (!projectDefaultPresetId) {
      setActivePresetId(null);
      setPendingPresetBypass(null);
      return;
    }
    const found = presets.find((p) => p.id === projectDefaultPresetId);
    if (!found) {
      setActivePresetId(null);
      setPendingPresetBypass(null);
      return;
    }
    setActivePresetId(found.id);
    const applied = applyDefaultPreset(found, agents, baseProjectMode);
    if (!applied.ok) {
      setPendingPresetBypass(null);
      return;
    }
    setAgentChoice(applied.agent);
    setLocalModel(applied.model);
    setLocalOptions((prev) => ({ ...(prev ?? DEFAULT_CHOICE), effort: applied.effort }));
    setModePick(applied.mode);
    setPendingPresetBypass(applied.pendingBypass ? found : null);
  }, [host, localProject?.id, projectDefaultPresetId, agents, presets, baseProjectMode]);

  async function choosePreset(preset: AgentPreset) {
    setRefusal(null);
    setPendingPresetBypass(null);
    setActivePresetId(preset.id);
    const check = validatePreset(preset, agents);
    if (!check.ok) return;
    let confirmed = !presetNeedsConfirmation(preset);
    if (presetNeedsConfirmation(preset) && localProject) {
      confirmed = await store.confirmMode(localProject, "bypassPermissions", preset.agent, sharing);
      if (!confirmed) {
        setActivePresetId(null);
        setRefusal("Never ask wasn’t confirmed, so the preset wasn’t applied.");
        return;
      }
    }
    const applied = applyPresetSelection(preset, agents, confirmed);
    if (!applied.ok) {
      setRefusal(applied.message);
      return;
    }
    setAgentChoice(applied.agent);
    setLocalModel(applied.model);
    setLocalOptions((prev) => ({ ...(prev ?? DEFAULT_CHOICE), effort: applied.effort }));
    setModePick(applied.mode);
  }
  // Another computer runs a request in the modes its person takes from others; what was picked holds while it's one.
  const asked = computer ? askedMode(computer, modePick) : null;
  const askedAgent = computer ? agentPick(computer, computerAgent) : null;
  const computerProblem = host !== "computer" ? null : !computer ? "That computer isn’t shared with this project any more. Choose another."
    : computer.can ? null : `${computer.label}: ${[computer.status.word, computer.detail].filter(Boolean).join(". ")}.`;
  const selected = localProject && source?.project === localProject.id ? source : undefined;
  const fromIssue = localProject && issue?.project === localProject.id ? issue : null;
  const forGoal = useGoalForRequest(host === "local" ? null : teamProject?.teamTitle ?? "", {
    words: draft, project: localProject, agent, agents, point: selected?.point,
    startFrom: (point) => localProject && setSource({ project: localProject.id, point }),
  });
  // The lessons kept for this folder go with its request too (model/lessons.ts), after the goal's block.
  const lessons = host === "local" && localProject ? store.lessons.block(localProject.id) : "";
  const from = { ...(fromIssue ? { issue: fromIssue.ref, assign: fromIssue.assign } : {}), goal: forGoal.start };
  const canChoose = state.engine.features?.baseRef === "available";
  const chosen = { agent, model: model || null, options: optionsParam(fitChoice(localOptions, modelSupport(agent, agents, model || null))) };
  const startLocal = (project: NonNullable<typeof localProject>, text: string, attachments?: Attachment[]) =>
    store.startRequest(project, text, mode, true, chosen, attachments, selected?.point, from, name);
  // Each race slot's agent: the person's pick for it while usable, else the request's agent.
  const usableAgents = listedAgents(agents).filter((kind) => agentState(kind, agents, mode).usable);
  // A coordinator works for the team only when the engine takes one for it (`teamContextV1`).
  const coordinatesForTeam = sharing && laneFeature(state.engine, "teamContext");
  // What a coordinator is told about the person's computers: this one, where its lanes run, and their others by name.
  const { notes: computerNotes, own: ownComputers } = state.computerNotes;
  // Never with a team's request, which its people read.
  const told = coordinatesForTeam ? [] : toldComputers(computerNotes, ownComputers);
  const namesNeeded = coordinating && signedIn && !ownComputers && Object.keys(computerNotes).some((key) => key !== HERE);
  useEffect(() => { if (namesNeeded) void store.computerNotes.load(); }, [namesNeeded, state.host.device, store]);
  // The agents a coordinator may start lanes on: those of the engine's four that are ready here, Claude Code first.
  const coordinatorOffers = usableAgents.filter((kind) => (COORDINATOR_AGENTS as readonly string[]).includes(kind));
  const allowed = coordinatorAgents.filter((kind) => coordinatorOffers.includes(kind));
  const coordinatorChoice = {
    agents: allowed.length ? allowed : [DEFAULT_AGENT],
    limits: { lanes: clampLimit("lanes", limitDrafts.lanes), messages: clampLimit("messages", limitDrafts.messages), minutes: clampLimit("minutes", limitDrafts.minutes) },
    model: startModel(DEFAULT_AGENT, coordinatorModel) ?? null,
  };
  // Both run on Claude Code: without it ready here there is nothing to coordinate or plan several projects with.
  const coordinatorReady = agentState(DEFAULT_AGENT, agents).usable;
  const racing = !begun && host === "local" && race !== null && !coordinating;
  const raceChoices = racing ? raceAgents.slice(0, race).map((kind) => {
    const slot = kind && agentState(kind, agents, mode).usable ? kind : agent;
    const slotModel = slot === agent ? model || null : null;
    return { agent: slot, model: slotModel, options: optionsParam(fitChoice(localOptions, modelSupport(slot, agents, slotModel))) };
  }) : [];
  // The scratch repository has nowhere to publish, and a race or a coordinator has one project.
  const canAlso = !begun && host === "local" && !scratch && !!localProject;
  const alsoParts = !canAlso || racing || coordinating ? [] : also.flatMap((each) => {
    const project = state.projects.find((one) => one.id === each.project);
    if (!project || project.id === localProject.id) return [];
    // Each project's own team, sharing and default mode, as if it had been chosen above.
    const team = signedIn ? matchedTeam(project.id, state.teamProjects) : undefined;
    const shares = !!team && state.shareRequests[project.id] !== false;
    return [{ project, asked: each.asked, team, sharing: shares,
      mode: alsoChangeMode({ pick: modePick, project: project.id, agent, settings: state.runWithoutAsking, team: shares }) }];
  });
  // Several projects get one plan (`planAcrossV1`, model/acrossPlan.ts), which the person approves, when Claude Code can
  // make it from the words alone. Otherwise, and in Never ask, where nothing waits for them, each project plans its own.
  const planning = alsoParts.length > 0 && agent === DEFAULT_AGENT && coordinatorReady && mode !== "bypassPermissions" && !selected?.point && !forGoal.start
    && laneFeature(state.engine, "planAcross");
  const alsoOptions = projectOptions.filter(({ value }) => value !== localProject?.id && !alsoParts.some((each) => each.project.id === value)
    && !state.projects.some((project) => project.id === value && isScratch(project)));
  const alsoBlocked = alsoParts.find((each) => !agentState(agent, agents, each.mode).usable);
  // Nothing asked in this window yet: the page explains the modes and the agents it found.
  const noAgent = host === "local" && !!agents && noAgentReady(agents);
  const first = host === "local" && isFirstRequest(state.order) && !engineBlocked && !noAgent;

  // Without Vixentio's planner, Claude Code here says how to split a request that is its own (`planHereV1`).
  const plansHere = host === "local" && agent === DEFAULT_AGENT && agentState(DEFAULT_AGENT, agents).usable && state.engine.features?.planHere === "available";

  // What the work area says above the box: what Send does here (or the chosen mode's rule), and an agent's own limit.
  const limit = host === "local" ? agentLimitLine(agent, agents, mode) : null;
  const about = own ? "The agent works in its own copy, which starts with your changes. Your folder stays as it is." : host === "cloud"
    ? (!runOn.cloud.enabled && runOn.cloud.reason
      ? runOn.cloud.reason
      : cloudPlan
        ? `Reads the repository in Vixentio’s cloud (${cloudRegion}) and proposes a plan before starting. Costs what it uses, up to the run’s cap.`
        : `Runs in Vixentio’s cloud (${cloudRegion}). Costs what it uses, up to the run’s cap.`)
    : host === "computer"
      ? (!computer ? "" : `Runs on ${computer.own ? computer.label.replace(/^Your /, "your ") : `${computer.label} once ${computer.person || "its person"} accepts`}, with the ${askedAgent ? "" : "agent and "}sign-in set up there. You follow it and guide it from here.`)
    : planning && localProject
      ? "On Send, Claude Code reads these projects, changes nothing, and proposes one plan with a part for each project that needs one. You read, edit and approve it before any agent starts."
    : coordinating && localProject
      ? `On Send, Claude Code coordinates: it plans the work, starts lanes in their own copies of ${localProject.name} on the agents you allow, follows them and steers them. You can stop it, or any lane, at any time.${mode === "bypassPermissions" ? " Every lane it starts runs in Never ask." : ""}`
      : first && localProject ? whatHappensNext({ planned: (signedIn || plansHere) && !begun, project: localProject.name, mode }) : MODES.find((m) => m.id === mode)?.detail ?? "";
  // What leaves this computer on Send, said once under the box, beside where it runs.
  const disclosure = host === "computer" ? `${teamProject?.teamTitle ?? "The team"} sees this request, its steps and status.`
    : planning ? "The plan is made on this computer with your Claude Code; Vixentio gets none of it. Its parts run on this computer too, and each is shared with its own project’s team as usual. The cloud and other computers take one project."
    : coordinating
    ? `${limitsLine(coordinatorChoice.limits)} ${coordinatesForTeam
      ? `${localTeam?.teamTitle} sees its lanes, their steps, status and cost. Code stays here, unless the project shares changes with reviewers. No planner is asked.`
      : "This request stays on this computer: only you see it, and no planner is asked."}`
    : own ? `This request stays on ${THIS_HOST.inSentence}: only you see it, and no planner is asked.`
    : taking ? "Continuing a cloud result stays on this computer: only you see it, and no planner is asked."
    : racing ? "Each agent does the whole request in its own copy, then you compare them and keep one. A race stays on this computer: only you see it, and no planner is asked." : host === "local" ? [
    signedIn
      ? `Vixentio works out whether this needs one agent or several, from your words${localTeamShare && state.teamMemory.available !== false ? ", the project’s name and the team’s saved memory" : " and the project’s name"}, never your code.${plansHere ? ` If it can’t answer, Claude Code on ${THIS_HOST.inSentence} does.` : ""}`
      : plansHere ? `Claude Code on ${THIS_HOST.inSentence} works out whether this needs one agent or several, on your own account. It may read the project and changes nothing. Vixentio gets none of it.`
      : `Nothing goes to Vixentio.`,
    localTeam ? (sharing
      ? `${localTeam.teamTitle} sees its steps, status and cost. Code stays here, unless the project shares changes with reviewers.`
      : "Only you see this request.") : null,
  ].filter(Boolean).join(" ") : "";

  const place: RunOnProps = {
    host,
    onChoose: (next, key) => {
      if (own && next !== "local") { setRefusal(`Your changes are on ${THIS_HOST.inSentence}, so this request runs here.`); return; }
      setHostChoice(next); setComputerKey(key ?? null); setRefusal(null);
    },
    state: runOn,
    cloudRegion,
    computers: { list: shared?.list ?? [], project: teamProject?.name ?? "", chosen: computerKey },
    machines: { list: overSsh, open: (machine) => { remoteStore.setDraft(machine, { text: draft }); store.show({ kind: "machine", id: machine }); } },
  };

  if (!hasAnyTarget) {
    return (
      // No project yet: the empty state in the middle of the work area, what a project folder is and the one action.
      <section aria-label="New request" className="flex h-full min-h-0 items-center justify-center overflow-auto px-8 py-10">
        <EmptyState as="h1" icon={Folder} title="Start with a project"
          action={<span className="flex items-center gap-2">
            <Button variant="primary" className="h-8!" onClick={() => store.newProject.open()}><FolderPlus aria-hidden size={14} />New project…</Button>
            <Button className="h-8!" title="Works in an empty repository Vix Code keeps for you" onClick={() => void store.pickScratch()}>Start without a project</Button>
          </span>}>
          Make a new one, clone a repository, or open a folder on {THIS_HOST.inSentence}. Agents work in their own copy
          of it; the folder itself is never written to.
        </EmptyState>
      </section>
    );
  }

  return (
    // What you can do here in the middle of the work area, the box at its foot. Both keep one reading
    // width, centred, so the box sits where a request's own composer does.
    <section aria-label="New request" className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-auto px-4 sm:px-8">
        <div className={`${COLUMN} flex min-h-full flex-col justify-center py-10`}>
          {host === "local" && noAgent && agents ? (
            <NoAgents agents={agents} checkAgain={() => store.refreshAgents(true)} />
          ) : (
            <>
              <EmptyState as="h1" icon={SquarePen} title={<span className="wrap-anywhere">{scratch ? "Start a request with no project" : `Start a request in ${headingProject}`}</span>}>
                {limit && <>{limit}{" "}</>}
                {scratch && "It works in an empty repository Vix Code keeps for you, and what it makes stays in the request’s own copy. "}
                <span className={host === "local" && mode === "bypassPermissions" && !first ? "text-warning" : ""}>{about}</span>
              </EmptyState>
              {host === "cloud" && teamProject && <CloudEnvNewRequestNotice project={teamProject} />}
              {first && !draft.trim() && (
                <Examples choose={(chosen) => {
                  const filled = fillExample(chosen, draft);
                  setDraft(filled.text);
                  setRefusal(null);
                  placeCaret(filled.caret);
                }} />
              )}
              {first && (
                // What the box's choices mean, folded so the page stays calm; open, it reads as it did.
                <details className="group mt-8">
                  <summary className="mx-auto flex w-fit items-center gap-1 rounded-control px-1.5 py-0.5 text-xs text-fg-secondary hover:text-fg">
                    <ChevronRight aria-hidden size={12} className="group-open:rotate-90" />Modes and agents
                  </summary>
                  {showHints && (
                    <dl aria-label="The request's choices" className="mt-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 px-3 text-xs">
                      <dt className="text-fg">Agent</dt><dd className="text-fg-secondary">{AGENT_HINT}</dd>
                      <dt className="text-fg">Model</dt><dd className="text-fg-secondary">{modelHint(agent)}</dd>
                      <dt className="text-fg">Mode</dt><dd className="text-fg-secondary">{MODE_HINT}</dd>
                    </dl>
                  )}
                  <div className="mt-5 grid grid-cols-2 gap-4 max-[860px]:grid-cols-1">
                    <ModeList mode={mode} />
                    <AgentList agents={agents} />
                  </div>
                </details>
              )}
            </>
          )}
        </div>
      </div>
      {issuePicking && localProject && host === "local" && (
        <IssueSheet key={localProject.id} project={localProject} signedIn={signedIn} close={() => setIssuePicking(false)}
          choose={({ ref, body, assign }) => {
            setDraft(issueRequestText(ref, body));
            setIssue({ project: localProject.id, ref, assign });
            setRefusal(null);
            setIssuePicking(false);
            placeCaret(0);
          }} />
      )}
      {picking && localProject && canChoose && host === "local" && (
        <StartPointSheet key={localProject.id} project={localProject} selected={selected?.point} close={() => setPicking(false)}
          choose={(point, title) => {
            setDraft(text => withTitle(text, title ?? "", selected?.title));
            setSource({ project: localProject.id, point, title });
            setPicking(false);
          }} />
      )}
      <div className="shrink-0 px-4 pb-5 sm:px-8">
        <div className={COLUMN}>
          {fromLink}
          <LessonWaiting />
          {host === "local" && <AgentUpdatesCard />}
          {own ? <section aria-label="Your changes" className="mb-2 px-3 text-xs text-fg-secondary">
            <p>Starts with your changes to {changedFiles(own.length)}:</p>
            <ul className="selectable mt-1 font-mono">
              {own.slice(0, 5).map((path) => <li key={path} className="truncate" title={path}>{path}</li>)}
              {own.length > 5 && <li className="font-sans text-fg-tertiary">and {own.length - 5} more</li>}
            </ul>
          </section> : changes && <p role="status" className="mb-2 px-3 text-xs text-warning">Your changes are in another project’s folder, so this request starts without them.</p>}
          {!own && forGoal.block}
          {lessons && localProject && <LessonsBlock project={localProject.id} />}
          <Composer
            placeholder="Describe the change…"
            requestBox
            prompts={slashConfig(
              teamPrompts,
              host === "local" && localProject ? { kind: "project", project: localProject.id } : null,
              host === "local" ? (coordinating ? DEFAULT_AGENT : agent) : null,
            )}
            history={promptHistory}
            maxLength={(host !== "local" ? 4000 : 20000 - (name ? name.length + 2 : 0) - (planning ? alsoParts.length * (ASKED_LIMIT + 130) : 0)) - forGoal.taken - (lessons ? lessons.length + 2 : 0)}
            attach={{ off: own ? "This request starts with your changed files. Describe what else is needed."
              : coordinating ? "A coordinator starts from your words only. Describe what’s needed instead."
              : taking ? "A request that continues a cloud result takes words only. Describe what’s needed instead."
              : host === "computer" ? ANOTHER_COMPUTER_WORDS : attachOff({ cloud: host === "cloud", engine: state.engine.features?.attachments }), text: textOff(state.engine.features?.attachmentSecrets) }}
            draft={{ text: draft, edit: (next) => { setDraft(next); if (refusal) setRefusal(null); } }}
            runOn={null}
            mode={host === "local" ? mode : host === "computer" ? asked ?? undefined : undefined}
            chooseMode={host === "local" || asked ? (next) => { setModePick(next); setActivePresetId(null); setPendingPresetBypass(null); } : undefined}
            modes={host === "computer" ? computer?.modes : undefined}
            agentControls={host === "local" ? (coordinating ? (
              // The coordinator is Claude Code: its own model is the one choice here (Auto lets the engine choose).
              <ModelPicker options={modelsForAgent(DEFAULT_AGENT)} value={startModel(DEFAULT_AGENT, coordinatorModel) ?? ""} agent={DEFAULT_AGENT} choose={setCoordinatorModel} />
            ) : (
              <>
                {/* Upwards: the composer sits at the window's bottom, where a list opening below was cut off. */}
                <AgentPicker place="above-left" value={agent} agents={agents} mode={mode} choose={(kind) => { setAgentChoice(kind); setLocalModel(null); setLocalOptions(null); setActivePresetId(null); setPendingPresetBypass(null); }}
                  presets={presets.length > 0 && presets.map((preset) => (
                    <MenuItem key={preset.id} role="menuitemradio" aria-checked={activePreset?.id === preset.id} onClick={(event) => { closeMenu(event.currentTarget); void choosePreset(preset); }}>
                      <span className="flex scale-90"><ProductMark kind={preset.agent} /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{preset.name}</span>
                        <span className="block truncate text-xs text-fg-tertiary">{presetSummary(preset, agents)}</span>
                      </span>
                      {projectDefaultPresetId === preset.id && <span className="shrink-0 text-xs text-fg-tertiary">Default</span>}
                    </MenuItem>
                  ))} />
                <ModelPicker options={modelOptions} value={model} agent={agent} choose={(next) => { setLocalModel(next); setActivePresetId(null); setPendingPresetBypass(null); }} />
                <StartOptionsPicker kind={agent} choice={{ ...localOptions, model: model || null }} agents={agents} change={(next) => { setLocalOptions(next); setActivePresetId(null); }} />
              </>
            )) : host === "computer" ? computer && askedAgent && <ComputerAgent computer={computer} pick={askedAgent} choose={setComputerAgent} /> : host === "cloud" ? (
              <>
                <span className="flex h-8 items-center gap-1.5 px-2 text-fg-secondary" title={`${AGENT} · Cloud (${cloudRegion})`}>
                  <ProductMark kind="claudeCode" size={14} />{AGENT}
                </span>
                <Select label="Cloud model" title="Model for this cloud run" value={cloudModel} width="w-44"
                  onChange={(id) => { setCloudModel(id); setRefusal(null); }} triggerClassName={`${COMPOSER_CONTROL} text-fg-secondary`}
                  trigger={<><span className="max-w-32 truncate">{cloudModel ? modelLabel(cloudModel) : "Auto model"}</span><ChevronDown size={12} aria-hidden className="text-fg-tertiary" /></>}
                  options={[{ value: "", label: "Auto" }, ...cloudModels.map((id) => ({ value: id, label: modelLabel(id) }))]} />
                <label className="flex h-7 items-center gap-1 rounded-control border border-hairline bg-surface-content px-2 focus-within:border-control"
                  title="Optional run cap from 200 to 5,000 Vix. Leave blank for the server default.">
                  <span className="text-fg-tertiary">Cap</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="Run cap in Vix"
                    placeholder="200"
                    maxLength={4}
                    value={cloudCap}
                    onChange={(e) => { setCloudCap(e.target.value.replace(/[^\d]/g, "")); setRefusal(null); }}
                    className="w-11 bg-transparent font-mono text-xs text-fg outline-none placeholder:text-fg-tertiary"
                  />
                  <span className="text-fg-tertiary">{CREDIT_NAME}</span>
                </label>
              </>
            ) : undefined}
            // The top row is what the words are about: the project, where its copy starts, the computer, and who sees it.
            head={
              <>
                {host === "local" && localProject ? (
                  <>
                    <Select label="Project" title={localProject.root} value={localProject.id} width="w-72"
                      onChange={(id) => { if (id === NEW_PROJECT) store.newProject.open(); else if (id === NO_PROJECT) void store.pickScratch(); else if (id !== localProject.id) store.pickProject(id); }}
                      triggerClassName={`${COMPOSER_CONTROL} font-medium text-fg`}
                      trigger={<><Folder size={13} aria-hidden className="text-fg-secondary" /><span className="max-w-40 truncate">{localProject.name}</span><ChevronDown size={12} aria-hidden className="text-fg-tertiary" /></>}
                      options={[...projectOptions,
                        ...(state.projects.some(isScratch) ? [] : [{ value: NO_PROJECT, text: "No project scratch", label: <span title="Works in an empty repository Vix Code keeps for you">No project (scratch)</span> }]),
                        { value: NEW_PROJECT, label: "New project…" }]} />
                    {canAlso && !coordinating && !racing && alsoOptions.length > 0 && alsoParts.length < ACROSS_MOST - 1 && (
                      <Select label="Add another project to this request" title="Add another project to this request (up to four in all)"
                        value="" width="w-72" options={alsoOptions}
                        onChange={(id) => { setAlso([...alsoParts.map((each) => ({ project: each.project.id, asked: each.asked })), { project: id, asked: "" }]); setRefusal(null); }}
                        triggerClassName="-ml-1 grid size-7 shrink-0 place-items-center rounded-full text-fg-tertiary transition-colors duration-150 hover:bg-hover hover:text-fg"
                        trigger={<FolderPlus size={14} aria-hidden />} />
                    )}
                    {/* A coordinator's lanes start from the project as it is: there is no branch to choose for them. */}
                    {!coordinating && !own && <button type="button" aria-haspopup="dialog" aria-label={`Start from ${sourceName(selected?.point)}`}
                      title={canChoose ? "Choose a branch or GitHub pull request" : "Update the engine to choose a branch or pull request."}
                      className={`${COMPOSER_CONTROL} min-w-0 text-fg-secondary hover:text-fg disabled:text-fg-tertiary`}
                      disabled={!canChoose} onClick={() => setPicking(true)}>
                      <GitBranch size={13} aria-hidden className="shrink-0" />
                      <span className={`max-w-48 truncate ${selected?.point?.kind === "branch" ? "font-mono text-xs" : ""}`}>{sourceName(selected?.point)}</span>
                      {canChoose && <ChevronDown size={12} aria-hidden className="shrink-0 text-fg-tertiary" />}
                    </button>}
                  </>
                ) : teamProject && (
                  <Select label="Team project" title={`${teamProject.name} · ${teamProject.teamTitle}`} value={selectedTeamKey} width="w-64"
                    onChange={(key) => { setTeamKey(key); setRefusal(null); }}
                    triggerClassName={`${COMPOSER_CONTROL} min-w-0 font-medium text-fg`}
                    trigger={<>{host === "cloud" ? <Cloud size={13} aria-hidden className="shrink-0 text-fg-secondary" /> : <Users size={13} aria-hidden className="shrink-0 text-fg-secondary" />}<span className="max-w-40 truncate">{teamProject.name}</span>
                      <span className="shrink-0 font-normal text-fg-tertiary">· {teamProject.teamTitle}</span><ChevronDown size={12} aria-hidden className="shrink-0 text-fg-tertiary" /></>}
                    options={state.teamProjects.map((p) => ({ value: teamKeyOf(p), label: `${p.name} (${p.teamTitle})`, text: p.name }))} />
                )}
                <RunOn runOn={place} inBox />
                {localProject && localTeam && !begun && (!coordinating || laneFeature(state.engine, "teamContext")) && (
                  <button type="button" role="switch" aria-checked={sharing} aria-label="Share this request with the team"
                    title={`${localTeam.teamTitle} · ${localTeam.name}: ${sharing ? "the team sees its steps, status and cost" : "only you see this request"}`}
                    onClick={() => store.setShareRequests(localProject.id, !sharing)}
                    className={`${COMPOSER_CONTROL} ml-auto min-w-0 text-fg-secondary hover:text-fg`}>
                    <Users size={13} aria-hidden className="shrink-0" />
                    <span className="max-w-40 truncate">Share with {localTeam.teamTitle}</span>
                    <SwitchTrack on={sharing} />
                  </button>
                )}
              </>
            }
            // Behind +: what a request can start with, and what few of them need.
            more={host === "local" && !begun ? (
              <>
                <MenuItem title="A GitHub issue, or a Linear issue when a Linear account is connected" onClick={() => setIssuePicking(true)}>
                  <CircleDot size={14} aria-hidden className="shrink-0 text-fg-secondary" /><span className="min-w-0 flex-1 truncate">Start from an issue…</span>
                </MenuItem>
                <MenuItem title="Its title in the sidebar, and the words of its branch and pull request" onClick={() => setNaming(true)}>
                  <Tag size={14} aria-hidden className="shrink-0 text-fg-secondary" /><span className="min-w-0 flex-1 truncate">Name this request</span>
                </MenuItem>
                {!racing && !coordinating && !alsoParts.length && (
                  <MenuItem title="Run the same request on 2 to 4 agents at once, then compare them and keep one" onClick={() => { setRace(2); setRefusal(null); }}>
                    <Columns3 size={14} aria-hidden className="shrink-0 text-fg-secondary" /><span className="min-w-0 flex-1 truncate">Race several agents</span>
                  </MenuItem>
                )}
              </>
            ) : undefined}
            extraControls={host === "cloud" ? (
              <button type="button" aria-pressed={cloudPlan} title="Read the repository in the cloud and propose a plan before starting"
                onClick={() => { setCloudPlan((prev) => !prev); setRefusal(null); }}
                className={`${COMPOSER_CONTROL} text-fg-secondary hover:text-fg aria-pressed:bg-selection aria-pressed:text-fg`}>
                Plan first
              </button>
            ) : undefined}
            disabled={host === "cloud"
              ? (state.startingCloud || !runOn.cloud.enabled || !!cloudProblem)
              : host === "computer" ? (state.computers.starting || !!runOn.computers.reason || !!computerProblem)
              : state.engine.state !== "ready" || !!engineBlocked || !!presetProblem || (coordinating ? !coordinatorReady : !agentUsable || !!alsoBlocked)}
            onSend={async (text, attachments) => {
              // The block says why, over the words.
              if (forGoal.problem) return false;
              if (host === "local" && presetProblem) {
                setRefusal(presetProblem);
                return false;
              }
              if (host === "computer") {
                if (!teamProject || !computer || !asked) return false;
                if (attachments.length) {
                  setRefusal(ANOTHER_COMPUTER_WORDS);
                  return false;
                }
                setRefusal(null);
                const error = await store.computers.start(teamProject, forGoal.sent(text), computer, asked, forGoal.start, askedAgent);
                if (error) setRefusal(error);
                else if (todo) store.todo.remove(todo);
                return !error;
              }
              if (host === "cloud" && teamProject) {
                if (attachments.length) {
                  setRefusal(ATTACHMENT_WORDS.cloud);
                  return false;
                }
                setRefusal(null);
                const error = await store.startCloud(teamProject, forGoal.sent(text), { model: cloudModel, cap: cloudCap, plan: cloudPlan }, forGoal.start);
                if (error) {
                  setRefusal(error);
                  return false;
                }
                if (todo) store.todo.remove(todo);
                return true;
              }
              if (localProject && own) {
                if (!(await store.confirmMode(localProject, mode, agent, false))) return false;
                void store.startWithChanges(localProject, text, mode, own, chosen, name);
                return true;
              }
              if (localProject && coordinating) {
                if (attachments.length) {
                  setRefusal("A coordinator starts from your words only. Describe what’s needed instead.");
                  return false;
                }
                // Every lane it starts runs in this mode: Never ask asks once for each agent it may use
                // (once for the project when it's the team's request).
                for (const kind of coordinatesForTeam ? [DEFAULT_AGENT] : coordinatorChoice.agents) {
                  if (!(await store.confirmMode(localProject, mode, kind, coordinatesForTeam))) return false;
                }
                void store.startCoordinator(localProject, text, mode, coordinatorChoice,
                  from, name);
                return true;
              }
              // The plan is made from words alone: with files, each project gets them and plans its own part.
              if (localProject && planning && !attachments.length) {
                // Planning only reads. Never ask is asked about when the person approves the parts.
                void store.startAcrossPlan(localProject, text, mode, alsoParts, chosen, from, name);
                return true;
              }
              if (localProject && racing) {
                // Never ask asks once for each agent in the race; a no keeps the draft as it was.
                for (const kind of [...new Set(raceChoices.map((choice) => choice.agent))]) {
                  if (!(await store.confirmMode(localProject, mode, kind, false))) return false;
                }
                void store.startRace(localProject, text, mode, raceChoices, attachments, selected?.point,
                  from, name);
                return true;
              }
              if (localProject) {
                // A declined Never ask dialog keeps the draft as it was.
                if (!(await store.confirmMode(localProject, mode, agent, sharing))) return false;
                if (alsoParts.length) {
                  // Each project is asked about by itself; a no for one starts none.
                  for (const each of alsoParts) {
                    if (!(await store.confirmMode(each.project, each.mode, agent, each.sharing))) return false;
                  }
                  void store.startAcross(localProject, text, mode, alsoParts, chosen, attachments, selected?.point, from, name);
                  return true;
                }
                void startLocal(localProject, text, attachments);
                if (showHints) {
                  rememberPickerHints(preferences());
                  setShowHints(false);
                }
                return true;
              }
              return false;
            }}
          />
          {presetProblem && (
            <p role="alert" className="mt-2 px-3 text-xs text-danger">{presetProblem}</p>
          )}
          {pendingPresetBypass && !presetProblem && localProject && host === "local" && (
            <div role="status" className="mt-2 flex flex-wrap items-center gap-2 px-3 text-xs text-warning">
              <span className="min-w-0 flex-1">
                Default preset “{pendingPresetBypass.name}” uses Never ask. It stays in {MODES.find((m) => m.id === mode)?.word ?? "Auto"} until you confirm.
              </span>
              <Button size="sm" onClick={async () => {
                const yes = await store.confirmMode(localProject, "bypassPermissions", pendingPresetBypass.agent, sharing);
                if (yes) {
                  setModePick("bypassPermissions");
                  setPendingPresetBypass(null);
                }
              }}>Confirm Never ask</Button>
            </div>
          )}
          {refusal && (
            <div role="alert" className="mt-2 flex flex-wrap items-center gap-3 px-3 text-xs text-danger">
              <p className="min-w-0 flex-1">{refusal}</p>
              {host !== "local" && runOn.local.enabled && localProject && draft.trim() && (
                <Button variant="quiet" onClick={async () => {
                  const text = draft;
                  if (!(await store.confirmMode(localProject, mode, agent, sharing))) return;
                  setRefusal(null);
                  setHostChoice("local");
                  setDraft("");
                  void startLocal(localProject, text);
                }}>Start on {HOST} instead</Button>
              )}
            </div>
          )}
          {host === "local" && !begun && (naming || nameDraft) && (
            <div role="group" aria-label="Name" className="mt-1.5 flex min-w-0 items-center gap-x-1.5 px-3 text-xs text-fg-secondary">
              <Tag size={12} aria-hidden className="shrink-0 text-fg-tertiary" />
              <input type="text" autoFocus aria-label="Request name (optional)" placeholder="Name this request" maxLength={TITLE_LENGTH} value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); placeCaret(draft.length); } }}
                className="h-6 min-w-32 flex-1 border-b border-hairline bg-transparent text-fg outline-none placeholder:text-fg-tertiary focus:border-control" />
              {name && !coordinating && !planning && <span className="min-w-0 shrink truncate">Branch <code className="font-mono text-fg-tertiary">{branchFor(name)}-…</code></span>}
              <RemoveRow label="Don’t name it" remove={() => { setNameDraft(""); setNaming(false); }} />
            </div>
          )}
          {alsoParts.length > 0 && localProject && (
            <AlsoChangeRows parts={alsoParts} first={localProject.name} mode={mode} planned={planning}
              keeps={[...(fromIssue ? ["The issue"] : []), ...(forGoal.start ? ["The goal"] : []), ...(selected?.point ? ["The start point"] : [])].map((word, index) => index ? word.replace("The", "the") : word)}
              change={(id, asked) => setAlso(alsoParts.map((each) => ({ project: each.project.id, asked: each.project.id === id ? asked : each.asked })))}
              remove={(id) => setAlso(alsoParts.filter((each) => each.project.id !== id).map((each) => ({ project: each.project.id, asked: each.asked })))} />
          )}
          {alsoBlocked && <p role="status" className="mt-1.5 px-3 text-xs text-warning">
            {agentName(agent, agents)} can’t ask before each step, and {alsoBlocked.project.name} is set to {MODES.find((each) => each.id === alsoBlocked.mode)?.word}. Choose another agent or mode.
          </p>}
          {racing && (
            // The race's slots: each runs the same words on the agent chosen here.
            <div role="group" aria-label="Agents in the race" className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 px-3 text-xs text-fg-secondary">
              <span className="text-fg-tertiary">Racing</span>
              {raceChoices.map((choice, index) => (
                <Select key={index} label={`Agent ${index + 1} in the race`} size="sm" value={choice.agent} width="w-44"
                  onChange={(kind) => setRaceAgents((all) => all.map((each, at) => at === index ? kind : each))}
                  trigger={<><ProductMark kind={choice.agent} size={12} /><span>{agentName(choice.agent, agents)}</span><ChevronDown size={11} aria-hidden className="text-fg-tertiary" /></>}
                  triggerClassName="flex h-6 items-center gap-1.5 rounded-control px-1.5 text-fg-secondary hover:bg-hover hover:text-fg"
                  options={usableAgents.map((kind) => ({ value: kind, label: agentName(kind, agents) }))} />
              ))}
              {raceChoices.length < 4 && <button type="button" onClick={() => setRace(raceCount(raceChoices.length + 1))} className="flex h-6 items-center gap-1 rounded-control px-1.5 text-fg-secondary hover:bg-hover hover:text-fg"><Plus size={12} aria-hidden />Add an agent</button>}
              <RemoveRow label="Don’t race" remove={() => { setRace(null); setRefusal(null); }} />
            </div>
          )}
          {coordinating && (
            // What the coordinator may use: the agents it may start lanes on (Claude Code unless the person adds others)
            // and its limits, each within its range.
            <div role="group" aria-label="What the coordinator may use" className="mt-1.5 flex flex-col gap-1 px-3 text-xs text-fg-secondary">
            <div className="flex items-center gap-1.5">
              <Network size={12} aria-hidden className="shrink-0 text-fg-tertiary" /><span className="min-w-0 flex-1 truncate">Claude Code coordinates these tasks</span>
              <RemoveRow label="Don’t coordinate" remove={() => { setCoordinate(false); setRefusal(null); }} />
            </div>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
              <span className="w-16 shrink-0 text-fg-tertiary">Lanes on</span>
              {(coordinatorOffers.length ? coordinatorOffers : [DEFAULT_AGENT]).map((kind) => {
                const on = coordinatorChoice.agents.includes(kind);
                const last = on && coordinatorChoice.agents.length === 1;
                return (
                  <button key={kind} type="button" aria-pressed={on} disabled={last}
                    title={last ? "The coordinator needs at least one agent" : on ? `Don’t start lanes on ${agentName(kind, agents)}` : `Also start lanes on ${agentName(kind, agents)}`}
                    onClick={() => setCoordinatorAgents(on ? coordinatorChoice.agents.filter((each) => each !== kind) : [...coordinatorChoice.agents, kind])}
                    className="flex h-6 items-center gap-1.5 rounded-control px-1.5 text-fg-tertiary hover:bg-hover hover:text-fg aria-pressed:bg-selection aria-pressed:text-fg">
                    <ProductMark kind={kind} size={12} tone={on ? "brand" : "quiet"} /><span>{agentName(kind, agents)}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
              <span className="w-16 shrink-0 text-fg-tertiary">Limits</span>
              {(["lanes", "messages", "minutes"] as const).map((name) => (
                <LimitField key={name} name={name} value={limitDrafts[name]}
                  change={(value) => setLimitDrafts((all) => ({ ...all, [name]: value }))}
                  settle={() => setLimitDrafts((all) => ({ ...all, [name]: String(clampLimit(name, all[name])) }))} />
              ))}
            </div>
            <div className="flex min-h-6 items-baseline gap-x-1.5">
              <span className="w-16 shrink-0 text-fg-tertiary">Runs on</span>
              <span className="min-w-0 px-1.5">
                {THIS_HOST.name}{computerNotes[HERE] && <span className="text-fg-tertiary"> · {computerNotes[HERE]}</span>}
                {told.length > 0 && <span className="block text-fg-tertiary">It is told about {told.map(({ label, note }) => `${label} (${note})`).join(", ")}, and can’t start work there.</span>}
              </span>
            </div>
              {!coordinatorReady && agents && <span role="status" className="text-warning">The coordinator runs on Claude Code, which isn’t ready on {THIS_HOST.inSentence}.</span>}
            </div>
          )}
          {host === "local" && !coordinating && !planning && selected?.into && selected.point?.kind === "pull" && (
            <div role="group" aria-label="Builds on a pull request" className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 text-xs text-fg-secondary">
              <span className="flex shrink-0 items-center gap-1.5"><GitPullRequest size={12} aria-hidden className="text-fg-tertiary" />Builds on #{selected.point.number}</span>
              <span className="min-w-0 truncate" title={`Its pull request goes into ${selected.into}`}>Its pull request goes into <code className="font-mono text-fg-tertiary">{selected.into}</code></span>
              <button type="button" aria-label="Don’t build on this pull request" onClick={() => setSource(undefined)}
                className="grid size-5 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg"><X size={12} aria-hidden /></button>
            </div>
          )}
          {taking && source.brings && (
            // The cloud result in the copy: what it brings, and a way to let it go (the words stay).
            <div role="group" aria-label="Starts with a cloud result" className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 text-xs text-fg-secondary">
              <span className="flex shrink-0 items-center gap-1.5"><Cloud size={12} aria-hidden className="text-fg-tertiary" />Starts with a cloud result</span>
              <span className="min-w-0">{bringsLine(source.brings)}</span>
              <button type="button" aria-label="Don’t start with this cloud result" onClick={() => setSource(undefined)}
                className="grid size-5 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg"><X size={12} aria-hidden /></button>
            </div>
          )}
          {host === "local" && fromIssue && (
            // The issue the words came from: what Publish will do with it, and a way to let it go (the words stay).
            <div role="group" aria-label="Started from an issue" className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 text-xs text-fg-secondary">
              <span className="flex min-w-0 items-center gap-1.5"><CircleDot size={12} aria-hidden className="shrink-0 text-fg-tertiary" />
                <span className="truncate" title={issueLine(fromIssue.ref)}>From {fromIssue.ref.source !== "linear" ? `#${fromIssue.ref.number}` : fromIssue.ref.key ?? "a Linear issue"}</span></span>
              {!name && !planning && <span className="min-w-0 truncate">Branch <code className="font-mono text-fg-tertiary">{suggestedBranch(fromIssue.ref)}-…</code></span>}
              {closesLine(fromIssue.ref) && <span className="shrink-0" title={`Publish adds “${closesLine(fromIssue.ref)}” to the ${fromIssue.ref.source === "gitlab" ? "merge" : "pull"} request’s description`}>{closesLine(fromIssue.ref)} on merge</span>}
              {fromIssue.assign && <span className="shrink-0">Assigns you on start</span>}
              <button type="button" aria-label="Don’t link this issue" onClick={() => setIssue(null)}
                className="grid size-5 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg"><X size={12} aria-hidden /></button>
            </div>
          )}
          {host !== "local" && also.length > 0 && <p role="status" className="mt-1.5 px-3 text-xs leading-[18px] text-warning">
            The cloud and other computers take one project. To change several, run on {THIS_HOST.inSentence}.
          </p>}
          {host === "cloud" && cloudProblem && !refusal && <p className="mt-1.5 px-3 text-xs leading-[18px] text-warning">{cloudProblem}</p>}
          {computerProblem && !refusal && <p role="status" className="mt-1.5 px-3 text-xs leading-[18px] text-warning">{computerProblem}</p>}
          {host === "local" && engineBlocked && <p role="status" className="mt-1.5 px-3 text-xs text-fg-secondary">{engineBlocked}</p>}
          {(host === "computer" ? !computerProblem : host === "local" && !engineBlocked) && disclosure && <p className="mt-1 px-3 text-xs leading-[18px] text-fg-tertiary">{disclosure}</p>}
          {host === "local" && !engineBlocked && !coordinating && !racing && <AgentHint project={localProject?.id ?? null} chosen={agent} />}
        </div>
      </div>
    </section>
  );
}

/** The × at the end of a row under the box, which lets its choice go. */
function RemoveRow({ label, remove }: { label: string; remove: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={remove}
      className="ml-auto grid size-5 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg"><X size={12} aria-hidden /></button>
  );
}

const LIMIT_WORDS: Record<LimitName, { label: string; unit: string }> = {
  lanes: { label: "Lanes", unit: "lanes" }, messages: { label: "Messages", unit: "messages to its lanes" }, minutes: { label: "Minutes", unit: "minutes" },
};

/** One of the coordinator's limits: a short number field, kept whole and within its range when the person leaves it. */
function LimitField({ name, value, change, settle }: { name: LimitName; value: string; change: (value: string) => void; settle: () => void }) {
  const range = LIMIT_RANGES[name];
  const words = LIMIT_WORDS[name];
  return (
    <label className="flex h-6 items-center gap-1 rounded-control border border-hairline bg-surface-content px-1.5 focus-within:border-control"
      title={`Up to ${range.max} ${words.unit}, at least ${range.min}`}>
      <span className="text-fg-tertiary">{words.label}</span>
      <input type="text" inputMode="numeric" maxLength={3} value={value} aria-label={`Most ${words.unit}, ${range.min} to ${range.max}`}
        onChange={(event) => change(event.target.value.replace(/[^\d]/g, ""))} onBlur={settle}
        className="w-7 bg-transparent text-right font-mono text-xs text-fg tabular-nums outline-none" />
    </label>
  );
}

/** A few requests to try, as quiet chips under the words. A click fills the field and puts the caret where the person
 *  types next; it never sends. */
function Examples({ choose }: { choose: (example: RequestExample) => void }) {
  return (
    <ul className="mt-7 flex flex-wrap justify-center gap-1.5" aria-label="Examples to try">
      {REQUEST_EXAMPLES.map((example) => (
        <li key={example.label}>
          <button type="button" onClick={() => choose(example)}
            className="group flex h-8 items-center gap-1.5 rounded-card border border-edge px-2.5 text-[13px] text-fg-secondary transition-colors duration-150 hover:bg-hover hover:text-fg">
            <CornerDownRight size={13} aria-hidden className="shrink-0 text-fg-tertiary group-hover:text-fg-secondary" />
            {example.label}
          </button>
        </li>
      ))}
    </ul>
  );
}
