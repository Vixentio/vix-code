import { Button, ICON_TRIGGER, Menu, MenuItem, PaneTabs, StatusDot, useWindow, type PaneTab } from "@vixentio/ui";
import { AppWindow, ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, Cloud, Ellipsis, FileDiff, FolderPlus, Globe, PanelLeft, RefreshCw, Server, SquarePen, SquareTerminal } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import appIcon from "../../../src-tauri/icons/32x32.png";
import mark from "../assets/brand/vix-code-mark.svg";
import { mergePlace } from "../model/mergeRequest.ts";
import { cloudCost, modelLabel } from "../model/cloud.ts";
import { cloudReviewLanes, reviewable } from "../model/publication.ts";
import { raceComparable } from "../model/race.ts";
import { oneAgent } from "../model/coordinator.ts";
import { afterWork, baseBranch, canWaitForBase } from "../model/baseSync.ts";
import { syncsBaseHere } from "../model/engineFeatures.ts";
import { summariseRequest, visiblePublication, type Request } from "../model/request.ts";
import { shareProblem } from "../model/shareSession.ts";
import { hostedHere, opensWebInPage, teamRequestPage } from "../model/teamRequest.ts";
import { currentWork } from "../model/work.ts";
import { ago } from "../model/words.ts";
import { failureAdvice, failureTitle, words } from "../startFailure.ts";
import type { Startup } from "../startup.ts";
import { useComfort } from "../comfortStore.ts";
import { requestLayout, type State, type Store, type View } from "../store.ts";
import { HostedLane, HostNotice } from "./HostRequestCard.tsx";
import { NeedsYou } from "./NeedsYou.tsx";
import { Bots } from "./Bots.tsx";
import { BotHome } from "./BotHome.tsx";
import { NewBotSheet } from "./NewBotSheet.tsx";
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
import { LaneActions, LaneNotices, PanelToggle, WorkerPane, WorkPane } from "./AgentPane.tsx";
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
import { AgentMark, ProductMark } from "./AgentMarks.tsx";
import { Brand } from "./Brand.tsx";
import { canUseGrid, GridView, gridThreadShare, useViewSwitch, type GridLane, type WorkbenchView } from "./grid/index.ts";
import { Markdown } from "./Markdown.tsx";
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
import { Settings } from "./Settings.tsx";
import { shortcutText } from "./shortcuts.ts";
import { ShortcutsSheet } from "./ShortcutsSheet.tsx";
import { Sidebar, StatusBar } from "./Sidebar.tsx";
import { SignIn } from "./SignIn.tsx";
import { Split } from "./Split.tsx";
import { People } from "./Team.tsx";
import { Rail } from "./Rail.tsx";
import { activityView, railPage, railSection, returnToProjects, sidebarShown, type SidebarPlace } from "./rail.ts";
import { leaveSettings, settingsSection } from "./settingsNav.ts";
import { TeamRequest } from "./TeamRequest.tsx";
import { ThreadView } from "./ThreadView.tsx";
import { WorkView } from "./WorkView.tsx";
import { laneBranch, laneFacts, laneRow, laneWorking, requestSpend, requestTitle, splitPanes } from "./selectors.ts";
import { useStore } from "./useStore.ts";
import "./split.css";

// xterm.js loads only when someone opens a terminal.
const TerminalPage = lazy(() => import("./TerminalPage.tsx"));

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

