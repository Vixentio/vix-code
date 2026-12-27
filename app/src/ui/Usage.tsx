import { Button, OBJECT, Segmented } from "@vixentio/ui";
import { ChevronRight, Cloud, Folder, Layers, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import {
  agentsInWindow, cloudCostWords, costCell, dollarWords, durationWords, extraWords, LOCAL_IS_FREE, localUsage, laneWords, ON_YOUR_SUBSCRIPTION, reportedWords, requestWords,
  resetWords, startedWords, stepWords, teamCloudUsage, totalsWords, usageTotals, WINDOWS,
  type AgentWindow, type CloudLine, type ExtraCost, type Invocation, type LaneLine, type RequestLine, type UsageWindow,
} from "../model/usage.ts";
import { agentName } from "../model/agents.ts";
import { modelLabel } from "../model/cloud.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { isRunning } from "../model/thread.ts";
import { ago, THIS_HOST } from "../model/words.ts";
import { withRemoved } from "../removeProject.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { AgentLimits, AgentsToday } from "./AgentLimits.tsx";
import { ComputersLine, MonthMeterLine } from "./Glance.tsx";
import { PlanRow, PlanRows } from "./RequestPlan.tsx";
import { rightPanel } from "./rightPanel.ts";
import { TeamCosts } from "./TeamCosts.tsx";
import { usage } from "./usageRead.ts";
import { useStore } from "./useStore.ts";


const ENGINE_NOTICE = {
  older: "Agent time and the costs agents report need a newer engine. Requests, agents and files below are what this app saved.",
  unavailable: "The engine didn’t answer, so agent time and reported costs aren’t shown. Requests, agents and files below are what this app saved.",
} as const;

/**
 * What agents did, how long they worked and what it cost: this computer's requests in the chosen window, with the cost
 * an agent itself reported when there is one, then each team's Vix this month. Every figure comes from the engine or
 * the server; where neither says, the cell says so in words.
 */
export function Usage() {
  const [state, store] = useStore();
  const read = useSyncExternalStore(usage.subscribe, usage.get);
  const [span, setSpan] = useState<UsageWindow>("week");
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const now = read.loadedAt ?? Date.now();
  // The engine says whether it reports usage (`usageV1`, with its status); calls are read only where it does.
  const word = state.engine.features?.usage;
  const callsOn = laneFeature(state.engine, "usage");
  useEffect(() => {
    usage.setEngineWord(word);
    void usage.load();
  }, [word]);

  const calls = useMemo(() => Object.fromEntries(Object.entries(read.calls).flatMap(([thread, entry]) => entry.calls ? [[thread, entry.calls]] : [])),
    [read.calls]);
  // What a project taken out of Vix Code had used was used all the same.
  const lines = useMemo(() => localUsage(Object.values(withRemoved(state)), read.lanes, span, now, calls), [state.requests, state.removedRequests, read.lanes, span, now, calls]);

  // A lane's turn that ends while the page is open: its figures, and its calls when its row is open, are read again.
  const working = useRef<Set<string> | null>(null);
  useEffect(() => {
    const now = new Set(Object.values(state.threads).filter((thread) => !thread.cloud && thread.task && isRunning(thread)).map((thread) => thread.id));
    const before = working.current;
    working.current = now;
    if (!before) return;
    const ended = [...before].filter((thread) => !now.has(thread));
    if (!ended.length) return;
    void usage.load(true);
    if (callsOn) for (const thread of ended) if (read.calls[thread]) void usage.readCalls(thread);
  }, [state.threads, callsOn, read.calls]);

  function toggle(line: RequestLine) {
    const opening = !open.has(line.requestId);
    if (opening && callsOn) for (const lane of line.lanes) void usage.readCalls(lane.threadId);
    setOpen((current) => {
      const next = new Set(current);
      if (opening) next.add(line.requestId);
      else next.delete(line.requestId);
      return next;
    });
  }
  const totals = usageTotals(lines);
  const reported = reportedWords(totals);
  const since = WINDOWS.find((w) => w.value === span)!.since;
  const notice = read.engine === "older" || read.engine === "unavailable" ? ENGINE_NOTICE[read.engine] : null;

  const agents = agentsInWindow(lines);
  return (
    // A page of objects in the design day's language: the agents as cards of reported figures, then this computer's
    // requests and each team's month as rows inside an object, under the bot home's small group headings.
    <section aria-label="Usage" className="h-full overflow-auto px-8">
      <div className="mx-auto w-full max-w-[840px] pt-6 pb-24">
        <header className="flex min-h-7 items-center gap-3">
          <h1 className="title-pane">Usage</h1>
          <span className="ml-auto flex items-center gap-2">
            {read.loadedAt !== null && <span className="text-xs text-fg-tertiary">Updated {ago(read.loadedAt)}</span>}
            <Button size="sm" variant="plain" disabled={read.loading} aria-label="Refresh" title="Refresh" onClick={() => void usage.load()}>
              <RefreshCw size={13} className={read.loading ? "animate-spin" : ""} />
            </Button>
            <Segmented label="Window" value={span} onChange={setSpan} options={WINDOWS} />
          </span>
        </header>
        {lines.length > 0 && (
          // The window's totals under the title, as a bot's state line sits under its name.
          <p className="mt-1 text-xs text-fg-secondary tabular-nums">
            Started {since}: {totalsWords(totals).join(" · ")}
            {reported && <>. <span className="text-fg">{reported.figure}</span> · {reported.of}{reported.extra && <> · {reported.extra}</>}</>}
          </p>
        )}
        {notice && <p className="mt-3 text-xs text-fg-secondary">{notice}</p>}
        {/* What is true now: today's figures, each subscription's limits, the team's computers. Left out while none reports. */}
        <div className="mt-3 flex min-h-7 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-secondary empty:hidden">
          <AgentsToday />
          <AgentLimits />
          {/* A team whose month isn't known has no block below: its computers are here. */}
          {Object.entries(state.glance).map(([share, glance]) => !glance.meter && <ComputersLine key={share} glance={glance} />)}
        </div>

        {agents.length > 0 && (
          <section aria-label="Agents">
            <GroupHeading title="Agents" count={String(agents.length)} />
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(232px,1fr))] gap-2">
              {agents.map((agent) => <AgentCard key={agent.agent} agent={agent} />)}
            </ul>
          </section>
        )}

        <section aria-label={THIS_HOST.name}>
          <GroupHeading title={THIS_HOST.name} count={lines.length ? String(lines.length) : undefined} />
          {lines.length ? (<>
            <div className={`${OBJECT} px-3.5 py-1`}>
              <LocalRows lines={lines} now={now} open={open} toggle={toggle} calls={callsOn ? read.calls : null} />
            </div>
            <p className="mt-2 px-1 text-xs text-fg-tertiary">{LOCAL_IS_FREE}</p>
          </>) : (
            <div className={`${OBJECT} flex items-center gap-3 px-4 py-3`}>
              <p className="min-w-0 flex-1 text-[13px] text-fg-secondary">No request started on {THIS_HOST.inSentence} {since}.</p>
              <Button variant="primary" onClick={() => store.show({ kind: "new" })}>New request</Button>
            </div>
          )}
        </section>

        <TeamsVix now={now} />
        <TeamCosts />
      </div>
    </section>
  );
}

