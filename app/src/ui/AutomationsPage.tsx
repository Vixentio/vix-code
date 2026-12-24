import { Button, OBJECT } from "@vixentio/ui";
import { CalendarClock, ChevronRight, History, Plus, RefreshCw, SearchX } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";

import { characterOf } from "../model/avatars.ts";
import { accountsPending, botCharacter, cadenceWord, CHECKING_HINT, CHECKING_WORD, shortAge, templateGroups, templateLine, WAITING_WORD, waitingHint, whenWord, type TemplateID } from "../model/localBots.ts";
import {
  AUTOMATIONS_TABS, automationRows, filterAutomations, filterRuns, RESULTS, runCounts, runRows, WHERE,
  type AutomationFace, type AutomationOpen, type AutomationsTab, type RunResult, type Where,
} from "./automationRows.ts";
import { EmptyTable, FilterMenu, Glyph, PageHeader, PageTabs, ROW, ROW_BUTTON, SearchField, TD, Th, WIDE_ONLY } from "./PageTable.tsx";
import { afterPaint, usePainted } from "./afterPaint.ts";
import { BotAvatar, TemplateAvatar } from "./BotAvatar.tsx";
import { CATEGORY_ICONS } from "./templateIcons.ts";
import { useStore } from "./useStore.ts";
import { WaitingPicture } from "./WaitingPicture.tsx";

/** At most this many routines have their runs read when Runs opens (one call each; the rest read when opened). */
const ROUTINES_READ = 20;

/**
 * Automations: the person's scheduled tasks, this computer's bots that run on a schedule and the team's routines, then their runs with four counters,
 * in tabs with Filters and a search over a table; templates when there is nothing yet.
 * Drawn from what the window holds; the lists are read again quietly when the page opens.
 */
export function AutomationsPage({ tab = "automations" }: { tab?: AutomationsTab }) {
  const [state, store] = useStore();
  const [query, setQuery] = useState("");
  const [where, setWhere] = useState<Where>("all");
  const [result, setResult] = useState<"all" | RunResult>("all");
  const signedIn = !!state.account?.signedIn;
  const available = state.engine.features?.bots === "available";
  const { localBots, bots, scheduled, requests, projects } = state;
  const now = Date.now();

  // Each refresh publishes loading and results to the whole window. Paint the cached rows before starting those reads.
  useEffect(() => afterPaint(() => {
    if (available) void store.localBots.load();
    if (signedIn) void store.bots.load();
  }), [available, signedIn, store]);

  const routines = useMemo(() => bots.teams.flatMap((team) => team.routines), [bots.teams]);
  useEffect(() => {
    if (tab !== "runs") return;
    const missing = routines.slice(0, ROUTINES_READ).filter((routine) => !bots.runs[routine.id]);
    if (!missing.length) return;
    return afterPaint(() => {
      for (const routine of missing) void store.bots.runs(routine.id);
    });
  }, [tab, routines, bots.runs, store]);

  const local = available ? localBots.list : [];
  const teams = signedIn ? bots.teams : [];
  const tasks = { tasks: scheduled.tasks, requests, projects };
  const automations = useMemo(() => tab === "automations" ? automationRows(local, teams, now, tasks) : [], [tab, local, teams, now, scheduled.tasks, requests, projects]);
  const runs = useMemo(() => tab === "runs" ? runRows(local, {
    messages: Object.fromEntries(Object.entries(localBots.messages).map(([id, conversation]) => [id, conversation.items])),
    observed: localBots.observed,
  }, teams, bots.runs, tasks) : [], [tab, local, localBots.messages, localBots.observed, teams, bots.runs, scheduled.tasks, requests, projects]);
  const loading = localBots.loading || bots.loading || routines.some((routine) => bots.runs[routine.id]?.loading);

  const open = (target: AutomationOpen) =>
    target.kind === "task" ? store.scheduled.openSheet(target.id) : target.kind === "request" ? store.show({ kind: "thread", id: target.id }) : target.kind === "bot" ? store.show({ kind: "bot", id: target.id }) : store.show({ kind: "bots", select: `routine:${target.id}` });
  const clear = () => { setQuery(""); setWhere("all"); setResult("all"); };
  const newBot = available ? () => store.localBots.openSheet() : null;
  const newTask = scheduled.loaded && !scheduled.locked && projects.length ? () => store.scheduled.openSheet() : null;

  return (
    <section aria-label="Automations" className="@container flex h-full min-h-0 flex-col">
      <PageHeader title="Automations"
        actions={<>
          <Button size="sm" variant="plain" aria-label="Refresh" title="Refresh" disabled={loading}
            onClick={() => {
              if (available) void store.localBots.load();
              if (signedIn) void store.bots.load().then(() => { if (tab === "runs") for (const r of routines.slice(0, ROUTINES_READ)) void store.bots.runs(r.id); });
            }}>
            <RefreshCw size={13} className={loading ? "animate-spin motion-reduce:animate-none" : ""} />
          </Button>
          {newBot && <Button variant="plain" onClick={newBot}>New bot</Button>}
          {newTask && (tab === "runs" || automations.length > 0) && <Button variant="primary" disabled={store.scheduled.full()} onClick={newTask}><Plus size={13} aria-hidden />New scheduled task</Button>}
        </>} />
      <PageTabs label="Automations" tabs={AUTOMATIONS_TABS} value={tab} onChange={(next) => store.show({ kind: "automations", tab: next })}>
        <FilterMenu groups={[
          { label: "Where", value: where, options: WHERE, onChange: (next) => setWhere(next as Where) },
          ...(tab === "runs" ? [{ label: "Result", value: result, options: RESULTS, onChange: (next: string) => setResult(next as "all" | RunResult) }] : []),
        ]} />
        <SearchField value={query} onChange={setQuery} label={tab === "runs" ? "Search runs" : "Search automations"}
          placeholder={tab === "runs" ? "Search runs" : "Search automations"} />
      </PageTabs>
      {scheduled.problem && <p role="alert" className="shrink-0 px-6 pt-2 text-xs text-warning">{scheduled.problem}</p>}
      {signedIn && bots.failure && <p className="shrink-0 px-6 pt-2 text-xs text-fg-secondary">Couldn’t read your teams’ routines: {bots.failure}</p>}
      <div role="tabpanel" aria-label={tab === "runs" ? "Runs" : "Automations"} className="min-h-0 flex-1 overflow-auto">
        {tab === "runs" ? (<>
          <Counters counts={runCounts(runs, now)} />
          <RunsTable rows={filterRuns(runs, { query, where, result })} empty={!runs.length} open={open} clear={clear} now={now} />
        </>) : (
          <AutomationsTable rows={filterAutomations(automations, { query, where })} empty={!automations.length} open={open} clear={clear}
            now={now} newBot={newBot} newTask={newTask} query={query} templates={available ? (id) => store.localBots.openSheet(id, state.projects[0]?.id ?? null) : null} />
        )}
      </div>
    </section>
  );
}

