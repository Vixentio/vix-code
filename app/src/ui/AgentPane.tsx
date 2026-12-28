import { Button, ICON_TRIGGER, Menu, MenuItem, OBJECT, PaneTabs, StateGlyph, useWindow, type PaneTab } from "@vixentio/ui";
import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Activity, ChevronLeft, Cloud, Ellipsis, ExternalLink, FileDiff, Folder, GitBranch, Globe, GitFork, GitPullRequest, MessageSquareText, MessagesSquare, PanelRightClose, PanelRightOpen, Pin, Pause, Play, ScrollText, Square, SquareTerminal } from "lucide-react";
import { lazy, Suspense, useSyncExternalStore, type ReactNode, useEffect } from "react";

import type { Thread } from "../model/thread.ts";
import { agentName } from "../model/agents.ts";
import { cloudCost, modelLabel } from "../model/cloud.ts";
import { laneAgent, type Lane, type Request } from "../model/request.ts";
import { usePullPage } from "./usePullPage.ts";
import { FilesPanel } from "./FilesPanel.tsx";
import { GitPanel } from "./GitPanel.tsx";
import { DiffPanel } from "./DiffPanel.tsx";
import { LaneFindBar } from "./FindBar.tsx";
import { EarlierItems } from "./EarlierItems.tsx";
import { Events, Stream, ToolRow } from "./Events.tsx";
import { LaneEnvironment } from "./Environment.tsx";
import { CreationRow, StartFailedRow } from "./Workspace.tsx";
import { Elapsed } from "./Elapsed.tsx";
import { CloudPreview } from "./CloudPreview.tsx";
import { useCloudTerminal } from "./useCloudTerminal.ts";
import { Driver } from "./Team.tsx";
import { Split } from "./Split.tsx";
import { WorkerHeader } from "./WorkerHeader.tsx";
import { TALK, TALK_WIDE } from "./Voice.tsx";
import { workerTask } from "../model/worker.ts";
import { THIS_HOST, type StateWord } from "../model/words.ts";
import { allPublished } from "../model/publication.ts";
import { CLOUD_HOST, GONE, laneBranch, laneClock, laneFacts, laneHost, laneRow, requestTitle, stopControl } from "./selectors.ts";
import { oneAgent } from "../model/coordinator.ts";
import { asksOf } from "./Asks.tsx";
import { LanePlan } from "./PlanCard.tsx";
import { LaneComposer } from "./ThreadView.tsx";
import { useStore } from "./useStore.ts";
import { defaultTab, laneView, type OutputTab } from "../terminal/laneView.ts";
import { RawView } from "./RawView.tsx";
import { toggleLaneTerminal } from "../terminal/actions.ts";
import { addQuote } from "../terminal/quote.ts";
import { QUEUED_TEXT_LIMIT } from "../model/queue.ts";
import { shortcutText } from "./shortcuts.ts";
import { SideChatSheet } from "./SideChat.tsx";
import { laneFeature } from "../model/engineFeatures.ts";
import { PAUSE_LIMIT, PAUSED, PAUSING, pauseWatched } from "../model/laneControls.ts";
import type { Frame } from "./Review.tsx";
import { rightPanel } from "./rightPanel.ts";
import { agentRow } from "./agentRow.ts";
import { Markdown } from "./Markdown.tsx";

import { EmptyState } from "./EmptyState.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";

// xterm.js loads only when someone opens a terminal.
const TerminalPane = lazy(() => import("./TerminalPane.tsx"));
const CloudTerminalPane = lazy(() => import("./CloudTerminalPane.tsx"));
const BrowserPane = lazy(() => import("./BrowserPane.tsx"));

const PUBLISHED: StateWord = { word: "Published", tone: "done" };
const PUSHED: StateWord = { word: "Pushed", tone: "done" };
const ICON_BUTTON = "flex size-7 shrink-0 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-50";
const OUTPUT_ICONS = { Files: Folder, Git: GitBranch, Diff: FileDiff, Activity, Raw: ScrollText, Terminal: SquareTerminal, Browser: Globe };

