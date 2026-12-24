import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Button, ICON_TRIGGER_SM } from "@vixentio/ui";
import { X } from "lucide-react";
import { useId, useState } from "react";

import { FILE_WORDS, MOST_FILES, withFile, type BotFile } from "../model/figmaFiles.ts";

/** The Figma files a bot reads comments from: their names, and a field to paste another's link into. */
export function FigmaFiles({ files, disabled = false, onChange }: { files: readonly BotFile[]; disabled?: boolean; onChange: (files: BotFile[]) => void }) {
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const heading = useId();
  const line = useId();
  const add = () => {
    if (!link.trim() || disabled) return;
    const next = withFile(files, link);
    if (typeof next === "string") {
      setProblem(next);
      return;
    }
    setLink("");
    setProblem(null);
    onChange(next);
  };
  return (
    <div role="group" aria-labelledby={heading} className="mt-3">
      <p id={heading} className="text-xs font-medium text-fg-secondary">{FILE_WORDS.heading}</p>
      {files.length > 0 && (
        <ul className="mt-1">
          {files.map((file) => (
            <li key={file.key} className="flex h-7 items-center gap-2 text-xs text-fg">
              <span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
              <Tooltip content="Remove"><button type="button" className={ICON_TRIGGER_SM} aria-label={`Remove ${file.name}`} disabled={disabled}
                onClick={() => { setProblem(null); onChange(files.filter((f) => f.key !== file.key)); }}><X size={12} aria-hidden /></button></Tooltip>
            </li>
          ))}
        </ul>
      )}
      {files.length < MOST_FILES && (
        <div className="mt-1.5 flex items-center gap-1.5">
          <input aria-label={FILE_WORDS.placeholder} aria-describedby={line} aria-invalid={!!problem} value={link} placeholder={FILE_WORDS.placeholder}
            spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => { setLink(e.target.value); setProblem(null); }}
            // Return adds the link; the form around it (New bot) isn't sent.
            onKeyDown={(e) => { if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }}
            className="h-7 min-w-0 flex-1 rounded-control border border-edge bg-surface-content px-2 text-xs text-fg outline-none placeholder:text-fg-tertiary focus:border-control" />
          <Button size="sm" disabled={disabled || !link.trim()} onClick={add}>Add</Button>
        </div>
      )}
      <p id={line} role={problem ? "alert" : undefined} className={`mt-1.5 text-xs leading-4 ${problem ? "text-danger" : "text-fg-tertiary"}`}>
        {problem ?? (files.length ? FILE_WORDS.note : FILE_WORDS.none)}
      </p>
    </div>
  );
}
