// The New project sheet (ui/NewProjectSheet.tsx): make a project, clone one, or open a folder; and putting a project on
// GitHub, here or from Review's Publish. Rust picks the folders, checks the names and does the work (new_project.rs).

import type { Failure, Project } from "./ipc.ts";
import {
  looksLikeAddress, parseOwners, parseRepositories, problemOf, repositoryName, type CloneProgress, type CloneSource, type GitHubRepository, type Opened, type Problem, type Setup, type Way,
} from "./model/newProject.ts";

export interface NewProjectPort {
  /** Where new projects go. */
  place(): Promise<string>;
  /** The system's folder dialog; null when the person cancels. */
  choosePlace(): Promise<string | null>;
  create(name: string): Promise<Project>;
  open(): Promise<Opened | null>;
  setUp(id: string): Promise<Opened>;
  clone(id: string, source: CloneSource): Promise<Project>;
  stopClone(id: string): Promise<void>;
  onProgress(handler: (progress: { id: string } & CloneProgress) => void): Promise<() => void>;
  owners(): Promise<unknown>;
  repositories(): Promise<unknown>;
  branch(project: string): Promise<string>;
  putOnGitHub(project: string, owner: string, name: string, isPrivate: boolean): Promise<{ repository: string; branch: string }>;
}

export type Busy = "choosing" | "creating" | "cloning" | "settingUp" | "github";

export interface NewProjectSheet {
  way: Way;
  busy: Busy | null;
  problem: Problem | null;
  place: string | null;
  name: string;
  /** Also create it on GitHub. */
  onGitHub: boolean;
  owner: string | null;
  /** The repository's name once the person changed it; until then it follows the project's. */
  repository: string | null;
  isPrivate: boolean;
  owners: string[] | null;
  /** Why GitHub's lists can't be read (gh missing or signed out). */
  githubProblem: Problem | null;
  /** Clone's one field: an address, or words to find a repository by. */
  source: string;
  picked: string | null;
  repositories: { list: GitHubRepository[]; more: boolean } | null;
  progress: CloneProgress | null;
  /** The folder with no git that waits for a yes. */
  setup: Setup | null;
  /** The project is on this computer, and this is about GitHub alone: after a try that failed, or from Publish. */
  github: { project: Project; branch: string | null; request: string | null } | null;
}

const EMPTY: NewProjectSheet = {
  way: "create", busy: null, problem: null, place: null, name: "", onGitHub: false, owner: null, repository: null, isPrivate: true, owners: null, githubProblem: null,
  source: "", picked: null, repositories: null, progress: null, setup: null, github: null,
};

/** The repository the button would make. */
export function repositoryOf(sheet: Pick<NewProjectSheet, "owner" | "repository" | "name" | "github">): string {
  return sheet.repository ?? repositoryName(sheet.github?.project.name ?? sheet.name);
}

export function cloneSource(sheet: Pick<NewProjectSheet, "source" | "picked">): CloneSource | null {
  if (looksLikeAddress(sheet.source)) return { kind: "address", address: sheet.source.trim() };
  return sheet.picked ? { kind: "repository", repository: sheet.picked } : null;
}

