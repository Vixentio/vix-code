"""A client for the debug test hook (docs/security-notes.md › The debug test hook) and the stack script's `app`
command. Standard library only, Python 3.9.

The hook runs a script as the body of an async function in the app's own page and answers its JSON value, writes a
PNG of the window's web view, and reports the window's state. It never reaches native sheets or dialogs.
"""
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import sys
import time
import uuid

SOCKET = "hook.sock"
# The backend `up` prints, and the Debug-only switches `publish-fixture` prints (a local engine, fake-gh and its git
# environment, fake-claude and its environment; docs/development.md › Debug-only switches).
LAUNCH_ENV = ("VIXCODE_BACKEND_URL", "VIXCODE_BACKEND_KEY", "VIXCODE_FUNCTIONS_URL", "VIXCODE_DEBUG_SESSION_FILE",
              "VIXCODE_TEST_PREVIEW_PORT", "VIXCODE_ENGINE_DIR", "VIXCODE_GH", "VIXCODE_GIT_ENV", "VIXCODE_CLAUDE",
              "VIXCODE_AGENT_ENV")


class HookError(Exception):
    """The hook answered an error, or couldn't be reached."""


def request(op, **fields):
    """One request line."""
    return (json.dumps(dict(fields, op=op, id=uuid.uuid4().hex)) + "\n").encode()


def result(line, sent_id):
    """The value of one answer line, or HookError with the hook's own words."""
    answer = json.loads(line)
    if answer.get("id") not in (sent_id, None):
        raise HookError("The answer is for another request.")
    if not answer.get("ok"):
        raise HookError(answer.get("error") or "The hook refused the request.")
    return answer.get("value")


def png_size(path):
    """A PNG's pixel size from its header."""
    with open(path, "rb") as file:
        head = file.read(24)
    if len(head) < 24 or head[:8] != b"\x89PNG\r\n\x1a\n" or head[12:16] != b"IHDR":
        raise ValueError("not a PNG")
    return int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")


def shot_name(name):
    """A screenshot's file name: letters, digits, dot, dash and underscore only."""
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", name) or ".." in name:
        raise ValueError("Use a short name of letters, digits, '.', '-' or '_'.")
    return name[:-4] if name.endswith(".png") else name


# Page scripts: each is an async function's body. Arguments go in as JSON literals, never spliced as code.

TEXT = "return document.body ? document.body.innerText : '';"

# Visible elements, and their accessible names (aria-label, aria-labelledby, then their text or title).
_FIND = r"""
const visible = (el) => !!(el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden';
const squash = (text) => (text || '').replace(/\s+/g, ' ').trim();
const nameOf = (el) => {
  const label = el.getAttribute('aria-label');
  if (label) return squash(label);
  const by = el.getAttribute('aria-labelledby');
  if (by) return squash(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' '));
  return squash(el.innerText || el.textContent || el.value || el.getAttribute('title') || '');
};
const pick = (candidates, wanted) => {
  const want = squash(wanted);
  const shown = candidates.filter(visible);
  return shown.find((el) => nameOf(el) === want)
    || shown.find((el) => nameOf(el).toLowerCase() === want.toLowerCase())
    || shown.find((el) => nameOf(el).toLowerCase().includes(want.toLowerCase()));
};
const bySelector = (selector) => { try { return document.querySelector(selector); } catch (_) { return null; } };
const describe = (el) => ({ tag: el.tagName.toLowerCase(), name: nameOf(el).slice(0, 120) });
"""

_CLICKABLE = ("button, a[href], [role=button], [role=link], [role=menuitem], [role=menuitemradio], "
              "[role=menuitemcheckbox], [role=tab], [role=option], [role=switch], [role=checkbox], [role=radio], "
              "summary, input[type=button], input[type=submit], input[type=checkbox], input[type=radio], [role=treeitem]")