/** A group's small heading, as the bot home and Settings draw theirs: 12 px medium and muted, its count in mono. */
export function GroupHeading({ title, count, children }: { title: string; count?: string; children?: ReactNode }) {
  return (
    <div className="mt-8 mb-1.5 flex h-7 min-w-0 items-center gap-1.5 px-1 text-xs text-fg-secondary">
      <h2 className="shrink-0 font-medium">{title}</h2>
      {count && <span className="shrink-0 font-mono text-[11px] text-fg-tertiary tabular-nums">{count}</span>}
      {children}
    </div>
  );
}

/** One agent's window: its mark and name, then only the figures its lanes reported; what none reported says so. */
function AgentCard({ agent }: { agent: AgentWindow }) {
  const name = agentName(agent.agent);
  const lanes = `${agent.lanes} ${agent.lanes === 1 ? "run" : "runs"}`;
  const time = agent.activeMs === null ? null : durationWords(agent.activeMs);
  const cost = agent.costUSD === null ? null : dollarWords(agent.costUSD);
  return (
    <li className={`${OBJECT} px-3.5 pt-3 pb-1.5`} aria-label={name}>
      <div className="flex min-w-0 items-center gap-2">
        <ProductMark kind={agent.agent} size={16} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">{name}</span>
        <span className="shrink-0 font-mono text-[11px] text-fg-tertiary tabular-nums">{lanes}</span>
      </div>
      <dl className="mt-2 divide-y divide-hairline text-xs">
        <Fact label="Agent time" value={time}
          note={time && agent.timed < agent.lanes ? `From ${agent.timed} of ${lanes}, as they reported` : undefined} />
        <Fact label="Files changed" value={agent.files === null ? null : String(agent.files)} />
        <Fact label="Cost" value={cost} empty={ON_YOUR_SUBSCRIPTION}
          note={cost ? [`Reported by ${agent.reported} of ${lanes}`, extraWords(agent)].filter(Boolean).join(". ") : undefined} />
      </dl>
    </li>
  );
}

