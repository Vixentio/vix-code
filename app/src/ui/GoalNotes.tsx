import { Button, FIELD, ICON_TRIGGER_SM, Menu, MenuItem, OBJECT, Select, SwitchTrack } from "@vixentio/ui";
import { ChevronRight, Ellipsis, Lightbulb, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { editNote, GOAL_LIMITS, NOTE_KINDS, noteKindLabel, skipFinding, type Goal, type GoalNote, type NoteKind } from "../model/goals.ts";
import { ago, THIS_HOST } from "../model/words.ts";
import { goalLocked } from "../goalStore.ts";
import { GoalSection } from "./GoalPage.tsx";
import { goalFindings } from "./goalRows.ts";
import { Markdown, OwnWords } from "./Markdown.tsx";
import { useStore } from "./useStore.ts";

/** Plans, decisions and findings: short Markdown documents, each going with new requests or not. */
export function GoalNotes({ goal }: { goal: Goal }) {
  const [{ goals, requests }, store] = useStore();
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const findings = goalFindings(goal, requests);
  const full = goal.notes.length >= GOAL_LIMITS.notes, locked = goalLocked(goals, goal);
  const write = () => {
    const id = store.goals.addNote(goal.id, { title: "New note", text: "", kind: "note", include: true });
    setOpen(id);
    setEditing(id);
  };
  return (
    <GoalSection title="Notes" count={goal.notes.length} actions={!locked && !full && (
      <Button size="sm" variant="plain" onClick={write}><Plus size={12} aria-hidden />New note</Button>
    )}>
      {!locked && !full && findings.map((finding) => (
        <div key={finding.key} className={`${OBJECT} mt-1 mb-2 flex min-w-0 items-start gap-2.5 px-3 py-2.5`}>
          <Lightbulb size={14} aria-hidden className="mt-0.5 shrink-0 text-fg-tertiary" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] text-fg">“{finding.title}” finished. Keep its result as a finding?</span>
            <span className="mt-0.5 line-clamp-2 text-xs whitespace-pre-wrap text-fg-secondary wrap-anywhere"><OwnWords text={finding.text} /></span>
          </span>
          <Button size="sm" variant="plain" onClick={() => store.goals.change(goal.id, (each) => skipFinding(each, finding.request, finding.item))}>Not now</Button>
          <Button size="sm" onClick={() => store.goals.addNote(goal.id, { title: finding.title, text: finding.text, kind: "finding", include: true, from: finding })}>Add to notes</Button>
        </div>
      ))}
      {goal.notes.length ? <ul>{goal.notes.map((note) => (
        <NoteRow key={note.id} goal={goal} note={note} open={open === note.id} editing={editing === note.id && !locked} locked={locked}
          setOpen={(next) => { setOpen(next ? note.id : null); setEditing(null); }} setEditing={(next) => { setEditing(next ? note.id : null); if (next) setOpen(note.id); }} />
      ))}</ul> : !findings.length && (
        <p className="flex min-h-9 items-center px-2.5 text-[13px] text-fg-tertiary">Write down the plan, what was decided and what was found. New requests in this goal start with the notes you choose.</p>
      )}
    </GoalSection>
  );
}

