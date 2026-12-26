import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { rawNote, rawSource, type AgentOutputLine } from "../model/agentOutput.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import type { Thread } from "../model/thread.ts";
import { laneView } from "../terminal/laneView.ts";
import { rawLines, type RawStatus, type RawTone } from "../terminal/raw.ts";
import { agentOutput } from "./agentOutputRead.ts";
import { laneFacts } from "./selectors.ts";
import { useStore } from "./useStore.ts";

const TONES: Record<RawTone, string> = {
  you: "text-fg",
  agent: "text-fg",
  command: "text-fg",
  denied: "text-danger",
  failed: "text-danger",
  quiet: "text-fg-secondary",
};

const MARK_TONES: Partial<Record<RawTone, string>> = { you: "text-fg-secondary", command: "text-fg-secondary" };
const STATUS_TONES: Record<RawStatus, string> = {
  Done: "text-fg-tertiary", Running: "text-fg-secondary", "No result": "text-fg-tertiary", Denied: "text-danger", Failed: "text-danger",
};

/**
 * The lane's stream as a read-only terminal transcript, newest at the bottom. Keeps its place across ⌘\. What the
 * lane's agent printed (its stream-json and standard error, engine `rawOutputV1`) where the engine and the agent give
 * it, read live while the view shows; otherwise rebuilt from the conversation.
 */
export function RawView({ thread }: { thread: Thread }) {
  const [state] = useStore();
  const word = state.engine.features?.rawOutput;
  const engineHasIt = laneFeature(state.engine, "rawOutput");
  const watched = engineHasIt && !thread.cloud;
  useEffect(() => (watched ? agentOutput.watch(thread.id, word) : undefined), [thread.id, watched, word]);
  const output = useSyncExternalStore(agentOutput.subscribe, () => agentOutput.get(thread.id));
  const source = rawSource(output, engineHasIt, !!thread.cloud);
  const note = rawNote(output, source);

  const area = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = area.current;
    if (!node) return;
    const saved = laneView.rawScroll(thread.id);
    node.scrollTop = saved ?? node.scrollHeight;
  });
  return (
    <div ref={area} tabIndex={0} role="log" aria-label="Raw view" aria-live="off"
      className="selectable min-h-0 flex-1 overflow-auto px-6 pt-1 pb-4 font-mono text-[length:var(--vx-code-size,12px)] leading-[1.6] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
      onScroll={({ currentTarget: node }) => {
        const atEnd = node.scrollHeight - node.clientHeight - node.scrollTop < 24;
        laneView.setRawScroll(thread.id, atEnd ? null : node.scrollTop);
      }}>
      {/* Stays in view while the transcript follows its end. */}
      {note && <p className="sticky top-0 z-10 -mx-6 bg-surface-content px-6 py-2 font-sans text-xs text-fg-secondary">{note}</p>}
      {source === "reading" ? <p className="py-2 text-fg-secondary">Reading the agent’s output…</p>
        : source === "agent" && output ? <AgentLines lines={output.lines} /> : <Rebuilt thread={thread} />}
    </div>
  );
}

/** What the agent printed, line by line: standard output as it came, standard error marked in the gutter. */
function AgentLines({ lines }: { lines: readonly AgentOutputLine[] }) {
  return lines.map((line) => (
    <div key={line.seq} className="mt-1.5 grid grid-cols-[1.25rem_1fr] gap-x-3 first:mt-0">
      <span aria-hidden className="text-fg-tertiary">{line.stream === "stderr" ? "!" : ""}</span>
      <span className={`whitespace-pre-wrap wrap-anywhere ${line.stream === "stderr" ? "text-fg-secondary" : "text-fg"}`}>
        {line.stream === "stderr" && <span className="sr-only">Standard error: </span>}
        {line.text}
      </span>
    </div>
  ));
}

/** The lane's conversation as a terminal reads (terminal/raw.ts): no output invented. */
function Rebuilt({ thread }: { thread: Thread }) {
  const lines = rawLines(thread.items, laneFacts(thread).active);
  if (lines.length === 0) return <p className="py-2 text-fg-secondary">Nothing from this agent yet.</p>;
  return lines.map((line) => (
    <div key={line.id} className={`grid grid-cols-[1.25rem_1fr_auto] gap-x-3 ${line.tone === "command" ? "mt-1.5" : ""} ${line.tone === "you" || line.tone === "agent" ? "mt-3" : ""}`}>
      <span aria-hidden className={MARK_TONES[line.tone] ?? TONES[line.tone]}>{line.mark}</span>
      <span className={`whitespace-pre-wrap wrap-anywhere ${TONES[line.tone]}`}>{line.text}</span>
      {line.status && <span className={STATUS_TONES[line.status]}>{line.status}</span>}
    </div>
  ));
}
