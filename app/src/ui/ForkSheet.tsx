// Fork from here (a turn's menu) and Continue with another agent (the lane's menu; the design's Reassign): one small
// sheet. A fork is a new request whose copy starts from that turn's checkpoint; it starts with its first message, so the
// message is required. The source lane stays as it is.

import { Button, DIALOG, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { GitFork } from "lucide-react";
import { useRef } from "react";

import { agentName, modeProblem, modelsForAgent, startModel } from "../model/agents.ts";
import { laneAgent } from "../model/request.ts";
import { THIS_HOST } from "../model/words.ts";
import { AgentPicker, ModelPicker, useAgents } from "./AgentPicker.tsx";
import { Composer } from "./Composer.tsx";
import { useDialogFocus } from "./dialogFocus.ts";
import { requestTitle } from "./selectors.ts";
import { shortcutText } from "./shortcuts.ts";
import { useStore } from "./useStore.ts";
import { voiceStore } from "../voiceStore.ts";

export function ForkSheet() {
  const [state] = useStore();
  // Only while it's open: the focus trap and the focus it gives back belong to one opening.
  return state.forking ? <Sheet /> : null;
}

function Sheet() {
  const [state, store] = useStore();
  const sheet = state.forking;
  const agents = useAgents(!!sheet);
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const source = sheet ? state.requests[sheet.request] : undefined;
  const lane = source?.lanes.find((item) => item.threadId === sheet?.source);
  if (!sheet || !source || !lane) return null;
  const where = sheet.turn === null ? "where it is now" : sheet.turn === 0 ? "its start" : `turn ${sheet.turn}`;
  const title = sheet.reassign ? "Continue with another agent" : `Fork from ${where}`;
  const options = modelsForAgent(sheet.agent, agents);
  const model = startModel(sheet.agent, sheet.model, agents) ?? "";
  const close = () => store.cancelFork();

  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="fork-title" aria-describedby="fork-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}
        className={`absolute top-[16vh] left-1/2 -translate-x-1/2 ${DIALOG} w-[min(560px,calc(100vw-48px))]`}>
        <p className="truncate text-xs text-fg-tertiary">{requestTitle(source)}</p>
        <h2 id="fork-title" className={`mt-1 ${SHEET_TITLE}`}>{title}</h2>
        <p id="fork-body" className={`mt-1.5 ${SHEET_TEXT}`}>
          A new request with its own copy of the project, as {sheet.turn === null ? "the lane is now" : `it was at ${where}`}, on {THIS_HOST.inSentence}.
          {" "}The agent starts fresh from those files and your message; this lane stays as it is.
        </p>
        <div className="mt-5">
          <Composer
            placeholder={sheet.reassign ? "Tell the agent how to continue…" : "What should the new request do from here?"}
            requestBox={false}
            disabled={sheet.busy}
            secondary
            sendButton={false}
            runOn={{ host: "local" }}
            draft={{ text: sheet.message, edit: (message) => store.editFork({ message }) }}
            agentControls={<>
              <AgentPicker value={sheet.agent} agents={agents} mode={sheet.mode} choose={(agent) => store.editFork({ agent, model: "" })} />
              <ModelPicker options={options} value={model} agent={sheet.agent} choose={(id) => store.editFork({ model: id })} />
            </>}
            mode={sheet.mode}
            chooseMode={(mode) => store.editFork({ mode })}
            onSend={async () => { await store.confirmFork(); return false; }}
          />
        </div>
        {sheet.agent !== laneAgent(lane) && (
          <p className="mt-2 text-xs text-fg-secondary">{agentName(sheet.agent, agents)} gets the request, its plan and what was done so far; no transcript is copied.</p>
        )}
        {modeProblem(sheet.agent, sheet.mode, agents) && <p className="mt-2 text-xs text-fg-secondary">{modeProblem(sheet.agent, sheet.mode, agents)}</p>}
        {sheet.error && <p role="alert" className="mt-3 text-danger">{sheet.error}</p>}
        <div className={SHEET_ACTIONS}>
          <Button disabled={sheet.busy} onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={sheet.busy || !sheet.message.trim() || !!modeProblem(sheet.agent, sheet.mode, agents)} onClick={() => { voiceStore.finish(); void store.confirmFork(); }}>
            <GitFork size={13} />{sheet.busy ? "Making the copy…" : sheet.reassign ? "Continue" : "Fork"}
            {!sheet.busy && <kbd aria-hidden>{shortcutText("send")}</kbd>}
          </Button>
        </div>
      </div>
    </div>
  );
}
