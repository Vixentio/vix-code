import { Button, DIALOG, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { ShieldCheck, Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";

import { copies, diskRows, diskSize, removable, type DiskRow } from "../model/disk.ts";
import { THIS_HOST } from "../model/words.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { requestTitle } from "./selectors.ts";
import { Setting, SettingsGroup } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

// Settings › Workspaces › Disk (diskStore.ts): what each request's copies take, which can go, and one clean-up that says
// what it removes and what it keeps. Which copies hold work of their own is git's answer, read by the core.

const countOf = (count: number) => `${count} ${count === 1 ? "copy" : "copies"}`;

function stateWords(row: DiskRow): string {
  if (!row.kept) return "Can go";
  if (row.removable) return `${countOf(row.removable)} can go, the others stay: ${row.kept.charAt(0).toLowerCase()}${row.kept.slice(1)}`;
  return `Stays: ${row.kept.charAt(0).toLowerCase()}${row.kept.slice(1)}`;
}

export function DiskGroup() {
  const [state, store] = useStore();
  const { copies: measured, measuring, said, asking } = state.disk;
  useEffect(() => {
    void store.disk.measure();
    return () => store.disk.stop();
  }, [store]);
  const all = copies(state.requests);
  const rows = diskRows(all, measured, store.disk.running);
  const total = rows.reduce((sum, row) => sum + row.bytes, 0);
  const most = Math.max(...rows.map((row) => row.bytes));
  const free = Object.values(measured).findLast((disk) => disk.free !== null)?.free ?? null;
  const found = removable(all, measured, store.disk.running);
  return (
    <SettingsGroup title="Disk" terms={["Disk", "Clean up", ...rows.map((row) => requestTitle(row.request))]}
      note={rows.length ? measuring && !total ? `Measuring ${countOf(all.length)}…` : `${diskSize(total)} in ${countOf(all.length)}${free === null ? "" : `, ${diskSize(free)} free`}${measuring ? ", measuring…" : ""}` : undefined}
      more="The size is what removing a copy gives back: files it shares with your project folder take no room of their own. A copy can go once its request is published or archived and it holds no change that is nowhere else."
      action={found.copies.length > 0 && (
        <Button size="sm" onClick={() => store.disk.ask()}>
          <Trash2 size={12} />Clean up {countOf(found.copies.length)}, {diskSize(found.bytes)}…
        </Button>
      )}>
      {rows.length ? rows.map((row) => (
        <Setting key={row.request.id} label={requestTitle(row.request)} search={requestTitle(row.request)}
          detail={<>{row.request.projectName} · {countOf(row.copies.length)}{row.request.archived ? " · Archived" : row.request.publication?.pullRequest ? " · Published" : row.request.publication?.pushed ? " · Pushed" : ""} · {stateWords(row)}</>}>
          {/* Against the largest, so the one worth looking at stands out; the size beside it says it in words. */}
          {row.bytes > 0 && <meter aria-hidden className="vix-meter" min={0} max={most} value={row.bytes} />}
          <span className="min-w-16 text-right tabular-nums text-fg-secondary">{row.partial && !row.bytes ? "Measuring…" : `${row.partial ? "At least " : ""}${diskSize(row.bytes)}`}</span>
        </Setting>
      )) : <p className="px-4 py-4 text-fg-secondary">No copies on {THIS_HOST.inSentence}.</p>}
      {said && <p role={said.tone === "problem" ? "alert" : "status"} className={`px-4 py-2 text-xs ${said.tone === "problem" ? "text-danger" : "text-fg-secondary"}`}>{said.text}</p>}
      {asking && <CleanUpConfirm />}
    </SettingsGroup>
  );
}

function CleanUpConfirm() {
  const [state, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const asked = state.disk.asking;
  if (!asked) return null;
  const all = copies(state.requests);
  const going = all.filter((copy) => asked.threads.includes(copy.lane.threadId));
  const staying = all.length - going.length;
  const cancel = () => store.disk.cancel();
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) cancel(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="disk-title" aria-describedby="disk-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); cancel(); } else trap(event); }}
        className={`absolute top-[14vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <h2 id="disk-title" className={SHEET_TITLE}>Remove {countOf(asked.threads.length)}?</h2>
        <div id="disk-body" className="mt-5 space-y-4">
          <div className="flex gap-3">
            <Trash2 size={15} className="mt-0.5 shrink-0 text-fg-tertiary" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="font-medium">Deleted, about {diskSize(asked.bytes)}</p>
              <ul className="mt-1.5 max-h-44 space-y-1 overflow-auto" tabIndex={going.length > 6 ? 0 : undefined} aria-label="Copies to remove">
                {going.map(({ request, lane }) => (
                  <li key={lane.threadId} className="flex gap-3">
                    <span className="min-w-0 flex-1 truncate">{requestTitle(request)}{request.lanes.length > 1 && <span className="text-fg-tertiary"> · {lane.name}</span>}</span>
                    <span className="tabular-nums text-fg-secondary">{diskSize(state.disk.copies[lane.threadId]?.bytes ?? 0)}</span>
                  </li>
                ))}
              </ul>
              <p className={`mt-1.5 ${SHEET_TEXT}`}>Files git ignores in these copies go too, such as installed packages, build output and .env files. This can’t be undone.</p>
            </div>
          </div>
          <div className="flex gap-3">
            <ShieldCheck size={15} className="mt-0.5 shrink-0 text-fg-tertiary" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">Kept</p>
              <p className={`mt-0.5 ${SHEET_TEXT}`}>
                Your project folder, every pull request and branch, and these requests’ chats. {staying > 0 && `${countOf(staying)} that ${staying === 1 ? "isn’t" : "aren’t"} ready to go ${staying === 1 ? "stays" : "stay"}. `}
                Each copy is checked once more, and one with new changes is kept.
              </p>
            </div>
          </div>
        </div>
        <p className="mt-4 text-fg-secondary">These requests can’t take follow-ups afterwards: their agents have no copy to work in.</p>
        <div className={SHEET_ACTIONS}>
          <Button autoFocus disabled={asked.busy} onClick={cancel}>Cancel</Button>
          <Button variant="primary" disabled={asked.busy} onClick={() => void store.disk.clean()}>
            {asked.busy ? `Removing ${Math.min(asked.done + 1, asked.threads.length)} of ${asked.threads.length}…` : `Remove ${countOf(asked.threads.length)}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