/** What a lane's panes need to know about it: its facts, and which of its few actions it offers right now. */
function useLane(laneId: string, gone: boolean) {
  const [state] = useStore();
  const thread = state.threads[laneId];
  if (!thread) return null;
  const lane = laneFacts(thread);
  const request = Object.values(state.requests).find((r) => r.lanes.some((l) => l.threadId === laneId));
  // A lane no longer on this Mac keeps its chat; its copy, diff and terminal are gone with it.
  const facts = gone ? { ...lane, status: GONE, active: false, hasDiff: false }
    // A round after Publish that changed nothing still waits for review in the engine; the pull request has all of it.
    : thread.task?.status === "needsReview" && thread.task.files > 0 && !lane.active && allPublished(request) ? { ...lane, status: request?.publication?.pushed ? PUSHED : PUBLISHED } : lane;
  const isCloud = facts.host === CLOUD_HOST;
  // While the agent works, and while a cloud result waits for approval (it ends the run without publishing).
  const stop = gone ? null : stopControl(thread);
  // Side chats, fork and pause are a local lane's, and each only when the engine says it has it (protocol 1.10).
  const local = !isCloud && !gone;
  const control = state.laneControls[laneId];
  const pause = local ? control?.pause ?? null : null;
  return {
    thread, facts, isCloud, request, control, pause, stop,
    clock: laneClock(facts, gone),
    sideOpen: local && !!control?.side?.open,
    canSide: local && !!thread.task && laneFeature(state.engine, "sideChat"),
    canFork: local && !!request && !thread.forkWaiting && !!thread.task && laneFeature(state.engine, "fork"),
    canWheel: local && !!thread.task,
    canPause: local && !!stop && facts.active && !thread.stopping && !pauseWatched(pause) && laneFeature(state.engine, "pause"),
  };
}

/** What a person does to one agent: Pause and Stop while it works, and a menu with the rest. `more`: the request's own
 * actions, for a request that is this one agent, so it has one menu. Its state word is announced, politely and once, when
 * it changes; the Cube beside its name (or the conversation itself) shows it. */
export function LaneActions({ laneId, gone = false, more }: { laneId: string; gone?: boolean; more?: ReactNode }) {
  const [, store] = useStore();
  const lane = useLane(laneId, gone);
  if (!lane) return null;
  const { thread, facts, request, control, pause, stop, sideOpen, canSide, canFork, canWheel, canPause } = lane;
  const word = pause === "held" ? PAUSED : facts.status.word;
  // A lane of a request with several can be pinned to the top of its request's agents.
  const pinnable = !!request && request.lanes.length > 1;
  const own = canFork || canWheel || pinnable || (canSide && !sideOpen) || canPause || !!stop;
  const pauseNow = () => void store.lanes.pause(laneId);
  return (
    <>
      <span role="status" className="sr-only">{word}</span>
      {canPause && (
        <Tooltip content="Pause at the agent’s next step" shortcut={shortcutText("stopLane")}><button type="button" className={ICON_BUTTON} aria-label="Pause" disabled={control?.pausing}
          onClick={pauseNow}>
          <Pause size={13} fill="currentColor" />
        </button></Tooltip>
      )}
      {stop && (
        <Tooltip><button type="button" className={ICON_BUTTON} aria-label={stop} disabled={thread.stopping} onClick={() => void store.stop(laneId)}>
          <Square size={11} fill="currentColor" />
        </button></Tooltip>
      )}
      {(own || more) && (
        <Menu className="shrink-0" label={more ? "Request actions" : "Agent actions"} triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={16} />} place="below-right" width={more ? "w-72" : "w-64"}>
          {canWheel && <MenuItem onClick={() => void store.openCopy(laneId, "editor")}><ExternalLink size={14} />Open in editor<kbd className="ml-auto">{shortcutText("openEditor")}</kbd></MenuItem>}
          {canWheel && <MenuItem onClick={() => void store.openCopy(laneId, "terminal")}><SquareTerminal size={14} />Open in the Terminal app</MenuItem>}
          {canWheel && <MenuItem onClick={() => void store.openCopy(laneId, "finder")}><Folder size={14} />Reveal in Finder</MenuItem>}
          {canWheel && <MenuItem onClick={() => toggleLaneTerminal(laneId, false)}><SquareTerminal size={14} />Terminal<kbd className="ml-auto">{shortcutText("terminal")}</kbd></MenuItem>}
          {canSide && !sideOpen && <MenuItem title="Ask about this work without steering the agent" onClick={() => askBeside(store, laneId)}><MessagesSquare size={14} />Ask about this</MenuItem>}
          {pinnable && (
            <MenuItem onClick={() => store.pinLane(laneId)}>
              <Pin size={14} />{request!.lanes.find((each) => each.threadId === laneId)?.pinned ? "Unpin" : "Pin to the top of the list"}
            </MenuItem>
          )}
          {canFork && request && (
            <MenuItem disabled={!!request.localTeam} onClick={() => store.openFork(request.id, laneId, null, true)}>
              <GitFork size={14} />
              <span className="flex flex-col">Continue with another agent…
                {request.localTeam && <span className="text-xs">A team request can’t be forked here: its review is the team’s.</span>}
              </span>
            </MenuItem>
          )}
          {own && more && <div role="separator" className="mx-2 my-1 h-px bg-hairline" />}
          {more}
        </Menu>
      )}
    </>
  );
}

