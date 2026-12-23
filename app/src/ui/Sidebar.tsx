import { BusyRing, ContextMenu, MenuItem, OBJECT, StateGlyph, StatusDot } from "@vixentio/ui";
import { AppWindow, Brain, CircleDashed, Pin, Cloud, Folder, FolderPlus, Folders, Laptop, ListTodo, Plus, RotateCw, Search, ShieldAlert, SquarePen, SquareTerminal } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { named } from "../model/across.ts";
import { agentKindOf, agentName } from "../model/agents.ts";
import { engineHealth, NEEDS_RESTART, RESTART_WAITING } from "../model/engineHealth.ts";
import { hostedAgentName } from "../model/host.ts";
import { oneAgent } from "../model/coordinator.ts";
import { laneAgent, laneStateWord, summariseRequest, type Lane, type Request } from "../model/request.ts";
import { PAUSED } from "../model/laneControls.ts";
import { byTeam } from "../model/work.ts";
import { liveLine } from "../model/teamLive.ts";
import type { ProjectGroup } from "../model/projectGroups.ts";
import { THIS_HOST, workStateWord } from "../model/words.ts";
import { KeepAwakeStatus } from "./KeepAwake.tsx";
import { ProductMark } from "./AgentMarks.tsx";
import { ActivityList } from "./ActivityList.tsx";
import { AgentLimits, AgentsToday } from "./AgentLimits.tsx";
import { BotsTree } from "./BotsTree.tsx";
import { GoalsTree } from "./GoalsTree.tsx";
import { signedOutNote } from "./firstRun.ts";
import { GettingStarted } from "./GettingStarted.tsx";
import { FolderTryStatus } from "./FolderTry.tsx";
import { HostStatus } from "./HostRequestCard.tsx";
import { ComputersLine, MonthMeterLine, useTeamGlance } from "./Glance.tsx";
import { Face } from "./Team.tsx";
import { Elapsed } from "./Elapsed.tsx";
import { adjacentRow } from "./palette/items.ts";
import {
  activeAgents, agentNameFor, CLOUD_HOST, HOST, laneFacts, moreRowName, moreRowWords, projectRows, requestRowFacts, requestTitle, requestTree,
  showHostedTreeAgent, treeBranch,
} from "./selectors.ts";
import { isTypingTarget, shortcutFor, shortcutText } from "./shortcuts.ts";
import { clipAtWord, laneMeta, lineBudget, modelWord, nameBudget, shortAge } from "../model/treeText.ts";
import { newProjectTerminal } from "../terminal/actions.ts";
import type { SidebarPlace } from "./rail.ts";
import { RemoteTree } from "./RemotePages.tsx";
import { RunningStatus } from "./Running.tsx";
import { SECTION_HEAD, SectionHead } from "./SectionHead.tsx";
import { Chevron, Tree, TreeItem, useFold } from "./Tree.tsx";
import { rowName } from "./treeKeys.ts";
import { useWindows } from "./useWindows.ts";
import { FollowItems } from "./Follow.tsx";
import { workOfRequest } from "../model/follow.ts";
import { WindowItem } from "./WindowItem.tsx";
import { laneUnread, pinnedFirst, reorderKey, requestUnread } from "../model/workspaces.ts";

/** A request row's drag carries its id under this type, so other drops (files, text) are never taken for one. */
const DRAG_TYPE = "application/x-vix-request";
import type { Store } from "../store.ts";
import { originLabel, originOf } from "../model/slack.ts";
import { delivered } from "../model/pushOnly.ts";
import { SlackIcon } from "./SlackOrigin.tsx";
import { useStore } from "./useStore.ts";

/** The agent a lane in the tree runs on, by its product's name. */
function agentLabel(lane: Lane): string {
  return lane.cloud && !agentKindOf(lane.cloud.backend) ? agentNameFor(lane.cloud.backend) : agentName(laneAgent(lane));
}

/** The agent whose mark a lane's row shows; none for a cloud backend that isn't an agent id. */
function agentMarkOf(lane: Lane): string | null {
  return lane.cloud && !agentKindOf(lane.cloud.backend) ? null : laneAgent(lane);
}

/** A 13 px title runs a little wider than the 12 px line the budgets count in: about 12 px over a row's title, so a
 *  title beside its right end's facts is cut at a word, never by the row's edge. */
const TITLE_13 = 12;

/** Whether a local lane's agent is held at a pause (the engine's `thread.pause`): its row says Paused and keeps no clock. */
type Held = (threadId: string) => boolean;
const PAUSED_WORD = { word: PAUSED, tone: "waiting" } as const;

