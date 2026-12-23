// Only the sharing error code crosses into UI copy. Never echo a server message, a prompt or an unknown code.
// See web work/cloud.ts, coordinator/planningRun.ts, projects/agents.ts and work/questions.ts.

import { pictureWords } from "./guidancePictures.ts";
import { FILES_HELD_LINE, FILES_REASON } from "./cloudFiles.ts";
import { THIS_HOST } from "./words.ts";

/**
 * A cloud run whose Publish waits for the team's review (`review_board_needed`): the lane's card, its Needs you row and
 * the palette say this. The review is asked for on the web; Vix Code sends no Publish while it waits.
 */
export const REVIEW_ON_WEB = {
  asked: "Your team reviews changes before they’re published",
  detail: "The review is asked for on the web. Open this request on vixentio.ai to ask for it.",
} as const;

export function cloudWords(error: unknown): string {
  const picture = pictureWords(error);
  if (picture) return picture;
  const code = error && typeof error === "object" && "reason" in error ? error.reason : error;
  switch (code) {
    case "secret": return "This looks like a secret. Remove it before sharing with the team.";
    case "not_saved": return "Vix Code couldn’t save this round, so it wasn’t sent.";
    case "cloud_not_enabled": return "Cloud runs are off for this project. Ask the team owner to turn them on.";
    case "cloud_unavailable":
    case "unknown_action": return `Cloud runs are unavailable. Start on ${THIS_HOST.name} instead.`;
    case "cloud_plan_required": return "Cloud runs need a paid plan. Ask the owner to upgrade or add a team seat.";
    case "cloud_run_grant_required": return "Ask the team owner to let you run this project in the cloud.";
    case "cloud_owner_only": return "Ask the team owner to change the cloud settings.";
    case "cloud_concurrency_limit": return "The team is at its cloud run limit. Wait for another run to finish.";
    case "cloud_repository_mismatch": return "The repository has changed. Ask the owner to check the project link.";
    case "cloud_repository_not_connected": return "Ask the owner to connect this repository to the team’s GitHub app.";
    case "cloud_repository_permission": return "Ask the owner to grant the GitHub app read and write access to the repository.";
    case "github_unavailable": return "GitHub is unavailable. Try again later.";
    case "cloud_launch_failed": return `The cloud host couldn’t start. Try again or start on ${THIS_HOST.name}.`;
    case "cloud_stop_not_allowed": return "Ask the person who started this run or the team owner to stop it.";
    case "not_cloud_run": return "This run isn’t in the cloud. Stop it on its host.";
    case "run_active": return "This request is already running. Wait for it to finish or stop it first.";
    case "run_ended":
    case "run_lease_lost": return "This run has ended. Check the request for its latest status.";

    case "credit_insufficient": return "Not enough Vix. Lower the cap or ask the owner to add Vix.";
    case "credit_monthly_limit": return "The team’s monthly Vix limit is reached. Ask the owner to raise it.";
    case "member_credit_limit": return "This exceeds your monthly Vix limit. Ask the owner to raise it.";
    case "member_run_cap": return "This exceeds your limit per run. Choose a lower cap.";
    case "credit_cap_out_of_range": return "The cap is outside the allowed range. Use the default cap.";
    case "credit_run_exhausted": return "The run has used its Vix cap. Check the work so far.";
    case "request_limit_exceeded":
    case "plan_budget_exceeded":
    case "budget_limit": return "This cap exceeds the remaining budget. Lower it or ask the owner for more.";
    case "budget_reached":
    case "cloud_budget_exhausted": return "The cloud budget is used up. Ask the owner to raise it.";
    case "team_agents_paused": return "The team’s agents are paused. Ask the owner to resume them.";

    case "model_not_allowed":
    case "credit_unknown_model": return "This model isn’t available for cloud runs. Choose another model.";
    case "cloud_agent_unavailable":
    case "agent_not_allowed": return "This agent isn’t available here. Choose another agent.";
    case "cloud_agent_cannot_always_ask": return "This agent can’t use Always Ask. Choose another agent.";
    case "cloud_agent_cannot_publish": return "This agent can’t publish alone. Choose another agent.";
    case "cloud_managed_unavailable":
    case "vix_unavailable":
    case "not_configured": return "Vix can’t pay for this model here. Ask the owner to check model settings.";
    case "cloud_agent_needs_own_key":
    case "cloud_model_key_required": return "Ask the team owner to add a key for this model provider.";
    case "model_key_unauthorized":
    case "model_key_forbidden":
    case "model_key_unreachable": return "Ask the team owner to check the provider key for this model.";
    case "secrets_unavailable": return "The cloud host can’t access its settings. Try again later.";

    case FILES_REASON: return FILES_HELD_LINE;
    case "cloud_planning_unavailable": return "Cloud planning is unavailable. Start with one agent instead.";
    case "planning_not_allowed": return "This request already has a plan. Review it before starting.";
    case "plan_changed":
    case "plan_approval_needed": return "The plan changed. Review it again before approving.";
    case "agent_not_found":
    case "agent_ended":
    case "invalid_agent": return "This agent is no longer available. Check the latest plan.";
    case "agent_plan_cycle": return "Some agents wait on each other in a circle. Check the plan before trying again.";
    case "agent_writer_limit": return "At most seven agents can write. Integrate takes the eighth place.";
    case "agent_limit": return `A plan can have at most eight agents. Remove an agent or run on ${THIS_HOST.name}.`;
    case "agent_name_taken": return "Each agent in the plan needs its own name.";
    case "execution_closed": return "This request is closed. Start a new request to run a plan.";
    case "agent_dependency_open": return "Wait for this agent’s dependencies to finish first.";
    case "agent_dependency_failed": return "An agent this one waits for stopped or failed. Start that one again first.";
    case "invalid_operation": return "Vix Code couldn’t confirm this action. Try approving again.";
    case "review_board_needed": return `${REVIEW_ON_WEB.asked}. ${REVIEW_ON_WEB.detail}`;
    case "run_question_not_found":
    case "run_question_closed":
    case "coordinator_question_stale": return "This question is closed. Check the request for new questions.";
    case "invalid_run_question": return "That answer doesn’t fit this question. Check it and try again.";
    case "storage_unavailable": return "Vix Code couldn’t upload the pictures right now. Try again in a moment.";
    case "invalid_member": return "That person can’t take this role. The next step needs a commenter or above, the outcome an editor or above.";
    case "not_driver":
    case "driver_present": return "Ask the current driver to decide.";
    case "steer_not_allowed": return "You don’t have permission to do that. Ask the driver.";
    case "too_many_open_instructions": return "Too many suggestions are open. Ask the driver to review them.";
    case "invalid_instruction": return "Check your guidance and shorten it before sending again.";
    case "instruction_closed":
    case "instruction_not_found":
    case "stale_instruction": return "This suggestion changed. Check the latest guidance.";
    case "control_unavailable": return "Live controls aren’t available. Check the run’s status.";

    // A follow-up run on a published pull request (model/cloudRounds.ts).
    case "follow_up_unavailable": return "Cloud runs can’t add to a pull request here right now.";
    case "follow_up_request_closed": return "This request is closed.";
    case "follow_up_plan": return "This request had several agents, so a single cloud run can’t add to its pull request.";
    case "follow_up_agent": return "Another of this request’s agents published this pull request.";
    case "follow_up_stack": return "The agents’ changes were published as several pull requests that were reviewed together, and a new commit in one would leave the others behind.";
    case "follow_up_coordinator": return "The request’s coordinator hasn’t finished yet. Try again when it has.";
    case "follow_up_unpublished": return "The request’s agents have a newer result that isn’t published yet.";
    case "follow_up_playbook": return "A playbook published this pull request.";
    case "follow_up_no_pull_request": return "The server has no pull request for this request.";
    case "follow_up_closed": return "The pull request isn’t open any more.";
    case "follow_up_other_branch": return "The pull request’s branch isn’t the one a cloud run published.";
    case "follow_up_fork": return "The pull request’s branch is in another repository.";
    case "follow_up_github_not_connected": return "Ask the owner to connect this repository to the team’s GitHub app.";
    case "follow_up_head_unknown": return "The server doesn’t know this pull request’s last commit, so a cloud run can’t add to it.";
    case "follow_up_moved": return "The branch has commits the server didn’t publish. Review them, then turn it on again.";
    case "follow_up_limit": return "This request had its cloud rounds for today. Try again tomorrow.";
    case "host_too_old": return "The cloud host can’t add to a pull request yet.";

    case "not_a_team":
    case "not_in_team":
    case "team_role_not_allowed": return "Choose a team where you’re an editor or owner.";
    case "work_not_allowed": return "Ask the team owner for access to this request.";
    case "project_not_found": return "This project is unavailable. Choose another team project.";
    case "work_not_found":
    case "run_not_found": return "This work is unavailable. Check your team access.";
    case "stale_revision":
    case "operation_conflict":
    case "instruction_id_unavailable":
    case "work_id_unavailable": return "The request changed. Check the latest version before trying again.";
    case "invalid_answer": return "Vix Code couldn’t read the response. Check the request before trying again.";
    case "invalidInput":
    case "invalid_cloud":
    case "invalid_work": return "Check the request and its run settings, then try again.";
    case "sessionEnded": return "Sign in again to use cloud runs.";
    case "updateRequired": return "Update Vix Code to use cloud runs.";
    case "feature_paused": return "Team work is paused for maintenance. Try again later.";
    case "rate_limited":
    case "rateLimited": return "Too many requests. Wait a moment and try again.";
    case "busy":
    case "server": return "The server couldn’t answer. Check the request before trying again.";
    case "offline": return "Check your connection and the request’s status before trying again.";
    default: return "Vix Code couldn’t confirm this action. Check the request before trying again.";
  }
}
