import { Button, StatusDot } from "@vixentio/ui";
import { Activity } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { runningCount, runningLanes, type RunningItem, type RunningLane } from "../model/running.ts";
import { THIS_HOST } from "../model/words.ts";
import { copies } from "../model/disk.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { rightPanel } from "./rightPanel.ts";
import { requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";

// The status bar's "Running": what runs on this computer for each lane, with its ports, Open and Stop. Read again every
// few seconds while the list is open and now and then while it's closed, never while the window is hidden.

const OPEN_EVERY = 4_000;
const CLOSED_EVERY = 30_000;

export function RunningStatus() {
  const [state, store] = useStore();
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLSpanElement>(null);
  const lanes = useMemo(() => runningLanes(state.requests, state.environments.lanes, state.running.listed), [state.requests, state.environments.lanes, state.running.listed]);
  const any = useMemo(() => copies(state.requests).length > 0, [state.requests]);
  useEffect(() => {
    if (!any) return;
    const read = () => { if (!document.hidden) void store.running.load(); };
    read();
    const timer = window.setInterval(read, open ? OPEN_EVERY : CLOSED_EVERY);
    return () => window.clearInterval(timer);
  }, [any, open, store]);
  useEffect(() => {
    if (!open) return;
    const press = (event: PointerEvent) => { if (!holder.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", press, true);
    return () => document.removeEventListener("pointerdown", press, true);
  }, [open]);
  const count = runningCount(lanes);
  if (!count && !open) return null;
  const words = count ? `${count} running on ${THIS_HOST.inSentence}` : `Nothing runs on ${THIS_HOST.inSentence} for your agents`;
  return (
    <span ref={holder} className="relative flex shrink-0">
      <button type="button" aria-haspopup="dialog" aria-expanded={open} title={`${words}: dev servers and commands`} onClick={() => setOpen(!open)}
        className="flex h-6 items-center gap-1.5 rounded-control px-1.5 hover:bg-hover">
        <Activity size={13} aria-hidden className={count ? undefined : "text-fg-tertiary"} />{count} {count === 1 ? "process" : "processes"}
      </button>
      {open && <RunningList lanes={lanes} onClose={() => setOpen(false)} />}
    </span>
  );
}

function RunningList({ lanes, onClose }: { lanes: RunningLane[]; onClose: () => void }) {
  const [state, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  return (
    <div ref={box} role="dialog" aria-label={`Running on ${THIS_HOST.inSentence}`} tabIndex={-1}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } else trap(event); }}
      className="absolute right-0 bottom-full z-30 mb-1.5 max-h-[60vh] w-[420px] overflow-auto rounded-card border border-edge bg-surface-raised text-[13px] text-fg shadow-raised">
      <h2 className="px-3 pt-3 pb-1 font-medium">Running on {THIS_HOST.inSentence}</h2>
      {lanes.length === 0 && <p className="px-3 pb-3 text-fg-secondary">No dev servers or commands run in your agents’ copies.</p>}
      {lanes.map(({ request, lane, items }) => (
        <section key={lane.threadId} aria-label={requestTitle(request)} className="border-t border-hairline px-3 py-2 first-of-type:border-t-0">
          <button type="button" onClick={() => { rightPanel.goTo(store, request.id, lane.threadId); onClose(); }} title="Go to this agent"
            className="-mx-1 flex max-w-full items-baseline gap-1.5 rounded-control px-1 text-xs text-fg-secondary hover:text-fg">
            <span className="truncate">{requestTitle(request)}</span>
            {request.lanes.length > 1 && <span className="shrink-0 text-fg-tertiary">{lane.name}</span>}
            <span className="shrink-0 text-fg-tertiary">{request.projectName}</span>
          </button>
          <ul className="mt-1 space-y-1">
            {items.map((item) => <Item key={item.key} thread={lane.threadId} item={item} />)}
          </ul>
        </section>
      ))}
      {state.running.problem && <p role="alert" className="border-t border-hairline px-3 py-2 text-xs text-danger">{state.running.problem}</p>}
    </div>
  );
}

function Item({ thread, item }: { thread: string; item: RunningItem }) {
  const [state, store] = useStore();
  const env = state.environments.lanes[thread];
  const server = item.kind === "server";
  const busy = server ? !!env?.busy : !!item.tab && state.running.stopping.includes(item.tab);
  const open = (port: number) => void (server ? store.environment.open(thread) : store.running.open(thread, port));
  return (
    <li className="flex min-h-7 items-center gap-2">
      <StatusDot tone={item.tone} word="" />
      <span className="min-w-0 flex-1">
        <span className="block truncate" title={item.name}>{item.name}</span>
        <span className="block truncate text-xs text-fg-tertiary" title={item.detail}>{item.detail}</span>
      </span>
      {item.ports.slice(0, 3).map((port) => (
        <Button key={port} size="sm" variant="plain" disabled={server && (!env?.preview || env.state !== "running")} title={`Open port ${port} in your browser`} aria-label={`Open ${item.name}, port ${port}`}
          onClick={() => open(port)}>Open <code className="font-mono text-[11px]">:{port}</code></Button>
      ))}
      {item.ports.length > 3 && <span className="text-xs text-fg-tertiary" title={item.ports.join(", ")}>+{item.ports.length - 3}</span>}
      {item.stoppable && (
        <Button size="sm" disabled={busy} aria-label={`Stop ${item.name}`}
          onClick={() => void (server ? store.environment.stop(thread) : store.running.stop(item.tab!))}>{busy ? "Stopping…" : "Stop"}</Button>
      )}
    </li>
  );
}
