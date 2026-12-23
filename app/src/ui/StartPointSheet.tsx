import { Button, DIALOG, SHEET_TITLE, SCRIM } from "@vixentio/ui";
import { Check, GitBranch, GitPullRequest, RefreshCw, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { isFailure, sources, type Project } from "../ipc.ts";
import { branchMatches, sourceName, type StartPoint } from "../model/startPoint.ts";
import { useDialogFocus } from "./dialogFocus.ts";

const row = "flex w-full items-center gap-2.5 rounded-row px-2.5 py-2 text-left text-[13px] hover:bg-hover aria-pressed:bg-selection";
const field = "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-control border border-edge bg-surface-content px-2.5 text-fg-secondary focus-within:border-control";
const input = "min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-tertiary";

export function StartPointSheet({ project, selected, choose, close }: {
  project: Project;
  selected?: StartPoint;
  choose: (point?: StartPoint, title?: string) => void;
  close: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const [refs, setRefs] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("Loading branches…");
  const [pr, setPr] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    sources.branches(project.id).then(list => {
      if (active) { setRefs(list); setStatus(list.length ? "" : "No branches found."); }
    }, err => {
      if (active) setStatus(isFailure(err) ? err.message : "Couldn’t list branches.");
    });
    return () => { active = false; };
  }, [project.id]);

  async function usePull() {
    if (!pr.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const { number, oid, title } = await sources.pull(project.id, pr.trim());
      if (box.current) choose({ kind: "pull", number, oid }, title);
    } catch (err) {
      setError(isFailure(err) ? err.message : "Couldn’t read this pull request.");
    } finally {
      setBusy(false);
    }
  }

  const matches = branchMatches(refs, query);
  const marker = <Check size={14} aria-hidden className="ml-auto shrink-0 text-accent" />;
  return (
    <div className={`fixed inset-0 z-50 grid place-items-center ${SCRIM}`} onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div ref={box} className={`${DIALOG} max-h-[90vh] overflow-y-auto`} role="dialog" aria-modal="true" aria-labelledby="start-title"
        onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); close(); } else trap(e); }}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id="start-title" className={`${SHEET_TITLE} truncate`}>Start from <span className="text-fg-secondary">· {project.name}</span></h2>
          <Button variant="plain" aria-label="Close" onClick={close}><X size={15} /></Button>
        </div>
        <button className={row} type="button" aria-pressed={!selected} onClick={() => choose()}>
          <GitBranch size={15} />Current branch{!selected && marker}
        </button>
        <button className={row} type="button" aria-pressed={selected?.kind === "default"} onClick={() => choose({ kind: "default" })}>
          <RefreshCw size={15} /><span>Default branch <span className="text-xs text-fg-secondary">· Fetch from origin at start</span></span>
          {selected?.kind === "default" && marker}
        </button>
        <label className={`${field} mt-4`}>
          <Search size={14} /><input autoFocus aria-label="Search branches" placeholder="Search local and remote branches" className={input}
            value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && matches[0]) choose({ kind: "branch", reference: matches[0] }); }} />
        </label>
        <div className="mt-1 h-40 overflow-y-auto" aria-label="Branches" role="group">
          {matches.slice(0, 100).map(reference => {
            const active = selected?.kind === "branch" && selected.reference === reference;
            const point = { kind: "branch", reference } as const;
            return (
              <button className={row} key={reference} type="button" aria-pressed={active} onClick={() => choose(point)}>
                <GitBranch size={14} className="shrink-0 text-fg-tertiary" />
                <code className="truncate text-xs" title={reference}>{sourceName(point)}</code>
                {active && marker}
                <span className="ml-auto text-xs text-fg-tertiary">{reference.startsWith("refs/heads/") ? "Local" : "Remote"}</span>
              </button>
            );
          })}
          {(!matches.length || matches.length > 100) && <p role="status" className="p-3 text-xs text-fg-secondary">
            {status || (matches.length ? "Showing 100 branches. Refine the search to see more." : "No branches match.")}
          </p>}
        </div>
        <form className="mt-4 border-t border-hairline pt-4" onSubmit={e => { e.preventDefault(); void usePull(); }}>
          <label htmlFor="start-pr" className="text-[13px] font-medium">GitHub pull request</label>
          <div className="mt-2 flex items-center gap-2">
            <div className={field}>
              <GitPullRequest size={14} /><input id="start-pr" className={input} maxLength={512} placeholder="Number or GitHub link"
                value={pr} disabled={busy} onChange={e => { setPr(e.target.value); setError(""); }} />
            </div>
            <Button type="submit" disabled={!pr.trim() || busy}>{busy ? "Checking…" : "Use PR"}</Button>
          </div>
          {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
        </form>
      </div>
    </div>
  );
}