/** What the lane's header used to carry under its name and isn't the agent's state: a pause asked for or held, the
 * plan's task, the preview environment, who drives a cloud run, a watch problem. It sits under the strip, over the
 * conversation, and takes no room when there is nothing to say. */
export function LaneNotices({ laneId, gone = false }: { laneId: string; gone?: boolean }) {
  const lane = useLane(laneId, gone);
  if (!lane) return null;
  const { thread, isCloud, request, control, pause } = lane;
  const worker = request?.lanes.find((l) => l.threadId === laneId);
  return (
    // At most about half the pane, scrolling beyond: in a short pane at 700 pt the dev server, preview
    // window and setup rows otherwise pushed the conversation to nothing and the composer under the next pane.
    <div className="max-h-[45%] min-h-0 shrink-0 overflow-y-auto px-5 pt-3 empty:hidden">
      {/* A worker's task from the plan heads its pane as one object, as a started worker does in the planner's. */}
      {workerTask(request, worker) && (
        <div className={`${OBJECT} px-2.5 py-1`}><WorkerHeader request={request} lane={worker} /></div>
      )}
      {pauseWatched(pause) && <PauseLine thread={laneId} pause={pause!} />}
      {control?.pauseProblem && <p role="status" className="mt-1.5 text-xs text-warning">{control.pauseProblem}</p>}
      {!isCloud && !gone && <CreationRow thread={laneId} />}
      {!isCloud && !gone && <StartFailedRow thread={laneId} />}
      {!isCloud && !gone && <LaneEnvironment key={laneId} thread={laneId} />}
      {thread.cloud && <Driver steering={thread.cloud.steering} />}
      {thread.cloud && !gone && <CloudPreview key={thread.cloud.run} cloud={thread.cloud} />}
      {thread.watchError && <p role="status" className="mt-1.5 text-xs text-warning">{thread.watchError}</p>}
    </div>
  );
}

/** A view's name where people read it: the lane's diff is its Changes, as source control calls it. */
const OUTPUT_WORD: Record<OutputTab, string> = { Files: "Files", Git: "Git", Diff: "Changes", Activity: "Activity", Terminal: "Terminal", Browser: "Browser", Raw: "Raw" };

