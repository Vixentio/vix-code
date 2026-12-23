import { Button, ICON_TRIGGER, Menu, MenuItem, OBJECT, PaneTabs, StateGlyph, StatusDot, type PaneTab } from "@vixentio/ui";
import { Activity, Check, Cloud, Ellipsis, ExternalLink, FileDiff, Folder, GitBranch, Globe, GitFork, GitPullRequest, MessageSquareText, MessagesSquare, PanelRightClose, PanelRightOpen, Pin, Pause, Play, ScrollText, Square, SquareTerminal } from "lucide-react";
import { lazy, Suspense, useState, useSyncExternalStore, type ReactNode, useEffect } from "react";

import type { Thread } from "../model/thread.ts";
import type { Lane, Request } from "../model/request.ts";
import { usePullPage } from "./usePullPage.ts";
import { FilesPanel } from "./FilesPanel.tsx";
import { GitPanel } from "./GitPanel.tsx";
import { DiffPanel } from "./DiffPanel.tsx";
import { ProductMark } from "./AgentMarks.tsx";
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
import { workerTask } from "../model/worker.ts";
import { THIS_HOST, type StateWord } from "../model/words.ts";
import { allPublished } from "../model/publication.ts";
import { CLOUD_HOST, GONE, laneBranch, laneClock, laneFacts, laneWorking, requestTitle, stopControl } from "./selectors.ts";
import { oneAgent } from "../model/coordinator.ts";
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
import { rightPanel } from "./rightPanel.ts";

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

/** The agent's state and its few actions, at the right end of the strip over its conversation: a state word with
 * its clock, then quiet icon buttons (their names are the words the buttons had). `compact` (a worker's strip, where
 * the tab's ring already says it works) keeps the state to its dot and folds the rarer actions into the menu. `more`: the
 * request's own actions, for a request that is this one agent, so it has one menu. */
