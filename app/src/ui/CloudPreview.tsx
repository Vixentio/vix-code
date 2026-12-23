// A cloud run's live preview, as one quiet row on the run's page and in its Review: Open preview shows the app its host
// runs, in the built-in browser (model/cloudPreview.ts, src-tauri/src/cloud_preview.rs). It shows only while the server
// says the run has one to open.

import { Button, useWindow } from "@vixentio/ui";
import { AppWindow } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { cloudPreview } from "../ipc.ts";
import { createCloudPreviews } from "../model/cloudPreview.ts";
import type { CloudState } from "../model/cloudWatch.ts";
import { useStore } from "./useStore.ts";

const previews = createCloudPreviews({
  open: cloudPreview.open,
  failed: (error) => {
    switch ((error as { reason?: unknown } | null)?.reason) {
      case "work_not_found": case "team_role_not_allowed": return "You can’t see this run any more.";
      case "offline": return "You’re offline. Open the preview once you’re back.";
      case "sessionEnded": return "Sign in again to open the preview.";
      default: return "The preview didn’t open. Try again.";
    }
  },
});
/** How often a run without a preview yet is asked again, while its page shows. */
const AGAIN = 60_000;

export function CloudPreview({ cloud, className = "" }: { cloud: CloudState; className?: string }) {
  const [state, store] = useStore();
  const win = useWindow();
  const { run, ended } = cloud;
  const entry = useSyncExternalStore(previews.subscribe, () => previews.get(run));
  const power = state.cloudEnvironment.runs[run]?.power;
  const ready = !ended && power?.previewAvailable === true;
  const here = state.browser.support?.available === true;
  const tabs = entry.open ? state.browser.lanes[entry.open.lane]?.tabs ?? [] : [];
  const lane = tabs.length ? entry.open!.lane : null;
  const over = useOver(lane ? entry.open!.endsAt : null);

  useEffect(() => {
    if (here && !ended) void store.cloudEnvironment.loadRunPower(run);
  }, [here, ended, run, store]);
  useEffect(() => {
    if (!here || ended || ready) return;
    const again = setInterval(() => { if (!win.document.hidden) void store.cloudEnvironment.loadRunPower(run, true); }, AGAIN);
    return () => clearInterval(again);
  }, [here, ended, ready, run, store, win]);

  const close = () => { for (const tab of tabs) void store.browser.close(lane!, tab.id); };
  // The preview ends with its run: its tab goes too, rather than showing a page that answers nothing.
  useEffect(() => { if (ended && lane) close(); }, [ended, lane]);

  if (!here || ended || (!ready && !lane && !entry.words)) return null;
  const words = entry.words ?? (lane ? (over ? "Its 15 minutes are over. Open it again to go on." : "Open in its own window for up to 15 minutes.") : null);
  return (
    <div role="group" aria-label="Live preview" className={`flex min-h-8 flex-wrap items-center gap-2 text-xs text-fg-secondary ${className}`}>
      <AppWindow size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
      <span className="text-fg">Live preview</span>
      {words && <span role="status" className="min-w-0">{words}</span>}
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {lane && <Button size="sm" variant="plain" onClick={close}>Close preview</Button>}
        {lane && !over
          ? <Button size="sm" onClick={() => void store.browser.show(lane, tabs.at(-1)!.id)}>Show preview</Button>
          : <Button size="sm" disabled={entry.busy} onClick={() => void previews.open(run)}>{entry.busy ? "Opening…" : "Open preview"}</Button>}
      </span>
    </div>
  );
}

/** Whether `endsAt` has passed, told once it does. */
function useOver(endsAt: number | null): boolean {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (endsAt === null) return;
    const later = setTimeout(() => setNow(Date.now()), Math.max(0, endsAt - Date.now()) + 50);
    return () => clearTimeout(later);
  }, [endsAt]);
  return endsAt !== null && now >= endsAt;
}
