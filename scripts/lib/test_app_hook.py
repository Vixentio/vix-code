import json
import os
from pathlib import Path
import socket
import tempfile
import threading
import unittest

import app_hook


class Pure(unittest.TestCase):
    def test_a_request_is_one_line_with_an_id(self):
        line = app_hook.request("eval", script="return 1")
        self.assertTrue(line.endswith(b"\n") and line.count(b"\n") == 1)
        data = json.loads(line)
        self.assertEqual((data["op"], data["script"]), ("eval", "return 1"))
        self.assertEqual(len(data["id"]), 32)

    def test_answers_give_the_value_or_the_hooks_words(self):
        self.assertEqual(app_hook.result('{"id":"a","ok":true,"value":[1]}', "a"), [1])
        with self.assertRaisesRegex(app_hook.HookError, "boom"):
            app_hook.result('{"id":"a","ok":false,"error":"boom"}', "a")
        with self.assertRaisesRegex(app_hook.HookError, "another request"):
            app_hook.result('{"id":"b","ok":true,"value":1}', "a")

    def test_png_size_reads_the_header(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "a.png"
            path.write_bytes(b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR" + (2560).to_bytes(4, "big") + (1640).to_bytes(4, "big"))
            self.assertEqual(app_hook.png_size(path), (2560, 1640))
            path.write_bytes(b"GIF89a" + bytes(30))
            with self.assertRaises(ValueError):
                app_hook.png_size(path)

    def test_shot_names_stay_plain(self):
        self.assertEqual(app_hook.shot_name("sign-in_1"), "sign-in_1")
        self.assertEqual(app_hook.shot_name("home.png"), "home")
        for bad in ("", "../x", "a/b", ".hidden", "a b", "x" * 70):
            with self.assertRaises(ValueError):
                app_hook.shot_name(bad)

    def test_arguments_go_into_scripts_as_json_literals(self):
        tricky = "Use it'\"); alert(1); ('"
        for script in (app_hook.click_script(tricky), app_hook.fill_script(tricky, tricky),
                       app_hook.choose_script(tricky, tricky)):
            self.assertIn(json.dumps(tricky), script)
            self.assertNotIn("('" + tricky, script)
        self.assertIn(".click()", app_hook.click_script("Needs you"))
        # A tree's item is pressed on its row, where the pointer would land.
        self.assertIn(":scope > .tree-row", app_hook.click_script("Needs you"))
        fill = app_hook.fill_script("Email", "a@example.test")
        self.assertIn("getOwnPropertyDescriptor(prototype, 'value').set.call", fill)
        self.assertIn("new Event('input', { bubbles: true })", fill)
        self.assertIn("HTMLSelectElement.prototype", app_hook.choose_script("Agent", "Codex"))
        # The app draws its own select (a combobox button and a list of options): the script opens it and clicks.
        self.assertIn("[role=combobox]", app_hook.choose_script("Agent", "Codex"))
        self.assertIn("[role=option]", app_hook.choose_script("Agent", "Codex"))

    def test_launch_passes_the_debug_switches_the_fixtures_print_and_nothing_else(self):
        environ = {"HOME": "/h", "PATH": "/bin", "VIXCODE_BACKEND_URL": "http://127.0.0.1:58721",
                   "VIXCODE_GH": "/f/bin/gh", "VIXCODE_GIT_ENV": "A=1;B=2", "VIXCODE_CLAUDE": "/f/fake-claude",
                   "VIXCODE_AGENT_ENV": "FAKE_CLAUDE_SCRIPT=/f/s.json", "VIXCODE_ENGINE_DIR": "/f/engine",
                   "VIXCODE_GOOGLE_SIGN_IN": "on", "ANTHROPIC_API_KEY": "x", "CLAUDECODE": "1", "VIXCODE_CLAUDE_EMPTY": ""}
        env = app_hook.launch_environment(environ, Path("/hook"))
        self.assertEqual(env, {"HOME": "/h", "PATH": "/bin", "VIXCODE_BACKEND_URL": "http://127.0.0.1:58721",
                               "VIXCODE_GH": "/f/bin/gh", "VIXCODE_GIT_ENV": "A=1;B=2", "VIXCODE_CLAUDE": "/f/fake-claude",
                               "VIXCODE_AGENT_ENV": "FAKE_CLAUDE_SCRIPT=/f/s.json", "VIXCODE_ENGINE_DIR": "/f/engine",
                               "VIXCODE_TEST_HOOK": "/hook"})

    def test_the_app_command_refuses_wrong_arity(self):
        for args in ([], ["click"], ["fill", "x"], ["nope"], ["click", " "]):
            with self.assertRaises(SystemExit):
                app_hook.command(args, Path("/nonexistent"), Path("/nonexistent"))


class FakeHook:
    """Answers each line: window → a fixed state; eval → the script's length; anything else → an error."""

    def __init__(self, folder):
        self.path = Path(folder) / app_hook.SOCKET
        self.server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        here = os.getcwd()
        os.chdir(folder)
        try:
            self.server.bind(app_hook.SOCKET)
        finally:
            os.chdir(here)
        self.server.listen(1)
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        connection, _ = self.server.accept()
        with connection, connection.makefile("rwb") as stream:
            for line in stream:
                data = json.loads(line)
                if data["op"] == "window":
                    answer = {"id": data["id"], "ok": True, "value": {"visible": True}}
                elif data["op"] == "eval":
                    answer = {"id": data["id"], "ok": True, "value": len(data["script"])}
                else:
                    answer = {"id": data["id"], "ok": False, "error": "Unknown op."}
                stream.write((json.dumps(answer) + "\n").encode())
                stream.flush()


class Client(unittest.TestCase):
    def check(self, folder):
        FakeHook(folder)
        with app_hook.Hook(folder) as hook:
            self.assertEqual(hook.window(), {"visible": True})
            self.assertEqual(hook.eval("return 1"), len("return 1"))
            self.assertEqual(hook.text(), len(app_hook.TEXT))
            with self.assertRaisesRegex(app_hook.HookError, "Unknown op"):
                hook.call("answer")

    def test_round_trips_over_the_socket(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as folder:
            self.check(folder)

    def test_a_folder_too_long_for_a_socket_address_still_connects(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as base:
            folder = Path(base) / ("long-" * 20)
            folder.mkdir()
            self.assertGreater(len(str(folder / app_hook.SOCKET)), 104)
            self.check(folder)

    def test_no_listener_is_a_plain_error(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as folder:
            with self.assertRaisesRegex(app_hook.HookError, "isn't listening"):
                app_hook.Hook(folder).connect()


if __name__ == "__main__":
    unittest.main()
