import { PICKER_SM } from "@vixentio/ui";
import { useWindow } from "@vixentio/ui/window";
import { Gauge } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useComfort } from "../comfortStore.ts";
import { agentDayWords, dollarWords, durationWords, usedToday } from "../model/usage.ts";
import { hostedFinished } from "../model/host.ts";
import { isRunning } from "../model/thread.ts";
import { agentName, agentVoice } from "../model/agents.ts";
import { meterWords, nextReset, statusMeters, windowName, windowWords } from "../model/limits.ts";
import { withRemoved } from "../removeProject.ts";
import { limits } from "./limitsRead.ts";
import { LimitBar, TONE_INK, UsagePanel } from "./UsagePanel.tsx";
import { usage } from "./usageRead.ts";
import { useStore } from "./useStore.ts";

// The meters (Usage, and the status bar near a limit) for each agent's own subscription limits (engine `agentLimitsV1`, model/limits.ts): one per
// agent that reported a window, its window nearest the limit, the share used and the reset in its title, the warning
// colour near the limit. Only what the agent reported; an agent that reported nothing draws nothing here (Settings ›
// AI accounts says "Not reported").

/** The agents' limits, read when the engine is ready, when a lane's turn ends and when a window resets. */
export function useLimits() {
  const [state] = useStore();
  const read = useSyncExternalStore(limits.subscribe, limits.get);
  const word = state.engine.features?.agentLimits;
  const ready = state.engine.state === "ready";
  useEffect(() => {
    if (!ready) return;
    limits.setEngineWord(word);
    void limits.load();
  }, [word, ready]);

  // A lane's turn that ends: the agent may have reported a new window; read again, once.
  const working = useRef<Set<string> | null>(null);
  useEffect(() => {
    const now = new Set(Object.values(state.threads).filter((thread) => !thread.cloud && thread.task && isRunning(thread)).map((thread) => thread.id));
    for (const run of state.host.live.tasks) if (!hostedFinished(run)) now.add(run.id);
    const before = working.current;
    working.current = now;
    if (ready && before && [...before].some((thread) => !now.has(thread))) void limits.load();
  }, [state.threads, state.host.live.tasks, ready]);

  // A window that resets says nothing about now: read again just after the earliest reset.
  const [, setTick] = useState(0);
  const next = nextReset(read.reads, Date.now());
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => { setTick((n) => n + 1); if (ready) void limits.load(); }, Math.min(Math.max(0, next - Date.now()) + 1_000, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [next, ready]);
  return { ...read, now: Date.now() };
}

/** The meters are one button: it opens the usage panel beside them (UsagePanel.tsx). An agent that reported nothing draws
 *  nothing here; while none has, a small gauge keeps the panel in reach. `near`: only the windows at or near their limit
 *  (the status bar, which is quiet otherwise; Usage has them all). */
