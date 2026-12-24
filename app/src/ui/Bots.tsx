import { Button, ICON_TRIGGER, Menu, MenuItem, StateGlyph, StatusDot } from "@vixentio/ui";
import { Bot, CalendarClock, ChevronLeft, Cloud, Ellipsis, ExternalLink, KeyRound, Pause, Pencil, Play, Plus, RefreshCw, Trash2, Webhook, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  botState, costWord, dayWord, fromWord, lastWord, reachWord, runWord, runsByItselfWord,
  type Bot as TeamBot, type Routine, type RoutineRun, type TeamAgent, type TeamBots,
} from "../model/bots.ts";
import { MAXIMUM_PROJECTS } from "../botStore.ts";
import { canRunNow, routineRights } from "../model/routineEdit.ts";
import { ago } from "../model/words.ts";
import { CloudEnvLink } from "./CloudEnvironment.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { RoutineSheet } from "./RoutineSheet.tsx";
import { RoutineTriggers } from "./RoutineTriggers.tsx";
import { isTypingTarget } from "./shortcuts.ts";
import { botsCount, botsCountTitle, botsInOrder, botStateWord, cadenceWord, statusLine } from "../model/localBots.ts";
import { characterOf } from "../model/avatars.ts";
import { LocalFace, UPDATE_ENGINE } from "./BotHome.tsx";
import { BotAvatar } from "./BotAvatar.tsx";
import { useStore } from "./useStore.ts";

const MADE_ON_WEB = "Webhook routines and team agents are made and changed in Vixentio on the web.";

const keyOf = (bot: TeamBot) => `${bot.kind}:${bot.id}`;
const HEADING = "mt-8 mb-1 text-xs font-medium text-fg-secondary";

/**
 * All bots in one list going down the page: this computer's, then each team's routines and agents. A row says its name,
 * what it does and when it runs; choosing one opens it on the whole page. ↑ ↓ move through the list, N makes a new
 * routine, and R runs an open one. What the person may do is the server's word; it decides again on every call.
 */