function Face({ face, size = 24 }: { face: AutomationFace; size?: number }) {
  if ("task" in face) return <span aria-hidden className={`grid shrink-0 place-items-center text-fg-secondary ${size > 20 ? "size-6 rounded-[7px] border border-edge" : "size-4"}`}><CalendarClock size={size > 20 ? 14 : 13} /></span>;
  return "bot" in face
    ? <BotAvatar character={botCharacter(face.bot)} size={size} />
    : <BotAvatar character={characterOf(face.seed)} size={size} />;
}

/** A run's time: "Today 12:30", "Yesterday 19:41", "Thu 04:41", else its date. */
function runWhen(at: number, now: number): string {
  const words = whenWord(at, now);
  return /^\d/.test(words) && words.includes(":") ? `Today ${words}` : words;
}

function Age({ at, now }: { at: number; now: number }) {
  return <span className="shrink-0 font-mono text-[11px] text-fg-tertiary tabular-nums" title={new Date(at).toLocaleString()}>{shortAge(at, now)}</span>;
}

function NoMatch({ colSpan, clear }: { colSpan: number; clear: () => void }) {
  return <EmptyTable colSpan={colSpan} icon={SearchX} title="Nothing matches" action={<Button size="sm" variant="quiet" onClick={clear}>Clear the search and filters</Button>}>
    No row has these words in its name or project with the filters chosen.
  </EmptyTable>;
}

type Templates = ((id: TemplateID) => void) | null;

