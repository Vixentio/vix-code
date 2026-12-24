import assert from "node:assert/strict";
import test from "node:test";

import { teamProjects } from "../src/model/cloud.ts";
import { createStore, type Ports } from "../src/store.ts";

const SHARE = "aaaaaaaa-0000-4000-8000-000000000001", PROJECT = "aaaaaaaa-0000-4000-8000-000000000002";
const web = { share: SHARE, project: PROJECT, name: "web", teamTitle: "Acme", role: "editor", localProjectIds: [] };

function setUp(change: Partial<Ports> = {}) {
  let time = 1_000_000, answer: () => unknown = () => ({ projects: [] }), reads = 0;
  const store = createStore({
    now: () => time, newID: () => "id",
    sharing: async (action: string) => { if (action !== "teamProjects") return {}; reads += 1; return answer(); },
    ...change,
  } as unknown as Ports);
  store.signedIn({ signedIn: true, userId: "u", email: "ada@example.test" });
  return { store, reads: () => reads, later: (ms: number) => { time += ms; }, says: (next: () => unknown) => { answer = next; } };
}
const settled = () => new Promise((done) => setTimeout(done, 5));

test("a team joined on the web shows once the person is back, and a failed read keeps what is known", async () => {
  const app = setUp();
  await settled();
  assert.deepEqual([app.store.get().teamProjects, app.reads()], [[], 1]);
  app.says(() => ({ projects: [web] }));
  await app.store.refreshTeams();
  assert.equal(app.reads(), 1, "at most once a minute");
  app.later(61_000);
  await app.store.refreshTeams();
  assert.deepEqual(app.store.get().teamProjects.map((link) => link.name), ["web"]);
  app.later(61_000);
  app.says(() => { throw { reason: "offline", message: "Offline" }; });
  await app.store.refreshTeams();
  assert.deepEqual([app.store.get().teamProjects.length, app.store.get().teamError], [1, null]);
});

test("cloning a team project opens New project with its repository, or says who can give access", async () => {
  let sees: string | null = null;
  const port = { place: async () => "/Users/ada/Projects", repositories: async () => ({ repositories: [], more: false }), onProgress: async () => () => {} };
  const app = setUp({ newProject: port, teamFolders: { repository: async () => sees, moved: async () => {} } } as unknown as Partial<Ports>);
  const [link] = teamProjects({ projects: [web] });
  assert.match((await app.store.cloneTeamProject(link!))!, /Ask the owner of Acme to add you to it on GitHub/);
  assert.equal(app.store.get().newProject, null);
  sees = "acme/web";
  assert.equal(await app.store.cloneTeamProject(link!), null);
  const sheet = app.store.get().newProject!;
  assert.deepEqual([sheet.way, sheet.picked, sheet.source], ["clone", "acme/web", "acme/web"]);
});

test("the owner's moved repository is read from the core's own words only", async () => {
  const moved = { id: PROJECT, repository: "github.com/acme/web" };
  assert.deepEqual(teamProjects({ projects: [{ ...web, moved }] })[0]!.moved, moved);
  assert.equal(teamProjects({ projects: [{ ...web, moved: { id: "x", repository: 3 } }] })[0]!.moved, undefined);
  let asked: unknown[] = [];
  const folders = (failure?: unknown) => ({ repository: async () => null, moved: async (...args: unknown[]) => { asked = args; if (failure) throw failure; } });
  const [link] = teamProjects({ projects: [web] });
  assert.equal(await setUp({ teamFolders: folders() } as unknown as Partial<Ports>).store.teamProjectMoved(link!, "p-web"), null);
  assert.deepEqual(asked, [SHARE, PROJECT, "p-web"]);
  // Saying no in the dialog isn't a problem to show.
  assert.equal(await setUp({ teamFolders: folders({ reason: "declined", message: "Declined" }) } as unknown as Partial<Ports>).store.teamProjectMoved(link!, "p-web"), null);
  assert.equal(await setUp({ teamFolders: folders({ reason: "server", message: "Try again." }) } as unknown as Partial<Ports>).store.teamProjectMoved(link!, "p-web"), "Try again.");
});

test("an address the server accepted but didn't take is said, not passed off as done", async () => {
  const [link] = teamProjects({ projects: [web] });
  const listed = (moved: boolean) => ({
    teamFolders: { repository: async () => null, moved: async () => {} },
    sharing: async (action: string) => (action === "teamProjects" ? { projects: [{ ...web, ...(moved ? { moved: { id: PROJECT, repository: "github.com/acme/web" } } : { localProjectIds: [PROJECT] }) }] } : {}),
  }) as unknown as Partial<Ports>;
  assert.match(await setUp(listed(true)).store.teamProjectMoved(link!, "p-web") ?? "", /still has the old address/);
  assert.equal(await setUp(listed(false)).store.teamProjectMoved(link!, "p-web"), null);
});

test("an agent updated while its models were being asked for is asked again, and the old version's answer is dropped", async () => {
  const answers: ((models: unknown) => void)[] = [];
  const store = createStore({
    now: () => 1, newID: () => "id",
    accountState: async () => ({ signedIn: false, userId: null, email: null }), listProjects: async () => [], workList: async () => ({ work: [] }),
    engineStatus: async () => ({ state: "ready", message: null, features: { agentModels: "available" } }),
    listAgents: async () => [], listModels: () => new Promise((done) => answers.push(done)),
  } as unknown as Ports);
  await store.load();
  const list = (id: string) => ({ state: "reported", models: [{ id, name: id, isDefault: true, efforts: [] }] });
  void store.askModels("claudeCode");
  const updated = store.agentUpdated("claudeCode");
  await settled();
  assert.equal(answers.length, 2);
  answers[1]!(list("new-model"));
  await updated;
  answers[0]!(list("old-model"));
  await settled();
  assert.deepEqual(Object.values(store.get().agentModels).map((each) => each.models.map((model) => model.id)), [["new-model"]]);
  store.dispose();
});

test("an invitation sent while the app is open is found on the next look", async () => {
  const invitation = { invite: "aaaaaaaa-0000-4000-8000-000000000009", share: SHARE, team: "Acme", role: "editor", invitedByName: "Olive" };
  let time = 1_000_000, waiting: unknown[] = [];
  const store = createStore({
    now: () => time, newID: () => "id",
    sharing: async (action: string) => (action === "invitations" ? { invitations: waiting } : action === "teamProjects" ? { projects: [] } : {}),
  } as unknown as Ports);
  store.signedIn({ signedIn: true, userId: "u", email: "ada@example.test" });
  await settled();
  assert.deepEqual(store.get().teamPeople.invitations.list, []);
  waiting = [invitation];
  time += 61_000;
  await store.refreshTeams();
  assert.deepEqual(store.get().teamPeople.invitations.list?.map((each) => each.team), ["Acme"]);
});
