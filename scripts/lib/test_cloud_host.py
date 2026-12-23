"""Offline checks of the local cloud stand-in's launcher. Run with python3 -B -m unittest discover -s scripts/lib."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import cloud_host

RUN = "0b9f8a1e-3c2d-4e5f-8a7b-6c5d4e3f2a1b"
BOOTSTRAP = "vxb_" + "A1b2_C3-d4" * 4


def settings(folder, host="/bin/sh"):
    return dict(host=host, guard="/opt/guard", claude="/opt/fake-claude", gh="/opt/fake-gh", git="/usr/bin/git",
                api="http://127.0.0.1:58745", key="sb_publishable_x", repository=str(folder / "origin.git"),
                runs=str(folder / "runs"), timeout=30)


class CloudHostTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.folder)
        self.settings = settings(self.folder)
        (self.folder / "runs").mkdir()

    def test_host_environment_is_local_and_complete(self):
        run = cloud_host.run_folder(self.settings, RUN)
        env = cloud_host.host_environment(self.settings, run, BOOTSTRAP)
        self.assertEqual(env["VIXENTIO_HOST_API_URL"], "http://127.0.0.1:58745")
        self.assertEqual(env["VIXENTIO_HOST_BOOTSTRAP"], BOOTSTRAP)
        self.assertEqual(env["VIXENTIO_HOST_WORKSPACE"], str(run / "workspace"))
        self.assertEqual(env["VIXENTIO_HOST_GH"], "/opt/fake-gh")
        self.assertEqual(env["VIXENTIO_HOST_CLAUDE"], "/opt/fake-claude")
        self.assertEqual(env["HOME"], str(run / "home"))
        # The person's git settings never reach the host, git or gh.
        for prefix in ("", "VIXENTIO_HOST_GIT_ENV_"):
            self.assertEqual(env[prefix + "GIT_CONFIG_GLOBAL"], "/dev/null")
            self.assertEqual(env[prefix + "GIT_CONFIG_NOSYSTEM"], "1")
        # Nothing but local paths and loopback: no inherited variables, no model or GitHub endpoint.
        self.assertNotIn("ANTHROPIC_API_KEY", env)
        self.assertFalse(any("://" in v and "127.0.0.1" not in v for v in env.values()))

    def test_bootstrap_and_run_are_checked(self):
        run = cloud_host.run_folder(self.settings, RUN)
        for bad in ("", "vxb_", "vxq_answering", "vxb_with space", "vxb_" + "a" * 97, BOOTSTRAP + "\n"):
            with self.assertRaises(ValueError):
                cloud_host.host_environment(self.settings, run, bad)
        for bad in ("../x", "", "not-a-uuid"):
            with self.assertRaises(ValueError):
                cloud_host.run_folder(self.settings, bad)

    def test_agent_script_edits_only_the_readme_then_publishes(self):
        script = cloud_host.agent_script("/w")
        task, publish = script["runs"]
        self.assertEqual(task["steps"][0]["input"]["file_path"], "/w/project/README.md")
        self.assertEqual(list(task["steps"][0]["effect"]["write"]), ["README.md"])
        self.assertEqual([s["tool"] for s in publish["steps"]],
                         ["mcp__vixentio__vixentio_git_commit", "mcp__vixentio__vixentio_git_push"])

    def test_settings_must_have_exactly_the_known_keys(self):
        path = self.folder / "settings.json"
        cloud_host.write_settings(path, **self.settings)
        self.assertEqual(cloud_host.load_settings(path), self.settings)
        with self.assertRaises(ValueError):
            cloud_host.write_settings(path, **self.settings, extra=1)
        path.write_text(json.dumps(dict(self.settings, extra=1)))
        with self.assertRaises(ValueError):
            cloud_host.load_settings(path)

    def test_launch_runs_the_host_in_its_own_folder_and_records_its_end(self):
        cloud_host.launch(self.settings, RUN, BOOTSTRAP)
        run = cloud_host.run_folder(self.settings, RUN)
        self.assertEqual((run / "host.exit").read_text(), "0")
        self.assertTrue((run / "home").is_dir() and (run / "agent/script.json").is_file())
        self.assertEqual(json.loads((run / "fake-gh.json").read_text())["remote"], self.settings["repository"])
        # The bootstrap is never written anywhere in the run's folder.
        for path in run.rglob("*"):
            if path.is_file():
                self.assertNotIn(BOOTSTRAP, path.read_text())
        # A second launch for the same run never reuses its folder.
        with self.assertRaises(FileExistsError):
            cloud_host.launch(self.settings, RUN, BOOTSTRAP)

    def test_launch_stops_a_host_past_the_timeout(self):
        script = self.folder / "slow-host"
        script.write_text("#!/bin/sh\nsleep 30\n")
        script.chmod(0o700)
        cloud_host.launch(dict(self.settings, host=str(script), timeout=0.5), RUN, BOOTSTRAP)
        self.assertEqual((cloud_host.run_folder(self.settings, RUN) / "host.exit").read_text(), "timeout")

    def test_stop_signals_only_the_recorded_host(self):
        run = cloud_host.run_folder(self.settings, RUN)
        run.mkdir()
        # This test's own process is not the host: never signalled.
        (run / "host.pid").write_text(str(os.getpid()))
        self.assertIsNone(cloud_host.pid_of(run, self.settings["host"]))
        sleeper = subprocess.Popen(["/bin/sleep", "30"], start_new_session=True)
        self.addCleanup(sleeper.kill)
        (run / "host.pid").write_text(str(sleeper.pid))
        self.assertEqual(cloud_host.pid_of(run, "/bin/sleep 30"), sleeper.pid)
        path = self.folder / "settings.json"
        cloud_host.write_settings(path, **dict(self.settings, host="/bin/sleep 30"))
        self.assertEqual(cloud_host.stop_all(path), 1)
        self.assertIsNotNone(sleeper.wait(timeout=5))
        self.assertEqual(cloud_host.stop_all(self.folder / "missing.json"), 0)

    @unittest.skipUnless(shutil.which("deno"), "needs Deno")
    def test_functions_launch_the_host_and_never_answer_the_bootstrap(self):
        here = Path(cloud_host.__file__).parent
        record = self.folder / "record"
        launcher = self.folder / "launcher"
        launcher.write_text(f'#!/bin/sh\n{{ echo "$@"; echo "$VIXREAL_CLOUD_HOST_SETTINGS"; cat; }} > "{record}"\n')
        launcher.chmod(0o700)
        code = f"""
