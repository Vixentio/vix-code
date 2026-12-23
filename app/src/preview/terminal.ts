// Development only: a scripted stand-in for the Rust core's terminals (`?preview=lanes&tab=terminal`). It answers the
// terminal commands and plays short sessions, so the pane can be looked at in a browser. Nothing here runs anything.
//   &terminals=tabs      the shell, a Claude Code tab and a `npm run dev` command tab
//   &terminals=split     the same, the Claude Code tab beside the shell
//   &terminals=big       the shell and Claude Code, filling the work area (big terminal)
//   &terminals=restored  tabs kept from the last run: a fresh shell under "Restarted after Vix Code quit", and one ended
//   &terminals=ended     a Codex tab whose program ended
//   &terminals=menu      the new-tab menu open (agents found on this computer, Custom command…)
//   &terminals=command   Custom command with a pipe, refused with its sentence
//   &terminals=quote     output selected, Add to message pressed, the quote in the composer
//   &terminals=closing   a tab with `npm run dev` asked to close: the question over it
//   &terminals=find      Find in the terminal, with a match selected
//   &terminals=picture   a chart a program printed (iTerm2's inline picture), in pieces, with output after it
//
// And a project's own terminals, as tabs of the strip, on any preview (`&pages=`; the first in acme-web):
//   &pages=one           one terminal tab in front, beside the page the preview opens
//   &pages=beside        the same, with that page in front
//   &pages=several       three tabs in two projects, one kept from the last run and named "server"
//   &pages=split         two shells beside each other in one tab
//   &pages=menu          the arrow beside + open; &pages=projects the header's list of projects
//   &pages=closing       `npm run dev` running and its tab asked to close
//   &pages=find|quote    find with a match; output added to the message beside it
//   &pages=none          a terminal asked for (with ?preview=firstrun: no project yet)

import { emit } from "@tauri-apps/api/event";

import { previewSignedIn } from "./agentsRuntime.ts";
import type { Store } from "../store.ts";
import type { Machine, MachineAddress } from "../terminal/machines.ts";

const PROMPT = "\x1b[38;2;163;163;163mthread-7f3a\x1b[0m \x1b[38;2;138;138;138mon\x1b[0m vixentio/refund-dialog \x1b[38;2;237;237;237m$\x1b[0m ";

const SESSION: [number, string][] = [
  [80, "Last login: Thu Dec 18 09:41 on ttys004\r\n"],
  [120, PROMPT],
  [400, "git status --short\r\n"],
  [460, " M src/orders/RefundDialog.tsx\r\n M src/orders/refunds.ts\r\n?? src/orders/RefundDialog.test.tsx\r\n"],
  [520, PROMPT],
  [800, "pnpm test refunds\r\n"],
  [900, "\r\n> acme-web@2.4.0 test /Users/ada/Library/Application Support/ai.vixentio.code/Engine/Agents/thread-7f3a\r\n> vitest run refunds\r\n\r\n"],
  [1100, " \x1b[32m✓\x1b[0m src/orders/refunds.test.ts \x1b[2m(14 tests)\x1b[0m 38ms\r\n"],
  [1200, " \x1b[31m✗\x1b[0m src/orders/RefundDialog.test.tsx \x1b[2m(3 tests | 1 failed)\x1b[0m 61ms\r\n"],
  [1300, "   \x1b[31m→ shows the new total before confirmation\x1b[0m\r\n\r\n"],
  [1400, " Test Files  \x1b[31m1 failed\x1b[0m | \x1b[32m1 passed\x1b[0m (2)\r\n      Tests  \x1b[31m1 failed\x1b[0m | \x1b[32m16 passed\x1b[0m (17)\r\n\r\n"],
  [1500, PROMPT],
];

