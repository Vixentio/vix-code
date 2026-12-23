// Development only: a race of three agents on one request (`?preview=race`, model/race.ts). Rust's request store
// answers it as `requests_restore` would: Claude, Codex and OpenCode ran the same words and finished. The README shows it, so
// they differ in approach and never in quality: all pass their checks, with changes of about one size. Compare opens on
// load (&stage=compare, the default); &stage=pick asks to keep Codex; &stage=picked has kept it (the others freed with
// their changes saved as a patch) and shows Review; &stage=running has OpenCode still working (Compare waits);
// &stage=new is New request with Race 3 agents chosen. Nothing here runs anything.

import type { Store } from "../store.ts";
import { newThread, type ChatItem, type Thread } from "../model/thread.ts";
import { newRequest, type Lane, type Request } from "../model/request.ts";

const REQUEST = "9c3e1a20-4b5d-4e6f-8a7b-8c9d0e1f2a01";
const LANES = [
  { id: "race-1", thread: "6e2f8b51-1c9d-4d2b-8a4f-7b3c8d9e0f11", name: "Claude", agent: "claudeCode", model: "claude-sonnet-5-5" },
  { id: "race-2", thread: "6e2f8b51-1c9d-4d2b-8a4f-7b3c8d9e0f12", name: "Codex", agent: "codex", model: "gpt-6.3-astra" },
  { id: "race-3", thread: "6e2f8b51-1c9d-4d2b-8a4f-7b3c8d9e0f13", name: "OpenCode", agent: "opencode", model: null },
] as const;
const WORDS = "The checkout button stays disabled after a declined card. Bring it back once the error shows, and add a test.";

const stage = () => new URLSearchParams(location.search).get("stage") ?? "compare";
const minutes = (n: number) => Date.now() - n * 60_000;
const info = (task: string, status: string, files: number, added: number, removed: number, model: string | null) =>
  ({ task, title: "Re-enable Pay after a declined card", state: status === "applying" ? "executing" : "readyForReview", status, attention: null, isDraft: false, failure: null,
    files, added, removed, model, plan: null });

