import { useWindow } from "@vixentio/ui/window";
import { Button, PICKER, Segmented, Select, StatusDot } from "@vixentio/ui";
import { ChevronDown, GitPullRequest, ListChecks, Plus, RefreshCw, SearchX } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";

import { github } from "../ipc.ts";
import { agentName } from "../model/agents.ts";
import { hostList } from "../model/codeHost.ts";
import { shortAge } from "../model/localBots.ts";
import { MERGES_EMPTY, PULL_SCOPES, PULLS_EMPTY, pullsProblem, type PullScope } from "../model/projectPulls.ts";
import { checkMessage, watchPulls, type FailedCheck, type PullSnapshot } from "../model/pullStatus.ts";
import type { StateWord } from "../model/words.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { InlineMarkdown } from "./Markdown.tsx";
import { RowsLoading } from "./PageLoading.tsx";
import { EmptyTable, FilterMenu, Glyph, PageHeader, PageTabs, ROW, ROW_BUTTON, SearchField, TD, Th } from "./PageTable.tsx";
import {
  filterTasks, projectPullRows, pullRequestRows, requestRows, TASK_STATES, TASKS_TABS, taskProjects, type TaskOpen, type TaskRow, type TaskState, type TasksTab,
} from "./taskRows.ts";
import { boardCards, boardTodos } from "./board.ts";
import { BoardView } from "./BoardView.tsx";
import { NightShift } from "./NightShift.tsx";
import { useProjectPulls } from "./usePullPage.ts";
import { useStore } from "./useStore.ts";

const ALL_PROJECTS = "";
const NO_WORK: never[] = [];
/** The list and project chosen last, so opening a pull request and coming back finds them again (this run of the app). */
const chosenLast: { scope: PullScope; project: string | null } = { scope: "here", project: null };

export function usePullStatus(targets: string) {
  const win = useWindow();
  const [snapshot, setSnapshot] = useState<PullSnapshot>({ statuses: {}, signedOut: false });
  useEffect(() => {
    const urls = targets.split("\n").filter(Boolean);
    if (!urls.length) return;
    const watch = watchPulls(urls, {
      ...github, visible: () => win.document.visibilityState !== "hidden", change: setSnapshot,
      schedule(callback, ms) {
        const timer = window.setTimeout(callback, ms);
        return () => window.clearTimeout(timer);
      },
    });
    const refresh = () => void watch.refresh();
    // Defer until the mount survives React's development cleanup.
    queueMicrotask(refresh);
    win.addEventListener("focus", refresh);
    win.document.addEventListener("visibilitychange", refresh);
    return () => {
      watch.stop();
      win.removeEventListener("focus", refresh);
      win.document.removeEventListener("visibilitychange", refresh);
    };
  }, [targets, win]);
  return snapshot;
}

/**
 * Tasks: this computer's pull requests and requests, and the team's, in one table each (a project picker beside the title, tabs, Filters and a search, a table of rows that open
 * what they name). Drawn from what the window holds at once; the team's list refreshes quietly behind it.
 */
