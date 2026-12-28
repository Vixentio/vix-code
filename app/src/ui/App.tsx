import { Button, ICON_TRIGGER, Menu, MenuItem, PaneTabs, useWindow, type PaneTab } from "@vixentio/ui";
import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { AppWindow, ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, Ellipsis, FileDiff, FolderPlus, Globe, PanelLeft, Plus, RefreshCw, Server, SquarePen, SquareTerminal } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import appIcon from "../../../src-tauri/icons/32x32.png";
import { BROWSER_WORDS, shownTab, tabName } from "../model/browser.ts";
import { mergePlace } from "../model/mergeRequest.ts";
import { cloudReviewLanes, reviewable } from "../model/publication.ts";
import { raceComparable } from "../model/race.ts";
import { oneAgent } from "../model/coordinator.ts";
import { exchangeNow } from "../model/exchange.ts";
import { oneChange } from "../model/oneChange.ts";
import { afterWork, baseBranch, canWaitForBase } from "../model/baseSync.ts";
import { syncsBaseHere } from "../model/engineFeatures.ts";
import { stoppable } from "../model/finish.ts";
import { stands, visiblePublication, type Request } from "../model/request.ts";
import { shareProblem } from "../model/shareSession.ts";
import { hostedHere, opensWebInPage, teamRequestPage } from "../model/teamRequest.ts";
import { currentWork } from "../model/work.ts";
import { ago } from "../model/words.ts";
import { failureAdvice, failureTitle, words } from "../startFailure.ts";
import type { Startup } from "../startup.ts";
import { useComfort } from "../comfortStore.ts";
import { type State, type Store, type View } from "../store.ts";
import { HostedLane, HostNotice } from "./HostRequestCard.tsx";
import { NeedsYou } from "./NeedsYou.tsx";
import { Bots } from "./Bots.tsx";
import { BotHome } from "./BotHome.tsx";
import { NewBotSheet } from "./NewBotSheet.tsx";
import { ScheduledSheet } from "./ScheduledSheet.tsx";
import { Usage } from "./Usage.tsx";
import { Elsewhere } from "./Elsewhere.tsx";
import { useWindows } from "./useWindows.ts";
import { FollowItems } from "./Follow.tsx";
import { workOfRequest } from "../model/follow.ts";
import { WindowItem } from "./WindowItem.tsx";
import { pageOf } from "../windowStore.ts";
import { MemoryPage } from "./MemoryPage.tsx";
import { TasksPage } from "./TasksPage.tsx";
import { MergeRequestPage } from "./MergeRequestPage.tsx";
import { PullRequestPage } from "./PullRequestPage.tsx";
import { AutomationsPage } from "./AutomationsPage.tsx";
import { MoveConsent } from "./Move.tsx";
import { AgentPanel, LaneActions, LaneNotices, WorkToggle } from "./AgentPane.tsx";
import { RequestPanel, TasksToggle } from "./RequestPanel.tsx";
import { rightPanel } from "./rightPanel.ts";
import { CAN_REACH_MACHINES, closeProjectTerminal, newProjectTerminal } from "../terminal/actions.ts";
import { laneView } from "../terminal/laneView.ts";
import { cloudTerminals } from "./useCloudTerminal.ts";
import { machineStore, terminalSessions } from "../terminal/live.ts";
import { startRemotes } from "../remote/live.ts";
import { addQuote } from "../terminal/quote.ts";
import { TITLE_LIMIT } from "../terminal/sessions.ts";
import { QUEUED_TEXT_LIMIT } from "../model/queue.ts";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { projectOfTerminal } from "./palette/items.ts";
import type { QuoteInto } from "./TerminalPane.tsx";
import { Brand } from "./Brand.tsx";
import { NewProjectSheet } from "./NewProjectSheet.tsx";
import { NewRequest } from "./NewRequest.tsx";
import { Palette } from "./palette/Palette.tsx";
import { useCommands } from "./palette/useCommands.ts";
import { CopyLinkItem } from "./CopyLink.tsx";
import { GoalMenuItems } from "./GoalLinks.tsx";
import { GoalPage } from "./GoalPage.tsx";
import { GoalSheet } from "./GoalSheet.tsx";
import { SharePage } from "./SharePage.tsx";
import { SessionPage } from "./SessionPage.tsx";
import { SessionSearch } from "./SessionSearch.tsx";
import { ShareSession } from "./ShareSession.tsx";
import { TeamPages, TeamPageView } from "./TeamPages.tsx";
import { RemoveProject } from "./RemoveProject.tsx";
import { RemoveRequest } from "./RemoveRequest.tsx";
import { RenameRequest } from "./RenameRequest.tsx";
import { RequestNotes } from "./RequestNotes.tsx";
import { MessageAll } from "./MessageAll.tsx";
import { messagesHere, offersLaneMessages } from "../model/laneMessages.ts";
import { offersMessageAll } from "../model/messageAll.ts";
import { ArchiveSheet } from "./Workspace.tsx";
import { ForkSheet } from "./ForkSheet.tsx";
import { MachinesSheet } from "./MachinesSheet.tsx";
import { MachinePage, RemoteRequestPage, RemoteSheet } from "./RemotePages.tsx";
import { SavedCommandRows, SavedCommands } from "./SavedCommands.tsx";
import { RestartEngine } from "./RestartEngine.tsx";
import { RaceCompare } from "./RaceCompare.tsx";
import { Review } from "./Review.tsx";
import { CloudReview } from "./CloudReview.tsx";
import { InvitationNotice } from "./InvitationNotice.tsx";
import { Settings } from "./Settings.tsx";
import { shortcutText } from "./shortcuts.ts";
import { ShortcutsSheet } from "./ShortcutsSheet.tsx";
import { Sidebar, StatusBar } from "./Sidebar.tsx";
import { FirstRun } from "./onboarding/FirstRun.tsx";
import { SignIn } from "./SignIn.tsx";
import { Split } from "./Split.tsx";
import { People } from "./Team.tsx";
import { leaveSettings, settingsSection } from "./settingsNav.ts";
import { TeamRequest } from "./TeamRequest.tsx";
import { ThreadView } from "./ThreadView.tsx";
import { WorkView } from "./WorkView.tsx";
import { laneFacts, laneWorking, requestSpend, requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";
import "./split.css";

// xterm.js loads only when someone opens a terminal.
const TerminalPage = lazy(() => import("./TerminalPage.tsx"));
const BrowserPage = lazy(() => import("./BrowserPage.tsx"));

export function App({ startup }: { startup: Startup }) {
  const [state] = useStore();
  return <>
    <link rel="icon" href={appIcon} />
    {startup.kind === "ready" && state.loaded ? <Workbench /> : <Starting startup={startup} />}
  </>;
}

/** Before the core and the engine answer: the product's mark and name, and one quiet word that shows only when the
 *  wait is long enough to notice (on a good day this screen is gone before it appears). A long wait names what it waits
 *  for and offers Try again; a failure says what went wrong, with the details folded away. */
function Starting({ startup }: { startup: Startup }) {
  return (
    <main data-tauri-drag-region className="flex h-full flex-col items-center justify-center overflow-auto bg-surface-content px-8 py-10 text-center">
      <Brand />
      {startup.kind === "failed" ? (
        <div role="alert" className="mt-8 max-w-md space-y-2">
          <h1 className="title-section">{failureTitle}</h1>
          <p className="text-fg-secondary">{failureAdvice}</p>
        </div>
      ) : (
        <p role="status" className="mt-5 text-xs text-fg-tertiary opacity-0 animate-vx-appear">
          {startup.kind === "waiting" ? startup.message : "Starting…"}
        </p>
      )}
      {(startup.kind === "waiting" || startup.kind === "failed") && (
        <Button variant="primary" className="mt-6" onClick={() => window.location.reload()}>Try again</Button>
      )}
      {startup.kind === "failed" && (
        <details className="mt-6 max-w-xl text-xs text-fg-tertiary">
          <summary>Technical details</summary>
          <code className="selectable mt-1 block whitespace-pre-wrap break-words">{words(startup.error)}</code>
        </details>
      )}
    </main>
  );
}

/** The work area: all of the main window, or (without the sidebar and the tabs) one page in a window of its
 *  own (ExtraWindow.tsx). */
export function Workbench() {
  const [state, store] = useStore();
  const { windows, own, over, holder } = useWindows();
  const comfort = useComfort();
  const win = useWindow();
  // Another account, or none: what the last one's cloud terminals printed goes with it.
  const person = state.account?.userId ?? null;
  const before = useRef(person);
  useEffect(() => {
    if (before.current !== person) cloudTerminals.reset();
    before.current = person;
  }, [person]);
  const [viewportWidth, setViewportWidth] = useState(() => win.innerWidth ?? 1440);
  useEffect(() => {
    const onResize = () => setViewportWidth(win.innerWidth);
    win.addEventListener("resize", onResize);
    return () => win.removeEventListener("resize", onResize);
  }, [win]);
  // Logical width after window zoom: at 1024 px and 150% zoom this is ~683 px, so panels fold cleanly instead of
  // overlapping or cutting words and buttons.
  const compact = viewportWidth / (comfort.settings.zoom / 100) < 820;
  const [hidden, setHidden] = useState(() => compact);
  const prevCompact = useRef(compact);
  useEffect(() => {
    if (compact !== prevCompact.current) {
      prevCompact.current = compact;
      if (compact) setHidden(true);
      else rightPanel.roomy();
    }
  }, [compact]);
  // Settings is a full page (the sidebar steps aside for its own column); leaving it goes back to the view before.
  const settings = settingsSection(state.view);
  const beforeSettings = useRef<View | null>(null);
  if (!settings) beforeSettings.current = state.view;
  const closeSettings = useCallback(() => store.show(leaveSettings(beforeSettings.current, store.get().requests)), [store]);
  const shown = !own && !hidden && !settings;
  // The page this window would show is in a window of its own: said in its place, and drawn there only.
  const held = holder(state.view);
  const signedIn = state.account !== null && (state.account.signedIn || state.localOnly);
  const request = signedIn && !held && state.view.kind === "thread" ? state.requests[state.view.id] : undefined;
  const showSidebar = useCallback(() => {
    setHidden(false);
    if (settingsSection(store.get().view)) closeSettings();
  }, [store, closeSettings]);
  const commands = useCommands({ sidebarHidden: hidden, setSidebarHidden: setHidden, showSidebar });
  // The project terminals: those of the last run once the window opens, and every change after (terminal/sessions.ts).
  useEffect(() => {
    if (!signedIn || own) return;
    const sync = () => store.setTerminalPages(terminalSessions.pages());
    void terminalSessions.loadPages();
    void machineStore.load();
    startRemotes();
    sync();
    return terminalSessions.subscribe(sync);
  }, [signedIn, store, own]);
  // One that's added again has the terminals it had.
  const projectIds = state.projects.map(({ id }) => id).join();
  useEffect(() => { if (signedIn && !own && projectIds) void terminalSessions.readPages(); }, [projectIds]);
  // On the right (rightPanel.ts): several agents' tasks, or one agent's own page in their place, which follows the agent followed.
  useSyncExternalStore(rightPanel.subscribe, rightPanel.version);
  const panelOpen = !!request && rightPanel.isOpen(request.lanes);
  const followed = request?.followed;
  const planning = request?.phase === "planning" ? request.id : null;
  useEffect(() => { if (planning) rightPanel.planning(planning); }, [planning]);
  useEffect(() => { if (panelOpen && followed) rightPanel.open(followed); }, [panelOpen, followed]);
  const bigLane = useSyncExternalStore(laneView.subscribe, laneView.bigLane);

  // Leaving a review of the agent's own diff leaves the review, which is drawn in the panel; the agent's row (or Work)
  // has the keys again.
  const closePanel = useCallback(() => {
    if (!request) return;
    if (state.view.kind === "thread" && state.view.review) store.closeReview();
    rightPanel.close(request.lanes);
    // Back to the tasks it opened over, where there's room for them beside the conversation.
    if (!compact && !oneAgent(request)) rightPanel.show(request.id);
    win.requestAnimationFrame(() => win.document.querySelector<HTMLElement>(`[data-agent-row="${request.followed}"]`)?.focus());
  }, [request, state.view, store, win, compact]);
  // Esc closes it, from anywhere but a field (where Esc leaves the field first), a menu or a sheet (a closed menu keeps its
  // items in the page).
  useEffect(() => {
    if (!panelOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || laneView.bigLane()) return;
      const at = event.target instanceof win.HTMLElement ? event.target : null;
      if (at?.closest("input, textarea, select, [contenteditable], [data-code-editor]") || [...win.document.querySelectorAll("[aria-modal='true'], [role='menu'], [role='listbox'], [role='dialog']")].some((layer) => layer.checkVisibility())) return;
      event.preventDefault();
      closePanel();
    };
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  }, [panelOpen, closePanel, win]);

  if (state.account === null) return <div className="h-full bg-surface-content" data-tauri-drag-region />;
  if (state.setup && !own) return <FirstRun />;
  if (!state.account.signedIn && !state.localOnly) return <SignIn />;
  const lane = request?.lanes.find((item) => item.threadId === request.followed);
  const thread = lane?.thread;
  const shared = state.view.kind === "shared" ? currentWork(state.work.items, state.view.item) : null;
  const work = state.view.kind === "work" && state.account.signedIn;
  const view = state.view;
  // While another tab of the strip is in front, the page it stands beside: its tab in the strip, and where the strip goes back to.
  const page = own ? state.view : store.besideTabs();
  const pageRequest = page.kind === "thread" ? state.requests[page.id] : undefined;
  const hosted = page.kind === "hosted" ? state.host.live.tasks.find(task => task.id === page.id) : undefined;
  const goal = page.kind === "goal" ? state.goals.list.find((each) => each.id === page.id) : undefined;
  const ownTerminal = own && page.kind === "terminal" ? state.terminalPages.find((each) => each.id === page.id) : undefined;
  const hostTitle = ownTerminal ? ownTerminal.title : page.kind === "goal" ? goal?.name ?? "Goal" : page.kind === "hosting" || page.kind === "settings" ? "Settings" : page.kind === "asks" ? "Needs you" :
    page.kind === "tasks" ? "Tasks" : page.kind === "pull" ? mergePlace(page.url) ? "Merge request" : "Pull request" : page.kind === "automations" ? "Automations" : page.kind === "bots" || page.kind === "bot" ? "Bots" : page.kind === "usage" ? "Usage" : page.kind === "search" || page.kind === "session" ? "Search" : page.kind === "memory" ? "Memory" : page.kind === "machine" || page.kind === "remote" ? machineStore.machine(page.kind === "machine" ? page.id : page.machine)?.address.host ?? "Another machine" : page.kind === "pages" || page.kind === "page" ? "Team pages" :
    page.kind === "hosted" ? hosted?.title || "Hosted run" : null;
  // A lane no longer on this Mac has no diff to review here.
  const facts = thread && !lane?.gone ? laneFacts(thread) : null;
  // With everything reverted, an open Review stays to say so and to undo it.
  const publication = request && (visiblePublication(request) ??
    (request.lanes.some((each) => state.checkpoints[each.threadId]?.turns?.reverted?.length) ? request.publication : undefined));
  // A cloud lane holding its result (or published) has its own Review: the server's change and its Publish.
  const cloudReview = !publication && !!request && cloudReviewLanes(request).length > 0;
  // An undecided race reviews as Compare: its lanes side by side, and a pick (model/race.ts).
  const comparing = !!request && raceComparable(request);
  const review = view.kind === "thread" && !!view.review && !!(publication || facts?.hasDiff || cloudReview || comparing);
  const canReview = request && (reviewable(request) || !!publication || cloudReview || comparing);
  const spend = request ? requestSpend(request) : null;

  // The window's top row is the panes' strips (no title bar over the work area): the app menu and the sidebar switch
  // head the rail's and sidebar's column, or the first strip while the sidebar is hidden (or steps aside for Tasks and
  // Automations), after the traffic lights' room.
  const appControls = <AppControls hidden={!shown} toggle={!settings} onToggle={() => setHidden(!hidden)} />;
  // An extra window has neither: only the traffic lights' room.
  const leading = own ? <div data-tauri-drag-region="deep" className="w-[84px] shrink-0 border-r border-hairline bg-surface-chrome" />
    : shown ? undefined : appControls;
  // The strips' "+": New request, with the caret in its field (on New request itself, only the caret).
  const openNewRequest = () => {
    store.show({ kind: "new" });
    win.requestAnimationFrame(() => win.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Request"]')?.focus());
  };
  // The strip's other tabs: a terminal each, in a project's own folder, then the browser tabs. The + keeps doing New request at once; the arrow
  // beside it says what else a tab can be.
  const openWindow = (each: View) => <WindowItem view={each} />;
  const terminalTabs: PaneTab<string>[] = own ? [] : state.terminalPages.filter((item) => !holder({ kind: "terminal", id: item.id })).map((item) => ({
    value: `terminal:${item.id}`, label: item.title, icon: item.machine ? <Server size={14} aria-hidden /> : <SquareTerminal size={14} aria-hidden />,
    title: `Terminal ${item.machine ? `on ${machineStore.machine(item.machine)?.address.host ?? "another machine"}` : `in ${state.projects.find((project) => project.id === item.project)?.root ?? "a project folder"}`}. Double-click to rename.`,
    close: { label: `Close ${item.title}`, run: () => void closeProjectTerminal(store, item.id) },
    rename: { label: "Tab name", limit: TITLE_LIMIT, run: (name) => void terminalSessions.renamePage(item.id, name) },
    menu: <>
      {openWindow({ kind: "terminal", id: item.id })}
      <MenuItem onClick={() => void closeProjectTerminal(store, item.id)}>Close terminal</MenuItem>
    </>,
  }));
  const browserTabs: PaneTab<string>[] = own ? [] : state.browser.pages.map((id) => {
    const tab = shownTab(state.browser.lanes[id]);
    const name = tab ? tabName(tab) : "New tab";
    const close = () => void store.browser.closePage(id);
    return {
      value: `browser:${id}`, label: name, icon: <Globe size={14} aria-hidden />, title: tab?.url || name, close: { label: `Close ${name}`, run: close },
      menu: <>
        {tab && <MenuItem onClick={() => void store.browser.popOutPage(id)}>{BROWSER_WORDS.popOut}</MenuItem>}
        <MenuItem onClick={close}>Close tab</MenuItem>
      </>,
    };
  });
  const otherTabs = [...terminalTabs, ...browserTabs];
  const chooseTab = (value: string) => {
    const [, kind, id] = /^(terminal|browser):(.*)$/.exec(value) ?? [];
    store.show(id ? { kind: kind as "terminal" | "browser", id } : page);
  };
  // Review, Compare and a panel alone in the window draw its top row themselves, with these tabs after their own.
  const beside = { tabs: otherTabs, choose: chooseTab };
  const newTab = own ? undefined : (
    <Menu label="New tab" className="mx-1 flex shrink-0 items-center" width="w-64" trigger={<Plus size={15} aria-hidden />} triggerClassName={ICON_TRIGGER}>
      <MenuItem onClick={openNewRequest}><SquarePen size={14} aria-hidden />New request<kbd className="ml-auto">{shortcutText("newRequest")}</kbd></MenuItem>
      <MenuItem onClick={() => void newProjectTerminal(store, projectOfTerminal(state))}>
        <SquareTerminal size={14} aria-hidden /><span className="shrink-0">New terminal</span>
        <span className="min-w-0 truncate text-xs text-fg-tertiary">{state.projects.find((project) => project.id === projectOfTerminal(state))?.name}</span>
        <kbd className="ml-auto">{shortcutText("newTerminal")}</kbd>
      </MenuItem>
      {state.browser.support?.available && (
        <MenuItem onClick={() => store.browser.newPage()}><Globe size={14} aria-hidden />New browser tab<kbd className="ml-auto">{shortcutText("newBrowserTab")}</kbd></MenuItem>
      )}
      {CAN_REACH_MACHINES && <MenuItem onClick={() => machineStore.show(true)}><Server size={14} aria-hidden />Terminal on another machine…</MenuItem>}
      <SavedCommandRows />
    </Menu>
  );
  // A coordinated request leads with the coordinator's words even with one lane: its lanes open beside them.
  const single = !!request && oneAgent(request);
  // The agent's own page is on the right, or in the conversation's place where there's no room for both. A review of its
  // own diff is drawn in it, so a review shows it however it was opened.
  const panel = !!lane && (panelOpen || review);
  // Several agents: their tasks stand there otherwise.
  const several = !!request && !single && stands(request) && request.lanes.length > 0;
  const listed = several && !panel && rightPanel.isListed(request.id, compact);
  // Hidden and shown from the same corner, so the keys stay there.
  const showList = (show: boolean) => {
    if (!request) return;
    if (show) rightPanel.show(request.id); else rightPanel.hide(request.id);
    win.requestAnimationFrame(() => win.document.querySelector<HTMLElement>(show ? "[data-panel-hide]" : "[data-panel-show]")?.focus());
  };
  // Big terminal: the followed lane's terminal fills the work area (the conversation steps aside).
  const big = !!thread && bigLane === thread.id && !thread.cloud && !lane?.gone && !review;
  const openReview = request && (canReview || facts?.hasDiff) ? () => {
    if (canReview) return void store.review(request.id);
    // Review of the agent's own diff is drawn in its panel, so the panel opens.
    if (lane) rightPanel.open(lane.threadId);
    store.show({ kind: "thread", id: request.id, review: true });
  } : null;
  const reviewWord = request?.publication?.pullRequest ? "Pull request" : comparing ? "Compare" : "Review";
  // Review and the request's menu end the conversation's strip. Finished work has its Review in the conversation
  // (ChangeLine), so the strip leaves it out.
  const changeShown = !!request && !request.publication?.pullRequest && (!!oneChange(request) || exchangeNow(request) > 0);
  const actions = (withReview: boolean, menu = true) => request && <>
    {state.team && <People key={"people:" + state.team.work} request={request} />}
    {spend && <span className="shrink-0 px-1 font-mono text-[11px] text-fg-secondary tabular-nums" title="What this request's cloud runs have used, of their caps">{spend}</span>}
    {(review || (withReview && openReview && !changeShown)) && (
      <Button variant="plain" title={review ? "Back to the thread" : undefined} onClick={() => (review ? store.closeReview() : openReview?.())}>
        {review ? <><ArrowLeft size={14} /><span className="@max-[520px]:sr-only">Thread</span></> : <><FileDiff size={14} /><span className="@max-[520px]:sr-only">{reviewWord}</span></>}
      </Button>
    )}
    {menu && <RequestMenu key={request.id} request={request} />}
  </>;
  const windowActions = actions(true);
  // A request's own tab: its name, and a turning ring while it works behind another tab.
  const requestTab = (item: Request) => {
    const one = oneAgent(item) ? item.lanes.find((each) => each.threadId === item.followed)?.thread : undefined;
    return {
      label: requestTitle(item), title: requestTitle(item),
      busy: (view.kind === "terminal" || view.kind === "browser") && (one ? laneWorking(laneFacts(one), state.laneControls[one.id]?.pause === "held") : item.phase === "planning"),
      menu: own ? undefined : openWindow({ kind: "thread", id: item.id }),
    };
  };
  // One agent's request has one menu: the request's actions follow its agent's in the conversation's strip.
  const requestItems = request && single && thread && lane ? <RequestItems request={request} /> : undefined;
  const conversationHeader = request && <>
    <PaneTabs label={otherTabs.length ? "Tabs" : "Conversation"} value="conversation" onChange={chooseTab} drag leading={leading} addMenu={newTab}
      tabs={[{ value: "conversation", ...requestTab(request) }, ...otherTabs]}
      trailing={<>
        {single && thread && lane && <LaneActions laneId={thread.id} gone={!!lane.gone} more={requestItems} />}
        {actions(true, !requestItems)}
        {single && thread && lane && !panel && <WorkToggle lane={lane} />}
        {several && !panel && !listed && <TasksToggle request={request} onShow={() => showList(true)} />}
      </>} />
    {single && thread && lane && <LaneNotices laneId={thread.id} gone={!!lane.gone} />}
  </>;
  // Without a sidebar's room, one agent's page takes the conversation's place, and Close goes back.
  const agentPanel = request && lane && (
    <AgentPanel key={lane.threadId} request={request} lane={lane} review={review} big={big}
      leading={big || compact ? leading : undefined} beside={big || compact ? beside : undefined} onReview={openReview ? { label: reviewWord, run: openReview } : undefined}
      onClose={big ? () => laneView.leaveBig() : closePanel} />
  );
  const requestPanel = listed && (
    <RequestPanel key={request.id} request={request} onHide={() => showList(false)} leading={compact ? leading : undefined} beside={compact ? beside : undefined}
      onReview={openReview ? { label: reviewWord, run: openReview } : undefined} />
  );
  const viewTitle = request ? requestTitle(request) : pageRequest ? requestTitle(pageRequest) : hostTitle ?? shared?.title ?? (work ? "Team work" : "New request");

  return (
    <div className="split flex h-full flex-col bg-surface-chrome tabular-nums">
      <div className="flex min-h-0 flex-1">
        {/* An extra window is one page: no sidebar. Its top row holds the traffic lights and the sidebar's switch, which
            start the first strip while the sidebar is away. */}
        {!own && <div className={`${shown ? "flex" : "hidden"} min-h-0 shrink-0 flex-col`}>
          {shown && appControls}
          <div className="flex min-h-0 flex-1">
            <Sidebar hidden={!shown} onSearch={() => commands.context.ui.openPalette()} onShortcuts={() => commands.context.ui.openShortcuts?.()} />
          </div>
        </div>}
        <main className="flex min-w-0 flex-1 flex-col bg-surface-content">
          {/* A request and Team work have their name only in their strip; the page's heading says it too. */}
          {request ? <h1 className="sr-only">{requestTitle(request)}</h1> : work && !shared && <h1 className="sr-only">Team work</h1>}
          {/* A bot's page draws its own strips (its conversation, its panel), which are the top row; with the sidebar
              hidden this strip stays, as it carries the app's controls. */}
          {/* Review's and a bot's own strips are the top row (they carry the app's controls and the request's). */}
          {/* Settings draws its own column and strip ("Settings › page", close). */}
          {(!request || (review && !publication && !cloudReview && !comparing)) && !(view.kind === "bot" && shown) && !settings && (
            <ViewStrip leading={leading} title={viewTitle} context={request?.projectName ?? shared?.projectName}
              tabs={request ? undefined : { others: otherTabs, value: view.kind === "terminal" || view.kind === "browser" ? `${view.kind}:${view.id}` : "page", onChange: chooseTab,
                own: pageRequest ? requestTab(pageRequest) : { label: viewTitle, title: viewTitle } }}
              add={!own && !request && !shared && (view.kind === "terminal" || view.kind === "browser" || (!hostTitle && !work)) ? newTab : undefined}>
              {request ? windowActions : <>
                {!own && !held && pageOf(view) && windows?.supported() && (
                  <Tooltip shortcut={shortcutText("openWindow")}><button type="button" className={ICON_TRIGGER} aria-label="Open in new window"
                    onClick={() => void windows.open(view)}><AppWindow size={15} aria-hidden /></button></Tooltip>
                )}
                {shared && <>
                  <Button variant="plain" onClick={() => store.show({ kind: "work" })}><ArrowLeft size={14} />Team work</Button>
                  {!opensWebInPage(teamRequestPage(shared, state.team, hostedHere(state.host.live.tasks, shared.id))) &&
                    <Button variant="plain" onClick={() => void store.openOnWeb(shared.id)}><Globe size={14} />Open on the web</Button>}
                  {state.follows.levels[shared.id.toLowerCase()] && !state.follows.unavailable && (
                    <Menu label="Request actions" triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={16} />} place="below-right" width="w-48">
                      <FollowItems work={shared.id} />
                    </Menu>
                  )}
                </>}
                {state.team && <People key={"people:" + state.team.work} request={undefined} />}
                {work && <>
                  {state.work.loadedAt && <span className="pointer-events-none text-xs text-fg-secondary">Updated {ago(state.work.loadedAt)}</span>}
                  <Button variant="plain" disabled={state.work.loading} onClick={() => void store.loadWork()}><RefreshCw size={14} />Refresh</Button>
                </>}
                {view.kind === "new" && state.projects.length > 0 && <>
                  <Button variant="plain" title={`Open your own shell in the project’s folder (${shortcutText("newTerminal")})`}
                    onClick={() => void newProjectTerminal(store, projectOfTerminal(state))}><SquareTerminal size={14} />Terminal</Button>
                  <Button variant="plain" onClick={() => store.newProject.open()}><FolderPlus size={14} />New project</Button>
                </>}
              </>}
            </ViewStrip>
          )}
          {!own && <HostNotice />}
          {!own && state.moves.consent.length > 0 && <MoveConsent key={state.moves.consent.join(",")} />}
          {state.banner && over("banner") && <p role="alert" className="px-6 py-2 text-danger">{state.banner}</p>}
          <div className="flex min-h-0 flex-1 flex-col">
          {held && windows ? <Elsewhere held={held} windows={windows} what={view.kind === "thread" ? "This request" : view.kind === "terminal" ? "This terminal" : view.kind === "tasks" ? "Tasks" : "This pull request"} /> :
            settings ? <Settings section={settings} onClose={closeSettings} /> : view.kind === "asks" ? <NeedsYou /> :
            view.kind === "goal" && goal ? <GoalPage key={goal.id} goal={goal} /> :
            view.kind === "tasks" ? <TasksPage tab={view.tab} /> :
            view.kind === "pull" && mergePlace(view.url) ? <MergeRequestPage key={view.url} url={view.url} /> :
            view.kind === "pull" ? <PullRequestPage key={view.url} url={view.url} request={view.request} /> :
            view.kind === "automations" ? <AutomationsPage tab={view.tab} /> : view.kind === "bots" ? <Bots /> : view.kind === "bot" ? <BotHome key={view.id} id={view.id} tab={view.tab} /> : view.kind === "usage" ? <Usage /> :
            view.kind === "search" ? <SessionSearch key={view.query ?? ""} view={view} /> :
            view.kind === "session" ? <SessionPage key={`${view.session}:${view.at ?? ""}`} agent={view.agent} session={view.session} at={view.at} /> :
            view.kind === "pages" ? <TeamPages /> : view.kind === "page" ? <TeamPageView key={view.id} id={view.id} /> :
            view.kind === "memory" ? <MemoryPage key={`${view.share}:${view.project}`} share={view.share} project={view.project} /> :
            view.kind === "terminal" ? (
              <ErrorBoundary key={view.id} scope="pane" what="The terminal">
                <Suspense fallback={<p className="px-6 py-3 text-xs text-fg-secondary">Loading the terminal…</p>}>
                  <TerminalPage id={view.id} quote={quoteBeside(store, own ? store.besideTabs() : page)} />
                </Suspense>
              </ErrorBoundary>
            ) :
            view.kind === "browser" ? (
              <ErrorBoundary key={view.id} scope="pane" what="The browser tab">
                <Suspense fallback={null}><BrowserPage id={view.id} /></Suspense>
              </ErrorBoundary>
            ) :
            view.kind === "machine" ? <MachinePage key={view.id} machine={view.id} /> :
            view.kind === "remote" ? <RemoteRequestPage key={`${view.machine}:${view.thread}`} machine={view.machine} thread={view.thread} /> :
            view.kind === "hosted" ? <HostedLane key={view.id} run={hosted} /> : work ? <WorkView /> : shared ? (
            <div className="h-full min-h-0">
              <TeamRequest key={shared.id} item={shared} />
            </div>
          ) : !request ? <NewRequest key={state.requestPrefill?.suggestion ?? "new"} /> :
            review && comparing ? <RaceCompare key={request.id} request={request} leading={leading} beside={beside} actions={windowActions} /> :
            review && publication ? <Review key={request.id} request={request} publication={publication} leading={leading} beside={beside} actions={windowActions} /> :
            review && cloudReview ? <CloudReview key={request.id} request={request} leading={leading} beside={beside} actions={windowActions} /> :
            agentPanel && (big || (panel && compact)) ? agentPanel : requestPanel && compact ? requestPanel : (
              <Split key={request.id} direction="horizontal" label="Resize the conversation and the agent" name={several ? "tasks" : "agent"} initialSize={several ? 62 : 54} minSizes={[34, 26]}>
                <ThreadView request={request} followed={lane} header={conversationHeader} review={openReview} />
                {panel ? agentPanel : requestPanel || null}
              </Split>
            )
          }
          </div>
        </main>
      </div>
      {!own && <StatusBar sidebar={shown} />}
      {over("removing") && <RemoveRequest />}
      {over("removingProject") && <RemoveProject />}
      {over("renaming") && <RenameRequest />}
      {over("noting") && <RequestNotes />}
      {over("messaging") && <MessageAll />}
      {over("sharing") && <ShareSession />}
      <SharePage />
      {over("goal") && <GoalSheet />}
      {over("archiving") && <ArchiveSheet />}
      {over("forking") && <ForkSheet />}
      {!own && <MachinesSheet />}
      {!own && <RemoteSheet />}
      {!own && <SavedCommands />}
      {!own && <InvitationNotice />}
      {over("newBot") && <NewBotSheet />}
      {over("scheduled") && <ScheduledSheet />}
      {over("newProject") && <NewProjectSheet />}
      {over("restart") && <RestartEngine />}
      {commands.palette && <Palette context={commands.context} onClose={commands.closePalette} initialQuery={commands.initialQuery} />}
      {commands.shortcuts && <ShortcutsSheet onClose={commands.closeShortcuts} />}
    </div>
  );
}

