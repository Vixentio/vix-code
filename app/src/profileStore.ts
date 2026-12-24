// The person's own account in Settings › Account: their name, picture and password (src-tauri/src/profile.rs). The
// password passes through to Rust and is never kept here.

import type { Failure } from "./ipc.ts";
import type { State } from "./store.ts";

export interface OwnPicture { source: "initials" | "upload" | "github"; image: string | null }
export interface ProfilePort {
  read(): Promise<unknown>;
  setName(name: string): Promise<string | null>;
  setPicture(type: "image/png" | "image/jpeg", bytes: Uint8Array): Promise<unknown>;
  clearPicture(): Promise<unknown>;
  setPassword(password: string): Promise<void>;
  openWeb(): Promise<void>;
}

export interface ProfileState {
  /** Read for the account signed in now. */
  loaded: boolean;
  name: string | null;
  picture: OwnPicture;
  problem: string | null;
}
export const EMPTY_PROFILE: ProfileState = { loaded: false, name: null, picture: { source: "initials", image: null }, problem: null };
export const NAME_CHARS = 100;
export const PASSWORD_CHARS = 8;

export function parsePicture(value: unknown): OwnPicture {
  const { source, image } = (value ?? {}) as Record<string, unknown>;
  return {
    source: source === "upload" || source === "github" ? source : "initials",
    image: typeof image === "string" && image.startsWith("data:image/png;base64,") ? image : null,
  };
}

/** What stops a new password from being sent, or null. */
export function passwordProblem(password: string, again: string): string | null {
  if ([...password].length < PASSWORD_CHARS) return `Use at least ${PASSWORD_CHARS} characters.`;
  if (new TextEncoder().encode(password).length > 72) return "That password is too long.";
  return password === again ? null : "The passwords don’t match.";
}

export function createProfile(ports: { profile?: ProfilePort }, read: () => State, set: (change: Partial<ProfileState>) => void, failureOf: (error: unknown) => Failure) {
  const who = () => (read().account?.signedIn ? read().account!.userId : null);
  /** Runs one change for the account signed in now; its words when it failed. */
  async function change(work: (port: ProfilePort) => Promise<Partial<ProfileState> | void>): Promise<string | null> {
    const user = who();
    if (!ports.profile || !user) return "Sign in to Vixentio first.";
    try {
      const next = await work(ports.profile);
      if (next && who() === user) set(next);
      return null;
    } catch (error) {
      return failureOf(error).message;
    }
  }
  return {
    async load() {
      const user = who();
      if (!ports.profile || !user) return;
      const problem = await change(async (port) => {
        const answer = (await port.read() ?? {}) as Record<string, unknown>;
        return { loaded: true, name: typeof answer.name === "string" ? answer.name : null, picture: parsePicture(answer.picture), problem: null };
      });
      if (problem && who() === user) set({ problem });
    },
    setName: (name: string) => change(async (port) => ({ name: await port.setName(name) })),
    setPicture: (type: "image/png" | "image/jpeg", bytes: Uint8Array) => change(async (port) => ({ picture: parsePicture(await port.setPicture(type, bytes)) })),
    clearPicture: () => change(async (port) => ({ picture: parsePicture(await port.clearPicture()) })),
    setPassword: (password: string) => change((port) => port.setPassword(password)),
    openWeb: () => change((port) => port.openWeb()),
  };
}