export function AgentLimits({ near = false }: { near?: boolean }) {
  const [state] = useStore();
  const win = useWindow();
  const read = useLimits();
  const view = useComfort().settings.limitView;
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [, setTick] = useState(0);
  const id = useId();
  // Its times are the clock's while it's open, and anything outside it closes it.
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    const away = (event: Event) => { if (!root.current?.contains(event.target as Node | null)) setOpen(false); };
    win.addEventListener("pointerdown", away, true);
    return () => { clearInterval(timer); win.removeEventListener("pointerdown", away, true); };
  }, [open, win]);
  const meters = statusMeters(read.reads, read.now).filter((meter) => !near || meter.tone !== "ok");
  if (near && !meters.length && !open) return null;
  if (read.engine === null || read.engine === "older" || !meters.length && !read.reads.length && !open) return null;
  return (
    <span ref={root} className="flex shrink-0 items-center"
      onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <button ref={button} type="button" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        title={meters.length ? undefined : "Usage limits"} className={`${PICKER_SM} gap-3!`}
        onClick={(event) => {
          setOpen(!open);
          if (!open && event.detail === 0) win.requestAnimationFrame(() => root.current?.querySelector<HTMLElement>("[data-agent]")?.focus());
          else if (!open) win.requestAnimationFrame(() => win.document.getElementById(id)?.focus());
        }}>
        <span className="sr-only">Usage limits{meters.length ? ", as the agents reported them: " : ""}</span>
        {!meters.length && <span aria-hidden className="flex items-center gap-1.5"><Gauge size={13} className="text-fg-tertiary" />Limits</span>}
        {meters.map(({ agent, window, tone }) => {
          const words = `${agentName(agent, state.agents)} · ${windowName(window)} · ${windowWords(window, read.now, view)}`;
          return (
            // The agent by name, the window, a thin meter and the share.
            <span key={agent} title={words} className={`flex items-center gap-1.5 ${TONE_INK[tone]}`}>
              <span className="sr-only">{words}. </span>
              <span aria-hidden>{agentVoice(agent, state.agents)}</span>
              <span aria-hidden>{windowName(window)}</span>
              <LimitBar window={window} view={view} size="vix-meter--short" />
              {window.usedPercent !== null && <span aria-hidden className="tabular-nums">{meterWords(window.usedPercent, view)}</span>}
              {window.usedPercent === null && tone !== "ok" && <span aria-hidden>{tone === "reached" ? "reached" : "near"}</span>}
            </span>
          );
        })}
      </button>
      {open && <UsagePanel id={id} read={read} trigger={button} close={(refocus) => { setOpen(false); if (refocus) button.current?.focus(); }} />}
    </span>
  );
}

/**
 * Each agent that ran on this computer today, with what it reported: "Claude Code · 41 min · $1.20 reported". Only the
 * agents' own figures (the engine's `usage`), never an estimate, a bar or a limit; hidden when nothing ran today or
 * nothing was reported. Read once when the window opens and again when a lane's turn ends; no timer of its own.
 */
export function AgentsToday() {
  const [state] = useStore();
  const read = useSyncExternalStore(usage.subscribe, usage.get);
  const word = state.engine.features?.usage;
  const ready = state.engine.state === "ready";
  useEffect(() => {
    if (!ready) return;
    usage.setEngineWord(word);
    void usage.load();
  }, [word, ready]);

  // A lane's turn that ends: read again, once.
  const working = useRef<Set<string> | null>(null);
  useEffect(() => {
    const now = new Set(Object.values(state.threads).filter((thread) => !thread.cloud && thread.task && isRunning(thread)).map((thread) => thread.id));
    const before = working.current;
    working.current = now;
    if (before && [...before].some((thread) => !now.has(thread))) void usage.load(true);
  }, [state.threads]);

  const days = useMemo(() => usedToday(Object.values(withRemoved(state)), read.lanes, read.loadedAt, Date.now()), [state.requests, state.removedRequests, read.lanes, read.loadedAt]);
  if (!days.length) return null;
  return (
    <span role="group" aria-label="Agents today on this computer" className="flex min-w-0 shrink items-center gap-3 overflow-hidden">
      {/* The line starts with a muted "Used", then each agent. */}
      <span aria-hidden className="shrink-0 text-fg-tertiary">Used</span>
      {days.map((day) => (
        // The agent, then the time it worked and the cost it
        // reported, today on this computer.
        <span key={day.agent} className="flex min-w-0 shrink items-center gap-1.5" title={`${agentDayWords(day)}, today on this computer`}>
          <span className="sr-only">{agentDayWords(day)}</span>
          <span aria-hidden>{agentVoice(day.agent, state.agents)}</span>
          <span aria-hidden className="truncate tabular-nums">
            {[day.activeMs !== null ? durationWords(day.activeMs) : null, day.costUSD !== null ? dollarWords(day.costUSD) : null].filter(Boolean).join(" · ")}
          </span>
        </span>
      ))}
    </span>
  );
}
