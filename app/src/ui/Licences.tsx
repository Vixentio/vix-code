import { Button, FIELD, OBJECT } from "@vixentio/ui";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { indexLicences, matchingPackages } from "../model/licences.ts";

// Keep one selectable text node. A range gives the actual position even with wrapping, zoom and variable line heights.
function jump(block: HTMLPreElement | null, offset: number) {
  if (!block?.firstChild) return;
  const range = document.createRange();
  range.setStart(block.firstChild, offset);
  range.setEnd(block.firstChild, offset + 1);
  block.scrollTop += range.getBoundingClientRect().top - block.getBoundingClientRect().top - 12;
}

// The notices are a few hundred kilobytes of text bundled with the app: read once, when Settings opens, and kept.
let read: Promise<string> | null = null;
let text: string | null = null;

export function preloadLicences(): Promise<string> {
  read ??= import("../generated/licences.txt?raw").then(({ default: raw }) => (text = raw.replaceAll("\r\n", "\n")));
  return read;
}

export function Licences() {
  const [file, setFile] = useState<string | null>(text);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState(0);
  const block = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (file) return;
    let live = true;
    preloadLicences().then((loaded) => live && setFile(loaded), () => {
      read = null;
      if (live) setFailed(true);
    });
    return () => { live = false; };
  }, [file]);

  const index = useMemo(() => file && indexLicences(file), [file]);
  const matches = index ? matchingPackages(index.entries, query) : [];
  const match = matches[position];
  function step(by: number) {
    setPosition((position + by + matches.length) % matches.length);
  }
  useLayoutEffect(() => {
    if (match) jump(block.current, match.offset);
    else if (block.current) block.current.scrollTop = 0;
  }, [match, query]);

  return (
    // Settings' column (SettingsRows.tsx): the title and its line at the top, then the notices as one object filling the
    // height.
    <section aria-label="Open-source licences" className="flex min-h-0 min-w-0 flex-1 flex-col px-8 pb-6">
      <div className="mx-auto flex min-h-0 w-full max-w-[640px] flex-1 flex-col pt-4">
      <header>
        <h1 className="title-pane">Licences</h1>
        <p className="mt-1 text-fg-secondary">
          Vix Code’s own licence, AGPL-3.0, then the notices of the {index ? `${index.count} ` : ""}open-source packages it is built with.
        </p>
      </header>
      {!index ? <p role="status" className="mt-4 text-fg-secondary">{failed ? "Couldn’t load the licences." : "Loading licences…"}</p> : (
        <>
          <div className="flex flex-wrap items-center gap-y-2 pt-6 pb-3">
            <input type="search" aria-label="Find a package" placeholder="Find a package" value={query}
              className={`${FIELD} min-w-36 flex-1`}
              onChange={event => { setQuery(event.target.value); setPosition(0); }}
              onKeyDown={event => {
                if (event.key === "Enter" && match) {
                  event.preventDefault();
                  if (matches.length > 1) step(event.shiftKey ? -1 : 1);
                  else jump(block.current, match.offset);
                }
              }} />
            <span role="status" className="ml-2 text-xs text-fg-secondary empty:ml-0">
              {match ? `${position + 1} of ${matches.length}` : query.trim() && "No packages found"}
            </span>
            {matches.length > 1 && <>
              <Button size="sm" variant="plain" className="ml-2" aria-label="Previous match" onClick={() => step(-1)}><ChevronUp size={14} /></Button>
              <Button size="sm" variant="plain" className="ml-0.5" aria-label="Next match" onClick={() => step(1)}><ChevronDown size={14} /></Button>
            </>}
            {match?.refs.map(ref => (
              <Button key={ref} size="sm" className="ml-2" onClick={() => jump(block.current, index.texts.get(ref)!)}>{ref}</Button>
            ))}
          </div>
          <pre ref={block} tabIndex={0} aria-label="Licence notices"
            className={`${OBJECT} selectable min-h-0 flex-1 overflow-auto p-4 font-mono text-xs leading-5 text-fg-secondary whitespace-pre-wrap [overflow-wrap:anywhere]`}>{file}</pre>
        </>
      )}
      </div>
    </section>
  );
}
