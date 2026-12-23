// Development only: more agents, a lane's model and options mid-chat, sign-ins and usage limits, by address.
//   &runtime=options    the followed lane on Claude Opus with high effort and thinking, its options menu open
//   &runtime=limit      the followed lane stopped on its agent's usage limit, which the agent said resets in two hours
//                       (it waits for the lane to finish: on ?preview=threads add &finished=1)
//                       (&scheduled=1: Resume at … already chosen; &reset=none: the agent gave no time)
//   &runtime=signedout  the followed lane failed: its agent isn't signed in
//   &runtime=nocredit   the followed lane failed: the model's provider says the account has no credit left
//   &answered=deepseek/deepseek-flash   the model a finished turn's line names
//   &opencode=2         OpenCode 2, whose usual sign-in isn't used here (&signins=empty: one added and still empty; &signins=one: signed in)
//   &runtime=switched   the followed lane went on with the next sign-in after a usage limit
//   &runtime=signin&tab=terminal   the lane's terminal + menu with "Sign in to Codex · Personal" and OpenCode · Work
//   &page=new&runtime=start        a new request's effort menu beside its agent and model
//   settings&section=accounts   Settings › AI accounts with sign-ins for Codex, Gemini CLI and OpenCode
//                               (&signins=open: Claude Code's unfolded)
//   &clouds=listed|checked|add|error  Claude Code with a company's Amazon Bedrock and Google Vertex AI: not checked yet, each
//                               way a check can end, the add form filled in, and a name the core refuses
//   &gateways=listed|checked|add|other|local|error|replace  Claude Code through OpenRouter and a company's own gateway: not
//                               checked yet, each way a check can end, the two add forms filled in, one on this computer,
//                               an address the core refuses, and a token being replaced
// Rust's answers are mocked here: `agents_profiles` and its changes, and `thread_configure`.

import { isThisComputer, OPENROUTER, type GatewayNames } from "../model/laneOptions.ts";
import type { Store } from "../store.ts";

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const params = () => new URLSearchParams(location.search);

export const WORK = "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f";
const HOME = "1b2c3d4e-5f60-4a1b-9c2d-3e4f5a6b7c8d";

interface PreviewProfile {
  id: string;
  name?: string;
  signedIn: boolean;
  sameAccountAs?: string;
  provider?: { kind: string; region: string; name: string; signIn: string } | { kind: "gateway"; address: string; models: { small: string; middle: string; large: string }; hasToken: boolean };
  check?: { state: string; message: string; at: number };
}
let profiles: { agent: string; profiles: PreviewProfile[] }[] = [
  { agent: "claudeCode", profiles: [{ id: "default", signedIn: true }, { id: WORK, name: "Work", signedIn: true },
    { id: HOME, name: "Work, second laptop", signedIn: true, sameAccountAs: WORK }] },
  { agent: "codex", profiles: [{ id: "default", signedIn: true }, { id: WORK, name: "Work", signedIn: true }, { id: HOME, name: "Personal", signedIn: false }] },
  { agent: "gemini", profiles: [{ id: "default", signedIn: true }] },
  { agent: "opencode", profiles: params().get("opencode") === "2" ? [{ id: "default", signedIn: false }, ...(params().get("signins") === "empty" ? [{ id: WORK, name: "For Vix Code", signedIn: false }] : params().get("signins") === "one" ? [{ id: WORK, name: "Vix Code", signedIn: true }] : [])]
    : [{ id: "default", signedIn: true }, { id: WORK, name: "Work", signedIn: false }] },
];
/** A made-up sign-in in the preview's terminal went well. */
export const previewSignedIn = (agent: string, id: string) => {
  profiles = profiles.map((list) => list.agent !== agent ? list : { ...list, profiles: list.profiles.map((profile) => profile.id === id ? { ...profile, signedIn: true } : profile) });
};

