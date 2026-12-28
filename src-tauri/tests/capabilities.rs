//! The webview's Tauri permissions are exactly what the UI uses (`docs/security-notes.md`). Anything broader (menus,
//! the tray, emit, paths, images) would let page script rebuild or spoof the app's own controls.

use std::collections::BTreeSet;

#[test]
fn the_main_window_gets_only_event_listening_and_window_dragging() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities/main.json")).unwrap();
    let capability: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    let permissions: BTreeSet<&str> = capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|permission| {
            permission
                .as_str()
                .expect("permissions are plain identifiers, never scoped objects")
        })
        .collect();
    let expected: BTreeSet<&str> = [
        "core:event:allow-listen",
        "core:event:allow-unlisten",
        "core:window:allow-start-dragging",
        "core:window:allow-internal-toggle-maximize",
    ]
    .into();
    assert_eq!(permissions, expected);
    // No other capability file widens it.
    let files: Vec<_> = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(files, ["main.json"]);
}

/// Remembered confirmations (`Projects::remember`) are written only by `confirm.rs`, right after the native dialog's
/// allow button, and no webview command reads, sets or clears them (`docs/security-notes.md` › Native confirmations).
#[test]
fn only_the_native_confirmations_remember_an_answer_and_no_command_reaches_them() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mut files = vec![std::path::PathBuf::from(source)];
    let mut writers = BTreeSet::new();
    while let Some(path) = files.pop() {
        if path.is_dir() {
            files.extend(std::fs::read_dir(&path).unwrap().map(|entry| entry.unwrap().path()));
            continue;
        }
        let text = std::fs::read_to_string(&path).unwrap();
        // Outside each file's tests.
        let code = text.split("#[cfg(test)]").next().unwrap();
        if code.contains(".remember(") {
            writers.insert(path.file_name().unwrap().to_string_lossy().into_owned());
        }
    }
    assert_eq!(writers, BTreeSet::from(["confirm.rs".to_string()]));
    let lib = std::fs::read_to_string(format!("{source}/lib.rs")).unwrap();
    let handler = lib.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
    for command in handler.split(',').map(str::trim).filter(|c| !c.is_empty()) {
        let name = command.to_lowercase();
        assert!(
            !["remember", "confirmed", "confirmation"].iter().any(|word| name.contains(word)),
            "{command}"
        );
    }
}

/// Run without asking (the owner's request of 2026-12-19) is read only where a local lane's Bypass question is decided
/// (`Confirmations::bypass` in confirm.rs) and turned on only there, after the native yes. Hosting, team requests,
/// bots and cloud runs never read it, so it can't loosen them.
#[test]
fn only_the_bypass_question_reads_run_without_asking_and_only_confirm_turns_it_on() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mut files = vec![std::path::PathBuf::from(source)];
    let (mut readers, mut writers) = (BTreeSet::new(), BTreeSet::new());
    while let Some(path) = files.pop() {
        if path.is_dir() {
            files.extend(std::fs::read_dir(&path).unwrap().map(|entry| entry.unwrap().path()));
            continue;
        }
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        let text = std::fs::read_to_string(&path).unwrap();
        let code = text.split("#[cfg(test)]").next().unwrap();
        if name != "projects.rs" && code.contains(".runs_without_asking(") {
            readers.insert(name.clone());
        }
        if name != "projects.rs" && code.contains(".set_run_without_asking(") {
            writers.insert(name);
        }
    }
    assert_eq!(readers, BTreeSet::from(["confirm.rs".to_string()]));
    // commands.rs only hands the person's choice to `Confirmations`, which asks before it turns the switch on.
    assert_eq!(writers, BTreeSet::from(["commands.rs".to_string(), "confirm.rs".to_string()]));
    let commands = std::fs::read_to_string(format!("{source}/commands.rs")).unwrap();
    assert!(
        !commands.contains("projects.set_run_without_asking("),
        "commands go through Confirmations"
    );
    let confirm = std::fs::read_to_string(format!("{source}/confirm.rs")).unwrap();
    let code = confirm.split("#[cfg(test)]").next().unwrap();
    assert_eq!(
        code.matches(".runs_without_asking(").count(),
        1,
        "only Confirmations::bypass reads it"
    );
    for file in ["host.rs", "bots.rs", "team.rs"] {
        let text = std::fs::read_to_string(format!("{source}/{file}")).unwrap();
        assert!(!text.contains("run_without_asking"), "{file}");
    }
}

/// Project groups are only how this computer's folders are arranged: their commands reach the grouping methods alone,
/// take ids and a name (never a path), and so can neither add nor remove a folder nor widen what an agent may reach.
#[test]
fn project_group_commands_only_arrange_folders_and_take_no_path() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let commands = std::fs::read_to_string(format!("{source}/commands.rs")).unwrap();
    let section = commands
        .split("// MARK: Project groups")
        .nth(1)
        .unwrap()
        .split("// MARK:")
        .next()
        .unwrap();
    assert_eq!(section.matches("#[tauri::command]").count(), 5);
    for word in ["PathBuf", "Path", ".add(", ".remove(", "root", "dialog", "engine", "backend"] {
        assert!(!section.contains(word), "{word}");
    }
    for method in [".groups()", ".create_group(", ".rename_group(", ".move_to_group(", ".ungroup("] {
        assert_eq!(section.matches(method).count(), 1, "{method}");
    }
}

/// The agents' updates (`docs/security-notes.md` › Agent updates) run installers. The page may name an agent of the
/// core's own table and turn the switch; it can't name a program, a package, a version or an address.
#[test]
fn the_page_gives_agent_updates_an_agents_name_and_a_switch_and_nothing_else() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/agent_updates.rs")).unwrap();
    let signatures: Vec<String> = text
        .split("#[tauri::command]")
        .skip(1)
        .map(|command| command.split(" {").next().unwrap().split_whitespace().collect::<Vec<_>>().join(" "))
        .collect();
    let state = "updates: State<'_, Arc<AgentUpdates>>";
    assert_eq!(
        signatures,
        [
            format!("pub fn agent_updates_status({state}) -> Status"),
            format!("pub async fn agent_updates_check({state}, pressed: bool) -> Result<Status, Failure>"),
            format!("pub async fn agent_updates_update({state}, agent: String) -> Result<Status, Failure>"),
            format!("pub fn agent_updates_set({state}, automatic: bool) -> Result<Status, Failure>"),
        ]
    );
}

