// Development only: a team's shared pages as the `sharing` function answers them, for the preview in a browser and the
// tests. In the preview they're there with &teampages=…; without it the server answers as one without pages.
//   ?preview=threads&everyday=pictures&file=html&folder=1&teampages=share   sharing an HTML file; &teampages=secret one with a key
//                       in it, &teampages=again one shared before, &teampages=empty one that's nothing without its scripts
//   ?preview=threads&folder=1&teampages=list    the team's pages; &teampages=open one with its comments, &teampages=viewer as a
//                       viewer sees it, &teampages=send with words about to go to a teammate's agent

import { pageHtml } from "../model/pageHtml.ts";
import type { Store } from "../store.ts";

type Row = Record<string, unknown>;
const fail = (reason: string) => { throw { reason }; };
const word = () => new URLSearchParams(globalThis.location?.search ?? "").get("teampages");

export const REPORT_PAGE = `<!doctype html>
<html lang="en">
<head>
<title>Refund report</title>
<link rel="stylesheet" href="https://fonts.example/inter.css">
<style>
  body { margin: 40px; font: 15px/1.6 system-ui; color: #1c2230; }
  table { border-collapse: collapse; } td, th { padding: 6px 14px; border-bottom: 1px solid #dde; text-align: left; }
</style>
</head>
<body>
<h1>Refunds, October to December</h1>
<p>Refunds fell by a third after the new reason screen. <a href="https://example.com/details">Details</a></p>
<table><tr><th>Month</th><th>Refunds</th></tr><tr><td>October</td><td>41</td></tr><tr><td>November</td><td>33</td></tr><tr><td>December</td><td>27</td></tr></table>
<canvas id="chart"></canvas>
<script>drawChart(document.getElementById("chart"));</script>
</body>
</html>
`;

/** The server's rules, small: versions, roles, and who may remove what. */
export function teamPageServer(share: string, me = { id: "aaaa0000-aaaa-4aaa-8aaa-000000000001", name: "Ada Park" }) {
  const pages = new Map<string, { row: Row; html: string; by: string; comments: Row[] }>();
  const state = { me, role: "editor" as "viewer" | "commenter" | "editor" | "owner", on: true };
  const may = (least: "commenter" | "editor") => { if (state.role === "viewer" || (least === "editor" && state.role === "commenter")) fail("team_role_not_allowed"); };
  const row = (id: string) => {
    const { row, by, comments } = pages.get(id) ?? fail("page_not_found")!;
    return { ...row, open: comments.filter((each) => !each.resolved).length, canUpdate: by === state.me.id && state.role !== "viewer" && state.role !== "commenter",
      canComment: state.role !== "viewer", canRemove: by === state.me.id || state.role === "owner" };
  };
  const whole = (id: string, html = false) => ({ page: row(id), html: html ? pages.get(id)!.html : null,
    comments: pages.get(id)!.comments.map((each) => ({ ...each, canRemove: each.author === state.me.id || state.role === "owner" })) });
  const holding = (comment: unknown) => [...pages].find(([, each]) => each.comments.some((one) => one.id === comment)) ?? fail("page_comment_not_found")!;
  function answer(action: string, body: Row): unknown {
    if (!state.on) fail("pages_unavailable");
    const id = String(body.page);
    switch (action) {
      case "pageList": return { pages: body.share === share ? [...pages.keys()].map(row) : [], canShare: state.role === "editor" || state.role === "owner" };
      case "pageRead": return whole(id, true);
      case "pagePublish": {
        may("editor");
        const kept = pages.get(id);
        if ((kept?.row.version ?? 0) !== body.expected) fail("page_changed");
        pages.set(id, { by: state.me.id, html: String(body.html), comments: kept?.comments ?? [], row: { id, share, project: body.project, projectName: "acme-web", work: body.work ?? null,
          title: body.title, version: Number(kept?.row.version ?? 0) + 1, publisher: state.me.id, publisherName: state.me.name, sharedAt: new Date().toISOString() } });
        return row(id);
      }
      case "pageRemove": if (!row(id).canRemove) fail("team_role_not_allowed"); pages.delete(id); return { removed: id };
      case "pageComment":
        may("commenter"); row(id);
        pages.get(id)!.comments.push({ id: body.comment, version: body.version, body: body.body, author: state.me.id, authorName: state.me.name, createdAt: new Date().toISOString(), resolved: false, resolvedByName: null });
        return whole(id);
      case "pageCommentResolve": { may("commenter"); const [at, { comments }] = holding(body.comment); Object.assign(comments.find((each) => each.id === body.comment)!, { resolved: body.resolved, resolvedByName: body.resolved ? state.me.name : null }); return whole(at); }
      case "pageCommentRemove": { const [at, kept] = holding(body.comment); kept.comments = kept.comments.filter((each) => each.id !== body.comment); return whole(at); }
      default: return fail("unknown_action");
    }
  }
  return { state, pages, answer };
}

