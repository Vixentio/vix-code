import { Button } from "@vixentio/ui";
import { Files, X } from "lucide-react";
import { useMemo } from "react";

import { filesWords, laneOverlaps, teamLines, unseen, type OverlapLine } from "../model/overlaps.ts";
import type { Lane, Request } from "../model/request.ts";
import { isRunning } from "../model/thread.ts";
import { rightPanel } from "./rightPanel.ts";
import { requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";

/** At most this many lines over a composer; the rest are counted. */
const LINES = 2;

/** Over a lane's composer: another lane, or a teammate's run, changes a file this lane changes (model/overlaps.ts).
 *  It only says so and offers to open the other; closing a line keeps it closed for those files. */
export function OverlapNotice({ request, lane }: { request: Request; lane: Lane }) {
  const [{ requests, overlaps, account }, store] = useStore();
  const thread = lane.thread;
  const me = account?.userId ?? null;
  const lines = useMemo(() => {
    if (!thread || lane.gone) return [];
    const here = thread.cloud ? teamLines(thread.cloud.overlaps ?? [], thread.id, me, null)
      : [...laneOverlaps(requests, thread.id, requestTitle), ...(isRunning(thread) ? teamLines(overlaps.team[request.id] ?? [], thread.id, me, thread.written) : [])];
    return unseen(here, overlaps.seen);
  }, [requests, overlaps, thread, lane.gone, request.id, me]);
  if (!lines.length) return null;
  const more = lines.length - LINES;
  return (
    <ul aria-label="Also changing these files" className="mb-2 flex flex-col">
      {lines.slice(0, LINES).map((line, index) => (
        <Line key={line.keys[0]} line={line} more={index === LINES - 1 && more > 0 ? more : 0} />
      ))}
    </ul>
  );
}

function Line({ line, more }: { line: OverlapLine; more: number }) {
  const [, store] = useStore();
  const { path, rest } = filesWords(line);
  const { open } = line;
  const names = [line.title, ...line.paths].filter(Boolean).join("\n");
  return (
    <li className="flex min-h-8 min-w-0 items-center gap-2 pr-0.5 pl-3.5 text-xs">
      <Files size={13} aria-hidden className="shrink-0 text-warning" />
      <span role="status" className="flex min-w-0 flex-1 items-baseline gap-1 text-fg-secondary" title={names}>
        <span className="min-w-0 shrink-[4] truncate text-fg">{line.who}</span>
        <span className="shrink-0">{line.verb}</span>
        {path && <code className="min-w-0 shrink truncate font-mono text-[11px]">{path}</code>}
        {rest && <span className={path ? "shrink-0" : "min-w-0 truncate"}>{rest.trimStart()}</span>}
        {more > 0 && <span className="shrink-0 text-fg-tertiary">· {more} more</span>}
      </span>
      <Button size="sm" variant="plain" className="shrink-0" aria-label={`Open ${line.title || line.who}`} onClick={() => {
        if (open.kind === "lane") { rightPanel.goTo(store, open.request, open.thread); return; }
        const item = store.get().work.items.find((each) => each.id === open.work);
        if (item) store.openWork(item); else void store.openOnWeb(open.work);
      }}>Open</Button>
      <button type="button" aria-label="Close this notice" title="Close. It won’t say so again for the same files."
        onClick={() => store.closeOverlap(line.keys)}
        className="grid size-6 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg"><X size={12} aria-hidden /></button>
    </li>
  );
}