const unified = (path: string, lines: string[]) => {
  const count = (other: string) => lines.filter((line) => !line.startsWith(other)).length;
  return `--- a/${path}\n+++ b/${path}\n@@ -12,${count("+")} +12,${count("-")} @@\n${lines.join("\n")}\n`;
};
const FILES: Record<string, { path: string; change: string; added: number; removed: number; diff: string }[]> = {
  [LANES[0].thread]: [
    { path: "src/checkout/PayButton.tsx", change: "modified", added: 2, removed: 1, diff: unified("src/checkout/PayButton.tsx", [
      " export function PayButton({ status, onPay }: Props) {", "-  const disabled = status !== \"idle\"", "+  // A declined card is an error the person can fix.",
      "+  const disabled = status === \"paying\"", "   return <Button disabled={disabled} onClick={onPay}>Pay</Button>", " }"]) },
    { path: "src/checkout/PayButton.test.tsx", change: "created", added: 19, removed: 0, diff: unified("src/checkout/PayButton.test.tsx", [
      "+test(\"Pay is enabled again after a declined card\", async () => {", "+  render(<PayButton status=\"declined\" onPay={vi.fn()} />)",
      "+  expect(screen.getByRole(\"button\", { name: \"Pay\" })).toBeEnabled()", "+})"]) },
  ],
  [LANES[1].thread]: [
    { path: "src/checkout/PayButton.tsx", change: "modified", added: 1, removed: 1, diff: unified("src/checkout/PayButton.tsx", [
      " export function PayButton({ status, onPay }: Props) {", "-  const disabled = status !== \"idle\"", "+  const disabled = !isReady(status)",
      "   return <Button disabled={disabled} onClick={onPay}>Pay</Button>", " }"]) },
    { path: "src/checkout/useCheckout.ts", change: "modified", added: 4, removed: 1, diff: unified("src/checkout/useCheckout.ts", [
      "+export const isReady = (status: Status) =>", "+  status === \"idle\" || status === \"declined\"", "   } catch (error) {", "-    setStatus(\"failed\")",
      "+    setStatus(isDecline(error) ? \"declined\" : \"failed\")", "   }"]) },
    { path: "src/checkout/useCheckout.test.tsx", change: "created", added: 17, removed: 0, diff: unified("src/checkout/useCheckout.test.tsx", [
      "+it(\"re-enables Pay when the card is declined\", async () => {", "+  const { result } = renderHook(() => useCheckout(declinedCard))",
      "+  await act(() => result.current.pay())", "+  expect(isReady(result.current.status)).toBe(true)", "+})"]) },
  ],
  [LANES[2].thread]: [
    { path: "src/checkout/PayButton.tsx", change: "modified", added: 3, removed: 2, diff: unified("src/checkout/PayButton.tsx", [
      "-export function PayButton({ status, onPay }: Props) {", "-  const disabled = status !== \"idle\"", "+export function PayButton({ status, error, onPay }: Props) {", "+  const canRetry = error?.kind === \"declined\"",
      "+  const disabled = status !== \"idle\" && !canRetry", "   return <Button disabled={disabled} onClick={onPay}>Pay</Button>", " }"]) },
    { path: "src/checkout/CheckoutPage.tsx", change: "modified", added: 1, removed: 1, diff: unified("src/checkout/CheckoutPage.tsx", [
      "-  <PayButton status={status} onPay={pay} />", "+  <PayButton status={status} error={error} onPay={pay} />"]) },
    { path: "src/checkout/CheckoutPage.test.tsx", change: "created", added: 17, removed: 0, diff: unified("src/checkout/CheckoutPage.test.tsx", [
      "+test(\"a declined card can be paid again\", async () => {", "+  render(<CheckoutPage card={declinedCard} />)",
      "+  await userEvent.click(screen.getByText(\"Pay\"))", "+  expect(screen.getByText(\"Pay\")).toBeEnabled()", "+})"]) },
  ],
};
const TOKENS: Record<string, { inputTokens: number; outputTokens: number; cacheReadTokens: number }> = {
  [LANES[0].thread]: { inputTokens: 48_200, outputTokens: 5_900, cacheReadTokens: 204_400 },
  [LANES[1].thread]: { inputTokens: 51_600, outputTokens: 5_600, cacheReadTokens: 198_100 },
  [LANES[2].thread]: { inputTokens: 49_700, outputTokens: 5_800, cacheReadTokens: 201_300 },
};

const ITEMS: Record<string, ChatItem[]> = {
  [LANES[0].thread]: [
    { kind: "agent", id: "c1", text: "The button reads any status but idle as busy. I’ll keep it disabled only while paying, and add a test." },
    { kind: "tool", id: "c2", summary: "Edit src/checkout/PayButton.tsx", allowed: true, succeeded: true },
    { kind: "tool", id: "c3", summary: "Run `pnpm vitest run checkout`", allowed: true, succeeded: true },
    { kind: "tool", id: "c4", summary: "Run `pnpm lint`", allowed: true, succeeded: true },
    { kind: "agent", id: "c5", text: "Pay comes back after a decline. The new test and the lint pass." },
  ],
  [LANES[1].thread]: [
    { kind: "agent", id: "x1", text: "A decline is reported as a plain failure. I’ll tell them apart in the hook and let the button follow." },
    { kind: "tool", id: "x2", summary: "Edit src/checkout/useCheckout.ts", allowed: true, succeeded: true },
    { kind: "tool", id: "x3", summary: "Run `pnpm test`", allowed: true, succeeded: true },
    { kind: "tool", id: "x4", summary: "Run `pnpm typecheck`", allowed: true, succeeded: true },
    { kind: "agent", id: "x5", text: "Declines now have their own status and Pay is enabled for them. Tests and the type check pass." },
  ],
  [LANES[2].thread]: [
    { kind: "agent", id: "o1", text: "The page already knows why a payment failed. I’ll pass that to the button so a decline can be tried again." },
    { kind: "tool", id: "o2", summary: "Edit src/checkout/PayButton.tsx", allowed: true, succeeded: true },
    { kind: "tool", id: "o3", summary: "Run `pnpm test checkout`", allowed: true, succeeded: true },
    { kind: "tool", id: "o4", summary: "Run `pnpm typecheck`", allowed: true, succeeded: true },
    { kind: "agent", id: "o5", text: "Pay can be pressed again after a decline. The tests and the type check pass." },
  ],
};