export function LaneActions({ laneId, gone = false, compact = false, more }: { laneId: string; gone?: boolean; compact?: boolean; more?: ReactNode }) {
  const [, store] = useStore();
  const lane = useLane(laneId, gone);
  if (!lane) return null;
  const { thread, facts, request, control, pause, stop, clock, sideOpen, canSide, canFork, canWheel, canPause } = lane;
  const state = pause === "held" ? { tone: "waiting" as const, word: PAUSED } : facts.status;
  // The button shows the lane's terminal, or puts it away; the shortcut also moves to it (terminal/actions.ts).
  const wheel = () => toggleLaneTerminal(laneId, false);
  const side = () => store.lanes.openSide(laneId);
  // A lane of a request with several can be pinned to the top of its request's lanes in the sidebar.
  const pinnable = !!request && request.lanes.length > 1;
  const own = canFork || canWheel || pinnable || (compact && ((canSide && !sideOpen) || canPause || !!stop));
  const pauseNow = () => void store.lanes.pause(laneId);
  // In a worker's strip the tab's ring already says it works: only a state that asks for the person shows here.
  const loud = state.tone === "needs-you" || state.tone === "failed";
  return (
    <>
      {/* The lane's state word is announced, politely and once, when it changes (it finished, it asks, it paused). */}
      <span role="status" className={`flex min-w-0 items-center gap-1.5 text-xs ${compact ? "" : "mr-1"}`}>
        {/* Paused draws the tree's own two bars, so the strip and the tree say it with one shape. */}
        {pause === "held" && !compact ? (
          <span className="flex items-center gap-1.5 text-fg-secondary"><StateGlyph kind="paused" /><span className="@max-[520px]:sr-only">{PAUSED}</span></span>
        ) : (!compact || loud) && <StatusDot {...state} {...(compact ? { word: undefined } : {})} wordClassName="@max-[520px]:sr-only" />}
        {compact && <span className="sr-only">{state.word}</span>}
        {!compact && clock && pause !== "held" && <span className="flex shrink-0 items-center gap-1.5 @max-[600px]:hidden"><span aria-hidden className="text-fg-tertiary">·</span><span className="text-fg-secondary"><Elapsed facts={clock} /></span></span>}
        {!compact && facts.cost && <span className="flex shrink-0 items-center gap-1.5 @max-[600px]:hidden"><span aria-hidden className="text-fg-tertiary">·</span><span className="font-mono text-[11px] text-fg-secondary tabular-nums">{facts.cost}</span></span>}
      </span>
      {!compact && canWheel && (
        <button type="button" className={ICON_BUTTON} aria-label="Terminal" title={`Terminal: your own shell in this agent’s copy (${shortcutText("terminal")})`} onClick={wheel}>
          <SquareTerminal size={15} />
        </button>
      )}
      {!compact && canSide && !sideOpen && (
        <button type="button" className={ICON_BUTTON} aria-label="Ask about this" title="Ask about this work without steering the agent" onClick={side}>
          <MessagesSquare size={15} />
        </button>
      )}
      {!compact && canPause && (
        <button type="button" className={ICON_BUTTON} aria-label="Pause" title={`Pause at the agent’s next step (${shortcutText("stopLane")})`} disabled={control?.pausing}
          onClick={pauseNow}>
          <Pause size={13} fill="currentColor" />
        </button>
      )}
      {stop && !compact && (
        <button type="button" className={ICON_BUTTON} aria-label={stop} title={stop} disabled={thread.stopping} onClick={() => void store.stop(laneId)}>
          <Square size={11} fill="currentColor" />
        </button>
      )}
      {(own || more) && (
        <Menu className="shrink-0" label={more ? "Request actions" : "Lane actions"} triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={16} />} place="below-right" width={more ? "w-72" : "w-64"}>
          {compact && stop && <MenuItem disabled={thread.stopping} onClick={() => void store.stop(laneId)}><Square size={11} fill="currentColor" />{stop}</MenuItem>}
          {compact && canPause && <MenuItem disabled={control?.pausing} onClick={pauseNow}><Pause size={12} fill="currentColor" />Pause<kbd className="ml-auto">{shortcutText("stopLane")}</kbd></MenuItem>}
          {canWheel && <MenuItem onClick={() => void store.openCopy(laneId, "editor")}><ExternalLink size={14} />Open in editor<kbd className="ml-auto">{shortcutText("openEditor")}</kbd></MenuItem>}
          {canWheel && <MenuItem onClick={() => void store.openCopy(laneId, "terminal")}><SquareTerminal size={14} />Open in the Terminal app</MenuItem>}
          {canWheel && <MenuItem onClick={() => void store.openCopy(laneId, "finder")}><Folder size={14} />Reveal in Finder</MenuItem>}
          {compact && canWheel && <MenuItem onClick={wheel}><SquareTerminal size={14} />Terminal<kbd className="ml-auto">{shortcutText("terminal")}</kbd></MenuItem>}
          {compact && canSide && !sideOpen && <MenuItem onClick={side}><MessagesSquare size={14} />Ask about this</MenuItem>}
          {pinnable && (
            <MenuItem onClick={() => store.pinLane(laneId)}>
              <Pin size={14} />{request!.lanes.find((each) => each.threadId === laneId)?.pinned ? "Unpin in the sidebar" : "Pin to top in the sidebar"}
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
    // At most about half the pane, scrolling beyond: in a stacked worker pane at 700 pt the dev server, preview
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

/** `terminal`: the cloud run has one this person may open. */
function outputTabs(thread: Thread, terminal: boolean): PaneTab<OutputTab>[] {
  // The browser is this computer's, for a lane whose copy is here.
  const names: OutputTab[] = thread.cloud ? ["Diff", "Activity", ...(terminal ? ["Terminal" as const] : []), "Raw"] : ["Diff", "Files", "Git", "Activity", "Terminal", "Browser", "Raw"];
  return names.map((name) => {
    const Icon = OUTPUT_ICONS[name];
    return { value: name, label: OUTPUT_WORD[name], icon: <Icon size={15} aria-hidden />, ...(name === "Raw" ? { title: `Raw (${shortcutText("rawView")})` } : name === "Terminal" ? { title: `Terminal (${shortcutText("terminal")})` } : {}) };
  });
}

/** Hides a single agent's right panel (its strip's last control) or shows it again (the conversation's strip, while
 * the panel is away). One switch for the window; ⌘\, the palette and Terminal show the panel too. */
export function PanelToggle() {
  const [state, store] = useStore();
  const hidden = useSyncExternalStore(rightPanel.subscribe, rightPanel.hidden);
  // Hiding the panel during a review of its diff leaves the review first (the review is drawn in the panel).
  const toggle = () => {
    if (!hidden && state.view.kind === "thread" && state.view.review) store.closeReview();
    rightPanel.toggle();
  };
  const word = hidden ? "Show the agent’s work" : "Hide the agent’s work";
  return (
    <button type="button" className={ICON_BUTTON} aria-label={word} title={word} aria-expanded={!hidden} onClick={toggle}>
      {hidden ? <PanelRightOpen size={15} aria-hidden /> : <PanelRightClose size={15} aria-hidden />}
    </button>
  );
}

/** A cloud run’s Terminal that isn’t offered any more gives its place to the run’s first view. */
const shownTab = (tab: OutputTab, cloud: boolean, terminal: boolean): OutputTab => (cloud && tab === "Terminal" && !terminal ? defaultTab(true) : tab);

function chooseOutput(store: ReturnType<typeof useStore>[1], thread: Thread, name: OutputTab) {
  laneView.setTab(thread.id, name);
  if (thread.cloud) store.outputTab(name === "Diff" ? "diff" : "terminal");
}

/** A request with one agent, Split: the right panel is the agent's work at full height, its views as icons at the
 * top (Changes, Activity, Terminal, Raw) and the control that hides the panel at its
 * right edge. Its conversation is the left pane's, never printed twice. Changes starts with the branch and Review
 * (an agent's change is published only through Review); review mode opens Changes. An open
 * side chat takes the lower part of this pane. `trailing` is the window's own controls when this strip ends the top
 * row. */
export function WorkPane({ laneId, review = false, gone = false, big = false, branch = null, onReview, trailing }: {
  laneId: string; review?: boolean; gone?: boolean;
  /** Big terminal: the pane fills the work area on its terminal. */
  big?: boolean;
  /** The copy’s current branch or the published branch (`laneBranch`). */
  branch?: string | null;
  /** The request's Review (or its pull request), shown at the top of Changes; absent while reviewing or with nothing to review. */
  onReview?: { label: string; run: () => void };
  trailing?: ReactNode;
}) {
  const [, store] = useStore();
  useSyncExternalStore(laneView.subscribe, laneView.version);
  const lane = useLane(laneId, gone);
  const terminal = useCloudTerminal(lane?.thread.cloud);
  if (!lane) return null;
  const { thread, facts, isCloud, sideOpen } = lane;
  const tab = review && !isCloud ? "Diff" : big ? "Terminal" : shownTab(laneView.tab(laneId, defaultTab(isCloud)), isCloud, terminal);
  // One agent's lane is named after its agent, which says nothing about the copy: its request's title does.
  const laneName = lane.request && oneAgent(lane.request) ? requestTitle(lane.request) : lane.request?.lanes.find((item) => item.threadId === laneId)?.name;
  const body = <OutputBody thread={thread} tab={tab} gone={gone} branch={branch} review={review} onReview={onReview} big={big} name={laneName} />;
  return (
    <section className="@container flex h-full flex-col" aria-label={`${facts.agent}’s work`}>
      <PaneTabs label={`${facts.agent}’s work`} tabs={outputTabs(thread, terminal)} value={tab}
        onChange={(name) => { if (big) laneView.leaveBig(); chooseOutput(store, thread, name); }}
        icons drag trailing={<>
          {trailing}
          {trailing && !big && <span aria-hidden="true" className="mx-1 h-4 w-px bg-hairline" />}
          {!big && <PanelToggle />}
        </>} />
      {sideOpen ? (
        // While the side chat is open it takes the larger share (its own remembered proportion), so its question and
        // answer aren't cramped; closing it gives the work its whole height again.
        <div className="min-h-0 flex-1">
          <Split key="side" direction="vertical" label="Resize the agent’s work and side chat" name="vertical-side" initialSize={36} minSizes={[18, 40]}>
            {body}
            <SideChatSheet key={laneId} thread={laneId} agent={facts.agent} />
          </Split>
        </div>
      ) : body}
    </section>
  );
}

/** A worker of a plan, Split: its own strip ([mark, ring, name], then its work as tabs), its own conversation and its
 * own composer. Choosing a work tab replaces the conversation; the name tab brings it back. ⌘\ and the palette's
 * "Show diff/activity/terminal" change the lane's output tab, which brings this pane to that tab. */
export function WorkerPane({ request, lane: laneRef, composerLabel, close, top = false, trailing }: {
  request: Request; lane: Lane;
  /** The composer's accessible name: "Message to the agent" for the followed lane, "Message to <name>" below it. */
  composerLabel: string;
  /** Present: this pane can be closed (the second pane; the followed one stays). */
  close?: { label: string; run: () => void };
  /** The strip is the window's top row. */
  top?: boolean;
  trailing?: ReactNode;
}) {
  const [, store] = useStore();
  useSyncExternalStore(laneView.subscribe, laneView.version);
  const laneId = laneRef.threadId;
  const gone = !!laneRef.gone;
  const lane = useLane(laneId, gone);
  const terminal = useCloudTerminal(lane?.thread.cloud);
  const output = lane ? shownTab(laneView.tab(laneId, defaultTab(lane.isCloud)), lane.isCloud, terminal) : "Diff";
  const asks = laneView.asks(laneId);
  // The conversation shows while the lane's output tab is the one it was, and nothing asked for a view, since the name
  // tab was chosen: any ask (a tab here, ⌘\, the palette, Run again or a run action, even for the tab it has) shows the
  // output. A tab set before this pane opened opens on it.
  const [chatAt, setChatAt] = useState<{ tab: OutputTab; asks: number } | null>(() => (lane && output !== defaultTab(lane.isCloud) ? null : { tab: output, asks }));
  if (!lane) return null;
  const { thread, facts, sideOpen } = lane;
  const chat = chatAt?.tab === output && chatAt.asks === asks;
  // One tab (the worker: its mark, its ring, its name, close) and one switch for what the pane shows: its conversation,
  // or its diff, activity, terminal or raw output. The strip stays as calm as a conversation's.
  const tabs: PaneTab<"chat">[] = [
    { value: "chat", label: laneRef.name, icon: <ProductMark kind={facts.agentKind ?? ""} size={14} />, busy: laneWorking(facts, lane.pause === "held"), title: `${laneRef.name} · ${facts.agent}`, ...(close ? { close } : {}) },
  ];
  const views = outputTabs(thread, terminal);
  const ShownIcon = chat ? MessageSquareText : OUTPUT_ICONS[output];
  const shownWord = chat ? "Conversation" : OUTPUT_WORD[output];
  const conversation = (
    <div className="relative flex h-full min-h-0 flex-col" data-find-scope="">
      <LaneNotices laneId={laneId} gone={gone} />
      <LaneFindBar items={thread.items} lane />
      <Stream>
        <ol className="pt-3 pb-4 leading-5 wrap-anywhere">
          <EarlierItems thread={thread.id} />
          <Events items={thread.items} active={facts.active} lane agent={facts.agentKind ?? undefined} />
        </ol>
      </Stream>
      <LaneComposer request={request} followed={laneRef} label={composerLabel} />
    </div>
  );
  return (
    <section className="@container flex h-full min-h-0 flex-col" aria-label={`${laneRef.name}, ${facts.agent}`}>
      <PaneTabs label={`${laneRef.name}’s views`} tabs={tabs} value="chat" drag={top}
        onChange={() => setChatAt({ tab: output, asks })}
        trailing={<>
          <Menu className="shrink-0" label={`Show in ${laneRef.name}’s pane: ${shownWord}`} triggerClassName={ICON_TRIGGER}
            trigger={<ShownIcon size={15} aria-hidden />} place="below-right" width="w-48">
            <MenuItem aria-current={chat || undefined} onClick={() => setChatAt({ tab: output, asks })}>
              <MessageSquareText size={14} aria-hidden />Conversation{chat && <Check size={14} aria-hidden className="ml-auto" />}
            </MenuItem>
            {views.map((view) => (
              <MenuItem key={view.value} aria-current={(!chat && output === view.value) || undefined}
                onClick={() => { setChatAt(null); chooseOutput(store, thread, view.value); }}>
                {view.icon}{view.label}{!chat && output === view.value && <Check size={14} aria-hidden className="ml-auto" />}
              </MenuItem>
            ))}
          </Menu>
          <LaneActions laneId={laneId} gone={gone} compact />
          {trailing && <><span aria-hidden="true" className="mx-1 h-4 w-px bg-hairline" />{trailing}</>}
        </>} />
      <div className="min-h-0 flex-1">
        {chat && sideOpen ? (
          <Split key="side" direction="vertical" label="Resize agent events and side chat" name="vertical-side" initialSize={36} minSizes={[18, 40]}>
            {conversation}
            <SideChatSheet key={laneId} thread={laneId} agent={facts.agent} />
          </Split>
        ) : chat ? conversation : <OutputBody thread={thread} tab={output} gone={gone} branch={laneBranch(request, laneRef)} name={laneRef.name} />}
      </div>
    </section>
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
    if (!request) return { error: "This lane has no composer to add it to." };
    const added = addQuote(current.drafts[request.id]?.[thread.id] ?? "", selection, title, QUEUED_TEXT_LIMIT);
    if ("error" in added) return added;
    store.editDraft(request.id, thread.id, added.text);
    return { done: big ? "Added to your message. Leave big terminal to send it." : "Added to your message." };
  };
  const tools = thread.items.filter((item) => item.kind === "tool");
  const head = <ChangesHead thread={thread} branch={branch} onReview={review ? undefined : onReview} />;
  return (
    <section className="@container flex h-full min-h-0 flex-col" aria-label="Lane output">
      {tab === "Files" ? <FilesPanel key={thread.id} thread={thread} gone={gone} />
        : tab === "Git" ? <GitPanel key={thread.id} thread={thread} gone={gone} active={!!facts.active} />
        : gone && (tab === "Diff" || tab === "Terminal" || tab === "Browser") ? (
        <Empty>This lane’s copy of the project isn’t on {THIS_HOST.inSentence} any more, so its changes and terminal are gone too.</Empty>
      ) : tab === "Raw" ? <RawView thread={thread} /> : tab === "Browser" && !thread.cloud ? (
        <ErrorBoundary scope="pane" what="The browser">
          <Suspense fallback={<Empty>Loading the browser…</Empty>}>
            <BrowserPane thread={thread.id} agent={facts.agent} />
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
