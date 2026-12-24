// The code editor's own chunk (CodeMirror 6): what it does with keys, its languages and its look. It lives in a shadow
// root, because the window's policy allows no <style> elements: there, CodeMirror's styles are constructed style sheets,
// which are allowed. The colours are the app's own variables, which reach into it.

import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, StreamLanguage, syntaxHighlighting, type LanguageSupport, type StreamParser } from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState, type Extension } from "@codemirror/state";
import { drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, rectangularSelection } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

export { EditorState, EditorView, openSearchPanel };

/** Where the caret is, and what's selected. */
export interface Caret { line: number; column: number; selected: { from: number; to: number; text: string } | null }
/** What the editor tells whoever shows it now; a kept state outlives the component that made it. */
export interface Listener { change: (text: string) => void; save: () => void; caret: (caret: Caret) => void }

const legacy = (parser: StreamParser<unknown>) => StreamLanguage.define(parser);

/** A language by the file name's ending (codeColour.ts `codeLang`), read only when a file needs it. */
export async function languageFor(lang: string | null): Promise<LanguageSupport | Extension | null> {
  switch (lang) {
    case "ts": case "mts": case "cts": return (await import("@codemirror/lang-javascript")).javascript({ typescript: true });
    case "tsx": return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true });
    case "js": case "mjs": case "cjs": case "jsx": return (await import("@codemirror/lang-javascript")).javascript({ jsx: true });
    case "json": case "jsonc": case "webmanifest": return (await import("@codemirror/lang-json")).json();
    case "css": return (await import("@codemirror/lang-css")).css();
    case "scss": case "sass": case "less": return legacy((await import("@codemirror/legacy-modes/mode/css"))[lang === "less" ? "less" : "sCSS"] as StreamParser<unknown>);
    case "html": case "htm": case "vue": case "svelte": case "astro": return (await import("@codemirror/lang-html")).html();
    case "xml": case "svg": case "plist": case "storyboard": case "xib": return (await import("@codemirror/lang-xml")).xml();
    case "md": case "markdown": case "mdx": return (await import("@codemirror/lang-markdown")).markdown();
    case "py": case "pyi": return (await import("@codemirror/lang-python")).python();
    case "rs": return (await import("@codemirror/lang-rust")).rust();
    case "go": return (await import("@codemirror/lang-go")).go();
    case "sql": return (await import("@codemirror/lang-sql")).sql();
    case "yaml": case "yml": return (await import("@codemirror/lang-yaml")).yaml();
    case "java": return (await import("@codemirror/lang-java")).java();
    case "c": case "h": case "cc": case "cpp": case "cxx": case "hpp": case "m": case "mm": return (await import("@codemirror/lang-cpp")).cpp();
    case "php": return (await import("@codemirror/lang-php")).php();
    case "swift": return legacy((await import("@codemirror/legacy-modes/mode/swift")).swift);
    case "rb": case "gemfile": case "rakefile": case "podfile": return legacy((await import("@codemirror/legacy-modes/mode/ruby")).ruby);
    case "sh": case "bash": case "zsh": case "fish": case "env": return legacy((await import("@codemirror/legacy-modes/mode/shell")).shell);
    case "toml": return legacy((await import("@codemirror/legacy-modes/mode/toml")).toml);
    case "ini": case "conf": case "properties": case "xcconfig": return legacy((await import("@codemirror/legacy-modes/mode/properties")).properties);
    case "dockerfile": return legacy((await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile);
    case "kt": case "kts": return legacy((await import("@codemirror/legacy-modes/mode/clike")).kotlin);
    case "cs": return legacy((await import("@codemirror/legacy-modes/mode/clike")).csharp);
    case "dart": return legacy((await import("@codemirror/legacy-modes/mode/clike")).dart);
    case "scala": return legacy((await import("@codemirror/legacy-modes/mode/clike")).scala);
    case "lua": return legacy((await import("@codemirror/legacy-modes/mode/lua")).lua);
    case "diff": case "patch": return legacy((await import("@codemirror/legacy-modes/mode/diff")).diff);
    default: return null;
  }
}

