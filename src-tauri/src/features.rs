//! What this engine can't do, and why: hosting, Publish and Move to cloud. A Windows engine withholds all three until
//! they're tested there (the owner's decision of 2026-12-18): its `hello` doesn't list `hostV1`, `publishV1` or
//! `moveV1`, and it refuses their methods with `notOnWindows`. On any other platform a missing capability is an older
//! engine, where "Update the engine…" stays right. Decided here from `hello` and the platform Rust was built for (passed
//! in, so macOS tests the Windows words), and sent to the window with the engine's status. No new protocol field.
//!
//! Side chats, fork, pause and usage (protocol 1.10) travel the same way. None of them is withheld by platform: a
//! missing word is always an older engine. So do bots on this computer (`botsV1`, design § 20.3).

use serde::Serialize;
use serde_json::Value;

use crate::failure::Failure;

/// The engine's refusal of a withheld method on Windows.
pub const NOT_ON_WINDOWS: &str = "notOnWindows";

/// Whether something can run with this engine: yes, or no because of the platform or because the engine is older.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Availability {
    Available,
    /// The engine runs on a platform where it's withheld (Windows).
    Platform,
    /// The engine doesn't say it: an older engine.
    Engine,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Feature {
    Hosting,
    Publish,
    Move,
    SideChat,
    Fork,
    Pause,
    Usage,
    Bots,
    Connectors,
    Attachments,
    AttachmentSecrets,
    RawOutput,
    AiReview,
    Coordinate,
    PlanAcross,
    PlanHere,
    PlanFollowUps,
    Proof,
    BotMemory,
    BotChat,
    BotAgents,
    ClaudeProviders,
    ClaudeGateways,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Features {
    pub hosting: Availability,
    pub publish: Availability,
    #[serde(rename = "move")]
    pub moving: Availability,
    /// `sideChatV1`: a read-only question about a lane's work (`thread.side`).
    #[serde(rename = "sideChat")]
    pub side_chat: Availability,
    /// `forkV1`: a new lane from a turn's checkpoint (`thread.fork`).
    pub fork: Availability,
    /// `pauseV1`: `thread.pause` and `thread.continue`.
    pub pause: Availability,
    /// `usageV1`: `thread.usage`, and `usage` in `thread.list`.
    pub usage: Availability,
    /// `botsV1`: bots on this computer (`bots.*`).
    pub bots: Availability,
    /// `connectorReadsV1`: a bot reads an account connected through Vixentio (`host.connectorRead`).
    pub connectors: Availability,
    /// `attachmentsV1`: `thread.start` and `thread.steer` take a message's attachments.
    pub attachments: Availability,
    /// `attachmentSecretsV1`: the engine reads attached text files for passwords and keys (`attachments.check`); text
    /// files go only to an engine that does.
    #[serde(rename = "attachmentSecrets")]
    pub attachment_secrets: Availability,
    /// `publishFollowUpV1`: a published lane takes a follow-up (`thread.steer`), and publishing it again adds one commit
    /// to the same pull request. Withheld on Windows with the rest of Publish.
    #[serde(rename = "publishFollowUp")]
    pub publish_follow_up: Availability,
    #[serde(rename = "baseRef")]
    pub base_ref: Availability,
    /// `publishBaseRefV1`: the preflight lists where the pull request of a request started from another branch or a
    /// pull request may go (`pullRequestBases`), and `thread.publish` takes one of them as `base`. Withheld on Windows
    /// with the rest of Publish.
    #[serde(rename = "publishBaseRef")]
    pub publish_base_ref: Availability,
    /// `updateBranchV1`: `thread.updateBranch` merges a pull request's newest base into its lanes, and the next Publish is a
    /// commit with two parents. Withheld on Windows with the rest of Publish.
    #[serde(rename = "updateBranch")]
    pub update_branch: Availability,
    /// `syncBaseV1`: the same for a request that isn't published yet (`thread.baseNews`, `thread.syncBase` and
    /// `thread.undoSync`); Publish is then one commit on the newer base. Withheld on Windows with the rest of Publish.
    #[serde(rename = "syncBase")]
    pub sync_base: Availability,
    /// `laneConflictsV1`: two agents of a request that changed the same lines (`thread.laneConflicts`, `thread.joinLanes` and
    /// `thread.undoJoin`); one of them resolves it in its own copy. Withheld on Windows with the rest of Publish.
    #[serde(rename = "laneConflicts")]
    pub lane_conflicts: Availability,
    /// `macReviewV1`: the engine asks the team's review rule before it publishes a result made here, shares it for review and
    /// takes the owner's waiver (local_review.rs). Withheld on Windows with the rest of Publish.
    #[serde(rename = "macReview")]
    pub mac_review: Availability,
    /// `projectRunsV1`: the engine takes run actions in `.vixentio/project.json` (`runs`), covered by the project file's
    /// own trust; older engines refuse the field, so `.vixentio/runs.json` stays their place (workspaces.rs).
    #[serde(rename = "projectRuns")]
    pub project_runs: Availability,
    /// `startProgressV1`: `thread.startProgress` while a copy is made and set up, and `thread.cancelStart`.
    #[serde(rename = "startProgress")]
    pub start_progress: Availability,
    /// `restorePatchV1`: `thread.start` takes a freed lane's saved patch and the lane waits for its first message.
    #[serde(rename = "restorePatch")]
    pub restore_patch: Availability,
    /// `agentLimitsV1`: `agents.limits`, each agent's own usage-limit windows as it reported them.
    #[serde(rename = "agentLimits")]
    pub agent_limits: Availability,
    /// `agentModelsV1`: `agents.models`, the models one agent's own CLI offers a sign-in.
    #[serde(rename = "agentModels")]
    pub agent_models: Availability,
    /// `rawOutputV1`: `thread.rawOutput`, what a lane's agent printed (its stream-json and standard error), redacted.
    #[serde(rename = "rawOutput")]
    pub raw_output: Availability,
    /// `aiReviewV1`: `thread.review`, the lane's own agent reviews a change read-only and answers with findings.
    #[serde(rename = "aiReview")]
    pub ai_review: Availability,
    /// `coordinateV1`: `coordinator.start` and `coordinator.stop`, a Claude Code run that starts, follows and steers lanes.
    pub coordinate: Availability,
    /// A team request starts with what the team knows, a coordinator can work for one, and the engine takes the account
    /// and the memory pass switch (`team.configure`).
    #[serde(rename = "teamContext")]
    pub team_context: Availability,
    /// `laneBrowserV1`: a lane's Claude Code agent can use the lane's browser (the engine's `vixentio_web_*` tools,
    /// answered here through `browser.call`, browser.rs).
    pub browser: Availability,
    /// `proofV1`: pictures an agent took of its change, each bound to one version, with that version's checks
    /// (`thread.proof`, `thread.proofPicture`, `project.proof`).
    pub proof: Availability,
    /// `botMemoryV1`: a bot keeps a short memory of its own (`bots.memory*`), and a scheduled run is left out when nothing
    /// it reads changed.
    #[serde(rename = "botMemory")]
    pub bot_memory: Availability,
    /// `botChatV1`: a bot answers what the person writes to it, and does its own suggestions (`bots.say`, `bots.do`,
    /// `bots.again`, `bots.sayStop`, `bots.draft`).
    #[serde(rename = "botChat")]
    pub bot_chat: Availability,
    /// `botAgentsV1`: a bot runs on the agent and model the person chose (`agent` and `model` of `bots.save`).
    #[serde(rename = "botAgents")]
    pub bot_agents: Availability,
    /// `claudeProvidersV1`: a Claude Code sign-in may be a company's Amazon Bedrock or Google Vertex AI
    /// (`agents.addProfile`'s `provider`, `agents.checkProfile`). Only a Mac's engine says it: only its sandbox can keep the
    /// cloud credentials Claude Code reads away from the agent's own commands.
    #[serde(rename = "claudeProviders")]
    pub claude_providers: Availability,
    /// `claudeGatewaysV1`: or a gateway with a token (`agents.gatewayToken`, gateways.rs). A Mac's engine only, too: its
    /// sandbox is what keeps the token's one hand-over to Claude Code away from the agent's own commands.
    #[serde(rename = "claudeGateways")]
    pub claude_gateways: Availability,
    /// `revertFileV1`: a file or hunk reverted in Review leaves the lane's recorded change too, so Publish follows it at
    /// once, and it can be undone (base_diff/revert.rs).
    #[serde(rename = "revertFile")]
    pub revert_file: Availability,
    /// `contextUsageV1`: `thread.usage` says how full the agent's session is (`context`), while it works too.
    #[serde(rename = "contextUsage")]
    pub context_usage: Availability,
    /// `folderTryV1`: a request's changes in the person's own folder, and out again (folder_try.rs).
    #[serde(rename = "folderTry")]
    pub folder_try: Availability,
    /// `finishedAppV1`: a request several agents worked on, run as one app (environments.rs, `request_run_app`).
    #[serde(rename = "finishedApp")]
    pub finished_app: Availability,
    /// `finishedChecksV1`: that app's copy is checked too (`check`), and `request.checks` says how it goes.
    #[serde(rename = "finishedChecks")]
    pub finished_checks: Availability,
    /// `settlesV1`: a lane starts from what several others made, also where they changed the same lines, and settles it
    /// (`thread.start`'s `settle`).
    pub settles: Availability,
    /// `plansV2`: `thread.start` hears that a plan was asked for or already approved, a plan has an id, and its answers and
    /// a change to it go with Approve or a message.
    pub plans2: Availability,
    /// `stopTaskV1`: `thread.stop` answers with where the lane's task stands.
    #[serde(rename = "stopTask")]
    pub stop_task: Availability,
    /// `retryFailedV1`: `thread.resume` without words tries a run that failed again.
    #[serde(rename = "retryFailed")]
    pub retry_failed: Availability,
    /// `lineAuthorsV1`: `thread.lineAuthors`, who wrote each line of a lane's file, from what the engine recorded.
    #[serde(rename = "lineAuthors")]
    pub line_authors: Availability,
    /// `laneFoldersV1`: a lane's copy holds only the project's folders agents get (lane_folders.rs).
    #[serde(rename = "laneFolders")]
    pub lane_folders: Availability,
    /// `teardownV1`: the project file's `teardown` runs in a lane's copy before the copy is removed (teardown.rs).
    pub teardown: Availability,
    /// `laneMessagesV1`: one agent of a request may write to another once the person allows it (lane_messages.rs).
    #[serde(rename = "laneMessages")]
    pub lane_messages: Availability,
    /// `summariseV1`: a lane's agent summarises its own conversation when the person asks, between turns.
    pub summarise: Availability,
    /// `backgroundStopV1`: one command a lane's agent left running can be stopped while its turn goes on (background_stop.rs).
    #[serde(rename = "backgroundStop")]
    pub background_stop: Availability,
    /// `gitlabPublishV1`: Publish on a GitLab project opens a merge request through the person's glab (merge_request.rs).
    /// Withheld on Windows with the rest of Publish.
    #[serde(rename = "gitlabPublish")]
    pub gitlab_publish: Availability,
    /// `pushOnlyPublishV1`: Publish on a Bitbucket or Azure DevOps project pushes the branch, and the person opens the pull
    /// request on the site's own page (`publish::open_new_pull_request`). Withheld on Windows with the rest of Publish.
    #[serde(rename = "pushOnlyPublish")]
    pub push_only_publish: Availability,
    /// `ownTerminalV1`: a copy of a lane's Claude Code conversation opens in Claude Code's own terminal (terminal_launch.rs).
    #[serde(rename = "ownTerminal")]
    pub own_terminal: Availability,
    /// `planAcrossV1`: one plan over two to four projects, made by a read-only run on this computer (across_plan.rs).
    #[serde(rename = "planAcross")]
    pub plan_across: Availability,
    /// `planHereV1`: how one request is split, worked out by a read-only run on this computer (here_plan.rs).
    #[serde(rename = "planHere")]
    pub plan_here: Availability,
    /// `planFollowUpsV1`: the same for the next message of a conversation, read over what its agents have finished.
    #[serde(rename = "planFollowUps")]
    pub plan_follow_ups: Availability,
    /// `sessionSearchV1`: a personal lane's agent may search earlier sessions of its project (`history.search`, answered
    /// by session_search.rs).
    #[serde(rename = "sessionSearch")]
    pub session_search: Availability,
    /// `collab1`: a message to an agent has an id and says how it arrived, a failed agent takes words with its next try, a
    /// start may set its turns, a question about the work is answered from what is known of it (here_plan.rs), and work after
    /// a merge or a close gets a pull request of its own.
    pub collab1: Availability,
    /// `messageRoutesV1`: what the person writes while several agents work comes back with who has something to do because
    /// of it, and what (here_plan.rs).
    #[serde(rename = "messageRoutes")]
    pub message_routes: Availability,
}

fn has_capability(hello: &Value, name: &str) -> bool {
    hello["capabilities"]
        .as_array()
        .is_some_and(|words| words.iter().any(|word| word == name))
}

impl Features {
    /// From `hello`'s capabilities. `windows`: this build is Windows (`cfg!(windows)` at the caller).
    pub fn from_hello(hello: &Value, windows: bool) -> Self {
        let of = |present: bool| match (present, windows) {
            (true, _) => Availability::Available,
            (false, true) => Availability::Platform,
            (false, false) => Availability::Engine,
        };
        // Never withheld by platform: missing is an older engine.
        let engine = |word: &str| {
            if has_capability(hello, word) {
                Availability::Available
            } else {
                Availability::Engine
            }
        };
        let hosting = has_capability(hello, "hostV1");
        Features {
            hosting: of(hosting),
            publish: of(has_capability(hello, "publishV1")),
            // Moving a lane to the cloud is a hosting method: it needs both.
            moving: of(hosting && has_capability(hello, "moveV1")),
            side_chat: engine("sideChatV1"),
            fork: engine("forkV1"),
            pause: engine("pauseV1"),
            usage: engine("usageV1"),
            bots: engine("botsV1"),
            connectors: engine("connectorReadsV1"),
            attachments: engine("attachmentsV1"),
            attachment_secrets: engine("attachmentSecretsV1"),
            publish_follow_up: of(has_capability(hello, "publishFollowUpV1")),
            base_ref: engine("baseRefV1"),
            publish_base_ref: of(has_capability(hello, "publishBaseRefV1")),
            update_branch: of(has_capability(hello, "updateBranchV1")),
            sync_base: of(has_capability(hello, "syncBaseV1")),
            lane_conflicts: of(has_capability(hello, "laneConflictsV1")),
            mac_review: of(has_capability(hello, "macReviewV1")),
            project_runs: engine("projectRunsV1"),
            start_progress: engine("startProgressV1"),
            restore_patch: engine("restorePatchV1"),
            agent_limits: engine("agentLimitsV1"),
            agent_models: engine("agentModelsV1"),
            raw_output: engine("rawOutputV1"),
            ai_review: engine("aiReviewV1"),
            coordinate: engine("coordinateV1"),
            team_context: engine("teamContextV1"),
            browser: engine("laneBrowserV1"),
            proof: engine("proofV1"),
            bot_memory: engine("botMemoryV1"),
            bot_chat: engine("botChatV1"),
            bot_agents: engine("botAgentsV1"),
            claude_providers: engine("claudeProvidersV1"),
            claude_gateways: engine("claudeGatewaysV1"),
            revert_file: engine("revertFileV1"),
            context_usage: engine("contextUsageV1"),
            folder_try: engine("folderTryV1"),
            finished_app: engine("finishedAppV1"),
            finished_checks: engine("finishedChecksV1"),
            settles: engine("settlesV1"),
            plans2: engine("plansV2"),
            stop_task: engine("stopTaskV1"),
            retry_failed: engine("retryFailedV1"),
            line_authors: engine("lineAuthorsV1"),
            lane_folders: engine("laneFoldersV1"),
            teardown: engine("teardownV1"),
            lane_messages: engine("laneMessagesV1"),
            summarise: engine("summariseV1"),
            background_stop: engine("backgroundStopV1"),
            gitlab_publish: of(has_capability(hello, "gitlabPublishV1")),
            push_only_publish: of(has_capability(hello, "pushOnlyPublishV1")),
            own_terminal: engine("ownTerminalV1"),
            plan_across: engine("planAcrossV1"),
            plan_here: engine("planHereV1"),
            plan_follow_ups: engine("planFollowUpsV1"),
            session_search: engine("sessionSearchV1"),
            collab1: engine("collab1"),
            message_routes: engine("messageRoutesV1"),
        }
    }

    pub fn get(&self, feature: Feature) -> Availability {
        match feature {
            Feature::Hosting => self.hosting,
            Feature::Publish => self.publish,
            Feature::Move => self.moving,
            Feature::SideChat => self.side_chat,
            Feature::Fork => self.fork,
            Feature::Pause => self.pause,
            Feature::Usage => self.usage,
            Feature::Bots => self.bots,
            Feature::Connectors => self.connectors,
            Feature::Attachments => self.attachments,
            Feature::AttachmentSecrets => self.attachment_secrets,
            Feature::RawOutput => self.raw_output,
            Feature::AiReview => self.ai_review,
            Feature::Coordinate => self.coordinate,
            Feature::PlanAcross => self.plan_across,
            Feature::PlanHere => self.plan_here,
            Feature::PlanFollowUps => self.plan_follow_ups,
            Feature::Proof => self.proof,
            Feature::BotMemory => self.bot_memory,
            Feature::BotChat => self.bot_chat,
            Feature::BotAgents => self.bot_agents,
            Feature::ClaudeProviders => self.claude_providers,
            Feature::ClaudeGateways => self.claude_gateways,
        }
    }
}

/// The fixed refusal when `feature` isn't available for `why`; None when it is.
pub fn refusal(feature: Feature, why: Availability) -> Option<Failure> {
    let (reason, message) = match (why, feature) {
        (Availability::Available, _) => return None,
        (Availability::Platform, Feature::Hosting) => (NOT_ON_WINDOWS, "Hosting isn't available on Windows yet."),
        (Availability::Platform, Feature::Publish) => (NOT_ON_WINDOWS, "Publish isn't available on Windows yet."),
        (Availability::Platform, Feature::Move) => (NOT_ON_WINDOWS, "Moving an agent to the cloud isn't available on Windows yet."),
        (Availability::Engine, Feature::Hosting) => ("hostUnavailable", "This engine isn't available for hosting."),
        (Availability::Engine, Feature::Publish) => ("protocolMismatch", "Update the engine to publish a request."),
        (Availability::Engine, Feature::Move) => ("protocolMismatch", "Update the engine to move this agent to the cloud."),
        // Never withheld by platform (`from_hello`); an older engine either way.
        (_, Feature::SideChat) => ("protocolMismatch", "Update the engine to ask about an agent's work."),
        (_, Feature::Fork) => ("protocolMismatch", "Update the engine to fork a conversation."),
        (_, Feature::Pause) => ("protocolMismatch", "Update the engine to pause an agent."),
        (_, Feature::Usage) => ("protocolMismatch", "Update the engine to read an agent's usage."),
        (_, Feature::Bots) => ("protocolMismatch", "Update the engine to use bots on this computer."),
        (_, Feature::Connectors) => ("protocolMismatch", "Update the engine to read connected accounts."),
        (_, Feature::Attachments) => ("protocolMismatch", "Update the engine to send attachments to an agent."),
        (_, Feature::AttachmentSecrets) => (
            "protocolMismatch",
            "Update the engine to attach text files. Pictures and PDFs can go now.",
        ),
        (_, Feature::RawOutput) => ("protocolMismatch", "Update the engine to show the agent's own output."),
        (_, Feature::AiReview) => ("protocolMismatch", "Update the engine to review a change with your agent."),
        (_, Feature::Coordinate) => ("protocolMismatch", "Update the engine to coordinate agents."),
        (_, Feature::PlanAcross) => ("protocolMismatch", "Update the engine to make one plan for several projects."),
        (_, Feature::PlanHere | Feature::PlanFollowUps) => ("protocolMismatch", "Update the engine to plan a request on this computer."),
        (_, Feature::Proof) => ("protocolMismatch", "Update the engine to see proof of a change."),
        (_, Feature::BotMemory) => ("protocolMismatch", "Update the engine to give a bot a memory."),
        (_, Feature::BotChat) => ("protocolMismatch", "Update the engine to talk with a bot."),
        (_, Feature::BotAgents) => ("protocolMismatch", "Update the engine to choose a bot's agent or model."),
        (_, Feature::ClaudeProviders) => (
            "protocolMismatch",
            "This engine can't use Claude through Amazon Bedrock or Google Vertex AI.",
        ),
        (_, Feature::ClaudeGateways) => ("protocolMismatch", "This engine can't use Claude through a gateway."),
    };
    Some(Failure::new(reason, message))
}

/// The engine's own `notOnWindows` refusal (as the reason or inside its message) becomes the fixed sentence for
/// `feature`, never the engine's text; any other failure is unchanged.
pub fn normalize(failure: Failure, feature: Feature) -> Failure {
    if failure.reason == NOT_ON_WINDOWS || failure.message.contains(NOT_ON_WINDOWS) {
        refusal(feature, Availability::Platform).expect("a platform refusal")
    } else {
        failure
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ALL: [Feature; 3] = [Feature::Hosting, Feature::Publish, Feature::Move];

    #[test]
    fn a_capability_present_is_available_on_every_platform() {
        let hello = json!({"capabilities":["threadsV1","hostV1","publishV1","moveV1"]});
        for windows in [false, true] {
            let features = Features::from_hello(&hello, windows);
            for feature in ALL {
                assert_eq!(features.get(feature), Availability::Available, "{feature:?} {windows}");
                assert_eq!(refusal(feature, features.get(feature)), None);
            }
        }
    }

    #[test]
    fn missing_on_windows_is_the_platform_with_the_windows_words() {
        // What a Windows engine's hello says since 2026-12-18.
        let hello = json!({"capabilities":["threadsV1","diffV1","laneBaseV1","environmentsV1","restoreV1"]});
        let features = Features::from_hello(&hello, true);
        assert_eq!(
            serde_json::to_value(features).unwrap(),
            json!({"hosting":"platform","publish":"platform","move":"platform","sideChat":"engine","fork":"engine","pause":"engine","usage":"engine","bots":"engine","connectors":"engine","attachments":"engine","attachmentSecrets":"engine","publishFollowUp":"platform","baseRef":"engine","publishBaseRef":"platform","updateBranch":"platform","syncBase":"platform","macReview":"platform","projectRuns":"engine","startProgress":"engine","restorePatch":"engine","agentLimits":"engine","agentModels":"engine","rawOutput":"engine","aiReview":"engine","coordinate":"engine","teamContext":"engine","browser":"engine","proof":"engine","botMemory":"engine","botChat":"engine","botAgents":"engine","claudeProviders":"engine","claudeGateways":"engine","revertFile":"engine","contextUsage":"engine","folderTry":"engine","finishedApp":"engine","finishedChecks":"engine","settles":"engine","plans2":"engine","stopTask":"engine","retryFailed":"engine","lineAuthors":"engine","laneFolders":"engine","laneConflicts":"platform","teardown":"engine","laneMessages":"engine","summarise":"engine","backgroundStop":"engine","gitlabPublish":"platform","pushOnlyPublish":"platform","ownTerminal":"engine","planAcross":"engine","planHere":"engine","planFollowUps":"engine","sessionSearch":"engine","collab1":"engine","messageRoutes":"engine"})
        );
        let words: Vec<_> = ALL
            .iter()
            .map(|&feature| refusal(feature, features.get(feature)).unwrap())
            .map(|failure| (failure.reason, failure.message))
            .collect();
        assert_eq!(
            words,
            [
                ("notOnWindows".into(), "Hosting isn't available on Windows yet.".into()),
                ("notOnWindows".into(), "Publish isn't available on Windows yet.".into()),
                (
                    "notOnWindows".into(),
                    "Moving an agent to the cloud isn't available on Windows yet.".into()
                ),
            ]
        );
    }

    #[test]
    fn missing_elsewhere_is_an_older_engine_with_the_update_words() {
        let features = Features::from_hello(&json!({"capabilities":["threadsV1"]}), false);
        assert_eq!(
            serde_json::to_value(features).unwrap(),
            json!({"hosting":"engine","publish":"engine","move":"engine","sideChat":"engine","fork":"engine","pause":"engine","usage":"engine","bots":"engine","connectors":"engine","attachments":"engine","attachmentSecrets":"engine","publishFollowUp":"engine","baseRef":"engine","publishBaseRef":"engine","updateBranch":"engine","syncBase":"engine","macReview":"engine","projectRuns":"engine","startProgress":"engine","restorePatch":"engine","agentLimits":"engine","agentModels":"engine","rawOutput":"engine","aiReview":"engine","coordinate":"engine","teamContext":"engine","browser":"engine","proof":"engine","botMemory":"engine","botChat":"engine","botAgents":"engine","claudeProviders":"engine","claudeGateways":"engine","revertFile":"engine","contextUsage":"engine","folderTry":"engine","finishedApp":"engine","finishedChecks":"engine","settles":"engine","plans2":"engine","stopTask":"engine","retryFailed":"engine","lineAuthors":"engine","laneFolders":"engine","laneConflicts":"engine","teardown":"engine","laneMessages":"engine","summarise":"engine","backgroundStop":"engine","gitlabPublish":"engine","pushOnlyPublish":"engine","ownTerminal":"engine","planAcross":"engine","planHere":"engine","planFollowUps":"engine","sessionSearch":"engine","collab1":"engine","messageRoutes":"engine"})
        );
        assert_eq!(
            refusal(Feature::Publish, features.publish).unwrap(),
            Failure::new("protocolMismatch", "Update the engine to publish a request.")
        );
        assert_eq!(
            refusal(Feature::Move, features.moving).unwrap(),
            Failure::new("protocolMismatch", "Update the engine to move this agent to the cloud.")
        );
        assert_eq!(refusal(Feature::Hosting, features.hosting).unwrap().reason, "hostUnavailable");
        // A hello without capabilities at all is the same.
        assert_eq!(Features::from_hello(&json!({}), false), features);
    }

    #[test]
    fn connected_account_reads_are_the_engines_word_and_never_withheld_by_platform() {
        for windows in [false, true] {
            let with = Features::from_hello(&json!({"capabilities":["botsV1","connectorReadsV1"]}), windows);
            assert_eq!(with.get(Feature::Connectors), Availability::Available);
            assert_eq!(refusal(Feature::Connectors, with.connectors), None);
            let without = Features::from_hello(&json!({"capabilities":["botsV1"]}), windows);
            assert_eq!(without.get(Feature::Connectors), Availability::Engine);
            assert_eq!(
                refusal(Feature::Connectors, without.connectors).unwrap(),
                Failure::new("protocolMismatch", "Update the engine to read connected accounts.")
            );
        }
    }

    #[test]
    fn coordinating_is_the_engines_word_and_never_withheld_by_platform() {
        for windows in [false, true] {
            let with = Features::from_hello(&json!({"capabilities":["threadsV1","coordinateV1"]}), windows);
            assert_eq!(with.get(Feature::Coordinate), Availability::Available);
            assert_eq!(serde_json::to_value(with).unwrap()["coordinate"], "available");
            assert_eq!(refusal(Feature::Coordinate, with.coordinate), None);
            let without = Features::from_hello(&json!({"capabilities":["threadsV1","aiReviewV1"]}), windows);
            assert_eq!(without.get(Feature::Coordinate), Availability::Engine);
            assert_eq!(
                refusal(Feature::Coordinate, without.coordinate).unwrap(),
                Failure::new("protocolMismatch", "Update the engine to coordinate agents.")
            );
        }
    }

    #[test]
    fn agents_use_the_lane_browser_only_with_an_engine_that_offers_it() {
        for windows in [false, true] {
            let with = Features::from_hello(&json!({"capabilities":["threadsV1","laneBrowserV1"]}), windows);
            assert_eq!(serde_json::to_value(with).unwrap()["browser"], "available");
            let without = Features::from_hello(&json!({"capabilities":["threadsV1","coordinateV1"]}), windows);
            assert_eq!(serde_json::to_value(without).unwrap()["browser"], "engine");
        }
    }

    #[test]
    fn reading_attachments_for_secrets_is_the_engines_word() {
        for windows in [false, true] {
            let with = Features::from_hello(&json!({"capabilities":["attachmentsV1","attachmentSecretsV1"]}), windows);
            assert_eq!(refusal(Feature::AttachmentSecrets, with.get(Feature::AttachmentSecrets)), None);
            let without = Features::from_hello(&json!({"capabilities":["attachmentsV1"]}), windows);
            assert_eq!(without.get(Feature::AttachmentSecrets), Availability::Engine);
        }
    }

    #[test]
    fn attachments_are_the_engines_word_and_never_withheld_by_platform() {
        for windows in [false, true] {
            let with = Features::from_hello(&json!({"capabilities":["threadsV1","attachmentsV1"]}), windows);
            assert_eq!(refusal(Feature::Attachments, with.get(Feature::Attachments)), None);
            let without = Features::from_hello(&json!({"capabilities":["threadsV1"]}), windows);
            assert_eq!(
                refusal(Feature::Attachments, without.attachments).unwrap(),
                Failure::new("protocolMismatch", "Update the engine to send attachments to an agent.")
            );
        }
    }

    #[test]
    fn lane_controls_are_the_engines_words_and_never_withheld_by_platform() {
        let all = json!({"capabilities":["threadsV1","sideChatV1","forkV1","pauseV1","usageV1","botsV1"]});
        let lanes = [Feature::SideChat, Feature::Fork, Feature::Pause, Feature::Usage, Feature::Bots];
        for windows in [false, true] {
            let features = Features::from_hello(&all, windows);
            for feature in lanes {
                assert_eq!(features.get(feature), Availability::Available, "{feature:?} {windows}");
            }
            let value = serde_json::to_value(features).unwrap();
            assert_eq!(
                (&value["sideChat"], &value["fork"], &value["pause"], &value["usage"]),
                (&json!("available"), &json!("available"), &json!("available"), &json!("available"))
            );
            // Each word on its own.
            let fork_only = Features::from_hello(&json!({"capabilities":["forkV1"]}), windows);
            assert_eq!(
                (fork_only.side_chat, fork_only.fork, fork_only.pause, fork_only.usage),
                (
                    Availability::Engine,
                    Availability::Available,
                    Availability::Engine,
                    Availability::Engine
                )
            );
            for feature in lanes {
                let refused = refusal(feature, fork_only.get(feature));
                if feature == Feature::Fork {
                    assert_eq!(refused, None);
                } else {
                    assert_eq!(refused.unwrap().reason, "protocolMismatch");
                }
            }
        }
    }

    #[test]
    fn follow_ups_after_publish_come_from_the_engine_and_wait_on_windows() {
        for windows in [false, true] {
            let with = Features::from_hello(&json!({"capabilities":["publishV1","publishFollowUpV1"]}), windows);
            assert_eq!(with.publish_follow_up, Availability::Available);
            let without = Features::from_hello(&json!({"capabilities":["publishV1"]}), windows);
            let missing = if windows { Availability::Platform } else { Availability::Engine };
            assert_eq!(without.publish_follow_up, missing);
        }
        let words = serde_json::to_value(Features::from_hello(
            &json!({"capabilities":["publishFollowUpV1","gitlabPublishV1","pushOnlyPublishV1"]}),
            false,
        ))
        .unwrap();
        assert_eq!(words["publishFollowUp"], "available");
        assert_eq!(words["gitlabPublish"], "available");
        assert_eq!(words["pushOnlyPublish"], "available");
    }

    #[test]
    fn choosing_where_a_pull_request_goes_comes_from_the_engine_and_waits_on_windows() {
        for windows in [false, true] {
            let with = Features::from_hello(&json!({"capabilities":["publishV1","publishBaseRefV1"]}), windows);
            assert_eq!(with.publish_base_ref, Availability::Available);
            let without = Features::from_hello(&json!({"capabilities":["publishV1","baseRefV1"]}), windows);
            let missing = if windows { Availability::Platform } else { Availability::Engine };
            assert_eq!(without.publish_base_ref, missing);
            // Starting a lane from a base is the engine's word alone; publishing on it is Publish's.
            assert_eq!(without.base_ref, Availability::Available);
        }
        let words = serde_json::to_value(Features::from_hello(&json!({"capabilities":["publishBaseRefV1"]}), false)).unwrap();
        assert_eq!(words["publishBaseRef"], "available");
    }

    #[test]
    fn workspace_words_are_the_engines_and_never_withheld_by_platform() {
        let all = json!({"capabilities":["projectRunsV1","startProgressV1","restorePatchV1"]});
        for windows in [false, true] {
            let with = Features::from_hello(&all, windows);
            assert_eq!(
                (with.project_runs, with.start_progress, with.restore_patch),
                (Availability::Available, Availability::Available, Availability::Available)
            );
            let without = Features::from_hello(&json!({"capabilities":["threadsV1"]}), windows);
            assert_eq!(
                (without.project_runs, without.start_progress, without.restore_patch),
                (Availability::Engine, Availability::Engine, Availability::Engine)
            );
        }
        let words = serde_json::to_value(Features::from_hello(&json!({"capabilities":["startProgressV1"]}), false)).unwrap();
        assert_eq!(
            (&words["projectRuns"], &words["startProgress"], &words["restorePatch"]),
            (&json!("engine"), &json!("available"), &json!("engine"))
        );
    }

    #[test]
    fn moving_needs_hosting_too() {
        for windows in [false, true] {
            let features = Features::from_hello(&json!({"capabilities":["moveV1","publishV1"]}), windows);
            let missing = if windows { Availability::Platform } else { Availability::Engine };
            assert_eq!(
                (features.hosting, features.publish, features.moving),
                (missing, Availability::Available, missing)
            );
        }
        let features = Features::from_hello(&json!({"capabilities":["hostV1"]}), false);
        assert_eq!((features.hosting, features.moving), (Availability::Available, Availability::Engine));
    }

    #[test]
    fn the_engines_own_refusal_becomes_the_fixed_sentence_and_nothing_else_changes() {
        let raw = "Hosting, Publish and Move to cloud aren't available on Windows yet.";
        for (failure, feature, message) in [
            (
                Failure::new("notOnWindows", raw),
                Feature::Publish,
                "Publish isn't available on Windows yet.",
            ),
            (
                Failure::new("failed", "notOnWindows: x"),
                Feature::Move,
                "Moving an agent to the cloud isn't available on Windows yet.",
            ),
            (
                Failure::new("notOnWindows", raw),
                Feature::Hosting,
                "Hosting isn't available on Windows yet.",
            ),
        ] {
            assert_eq!(normalize(failure, feature), Failure::new("notOnWindows", message));
        }
        let other = Failure::new("threadNotFound", "That thread isn't available.");
        assert_eq!(normalize(other.clone(), Feature::Publish), other);
    }
}