export function Bots() {
  const [state, store] = useStore();
  const { bots, account } = state;
  const signedIn = !!account?.signedIn;

  // Read again whenever the page opens, so the rows say what the server holds now.
  useEffect(() => {
    if (signedIn) void store.bots.load();
  }, [signedIn, store]);

  const teams = signedIn ? bots.teams : [];
  const ordered = useMemo(() => teams.flatMap((team) => [...team.routines, ...team.agents]), [signedIn, bots.teams]);
  // A team bot, or a team's event triggers (`triggers:<share>[:<project>]`), chosen here, in the tree or by a link.
  const asked = state.view.kind === "bots" ? state.view.select ?? null : null;
  const show = (select?: string) => { store.bots.closeSheet(); store.show(select ? { kind: "bots", select } : { kind: "bots" }); };
  const [triggersShare, triggersProject] = asked?.startsWith("triggers:") ? asked.slice("triggers:".length).split(":") : [];
  const triggersTeam = triggersShare ? teams.find((t) => t.share === triggersShare) ?? null : null;
  const selected = ordered.find((bot) => keyOf(bot) === asked) ?? null;
  const team = triggersTeam ?? (selected ? teams.find((t) => t.share === selected.share) ?? null : null);
  const hasProjects = (t: TeamBots) => state.teamProjects.some((link) => link.share === t.share);
  // The team a new routine goes in: the open bot's, when the person may make one there, else the first that lets them.
  const newTeam = [...(team ? [team] : []), ...teams].find((t) => t.canEdit && hasProjects(t)) ?? null;

  // The routine being changed, or one just made, opens once the list holds it.
  const made = bots.sheet?.mode === "edit" ? bots.sheet.trigger : bots.result?.id;
  const opened = useRef(made);
  useEffect(() => {
    if (!made || made === opened.current || !ordered.some((bot) => bot.kind === "routine" && bot.id === made)) return;
    opened.current = made;
    store.show({ kind: "bots", select: `routine:${made}` });
  }, [made, ordered, store]);

  // N makes a new routine anywhere on the page, and R runs the open one, unless typing or a sheet is already open.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || isTypingTarget(event.target) || store.get().bots.sheet) return;
      const key = event.key.toLowerCase();
      if (key === "n" && newTeam) store.bots.openNew(newTeam.share);
      else if (key === "r" && selected?.kind === "routine" && team && canRunNow(selected, team) && !store.get().bots.pending) void store.bots.runNow(selected.id);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newTeam?.share, selected, team, store]);

  useEffect(() => {
    if (selected?.kind === "routine" && !bots.runs[selected.id]) void store.bots.runs(selected.id);
  }, [selected?.kind, selected?.id]);

  if (bots.sheet || selected || triggersTeam) return (
    <Page>
      <button type="button" onClick={() => show()} className="-ml-1.5 mb-5 flex h-7 items-center gap-1 rounded-control px-1.5 text-[13px] text-fg-secondary hover:bg-hover hover:text-fg">
        <ChevronLeft size={14} aria-hidden />All bots</button>
      {bots.sheet ? <RoutineSheet sheet={bots.sheet} /> : triggersTeam ? (
        <RoutineTriggers
          key={asked}
          share={triggersTeam.share}
          teamTitle={triggersTeam.teamTitle}
          role={triggersTeam.role}
          projects={state.teamProjects.filter((l) => l.share === triggersTeam.share)}
          initialProject={triggersProject}
        />
      ) : selected && team && (selected.kind === "routine"
        ? <RoutineDetail key={selected.id} routine={selected} team={team} onOpenTriggers={() => show(`triggers:${selected.share}:${selected.project}`)} />
        : <AgentDetail key={selected.id} agent={selected} team={team} />)}
    </Page>
  );

  // The page's count is the sidebar's (botsCount): this computer's bots and the teams' that are on.
  const available = state.engine.features?.bots === "available";
  const local = available ? state.localBots.list : [];
  const total = botsCount(local, teams);
  return (
    <Page>
      <header className="mb-4 flex min-h-8 items-center gap-2 px-3">
        <h1 className="title-pane">Bots</h1>
        {total > 0 && <span className="text-fg-tertiary tabular-nums" title={botsCountTitle(local, teams)}>{total}</span>}
        <span className="ml-auto flex items-center gap-1">
          {signedIn && <Button size="sm" variant="plain" disabled={bots.loading} aria-label="Refresh"
            title={bots.loadedAt === null ? "Refresh" : `Refresh. Updated ${ago(bots.loadedAt)}`} onClick={() => void store.bots.load()}>
            <RefreshCw size={13} className={bots.loading ? "animate-spin motion-reduce:animate-none" : ""} />
          </Button>}
          {available && <Button variant="quiet" onClick={() => store.localBots.openSheet()}><Plus size={13} aria-hidden />New bot</Button>}
        </span>
      </header>
      <div onKeyDown={moveInList}>
        <LocalBots />
        {teams.map((t) => <TeamGroup key={t.share} team={t} hasProjects={hasProjects(t)} onOpen={show} />)}
      </div>
      {bots.failure && <p role="alert" className="mt-6 px-3 text-danger">{bots.failure}</p>}
      {!signedIn && <p className="mt-6 px-3 text-xs text-fg-tertiary">Sign in to see your team’s bots here too.</p>}
      {bots.truncated && <p className="mt-6 px-3 text-xs text-fg-tertiary">Showing routines from {MAXIMUM_PROJECTS} of your {state.teamProjects.length} team projects.</p>}
    </Page>
  );
}

function Page({ children }: { children: ReactNode }) {
  return (
    <section aria-label="Bots" className="@container h-full overflow-auto px-6">
      <div className="mx-auto w-full max-w-[880px] pt-8 pb-24">{children}</div>
    </section>
  );
}