/** A bar chart, 320 × 160, as `imgcat` prints it. */
const CHART = [
  "iVBORw0KGgoAAAANSUhEUgAAAUAAAACgCAIAAADywSLLAAAC4ElEQVR42u3WQQ3DMBBE0bDovRD2Gi4FU26h1HMpWJZG9ibvqwBGyT6lx0tS2w",
  "6PQAJYEsCSAJYAlgSwJIAlASwBLAlgSQBLAEsCWBLAkgCWAJYEsCSApaW9r0/oB7D0PMAlabgc4Lk9vsCSv9ASwABLAAMsASwJYAlggCWAAZYA",
  "lgAGWP06v7/QD2CABTDAEsAAC2CAARbAAAMsgAGWAAZYAAMMsAAGGGABDLAABhhgAQwwwAIYYAlggAUwwAALYIABFsAAC2CAARbAAAMsgAGWAA",
  "ZYAAMMsAAGGGABDLAEMMC6iR+AARbAAAMMMMAAAwwwwAALYIAXAS71Keeny4Dl5QDP7fEF9gX2BfYXWgA/YwDAAhhggAEGGGCAAQYYYAEMMMDi",
  "B2CAAQYYYAFsAMACGGCAxQ/AAAMMMMACGGCABTDAAAMMMMAC2ACABTDAAIsfgAEGGGCAna8nYADAAAMMMMAAAwwwwAADDDDAAAMMMMAAAwwwwA",
  "AD7Hw9AQMABhhggAEGmB+AAQYYYICdrydgAMAAAwwwwAADDDDAAAMMsPM1AGCAXY8BAAPsfA0AGGADDAAYYAMAzgOuPuVengEGDA7IAZ5D4Qvs",
  "+2OAv9AAGwAwwK7HAIABdr4GAAywAQYADLABAAPsegwAGGDnawDAABsAcD/AXp4BBgDsegwAGGADDAAYYAMMANj1GAAwwAYYADDABhgAsJdngA",
  "EAux4DAAbYAAMABtgAAwB2PQYADLDrMQBggA0wAGAvzwADAHY9BgAMsAEGAAywAQYA7OUZYADArscAgAE2wACAATbAAIBdjwEAA+x6DAAYYAMM",
  "ANjLM8AAgF2PAQADbIABAANsgAEAe3kGGLAn4Bou9+wMMKDLgBzgmsoX2AAD/IV2PQYADLABBgAMsAEGAOzlGWAAwK7HAIABNsAAgAE2wACAXY",
  "8BAPcDLGm3AJYAlgSwJIAlgCUBLAlgSQBLAEvapD95LsUfbnYJLwAAAABJRU5ErkJggg==",
].join("");
const PICTURE: [number, string][] = [
  [80, PROMPT],
  [200, "imgcat build/refunds-per-day.png\r\n"],
  [300, `\x1b]1337;File=name=eA==;inline=1:${CHART.slice(0, 300)}`],
  [360, `${CHART.slice(300)}\x07\r\n`],
  [420, "Refunds per day, last 7 days\r\n"],
  [500, PROMPT],
];

const AGENT: Record<string, { title: string; screen: [number, string][] }> = {
  claudeCode: {
    title: "Claude Code",
    screen: [
      [150, "\x1b[38;2;217;119;87m╭──────────────────────────────────────────────╮\x1b[0m\r\n"],
      [160, "\x1b[38;2;217;119;87m│\x1b[0m \x1b[1mClaude Code\x1b[0m                                  \x1b[38;2;217;119;87m│\x1b[0m\r\n"],
      [170, "\x1b[38;2;217;119;87m│\x1b[0m \x1b[2mcwd: …/Engine/Agents/thread-7f3a\x1b[0m             \x1b[38;2;217;119;87m│\x1b[0m\r\n"],
      [180, "\x1b[38;2;217;119;87m╰──────────────────────────────────────────────╯\x1b[0m\r\n\r\n"],
      [400, "\x1b[2m> \x1b[0mWhy does the refund total test fail?\r\n\r\n"],
      [700, "● The dialog reads \x1b[1mrefund.total\x1b[0m before the line items are summed,\r\n  so the first render shows the old total.\r\n\r\n"],
      [800, "\x1b[2m? for shortcuts\x1b[0m\r\n"],
    ],
  },
  codex: {
    title: "Codex",
    screen: [
      [150, "\x1b[1m>_ Codex\x1b[0m \x1b[2m(research preview)\x1b[0m\r\n\r\n"],
      [300, "\x1b[2mworkdir:\x1b[0m …/Engine/Agents/thread-7f3a\r\n\r\n"],
      [500, "user\r\nRun the refund tests and summarise.\r\n\r\n"],
      [800, "codex\r\n1 of 17 tests fails: shows the new total before confirmation.\r\n"],
    ],
  },
};

