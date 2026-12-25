// Made-up answers for the setup preview (onboarding.html). Nothing is installed, sent or saved.
import { AGENT_REGISTRY } from "../../model/agentRegistry.ts";
import { formRefusal } from "../../signInStore.ts";
import type { SetupAgent, SetupAgentState, SetupModel } from "../../ui/onboarding/setup.ts";
import type { SignInPorts } from "../../ui/onboarding/SignInForm.tsx";

const EFFORTS = [{ id: "", name: "Default" }, { id: "low", name: "Low" }, { id: "medium", name: "Medium" }, { id: "high", name: "High" }, { id: "max", name: "Max" }];
const model = (id: string, name: string, efforts = true): SetupModel => ({ id, name, efforts: efforts ? EFFORTS : [] });
const own = (name: string): SetupModel => ({ id: "", name: "Default", detail: `Whatever ${name} uses.`, efforts: [] });

const MODELS: Record<string, SetupModel[]> = {
  claudeCode: [{ id: "auto", name: "Auto", detail: "Picks a model for each step of the work.", efforts: [] }, model("opus", "Opus 5.6"), model("sonnet", "Sonnet 5.6"), model("fable", "Fable 5.2"), model("haiku", "Haiku 5.5")],
  codex: [own("Codex"), model("astra", "GPT-6.3-Astra", false), model("sol", "GPT-6.2-Sol", false)],
};
const HERE: Record<string, { version: string; state: SetupAgentState }> = {
  claudeCode: { version: "2.8.14", state: "ready" }, codex: { version: "0.171.0", state: "ready" }, gemini: { version: "0.31.2", state: "ready" }, cursor: { version: "2026.12.23", state: "ready" }, opencode: { version: "1.9.3", state: "signIn" },
};

export const AGENTS: SetupAgent[] = AGENT_REGISTRY.filter((entry) => HERE[entry.id]).map((entry) => ({
  id: entry.id, name: entry.name, ...HERE[entry.id]!, models: MODELS[entry.id] ?? [own(entry.name)],
})).sort((a, b) => rank(a) - rank(b));

function rank(agent: SetupAgent): number {
  const order = ["claudeCode", "codex", "gemini", "cursor", "opencode"].indexOf(agent.id);
  return order < 0 ? 9 : order;
}

export const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export const signIn: SignInPorts = {
  async password(email, password) {
    await wait(900);
    if (password === "wrong") return { kind: "refused", refusal: formRefusal("invalidCredentials", "That email and password don't match an account.") };
    return { kind: "signedIn", email };
  },
  async create(email) { await wait(900); return { kind: "confirm", email }; },
  googleOffered: true,
  cancelGoogle() {},
  async google() { await wait(1800); return { kind: "signedIn", email: "you@example.com" }; },
  async forgot() { return null; },
};