/** "Ask about this": a side chat in the agent's panel, which opens for it. */
export function askBeside(store: ReturnType<typeof useStore>[1], lane: string, question?: string) {
  store.lanes.openSide(lane, question);
  rightPanel.open(lane);
}

/** `terminal`: the cloud run has one this person may open. */
function outputTabs(thread: Thread, terminal: boolean): PaneTab<OutputTab>[] {
  // The browser is this computer's, for a lane whose copy is here.
  const names: OutputTab[] = thread.cloud ? ["Diff", "Activity", ...(terminal ? ["Terminal" as const] : []), "Raw"] : ["Diff", "Files", "Git", "Activity", "Terminal", "Browser", "Raw"];
  return names.map((name) => {
    const Icon = OUTPUT_ICONS[name];
    return { value: name, label: OUTPUT_WORD[name], icon: <Icon size={15} aria-hidden />, ...(name === "Raw" ? { title: `Raw (${shortcutText("rawView")})` } : name === "Terminal" ? { title: `Terminal (${shortcutText("terminal")})` } : {}) };
  });
}

/** Opens a one-agent request's work on the right, or puts it away: what a row does for each agent of a longer request. */
export function WorkToggle({ lane }: { lane: Lane }) {
  const [state, store] = useStore();
  const win = useWindow();
  useSyncExternalStore(rightPanel.subscribe, rightPanel.version);
  const open = rightPanel.isOpen([lane]);
  // Putting the panel away during a review of its diff leaves the review first (the review is drawn in it).
  const toggle = () => {
    // This button gives way to the panel, whose Close has the keys next.
    if (!open) {
      rightPanel.open(lane.threadId);
      win.requestAnimationFrame(() => win.document.querySelector<HTMLElement>("[data-agent-close]")?.focus());
      return;
    }
    if (state.view.kind === "thread" && state.view.review) store.closeReview();
    rightPanel.close([lane]);
  };
  return (
    <button type="button" aria-expanded={open} data-agent-row={lane.threadId} onClick={toggle} title="Its changes, files, terminal and the rest"
      className="flex h-7 shrink-0 items-center gap-1.5 rounded-control px-2 text-[13px] text-fg-secondary hover:bg-hover hover:text-fg aria-expanded:bg-selection aria-expanded:text-fg">
      {open ? <PanelRightClose size={15} aria-hidden /> : <PanelRightOpen size={15} aria-hidden />}Work
    </button>
  );
}

/** A cloud run’s Terminal that isn’t offered any more gives its place to the run’s first view. */
const shownTab = (tab: OutputTab, cloud: boolean, terminal: boolean): OutputTab => (cloud && tab === "Terminal" && !terminal ? defaultTab(true) : tab);

function chooseOutput(store: ReturnType<typeof useStore>[1], thread: Thread, name: OutputTab) {
  laneView.setTab(thread.id, name);
  if (thread.cloud) store.outputTab(name === "Diff" ? "diff" : "terminal");
}

/** One agent, on the right of its request's conversation: its Cube and name, its program and model in small words, what a
 * person does to it, and Close. Under them its views: with several agents its own conversation first (its words, its
 * steps and a composer that steers it; Back returns to the request's tasks, which it opened over), then its changes, files, git, activity, terminal, browser and raw output. A
 * request with one agent has that conversation on the left already, so its panel is the work alone. An open side chat
 * takes the lower part. */
