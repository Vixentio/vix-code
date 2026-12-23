import { Button } from "@vixentio/ui";
import { useState } from "react";

import { filePreview, type Failure } from "../ipc.ts";
import { useStore } from "./useStore.ts";

// An HTML file of a lane's change, shown as the page it is in a window of its own (src-tauri/src/file_preview.rs): as it
// is now in the lane's copy, with no network. The page never enters this window. Scripts start off for each file, and
// are off again when another is chosen.

export function PagePreview({ thread, path }: { thread: string; path: string }) {
  const [state, store] = useStore();
  const request = Object.values(state.requests).find((each) => each.lanes.some((lane) => lane.threadId === thread));
  const team = request && store.teamPages.offered(request, state.teamProjects);
  const [scripts, setScripts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    setBusy(true);
    setError(null);
    try { await filePreview.open(thread, path, scripts); }
    catch (failure) { setError((failure as Failure).message); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-hairline px-3 py-1.5 text-xs">
      <Button size="sm" disabled={busy} onClick={() => void open()}>Preview page</Button>
      <label className="flex cursor-pointer items-center gap-2 text-fg-secondary hover:text-fg">
        <input type="checkbox" className="accent-fg" checked={scripts} disabled={busy} onChange={(event) => setScripts(event.target.checked)} />
        Run its scripts
      </label>
      {error ? <p role="alert" className="min-w-0 text-warning">{error}</p> : <p className="min-w-0 text-fg-tertiary">In its own window, without the network.</p>}
      {team && <Button size="sm" className="ml-auto" onClick={() => void store.teamPages.start(request.id, thread, path)}>Share this page with the team…</Button>}
    </div>
  );
}
