// A request that came from Slack says so: the app's plain Slack icon in a row, and on the request a line with who asked,
// the thread when Rust can open it, and what words from Slack are to an agent.

import { Button } from "@vixentio/ui";
import { ExternalLink, MessagesSquare } from "lucide-react";
import { useEffect, useState } from "react";

import { originLabel, originOf, ORIGIN_NOTE, type SlackOrigin } from "../model/slack.ts";
import { useStore } from "./useStore.ts";

/** A request's Slack origin, when it has one. */
export function useOrigin(work: string | null | undefined): SlackOrigin | null {
  const [{ slack }] = useStore();
  return originOf(slack.origins, work);
}

/** The icon in a row; the row's own name says the words. */
export function SlackIcon({ origin, className = "" }: { origin: SlackOrigin; className?: string }) {
  return <span title={originLabel(origin)} className={`shrink-0 text-fg-tertiary ${className}`}><MessagesSquare aria-hidden size={12} /></span>;
}

/** Opens the thread from the request's id. Nothing while Vixentio doesn't say where it is. */
export function OpenThread({ origin, ...props }: { origin: SlackOrigin; tabIndex?: number }) {
  const [, store] = useStore();
  const [problem, setProblem] = useState<string | null>(null);
  if (!origin.thread) return null;
  return <>
    <Button {...props} variant="plain" title="Opens the Slack thread in your browser" onClick={() => void store.slack.openThread(origin.work).then(setProblem)}>
      <ExternalLink aria-hidden size={13} />Open thread
    </Button>
    {problem && <span role="alert" className="text-xs text-danger">{problem}</span>}
  </>;
}

/** The request page's line. An opened request older than its project's newest is asked about once. */
export function SlackOriginLine({ work, className = "" }: { work: string | null | undefined; className?: string }) {
  const [, store] = useStore();
  const origin = useOrigin(work);
  useEffect(() => { if (work) void store.slack.request(work); }, [store, work]);
  if (!origin) return null;
  return (
    <div className={`flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-secondary ${className}`}>
      <SlackIcon origin={origin} />
      <span className="text-fg">{originLabel(origin)}</span>
      <span>{ORIGIN_NOTE}</span>
      <OpenThread origin={origin} />
    </div>
  );
}