export function AgentPanel({ request, lane: laneRef, review = false, big = false, onReview, onClose, leading, beside }: {
  request: Request; lane: Lane; review?: boolean;
  /** Big terminal: the panel fills the work area on its terminal. */
  big?: boolean;
  /** One agent's Review (or its pull request), at the top of Changes; absent while reviewing or with nothing to review. */
  onReview?: { label: string; run: () => void };
  onClose: () => void;
  /** The window's own controls, when this panel is the first of the top row. */
  leading?: ReactNode;
  /** The window's terminals and browser tabs, then too. */
  beside?: Frame["beside"];
}) {
  const [state, store] = useStore();
  useSyncExternalStore(laneView.subscribe, laneView.version);
  const laneId = laneRef.threadId;
  const gone = !!laneRef.gone;
  const lane = useLane(laneId, gone);
  const terminal = useCloudTerminal(lane?.thread.cloud);
  const single = oneAgent(request);
  const { status } = laneRow(request, laneRef);
  const paused = lane?.pause === "held";
  const title = single ? "Work" : laneRef.name;
  // The program, its model, where it runs and what it used: small words, never a mark.
  const cloudModel = laneRef.cloud?.model ? modelLabel(laneRef.cloud.model) : null;
  const small = [lane?.facts.agent ?? agentName(laneAgent(laneRef)), lane?.facts.model ?? cloudModel, laneHost(request, laneRef) === CLOUD_HOST ? CLOUD_HOST : null].filter(Boolean).join(", ");
  const views = lane ? outputTabs(lane.thread, terminal) : [];
  const output = lane ? shownTab(laneView.tab(laneId, defaultTab(lane.isCloud)), lane.isCloud, terminal) : "Diff";
  const chat = !!lane && !single && !big && !review && laneView.talking(laneId);
  const shown = review && !lane?.isCloud ? "Diff" : big ? "Terminal" : output;
  const name = single ? requestTitle(request) : laneRef.name;
  const body = !lane ? <Unstarted request={request} lane={laneRef} /> : chat ? (
    <div className="relative flex h-full min-h-0 flex-col" data-find-scope="">
      <LaneNotices laneId={laneId} gone={gone} />
      <LaneFindBar items={lane.thread.items} />
      <Stream place={laneId}>
        <ol className={`${TALK} pt-5 pb-4`}>
          <EarlierItems thread={laneId} />
          <Events items={lane.thread.items} active={lane.facts.active} lane agent={lane.facts.agentKind ?? undefined} voice={laneRef.name} writing={lane.thread.id} />
          {lane.thread.task?.status === "failed" && lane.thread.task.failure?.message && !lane.thread.items.some((item) => item.kind === "notice" && item.text === lane.thread!.task!.failure!.message) && <TaskFailed message={lane.thread.task.failure.message} />}
        </ol>
      </Stream>
      <div className="shrink-0 px-5 pb-4"><div className={TALK_WIDE}><LaneComposer request={request} followed={laneRef}
        above={lane.thread.task?.attention === "planApproval" && <LanePlan request={request} lane={laneRef} keys={asksOf(request, state.environments.prompts).length < 2} />} /></div></div>
    </div>
  ) : <OutputBody thread={lane.thread} tab={shown} gone={gone} branch={laneBranch(request, laneRef)} review={review} onReview={onReview} big={big} name={name} />;
  const tabs: PaneTab<OutputTab | "Talk">[] = [
    ...(single || big ? [] : [{ value: "Talk" as const, label: "Conversation", icon: <MessageSquareText size={15} aria-hidden /> }]), ...views,
  ];
  const back = !single && !big && <Tooltip content="Back to tasks" shortcut="Esc"><button type="button" data-agent-close className={`${ICON_BUTTON} -ml-2.5`} aria-label="Back to tasks" onClick={onClose}><ChevronLeft size={16} aria-hidden /></button></Tooltip>;
  const glyph = <StateGlyph kind={paused ? "paused" : status.tone} />;
  const actions = <>
    {/* A one-agent request's actions are in its conversation's strip. */}
    {lane && !single && <LaneActions laneId={laneId} gone={gone} />}
    {(single || big) && <Button data-agent-close className="ml-1 shrink-0" onClick={onClose}>{big ? "Leave big terminal" : <>Close <span className="hidden font-normal text-fg-tertiary @sm:inline">Esc</span></>}</Button>}
  </>;
  return (
    <section className="@container flex h-full min-h-0 flex-col" aria-label={single ? "The agent’s work" : `${laneRef.name}, ${small}`}>
      {beside?.tabs.length ? (
        // The only strip in the window: its terminals and browser tabs stand after the agent's own, as in Review.
        <PaneTabs label="Tabs" value="agent" onChange={beside.choose} drag leading={<>{leading}{back && <div className="flex shrink-0 items-center pl-5">{back}</div>}</>}
          tabs={[{ value: "agent", label: title, icon: glyph, title: `${name}, ${small}` }, ...beside.tabs]} trailing={actions} />
      ) : <div className="flex h-12 shrink-0 items-stretch border-b border-hairline">
        {leading}
        <header data-tauri-drag-region="deep" className="flex min-w-0 flex-1 items-center gap-2 pr-3 pl-5">
          {back}
          {glyph}
          <h2 className="max-w-[60%] min-w-12 truncate font-semibold @lg:shrink-0">{title}</h2>
          <span className="min-w-0 flex-1 basis-0 truncate text-fg-tertiary" title={small}>{small}
            {lane?.clock && <>, <Elapsed facts={lane.clock} /></>}{lane?.facts.cost && <>, <span className="tabular-nums">{lane.facts.cost}</span></>}
          </span>
          {actions}
        </header>
      </div>}
      {lane && (
        <PaneTabs label={single ? "The agent’s views" : `${laneRef.name}’s views`} tabs={tabs} value={chat ? "Talk" : shown} icons named className="border-b-0! px-2"
          onChange={(next) => {
            if (big) laneView.leaveBig();
            if (next === "Talk") laneView.talk(laneId);
            else chooseOutput(store, lane.thread, next);
          }} />
      )}
      <div className="min-h-0 flex-1">
        {lane?.sideOpen ? (
          // An open side chat takes the larger share (its own remembered proportion), so its question and answer aren't
          // cramped; closing it gives the work its whole height again.
          <Split key="side" direction="vertical" label="Resize the agent’s work and side chat" name="vertical-side" initialSize={36} minSizes={[18, 40]}>
            {body}
            <SideChatSheet key={laneId} thread={laneId} agent={lane.facts.agent} />
          </Split>
        ) : body}
      </div>
    </section>
  );
}