/** The top of the sidebar, or the start of the first strip while the sidebar is away: the traffic lights' room (84 px; the
 *  window's title bar is an overlay on macOS), Back and Forward, and the sidebar's switch. Back and Forward stay out of
 *  sight until the pointer or the keyboard is here (⌘[ and ⌘] work anywhere). */
function AppControls({ hidden, toggle, onToggle }: { hidden: boolean; toggle: boolean; onToggle: () => void }) {
  const [, store] = useStore();
  const canBack = store.canGoBack();
  const canForward = store.canGoForward();
  return (
    <div data-tauri-drag-region="deep" className={`group/controls flex h-12 shrink-0 items-center gap-0.5 border-r border-hairline bg-surface-chrome pr-2.5 pl-[84px] ${hidden ? "" : "w-(--tree)"}`}>
      <div className="ml-auto flex shrink-0 items-center opacity-0 transition-opacity duration-150 group-hover/controls:opacity-100 focus-within:opacity-100">
        <Tooltip shortcut={shortcutText("goBack")}><button type="button" aria-label="Back" disabled={!canBack} onClick={() => store.goBack()}
          className={`${ICON_TRIGGER} disabled:pointer-events-none disabled:text-fg-tertiary disabled:opacity-60`}>
          <ArrowLeft size={15} />
        </button></Tooltip>
        <Tooltip shortcut={shortcutText("goForward")}><button type="button" aria-label="Forward" disabled={!canForward} onClick={() => store.goForward()}
          className={`${ICON_TRIGGER} disabled:pointer-events-none disabled:text-fg-tertiary disabled:opacity-60`}>
          <ArrowRight size={15} />
        </button></Tooltip>
      </div>
      {toggle && (
        <Tooltip content={`${hidden ? "Show" : "Hide"} sidebar`} shortcut={shortcutText("toggleSidebar")}><button type="button" aria-label="Toggle sidebar" aria-expanded={!hidden} onClick={onToggle} className={`${ICON_TRIGGER} text-fg`}>
          <PanelLeft size={15} />
        </button></Tooltip>
      )}
    </div>
  );
}