function RequestItem({ request, selected, followed, held, store }: {
  request: Request; selected: string | null; followed: string | null | undefined; held: Held; store: Store;
}) {
  const title = requestTitle(request);
  const summary = summariseRequest(request);
  // A coordinator's lanes are listed under it from the first one.
  const expanded = request.lanes.length > 1 || (!!request.coordinator && request.lanes.length > 0);
  const published = !!delivered(request.publication);
  // A published request says so at its right end, where an age would be.
  const showWord = published;
  const only = oneAgent(request) ? request.lanes[0]! : null;
  const paused = !!only && !only.cloud && held(only.threadId);
  const status = paused ? PAUSED_WORD : summary.state;
  const facts = requestRowFacts(request);
  const clock = paused ? null : facts?.clock;
  const fold = useFold(`request:${request.id}`, true);
  // The branch its change was pushed to, or the one its copy was made from when that isn't the default: none invented,
  // and no "from main" on every card.
  const branch = treeBranch(request);
  // A one-agent request's model, for its tooltip (its agents' rows show theirs).
  const model = only?.thread ? laneFacts(only.thread).model : null;
  // The chosen request is an outlined object with its agents inside it, as the references group one.
  const chosen = selected === request.id;
  const now = Date.now();
  // A one-agent request that isn't working says, in mono at its right end, how long ago its lane last changed (as an
  // agent row does); a working one shows its clock there instead.
  const age = !clock && !showWord && only?.thread && !only.gone ? shortAge(now - only.thread.updatedAt) : null;
  // In a window of its own: the row says so, and what happens there has been seen.
  const { windows } = useWindows();
  const apart = !!windows?.holder({ kind: "thread", id: request.id });
  // News the person hasn't seen (an agent stopped after they last looked), never on the request they're looking at.
  // Part of one change across projects: a small mark, and the others' names in words.
  const beside = named(request.across?.parts.filter((part) => part.request !== request.id).map((part) => part.projectName) ?? []);
  const unread = !chosen && !apart && requestUnread(request);
  const [over, setOver] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // What the trailing facts take from the title's room: a state word, the agent's mark, a clock, an age.
  const trailing = (showWord ? status.word.length * 6.1 + 8 : 0) + (facts?.agent ? 20 : 0) + (clock ? 36 : 0) + (age ? age.length * 6.6 + 8 : 0);
  return <>
    <TreeItem id={`request:${request.id}`} name={rowName(title, unread && "unread", request.pinned && "pinned", apart && "in its own window", beside && `with ${beside}`, facts?.agent, status.word)}
      title={[title, paused ? PAUSED : summary.detail, model, branch, beside ? `One change with ${beside}` : null, request.pinned ? "Pinned" : null, apart ? "In its own window" : null].filter(Boolean).join(" · ")}
      className={chosen ? `${OBJECT} tree-quiet my-1 p-0.5` : ""}
      rowClassName={`items-start! rounded-card! py-1.5! ${chosen ? "pl-[5px]!" : "pl-2!"} ${over ? "bg-selection!" : ""}`} current={chosen && !expanded} fold={expanded ? fold : undefined}
      onKeyDown={(event) => {
        const delta = reorderKey(event);
        if (delta === null) return;
        event.preventDefault();
        event.stopPropagation();
        store.moveRequest(request.id, delta);
      }}
      rowProps={{
        onContextMenu: (event) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); },
        draggable: true,
        onDragStart: (event) => { event.dataTransfer.setData(DRAG_TYPE, request.id); event.dataTransfer.effectAllowed = "move"; },
        onDragOver: (event) => { if (event.dataTransfer.types.includes(DRAG_TYPE)) { event.preventDefault(); setOver(true); } },
        onDragLeave: () => setOver(false),
        onDrop: (event) => {
          setOver(false);
          const dragged = event.dataTransfer.getData(DRAG_TYPE);
          if (dragged) { event.preventDefault(); store.dropRequest(dragged, request.id); }
        },
      }}
      groupClassName={expanded ? "pb-0.5" : ""}
      onActivate={() => store.show({ kind: "thread", id: request.id })}
      row={<>
        <span className="flex h-5 w-3.5 shrink-0 items-center justify-center"><StateGlyph kind={paused ? "paused" : status.tone} /></span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex h-5 min-w-0 items-center gap-2">
            <span className={`min-w-0 truncate text-fg ${unread ? "font-medium" : ""}`}>{clipAtWord(title, nameBudget(lineBudget(0, 30, trailing + TITLE_13 + (unread ? 10 : 0) + (request.pinned ? 16 : 0) + (apart ? 16 : 0) + (beside ? 16 : 0))))}</span>
            {unread && <span aria-hidden title="Unread" className="size-1.5 shrink-0 rounded-full bg-fg" />}
            {apart && <AppWindow aria-hidden size={11} className="shrink-0 text-fg-tertiary" />}
            {beside && <Folders aria-hidden size={11} className="shrink-0 text-fg-tertiary" />}
            {request.pinned && <Pin aria-hidden size={11} className="shrink-0 -rotate-45 text-fg-tertiary" />}
            {/* The title takes what the trailing facts (a word, a mark, a clock, an age: each kept whole) leave. They are
                in the item's name already (the clock is decoration), so a reader skips them. */}
            {(showWord || facts?.agent || clock || age) && <span aria-hidden className="ml-auto flex min-w-0 items-center gap-2 text-xs text-fg-secondary">
              {showWord && <span className="shrink-0">{status.word}</span>}
              {/* An agent other than the default is its mark here (its name in the tooltip and the item's name). */}
              {facts?.agent && <span className="flex shrink-0 items-center" title={facts.agent}>
                {facts.agentKind ? <ProductMark kind={facts.agentKind} tone="quiet" size={12} /> : <span className="truncate">{facts.agent}</span>}
              </span>}
              {clock && <Elapsed facts={clock} />}
              {age && <span className="shrink-0 font-mono text-[11px] text-fg-tertiary">{age}</span>}
            </span>}
          </span>
          {/* A second line only for a branch worth naming (never "from main"), in mono. */}
          {branch && <span className="truncate font-mono text-[11px] leading-4 text-fg-tertiary">{branch}</span>}
        </span>
      </>}>
      {expanded ? pinnedFirst(request.lanes).map((lane) => {
        const held_ = !lane.cloud && held(lane.threadId);
        const word = held_ ? PAUSED_WORD : published && lane.writes ? summary.state : laneStateWord(lane, request.lanes);
        const working = !held_ && word.tone === "running";
        // At the right, in mono: the model the agent reported and the time since its lane last changed. The model goes
        // first when the lane's name would be cut too short beside it; the age stays.
        const facts_ = lane.thread ? laneFacts(lane.thread) : null;
        const age = lane.thread && !lane.gone ? shortAge(now - lane.thread.updatedAt) : null;
        const model = modelWord(facts_?.model);
        // The row's words at about 6.6 px a character (13 px name, 11 px mono), after its indent, state, mark and gaps.
        const meta = laneMeta(lane.name, model, age, 19);
        return (
          <TreeItem key={lane.id} id={`lane:${lane.threadId}`} name={rowName(lane.name, followed !== lane.threadId && laneUnread(request, lane) && "unread", lane.pinned && "pinned", agentLabel(lane), word.word)}
            title={[lane.name, agentLabel(lane), facts_?.model, word.word].filter(Boolean).join(" · ")} rowClassName={`min-h-8! gap-2! text-fg-secondary ${chosen ? "pl-[27px]!" : "pl-[30px]!"}`}
            current={followed === lane.threadId} onActivate={() => store.follow(request.id, lane.threadId)}
            row={<>
              {/* Its state beside its mark: a ring while it works, the state's shape otherwise. */}
              <span className="flex w-3.5 shrink-0 justify-center">{working ? <BusyRing /> : <StateGlyph kind={held_ ? "paused" : word.tone} />}</span>
              <ProductMark kind={agentMarkOf(lane) ?? ""} size={13} /><span className="min-w-0 flex-1 truncate">{lane.name}</span>
              {!chosen && laneUnread(request, lane) && <span aria-hidden title="Unread" className="size-1.5 shrink-0 rounded-full bg-fg" />}
              {lane.pinned && <Pin aria-hidden size={11} className="shrink-0 -rotate-45 text-fg-tertiary" />}
              {meta && <span aria-hidden className="ml-auto shrink-0 pl-1 font-mono text-[11px] text-fg-tertiary">{meta}</span>}
            </>} />
        );
      }) : undefined}
    </TreeItem>
    {menu && (
      <ContextMenu key={`${menu.x} ${menu.y}`} at={menu} label={`${title} actions`} onClose={() => setMenu(null)}>
        <WindowItem view={{ kind: "thread", id: request.id }} />
        <MenuItem onClick={() => store.pin(request.id)}>{request.pinned ? "Unpin" : "Pin to top"}</MenuItem>
        <MenuItem onClick={() => store.askRename(request.id)}>Rename…</MenuItem>
        <FollowItems work={workOfRequest(request)} />
        <MenuItem onClick={() => store.workspaces.ask(request.id)}>Archive request…</MenuItem>
        <MenuItem onClick={() => store.askRemove(request.id)}>Remove request…</MenuItem>
      </ContextMenu>
    )}
  </>;
}