/** ↑ ↓ move between the list's rows; Return opens the one with the focus. */
function moveInList(event: KeyboardEvent<HTMLElement>) {
  if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || !(event.target as HTMLElement).matches("[data-row]")) return;
  event.preventDefault();
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
  rows[rows.indexOf(event.target as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}

/** One bot: its face, its name over what it does, and at the right when it runs, or what's wrong. */
function Row({ id, face, name, line, end, onOpen }: { id: string; face: ReactNode; name: string; line: string; end: ReactNode; onOpen: () => void }) {
  return (
    <li>
      <button type="button" data-row={id} onClick={onOpen}
        className="flex w-full min-w-0 items-center gap-3.5 rounded-card px-3 py-2.5 text-left hover:bg-hover focus-visible:bg-hover">
        {face}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-fg">{name}</span>
          {line && <span className="truncate text-[13px] text-fg-secondary">{line}</span>}
        </span>
        <span className="flex max-w-[45%] shrink-0 items-center gap-2 text-xs text-fg-tertiary">{end}</span>
      </button>
    </li>
  );
}

function TeamGroup({ team, hasProjects, onOpen }: { team: TeamBots; hasProjects: boolean; onOpen: (select: string) => void }) {
  const [state, store] = useStore();
  const { pending, result } = state.bots;
  const [confirming, setConfirming] = useState(false);
  const paused = team.pause?.paused;
  const busy = pending === team.share;
  const said = result?.id === team.share ? result : null;
  const list = [...team.routines, ...team.agents];
  const mayAdd = team.canEdit && hasProjects;
  return (
    <section aria-labelledby={`bots-${team.share}`} className="mt-6">
      <div className="flex min-h-7 items-center gap-2 px-3">
        <h2 id={`bots-${team.share}`} className="min-w-0 truncate text-xs font-medium text-fg-tertiary">{team.teamTitle}</h2>
        {paused && <StatusDot tone="done" word="Agents paused" className="text-xs" />}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {paused && team.pause?.canResume && (
            <Button size="sm" variant="plain" disabled={!!pending} onClick={() => void store.bots.resumeAll(team.share)}>Resume</Button>
          )}
          {(mayAdd || hasProjects || (!paused && team.pause?.canPause)) && (
            <Menu label={`${team.teamTitle}’s bots`} triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={15} aria-hidden />} place="below-right" width="w-52">
              {mayAdd && <MenuItem disabled={!!state.bots.sheet?.saving} onClick={() => store.bots.openNew(team.share)}><Plus size={14} aria-hidden />New routine<kbd className="ml-auto">N</kbd></MenuItem>}
              {hasProjects && <MenuItem onClick={() => onOpen(`triggers:${team.share}`)}><Zap size={14} aria-hidden />Event triggers</MenuItem>}
              {!paused && team.pause?.canPause && <MenuItem disabled={!!pending} onClick={() => setConfirming(true)}><Pause size={14} aria-hidden />Pause all…</MenuItem>}
            </Menu>
          )}
        </span>
      </div>
      {confirming && !paused && (
        <div role="group" aria-label="Pause all" className="mx-3 mt-1 mb-2 flex flex-col gap-2 rounded-row bg-surface-raised px-3 py-2.5">
          <p>Stop every run of {team.teamTitle} now, on every computer and in the cloud, and hold what’s queued? The team’s owner resumes them.</p>
          <span className="flex gap-2">
            <Button size="sm" variant="danger" disabled={busy} onClick={() => { setConfirming(false); void store.bots.pauseAll(team.share); }}>Pause all</Button>
            <Button size="sm" onClick={() => setConfirming(false)}>Cancel</Button>
          </span>
        </div>
      )}
      {paused && (
        <p className="px-3 text-xs text-fg-secondary">
          {[paused.byName ? `Paused by ${paused.byName}` : "Paused", paused.at ? dayWord(paused.at, Date.now()) : null].filter(Boolean).join(" · ")}.
          {" "}{team.pause?.canResume ? "Nothing of the team starts until you resume." : "Nothing of the team starts until its owner resumes."}
        </p>
      )}
      {said && <p role="status" className={`px-3 text-xs ${said.tone === "failed" ? "text-danger" : "text-fg-secondary"}`}>{said.word}</p>}
      {team.problems.map((problem) => <p key={problem} className="px-3 text-xs text-danger">{problem}</p>)}
      {!list.length && !team.problems.length && <p className="px-3 py-1.5 text-[13px] text-fg-tertiary">No bots in this team yet.</p>}
      <ul>{list.map((bot) => {
        const key = keyOf(bot);
        const now = botState(bot, team.pause);
        const well = now.word === "On";
        const [name, line, when] = bot.kind === "routine" ? [bot.title, bot.projectName, bot.when] : [bot.name, bot.role || reachWord(bot.reach), "When asked"];
        return <Row key={key} id={key} name={name} line={line} onOpen={() => onOpen(key)}
          face={<BotAvatar character={characterOf(bot.id)} size={36} ring={now.tone === "failed" ? "failed" : null} />}
          end={well ? <span className="truncate">{when}</span> : <StatusDot tone={now.tone} word={now.word} />} />;
      })}</ul>
    </section>
  );
}

