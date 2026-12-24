// The one read of the engine's usage the window shares: the Usage page's parts and a request's spending read the same answer
// (usageStore.ts), so a read either asks for serves both.

import { lanes as laneCalls, requests as savedRequests } from "../ipc.ts";
import { createUsage } from "../usageStore.ts";

export const usage = createUsage({ restoreRequests: savedRequests.restore, usage: laneCalls.usage, now: () => Date.now() });
