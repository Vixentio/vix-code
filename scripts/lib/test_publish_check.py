"""Offline checks of the Publish fixture. Run with python3 -B -m unittest discover -s scripts/lib."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import publish_check


class PublishFixtureTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.folder)

    def test_publish_environment_names_fake_gh_files_and_keeps_the_person_s_git_config_out(self):
        pairs = publish_check.publish_environment("/w/publish")
        self.assertEqual(pairs, ["FAKE_GH_STATE=/w/publish/fake-gh.json", "FAKE_GH_GIT=/usr/bin/git",
                                 "FAKE_GH_LOG=/w/publish/gh.log", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1"])
        with self.assertRaises(ValueError):
            publish_check.publish_environment("/w/a;b")

    def test_app_environment_points_the_debug_app_at_fake_gh(self):
        env = publish_check.app_environment("/w/publish", "/app/build/engine-bin")
        self.assertEqual(env["VIXCODE_GH"], "/w/publish/bin/gh")
        self.assertEqual(env["VIXCODE_ENGINE_DIR"], "/app/build/engine-bin")
        self.assertEqual(env["VIXCODE_GIT_ENV"].split(";"), publish_check.publish_environment("/w/publish"))

    def test_fake_gh_state_says_signed_in_or_out(self):
        self.assertTrue(publish_check.fake_gh_state("/w/origin.git", True)["signedIn"])
        state = publish_check.fake_gh_state("/w/origin.git", False)
        self.assertFalse(state["signedIn"])
        self.assertEqual((state["remote"], state["defaultBranch"], state["pulls"]), ("/w/origin.git", "main", []))

    def test_gh_commands_keep_only_the_first_two_words(self):
        log = '["auth","status"]\n\n["pr","create","--head","b","--title","Private words"]\n'
        self.assertEqual(publish_check.gh_commands(log), ["auth status", "pr create"])
        self.assertEqual(publish_check.gh_commands(""), [])

    def test_agent_script_changes_one_file(self):
        steps = publish_check.agent_script()["runs"][0]["steps"]
        self.assertEqual([list(s["effect"]["write"]) for s in steps], [[publish_check.CHANGED]])

    def test_fixture_is_a_pushed_clone_with_its_own_identity_and_fake_gh(self):
        stand_in = self.folder / "fake-gh"
        stand_in.write_text("#!/bin/sh\n")
        stand_in.chmod(0o755)
        folder = self.folder / "publish"
        (folder / "stale").mkdir(parents=True)
        project = publish_check.make_fixture(folder, stand_in, signed_in=False)
        self.assertFalse((folder / "stale").exists())
        self.assertEqual(sorted(p.name for p in folder.iterdir()),
                         ["bin", "fake-gh.json", "gh.log", "origin.git", "project"])
        git = lambda *args: subprocess.run(["/usr/bin/git", *args], cwd=project, capture_output=True, text=True,
                                           env=publish_check.git_environment(), check=True).stdout.strip()
        self.assertEqual(git("rev-list", "--count", "HEAD"), "1")
        self.assertEqual(git("rev-parse", "HEAD"), git("rev-parse", "origin/main"))
        self.assertEqual(git("config", "--local", "user.email"), "publish-check@example.test")
        self.assertEqual(git("status", "--porcelain"), "")
        self.assertTrue(Path(git("remote", "get-url", "origin")).samefile(folder / "origin.git"))
        self.assertTrue((folder / "bin/gh").stat().st_mode & 0o100)
        self.assertFalse(json.loads((folder / "fake-gh.json").read_text())["signedIn"])
        with self.assertRaises(RuntimeError):
            link = self.folder / "link"
            link.symlink_to(folder)
            publish_check.make_fixture(link, stand_in, signed_in=True)


if __name__ == "__main__":
    unittest.main()
