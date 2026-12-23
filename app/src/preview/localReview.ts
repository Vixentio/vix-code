// Development only: the team's review of a result made here, before Publish (src-tauri's local_review.rs), and why a cloud
// start waits (work_waiting.rs).
//   ?preview=restored&select=review&tr=rule&rule=<state>  your request in Acme's project, in Review: never shared (the
//        default), nopicture, waiting (&who=team: nobody named), cannotSee, changes, checks, unfinished, approved, waived, offline
//        (the server can't be reached), refused (the server refuses Publish without review). &owner=no: not the team's
//        owner. &confirm=no declines the core's question.
//   ?preview=cloudplan&files=1                            a cloud plan whose queued agent waits for the request's files
//   ?preview=work&open=1&files=1                          a teammate's request held the same way
// Nothing here runs anything.

const params = () => new URLSearchParams(globalThis.location?.search ?? "");
const RUN = "eeee0000-eeee-4eee-8eee-000000000002";
const VERSION = "eeee0000-eeee-4eee-8eee-000000000003";
let state: string | null = null;

/** The core's three commands; the native question stands in for itself (`&confirm=no`). */
export function previewLocalReview(command: string): unknown {
  const asked = params().get("rule") ?? "notShared";
  state ??= ["nopicture", "refused"].includes(asked) ? "notShared" : asked;
  if (state === "offline") throw { reason: "reviewOffline", message: "Vix Code can’t reach Vixentio to check the team’s review. Nothing was published." };
  if (command === "thread_share_review") {
    state = "waiting";
    return { thread: "review", board: VERSION, version: VERSION };
  }
  if (command === "thread_publish_without_review") {
    if (params().get("confirm") === "no") throw { reason: "declined", message: "Nothing was changed." };
    if (asked === "refused") throw { reason: "review_changes_requested", message: "A teammate asked for changes to this result, so it can’t be published without review." };
    state = "waived";
    return null;
  }
  const shared = !["notShared", "none"].includes(state);
  return { thread: "review", state, run: RUN, version: shared ? VERSION : null, number: shared ? 1 : null, change: "a".repeat(64),
    pictures: asked === "nopicture" ? 0 : 2, checksCurrent: state !== "checks", ownsTeam: params().get("owner") !== "no" };
}

/** `work_waiting`'s answer for the plan's queued agents (or a teammate's request), with `&files=1`. */
export function previewWaiting(agents: readonly string[]): unknown {
  const reason = params().get("files") === "1" ? "cloud_files_unavailable" : null;
  return { agents: reason ? agents.map((agent) => ({ agent, reason })) : [], coordinator: agents.length ? null : reason };
}
