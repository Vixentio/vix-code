import { Select } from "@vixentio/ui";
import { ChevronDown } from "lucide-react";
import { useState } from "react";

import { attachOff, textOff } from "../model/attachments.ts";
import { followUpsHere, laneFeature } from "../model/engineFeatures.ts";
import { lanesNow, takesReply } from "../model/exchange.ts";
import { replyTo, stoppable } from "../model/finish.ts";
import { GUIDANCE_PICTURES } from "../model/guidancePictures.ts";
import { messageAll } from "../model/messageAll.ts";
import { laneStage, resumable, type Lane, type Request } from "../model/request.ts";
import { COMPOSER_CONTROL } from "./Composer.tsx";
import { TeamComposer } from "./TeamNotes.tsx";
import { Typing } from "./Team.tsx";
import { useStore } from "./useStore.ts";

const nameList = new Intl.ListFormat("en", { type: "conjunction" });
/** Vix Code picks who goes on: one agent with everyone's work, once all of them are done (model/finish.ts `replyTo`). */
const PICKS = "", EVERY = "every";

/** A request with several agents has one message box: Vix Code sees whom what's written concerns, unless the person picks one
 *  agent, or every agent, in it. Each agent's own box, with its model and its queue, is in its panel. */
export function RequestComposer({ request }: { request: Request }) {
  const [{ engine, drafts }, store] = useStore();
  const [to, setTo] = useState(PICKS);
  // After a send that reached only some, the next one goes to those it missed.
  const [missed, setMissed] = useState<string[]>([]);
  // Agents of earlier messages have their own box in the panel: what's written here is about what goes on now.
  const now = new Set(lanesNow(request));
  const gets = messageAll(request, followUpsHere(engine), laneFeature(engine, "plans2")).gets.filter((lane) => now.has(lane));
  // Once everything is done, it's the next thing the person asks for: Vix Code sees who does it.
  const next = takesReply(request);
  const picks = next ? null : replyTo(request, laneFeature(engine, "finishedApp"));
  // While several work, Vix Code sees whom it concerns (store.ts `write`), unless the person says who gets it.
  const sees = to === PICKS && picks === "all";
  const chosen = to;
  const one = chosen === PICKS && picks !== "all" ? picks : undefined;
  const picked = one ?? gets.find((lane) => lane.threadId === chosen);
  const left = gets.filter((lane) => missed.includes(lane.threadId));
  const target: Lane[] = picked ? [picked] : one === null ? [] : left.length ? left : gets;
  const cloud = target.some((lane) => lane.thread?.cloud);
  const off = target.map((lane) => attachOff({ cloud: false, engine: engine.features?.attachments, resumable: resumable(lane) })).find(Boolean) ?? null;
  const atPlan = target.length > 0 && target.every((lane) => lane.thread?.task?.attention === "planApproval");
  const takes = next || gets.length > 0;
  // One that is starting takes the next message in a moment: what is being written stays under the person's hands.
  const soon = !takes && lanesNow(request).some((lane) => ["running", "waiting", "ready"].includes(laneStage(lane, request.lanes)));
  const word = one !== undefined || (sees && !left.length) ? "Vix Code" : picked?.name ?? (left.length ? nameList.format(left.map((lane) => lane.name)) : "Every agent");
  return (
    <>
      <Typing />
      {left.length > 0 && <p role="alert" className="mb-2 px-3.5 text-xs text-danger">It didn’t reach {nameList.format(left.map((lane) => lane.name))}. Send again to try {left.length === 1 ? "it" : "them"} once more.</p>}
      <TeamComposer
        work={request.cloud?.work ?? request.id}
        fieldLabel={one !== undefined || sees ? "Message to Vix Code" : picked ? `Message to ${picked.name}` : "Message to every agent"}
        onTyping={(typing) => store.typing(request.cloud?.work ?? request.id, typing)}
        draft={{ text: drafts[request.id]?.[request.id] ?? "", edit: (text) => store.editDraft(request.id, request.id, text) }}
        runOn={null}
        placeholder={atPlan ? `Ask for a change to ${target.length === 1 ? "the plan" : "their plans"}` : takes || soon ? "Reply, or ask for a change" : "No agent takes a message now"}
        disabled={!takes}
        writable={soon}
        stop={request.phase === "planning" ? { label: "Cancel", act: () => store.cancelRequest(request.id) } : stoppable(request) ? { label: "Stop. What was made stays.", act: () => void store.stopAll(request.id) } : undefined}
        mode={request.cloud ? undefined : request.mode}
        attach={cloud ? { off: null, pictures: GUIDANCE_PICTURES } : { off, text: textOff(engine.features?.attachmentSecrets) }}
        agentControls={gets.length > 0 && (
          <Select label="Who it goes to" title="Who it goes to" value={one !== undefined || sees ? PICKS : picked ? chosen : EVERY} onChange={(next) => { setTo(next); setMissed([]); }} width="w-56"
            triggerClassName={COMPOSER_CONTROL} trigger={<><span className="max-w-40 truncate">{word}</span><ChevronDown size={12} aria-hidden /></>}
            options={[{ value: PICKS, label: "Vix Code" }, { value: EVERY, label: "Every agent" }, ...gets.map((lane) => ({ value: lane.threadId, label: lane.name }))]} />
        )}
        onSend={async (text, attachments) => {
          if (one === null) {
            if (next) return store.reply(request.id, text, attachments);
            await store.writesMore(request.id);
            return store.apps.goOn(request.id, text, attachments);
          }
          const threads = target.map((lane) => lane.threadId);
          if (!sees && target === gets) await store.writesMore(request.id);
          // What every agent is told, the ones that haven't started read when they do.
          const failed = target === gets ? await (sees ? store.write(request.id, text, attachments) : store.tellAll(request.id, text, threads, attachments))
            : (await Promise.all(threads.map(async (thread) => await store.say(thread, text, attachments) ? [] : [thread]))).flat();
          setMissed(failed.length < target.length ? failed : []);
          return !failed.length;
        }}
      />
    </>
  );
}