# A control found by its label (<label>, aria-label, aria-labelledby, placeholder) or a CSS selector.
_CONTROL = _FIND + r"""
const control = (wanted, kinds) => {
  const all = [...document.querySelectorAll(kinds)];
  const want = squash(wanted).toLowerCase();
  const labelled = (el) => {
    const names = [nameOf(el), el.getAttribute('placeholder') || '', el.getAttribute('name') || ''];
    for (const label of el.labels || []) names.push(squash(label.textContent));
    return names.map((n) => squash(n).toLowerCase());
  };
  const shown = all.filter(visible);
  return shown.find((el) => labelled(el).includes(want))
    || shown.find((el) => labelled(el).some((n) => n && n.includes(want)))
    || (() => { const el = bySelector(wanted); return el && el.matches(kinds) ? el : null; })();
};
"""


def click_script(target):
    return _FIND + f"""
const wanted = {json.dumps(target)};
const el = pick([...document.querySelectorAll({json.dumps(_CLICKABLE)})], wanted) || bySelector(wanted);
if (!el) throw new Error('Nothing to click matches ' + JSON.stringify(wanted) + '.');
el.scrollIntoView({{ block: 'center', inline: 'center' }});
// A tree's item holds its row and its children: the row is what a pointer presses.
(el.getAttribute('role') === 'treeitem' ? el.querySelector(':scope > .tree-row') || el : el).click();
return describe(el);
"""


def fill_script(target, value):
    return _CONTROL + f"""
const el = control({json.dumps(target)}, 'input, textarea');
if (!el) throw new Error('No field matches ' + JSON.stringify({json.dumps(target)}) + '.');
el.scrollIntoView({{ block: 'center' }});
el.focus();
const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, {json.dumps(value)});
el.dispatchEvent(new Event('input', {{ bubbles: true }}));
el.dispatchEvent(new Event('change', {{ bubbles: true }}));
return describe(el);
"""


def choose_script(label, option):
    return _CONTROL + f"""
const el = control({json.dumps(label)}, 'select, [role=combobox]');
if (!el) throw new Error('No list matches ' + JSON.stringify({json.dumps(label)}) + '.');
const want = squash({json.dumps(option)});
if (!(el instanceof HTMLSelectElement)) {{
  // The app's own select: a button that opens a list of options on the page's body.
  el.scrollIntoView({{ block: 'center' }});
  // The list closes when the page scrolls, and the scroll's event arrives a moment after: let it pass first.
  await new Promise((done) => setTimeout(done, 150));
  el.focus();
  if (el.getAttribute('aria-expanded') !== 'true') el.click();
  await new Promise((done) => setTimeout(done, 80));
  const list = document.getElementById(el.getAttribute('aria-controls') || '');
  const options = list ? [...list.querySelectorAll('[role=option]')] : [];
  const hit = options.find((o) => squash(o.textContent) === want)
    || options.find((o) => squash(o.textContent).toLowerCase() === want.toLowerCase());
  if (!hit) {{
    if (el.getAttribute('aria-expanded') === 'true') el.click();
    throw new Error('The list has no option ' + JSON.stringify(want) + '.');
  }}
  hit.click();
  await new Promise((done) => setTimeout(done, 50));
  return {{ ...describe(el), value: squash(hit.textContent) }};
}}
const found = [...el.options].find((o) => squash(o.textContent) === want || o.value === want)
  || [...el.options].find((o) => squash(o.textContent).toLowerCase() === want.toLowerCase());
if (!found) throw new Error('The list has no option ' + JSON.stringify(want) + '.');
el.scrollIntoView({{ block: 'center' }});
el.focus();
Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, found.value);
el.dispatchEvent(new Event('input', {{ bubbles: true }}));
el.dispatchEvent(new Event('change', {{ bubbles: true }}));
return {{ ...describe(el), value: found.value }};
"""


