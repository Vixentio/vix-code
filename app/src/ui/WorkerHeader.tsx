import { ChevronRight } from "lucide-react";
import { useState } from "react";

import type { Lane, Request } from "../model/request.ts";
import { workerTask } from "../model/worker.ts";

/**
 * "From the plan · <the agent's brief>" over a worker's pane in a planned request (Split's lane pane and each Grid
 * cell): one quiet line that opens to the whole brief and its areas. The planner's own side keeps "Claude · plans and
 * follows". The brief is the plan's words, shown as plain text. A coordinator's lane is headed by what the coordinator
 * gave it ("From the coordinator"), as its only lane too.
 */
export function WorkerHeader({ request, lane, className = "" }: { request: Pick<Request, "lanes"> & Partial<Pick<Request, "race">> | undefined; lane: Lane | undefined; className?: string }) {
  const [open, setOpen] = useState(false);
  const task = workerTask(request, lane);
  if (!task) return null;
  return (
    <div className={`min-w-0 text-xs ${className}`}>
      <button type="button" aria-expanded={open} title={open ? "Hide the task" : task.line}
        onClick={(event) => { event.stopPropagation(); setOpen(!open); }}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-control py-1 text-left text-fg-secondary hover:text-fg">
        <ChevronRight size={12} aria-hidden className={`shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
        <span className="shrink-0 text-fg-tertiary">{task.from === "coordinator" ? "From the coordinator" : "From the plan"}</span><span aria-hidden className="shrink-0 text-fg-tertiary">·</span>
        <span className="min-w-0 truncate">{task.line}</span>
      </button>
      {open && (
        <div className="mt-1 ml-[18px] rounded-row bg-surface-raised px-3 py-2 text-[13px] text-fg">
          <p className="whitespace-pre-wrap">{task.brief}</p>
          {task.areas.length > 0 && <p className="mt-1.5 text-xs text-fg-secondary">Areas: {task.areas.join(", ")}</p>}
        </div>
      )}
    </div>
  );
}
