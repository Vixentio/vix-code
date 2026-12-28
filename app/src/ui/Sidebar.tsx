import { ContextMenu, ICON_TRIGGER, Menu, MenuItem, StateGlyph, StatusDot } from "@vixentio/ui";
import {
  AppWindow, Bell, Brain, ChartNoAxesColumn, Clock, Cloud, Ellipsis, FileText, FolderPlus, Folders, Goal, Keyboard, ListChecks, ListTodo, Pin, Plus,
  RotateCw, Search, ShieldAlert, SlidersHorizontal, SquareTerminal, TextSearch,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { NO_WORDS } from "../goalStore.ts";
import { named } from "../model/across.ts";
import { oneAgent } from "../model/coordinator.ts";
import { engineHealth, NEEDS_RESTART, RESTART_WAITING } from "../model/engineHealth.ts";
import { workOfRequest } from "../model/follow.ts";
import { hostedAgentName } from "../model/host.ts";
import { PAUSED } from "../model/laneControls.ts";
import type { ProjectGroup } from "../model/projectGroups.ts";
import { summariseRequest, type Request } from "../model/request.ts";
import { THIS_HOST } from "../model/words.ts";
import { reorderKey, requestUnread } from "../model/workspaces.ts";
import type { State, Store, View } from "../store.ts";
import { newProjectTerminal } from "../terminal/actions.ts";
import { waitingOnYou } from "./activity.ts";
import { AgentLimits } from "./AgentLimits.tsx";
import { BotsTree } from "./BotsTree.tsx";
import { signedOutNote } from "./firstRun.ts";
import { FolderTryStatus } from "./FolderTry.tsx";
import { FollowItems } from "./Follow.tsx";
import { GettingStarted } from "./GettingStarted.tsx";
import { UpdateRow } from "./Updates.tsx";
import { GoalsTree } from "./GoalsTree.tsx";
import { HostStatus } from "./HostRequestCard.tsx";
import { KeepAwakeStatus } from "./KeepAwake.tsx";
import { adjacentRow } from "./palette/items.ts";
import { RemoteTree } from "./RemotePages.tsx";
import { RunningStatus } from "./Running.tsx";
import { HeadButton, HeadFold, NeedsCount, SECTION, SECTION_HEAD, SectionHead } from "./SectionHead.tsx";
import {
  activeAgents, CLOUD_HOST, HOST, laneFacts, moreRowName, moreRowWords, projectRows, requestAgent, requestTitle, requestTree, treeBranch,
} from "./selectors.ts";
import { isTypingTarget, shortcutFor, shortcutText } from "./shortcuts.ts";
import { Face } from "./Team.tsx";
import { Chevron, Tree, TreeItem, useFold } from "./Tree.tsx";
import { rowName } from "./treeKeys.ts";
import { useInbox } from "./useInbox.ts";
import { useStore } from "./useStore.ts";
import { useWindows } from "./useWindows.ts";
import { WindowItem } from "./WindowItem.tsx";

/** A request row's drag carries its id under this type, so other drops (files, text) are never taken for one. */
const DRAG_TYPE = "application/x-vix-request";

/** Whether a local lane's agent is held at a pause (the engine's `thread.pause`): its row says Paused. */
type Held = (threadId: string) => boolean;
const PAUSED_WORD = { word: PAUSED, tone: "waiting" } as const;
const TRUST_WORD = { word: "Needs you", tone: "needs-you" } as const;

/** A request: its Cube and its title. Its agents are in its conversation, never under it here; what else there is to
 *  know (its branch, its agent, what it waits for) is in its tooltip and its name. */
function RequestItem({ request, selected, held, store }: { request: Request; selected: string | null; held: Held; store: Store }) {
  const title = requestTitle(request);
  const summary = summariseRequest(request);
  const only = oneAgent(request) ? request.lanes[0]! : null;
  const paused = !!only && !only.cloud && held(only.threadId);
  const [{ environments }] = useStore();
  // Its project file waits for the person's trust before anything starts.
  const trust = environments.prompts.some((prompt) => prompt.request === request.id);
  const status = trust ? TRUST_WORD : paused ? PAUSED_WORD : summary.state;
  const branch = treeBranch(request);
  const model = only?.thread ? laneFacts(only.thread).model : null;
  const agent = requestAgent(request);
  const chosen = selected === request.id;
  // In a window of its own: the row says so, and what happens there has been seen.
  const { windows } = useWindows();
  const apart = !!windows?.holder({ kind: "thread", id: request.id });
  // Part of one change across projects: a small mark, and the others' names in words.
  const beside = named(request.across?.parts.filter((part) => part.request !== request.id).map((part) => part.projectName) ?? []);
  // News the person hasn't seen (an agent stopped after they last looked), never on the request they're looking at.
  const unread = !chosen && !apart && requestUnread(request);
  const [over, setOver] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return <>
    <TreeItem id={`request:${request.id}`} name={rowName(title, unread && "unread", request.pinned && "pinned", apart && "in its own window", beside && `with ${beside}`, agent, status.word)}
      title={[title, paused ? PAUSED : summary.detail, agent, model, branch, beside ? `One change with ${beside}` : null, request.pinned ? "Pinned" : null, apart ? "In its own window" : null].filter(Boolean).join(" · ")}
      rowClassName={over ? "bg-selection!" : ""} current={chosen} onMenu={setMenu}
      onKeyDown={(event) => {
        const delta = reorderKey(event);
        if (delta === null) return;
        event.preventDefault();
        event.stopPropagation();
        store.moveRequest(request.id, delta);
      }}
      rowProps={{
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
      onActivate={() => store.show({ kind: "thread", id: request.id })}
      row={<>
        <StateGlyph kind={paused && !trust ? "paused" : status.tone} />
        <span className={`min-w-0 flex-1 truncate ${unread ? "font-medium" : ""}`}>{title}</span>
        {unread && <span aria-hidden title="Unread" className="size-1.5 shrink-0 rounded-full bg-fg" />}
        {apart && <AppWindow aria-hidden size={12} className="shrink-0 text-fg-tertiary" />}
        {beside && <Folders aria-hidden size={12} className="shrink-0 text-fg-tertiary" />}
        {request.pinned && <Pin aria-hidden size={12} className="shrink-0 -rotate-45 text-fg-tertiary" />}
      </>} />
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

/** A folded label's right end: the working Cube while one of its agents works, and how many requests it holds. Open, its
 *  rows say both. The count is in the item's name already. */
function FoldedFacts({ count, working }: { count: number; working: boolean }) {
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-1.5 pl-2 tabular-nums">
      {working && <StateGlyph kind="running" />}{count > 0 && count}
    </span>
  );
}

type Folder = { id: string; name: string; requests: Request[] };

/** A heading's count as its accessible name says it ("11 requests"); none when it holds none. */
const requestCount = (count: number) => (count ? `${count} ${count === 1 ? "request" : "requests"}` : null);

/**
 * A project: its name as a plain label over its requests: every one that works, asks the person or waits
 * for review, and the three most recent others (`projectRows`). The rest fold behind one quiet "n more" row that opens
 * in place ("Show fewer" folds it back) and stays as the person left it for the session. The selected request always
 * shows; J, K and the palette reach the folded ones (opening one shows it), and so does type-ahead (Tree.tsx).
 */
function FolderItem({ folder, title, cloud = false, tight = false, open, selected, held, asks, store }: {
  folder: Folder; title?: string; cloud?: boolean;
  /** An empty project right after another: the two labels stand together. */
  tight?: boolean;
  open: boolean; selected: string | null; held: Held; asks: ReadonlySet<string>; store: Store;
}) {
  const [state] = useStore();
  const fold = useFold(`folder:${folder.id}`, true);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const { shown, folded } = projectRows(folder.requests, { now: Date.now(), selected, asks });
  // The label counts every request the project holds, folded or not.
  const count = folder.requests.length;
  const memory = cloud ? null : projectMemory(state, folder.id);
  const here = !cloud && state.projects.some((project) => project.id === folder.id);
  const newRequest = () => { store.pickProject(folder.id); store.show({ kind: "new" }); };
  const toggle = `${fold.open ? "Hide" : "Show"} ${folder.name}’s requests`;
  return <>
    <TreeItem id={`folder:${folder.id}`} name={rowName(folder.name, requestCount(count))} title={title} className={tight ? "" : SECTION} rowClassName={`group/folder ${SECTION_HEAD}`} fold={fold}
      // A click on this computer's project opens New request in it and leaves its requests as they are: the chevron
      // under the pointer folds them (← and → from the keyboard). A cloud project only folds, as does one that left Vix
      // Code before its folder was remembered: nothing new can start in it.
      foldsApart={here} onActivate={here ? newRequest : undefined} onMenu={cloud ? undefined : setMenu}
      row={<><span className="min-w-0 truncate">{folder.name}</span>
        {cloud && <Cloud aria-hidden size={12} className="shrink-0" />}
        {count > 0 && <HeadFold fold={fold} title={toggle} group="folder" />}
        <span className="flex-1" />
        {!fold.open && <FoldedFacts count={count} working={activeAgents(folder.requests) > 0} />}
        {/* For the pointer; the keyboard's ways are Return, ⌃⇧` and the palette, so the tree keeps one tab stop. */}
        {here && <span className="hidden shrink-0 items-center group-hover/folder:flex">
          <HeadButton title={`New terminal in ${folder.name}`} data-new-terminal={folder.id} onClick={() => void newProjectTerminal(store, folder.id)}><SquareTerminal size={14} /></HeadButton>
          <HeadButton title={`New request in ${folder.name}`} onClick={newRequest}><Plus size={14} /></HeadButton>
        </span>}</>}>
      {memory && (memory.waiting > 0 || memory.current) && <MemoryItem folder={folder.id} memory={memory} store={store} />}
      {shown.map((request) => <RequestItem key={request.id} request={request} selected={selected} held={held} store={store} />)}
      {folded.length > 0 && (
        // Quiet, in the rows' own column: its chevron where their Cube sits, its words where their titles start. The
        // tree's type-ahead looks inside it while it's folded (`reach`), and opens it to show the row it finds.
        <TreeItem id={`more:${folder.id}`} name={moreRowName(folded.length, open)} reach
          rowClassName="text-xs text-fg-tertiary hover:text-fg-secondary"
          fold={{ open, set: (next) => store.setMoreOpen(folder.id, next) }}
          row={<><span className="flex w-4 shrink-0 justify-center"><Chevron open={open} size={12} /></span>
            <span aria-hidden>{moreRowWords(folded.length, open)}</span></>}>
          {folded.map((request) => <RequestItem key={request.id} request={request} selected={selected} held={held} store={store} />)}
        </TreeItem>
      )}
    </TreeItem>
    {menu && (
      <ContextMenu key={`${menu.x} ${menu.y}`} at={menu} label={`${folder.name} actions`} onClose={() => setMenu(null)}>
        {here && <MenuItem onClick={newRequest}>New request</MenuItem>}
        {here && <MenuItem onClick={() => void newProjectTerminal(store, folder.id)}>New terminal</MenuItem>}
        {memory && <MenuItem onClick={() => store.show(memory.view)}>Team memory</MenuItem>}
        {count > 0 && <MenuItem onClick={() => fold.set(!fold.open)}>{fold.open ? "Hide requests" : "Show requests"}</MenuItem>}
        {here && <div role="separator" className="mx-2 my-1 h-px bg-hairline" />}
        {here && <MenuItem aria-haspopup="dialog" onClick={() => store.askRemoveProject(folder.id)}>Remove Project…</MenuItem>}
        {here && <MenuItem aria-haspopup="dialog" onClick={() => store.askRemoveProject(folder.id, true)}>Permanently Remove Project Data…</MenuItem>}
      </ContextMenu>
    )}
  </>;
}

/** A team project's memory: its page, how much waits for a decision, and whether it is open. None for a folder that
 *  isn't a team project, while signed out, and when the server has no team memory. */
function projectMemory(state: State, folder: string) {
  const link = state.account?.signedIn && state.teamMemory.available !== false
    ? state.teamProjects.find((each) => each.localProjectIds?.includes(folder)) : undefined;
  if (!link) return null;
  const { view } = state;
  return {
    link, view: { kind: "memory", share: link.share, project: link.project } as const,
    waiting: state.teamMemory.counts[`${link.share}:${link.project}`]?.asked ?? 0,
    current: view.kind === "memory" && view.share === link.share && view.project === link.project,
  };
}

/** The memory's row, only while something in it waits for a decision (or it is open); else it is in the label's menu and
 *  the palette. */
function MemoryItem({ folder, memory, store }: { folder: string; memory: NonNullable<ReturnType<typeof projectMemory>>; store: Store }) {
  const { link, waiting } = memory;
  return (
    <TreeItem id={`memory:${folder}`} name={rowName("Memory", waiting ? `${waiting} waiting for a decision` : null)}
      title={`${link.name}'s team memory${link.teamTitle ? ` · ${link.teamTitle}` : ""}`}
      current={memory.current} onActivate={() => store.show(memory.view)}
      row={<>
        <span className="flex w-4 shrink-0 justify-center text-fg-secondary"><Brain aria-hidden size={14} /></span>
        <span className="min-w-0 flex-1 truncate">Memory</span>
        <NeedsCount count={waiting} />
      </>} />
  );
}

/** A group of projects (the person's, Settings › Projects): its name over its projects, each as it is on its own.
 *  Folded, it keeps its place and says when one of its agents works. */
function GroupItem({ group, folders, count, moreOpen, selected, held, asks, store }: {
  group: ProjectGroup; folders: (Folder & { root?: string })[]; count: number; moreOpen: Record<string, boolean>;
  selected: string | null; held: Held; asks: ReadonlySet<string>; store: Store;
}) {
  const fold = useFold(`group:${group.id}`, true);
  const working = activeAgents(folders.flatMap((folder) => folder.requests)) > 0;
  return (
    <TreeItem id={`group:${group.id}`} name={rowName(group.name, requestCount(count))} title={`${group.name} · ${folders.map((folder) => folder.name).join(", ")}`}
      className={SECTION} rowClassName={`group/folder ${SECTION_HEAD} font-medium text-fg-secondary!`} fold={fold} groupClassName="pl-2"
      row={<><span className="min-w-0 truncate">{group.name}</span><HeadFold fold={fold} title={`${fold.open ? "Hide" : "Show"} ${group.name}’s projects`} group="folder" />
        <span className="flex-1" />{!fold.open && <FoldedFacts count={count} working={working} />}</>}>
      {folders.map((folder) => (
        <FolderItem key={folder.id} folder={folder} tight title={`${folder.root ?? folder.name} · ${HOST}`} open={!!moreOpen[folder.id]}
          selected={selected} held={held} asks={asks} store={store} />
      ))}
    </TreeItem>
  );
}

/** Teammates' runs on this computer, while there are any: a label over them, each as a request is. */
function HostedRuns({ tasks, current, store }: { tasks: State["host"]["live"]["tasks"]; current: string | null; store: Store }) {
  const fold = useFold("hosted", true);
  if (!tasks.length) return null;
  const label = `For your team, on ${THIS_HOST.inSentence}`;
  return (
    <TreeItem id="hosted" name={rowName(label, String(tasks.length))} className={SECTION} rowClassName={`group ${SECTION_HEAD}`} fold={fold} row={<SectionHead label={label} fold={fold} />}>
      {tasks.map((run) => {
        const words = [run.asker, run.title || "Hosted run", hostedAgentName(run), run.status?.word];
        return <TreeItem key={run.id} id={`hosted:${run.id}`} name={rowName(...words)} title={words.filter(Boolean).join(" · ")}
          current={current === run.id} onActivate={() => store.show({ kind: "hosted", id: run.id })}
          row={<>
            <StateGlyph kind={run.status?.tone ?? "waiting"} />
            <span className="min-w-0 flex-1 truncate">{run.title || "Hosted run"}</span>
            {run.asker && <Face small name={run.asker} />}
          </>} />;
      })}
    </TreeItem>
  );
}

/** One of the places over the tree: an icon and a word, its key or its count at the right. */
function Place({ icon, label, name, current = false, title, onClick, children }: {
  icon: ReactNode; label: string; name?: string; current?: boolean; title?: string; onClick: () => void; children?: ReactNode;
}) {
  return (
    <button type="button" className="tree-row" aria-label={name} title={title} aria-current={current ? "page" : undefined} onClick={onClick}>
      <span aria-hidden className="flex w-4 shrink-0 justify-center text-fg-secondary">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>{children}
    </button>
  );
}

/**
 * The one column beside the work: Search, New request, Needs you and Automations, then the bots, the goals (when there are
 * any) and the projects ("+" adds one), each with its requests under its name. At its foot Getting started, Settings and More, which holds the
 * places opened now and then. Agents are never listed here: they are in their request's conversation.
 */
export function Sidebar({ hidden, onSearch, onShortcuts }: { hidden: boolean; onSearch: () => void; onShortcuts: () => void }) {
  const [state, store] = useStore();
  const { order, requests, projects, environments, projectGroups, view } = state;
  const { sections, folders, cloudFolders } = useMemo(() => requestTree({ order, requests, projects, environments, projectGroups }),
    [order, requests, projects, environments, projectGroups]);
  const hosted = view.kind === "hosted" ? view.id : null;
  const selected = view.kind === "thread" ? view.id : null;
  const { laneControls } = state;
  const held = useCallback<Held>((threadId) => laneControls[threadId]?.pause === "held", [laneControls]);
  // Requests that ask the person to trust a project file: a question, so their project always shows them.
  const asks = useMemo(() => new Set(environments.prompts.map((prompt) => prompt.request)), [environments.prompts]);
  const waiting = waitingOnYou(useInbox());

  // J and K open the next or previous request, or the next agent while one is open on the right (⌘N and ⌘, are the
  // app's, in palette/useCommands.ts). The tree's own type-ahead takes a letter only when a row starts with it, and then
  // this shortcut doesn't fire (shortcutFor).
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const id = shortcutFor(event, ["nextLane", "previousLane"], isTypingTarget(event.target));
      if (!id) return;
      // Pages with a list of their own (Tasks, Automations, Needs you) and Settings take J and K themselves.
      if (["tasks", "pull", "automations", "asks", "settings", "hosting"].includes(store.get().view.kind)) return;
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
  const signedIn = !!state.account?.signedIn;
  const more = ["tasks", "pull", "work", "pages", "page", "usage", "search", "session"].includes(view.kind);
  const at = (kind: View["kind"]) => (view.kind === kind ? "page" : undefined);
  return (
    <nav aria-label="Sidebar" hidden={hidden} className="flex w-(--tree) shrink-0 flex-col border-r border-hairline bg-surface-chrome">
      <div className="shrink-0 px-2.5">
        <Place icon={<Search size={15} />} label="Search" title={`Search ${shortcutText("palette")}`} onClick={onSearch}><kbd aria-hidden>{shortcutText("palette")}</kbd></Place>
        <Place icon={<Plus size={15} />} label="New request" current={view.kind === "new"} title={`Write a request for an agent, then choose its project ${shortcutText("newRequest")}`}
          onClick={() => store.show({ kind: "new" })}><kbd aria-hidden>{shortcutText("newRequest")}</kbd></Place>
        <Place icon={<Bell size={15} />} label="Needs you" name={waiting ? `Needs you, ${waiting}` : "Needs you"} title={`Needs you ${shortcutText("goNeedsYou")}`}
          current={view.kind === "asks"} onClick={() => store.show({ kind: "asks" })}><NeedsCount count={waiting} /></Place>
        <Place icon={<Clock size={15} />} label="Automations" current={view.kind === "automations"} onClick={() => store.show({ kind: "automations" })} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2.5 pb-3">
        <Tree label="Bots and projects" reveal={`${selected}|${hidden}|${hosted}`}>
          <BotsTree />
          <GoalsTree />
          {!empty && (
            <TreeItem id="projects" name="Projects, add one" title="New project…" className={SECTION} rowClassName={SECTION_HEAD} onActivate={() => store.newProject.open()}
              row={<><span className="min-w-0 flex-1 truncate">Projects</span><HeadButton title="New project…" onClick={() => store.newProject.open()}><Plus size={14} /></HeadButton></>} />
          )}
          {/* This computer's projects in the person's groups (a group where its first project stood), then the cloud's. */}
          {sections.map(({ group, folders: grouped, count }, index) => group ? (
            <GroupItem key={group.id} group={group} folders={grouped} count={count} moreOpen={state.moreOpen}
              selected={selected} held={held} asks={asks} store={store} />
          ) : grouped.map((folder, place) => {
            const before = place > 0 ? grouped[place - 1] : sections[index - 1]?.group ? undefined : sections[index - 1]?.folders.at(-1);
            return <FolderItem key={folder.id} folder={folder} tight={(!index && !place) || (!!before && !before.requests.length && !folder.requests.length)} title={`${folder.root ?? folder.name} · ${HOST}`} open={!!state.moreOpen[folder.id]}
              selected={selected} held={held} asks={asks} store={store} />;
          }))}
          {cloudFolders.map((folder) => (
            <FolderItem key={folder.id} folder={folder} cloud title={[folder.name, folder.teamTitle, CLOUD_HOST].filter(Boolean).join(" · ")}
              open={!!state.moreOpen[folder.id]} selected={selected} held={held} asks={asks} store={store} />
          ))}
          <HostedRuns tasks={state.host.live.tasks} current={hosted} store={store} />
          <RemoteTree />
          {/* With no project yet, the way to add one is a row the keyboard reaches too. */}
          {empty && <TreeItem id="add-folder" name="New project…" className={SECTION} rowClassName="text-fg-secondary" onActivate={() => store.newProject.open()}
            row={<><span className="flex w-4 shrink-0 justify-center"><FolderPlus aria-hidden size={15} /></span>New project…</>} />}
        </Tree>
        {state.account && !signedIn && (
          <p className="mt-5 px-2 text-xs text-fg-tertiary">
            {signedOutNote}{" "}
            <button className="rounded-sm text-fg-secondary underline-offset-2 hover:underline" onClick={() => store.showSignIn()}>Sign in</button>
          </p>
        )}
      </div>
      <div className="shrink-0 px-2.5 pt-1 pb-2.5">
        <GettingStarted />
        <UpdateRow />
        <div className="flex items-center gap-1">
          <button type="button" className="tree-row min-w-0 flex-1" title={`Settings ${shortcutText("settings")}`} onClick={() => store.show({ kind: "settings", section: "general" })}>
            <span aria-hidden className="flex w-4 shrink-0 justify-center text-fg-secondary"><SlidersHorizontal size={15} /></span>Settings
          </button>
          <NeverAsks />
          <Menu label="More" width="w-56" place="above-right" className="shrink-0" triggerClassName={`${ICON_TRIGGER} ${more ? "bg-selection text-fg" : ""}`} trigger={<Ellipsis size={16} />}>
            <MenuItem aria-current={at("tasks")} onClick={() => store.show({ kind: "tasks" })}><ListChecks size={14} />Tasks and pull requests</MenuItem>
            {signedIn && <MenuItem aria-current={at("work")} onClick={() => store.show({ kind: "work" })}><ListTodo size={14} />Team work<kbd className="ml-auto">{shortcutText("goTeamWork")}</kbd></MenuItem>}
            {signedIn && Object.keys(state.teamPages.teams).length > 0 && (
              <MenuItem aria-current={at("pages")} onClick={() => store.show({ kind: "pages" })}><FileText size={14} />Team pages</MenuItem>
            )}
            <MenuItem aria-current={at("usage")} onClick={() => store.show({ kind: "usage" })}><ChartNoAxesColumn size={14} />Usage</MenuItem>
            <MenuItem aria-current={at("search")} onClick={() => store.show({ kind: "search" })}><TextSearch size={14} />Search sessions<kbd className="ml-auto">{shortcutText("searchSessions")}</kbd></MenuItem>
            <MenuItem onClick={() => store.newProject.open()}><FolderPlus size={14} />New project…</MenuItem>
            {!state.goals.locked && <MenuItem onClick={() => store.goals.sheet({ kind: "new", from: NO_WORDS })}><Goal size={14} />New goal…</MenuItem>}
            <MenuItem onClick={onShortcuts}><Keyboard size={14} />Keyboard shortcuts<kbd className="ml-auto">{shortcutText("shortcuts")}</kbd></MenuItem>
            {signedIn ? <>
              <p role="presentation" className="mt-1 truncate border-t border-hairline px-2 pt-2 pb-1 text-xs text-fg-secondary" title={state.account?.email ?? undefined}>{state.account?.email}</p>
              <MenuItem onClick={() => void store.signOut()}>Sign out</MenuItem>
            </> : state.account && <MenuItem onClick={() => store.showSignIn()}>Sign in to Vixentio</MenuItem>}
          </Menu>
        </div>
      </div>
    </nav>
  );
}

/** Never ask is on: said in the warning colour, one click from the switch. */
function NeverAsks() {
  const [state, store] = useStore();
  if (!state.runWithoutAsking.on) return null;
  return (
    <button type="button" onClick={() => store.show({ kind: "settings", section: "agents" })}
      title={`Agents on ${THIS_HOST.inSentence} edit files and run commands without asking you. Open Settings, Agents.`}
      className="flex h-6 shrink-0 items-center gap-1.5 rounded-control px-1.5 text-xs text-warning hover:bg-hover">
      <ShieldAlert size={13} aria-hidden />Never asks
    </button>
  );
}

/** A thin bar under the work, drawn only while there is something to say: a folder a change is tried in, hosting, what
 *  still runs, a limit that is near, an engine that isn't ready. Its room is always kept, so nothing moves under a pointer
 *  when it comes or goes. `sidebar`: the sidebar shows, and says Never asks itself. */
export function StatusBar({ sidebar }: { sidebar: boolean }) {
  const [state, store] = useStore();
  const { engine, account } = state;
  const health = engineHealth(engine);
  const ready = engine.state === "ready";
  const starting = engine.state === "starting" || engine.state === "restarting";
  const words = ready ? null : engine.message ?? (starting ? "Starting engine…" : "Engine unavailable");
  return <>
    <span role="status" className="sr-only">{words}</span>
    <footer className="flex h-7 shrink-0 items-center border-t border-hairline bg-surface-chrome px-2 text-xs text-fg-secondary has-[>span:empty]:invisible">
      <span className="ml-auto flex min-w-0 shrink items-center gap-1">
        {/* The demo build (demo/README.md): its data is the preview's samples, said quietly. */}
        {import.meta.env.VITE_DEMO === "1" && (
          <span className="shrink-0 px-1.5 text-fg-tertiary" title="Sample data; nothing here is real or sent anywhere.">Demo data</span>
        )}
        {!sidebar && <NeverAsks />}
        <FolderTryStatus />
        {account?.signedIn && <HostStatus />}
        <KeepAwakeStatus />
        <RunningStatus />
        <AgentLimits near />
        {words && <span className="flex h-6 min-w-0 items-center truncate px-1.5"><StatusDot tone={starting ? "waiting" : "failed"} word={words} /></span>}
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
  </>;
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