const colours = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.self, t.documentMeta], color: "var(--vx-syn-keyword)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName)), t.heading, t.attributeName, t.link, t.definition(t.propertyName), t.labelName], color: "var(--vx-syn-function)" },
  { tag: [t.typeName, t.className, t.namespace, t.tagName, t.standard(t.name), t.macroName], color: "var(--vx-syn-type)" },
  { tag: [t.string, t.regexp, t.character, t.number, t.bool, t.null, t.atom, t.url, t.escape], color: "var(--vx-syn-string)" },
  { tag: [t.comment, t.meta, t.quote, t.processingInstruction], color: "var(--vx-syn-comment)" },
  { tag: [t.heading, t.strong], fontWeight: "600" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.inserted, color: "var(--vx-success)" },
  { tag: t.deleted, color: "var(--vx-danger)" },
]);

const look = EditorView.theme({
  "&": { height: "100%", backgroundColor: "transparent", color: "var(--vx-text-primary)", fontSize: "var(--vx-code-size, 12px)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "20px", overflow: "auto" },
  ".cm-content": { padding: "10px 0 40vh", caretColor: "var(--vx-text-primary)" },
  ".cm-line": { padding: "0 16px 0 6px" },
  ".cm-gutters": { backgroundColor: "var(--vx-surface-content)", color: "var(--vx-syn-line)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "38px", padding: "0 2px 0 10px" },
  ".cm-foldGutter .cm-gutterElement": { width: "14px", textAlign: "center", opacity: "0", transition: "opacity 120ms" },
  ".cm-gutters:hover .cm-foldGutter .cm-gutterElement": { opacity: "1" },
  ".cm-activeLine": { backgroundColor: "var(--vx-hover-wash)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--vx-hover-wash)", color: "var(--vx-text-primary)" },
  "&:not(.cm-focused) .cm-activeLine, &:not(.cm-focused) .cm-activeLineGutter": { backgroundColor: "transparent" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--vx-text-primary)", borderLeftWidth: "1.5px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "color-mix(in srgb, var(--vx-syn-function) 22%, transparent)" },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--vx-text-primary) 10%, transparent)", borderRadius: "2px" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--vx-text-primary) 14%, transparent)", outline: "none" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--vx-fill)", border: "none", color: "var(--vx-text-secondary)", padding: "0 6px", borderRadius: "4px" },
  ".cm-panels": { backgroundColor: "var(--vx-surface-content)", color: "var(--vx-text-primary)", fontFamily: "var(--font-sans)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--vx-hairline)" },
  ".cm-panel.cm-search": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px", padding: "8px 32px 8px 12px", fontSize: "12px" },
  ".cm-panel.cm-search br": { flexBasis: "100%", height: "0" },
  ".cm-panel.cm-search label": { display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "12px", color: "var(--vx-text-secondary)" },
  ".cm-panel.cm-search input[type=checkbox]": { accentColor: "var(--vx-text-primary)", margin: "0" },
  ".cm-textfield": { height: "26px", boxSizing: "border-box", margin: "0", padding: "0 8px", width: "180px", fontSize: "12px", fontFamily: "inherit", color: "var(--vx-text-primary)", backgroundColor: "var(--vx-surface-raised)", border: "1px solid var(--vx-hairline)", borderRadius: "6px" },
  ".cm-textfield:focus": { outline: "none", borderColor: "var(--vx-border-control)" },
  ".cm-button": { height: "26px", margin: "0", padding: "0 9px", fontSize: "12px", fontWeight: "500", fontFamily: "inherit", color: "var(--vx-text-primary)", backgroundImage: "none", backgroundColor: "var(--vx-fill)", border: "none", boxShadow: "inset 0 0 0 1px var(--vx-fill-edge)", borderRadius: "6px" },
  ".cm-button:hover, .cm-button:active": { backgroundImage: "none", backgroundColor: "color-mix(in srgb, var(--vx-text-primary) 8%, var(--vx-fill))" },
  ".cm-panel.cm-search [name=close]": { top: "8px", right: "10px", width: "24px", height: "24px", fontSize: "16px", color: "var(--vx-text-secondary)", cursor: "default" },
  ".cm-searchMatch": { backgroundColor: "var(--vx-find)", borderRadius: "2px" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--vx-find-current)" },
});

