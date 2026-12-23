// The switch and the index behind searching Claude Code and Codex sessions from outside Vix Code (session_search.rs):
// its card on Search sessions, and its group in Settings › General. The core keeps the state and asks, in a dialog of
// its own, before anything is read; the page only shows it. Read when shown, when the window comes back to the front,
// and every second while the core reads.

import { Button, StatusDot } from "@vixentio/ui";
import { X } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { isFailure, sessions } from "../ipc.ts";
import { diskSize } from "../model/disk.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { indexCounts, indexState, indexWords, type IndexState } from "../model/sessionSearch.ts";
import { THIS_HOST } from "../model/words.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { Setting, SettingsGroup, SettingSwitch } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

export interface SessionIndex {
  state: IndexState | null;
  busy: boolean;
  problem: string | null;
  set: (change: { outside?: boolean; agents?: boolean }) => Promise<void>;
  /** Looks for new sessions now (the core reads only what changed). */
  read: () => void;
}

export function useSessionIndex(): SessionIndex {
  const [state, setState] = useState<IndexState | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ask = useCallback((refresh: boolean) => sessions.state(refresh).then((value) => setState(indexState(value)), () => {}), []);
  const reading = !!state?.reading || (!!state?.outside && state.readAt === null && !state.failed);
  useEffect(() => {
    const read = () => void ask(true);
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [ask]);
  useEffect(() => {
    if (!reading) return;
    const timer = window.setInterval(() => void ask(false), 1_000);
    return () => window.clearInterval(timer);
  }, [reading, ask]);
  const set = async (change: { outside?: boolean; agents?: boolean }) => {
    setBusy(true);
    setProblem(null);
    try {
      setState(indexState(await sessions.set(change)));
    } catch (error) {
      // The person said no in the dialog: nothing changed, and nothing needs saying.
      if (!isFailure(error) || error.reason !== "declined") setProblem(isFailure(error) ? error.message : "Something went wrong.");
      void ask(false);
    } finally {
      setBusy(false);
    }
  };
  return { state, busy, problem, set, read: () => void ask(true) };
}

const DISMISSED = "vix.sessionSearch.card";

/** The offer on Search sessions, until it's taken or put away; Settings keeps it. */
export function SessionSearchCard({ index }: { index: SessionIndex }) {
  const [away, setAway] = useState(() => { try { return localStorage.getItem(DISMISSED) === "away"; } catch { return false; } });
  if (!index.state || index.state.outside || away) return null;
  const putAway = () => {
    try { localStorage.setItem(DISMISSED, "away"); } catch { /* It comes back next time. */ }
    setAway(true);
  };
  return (
    <section aria-label="Claude Code and Codex sessions" className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-hairline bg-surface-raised px-3.5 py-3">
      <span aria-hidden className="flex shrink-0 items-center gap-1.5"><ProductMark kind="claudeCode" size={16} /><ProductMark kind="codex" size={16} /></span>
      <div className="min-w-0 flex-1 basis-60">
        <h2 className="font-medium text-fg">Search your Claude Code and Codex sessions too</h2>
        <p className="mt-0.5 text-xs text-fg-secondary">The ones from a terminal or another app. They stay on {THIS_HOST.inSentence}.</p>
        {index.problem && <p role="alert" className="mt-1 text-xs text-danger">{index.problem}</p>}
      </div>
      <span className="flex shrink-0 items-center gap-1">
        <Button size="sm" disabled={index.busy} onClick={() => void index.set({ outside: true })}>{index.busy ? "Turning on…" : "Turn on"}</Button>
        <Button size="sm" variant="plain" aria-label="Not now" title="Not now. It stays in Settings, General." onClick={putAway}><X size={13} aria-hidden /></Button>
      </span>
    </section>
  );
}

/** The names of the group's rows, for the settings search. */
export const SESSION_TERMS = ["Search Claude Code and Codex sessions", "Agents can search them", "Index", "Delete the index", "Transcripts", "History"] as const;

/** Settings › General › Session search. */
export function SessionSearchSettings() {
  const [app] = useStore();
  const index = useSessionIndex();
  const { state, busy } = index;
  // A core without the command (an older one) has no group.
  if (!state) return null;
  const words = indexWords(state);
  const line = (detail: ReactNode) => <>{detail}{index.problem && <span role="alert" className="mt-1 block text-danger">{index.problem}</span>}</>;
  return (
    <SettingsGroup title="Session search" terms={SESSION_TERMS}>
      <Setting label="Search Claude Code and Codex sessions" detail={line(`From a terminal or another app. Stays on ${THIS_HOST.inSentence}.`)}>
        <span className="flex items-center gap-3">
          {words && <StatusDot tone={words.tone} word={words.word} className="text-xs text-fg-secondary tabular-nums" />}
          <SettingSwitch label="Search Claude Code and Codex sessions" on={state.outside} disabled={busy} onChange={(outside) => void index.set({ outside })} />
        </span>
      </Setting>
      {/* An engine without sessionSearchV1 gives agents no such tool: nothing to allow. */}
      {state.outside && laneFeature(app.engine, "sessionSearch") && (
        <Setting label="Agents can search them" detail="Only for their own project. What they find goes to their AI provider.">
          <SettingSwitch label="Agents can search them" on={state.agents} disabled={busy} onChange={(agents) => void index.set({ agents })} />
        </Setting>
      )}
      {state.outside && (
        <Setting label="Index" detail={<span className="tabular-nums">{indexCounts(state, diskSize(state.bytes)).join(" · ")}</span>}>
          <Button size="sm" disabled={busy} title="Deletes it and turns the search off. Your Claude Code and Codex files stay." onClick={() => void index.set({ outside: false })}>Delete the index</Button>
        </Setting>
      )}
    </SettingsGroup>
  );
}
