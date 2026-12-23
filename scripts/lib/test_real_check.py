"""Offline regression checks. Run with python3 -B scripts/lib/test_real_check.py."""
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import unittest
from unittest.mock import Mock, patch

import real_check as check
from local_stack import COMPOSE, Stack


class RealCheckTests(unittest.TestCase):
    def test_stack_config_is_local_and_distinct(self):
        for name, port in [("vixhost", 58681), ("vixteam", 58707), ("vixreal", 58721)]:
            stack = Stack(name, None)
            self.assertIn(f'project_id = "{name}"', stack.config())
            self.assertIn(f"port = {port}\n", stack.config())
            self.assertEqual(stack.api, f"http://127.0.0.1:{port}")

    def test_removal_rechecks_both_labels(self):
        for labels in [{COMPOSE: "supabase_vixreal"}, {"com.supabase.cli.project": "vixreal"}]:
            with patch.object(check.STACK, "resources", return_value=["container-id"]), \
                    patch("local_stack.output", return_value=json.dumps(labels)) as output:
                with self.assertRaises(RuntimeError):
                    check.STACK.remove()
                self.assertEqual(output.call_count, 1)
                self.assertEqual(output.call_args.args[:3], ("docker", "container", "inspect"))

    def test_account_uses_one_role(self):
        fields = {f"{role}_{k}": object() for role in ("OWNER", "TEAMMATE") for k in ("ID", "EMAIL", "PASSWORD")}
        self.assertEqual(check.account(fields, "TEAMMATE"),
                         {k.lower(): fields["TEAMMATE_" + k] for k in ("ID", "EMAIL", "PASSWORD")})

    def test_status_only_shows_state_words(self):
        self.assertEqual(check.status_words({"status": "queued", "note": "private"}, {}),
                         "Request: queued (waiting for host)\nRun: none")
        self.assertEqual(check.status_words({"status": "started"}, {"state": "finished", "result": "ready_for_review"}),
                         "Request: started\nRun: finished (ready_for_review)")
        with self.assertRaises(RuntimeError):
            check.status_words({"status": "started"}, {"state": "private"})

    def test_question_answers_use_only_the_offered_choice(self):
        for kind, yes, no in [("permission", "allow_once", "deny"), ("plan", "approve", "decline")]:
            question = dict(id=1, status="open", canAnswer=True, kind=kind, answers=[yes, no])
            for choice, expected in [("accept", yes), ("decline", no)]:
                call = Mock(return_value={"questions": {"questions": [question]}})
                with redirect_stdout(io.StringIO()):
                    check.answer(call, 2, choice)
                call.assert_called_with("runQuestionAnswer", question=1, answer=expected)

    def test_no_answer_for_ambiguous_host_only_or_unoffered_questions(self):
        q = dict(id=1, status="open", canAnswer=True, kind="permission", answers=["allow_once", "deny"])
        for rows in ([], [q, q], [dict(q, canAnswer=False)], [dict(q, answers=["allow_always"])],
                     [dict(q, kind="result", answers=["accept", "revert"])], [dict(q, coordinator=True)]):
            call = Mock(return_value={"questions": {"questions": rows}})
            with self.assertRaises(SystemExit):
                check.answer(call, 2, "decline")
            call.assert_called_once_with("runQuestionsRead", work=2)

    def test_up_options_are_known_once_and_ordered(self):
        self.assertEqual(check.features_of([]), ())
        self.assertEqual(check.features_of(["--cloud", "--planner"]), ("planner", "cloud"))
        for bad in (["--planner", "--planner"], ["--both"], ["planner"]):
            with self.assertRaises(ValueError):
                check.features_of(bad)

    def test_plain_up_adds_no_function_environment(self):
        self.assertEqual(check.functions_env(()), {})

    def test_planner_points_the_gateway_at_the_loopback_fake_with_a_placeholder(self):
        env = check.functions_env(("planner",))
        self.assertEqual(set(env), {"ANTHROPIC_API_KEY", "ANTHROPIC_API_URL"})
        self.assertEqual(env["ANTHROPIC_API_URL"], "http://127.0.0.1:58726/v1/messages")
        # The gateway requires the prefix; the rest says what it is.
        self.assertTrue(env["ANTHROPIC_API_KEY"].startswith("sk-ant-local-placeholder"))
        fake = (Path(check.__file__).with_name("fake_anthropic.js")).read_text()
        self.assertIn(f'PLACEHOLDER_KEY = "{check.PLACEHOLDER_KEY}"', fake)

    def test_cloud_uses_the_local_stand_in_and_its_launcher(self):
        with patch.object(check, "cloud_key", return_value="local-key"):
            env = check.functions_env(("cloud",))
        self.assertEqual(env, {"VIXENTIO_CLOUD_PROVIDER": "local", "VIXENTIO_PROJECT_SECRETS_KEY": "local-key",
                               "VIXREAL_CLOUD_LAUNCHER": str(check.LAUNCHER),
                               "VIXREAL_CLOUD_HOST_SETTINGS": str(check.CLOUD_SETTINGS)})
        self.assertTrue(os.access(check.LAUNCHER, os.X_OK))

    def test_stack_choice_defaults_to_vixreal_and_takes_only_a_free_distinct_stack(self):
        self.assertEqual(check.stack_choice({}), ("vixreal", 58720, "realcheck"))
        self.assertEqual(check.stack_choice({"VIXCODE_REALCHECK_STACK": "vixtry", "VIXCODE_REALCHECK_PORT": "58740"}),
                         ("vixtry", 58740, "realcheck-vixtry"))
        for name, port in [("vixreal", "58740"), ("vixtry", "58725"), ("vixtry", "58720"), ("vixtry", "58741"),
                           ("other", "58740"), ("vix-x", "58740"), ("vixtry", ""), ("vixtry", "61000"), ("vixtry", "58700")]:
            with self.assertRaises(ValueError):
                check.stack_choice({"VIXCODE_REALCHECK_STACK": name, "VIXCODE_REALCHECK_PORT": port})

    def test_entitlement_sql_takes_only_a_uuid_and_touches_only_its_own_grant(self):
        owner = "6f1c2b9e-1d2c-4f3e-8a7b-0c1d2e3f4a5b"
        self.assertIn(f"values ('{owner}', 'pro', 'manual', 'active', 'vix-code-local')", check.entitlement_sql(owner, True))
        self.assertEqual(check.entitlement_sql(owner, False),
                         f"delete from public.user_entitlements where user_id = '{owner}' and source_reference = 'vix-code-local'")
        with self.assertRaises(ValueError):
            check.entitlement_sql("x'; drop table auth.users; --", True)

    def test_plan_words_show_only_status_and_roles(self):
        text = (": ping\n\nevent: meta\ndata: {\"feature\": \"work.plan\"}\n\n"
                "event: result\ndata: " + json.dumps({"kind": "agent_plan_proposal", "value": {
                    "status": "planned", "title": "private", "agents": [
                        {"name": "Secret name", "responsibility": "implement", "brief": "private brief"},
                        {"name": "Other", "responsibility": "test", "brief": "private"}]}}) + "\n\nevent: done\ndata: {}\n\n")
        words = check.plan_words(check.sse_events(text))
        self.assertEqual(words, "Plan: planned, 2 agents (implement, test)")
        self.assertEqual(check.plan_words([("error", {"category": "pro_required", "message": "private"})]),
                         "Planner: error pro_required")
        self.assertEqual(check.plan_words([("error", {"category": "a private sentence"})]), "Planner: error unknown")
        for bad in ({"kind": "agent_plan_proposal", "value": {"status": "private"}},
                    {"kind": "other", "value": {"status": "planned"}},
                    {"kind": "agent_plan_proposal", "value": {"status": "planned", "agents": [{"responsibility": "x"}]}}):
            with self.assertRaises(RuntimeError):
                check.plan_words([("result", bad)])

    def test_cloud_words_show_only_state_step_and_result(self):
        self.assertEqual(check.cloud_words({"state": "starting", "summary": "private", "leaseToken": 7}), "Cloud run: starting")
        self.assertEqual(check.cloud_words({"state": "running", "step": "awaiting_approval"}),
                         "Cloud run: running, awaiting_approval")
        self.assertEqual(check.cloud_words({"state": "finished", "step": "publishing", "result": "accepted"}),
                         "Cloud run: finished, publishing (accepted)")
        self.assertEqual(check.cloud_words({}), "Cloud run: none")
        for bad in ({"state": "private"}, {"state": "running", "step": "A private sentence"},
                    {"state": "running", "step": 3}, {"state": "finished", "result": "private"}):
            with self.assertRaises(RuntimeError):
                check.cloud_words(bad)

    @unittest.skipUnless(shutil.which("deno") and (check.REPO / "supabase/functions/deno.json").exists(),
                         "needs Deno and the Vixentio app checkout")
    def test_fake_plan_passes_the_gateways_own_validation(self):
        # The gateway's prepare and run, the real transport, the fake Anthropic; no stack and no network beyond loopback.
        functions = check.REPO / "supabase/functions"
        here = Path(check.__file__).parent
        out = subprocess.run(["deno", "run", "--cached-only", "--config", str(functions / "deno.json"),
                              "--allow-net=127.0.0.1", "--allow-env", f"--allow-read={functions},{here}",
                              str(here / "planner_check.js"), functions.as_uri()],
                             capture_output=True, text=True, timeout=120, env={k: v for k, v in __import__("os").environ.items()
                                                                              if k in ("HOME", "PATH", "TMPDIR", "DENO_DIR")})
        self.assertEqual(out.returncode, 0, "planner check failed")
        self.assertEqual(json.loads(out.stdout.strip().splitlines()[-1]), {
            "events": ["meta", "result", "done"], "kind": "agent_plan_proposal", "status": "planned",
            "agents": ["implement", "implement", "implement"]})


if __name__ == "__main__":
    unittest.main()
