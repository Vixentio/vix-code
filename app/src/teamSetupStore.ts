// Team setup's state: each team's prompts and open proposals, and each team project's variables and secrets' names, read and changed
// through `sharing` (Rust's checked forms, src-tauri/src/backend.rs). The server decides who may each time; a refusal
// reads in words beside what it was for. An older server without these actions answers `unknown_action`: that team's
// prompts and variables are left out (the composer offers none, Settings says the server doesn't have them yet). A
// secret's value passes through `setSecret` to the server and is never put in this state (model/teamSecrets.ts).

import type { AccountSummary } from "./ipc.ts";
import type { Sharing } from "./model/cloud.ts";
import {
  envNameProblem, envValueProblem, notOnServer, parseTeamEnv, parseTeamPrompts, promptProblem, promptWords, teamSetupWords,
  type PromptKind, type TeamEnv, type TeamPrompts,
} from "./model/teamSetup.ts";
import { cloudWords } from "./model/cloudWords.ts";
import { parseTeamSecrets, secretNameProblem, secretValueProblem, teamSecretWords, type TeamSecrets } from "./model/teamSecrets.ts";

/** A team's prompts read this recently aren't read again when Settings or the composer asks. */
export const SETUP_FRESH = 30_000;

export interface Problem { id: string; words: string }

export interface PromptsOfTeam {
  loading: boolean;
  loadedAt: number | null;
  prompts: TeamPrompts | null;
  failure: string | null;
  /** The server has no team prompts (an older Vixentio). */
  unavailable: boolean;
  /** The prompt or proposal (or "new") a control is working on. */
  pending: string | null;
  problem: Problem | null;
}

export interface EnvOfProject {
  loading: boolean;
  loadedAt: number | null;
  env: TeamEnv | null;
  failure: string | null;
  unavailable: boolean;
  /** The variable's name (or "new") a control is working on. */
  pending: string | null;
  problem: Problem | null;
}

export interface SecretsOfProject {
  loading: boolean;
  loadedAt: number | null;
  /** Names and who set them, never a value. */
  list: TeamSecrets | null;
  failure: string | null;
  unavailable: boolean;
  /** The secret's name a control is working on. */
  pending: string | null;
  problem: Problem | null;
}

export interface TeamSetupState {
  prompts: Record<string, PromptsOfTeam>;
  env: Record<string, EnvOfProject>;
  secrets: Record<string, SecretsOfProject>;
}

export const emptyTeamSetup: TeamSetupState = { prompts: {}, env: {}, secrets: {} };

const noPrompts: PromptsOfTeam = { loading: false, loadedAt: null, prompts: null, failure: null, unavailable: false, pending: null, problem: null };
const noEnv: EnvOfProject = { loading: false, loadedAt: null, env: null, failure: null, unavailable: false, pending: null, problem: null };
const noSecrets: SecretsOfProject = { loading: false, loadedAt: null, list: null, failure: null, unavailable: false, pending: null, problem: null };

export const envKey = (share: string, project: string) => `${share}:${project}`;

const words = (error: unknown) => teamSetupWords(error) ?? cloudWords(error);
const secretWords = (error: unknown) => teamSecretWords(error) ?? words(error);

/** A prompt as the editor holds it: a new one (`prompt` and `base` 0) or a change of one at its latest version. */
export interface PromptEdit { prompt: string | null; base: number; kind: PromptKind; name: string; body: string }

type Context = { teamSetup: TeamSetupState; account: AccountSummary | null };

