import type { Aside } from "../model/asides.ts";
import { SentAttachments } from "./Attachments.tsx";
import { COPYABLE, CopyMessage } from "./CopyMessage.tsx";
import { LiveReply, useSpeaks } from "./LiveReply.tsx";
import { LongMessage } from "./LongMessage.tsx";
import { useAppeared, useArrivals } from "./motion.ts";
import { Words } from "./stream/Words.tsx";
import { Thinking } from "./Thinking.tsx";
import { PLANNING } from "./thinkingKind.ts";
import { Voice } from "./Voice.tsx";

/** What Vix Code says to a question asked beside the work (model/asides.ts): looked up, being written, or whole. */
export function AsideAnswer({ aside }: { aside: Aside }) {
  const speaks = useSpeaks(aside.id), fresh = useAppeared(!!aside.answer);
  if (aside.answer) return <div className={COPYABLE}><Words id={aside.id} text={aside.answer} fresh={fresh} /><CopyMessage text={aside.answer} /></div>;
  return speaks ? <LiveReply of={aside.id} /> : <Thinking label={PLANNING.thinking} />;
}

/** The question itself, in the person's words. */
export function AsideQuestion({ aside }: { aside: Aside }) {
  // Its pictures are kept with one who got them.
  const thread = aside.to?.find(({ state }) => state !== "missed")?.thread;
  return <>
    <Voice you at={aside.at} />
    {thread && aside.attachments && <SentAttachments items={aside.attachments} thread={thread} />}
    <LongMessage id={`aside:${aside.id}`}><p className="selectable talk-words whitespace-pre-wrap">{aside.question}</p></LongMessage>
    <CopyMessage text={aside.question} />
  </>;
}

/** Questions and their answers under what they were asked about, in the order they were asked. */
export function Asides({ asides }: { asides: readonly Aside[] }) {
  const arrived = useArrivals();
  return <>{asides.flatMap((aside) => [
    <li key={aside.id} className={`message ${COPYABLE} ${arrived(aside.id) ? "animate-vx-enter" : ""}`}><AsideQuestion aside={aside} /></li>,
    <li key={`${aside.id}:answer`} className="message"><Voice /><AsideAnswer aside={aside} /></li>,
  ])}</>;
}
