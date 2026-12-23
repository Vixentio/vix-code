// A comment on the issue a request came from, and closing it (model/issueReply.ts). Only the person's press starts either.
// When it isn't clear whether one went through, the issue is read again first, and it's offered again only if it didn't:
// until that read, there is no button that posts.

import type { Failure } from "./ipc.ts";
import { hasResult, mayClose, parseIssueNow, replyDraft, replyProblem, writable, type IssueNow, type PullState } from "./model/issueReply.ts";
import type { Ports, State } from "./store.ts";

export interface IssueReply {
  /** What the person is looking at: the comment, or the question whether to close. */
  open: "comment" | "close" | null;
  text: string;
  busy: "reading" | "sending" | null;
  /** The issue as it was last read; nothing is posted before that. */
  now: IssueNow | null;
  /** The last press may have gone through: the words stay as they are until the issue says. */
  unsure: boolean;
  failure: string | null;
  commented: boolean;
}
export type IssueReplies = Record<string, IssueReply>;

const none: IssueReply = { open: null, text: "", busy: null, now: null, unsure: false, failure: null, commented: false };

export function createIssueReplies(
  ports: Pick<Ports, "issues">,
  read: () => Pick<State, "requests" | "issueReplies">,
  set: (replies: IssueReplies) => void,
  failureOf: (error: unknown) => Failure,
) {
  const at = (id: string) => read().issueReplies[id] ?? none;
  const put = (id: string, change: Partial<IssueReply>) => set({ ...read().issueReplies, [id]: { ...at(id), ...change } });
  const target = (id: string) => {
    const request = read().requests[id];
    return request && writable(request.issue) && ports.issues ? { request, issue: request.issue, api: ports.issues } : null;
  };

  /** Reads the issue. After an unclear press it also settles what that press did. */
  async function look(id: string) {
    const to = target(id);
    const before = at(id);
    if (!to || before.busy || !before.open) return;
    put(id, { busy: "reading", failure: null });
    try {
      const now = parseIssueNow(await to.api.now(to.request.projectId, to.issue, before.unsure && before.open === "comment" ? before.text : null));
      if (!now) throw { reason: "issueUnreadable", message: "Couldn’t read the issue." } satisfies Failure;
      if (!before.unsure) return put(id, { busy: null, now });
      const went = before.open === "comment" ? now.posted : !now.open;
      put(id, went
        ? { busy: null, now, unsure: false, open: null, ...(before.open === "comment" ? { commented: true } : {}) }
        : { busy: null, now, unsure: false, failure: before.open === "comment" ? "The comment isn’t on the issue. You can post it again." : "The issue is still open. You can close it again." });
    } catch (error) {
      const why = failureOf(error).message;
      put(id, { busy: null, failure: before.unsure
        ? `${before.open === "comment" ? "It’s not clear whether the comment was posted." : "It’s not clear whether the issue was closed."} ${why}` : why });
    }
  }

  /** One press. Anything but a plain refusal may have gone through, so the issue is read before it's offered again. */
  async function send(id: string, act: () => Promise<unknown>, done: Partial<IssueReply>) {
    put(id, { busy: "sending", failure: null });
    try {
      put(id, { ...done, busy: null, open: null, now: parseIssueNow(await act()) ?? at(id).now });
    } catch (error) {
      const reason = (error as { reason?: unknown } | null)?.reason;
      if (typeof reason === "string" && reason !== "issueUnsure") return put(id, { busy: null, failure: failureOf(error).message });
      put(id, { busy: null, unsure: true });
      await look(id);
    }
  }

  return {
    async show(id: string, kind: "comment" | "close", state: PullState) {
      const to = target(id);
      const before = at(id);
      if (!to || before.busy || before.unsure || !hasResult(to.request)) return;
      put(id, { open: kind, failure: null, now: null, ...(kind === "comment" ? { text: replyDraft(to.request, state) } : {}) });
      await look(id);
    },
    edit(id: string, text: string) {
      const { busy, unsure } = at(id);
      if (busy !== "sending" && !unsure) put(id, { text, failure: null });
    },
    cancel(id: string) {
      const { busy, unsure } = at(id);
      if (busy !== "sending" && !unsure) put(id, { open: null, failure: null, busy: null });
    },
    look,
    async post(id: string) {
      const to = target(id);
      const { open, busy, unsure, now, text } = at(id);
      if (!to || open !== "comment" || busy || unsure || !now || replyProblem(text)) return;
      await send(id, () => to.api.comment(to.request.projectId, to.issue, text), { commented: true });
    },
    async close(id: string, state: PullState) {
      const to = target(id);
      const { open, busy, unsure, now } = at(id);
      const pull = to?.request.publication?.pullRequest?.url;
      if (!to || !pull || open !== "close" || busy || unsure || !now || !mayClose(to.request, state)) return;
      await send(id, () => to.api.close(to.request.projectId, to.issue, pull), {});
    },
  };
}
