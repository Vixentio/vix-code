// A comment on the Linear issue a request came from (model/linearReply.ts). Everything starts with the person's press:
// opening it asks whether they can comment, and only Post comment posts. Each press has an id that the server posts at
// most once; when the answer was lost, the issue is read before the words may go again.

import type { Failure } from "./ipc.ts";
import { hasResult, replyDraft, replyProblem, type PullState } from "./model/issueReply.ts";
import { linearAddress, LINEAR_WORDS, parseAccess, parseConnected, parseLinearNow, type LinearAccess, type LinearNow, type LinearRef } from "./model/linearReply.ts";
import type { Ports, State } from "./store.ts";

export interface LinearReply {
  open: boolean;
  text: string;
  /** This press, by the id the server posts once. */
  press: string;
  busy: "asking" | "reading" | "sending" | null;
  now: LinearNow | null;
  unsure: boolean;
  failure: string | null;
  commented: boolean;
}
export interface LinearReplies {
  /** Whether the person can comment, as last asked; null until then. */
  access: LinearAccess | null;
  /** `opening` Linear's page, or `waiting` for the browser to come back. */
  connecting: "opening" | "waiting" | null;
  /** What connecting or disconnecting said. */
  note: string | null;
  replies: Record<string, LinearReply>;
}
export const noLinearReplies: LinearReplies = { access: null, connecting: null, note: null, replies: {} };

const none: LinearReply = { open: false, text: "", press: "", busy: null, now: null, unsure: false, failure: null, commented: false };

export function createLinearReplies(
  ports: Pick<Ports, "linearReply" | "newID">,
  read: () => Pick<State, "requests" | "linearReplies">,
  set: (next: LinearReplies) => void,
  failureOf: (error: unknown) => Failure,
) {
  const at = (id: string) => read().linearReplies.replies[id] ?? none;
  const all = (change: Partial<LinearReplies>) => set({ ...read().linearReplies, ...change });
  const put = (id: string, change: Partial<LinearReply>) =>
    all({ replies: { ...read().linearReplies.replies, [id]: { ...at(id), ...change } } });
  const target = (id: string) => {
    const request = read().requests[id];
    return request?.issue?.source === "linear" && ports.linearReply ? { request, issue: request.issue as LinearRef, api: ports.linearReply } : null;
  };

  /** Asks whether the person can comment, then reads the issue when they can. */
  async function begin(id: string) {
    const to = target(id);
    if (!to || !linearAddress(to.issue)) return;
    put(id, { busy: "asking", failure: null });
    try {
      const access = parseAccess(await to.api.state());
      put(id, { busy: null });
      all({ access: access ?? "off" });
    } catch (error) {
      all({ access: null });
      return put(id, { busy: null, failure: failureOf(error).message });
    }
    if (read().linearReplies.access === "ready") await look(id);
  }

  /** Reads the issue. After an unclear press it also settles what that press did. */
  async function look(id: string) {
    const to = target(id);
    const before = at(id);
    if (!to || before.busy || !before.open) return;
    put(id, { busy: "reading", failure: null });
    try {
      const now = parseLinearNow(await (before.unsure ? to.api.check(id, before.press, before.text) : to.api.issue(id)), to.issue);
      if (!now) throw { reason: "server", message: "Couldn’t read the issue." } satisfies Failure;
      if (!before.unsure) return put(id, { busy: null, now });
      if (now.posted === null) throw { reason: "server", message: "Couldn’t read the issue." } satisfies Failure;
      put(id, now.posted
        ? { busy: null, now, unsure: false, open: false, commented: true }
        : { busy: null, now, unsure: false, press: ports.newID(), failure: LINEAR_WORDS.missing });
    } catch (error) {
      const { reason, message } = failureOf(error);
      if (reason === "notConnected" || reason === "needsAttention" || reason === "wrongRights") all({ access: "connect" });
      put(id, { busy: null, failure: before.unsure ? `${LINEAR_WORDS.unsure} ${message}` : message });
    }
  }

  return {
    async show(id: string, state: PullState) {
      const to = target(id);
      const before = at(id);
      if (!to || before.busy || !hasResult(to.request)) return;
      // An unclear press comes back as it was: the same words, waiting for the issue to say.
      put(id, before.unsure ? { open: true } : { open: true, failure: null, now: null, press: ports.newID(), text: replyDraft(to.request, state) });
      all({ note: null });
      await begin(id);
    },
    again: (id: string) => (read().linearReplies.access === "ready" ? look(id) : begin(id)),
    edit(id: string, text: string) {
      const { busy, unsure } = at(id);
      if (busy !== "sending" && !unsure) put(id, { text, failure: null });
    },
    cancel(id: string) {
      if (at(id).busy !== "sending") put(id, { open: false, busy: null, ...(at(id).unsure ? {} : { failure: null }) });
    },
    async post(id: string) {
      const to = target(id);
      const { open, busy, unsure, now, text, press } = at(id);
      if (!to || !open || busy || unsure || !now || read().linearReplies.access !== "ready" || replyProblem(text)) return;
      put(id, { busy: "sending", failure: null });
      try {
        const posted = parseLinearNow(await to.api.comment(id, press, text), to.issue);
        if (!posted?.posted) throw { reason: "issueUnsure", message: LINEAR_WORDS.unsure } satisfies Failure;
        put(id, { busy: null, open: false, commented: true, now: posted });
      } catch (error) {
        const reason = (error as { reason?: unknown } | null)?.reason;
        if (typeof reason === "string" && reason !== "issueUnsure") {
          if (reason === "notConnected" || reason === "needsAttention" || reason === "wrongRights") all({ access: "connect" });
          return put(id, { busy: null, failure: failureOf(error).message, ...(reason === "notPosted" ? { press: ports.newID() } : {}) });
        }
        put(id, { busy: null, unsure: true });
        await look(id);
      }
    },
    openIssue(id: string) {
      void target(id)?.api.open(id).catch((error: unknown) => put(id, { failure: failureOf(error).message }));
    },
    async connect() {
      const api = ports.linearReply;
      if (!api || read().linearReplies.connecting === "opening") return;
      all({ connecting: "opening", note: null });
      try {
        const warning = await api.connect();
        all(warning === "port_busy" ? { connecting: null, note: LINEAR_WORDS.portBusy } : { connecting: "waiting" });
      } catch (error) {
        all({ connecting: null, note: failureOf(error).message });
      }
    },
    /** The browser came back (Rust finished the connection as the signed-in person). */
    async connected(payload: unknown) {
      const failed = parseConnected(payload);
      if (failed === undefined) return;
      all({ connecting: null, note: failed, ...(failed === null ? { access: "ready" as const } : {}) });
      if (failed !== null) return;
      for (const [id, { open }] of Object.entries(read().linearReplies.replies)) if (open) await look(id);
    },
    async disconnect() {
      const api = ports.linearReply;
      if (!api) return;
      try {
        await api.disconnect();
        all({ access: "connect", note: "Disconnected. Vix Code can’t comment in Linear any more." });
      } catch (error) {
        all({ note: failureOf(error).message });
      }
    },
  };
}
