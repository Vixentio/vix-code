// Development only: what the app learns from this computer's own requests, over ?preview=restored.
// &learn=share    Share this session… on a finished request (&whole=1 the whole history, &code=1 its code, &noteam=1 no team)
// &learn=shared   the same request, already shared: how to take it back
// &learn=records  Settings › Projects: what happened to agents' results (&open=1 one agent's models and kinds)
// &learn=hint     New request with another agent chosen: the quiet line, and the lessons that go with it
// &learn=lesson   a published request with a correction; &learn=edited one whose change was taken back in part
// &learn=kept     the lesson kept, on its request; &learn=lessons  Settings › Projects' list, one of them a team's
// Every name, path and key here is made up.

import { LESSONS_KEY } from "../lessonStore.ts";
import type { AgentKind } from "../model/agents.ts";
import { newRequest, type Lane, type Request } from "../model/request.ts";
import { newThread, type ChatItem, type Thread } from "../model/thread.ts";
import type { Store } from "../store.ts";

const search = () => new URLSearchParams(location.search);
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const hours = (n: number) => Date.now() - n * 3_600_000;
const uuid = (n: number) => `7e000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SHARE = "11111111-1111-4111-8111-111111111111", PROJECT = "22222222-2222-4222-8222-222222222222";
const MAIN = uuid(1);
const CORRECTION = "Use the theme’s tokens, not hex colours. Then run the type check again.";
/** Made up, and in two parts so no scanner takes this file for a leak. */
const KEY = ["sk_test", "PreviewOnly000000000000"].join("_");

function saved(n: number, words: string, agent: AgentKind, items: ChatItem[], change: Partial<Request> = {}, usage?: { activeMs: number; costUSD: number | null; turns: number }): Request {
  const thread = uuid(100 + n), at = hours(n * 5);
  const base: Thread = newThread(thread, "p-web", "acme-web", words, at);
  const lane: Lane = {
    id: "main", threadId: thread, name: "Agent", responsibility: "implement", writes: true, brief: words, dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, agent,
    ...(usage ? { usage } : {}),
    thread: { ...base, agent, updatedAt: at + 900_000, items: [...base.items, ...items], written: [],
      task: { task: `k${n}`, title: words, state: "complete", status: "complete", attention: null, isDraft: false, failure: null, files: 3, added: 48, removed: 12, model: MODELS[agent]!, plan: null } },
  } as Lane;
  return { ...newRequest(uuid(n), "p-web", "acme-web", words, at), phase: "active", followed: thread, lanes: [lane], ...change };
}
const MODELS: Partial<Record<AgentKind, string>> = { claudeCode: "claude-sonnet-5-5", codex: "gpt-5.5-codex", gemini: "gemini-3-pro" } as never;
const published = (n: number, title: string): Partial<Request> => ({ publication: { status: "published", title, body: "", draft: false,
  pullRequest: { number: 400 + n, url: `https://github.com/acme/web/pull/${400 + n}`, branch: `vixentio/learn-${n}` } } as never });
const thrown: Partial<Request> = { archived: { at: hours(1), lanes: {} } };

function fixture() {
  const scene = search().get("learn");
  const thread = uuid(101);
  const history: ChatItem[] = [
    { kind: "agent", id: "a1", text: "The header reads its colours from three places. I’ll bring them into one component and keep the layout." },
    { kind: "tool", id: "s1", summary: "Read src/ui/Header.tsx", allowed: true, succeeded: true },
    { kind: "tool", id: "s2", summary: "Edit src/ui/Header.tsx", allowed: true, succeeded: true },
    { kind: "tool", id: "s3", summary: `Run NODE_ENV=staging pnpm preview --stripe-key ${KEY}`, allowed: true, succeeded: true },
    { kind: "agent", id: "a2", text: "The header is one component now. I read the old brand sheet at /Users/ada/Desktop/brand/colours.pdf for the exact values." },
    { kind: "turn", id: "n1", thread, number: 1 } as ChatItem,
    ...(scene === "edited" ? [] : [{ kind: "you", id: "y1", text: CORRECTION } as ChatItem,
      { kind: "tool", id: "s4", summary: "Edit src/ui/Header.tsx", allowed: true, succeeded: true } as ChatItem,
      { kind: "agent", id: "a3", text: "Every colour in the header now comes from the theme:\n\n- `Header.tsx` uses `surface.chrome` and `text.primary`\n- The logo keeps its own file\n- The type check and the header’s tests pass" } as ChatItem,
      { kind: "turn", id: "n2", thread, number: 2 } as ChatItem]),
  ];
  const main = saved(1, "Restyle the header so it matches the new brand", "claudeCode", history, published(1, "Restyle the header"), { activeMs: 412_000, costUSD: 0.62, turns: 2 });
  const requests = [main];
  const add = (agent: AgentKind, kept: number, not: number, cost: number | null) => {
    for (let i = 0; i < kept + not; i += 1) {
      const n = requests.length + 1;
      requests.push(saved(n, `${["Empty state for the orders table", "Keyboard focus on the date picker", "Round VAT like the invoices", "Filter tests for reports"][n % 4]!} ${n}`, agent,
        [{ kind: "agent", id: `x${n}`, text: "Done." }, { kind: "turn", id: `t${n}`, thread: uuid(100 + n), number: 1 } as ChatItem, ...(i % 3 === 1 ? [{ kind: "you", id: `z${n}`, text: "Try the other table too" } as ChatItem] : [])],
        i < kept ? published(n, "Change") : thrown, i % 4 === 3 ? undefined : { activeMs: 190_000 + n * 21_000, costUSD: cost, turns: 1 }));
    }
  };
  add("codex", 7, 2, null);
  add("claudeCode", 2, 4, 0.48);
  add("gemini", 1, 1, 0.09);
  return {
    saved: { version: 1, requests, layouts: {}, selected: MAIN },
    lanes: Object.fromEntries(requests.map((request) => [request.lanes[0]!.threadId, { status: "live", lane: { thread: request.lanes[0]!.threadId,
      project: { id: "p-web", name: "acme-web" }, task: request.lanes[0]!.thread!.task!.task, agentName: "Agent", agent: request.lanes[0]!.agent, mode: "auto",
      createdAt: new Date(request.createdAt).toISOString(), state: request.lanes[0]!.thread!.task, stoppedByRestart: false } }])),
    orphans: [], setAside: false, engine: true,
  };
}