export function createTeamSetup(
  ports: { sharing?: Sharing; newID(): string; now(): number },
  get: () => Context,
  patch: (change: Partial<TeamSetupState>) => void,
) {
  const team = (share: string) => get().teamSetup.prompts[share] ?? noPrompts;
  const putTeam = (share: string, change: Partial<PromptsOfTeam>) =>
    patch({ prompts: { ...get().teamSetup.prompts, [share]: { ...team(share), ...change } } });
  const project = (key: string) => get().teamSetup.env[key] ?? noEnv;
  const putProject = (key: string, change: Partial<EnvOfProject>) =>
    patch({ env: { ...get().teamSetup.env, [key]: { ...project(key), ...change } } });

  async function loadPrompts(share: string, force = false) {
    const call = ports.sharing;
    const { account } = get();
    const before = team(share);
    if (!call || !account?.signedIn || before.loading || before.unavailable) return;
    if (!force && before.loadedAt !== null && ports.now() - before.loadedAt < SETUP_FRESH) return;
    putTeam(share, { loading: true });
    try {
      const prompts = parseTeamPrompts(await call("teamPrompts", { share }));
      if (get().account === account) putTeam(share, { loading: false, loadedAt: ports.now(), prompts, failure: null });
    } catch (error) {
      if (get().account !== account) return;
      putTeam(share, notOnServer(error) ? { loading: false, unavailable: true, failure: null } : { loading: false, failure: words(error) });
    }
  }

  async function promptControl(share: string, id: string, work: (call: Sharing) => Promise<unknown>): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    if (!call || !account?.signedIn || team(share).pending) return false;
    putTeam(share, { pending: id, problem: null });
    try {
      await work(call);
      if (get().account !== account) return false;
      putTeam(share, { pending: null });
      await loadPrompts(share, true);
      return true;
    } catch (error) {
      if (get().account === account) putTeam(share, { pending: null, problem: { id, words: words(error) } });
      return false;
    }
  }

  async function loadEnv(share: string, projectID: string, force = false) {
    const call = ports.sharing;
    const { account } = get();
    const key = envKey(share, projectID);
    const before = project(key);
    if (!call || !account?.signedIn || before.loading || before.unavailable) return;
    if (!force && before.loadedAt !== null && ports.now() - before.loadedAt < SETUP_FRESH) return;
    putProject(key, { loading: true });
    try {
      const env = parseTeamEnv(await call("teamEnv", { share, project: projectID }));
      if (get().account === account) putProject(key, { loading: false, loadedAt: ports.now(), env, failure: null });
    } catch (error) {
      if (get().account !== account) return;
      putProject(key, notOnServer(error) ? { loading: false, unavailable: true, failure: null } : { loading: false, failure: words(error) });
    }
  }

  async function envControl(share: string, projectID: string, id: string, work: (call: Sharing) => Promise<unknown>): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    const key = envKey(share, projectID);
    if (!call || !account?.signedIn || project(key).pending) return false;
    putProject(key, { pending: id, problem: null });
    try {
      await work(call);
      if (get().account !== account) return false;
      putProject(key, { pending: null });
      await loadEnv(share, projectID, true);
      return true;
    } catch (error) {
      if (get().account === account) putProject(key, { pending: null, problem: { id, words: words(error) } });
      return false;
    }
  }

  const secretsOf = (key: string) => get().teamSetup.secrets[key] ?? noSecrets;
  const putSecrets = (key: string, change: Partial<SecretsOfProject>) =>
    patch({ secrets: { ...get().teamSetup.secrets, [key]: { ...secretsOf(key), ...change } } });

  async function loadSecrets(share: string, projectID: string, force = false) {
    const call = ports.sharing;
    const { account } = get();
    const key = envKey(share, projectID);
    const before = secretsOf(key);
    if (!call || !account?.signedIn || before.loading || before.unavailable) return;
    if (!force && before.loadedAt !== null && ports.now() - before.loadedAt < SETUP_FRESH) return;
    putSecrets(key, { loading: true });
    try {
      const list = parseTeamSecrets(await call("teamSecrets", { share, project: projectID }));
      // A change answered meanwhile is newer than this read.
      const stale = secretsOf(key).list !== before.list;
      if (get().account === account) putSecrets(key, { loading: false, failure: null, ...(stale ? {} : { loadedAt: ports.now(), list }) });
    } catch (error) {
      if (get().account !== account) return;
      putSecrets(key, notOnServer(error) ? { loading: false, unavailable: true, failure: null } : { loading: false, failure: secretWords(error) });
    }
  }

  /** Sets or removes one; the answer is the project's new list. */
  async function secretControl(share: string, projectID: string, name: string, work: (call: Sharing) => Promise<unknown>): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    const key = envKey(share, projectID);
    if (!call || !account?.signedIn || secretsOf(key).pending) return false;
    putSecrets(key, { pending: name, problem: null });
    try {
      const list = parseTeamSecrets(await work(call));
      if (get().account !== account) return false;
      putSecrets(key, { pending: null, loadedAt: ports.now(), list, failure: null });
      return true;
    } catch (error) {
      if (get().account === account) putSecrets(key, { pending: null, problem: { id: name, words: secretWords(error) } });
      return false;
    }
  }

  return {
    loadPrompts,
    loadEnv,
    loadSecrets,
    /** Sends a secret's value once. It goes to the server and nowhere else: not into the state, nor into a refusal's words. */
    setSecret(share: string, projectID: string, name: string, value: string): Promise<boolean> {
      const problem = secretNameProblem(name) ?? secretValueProblem(value);
      if (problem) {
        putSecrets(envKey(share, projectID), { problem: { id: name || "new", words: problem } });
        return Promise.resolve(false);
      }
      return secretControl(share, projectID, name, (call) => call("teamSecretSet", { share, project: projectID, name, value }));
    },
    removeSecret(share: string, projectID: string, name: string) {
      return secretControl(share, projectID, name, (call) => call("teamSecretRemove", { share, project: projectID, name }));
    },
    clearSecretProblem(share: string, projectID: string) {
      putSecrets(envKey(share, projectID), { problem: null });
    },
    /**
     * Saves a prompt (an approver) or proposes it (an editor). A new prompt gets its id once, here; a change names the
     * version it was based on, so a prompt someone changed meanwhile is refused rather than overwritten.
     */
    savePrompt(share: string, edit: PromptEdit, asApprover: boolean): Promise<boolean> {
      const id = edit.prompt ?? "new";
      const problem = promptProblem(edit.name, edit.body);
      if (problem) {
        putTeam(share, { problem: { id, words: problem } });
        return Promise.resolve(false);
      }
      const prompt = edit.prompt ?? ports.newID();
      const fields = { share, prompt, base: edit.base, kind: edit.kind, ...promptWords(edit.name, edit.body) };
      return promptControl(share, id, (call) => asApprover
        ? call("teamPromptSave", fields)
        : call("teamPromptPropose", { ...fields, proposal: ports.newID() }));
    },
    decide(share: string, proposal: string, accept: boolean) {
      return promptControl(share, proposal, (call) => call("teamPromptDecide", { proposal, decision: accept ? "accept" : "decline" }));
    },
    withdraw(share: string, proposal: string) {
      return promptControl(share, proposal, (call) => call("teamPromptWithdraw", { proposal }));
    },
    archive(share: string, prompt: string) {
      return promptControl(share, prompt, (call) => call("teamPromptArchive", { prompt }));
    },
    /** Sets a variable, after the server's own name rule and value checks; a refusal says why in words. */
    setVariable(share: string, projectID: string, name: string, value: string): Promise<boolean> {
      const key = envKey(share, projectID);
      const problem = envNameProblem(name) ?? envValueProblem(value);
      if (problem) {
        putProject(key, { problem: { id: name || "new", words: problem } });
        return Promise.resolve(false);
      }
      return envControl(share, projectID, name, (call) => call("teamEnvSet", { share, project: projectID, name, value }));
    },
    deleteVariable(share: string, projectID: string, name: string) {
      return envControl(share, projectID, name, (call) => call("teamEnvDelete", { share, project: projectID, name }));
    },
    clearProblem(share: string, projectID?: string) {
      if (projectID) putProject(envKey(share, projectID), { problem: null });
      else putTeam(share, { problem: null });
    },
  };
}
