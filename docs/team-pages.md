# Team pages

An agent writes an HTML file: a report, a plan, a mock-up. **Share this page with the team…**, beside Preview page in the
file's diff, shares it with the project's team. The server's side is `docs/platform/team-pages.md` in the Vixentio
repository. With an older server, or with pages off for the team, none of this shows.

- **The sheet** shows the exact text that would be shared, what teammates won't see (scripts, files kept outside the page,
  links elsewhere, fields), and the page itself in the preview window. A possible password or key stops it and is named
  with its line. Nothing leaves before Share.
- **Again** from the same file is the next version: it takes the place of the one before, and comments say which version
  they were about. Which file became which page is kept on this computer (`vixcode.teamPages`), so from another computer
  the file becomes a new page.
- **Team pages**, in the sidebar's More menu, lists them. Open page shows one in the preview window. The page is read again
  when it's opened and by Refresh.
- **Send to the agent** on a comment shows the words first, as a teammate's quoted words. For a request on this computer
  they go into its message box, unsent. For a teammate's request they are guidance, and whoever drives it decides.

Sharing and opening a page need the preview window, which is on the Mac. Elsewhere people read pages on the web.

Code: `app/src/model/pageHtml.ts` (the text made safe; the website has the same file, keep them the same),
`app/src/model/teamPages.ts`, `app/src/teamPageStore.ts`, `app/src/ui/SharePage.tsx`, `app/src/ui/TeamPages.tsx`,
`src-tauri/src/team_page.rs`. Preview: `app/src/preview/teamPages.ts` (`&teampages=…`).