const {{ withCloudHosts, launchOf }} = await import({json.dumps((here / "cloud_launch.js").as_uri())});
const answer = {{ run: {{ id: {json.dumps(RUN)} }}, bootstrap: {json.dumps(BOOTSTRAP)}, protocol: 1 }};
const handler = withCloudHosts(async () => Response.json(answer, {{ headers: {{ "x-kept": "1" }} }}), {json.dumps(str(launcher))});
const post = (action) => handler(new Request("http://127.0.0.1/sharing", {{ method: "POST", body: JSON.stringify({{ action }}) }}));
const started = await post("cloudRunStart");
const other = await (await post("cloudAgentStart")).json();
console.log(JSON.stringify({{ started: await started.json(), header: started.headers.get("x-kept"), other: other.bootstrap,
  refused: [launchOf("cloudRunStart", {{ run: {{ id: "x" }}, bootstrap: "vxb_a" }}), launchOf("cloudRunStart", {{ run: {{ id: {json.dumps(RUN)} }}, bootstrap: "vxq_a" }})] }}));
"""
        env = {k: v for k, v in os.environ.items() if k in ("HOME", "PATH", "TMPDIR", "DENO_DIR")}
        out = subprocess.run(["deno", "eval", "--no-config", f"--allow-run={launcher}", "--allow-env", code],
                             capture_output=True, text=True, timeout=60, env=dict(env, VIXREAL_CLOUD_HOST_SETTINGS="/s.json"))
        self.assertEqual(out.returncode, 0, out.stderr[-500:])
        result = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(result["started"], {"run": {"id": RUN}, "bootstrap": None, "protocol": 1})
        self.assertEqual(result["header"], "1")
        # Only cloudRunStart is hosted here; other answers pass through untouched.
        self.assertEqual(result["other"], BOOTSTRAP)
        self.assertEqual(result["refused"], [None, None])
        for _ in range(50):
            if record.exists() and BOOTSTRAP in record.read_text():
                break
            __import__("time").sleep(0.1)
        self.assertEqual(record.read_text().splitlines(), [f"launch {RUN}", "/s.json", BOOTSTRAP])


if __name__ == "__main__":
    unittest.main()
