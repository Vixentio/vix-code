import { UserRound } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { lineAuthors } from "../ipc.ts";
import { agentName, type AgentKind } from "../model/agents.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { lineAuthorsKey, lineMarks, type LineMark, type LineRun } from "../model/lineAuthors.ts";
import type { Thread } from "../model/thread.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { clockTime } from "./selectors.ts";
import { useStore } from "./useStore.ts";

export interface LineAuthors { kind: string; marks: ReadonlyMap<number, LineMark> }

const read = (key: string) => { try { return window.localStorage.getItem(key) === "on"; } catch { return false; } };

/** Who wrote the lines shown, once the person shows it (off until then, and remembered). `of` says which version of the
 *  file is on screen. `offered` is false where it can't be told at all: a cloud lane, or an older engine. */
export function useLineAuthors(thread: Thread | undefined, path: string | null | undefined, of: { turn?: number; recorded?: boolean }, shown: ReadonlyMap<number, string> | null, stamp: unknown) {
  const [state] = useStore();
  const person = state.account?.signedIn && !state.localOnly ? state.account.userId ?? "local" : "local";
  const preference = lineAuthorsKey(person);
  const [on, setOn] = useState(() => read(preference));
  useEffect(() => setOn(read(preference)), [preference]);
  const offered = !!thread && !!path && !thread.cloud && laneFeature(state.engine, "lineAuthors");
  const asked = offered && on && !!shown?.size;
  const [answer, setAnswer] = useState<{ shown: ReadonlyMap<number, string>; runs: LineRun[] } | null>(null);
  const id = thread?.id;
  useEffect(() => {
    if (!asked || !id || !path || !shown) return setAnswer(null);
    let current = true;
    lineAuthors(id, path, { turn: of.turn, recorded: of.recorded })
      .then(({ runs }) => { if (current) setAnswer({ shown, runs }); }, () => { if (current) setAnswer(null); });
    return () => { current = false; };
  }, [asked, id, path, of.turn, of.recorded, shown, stamp]);
  const kind: AgentKind = thread?.agent ?? "claudeCode";
  const authors = useMemo<LineAuthors | undefined>(() => {
    if (!asked) return undefined;
    const now = Date.now();
    return { kind, marks: answer && answer.shown === shown ? lineMarks(answer.runs, answer.shown, agentName(kind), (at) => clockTime(at, now)) : new Map() };
  }, [asked, answer, shown, kind]);
  const toggle = () => {
    setOn(!on);
    try { window.localStorage.setItem(preference, on ? "off" : "on"); } catch { /* The choice still applies here. */ }
  };
  return { offered, on, toggle, authors };
}

/** Beside a line: its agent's mark or the person's where their writing begins, a thin line while it goes on. The words
 *  are the tooltip, and read where the writing begins. */
export function AuthorMark({ authors, line }: { authors: LineAuthors; line: number | null }) {
  const mark = line === null ? undefined : authors.marks.get(line);
  return (
    <span title={mark?.words} data-author={mark?.by} className="grid w-5 shrink-0 select-none place-items-center self-stretch text-fg-tertiary">
      {!mark ? null : !mark.first ? <span className="h-full w-px bg-hairline" />
        : mark.by === "agent" ? <ProductMark kind={authors.kind} size={11} tone="quiet" /> : <UserRound size={11} aria-hidden />}
      {mark?.first && <span className="sr-only">{mark.words}</span>}
    </span>
  );
}