/** A heading's right end: a ring while one of its agents works and it is folded (open, its rows show that), how many
 *  requests it holds in mono, and the turned chevron while folded. The count is in the item's name already. */
function HeadFacts({ count, working, open, unfold }: { count: number; working: boolean; open: boolean; unfold?: () => void }) {
  if (!count && open) return null;
  return (
    <span aria-hidden className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 font-normal text-fg-tertiary">
      {working && !open && <BusyRing className="size-3!" />}
      {count > 0 && <span className="font-mono text-[11px] tabular-nums">{count}</span>}
      {!open && (unfold ? <button type="button" tabIndex={-1} className="-m-1 grid size-5 place-items-center rounded-control hover:bg-hover hover:text-fg"
        onClick={(event) => { event.stopPropagation(); unfold(); }}><Chevron open={false} size={12} /></button> : <Chevron open={false} size={12} />)}
    </span>
  );
}

type Folder = { id: string; name: string; requests: Request[] };

/** A heading's count as its accessible name says it ("11 requests"); none when it holds none. */
const requestCount = (count: number) => (count ? `${count} ${count === 1 ? "request" : "requests"}` : null);

/**
 * A project's requests: every one that works, asks the person or waits
 * for review, and the three most recent others (`projectRows`). The rest fold behind one quiet "n more" row that opens
 * in place ("Show fewer" folds it back) and stays as the person left it for the session. The selected request always
 * shows; J, K and the palette reach the folded ones (opening one shows it), and so does type-ahead (Tree.tsx).
 */