/// The updater (`docs/security-notes.md` › Updates) is a privileged path. The webview reaches it through exactly three
/// commands of Vix Code's own, none of which takes anything from the page (so it can never name a feed, a key, a
/// version or a file), and never through the plugin's own commands: no `updater:` permission is granted.
#[test]
fn the_webview_reaches_the_updater_only_through_three_commands_that_take_nothing() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let lib = std::fs::read_to_string(format!("{source}/lib.rs")).unwrap();
    let handler = lib.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
    let updater: BTreeSet<&str> = handler
        .split(',')
        .map(str::trim)
        // The coding agents' own updates are another path, pinned below.
        .filter(|command| command.contains("update") && !command.starts_with("agent_updates::"))
        .collect();
    assert_eq!(
        updater,
        BTreeSet::from(["updater::updater_check", "updater::updater_restart", "updater::updater_status"])
    );
    let text = std::fs::read_to_string(format!("{source}/updater.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 3);
    for command in commands {
        let signature = command.split('{').next().unwrap();
        let parameters = signature.split_once('(').unwrap().1.rsplit_once(')').unwrap().0;
        // Commas inside `State<'_, …>` aren't parameter boundaries.
        let mut depth = 0i32;
        let split = parameters.split(|c: char| {
            depth += match c {
                '<' => 1,
                '>' => -1,
                _ => 0,
            };
            c == ',' && depth == 0
        });
        for parameter in split.map(str::trim).filter(|p| !p.is_empty()) {
            let kind = parameter.split_once(':').unwrap().1.trim();
            assert!(
                kind == "AppHandle" || kind.starts_with("State<"),
                "an updater command takes something from the page: {parameter}"
            );
        }
    }
    let capability = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities/main.json")).unwrap();
    assert!(!capability.contains("updater"));
}

/// The debug test hook (`docs/security-notes.md` › The debug test hook) is compiled only into debug builds: lib.rs
/// declares and starts it only under `debug_assertions`, it has no command for the page, and the one command list
/// (debug and release alike) is exactly this.
#[test]
fn release_builds_contain_no_test_hook_and_the_command_list_is_pinned() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let lib = std::fs::read_to_string(format!("{source}/lib.rs")).unwrap();
    let lines: Vec<&str> = lib.lines().map(str::trim).collect();
    let uses: Vec<usize> = (0..lines.len()).filter(|&i| lines[i].contains("test_hook")).collect();
    assert_eq!(uses.len(), 2, "lib.rs declares the module and starts it, nothing else");
    for i in uses {
        assert_eq!(lines[i - 1], "#[cfg(all(debug_assertions, target_os = \"macos\"))]", "{}", lines[i]);
    }
    let hook = std::fs::read_to_string(format!("{source}/test_hook.rs")).unwrap();
    assert!(!hook.contains("#[tauri::command]"));
    assert!(!hook.contains("generate_handler"));
    // Nothing else reads the hook's variable.
    for entry in std::fs::read_dir(source).unwrap() {
        let path = entry.unwrap().path();
        if path.is_file() && path.file_name().unwrap() != "test_hook.rs" {
            assert!(
                !std::fs::read_to_string(&path).unwrap().contains("VIXCODE_TEST_HOOK"),
                "{}",
                path.display()
            );
        }
    }

    let handler = lib.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
    let commands: Vec<&str> = handler.split(',').map(str::trim).filter(|c| !c.is_empty()).collect();
    let pinned = [
        "commands::account_state",
        "commands::account_sign_in_with_password",
        "commands::account_create",
        "publish::account_open_password_reset",
        "publish::open_plans",
        "commands::account_sign_out",
        "google::account_sign_in_options",
        "google::account_sign_in_with_google",
        "google::account_cancel_sign_in",
        "commands::backend_call",
        "commands::work_presence",
        "team_live::team_live",
        "assigned::assigned_read",
        "assigned::assigned_seen",
        "rollout::memory_feature_read",
        "commands::plan_request",
        "commands::projects_list",
        "new_project::new_project_place",
        "new_project::new_project_choose_place",
        "new_project::new_project_create",
        "new_project::new_project_open",
        "new_project::new_project_set_up",
        "new_project::new_project_clone",
        "new_project::new_project_clone_stop",
        "new_project::github_owners",
        "new_project::github_repositories",
        "new_project::project_github_branch",
        "new_project::project_put_on_github",
        "commands::projects_scratch",
        "commands::projects_remove",
        "commands::projects_removed",
        "erase_project::projects_erase",
        "commands::project_groups_list",
        "commands::project_group_create",
        "commands::project_group_rename",
        "commands::project_group_move",
        "commands::project_group_ungroup",
        "commands::host_state",
        "commands::host_set_sharing",
        "commands::host_set_policy",
        "commands::host_set_access",
        "commands::team_changes_share",
        "team_folders::team_project_repository",
        "team_folders::team_project_moved",
        "work_waiting::work_waiting",
        "commands::host_decide_request",
        "commands::host_task_action",
        "commands::host_takeover_bridge",
        "commands::host_move",
        "commands::host_publish_preflight",
        "commands::host_final_message",
        "commands::host_share_review",
        "commands::host_continue_with_guidance",
        "commands::host_github_recovery",
        "commands::engine_status",
        "commands::engine_restart",
        "commands::run_without_asking_state",
        "commands::run_without_asking_set",
        "commands::run_without_asking_override",
        "commands::memory_pass_set",
        "commands::thread_confirm_mode",
        "commands::thread_start",
        "agents::agents_list",
        "agents::agents_limits",
        "agents::agents_models",
        "agent_updates::agent_updates_status",
        "agent_updates::agent_updates_check",
        "agent_updates::agent_updates_update",
        "agent_updates::agent_updates_set",
        "agents::thread_configure",
        "agents::agents_profiles",
        "agents::agents_add_profile",
        "claude_providers::agents_check_profile",
        "gateways::agents_add_gateway",
        "gateways::agents_gateway_token",
        "agents::agents_remove_profile",
        "agents::agents_order_profiles",
        "agents::agents_add",
        "agents::agents_remove",
        "environments::environment_inspect",
        "environments::environment_trust",
        "environments::environment_start",
        "environments::environment_stop",
        "environments::request_run_app",
        "environments::environment_archive",
        "environments::environment_open",
        "workspaces::environment_run",
        "workspaces::environment_setup",
        "workspaces::thread_cancel_start",
        "workspaces::workspace_dependencies",
        "workspaces::workspace_settings",
        "workspaces::workspace_settings_set",
        "workspaces::project_dependencies_set",
        "lane_folders::project_folders",
        "lane_folders::project_folders_set",
        "workspaces::workspace_free",
        "workspaces::workspace_patch",
        "workspaces::workspace_patch_reveal",
        "workspaces::workspace_teardowns",
        "disk::workspace_disk",
        "disk::workspace_clean",
        "commands::thread_answer",
        "commands::thread_approve_plan",
        "commands::thread_steer",
        "commands::thread_stop",
        "commands::thread_diff",
        "open_copy::open_copy",
        "start_point::project_branches",
        "start_point::project_pull",
        "issues::project_issues",
        "issues::project_issue_assign",
        "issue_reply::issue_now",
        "issue_reply::issue_comment",
        "issue_reply::issue_close",
        "linear_reply::linear_reply_state",
        "linear_reply::linear_reply_connect",
        "linear_reply::linear_reply_disconnect",
        "linear_reply::linear_reply_issue",
        "linear_reply::linear_reply_comment",
        "linear_reply::linear_reply_check",
        "linear_reply::linear_reply_open",
        "base_diff::thread_base_branch",
        "base_diff::thread_base_diff",
        "base_diff::thread_file_sides",
        "lane_files::lane_files",
        "slash_commands::slash_commands_list",
        "slash_commands::slash_command_read",
        "files::file_panel",
        "git_panel::git_panel",
        "base_diff::revert::thread_revert",
        // Put back a revert the engine kept, and take over one from before `revertFileV1`: the lane's id and a file's path.
        "base_diff::revert::thread_undo_revert",
        "base_diff::revert::thread_carry_revert",
        "commands::thread_file_diff",
        "attachments::attachment_add",
        "attachments::attachment_pick",
        "attachments::attachment_remove",
        "attachments::attachment_preview",
        "guidance_pictures::guidance_picture_upload",
        "commands::attachment_check",
        "checkpoints::thread_turns",
        "checkpoints::thread_turn_diff",
        "checkpoints::thread_turn_file_diff",
        "checkpoints::thread_rewind",
        "checkpoints::thread_line_authors",
        "lanes::thread_side",
        "lanes::thread_side_stop",
        "lanes::thread_fork",
        "lanes::thread_pause",
        "lanes::thread_continue",
        "lanes::thread_usage",
        "lanes::thread_raw_output",
        "lanes::thread_proof",
        "lanes::thread_proof_picture",
        "lanes::project_proof",
        "lanes::thread_review",
        "lanes::thread_review_stop",
        "coordinator::coordinator_start",
        "coordinator::coordinator_stop",
        "across_plan::across_plan_start",
        "across_plan::across_plan_stop",
        "across_plan::across_plan_check",
        "here_plan::here_plan_make",
        "here_plan::here_plan_stop",
        "bots::bots_list",
        "bots::bots_save",
        "bots::bots_remove",
        "bots::bots_run",
        "bots::bots_stop",
        "bots::bots_messages",
        "bots::bots_note",
        "bots::bots_rate",
        "bots::bots_read",
        "bots::bots_sources",
        "bots::bots_connectors",
        "bots::bots_memory",
        "bots::bots_memory_add",
        "bots::bots_memory_remove",
        "bots::bots_memory_clear",
        "bot_chat::bots_say",
        "bot_chat::bots_do",
        "bot_chat::bots_again",
        "bot_chat::bots_say_stop",
        "bot_chat::bots_draft",
        "bot_chat::bots_open_draft",
        "connectors::connectors_list",
        "connectors::connectors_linear_issues",
        "connectors::connectors_connect",
        "connectors::connectors_open_stripe_keys",
        "connectors::connectors_disconnect",
        "publish::thread_publish_preflight",
        "publish::thread_request_diff",
        "publish::thread_publish",
        "publish::thread_merge_base",
        "folder_try::folder_try",
        "folder_try::folder_put_back",
        "folder_try::folder_tries",
        "sync_base::thread_base_news",
        "sync_base::thread_sync_base",
        "sync_base::thread_undo_sync",
        "lane_conflicts::thread_lane_conflicts",
        "lane_conflicts::thread_join_lanes",
        "lane_conflicts::thread_undo_join",
        "lane_messages::thread_messaging",
        "summarise::thread_summarise",
        "background_stop::thread_stop_background",
        "local_review::thread_publish_review",
        "local_review::thread_share_review",
        "local_review::thread_publish_without_review",
        "publish::thread_github_recovery",
        "publish::open_pull_request",
        "publish::open_new_pull_request",
        "pull_status::github_ready",
        "pull_status::pull_request_status",
        "project_pulls::project_pulls",
        "pull_request::pull_request_page",
        "pull_request::pull_request_comment",
        "pull_request::pull_request_reply",
        "pull_request::pull_request_request_reviewers",
        "pull_request::pull_request_change",
        "pull_request::pull_request_merge",
        "pull_request::pull_request_disable_auto_merge",
        "pull_request::pull_request_check_log",
        "pull_request::pull_request_writers",
        "avatars::pull_request_picture",
        "merge_queue::pull_request_queue",
        "merge_queue::pull_request_queue_add",
        "merge_queue::pull_request_queue_remove",
        "merge_request::merge_request_page",
        "merge_request::merge_request_merge",
        "merge_request::merge_request_comment",
        "merge_request::merge_request_reply",
        "merge_request::merge_request_request_reviewers",
        "merge_request::merge_request_open",
        "pull_deployments::pull_request_deployments",
        "pull_deployments::pull_request_open_deployment",
        "pull_links::pull_request_link",
        "pull_stack::pull_request_stack",
        "pull_stack::pull_request_retarget",
        "publish::open_work_on_web",
        "slack::slack_open_connections",
        "slack::slack_open_thread",
        "goals::goals_load",
        "goals::goals_save",
        "night::night_load",
        "night::night_save",
        "night::night_watch",
        "scheduled::scheduled_load",
        "scheduled::scheduled_save",
        "personal_env::project_variables",
        "personal_env::project_variable_set",
        "personal_env::project_variable_reference",
        "personal_env::project_variables_agents",
        "personal_env::project_variables_pick",
        "personal_env::project_variables_import",
        "shell_env::project_shell_variables",
        "shell_env::project_shell_read",
        "shell_env::project_shell_take",
        "shell_env::project_shell_off",
        "links::link_take",
        "worktrees::project_worktrees",
        "worktrees::project_ready",
        "session_search::session_search_state",
        "session_search::session_search_set",
        "session_search::session_search",
        "session_search::session_read",
        "session_search::session_continue",
        "session_share::session_shares",
        "session_share::session_share",
        "session_share::session_share_remove",
        "session_share::session_save",
        "restore::requests_restore",
        "restore::requests_save",
        "restore::requests_history",
        "restore::requests_search",
        "restore::thread_resume",
        "restore::thread_archive",
        "login_item::login_item_state",
        "login_item::login_item_set",
        "login_item::login_item_open_settings",
        "power::power_state",
        "power::power_set",
        "power::power_open_login_items",
        "menu::menu_state",
        "menu::menu_accelerators",
        "comfort::comfort_load",
        "comfort::comfort_save",
        "comfort::comfort_play_sound",
        "comfort::code_fonts",
        "tray::attention_report",
        "tray::attention_capabilities",
        "terminal::terminal_open",
        "terminal::terminal_write",
        "terminal::terminal_resize",
        "terminal::terminal_ack",
        "terminal::terminal_close",
        "terminal::terminal_new",
        "terminal::terminal_tabs",
        "terminal::terminal_rename",
        "local_servers::local_servers",
        "profile::account_profile",
        "profile::account_set_name",
        "profile::account_set_picture",
        "profile::account_clear_picture",
        "profile::account_set_password",
        "publish::account_open_web",
        "running::running_list",
        "running::running_stop",
        "running::running_open",
        "terminal::terminal_running",
        "terminal_page::terminal_pages",
        "terminal_page::terminal_page_open",
        "terminal_page::terminal_sign_in",
        "terminal_page::terminal_open_link",
        "machine::machines_list",
        "machine::machine_add",
        "machine::machine_edit",
        "machine::machine_remove",
        "machine::machine_open",
        "remote::remote_connected",
        "remote::remote_check",
        "remote::remote_set_up",
        "remote::remote_remove_engine",
        "remote::remote_connect",
        "remote::remote_disconnect",
        "remote::remote_start",
        "remote::remote_ask",
        "remote::remote_known",
        "remote::remote_keep",
        "machine_ports::machine_ports",
        "machine_ports::machine_port_open",
        "machine_ports::machine_port_close",
        "updater::updater_status",
        "updater::updater_check",
        "updater::updater_restart",
        "diagnostics::open_feedback",
        "diagnostics::diagnostics_preview",
        "diagnostics::diagnostics_export",
        "diagnostics::diagnostics_finish",
        "run_log::request_note",
        "export_all::export_begin",
        "export_all::export_write",
        "diagnostics::github_recover",
        "preview_window::preview_support",
        "preview_window::preview_open_window",
        "preview_window::preview_reload",
        "preview_window::preview_pick",
        "preview_window::preview_close",
        "file_preview::file_preview_open",
        "team_page::team_page_file",
        "team_page::team_page_open",
        "extra_windows::window_support",
        "extra_windows::window_prepare",
        "extra_windows::window_show",
        "extra_windows::window_close",
        "extra_windows::window_focus",
        "extra_windows::window_drag",
        "cloud_change::cloud_change_take",
        "cloud_change::cloud_change_discard",
        "cloud_preview::cloud_preview_open",
        "cloud_terminal::cloud_terminal_read",
        "cloud_terminal::cloud_terminal_open",
        "cloud_terminal::cloud_terminal_write",
        "cloud_terminal::cloud_terminal_resize",
        "cloud_terminal::cloud_terminal_ack",
        "cloud_terminal::cloud_terminal_take",
        "cloud_terminal::cloud_terminal_close",
        "browser::browser_support",
        "browser::browser_state",
        "browser::browser_open",
        "browser::browser_navigate",
        "browser::browser_back",
        "browser::browser_forward",
        "browser::browser_reload",
        "browser::browser_show",
        "browser::browser_width",
        "browser::browser_close",
        "browser::browser_pick",
        "browser::browser_console",
        "browser::browser_check_page",
        "browser::browser_set_profile",
        "browser::browser_forget_profile",
        "browser::browser_stop_agent",
        "browser::browser_allow_agent",
        "browser_tabs::browser_page_open",
        "browser_tabs::browser_page_place",
        "browser_tabs::browser_page_picture",
        "browser_tabs::browser_page_pop_out",
        "browser_tabs::browser_page_close",
        "voice::voice_support",
        "voice::voice_languages",
        "voice::voice_start",
        "voice::voice_stop",
        "voice::voice_here",
        "voice::voice_open_settings",
    ];
    assert_eq!(commands, pinned);
    // The handler list itself is never behind a cfg.
    let before = lib.split("generate_handler![").next().unwrap();
    assert!(!before.trim_end().ends_with(")]"));
}