class Hook:
    """A connection to a running app's hook folder."""

    def __init__(self, folder, timeout=15):
        self.folder = Path(folder)
        self.timeout = timeout
        self._socket = None
        self._buffer = b""

    def connect(self):
        if self._socket:
            return self
        path = self.folder / SOCKET
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        try:
            if len(os.fsencode(str(path))) < 100:
                sock.connect(str(path))
            else:
                # Longer than a socket address holds: connect by its name from inside the folder.
                here = os.getcwd()
                os.chdir(self.folder)
                try:
                    sock.connect(SOCKET)
                finally:
                    os.chdir(here)
        except OSError as error:
            sock.close()
            raise HookError(f"The app's hook isn't listening ({error.strerror or error}).") from None
        self._socket = sock
        return self

    def close(self):
        if self._socket:
            self._socket.close()
            self._socket = None

    def __enter__(self):
        return self.connect()

    def __exit__(self, *_):
        self.close()

    def call(self, op, **fields):
        self.connect()
        line = request(op, **fields)
        sent = json.loads(line)["id"]
        self._socket.sendall(line)
        while b"\n" not in self._buffer:
            chunk = self._socket.recv(65536)
            if not chunk:
                self.close()
                raise HookError("The app closed the hook connection.")
            self._buffer += chunk
        answer, self._buffer = self._buffer.split(b"\n", 1)
        return result(answer, sent)

    def eval(self, script):
        """Runs `script` as an async function's body in the page; answers its JSON value."""
        return self.call("eval", script=script)

    def snapshot(self, path):
        """Writes a PNG of the web view to `path` (inside the hook folder); answers its path and pixel size."""
        return self.call("snapshot", path=str(Path(path).absolute()))

    def window(self):
        return self.call("window")

    def text(self):
        return self.eval(TEXT)

    def wait_for(self, words, timeout=10.0):
        """Waits until the page's visible text contains `words`; answers that text."""
        deadline = time.monotonic() + timeout
        while True:
            text = self.text()
            if words in text:
                return text
            if time.monotonic() > deadline:
                raise HookError(f"The page didn't show {words!r} within {timeout:g} s.")
            time.sleep(0.2)

    def click(self, target):
        """Clicks a button, link or menu item by its accessible name, or the element a CSS selector finds."""
        return self.eval(click_script(target))

    def fill(self, target, value):
        """Types `value` into the input or textarea with that label (or CSS selector), as React sees typing."""
        return self.eval(fill_script(target, value))

    def choose(self, label, option):
        """Chooses `option` (its text) in the list with that label: the app's own select, or a native one."""
        return self.eval(choose_script(label, option))


# The stack script's `app` command.

APP_USAGE = "app launch|text|shot NAME|click TEXT|fill LABEL VALUE|choose LABEL OPTION|wait TEXT|window|quit"


def app_paths(root):
    folder = root / "build" / "realcheck" / "hook"
    return folder, folder / "app.pid", folder / "shots"


def bundle(target_dir):
    return target_dir / "debug" / "bundle" / "macos" / "Vix Code Dev.app"


