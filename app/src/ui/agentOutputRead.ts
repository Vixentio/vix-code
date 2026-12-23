// The window's reads of its lanes' agent output (agentOutputStore.ts), for the Raw view.

import { createAgentOutput } from "../agentOutputStore.ts";
import { laneOutput } from "../ipc.ts";

export const agentOutput = createAgentOutput({
  read: laneOutput,
  every: 1_000,
  schedule: (run, ms) => window.setTimeout(run, ms),
  cancel: (handle) => window.clearTimeout(handle as number),
});