/// The system browser opens only from Rust: a checked pull request or merge request link, Rust's own request address on vixentio.ai,
/// a team's Connections page there, a Slack thread or a Linear issue Rust builds from a request's checked source, a checked connector link, a preview, a lane's own port on this computer, Google sign-in, a mail draft built from a bot's checked fields, the website's sign-in page for a password reset and its account page, and a web
/// address a terminal printed and the person clicked. The
/// command that opens work on the web takes nothing but the work's id, and the reset command takes nothing. Rust
/// supplies the address, its host and its path.
#[test]
fn the_browser_opens_only_from_known_places_and_the_web_page_command_takes_only_an_id() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mut callers = BTreeSet::new();
    for entry in std::fs::read_dir(source).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            continue;
        }
        let text = std::fs::read_to_string(&path).unwrap();
        let code = text.split("#[cfg(test)]").next().unwrap();
        if code.contains("system_open") {
            callers.insert(path.file_name().unwrap().to_string_lossy().into_owned());
        }
    }
    assert_eq!(
        callers,
        BTreeSet::from([
            "bot_chat.rs".to_string(),
            "connectors.rs".to_string(),
            "diagnostics.rs".to_string(),
            "environments.rs".to_string(),
            "google.rs".to_string(),
            "linear_reply.rs".to_string(),
            "merge_request.rs".to_string(),
            "publish.rs".to_string(),
            "running.rs".to_string(),
            "slack.rs".to_string(),
            "terminal_page.rs".to_string()
        ])
    );
    // A merge request: only GitLab's own form of its address, on a project's host, built again from its checked parts.
    let merges = std::fs::read_to_string(format!("{source}/merge_request.rs")).unwrap();
    assert_eq!(merges.matches("system_open(").count(), 1);
    assert!(merges.contains("system_open(&target(&url)?.url())"));
    // A running port opens only on this computer, from a lane's id and a number Rust finds listening there again.
    let running = std::fs::read_to_string(format!("{source}/running.rs")).unwrap();
    let code = running.split("#[cfg(test)]").next().unwrap();
    assert_eq!(code.matches("system_open").count(), 1);
    assert!(code.contains("system_open(&format!(\"http://localhost:{port}/\"))"));
    let open = code
        .split("async fn running_open(")
        .nth(1)
        .unwrap()
        .split("system_open")
        .next()
        .unwrap();
    assert!(open.contains("lane: Uuid, port: u16)"));
    assert!(open.contains(".any(|row| row.lane == lane && row.ports.contains(&port))"));
    // A link the person clicked in a terminal: a web address, and only one that terminal printed.
    let terminal = std::fs::read_to_string(format!("{source}/terminal_page.rs")).unwrap();
    let code = terminal.split("#[cfg(test)]").next().unwrap();
    assert_eq!(code.matches("system_open").count(), 1);
    assert!(code.contains("let link = terminals.printed_link(id, &url)?;"));
    assert!(code.contains("crate::publish::system_open(link.as_str())"));
    // Slack: a team's id or a request's id, never an address. Both hosts and paths are Rust's.
    let slack = std::fs::read_to_string(format!("{source}/slack.rs")).unwrap();
    let code = slack.split("#[cfg(test)]").next().unwrap();
    assert_eq!(code.matches("system_open").count(), 2);
    for (command, takes) in [
        ("slack_open_connections(", "team: Option<Uuid>"),
        ("slack_open_thread(", "state: State<'_, AppState>, work: Uuid"),
    ] {
        let signature = code
            .split(&format!("pub async fn {command}"))
            .nth(1)
            .unwrap()
            .split(')')
            .next()
            .unwrap();
        assert_eq!(signature.trim(), takes);
    }
    assert_eq!(
        code.matches("https://").count(),
        4,
        "one in the docs, two vixentio.ai pages and the thread's"
    );
    assert!(code.contains("const OWN_PAGE: &str = \"https://vixentio.ai/app/settings/connections\";"));
    assert!(code.contains("const TEAM_PAGE: &str = \"https://vixentio.ai/app/settings/teams?view=connections&team=\";"));
    assert!(code.contains("\"https://{}.slack.com/archives/{}/p{}\""));
    // Send feedback opens only the fixed GitHub new-issue page for Vixentio/vix-code and takes nothing from the webview.
    let diagnostics = std::fs::read_to_string(format!("{source}/diagnostics.rs")).unwrap();
    let diag_code = diagnostics.split("#[cfg(test)]").next().unwrap();
    assert_eq!(diag_code.matches("system_open").count(), 2, "import and open_feedback only");
    assert!(diag_code.contains("const FEEDBACK_NEW_ISSUE: &str = \"https://github.com/Vixentio/vix-code/issues/new\";"));
    let feedback_sig = diag_code
        .split("pub async fn open_feedback(")
        .nth(1)
        .unwrap()
        .split(')')
        .next()
        .unwrap();
    assert_eq!(feedback_sig.trim(), "state: State<'_, AppState>");
    // Diagnostics preview and export take nothing from the webview.
    let preview_sig = diag_code
        .split("pub async fn diagnostics_preview(")
        .nth(1)
        .unwrap()
        .split(')')
        .next()
        .unwrap();
    let words = |signature: &str| {
        signature
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .trim_end_matches(',')
            .to_string()
    };
    assert_eq!(
        words(preview_sig),
        "state: State<'_, AppState>, runs: State<'_, crate::run_log::RunLog>"
    );
    let export_sig = diag_code
        .split("pub async fn diagnostics_export(")
        .nth(1)
        .unwrap()
        .split(')')
        .next()
        .unwrap();
    assert_eq!(
        words(export_sig),
        "app: AppHandle, state: State<'_, AppState>, runs: State<'_, crate::run_log::RunLog>"
    );
    // What the window adds to it is a phase, numbers and yes or no: nothing that could hold words.
    let step = diag_code
        .split("pub struct FinishStep {")
        .nth(1)
        .unwrap()
        .split('}')
        .next()
        .unwrap();
    assert!(diag_code.contains("step: FinishStep) -> Result<(), Failure> {") && !step.contains("String") && !step.contains("Value"));
    // A request's steps are ids, numbers and code words, each word checked as an error code is before it becomes a line.
    let runs = std::fs::read_to_string(format!("{source}/run_log.rs")).unwrap();
    let runs = runs.split("#[cfg(test)]").next().unwrap();
    assert!(runs.contains("let word = |text: &str| sanitize_error_code(text);") && !runs.contains("Value"));
    for word in ["word(source)?", "word(outcome)?", "word(stage)?", "word(code)?"] {
        assert!(runs.contains(word), "{word}");
    }
    // Rust checks the link against the configured backend or Composio. The command takes an app name, never an address.
    let connectors = std::fs::read_to_string(format!("{source}/connectors.rs")).unwrap();
    let code = connectors.split("#[cfg(test)]").next().unwrap();
    assert_eq!(code.matches("system_open(").count(), 2);
    assert!(code.contains("system_open(&link)"));
    // Stripe's API keys page is one fixed address, and takes nothing from the webview.
    assert!(code.contains("pub async fn connectors_open_stripe_keys() -> Result<(), Failure>"));
    assert!(code.contains("system_open(STRIPE_KEYS_PAGE)"));
    assert!(code.contains("const STRIPE_KEYS_PAGE: &str = \"https://dashboard.stripe.com/apikeys\";"));
    assert!(code.contains("let link = connect_link(&state.http, backend, account, &toolkit).await?;"));
    assert!(
        code.contains("let link = checked_link(backend, link)"),
        "the page for comments on Linear is checked the same way"
    );
    assert!(code.contains(".and_then(|link| checked_link(backend, link))"));
    assert!(code.contains("backend.function(\"connectors/start?t=\")"));
    let signature = code
        .split("pub async fn connectors_connect(")
        .nth(1)
        .unwrap()
        .split(')')
        .next()
        .unwrap();
    assert_eq!(signature.trim(), "app: AppHandle, state: State<'_, AppState>, toolkit: String");
    let lib = std::fs::read_to_string(format!("{source}/lib.rs")).unwrap();
    let handler = lib.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
    let openers: BTreeSet<&str> = handler
        .split(',')
        .map(str::trim)
        .filter(|command| command.starts_with("publish::open_"))
        .collect();
    assert_eq!(
        openers,
        BTreeSet::from([
            "publish::open_new_pull_request",
            "publish::open_plans",
            "publish::open_pull_request",
            "publish::open_work_on_web"
        ])
    );
    let publish = std::fs::read_to_string(format!("{source}/publish.rs")).unwrap();
    let code = publish.split("#[cfg(test)]").next().unwrap();
    assert!(code.contains("opener.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())"));
    let signature = code
        .split("pub async fn open_work_on_web(")
        .nth(1)
        .unwrap()
        .split(')')
        .next()
        .unwrap();
    assert_eq!(signature.trim(), "work: Uuid");
    assert!(code.contains("const WEB_WORK_PAGE: &str = \"https://vixentio.ai/app/work/\";"));
    // Forgot password? opens one fixed page of the website and takes nothing from the webview.
    let signature = code
        .split("pub async fn account_open_password_reset(")
        .nth(1)
        .unwrap()
        .split(')')
        .next()
        .unwrap();
    assert_eq!(signature.trim(), "");
    assert!(code.contains("const PASSWORD_RESET_PAGE: &str = \"https://vixentio.ai/app/signin\";"));
    // See plans does too.
    assert!(code.contains("pub async fn open_plans() -> Result<(), Failure>"));
    assert!(code.contains("const PLANS_PAGE: &str = \"https://vixentio.ai/pricing\";"));
}

