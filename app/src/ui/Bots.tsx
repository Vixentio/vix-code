import { BusyRing, Button, OBJECT, OBJECT_QUIET, StateGlyph, StatusDot } from "@vixentio/ui";
import { CalendarClock, Cloud, ExternalLink, KeyRound, Pause, Pencil, Play, Plus, RefreshCw, Trash2, Webhook, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  botState, costWord, dayWord, fromWord, lastWord, reachWord, runWord, runsByItselfWord,
  type Bot, type Routine, type RoutineRun, type TeamAgent, type TeamBots,
} from "../model/bots.ts";
import { MAXIMUM_PROJECTS } from "../botStore.ts";
import { canRunNow, routineRights } from "../model/routineEdit.ts";
import { ago, THIS_HOST } from "../model/words.ts";
import { CloudEnvLink } from "./CloudEnvironment.tsx";
import { RoutineSheet } from "./RoutineSheet.tsx";
import { RoutineTriggers } from "./RoutineTriggers.tsx";
import { isTypingTarget } from "./shortcuts.ts";
import { botsCount, botsCountTitle, statusLine } from "../model/localBots.ts";
import { characterOf } from "../model/avatars.ts";
import { LocalFace, UPDATE_ENGINE } from "./BotHome.tsx";
import { BotAvatar } from "./BotAvatar.tsx";
import { useStore } from "./useStore.ts";

/** What Bots are, said wherever the page has none to show. */
const WHAT_BOTS_ARE = `Your team’s bots are its always-on automations: routines that make a request on a schedule or when their webhook is called, and team agents with their own key. They run in the cloud, not on ${THIS_HOST.inSentence}.`;
const MADE_ON_WEB = "Webhook routines and team agents are made and changed in Vixentio on the web.";

const keyOf = (bot: Bot) => `${bot.kind}:${bot.id}`;
const HEADING = "mt-8 mb-1 text-xs font-medium text-fg-secondary";

/**
 * The teams' bots: routines and team agents, grouped by team, with the selected one beside the list. Keyboard first:
 * ↑ ↓ move through the list, R runs the selected routine now, N makes a new routine. Run now, Pause, Pause all and
 * changing a schedule routine are offered only where the server says this person may; it decides again on every call.
 */