function FolderItem({ folder, title, cloud = false, nested = false, open, selected, followed, held, asks, store }: {
  folder: Folder; title?: string; cloud?: boolean; nested?: boolean; open: boolean; selected: string | null;
  followed: string | null | undefined; held: Held; asks: ReadonlySet<string>; store: Store;
}) {
  const fold = useFold(`folder:${folder.id}`, true);
  const { shown, folded } = projectRows(folder.requests, { now: Date.now(), selected, asks });
  // The head counts every request the project holds, folded or not.
  const count = folder.requests.length;
  return (
    <TreeItem id={`folder:${folder.id}`} name={rowName(folder.name, requestCount(count))} title={title} className={nested ? "mt-0.5" : "mt-1.5"} rowClassName="group/folder min-h-8! pl-2! font-medium text-fg" fold={fold}
      // A click on this computer's project opens New request in it and leaves its requests as they are: the folder's
      // icon, a chevron under the pointer, folds them (← and → from the keyboard). A cloud project only folds.
      foldsApart={!cloud} onActivate={cloud ? undefined : () => { store.pickProject(folder.id); store.show({ kind: "new" }); }}
      row={<>{cloud ? <Cloud aria-hidden size={15} className="shrink-0 text-fg-secondary" /> : (
        <button type="button" tabIndex={-1} aria-hidden title={fold.open ? `Hide ${folder.name}’s requests` : `Show ${folder.name}’s requests`}
          className="-m-1 grid size-[23px] shrink-0 place-items-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg"
          onClick={(event) => { event.stopPropagation(); fold.set(!fold.open); }}>
          <Folder size={15} className="group-hover/folder:hidden" /><span className="hidden group-hover/folder:block"><Chevron open={fold.open} size={14} /></span>
        </button>
      )}<span className="truncate">{folder.name}</span>
        {/* For the pointer; the keyboard's way is ⌃⇧` and the palette, so the tree keeps one tab stop. */}
        {!cloud && (
          <button type="button" tabIndex={-1} aria-hidden title={`New terminal in ${folder.name}`} data-new-terminal={folder.id}
            className="ml-auto hidden size-6 shrink-0 items-center justify-center rounded-control text-fg-tertiary group-hover/folder:flex hover:bg-hover hover:text-fg"
            onClick={(event) => { event.stopPropagation(); void newProjectTerminal(store, folder.id); }}>
            <SquareTerminal size={14} />
          </button>
        )}
        <HeadFacts count={count} working={activeAgents(folder.requests) > 0} open={fold.open} unfold={cloud ? undefined : () => fold.set(true)} /></>}>
      {!cloud && <MemoryItem folder={folder.id} store={store} />}
      {shown.map((request) => <RequestItem key={request.id} request={request} selected={selected} followed={followed} held={held} store={store} />)}
      {folded.length > 0 && (
        // Quiet, in the rows' own column: its chevron where their state sits, its words where their titles start. The
        // tree's type-ahead looks inside it while it's folded (`reach`), and opens it to show the row it finds.
        <TreeItem id={`more:${folder.id}`} name={moreRowName(folded.length, open)} reach
          rowClassName="min-h-7! pl-2! text-xs font-medium text-fg-tertiary hover:text-fg-secondary"
          fold={{ open, set: (next) => store.setMoreOpen(folder.id, next) }}
          row={<><span className="flex w-3.5 shrink-0 justify-center"><Chevron open={open} size={12} /></span>
            <span aria-hidden>{moreRowWords(folded.length, open)}</span></>}>
          {folded.map((request) => <RequestItem key={request.id} request={request} selected={selected} followed={followed} held={held} store={store} />)}
        </TreeItem>
      )}
    </TreeItem>
  );
}

