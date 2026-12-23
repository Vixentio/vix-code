// Tauri freezes Object.prototype in Vix Code's window (`freezePrototype` in src-tauri/tauri.conf.json), so page script
// can't poison every object at once. Under that freeze, plain assignment of a property Object.prototype also has
// (`toString`) to any object throws. xterm.js 6 does it once, while its module is first evaluated (a TypeScript
// namespace with a `toString` function), which made the terminal fail only in the real app, never in a browser preview.
// The build rewrites that one assignment into a definition, which the freeze allows, and fails if it isn't found
// exactly once, so a new xterm.js version can't bring the failure back unnoticed.

/** The assignment in xterm.js's built module. */
export const ASSIGNMENT = "o.toString=s;";
const DEFINITION = 'Object.defineProperty(o,"toString",{value:s,writable:true,enumerable:true,configurable:true});';

/** xterm.js's module with the assignment turned into a definition. Throws unless it is there exactly once. */
export function defineInsteadOfAssign(code: string): string {
  const parts = code.split(ASSIGNMENT);
  if (parts.length !== 2) {
    throw new Error(
      `xterm.js changed: expected "${ASSIGNMENT}" once, found it ${parts.length - 1} times. ` +
        "Check that it still loads under a frozen Object.prototype (app/tests/frozenPrototype.test.ts).",
    );
  }
  return parts.join(DEFINITION);
}

const XTERM_MODULE = /[\\/]@xterm[\\/]xterm[\\/]lib[\\/]xterm\.mjs(\?|$)/;

/** The Vite plugin: transforms xterm.js's module, and fails a build that never saw it. */
export function frozenPrototypeFix() {
  let seen = false;
  return {
    name: "vix-frozen-prototype",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      if (!XTERM_MODULE.test(id)) return null;
      seen = true;
      return { code: defineInsteadOfAssign(code), map: null };
    },
    generateBundle() {
      if (!seen) throw new Error("The build never loaded xterm.js's module, so its frozen-prototype fix didn't apply.");
    },
  };
}