function Fact({ label, value, empty = "Not reported", note }: { label: string; value: string | null; empty?: string; note?: string }) {
  return (
    <div className="flex h-8 items-center justify-between gap-3" title={note}>
      <dt className="text-fg-secondary">{label}</dt>
      <dd className={`truncate text-right tabular-nums ${value === null ? "text-fg-tertiary" : "text-[13px] text-fg"}`}>{value ?? empty}</dd>
    </div>
  );
}

type CallReads = ReturnType<typeof usage.get>["calls"];

function LocalRows({ lines, now, open, toggle, calls }: {
  lines: RequestLine[]; now: number; open: ReadonlySet<string>; toggle: (line: RequestLine) => void;
  /** Each opened lane's calls, or null when this engine doesn't report them. */
  calls: CallReads | null;
}) {
  const [{ requests }, store] = useStore();
  const columns = { clock: lines.some((line) => line.activeMs !== null), spend: true };
  return (
    <PlanRows columns={columns}>
      {lines.flatMap((line) => {
        const single = line.lanes.length === 1;
        const expanded = open.has(line.requestId);
        const kinds = [...new Set(line.lanes.map((lane) => lane.agent))];
        const head = (
          <PlanRow key={line.requestId}
            mark={kinds.length === 1 ? <ProductMark kind={kinds[0]!} size={16} /> : <Layers size={16} className="text-fg-secondary" />}
            name={line.title}
            nameAfter={<ChevronRight size={12} aria-hidden
              className={`shrink-0 text-fg-tertiary motion-safe:transition-transform motion-safe:duration-150 ${expanded ? "rotate-90" : ""}`} />}
            step={<span className="block truncate">{startedWords(line.startedAt, now)} · {requestWords(line)}</span>}
            host={{ icon: <Folder size={14} />, text: line.projectName }}
            clock={line.activeMs !== null && durationWords(line.activeMs)}
            spend={<Spend lanes={line.lanes} extras={line.extras} />}
            columns={columns}
            title={rowTitle(line.title, line.lanes, line.extras)}
            pressed={expanded}
            onClick={() => toggle(line)}
          />
        );
        // Its project was taken out of Vix Code: the figures stay, with nothing to open.
        const here = !!requests[line.requestId];
        const opener = expanded && here ? [(
          <li key={`${line.requestId}:open`} className="col-span-full flex items-center gap-2 pt-0.5 pr-2.5 pb-3 pl-9 text-xs">
            <button className="text-fg-secondary hover:text-fg hover:underline" onClick={() => store.show({ kind: "thread", id: line.requestId })}>Open request</button>
          </li>
        )] : [];
        // Its planning's, coordinator's and AI reviews' own costs, each a row named as what it was.
        const extras = line.extras.map((extra, index) => (
          <PlanRow key={`${line.requestId}:extra:${index}`}
            mark={<Branch />}
            name={extra.label}
            step={<span className="block truncate">{agentName(extra.agent)} · {startedWords(extra.at, now)}</span>}
            host={null}
            clock={false}
            spend={<Spend lanes={[]} extras={[extra]} />}
            columns={columns}
            title={rowTitle(extra.label, [], [extra])}
            onClick={here ? () => store.show({ kind: "thread", id: line.requestId }) : undefined}
          />
        ));
        if (single && !extras.length) {
          return [head, ...(expanded ? [<Calls key={`${line.requestId}:calls`} lane={line.lanes[0]!} read={calls?.[line.lanes[0]!.threadId]} on={!!calls} now={now} />] : []), ...opener];
        }
        return [head, ...line.lanes.flatMap((lane) => [(
          <PlanRow key={`${line.requestId}:${lane.threadId}`}
            mark={<Branch />}
            name={lane.name}
            step={<span className="block truncate">{laneWords(lane)}</span>}
            host={null}
            clock={lane.activeMs !== null && durationWords(lane.activeMs)}
            spend={<Spend lanes={[lane]} />}
            columns={columns}
            title={rowTitle(lane.name, [lane])}
            onClick={here ? () => rightPanel.goTo(store, line.requestId, lane.threadId) : undefined}
          />
        ), ...(expanded ? [<Calls key={`${line.requestId}:${lane.threadId}:calls`} lane={lane} read={calls?.[lane.threadId]} on={!!calls} now={now} />] : [])]), ...extras, ...opener];
      })}
    </PlanRows>
  );
}