/** Where a project terminal's selected output goes: the message the person is writing in the tab beside it, a lane's or New
 *  request's. The words say it came from the person's own folder, not the agent's copy. Nothing is sent. */
function quoteBeside(store: Store, page: View): { into: string; add: QuoteInto } {
  const state = store.get();
  const request = page.kind === "thread" ? state.requests[page.id] : undefined;
  const lane = request?.lanes.find((item) => item.threadId === request.followed && item.thread && !item.gone);
  const where = "in my project folder";
  if (request && lane) {
    const into = `your message in “${requestTitle(request)}”`;
    return { into, add: (title, selection) => {
      const added = addQuote(store.get().drafts[request.id]?.[lane.threadId] ?? "", selection, title, QUEUED_TEXT_LIMIT, where);
      if ("error" in added) return added;
      store.editDraft(request.id, lane.threadId, added.text);
      return { done: `Added to ${into}.` };
    } };
  }
  return { into: "your new request", add: (title, selection) => {
    const added = addQuote(store.get().newRequestDraft, selection, title, QUEUED_TEXT_LIMIT, where);
    if ("error" in added) return added;
    store.keepNewRequest(added.text);
    return { done: "Added to your new request." };
  } };
}

/** A strip over a page that isn't a pane of tabs (Settings, Team work, a review): the same 48 px row, its one
 * title drawn as the chosen tab, the page's own buttons at the right. Its empty space drags the window. */
