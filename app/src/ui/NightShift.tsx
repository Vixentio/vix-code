// Tasks › Night shift, and its report in Needs you (docs/night-shift.md): the queue as the person puts it together, what
// it does while it's on, and one line for each request afterwards with its next press. Nothing here accepts or publishes.

import { Button, FIELD, OBJECT, Select, StatusDot, type Tone } from "@vixentio/ui";
import { ArrowDown, ArrowUp, Moon, Plus, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { agentName, agentState, DEFAULT_AGENT, listedAgents, type AgentKind } from "../model/agents.ts";
import { resetWords } from "../model/laneOptions.ts";
import { agentOf, holds, newNight, NIGHT_GROUPS, NIGHT_LIMITS, nightReport, nightTimes, startProblem, whyWords, withFacts, type Night, type NightGroup, type NightLine, type NightSource } from "../model/night.ts";
import { dollarWords, durationWords } from "../model/usage.ts";
import { MODES, THIS_HOST, type ModeID } from "../model/words.ts";
import { nightFacts } from "../model/nightFacts.ts";
import type { Store } from "../store.ts";
import { EmptyState } from "./EmptyState.tsx";
import { rightPanel } from "./rightPanel.ts";
import { SETTING, SettingsGroup } from "./SettingsRows.tsx";
import { useAgents } from "./AgentPicker.tsx";
import { useStore } from "./useStore.ts";

/** The time, again every half minute while something is under way. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}

export function NightShift() {
  const [state] = useStore();
  const { night, loaded, locked, problem } = state.night;
  return (
    <div className="h-full overflow-auto px-6">
      <div className="mx-auto w-full max-w-[760px] pt-5 pb-24">
        {problem && <p role="alert" className="mb-4 text-xs text-danger">{problem}</p>}
        {!loaded || locked ? null : !night || night.phase === "draft" ? <Plan night={night} /> : <Watch night={night} />}
      </div>
    </div>
  );
}

// MARK: Putting it together

interface Offer { source: NightSource; project: string; text: string; from: string }

function Plan({ night: saved }: { night: Night | null }) {
  const [state, store] = useStore();
  const [problem, setProblem] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ place: "queue" | "other"; words: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const night = useMemo(() => saved ?? newNight(""), [saved]);
  const now = useNow(true);
  const agents = useAgents(true);
  const names = useMemo(() => new Map(state.projects.map((project) => [project.id, project.name])), [state.projects]);
  // Drafts first, then each goal's tasks that nothing has started. A goal without a project here can't start by itself, and
  // one shared with a team doesn't: a teammate could change what an agent is told while nobody is here.
  const offers = useMemo<Offer[]>(() => [
    ...state.todos.filter((todo) => names.has(todo.project)).map((todo) => ({ source: { todo: todo.id }, project: todo.project, text: todo.text, from: "draft" })),
    ...state.goals.list.flatMap((goal) => !goal.share && goal.project && names.has(goal.project)
      ? goal.tasks.filter((task) => !task.request && !task.hidden && task.text && task.set !== "done").map((task) => ({ source: { goal: goal.id, task: task.id }, project: goal.project!, text: task.text, from: goal.name })) : []),
  ].filter((offer) => !holds(saved, "todo" in offer.source ? offer.source.todo! : offer.source.task)), [state.todos, state.goals.list, names, saved]);
  const usable = listedAgents(agents).filter((kind) => agentState(kind, agents).usable);
  const agentsFor = (kind: AgentKind) => [...new Set([kind, ...usable])].map((value) => ({ value, label: agentName(value) }));
  const times = nightTimes(night, now);
  const full = night.items.length >= NIGHT_LIMITS.items;

  function choose(id: string, choice: { agent: AgentKind } | { mode: ModeID }) {
    const words = store.night.choose(id, choice);
    setRefused(words ? { place: "queue", words } : null);
  }

  async function start() {
    setBusy(true);
    setRefused(null);
    setProblem(null);
    try { setProblem(await store.night.start()); } finally { setBusy(false); }
  }

  return (
    <>
      <p className="max-w-[60ch] text-fg-secondary">
        Runs drafts and goal tasks one after another while you’re away. Nothing it finishes is accepted, published or merged: that waits for you.
      </p>
      <SettingsGroup title="Queue" note={night.items.length ? `${night.items.length} of ${NIGHT_LIMITS.items}` : undefined}>
        {!night.items.length && <p className="px-4 py-4 text-xs text-fg-secondary">Add what should run from the list below. It starts at the top.</p>}
        {night.items.map((item, index) => (
          <div key={item.id} className="flex min-h-12 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2">
            <span aria-hidden className="w-4 shrink-0 text-right font-mono text-[11px] text-fg-tertiary tabular-nums">{index + 1}</span>
            <span className="flex min-w-[180px] flex-1 flex-col">
              <span className="truncate text-[13px] text-fg" title={item.title}>{item.title}</span>
              <span className="truncate text-xs text-fg-tertiary">{[names.get(item.project) ?? "Project removed", item.goal ? "goal task" : "draft"].join(" · ")}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              <Select size="sm" label={`Agent for ${item.title}`} value={item.agent} options={agentsFor(item.agent)} onChange={(agent) => choose(item.id, { agent })} />
              <Select<ModeID> size="sm" label={`Mode for ${item.title}`} value={item.mode} options={MODES.map((mode) => ({ value: mode.id, label: mode.word }))}
                onChange={(mode) => choose(item.id, { mode })} />
              <Icon label={`Move ${item.title} up`} disabled={index === 0} onClick={() => store.night.move(item.id, -1)}><ArrowUp size={13} /></Icon>
              <Icon label={`Move ${item.title} down`} disabled={index === night.items.length - 1} onClick={() => store.night.move(item.id, 1)}><ArrowDown size={13} /></Icon>
              <Icon label={`Take ${item.title} out of the queue`} onClick={() => store.night.remove(item.id)}><X size={13} /></Icon>
            </span>
          </div>
        ))}
      </SettingsGroup>
      {refused?.place === "queue" && <p role="alert" className="mt-2 px-0.5 text-xs text-danger">{refused.words}</p>}
      {night.items.some((item) => item.mode === "alwaysAsk") && (
        <p className="mt-2 px-0.5 text-xs text-fg-secondary">Always Ask stops at its agent’s first question. That request then waits for you, and the queue goes on.</p>
      )}

      <SettingsGroup title="Add to the queue" note={offers.length || undefined}>
        {!offers.length && (
          <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-xs text-fg-secondary">
            <span className="min-w-0 flex-1">{night.items.length ? "Everything that could run is in the queue." : "There are no drafts, and no goal has a task to start."}</span>
            <Button size="sm" onClick={() => store.show({ kind: "tasks", tab: "board" })}>Write a draft</Button>
          </div>
        )}
        <ul className="max-h-[264px] divide-y divide-hairline overflow-auto">
          {offers.map((offer) => (
            <li key={"todo" in offer.source ? offer.source.todo : offer.source.task} className="flex min-h-11 min-w-0 items-center gap-3 px-4 py-1.5">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] text-fg" title={offer.text}>{offer.text.trim().split("\n")[0]}</span>
                <span className="truncate text-xs text-fg-tertiary">{[names.get(offer.project), offer.from].join(" · ")}</span>
              </span>
              <Button size="sm" disabled={full} aria-label={`Add ${offer.text.trim().split("\n")[0]}`} onClick={() => store.night.add(offer.source, offer.project, offer.text)}><Plus size={12} aria-hidden />Add</Button>
            </li>
          ))}
        </ul>
      </SettingsGroup>

      <SettingsGroup title="When and how much">
        <Row name="Starts" line={night.start === "now" ? "As soon as you press Start." : `Today. ${THIS_HOST.name} stays awake until then.`}>
          <Select label="Starts" value={night.start === "now" ? "now" : "time"} options={[{ value: "now", label: "Now" }, { value: "time", label: "At a time today" }]}
            onChange={(next) => store.night.settings({ start: next === "now" ? "now" : "23:00" })} />
          {night.start !== "now" && <Clock label="Start time" value={night.start} onChange={(start) => store.night.settings({ start })} />}
        </Row>
        <Row name="Ends" line="What still runs then is stopped where it is. You can continue it later.">
          <Clock label="End time" value={night.end} onChange={(end) => store.night.settings({ end })} />
        </Row>
        <Row name="At once" line="How many requests run at the same time.">
          <Select label="At once" value={night.atOnce} options={[1, 2, 3, 4].map((value) => ({ value, label: String(value) }))} onChange={(atOnce) => store.night.settings({ atOnce })} />
        </Row>
        <Row name="Requests" line="The most it starts, whichever agents run them.">
          <Amount label="Most requests" value={night.maxRequests} most={NIGHT_LIMITS.items} whole onChange={(value) => store.night.settings({ maxRequests: value ?? NIGHT_LIMITS.items })} />
        </Row>
        <Row name="Spending" line="Stops everything once agents report this much. An agent that reports no cost counts only toward the number of requests.">
          <span className="flex items-center gap-1.5 text-fg-secondary">$<Amount label="Spending limit in dollars" value={night.maxCost} most={NIGHT_LIMITS.cost} placeholder="No limit" onChange={(maxCost) => store.night.settings({ maxCost })} /></span>
        </Row>
        <Row name="At a usage limit" line="It uses the same agent’s next sign-in, or waits when the limit resets before the end. Another agent takes the next requests only if you choose one.">
          <Select<string> label="Another agent at a usage limit" value={night.other ?? ""} onChange={(other) => {
            const words = store.night.settings({ other: other || null });
            setRefused(words ? { place: "other", words } : null);
          }}
            options={[{ value: "", label: "Never another agent" }, ...agentsFor(night.other ?? usable[0] ?? DEFAULT_AGENT).map(({ value, label }) => ({ value, label: `Go on with ${label}` }))]} />
        </Row>
      </SettingsGroup>
      {refused?.place === "other" && <p role="alert" className="mt-2 px-0.5 text-xs text-danger">{refused.words}</p>}

      <div className="mt-6 flex flex-wrap items-center gap-3 px-0.5">
        <p className="min-w-[240px] flex-1 text-xs text-fg-secondary">
          {"problem" in times ? times.problem : `Until ${resetWords(times.endAt, now)}. ${THIS_HOST.name} stays awake while it runs. With the lid closed that needs Settings, Hosting. If it sleeps anyway, the queue waits for you.`}
        </p>
        <Button variant="primary" disabled={busy || !!startProblem(night, now)} onClick={() => void start()}><Moon size={13} aria-hidden />Start night shift</Button>
      </div>
      {problem && <p role="alert" className="mt-2 px-0.5 text-xs text-danger">{problem}</p>}
    </>
  );
}

function Icon({ label, disabled = false, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className="grid size-6 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-fg-tertiary">{children}</button>
  );
}

function Row({ name, line, children }: { name: string; line: string; children: ReactNode }) {
  return (
    <div className={SETTING}>
      <div className="min-w-[220px] flex-1"><p className="text-fg">{name}</p><p className="mt-0.5 text-xs text-fg-secondary">{line}</p></div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

function Clock({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <input type="time" aria-label={label} value={value} onChange={(event) => { if (event.target.value) onChange(event.target.value.slice(0, 5)); }} className={`${FIELD} w-28 font-mono`} />;
}

/** A number, written when it's one the queue takes; an empty field is no limit. */
function Amount({ label, value, most, whole = false, placeholder, onChange }: {
  label: string; value: number | null; most: number; whole?: boolean; placeholder?: string; onChange: (value: number | null) => void;
}) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const number = Number(text), wrong = text.trim() !== "" && !(number > 0 && number <= most && (!whole || Number.isInteger(number)));
  return (
    <input type="text" inputMode={whole ? "numeric" : "decimal"} aria-label={label} aria-invalid={wrong || undefined} title={wrong ? `Between ${whole ? 1 : "0.01"} and ${most.toLocaleString()}` : undefined}
      placeholder={placeholder} value={text} className={`${FIELD} w-24 text-right font-mono`}
      onChange={(event) => {
        const next = event.target.value, amount = Number(next);
        setText(next);
        if (!next.trim()) onChange(null);
        else if (amount > 0 && amount <= most && (!whole || Number.isInteger(amount))) onChange(amount);
      }}
      onBlur={() => setText(value === null ? "" : String(value))} />
  );
}

