// Settings › General › Export your data: everything kept on this computer, as Markdown and JSON in a new folder
// (model/exportAll.ts).

import { Button } from "@vixentio/ui";
import { useState } from "react";

import { useComfort } from "../comfortStore.ts";
import { savedCommands } from "../terminal/live.ts";
import { Setting } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

export function ExportRow() {
  const [, store] = useStore();
  const comfort = useComfort();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ failed: boolean; text: string } | null>(null);
  const run = async () => {
    setNote(null);
    setBusy("Choosing…");
    const result = await store.exportEverything({ commands: savedCommands.list(), presets: comfort.settings.presets }, (done, total) => setBusy(`${done + 1} of ${total}`));
    setBusy(null);
    if (!result.ok) return setNote({ failed: true, text: result.message });
    if (result.folder) setNote({ failed: false, text: `Saved in “${result.folder}”.${result.unread
      ? ` The older messages of ${result.unread} ${result.unread === 1 ? "agent" : "agents"} couldn’t be read; their files say so.` : ""}` });
  };
  return (
    <Setting label="Export your data" search="Export your data Backup Markdown" detail={note
      ? <span role={note.failed ? "alert" : "status"} className={note.failed ? "text-danger" : undefined}>{note.text}</span>
      : "As Markdown and JSON. What looks like a password or key is left out."}
      more="Your requests with their conversations and notes, goals, bots, saved commands and presets, in a folder you choose.">
      <Button size="sm" disabled={!!busy} onClick={() => void run()}>{busy ?? "Export…"}</Button>
    </Setting>
  );
}
