// Run, beside Copy on a shell block of an agent's message: the command runs in that agent's copy of the project, in the
// lane's own terminal, which comes on screen. The person's click is the approval: what runs is the text shown.

import { Play } from "lucide-react";

import { shellBlock } from "../model/shellBlock.ts";
import { laneView } from "../terminal/laneView.ts";
import { terminalSessions } from "../terminal/live.ts";
import { terminalScreen } from "../terminal/screen.ts";
import type { CodeAction } from "./Markdown.tsx";
import { rightPanel } from "./rightPanel.ts";
import { CLOUD_HOST, laneFacts } from "./selectors.ts";
import { useStore } from "./useStore.ts";

/** The action for one lane's messages. */
export const runAction = (lane: string): CodeAction => (lang, value) => {
  const command = shellBlock(lang, value);
  return command === null ? null : <RunInTerminal lane={lane} command={command} />;
};

function RunInTerminal({ lane, command }: { lane: string; command: string }) {
  const [state] = useStore();
  const thread = state.threads[lane];
  // Only a lane on this computer has a terminal of its own.
  if (!thread?.task || laneFacts(thread).host === CLOUD_HOST) return null;
  const run = () => {
    laneView.setTab(lane, "Terminal");
    rightPanel.open(lane);
    const { cols, rows } = terminalScreen.opening();
    void terminalSessions.runCommand(lane, cols, rows, command);
  };
  return <button type="button" className="md-copy" title="Run in the terminal" onClick={run}><Play aria-hidden size={12} />Run</button>;
}