/** Bots on this computer; each opens its own page. */
function LocalBots() {
  const [state, store] = useStore();
  const { list, loadedAt, failure } = state.localBots;
  if (state.engine.features?.bots !== "available") return <p className="px-3 py-1.5 text-[13px] text-fg-tertiary">{UPDATE_ENGINE}</p>;
  if (failure) return <p role="alert" className="px-3 text-[13px] text-danger">{failure}</p>;
  if (loadedAt === null) return <p className="px-3 py-1.5 text-[13px] text-fg-tertiary">Reading your bots…</p>;
  if (!list.length) return <EmptyState icon={Bot} title="No bots on this computer yet" className="py-14"
    action={<Button onClick={() => store.localBots.openSheet()}><Plus size={13} aria-hidden />New bot</Button>}>
    A bot reads what you choose, such as your mail or your pull requests, and writes to you when something matters.
  </EmptyState>;
  return (
    <ul>{botsInOrder(list).map((bot) => {
      const word = botStateWord(bot, Date.now());
      const failed = bot.lastOutcome === "failed" || bot.lastOutcome === "timedOut";
      return <Row key={bot.id} id={`bot:${bot.id}`} name={bot.name} line={bot.purpose.trim() || statusLine(bot)} onOpen={() => store.show({ kind: "bot", id: bot.id })}
        face={<LocalFace bot={bot} size={36} plain />}
        end={<>
          {bot.unread > 0 && <span className="font-medium text-fg">{bot.unread} new</span>}
          {bot.state === "running" ? <StatusDot tone="running" word="Working" /> : failed ? <StatusDot tone="failed" word="Last run failed" />
            : !bot.enabled ? <span>{word.word}</span> : <span className="truncate">{cadenceWord(bot.schedule)}</span>}
        </>} />;
    })}</ul>
  );
}

function DetailHeader({ seed, name, meta, children }: { seed: string; name: string; meta?: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center gap-2.5">
      <BotAvatar character={characterOf(seed)} size={48} />
      <h2 className="title-pane min-w-0 truncate" title={name}>{name}</h2>
      {meta && <span className="shrink-0 truncate font-mono text-[11px] text-fg-tertiary">{meta}</span>}
      <span className="ml-auto flex shrink-0 items-center gap-2">{children}</span>
    </div>
  );
}

function Said({ id }: { id: string }) {
  const [state, store] = useStore();
  const result = state.bots.result?.id === id ? state.bots.result : null;
  if (!result) return null;
  const item = result.work ? state.work.items.find((w) => w.id === result.work) : undefined;
  return (
    <p role="status" className={`mt-3 flex flex-wrap items-center gap-x-2 ${result.tone === "failed" ? "text-danger" : "text-fg-secondary"}`}>
      {result.word}
      {result.work && (
        <Button size="sm" variant="plain" onClick={() => item ? store.openWork(item) : void store.openOnWeb(result.work!)}>
          {item ? "Open the request" : <>Open on the web<ExternalLink size={12} /></>}
        </Button>
      )}
    </p>
  );
}