/** The work area: all of the main window, or (without the rail, the sidebar and the tabs) one page in a window of its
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
    }
  }, [compact]);
  // The request, bot or page last open under Projects, where the rail's Projects goes back to (rail.ts).
  const lastProjects = useRef<View | null>(null);
  // What the sidebar shows (the rail's Projects or Activity); the work area keeps its own view.
  const [place, setPlace] = useState<SidebarPlace>("projects");
  if (railSection(state.view) === "projects" && state.view.kind !== "terminal") lastProjects.current = state.view;
  // Settings is a full page beside the rail (the sidebar steps aside, as for Tasks); leaving it goes back to the view before.
  const settings = settingsSection(state.view);
  const beforeSettings = useRef<View | null>(null);
  if (!settings) beforeSettings.current = state.view;
  const closeSettings = useCallback(() => store.show(leaveSettings(beforeSettings.current, store.get().requests)), [store]);
  const shown = !own && sidebarShown(state.view, hidden) && !settings;
  // The page this window would show is in a window of its own: said in its place, and drawn there only.
  const held = holder(state.view);
  // Second worker panes the person closed, per request (Split shows the next one that needs them or works instead).
  const [closed, setClosed] = useState<Record<string, string[]>>({});
  const signedIn = state.account !== null && (state.account.signedIn || state.localOnly);
  const request = signedIn && !held && state.view.kind === "thread" ? state.requests[state.view.id] : undefined;
  const canGrid = Boolean(request && canUseGrid(request.lanes.length));
  const layout = request ? requestLayout(state, request.id) : "split";
  const isGrid = canGrid && layout === "grid";

  const setLayout = useCallback(
    (next: WorkbenchView) => {
      if (request) store.setLayout(request.id, next);
    },
    [request, store],
  );

  useViewSwitch({ view: layout, onChange: setLayout, available: canGrid });
  const showProjects = useCallback(() => {
    setHidden(false);
    setPlace("projects");
    const { view, requests } = store.get();
    if (railSection(view) !== "projects") store.show(returnToProjects(lastProjects.current, requests));
  }, [store]);
  const commands = useCommands({ sidebarHidden: hidden, setSidebarHidden: setHidden, showProjects });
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
  const panelHidden = useSyncExternalStore(rightPanel.subscribe, rightPanel.hidden);
  const bigLane = useSyncExternalStore(laneView.subscribe, laneView.bigLane);

  const gridLanes = useMemo<GridLane[]>(
    () =>
      request
        ? request.lanes.map((item) => ({
            lane: item,
            thread: state.threads[item.threadId] ?? item.thread,
            branch: laneBranch(request, item),
          }))
        : [],
    [request, state.threads],
  );

  if (state.account === null) return <div className="h-full bg-surface-content" data-tauri-drag-region />;
  if (!state.account.signedIn && !state.localOnly) return <SignIn />;
  const lane = request?.lanes.find((item) => item.threadId === request.followed);
  const thread = lane?.thread;
  const waiting = request && lane && !thread && laneRow(request, lane);
  const shared = state.view.kind === "shared" ? currentWork(state.work.items, state.view.item) : null;
  const work = state.view.kind === "work" && state.account.signedIn;
  const view = state.view;
  // While a terminal tab is in front, the page it stands beside: its tab in the strip, and where the strip goes back to.
  const page = own ? state.view : store.besideTerminal();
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
  const review = !isGrid && view.kind === "thread" && !!view.review && !!(publication || facts?.hasDiff || cloudReview || comparing);
  const canReview = request && (reviewable(request) || !!publication || cloudReview || comparing);
  const spend = request ? requestSpend(request) : null;

  // The window's top row is the panes' strips (no title bar over the work area): the app menu and the sidebar switch
  // head the rail's and sidebar's column, or the first strip while the sidebar is hidden (or steps aside for Tasks and
  // Automations), after the traffic lights' room.
  const appControls = <AppControls hidden={!shown} toggle={!railPage(view) && !settings} onToggle={() => setHidden(!hidden)} />;
  // An extra window has neither: only the traffic lights' room.
  const leading = own ? <div data-tauri-drag-region="deep" className="w-[84px] shrink-0 border-r border-hairline bg-surface-chrome" />
    : shown ? undefined : appControls;
  // The strips' "+": New request, with the caret in its field (on New request itself, only the caret).
  const openNewRequest = () => {
    store.show({ kind: "new" });
    win.requestAnimationFrame(() => win.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Request"]')?.focus());
  };
  // The strip's other tabs: a terminal each, in a project's own folder. The + keeps doing New request at once; the arrow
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
  const chooseTab = (value: string) => store.show(value.startsWith("terminal:") ? { kind: "terminal", id: value.slice(9) } : page);
  const newTab = own ? {} : {
    onAdd: openNewRequest, addLabel: "New request", addTitle: `New request ${shortcutText("newRequest")}`,
    addMenu: (
      <Menu label="New tab" className="-ml-1.5 flex shrink-0 items-center" width="w-64" trigger={<ChevronDown size={12} aria-hidden />}
        triggerClassName="flex h-7 w-4 items-center justify-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg">
        <MenuItem onClick={openNewRequest}><SquarePen size={14} aria-hidden />New request<kbd className="ml-auto">{shortcutText("newRequest")}</kbd></MenuItem>
        <MenuItem onClick={() => void newProjectTerminal(store, projectOfTerminal(state))}>
          <SquareTerminal size={14} aria-hidden /><span className="shrink-0">New terminal</span>
          <span className="min-w-0 truncate text-xs text-fg-tertiary">{state.projects.find((project) => project.id === projectOfTerminal(state))?.name}</span>
          <kbd className="ml-auto">{shortcutText("newTerminal")}</kbd>
        </MenuItem>
        {CAN_REACH_MACHINES && <MenuItem onClick={() => machineStore.show(true)}><Server size={14} aria-hidden />Terminal on another machine…</MenuItem>}
        <SavedCommandRows />
      </Menu>
    ),
  };
  // A coordinated request leads with the coordinator's words even with one lane: its lanes open beside them.
  const single = !!request && oneAgent(request);
  // One agent in Split shows its work in a right panel the person can hide (rightPanel.ts); Grid always shows it.
  // In compact logical viewports (e.g. 1024 px at 150% zoom), fold the right panel so the thread stays readable.
  // A review of the lane's own diff is drawn in that panel, so a review shows it however it was opened.
  const panelAway = single && !isGrid && (panelHidden || compact) && !review;
  // Big terminal: the followed lane's terminal fills the work area (its conversation and the grid step aside).
  const big = !!thread && bigLane === thread.id && !thread.cloud && !lane?.gone && !review;
  const openReview = request && (canReview || facts?.hasDiff) ? () => {
    if (canReview) return void store.review(request.id);
    // Review of the lane's own diff is drawn in its panel, so a hidden panel shows.
    rightPanel.set(false);
    store.show({ kind: "thread", id: request.id, review: true });
  } : null;
  const reviewWord = request?.publication?.pullRequest ? "Pull request" : comparing ? "Compare" : "Review";
  // Review and the request's menu end the top row's last strip (a question waiting shows in its card and Needs you).
  // One agent's panel shows Review at the top of its Changes instead, so its strip leaves it
  // out; while reviewing, the strip's Thread goes back.
  const actions = (withReview: boolean, menu = true) => request && <>
    {state.team && <People key={"people:" + state.team.work} request={request} />}
    {spend && <span className="shrink-0 px-1 font-mono text-[11px] text-fg-secondary tabular-nums" title="What this request's cloud runs have used, of their caps">{spend}</span>}
    {(review || (withReview && openReview)) && (
      <Button variant="plain" title={review ? "Back to the thread" : undefined} onClick={() => (review ? store.closeReview() : openReview?.())}>
        {review ? <><ArrowLeft size={14} /><span className="@max-[520px]:sr-only">Thread</span></> : <><FileDiff size={14} /><span className="@max-[520px]:sr-only">{reviewWord}</span></>}
      </Button>
    )}
    {menu && <RequestMenu key={request.id} request={request} layout={layout} canGrid={canGrid} onLayout={setLayout} />}
  </>;
  const windowActions = actions(true);
  // A request's own tab: its agent's mark (the planner's with several) and a ring while it works.
  const requestTab = (item: Request) => {
    const one = oneAgent(item) ? item.lanes.find((each) => each.threadId === item.followed)?.thread : undefined;
    return {
      label: requestTitle(item), title: requestTitle(item),
      icon: one ? <ProductMark kind={laneFacts(one).agentKind ?? ""} size={14} /> : <AgentMark size={14} />,
      busy: one ? laneWorking(laneFacts(one), state.laneControls[one.id]?.pause === "held") : item.phase === "planning",
      menu: own ? undefined : openWindow({ kind: "thread", id: item.id }),
    };
  };
  // One agent's request has one menu: the request's actions follow its agent's in the conversation's strip.
  const requestItems = request && single && thread && lane ? <RequestItems request={request} layout={layout} canGrid={canGrid} onLayout={setLayout} /> : undefined;
  const conversationStrip = (last: boolean) => request && (
    <PaneTabs label={terminalTabs.length ? "Tabs" : "Conversation"} value="conversation" onChange={chooseTab} drag leading={review ? undefined : leading} {...newTab}
      tabs={[{ value: "conversation", ...requestTab(request) }, ...terminalTabs]}
      trailing={(single && thread && lane) || last ? <>
        {/* A narrow thread (a wide panel beside it, a small window) folds the lane's buttons into its menu first, so
            the conversation's tab keeps its title readable (ThreadView is the container). */}
        {single && thread && lane && <>
          <span className="contents @max-[560px]:hidden"><LaneActions laneId={thread.id} gone={!!lane.gone} more={requestItems} /></span>
          <span className="hidden @max-[560px]:contents"><LaneActions laneId={thread.id} gone={!!lane.gone} compact more={requestItems} /></span>
        </>}
        {last && actions(true, !requestItems)}
        {last && panelAway && thread && <><span aria-hidden="true" className="mx-1 h-4 w-px bg-hairline" /><PanelToggle /></>}
      </> : undefined} />
  );
  const conversationHeader = (last: boolean) => <>
    {conversationStrip(last)}
    {single && thread && lane && <LaneNotices laneId={thread.id} gone={!!lane.gone} />}
  </>;
  const viewTitle = request ? requestTitle(request) : pageRequest ? requestTitle(pageRequest) : hostTitle ?? shared?.title ?? (work ? "Team work" : "New request");

  return (
    <div className="split flex h-full flex-col bg-surface-chrome tabular-nums">
      <div className="flex min-h-0 flex-1">
        {/* An extra window is one page: no rail, no sidebar. */}
        {/* The rail and the sidebar share one chrome column under the top row; with the sidebar away, the
            rail's top cell is the traffic lights' room and the app's controls start the first strip. */}
        {!own && <div className="flex shrink-0 flex-col">
          {shown ? appControls : <div data-tauri-drag-region="deep" className={`h-10 w-10 shrink-0 bg-surface-chrome ${settings ? "" : "border-r border-hairline"}`} />}
          <div className="flex min-h-0 flex-1">
            <Rail edge={!shown && !settings} place={place} onShortcuts={commands.context.ui.openShortcuts} onProjects={showProjects} onActivity={() => {
              setHidden(false);
              setPlace("activity");
              const next = activityView(view, lastProjects.current, state.requests);
              if (next) store.show(next);
            }} />
            <div className={`${shown ? "flex" : "hidden"} min-h-0 w-(--tree) shrink-0`}>
              <Sidebar hidden={!shown} place={place} onSearch={() => commands.context.ui.openPalette()} />
            </div>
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
              tabs={request || shared ? undefined : { others: terminalTabs, value: view.kind === "terminal" ? `terminal:${view.id}` : "page", onChange: chooseTab,
                own: pageRequest ? requestTab(pageRequest) : { label: viewTitle, title: viewTitle } }}
              add={!own && !request && !shared && (view.kind === "terminal" || (!hostTitle && !work)) ? newTab as Required<typeof newTab> : undefined}>
              {request ? windowActions : <>
                {!own && !held && pageOf(view) && windows?.supported() && (
                  <button type="button" className={ICON_TRIGGER} aria-label="Open in new window" title={`Open in new window (${shortcutText("openWindow")})`}
                    onClick={() => void windows.open(view)}><AppWindow size={15} aria-hidden /></button>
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
                  <TerminalPage id={view.id} quote={quoteBeside(store, own ? store.besideTerminal() : page)} />
                </Suspense>
              </ErrorBoundary>
            ) :
            view.kind === "machine" ? <MachinePage key={view.id} machine={view.id} /> :
            view.kind === "remote" ? <RemoteRequestPage key={`${view.machine}:${view.thread}`} machine={view.machine} thread={view.thread} /> :
            view.kind === "hosted" ? <HostedLane key={view.id} run={hosted} /> : work ? <WorkView /> : shared ? (
            <div className="mx-auto h-full min-h-0 w-full max-w-[700px] py-6">
              <TeamRequest key={shared.id} item={shared} />
            </div>
          ) : !request ? <NewRequest key={state.requestPrefill?.suggestion ?? "new"} /> :
            review && comparing ? <RaceCompare key={request.id} request={request} leading={leading} actions={windowActions} /> :
            review && publication ? <Review key={request.id} request={request} publication={publication} leading={leading} actions={windowActions} /> :
            review && cloudReview ? <CloudReview key={request.id} request={request} leading={leading} actions={windowActions} /> :
            !lane && !isGrid ? (
            <div className="flex h-full min-h-0 flex-col">
              {conversationStrip(true)}
              <div className="mx-auto min-h-0 w-full max-w-[700px] flex-1">
                <ThreadView key={request.id} request={request} />
              </div>
            </div>
          ) : (
            // Grid keeps the thread to about a third (the mockups' 424 of 1220, at least 280 px), with its own remembered size. The
            // change of layout remounts the thread; its composer's words live in the store, so nothing is lost.
            big && thread ? (
              <WorkPane key={thread.id} laneId={thread.id} big branch={lane ? laneBranch(request, lane) : null} trailing={windowActions} />
            ) : (panelAway && thread) || !lane ? (
              // No agent yet (a plan being made, or one whose parts became requests of their own): nothing to show beside it.
              <ThreadView key={request.id} request={request} followed={lane} header={conversationHeader(true)} composer />
            ) :
            <Split key={isGrid ? "grid" : "split"} direction="horizontal" label={isGrid ? "Resize thread and grid" : "Resize thread and agent"}
              // One agent: the conversation leads and its work is a side panel (about a third).
              {...(isGrid ? { name: "grid", initialSize: gridThreadShare(win.innerWidth, shown), minSizes: [30, 45] as [number, number] }
                : single ? { name: "single", initialSize: 64, minSizes: [40, 24] as [number, number] } : {})}>
              <ThreadView key={request.id} request={request} followed={lane}
                header={conversationHeader(false)} composer={single || isGrid || !thread} />
              {isGrid ? (
                <div className="flex h-full min-h-0 flex-col">
                  <GridView
                    className="min-h-0 flex-1"
                    trailing={windowActions}
                    lanes={gridLanes}
                    race={!!request.race}
                    focusedId={request.followed}
                    onFocus={(laneId) => {
                      const target = request.lanes.find((item) => item.id === laneId || item.threadId === laneId);
                      if (target) store.follow(request.id, target.threadId);
                    }}
                    onOpen={(laneId) => store.openLane(request.id, laneId)}
                  />
                </div>
              ) : thread && single ? (
                <WorkPane key={thread.id} laneId={thread.id} review={review} gone={!!lane?.gone}
                  branch={lane ? laneBranch(request, lane) : null} trailing={state.team || spend || review ? actions(false, false) : undefined}
                  onReview={openReview ? { label: reviewWord, run: openReview } : undefined} />
              ) : thread ? (
                <Workers request={request} closed={closed[request.id] ?? []}
                  onClose={(id) => setClosed({ ...closed, [request.id]: [...(closed[request.id] ?? []), id] })} trailing={windowActions} />
              ) : lane ? (
                <section className="flex h-full flex-col" aria-label="Agent">
                  <ViewStrip title={lane.name} drag>{windowActions}</ViewStrip>
                  <div className="min-h-0 flex-1 overflow-auto p-6 wrap-anywhere">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="mr-auto title-pane">{lane.name}</h2>
                      {waiting && <StatusDot {...waiting.status} className="text-xs" />}
                    </div>
                    {lane.cloud && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
                        <span className="inline-flex items-center gap-1.5"><Cloud size={14} />Cloud</span>
                        {lane.cloud.model && (
                          <>
                            <span aria-hidden>·</span>
                            <code className="font-mono text-xs">{modelLabel(lane.cloud.model)}</code>
                          </>
                        )}
                        {lane.cloud.capMilli !== null && (
                          <>
                            <span aria-hidden>·</span>
                            <span>{cloudCost({ costMilli: null, capMilli: lane.cloud.capMilli })}</span>
                          </>
                        )}
                      </div>
                    )}
                    <Markdown className="selectable mt-4" text={lane.brief} />
                    {waiting && !lane.cancelled && <p className="mt-2 text-xs text-fg-secondary">{waiting.step}</p>}
                  </div>
                </section>
              ) : null}
            </Split>
          )}
          </div>
        </main>
      </div>
      {!own && <StatusBar />}
      {over("removing") && <RemoveRequest />}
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
      {over("newBot") && <NewBotSheet />}
      {over("newProject") && <NewProjectSheet />}
      {over("restart") && <RestartEngine />}
      {commands.palette && <Palette context={commands.context} onClose={commands.closePalette} initialQuery={commands.initialQuery} />}
      {commands.shortcuts && <ShortcutsSheet onClose={commands.closeShortcuts} />}
    </div>
  );
}