/** An agent that hasn't started: what it was asked to do, what it may cost, and what it waits for. */
function Unstarted({ request, lane }: { request: Request; lane: Lane }) {
  const { step } = laneRow(request, lane);
  const cap = lane.cloud?.capMilli ?? null;
  return (
    <div className="h-full overflow-auto px-5 py-5 wrap-anywhere">
      {!lane.cancelled && <p className="text-fg-secondary">{agentRow(request, lane).doing}.</p>}
      {cap !== null && <p className="mt-1 text-xs text-fg-secondary">{cloudCost({ costMilli: null, capMilli: cap })}</p>}
      <Markdown className="selectable md-talk mt-4" text={lane.brief || step} />
      {lane.areas.length > 0 && <p className="mt-3 text-xs text-fg-secondary">Areas: {lane.areas.join(", ")}</p>}
    </div>
  );
}

/** A pause asked for ("Pausing after this step…") or holding ("Paused", Continue, and how long a hold may last). An
 * expired one is the stopped lane it became, with Resume where every stopped lane has it. */
function PauseLine({ thread, pause }: { thread: string; pause: "requested" | "held" | "expired" }) {
  const [state, store] = useStore();
  if (pause === "expired") return null;
  const busy = !!state.laneControls[thread]?.pausing;
  // One quiet line, as a stopped lane's over its composer: the paused glyph and word, how long a hold lasts, Continue.
  return (
    <div className="mt-2 flex min-h-8 min-w-0 items-center gap-2 text-xs" role="status">
      <StateGlyph kind="paused" />
      <span className="min-w-0 shrink-0 truncate text-fg-secondary">{pause === "held" ? PAUSED : PAUSING}</span>
      {pause === "held" && <span className="min-w-0 flex-1 truncate text-fg-tertiary">{PAUSE_LIMIT}</span>}
      <Button size="sm" variant={pause === "held" ? "primary" : "quiet"} className="ml-auto shrink-0" disabled={busy}
        title={`Continue (${shortcutText("resumeLane")})`} onClick={() => void store.lanes.continue(thread)}>
        <Play size={10} fill="currentColor" />Continue
      </Button>
    </div>
  );
}