/// An HTML file of a change is the agent's page (`docs/security-notes.md` › An HTML file of a change). Its one command
/// takes the lane, the file and whether scripts run; the window's name is in no capability file (the next test), its
/// proxy is Vix Code's own listener, and it opens no window, keeps no store and downloads nothing.
#[test]
fn an_html_files_window_is_named_by_the_lane_and_the_file_and_keeps_every_lock() {
    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/file_preview.rs")).unwrap();
    let code = source.split("#[cfg(test)]").next().unwrap();
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 1);
    let signature = commands[0].split_once("fn ").unwrap().1.split(") ->").next().unwrap();
    let parameters: Vec<&str> = signature
        .split('(')
        .nth(1)
        .unwrap()
        .split(",\n")
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect();
    assert_eq!(
        parameters,
        [
            "app: AppHandle",
            "terminals: State<'_, Arc<Terminals>>",
            "thread: Uuid",
            "path: String",
            "scripts: bool"
        ]
    );
    for lock in [
        ".proxy_url(proxy)",
        ".on_navigation(move |url| may_show(&shown, url))",
        "NewWindowResponse::Deny",
        ".on_download(|_, _| false)",
        ".incognito(true)",
        ".devtools(cfg!(debug_assertions))",
        "disable_javascript()",
        "if !locked(&window, scripts).await",
        "if scripts && !macos::without_webrtc(webview.inner())",
    ] {
        assert!(code.contains(lock), "{lock}");
    }
    let manifest = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml")).unwrap();
    assert!(manifest.contains("\"macos-proxy\""), "without it Tauri ignores the window's proxy");
}

