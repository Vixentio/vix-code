// Voice input in a message box: the microphone button, the words being heard under the text, and one line saying that
// it's listening (or why it stopped). The recording itself is voiceStore.ts's, one for all windows. Settled words go
// in through the field's own editing, so they land at its cursor, undo takes them out and typing goes on as always.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { useWindow, type AppWindow } from "@vixentio/ui/window";
import { ChevronDown, Mic, Square } from "lucide-react";
import { Button, Select } from "@vixentio/ui";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { listenedFor, NEEDS_NEWER_SYSTEM, placeWords } from "../model/voice.ts";
import { voiceStore } from "../voiceStore.ts";
import { matchesShortcut, shortcutText } from "./shortcuts.ts";

/** Types into a field as a person would: at its cursor, after what's selected, and undone by ⌘Z. False when the field
 *  can't take it (it went, or was switched off). */
function typeInto(win: AppWindow, field: HTMLTextAreaElement, at: number, words: string): boolean {
  if (!field.isConnected || field.disabled) return false;
  const { document } = win;
  const before = document.activeElement;
  if (before !== field) field.focus({ preventScroll: true });
  field.setSelectionRange(at, at);
  const typed = document.execCommand("insertText", false, words);
  if (before !== field && before instanceof win.HTMLElement) before.focus({ preventScroll: true });
  return typed;
}

export interface VoiceInput {
  /** The words heard but not in the message yet. */
  heard: string;
  /** For a key pressed in the field; true when it was the shortcut. */
  key(event: React.KeyboardEvent): boolean;
  /** Before the message goes: listening is over, and this is the message with every word heard. */
  finish(): string;
  /** The field's own composing (Japanese, accents): spoken words wait until it's done. */
  composing(on: boolean): void;
  shown: boolean;
  owner: string;
  off: boolean;
  toggle(): void;
  choose(language: string): void;
}

export function useVoiceInput({ field, text, edit, limit, disabled }: {
  field: RefObject<HTMLTextAreaElement | null>; text: string; edit: (text: string) => void; limit: number; disabled: boolean;
}): VoiceInput {
  const win = useWindow();
  const owner = useId();
  const state = useSyncExternalStore(voiceStore.subscribe, voiceStore.get);
  const active = state.active?.owner === owner ? state.active : null;
  // The box as it is when words arrive, not as it was at the press.
  const box = useRef({ text, edit, limit });
  useLayoutEffect(() => { box.current = { text, edit, limit }; });
  const composing = useRef(false);
  const waiting = useRef("");

  const [api] = useState(() => {
    /** The message with `words` in it, put there. */
    const put = (words: string) => {
      const input = field.current;
      const now = input?.isConnected ? input.value : box.current.text;
      const placed = placeWords(now, input?.isConnected ? input.selectionEnd : now.length, words, box.current.limit);
      if (placed.insert && !(input && typeInto(win, input, placed.caret - placed.insert.length, placed.insert))) box.current.edit(placed.value);
      return placed;
    };
    return {
      put,
      place: (words: string) => {
        if (composing.current) { waiting.current += ` ${words}`; return true; }
        return !put(words).cut;
      },
    };
  });

  useEffect(() => { void voiceStore.begin(); }, []);
  // Leaving the box (another page, lane or window) ends it; what was heard stays in the draft.
  useEffect(() => () => {
    voiceStore.leave(owner, true);
    if (waiting.current) api.put(waiting.current);
    waiting.current = "";
  }, [owner, api]);
  useEffect(() => { if (disabled) voiceStore.leave(owner, true); }, [disabled, owner]);

  // While it listens, Esc and the shortcut stop it from anywhere in this window, before anything else hears them.
  const listening = !!active;
  useEffect(() => {
    if (!listening) return;
    const stop = (event: KeyboardEvent) => {
      if (event.isComposing || !(event.key === "Escape" || matchesShortcut(event, "voice"))) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) voiceStore.stop(owner);
    };
    win.addEventListener("keydown", stop, true);
    return () => win.removeEventListener("keydown", stop, true);
  }, [listening, owner, win]);

  const toggle = () => { void voiceStore.toggle(owner, api.place); };
  return {
    heard: active?.heard ?? "",
    key: (event) => {
      if (!matchesShortcut(event, "voice") || disabled || (state.support !== "ready" && state.support !== "system")) return false;
      event.preventDefault();
      if (!event.repeat) toggle();
      return true;
    },
    finish: () => {
      const heard = `${waiting.current} ${voiceStore.leave(owner)}`.trim();
      waiting.current = "";
      return heard ? api.put(heard).value : text;
    },
    composing: (on) => {
      composing.current = on;
      if (on || !waiting.current) return;
      const words = waiting.current;
      waiting.current = "";
      // After the field's own last change.
      win.setTimeout(() => { api.put(words); }, 0);
    },
    shown: state.support === "ready" || state.support === "system",
    owner,
    off: state.support === "system",
    toggle,
    choose: (language) => { field.current?.focus(); void voiceStore.choose(language, owner, api.place); },
  };
}

