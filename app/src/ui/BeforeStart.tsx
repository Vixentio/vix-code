import { Button } from "@vixentio/ui";
import { CircleAlert, Info } from "lucide-react";
import { useEffect, useState } from "react";

import { folders } from "../ipc.ts";
import { parseFolder, readiness, type Before, type Finding, type FolderState } from "../model/readiness.ts";
import type { StartPoint } from "../model/startPoint.ts";
import { rightPanel } from "./rightPanel.ts";
import { requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";

/** What New request has chosen so far for a goal's request. */
export interface Chosen {
  words: string;
  project: { id: string; name: string } | null;
  agent: string;
  agents: NonNullable<Before["here"]>["agents"];
  point: StartPoint | undefined;
  startFrom(point: StartPoint): void;
}

/** The project's folder as git has it now: read when it or the branch changes, and when the window comes back. */
function useFolder(project: string | null, reference: string | null): FolderState | null {
  const [read, setRead] = useState<{ key: string; state: FolderState | null } | null>(null);
  const key = `${project} ${reference ?? ""}`;
  useEffect(() => {
    if (!project) return;
    let here = true;
    const look = () => void folders.ready(project, reference).then((answer) => { if (here) setRead({ key, state: parseFolder(answer) }); }, () => undefined);
    look();
    window.addEventListener("focus", look);
    return () => { here = false; window.removeEventListener("focus", look); };
  }, [project, reference]);
  return read?.key === key ? read.state : null;
}

/** The check before a goal's request starts (model/readiness.ts). `here`: it runs on this computer. */
export function useReadiness(on: boolean, here: boolean, chosen: Chosen): Finding[] {
  const [state] = useStore();
  const { words, project, agent, agents, point } = chosen;
  const folder = useFolder(on && here ? project?.id ?? null : null, point?.kind === "branch" ? point.reference : null);
  if (!on) return [];
  return readiness({
    words, requests: state.requests, titleOf: requestTitle,
    here: here ? { project, folder, point, agent, agents, canChoose: state.engine.features?.baseRef === "available" } : null,
  });
}

export function BeforeStart({ findings, startFrom }: { findings: readonly Finding[]; startFrom: (point: StartPoint) => void }) {
  const [, store] = useStore();
  if (!findings.length) return null;
  const press = ({ press: next }: Finding) => {
    if (next.does === "startFrom") return startFrom(next.point);
    if (next.does === "open") { store.links.hold(); rightPanel.goTo(store, next.request, next.thread); }
    else if (next.does === "describe") {
      const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Request"]');
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    } else { store.links.hold(); store.show({ kind: "settings", section: next.does }); }
  };
  return (
    <ul aria-label="Before you start" className="border-t border-hairline py-1">
      {findings.map((finding) => (
        <li key={finding.id} className="flex min-h-7 min-w-0 items-center gap-2 pr-1.5 pl-3">
          {finding.blocks ? <CircleAlert size={13} aria-hidden className="shrink-0 text-danger" /> : <Info size={13} aria-hidden className="shrink-0 text-fg-tertiary" />}
          <span className={`min-w-0 flex-1 py-1 wrap-anywhere ${finding.blocks ? "text-danger" : "text-fg-secondary"}`}>{finding.words}</span>
          <Button size="sm" variant="plain" className="max-w-56 shrink-0" onClick={() => press(finding)}><span className="truncate">{finding.press.label}</span></Button>
        </li>
      ))}
    </ul>
  );
}
