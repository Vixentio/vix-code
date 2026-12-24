// Settings › Hosting: the team projects whose code isn't on this computer, so nothing can run on them here. Each has the one
// next step: clone it with the person's own GitHub sign-in, or (the team's owner) tell the team where it moved.

import { Button } from "@vixentio/ui";
import { useState } from "react";

import type { TeamProject } from "../model/cloud.ts";
import { THIS_HOST } from "../model/words.ts";
import { projectKey } from "../computerStore.ts";
import { Setting, SettingsGroup } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

export function TeamFolders() {
  const [{ teamProjects }] = useStore();
  const missing = teamProjects.filter((link) => (link.role === "owner" || link.role === "editor") && link.localProjectIds?.length === 0);
  if (!missing.length) return null;
  return (
    <SettingsGroup title="Team projects without a folder here" terms={["Clone", "Repository moved"]}
      description={`Agents work on a project’s files, so ${THIS_HOST.inSentence} needs them before it can host.`}>
      {missing.map((link) => <TeamFolder key={projectKey(link)} link={link} />)}
    </SettingsGroup>
  );
}

function TeamFolder({ link }: { link: TeamProject }) {
  const [, store] = useStore();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { moved } = link;
  const run = async () => {
    setBusy(true);
    setProblem(null);
    setProblem(moved ? await store.teamProjectMoved(link, moved.id) : await store.cloneTeamProject(link));
    setBusy(false);
  };
  return (
    <Setting label={link.name} detail={problem ? <span role="alert" className="text-warning">{problem}</span>
      : moved ? `Your folder is ${moved.repository} now, and ${link.teamTitle} still has the old address.` : link.teamTitle}>
      <Button disabled={busy} onClick={() => void run()}>{busy ? "Looking…" : moved ? "Use this address" : "Clone…"}</Button>
    </Setting>
  );
}