const signInOf = (kind: string, name: string) => kind === "bedrock" ? `aws sso login --profile ${name}` : "gcloud auth application-default login";
const cloudProfile = (id: string, name: string, kind: string, region: string, account: string, state?: string, message = ""): PreviewProfile => ({
  id, name, signedIn: state === "ready", provider: { kind, region, name: account, signIn: signInOf(kind, account) },
  ...(state ? { check: { state, message, at: Date.now() } } : {}),
});
const cloudWord = params().get("clouds");
if (cloudWord) {
  const checked = cloudWord === "checked";
  const bedrock = (n: number, name: string, account: string, state?: string, message?: string) =>
    cloudProfile(`8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e6${n}`, name, "bedrock", "eu-west-1", account, checked ? state : undefined, message);
  profiles[0] = { agent: "claudeCode", profiles: [
    bedrock(0, "Acme", "acme-dev", "ready"),
    { id: "default", signedIn: true },
    cloudProfile(HOME, "Acme research", "vertex", "global", "acme-research", checked ? "signIn" : undefined,
      "Claude Code couldn’t use your Google Vertex AI credentials. Sign in with gcloud auth application-default login in a terminal, then check again."),
    ...(checked ? [
      bedrock(1, "Acme staging", "acme-staging", "refused", "Amazon Bedrock refused this account. Ask whoever manages it for access to Claude in eu-west-1, then check again."),
      bedrock(2, "Acme data", "acme-data", "model", "You’re signed in, but Amazon Bedrock has no Haiku 5.5 for this account in eu-west-1. Another model may work: choose one when you start a request."),
    ] : []),
  ] };
}

const gatewayWord = params().get("gateways");
const gatewayProfile = (id: string, name: string, names: GatewayNames, state?: string, message = "", hasToken = true): PreviewProfile => ({
  id, name, signedIn: state === "ready", provider: { kind: "gateway", address: names.address, models: { small: names.small, middle: names.middle, large: names.large }, hasToken },
  ...(state ? { check: { state, message, at: Date.now() } } : {}),
});
const ACME: GatewayNames = { address: "https://gateway.acme.com/claude", small: "team/claude-small", middle: "team/claude-middle", large: "team/claude-large" };
if (gatewayWord) {
  const checked = gatewayWord === "checked";
  const id = (n: number) => `8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e7${n}`;
  profiles[0] = { agent: "claudeCode", profiles: [
    gatewayProfile(id(0), "Side projects", OPENROUTER, checked ? "ready" : undefined, "OpenRouter took your token. The model names weren’t checked, so a wrong one shows on the first request."),
    { id: "default", signedIn: true },
    gatewayProfile(id(1), "Acme", ACME, checked ? "refused" : undefined, "gateway.acme.com didn’t take the token. Enter it again, or ask whoever runs the gateway."),
    ...(checked ? [
      gatewayProfile(id(2), "Acme staging", { ...ACME, address: "https://staging.acme.com" }, "failed", "staging.acme.com sends requests on to another address, so nothing more was sent. Enter that address instead."),
      gatewayProfile(id(3), "Old laptop", ACME, undefined, "", false),
    ] : []),
  ] };
}

const listOf = (agent: string) => profiles.find((entry) => entry.agent === agent) ?? { agent, profiles: [{ id: "default", signedIn: true }] };
const replace = (next: (typeof profiles)[number]) => {
  profiles = [...profiles.filter((entry) => entry.agent !== next.agent), next];
  return next;
};

/** What the engine says each agent takes besides its model (`laneOptionsV1`), as this engine answers. */
export const AGENT_OPTIONS: Record<string, { efforts: string[]; thinking: boolean; fast: boolean }> = {
  claudeCode: { efforts: ["low", "medium", "high", "xhigh", "max"], thinking: true, fast: true },
  codex: { efforts: ["low", "medium", "high"], thinking: false, fast: false },
  gemini: { efforts: [], thinking: false, fast: false },
  opencode: { efforts: [], thinking: false, fast: false },
};

