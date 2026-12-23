import { engine, lanes } from "./ipc.ts";
import { checkedText } from "./fileStore.ts";
import { commitPrompt } from "./model/files.ts";
import { parseSideActivity } from "./model/laneControls.ts";

const dismissed = new Set<string>();
const key = (request: string, number: number) => `vix.archiveOffer.${request}.${number}`;
export function rememberOffer(request: string, number: number) {
  const id = key(request, number);
  dismissed.add(id);
  try { globalThis.localStorage?.setItem(id, "1"); } catch { /* The session still remembers. */ }
}

export function showOffer(request: string, number: number) {
  const id = key(request, number);
  if (dismissed.has(id)) return false;
  try { return !globalThis.localStorage?.getItem(id); } catch { return true; }
}

// Side chat is read-only. A response can arrive before the RPC returns its id.
export async function suggest(thread: string, diffs: string[], port = {
  ask: lanes.side, listen: engine.onNotification, scan: checkedText,
}) {
  const prompt = commitPrompt(diffs);
  await port.scan(prompt);
  type Activity = NonNullable<ReturnType<typeof parseSideActivity>>;
  const pending: Activity[] = [];
  let id = "";
  let answer = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let accept: (event: Activity) => void;
  const result = new Promise<string>((resolve, reject) => {
    accept = event => {
      if (event.side !== id) return;
      if (event.kind === "message") answer = (answer + event.text).slice(0, 1000);
      else if (event.succeeded && answer.trim()) resolve(answer.trim());
      else reject(Error("The agent couldn’t suggest a message."));
    };
  });
  const stop = await port.listen((method, params) => {
    if (method !== "thread.sideActivity") return;
    const event = parseSideActivity(params);
    if (event?.thread !== thread) return;
    if (id) accept(event);
    else if (pending.length < 64) pending.push(event);
  });
  try {
    const start = await port.ask(thread, prompt) as { side?: string };
    if (!start.side) throw Error("Side chat couldn’t start.");
    id = start.side.toLowerCase();
    pending.forEach(accept!);
    return await Promise.race([result, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("The suggestion took too long.")), 90000);
    })]);
  } finally {
    clearTimeout(timer);
    stop();
  }
}