function NoteRow({ goal, note, open, editing, locked, setOpen, setEditing }: {
  goal: Goal; note: GoalNote; open: boolean; editing: boolean; locked: boolean; setOpen: (open: boolean) => void; setEditing: (editing: boolean) => void;
}) {
  const [{ requests }, store] = useStore();
  const change = (edit: (goal: Goal) => Goal) => store.goals.change(goal.id, edit);
  const shareNote = goal.share && note.here ? () => change((each) => ({ ...each, notes: each.notes.map((one) => { const { here: _, ...rest } = one; return one.id === note.id ? rest : one; }) })) : null;
  const source = note.from ? requests[note.from.request] : undefined;
  return (
    <li>
      <div className="flex min-h-9 min-w-0 items-center gap-2 rounded-row pr-1.5 pl-1.5 hover:bg-hover">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-row text-left">
          <ChevronRight size={13} aria-hidden className={`shrink-0 text-fg-tertiary transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
          <span className="min-w-0 truncate text-[13px] text-fg">{note.title}</span>
          <span className="shrink-0 text-xs text-fg-tertiary">{noteKindLabel(note.kind)}{shareNote && `, only on ${THIS_HOST.inSentence}`}</span>
        </button>
        <span className="shrink-0 text-xs text-fg-tertiary @max-[620px]:hidden">{ago(note.at)}</span>
        <button type="button" role="switch" aria-checked={note.include} disabled={locked} aria-label={`“${note.title}” goes with new requests`}
          title={note.include ? "New requests in this goal start with it" : "New requests in this goal don’t get it"}
          onClick={() => change((each) => editNote(each, note.id, { include: !note.include }))} className="flex shrink-0 items-center gap-2 rounded-control px-1 text-xs text-fg-secondary">
          <span aria-hidden className="@max-[620px]:hidden">With new requests</span><SwitchTrack on={note.include} />
        </button>
        <Menu label={`Actions for “${note.title}”`} triggerClassName={ICON_TRIGGER_SM} trigger={<Ellipsis size={14} />} place="below-right" width="w-44">
          <MenuItem disabled={locked} onClick={() => setEditing(true)}>Edit</MenuItem>
          {shareNote && <MenuItem disabled={locked} title="Everyone in the team can read it" onClick={shareNote}>Share with the team</MenuItem>}
          {source && <MenuItem onClick={() => store.show({ kind: "thread", id: source.id })}>Open its request</MenuItem>}
          <MenuItem disabled={locked} onClick={() => store.goals.sheet({ kind: "remove", id: goal.id, note: note.id })}>Delete the note…</MenuItem>
        </Menu>
      </div>
      {open && (
        <div className="mt-1 mb-3 pr-2.5 pl-7">
          {editing ? <Editor note={note} team={goal.share && !note.here ? (text) => store.goals.team.left(goal.id, note.title, text) : null} change={(edit) => change((each) => editNote(each, note.id, edit))} done={() => setEditing(false)} /> : (
            <>
              {note.text ? <Markdown className="selectable md-talk text-[13px]" text={note.text} /> : <p className="text-[13px] text-fg-tertiary">Nothing written yet.</p>}
              {!locked && <div className="mt-2 flex items-center gap-2"><Button size="sm" onClick={() => setEditing(true)}>Edit</Button>
                {shareNote && <Button size="sm" title="Everyone in the team can read it" onClick={shareNote}>Share with the team</Button>}</div>}
            </>
          )}
        </div>
      )}
    </li>
  );
}

const PAUSE = 600;

/** The note's own words; they're kept as the person writes, a pause after each change and on leaving. A team's note goes
 *  to the team only when the person saves it, and never over what a teammate wrote meanwhile. */
function Editor({ note, team, change, done }: { note: GoalNote; /** A team's note: what takes the words of one left unsaved. */ team: ((text: string) => void) | null; change: (edit: Partial<GoalNote>) => void; done: () => void }) {
  const [title, setTitle] = useState(note.title);
  const [text, setText] = useState(note.text);
  const [kind, setKind] = useState(note.kind);
  const [start] = useState(note);
  const outdated = !!team && (note.title !== start.title || note.text !== start.text || note.kind !== start.kind);
  const latest = useRef({ title, text, change });
  latest.current = { title, text, change };
  const kept = useRef({ title, text });
  const keep = useRef(() => {
    const { title, text, change } = latest.current;
    if (title === kept.current.title && text === kept.current.text) return;
    kept.current = { title, text };
    change({ title, text });
  }).current;
  useEffect(() => {
    if (team) return;
    const timer = setTimeout(keep, PAUSE);
    return () => clearTimeout(timer);
  }, [title, text, keep, !!team]);
  const settled = useRef(false);
  const leave = useRef(team);
  leave.current = team;
  useEffect(() => () => {
    if (!leave.current) keep();
    else if (!settled.current && latest.current.text !== start.text) leave.current(latest.current.text);
  }, [keep, start]);
  return (
    <div role="group" aria-label="Edit the note" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); done(); } }}>
      <div className="flex items-center gap-2">
        <input autoFocus value={title} maxLength={GOAL_LIMITS.title} aria-label="Title" onFocus={(event) => title === "New note" && event.target.select()} onChange={(event) => setTitle(event.target.value)} className={`${FIELD} min-w-0 flex-1`} />
        <Select<NoteKind> label="Kind of note" value={team ? kind : note.kind} onChange={(next) => (team ? setKind(next) : change({ kind: next }))} options={NOTE_KINDS.map((kind) => ({ value: kind.id, label: kind.label }))} />
      </div>
      <textarea value={text} maxLength={GOAL_LIMITS.note} aria-label="Note" placeholder="Write in Markdown…" rows={Math.min(18, Math.max(6, text.split("\n").length + 1))} onChange={(event) => setText(event.target.value)}
        className="selectable mt-2 block w-full resize-y rounded-control border border-hairline bg-surface-content px-2.5 py-2 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control" />
      {team ? <>
        {outdated && <p role="alert" className="mt-2 text-xs text-warning">Someone changed this note while you were writing, so yours can’t be saved over it. Copy your words, then cancel to read theirs.</p>}
        <div className="mt-2 flex items-center gap-2">
          <Button size="sm" variant="primary" disabled={outdated || !title.trim()} onClick={() => { settled.current = true; change({ title, text, kind }); done(); }}>Save for the team</Button>
          <Button size="sm" onClick={() => { settled.current = true; done(); }}>Cancel</Button>
        </div>
      </> : <div className="mt-2 flex items-center gap-2"><Button size="sm" onClick={done}>Done</Button><span className="text-xs text-fg-tertiary">Kept as you write</span></div>}
    </div>
  );
}