// MARK: While it runs, and after

const GROUP_TONE: Record<NightGroup, Tone> = { waiting: "needs-you", working: "running", done: "review", stopped: "failed", left: "draft" };

function useReport(night: Night) {
  const [state, store] = useStore();
  const now = useNow(true);
  const live = useMemo(() => withFacts(night, nightFacts(state, night), now), [night, state.requests, state.environments, now]);
  return { report: nightReport(live, now), store, now, names: new Map(state.projects.map((project) => [project.id, project.name])) };
}

function Watch({ night }: { night: Night }) {
  const { report, store, now } = useReport(night);
  const [problem, setProblem] = useState<string | null>(null);
  const [end, setEnd] = useState(night.end);
  const seen = resetWords(night.seenAt ?? night.startedAt ?? now, now);
  const late = night.phase === "paused" && (night.endAt ?? 0) <= now;
  const waiting = night.phase === "on" && (night.startAt ?? 0) > now;
  return (
    <>
      <header className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-[240px] flex-1">
          <h2 className="flex items-center gap-2 font-medium text-fg">
            {night.phase === "on" ? <StatusDot tone={waiting ? "waiting" : "running"} word={waiting ? `Starts at ${resetWords(night.startAt!, now)}` : `Running until ${resetWords(night.endAt ?? now, now)}`} />
              : night.phase === "paused" ? <StatusDot tone="needs-you" word="Waits for you" /> : "Night shift report"}
          </h2>
          <p className="mt-1 text-fg-secondary">
            {night.phase === "on" ? report.words : night.phase === "paused" ? `${whyWords(night, seen, THIS_HOST.name)} Nothing has started since.` : whyWords(night, seen, THIS_HOST.name)}
          </p>
        </div>
        {night.phase === "done" ? <Button onClick={() => store.night.again()}><Moon size={13} aria-hidden />New night shift</Button> : (
          <span className="flex items-center gap-2">
            {late && <Clock label="New end time" value={end} onChange={setEnd} />}
            <Button onClick={() => store.night.stop()}>{night.phase === "on" ? "Stop" : "End it"}</Button>
            {night.phase === "paused" && <Button variant="primary" onClick={() => void store.night.goOn(late ? end : undefined).then(setProblem)}>Continue</Button>}
          </span>
        )}
      </header>
      {late && <p className="mt-2 text-xs text-fg-secondary">Its end time has passed. Choose a new one to continue.</p>}
      {problem && <p role="alert" className="mt-2 text-xs text-danger">{problem}</p>}
      <div className="mt-5"><NightReport night={night} /></div>
    </>
  );
}