/** The app menu and the sidebar switch: the top of the rail's and sidebar's column, or the start of the first strip while
 * the sidebar is hidden. The first 84 px are the traffic lights' (the window's title bar is an overlay on macOS); beside
 * the rail's own 40 px top cell, 44 px more. Beside Tasks and Automations, where the sidebar steps aside, no switch. */
function AppControls({ hidden, toggle, onToggle }: { hidden: boolean; toggle: boolean; onToggle: () => void }) {
  const [{ account }, store] = useStore();
  const canBack = store.canGoBack();
  const canForward = store.canGoForward();
  return (
    <div data-tauri-drag-region="deep" className={`flex h-10 shrink-0 items-center gap-1 border-r border-hairline bg-surface-chrome pr-2 ${hidden ? "pl-[44px]" : "pl-[84px]"}`}>
      <Menu label="App menu" width="w-48" className="shrink-0" triggerClassName="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-control px-1.5 font-medium hover:bg-hover"
        trigger={<>
          <img src={mark} alt="" width={15} height={15} draggable={false} className="size-[15px] dark:invert" />
          <span className="ml-1">Vix Code</span><ChevronDown size={12} className="text-fg-secondary" />
        </>}>
        <MenuItem onClick={() => store.show({ kind: "settings", section: "general" })}>
          Settings…<kbd className="ml-auto">{shortcutText("settings")}</kbd>
        </MenuItem>
        {/* The account, as the sidebar's footer has it: its address, then Sign out (or Sign in while signed out). */}
        {account?.signedIn ? <>
          <p role="presentation" className="mt-1 truncate border-t border-hairline px-2 pt-2 pb-1 text-xs text-fg-secondary" title={account.email ?? undefined}>{account.email}</p>
          <MenuItem onClick={() => void store.signOut()}>Sign out</MenuItem>
        </> : account && <MenuItem onClick={() => store.showSignIn()}>Sign in to Vixentio</MenuItem>}
      </Menu>
      {toggle && (
        <Button variant="plain" aria-label="Toggle tree" title={`${hidden ? "Show" : "Hide"} sidebar ${shortcutText("toggleSidebar")}`} aria-expanded={!hidden} onClick={onToggle}>
          <PanelLeft size={15} />
        </Button>
      )}
      {/* Back and Forward (⌘[ ⌘]): where the work area has been. At the column's right end beside the sidebar, right after
          the switch in the first strip. A disabled arrow lets the window drag through it. */}
      <div className="ml-auto flex shrink-0 items-center">
        <button type="button" aria-label="Back" title={`Back ${shortcutText("goBack")}`} disabled={!canBack} onClick={() => store.goBack()}
          className={`${ICON_TRIGGER} disabled:pointer-events-none disabled:text-fg-tertiary disabled:opacity-60`}>
          <ArrowLeft size={15} />
        </button>
        <button type="button" aria-label="Forward" title={`Forward ${shortcutText("goForward")}`} disabled={!canForward} onClick={() => store.goForward()}
          className={`${ICON_TRIGGER} disabled:pointer-events-none disabled:text-fg-tertiary disabled:opacity-60`}>
          <ArrowRight size={15} />
        </button>
      </div>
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

/** A strip over a page that isn't a pane of tabs (Settings, Team work, a review): the same 40 px chrome row, its one
 * title drawn as the chosen tab, the page's own buttons at the right. Its empty space drags the window. */
function ViewStrip({ title, context, leading, children, drag = true, tabs, add }: {
  title: string; context?: string | null; leading?: ReactNode; children?: ReactNode; drag?: boolean;
  /** The terminal tabs beside this page's own, and which of them is in front ("page": this one). */
  tabs?: { others: PaneTab<string>[]; value: string; onChange: (value: string) => void; own: Omit<PaneTab<string>, "value"> };
  /** What the "+" after the tabs does. */
  add?: { onAdd: () => void; addLabel: string; addTitle?: string; addMenu?: ReactNode };
}) {
  // With terminals open (or a "+" that can open one) the page's title is one tab among them.
  if (tabs && (tabs.others.length || add)) {
    const strip = { label: "Tabs", drag, leading, value: tabs.value, onChange: tabs.onChange, trailing: children,
      tabs: [{ value: "page", ...tabs.own }, ...tabs.others] };
    return add ? <PaneTabs {...strip} {...add} /> : <PaneTabs {...strip} />;
  }
  return (
    <div data-tauri-drag-region={drag ? "deep" : undefined} className="flex h-10 shrink-0 items-stretch border-b border-hairline bg-surface-chrome">
      {leading}
      <div className="pointer-events-none relative flex min-w-0 items-center gap-1.5 border-r border-hairline bg-surface-content px-3 text-[13px]">
        {context && <><span className="max-w-48 shrink-0 truncate text-fg-secondary">{context}</span><ChevronRight size={13} className="shrink-0 text-fg-tertiary" /></>}
        <span className="truncate text-fg">{title}</span>
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-fg" />
      </div>
      {children && <div data-tauri-drag-region={drag ? "deep" : undefined} className="ml-auto flex shrink-0 items-center gap-1 px-2">{children}</div>}
    </div>
  );
}

/** A plan's right column in Split: the worker you follow, and under it the next one that needs you or works
 * (`splitPanes`), each a pane with its own strip, conversation and composer. Below 320 px a pane, one only. */
function Workers({ request, closed, onClose, trailing }: { request: Request; closed: string[]; onClose: (thread: string) => void; trailing: ReactNode }) {
  const win = useWindow();
  const column = useRef<HTMLDivElement>(null);
  const [roomy, setRoomy] = useState(true);
  useLayoutEffect(() => {
    const element = column.current;
    if (!element) return;
    const observer = new win.ResizeObserver(([entry]) => setRoomy((entry?.contentRect.height ?? 0) >= 640));
    observer.observe(element);
    return () => observer.disconnect();
  }, [win]);
  const ids = splitPanes(request.lanes, request.followed ?? undefined, closed);
  const panes = (roomy ? ids : ids.slice(0, 1)).flatMap((id) => request.lanes.find((lane) => lane.threadId === id) ?? []);
  const [first, second] = panes;
  return (
    <div ref={column} className="h-full min-h-0">
      {first && second ? (
        <Split key={second.threadId} direction="vertical" label="Resize the two agents" name="workers" initialSize={50} minSizes={[30, 30]}>
          <WorkerPane key={first.threadId} request={request} lane={first} composerLabel="Message to the agent" top trailing={trailing} />
          <WorkerPane key={second.threadId} request={request} lane={second} composerLabel={`Message to ${second.name}`}
            close={{ label: `Close ${second.name}`, run: () => onClose(second.threadId) }} />
        </Split>
      ) : first ? (
        <WorkerPane key={first.threadId} request={request} lane={first} composerLabel="Message to the agent" top trailing={trailing} />
      ) : null}
    </div>
  );
}

interface RequestMenuProps { request: Request; layout: WorkbenchView; canGrid: boolean; onLayout: (next: WorkbenchView) => void }

function RequestMenu(props: RequestMenuProps) {
  const [state] = useStore();
  const wide = !!newestBase(props.request, state);
  return (
    <Menu label="Request actions" triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={16} />} place="below-right" width={wide ? "w-72" : messagesHere(state.engine) && offersLaneMessages(props.request) ? "w-64" : "w-48"}>
      <RequestItems {...props} />
    </Menu>
  );
}

/** The agents work: the newest base (`syncBaseV1`) waits for them. Once they stopped, Review has it. */
const newestBase = (request: Request, state: State) =>
  syncsBaseHere(state.engine) && !state.bases[request.id]?.waiting && canWaitForBase(request) ? baseBranch(request) ?? "base" : null;

function RequestItems({ request, layout, canGrid, onLayout }: RequestMenuProps) {
  const [state, store] = useStore();
  const { counts } = summariseRequest(request);
  const base = newestBase(request, state);
  const nextView: WorkbenchView = layout === "grid" ? "split" : "grid";
  return (
    <>
      {canGrid && (
        <MenuItem onClick={() => onLayout(nextView)}>
          {nextView === "grid" ? "Show Grid" : "Show Split"}
          <kbd className="ml-auto">{shortcutText("grid")}</kbd>
        </MenuItem>
      )}
      <MenuItem disabled={!counts.running && !counts.needsYou && !counts.waiting && !counts.ready}
        onClick={() => void store.stopAll(request.id)}>Stop all</MenuItem>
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