export function TasksPage({ tab = "pulls" }: { tab?: TasksTab }) {
  const [state, store] = useStore();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<TaskState>("all");
  const [project, setProject] = useState(ALL_PROJECTS);
  const [chosenScope, setScope] = useState<PullScope>(chosenLast.scope);
  const [chosenProject, setGitHubProject] = useState(chosenLast.project);
  const signedIn = !!state.account?.signedIn;
  useEffect(() => {
    if (signedIn) void store.loadWork();
  }, [signedIn, store]);

  const requests = useMemo(() => state.order.flatMap((id) => state.requests[id] ?? []), [state.order, state.requests]);
  // One of GitHub's lists is always of one project: the one chosen, else the newest request's.
  const scope = tab === "pulls" && state.projects.length ? chosenScope : "here";
  const gitHubProject = scope === "here" ? null
    : [chosenProject, ...requests.map((request) => request.projectId)].map((id) => state.projects.find((each) => each.id === id)).find(Boolean) ?? state.projects[0]!;
  const lists = useProjectPulls(gitHubProject?.id ?? null);
  const work = signedIn ? state.work.items : NO_WORK;
  const me = state.account?.userId ?? null;
  // Stable across unrelated lane updates, reordering and filters.
  const targets = useMemo(() => pullRequestRows(requests, []).flatMap(row => row.url ?? []).sort().join("\n"), [requests]);
  const { statuses, signedOut, hosts } = usePullStatus(gitHubProject ? "" : targets);
  const all = useMemo(() => scope !== "here" ? (lists.value ? projectPullRows(lists.value, scope, requests) : [])
    : tab === "pulls" ? pullRequestRows(requests, work, me, statuses) : requestRows(requests, work, me),
    [tab, scope, lists.value, requests, work, me, statuses]);
  const board = tab === "board", night = tab === "night";
  // The board's own drafts name projects too, before anything of theirs was started.
  const projects = useMemo(() => {
    const named = taskProjects(all);
    return board ? [...new Set([...named, ...state.projects.map((each) => each.name)])].sort((a, b) => a.localeCompare(b)) : named;
  }, [all, board, state.projects]);
  const chosen = !gitHubProject && projects.includes(project) ? project : ALL_PROJECTS;
  const rows = filterTasks(all, { query, state: status, project: chosen || null });
  const filtered = !!query.trim() || status !== "all" || chosen !== ALL_PROJECTS;

  const chosenID = state.projects.find((each) => each.name === chosen)?.id ?? null;
  const cards = useMemo(() => board ? boardCards(requests, work, me, statuses, (row) => filterTasks([row], { query, state: "all", project: chosen || null }).length > 0) : null,
    [board, requests, work, me, statuses, query, chosen]);

  const open = (target: TaskOpen) => target.kind === "request" ? store.show({ kind: "thread", id: target.id })
    : target.kind === "pull" ? store.show({ kind: "pull", url: target.url, request: target.request }) : store.openWork(target.item);
  const clear = () => { setQuery(""); setStatus("all"); setProject(ALL_PROJECTS); };

  return (
    <section aria-label="Tasks" className="@container flex h-full min-h-0 flex-col">
      <PageHeader title="Tasks"
        beside={gitHubProject ? (
          <Select label="Project" value={gitHubProject.id} onChange={(id) => { chosenLast.project = id; setGitHubProject(id); }} width="min-w-44"
            options={state.projects.map((each) => ({ value: each.id, label: each.name }))}
            triggerClassName={`${PICKER} border border-hairline px-2! text-[13px] text-fg-secondary`}
            trigger={<><span className="max-w-48 truncate">{gitHubProject.name}</span><ChevronDown size={13} aria-hidden /></>} />
        ) : !night && projects.length > 0 && (
          <Select label="Project" value={chosen} onChange={setProject} width="min-w-44"
            options={[{ value: ALL_PROJECTS, label: "All projects" }, ...projects.map((name) => ({ value: name, label: name }))]}
            triggerClassName={`${PICKER} border border-hairline px-2! text-[13px] text-fg-secondary`}
            trigger={<><span className="max-w-48 truncate">{chosen || "All projects"}</span><ChevronDown size={13} aria-hidden /></>} />
        )}
        actions={<>
          {signedIn && (
            <Button size="sm" variant="plain" aria-label="Refresh the team’s work" title="Refresh the team’s work" disabled={state.work.loading}
              onClick={() => void store.loadWork()}>
              <RefreshCw size={13} className={state.work.loading ? "animate-spin motion-reduce:animate-none" : ""} />
            </Button>
          )}
          <Button variant="quiet" onClick={() => store.show({ kind: "new" })}><Plus size={13} aria-hidden />New request</Button>
        </>} />
      <PageTabs label="Tasks" tabs={TASKS_TABS} value={tab} onChange={(next) => store.show({ kind: "tasks", tab: next })}>
        {!board && !night && <FilterMenu groups={[{ label: "State", value: status, options: TASK_STATES, onChange: (next) => setStatus(next as TaskState) }]} />}
        {!night && <SearchField value={query} onChange={setQuery} label={tab === "pulls" ? "Search pull requests" : "Search requests"}
          placeholder={tab === "pulls" ? "Search pull requests" : "Search requests"} />}
      </PageTabs>
      {tab === "pulls" && state.projects.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-6 pt-3 pb-1">
          <Segmented label="Which pull requests" options={PULL_SCOPES} value={scope} onChange={(next) => { chosenLast.scope = next; setScope(next); }} />
          {scope !== "here" && lists.value?.more[scope] && <span className="text-xs text-fg-tertiary">The newest 50. {lists.value.gitlab ? "GitLab" : "GitHub"} may have more.</span>}
          {scope !== "here" && lists.value?.gitlab && <span className="text-xs text-fg-tertiary">Merge requests on GitLab. Open one to see its pipeline and comments.</span>}
        </div>
      )}
      {scope !== "here" && lists.error && (
        <p role={lists.value ? "status" : "alert"} className="flex shrink-0 items-center gap-2 px-6 pt-2 text-xs text-fg-secondary">
          {pullsProblem(lists.error, !!lists.value)}
          {lists.error.reason !== "noGitHub" && <Button size="sm" variant="plain" disabled={lists.loading} onClick={() => void lists.refresh()}>Try again</Button>}
        </p>
      )}
      {tab === "pulls" && !gitHubProject && targets && signedOut && (
        <p role="status" className="shrink-0 px-6 py-2 text-xs text-fg-secondary">Sign in to {hostList(hosts ?? [])} with gh to see live status</p>
      )}
      {signedIn && !night && state.work.failure && (
        <p className="flex shrink-0 items-center gap-2 px-6 pt-2 text-xs text-fg-secondary">
          Couldn’t read the team’s work.
          <Button size="sm" variant="plain" onClick={() => void store.loadWork()}>Try again</Button>
        </p>
      )}
      <div role="tabpanel" aria-label={tab === "pulls" ? "Pull requests" : board ? "Board" : night ? "Night shift" : "Requests"} className={`min-h-0 flex-1 ${board || night ? "" : "overflow-auto"}`}>
        {night ? <NightShift /> : cards ? (
          <BoardView cards={cards} todos={chosen && !chosenID ? [] : boardTodos(state.todos, state.projects, chosenID, query)} project={chosenID} filtered={!!query.trim()} open={open}
            showAll={() => { setStatus("done"); store.show({ kind: "tasks", tab: "requests" }); }} />
        ) : scope !== "here" ? (lists.value
          ? <PullTable rows={rows} open={open} empty={all.length === 0} filtered={filtered} clear={clear} signedIn={signedIn} signedOut={false} nothing={(lists.value.gitlab ? MERGES_EMPTY : PULLS_EMPTY)[scope]} />
          : !lists.error && <RowsLoading label="Reading the pull requests…" />
        ) : tab === "pulls"
          ? <PullTable signedOut={signedOut} rows={rows} open={open} empty={all.length === 0} filtered={filtered} clear={clear} signedIn={signedIn} />
          : <RequestTable rows={rows} open={open} empty={all.length === 0} filtered={filtered} clear={clear} newRequest={() => store.show({ kind: "new" })} />}
      </div>
    </section>
  );
}