function RoutineDetail({ routine, team, onOpenTriggers }: { routine: Routine; team: TeamBots; onOpenTriggers: () => void }) {
  const [state, store] = useStore();
  const { pending } = state.bots;
  const runs = state.bots.runs[routine.id];
  const runNow = canRunNow(routine, team);
  const rights = routineRights(routine, team, state.account?.userId ?? null);
  const [deleting, setDeleting] = useState(false);
  const now = Date.now();
  return (
    <article aria-label={routine.title}>
      <DetailHeader seed={routine.id} name={routine.title} meta={routine.projectName}>
        {team.canEdit && routine.enabled && (
          <>
            <Button size="sm" variant="plain" disabled={!runNow || !!pending}
              title={team.pause?.paused ? "The team’s agents are paused" : "Run now (R)"} onClick={() => void store.bots.runNow(routine.id)}>
              <Play size={13} />Run now
            </Button>
            <Button size="sm" disabled={!!pending} onClick={() => void store.bots.pause(routine.id)}><Pause size={13} />Pause</Button>
          </>
        )}
        {rights.resume && <Button size="sm" disabled={!!pending} onClick={() => void store.bots.resume(routine)}><Play size={13} />Resume</Button>}
        {rights.edit && (
          <Button size="sm" variant="plain" disabled={!!pending} title={rights.edit === "view" ? "Its schedule shows read-only" : undefined}
            onClick={() => void store.bots.openEdit(routine)}>
            <Pencil size={13} />{rights.edit === "view" ? "Open" : "Edit"}
          </Button>
        )}
        {rights.remove && !deleting && (
          <Button size="sm" variant="plain" disabled={!!pending} aria-label={`Delete ${routine.title}`} title="Delete" onClick={() => setDeleting(true)}>
            <Trash2 size={13} />
          </Button>
        )}
      </DetailHeader>
      {routine.ownerName && <p className="mt-2 text-xs text-fg-secondary">Owned by {routine.ownerName} · in {team.teamTitle}</p>}
      {rights.why && <p className="mt-1 text-xs text-fg-tertiary">{rights.why}</p>}
      {deleting && (
        <div role="group" aria-label={`Delete ${routine.title}`} className="mt-3 flex flex-col gap-2 rounded-row bg-surface-raised px-3 py-2.5">
          <p>Delete “{routine.title}”? It stops making requests, and its history and any budget set for it go with it. The requests it made stay.</p>
          <span className="flex gap-2">
            <Button size="sm" variant="danger" disabled={!!pending} onClick={() => { setDeleting(false); void store.bots.remove(routine); }}>Delete</Button>
            <Button size="sm" onClick={() => setDeleting(false)}>Cancel</Button>
          </span>
        </div>
      )}
      <Said id={routine.id} />

      <h3 className={HEADING}>{routine.routineKind === "webhook" ? "Webhook" : "Schedule"}</h3>
      <div className="flex min-h-9 items-center gap-2.5">
        {routine.routineKind === "webhook" ? <Webhook size={15} className="shrink-0 text-fg-secondary" /> : <CalendarClock size={15} className="shrink-0 text-fg-secondary" />}
        <span className="min-w-0 truncate">{routine.when}</span>
        {routine.nextRunAt && <span className="ml-auto shrink-0 font-mono text-[11px] text-fg-tertiary">Next run {dayWord(routine.nextRunAt, now)}</span>}
      </div>
      <div className="flex min-h-9 items-center gap-2.5 text-fg-secondary">
        <Cloud size={15} className="shrink-0" /><span className="min-w-0">{runsByItselfWord(routine.autoStart)}</span>
      </div>
      <CloudEnvLink share={routine.share} project={routine.project} projectName={routine.projectName} />
      {routine.routineKind === "webhook" && (
        <div className="mt-2">
          <Button size="sm" variant="quiet" onClick={onOpenTriggers}>
            <Zap size={13} aria-hidden />Manage webhook secret and event triggers
          </Button>
        </div>
      )}
      {!routine.enabled && (
        <p className="mt-1 text-fg-secondary">{routine.pausedWord ?? "Paused"}. {rights.resume ? "" : team.canEdit ? "Its owner or the team’s owner resumes it on the web." : ""}</p>
      )}
      {team.pause?.paused && routine.enabled && <p className="mt-1 text-fg-secondary">The team’s agents are paused, so it makes no requests until they’re resumed.</p>}

      <div className="mt-8 mb-1 flex items-baseline gap-2">
        <h3 className="text-xs font-medium text-fg-secondary">History</h3>
        {routine.last && <span className="min-w-0 truncate text-xs text-fg-tertiary">
          {["Latest", lastWord(routine.last), routine.last.at ? dayWord(routine.last.at, now) : null].filter(Boolean).join(" · ")}
        </span>}
      </div>
      {runs?.error && <p role="alert" className="text-danger">{runs.error}</p>}
      {!runs || (runs.loading && !runs.runs.length) ? <p className="text-fg-tertiary">Reading its runs…</p>
        : !runs.runs.length ? <p className="text-fg-secondary">It hasn’t run yet.</p>
        : <ul>{runs.runs.map((run) => <li key={run.id}><RunRow run={run} now={now} /></li>)}</ul>}
    </article>
  );
}

