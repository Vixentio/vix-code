// Voice input's one state for every window: extra windows are drawn from the main window's page, so there is one of
// these, one recording, and at most one message box it writes into. The microphone is the core's (src-tauri/src/voice.rs);
// words are held here only until they're in that box.

import { voice as voiceIpc } from "./ipc.ts";
import {
  endProblem, languageProblem, MESSAGE_FULL, NEEDS_NEWER_SYSTEM, parseSaid, pickLanguage, type VoiceLanguage, type VoiceProblem, type VoiceSaid,
  type VoiceSettings, type VoiceSupport,
} from "./model/voice.ts";

export interface VoicePorts {
  support(): Promise<VoiceSupport>;
  languages(): Promise<VoiceLanguage[]>;
  start(language: string): Promise<number>;
  /** `settle`: the last words may still come; otherwise it's over now. */
  stop(session: number, settle: boolean): Promise<void>;
  /** Tells the core this page still shows it; false when it's over. */
  here(session: number): Promise<boolean>;
  openSettings(place: VoiceSettings): Promise<void>;
  onSaid(handler: (message: unknown) => void): Promise<unknown>;
  every(ms: number, run: () => void): () => void;
  now(): number;
  chosen: { get(): string | null; set(id: string): void };
}

/** Puts words into the box at its cursor; false when they didn't all fit. */
export type Place = (words: string) => boolean;

export interface VoiceState {
  support: VoiceSupport | null;
  languages: readonly VoiceLanguage[];
  language: VoiceLanguage | null;
  /** The box being spoken into. */
  active: { owner: string; phase: "starting" | "asking" | "listening" | "settling"; heard: string; since: number | null } | null;
  problem: (VoiceProblem & { owner: string }) | null;
  /** The last thing for screen readers, and which box says it. */
  said: { owner: string; words: string } | null;
}

/** The core gives a silent page ten seconds. */
const HERE_MS = 2000;
export const VOICE_WORDS = { listening: "Listening", stopped: "Stopped listening" } as const;