export function createNewProject(
  ports: { newProject?: NewProjectPort; diagnostics?: { githubRecover(action: "signIn" | "installCli"): Promise<string> }; newID(): string },
  read: () => NewProjectSheet | null, set: (sheet: NewProjectSheet | null) => void, failureOf: (error: unknown) => Failure, hooks: {
    /** The project joins the window's list. */
    added(project: Project): void;
    /** New request with it picked, and the caret in its field. */
    land(project: Project): void;
    published(request: string): void;
  }) {
  const port = ports.newProject;
  /** What follows once there is a project; New request unless whoever opened the sheet has something else in mind. */
  let then: ((project: Project) => void) | null = null;
  let clone: string | null = null;
  let listening = false;
  let reading = false;

  const change = (next: Partial<NewProjectSheet>) => { const sheet = read(); if (sheet) set({ ...sheet, ...next }); };
  const failed = (error: unknown) => change({ busy: null, progress: null, problem: problemOf(failureOf(error)) });

  function done(project: Project) {
    const next = then ?? hooks.land;
    then = null;
    set(null);
    next(project);
  }

  async function readPlace() {
    try {
      const place = await port!.place();
      if (!read()?.place) change({ place });
    } catch (error) { failed(error); }
  }

  /** GitHub's lists, only once they're needed: the accounts for a new repository, the repositories to clone. */
  async function readGitHub() {
    const sheet = read();
    if (!sheet || !port || reading) return;
    const owners = (sheet.onGitHub || sheet.github) && !sheet.owners;
    const repositories = sheet.way === "clone" && !sheet.github && !sheet.repositories;
    if (!owners && !repositories) return;
    reading = true;
    try {
      if (owners) {
        const list = parseOwners(await port.owners());
        change({ owners: list, owner: read()?.owner ?? list[0] ?? null, githubProblem: null });
      }
      if (repositories) change({ repositories: parseRepositories(await port.repositories()), githubProblem: null });
    } catch (error) {
      reading = false;
      return change({ githubProblem: problemOf(failureOf(error)) });
    }
    reading = false;
    // The other list, when the person moved on meanwhile.
    void readGitHub();
  }

  async function putOnGitHub(project: Project, request: string | null): Promise<void> {
    const sheet = read();
    if (!sheet || !port) return;
    const stage = sheet.github ?? { project, branch: null, request };
    const name = repositoryOf(sheet);
    if (!sheet.owner) return change({ github: stage, busy: null, problem: null });
    change({ busy: "github", problem: null });
    try {
      await port.putOnGitHub(project.id, sheet.owner, name, sheet.isPrivate);
    } catch (error) {
      // The project is made and stays; only GitHub is tried again.
      const problem = problemOf(failureOf(error));
      return change({ busy: null, github: stage, repository: name, problem });
    }
    if (request) {
      set(null);
      hooks.published(request);
    } else done(project);
  }

  return {
    available: !!port,
    open(start: { way?: Way; then?: (project: Project) => void } = {}) {
      if (!port || read()?.busy) return;
      then = start.then ?? null;
      set({ ...EMPTY, way: start.way ?? "create" });
      void readPlace();
      void readGitHub();
      if (!listening) {
        listening = true;
        void port.onProgress(({ id, step, percent }) => { if (id === clone) change({ progress: { step, percent } }); });
      }
    },
    /** From Publish: this project has no remote. */
    openForGitHub(project: Project, request: string) {
      if (!port || read()?.busy) return;
      then = null;
      set({ ...EMPTY, github: { project, branch: null, request } });
      void readGitHub();
      port.branch(project.id).then((branch) => {
        const stage = read()?.github;
        if (stage) change({ github: { ...stage, branch } });
      }, failed);
    },
    /** Closing never stops half way: a clone is stopped by its own button, and what's being made is waited for. */
    close() {
      const sheet = read();
      if (!sheet || sheet.busy) return;
      if (sheet.github && !sheet.github.request) return done(sheet.github.project);
      then = null;
      set(null);
    },
    choose(way: Way) {
      if (read()?.busy) return;
      change({ way, problem: null, setup: null });
      void readGitHub();
    },
    edit(next: Partial<Pick<NewProjectSheet, "name" | "onGitHub" | "owner" | "repository" | "isPrivate" | "source" | "picked">>) {
      change({ ...next, problem: null });
      if (next.onGitHub) void readGitHub();
    },
    checkGitHub: readGitHub,
    /** The app's own way to gh: Terminal with gh's sign-in, or Homebrew's install. */
    async setUpGitHub(action: "signIn" | "installCli") {
      if (!ports.diagnostics) return;
      try {
        if (await ports.diagnostics.githubRecover(action) === "ready") await readGitHub();
      } catch (error) { failed(error); }
    },
    async choosePlace() {
      if (!port || read()?.busy) return;
      change({ busy: "choosing", problem: null });
      try {
        const place = await port.choosePlace();
        change({ busy: null, ...(place && { place }) });
      } catch (error) { failed(error); }
    },
    async create() {
      const sheet = read();
      if (!sheet || !port || sheet.busy) return;
      change({ busy: "creating", problem: null });
      let project: Project;
      try {
        project = await port.create(sheet.name);
      } catch (error) { return failed(error); }
      hooks.added(project);
      if (sheet.onGitHub) await putOnGitHub(project, null);
      else done(project);
    },
    async putOnGitHub() {
      const stage = read()?.github;
      if (stage && !read()?.busy) await putOnGitHub(stage.project, stage.request);
    },
    async clone() {
      const sheet = read();
      const source = sheet && cloneSource(sheet);
      if (!source || !port || sheet.busy) return;
      clone = ports.newID();
      change({ busy: "cloning", problem: null, progress: null });
      try {
        const project = await port.clone(clone, source);
        hooks.added(project);
        done(project);
      } catch (error) {
        if (failureOf(error).reason === "cancelled") change({ busy: null, progress: null });
        else failed(error);
      } finally {
        clone = null;
      }
    },
    async stopClone() {
      if (clone) await port?.stopClone(clone);
    },
    async openFolder() {
      if (!port || read()?.busy) return;
      change({ busy: "choosing", problem: null });
      try {
        const opened = await port.open();
        if (!opened) return change({ busy: null });
        take(opened);
      } catch (error) { failed(error); }
    },
    async setUp() {
      const setup = read()?.setup;
      if (!setup || !port || read()?.busy) return;
      change({ busy: "settingUp", problem: null });
      try {
        const opened = await port.setUp(setup.id);
        take(opened);
        if (opened.kind === "setup") change({ problem: { reason: "filesChanged", message: "The folder changed since you looked. Check what goes in, then set git up again.", commands: [] } });
      } catch (error) { failed(error); }
    },
  };

  function take(opened: Opened) {
    if (opened.kind === "added") {
      hooks.added(opened.project);
      return done(opened.project);
    }
    const { kind: _kind, ...setup } = opened;
    change({ busy: null, setup });
  }
}