/** The head of Changes: the branch the agent's copy works on (or the cloud, where a
 * cloud run's change lives), then Review. Nothing here is a commit box: an agent's change is
 * committed and published only through Review, after the person accepts it. */
function ChangesHead({ thread, branch, onReview }: { thread: Thread; branch: string | null; onReview?: { label: string; run: () => void } }) {
  const facts = laneFacts(thread);
  const isCloud = facts.host === CLOUD_HOST;
  if (!branch && !isCloud && !onReview) return null;
  const published = onReview?.label === "Pull request";
  return (
    <div className="flex shrink-0 flex-col gap-2 px-3 pt-2.5 pb-1">
      {(branch || isCloud) && (
        <p className="flex h-6 min-w-0 items-center gap-1.5 text-xs text-fg-secondary">
          {branch ? <>
            <GitBranch size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
            <span className="sr-only">Branch</span>
            <code className="selectable min-w-0 truncate font-mono text-[11px] text-fg" title={branch}>{branch}</code>
          </> : <><Cloud size={13} aria-hidden className="shrink-0 text-fg-tertiary" />{facts.host}</>}
        </p>
      )}
      {onReview && (
        // A full-width button with an edge (light's filled controls draw their own).
        <Button className="w-full dark:border dark:border-edge" onClick={onReview.run}>
          {published ? <GitPullRequest size={14} aria-hidden /> : <FileDiff size={14} aria-hidden />}{onReview.label}
        </Button>
      )}
    </div>
  );
}

/** What a panel's view says when it can't show its thing (gone, loading, in the cloud): one quiet line, inset as the
 *  rows are. */
function Empty({ children }: { children: ReactNode }) {
  return <p className="px-3 py-3 text-xs text-fg-secondary">{children}</p>;
}

/** A panel's list with nothing in it yet: the shared empty shape, at the column's top. */
function EmptyList({ icon, title, children }: { icon: typeof FileDiff; title: string; children: ReactNode }) {
  return <EmptyState size="column" icon={icon} title={title} className="px-6 pt-12 pb-6">{children}</EmptyState>;
}

