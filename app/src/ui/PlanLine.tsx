import { useState } from "react";

import { account } from "../ipc.ts";

/** What the plan holds is in use: one calm line and the way to the plans page (vixentio.ai, in the browser). */
export function PlanLine({ line, id, className = "" }: { line: string; id?: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <p id={id} className={`text-xs leading-4 text-fg-secondary ${className}`}>
      {line}{" "}
      <button type="button" title="Opens vixentio.ai in your browser" className="rounded-control text-fg underline decoration-fg-tertiary underline-offset-2 hover:decoration-fg"
        onClick={() => { setFailed(false); account.openPlans().catch(() => setFailed(true)); }}>See plans</button>
      {failed && <span role="alert"> Vix Code couldn’t open your browser.</span>}
    </p>
  );
}
