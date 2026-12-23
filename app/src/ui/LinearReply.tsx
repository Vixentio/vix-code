// The Linear issue a request came from, once the request has a result: Comment on ENG-12…. It opens the exact words and
// the issue's address; the words can always be copied and the issue opened in Linear, and Post comment is there once
// the person connected Linear for comments (model/linearReply.ts).

import { Button, Card } from "@vixentio/ui";
import { useWindow } from "@vixentio/ui/window";
import { CircleDot, Copy, ExternalLink, MessageSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { replyProblem, type PullState } from "../model/issueReply.ts";
import { linearAddress, LINEAR_WORDS, type LinearRef } from "../model/linearReply.ts";
import { useStore } from "./useStore.ts";

export function LinearReply({ id, issue, pullState, words }: { id: string; issue: LinearRef; pullState: PullState; words: string }) {
  const [state, store] = useStore();
  const win = useWindow();
  const { access, connecting, note, replies } = state.linearReplies;
  const reply = replies[id];
  const card = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const open = reply?.open ?? false;
  useEffect(() => {
    if (!open) return;
    card.current?.focus({ preventScroll: true });
    card.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  const { busy = null, now = null, unsure = false, failure = null, text = "", commented = false } = reply ?? {};
  const address = linearAddress(issue);
  const problem = replyProblem(text);
  const name = issue.key ?? "the issue";
  const ready = !!address && access === "ready";
  const actions = store.linearReplies;
  const copy = () => void win.navigator.clipboard?.writeText(text.trim()).then(() => setCopied(true));
  return (
    <>
      <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <p className="flex min-w-0 flex-1 basis-56 items-center gap-2">
          <CircleDot size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
          <span className="min-w-0 truncate" title={`${issue.key ?? ""} ${issue.title}`.trim()}>From Linear: {issue.key && <span className="font-mono">{issue.key} </span>}{issue.title}</span>
        </p>
        {!open && <div className="flex flex-wrap items-center gap-2">
          {commented && <span role="status">You commented</span>}
          {unsure && <span role="status">Not clear if it was posted</span>}
          <Button size="sm" title="Shows the words before anything is posted" onClick={() => { setCopied(false); void actions.show(id, pullState); }}>
            <MessageSquare size={12} aria-hidden />{commented ? "Comment again…" : `Comment on ${name}…`}
          </Button>
        </div>}
      </div>
      {open && (
        <div ref={card} tabIndex={-1} role="group" aria-label={`Comment on ${name}`} className="mt-2 outline-none"
          onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); actions.cancel(id); } }}>
          <Card>
            <p className="text-[13px] font-medium text-fg">Comment on {name}</p>
            {address && <p className="selectable mt-1 font-mono text-[11px] wrap-anywhere">{address}</p>}
            <textarea aria-label="The comment" rows={4} value={text} maxLength={20_000} disabled={busy === "sending" || unsure}
              className={`mt-3 ${words}`} onChange={(event) => { setCopied(false); actions.edit(id, event.target.value); }} />
            {!address && <p className="mt-2 leading-5">{LINEAR_WORDS.noPlace}</p>}
            {address && access === "off" && <p className="mt-2 leading-5">{LINEAR_WORDS.off}</p>}
            {address && access === "connect" && <p className="mt-2 leading-5">{LINEAR_WORDS.whatIsNew}</p>}
            {ready && <p className="mt-2 leading-5">{LINEAR_WORDS.asYou}{now?.open === false && " The issue is closed already."}{now?.open && pullState === "merged" && ` ${LINEAR_WORDS.state}`}</p>}
            {address && connecting === "waiting" && <p role="status" className="mt-2 leading-5">{LINEAR_WORDS.waiting}</p>}
            {address && note && <p role="status" className="mt-2 leading-5">{note}</p>}
            {problem && <p role="status" className="mt-2 text-warning">{problem}</p>}
            {failure && <p role="alert" className="mt-2 leading-5 text-danger">{failure}</p>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {address && access === "connect" ? (
                <Button variant="primary" disabled={connecting === "opening"} onClick={() => void actions.connect()}>{LINEAR_WORDS.connect}</Button>
              ) : address && !busy && (unsure || (!now && !!failure)) ? (
                <Button variant="primary" onClick={() => void actions.again(id)}>{access === "ready" ? "Read the issue again" : "Try again"}</Button>
              ) : address && access !== "off" && (
                <Button variant="primary" disabled={!!busy || !now || !!problem} onClick={() => void actions.post(id)}>
                  {busy === "sending" ? "Posting…" : busy ? "Reading the issue…" : "Post comment"}
                </Button>
              )}
              <Button disabled={!!problem} onClick={copy}><Copy size={12} aria-hidden />{copied ? "Copied" : "Copy the text"}</Button>
              {address && <Button onClick={() => actions.openIssue(id)}><ExternalLink size={12} aria-hidden />Open in Linear</Button>}
              <Button disabled={busy === "sending"} onClick={() => actions.cancel(id)}>{unsure ? "Close" : "Cancel"}</Button>
            </div>
            {ready && !busy && !unsure && (
              <p className="mt-3 flex flex-wrap items-center gap-2 text-fg-tertiary">Linear is connected for comments.
                <Button size="sm" onClick={() => void actions.disconnect()}>Disconnect</Button></p>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