function AutomationsTable({ rows, empty, open, clear, now, newBot, newTask, query, templates }: {
  rows: ReturnType<typeof filterAutomations>; empty: boolean; open: (target: AutomationOpen) => void; clear: () => void; now: number;
  newBot: (() => void) | null; newTask: (() => void) | null; query: string; templates: Templates;
}) {
  return (<>
    <table className="w-full table-fixed border-collapse">
      <thead className="sticky top-0 z-10 bg-surface-content"><tr className="border-b border-hairline">
        <Th>Name</Th><Th className="w-40 @min-[1000px]:w-56">Runs</Th><Th className="w-56 @min-[1000px]:w-64">Last run</Th>
        <Th className={`w-32 ${WIDE_ONLY}`}>Project</Th><Th className="w-28">State</Th>
      </tr></thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className={ROW} onClick={() => open(row.open)}>
            <td className={TD}>
              <span className="flex min-w-0 items-center gap-3">
                <Face face={row.face} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <button type="button" className={ROW_BUTTON} title={row.name} onClick={(event) => { event.stopPropagation(); open(row.open); }}>{row.name}</button>
                  <span className="truncate text-xs text-fg-tertiary" title={row.does}>{[row.where, row.does].filter(Boolean).join(" · ")}</span>
                </span>
              </span>
            </td>
            <td className={`${TD} truncate text-xs text-fg-secondary`} title={row.when}>{row.when}</td>
            <td className={TD}>
              {row.last && <span className="flex min-w-0 items-center gap-2 text-xs text-fg-secondary" title={`${row.last.word}, ${whenWord(row.last.at, now)}`}>
                <Glyph tone={row.last.tone} /><span className="min-w-0 truncate">{row.last.word}</span><Age at={row.last.at} now={now} />
              </span>}
            </td>
            <td className={`${TD} ${WIDE_ONLY} truncate font-mono text-[11px] text-fg-secondary`} title={row.project ?? undefined}>{row.project}</td>
            <td className={TD}><span className="flex items-center gap-2 text-xs text-fg-secondary"><Glyph tone={row.state.tone} /><span className="truncate">{row.state.word}</span></span></td>
          </tr>
        ))}
        {!rows.length && (empty
          ? <EmptyTable colSpan={5} icon={CalendarClock} title="No automations yet"
              action={newTask && <Button variant="primary" onClick={newTask}><Plus size={13} aria-hidden />New scheduled task</Button>}>
              Have an agent do something every day, week or month. Its change waits for your review.
            </EmptyTable>
          : <NoMatch colSpan={5} clear={clear} />)}
      </tbody>
    </table>
    {empty && templates && <TemplateList query={query} use={templates} newBot={newBot} />}
  </>);
}

/**
 * Where nothing runs yet, the bots' starting points: the groups New
 * bot shows, each a card of rows (the face, the name, its line), the page's search narrowing them. Templates that wait for
 * a connected account sit quietly at the end of their group and open nothing.
 */