interface TableProps { rows: TaskRow[]; open: (target: TaskOpen) => void; empty: boolean; filtered: boolean; clear: () => void }

/** The second line under a title: the project, the team and who asked, and the branch in mono. */
function Context({ row }: { row: TaskRow }) {
  const words = [row.project, row.where, row.by].filter(Boolean);
  if (!words.length && !row.branch) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-fg-tertiary">
      {words.length > 0 && <span className="shrink-0 truncate">{words.join(" · ")}</span>}
      {row.branch && <span className="min-w-0 truncate font-mono text-[11px]" title={row.branch}>{row.branch}</span>}
    </span>
  );
}

function Title({ row, open }: { row: TaskRow; open: TableProps["open"] }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <button type="button" className={ROW_BUTTON} title={row.title} onClick={(event) => { event.stopPropagation(); open(row.open); }}>{row.title}</button>
      <Context row={row} />
    </span>
  );
}

function Updated({ at }: { at: number }) {
  return <span className="font-mono text-[11px] text-fg-tertiary tabular-nums" title={at ? new Date(at).toLocaleString() : undefined}>{at ? shortAge(at, Date.now()) : ""}</span>;
}

function StateCell({ row }: { row: TaskRow }) {
  return <span className="flex min-w-0 items-center gap-2 text-xs text-fg-secondary"><Glyph tone={row.state.tone} /><span className="truncate">{row.state.word}</span></span>;
}

function NoMatch({ colSpan, clear }: { colSpan: number; clear: () => void }) {
  return <EmptyTable colSpan={colSpan} icon={SearchX} title="Nothing matches" action={<Button size="sm" variant="quiet" onClick={clear}>Clear the search and filters</Button>}>
    No row has these words in its title, project or branch with the filters chosen.
  </EmptyTable>;
}

function Dots({ words }: { words: (StateWord | null)[] }) {
  return <div className="flex flex-col items-start gap-0.5 py-2 text-xs">
    {words.map(word => word && <StatusDot key={word.word} {...word} className="max-w-full" wordClassName="whitespace-normal! text-clip!" />)}
  </div>;
}