const DEV: [number, string][] = [
  [100, "\r\n> acme-web@2.4.0 dev\r\n> vite --port 41020\r\n\r\n"],
  [400, "  \x1b[32mVITE v7.1.2\x1b[0m  ready in \x1b[1m412\x1b[0m ms\r\n\r\n"],
  [450, "  \x1b[32m➜\x1b[0m  \x1b[1mLocal\x1b[0m:   http://localhost:41020/\r\n"],
];

let next = 0;
const titles = new Map<string, number>();
/** The tabs the stand-in core keeps per lane until they're closed, as `terminal_tabs` lists them. */
const book = new Map<string, Map<string, { id: string; title: string; state: string; scrollback: string }>>();

function keep(lane: string, id: string, title: string, state = "open", scrollback = "") {
  const tabs = book.get(lane) ?? new Map();
  tabs.set(id, { id, title, state, scrollback });
  book.set(lane, tabs);
}

function drop(id: string) {
  for (const tabs of book.values()) tabs.delete(id);
}

/** Setup or a run action (preview/workspaces.ts): a new tab in the lane; an exclusive one closes its earlier tab first,
 *  as Rust's `start_tab` does. */
export function previewRunTab(lane: string, title: string, exclusive: boolean): { id: string; title: string } {
  if (exclusive) for (const tab of [...(book.get(lane)?.values() ?? [])]) if (tab.title === title) drop(tab.id);
  const id = newId();
  play(id, [[100, PROMPT]]);
  keep(lane, id, title);
  return { id, title };
}

const signingIn = new Map<string, { agent: string; profile: string }>();
const SIGN_IN_SESSION: [number, string][] = [[150, "\r\n\x1b[1m┌  Add credential\x1b[0m\r\n│\r\n\x1b[36m◆\x1b[0m  Select provider\r\n│  \x1b[32m●\x1b[0m OpenCode Zen\r\n│  ○ Anthropic\r\n│  ○ OpenAI\r\n│  ○ Google\r\n└  "]];

function play(id: string, steps: [number, string][]) {
  for (const [delay, data] of steps) setTimeout(() => void emit("terminal://output", { kind: "output", id, data }), delay);
}

const scenario = () => new URLSearchParams(location.search).get("terminals");
const newId = () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;

function shellTitle(lane: string): string {
  const count = (titles.get(lane) ?? 0) + 1;
  titles.set(lane, count);
  return count === 1 ? "Shell" : `Shell ${count}`;
}

/** What the last run left, for &terminals=restored: kept text from yesterday, redacted as the core saves it. */
function restoredTabs() {
  return [
    {
      id: "00000000-0000-4000-8000-0000000000a1", title: "dev server", state: "waiting",
      scrollback: `${PROMPT}export STRIPE_SECRET_KEY=[redacted]\r\n${PROMPT}pnpm dev\r\n${DEV.map(([, data]) => data).join("")}\r\n`,
    },
    {
      id: "00000000-0000-4000-8000-0000000000a2", title: "Codex", state: "ended",
      scrollback: AGENT.codex!.screen.map(([, data]) => data).join(""),
    },
  ];
}

const FOLDER_PROMPT = (name: string) =>
  `\x1b[38;2;163;163;163m${name}\x1b[0m \x1b[38;2;138;138;138mon\x1b[0m main \x1b[38;2;128;128;128m$\x1b[0m `;

