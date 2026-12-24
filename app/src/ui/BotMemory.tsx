import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Button, FIELD, ICON_TRIGGER_SM, SwitchTrack } from "@vixentio/ui";
import { X } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { emptyMemory, MEMORY, memoryLineSource, memorySwitchWords } from "../model/botMemory.ts";
import { formOf, type LocalBot } from "../model/localBots.ts";
import { useStore } from "./useStore.ts";

/** A switch with its sentence beside it: one name whatever its state (aria-checked says that), the sentence describes it. */
export function SwitchLine({ name, on, words, disabled = false, className = "", onToggle }: {
  name: string; on: boolean; words: string; disabled?: boolean; className?: string; onToggle: (on: boolean) => void;
}) {
  const hint = useId();
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={name} aria-describedby={hint} disabled={disabled} onClick={() => onToggle(!on)}
      className={`flex items-start gap-3 text-left disabled:opacity-50 ${className}`}>
      <SwitchTrack on={on} /><span id={hint} className="min-w-0 text-[13px] leading-5">{words}</span>
    </button>
  );
}

/**
 * What a bot remembers: every line, as plain text (it may repeat what a source said), with who wrote it and its run.
 * The person can write a line, remove one or all, and switch memory off.
 */
export function MemoryTab({ bot }: { bot: LocalBot }) {
  const [state, store] = useStore();
  const memory = state.localBots.memory[bot.id] ?? emptyMemory;
  const [text, setText] = useState("");
  const [clearing, setClearing] = useState(false);
  const field = useId();
  useEffect(() => void store.localBots.memory(bot.id), [bot.id, store]);
  const now = Date.now();
  const count = memory.lines.length;
  const read = bot.id in state.localBots.memory && !(memory.loading && !count);
  return (
    <section aria-label="Memory" className="px-1">
      <h2 className="mb-2 text-xs font-medium text-fg-secondary">Memory</h2>
      <SwitchLine name="Keep a memory" on={!!bot.memory} words={memorySwitchWords(bot)} disabled={!!state.localBots.pending[bot.id]}
        onToggle={(on) => void store.localBots.save({ ...formOf(bot), memory: on })} />
      <p className="mt-3 text-xs leading-4 text-fg-tertiary">
        Short notes it writes for itself from what it read. They are information, not instructions: they never change what it reads or may do. They stay on this
        computer, and no other agent sees them.
      </p>
      <div className="mt-5 flex min-h-7 items-center gap-2 border-t border-hairline pt-3">
        <h3 className="text-xs font-medium text-fg-secondary">Notes</h3>
        {read && !(memory.error && !count) && <span className="text-xs text-fg-tertiary tabular-nums">{count} of {MEMORY.lines}</span>}
        {(count > 0 || memory.error) && !clearing && (
          <Button size="sm" variant="plain" className="-mr-1 ml-auto" disabled={memory.busy} onClick={() => setClearing(true)}>Remove all…</Button>
        )}
      </div>
      {clearing && (
        <div role="group" aria-label="Remove all notes" className="mt-2 flex flex-col gap-2 rounded-row bg-surface-raised px-3 py-2.5 text-[13px]">
          <p>Remove all of its notes, yours too? This can’t be undone.</p>
          <span className="flex gap-2">
            <Button size="sm" variant="danger" disabled={memory.busy} onClick={() => { setClearing(false); void store.localBots.forgetAll(bot.id); }}>Remove all</Button>
            <Button size="sm" onClick={() => setClearing(false)}>Cancel</Button>
          </span>
        </div>
      )}
      {memory.error && <p role="alert" className="mt-2 text-xs text-danger">{memory.error}</p>}
      {!read ? <p role="status" className="mt-3 text-xs text-fg-tertiary">Reading its notes…</p>
        : count > 0 ? (
          <ul aria-label="Its notes" className="mt-1">
            {memory.lines.map((line) => (
              <li key={line.id} className="flex items-start gap-2 border-b border-hairline py-2.5 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] leading-5 break-words text-fg">{line.text}</p>
                  <p className="mt-0.5 text-xs text-fg-tertiary">{memoryLineSource(line, now)}</p>
                </div>
                <Tooltip content="Remove"><button type="button" className={`${ICON_TRIGGER_SM} shrink-0`} aria-label={`Remove the note: ${line.text}`} disabled={memory.busy}
                  onClick={() => void store.localBots.forget(bot.id, line.id)}><X size={13} aria-hidden /></button></Tooltip>
              </li>
            ))}
          </ul>
        ) : !memory.error && <p className="mt-3 text-xs text-fg-tertiary">No notes yet. {bot.memory ? "It may add some at the end of a run, or write one yourself." : "Write one yourself, or turn memory on."}</p>}
      <form aria-label="Add a note" className="mt-4 flex flex-col gap-1.5" onSubmit={(e) => {
        e.preventDefault();
        void store.localBots.remember(bot.id, text).then((kept) => { if (kept) setText(""); });
      }}>
        <label htmlFor={field} className="text-xs font-medium text-fg-secondary">Your own note</label>
        <span className="flex items-center gap-2">
          <input id={field} className={`${FIELD} min-w-0 flex-1`} value={text} maxLength={MEMORY.characters} placeholder="Mira is away until Monday"
            onChange={(e) => setText(e.target.value)} />
          <Button type="submit" size="sm" disabled={!text.trim() || memory.busy || count >= MEMORY.lines}>Add</Button>
        </span>
      </form>
    </section>
  );
}
