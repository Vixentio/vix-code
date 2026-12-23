// Settings › Projects › a project's Set up › Folders agents get (src-tauri/src/lane_folders.rs). Read and saved here
// directly: a start takes the setting in the core, so no store holds it.

import { Button } from "@vixentio/ui";
import { useEffect, useState } from "react";

import { isFailure, projectFolders } from "../ipc.ts";
import { foldersOf, typedFolders } from "../model/laneFolders.ts";
import { Setting } from "./SettingsRows.tsx";

const WELL = "w-full rounded-control border border-hairline bg-surface-content px-2 py-1.5 font-mono text-[12px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control disabled:opacity-50";

const words = (error: unknown) => isFailure(error) ? error.message : "Something went wrong. Try again.";

/** `available`: this engine can make such a copy. A setting made with a newer one stays, so it can be cleared. */
export function ProjectFolders({ project, name, available }: { project: string; name: string; available: boolean }) {
  const [saved, setSaved] = useState<string[] | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    projectFolders.all().then((answer) => {
      if (!live) return;
      const folders = foldersOf(answer, project);
      setSaved(folders);
      setText(folders.join("\n"));
    }, (error) => { if (live) setProblem(words(error)); });
    return () => { live = false; };
  }, [project]);

  async function save() {
    setBusy(true);
    setNote("");
    setProblem("");
    try {
      const folders = await projectFolders.set(project, typedFolders(text));
      setSaved(folders);
      setText(folders.join("\n"));
      setNote(folders.length ? "Saved. New agents get only these folders." : "Saved. New agents get every folder.");
    } catch (error) {
      setProblem(words(error));
    } finally {
      setBusy(false);
    }
  }

  if (!available && !saved?.length) return null;
  const changed = saved !== null && typedFolders(text).join("\n") !== saved.join("\n");
  return (
    <Setting label="Folders agents get" className="items-start!"
      detail="For a big project: new agents’ copies hold only these."
      more="And the files at the top. Setup and checks run in that copy. Every other folder stays unchanged in what it publishes. Agents that already have a copy keep it.">
      <div className="flex w-60 flex-col items-end gap-2">
        <textarea aria-label={`Folders agents get in ${name}`} className={`${WELL} min-h-16 resize-y`} rows={3} spellCheck={false}
          placeholder={"Every folder\nOr one per line: packages/web"} value={text} disabled={busy || saved === null}
          onChange={(event) => { setText(event.target.value); setNote(""); setProblem(""); }} />
        <Button size="sm" disabled={busy || !changed} onClick={() => void save()}>Save folders</Button>
        {problem ? <p role="alert" className="w-full text-xs text-danger">{problem}</p>
          : <p role="status" className="w-full text-xs text-fg-secondary empty:hidden">{note}</p>}
      </div>
    </Setting>
  );
}
