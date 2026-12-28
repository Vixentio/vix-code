// What stands of a finished answer and what folds under "Implementation details" (model/answer.ts).
import assert from "node:assert/strict";
import { test } from "node:test";

import { foldsFor, leftOpen, splitAnswer } from "../src/model/answer.ts";

const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);
/** The two parts, once it is sure that no line went missing and none stands twice. */
function split(text: string, how?: Parameters<typeof splitAnswer>[1]) {
  const { main, details } = splitAnswer(text, how);
  const empty = (line: string) => /^(#{1,6} |\*\*[^*]+\*\*:?$|[A-Z][\w’' ]+:$)/.test(line);
  assert.deepEqual([...lines(main), ...lines(details)].filter((line) => !empty(line)).sort(), lines(text).filter((line) => !empty(line)).sort());
  return { main, details };
}

const REPORT = `The invite button works again.

## What was wrong
\`InviteDialog\` read the role before \`useMembers()\` had loaded, so \`handleInvite()\` failed.

## What changed
- \`src/team/InviteDialog.tsx\`: waits for the members, and says so while it does, instead of closing on the first press
- \`src/team/useMembers.ts\`: returns \`loading\`, so whoever shows the list knows whether it is empty or still on its way

## Tests
\`npm test\`: 48 passed, 0 failed. \`npm run typecheck\`: clean.

## Limits
- I couldn't send a real email here, so the mail itself is unverified.
- The list still loads every member at once, which is slow for a team of several hundred.`;

test("a report with sections: the outcome and what is left stand, the technical ones fold", () => {
  const { main, details } = split(REPORT);
  assert.match(main, /^The invite button works again\.\n\n## Limits\n- I couldn't send[^]*several hundred\.$/);
  assert.match(details, /^## What was wrong[^]*## What changed\n- `src\/team\/Inv[^]*## Tests[^]*clean\.$/);
  assert.doesNotMatch(main, /handleInvite|48 passed/);
});

test("the agent's own heading decides, at any level, in bold or with a colon, and nothing is folded before it", () => {
  for (const heading of ["## Implementation details", "# Implementation Details", "**Implementation details**", "**Implementation details:**", "Implementation details:"]) {
    assert.deepEqual(split(`The toggle is in the header and the choice is kept.\n\n${heading}\n\n- \`Header.tsx\` holds the toggle\n- saved in \`localStorage\``),
      { main: "The toggle is in the header and the choice is kept.", details: "- `Header.tsx` holds the toggle\n- saved in `localStorage`" }, heading);
  }
  const code = "See:\n\n```md\n## Implementation details\n```\n\nThat is the heading.";
  assert.deepEqual(split(code), { main: code, details: "" }, "not one inside code");
  const only = "## Implementation details\n\nIt is one object.";
  assert.deepEqual(split(only), { main: only, details: "" }, "with nothing over it, it is the answer");
});

test("what isn't done or wasn't checked never stands under the fold only", () => {
  const under = "\n\n## Implementation details\n\n- `Header.tsx` holds the toggle\n- The e2e tests were not run: there is no browser here";
  const silent = split("The toggle is in the header and the choice is kept." + under);
  assert.match(silent.main, /kept\.\n\n- The e2e tests were not run/);
  assert.equal(silent.details, "- `Header.tsx` holds the toggle");
  // Speaking of one thing over the fold doesn't cover the others under it.
  const said = split("The toggle is in the header. I couldn't check it on a phone." + under + "\n- The migration failed on the live database\n- 3 of 12 tests fail\n- Two visits can't overlap: `save()` refuses the second");
  assert.match(said.main, /phone\.\n\n- The e2e tests were not run[^\n]*\n- The migration failed on the live database\n- 3 of 12 tests fail$/);
  assert.match(said.details, /can't overlap/, "what the app won't allow isn't open");
  const limits = split("The toggle is in the header.\n\n## Implementation details\n\nOne component.\n\n### Known issues\n- The icon is a little small");
  assert.match(limits.main, /\n\n### Known issues\n- The icon is a little small$/);
  // A list of what wasn't done says so: it never stands under the list before it.
  const browsers = split("It works in these browsers:\n\n- Chrome\n- Firefox\n\n## Implementation details\n\nOne component.\n\n### Not tested\n- Safari\n- Windows");
  assert.match(browsers.main, /- Firefox\n\n### Not tested\n- Safari\n- Windows$/);
  const steps = `The export works.\n\n## What I changed\n- \`src/export.ts\`: writes the file\n- Names with a comma can’t be exported yet\n\n## How to use it\n1. Open Orders.\n2. Press Export.\n${"The file has one line for each order, with its table and what it cost. ".repeat(8)}`;
  assert.match(split(steps).main, /works\.\n\n[^]*comma can’t be exported yet\n\n## How to use it/, "it keeps its place");
  const long = "- `src/list/more.ts`: more of the same, said at some length so the whole is long\n".repeat(7);
  assert.match(split(`Search works in every list now.\n\nWhat changed:\n${long}\n**Tests**\n\n- \`npm test\` passed\n- The browser tests failed twice and I left them`).main, /now\.\n\n- The browser tests failed twice and I left them$/);
  assert.doesNotMatch(split(REPORT).main, /handleInvite\(\)` failed/, "what failed before the change isn't open");
});

test("a command for the person stands with the line that leads to it, and so does a question at the end", () => {
  const files = "- `src/mail/send.ts`: uses the account's own address, with a retry when the server says to wait\n".repeat(7);
  const command = split(`The mail is sent through your account now.\n\n## What I changed\n${files}\nRun this once, with your password:\n\n\`\`\`sh\nnpx mail login\n\`\`\``);
  assert.match(command.main, /account now\.\n\nRun this once, with your password:\n\n```sh\nnpx mail login\n```$/);
  assert.match(split(`It is sent.\n\n## Implementation details\n\nOne file.\n\nRun this:\n\n\`\`\`bash\nnpx mail login\n\`\`\``).main, /^It is sent\.\n\nRun this:\n\n```bash/);
  assert.match(split(`The mail is sent.\n\n## What I changed\n${files}\nShould the old address keep working?`).main, /^The mail is sent\.\n\nShould the old address keep working\?$/);
});

test("in doubt more is shown: short answers, headings it doesn't know, other languages, and one that starts with the details", () => {
  const files = "- `src/keys.ts`: reads the new one and falls back to the old one until tonight\n".repeat(9);
  for (const text of [
    "Done. The badge is red now, in the list and on the page.\n\n- `Badge.tsx`",
    `## What changed\n${files}`,
    `Der Knopf geht wieder.\n\n## Was sich ändert\n${"Die Liste lädt zuerst, und der Dialog wartet auf sie, bevor er etwas zeigt.\n\n".repeat(9)}`,
  ]) assert.equal(split(text).details, "", text.slice(0, 30));
  const keys = split(`The keys are rotated.\n\n## Important\nThe old key stops working tonight.\n\n## Files changed\n${files}`);
  assert.equal(keys.main, "The keys are rotated.\n\n## Important\nThe old key stops working tonight.");
});

test("a list keeps its items, their code and what goes on under them", () => {
  const text = "Both work now.\n\n1. Open it:\n\n   ```sh\n   npm start\n   ```\n\n   and wait.\n2. Press it.\n\n## Implementation details\n\nOne file.";
  assert.equal(split(text).main, "Both work now.\n\n1. Open it:\n\n   ```sh\n   npm start\n   ```\n\n   and wait.\n2. Press it.");
});

test("nothing folds for a question or where no file changed; one that may be a question folds what its agent marked", () => {
  assert.deepEqual([foldsFor("Make it red", true), foldsFor("Make it red", false), foldsFor("Can you make it red?", true), foldsFor("Explain how it is stored, and fix the name", true), foldsFor("Fix it and say in detail what you did", true)],
    ["details", "nothing", "marked", "nothing", "nothing"]);
  assert.deepEqual(split(REPORT, { folds: "nothing" }), { main: REPORT, details: "" });
  assert.deepEqual(split(REPORT, { folds: "marked" }), { main: REPORT, details: "" });
  assert.equal(split("It is red.\n\n## Implementation details\n\nOne file.", { folds: "marked" }).details, "One file.");
});

test("while it is written its details go under the fold at once, and their heading never shows", () => {
  const text = "It is red now.\n\n## Implementation details\n\nOne token in `theme.css`.";
  for (let at = 1; at <= text.length; at += 1) {
    const { main, details } = splitAnswer(text.slice(0, at), { writing: true });
    assert.ok("It is red now.".startsWith(main), `${at}: ${main}`);
    assert.doesNotMatch(details, /Implementation/);
  }
  assert.equal(splitAnswer("It is red now.\n\n## In the", { writing: true }).main, "It is red now.\n\n## In the", "another heading shows");
  // What a long report folds in the end is never read first and then taken away.
  let most = 0;
  for (let at = 1; at <= REPORT.length; at += 1) {
    const { main } = splitAnswer(REPORT.slice(0, at), { writing: true });
    assert.doesNotMatch(main, /useMembers\(\)|src\/team|48 passed/);
    most = Math.max(most, main.length);
  }
  assert.ok(most <= split(REPORT).main.length + "## What was wrong".length + 2);
});

test("words that are being read are never taken away", () => {
  const texts = [REPORT,
    "The search works in every list now, and it remembers the last words you searched for.\n\nTo get there I moved the reading of the words out of `SearchBox` and into `useSearch`, so that every list asks the same place, and `Orders` no longer does it on its own.\n\nTry it with a name.",
    `Both lists work.\n\n- \`src/list/more.ts\`: reads more\n- the rest is as it was\n\nThe list uses \`useList\`, \`usePage\` and \`useSort\` now. ${"It reads one page at a time and keeps the place you were at. ".repeat(12)}`];
  for (const text of texts) {
    let read = "";
    for (let at = 1; at <= text.length; at += 1) {
      const { main } = splitAnswer(text.slice(0, at), { writing: true });
      for (const line of lines(read)) if (!/^#|^[-*] ?$/.test(line)) assert.ok(main.includes(line), `${at}: ${line}`);
      read = main;
    }
    for (const line of lines(read)) if (!/^#/.test(line)) assert.ok(split(text).main.includes(line), `at the end: ${line}`);
  }
});

test("what an agent leaves for the person, in its own words", () => {
  for (const words of ["3 of 12 tests fail.", "The build fails since the last change.", "I won’t remove the login check: it keeps strangers out.", "I need the Stripe key to go on.", "I stopped there, because the two files disagree."])
    assert.deepEqual(leftOpen(`The page is there.\n\n${words}`), [words]);
  assert.deepEqual(leftOpen("Which of the two should stay? I left both in."), ["Which of the two should stay?"]);
  assert.deepEqual(leftOpen("48 passed, 0 failed. No test fails. Nothing failed."), []);
  assert.deepEqual(leftOpen("Both pages work. I couldn’t open the bills on a phone: there is no browser here.\n\n- The **mail** itself is unverified."),
    ["I couldn’t open the bills on a phone: there is no browser here."], "one thing it didn't check says enough; its answer has the rest");
  // What doesn't work or waits for the person goes before what wasn't looked at.
  assert.deepEqual(leftOpen("It fits. I didn’t check the print view. 3 of 12 tests fail. You need to run the migration yourself."), ["3 of 12 tests fail.", "You need to run the migration yourself."]);
  // That it left the others' work alone is no news: they answer for it.
  assert.deepEqual(leftOpen("It fits. I didn’t check the other three pages, since they belong to other people."), []);
  assert.deepEqual(leftOpen("It fits.\n\nNot checked: the other four pages, which belong to other people. The printed bill is untested."), ["The printed bill is untested."]);
  assert.deepEqual(leftOpen("I checked both widths.\n\nShould the total stay at the top?"), ["Should the total stay at the top?"]);
  assert.deepEqual(leftOpen("## What was wrong\nThe form couldn't be sent.\n\n## What changed\nIt waits now. Users couldn't see why."), []);
  assert.deepEqual(leftOpen("```sh\nnpm test # not tested\n```"), []);
});