export function createVoiceStore(ports: VoicePorts) {
  let state: VoiceState = { support: null, languages: [], language: null, active: null, problem: null, said: null };
  const listeners = new Set<() => void>();
  const set = (change: Partial<VoiceState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  /** One press, from start to end. `session`: the core's number for it, once it answered. */
  interface Turn { owner: string; place: Place; session: number | null; left: boolean; early: VoiceSaid[]; quiet: (() => void) | null }
  let turn: Turn | null = null;
  let begun: Promise<void> | null = null;

  const begin = () => begun ??= (async () => {
    try {
      const support = await ports.support();
      if (support === "ready") await ports.onSaid((message) => { const said = parseSaid(message); if (said) hear(said); });
      set({ support });
    } catch {
      set({ support: "none" });
    }
  })();

  function hear(said: VoiceSaid) {
    if (!turn) return;
    // It can speak before the start's own answer is here.
    if (turn.session === null) { turn.early.push(said); return; }
    if (said.session !== turn.session || !state.active) return;
    const { owner, place } = turn;
    switch (said.event) {
      case "asking":
        if (state.active.phase === "starting") set({ active: { ...state.active, phase: "asking" } });
        break;
      case "listening":
        if (state.active.phase === "settling") break;
        set({ active: { ...state.active, phase: "listening", since: ports.now() }, said: { owner, words: VOICE_WORDS.listening } });
        break;
      case "heard":
        set({ active: { ...state.active, heard: said.text } });
        break;
      case "words":
        set({ active: { ...state.active, heard: "" } });
        if (!place(said.text)) over(MESSAGE_FULL, true);
        break;
      case "ended": {
        const heard = state.active.heard;
        const fits = !heard || place(heard);
        over(fits ? endProblem(said.why, state.language) : MESSAGE_FULL, false);
      }
    }
  }

  /** This turn is finished here; `tell`: the core still has it. */
  function over(problem: VoiceProblem | null, tell: boolean) {
    const done = turn;
    if (!done) return;
    turn = null;
    done.quiet?.();
    if (tell) {
      if (done.session !== null) void ports.stop(done.session, false).catch(() => undefined);
      else done.left = true;
    }
    const spoke = state.active?.since != null;
    set({
      active: null,
      problem: problem && { ...problem, owner: done.owner },
      said: spoke ? { owner: done.owner, words: VOICE_WORDS.stopped } : null,
    });
  }

  async function start(owner: string, place: Place) {
    if (state.support === "system") { set({ problem: { ...NEEDS_NEWER_SYSTEM, owner } }); return; }
    if (state.support !== "ready") return;
    // One at a time: another box keeps what it heard, and is done.
    finish();
    const mine: Turn = { owner, place, session: null, left: false, early: [], quiet: null };
    turn = mine;
    set({ active: { owner, phase: "starting", heard: "", since: null }, problem: null, said: null });
    try {
      // Read at each press: a language added in System Settings counts without a restart.
      const languages = await ports.languages();
      if (turn !== mine) return;
      const language = pickLanguage(languages, ports.chosen.get());
      set({ languages, language });
      const problem = languageProblem(language);
      if (problem) { over(problem, false); return; }
      const session = await ports.start(language!.id);
      // Stopped, sent or left before the core answered: it's closed again at once.
      if (mine.left || turn !== mine) { void ports.stop(session, false).catch(() => undefined); return; }
      mine.session = session;
      mine.quiet = ports.every(HERE_MS, () => {
        void ports.here(session).then((still) => { if (!still && turn === mine) hear({ session, event: "ended", why: "stopped" }); }, () => undefined);
      });
      for (const said of mine.early.splice(0)) hear(said);
    } catch {
      if (turn === mine) over(endProblem("failed", null), false);
    }
  }

  /** The person stopped: the microphone closes and the last words settle into the box. */
  function stop(owner: string) {
    if (!turn || turn.owner !== owner || !state.active) return;
    if (turn.session === null || state.active.phase !== "listening") { over(null, true); return; }
    set({ active: { ...state.active, phase: "settling" }, said: { owner, words: VOICE_WORDS.stopped } });
    void ports.stop(turn.session, true).catch(() => over(null, true));
  }

  /** The message went, or its box is going: over now. Answers the words heard but not yet in the box, which are put
   *  there when `place`. */
  function leave(owner: string, place = false): string {
    if (!turn || turn.owner !== owner || !state.active) return "";
    const { heard } = state.active;
    if (place && heard) turn.place(heard);
    over(null, true);
    return heard;
  }

  /** Whatever is listening is over now, with every word heard in its box: for a button beside a box that sends it. */
  function finish() {
    if (turn) leave(turn.owner, true);
  }

  return {
    get: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    begin,
    start,
    stop,
    leave,
    finish,
    toggle: (owner: string, place: Place) => {
      if (state.active?.owner === owner) stop(owner);
      else return start(owner, place);
    },
    /** Another of the person's languages, from the next word on. */
    choose: (id: string, owner: string, place: Place) => {
      ports.chosen.set(id);
      set({ language: state.languages.find((language) => language.id === id) ?? state.language });
      return start(owner, place);
    },
    dismiss: (owner: string) => { if (state.problem?.owner === owner) set({ problem: null }); },
    openSettings: (place: VoiceSettings) => void ports.openSettings(place).catch(() => undefined),
  };
}

export type VoiceStore = ReturnType<typeof createVoiceStore>;

/** The chosen language is this computer's, kept by the page as its other small choices are. */
const CHOSEN_KEY = "vix-code:voice-language";

export const voiceStore = createVoiceStore({
  ...voiceIpc,
  every: (ms, run) => { const timer = setInterval(run, ms); return () => clearInterval(timer); },
  now: () => Date.now(),
  chosen: {
    get: () => { try { return localStorage.getItem(CHOSEN_KEY); } catch { return null; } },
    set: (id) => { try { localStorage.setItem(CHOSEN_KEY, id); } catch { /* chosen for this launch only */ } },
  },
});
