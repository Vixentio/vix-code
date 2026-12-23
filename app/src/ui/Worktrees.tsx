import { Button, DIALOG, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { useEffect, useRef, useState } from "react";

import { folders, isFailure, type Project } from "../ipc.ts";
import { parseWorktrees, worktreeName, worktreeWords, type Worktree } from "../model/worktrees.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { useStore } from "./useStore.ts";

/** A project's other git worktrees (src-tauri/src/worktrees.rs): listed, and a request can start from one's branch. */
export function WorktreesSheet({ project, close }: { project: Project; close: () => void }) {
  const [state, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const [read, setRead] = useState<{ list: Worktree[] | null; problem: string | null }>({ list: null, problem: null });
  useEffect(() => {
    let here = true;
    folders.worktrees(project.id).then(
      (answer) => { if (here) setRead({ list: parseWorktrees(answer), problem: null }); },
      (error) => { if (here) setRead({ list: null, problem: isFailure(error) ? error.message : "Couldn’t list this project’s worktrees." }); },
    );
    return () => { here = false; };
  }, [project.id]);
  const canStart = state.engine.features?.baseRef === "available";
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="worktrees-title" className={`absolute top-[14vh] left-1/2 -translate-x-1/2 ${DIALOG}`}
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}>
        <h2 id="worktrees-title" className={SHEET_TITLE}>Worktrees of {project.name}</h2>
        <p className={`mt-1 ${SHEET_TEXT}`}>The other folders git keeps for this repository. Vix Code only reads them. A request starts from a branch’s commits, in its own copy; changes that aren’t committed don’t come along.</p>
        {read.problem ? <p role="alert" className="mt-4 text-xs text-danger">{read.problem}</p>
          : !read.list ? <p role="status" className="mt-4 text-xs text-fg-secondary">Reading the worktrees…</p>
          : !read.list.length ? <p role="status" className="mt-4 text-xs text-fg-secondary">This repository has no other worktrees.</p> : (
            <ul className="-mx-2 mt-3 max-h-[45vh] overflow-auto">
              {read.list.map((tree) => (
                <li key={tree.folder} className="flex min-h-11 min-w-0 items-center gap-3 rounded-row px-2 py-1 hover:bg-hover">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-xs text-fg">{worktreeName(tree)}</span>
                    <span className="selectable block truncate font-mono text-[11px] text-fg-tertiary" title={tree.folder}>{tree.folder}</span>
                  </span>
                  <span className={`shrink-0 text-xs ${tree.changed && !tree.missing ? "text-fg" : "text-fg-secondary"}`}>{worktreeWords(tree)}</span>
                  {tree.branch && <Button size="sm" className="shrink-0" disabled={!canStart} aria-label={`New request from ${worktreeName(tree)}`}
                    title={canStart ? "Opens New request with this branch as its start" : "This engine can’t start from another branch."}
                    onClick={() => { close(); store.startFromBranch(project.id, tree.branch!); }}>New request</Button>}
                </li>
              ))}
            </ul>
          )}
        <p className="mt-3 text-xs text-fg-tertiary">A worktree can’t be a project folder of its own yet: agents work in a copy of a repository’s main folder.</p>
        <div className={SHEET_ACTIONS}><Button autoFocus onClick={close}>Done</Button></div>
      </div>
    </div>
  );
}