/** The microphone, which is the stop button while it listens. */
export function VoiceButton({ voice, disabled }: { voice: VoiceInput; disabled: boolean }) {
  const active = useSyncExternalStore(voiceStore.subscribe, () => voiceStore.get().active?.owner === voice.owner);
  if (!voice.shown) return null;
  const words = active ? "Stop listening" : "Speak instead of typing";
  return (
    <Tooltip content={voice.off ? NEEDS_NEWER_SYSTEM.text : undefined} shortcut={voice.off ? undefined : shortcutText("voice")} side="top"><button type="button" aria-label={words} aria-disabled={voice.off || undefined} disabled={disabled}
     
      // The cursor stays in the message, where the words go.
      onMouseDown={(event) => event.preventDefault()} onClick={voice.toggle}
      className={`grid size-8 shrink-0 place-items-center rounded-full transition-colors duration-150 ${active ? "bg-accent-fill text-on-accent hover:bg-accent-fill-hover"
        : `disabled:text-fg-tertiary ${voice.off ? "text-fg-tertiary" : "text-fg-secondary enabled:hover:bg-hover enabled:hover:text-fg"}`}`}>
      {active ? <Square size={11} fill="currentColor" aria-hidden /> : <Mic size={16} aria-hidden />}
    </button></Tooltip>
  );
}

const PHASES = { starting: "Starting…", asking: "Waiting for you to allow the microphone…", listening: "Listening", settling: "Finishing the last words…" } as const;

/** Under the text: the words being heard, and the one line about listening. */
export function VoiceLine({ voice }: { voice: VoiceInput }) {
  const state = useSyncExternalStore(voiceStore.subscribe, voiceStore.get);
  const active = state.active?.owner === voice.owner ? state.active : null;
  const problem = state.problem?.owner === voice.owner ? state.problem : null;
  const since = active?.phase === "listening" ? active.since : null;
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  const language = state.languages.length > 1 && state.language && (
    <Select label="Language you speak" value={state.language.id} onChange={voice.choose} title="The language you speak" width="w-56"
      triggerClassName="flex h-6 max-w-56 items-center gap-1 rounded-control px-1.5 text-xs text-fg-secondary hover:bg-hover hover:text-fg"
      trigger={<><span className="truncate">{state.language.name}</span><ChevronDown size={12} aria-hidden className="shrink-0" /></>}
      options={state.languages.map((each) => ({ value: each.id, label: each.name }))} />
  );
  return (
    <>
      {/* Spoken once at the start and the stop. The words being heard aren't read out: the microphone would hear them. */}
      <span className="sr-only" role="status">{state.said?.owner === voice.owner ? state.said.words : ""}</span>
      {active?.heard && (
        <div className="flex max-h-[88px] flex-col-reverse overflow-y-auto px-4 pb-1">
          <p className="selectable text-[14px] leading-[22px] break-words text-fg-tertiary">{active.heard}</p>
        </div>
      )}
      {active && (
        <div className="flex min-h-7 min-w-0 items-center gap-2 px-4 pb-1 text-xs text-fg-secondary">
          <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${active.phase === "listening" ? "bg-accent" : "bg-fg-tertiary"}`} />
          <span className="min-w-0 truncate">{PHASES[active.phase]}</span>
          {since !== null && <span className="shrink-0 font-mono text-[11px] text-fg-tertiary tabular-nums">{listenedFor(Math.max(now, since) - since)}</span>}
          <span className="ml-auto flex min-w-0 shrink-0 items-center gap-2">
            {language}
            <span className="text-fg-tertiary @max-[26rem]:hidden">Esc stops</span>
          </span>
        </div>
      )}
      {!active && problem && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-4 pb-1.5 text-xs">
          <p role="alert" className="min-w-0 flex-1 basis-64 text-fg-secondary">{problem.text}</p>
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {language}
            {problem.settings && <Button size="sm" onClick={() => voiceStore.openSettings(problem.settings!)}>Open System Settings</Button>}
            <Button size="sm" variant="plain" onClick={() => voiceStore.dismiss(voice.owner)}>Dismiss</Button>
          </span>
        </div>
      )}
    </>
  );
}