/// A lane's preview window shows a dev server's page, which is untrusted (`docs/security-notes.md` › The preview
/// window). No capability file names any window but `main` or gives any URL remote access, so that page reaches no
/// command, plugin or event (asked of Tauri itself in `src/preview_window.rs` `ipc_tests`). Its commands take only the
/// lane's id (and the window's title words): the address is Rust's, never the page's or the main window's.
#[test]
fn preview_windows_get_no_capability_and_their_commands_take_only_the_lane() {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities");
    for entry in std::fs::read_dir(folder).unwrap() {
        let text = std::fs::read_to_string(entry.unwrap().path()).unwrap();
        let capability: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(capability["windows"], serde_json::json!(["main"]));
        assert!(capability.get("webviews").is_none() && capability.get("remote").is_none());
        assert!(!text.contains("preview") && !text.contains("remote") && !text.contains('*'));
    }
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let config = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tauri.conf.json")).unwrap();
    assert!(!config.contains("frame-src") && !config.contains("\"capabilities\""));
    let text = std::fs::read_to_string(format!("{source}/preview_window.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 5);
    for command in commands {
        // After `pub(crate) … fn name`, up to the body.
        let signature = command.split_once(" fn ").unwrap().1.split('{').next().unwrap();
        // The parameter list: up to the `(`'s own `)`, as a return type like `Result<(), …>` has another.
        let after = signature.split_once('(').unwrap().1;
        let mut open = 1;
        let end = after
            .find(|c: char| {
                open += match c {
                    '(' => 1,
                    ')' => -1,
                    _ => 0,
                };
                open == 0
            })
            .unwrap();
        let mut depth = 0i32;
        let split = after[..end].split(|c: char| {
            depth += match c {
                '<' => 1,
                '>' => -1,
                _ => 0,
            };
            c == ',' && depth == 0
        });
        for parameter in split.map(str::trim).filter(|p| !p.is_empty()) {
            let (name, kind) = parameter.split_once(':').unwrap();
            let kind = kind.trim();
            assert!(
                kind == "AppHandle" || kind.starts_with("State<") || kind == "Uuid" || (name.trim() == "name" && kind == "String"),
                "a preview command takes something else from the page: {parameter}"
            );
        }
    }
    // Nothing is injected into the page, and it never gets the app's own origin.
    for word in ["initialization_script", "eval(", "WebviewUrl::App"] {
        assert!(!code.contains(word), "{word}");
    }
    for word in [
        ".on_navigation(",
        ".on_new_window(",
        ".on_download(",
        ".incognito(true)",
        "inContentWorld",
        "worldWithName",
    ] {
        assert!(code.contains(word), "{word}");
    }
}

/// Connected accounts go through Vixentio's own `connectors` function (src/connectors.rs): no Composio key, header or
/// API address is anywhere in the Rust core, so nothing here can call Composio or hold its key.
#[test]
fn the_core_holds_no_composio_key_and_never_calls_composio() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mut files = vec![std::path::PathBuf::from(source)];
    while let Some(path) = files.pop() {
        if path.is_dir() {
            files.extend(std::fs::read_dir(&path).unwrap().map(|entry| entry.unwrap().path()));
            continue;
        }
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        for word in [
            "backend.composio.dev",
            "x-api-key",
            "COMPOSIO_API_KEY",
            "composio_key",
            "ai.vixentio.code.composio",
        ] {
            assert!(!text.contains(word), "{} names {word}", path.display());
        }
    }
}

#[test]
fn pull_request_writes_never_bypass_rules_delete_branches_or_push() {
    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/pull_request.rs")).unwrap();
    let code = source.split("#[cfg(test)]").next().unwrap();
    let code: String = code
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    for banned in [
        "\"--admin",
        "--admin\"",
        "--delete-branch",
        "--force",
        "\"push\"",
        "\"auth\"",
        "\"token\"",
        "\"close\"",
        "\"reopen\"",
        "\"checkout\"",
        "DELETE",
        "PATCH",
        "--method=PUT",
    ] {
        assert!(!code.contains(banned), "pull_request.rs must not use {banned}");
    }
    // The only POST is a reply to a review comment; the unit tests pin every argument list.
    assert_eq!(code.matches("--method=POST").count(), 1);
    // The only PUT is GitHub's own update-branch (a merge of the base), tied to the head the person saw. Merging goes
    // through `gh pr merge` with its gate, never through the API.
    assert_eq!(code.matches("PUT").count(), 1);
    assert_eq!(code.matches("\"--method\"").count(), 1);
    assert_eq!(code.matches("/update-branch").count(), 1);
    assert_eq!(code.matches("expected_head_sha=").count(), 1);
    let update = code.split("/update-branch").nth(1).unwrap();
    let call = update.split(']').next().unwrap();
    assert!(call.contains("\"PUT\"") && call.contains("expected_head_sha="));
    // Ready and draft are one fixed command, `gh pr ready <number> [--undo]`; no other argument list says it.
    assert_eq!(code.matches("\"ready\".into()").count(), 1);
    assert_eq!(code.matches("\"--undo\"").count(), 1);
    let lib = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs")).unwrap();
    let handler = lib.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
    let ours: Vec<&str> = handler
        .split(',')
        .map(str::trim)
        .filter(|c| c.starts_with("pull_request::"))
        .collect();
    // The ninth only reads who can push (Keep it moving acts on their comments alone). All three GraphQL texts (the
    // page, the settings read again before a merge, and who can push) are queries.
    assert_eq!(ours.len(), 9);
    assert_eq!(code.matches("\"query($owner").count(), 3);
    assert!(!code.contains("mutation"));
}

/// Moving a pull request to another base (`docs/security-notes.md` › Pull requests that build on each other) is one fixed
/// PATCH with one raw field, after the reads; nothing else in the module writes, pushes, merges or deletes.
#[test]
fn moving_a_pull_requests_base_is_one_fixed_write() {
    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/pull_stack.rs")).unwrap();
    let code = source.split("#[cfg(test)]").next().unwrap();
    let code: String = code
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    for banned in [
        "--admin",
        "--force",
        "force",
        "\"push\"",
        "\"merge\"",
        "\"edit\"",
        "\"auth\"",
        "DELETE",
        "PUT",
        "POST",
        "git/refs",
        "mutation",
        "Command::new",
    ] {
        assert!(!code.contains(banned), "pull_stack.rs must not use {banned}");
    }
    assert_eq!(code.matches("PATCH").count(), 1);
    assert_eq!(code.matches("\"--method=").count(), 1);
    // The write carries the new base and nothing else: no title, body or state.
    let call = code.split("--method=PATCH").nth(1).unwrap().split(']').next().unwrap();
    assert_eq!(call.matches("--raw-field=").count(), 1);
    assert!(call.contains("--raw-field=base={to}"));
    assert_eq!(code.matches("write(").count(), 1);
}

/// Naming a change's other pull requests (`docs/security-notes.md` › One change across repositories) is one read and one
/// fixed PATCH with the description alone; nothing else in the module writes, pushes, merges or deletes.
#[test]
fn linking_pull_requests_is_one_fixed_write_of_the_description() {
    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/pull_links.rs")).unwrap();
    let code = source.split("#[cfg(test)]").next().unwrap();
    let code: String = code
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    for banned in [
        "force",
        "\"push\"",
        "\"merge\"",
        "\"edit\"",
        "\"auth\"",
        "DELETE",
        "PUT",
        "POST",
        "git/refs",
        "graphql",
        "--field=",
        "--input",
        "Command::new",
    ] {
        assert!(!code.contains(banned), "pull_links.rs must not use {banned}");
    }
    assert_eq!(code.matches("PATCH").count(), 1);
    assert_eq!(code.matches("--raw-field=").count(), 1);
    assert!(code.contains("--raw-field=body={body}"));
    assert_eq!(code.matches("write(").count(), 1);
}

/// A merge queue (`docs/security-notes.md` › A merge queue) is one read and two fixed changes, adding and taking out;
/// nothing in the module jumps the queue, merges on its own, pushes or deletes.
#[test]
fn a_merge_queue_is_one_read_and_two_fixed_changes() {
    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/merge_queue.rs")).unwrap();
    let code = source.split("#[cfg(test)]").next().unwrap();
    let code: String = code
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    for banned in [
        "jump",
        "--admin",
        "force",
        "\"push\"",
        "\"merge\"",
        "\"auth\"",
        "--method",
        "mergePullRequest",
        "deleteRef",
        "Command::new",
    ] {
        assert!(!code.contains(banned), "merge_queue.rs must not use {banned}");
    }
    assert_eq!(code.matches("\"query($owner").count(), 1);
    assert_eq!(code.matches("\"mutation($pull").count(), 2);
    assert_eq!(code.matches("mutation").count(), 2);
    assert!(code.contains("enqueuePullRequest(input:{pullRequestId:$pull,expectedHeadOid:$head})"));
    assert!(code.contains("dequeuePullRequest(input:{id:$pull})"));
}

/// GitLab is read through fixed paths of its REST API. What changes there is a merge at the commit the person saw, a
/// comment and who is asked to review.
#[test]
fn merge_requests_are_read_answered_and_merged_through_fixed_glab_calls() {
    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/merge_request.rs")).unwrap();
    let code: String = source
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    for banned in [
        "force",
        "\"push\"",
        "\"login\"",
        "--show-token",
        "\"token\"",
        "DELETE",
        "skip_merge_train",
        "should_remove_source_branch",
        "\"-c\"",
    ] {
        assert!(!code.contains(banned), "merge_request.rs must not use {banned}");
    }
    // The merge, and the one writer that takes its JSON on standard input.
    assert_eq!(code.matches("--method").count(), 2);
    assert_eq!(code.matches("\"--input\", \"-\"").count(), 1);
    // The merge and the reviewers; a comment is the one thing made.
    assert_eq!(code.matches("\"PUT\"").count(), 2);
    assert_eq!(code.matches("\"POST\"").count(), 1);
    assert_eq!(code.matches("--raw-field").count(), 1);
    assert_eq!(code.matches("\"auth\", \"status\", \"--hostname\"").count(), 1);
}

/// An issue gets a comment or is closed, and nothing else; the words are on standard input, never an argument.
#[test]
fn an_issue_is_only_commented_on_and_closed() {
    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/issue_reply.rs")).unwrap();
    let code: String = source
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    for banned in [
        "\"--body\"",
        "--body=",
        "\"edit\"",
        "\"delete\"",
        "\"reopen\"",
        "\"lock\"",
        "\"merge\"",
        "DELETE",
        "Command::new",
        "\"-c\"",
    ] {
        assert!(!code.contains(banned), "issue_reply.rs must not use {banned}");
    }
    assert_eq!(code.matches("\"--body-file\", \"-\"").count(), 1);
    assert_eq!(
        code.matches("[\"issue\", ").count() + code.matches("\n        \"issue\",\n").count(),
        3
    );
    assert_eq!(code.matches("merge_request::write(").count(), 2);
    assert_eq!(code.matches("\"/notes\"").count(), 1);
    assert_eq!(code.matches("\"state_event\": \"close\"").count(), 1);
}

/// A comment on a Linear issue is a person's press and nothing else's (src/linear_reply.rs). The window names a request,
/// its own press and the words, never an issue; the issue is the saved request's. No agent, bot or engine code can reach
/// it: the file's own commands are its only way in, and the function's name is only in `backend::call_linear_reply`.
#[test]
fn a_linear_comment_is_only_the_windows_press_on_the_saved_requests_issue() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mut files = vec![std::path::PathBuf::from(source)];
    let (mut callers, mut named, mut uses) = (vec![], vec![], vec![]);
    while let Some(path) = files.pop() {
        if path.is_dir() {
            files.extend(std::fs::read_dir(&path).unwrap().map(|entry| entry.unwrap().path()));
            continue;
        }
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        let name = path.strip_prefix(source).unwrap().to_string_lossy().replace('\\', "/");
        if name == "linear_reply/tests.rs" {
            continue;
        }
        let code: Vec<&str> = text
            .split("#[cfg(test)]\nmod tests")
            .next()
            .unwrap()
            .lines()
            .map(str::trim_start)
            .filter(|line| !line.starts_with("//"))
            .collect();
        let code = code.join("\n");
        callers.extend(std::iter::repeat_n(name.clone(), code.matches("call_linear_reply(").count()));
        named.extend(std::iter::repeat_n(name.clone(), code.matches("\"linear-reply\"").count()));
        if name != "linear_reply.rs" {
            uses.extend(
                code.lines()
                    .filter(|line| line.contains("linear_reply::"))
                    .map(|line| format!("{name}: {}", line.trim())),
            );
        }
    }
    callers.sort();
    assert_eq!(callers, ["backend.rs", "linear_reply.rs"], "the definition and its one use");
    assert_eq!(named, ["backend.rs"]);
    uses.sort();
    assert_eq!(
        uses,
        [
            "connectors.rs: crate::linear_reply::complete(&http, &backend, &account, &session).await,",
            "lib.rs: linear_reply::linear_reply_check,",
            "lib.rs: linear_reply::linear_reply_comment,",
            "lib.rs: linear_reply::linear_reply_connect,",
            "lib.rs: linear_reply::linear_reply_disconnect,",
            "lib.rs: linear_reply::linear_reply_issue,",
            "lib.rs: linear_reply::linear_reply_open,",
            "lib.rs: linear_reply::linear_reply_state,",
        ]
    );
    let source = std::fs::read_to_string(format!("{source}/linear_reply.rs")).unwrap();
    let takes = |command: &str| {
        let signature = source.split(&format!("pub async fn {command}(")).nth(1).unwrap();
        signature
            .split(") ->")
            .next()
            .unwrap()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .trim_end_matches(',')
            .to_string()
    };
    let press = "state: State<'_, AppState>, requests: State<'_, Arc<Requests>>, request: Uuid, press: Uuid, text: String";
    assert_eq!(takes("linear_reply_comment"), press);
    assert_eq!(takes("linear_reply_check"), press);
    assert_eq!(
        takes("linear_reply_issue"),
        "state: State<'_, AppState>, requests: State<'_, Arc<Requests>>, request: Uuid"
    );
    assert_eq!(takes("linear_reply_open"), "requests: State<'_, Arc<Requests>>, request: Uuid");
    assert_eq!(source.matches("IssueAt::of(requests.issue_of(request))?").count(), 4);
    assert_eq!(source.matches("system_open(&at.url())").count(), 1);
}