function fixture() {
  const running = stage() === "running";
  const lanes: Lane[] = LANES.map((spec, index) => {
    const files = FILES[spec.thread]!;
    const working = running && index === 2;
    const task = info(`k${index}`, working ? "applying" : "needsReview", files.length, files.reduce((n, f) => n + f.added, 0), files.reduce((n, f) => n + f.removed, 0), spec.model);
    const base: Thread = newThread(spec.thread, "p-web", "acme-web", WORDS, minutes(18));
    return {
      id: spec.id, threadId: spec.thread, name: spec.name, responsibility: "implement", writes: true, brief: WORDS, dependsOn: [], dependsOnLaneIds: [], areas: [],
      started: true, ...(spec.agent !== "claudeCode" ? { agent: spec.agent } : {}), ...(spec.model ? { model: spec.model } : {}),
      thread: { ...base, task, updatedAt: minutes(3), items: [...base.items, ...ITEMS[spec.thread]!], written: [] },
    };
  });
  const request: Request = { ...newRequest(REQUEST, "p-web", "acme-web", WORDS, minutes(18)), phase: "active", followed: LANES[0].thread, lanes, race: { lanes: 3 } };
  const live = (spec: typeof LANES[number], index: number) => ({
    status: "live", lane: { thread: spec.thread, project: { id: "p-web", name: "acme-web" }, task: `k${index}`, agentName: spec.name, mode: "auto",
      createdAt: new Date(minutes(18)).toISOString(), state: lanes[index]!.thread!.task, stoppedByRestart: false, agent: spec.agent },
  });
  return {
    saved: { version: 1, requests: [request], layouts: {}, selected: REQUEST },
    lanes: Object.fromEntries(LANES.map((spec, index) => [spec.thread, live(spec, index)])),
    orphans: [], setAside: false, engine: true,
  };
}

/** The race scenario's commands, or undefined for any other. */
export function previewRace(command: string, args: Record<string, unknown>): unknown {
  const thread = String(args.thread ?? "");
  switch (command) {
    case "requests_restore": return fixture();
    case "requests_save": return undefined;
    case "thread_usage": {
      const tokens = TOKENS[thread];
      return { thread, turns: 1, activeMs: 6 * 60_000, invocations: [], ...(tokens ?? {}) };
    }
    case "workspace_free": return { patch: true, bytes: 2048 };
    case "thread_diff":
    case "thread_file_diff": {
      const files = FILES[thread];
      if (!files) throw { reason: "threadNotFound", message: "That thread isn't running here." };
      if (command === "thread_diff") return { thread, files: files.map(({ diff: _, ...file }) => file), truncated: false };
      const file = files.find((f) => f.path === args.path) ?? files[0]!;
      return { path: file.path, diff: file.diff, added: file.added, removed: file.removed };
    }
    default: return undefined;
  }
}

export const RACE_COMMANDS = ["requests_restore", "requests_save", "thread_usage", "workspace_free", "thread_diff", "thread_file_diff"];

const click = (selector: string, text: string) => {
  const found = [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent?.trim().includes(text));
  found?.click();
  return !!found;
};

/** Opens Compare (or the stage asked for) once the restored race is in the store. */
export function seedRace(store: Store) {
  const word = stage();
  if (word === "new") {
    store.show({ kind: "new" });
    let tries = 0;
    const timer = setInterval(() => {
      if (++tries > 40) return clearInterval(timer);
      if (click('[aria-label="Agents in the race"] button', "Add an agent")) return clearInterval(timer);
      click('[role="menuitem"]', "Race several agents");
    }, 150);
    return;
  }
  let tries = 0;
  const timer = setInterval(() => {
    if (++tries > 40) return clearInterval(timer);
    if (!store.get().requests[REQUEST]) return;
    clearInterval(timer);
    store.show({ kind: "thread", id: REQUEST });
    void store.review(REQUEST);
    if (word === "pick" || word === "picked") {
      setTimeout(() => {
        click("button", "Keep Codex");
        if (word === "picked") setTimeout(() => click('[aria-label="Keep one agent\'s changes"] button', "Keep Codex"), 300);
      }, 900);
    }
  }, 150);
}