/** What the person did in their own folder: git, then the project's tests. */
const FOLDER_SESSION = (name: string): [number, string][] => [
  [60, `Last login: Mon Dec 21 10:02 on ttys001\r\n${FOLDER_PROMPT(name)}`],
  [200, "git log --oneline -4\r\n"],
  [260, "\x1b[33m4c1e9ab\x1b[0m (\x1b[36mHEAD -> \x1b[32mmain\x1b[0m, \x1b[31morigin/main\x1b[0m) Reports: remember the last filter\r\n\x1b[33m91d02f7\x1b[0m Revenue chart: round the axis\r\n\x1b[33mb7710e3\x1b[0m Webhooks: retry with backoff\r\n\x1b[33m0fa4c58\x1b[0m Bump vite\r\n"],
  [300, FOLDER_PROMPT(name)],
  [420, "npm test\r\n"],
  [520, `\r\n> ${name}@2.4.0 test\r\n> vitest run\r\n\r\n \x1b[32m✓\x1b[0m src/reports/filters.test.ts \x1b[2m(9 tests)\x1b[0m 41ms\r\n \x1b[32m✓\x1b[0m src/billing/webhooks.test.ts \x1b[2m(12 tests)\x1b[0m 66ms\r\n\r\n Test Files  \x1b[32m2 passed\x1b[0m (2)\r\n      Tests  \x1b[32m21 passed\x1b[0m (21)\r\n\r\n`],
  [600, FOLDER_PROMPT(name)],
];

const KEPT_PAGE = "00000000-0000-4000-8000-0000000000b1";
const PROJECT_NAME: Record<string, string> = { "p-web": "acme-web", "p-api": "acme-api", "p-docs": "acme-docs" };
const pageScene = () => new URLSearchParams(location.search).get("pages");
const running = new Map<string, string>();
const openPages: { id: string; project?: string; machine?: string; address?: MachineAddress; title: string }[] = [];

/** &machines=empty|list|adding|edit|taken|edited|remove|refused|open|ask|port|unknown|lost|kept|again: another machine over SSH (MachinesSheet, TerminalPage). */
const machineScene = () => new URLSearchParams(location.search).get("machines");
const BOX = "00000000-0000-4000-8000-0000000000c1";
let savedMachines: Machine[] | null = null;
const machinesNow = () => (savedMachines ??= machineScene() === "empty" ? [] : [
  { id: BOX, address: { host: "build-box", folder: "~/code/acme-web" } },
  { id: "00000000-0000-4000-8000-0000000000c2", address: { host: "studio.local", user: "sam", port: 2222 } },
]);
const openPorts = new Map<string, number[]>();
const portsOf = (page: string) => (openPorts.get(page) ?? []).map((port) => ({ port }));
const BOX_PROMPT = "\x1b[38;2;163;163;163msam@build-box\x1b[0m:~/code/acme-web$ ";
const BOX_SESSION: [number, string][] = [
  [60, `Linux build-box 6.8.0-49-generic x86_64\r\n${BOX_PROMPT}`],
  [200, "git status -sb\r\n"],
  [260, `## main...origin/main\r\n \x1b[31mM\x1b[0m src/reports/filters.ts\r\n${BOX_PROMPT}`],
  [380, "npm run dev\r\n"],
  [460, `\r\n> acme-web@2.4.0 dev\r\n> vite\r\n\r\n  \x1b[32mVITE\x1b[0m ready in 412 ms\r\n\r\n  \x1b[32m➜\x1b[0m  Local:   \x1b[36mhttp://localhost:5173/\x1b[0m\r\n`],
];