export function Bots() {
  const [state, store] = useStore();
  const { bots, account } = state;
  const signedIn = !!account?.signedIn;

  // Read again whenever the page opens, so the rows say what the server holds now.
  useEffect(() => {
    if (signedIn) void store.bots.load();
  }, [signedIn, store]);

  const ordered = useMemo(() => bots.teams.flatMap((team) => [...team.routines, ...team.agents]), [bots.teams]);
  const asked = state.view.kind === "bots" ? state.view.select ?? null : null;
  const [selectedKey, setSelectedKey] = useState<string | null>(asked);
  // A team bot (or `triggers:<share>[:<project>]`) chosen in the tree or preview opens here.
  useEffect(() => { if (asked) setSelectedKey(asked); }, [asked]);
  const triggersMatch = selectedKey?.startsWith("triggers:") ? selectedKey.slice("triggers:".length).split(":") : null;
  const triggersTeam = triggersMatch ? bots.teams.find((t) => t.share === triggersMatch[0]) ?? null : null;
  const triggersProject = triggersMatch?.[1] || undefined;
  const selected = triggersTeam ? null : ordered.find((bot) => keyOf(bot) === selectedKey) ?? ordered[0] ?? null;
  const team = triggersTeam ?? (selected ? bots.teams.find((t) => t.share === selected.share) ?? null : null);
  const list = useRef<HTMLDivElement>(null);
  // The team a new routine goes in: the selected bot's, when the person may make one there, else the first that lets them.
  const newTeam = (team?.canEdit && state.teamProjects.some((l) => l.share === team.share) ? team : null)
    ?? bots.teams.find((t) => t.canEdit && state.teamProjects.some((l) => l.share === t.share)) ?? null;

  // The routine being changed, or one just made, is selected once the list holds it.
  const made = bots.sheet?.mode === "edit" ? bots.sheet.trigger : bots.result?.id;
  useEffect(() => {
    if (made && ordered.some((bot) => bot.kind === "routine" && bot.id === made)) setSelectedKey(`routine:${made}`);
  }, [made, ordered]);

  // N makes a new routine anywhere on the page, unless typing or a sheet is already open.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.key !== "n" && event.key !== "N") || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if (isTypingTarget(event.target) || store.get().bots.sheet || !newTeam) return;
      event.preventDefault();
      store.bots.openNew(newTeam.share);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newTeam?.share, store]);

  useEffect(() => {
    if (selected?.kind === "routine" && !bots.runs[selected.id]) void store.bots.runs(selected.id);
  }, [selected?.kind, selected?.id]);

  const focusRow = (bot: Bot) => {
    setSelectedKey(keyOf(bot));
    list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(keyOf(bot))}"]`)?.focus();
  };

  function onListKey(event: KeyboardEvent) {
    if (isTypingTarget(event.target) || !ordered.length || event.metaKey || event.ctrlKey || event.altKey) return;
    const index = selected ? ordered.indexOf(selected) : -1;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = ordered[Math.min(ordered.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))];
      if (next) focusRow(next);
    } else if ((event.key === "r" || event.key === "R") && !event.repeat && selected?.kind === "routine" && team
      && canRunNow(selected, team) && !bots.pending) {
      event.preventDefault();
      void store.bots.runNow(selected.id);
    }
  }

  // The page's count is the sidebar's Show all's (botsCount): this computer's bots and the teams' that are on.
  const local = state.engine.features?.bots === "available" ? state.localBots.list : [];
  const teams = signedIn ? bots.teams : [];
  const total = botsCount(local, teams);
  const count = total > 0 && <span className="text-fg-tertiary tabular-nums" title={botsCountTitle(local, teams)}>{total}</span>;

  if (!signedIn) {
    return <Page><header className="flex items-center gap-2 px-3"><h1 className="title-pane">Bots</h1>{count}</header><LocalSection />
      <p className="mt-6 px-3 text-fg-secondary">Sign in to see your team’s bots. {WHAT_BOTS_ARE}</p></Page>;
  }

  const loadedNothing = bots.loadedAt !== null && !bots.teams.length;
  const header = (
    <header className="flex items-center gap-2 px-3">
      <h1 className="title-pane">Bots</h1>
      {count}
      <span className="ml-auto flex items-center gap-2">
        {bots.loadedAt !== null && <span className="text-xs text-fg-tertiary">Updated {ago(bots.loadedAt)}</span>}
        <Button size="sm" variant="plain" disabled={bots.loading} aria-label="Refresh" title="Refresh" onClick={() => void store.bots.load()}>
          <RefreshCw size={13} className={bots.loading ? "animate-spin" : ""} />
        </Button>
      </span>
    </header>
  );

  if (bots.failure && !bots.teams.some((t) => t.routines.length || t.agents.length)) {
    return <Page>{header}<p role="alert" className="mt-3 px-3 text-danger">{bots.failure}</p></Page>;
  }
  if (!ordered.length && !bots.sheet && !triggersTeam) {
    const why = loadedNothing ? "You’re not in a team with projects yet." : bots.loadedAt === null ? "Reading your teams’ bots…" : "Your teams have no bots yet.";
    const triggerTarget = bots.teams.find((t) => state.teamProjects.some((l) => l.share === t.share)) ?? null;
    return (
      <Page>
        {header}
        <LocalSection />
        <div className="mt-6 flex max-w-[60ch] flex-col gap-3 px-3 text-fg-secondary">
          <p className="text-fg">{why}</p>
          {bots.loadedAt !== null && <><p>{WHAT_BOTS_ARE}</p><p>{MADE_ON_WEB}</p></>}
          <span className="flex flex-wrap gap-2">
            {newTeam && <Button size="sm" onClick={() => store.bots.openNew(newTeam.share)}><Plus size={13} />New routine</Button>}
            {triggerTarget && <Button size="sm" onClick={() => setSelectedKey(`triggers:${triggerTarget.share}`)}><Zap size={13} />Event triggers</Button>}
          </span>
          {bots.teams.flatMap((t) => t.problems).slice(0, 2).map((problem) => <p key={problem} className="text-danger">{problem}</p>)}
        </div>
      </Page>
    );
  }

  return (
    <section aria-label="Bots" className="flex h-full min-h-0">
      <div className="flex w-[clamp(260px,34%,360px)] shrink-0 flex-col overflow-auto border-r border-hairline pt-5 pb-10 pl-3 pr-2">
        {header}
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 text-xs text-fg-tertiary">
          <span className="flex items-center gap-1.5 whitespace-nowrap"><kbd>↑</kbd><kbd>↓</kbd>Move</span>
          <span className="flex items-center gap-1.5 whitespace-nowrap"><kbd>R</kbd>Run now</span>
          {newTeam && <span className="flex items-center gap-1.5 whitespace-nowrap"><kbd>N</kbd>New routine</span>}
        </p>
        {bots.truncated && <p className="mt-2 px-3 text-xs text-fg-secondary">Showing routines from {MAXIMUM_PROJECTS} of your {state.teamProjects.length} team projects.</p>}
        <LocalSection />
        <div ref={list} onKeyDown={onListKey}>
          {bots.teams.map((t) => (
            <TeamGroup
              key={t.share}
              team={t}
              selected={selected}
              triggersOpen={triggersTeam?.share === t.share}
              onSelect={(bot) => setSelectedKey(keyOf(bot))}
              onOpenTriggers={() => {
                store.bots.closeSheet();
                setSelectedKey(`triggers:${t.share}`);
              }}
            />
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-auto px-6 pt-5 pb-16">
        {bots.sheet ? <RoutineSheet sheet={bots.sheet} /> : triggersTeam ? (
          <RoutineTriggers
            key={`${triggersTeam.share}:${triggersProject ?? ""}`}
            share={triggersTeam.share}
            teamTitle={triggersTeam.teamTitle}
            role={triggersTeam.role}
            projects={state.teamProjects.filter((l) => l.share === triggersTeam.share)}
            initialProject={triggersProject}
          />
        ) : selected && team && (selected.kind === "routine"
          ? <RoutineDetail key={selected.id} routine={selected} team={team} onOpenTriggers={() => setSelectedKey(`triggers:${routineShareProject(selected)}`)} />
          : <AgentDetail key={selected.id} agent={selected} team={team} />)}
      </div>
    </section>
  );
}

function routineShareProject(routine: Routine): string {
  return `${routine.share}:${routine.project}`;
}

function Page({ children }: { children: ReactNode }) {
  return (
    <section aria-label="Bots" className="h-full overflow-auto px-8">
      <div className="mx-auto w-full max-w-[720px] pt-10 pb-24">{children}</div>
    </section>
  );
}

function TeamGroup({
  team, selected, triggersOpen, onSelect, onOpenTriggers,
}: {
  team: TeamBots; selected: Bot | null; triggersOpen: boolean; onSelect: (bot: Bot) => void; onOpenTriggers: () => void;
}) {
  const [state, store] = useStore();
  const { pending, result } = state.bots;
  const [confirming, setConfirming] = useState(false);
  const paused = team.pause?.paused;
  const busy = pending === team.share;
  const said = result?.id === team.share ? result : null;
  const hasProjects = state.teamProjects.some((link) => link.share === team.share);
  const empty = !team.routines.length && !team.agents.length;
  return (
    <section aria-labelledby={`bots-${team.share}`} className="mt-6">
      <div className="flex min-h-7 items-center gap-2 px-3">
        <h2 id={`bots-${team.share}`} className="min-w-0 truncate text-xs font-medium text-fg-secondary">{team.teamTitle}</h2>
        {paused && <StatusDot tone="done" word="Agents paused" className="text-xs" />}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {team.canEdit && state.teamProjects.some((link) => link.share === team.share) && (
            <Button size="sm" variant="plain" disabled={!!state.bots.sheet?.saving} title="New routine (N)" aria-label={`New routine in ${team.teamTitle}`}
              onClick={() => store.bots.openNew(team.share)}>
              <Plus size={13} />New routine
            </Button>
          )}
          {!paused && team.pause?.canPause && !confirming && (
            <Button size="sm" variant="plain" disabled={!!pending} onClick={() => setConfirming(true)}>Pause all</Button>
          )}
          {paused && team.pause?.canResume && (
            <Button size="sm" variant="plain" disabled={!!pending} onClick={() => void store.bots.resumeAll(team.share)}>Resume</Button>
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
      {empty && !team.problems.length && <p className="px-3 py-1.5 text-xs text-fg-tertiary">No bots in this team yet.</p>}
      <ul className="mt-1 flex flex-col gap-0.5">
        {hasProjects && (
          <li>
            <button
              type="button"
              aria-current={triggersOpen ? "true" : undefined}
              onClick={onOpenTriggers}
              className={`flex w-full min-w-0 items-center gap-3 px-2.5 py-2 text-left ${triggersOpen ? OBJECT : `${OBJECT_QUIET} hover:bg-hover`}`}
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface-raised text-fg-secondary">
                <Zap size={16} aria-hidden />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-[13px] font-medium text-fg">Event triggers</span>
                <span className="truncate text-xs text-fg-secondary">GitHub events, webhooks and deliveries</span>
              </span>
            </button>
          </li>
        )}
        {[...team.routines, ...team.agents].map((bot) => (
          <li key={keyOf(bot)}><BotRow bot={bot} team={team} current={selected === bot} onSelect={onSelect} /></li>
        ))}
      </ul>
    </section>
  );
}

function BotRow({ bot, team, current, onSelect }: { bot: Bot; team: TeamBots; current: boolean; onSelect: (bot: Bot) => void }) {
  const state = botState(bot, team.pause);
  // The dot already says Paused: the line says why (by whom, or the reason it paused itself).
  const detail = bot.kind === "routine" ? (bot.enabled ? bot.when : bot.pausedWord?.replace(/^Paused:? ?/, "") || bot.when)
    : bot.role || reachWord(bot.reach);
  return (
    <button type="button" data-row={keyOf(bot)} tabIndex={current ? 0 : -1} aria-current={current ? "true" : undefined}
      className={`flex w-full min-w-0 items-center gap-3 px-2.5 py-2 text-left ${current ? OBJECT : `${OBJECT_QUIET} hover:bg-hover`}`}
      onFocus={() => onSelect(bot)} onClick={() => onSelect(bot)}>
      <BotAvatar character={characterOf(bot.id)} size={40} ring={state.tone === "failed" ? "failed" : null} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[13px] font-medium text-fg">{bot.kind === "routine" ? bot.title : bot.name}</span>
          {bot.kind === "routine" && <span className="ml-auto shrink-0 truncate font-mono text-[11px] text-fg-tertiary">{bot.projectName}</span>}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs">
          <StatusDot tone={state.tone} word={state.word} className="shrink-0" />
          <span className="text-fg-tertiary">·</span>
          <span className="truncate text-fg-secondary">{detail}</span>
        </span>
      </span>
    </button>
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

/** Bots on this computer, on the overview: each opens its home; New bot is here too. */
function LocalSection() {
  const [state, store] = useStore();
  const available = state.engine.features?.bots === "available";
  const { list, loadedAt, failure } = state.localBots;
  return (
    <section aria-labelledby="bots-local" className="mt-6">
      <div className="flex min-h-7 items-center gap-2 px-3">
        <h2 id="bots-local" className="min-w-0 truncate text-xs font-medium text-fg-secondary">On {THIS_HOST.inSentence}</h2>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <Button size="sm" variant="plain" onClick={() => store.localBots.openSheet()}><Plus size={13} />New bot</Button>
        </span>
      </div>
      {!available ? <p className="px-3 py-1.5 text-xs text-fg-tertiary">{UPDATE_ENGINE}</p>
        : failure ? <p role="alert" className="px-3 text-xs text-danger">{failure}</p>
        : loadedAt === null ? <p className="px-3 py-1.5 text-xs text-fg-tertiary">Reading your bots…</p>
        : !list.length ? <p className="px-3 py-1.5 text-xs text-fg-tertiary">No bots here yet. A bot reads what this computer is signed in to and writes you one message; it changes nothing.</p>
        : <ul className="mt-1 flex flex-col gap-0.5">{list.map((bot) => (
          <li key={bot.id}>
            <button type="button" className={`flex w-full min-w-0 items-center gap-3 px-2.5 py-2 text-left ${OBJECT_QUIET} hover:bg-hover`}
              onClick={() => store.show({ kind: "bot", id: bot.id })}>
              <LocalFace bot={bot} size={40} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-[13px] font-medium text-fg">{bot.name}</span>
                <span className="truncate text-xs text-fg-secondary">{statusLine(bot)}</span>
              </span>
              {bot.state === "running" && !bot.queued && <BusyRing className="size-3" />}
              {bot.unread > 0 && <span className="shrink-0 font-mono text-[11px] text-fg-secondary" aria-label={`${bot.unread} unread`}>{bot.unread}</span>}
            </button>
          </li>
        ))}</ul>}
    </section>
  );
}
