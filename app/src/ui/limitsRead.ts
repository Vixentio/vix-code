// The window's one read of the agents' own limits (limitsStore.ts), shared by the status bar, Usage and Settings › AI accounts.

import { agents } from "../ipc.ts";
import { createLimits } from "../limitsStore.ts";

export const limits = createLimits({ limits: agents.limits, now: () => Date.now() });