function press(store: Store, line: NightLine): void {
  const { request, thread, goal } = line.item;
  if (line.press === "draft") return store.show({ kind: "tasks", tab: "board" });
  if (line.press === "goal") return store.show(goal ? { kind: "goal", id: goal } : { kind: "tasks", tab: "board" });
  if (!request || !store.get().requests[request]) return;
  if (line.press === "review") return void store.review(request);
  if (thread && line.press === "continue") void store.resume(thread);
  if (thread) rightPanel.goTo(store, request, thread);
  else store.show({ kind: "thread", id: request });
}

/** One line for each request as it is now, grouped by what it needs, with its next press. */
export function NightReport({ night }: { night: Night }) {
  const { report, store, names, now } = useReport(night);
  const [state] = useStore();
  const figures = [
    report.ran ? `${report.ran} ${report.ran === 1 ? "request" : "requests"} ${night.phase === "done" ? "ran" : "started"}` : null,
    report.ms !== null ? `${durationWords(report.ms)} in all` : null,
    report.cost !== null ? `${dollarWords(report.cost)} reported by ${report.reported} of ${report.ran}` : report.ran ? "no cost reported" : null,
  ].filter(Boolean).join(" · ");
  if (!report.lines.length) return <EmptyState icon={Moon} title="Nothing was in the queue">Add drafts or goal tasks, then start it.</EmptyState>;
  return (
    <>
      <p className="px-0.5 text-xs text-fg-secondary">{figures || report.words}</p>
      {NIGHT_GROUPS.map((group) => {
        const lines = report.lines.filter((line) => line.group === group.id);
        if (!lines.length) return null;
        return (
          <section key={group.id} aria-label={group.label} className="mt-4">
            <h3 className="mb-1.5 flex items-center gap-1.5 px-0.5 text-xs font-medium text-fg-secondary">
              {group.label}<span className="font-mono text-[11px] font-normal text-fg-tertiary tabular-nums">{lines.length}</span>
            </h3>
            <ul className={`${OBJECT} divide-y divide-hairline`}>
              {lines.map((line) => {
                const { item } = line;
                const gone = !!item.request && !state.requests[item.request];
                return (
                  <li key={item.id} className="flex min-h-12 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
                    <span className="flex size-4 shrink-0 items-center justify-center"><StatusDot tone={GROUP_TONE[group.id]} /></span>
                    <span className="flex min-w-[200px] flex-1 flex-col">
                      <span className="truncate text-[13px] text-fg" title={item.title}>{item.title}</span>
                      <span className="text-xs text-fg-secondary">
                        {line.words}{item.waitUntil !== null && ` at ${resetWords(item.waitUntil, now)}`}
                        <span className="text-fg-tertiary"> · {[names.get(item.project), agentName(agentOf(item)) + (item.ran ? `, instead of ${agentName(item.agent)}` : "")].filter(Boolean).join(" · ")}</span>
                      </span>
                    </span>
                    <span className="shrink-0 text-right font-mono text-[11px] text-fg-tertiary tabular-nums">
                      {[line.ms !== null && durationWords(line.ms), item.cost !== null && dollarWords(item.cost)].filter(Boolean).join(" · ")}
                    </span>
                    {gone ? <span className="shrink-0 text-xs text-fg-tertiary">No longer here</span>
                      : <Button size="sm" onClick={() => press(store, line)}>{line.label}</Button>}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </>
  );
}

/** Needs you's card: the report in place, and one press that says it was read. */
export function NightCard() {
  const [state, store] = useStore();
  const { night } = state.night;
  if (!night) return null;
  return (
    <div className="mt-2.5 mb-3 pr-2.5 pl-9">
      <NightReport night={night} />
      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="plain" onClick={() => store.show({ kind: "tasks", tab: "night" })}>Open night shift</Button>
        <Button size="sm" onClick={() => store.night.markRead()}>Done with this report</Button>
      </div>
    </div>
  );
}