function FailedCheckRow({ check, thread }: { check: FailedCheck; thread?: string }) {
  const [, store] = useStore();
  const [send, setSend] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  async function sendCheck() {
    if (!thread || send === "sending" || send === "sent") return;
    setSend("sending");
    const sent = await store.steer(thread, checkMessage(check), undefined, "app");
    setSend(sent ? "sent" : "failed");
  }
  return (
    <tr className="border-b border-hairline">
      <td />
      <td colSpan={4} className={`${TD} py-1.5`}>
        <div className="flex items-center gap-3 text-xs text-fg-secondary">
          <StatusDot tone="failed" word="Failed" className="shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={check.name}>
            <InlineMarkdown text={check.name || "Unnamed check"} compact />
          </span>
          {send === "failed" && <span role="status">Couldn’t send</span>}
          {send === "sent" ? <span role="status">Sent to the agent</span> : thread && check.name &&
            <Button size="sm" variant="quiet" disabled={send === "sending"} onClick={() => void sendCheck()}>
              {send === "sending" ? "Sending…" : "Send to the agent"}
            </Button>}
        </div>
      </td>
    </tr>
  );
}

function PullTable({ rows, open, empty, filtered, clear, signedIn, signedOut, nothing }: TableProps & {
  signedIn: boolean; signedOut: boolean; nothing?: { title: string; words: string };
}) {
  return (
    <table className="w-full table-fixed border-collapse">
      <thead className="sticky top-0 z-10 bg-surface-content"><tr className="border-b border-hairline">
        <Th className="w-24">Number</Th><Th>Title and context</Th><Th className="w-40 @min-[1000px]:w-48">Checks</Th>
        <Th className="w-44 @min-[1000px]:w-52">State</Th><Th className="w-20 text-right">Updated</Th>
      </tr></thead>
      <tbody>
        {rows.map((row) => (
          <Fragment key={row.key}>
            <tr className={ROW} onClick={() => open(row.open)}>
              <td className={`${TD} font-mono text-xs text-fg-secondary tabular-nums`}>{row.number === null ? "" : `${row.merge ? "!" : "#"}${row.number}`}</td>
              <td className={TD}><Title row={row} open={open} /></td>
              <td className={`${TD} text-xs text-fg-secondary`} title={row.checksTitle ?? undefined}>
                {row.words ? <Dots words={row.words.checks} /> : row.checks}
              </td>
              <td className={TD}>
                {row.words ? <Dots words={[row.state, row.words.review, row.words.conflict]} />
                  : row.live === null && !signedOut ? <Dots words={[{ word: "Status unavailable", tone: "waiting" }]} />
                  : <StateCell row={row} />}
              </td>
              <td className={`${TD} text-right`}><Updated at={row.updatedAt} /></td>
            </tr>
            {row.live?.failures.map((check, i) => (
              <FailedCheckRow key={JSON.stringify([row.url, row.steer, check, i])} check={check} thread={row.steer} />
            ))}
          </Fragment>
        ))}
        {!rows.length && (empty
          ? nothing ? <EmptyTable colSpan={5} icon={GitPullRequest} title={nothing.title}>{nothing.words}</EmptyTable>
          : <EmptyTable colSpan={5} icon={GitPullRequest} title="No pull requests yet">
              When you publish a request’s change, its pull request is listed here{signedIn ? ", with the ones your teams published" : ""}.
            </EmptyTable>
          : filtered && <NoMatch colSpan={5} clear={clear} />)}
      </tbody>
    </table>
  );
}

function RequestTable({ rows, open, empty, filtered, clear, newRequest }: TableProps & { newRequest: () => void }) {
  return (
    <table className="w-full table-fixed border-collapse">
      <thead className="sticky top-0 z-10 bg-surface-content"><tr className="border-b border-hairline">
        <Th>Title and context</Th><Th className="w-28 @min-[1000px]:w-32">Agents</Th><Th className="w-40 @min-[1000px]:w-48">State</Th><Th className="w-20 text-right">Updated</Th>
      </tr></thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className={ROW} onClick={() => open(row.open)}>
            <td className={TD}><Title row={row} open={open} /></td>
            <td className={TD}>
              {row.agents.length > 0 && <span className="flex items-center gap-1.5" title={row.agents.map((kind) => agentName(kind)).join(", ")}>
                {row.agents.map((kind) => <ProductMark key={kind} kind={kind} size={14} />)}
                <span className="sr-only">{row.agents.map((kind) => agentName(kind)).join(", ")}</span>
              </span>}
            </td>
            <td className={TD}><StateCell row={row} /></td>
            <td className={`${TD} text-right`}><Updated at={row.updatedAt} /></td>
          </tr>
        ))}
        {!rows.length && (empty
          ? <EmptyTable colSpan={4} icon={ListChecks} title="No requests yet" action={<Button size="sm" variant="quiet" onClick={newRequest}><Plus size={13} aria-hidden />New request</Button>}>
              Requests you start on this computer are listed here, with your teams’ when you’re signed in.
            </EmptyTable>
          : filtered && <NoMatch colSpan={4} clear={clear} />)}
      </tbody>
    </table>
  );
}