function previewMachines(command: string, args: Record<string, unknown>): unknown {
  const page = String(args.page ?? "");
  switch (command) {
    case "machines_list":
      return [...machinesNow()];
    case "machine_add": {
      if (machineScene() === "refused") throw { reason: "invalid", message: "Enter the name you use after ssh, such as build-box: letters, numbers, dots, dashes and underscores." };
      savedMachines = [...machinesNow(), { id: newId(), address: args.address as { host: string } }];
      return savedMachines;
    }
    case "machine_edit": {
      if (machineScene() === "taken") throw { reason: "invalidInput", message: "That machine is already in the list." };
      const before = machinesNow().find((item) => item.id === args.machine)?.address;
      savedMachines = machinesNow().map((item) => (item.id === args.machine ? { ...item, address: args.address as MachineAddress } : item));
      for (const open of openPages) if (open.machine === args.machine) open.address ??= before;
      return savedMachines;
    }
    case "machine_remove":
      savedMachines = machinesNow().filter((item) => item.id !== args.machine);
      return savedMachines;
    case "machine_open": {
      const [id, opened] = [newId(), newId()];
      const host = machinesNow().find((item) => item.id === args.machine)?.address.host ?? "machine";
      openPages.push({ id: opened, machine: String(args.machine), title: host });
      keep(opened, id, host);
      play(id, BOX_SESSION);
      running.set(id, `ssh ${host}`);
      if (machineScene() === "lost") {
        play(id, [[900, "\r\nclient_loop: send disconnect: Broken pipe\r\n"]]);
        setTimeout(() => void emit("terminal://exit", { kind: "exit", id, code: 255 }), 1000);
      }
      return { page: opened, id, title: host };
    }
    case "machine_ports":
      return portsOf(page);
    case "machine_port_open":
      if (args.port === 9999) throw { reason: "machineUnknown", message: "This Mac doesn’t know build-box yet. Connect once in a terminal and check its key there, then try again." };
      openPorts.set(page, [...new Set([...(openPorts.get(page) ?? []), Number(args.port)])]);
      return portsOf(page);
    case "machine_port_close":
      openPorts.set(page, (openPorts.get(page) ?? []).filter((port) => port !== args.port));
      return portsOf(page);
    default:
      return undefined;
  }
}

/** `&machines=`: another machine's sheet and terminals, through the same actions the window uses. */
export async function playMachines(store: Store) {
  const scene = machineScene();
  if (!scene) return;
  const [{ newMachineTerminal }, { machineStore, terminalSessions }] = await Promise.all([import("../terminal/actions.ts"), import("../terminal/live.ts")]);
  await until(() => !!document.querySelector("main"));
  await machineStore.load();
  if (scene === "kept" || scene === "again") {
    store.show({ kind: "terminal", id: KEPT_PAGE });
    if (scene === "again") {
      const button = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Reconnect");
      await until(() => !!button());
      await pause(600);
      button()?.click();
    }
    return;
  }
  if (["empty", "list", "adding", "edit", "taken", "remove", "refused"].includes(scene)) {
    if (scene === "edit") await newMachineTerminal(store, BOX, null);
    machineStore.show(true);
    await until(() => !!document.querySelector("#machines-title"));
    const press = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((button) => (button.getAttribute("aria-label") ?? button.textContent) === name)?.click();
    if (scene === "remove") press("Remove build-box");
    if (scene === "edit" || scene === "taken") {
      press("Edit build-box");
      await pause(100);
      const input = document.querySelector<HTMLInputElement>("[role=dialog] form input");
      if (input && scene === "taken") {
        type(input, "studio.local");
        await pause(50);
        input.form?.requestSubmit();
      }
    }
    if (scene === "adding" || scene === "refused") {
      press("Add a machine");
      await pause(100);
      const input = document.querySelector<HTMLInputElement>("[role=dialog] form input");
      if (input) type(input, scene === "refused" ? "-oProxyCommand=x" : "render-02");
      if (scene === "refused") {
        await pause(50);
        input?.form?.requestSubmit();
      }
    }
    return;
  }
  await newMachineTerminal(store, BOX, null);
  const { view } = store.get();
  await pause(900);
  if (scene === "edited" && view.kind === "terminal") {
    await machineStore.openPort(view.id, "5173");
    await machineStore.edit(BOX, { host: "render-02", user: "sam", port: "2222", folder: "~/code/acme-web" });
    await terminalSessions.refreshAddresses();
  }
  if (scene === "port" && view.kind === "terminal") await machineStore.openPort(view.id, "5173");
  if (scene === "unknown") {
    const input = document.querySelector<HTMLInputElement>('input[placeholder="5173"]');
    if (input) {
      type(input, "9999");
      await pause(50);
      input.form?.requestSubmit();
    }
  }
  if (scene === "ask") {
    const menu = document.querySelector('summary[aria-label="Open a port of build-box"]')?.parentElement as HTMLDetailsElement | null;
    if (menu) menu.open = true;
  }
}