/** A team project's memory, first under its folder: what waits for a decision in the warning's colour. Left out for a
 *  folder that isn't a team project, while signed out, and when the server has no team memory. */
function MemoryItem({ folder, store }: { folder: string; store: Store }) {
  const [state] = useStore();
  const link = state.account?.signedIn && state.teamMemory.available !== false
    ? state.teamProjects.find((each) => each.localProjectIds?.includes(folder)) : undefined;
  if (!link) return null;
  const waiting = state.teamMemory.counts[`${link.share}:${link.project}`]?.asked ?? 0;
  const view = state.view;
  const current = view.kind === "memory" && view.share === link.share && view.project === link.project;
  return (
    <TreeItem id={`memory:${folder}`} name={rowName("Memory", waiting ? `${waiting} waiting for a decision` : null)}
      title={`${link.name}'s team memory${link.teamTitle ? ` · ${link.teamTitle}` : ""}`} rowClassName="min-h-8! gap-2! pl-[30px]! text-fg-secondary"
      current={current} onActivate={() => store.show({ kind: "memory", share: link.share, project: link.project })}
      row={<>
        <span className="flex w-3.5 shrink-0 justify-center"><Brain aria-hidden size={13} /></span>
        <span className="min-w-0 flex-1 truncate">Memory</span>
        {waiting > 0 && <span aria-hidden className="ml-auto shrink-0 font-mono text-[11px] text-warning tabular-nums">{waiting}</span>}
      </>} />
  );
}

/** A group of projects (the person's, Settings › Projects): its name over its projects, each as it is on its own, and
 *  how many requests they hold together. Folded, it keeps its place and says when one of its agents works. */
function GroupItem({ group, folders, count, moreOpen, selected, followed, held, asks, store }: {
  group: ProjectGroup; folders: (Folder & { root?: string })[]; count: number; moreOpen: Record<string, boolean>;
  selected: string | null; followed: string | null | undefined; held: Held; asks: ReadonlySet<string>; store: Store;
}) {
  const fold = useFold(`group:${group.id}`, true);
  const working = activeAgents(folders.flatMap((folder) => folder.requests)) > 0;
  return (
    <TreeItem id={`group:${group.id}`} name={rowName(group.name, requestCount(count))} title={`${group.name} · ${folders.map((folder) => folder.name).join(", ")}`}
      className="mt-1.5" rowClassName="min-h-8! pl-2! font-medium text-fg" fold={fold} groupClassName="pl-3"
      row={<><Folders aria-hidden size={15} className="shrink-0 text-fg-secondary" /><span className="truncate">{group.name}</span>
        <HeadFacts count={count} working={working} open={fold.open} /></>}>
      {folders.map((folder) => (
        <FolderItem key={folder.id} folder={folder} nested title={`${folder.root ?? folder.name} · ${HOST}`} open={!!moreOpen[folder.id]}
          selected={selected} followed={followed} held={held} asks={asks} store={store} />
      ))}
    </TreeItem>
  );
}

/** Team work and each team's shared requests (folded by default). */
function TeamWork({ store }: { store: Store }) {
  const [state] = useStore();
  const fold = useFold("team-work", true);
  const count = state.work.loadedAt ? state.work.items.length : null;
  return (
    // A group of Projects drawn as a project is: its icon, its name, and how many shared requests it holds.
    <TreeItem id="team-work" name={rowName("Team work", count)} className="mt-1.5" rowClassName="min-h-8! pl-2! font-medium text-fg" fold={fold}
      current={state.view.kind === "work"} onActivate={() => store.show({ kind: "work" })}
      row={<><ListTodo aria-hidden size={15} className="text-fg-secondary" /><span className="truncate">Team work</span>
        {!!count && <span aria-hidden className="ml-auto shrink-0 font-mono text-[11px] font-normal text-fg-tertiary tabular-nums">{count}</span>}</>}>
      {byTeam(state.work.items).map(({ team, items }) => <TeamWorkGroup key={team} team={team} items={items} store={store} />)}
    </TreeItem>
  );
}