const id = (n: number) => `9a9e0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hours = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
let server: ReturnType<typeof teamPageServer> | null = null;

/** The preview's answer to a page action. `share` and `project` are the team project this folder belongs to. */
export function previewTeamPages(action: string, body: Row, share: string, project: string): unknown {
  if (!word()) return fail("unknown_action");
  if (!server) {
    server = teamPageServer(share);
    const jun = "aaaa0000-aaaa-4aaa-8aaa-000000000002", maya = "aaaa0000-aaaa-4aaa-8aaa-000000000003";
    const page = (n: number, title: string, version: number, by: string, name: string, ago: number, work: string | null, comments: Row[]) => server!.pages.set(id(n), { by, html: REPORT_PAGE, comments,
      row: { id: id(n), share, project, projectName: "acme-web", work, title, version, publisher: by, publisherName: name, sharedAt: hours(ago) } });
    const said = (n: number, version: number, author: string, authorName: string, ago: number, words: string, resolvedByName: string | null = null): Row =>
      ({ id: id(100 + n), version, author, authorName, body: words, createdAt: hours(ago), resolved: !!resolvedByName, resolvedByName });
    if (word() !== "share" && word() !== "secret" && word() !== "empty") {
      page(1, "Refund report", 3, jun, "Jun Ortiz", 2, "dddd0000-aaaa-4aaa-8aaa-000000000001", [
        said(1, 1, maya, "Maya Singh", 30, "The numbers for November look low. Is that before or after chargebacks?", "Jun Ortiz"),
        said(2, 2, maya, "Maya Singh", 5, "Can the table say which plan the refunds were for?\nSupport asks about that every week."),
        said(3, 3, "aaaa0000-aaaa-4aaa-8aaa-000000000001", "Ada Park", 1, "Reads well now. One line at the top that says what we should do next would help."),
      ]);
      page(2, "Onboarding, three directions", 1, "aaaa0000-aaaa-4aaa-8aaa-000000000001", "Ada Park", 26, null, []);
      page(3, "Billing move: the plan", 2, jun, "Jun Ortiz", 70, null, [said(4, 2, maya, "Maya Singh", 60, "Week two is short, with the holiday.")]);
    }
    if (word() === "viewer") server.state.role = "viewer";
  }
  return server.answer(action, body);
}

/** Made up, and in two parts so no scanner takes this file for a leak. */
const secretPage = () => REPORT_PAGE.replace("<canvas", `<p>Checked with AKIA${"IOSFODNN7EXAMPLE"}</p>\n<canvas`);

/** The copy's HTML file and the preview window, as Rust answers them; undefined for any other command. */
export function previewPageCommand(command: string, args: Row): unknown {
  if (!word()) return undefined;
  if (command === "team_page_file") return word() === "empty" ? "<div id=root></div><script src=/app.js></script>" : word() === "secret" ? secretPage() : REPORT_PAGE;
  // The engine's scanner, as it answers: the kind and the line, never what it found.
  if (command === "attachment_check") {
    if (word() !== "secret") return [];
    const lines = pageHtml(secretPage())!.html.split("\n");
    return [{ file: "selection.txt", kind: "aws_access_key", confidence: "high", line: lines.findIndex((line) => line.includes("AKIA")) + 1 }];
  }
  // A browser has no locked window: a page of its own with no origin, scripts or address is as near as it comes.
  if (command === "team_page_open") { window.open(URL.createObjectURL(new Blob([String(args.html)], { type: "text/html" })), "_blank", "noopener"); return null; }
  return undefined;
}

export async function scenePages(store: Store) {
  const scene = word();
  if (!scene) return;
  const until = async (ready: () => unknown) => { for (let i = 0; i < 200 && !ready(); i += 1) await new Promise((resolve) => setTimeout(resolve, 50)); };
  await until(() => Object.keys(store.get().teamPages.teams).length);
  if (["list", "open", "viewer", "send"].includes(scene)) {
    store.show(scene === "list" ? { kind: "pages" } : { kind: "page", id: id(1) });
    if (scene !== "send") return;
    await until(() => store.get().teamPages.open[id(1)]?.read);
    store.teamPages.send(id(1), store.get().teamPages.open[id(1)]!.read!.comments[1]!);
    return;
  }
  const button = () => [...document.querySelectorAll("button")].find((each) => each.textContent?.startsWith("Share this page"));
  await until(button);
  button()?.click();
  if (scene !== "again") return;
  await until(() => store.get().teamPages.sheet?.html);
  await store.teamPages.share();
  store.teamPages.close();
  button()?.click();
}
