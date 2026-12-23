import { Button, FIELD, Segmented, Select } from "@vixentio/ui";
import { CalendarClock } from "lucide-react";
import { useMemo, useState, type FormEvent, type KeyboardEvent } from "react";

import type { RoutineSheet as Sheet } from "../botStore.ts";
import { cronWord } from "../model/bots.ts";
import {
  draftOf, emptyDraft, MAXIMUM_BRIEF, MAXIMUM_TITLE, timeLine, WEEK_ORDER, WEEKDAY_NAMES, zoneAt, zoneShifts,
  type Cadence, type RoutineDraft,
} from "../model/routineEdit.ts";
import { useStore } from "./useStore.ts";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const label = "flex flex-col gap-1.5";
const caption = "text-xs font-medium text-fg-secondary";
const WELL = "rounded-control border border-hairline bg-surface-content px-2 py-1.5 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control disabled:opacity-50";

/**
 * Makes or changes a daily or weekly schedule routine, beside the list. The time is the person's own; the line under
 * it says the UTC hour the server keeps. Auto-start isn't offered: one quiet line says each run makes a Draft until the
 * team's owner lets it run by itself on the web. A schedule written as cron on the web shows here read-only.
 */
export function RoutineSheet({ sheet }: { sheet: Sheet }) {
  const [state, store] = useStore();
  const team = state.bots.teams.find((t) => t.share === sheet.share);
  const projects = state.teamProjects.filter((link) => link.share === sheet.share);
  const editing = sheet.editing;
  const title = editing ? editing.form.title : "New routine";
  const close = () => store.bots.closeSheet();
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };
  return (
    <article aria-label={editing ? `Change ${title}` : "New routine"} onKeyDown={onKey} className="max-w-[640px]">
      <div className="flex min-h-7 items-center gap-2">
        <CalendarClock size={17} className="shrink-0 text-fg-secondary" aria-hidden />
        <h2 className="title-pane min-w-0 truncate">{title}</h2>
        {team && <span className="shrink-0 truncate text-xs text-fg-tertiary">{team.teamTitle}</span>}
      </div>
      {sheet.loading ? <p className="mt-6 text-fg-tertiary">Reading the routine…</p>
        : sheet.mode === "edit" && !editing ? (
          <div className="mt-6 flex flex-col items-start gap-3">
            <p role="alert" className="text-danger">{sheet.problem ?? "The routine couldn’t be read."}</p>
            <Button onClick={close}>Close</Button>
          </div>
        )
        : <SheetForm key={`${sheet.trigger}:${sheet.mode}`} sheet={sheet} projects={projects.map((p) => ({ id: p.project, name: p.name }))} onClose={close} />}
    </article>
  );
}