function TeamWorkGroup({ team, items, store }: { team: string; items: ReturnType<typeof byTeam>[number]["items"]; store: Store }) {
  const [state] = useStore();
  const fold = useFold(`team:${team}`, false);
  return (
    // A team under Team work reads as its child, as a request reads under its project: its name in the row's own ink.
    <TreeItem id={`team:${team}`} name={rowName(team, items.length)} className="text-fg-secondary" rowClassName="min-h-8! pl-2!" fold={fold}
      row={<><Chevron open={fold.open} size={12} /><span className="truncate">{team}</span>
        <span aria-hidden className="ml-auto shrink-0 pl-2 font-mono text-[11px] font-normal text-fg-tertiary tabular-nums">{items.length}</span></>}>
      {items.map((item) => {
        // A teammate's run, live (teamLiveStore.ts): the agent's word and where it runs, while it runs.
        const live = liveLine(state.teamLive.cards[item.id]);
        const status = live?.status ?? workStateWord(item.state);
        const said = live?.where ? `${status.word} · ${live.where}` : status.word;
        const origin = originOf(state.slack.origins, item.id);
        const words = origin ? `${said} · ${originLabel(origin)}` : said;
        return <TreeItem key={item.id} id={`work:${item.id}`} name={rowName(item.title, words)} title={item.title + " · " + words}
          rowClassName="min-h-8! pl-6! text-fg-secondary" disabled={!item.share} current={state.view.kind === "shared" && state.view.item.id === item.id}
          onActivate={() => store.openWork(item)}
          row={<><StateGlyph kind={status.tone} /><span className="truncate">{clipAtWord(item.title, nameBudget(lineBudget(24, 22, origin ? 20 : 0)))}</span>
            {origin && <SlackIcon origin={origin} className="ml-auto pl-2" />}</>} />;
      })}
    </TreeItem>
  );
}

