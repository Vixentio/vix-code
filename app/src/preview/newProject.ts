// The New project sheet's Rust side for the preview: `&new=signedout|missing` for gh, `&new=identity` for a git with no
// name, `&new=offline` for GitHub failing after the project was made, `&new=slow` for a clone that stays under way,
// `&new=git` for a folder that is a repository already.

import type { Project } from "../ipc.ts";

const day = 86_400_000;

export function previewNewProject(mode: string | null, emit: (event: string, payload: unknown) => void, created: () => void) {
  let place = "/Users/ada/Developer";
  let stop: (() => void) | null = null;
  const project = (name: string): Project => ({ id: `p-${name}`, name, root: `${place}/${name}` });
  const later = <T>(answer: () => T, ms = 400) => new Promise<T>((resolve, reject) => setTimeout(() => { try { resolve(answer()); } catch (error) { reject(error); } }, ms));
  const gh = () => {
    if (mode === "signedout") throw { reason: "ghSignedOut", message: "Sign in to GitHub with gh to see live status" };
    if (mode === "missing") throw { reason: "ghUnavailable", message: "Couldn’t read GitHub status." };
  };
  const ago = (days: number) => new Date(Date.now() - days * day).toISOString();
  return (command: string, args: Record<string, unknown>): unknown => {
    switch (command) {
      case "new_project_place": return { folder: place };
      case "new_project_choose_place": place = "/Users/ada/Work"; return { folder: place };
      case "new_project_create": return later(() => {
        if (mode === "identity") throw { reason: "gitIdentityMissing",
          message: "Git signs each commit with your name and email, and user.name and user.email aren’t set. Run this in a terminal, then try again.",
          lines: ["git config --global user.name \"Your Name\"", "git config --global user.email \"you@example.com\""] };
        if (String(args.name).trim() === "acme-web") throw { reason: "folderTaken", message: "There’s already a folder called acme-web there. Choose another name, or open that folder." };
        return project(String(args.name).trim());
      });
      case "new_project_open": return later(() => mode === "git" ? { kind: "added", project: project("orders") } : {
        kind: "setup", id: "s1", name: "recipes", folder: "/Users/ada/Documents/recipes", files: 148, bytes: 3_420_000,
        leftOut: [".DS_Store", ".env", ".env.local", "deploy.pem", "dist/", "node_modules/"], leftOutMore: 0,
      });
      case "new_project_set_up": return later(() => ({ kind: "added", project: { id: "p-recipes", name: "recipes", root: "/Users/ada/Documents/recipes" } }));
      case "new_project_clone": {
        const source = args.source as { address?: string; repository?: string };
        const name = (source.repository ?? source.address ?? "").replace(/\.git$/, "").split("/").pop()!;
        return new Promise((resolve, reject) => {
          let percent = 0;
          const timer = setInterval(() => {
            percent = Math.min(percent + 9, mode === "slow" ? 45 : 100);
            emit("new-project://clone", { id: args.id, step: "receiving", percent });
            if (percent === 100) { clearInterval(timer); resolve(project(name)); }
          }, 120);
          stop = () => { clearInterval(timer); reject({ reason: "cancelled", message: "Stopped. Nothing was kept." }); };
        });
      }
      case "new_project_clone_stop": stop?.(); return null;
      case "github_owners": return later(() => { gh(); return ["ada", "acme"]; });
      case "github_repositories": return later(() => {
        gh();
        return { more: false, repositories: [
          { name: "acme/orders", private: true, pushedAt: ago(0.1) }, { name: "ada/dotfiles", private: false, pushedAt: ago(1) },
          { name: "acme/design-tokens", private: true, pushedAt: ago(4) }, { name: "ada/recipes", private: false, pushedAt: ago(12) },
          { name: "acme/marketing-site", private: true, pushedAt: ago(31) }, { name: "ada/advent-2025", private: true, pushedAt: ago(370) },
        ] };
      });
      case "project_github_branch": return "main";
      case "project_put_on_github": return later(() => {
        if (mode === "offline") throw { reason: "githubUnavailable", message: "GitHub didn’t answer. Check your connection and try again." };
        created();
        return { repository: `${String(args.owner)}/${String(args.name)}`, branch: "main" };
      });
      default: return undefined;
    }
  };
}
