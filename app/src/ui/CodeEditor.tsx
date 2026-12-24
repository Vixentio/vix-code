// A file as text to type in: CodeMirror (codeEditor.ts, a chunk of its own) in a shadow root. What's typed is told to
// whoever shows it; saving is theirs. A file left and opened again keeps its undo, its selection and its place.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Caret, EditorState, EditorView, Listener } from "./codeEditor.ts";

type Module = typeof import("./codeEditor.ts");
let loaded: Module | null = null;
const load = () => import("./codeEditor.ts").then((module) => { loaded = module; return module; });

interface Kept { state: EditorState; top: number }
/** The files whose undo is kept, the last shown last. */
const kept = new Map<string, Kept>();
const KEPT = 30;
const listeners = new Map<string, Listener>();

/** Its undo and place are forgotten: the file was closed. */
export const forgetEditor = (key: string) => { kept.delete(key); };

export interface CodeEditorHandle { focus: () => void; find: () => void }

export function CodeEditor({ id, value, label, lang, locked = false, wrap = false, className = "", onChange, onSave, onCaret, handle }: {
  /** Which document this is, for its undo and place. */
  id: string;
  /** Its text, line ends as "\n". */
  value: string;
  label: string;
  lang: string | null;
  locked?: boolean;
  wrap?: boolean;
  className?: string;
  onChange: (text: string) => void;
  onSave?: () => void;
  onCaret?: (caret: Caret) => void;
  handle?: { current: CodeEditorHandle | null };
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [module, setModule] = useState(loaded);
  const [failed, setFailed] = useState(false);
  const now = useRef({ value, onChange, onSave, onCaret });
  now.current = { value, onChange, onSave, onCaret };
  useEffect(() => { if (!module) load().then(setModule, () => setFailed(true)); }, [module]);
  useLayoutEffect(() => {
    if (!module || !host.current) return;
    const root = host.current.shadowRoot ?? host.current.attachShadow({ mode: "open" });
    const listener: Listener = {
      change: (text) => { now.current.value = text; now.current.onChange(text); },
      save: () => now.current.onSave?.(),
      caret: (caret) => now.current.onCaret?.(caret),
    };
    listeners.set(id, listener);
    const before = kept.get(id);
    const made = new module.EditorView({ state: before?.state ?? module.stateFor(now.current.value, label, () => listeners.get(id)), parent: root, root });
    made.dom.style.height = "100%";
    view.current = made;
    // The text may have changed while it wasn't shown (an agent's edit, a save undone).
    module.replaceText(made, now.current.value, true);
    if (before) made.scrollDOM.scrollTop = before.top;
    now.current.onCaret?.(module.caretOf(made.state));
    if (handle) handle.current = { focus: () => made.focus(), find: () => module.openSearchPanel(made) };
    // A key the editor used is its own; any other (a shortcut of the window's) goes on.
    const used = (event: Event) => { if (event.defaultPrevented) event.stopPropagation(); };
    root.addEventListener("keydown", used);
    return () => {
      kept.delete(id);
      kept.set(id, { state: made.state, top: made.scrollDOM.scrollTop });
      if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
      if (listeners.get(id) === listener) listeners.delete(id);
      root.removeEventListener("keydown", used);
      made.destroy();
      view.current = null;
      if (handle) handle.current = null;
    };
  }, [module, id, label, handle]);
  useEffect(() => { if (module && view.current && view.current.state.doc.toString() !== value) module.replaceText(view.current, value, true); }, [module, id, value]);
  useEffect(() => { if (module && view.current) module.setLocked(view.current, locked); }, [module, id, locked]);
  useEffect(() => { if (module && view.current) module.setWrap(view.current, wrap); }, [module, id, wrap]);
  useEffect(() => {
    let live = true;
    void module?.languageFor(lang).then((support) => { if (live && view.current) module.setLanguage(view.current, support); }, () => undefined);
    return () => { live = false; };
  }, [module, id, lang]);
  return (
    <div className={`relative min-h-0 ${className}`}>
      {/* `data-code-editor`: keys go to text here, so no letter is a command (shortcuts.ts `isTypingTarget`). */}
      <div ref={host} data-code-editor="" className="absolute inset-0 bg-surface-content" />
      {failed && <p role="alert" className="p-4 text-[13px] text-danger">Couldn’t open the editor. Close this file and open it again.</p>}
    </div>
  );
}