/** One lane's calls under its row: the step, the model, when, how long and the cost the agent reported. */
function Calls({ lane, read, on, now }: { lane: LaneLine; read: CallReads[string] | undefined; on: boolean; now: number }) {
  const shown = lane.calls ?? read?.calls ?? null;
  let note: string | null = null;
  if (!on) note = "This engine doesn’t list each call. Update it to see them.";
  else if (!shown && read?.failed) note = "The engine couldn’t list this agent’s calls.";
  else if (!shown) note = "Reading the calls…";
  else if (!shown.length) note = "No call in this window.";
  return (
    <li className="col-span-full pr-2.5 pb-2 pl-9 text-xs" aria-label={`${lane.name}’s calls`}>
      {note ? <p className="py-1 text-fg-tertiary">{note}</p> : (
        <ol className="flex flex-col">
          {shown!.map((call, index) => <CallRow key={index} call={call} now={now} />)}
        </ol>
      )}
      {read?.failed && shown && <p className="py-1 text-fg-tertiary">The engine couldn’t read the calls again; these are from before.</p>}
    </li>
  );
}

function CallRow({ call, now }: { call: Invocation; now: number }) {
  return (
    <li className="grid min-h-7 grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-x-4 border-t border-hairline text-fg-secondary first:border-t-0">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-fg">{stepWords(call.step)}</span>
        {call.model && <code className="truncate font-mono" title={call.model}>{modelLabel(call.model)}</code>}
      </span>
      <span className="tabular-nums">{call.startedAt !== null ? startedWords(call.startedAt, now) : ""}</span>
      <span className="w-14 text-right tabular-nums">{call.durationMs !== null ? durationWords(call.durationMs) : ""}</span>
      <span className={`w-24 text-right tabular-nums ${call.costUSD === null ? "text-fg-tertiary" : "text-fg"}`}>
        {call.costUSD === null ? "Not reported" : dollarWords(call.costUSD)}
      </span>
    </li>
  );
}

/** A lane under its request: a hairline from the request's mark, as wide as an agent's mark. */
function Branch() {
  return <span aria-hidden="true" className="relative block size-4"><span className="absolute top-[-12px] left-1/2 h-5 w-px bg-hairline" /><span className="absolute top-2 left-1/2 h-px w-2 bg-hairline" /></span>;
}