export function Sidebar({ hidden, place = "projects", onSearch }: { hidden: boolean; place?: SidebarPlace; onSearch: () => void }) {
  const [state, store] = useStore();
  const { order, requests, projects, environments, projectGroups } = state;
  const { sections, folders, cloudFolders } = useMemo(() => requestTree({ order, requests, projects, environments, projectGroups }),
    [order, requests, projects, environments, projectGroups]);
  const { tasks } = state.host.live;
  const hosted = state.view.kind === "hosted" ? state.view.id : null;
  const selected = state.view.kind === "thread" ? state.view.id : null;
  const followed = selected ? requests[selected]?.followed : null;
  const { laneControls } = state;
  const held = useCallback<Held>((threadId) => laneControls[threadId]?.pause === "held", [laneControls]);
  const projectsFold = useFold("projects", true);
  // Requests that ask the person to trust a project file: a question, so their project always shows them.
  const asks = useMemo(() => new Set(environments.prompts.map((prompt) => prompt.request)), [environments.prompts]);

  // j / k follow the next or previous lane (⌘N and ⌘, are the app's, in palette/useCommands.ts). The tree's own
  // type-ahead takes a letter only when a row starts with it, and then this shortcut doesn't fire (shortcutFor).
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const id = shortcutFor(event, ["nextLane", "previousLane"], isTypingTarget(event.target));
      if (!id) return;
      // On a full page (Tasks, Automations, Settings) the sidebar has stepped aside: J and K are that page's.
      const kind = store.get().view.kind;
      if (kind === "tasks" || kind === "pull" || kind === "automations" || kind === "settings" || kind === "hosting") return;
      const next = adjacentRow({ view: store.get().view, requests, order, projects, projectGroups }, id === "nextLane" ? 1 : -1);
      if (next) {
        event.preventDefault();
        if (next.thread) store.follow(next.id, next.thread);
        else store.show({ kind: "thread", id: next.id });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, requests, projects, projectGroups, store]);

  const empty = folders.length === 0 && cloudFolders.length === 0;
  return (
    // In order: Search, Bots, then Projects (New request, this computer's projects with their
    // requests, the cloud's, Team work). Activity, Usage and Settings are the rail's.
    <nav aria-label="Sidebar" hidden={hidden} className="flex w-(--tree) shrink-0 flex-col border-r border-hairline bg-surface-chrome">
     {/* The rail's Activity swaps the column's content for its list; the work area keeps what it shows. */}
     {place === "activity" ? <ActivityList /> : <>
     <div className="min-h-0 flex-1 overflow-auto px-3 pt-1 pb-3">
      {/* A quiet filled field, as the references draw it; its key is in its title and the shortcuts sheet. */}
      <button className="tree-row min-h-8! rounded-card! bg-surface-raised text-fg-tertiary hover:bg-selection!" title={`Search ${shortcutText("palette")}`} onClick={onSearch}>
        <Search size={15} />Search
      </button>
      {/* The checklist: under Search, over the bots, until it's done or hidden. */}
      <GettingStarted />
      <Tree label="Bots and projects" reveal={`${selected}|${followed}|${hidden}|${hosted}`}>
        <BotsTree />
        <GoalsTree />
        {/* A hairline across the column between the bots and the projects, as the reference draws it. */}
        <TreeItem id="projects" name="Projects" fold={projectsFold}
          className="tree-quiet -mx-3 mt-3 border-t border-hairline px-3 pt-3"
          rowClassName={`group ${SECTION_HEAD}`}
          row={<SectionHead label="Projects" fold={projectsFold} action={{ label: "New project…", run: () => store.newProject.open(), icon: <Plus size={14} /> }} />}>
          {/* Named for what it opens: the New request page, where a request
              gets its project and agent. It holds no requests itself. */}
          <TreeItem id="home" name="New request" title={`Write a request for an agent, then choose its project ${shortcutText("newRequest")}`}
            current={state.view.kind === "new"} rowClassName="min-h-8! pl-2! font-medium text-fg" onActivate={() => store.show({ kind: "new" })}
            row={<><SquarePen aria-hidden size={15} className="text-fg-secondary" />New request</>} />
          {tasks.map((run) => {
            const agent = showHostedTreeAgent(run) ? hostedAgentName(run) : null;
            return <TreeItem key={run.id} id={`hosted:${run.id}`} name={rowName(run.asker, run.title || "Hosted run", agent, run.status?.word)}
              rowClassName="min-h-8! pl-2! text-fg-secondary" title={[run.asker, run.title, hostedAgentName(run), run.status?.word].filter(Boolean).join(" · ")}
              current={hosted === run.id} onActivate={() => store.show({ kind: "hosted", id: run.id })}
              row={<>
                {run.asker && <Face small name={run.asker} />}
                <span className="min-w-0 flex-1 truncate">{run.title || "Hosted run"}</span>
                {/* As a local one-lane request does: the agent is named only when it isn't Claude Code, so the title keeps the row. */}
                {agent && <span className="inline-flex max-w-[40%] shrink-0 items-center gap-1.5 truncate text-xs" title={agent}>
                  {run.backend ? <ProductMark kind={run.backend} tone="quiet" size={12} /> : agent}
                </span>}
                {run.status && <StateGlyph kind={run.status.tone} />}
              </>} />;
          })}
          {/* This computer's projects in the person's groups (a group where its first project stood), then the cloud's. */}
          {sections.map(({ group, folders: grouped, count }) => group ? (
            <GroupItem key={group.id} group={group} folders={grouped} count={count} moreOpen={state.moreOpen}
              selected={selected} followed={followed} held={held} asks={asks} store={store} />
          ) : grouped.map((folder) => (
            <FolderItem key={folder.id} folder={folder} title={`${folder.root ?? folder.name} · ${HOST}`} open={!!state.moreOpen[folder.id]}
              selected={selected} followed={followed} held={held} asks={asks} store={store} />
          )))}
          {cloudFolders.map((folder) => (
            <FolderItem key={folder.id} folder={folder} cloud title={[folder.name, folder.teamTitle, CLOUD_HOST].filter(Boolean).join(" · ")}
              open={!!state.moreOpen[folder.id]} selected={selected} followed={followed} held={held} asks={asks} store={store} />
          ))}
          <RemoteTree />
          {/* With no project yet, the way to add one is a row the keyboard reaches too (the "+" is the pointer's). */}
          {empty && <TreeItem id="add-folder" name="New project…" className="mt-1" rowClassName="min-h-8! pl-2! text-fg-tertiary" onActivate={() => store.newProject.open()}
            row={<><FolderPlus aria-hidden size={15} />New project…</>} />}
          {state.account?.signedIn && <TeamWork store={store} />}
        </TreeItem>
      </Tree>
      {state.account && !state.account.signedIn && (
        <p className="mt-5 px-2 text-xs text-fg-tertiary">
          {signedOutNote}{" "}
          <button className="rounded-sm text-fg-secondary underline-offset-2 hover:underline" onClick={() => store.showSignIn()}>Sign in</button>
        </p>
      )}
     </div>
     </>}
    </nav>
  );
}

