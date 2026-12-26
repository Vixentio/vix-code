import { Button, closeMenu, Menu } from "@vixentio/ui";
import { useWindow } from "@vixentio/ui/window";
import { Gauge } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";

import type { AgentKind } from "../model/agents.ts";
import { SUMMARISE, summariseMeans } from "../model/summarise.ts";
import { contextMeter, tokenMeter } from "../model/usage.ts";
import { usage } from "./usageRead.ts";

/** How often a working lane's context is read again. */
const WORKING_READ = 10_000;

const TONES = { plain: "text-fg-tertiary hover:text-fg-secondary", near: "text-warning", full: "text-danger" };

/** How full the lane's conversation is, on the composer's muted line (model/usage.ts `contextMeter`), or its tokens when
 *  its agent doesn't say; every figure opens under it, as the agent reported it. Read when the lane opens, each time its
 *  turn ends, and while it works when the engine says the context as it grows (`live`, `contextUsageV1`). `summarise`: the agent can make room in the conversation now, when asked (`summariseV1`). */
export function TokenMeter({ thread, working, live, summarise }: {
  thread: string; working: boolean; live: boolean; summarise?: { agent: AgentKind; start(): void };
}) {
  const read = useSyncExternalStore(usage.subscribe, usage.get);
  const win = useWindow();
  // Once when the lane opens, then each time a turn ends (the engine records a run's tokens when it ends).
  useEffect(() => { void usage.readLane(thread); }, [thread]);
  const ended = useRef(working);
  useEffect(() => {
    if (ended.current && !working) void usage.readLane(thread);
    ended.current = working;
  }, [thread, working]);
  useEffect(() => {
    if (!working || !live) return;
    const timer = setInterval(() => { if (!win.document.hidden) void usage.readLane(thread); }, WORKING_READ);
    return () => clearInterval(timer);
  }, [thread, working, live, win]);
  // Nothing until the engine answered: "not reported" is what it says, not what wasn't asked yet.
  if (!(thread in read.meters)) return null;
  const meter = tokenMeter(read.meters[thread]);
  const context = contextMeter(read.meters[thread], !!summarise);
  const line = context?.line ?? meter.line;
  const tone = context?.tone ?? "plain";
  return (
    // The figures keep their room on the muted line (the folder and branch truncate first); in a narrow composer the
    // gauge alone stands for them, and opening it shows them all. Near full, the words stay.
    <Menu popover className="shrink-0" place="above-left" width="w-80" panelLabel={context ? "Context and tokens" : "Tokens this agent used"}
      triggerClassName={`-mx-1 flex h-6 items-center gap-1.5 rounded-row px-1 text-xs hover:bg-hover ${TONES[tone]}`}
      trigger={<><span className="flex shrink-0" title={line}><Gauge size={12} aria-hidden /></span>
        <span className={`whitespace-nowrap tabular-nums ${tone === "plain" ? "@max-[26rem]:sr-only" : ""}`} title={line}>{line}</span></>}>
      <div className="px-2.5 py-1.5 text-xs">
        {context && (
          <div className="pb-2.5">
            <p className="flex items-center gap-2 text-fg">
              <span className="flex-1">{context.line}</span>
              <meter className="vix-meter" data-tone={tone === "full" ? "reached" : tone === "near" ? "warning" : undefined}
                min={0} max={100} value={context.percent} aria-hidden="true" />
            </p>
            {context.advice && <p className="pt-1 text-fg-secondary">{context.advice}</p>}
            {summarise && (
              <div className="pt-2">
                <Button size="sm" onClick={(event) => { closeMenu(event.currentTarget); summarise.start(); }}>{SUMMARISE}</Button>
                <p className="pt-1.5 text-[11px] text-fg-tertiary">{summariseMeans(summarise.agent)}</p>
              </div>
            )}
          </div>
        )}
        <p className="pb-1 text-fg">Tokens this agent used</p>
        <ul className="font-mono text-[11px] text-fg-secondary tabular-nums">
          {meter.details.map((line) => <li key={line} className="py-0.5">{line}</li>)}
        </ul>
        <p className="pt-1.5 text-[11px] text-fg-tertiary">As the agent reported them. Vix Code never estimates a count.</p>
      </div>
    </Menu>
  );
}
