import assert from "node:assert/strict";
import { test } from "node:test";

import { cloudWords } from "../src/model/cloudWords.ts";

test("each refusal gives a relevant next step, for IPC failures and queue result codes", () => {
  const cases: [string, RegExp][] = [
    ["secret", /Remove it/],
    ["cloud_not_enabled", /off for this project/],
    ["cloud_unavailable unknown_action", /Start on This Mac instead/],
    ["cloud_plan_required", /upgrade or add a team seat/],
    ["cloud_run_grant_required", /let you run this project/],
    ["cloud_owner_only", /owner to change/],
    ["cloud_concurrency_limit", /Wait for another run/],
    ["cloud_repository_mismatch", /check the project link/],
    ["cloud_repository_not_connected", /connect this repository/],
    ["cloud_repository_permission", /read and write access/],
    ["github_unavailable", /GitHub/],
    ["cloud_launch_failed", /couldn’t start/],
    ["cloud_stop_not_allowed", /person who started this run or the team owner/],
    ["not_cloud_run", /Stop it on its host/],
    ["run_active", /already running/],
    ["run_ended run_lease_lost", /has ended/],
    ["credit_insufficient", /Not enough Vix/],
    ["credit_monthly_limit", /team’s monthly Vix limit/],
    ["member_credit_limit", /your monthly Vix limit/],
    ["member_run_cap", /lower cap/],
    ["credit_cap_out_of_range", /default cap/],
    ["credit_run_exhausted", /used its Vix cap/],
    ["request_limit_exceeded plan_budget_exceeded budget_limit", /remaining budget/],
    ["budget_reached cloud_budget_exhausted", /budget is used up/],
    ["team_agents_paused", /resume them/],
    ["model_not_allowed credit_unknown_model", /Choose another model/],
    ["cloud_agent_unavailable agent_not_allowed", /Choose another agent/],
    ["cloud_agent_cannot_always_ask", /Always Ask/],
    ["cloud_agent_cannot_publish", /publish alone/],
    ["cloud_managed_unavailable vix_unavailable not_configured", /check model settings/],
    ["cloud_agent_needs_own_key cloud_model_key_required", /add a key/],
    ["model_key_unauthorized model_key_forbidden model_key_unreachable", /check the provider key/],
    ["secrets_unavailable", /access its settings/],
    ["cloud_planning_unavailable", /one agent/],
    ["planning_not_allowed", /already has a plan/],
    ["plan_changed plan_approval_needed", /Review it again/],
    ["agent_not_found agent_ended invalid_agent", /latest plan/],
    ["agent_plan_cycle", /circle/],
    ["agent_writer_limit", /seven agents/],
    ["agent_limit", /at most eight agents/],
    ["agent_name_taken", /own name/],
    ["execution_closed", /closed/],
    ["agent_dependency_open", /dependencies/],
    ["agent_dependency_failed", /stopped or failed/],
    ["invalid_operation", /Try approving again/],
    ["review_board_needed", /reviews changes before they’re published\. The review is asked for on the web/],
    ["run_question_not_found run_question_closed coordinator_question_stale", /question is closed/],
    ["invalid_run_question", /answer doesn’t fit/],
    ["not_driver driver_present", /current driver/],
    ["steer_not_allowed", /Ask the driver/],
    ["too_many_open_instructions", /review them/],
    ["invalid_instruction", /shorten/],
    ["instruction_closed instruction_not_found stale_instruction", /latest guidance/],
    ["control_unavailable", /run’s status/],
    ["not_a_team not_in_team team_role_not_allowed", /editor or owner/],
    ["work_not_allowed", /access to this request/],
    ["project_not_found", /another team project/],
    ["work_not_found run_not_found", /team access/],
    ["stale_revision operation_conflict instruction_id_unavailable work_id_unavailable", /latest version/],
    ["invalid_answer", /read the response/],
    ["invalidInput invalid_cloud invalid_work", /run settings/],
    ["sessionEnded", /Sign in again/],
    ["updateRequired", /Update Vix Code/],
    ["feature_paused", /maintenance/],
    ["rate_limited rateLimited", /Wait a moment/],
    ["busy server", /server couldn’t answer/],
    ["offline", /connection/],
  ];
  for (const [codes, expected] of cases) {
    for (const reason of codes.split(" ")) {
      const line = cloudWords({ reason, message: "private detail" });
      assert.equal(line, cloudWords(reason));
      assert.match(line, expected, reason);
      assert.doesNotMatch(line, /[\n!—]|private detail/);
    }
  }
});

test("an unknown failure cannot expose server text or claim an action failed or succeeded", () => {
  for (const failure of [null, 0, "private detail", "constructor", { reason: "new_code", message: "private detail" }]) {
    assert.equal(cloudWords(failure), "Vix Code couldn’t confirm this action. Check the request before trying again.");
  }
});
