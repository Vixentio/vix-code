import { useWindow } from "@vixentio/ui/window";
import { useEffect, useState } from "react";

import { elapsed, type laneFacts } from "./selectors.ts";

export function Elapsed({ facts }: { facts: Pick<ReturnType<typeof laneFacts>, "started" | "ended"> }) {
  const win = useWindow();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (facts.ended !== null) return;
    // No redraw while the window is hidden; the next second after it shows again catches up.
    const timer = window.setInterval(() => { if (!win.document.hidden) setNow(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, [facts.ended, win]);
  // A running clock changes every second, so it isn't read out: the state beside it says it in words. A stopped one is.
  return <span aria-hidden={facts.ended === null || undefined} className="shrink-0 text-xs text-fg-secondary">{elapsed(facts, now)}</span>;
}