/** The terminal commands' answers, or undefined for any other command. */
export function previewTerminal(command: string, args: Record<string, unknown>): unknown {
  switch (command) {
    case "terminal_tabs": {
      const lane = String(args.lane);
      if (scenario() === "restored" && !titles.has(`restored:${lane}`)) {
        titles.set(`restored:${lane}`, 1);
        for (const tab of restoredTabs()) keep(lane, tab.id, tab.title, tab.state, tab.scrollback);
      }
      return [...(book.get(lane)?.values() ?? [])];
    }
    case "terminal_open": {
      const id = newId();
      play(id, scenario() === "picture" ? PICTURE : SESSION);
      const title = shellTitle(String(args.lane));
      keep(String(args.lane), id, title);
      return { id, title };
    }
    case "terminal_new": {
      const answer = newTab(args);
      if (args.resume) drop(String(args.resume));
      keep(String(args.lane), answer.id, answer.title);
      return answer;
    }
    case "terminal_pages":
      if (["kept", "again"].includes(machineScene() ?? "") && !openPages.length) {
        openPages.push({ id: KEPT_PAGE, machine: BOX, title: "build-box" });
        keep(KEPT_PAGE, "00000000-0000-4000-8000-0000000000b2", "build-box", "waiting", BOX_SESSION.map(([, data]) => data).join(""));
      }
      if (pageScene() === "several" && !openPages.length) {
        openPages.push({ id: KEPT_PAGE, project: "p-api", title: "server" });
        keep(KEPT_PAGE, "00000000-0000-4000-8000-0000000000b2", "server", "waiting", `${FOLDER_PROMPT("acme-api")}npm run dev\r\n${DEV.map(([, data]) => data).join("")}`);
      }
      return [...openPages];
    // Continue here on an outside session (preview/sessionSearch.ts): its project's page.
    case "session_continue":
    case "terminal_page_open": {
      const project = command === "session_continue" ? "p-api" : String(args.project);
      const name = PROJECT_NAME[project] ?? "project";
      const [id, page] = [newId(), newId()];
      const count = openPages.filter((item) => item.project === project).length;
      const title = count ? `${name} ${count + 1}` : name;
      openPages.push({ id: page, project, title });
      keep(page, id, title);
      if (pageScene() === "closing") {
        play(id, [[60, `${FOLDER_PROMPT(name)}npm run dev\r\n`], ...DEV]);
        running.set(id, "npm");
      } else play(id, FOLDER_SESSION(name));
      return { page, id, title, project };
    }
    // Settings › AI accounts: a made-up sign-in; any key signs in and ends it.
    case "terminal_sign_in": {
      const id = newId();
      signingIn.set(id, { agent: String(args.agent), profile: String(args.profile) });
      play(id, SIGN_IN_SESSION);
      return { page: newId(), id, title: "Sign in" };
    }
    case "terminal_running":
      return running.get(String(args.id)) ?? null;
    case "terminal_open_link":
      return null;
    case "terminal_rename":
      return String(args.title ?? "");
    case "terminal_write": {
      // Echo what's typed, as a shell's line discipline would.
      const data = String(args.data ?? "").replace(/\r/g, "\r\n");
      const signing = signingIn.get(String(args.id));
      if (signing) {
        signingIn.delete(String(args.id));
        play(String(args.id), [[200, "\r\n\x1b[32m●\x1b[0m  Login successful\r\n"]]);
        setTimeout(() => {
          previewSignedIn(signing.agent, signing.profile);
          void emit("terminal://exit", { kind: "exit", id: args.id, code: 0 });
        }, 900);
        return null;
      }
      setTimeout(() => void emit("terminal://output", { kind: "output", id: args.id, data }), 0);
      return null;
    }
    case "terminal_close":
      drop(String(args.id));
      setTimeout(() => void emit("terminal://exit", { kind: "exit", id: args.id, code: 0 }), 0);
      return null;
    case "terminal_resize":
    case "terminal_ack":
      return null;
    default:
      return previewMachines(command, args);
  }
}