function ViewStrip({ title, context, leading, children, drag = true, tabs, add }: {
  title: string; context?: string | null; leading?: ReactNode; children?: ReactNode; drag?: boolean;
  /** The terminals and browser tabs beside this page's own, and which of them is in front ("page": this one). */
  tabs?: { others: PaneTab<string>[]; value: string; onChange: (value: string) => void; own: Omit<PaneTab<string>, "value"> };
  /** The "+" after the tabs, with its menu. */
  add?: ReactNode;
}) {
  // With other tabs open (or a "+" that can open one) the page's title is one tab among them.
  if (tabs && (tabs.others.length || add)) {
    const strip = { label: "Tabs", drag, leading, value: tabs.value, onChange: tabs.onChange, trailing: children,
      tabs: [{ value: "page", ...tabs.own }, ...tabs.others] };
    return <PaneTabs {...strip} addMenu={add} />;
  }
  return (
    <div data-tauri-drag-region={drag ? "deep" : undefined} className="flex h-12 shrink-0 items-stretch border-b border-hairline">
      {leading}
      <div className="pointer-events-none ml-3.5 flex h-7 min-w-0 items-center gap-1.5 self-center rounded-control bg-selection px-2.5 text-[13px]">
        {context && <><span className="max-w-48 shrink-0 truncate text-fg-secondary">{context}</span><ChevronRight size={13} className="shrink-0 text-fg-tertiary" /></>}
        <span className="truncate font-medium text-fg">{title}</span>
      </div>
      {children && <div data-tauri-drag-region={drag ? "deep" : undefined} className="ml-auto flex shrink-0 items-center gap-1 px-2">{children}</div>}
    </div>
  );
}

