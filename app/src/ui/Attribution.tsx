import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";

import { roundsOf, type Round } from "../model/attribution.ts";
import { listedFiles, type Publication } from "../model/publication.ts";
import type { Request } from "../model/request.ts";
import { useStore } from "./useStore.ts";

/** In Review, once more than one message changed something: what each of them changed. The change itself stays one. */
export function Attribution({ request, publication }: { request: Request; publication: Publication }) {
  const [state] = useStore();
  const rounds = roundsOf(request, Object.fromEntries(request.lanes.map(({ threadId }) => [threadId, state.checkpoints[threadId]?.turns])), listedFiles(publication));
  if (rounds.length < 2) return null;
  return (
    <section className="mt-4 px-1" aria-label="What each message changed">
      <h2 className="text-[13px] text-fg">What each message changed</h2>
      <ul className="mt-1 text-xs text-fg-secondary">{rounds.map((round) => <Row key={round.index} round={round} request={request} />)}</ul>
    </section>
  );
}

function Row({ round, request }: { round: Round; request: Request }) {
  const [, store] = useStore();
  const [open, setOpen] = useState(false), id = useId(), count = round.files.length;
  return (
    <li>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className="-mx-1.5 flex min-h-7 w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-control px-1.5 text-left hover:bg-hover">
        <span className="min-w-0 flex-1 truncate text-fg" title={round.title}>{round.title}</span>
        <span className="shrink-0 tabular-nums">{count === 1 ? "1 file" : `${count} files`}</span>
        <ChevronRight size={12} aria-hidden className={`shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
      </button>
      {open && <ul id={id} className="mb-1.5 animate-vx-fade">
        {round.files.map(({ path, thread }) => (
          <li key={path}><button type="button" title="Show this agent’s changes" className="max-w-full truncate py-0.5 font-mono text-[11px] hover:text-fg hover:underline"
            onClick={() => store.follow(request.id, thread)}>{path}</button></li>
        ))}
      </ul>}
    </li>
  );
}