/** A new tab's answer: a fresh shell for a tab kept from before, an agent, a command or a shell. */
function newTab(args: Record<string, unknown>): { id: string; title: string } {
  const id = newId();
  const launch = args.launch as { kind: string; agent?: string; argv?: string[] };
  if (openPages.some((item) => item.id === args.lane && item.machine)) {
    play(id, [[100, BOX_PROMPT]]);
    for (const page of openPages) if (page.id === args.lane) delete page.address;
    return { id, title: args.resume ? "build-box" : shellTitle(String(args.lane)) };
  }
  if (args.resume) {
    play(id, [[120, "Last login: Sat Dec 20 09:12 on ttys002\r\n"], [160, PROMPT]]);
    return { id, title: args.resume === "00000000-0000-4000-8000-0000000000a1" ? "dev server" : "Codex" };
  }
  if (launch.kind === "agent") {
    const agent = AGENT[launch.agent ?? ""] ?? { title: launch.agent ?? "Agent", screen: [] };
    play(id, agent.screen);
    if (scenario() === "ended" && launch.agent === "codex") {
      setTimeout(() => void emit("terminal://exit", { kind: "exit", id, code: 0 }), 1100);
    }
    return { id, title: agent.title };
  }
  if (launch.kind === "conversation") {
    play(id, (AGENT.claudeCode ?? { screen: [] }).screen);
    return { id, title: "Claude Code" };
  }
  if (launch.kind === "command") {
    play(id, DEV);
    running.set(id, launch.argv?.[0] ?? "Command");
    return { id, title: launch.argv?.[0] ?? "Command" };
  }
  const page = openPages.find((item) => item.id === args.lane);
  play(id, page ? [[100, FOLDER_PROMPT(PROJECT_NAME[page.project ?? ""] ?? "project")], [400, "tail -f logs/dev.log\r\n10:04:11 GET /reports 200 18ms\r\n10:04:12 GET /api/revenue 200 42ms\r\n"]] : [[100, PROMPT]]);
  return { id, title: shellTitle(String(args.lane)) };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await pause(50);
}

