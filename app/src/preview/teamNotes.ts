// Development only: notes to the team (model/teamNotes.ts), answered here as the `sharing` function would. Without
// `&notes=` the server has none, so nothing offers them.
//   ?preview=work&open=running&notes=1   a teammate's request with notes between its guidance, and the switch at its box
//   &notes=viewer    the same for someone who can only read
//   &notes=failed    a note sent from here doesn't go the first time: Retry sends it
//   ?preview=cloud&notes=1               the same on a request of one's own, under its agent's conversation

const ada = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const jun = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const maya = "aaaa0000-aaaa-4aaa-8aaa-000000000003";
const started = Date.now();
const iso = (minutesAgo: number) => new Date(started - minutesAgo * 60_000).toISOString();

let notes = [
  { id: "eeee0000-eeee-4eee-8eee-000000000001", author: maya, authorName: "Maya Singh", createdAt: iso(17), canRemove: false,
    body: "I’m out on Thursday. Can someone else check the chart in dark mode?" },
  { id: "eeee0000-eeee-4eee-8eee-000000000002", author: jun, authorName: "Jun Ortiz", createdAt: iso(4), canRemove: false,
    body: "I can. The customer call is at 15:00, so before that." },
];
let failed = false;

/** The answer to a notes action; undefined for any other. */
export function previewTeamNotes(action: string, body: Record<string, unknown>): unknown {
  if (!action.startsWith("teamNote")) return undefined;
  const mode = new URLSearchParams(globalThis.location?.search ?? "").get("notes");
  if (!mode) return Promise.reject({ reason: "notes_unavailable" });
  const answer = (work = body.work) => ({ work, canWrite: mode !== "viewer", notes: notes.map((note) => ({ ...note })) });
  if (action === "teamNoteAdd") {
    if (mode === "failed" && !failed) {
      failed = true;
      return Promise.reject({ reason: "offline" });
    }
    if (!notes.some((note) => note.id === body.note)) {
      notes = [...notes, { id: String(body.note), author: ada, authorName: "Ada Park", createdAt: new Date().toISOString(), canRemove: true, body: String(body.body) }];
    }
  }
  if (action === "teamNoteRemove") {
    notes = notes.filter((note) => note.id !== body.note);
    return answer(lastWork);
  }
  lastWork = String(body.work);
  return answer();
}
let lastWork = "";