/** Rust's answers for sign-ins and lane options, or undefined for any other command. */
export function previewAgentsRuntime(command: string, a: Record<string, unknown>): unknown {
  switch (command) {
    case "agents_profiles":
      return { agents: profiles };
    case "agents_add_profile": {
      const list = listOf(String(a.agent));
      const cloud = a.provider as { kind: string; region: string; name: string } | null;
      if (cloud?.kind === "bedrock" && !/^[a-z]+(-[a-z]+)+-[0-9]{1,2}$/i.test(cloud.region)) throw { reason: "invalidParams", message: "Enter an AWS region, such as us-east-1." };
      return replace({ ...list, profiles: [...list.profiles, cloud ? cloudProfile(crypto.randomUUID(), String(a.name), cloud.kind, cloud.region, cloud.name)
        : { id: crypto.randomUUID(), name: String(a.name), signedIn: false }] });
    }
    case "agents_add_gateway": {
      const list = listOf("claudeCode"), typed = a.gateway as GatewayNames;
      if (!/^https:/.test(typed.address) && !isThisComputer(typed.address)) throw { reason: "invalidInput", message: "The address has to start with https://. Only localhost and 127.0.0.1 may use http://." };
      return replace({ ...list, profiles: [...list.profiles, gatewayProfile(crypto.randomUUID(), String(a.name), typed)] });
    }
    case "agents_gateway_token": {
      const list = listOf("claudeCode");
      return replace({ ...list, profiles: list.profiles.map((profile) => profile.id === a.id && profile.provider?.kind === "gateway" && "address" in profile.provider
        ? { ...profile, signedIn: false, check: undefined, provider: { ...profile.provider, hasToken: true } } : profile) });
    }
    case "agents_check_profile": {
      const list = listOf("claudeCode");
      return later(900).then(() => replace({ ...list, profiles: list.profiles.map((profile) => profile.id === a.id
        ? { ...profile, signedIn: true, check: { state: "ready", message: "", at: Date.now() } } : profile) }));
    }
    case "agents_remove_profile": {
      const list = listOf(String(a.agent));
      return replace({ ...list, profiles: list.profiles.filter((profile) => profile.id !== a.id) });
    }
    case "agents_order_profiles": {
      const list = listOf(String(a.agent));
      const order = Array.isArray(a.order) ? a.order.map(String) : [];
      return replace({ ...list, profiles: order.flatMap((id) => list.profiles.filter((profile) => profile.id === id)) });
    }
    case "thread_configure": {
      const options = (a.options ?? {}) as Record<string, unknown>;
      return { thread: a.thread, model: a.model ?? null, effort: options.effort ?? null, thinking: options.thinking ?? null, fast: options.fast ?? null };
    }
    case "thread_usage": {
      const model = params().get("answered");
      return model ? { invocations: [{ step: "execute", model, startedAt: Date.now() - 3_600_000, durationMs: 7_200_000 }] } : undefined;
    }
    default:
      return undefined;
  }
}

function followedThread(store: Store): string | null {
  const { view, requests, threads } = store.get();
  if (view.kind !== "thread") return null;
  const thread = requests[view.id]?.followed;
  return thread && threads[thread] && !threads[thread]!.cloud ? thread : null;
}

async function until<T>(find: () => T | null | undefined, tries = 100): Promise<T | null> {
  for (let i = 0; i < tries; i += 1) {
    const found = find();
    if (found) return found;
    await later(50);
  }
  return null;
}

/** Claude Code's sign-ins, unfolded, and the add form when `adding`. */
async function unfold(adding: boolean) {
  (await until(() => document.querySelector<HTMLElement>("[data-setting='Claude Code'] button[aria-expanded=false]"), 200))?.click();
  if (adding) (await until(() => document.querySelector<HTMLElement>("[aria-label='Add a Claude Code sign-in']")))?.click();
}