/** The cost an agent reported, and who reported it; else the subscription it ran on. */
function Spend({ lanes, extras = [] }: { lanes: readonly LaneLine[]; extras?: readonly ExtraCost[] }) {
  const cell = costCell(lanes, extras);
  if (!cell) return <span className="text-fg-tertiary">{ON_YOUR_SUBSCRIPTION}</span>;
  return <><span className="block tabular-nums">{cell.figure}</span><span className="block text-[11px] text-fg-tertiary">{cell.by}</span></>;
}

function rowTitle(name: string, lanes: readonly LaneLine[], extras: readonly ExtraCost[] = []): string {
  const cell = costCell(lanes, extras);
  const cost = cell ? `${cell.figure}, ${cell.by}. ${LOCAL_IS_FREE}` : `${ON_YOUR_SUBSCRIPTION}. ${LOCAL_IS_FREE}`;
  return `${name} · ${cost}`;
}

/** Each team the app holds a month for: the meter, when it resets, and its cloud requests with the Vix they reported. */
function TeamsVix({ now }: { now: number }) {
  const [state] = useStore();
  const signedIn = !!state.account?.signedIn;
  const teams = Object.entries(state.glance).flatMap(([share, glance]) => glance.meter ? [{ share, meter: glance.meter, glance }] : []);
  const titleOf = (share: string) => state.teamProjects.find((p) => p.share === share)?.teamTitle
    ?? Object.values(state.requests).find((r) => r.cloud?.share === share)?.cloud?.teamTitle ?? "Your team";

  let calm: string | null = null;
  if (!signedIn) calm = "Sign in to see your teams’ Vix this month. Local agents need no account.";
  else if (!teams.length) calm = state.teamProjects.length ? "Your teams’ Vix shows here once Team work has read it." : "You’re not in a team yet.";

  return (
    <section aria-label="Your teams’ Vix this month">
      <GroupHeading title="Your teams’ Vix this month" />
      {calm ? <p className={`${OBJECT} px-4 py-3 text-[13px] text-fg-secondary`}>{calm}</p> : (
        <div className="flex flex-col gap-2">
          {teams.map(({ share, meter, glance }) => (
            <TeamBlock key={share} title={titleOf(share)} meter={<><MonthMeterLine meter={meter} /><ComputersLine glance={glance} /></>} reset={resetWords(meter.month)}
              lines={teamCloudUsage(Object.values(state.requests), share, now)} now={now} />
          ))}
        </div>
      )}
    </section>
  );
}

function TeamBlock({ title, meter, reset, lines, now }: { title: string; meter: ReactNode; reset: string | null; lines: CloudLine[]; now: number }) {
  const [, store] = useStore();
  const columns = { clock: false, spend: true };
  return (
    <div className={OBJECT}>
      <div className="flex min-h-11 min-w-0 items-center gap-3 border-b border-hairline px-4 text-xs text-fg-secondary">
        <strong className="shrink-0 text-[13px] font-medium text-fg">{title}</strong>
        {meter}
        {reset && <span className="ml-auto shrink-0 text-fg-tertiary">{reset}</span>}
      </div>
      {lines.length ? (
        <div className="px-3.5 py-1">
          <PlanRows columns={columns}>
            {lines.map((line) => (
              <PlanRow key={line.requestId}
                mark={<Cloud size={16} className="text-fg-secondary" />}
                name={line.title}
                step={<span className="block truncate">{startedWords(line.startedAt, now)} · {line.runs} {line.runs === 1 ? "run" : "runs"}</span>}
                host={null}
                spend={<span className={line.costMilli === null ? "text-fg-tertiary" : "tabular-nums"}>{cloudCostWords(line.costMilli)}</span>}
                columns={columns}
                title={`${line.title} · ${cloudCostWords(line.costMilli)}, as its runs reported`}
                onClick={() => store.show({ kind: "thread", id: line.requestId })}
              />
            ))}
          </PlanRows>
        </div>
      ) : <p className="flex min-h-11 items-center px-4 text-xs text-fg-tertiary">No cloud request of this team from here this month.</p>}
    </div>
  );
}
