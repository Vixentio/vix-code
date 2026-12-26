import { Button } from "@vixentio/ui";
import { useState } from "react";

import type { Lane, Request } from "../model/request.ts";
import type { Stuck } from "./stuck.ts";
import { useStore } from "./useStore.ts";

/** The ways on from an agent that failed or stopped. `again`: its own start isn't offered right beside it already. */
export function StuckButtons({ request, lane, stuck, again = true }: { request: Request; lane: Lane; stuck: Stuck; again?: boolean }) {
  const [, store] = useStore();
  const [busy, setBusy] = useState(false);
  const off = busy || !!lane.thread?.stopping;
  return <span className="ml-auto flex shrink-0 gap-2">
    {stuck.without && <Button size="sm" variant={stuck.again ? "plain" : "quiet"} disabled={off} title="Its work is left out. Those who wait for it start without it."
      onClick={() => store.goOnWithout(request.id, lane.id)}>Go on without it</Button>}
    {again && stuck.again && <Button size="sm" disabled={off}
      onClick={() => {
        setBusy(true);
        void (stuck.again === "Resume" ? store.resume(lane.threadId) : store.tryAgain(request.id, lane.id)).finally(() => setBusy(false));
      }}>{stuck.again}</Button>}
  </span>;
}
