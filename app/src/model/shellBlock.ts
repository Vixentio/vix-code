// A shell code block in an agent's message, as what Run types into the lane's terminal. Pure.

const SHELLS = new Set(["sh", "bash", "zsh", "shell", "shellscript", "console", "terminal", "shell-session"]);
const LIMIT = 4_000;

/** The block's lines to type, or null when it isn't a shell's or holds something unseen: a hidden character would run a
 *  command other than the one shown. In a transcript (`$ npm test`, then what it printed) only the prompts' lines run. */
export function shellBlock(lang: string | null, value: string): string | null {
  if (!lang || !SHELLS.has(lang.toLowerCase())) return null;
  const all = value.replace(/\r\n/g, "\n").replace(/^\n+|\s+$/g, "").split("\n");
  const prompts = all.filter((line) => /^\s*[$%] /.test(line));
  const lines = prompts.length ? prompts.map((line) => line.replace(/^\s*[$%] /, "")) : all.map((line) => line.replace(/\t/g, "  "));
  const text = lines.join("\n");
  return text.trim() && text.length <= LIMIT && lines.every((line) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line)) ? text : null;
}
