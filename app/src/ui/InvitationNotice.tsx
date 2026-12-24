// A team invitation, wherever the person is: a card at the window's top right with Join, until they join, decline it or put it
// away. Once joined it says so, with the one thing hosting still needs when the team's code isn't here. Settings › Teams
// has the same invitations, so the card stays away while that page is open.

import { Button, FLOAT, ICON_TRIGGER_SM } from "@vixentio/ui";
import { X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { invitationDetail, invitationLine, shownInvitations } from "../model/teamPeople.ts";
import { THIS_HOST } from "../model/words.ts";
import { useStore } from "./useStore.ts";

export function InvitationNotice() {
  const [{ teamPeople: { invitations, declined }, teamProjects, view, account }, store] = useStore();
  const [away, setAway] = useState<readonly string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  if (!account?.signedIn || invitations.unavailable || (view.kind === "settings" && view.section === "account")) return null;
  const putAway = (id: string) => { setAway([...away, id]); setProblem(null); };
  const invitation = shownInvitations(invitations.list ?? [], declined).find((each) => !away.includes(each.invite));
  const { joined, pending } = invitations;
  if (invitation) {
    const failed = invitations.problem?.id === invitation.invite ? invitations.problem.words : null;
    return (
      <Card label="Team invitation" title={invitationLine(invitation)} detail={invitationDetail(invitation)} problem={failed} close={() => putAway(invitation.invite)}>
        <Button variant="primary" disabled={!!pending} onClick={() => void store.teamPeople.accept(invitation.invite)}>{pending ? "Joining…" : "Join"}</Button>
        <Button variant="plain" disabled={!!pending} onClick={() => store.teamPeople.decline(invitation.invite)}>Decline</Button>
      </Card>
    );
  }
  if (!joined || away.includes(joined)) return null;
  const missing = teamProjects.filter((link) => link.teamTitle === joined && (link.role === "owner" || link.role === "editor") && link.localProjectIds?.length === 0);
  const [first] = missing;
  return (
    <Card label="Team joined" title={`You joined ${joined}.`} problem={problem} close={() => putAway(joined)}
      detail={first ? `To run agents on ${missing.length === 1 ? first.name : "its projects"} here, ${THIS_HOST.inSentence} needs a clone.` : null}>
      {first && (missing.length === 1
        ? <Button variant="primary" onClick={() => void store.cloneTeamProject(first).then(setProblem)}>Clone {first.name}…</Button>
        : <Button variant="primary" onClick={() => store.show({ kind: "settings", section: "hosting" })}>Choose projects</Button>)}
    </Card>
  );
}

function Card({ label, title, detail, problem, close, children }: {
  label: string; title: string; detail: string | null; problem: string | null; close: () => void; children: ReactNode;
}) {
  return (
    <section aria-label={label} className={`fixed top-14 right-4 z-40 w-80 p-3.5 text-[13px] ${FLOAT}`}>
      <div className="flex items-start gap-2">
        <div role="status" className="min-w-0 flex-1">
          <p className="font-medium break-words text-fg">{title}</p>
          {detail && <p className="mt-1 text-xs text-fg-secondary">{detail}</p>}
          {problem && <p className="mt-1 text-xs text-danger">{problem}</p>}
        </div>
        <button type="button" aria-label="Put away" className={ICON_TRIGGER_SM} onClick={close}><X size={13} aria-hidden /></button>
      </div>
      <div className="mt-3 flex gap-2 empty:hidden">{children}</div>
    </section>
  );
}