/** Types into a React-controlled field as a person would. */
function type(input: HTMLInputElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Drags across the shown terminal's lines, as a person selecting output would. */
function dragSelect(screen: Element, from: [number, number], to: [number, number]) {
  const box = screen.getBoundingClientRect();
  const at = ([x, y]: [number, number]) => ({ clientX: box.left + x, clientY: box.top + y, bubbles: true, button: 0 });
  // xterm starts a selection on a single click (`detail` 1), follows the pointer on the document and ends on mouseup.
  screen.dispatchEvent(new MouseEvent("mousedown", { ...at(from), buttons: 1, detail: 1 }));
  document.dispatchEvent(new MouseEvent("mousemove", { ...at(to), buttons: 1 }));
  document.dispatchEvent(new MouseEvent("mouseup", at(to)));
}

/** After Terminal opened in `?preview=lanes&tab=terminal`: the `&terminals=` scenario, through the same sessions the
 *  pane uses. */
export async function playTerminalScenario(lane: string) {
  const [{ terminalSessions }, { laneView }] = await Promise.all([import("../terminal/live.ts"), import("../terminal/laneView.ts")]);
  const kind = scenario();
  if (!kind) return;
  if (kind === "big") laneView.toggleBig(lane);
  await until(() => terminalSessions.lane(lane).tabs.length > 0);
  if (kind === "restored") return;
  const tabs = () => terminalSessions.lane(lane).tabs;
  if (kind === "closing") {
    await terminalSessions.create(lane, 100, 30, { kind: "command", argv: ["npm", "run", "dev"] });
    await pause(900);
    await terminalSessions.askClose([terminalSessions.lane(lane).tabs.at(-1)!.id]);
  }
  if (kind === "find") await findFor("refund");
  if (["tabs", "split", "big", "quote", "menu"].includes(kind)) {
    await terminalSessions.create(lane, 100, 30, { kind: "agent", agent: "claudeCode" });
  }
  if (kind === "tabs" || kind === "split") await terminalSessions.create(lane, 100, 30, { kind: "command", argv: ["npm", "run", "dev"] });
  if (kind === "split") {
    const [shell, claude] = tabs();
    terminalSessions.activate(lane, shell!.id);
    terminalSessions.split(lane, claude!.id);
  }
  if (kind === "ended") await terminalSessions.create(lane, 100, 30, { kind: "agent", agent: "codex" });
  if (kind === "menu" || kind === "command") {
    await pause(300);
    const menu = document.querySelector('summary[aria-label="New terminal tab"]')?.parentElement as HTMLDetailsElement | null;
    if (menu) menu.open = true;
    if (kind === "command") {
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent?.includes("Custom command"))?.click();
      await pause(100);
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Command to run"]');
      if (input) {
        type(input, "npm run dev | tee dev.log");
        input.form?.requestSubmit();
      }
    }
  }
  if (kind === "quote") {
    await pause(1200);
    const screen = document.querySelector(".vix-terminal .xterm-screen");
    if (screen) dragSelect(screen, [30, 110], [520, 150]);
    await pause(150);
    [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Add to message")?.click();
  }
}

async function findFor(words: string) {
  await until(() => !!document.querySelector(".vix-terminal .xterm-rows > div"));
  await pause(1400);
  document.querySelector<HTMLButtonElement>('button[aria-label="Find in the terminal"]')?.click();
  await pause(100);
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Find in this terminal"]');
  if (input) type(input, words);
}

/** `&pages=`: a project's own terminals, through the same actions the strip uses. */
export async function playProjectTerminals(store: Store) {
  const scene = pageScene();
  if (!scene) return;
  const [{ newProjectTerminal, closeProjectTerminal }, { terminalSessions }] = await Promise.all([import("../terminal/actions.ts"), import("../terminal/live.ts")]);
  await until(() => !!document.querySelector("main"));
  const web = store.get().projects[0]?.id ?? null;
  if (scene === "menu") {
    await newProjectTerminal(store, web);
    await pause(900);
    const menu = document.querySelector('summary[aria-label="New tab"]')?.parentElement as HTMLDetailsElement | null;
    if (menu) menu.open = true;
    return;
  }
  await newProjectTerminal(store, scene === "none" ? null : web);
  const shown = () => { const { view } = store.get(); return view.kind === "terminal" ? view.id : ""; };
  if (scene === "beside") return store.show(store.besideTerminal());
  if (scene === "several") {
    await newProjectTerminal(store, web);
    store.show({ kind: "terminal", id: store.get().terminalPages.find((page) => page.project === web)!.id });
  }
  if (scene === "split") await terminalSessions.create(shown(), 60, 30, { kind: "shell" }, "split");
  if (scene === "closing") {
    await pause(1300);
    await closeProjectTerminal(store, shown());
  }
  if (scene === "find") await findFor("test");
  if (scene === "projects") {
    await pause(900);
    const menu = document.querySelector('summary[aria-label*="another project"]')?.parentElement as HTMLDetailsElement | null;
    if (menu) menu.open = true;
  }
  if (scene === "quote") {
    await pause(1600);
    const screen = document.querySelector(".vix-terminal .xterm-screen");
    if (screen) dragSelect(screen, [2, 230], [420, 290]);
    await pause(150);
    [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Add to message")?.click();
  }
}