function TemplateList({ query, use, newBot }: { query: string; use: (id: TemplateID) => void; newBot: (() => void) | null }) {
  const heading = useId();
  const [state, store] = useStore();
  // A template that reads a connected account is listed with the others once one is connected.
  const { list: accounts, offered } = state.localBots.accounts;
  useEffect(() => {
    if (!accounts) return afterPaint(() => void store.localBots.accounts());
  }, [accounts, store]);
  const all = useMemo(() => templateGroups(query, "all", accounts, offered), [query, accounts, offered]);
  // Until the connected accounts are first read, their templates say so neutrally: nothing waits yet.
  const checking = accountsPending(state.localBots.accounts, !!state.account?.signedIn && !state.localOnly, state.engine.features?.connectors === "available");
  // The page paints at once with the first row of groups (what a window shows under the empty list); the rest are drawn
  // in the task after that paint. The grid fills row by row, so nothing drawn first moves.
  const painted = usePainted();
  const groups = painted || query ? all : all.slice(0, 2);
  return (
    <section aria-labelledby={heading} className="mx-auto w-full max-w-[960px] px-6 pb-16">
      <div className="mb-2 flex h-8 items-center gap-2 px-1">
        <h2 id={heading} className="mr-auto text-[13px] font-medium text-fg">Or let a bot watch and write to you</h2>
        {newBot && <Button size="sm" variant="quiet" onClick={newBot}><Plus size={13} aria-hidden />Blank bot</Button>}
      </div>
      {all.length === 0
        ? <p className="px-1 py-3 text-[13px] text-fg-tertiary">No template has these words. Blank bot starts from nothing.</p>
        : (
          <div className="grid grid-cols-1 items-start gap-x-4 @min-[920px]:grid-cols-2">
            {groups.map((group) => {
              const Icon = CATEGORY_ICONS[group.category];
              return (
                <section key={group.category} aria-label={group.title} className="mb-4">
                  <h3 aria-hidden className="flex h-7 items-center gap-1.5 px-1 text-xs font-medium text-fg-tertiary"><Icon size={12} className="shrink-0" />{group.title}</h3>
                  <ul className={`${OBJECT} divide-y divide-hairline overflow-hidden`}>
                    {group.templates.map((template) => (
                      <li key={template.id}>
                        <button type="button" onClick={() => use(template.id)}
                          className="group flex w-full items-center gap-3 px-3.5 py-2.5 text-left outline-offset-[-2px] hover:bg-hover">
                          <TemplateAvatar id={template.id} size={28} />
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="flex min-w-0 items-baseline gap-2">
                              <span className="truncate text-[13px] font-medium text-fg">{template.title}</span>
                              <span className="ml-auto shrink-0 font-mono text-[11px] text-fg-tertiary">{cadenceWord(template.schedule)}</span>
                            </span>
                            <span className="truncate text-xs leading-4 text-fg-secondary" title={template.summary}>{templateLine(template)}</span>
                          </span>
                          <ChevronRight size={14} aria-hidden className="shrink-0 text-fg-tertiary group-hover:text-fg-secondary" />
                        </button>
                      </li>
                    ))}
                    {group.waiting.map((idea) => (
                      <li key={idea.id} title={checking ? CHECKING_HINT : waitingHint(idea)} className="flex items-center gap-3 px-3.5 py-2.5">
                        <WaitingPicture needs={idea.needs} />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-[13px] font-medium text-fg-secondary">{idea.title}</span>
                            <span className="shrink-0 rounded-full border border-edge px-1.5 text-[11px] leading-4 text-fg-tertiary">{checking ? CHECKING_WORD : WAITING_WORD}</span>
                          </span>
                          <span className="truncate text-xs leading-4 text-fg-tertiary">{idea.reads}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
    </section>
  );
}

/** Four counters over the table: successful and failed runs in the last day and the last week. */
function Counters({ counts }: { counts: ReturnType<typeof runCounts> }) {
  const cells = [
    { label: "Successful · 24 h", value: counts.ok24, failed: false },
    { label: "Failed · 24 h", value: counts.failed24, failed: true },
    { label: "Successful · 7 days", value: counts.ok7, failed: false },
    { label: "Failed · 7 days", value: counts.failed7, failed: true },
  ];
  return (
    <ul aria-label="Runs counted" className="grid grid-cols-4 gap-2 px-6 pt-4 pb-3">
      {cells.map((cell) => (
        <li key={cell.label} className={`${OBJECT} flex flex-col gap-1 px-3.5 py-2.5`}>
          <span className="text-xs text-fg-secondary">{cell.label}</span>
          <span className={`text-[15px] font-medium tabular-nums ${cell.failed && cell.value > 0 ? "text-danger" : "text-fg"}`}>{cell.value}</span>
        </li>
      ))}
    </ul>
  );
}

function RunsTable({ rows, empty, open, clear, now }: {
  rows: ReturnType<typeof filterRuns>; empty: boolean; open: (target: AutomationOpen) => void; clear: () => void; now: number;
}) {
  return (
    <table className="w-full table-fixed border-collapse">
      <thead className="sticky top-0 z-10 bg-surface-content"><tr className="border-b border-hairline">
        <Th className="w-44 @min-[1000px]:w-48">Run</Th><Th>Automation</Th><Th className="w-56 @min-[1000px]:w-64">Result</Th>
        <Th className={`w-36 ${WIDE_ONLY}`}>Project</Th><Th className="w-24 text-right">Cost</Th>
      </tr></thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className={ROW} onClick={() => open(row.open)}>
            <td className={TD}>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-[13px] text-fg tabular-nums" title={new Date(row.at).toLocaleString()}>{runWhen(row.at, now)}</span>
                {row.how && <span className="truncate text-xs text-fg-tertiary">{row.how}</span>}
              </span>
            </td>
            <td className={TD}>
              <span className="flex min-w-0 items-center gap-2.5">
                <Face face={row.face} size={16} />
                <button type="button" className={ROW_BUTTON} title={row.automation} onClick={(event) => { event.stopPropagation(); open(row.open); }}>{row.automation}</button>
                {row.where && <span className="shrink-0 truncate text-xs text-fg-tertiary">{row.where}</span>}
              </span>
            </td>
            <td className={TD}><span className="flex min-w-0 items-center gap-2 text-xs text-fg-secondary" title={row.result.word}>
              <Glyph tone={row.result.tone} /><span className="truncate">{row.result.word}</span>
            </span></td>
            <td className={`${TD} ${WIDE_ONLY} truncate font-mono text-[11px] text-fg-secondary`} title={row.project ?? undefined}>{row.project}</td>
            <td className={`${TD} text-right font-mono text-[11px] text-fg-secondary tabular-nums`}
              title={row.cost ? undefined : row.where ? "Nothing was charged" : "Runs on this computer use your own agent"}>{row.cost}</td>
          </tr>
        ))}
        {!rows.length && (empty
          ? <EmptyTable colSpan={5} icon={History} title="No runs yet">Runs are listed here once a scheduled task, a bot or one of your teams’ routines has run.</EmptyTable>
          : <NoMatch colSpan={5} clear={clear} />)}
      </tbody>
    </table>
  );
}