/// An extra window is the main window's page drawn into an empty page of the app's own (`docs/security-notes.md` › Extra
/// windows): that page has no script, no capability names the window, and only it opens or loads there. The commands
/// around it take a window's id and nothing else, never an address or a label.
#[test]
fn extra_windows_get_no_capability_and_load_only_the_apps_empty_page() {
    let root = env!("CARGO_MANIFEST_DIR");
    let capability = std::fs::read_to_string(format!("{root}/capabilities/main.json")).unwrap();
    assert!(!capability.contains("extra") && !capability.contains('*') && !capability.contains("allow-create"));
    let page = std::fs::read_to_string(format!("{root}/../app/public/window.html"))
        .unwrap()
        .to_lowercase();
    for word in ["<script", "<iframe", "<link", "<base", "javascript:", "http-equiv", " on"] {
        let markup: String = page
            .split("<!--")
            .map(|part| part.split_once("-->").map_or(part, |(_, after)| after))
            .collect();
        assert!(!markup.contains(word), "{word}");
    }
    let text = std::fs::read_to_string(format!("{root}/src/extra_windows.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let signatures: Vec<String> = code
        .split("#[tauri::command]")
        .skip(1)
        .map(|command| {
            let signature = command.split_once("pub(crate) fn ").unwrap().1.split(" {").next().unwrap();
            signature.split_whitespace().collect::<Vec<_>>().join(" ")
        })
        .collect();
    assert_eq!(
        signatures,
        [
            "window_support() -> bool",
            "window_prepare(app: AppHandle) -> Result<(), Failure>",
            "window_show(app: AppHandle, id: Uuid) -> Result<(), Failure>",
            "window_close(app: AppHandle, id: Uuid)",
            "window_focus(app: AppHandle, id: Option<Uuid>) -> Result<(), Failure>",
            "window_drag(app: AppHandle, id: Uuid, zoom: bool) -> Result<(), Failure>",
        ]
    );
    for word in ["initialization_script", "eval(", "WebviewUrl::App", "navigate("] {
        assert!(!code.contains(word), "{word}");
    }
    for word in [
        ".on_navigation(",
        ".on_new_window(|_, _| NewWindowResponse::Deny)",
        ".on_download(|_, _| false)",
        "const PAGE: &str = \"/window.html\";",
    ] {
        assert!(code.contains(word), "{word}");
    }
}

/// A cloud run's live preview opens by its run's id alone; the ticket and the address never come back to the page.
#[test]
fn a_cloud_preview_takes_only_the_run_and_answers_no_address() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/cloud_preview.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 1);
    let command = commands[0];
    assert!(command.contains("fn cloud_preview_open(app: AppHandle, state: State<'_, AppState>, run: Uuid)"));
    assert!(command.contains(r#"json!({ "action": "cloudPreviewOpen", "run": run })"#));
    assert!(command.contains(r#"Ok(json!({ "state": "open", "lane": lane, "endsAt": ends.as_millis() as u64 }))"#));
    for word in ["println!", "eprintln!", "log::", "derive(Debug"] {
        assert!(!code.contains(word), "{word}");
    }
}

/// A cloud run's terminal is named by its run, then by an id made here; no address, ticket or person's id goes to the page,
/// and nothing typed or printed goes to a log or the disk.
#[test]
fn a_cloud_terminal_takes_only_ids_and_keystrokes_and_answers_no_address() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/cloud_terminal.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 7);
    assert!(commands[0].contains("fn cloud_terminal_read(state: State<'_, AppState>, run: Uuid)"));
    assert!(
        commands[0].contains(r#"Ok(json!({ "offered": terminal["offered"] == true && word.is_some(), "state": word.unwrap_or("host") }))"#)
    );
    assert!(
        commands[1].contains("run: Uuid, cols: u16, rows: u16)") || commands[1].contains("run: Uuid,\n    cols: u16,\n    rows: u16,\n)")
    );
    assert!(commands[1].contains(r#"Ok(json!({ "state": "open", "id": id }))"#));
    for command in &commands[2..] {
        assert!(command.contains("state: State<'_, AppState>, id: Uuid"));
        assert!(command.contains("-> Result<(), Failure>"));
    }
    for word in ["println!", "eprintln!", "log::", "derive(Debug", "std::fs", "tokio::fs"] {
        assert!(!code.contains(word), "{word}");
    }
}

/// A cloud result's change is taken by ids and a digest: no path, ref or commit comes from the page, and no content,
/// commit or path goes back to it.
#[test]
fn a_cloud_change_takes_only_ids_and_answers_only_numbers() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/cloud_change.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 2);
    assert!(commands[0].contains("project: Uuid,\n    work: Uuid,\n    run: Uuid,\n    kept: String,\n    agreed: bool,\n)"));
    assert!(
        commands[0].contains(r#"Ok(json!({ "change": id, "files": taken.files, "leftOut": taken.left_out, "flagged": taken.flagged }))"#)
    );
    assert!(commands[1].contains("change: Uuid) -> Result<(), Failure>"));
    for word in ["println!", "eprintln!", "log::", "derive(Debug"] {
        assert!(!code.contains(word), "{word}");
    }
    // The page can ask whether there is one, never for the change itself.
    let backend = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/backend.rs")).unwrap();
    assert_eq!(backend.matches("\"changeTake\",").count(), 1);
}

/// A lane's browser shows any web page, which is untrusted (`docs/security-notes.md` › The lane browser). Its tab windows
/// get no capability (`preview_windows_get_no_capability_and_their_commands_take_only_the_lane` checks every capability
/// file names only `main`), so a page reaches no command, plugin or event. Its commands are the main window's and take
/// the lane, a tab number, an address the person typed (checked by `browser_policy::typed_address`), a console position,
/// a page width, a finished app's port or the profile switch: nothing from a page. Every navigation, new window and download of a tab is decided by Rust.
#[test]
fn browser_commands_take_only_the_lane_and_plain_words_from_the_main_window() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/browser.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 17);
    for command in commands {
        let signature = command.split_once(" fn ").unwrap().1;
        let parameters = signature.split_once('(').unwrap().1.split_once(')').unwrap().0;
        let mut depth = 0i32;
        let split = parameters.split(|c: char| {
            depth += match c {
                '<' => 1,
                '>' => -1,
                _ => 0,
            };
            c == ',' && depth == 0
        });
        for parameter in split.map(str::trim).filter(|p| !p.is_empty()) {
            let (name, kind) = parameter.split_once(':').unwrap();
            let allowed = match name.trim() {
                "app" => kind.trim() == "AppHandle",
                "state" | "browsers" => kind.trim().starts_with("State<"),
                "thread" => kind.trim() == "Uuid",
                "tab" | "after" => kind.trim() == "u64",
                // Checked against the finished app's own.
                "port" => kind.trim() == "u16",
                "address" => matches!(kind.trim(), "String" | "Option<String>"),
                "keep" => kind.trim() == "bool",
                "width" => kind.trim() == "u32",
                _ => false,
            };
            assert!(allowed, "a browser command takes something else: {parameter}");
        }
    }
    for word in [
        ".on_navigation(",
        ".on_new_window(",
        ".on_download(|_, _| false)",
        ".disable_drag_drop_handler()",
        ".incognito(true)",
        "worldWithName",
    ] {
        assert!(code.contains(word), "{word}");
    }
    for word in ["WebviewUrl::App", ".eval(", "capabilities"] {
        assert!(!code.contains(word), "{word}");
    }
}

/// A browser tab's page is drawn over the main window but never becomes a web view of it: the capability file names the
/// window `main`, so Tauri's own `reparent` or a child web view would give the page what the window has. Only AppKit moves
/// it. The commands take the tab's id, the address the person typed and the area, which Rust keeps inside the window.
#[test]
fn a_browser_tabs_page_stays_out_of_the_main_window_for_tauri() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let text = std::fs::read_to_string(format!("{source}/browser_tabs.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let commands: Vec<String> = code
        .split("#[tauri::command]")
        .skip(1)
        .map(|command| command.split_once("async fn ").unwrap().1.split(" -> ").next().unwrap().to_owned())
        .collect();
    assert_eq!(
        commands,
        [
            "browser_page_open(app: AppHandle, thread: Uuid, address: String)",
            "browser_page_place(app: AppHandle, thread: Uuid, tab: Option<u64>, area: Option<Area>)",
            "browser_page_picture(app: AppHandle, thread: Uuid, tab: Option<u64>)",
            "browser_page_pop_out(app: AppHandle, thread: Uuid, tab: Option<u64>)",
            "browser_page_close(app: AppHandle, thread: Uuid)",
        ]
    );
    let spoken: String = code.lines().filter(|line| !line.trim_start().starts_with("//")).collect();
    for word in [
        "reparent",
        "add_child",
        "WebviewBuilder",
        "WebviewUrl",
        "eval(",
        "capabilities",
        "AppState",
    ] {
        assert!(!spoken.contains(word), "{word}");
    }
    assert!(spoken.contains("typed_address(&address, "));
    // Every page is the lane browser's own, with its rules: nothing else builds one.
    let browser = std::fs::read_to_string(format!("{source}/browser.rs")).unwrap();
    assert_eq!(browser.matches("WebviewWindowBuilder::new(").count(), 1);
}

/// A person's picture is fetched by Rust from one host, without the person's sign-in, and the window names neither an
/// address nor a file (docs/security-notes.md, the pull request page).
#[test]
fn a_persons_picture_comes_from_one_host_and_the_window_names_no_address() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let text = std::fs::read_to_string(format!("{source}/avatars.rs")).unwrap();
    assert!(text.contains("const HOST: &str = \"avatars.githubusercontent.com\";"));
    assert!(!text.contains("https://"));
    for word in [
        "AppState",
        "Account",
        "Command",
        "reqwest",
        "header",
        "cookie",
        "token",
        "https_only",
    ] {
        assert!(!text.contains(word), "{word}");
    }
    assert_eq!(text.matches("#[tauri::command]").count(), 1);
    assert!(text.contains(
        "pub async fn pull_request_picture(avatars: State<'_, Avatars>, url: String, login: String) -> Result<Option<String>, Failure> {"
    ));
    let page = std::fs::read_to_string(format!("{source}/pull_request.rs")).unwrap();
    assert!(page.contains("pictures.take(&mut page);"), "the addresses stay in Rust");
    let config = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tauri.conf.json")).unwrap();
    assert!(!config.contains("githubusercontent"));
}

/// A link comes from anywhere, so it only navigates (docs/links.md). links.rs holds no way to do anything else: it
/// reaches no engine, account, project, dialog, process, file or network, tells the page only that a link came, and
/// its one command takes nothing from the page. The page's side is held by app/tests/links.test.ts.
#[test]
fn a_link_only_navigates() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let text = std::fs::read_to_string(format!("{source}/links.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    for word in [
        "AppState",
        "Engine",
        "Account",
        "Projects",
        "Goals",
        "Host",
        "dialog",
        "Command",
        "std::fs",
        "std::process",
        "reqwest",
        "confirm",
        "launch(",
    ] {
        assert!(!code.contains(word), "{word}");
    }
    assert_eq!(code.matches("emit").count(), 1);
    assert!(code.contains(r#"app.emit_to("main", "link://opened", ())"#));
    assert_eq!(code.matches("#[tauri::command]").count(), 1);
    assert!(code.contains("pub fn link_take(links: State<'_, Links>) -> Taken {"));
}

/// A project's worktrees and where its folder stands are read, never changed: worktrees.rs runs these git commands
/// only, through base_diff.rs's runner (which never fetches), and its commands take a project's id and a branch.
#[test]
fn worktrees_are_only_read() {
    let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let text = std::fs::read_to_string(format!("{source}/worktrees.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let ran = [
        "rev-parse",
        "status",
        "worktree\", \"list",
        "symbolic-ref",
        "for-each-ref",
        "rev-list",
    ];
    assert_eq!(code.matches("git(").count(), ran.len());
    for command in ran {
        assert!(code.contains(&format!("\"{command}\"")), "{command}");
    }
    for word in [
        "Command::new",
        "std::fs",
        "\"fetch\"",
        "\"add\"",
        "\"remove\"",
        "\"prune\"",
        "\"move\"",
        "\"lock\"",
        "\"unlock\"",
        "\"repair\"",
    ] {
        assert!(!code.contains(word), "{word}");
    }
    assert_eq!(code.matches("#[tauri::command]").count(), 2);
    assert!(code.contains("project_worktrees(app: AppHandle, state: State<'_, AppState>, project: Uuid)"));
    assert!(code.contains("project_ready(state: State<'_, AppState>, project: Uuid, reference: Option<String>)"));
}

/// Comfort settings (`comfort.rs`) read and write only their own fixed `comfort.json` path (no user-supplied path),
/// and `comfort_play_sound` accepts only the fixed macOS alert-sound allowlist.
#[test]
fn comfort_commands_take_no_path_and_sounds_are_allowlisted() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/comfort.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 4);
    assert!(code.contains("pub fn code_fonts()"));
    assert!(code.contains("allowlisted_sound(&name)"));
    assert!(!code.contains("Command::new"));
    assert!(!code.contains("system_open"));
}

/// Proof pictures can hold private data: the window asks for them by the ids the engine gave out, never by a path, and
/// nothing about them reaches the backend, a file or an address.
#[test]
fn proof_commands_take_only_ids_and_reach_only_the_engine() {
    let lanes = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lanes.rs")).unwrap();
    for (command, arguments) in [
        ("thread_proof(", "thread: Uuid"),
        ("thread_proof_picture(", "thread: Uuid, picture: Uuid"),
        ("project_proof(", "project: Uuid, automatic: bool"),
    ] {
        let body = lanes
            .split(&format!("pub async fn {command}"))
            .nth(1)
            .unwrap()
            .split("\n}")
            .next()
            .unwrap();
        let signature = body.split(')').next().unwrap();
        assert_eq!(signature, format!("state: State<'_, AppState>, {arguments}"), "{command}");
        for word in ["backend", "std::fs", "open", "Url", "emit"] {
            assert!(!body.contains(word), "{command} {word}");
        }
    }
}

/// The person's own variables: a value goes in once and never comes back. No answer has a field for one, the list on
/// disk is names, the `.env` file comes from the native picker and never as a path, and nothing reaches the backend.
#[test]
fn variable_commands_never_answer_a_value_or_take_a_path() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/personal_env.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 6);
    let mut answers = Vec::new();
    for command in &commands {
        let signature = command.split('{').next().unwrap();
        assert!(!signature.contains("Path") && !signature.contains("path"), "{signature}");
        answers.push(signature.split("Result<").nth(1).unwrap().split(", Failure>").next().unwrap());
    }
    answers.sort();
    assert_eq!(
        answers,
        ["Option<Offered>", "Variables", "Variables", "Variables", "Variables", "Variables"]
    );
    // What is written and what is answered: names, switches, ids and where a looked-up one is.
    for (name, fields) in [
        (
            "struct Listed",
            r#"names: Vec<String>, agents: bool, #[serde(default, skip_serializing_if = "BTreeMap::is_empty")] references: BTreeMap<String, String>"#,
        ),
        ("struct Saved", "version: u64, projects: BTreeMap<Uuid, Listed>"),
        ("struct Variables", "variables: Vec<Variable>, agents: bool"),
        (
            "struct Variable ",
            r#"name: String, set: bool, #[serde(skip_serializing_if = "Option::is_none")] reference: Option<String>"#,
        ),
        (
            "struct Offered ",
            "id: Uuid, file: String, names: Vec<OfferedName>, refused: Vec<String>",
        ),
        ("struct OfferedName", "name: String, replaces: bool"),
    ] {
        let body = code
            .split(name)
            .nth(1)
            .unwrap()
            .split_once('{')
            .unwrap()
            .1
            .split('}')
            .next()
            .unwrap();
        let own: Vec<&str> = body
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with("//"))
            .collect();
        assert_eq!(own.join(" ").trim_end_matches(','), fields, "{name}");
    }
    for word in ["backend", "println", "record_error", "emit(", "dbg!", "clipboard"] {
        assert!(!code.contains(word), "{word}");
    }
}