def _alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _recorded(pid_file):
    """The PID this command started and its executable, while that process still runs that executable."""
    try:
        pid, executable = pid_file.read_text().split("\n", 1)
        pid = int(pid)
    except (OSError, ValueError):
        return None
    command = subprocess.run(["ps", "-o", "comm=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return pid if command and command == executable.strip() else None


def _descendants(pid):
    rows = subprocess.run(["ps", "-A", "-o", "pid=,ppid="], capture_output=True, text=True).stdout.split()
    children = {}
    for child, parent in zip(rows[::2], rows[1::2]):
        children.setdefault(int(parent), []).append(int(child))
    found, queue = [], [pid]
    while queue:
        for child in children.get(queue.pop(), []):
            found.append(child)
            queue.append(child)
    return found


def _running_elsewhere(executable):
    """Other processes running this bundle's executable (another session's test app holds the identity)."""
    rows = subprocess.run(["ps", "-A", "-o", "pid=,comm="], capture_output=True, text=True).stdout.splitlines()
    return [int(row.split(None, 1)[0]) for row in rows if row.strip().endswith(str(executable))]


def launch_environment(environ, folder):
    """The variables `up` and `publish-fixture` print, when the caller set them; the hook's own folder; nothing else of
    the caller's (no model keys, and no Claude Code session variables a nested agent would stall on)."""
    env = {key: environ[key] for key in ("HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "LANG", "SHELL") if key in environ}
    env.update({key: environ[key] for key in LAUNCH_ENV if environ.get(key)})
    env["VIXCODE_TEST_HOOK"] = str(folder)
    return env


def launch(root, target_dir, environ):
    folder, pid_file, shots = app_paths(root)
    if _recorded(pid_file):
        sys.exit("The test app this command started is still running. Use `app quit` first.")
    app = bundle(target_dir)
    executable = app / "Contents" / "MacOS" / "vix-code"
    if not executable.exists():
        sys.exit(f"No test app at {app}. Build it with the README's dev-instance command.")
    others = _running_elsewhere(executable)
    if others:
        sys.exit(f"Another Vix Code Dev is running (PID {', '.join(map(str, others))}); it isn't this command's.")
    folder.parent.mkdir(parents=True, exist_ok=True)
    folder.mkdir(mode=0o700, exist_ok=True)
    if folder.is_symlink() or (folder.stat().st_mode & 0o077):
        sys.exit(f"{folder} must be a private folder (0700).")
    shots.mkdir(mode=0o700, exist_ok=True)
    env = launch_environment(environ, folder)
    with open(folder / "app.log", "ab") as log:
        process = subprocess.Popen([str(executable)], env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                   start_new_session=True)
    pid_file.write_text(f"{process.pid}\n{executable}\n")
    hook = Hook(folder)
    deadline = time.monotonic() + 30
    while True:
        try:
            state = hook.connect().window()
            break
        except HookError:
            if process.poll() is not None:
                pid_file.unlink(missing_ok=True)
                sys.exit(f"The test app exited ({process.returncode}); see {folder / 'app.log'}.")
            if time.monotonic() > deadline:
                sys.exit("The test app started but its hook didn't answer within 30 s.")
            time.sleep(0.3)
    hook.close()
    backend = "with the backend variables given" if environ.get("VIXCODE_BACKEND_URL") else "without a backend"
    print(f"Launched Vix Code Dev (PID {process.pid}) {backend}.")
    print(json.dumps(state))


def quit_app(root):
    folder, pid_file, _ = app_paths(root)
    pid = _recorded(pid_file)
    if not pid:
        pid_file.unlink(missing_ok=True)
        print("No test app of this command's is running.")
        return
    # Its engine and anything the engine started go too, by PID, once the app itself is gone.
    started = _descendants(pid)
    os.kill(pid, signal.SIGTERM)
    for _ in range(50):
        if not _alive(pid):
            break
        time.sleep(0.1)
    else:
        os.kill(pid, signal.SIGKILL)
    for child in started:
        if _alive(child):
            os.kill(child, signal.SIGTERM)
    time.sleep(0.5)
    left = [child for child in started if _alive(child)]
    for child in left:
        os.kill(child, signal.SIGKILL)
    pid_file.unlink(missing_ok=True)
    print(f"Stopped the test app (PID {pid})" + (f" and {len(started)} process(es) it started." if started else "."))


def command(args, root, target_dir, environ=os.environ):
    """`real-check-stack.sh app …`."""
    folder, _, shots = app_paths(root)
    verb, rest = (args[0], args[1:]) if args else ("", [])
    arity = {"launch": 0, "text": 0, "window": 0, "quit": 0, "shot": 1, "click": 1, "wait": 1, "fill": 2, "choose": 2}
    if arity.get(verb) != len(rest) or any(not word.strip() for word in rest[:1]):
        sys.exit("Usage: scripts/real-check-stack.sh " + APP_USAGE)
    if verb == "launch":
        return launch(root, target_dir, environ)
    if verb == "quit":
        return quit_app(root)
    try:
        with Hook(folder) as hook:
            if verb == "text":
                print(hook.text())
            elif verb == "window":
                print(json.dumps(hook.window()))
            elif verb == "wait":
                hook.wait_for(rest[0], timeout=15)
                print(f"Shown: {rest[0]}")
            elif verb == "click":
                print("Clicked " + json.dumps(hook.click(rest[0])))
            elif verb == "fill":
                print("Filled " + json.dumps(hook.fill(*rest)))
            elif verb == "choose":
                print("Chose " + json.dumps(hook.choose(*rest)))
            else:
                try:
                    name = shot_name(rest[0])
                except ValueError as error:
                    sys.exit(str(error))
                shot = hook.snapshot(shots / f"{name}.png")
                print(f"{shot['path']} ({shot['width']}x{shot['height']})")
    except HookError as error:
        sys.exit(str(error))