export function StatusBar() {
  const [state, store] = useStore();
  const { engine, account, order, requests, projects, environments } = state;
  const health = engineHealth(engine);
  const ready = engine.state === "ready";
  const starting = engine.state === "starting" || engine.state === "restarting";
  const glance = useTeamGlance();
  // Agents at work on this computer and in the cloud, counted as the tree counts them beside its hosts.
  const working = useMemo(() => {
    const { folders, cloudFolders } = requestTree({ order, requests, projects, environments });
    return activeAgents([...folders, ...cloudFolders].flatMap((folder) => folder.requests)) + state.host.live.tasks.filter((run) => run.status?.tone === "running").length;
  }, [order, requests, projects, environments, state.host.live.tasks]);
  return (
    // At the left what the agents used, at the right small counters with icons. Room stays between them
    // for a warning-coloured item (Never ask) at the start of the right group.
    <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-hairline bg-surface-chrome pr-2 pl-3 text-xs text-fg-secondary">
      {/* Left, under "Used", per agent: what it reported today (its mark, time, cost), then its own usage limits where it
          reports them (AgentLimits.tsx; never an estimate). */}
      <AgentsToday />
      <AgentLimits />
      {/* Right: small counters that are true now. */}
      <span className="ml-auto flex min-w-0 shrink items-center gap-1">
        {/* The demo build (demo/README.md): its data is the preview's samples, said quietly. */}
        {import.meta.env.VITE_DEMO === "1" && (
          <span className="shrink-0 px-1.5 text-fg-tertiary" title="Sample data; nothing here is real or sent anywhere.">Demo data</span>
        )}
        {/* Never ask is the default: said in the warning colour, and one click from the switch. */}
        {state.runWithoutAsking.on && (
          <button type="button" onClick={() => store.show({ kind: "settings", section: "agents" })}
            title={`Agents on ${THIS_HOST.inSentence} edit files and run commands without asking you. Open Settings, Agents.`}
            className="flex shrink-0 items-center gap-1.5 rounded-control px-1.5 py-0.5 text-warning hover:bg-hover">
            <ShieldAlert size={13} aria-hidden />Never asks
          </button>
        )}
        <FolderTryStatus />
        {account?.signedIn && <HostStatus />}
        <KeepAwakeStatus />
        {glance && <ComputersLine glance={glance} />}
        {glance?.meter && <MonthMeterLine meter={glance.meter} />}
        <RunningStatus />
        <Counter title={working > 0 ? `${working} ${working === 1 ? "agent" : "agents"} working` : "No agents working"}
          icon={working > 0 ? <BusyRing className="size-3!" /> : <CircleDashed size={13} aria-hidden className="text-fg-tertiary" />}>
          {working}
        </Counter>
        <Counter title={`${HOST}: the computer these agents run on`} icon={<Laptop size={13} aria-hidden />}>{HOST}</Counter>
        <span role="status" className="flex h-6 min-w-0 items-center truncate px-1.5">
          <StatusDot tone={ready ? "review" : starting ? "waiting" : "failed"} word={ready ? "Engine ready" : engine.message ?? (starting ? "Starting engine…" : "Engine unavailable")} />
        </span>
        {/* An engine that isn't there at all: the one thing to try, beside the word that says so. */}
        {!ready && !starting && health === "ok" && (
          <RestartEngine busy={!!state.restartingEngine?.busy} onRestart={() => store.askRestartEngine()}>Restart engine</RestartEngine>
        )}
        {health !== "ok" && (
          <span className="flex min-w-0 shrink items-center gap-2">
            <span className="min-w-0 truncate text-fg-secondary" title={health === "restartWaiting" ? RESTART_WAITING : NEEDS_RESTART}>
              {health === "restartWaiting" ? RESTART_WAITING : NEEDS_RESTART}
            </span>
            <RestartEngine busy={!!state.restartingEngine?.busy} onRestart={() => store.askRestartEngine()}>{health === "restartWaiting" ? "Restart now…" : "Restart engine"}</RestartEngine>
          </span>
        )}
      </span>
    </footer>
  );
}

/** A counter at the status bar's right: an icon and a short figure or name, its words in its title and for readers. */
function Counter({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="flex h-6 shrink-0 items-center gap-1.5 px-1.5" title={title}>
      {icon}<span aria-hidden className="tabular-nums">{children}</span><span className="sr-only">{title}</span>
    </span>
  );
}

/** The status bar's one way back to a working engine: quiet like the bar's other controls, but plainly a button. */
function RestartEngine({ busy, onRestart, children }: { busy: boolean; onRestart: () => void; children: React.ReactNode }) {
  return (
    <button type="button" className="flex shrink-0 items-center gap-1.5 rounded-control px-2 py-1 font-medium text-fg hover:bg-hover disabled:opacity-50"
      disabled={busy} onClick={onRestart}>
      <RotateCw size={13} aria-hidden="true" />{children}
    </button>
  );
}
