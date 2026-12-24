import { Button, DIALOG, FIELD, SCRIM, Select, SHEET_TITLE, StateGlyph, SwitchTrack } from "@vixentio/ui";
import { useWindow } from "@vixentio/ui/window";
import { Play, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { EXAMPLES, ordinal, REPEATS, runWord, SCHEDULED_LIMITS, WEEKDAYS, whenWords, type ScheduledTask } from "../model/scheduled.ts";
import { whenWord } from "../model/localBots.ts";
import { MODES } from "../model/words.ts";
import type { ScheduledState } from "../scheduledStore.ts";
import { AgentPicker, useAgents } from "./AgentPicker.tsx";
import { WIDE_SELECT } from "./BotAgent.tsx";
import { useDialogFocus } from "./dialogFocus.ts";
import { useStore } from "./useStore.ts";

const CAPTION = "mb-1.5 block text-xs font-medium text-fg-secondary";
const WELL = "w-full rounded-card border border-edge bg-surface-content px-3 py-2.5 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control";
const two = (n: number) => String(n).padStart(2, "0");
const choices = (from: number, to: number, label: (n: number) => string) => Array.from({ length: to - from + 1 }, (_, n) => ({ value: from + n, label: label(from + n) }));

/** A scheduled task being written or changed: what the agent does, where, when, and its last runs. */
export function ScheduledSheet() {
  const [{ scheduled: { sheet } }] = useStore();
  return sheet ? <Body key={sheet.task.id} sheet={sheet} /> : null;
}

function Body({ sheet }: { sheet: NonNullable<ScheduledState["sheet"]> }) {
  const [state, store] = useStore();
  const win = useWindow();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const agents = useAgents();
  const [deleting, setDeleting] = useState(false);
  const { task, made } = sheet;
  const actions = store.scheduled;
  const edit = (next: Partial<ScheduledTask>) => actions.editSheet(next);
  const save = () => void actions.saveSheet();
  // What it does now, not when the sheet opened: a run may start or end meanwhile.
  const kept = state.scheduled.tasks.find((each) => each.id === task.id);
  const runs = kept?.runs ?? [];
  const words = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { win.requestAnimationFrame(() => words.current?.focus()); }, [win]);
  const openRun = (request: string) => { actions.closeSheet(); store.show({ kind: "thread", id: request }); };
  const minutes = [...new Set([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, task.minute])].sort((a, b) => a - b);
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget && made) actions.closeSheet(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="scheduled-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); actions.closeSheet(); }
          else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); save(); }
          else trap(event);
        }}
        className={`absolute top-[10vh] left-1/2 flex max-h-[82vh] w-[min(600px,calc(100vw-48px))]! -translate-x-1/2 flex-col overflow-hidden p-0! ${DIALOG}`}>
        <header className="flex h-13 shrink-0 items-center gap-2 pr-3 pl-6">
          <h2 id="scheduled-title" className={`mr-auto ${SHEET_TITLE}`}>{made ? "Scheduled task" : "New scheduled task"}</h2>
          {made && kept && <>
            <Button size="sm" variant="plain" title="Start it now; its schedule stays as it is" onClick={() => { const request = actions.runNow(task.id); if (request) openRun(request); }}><Play size={13} aria-hidden />Run now</Button>
            <button type="button" role="switch" aria-checked={kept.enabled} aria-label="Runs on its schedule" onClick={() => void actions.toggle(task.id)}
              className="flex h-7 items-center gap-2 rounded-control px-2 text-xs text-fg-secondary hover:bg-hover"><SwitchTrack on={kept.enabled} />{kept.enabled ? "On" : "Paused"}</button>
          </>}
          <Button variant="plain" aria-label="Close" onClick={actions.closeSheet}><X size={15} aria-hidden /></Button>
        </header>
        <form id="scheduled-form" className="min-h-0 flex-1 overflow-auto px-6 pt-1 pb-6" onSubmit={(event) => { event.preventDefault(); save(); }}>
          <label className="block"><span className={CAPTION}>What the agent should do</span>
            <textarea ref={words} className={`${WELL} min-h-32 resize-y`} value={task.text} maxLength={SCHEDULED_LIMITS.text} placeholder="Update the dependencies, run the tests, and fix what breaks"
              onChange={(event) => edit({ text: event.target.value })} /></label>
          {!made && !task.text && (
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Examples">
              {EXAMPLES.map((example) => <button key={example.title} type="button" title={example.text} onClick={() => { edit(example); words.current?.focus(); }}
                className="h-7 rounded-full border border-edge px-2.5 text-xs text-fg-secondary hover:bg-hover hover:text-fg">{example.title}</button>)}
            </div>
          )}
          <Field label="Name" note="optional">
            <input className={`${FIELD} w-full`} value={task.title} maxLength={SCHEDULED_LIMITS.title} placeholder={task.text.trim().split("\n")[0]!.slice(0, 60) || "Its first line"}
              onChange={(event) => edit({ title: event.target.value })} />
          </Field>
          <Field label="Runs">
            <div className="flex flex-wrap items-center gap-2">
              <Select label="How often" value={task.repeat} options={REPEATS} onChange={(repeat) => edit({ repeat })} />
              {task.repeat === "weekly" && <><span className="text-fg-tertiary">on</span>
                <Select label="Day of the week" value={task.weekday} options={[1, 2, 3, 4, 5, 6, 0].map((day) => ({ value: day, label: WEEKDAYS[day]! }))} onChange={(weekday) => edit({ weekday })} /></>}
              {task.repeat === "monthly" && <><span className="text-fg-tertiary">on the</span>
                <Select label="Day of the month" width="min-w-20" value={task.day} options={choices(1, 31, ordinal)} onChange={(day) => edit({ day })} /></>}
              <span className="text-fg-tertiary">at</span>
              {task.repeat !== "hourly" && <Select label="Hour" width="min-w-16" className="tabular-nums" value={task.hour} options={choices(0, 23, two)} onChange={(hour) => edit({ hour })} />}
              <Select label="Minute" width="min-w-16" className="tabular-nums" value={task.minute} options={minutes.map((n) => ({ value: n, label: `:${two(n)}` }))} onChange={(minute) => edit({ minute })} />
            </div>
          </Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Project">
              <Select label="Project" className={WIDE_SELECT} value={task.project} onChange={(project) => edit({ project })}
                options={state.projects.some(({ id }) => id === task.project) ? state.projects.map(({ id, name }) => ({ value: id, label: name })) : [{ value: task.project, label: "Choose" }, ...state.projects.map(({ id, name }) => ({ value: id, label: name }))]} />
            </Field>
            <Field label="Agent">
              <AgentPicker value={task.agent} agents={agents} mode={task.mode} choose={(agent) => edit({ agent })} triggerClassName="flex h-7 w-full items-center gap-2 rounded-control bg-fill px-2 text-[13px] text-fg" />
            </Field>
            <Field label="Permission">
              <Select label="Permission" className={WIDE_SELECT} value={task.mode} onChange={(mode) => edit({ mode })}
                options={MODES.flatMap(({ id, word, detail }) => (id === "bypassPermissions" ? [] : [{ value: id, label: <span title={detail}>{word}</span>, text: word }]))} />
            </Field>
          </div>
          <p className="mt-4 text-xs leading-[18px] text-fg-tertiary">
            It works in its own copy of the project, and what it changes waits for you in Needs you. It runs while Vix Code is open; a time it missed runs once when you’re back.
          </p>
          {runs.length > 0 && (
            <section aria-label="Last runs" className="mt-6">
              <h3 className={CAPTION}>Last runs</h3>
              <ul className="-mx-2">{runs.slice(0, 8).map((run) => {
                const word = runWord(run, state.requests);
                const known = run.request && state.requests[run.request];
                const line = <><StateGlyph kind={word.tone} /><span className="min-w-0 flex-1 truncate">{word.word}</span><span className="shrink-0 text-xs text-fg-tertiary tabular-nums">{whenWord(run.at, Date.now())}</span></>;
                return <li key={run.at}>{known
                  ? <button type="button" onClick={() => openRun(run.request!)} className="flex h-8 w-full items-center gap-2 rounded-row px-2 text-left text-[13px] hover:bg-hover">{line}</button>
                  : <div className="flex h-8 items-center gap-2 px-2 text-[13px] text-fg-secondary">{line}</div>}</li>;
              })}</ul>
            </section>
          )}
        </form>
        <footer className="flex shrink-0 items-center gap-2 border-t border-hairline px-6 py-3">
          {deleting ? <>
            <span className="mr-auto text-[13px]">Delete it? The requests it made stay.</span>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => { void actions.remove(task.id); actions.closeSheet(); }}>Delete</Button>
          </> : <>
            {sheet.problem ? <p role="alert" className="mr-auto min-w-0 text-[13px] text-danger">{sheet.problem}</p>
              : <p className="mr-auto min-w-0 truncate text-xs text-fg-tertiary">{whenWords(task)}</p>}
            {made && <Button variant="plain" aria-label="Delete" title="Delete" onClick={() => setDeleting(true)}><Trash2 size={14} aria-hidden /></Button>}
            <Button type="submit" form="scheduled-form" variant="primary" disabled={sheet.saving} title={made ? "Save (⌘↩)" : "Create (⌘↩)"}>{made ? "Save" : "Create"}</Button>
          </>}
        </footer>
      </div>
    </div>
  );
}

function Field({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return <div className="mt-4 min-w-0"><span className={CAPTION}>{label}{note && <span className="font-normal text-fg-tertiary"> ({note})</span>}</span>{children}</div>;
}