const DIFF = `--- a/src/ui/Header.tsx\n+++ b/src/ui/Header.tsx\n@@ -4,3 +4,3 @@\n export function Header() {\n-  return <header style={{ background: "#101820" }}>\n+  return <header className="bg-chrome text-primary">\n`;
const kept = (n: number, text: string, team = false) => ({ id: `lesson-${n}`, project: "p-web", request: uuid(n), text, at: hours(n),
  ...(team ? { team: { share: SHARE, project: PROJECT, item: "6c1d2e3f-4a5b-4c6d-8e7f-000000000001", title: "Acme" } } : {}) });

/** The scanner's file text by id: this preview's own is read for the made-up key, as the engine would. */
const files = new Map<string, string>();

export function previewLearn(command: string, args: unknown): unknown {
  const scene = search().get("learn");
  if (!scene) return undefined;
  const params = (args ?? {}) as Record<string, unknown>;
  switch (command) {
    case "requests_restore": return fixture();
    case "requests_save": return null;
    case "session_shares": return scene === "shared" ? [{ request: MAIN, share: SHARE, project: PROJECT, messages: 2, sent: 2, at: hours(2) }] : [];
    case "session_share": return { request: MAIN, share: SHARE, project: PROJECT, messages: (params.parts as string[]).length, sent: (params.parts as string[]).length, at: Date.now() };
    case "session_share_remove": return null;
    case "session_save": return true;
    case "attachment_add": {
      if (!(args instanceof Uint8Array)) return undefined;
      const id = `selection-${files.size}.txt`;
      files.set(id, new TextDecoder().decode(args));
      return { id, name: "selection.txt", size: args.length, kind: "file" };
    }
    case "attachment_check": return ((params.attachments ?? []) as { id: string }[]).flatMap(({ id }) => (files.get(id) ?? "").split("\n")
      .flatMap((line, i) => (line.includes(KEY) ? [{ file: id, kind: "stripe_key", confidence: "high", line: i + 1 }] : [])));
    case "thread_diff": return { thread: params.thread, files: [{ path: "src/ui/Header.tsx", change: "modified", added: 1, removed: 1 }], truncated: false };
    case "thread_file_diff": return { path: "src/ui/Header.tsx", diff: DIFF, added: 1, removed: 1 };
    case "pull_request_status": {
      const n = Number(String(params.url).split("/").at(-1)) - 400;
      return { state: "open", conflicts: false, review: n % 4 === 0 ? "changesRequested" : "approved", passing: 3, running: 0, skipped: 0, unknown: false, failures: [] };
    }
    default: return undefined;
  }
}

async function until<T>(find: () => T | null | undefined | false): Promise<T | null> {
  for (let i = 0; i < 100; i += 1) {
    const found = find();
    if (found) return found;
    await later(50);
  }
  return null;
}
const button = (name: string) => until(() => [...document.querySelectorAll<HTMLButtonElement>("button")].find((each) => (each.textContent ?? "").trim().startsWith(name)));

export async function seedLearn(store: Store) {
  const scene = search().get("learn");
  if (!scene) return;
  await until(() => store.get().loaded && store.get().requests[MAIN]);
  const lessons = scene === "lessons" ? [kept(1, "Use the theme’s tokens, not hex colours"), kept(6, "Tests sit next to the file they test"), kept(9, "Never add a dependency without asking", true)]
    : scene === "hint" ? [kept(1, "Use the theme’s tokens, not hex colours"), kept(6, "Tests sit next to the file they test")] : [];
  localStorage.setItem(LESSONS_KEY, JSON.stringify({ kept: lessons, answered: lessons.map((each) => each.request) }));
  store.lessons.load();
  if (scene === "edited") localStorage.setItem(`vix.reverts.${uuid(101)}`, JSON.stringify([{ path: "src/ui/Header.tsx", turn: 1, scope: "turn", hunk: 0 }]));
  if (scene === "hint") {
    store.show({ kind: "new" });
    (await button("The agent also gets"))?.click();
    return;
  }
  if (scene === "records" || scene === "lessons") {
    store.show({ kind: "settings", section: "projects" });
    const title = scene === "records" ? "What happened" : "Lessons";
    if (search().get("open") === "1") (await button("Codex"))?.click();
    await later(300);
    (await until(() => [...document.querySelectorAll("h2")].find((each) => each.textContent?.startsWith(title))))?.scrollIntoView({ block: "start" });
    return;
  }
  store.show({ kind: "thread", id: MAIN });
  if (scene === "kept") store.lessons.keep(MAIN, "Use the theme’s tokens, not hex colours");
  if (scene === "share" || scene === "shared") {
    await until(() => store.get().teamProjects.length);
    store.shares.open(MAIN);
    if (search().get("whole") === "1" || search().get("code") === "1") {
      await until(() => store.get().shares.sheet?.text);
      store.shares.choose({ whole: search().get("whole") === "1", code: search().get("code") === "1" });
    }
  }
}