/// The login shell's variables: names out, no value and no path in or out, one fixed line for the shell, and direnv is
/// only ever asked for its state and its values.
#[test]
fn shell_variable_commands_never_answer_a_value_or_allow_a_direnv_file() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/shell_env.rs")).unwrap();
    let code = text.split("#[cfg(test)]\nmod tests").next().unwrap();
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 4);
    for command in &commands {
        let signature = command.split('{').next().unwrap();
        assert!(!signature.contains("Path") && !signature.contains("path"), "{signature}");
    }
    for name in ["ShellVariables", "ShellVariable", "ShellOffered", "ShellOffer"] {
        let body = code
            .split(&format!("pub struct {name} {{"))
            .nth(1)
            .unwrap()
            .split('}')
            .next()
            .unwrap();
        let fields: Vec<&str> = body.lines().map(str::trim).filter(|line| !line.starts_with("//")).collect();
        assert!(!fields.join(" ").contains("value"), "{name}");
    }
    let asked: Vec<&str> = code
        .split("command([")
        .skip(1)
        .map(|rest| rest.split(']').next().unwrap())
        .collect();
    assert_eq!(asked, [r#""status", "--json""#, r#""export", "json""#]);
    assert!(code.contains(r#".args(["-l", "-c", LINE])"#));
    for word in [
        "backend",
        "println",
        "record_error",
        "emit(",
        "dbg!",
        "clipboard",
        "\"allow\"",
        "eprintln",
    ] {
        assert!(!code.contains(word), "{word}");
    }
}

/// The night shift's commands (night.rs) save a checked file, keep the computer awake and tick. They start, stop and
/// publish nothing: a request the queue starts goes through the same command as any other, with the same confirmation.
#[test]
fn night_commands_only_save_the_queue_and_keep_the_computer_awake() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/night.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let signatures: Vec<&str> = code
        .split("#[tauri::command]")
        .skip(1)
        .map(|command| command.split('{').next().unwrap().trim())
        .collect();
    assert_eq!(
        signatures,
        [
            "pub fn night_load(app: AppHandle, store: State<'_, Arc<Nights>>) -> Loaded",
            "pub fn night_save(store: State<'_, Arc<Nights>>, night: Value) -> Result<(), Failure>",
            "pub fn night_watch(app: AppHandle, store: State<'_, Arc<Nights>>, on: bool)",
        ]
    );
    for word in ["engine", "Engine>", "publish", "merge", "Command::new", "confirm", "reqwest"] {
        let used = code
            .lines()
            .filter(|line| !line.trim_start().starts_with("//"))
            .any(|line| line.contains(word));
        assert!(!used, "{word}");
    }
}

/// A company's cloud (Amazon Bedrock, Google Vertex AI) is three names: no key, token, path or command crosses from the
/// webview, and the core never looks at the folders the person's `aws` and `gcloud` keep their credentials in.
#[test]
fn a_cloud_sign_in_is_only_names_and_the_core_never_reads_credentials() {
    let source = include_str!("../src/claude_providers.rs");
    let code = source.split("#[cfg(test)]").next().unwrap();
    let fields = code.split("pub struct Provider {").nth(1).unwrap().split('}').next().unwrap();
    let fields: Vec<&str> = fields.split_whitespace().collect();
    assert_eq!(fields.join(" "), "kind: Kind, region: String, name: String,");
    assert!(code.contains("#[serde(deny_unknown_fields)]"));
    for forbidden in [
        "std::fs",
        "tokio::fs",
        "std::env",
        "Command",
        ".aws",
        "credentials.json",
        "keyring",
        "log::",
        "println",
    ] {
        assert!(!code.contains(forbidden), "{forbidden}");
    }
    let check = code
        .split("pub async fn agents_check_profile(")
        .nth(1)
        .unwrap()
        .split(')')
        .next()
        .unwrap();
    assert_eq!(
        check.split_whitespace().collect::<Vec<_>>().join(" "),
        "state: State<'_, AppState>, id: String"
    );
}

/// A gateway's token goes in once and never comes back: it's an argument of two commands, no field of anything that's read,
/// written or answered has it, the list on disk is ids, and the core itself never asks a gateway.
#[test]
fn a_gateways_token_is_never_answered_written_or_sent_from_here() {
    let source = include_str!("../src/gateways.rs");
    let code = source.split("#[cfg(test)]").next().unwrap();
    let signatures: Vec<String> = code
        .split("#[tauri::command]")
        .skip(1)
        .map(|command| command.split('{').next().unwrap().split_whitespace().collect::<Vec<_>>().join(" "))
        .collect();
    assert_eq!(
        signatures,
        [
            "pub async fn agents_add_gateway( state: State<'_, AppState>, store: State<'_, Arc<Gateways>>, name: String, gateway: Gateway, token: String, ) -> Result<Value, Failure>",
            "pub async fn agents_gateway_token( state: State<'_, AppState>, store: State<'_, Arc<Gateways>>, id: Uuid, token: String, ) -> Result<Value, Failure>",
        ]
    );
    for (name, fields) in [
        (
            "pub struct Gateway {",
            "address: String, small: String, middle: String, large: String,",
        ),
        ("struct Saved {", "version: u64, ids: Vec<Uuid>,"),
    ] {
        let body = code.split(name).nth(1).unwrap().split('}').next().unwrap();
        assert_eq!(body.split_whitespace().collect::<Vec<_>>().join(" "), fields, "{name}");
    }
    assert!(code.contains("#[serde(deny_unknown_fields)]\npub struct Gateway"));
    for word in [
        "reqwest",
        "backend",
        "println",
        "log::",
        "record_error",
        "emit(",
        "dbg!",
        "clipboard",
        "Command",
        "std::env",
        "keyring",
        "{token",
        "{typed",
    ] {
        assert!(!code.contains(word), "{word}");
    }
}

/// Removing a sign-in deletes its token before the engine forgets the sign-in: when the credential store refuses, nothing
/// has changed and it can be tried again, so a token never outlives its sign-in.
#[test]
fn a_gateways_token_goes_before_its_sign_in() {
    let source = include_str!("../src/agents.rs");
    let remove = source.split("pub async fn agents_remove_profile(").nth(1).unwrap();
    let token = remove.find("crate::gateways::removed(&gateways, &id).await?;").unwrap();
    assert!(token < remove.find("\"agents.removeProfile\"").unwrap());
}

/// The microphone (docs/security-notes.md › The microphone). Only the page of the main window starts a recording, with
/// a language and nothing else; no other part of the core can (an agent's browser call, a link, a bot, the test hook);
/// words go to the main window and are never logged, written or sent; and only the helper has the entitlement.
#[test]
fn only_the_main_windows_page_opens_the_microphone_and_words_go_only_there() {
    let root = env!("CARGO_MANIFEST_DIR");
    let read = |path: &str| std::fs::read_to_string(format!("{root}/{path}")).unwrap();
    let voice = read("src/voice.rs");
    let signatures: Vec<String> = voice
        .split("#[tauri::command]")
        .skip(1)
        .map(|command| {
            let signature = command.split_once("fn ").unwrap().1.split(" {").next().unwrap();
            signature.split_whitespace().collect::<Vec<_>>().join(" ")
        })
        .collect();
    assert_eq!(
        signatures,
        [
            "voice_support() -> &'static str",
            "voice_languages(voices: State<'_, Arc<Voices>>) -> Result<Vec<Language>, Failure>",
            "voice_start(window: WebviewWindow, voices: State<'_, Arc<Voices>>, language: String) -> Result<u64, Failure>",
            "voice_stop(voices: State<'_, Arc<Voices>>, session: u64, settle: bool)",
            "voice_here(voices: State<'_, Arc<Voices>>, session: u64) -> bool",
            "voice_open_settings(place: Settings)",
        ]
    );
    assert!(voice.contains("if window.label() != \"main\" || !front {"));
    assert_eq!(voice.matches(".start(").count(), 1, "voice_start alone starts one");
    assert_eq!(voice.matches("emit").count(), 1);
    assert!(voice.contains("page.emit_to(\"main\", \"voice://said\", message)"));
    let mac = read("src/voice/macos.rs");
    let mac = mac.split("#[cfg(test)]").next().unwrap();
    for code in [voice.as_str(), mac] {
        for word in [
            "std::fs::write",
            "File::create",
            "OpenOptions",
            "println!",
            "eprintln!",
            "log::",
            "record_error",
            "reqwest",
            "backend",
            "http",
        ] {
            assert!(!code.contains(word), "{word}");
        }
    }
    // The one file here that writes makes the helper's copy, and is given two folders: never a word, a sound or a line.
    let copy = read("src/voice/copy.rs");
    let copy = copy.split("#[cfg(test)]").next().unwrap();
    assert_eq!(copy.matches("pub(super) fn ").count(), 1);
    assert!(copy.contains("pub(super) fn installed(bundled: &Path, folder: &Path) -> Option<PathBuf> {"));
    for word in ["super::", "crate::", "Said", "Lines", "text", "words:"] {
        assert!(!copy.replace("pub(super)", "").contains(word), "{word}");
    }
    let files: Vec<_> = std::fs::read_dir(format!("{root}/src/voice"))
        .unwrap()
        .map(|one| one.unwrap().file_name())
        .collect();
    assert_eq!(files.len(), 3, "copy.rs, macos.rs and tests.rs: {files:?}");
    // Started as answerable for itself, or not at all: the permission is never Vix Code's own.
    assert!(mac.contains("let disclaim = disclaim()?;") && mac.contains("&& disclaim(&mut attributes, 1) == 0;"));

    // Elsewhere: closing it at quit, on a window's close and on a reload, and nothing that opens it.
    for entry in std::fs::read_dir(format!("{root}/src")).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if !path.is_file() || name == "voice.rs" {
            continue;
        }
        let code = std::fs::read_to_string(&path).unwrap();
        let uses: Vec<&str> = code.lines().map(str::trim).filter(|line| line.contains("voice::")).collect();
        let expected: &[&str] = match name.as_str() {
            "extra_windows.rs" => &["crate::voice::close(app);"],
            "lib.rs" => &[
                "voice::install(&handle, app.path().app_data_dir()?.join(\"Voice\"));",
                "voice::voice_support,",
                "voice::voice_languages,",
                "voice::voice_start,",
                "voice::voice_stop,",
                "voice::voice_here,",
                "voice::voice_open_settings,",
                "voice::on_event(window, event);",
                "voice::close(app);",
            ],
            _ => &[],
        };
        assert_eq!(uses, expected, "{name}");
    }

    // One entitlement in all of Vix Code, for the helper alone; Tauri's own setting would give it to every executable.
    let entitlements = read("../voice/voice.entitlements");
    assert_eq!(entitlements.matches("<key>").count(), 1);
    assert!(entitlements.contains("<key>com.apple.security.device.audio-input</key>"));
    for config in ["tauri.conf.json", "tauri.voice.conf.json"] {
        assert!(!read(config).contains("entitlements"), "{config}");
    }
    // The helper asks macOS for the microphone and nothing else, and never fetches a language.
    let plist = read("../voice/Info.plist");
    let asks: Vec<&str> = plist
        .lines()
        .filter(|line| line.contains("UsageDescription"))
        .map(str::trim)
        .collect();
    assert_eq!(asks, ["<key>NSMicrophoneUsageDescription</key>"]);
    let main = read("tauri.conf.json");
    assert!(!main.contains("NSMicrophoneUsageDescription") && !main.contains("infoPlist"));
    for file in ["Session", "Languages", "System", "Caller", "main"] {
        let code: String = read(&format!("../voice/Sources/{file}.swift"))
            .lines()
            .filter(|line| !line.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        for word in [
            "AssetInventory",
            "SFSpeechRecognizer",
            "URLSession",
            "NWConnection",
            "os_log",
            "Logger",
            "NSLog",
            "print(",
            "AVAudioFile",
            "AVAudioRecorder",
            "createFile",
            "write(to:",
        ] {
            assert!(!code.contains(word), "{file}: {word}");
        }
    }
}

/// Opened from its disk image, Vix Code is only an installer: a process that serves three commands, none of which takes
/// anything from the page, so the page can't name what is copied or where.
#[test]
fn the_installer_serves_three_commands_that_take_nothing() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/self_install.rs")).unwrap();
    let code = text.split("#[cfg(test)]").next().unwrap();
    let handler = code.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
    let served: Vec<&str> = handler.split(',').map(str::trim).filter(|name| !name.is_empty()).collect();
    assert_eq!(served, ["install_state", "install_move", "install_open"]);
    let commands: Vec<&str> = code.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 3);
    for command in commands {
        let parameters = command.split_once('(').unwrap().1.split_once(')').unwrap().0;
        let names: Vec<&str> = parameters
            .split(", ")
            .filter_map(|part| part.split_once(':'))
            .map(|(name, _)| name.trim())
            .collect();
        assert_eq!(names, ["app", "source"], "{parameters}");
    }
    assert!(!code.contains(".plugin("));
}