/** A change that isn't the person's: the file read again from disk. */
const read = Annotation.define<true>();
const language = new Compartment();
const editable = new Compartment();
const wrapping = new Compartment();

/** The spaces or tabs a file indents with, as its first indented lines have it; two spaces when it says nothing. */
export function indentOf(text: string): string {
  for (const line of text.split("\n", 400)) {
    if (line.startsWith("\t")) return "\t";
    const spaces = /^( {2,8})\S/u.exec(line)?.[1]!.length;
    if (spaces && !/^\s*\*/u.test(line)) return " ".repeat(spaces >= 4 && spaces % 4 === 0 ? 4 : 2);
  }
  return "  ";
}

export function stateFor(text: string, label: string, listener: () => Listener | undefined): EditorState {
  const unit = indentOf(text);
  return EditorState.create({
    doc: text,
    extensions: [
      lineNumbers(), foldGutter(), highlightSpecialChars(), history(), drawSelection(), dropCursor(), rectangularSelection(),
      EditorState.allowMultipleSelections.of(true), EditorState.tabSize.of(unit === "\t" ? 4 : unit.length), indentUnit.of(unit),
      indentOnInput(), bracketMatching(), highlightActiveLine(), highlightActiveLineGutter(), highlightSelectionMatches(),
      search({ top: true }), syntaxHighlighting(colours), look, language.of([]), editable.of([]), wrapping.of([]),
      EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "false", autocorrect: "off", autocapitalize: "off", "data-gramm": "false" }),
      keymap.of([
        { key: "Mod-s", preventDefault: true, run: () => { listener()?.save(); return true; } },
        ...searchKeymap, ...defaultKeymap, ...historyKeymap, ...foldKeymap, indentWithTab,
      ]),
      EditorView.updateListener.of((update) => {
        const to = listener();
        if (!to) return;
        if (update.docChanged && !update.transactions.some((each) => each.annotation(read))) to.change(update.state.doc.toString());
        if (update.docChanged || update.selectionSet) to.caret(caretOf(update.state));
      }),
    ],
  });
}

export function caretOf(state: EditorState): Caret {
  const { main } = state.selection;
  const at = state.doc.lineAt(main.head);
  return {
    line: at.number, column: main.head - at.from + 1,
    selected: main.empty ? null : { from: state.doc.lineAt(main.from).number, to: state.doc.lineAt(main.to).number, text: state.sliceDoc(main.from, main.to) },
  };
}

export const setLanguage = (view: EditorView, support: Extension | null) => view.dispatch({ effects: language.reconfigure(support ?? []) });
export const setLocked = (view: EditorView, locked: boolean) => view.dispatch({ effects: editable.reconfigure(locked ? EditorState.readOnly.of(true) : []) });
export const setWrap = (view: EditorView, wrap: boolean) => view.dispatch({ effects: wrapping.reconfigure(wrap ? EditorView.lineWrapping : []) });

/** The document becomes `text` (read again from disk, or an undone save), changing only what differs, so the caret and
 *  the scroll stay. `quiet`: not the person's change, and not one ⌘Z takes back. */
export function replaceText(view: EditorView, text: string, quiet: boolean) {
  const now = view.state.doc.toString();
  if (now === text) return;
  let from = 0, end = now.length, last = text.length;
  while (from < end && from < last && now.charCodeAt(from) === text.charCodeAt(from)) from++;
  while (end > from && last > from && now.charCodeAt(end - 1) === text.charCodeAt(last - 1)) { end--; last--; }
  view.dispatch({ changes: { from, to: end, insert: text.slice(from, last) }, annotations: quiet ? read.of(true) : [] });
}