function SheetForm({ sheet, projects, onClose }: { sheet: Sheet; projects: { id: string; name: string }[]; onClose: () => void }) {
  const [, store] = useStore();
  const now = Date.now();
  const zone = zoneAt(now);
  const editing = sheet.editing;
  const cron = editing?.form.schedule.cadence === "cron" ? editing.form.schedule.cron : null;
  const readOnly = cron !== null || !!editing?.form.runsByItself;
  const [draft, setDraft] = useState<RoutineDraft>(() => editing ? draftOf(editing.form, editing.project, zone) : emptyDraft(projects[0]?.id ?? ""));
  const change = (next: Partial<RoutineDraft>) => setDraft((d) => ({ ...d, ...next }));
  const time = useMemo(() => timeLine(draft.cadence, { weekday: draft.cadence === "weekly" ? draft.weekday : null, hour: draft.hour }, zone),
    [draft.cadence, draft.weekday, draft.hour, zone]);
  const projectName = editing ? projects.find((p) => p.id === editing.project)?.name ?? "" : "";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!readOnly) void store.bots.save(draft, zone);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit(event);
  };
  const disabled = readOnly || sheet.saving;

  return (
    <form onSubmit={submit} onKeyDown={onKey} className="mt-6 flex flex-col gap-5" aria-busy={sheet.saving}>
      {!projects.length && !editing ? <p className="text-fg-secondary">This team has no projects to make a routine in yet.</p> : null}
      {editing ? (
        <p className="flex items-baseline gap-2"><span className={caption}>Project</span><span className="font-mono text-xs">{projectName || "Its project"}</span></p>
      ) : (
        <div className={`${label} items-start`}>
          <span className={caption}>Project</span>
          <Select label="Project" mono className="max-w-full" value={draft.project} disabled={disabled}
            onChange={(project) => change({ project })} options={projects.map((p) => ({ value: p.id, label: p.name }))} />
        </div>
      )}
      <label className={label}>
        <span className={caption}>Title</span>
        <input aria-label="Title" className={FIELD} value={draft.title} maxLength={MAXIMUM_TITLE} disabled={disabled} autoFocus={!readOnly}
          placeholder="Nightly dependency update" onChange={(e) => change({ title: e.target.value })} />
        <span className="text-xs text-fg-tertiary">The title of each request it makes.</span>
      </label>
      <label className={label}>
        <span className={caption}>What the agent does each time</span>
        <textarea aria-label="What the agent does each time" className={`${WELL} min-h-32 resize-y`} rows={6} value={draft.brief} maxLength={MAXIMUM_BRIEF} disabled={disabled}
          placeholder="Update the dependencies, run the checks and fix what breaks." onChange={(e) => change({ brief: e.target.value })} />
        {[...draft.brief].length > MAXIMUM_BRIEF - 300 && (
          <span className="text-xs text-fg-tertiary">{[...draft.brief].length.toLocaleString("en-US")} of {MAXIMUM_BRIEF.toLocaleString("en-US")} characters</span>
        )}
      </label>
      <div className={label}>
        <span className={caption} id="routine-when">When</span>
        {cron !== null ? (
          <p className="text-fg">{cronWord(cron)}</p>
        ) : (
          <div role="group" aria-labelledby="routine-when" className="flex flex-wrap items-center gap-2">
            <Segmented<Cadence> label="How often" value={draft.cadence} onChange={(cadence) => !disabled && change({ cadence })}
              options={[{ value: "daily", label: "Daily", disabled }, { value: "weekly", label: "Weekly", disabled }]} />
            {draft.cadence === "weekly" && (
              <Select label="Day" value={draft.weekday} disabled={disabled} onChange={(weekday) => change({ weekday })}
                options={WEEK_ORDER.map((day) => ({ value: day, label: WEEKDAY_NAMES[day] }))} />
            )}
            <span className="text-fg-secondary">at</span>
            <Select label="Hour, your time" width="min-w-20" className="tabular-nums" value={draft.hour} disabled={disabled}
              onChange={(hour) => change({ hour })} options={HOURS.map((hour) => ({ value: hour, label: `${String(hour).padStart(2, "0")}:00` }))} />
          </div>
        )}
        {cron !== null ? <p className="text-xs text-fg-secondary">This schedule was written as cron on the web.</p> : (
          <>
            <p className="text-xs tabular-nums text-fg-secondary">{time.line}</p>
            {(time.rounded || zoneShifts(now)) && (
              <p className="text-xs text-fg-tertiary">
                {[time.rounded && "Vixentio keeps whole hours in UTC, so it runs at the nearest one.",
                  zoneShifts(now) && "It keeps that UTC hour, so it moves by an hour when your clocks change."].filter(Boolean).join(" ")}
              </p>
            )}
          </>
        )}
      </div>
      {editing?.form.runsByItself && cron === null && <p className="text-fg-secondary">It runs by itself, so it’s changed on the web.</p>}
      {!readOnly && <p className="text-xs text-fg-tertiary">Each run makes a Draft until the team’s owner lets it run by itself on the web.</p>}
      {sheet.problem && <p role="alert" className="text-danger">{sheet.problem}</p>}
      <div className="flex items-center justify-end gap-2 border-t border-hairline pt-4">
        {readOnly ? <Button onClick={onClose}>Close</Button> : (
          <>
            <Button disabled={sheet.saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={sheet.saving || (!editing && !projects.length)}>
              {sheet.saving ? "Saving…" : editing ? "Save" : "Make routine"}
            </Button>
          </>
        )}
      </div>
    </form>
  );
}
