// A lane's agent output in the preview (engine `rawOutputV1`, model/agentOutput.ts), for ?preview=lanes&tab=raw:
//   (default)        Claude Code's stream-json as it prints it, a line more every 0.7 s: a read, a subagent and its
//                    own calls, a line on standard error, the edit and the result
//   &raw=dropped     the engine's ring moved past the first lines (the "most recent output" note)
//   &raw=empty       the engine has nothing yet (restarted): the rebuilt view with its note
//   &raw=unsupported the lane's agent doesn't hand its output over: the rebuilt view with its note
//   &raw=older       an engine before rawOutputV1: the rebuilt view, as before
//   &raw=failed      the engine stops answering after the first lines
// Every line is synthetic.

const SESSION = "5b0f6c1e-4a7d-4c55-9a51-preview0001";

const SCRIPT: { stream: "stdout" | "stderr"; text: string }[] = [
  { stream: "stdout", text: JSON.stringify({ type: "system", subtype: "init", session_id: SESSION, model: "claude-sonnet-5-5", tools: ["Task", "Bash", "Edit", "Glob", "Grep", "Read", "TaskCreate", "TaskUpdate", "Write"], claude_code_version: "2.1.353" }) },
  { stream: "stdout", text: JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "text", text: "I’ll read the refund form first, then find the tests that cover it." }] } }) },
  { stream: "stdout", text: JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_01", name: "Read", input: { file_path: "src/refunds/RefundForm.tsx" } }] } }) },
  { stream: "stdout", text: JSON.stringify({ type: "user", session_id: SESSION, parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_01", content: "1\texport function RefundForm({ order }: Props) {\n2\t  const [amount, setAmount] = useState(order.total);" }] } }) },
  { stream: "stdout", text: JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_02", name: "Task", input: { subagent_type: "Explore", description: "Find the refund tests", prompt: "List the tests that cover refunds and what each checks." } }] } }) },
  { stream: "stdout", text: JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: "toolu_02", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_03", name: "Grep", input: { pattern: "refund", path: "src", glob: "*.test.ts" } }] } }) },
  { stream: "stdout", text: JSON.stringify({ type: "user", session_id: SESSION, parent_tool_use_id: "toolu_02", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_03", content: "src/refunds/refund.test.ts\nsrc/refunds/creditNote.test.ts" }] } }) },
  { stream: "stderr", text: "warning: the API answered slowly, retrying in 2 s" },
  { stream: "stdout", text: JSON.stringify({ type: "user", session_id: SESSION, parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_02", content: "Two files: refund.test.ts checks full refunds; creditNote.test.ts checks the note’s totals." }] } }) },
  { stream: "stdout", text: JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_04", name: "Edit", input: { file_path: "src/refunds/RefundForm.tsx", old_string: "useState(order.total)", new_string: "useState(lineTotal(order, selected))" } }] } }) },
  { stream: "stdout", text: JSON.stringify({ type: "user", session_id: SESSION, parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_04", content: "The file src/refunds/RefundForm.tsx has been updated." }] } }) },
  { stream: "stdout", text: JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_05", name: "Bash", input: { command: "npm test -- src/refunds", description: "Run the refund tests" } }] } }) },
  { stream: "stdout", text: JSON.stringify({ type: "user", session_id: SESSION, parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_05", content: "✓ refund.test.ts (6)\n✓ creditNote.test.ts (4)\nTests 10 passed" }] } }) },
  { stream: "stdout", text: JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 7, session_id: SESSION, result: "Support can refund part of an order by line item. The refund tests pass." }) },
];

/** When the preview first asked about each lane: lines appear from then on. */
const started = new Map<string, number>();

export function previewRawOutput(word: string | null, thread: string, after: number, now: number): unknown {
  if (word === "unsupported") return { thread, supported: false, lines: [], next: 0, dropped: false, more: false };
  if (word === "empty") return { thread, supported: true, lines: [], next: 0, dropped: false, more: false };
  const first = started.get(thread) ?? now;
  started.set(thread, first);
  if (word === "failed" && now - first > 2_500) throw { reason: "engineUnavailable", message: "The engine isn't running." };
  const shown = Math.min(SCRIPT.length, 5 + Math.floor((now - first) / 700));
  const skip = word === "dropped" ? 2 : 0;
  const lines = SCRIPT.slice(0, shown).map((line, index) => ({ seq: index + 1, ...line, at: first + index * 700 }))
    .filter((line) => line.seq > Math.max(after, skip));
  return { thread, supported: true, lines, next: lines.at(-1)?.seq ?? Math.min(after, shown), dropped: skip > 0 && after < skip, more: false };
}