function OutputBody({ thread, tab, gone, branch, review = false, onReview, big = false, name }: {
  thread: Thread; tab: OutputTab; gone: boolean; branch: string | null; review?: boolean; onReview?: { label: string; run: () => void };
  big?: boolean; name?: string;
}) {
  const [{ agents, requests, profiles, engine }, store] = useStore();
  const facts = laneFacts(thread);
  // A local lane whose request was published: GitHub's review comments on the pull request go on their diff lines.
  const pullUrl = thread.cloud ? null : Object.values(requests).find((r) => r.lanes.some((l) => l.threadId === thread.id))?.publication?.pullRequest?.url ?? null;
  const pull = usePullPage(tab === "Diff" ? pullUrl : null);
  // The terminal offers sign-ins not signed in yet: read them each time it shows (one just signed in there drops out).
  useEffect(() => { if (tab === "Terminal" && !thread.cloud) void store.refreshProfiles(); }, [tab, thread.cloud, store]);
  // Selected terminal output goes into this lane's composer, after what's already written there (never sent from here).
  const quote = (title: string, selection: string) => {
    const current = store.get();
    const request = Object.values(current.requests).find((r) => r.lanes.some((l) => l.threadId === thread.id));
    if (!request) return { error: "This agent has no composer to add it to." };
    const added = addQuote(current.drafts[request.id]?.[thread.id] ?? "", selection, title, QUEUED_TEXT_LIMIT);
    if ("error" in added) return added;
    store.editDraft(request.id, thread.id, added.text);
    return { done: big ? "Added to your message. Leave big terminal to send it." : "Added to your message." };
  };
  const tools = thread.items.filter((item) => item.kind === "tool");
  const head = <ChangesHead thread={thread} branch={branch} onReview={review ? undefined : onReview} />;
  return (
    <section className="@container flex h-full min-h-0 flex-col" aria-label="Agent output">
      {tab === "Files" ? <FilesPanel key={thread.id} thread={thread} gone={gone} />
        : tab === "Git" ? <GitPanel key={thread.id} thread={thread} gone={gone} active={!!facts.active} />
        : gone && (tab === "Diff" || tab === "Terminal" || tab === "Browser") ? (
        <Empty>This agent’s copy of the project isn’t on {THIS_HOST.inSentence} any more, so its changes and terminal are gone too.</Empty>
      ) : tab === "Raw" ? <RawView thread={thread} /> : tab === "Browser" && !thread.cloud ? (
        <ErrorBoundary scope="pane" what="The browser">
          <Suspense fallback={<Empty>Loading the browser…</Empty>}>
            <BrowserPane thread={thread.id} agent={facts.agent} working={facts.active} />
          </Suspense>
        </ErrorBoundary>
      ) : tab === "Terminal" && thread.cloud ? (
        <ErrorBoundary scope="pane" what="The terminal">
          <Suspense fallback={<Empty>Loading the terminal…</Empty>}>
            <CloudTerminalPane key={thread.cloud.run} lane={thread.id} cloud={thread.cloud} />
          </Suspense>
        </ErrorBoundary>
      ) : tab === "Terminal" ? (
        <ErrorBoundary scope="pane" what="The terminal">
          <Suspense fallback={<Empty>Loading the terminal…</Empty>}>
            <TerminalPane lane={thread.id} name={name} agentWorking={facts.active} agents={agents} profiles={profiles} big={big} quote={quote}
              conversation={facts.agentKind === "claudeCode" && !!thread.task && laneFeature(engine, "ownTerminal")} />
          </Suspense>
        </ErrorBoundary>
      ) : tab === "Diff" ? (
        thread.cloud ? <>{head}<Empty>Review shows this cloud run’s change.</Empty></>
          // The copy may differ from its base even when the agent has recorded no changes.
          : thread.task || facts.hasDiff || review ? (
            <DiffPanel key={thread.id} thread={thread} head={head} review={pull.page?.threads}
              open={{ file: laneView.file(thread.id), choose: (path) => laneView.openFile(thread.id, path) }} />
          ) : <>{head}<EmptyList icon={FileDiff} title="No changed files yet">Each file the agent changes is listed here.</EmptyList></>
      ) : (
        tools.length === 0 ? <EmptyList icon={Activity} title="No tool calls yet">Each one the agent makes is listed here, in order.</EmptyList> : <>
          {/* Every tool call of the lane, unfolded and in order, as the conversation draws one (its icon, its verb and
              target, what went wrong at the right); the list's head says how many. */}
          <div className="flex h-8 shrink-0 items-center gap-2 px-3 pt-1 text-xs">
            <h3 className="font-medium text-fg-secondary">Tool calls</h3>
            <span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{tools.length}</span>
          </div>
          <Stream>
            <ol className="selectable -mx-3 pt-3 pb-4">
              {tools.map((tool) => <li key={tool.id}><ToolRow tool={tool} active={facts.active} /></li>)}
            </ol>
          </Stream>
        </>
      )}
    </section>
  );
}

/** Why this agent stopped, at the end of what it did. */
function TaskFailed({ message }: { message: string }) {
  return (
    <li role="alert" className="message flex min-w-0 items-start gap-2 text-sm">
      <StateGlyph kind="failed" className="mt-0.5 shrink-0" />
      <Markdown className="selectable min-w-0 text-fg-secondary" text={message} />
    </li>
  );
}