/** One run of a routine: an ordinary request when it made one, opened here when Team work has it, else on the web. */
function RunRow({ run, now }: { run: RoutineRun; now: number }) {
  const [state, store] = useStore();
  const word = runWord(run);
  const item = run.work ? state.work.items.find((w) => w.id === run.work) : undefined;
  const cost = costWord(run.costMilli);
  const body = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center"><StateGlyph kind={word.tone} /></span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] text-fg">{run.workTitle || word.word}</span>
        <span className="truncate text-xs text-fg-tertiary">{[run.workTitle ? word.word : null, fromWord(run)].filter(Boolean).join(" · ")}</span>
      </span>
      {cost && <span className="shrink-0 font-mono text-[11px] text-fg-secondary">{cost}</span>}
      <span className="shrink-0 font-mono text-[11px] whitespace-nowrap text-fg-tertiary">{run.at ? dayWord(run.at, now) : ""}</span>
      {run.work && !item && <ExternalLink size={13} className="shrink-0 text-fg-tertiary" aria-label="Opens on the web" />}
    </>
  );
  const row = "flex w-full min-w-0 items-center gap-3 rounded-row px-1 py-2 text-left";
  if (!run.work) return <div className={row}>{body}</div>;
  return (
    <button type="button" className={`${row} hover:bg-hover`} title={item ? "Open the request" : "Open the request on the web"}
      onClick={() => item ? store.openWork(item) : void store.openOnWeb(run.work!)}>
      {body}
    </button>
  );
}

function AgentDetail({ agent, team }: { agent: TeamAgent; team: TeamBots }) {
  const state = botState(agent, team.pause);
  return (
    <article aria-label={agent.name}>
      <DetailHeader seed={agent.id} name={agent.name}><StatusDot tone={state.tone} word={state.word} /></DetailHeader>
      {agent.role && <p className="mt-3 max-w-[65ch]">{agent.role}</p>}
      {agent.ownerName && <p className="mt-2 text-xs text-fg-secondary">Owned by {agent.ownerName} · in {team.teamTitle}. It acts for its owner and never beyond the owner’s own rights.</p>}

      <h3 className={HEADING}>Access</h3>
      <div className="flex min-h-9 items-center gap-2.5"><span className="min-w-0">{reachWord(agent.reach)}</span></div>
      <div className="flex min-h-9 items-center gap-2.5 text-fg-secondary">
        <KeyRound size={15} className="shrink-0" />
        <span className="min-w-0">{agent.hasKey ? "Has its own key" : "No key yet, so it can’t act. Its owner makes one on the web."}</span>
      </div>
      {!agent.active && <p className="mt-1 text-danger">Its owner can’t act in this team any more, so it can’t either.</p>}
      {team.pause?.paused && <p className="mt-1 text-fg-secondary">The team’s agents are paused.</p>}
      <p className="mt-8 text-xs text-fg-tertiary">{MADE_ON_WEB} Its grants and key are changed there.</p>
    </article>
  );
}
