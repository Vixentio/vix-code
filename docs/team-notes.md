# Notes to the team

On a team request, what someone types goes to the agent as guidance. **Note to the team**, a switch at the message box,
sends the words to the people instead. The server's side is `docs/platform/team-notes.md` in the Vixentio repository.
With an older server, or with notes off for the team, none of this shows.

- **The switch** starts at **To the agent** each time a request opens, and the send button says which it is. The words
  come along when it's switched. A note takes no attachments, prompts or queue. A possible password or key stops it.
- **A note** stands in the request's thread with its author, its time and the words Note to the team. On a teammate's
  request it stands between the guidance by time; under an agent's own conversation the notes come after it, the oldest
  first. Its author and the team's owner can delete it.
- **One that didn't go** says why and waits with Retry, also after looking at another request. Quitting forgets it.
- **No agent reads a note.** It goes out only as `teamNoteAdd`, never as guidance. Continue here, briefs and hand-overs
  don't read notes, and a host may not ask for them (`HOST_SHARING_ACTIONS`). Tests hold both.

Notes are read with the request's other reads: when it opens, after a hint, and every 30 seconds.

Code: `app/src/model/teamNotes.ts`, `app/src/ui/TeamNotes.tsx`, and the watch in `app/src/model/team.ts`. Preview:
`app/src/preview/teamNotes.ts` (`&notes=1`).