/** `&gateways=add|other|local|error|replace`: a form with its fields filled in; the token is a made-up word. */
async function fillGateway(word: string) {
  await unfold(!["listed", "checked", "replace"].includes(word));
  if (word === "listed" || word === "checked") {
    (await until(() => document.querySelector("[aria-label='Claude Code sign-ins']"), 200))?.scrollIntoView({ block: "center" });
    return;
  }
  const type = (input: HTMLInputElement, text: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  if (word === "replace") {
    const button = await until(() => document.querySelector<HTMLElement>("[aria-label^='Replace the token of']"), 200);
    button?.click();
    const field = await until(() => document.querySelector<HTMLInputElement>("li input[type=password]"));
    if (field) type(field, "made-up-token");
    field?.scrollIntoView({ block: "center" });
    return;
  }
  const form = await until(() => document.querySelector<HTMLFormElement>("form:has([aria-label='Kind of Claude Code sign-in'])"), 200);
  if (!form) return;
  form.querySelectorAll<HTMLElement>("[role=radio]")[word === "add" ? 3 : 4]?.click();
  await until(() => form.querySelector("input[type=password]"));
  const names = word === "add" ? [] : [word === "local" ? "http://localhost:4000" : word === "error" ? "http://gateway.acme.com" : ACME.address];
  const words = [word === "add" ? "Side projects" : "Acme", ...names, "made-up-token", ...(word === "add" ? [] : [ACME.small, ACME.middle, ACME.large])];
  form.querySelectorAll("input").forEach((input, index) => { if (words[index]) type(input, words[index]); });
  form.scrollIntoView({ block: "center" });
  if (word !== "error") return;
  await later(100);
  form.requestSubmit();
}

/** `&clouds=add|error`: the add form with a cloud chosen and its names typed; `error` adds a region the core refuses. */
async function fillCloud(refused: boolean) {
  await unfold(true);
  const form = await until(() => document.querySelector<HTMLFormElement>("form:has([aria-label='Kind of Claude Code sign-in'])"), 200);
  if (!form) return;
  form.querySelectorAll<HTMLElement>("[role=radio]")[refused ? 1 : 2]?.click();
  await until(() => form.querySelectorAll("input").length === 3 || null);
  const words = refused ? ["Acme staging", "Ireland", "acme-staging"] : ["Acme research", "global", "acme-research"];
  form.querySelectorAll("input").forEach((input, index) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, words[index]);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  form.scrollIntoView({ block: "center" });
  if (!refused) return;
  await later(100);
  form.requestSubmit();
}

export async function seedAgentsRuntime(store: Store) {
  const runtime = params().get("runtime");
  if (gatewayWord) return fillGateway(gatewayWord);
  if (params().get("signins") === "open" || cloudWord === "listed" || cloudWord === "checked") return unfold(false);
  if (cloudWord === "add" || cloudWord === "error") return fillCloud(cloudWord === "error");
  if (!runtime) return;
  const open = async (selector: string) => {
    const trigger = await until(() => document.querySelector(selector), 200);
    trigger?.parentElement?.setAttribute("open", "");
  };
  if (runtime === "start") {
    // A new request's options beside its agent and model (`&page=new`).
    await open('summary[aria-label^="How hard"]');
    return;
  }
  const thread = await until(() => followedThread(store));
  if (!thread) return;
  if (runtime === "signin") {
    // The lane's terminal (`&tab=terminal`): + offers the sign-ins not signed in yet.
    await store.refreshProfiles();
    await open('summary[aria-label="New terminal tab"]');
    return;
  }
  // After the lane's own script has reached review.
  await until(() => ["needsReview", "complete"].includes(store.get().threads[thread]?.task?.status ?? "") || null, runtime === "options" ? 1 : 900);
  await later(300);
  const now = Date.now();
  const task = store.get().threads[thread]?.task;
  if (runtime === "options") {
    void store.configureLane(thread, { model: "claude-opus-5-5", effort: "high", thinking: true, fast: null });
    await later(300);
    document.querySelector<HTMLDetailsElement>('summary[aria-label^="How hard"]')?.parentElement?.setAttribute("open", "");
  }
  if (runtime === "signedout") {
    store.notification("thread.task", {
      thread, task: task?.task ?? "task", title: task?.title ?? null, state: "failed", status: "failed", at: now,
      failure: { code: "notSignedIn", message: "OpenCode isn't signed in here. Sign in to it in Settings › AI accounts, then try again." }, files: 0, added: 0, removed: 0, agent: "opencode",
    });
  }
  if (runtime === "nocredit") {
    store.notification("thread.task", {
      thread, task: task?.task ?? "task", title: task?.title ?? null, state: "failed", status: "failed", at: now,
      failure: { code: "noCredit", message: "DeepSeek says this account has no credit or quota left. Add credit there, or choose another model." }, files: 0, added: 0, removed: 0, agent: "opencode",
    });
  }
  if (runtime === "limit" || runtime === "switched") {
    if (runtime === "switched") store.notification("thread.profileSwitched", { thread, agent: "codex", from: "default", to: WORK, at: now - 90_000 });
    const resetsAt = params().get("reset") === "none" ? undefined : now + 2 * 3_600_000;
    store.notification("thread.task", {
      thread, task: task?.task ?? "task", title: task?.title ?? null, state: "failed", status: "failed", at: now,
      failure: { code: "usageLimited", message: "Codex reached its account's usage limit.", ...(resetsAt ? { resetsAt } : {}) },
      files: task?.files ?? 2, added: task?.added ?? 14, removed: task?.removed ?? 3, agent: "codex",
    });
    if (params().get("scheduled") === "1" && resetsAt) store.resumeAtReset(thread, resetsAt);
  }
}