function RequestMenu({ request }: { request: Request }) {
  const [state] = useStore();
  const wide = !!newestBase(request, state);
  return (
    <Menu label="Request actions" triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={16} />} place="below-right" width={wide ? "w-72" : messagesHere(state.engine) && offersLaneMessages(request) ? "w-64" : "w-48"}>
      <RequestItems request={request} />
    </Menu>
  );
}

/** The agents work: the newest base (`syncBaseV1`) waits for them. Once they stopped, Review has it. */
const newestBase = (request: Request, state: State) =>
  syncsBaseHere(state.engine) && !state.bases[request.id]?.waiting && canWaitForBase(request) ? baseBranch(request) ?? "base" : null;

function RequestItems({ request }: { request: Request }) {
  const [state, store] = useStore();
  const base = newestBase(request, state);
  return (
    <>
      <MenuItem disabled={!stoppable(request)} onClick={() => void store.stopAll(request.id)}>Stop all</MenuItem>
      {offersMessageAll(request) && <MenuItem onClick={() => store.askMessageAll(request.id)}>Message every agent…</MenuItem>}
      {messagesHere(state.engine) && offersLaneMessages(request) && (
        <MenuItem role="menuitemcheckbox" aria-checked={!!request.talks} onClick={() => void store.laneMessages.toggle(request.id)}>
          Agents can write to each other{request.talks && <Check size={13} aria-hidden className="ml-auto shrink-0 text-accent" />}
        </MenuItem>
      )}
      {base && (
        <MenuItem title={base} className="gap-x-1!" onClick={() => void store.bases.get(request.id)}>
          <span className="shrink-0">Get the latest</span><span className="truncate">{base}</span><span className="shrink-0">{afterWork(request)}</span>
        </MenuItem>
      )}
      <WindowItem view={state.view.kind === "thread" ? state.view : { kind: "thread", id: request.id }} />
      <MenuItem onClick={() => store.pin(request.id)}>{request.pinned ? "Unpin" : "Pin to top"}</MenuItem>
      <MenuItem onClick={() => store.askRename(request.id)}>Rename…</MenuItem>
      <MenuItem onClick={() => store.askNotes(request.id)}>Notes…</MenuItem>
      <GoalMenuItems request={request} />
      <FollowItems work={workOfRequest(request)} />
      <CopyLinkItem place={{ kind: "request", id: request.cloud?.work?.toLowerCase() ?? request.id }} />
      {!request.cloud && <MenuItem disabled={!!shareProblem(request)} onClick={() => void store.shares.open(request.id)}>Share this session…</MenuItem>}
      <MenuItem onClick={() => store.workspaces.ask(request.id)}>Archive request…</MenuItem>
      <MenuItem onClick={() => store.askRemove(request.id)}>Remove request…</MenuItem>
    </>
  );
}
