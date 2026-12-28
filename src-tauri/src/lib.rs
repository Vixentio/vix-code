//! Vix Code's Rust core: the trust boundary between the webview (UI only, no secrets, no network of its own), the
//! engine (`vixentio-sidecar`, the Swift task engine) and Vixentio's server.
// The tests list every feature in one `json!`.
#![cfg_attr(test, recursion_limit = "256")]

mod across_plan;
mod agent_install;
mod agent_updates;
pub mod agents;
mod assigned;
pub mod attachments;
pub mod auth;
mod avatars;
pub mod backend;
mod background_stop;
mod base_diff;
mod bot_chat;
mod bots;
mod browser;
#[cfg(target_os = "macos")]
mod browser_files;
mod browser_policy;
#[cfg(target_os = "macos")]
mod browser_steps;
mod browser_tabs;
mod checkpoints;
mod claude_providers;
mod cloud_change;
mod cloud_preview;
mod cloud_terminal;
mod comfort;
pub mod commands;
pub mod config;
pub(crate) mod confirm;
mod connectors;
mod coordinator;
pub mod diagnostics;
mod disk;
pub mod engine;
mod environments;
mod erase_project;
mod export_all;
mod extra_windows;
pub mod failure;
pub mod features;
mod file_preview;
mod files;
mod folder_try;
mod forge;
mod gateways;
mod git_panel;
mod goals;
mod google;
mod guidance_inbox;
mod guidance_pictures;
pub mod health;
mod here_plan;
pub mod host;
mod issue_reply;
mod issues;
#[cfg(windows)]
mod job;
mod lane_conflicts;
mod lane_files;
mod lane_folders;
mod lane_history;
mod lane_messages;
mod lanes;
mod linear_reply;
mod links;
mod local_review;
mod local_servers;
mod login_item;
mod loopback;
mod machine;
mod machine_ports;
pub mod menu;
mod merge_queue;
mod merge_request;
mod needle;
mod new_project;
mod night;
pub mod notify;
mod open_copy;
mod outside_sessions;
mod personal_env;
pub mod power;
mod presence;
mod preview;
mod preview_design;
mod preview_window;
mod profile;
mod project_pulls;
pub mod projects;
mod publish;
mod pull_deployments;
mod pull_links;
mod pull_request;
mod pull_stack;
mod pull_status;
mod references;
mod remote;
mod restore;
mod rollout;
pub mod rpc;
mod run_log;
mod running;
mod scheduled;
#[cfg(target_os = "macos")]
mod self_install;
mod session_index;
mod session_search;
mod session_share;
mod shell_env;
mod slack;
mod slash_commands;
mod start_point;
mod summarise;
mod sync_base;
pub mod team;
mod team_env;
mod team_folders;
mod team_live;
mod team_page;
mod teardown;
pub mod terminal;
mod terminal_launch;
mod terminal_page;
mod terminal_saved;
pub mod work_waiting;
pub mod workspaces;
mod worktrees;
// Debug builds only: release builds contain none of it (docs/security-notes.md › The debug test hook). It reaches the
// native web view and listens on a Unix socket, so it exists on macOS alone.
#[cfg(all(debug_assertions, target_os = "macos"))]
mod test_hook;
#[cfg(test)]
mod testing;
pub mod tray;
pub mod updater;
mod voice;

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde_json::json;
use tauri::{Emitter, Manager};

use auth::{Account, AuthClient};
use commands::AppState;
use config::Backend;
use engine::{Engine, EngineConfig};
use failure::Failure;
use projects::Projects;
use rpc::RequestHandler;

pub fn run() {
    #[cfg(target_os = "macos")]
    comfort::leave_typed_text_alone();
    let context = tauri::generate_context!();
    #[cfg(target_os = "macos")]
    if let Some(source) = self_install::source() {
        return self_install::run(context, source);
    }
    // Updates exist only in a release build made with a feed and a key (updater.rs); otherwise the plugin isn't there.
    let feed = updater::feed_for_this_build();
    let builder = match &feed {
        Some(feed) => tauri::Builder::default().plugin(tauri_plugin_updater::Builder::new().pubkey(feed.pubkey.clone()).build()),
        None => tauri::Builder::default(),
    };
    builder
        // Before setup: a link that opened the app can come first.
        .manage(links::Links::new(links::scheme(context.config())))
        .plugin(tauri_plugin_single_instance::init(|app, arguments, _folder| {
            tray::show_main(app);
            links::launched(app, &arguments);
        }))
        .plugin(tauri_plugin_dialog::init())
        .menu(menu::build)
        .on_menu_event(menu::on_event)
        .setup(move |app| {
            let handle = app.handle().clone();
            extra_windows::main_window(&handle, app.path().app_data_dir()?.join("windows.json"))?;
            let backend = Backend::for_this_build().ok();
            let http = reqwest::Client::builder()
                .user_agent(concat!("VixCode/", env!("CARGO_PKG_VERSION")))
                .build()?;
            let account = backend.as_ref().map(|backend| {
                Arc::new(Account::new(
                    AuthClient::new(http.clone(), backend.clone()),
                    auth::vault_for(backend.environment),
                ))
            });
            // Each backend environment has its own engine folder, so a Debug build never mixes with a release one.
            let environment = backend.as_ref().map(|b| b.environment.word()).unwrap_or("unconfigured");
            let data = app.path().app_data_dir()?.join("Engine").join(environment);
            // Terminal tabs kept across launches, per backend environment like the engine's folder.
            let tabs = app.path().app_data_dir()?.join("Terminals").join(environment);
            let settings = config::settings_folder(app.path().app_config_dir()?, backend.as_ref().map(|b| b.environment));
            // Machines reached over SSH, and their open ports (machine.rs, machine_ports.rs).
            let machines = machine::Machines::new(settings.join("machines.json"));
            let ports = machine_ports::Ports::for_app(&handle);
            app.manage(machines.clone());
            app.manage(ports.clone());
            app.manage(Arc::new(terminal::for_app(&handle, data.clone(), tabs, machines, ports)));
            // Archived lanes' saved changes (workspaces.rs), per backend environment like the engine's folder.
            let archives = app.path().app_data_dir()?.join("Archives").join(environment);
            let sweeping = archives.clone();
            tauri::async_runtime::spawn_blocking(move || cloud_change::sweep(&sweeping, std::time::SystemTime::now()));
            app.manage(Arc::new(workspaces::Workspaces::new(archives)));
            // A message's attachments, in the engine's data folder where it checks them; unsent drafts age out.
            let attachments = Arc::new(attachments::Store::new(data.join("Attachments")));
            let sweeping = attachments.clone();
            tauri::async_runtime::spawn_blocking(move || sweeping.sweep(std::time::SystemTime::now()));
            app.manage(attachments);
            // Pictures that came with guidance on runs this computer hosts, for their agents; old ones age out too.
            let guidance = Arc::new(guidance_inbox::GuidanceInbox::new(data.join("Attachments").join("guidance")));
            let sweeping = guidance.clone();
            tauri::async_runtime::spawn_blocking(move || sweeping.sweep(std::time::SystemTime::now()));
            // The pictures of the people on pull request pages, in the system's cache folder.
            let pictures = avatars::Avatars::new(app.path().app_cache_dir()?.join("Avatars"));
            app.manage(pictures);
            let sweeping = handle.clone();
            tauri::async_runtime::spawn_blocking(move || sweeping.state::<avatars::Avatars>().sweep());
            app.manage(Arc::new(confirm::Confirmations::new(Box::new(confirm::Native(handle.clone())))));
            let config = EngineConfig::beside_app(data).ok_or("Vix Code couldn't find its own folder.")?;
            let there = handle.clone();
            app.manage(remote::Remotes::new(
                app.state::<Arc<machine::Machines>>().inner().clone(),
                Some((config.executable.clone(), config.guard.clone())),
                settings.join("remote"),
                Box::new(|| machine::environment(&|key| std::env::var(key).ok())),
                Arc::new(move |machine, method, params| {
                    let _ = there.emit(remote::EVENT, json!({ "machine": machine, "method": method, "params": params }));
                }),
            ));
            let notifications = handle.clone();
            let statuses = handle.clone();
            let emit: rpc::NotificationSink = Arc::new(move |method, params| {
                let params = if method == "bots.message" {
                    bot_chat::notice(params)
                } else {
                    params
                };
                let _ = notifications.emit("engine://notification", json!({ "method": method, "params": params }));
            });
            // Projects and saved requests are kept per backend too: a build signed in to the hosted backend never
            // shows a local test stack's projects.
            let projects = Arc::new(Projects::load(settings.join("settings.json")));
            app.manage(restore::Requests::new(settings.join("requests.json")));
            app.manage(goals::Goals::new(settings.join("goals.json")));
            app.manage(night::Nights::new(settings.join("night.json")));
            app.manage(scheduled::ScheduledTasks::new(settings.join("scheduled.json")));
            // The person's own variables per project: names here, values in the platform's credential store.
            let variables =
                personal_env::PersonalEnv::new(settings.join("variables.json"), Box::new(personal_env::Keychain::new(environment)));
            variables.shell.with_projects(projects.clone());
            app.manage(variables.clone());
            let gateways = gateways::Gateways::new(
                settings.join("gateways.json"),
                Box::new(personal_env::Keychain::gateways(environment)),
            );
            app.manage(gateways.clone());
            app.manage(export_all::Export::default());
            app.manage(new_project::NewProjects::default());
            app.manage(comfort::ComfortFile::new(settings.join("comfort.json")));
            app.manage(run_log::RunLog::new(settings.join("runs.log")));
            app.manage(session_share::Shares::new(settings.join("shared-sessions.json")));
            // The person's sessions from outside Vix Code: an index of its own, only while they turned it on.
            let own = vec![app.path().app_data_dir()?, app.path().data_dir()?.join("Vixentio")];
            let index = session_index::SessionIndex::new(
                app.path().app_data_dir()?.join("SessionIndex").join(environment),
                app.path().home_dir()?,
                own,
            );
            let sessions = Arc::new(session_search::SessionSearch::new(settings.join("session-search.json"), index));
            app.manage(sessions.clone());
            tauri::async_runtime::spawn_blocking(move || sessions.begin());
            // The stored session is read off this thread (below): the Keychain can wait on the person, and nothing
            // at launch may hold the main thread, or the window never draws.
            let host = Arc::new(host::Host::new(
                projects.clone(),
                emit.clone(),
                app.path().data_dir()?.join("Vixentio/host.lock"),
                backend.clone().zip(account.clone()).map(|(b, a)| (http.clone(), b, a)),
                None,
            ));
            if let Some(account) = account.clone() {
                let host = host.clone();
                tauri::async_runtime::spawn(async move {
                    account.restore().await;
                    let user = account.summary().await.user_id.and_then(|id| id.parse().ok());
                    if user.is_some() {
                        host.account_changed(user).await;
                    }
                });
            }
            if let Some(account) = account.clone() {
                let host = Arc::downgrade(&host);
                tauri::async_runtime::spawn(async move {
                    loop {
                        account.session_ended.notified().await;
                        let Some(host) = host.upgrade() else { break };
                        host.session_ended().await;
                    }
                });
            }
            #[cfg(target_os = "macos")]
            host.observe_power();
            let host_http = http.clone();
            let host_backend = backend.clone();
            let host_account = account.clone();
            let host_user = Arc::downgrade(&host);
            let browser_app = handle.clone();
            let host_requests: RequestHandler = Arc::new(move |method, params| {
                let app = browser_app.clone();
                let http = host_http.clone();
                let backend = host_backend.clone();
                let account = host_account.clone();
                let guidance = guidance.clone();
                // Fenced against the account hosting is configured for, whatever the engine asks.
                let fence = host_user.upgrade().and_then(|host| host.user());
                Box::pin(async move {
                    if method == "host.backendCall" {
                        // Guidance's pictures reach the agent (guidance_inbox.rs); every other call is the plain proxy.
                        guidance_inbox::handle_host_backend_call(&guidance, &http, backend.as_ref(), account.as_ref(), fence, params).await
                    } else if method == "browser.call" {
                        // A lane's agent drives its lane's browser; the engine's guard allowed the call (browser.rs).
                        browser::handle_call(&app, params).await
                    } else if method == "host.connectorRead" {
                        // A bot's run reads a connected account with the signed-in person's own session.
                        connectors::handle_read(&http, backend.as_ref(), account.as_deref(), params).await
                    } else if method == "history.search" || method == "history.get" {
                        // A personal lane's agent looks through earlier sessions of its own project (session_search.rs).
                        session_search::handle_history(&app, &method, params).await
                    } else {
                        Err(Failure::new("methodNotFound", "Unknown method."))
                    }
                })
            });
            let engine = Engine::start(
                config,
                emit,
                Arc::new(move |status| {
                    let _ = statuses.emit("engine://status", status);
                }),
                Some(host_requests),
                Some(host.clone()),
            );
            // A coordinator's lanes get a copy without `thread_start`: Take the wheel, Open and the diff against the base
            // know it as they know a started lane's (coordinator.rs).
            let copies = handle.clone();
            engine.on_lane_copy(Arc::new(move |lane, project, copy| {
                let _ = copies.state::<Arc<terminal::Terminals>>().record(lane, project, copy);
            }));
            engine.with_variables(variables);
            engine.with_gateways(gateways);
            tray::install(&handle);
            // Keeping this Mac awake while hosting or agents run, and with the lid closed when the person allows it.
            power::install(&handle, Arc::new(power::for_this_computer(projects.clone())), host.clone());
            app.manage(Arc::new(google::GoogleFlows::default()));
            app.manage(Arc::new(slash_commands::SlashIndex::new()));
            app.manage(Arc::new(preview_window::PreviewWindows::default()));
            // Lanes' browsers; the lanes that keep their own sign-ins are listed per backend, like projects.
            app.manage(Arc::new(browser::Browsers::new(
                app.path().app_data_dir()?.join("Browser").join(environment).join("profiles.json"),
            )));
            app.manage(Arc::new(browser_tabs::Inside::default()));
            app.manage(AppState {
                http,
                backend,
                account,
                engine,
                projects,
                host,
                presence: presence::Presence::default(),
                team_live: team_live::TeamLive::default(),
                cloud_terminals: Default::default(),
                exiting: AtomicBool::new(false),
            });
            #[cfg(target_os = "macos")]
            tray::macos::install(&handle);
            let updates = updater::for_app(&handle, feed.clone());
            app.manage(updates.clone());
            voice::install(&handle, app.path().app_data_dir()?.join("Voice"));
            updater::start(&handle, updates);
            // The coding agents' own command lines (agent_updates.rs), another thing than the app's updates.
            let agent_updates = agent_updates::for_app(&handle, settings.join("agent-updates.json"));
            app.manage(agent_updates.clone());
            agent_updates::start(agent_updates);
            // It listens only when the launcher names a folder for it.
            #[cfg(all(debug_assertions, target_os = "macos"))]
            test_hook::start(&handle);
            links::launched(app.handle(), &std::env::args().collect::<Vec<_>>());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::account_state,
            commands::account_sign_in_with_password,
            commands::account_create,
            publish::account_open_password_reset,
            publish::open_plans,
            commands::account_sign_out,
            google::account_sign_in_options,
            google::account_sign_in_with_google,
            google::account_cancel_sign_in,
            commands::backend_call,
            commands::work_presence,
            team_live::team_live,
            assigned::assigned_read,
            assigned::assigned_seen,
            rollout::memory_feature_read,
            commands::plan_request,
            commands::projects_list,
            new_project::new_project_place,
            new_project::new_project_choose_place,
            new_project::new_project_create,
            new_project::new_project_open,
            new_project::new_project_set_up,
            new_project::new_project_clone,
            new_project::new_project_clone_stop,
            new_project::github_owners,
            new_project::github_repositories,
            new_project::project_github_branch,
            new_project::project_put_on_github,
            commands::projects_scratch,
            commands::projects_remove,
            commands::projects_removed,
            erase_project::projects_erase,
            commands::project_groups_list,
            commands::project_group_create,
            commands::project_group_rename,
            commands::project_group_move,
            commands::project_group_ungroup,
            commands::host_state,
            commands::host_set_sharing,
            commands::host_set_policy,
            commands::host_set_access,
            commands::team_changes_share,
            team_folders::team_project_repository,
            team_folders::team_project_moved,
            work_waiting::work_waiting,
            commands::host_decide_request,
            commands::host_task_action,
            commands::host_takeover_bridge,
            commands::host_move,
            commands::host_publish_preflight,
            commands::host_final_message,
            commands::host_share_review,
            commands::host_continue_with_guidance,
            commands::host_github_recovery,
            commands::engine_status,
            commands::engine_restart,
            commands::run_without_asking_state,
            commands::run_without_asking_set,
            commands::run_without_asking_override,
            commands::memory_pass_set,
            commands::thread_confirm_mode,
            commands::thread_start,
            agents::agents_list,
            agents::agents_limits,
            agents::agents_models,
            agent_updates::agent_updates_status,
            agent_updates::agent_updates_check,
            agent_updates::agent_updates_update,
            agent_updates::agent_updates_set,
            agents::thread_configure,
            agents::agents_profiles,
            agents::agents_add_profile,
            claude_providers::agents_check_profile,
            gateways::agents_add_gateway,
            gateways::agents_gateway_token,
            agents::agents_remove_profile,
            agents::agents_order_profiles,
            agents::agents_add,
            agents::agents_remove,
            environments::environment_inspect,
            environments::environment_trust,
            environments::environment_start,
            environments::environment_stop,
            environments::request_run_app,
            environments::environment_archive,
            environments::environment_open,
            workspaces::environment_run,
            workspaces::environment_setup,
            workspaces::thread_cancel_start,
            workspaces::workspace_dependencies,
            workspaces::workspace_settings,
            workspaces::workspace_settings_set,
            workspaces::project_dependencies_set,
            lane_folders::project_folders,
            lane_folders::project_folders_set,
            workspaces::workspace_free,
            workspaces::workspace_patch,
            workspaces::workspace_patch_reveal,
            workspaces::workspace_teardowns,
            disk::workspace_disk,
            disk::workspace_clean,
            commands::thread_answer,
            commands::thread_approve_plan,
            commands::thread_steer,
            commands::thread_stop,
            commands::thread_diff,
            open_copy::open_copy,
            start_point::project_branches,
            start_point::project_pull,
            issues::project_issues,
            issues::project_issue_assign,
            issue_reply::issue_now,
            issue_reply::issue_comment,
            issue_reply::issue_close,
            linear_reply::linear_reply_state,
            linear_reply::linear_reply_connect,
            linear_reply::linear_reply_disconnect,
            linear_reply::linear_reply_issue,
            linear_reply::linear_reply_comment,
            linear_reply::linear_reply_check,
            linear_reply::linear_reply_open,
            base_diff::thread_base_branch,
            base_diff::thread_base_diff,
            base_diff::thread_file_sides,
            lane_files::lane_files,
            slash_commands::slash_commands_list,
            slash_commands::slash_command_read,
            files::file_panel,
            git_panel::git_panel,
            base_diff::revert::thread_revert,
            base_diff::revert::thread_undo_revert,
            base_diff::revert::thread_carry_revert,
            commands::thread_file_diff,
            attachments::attachment_add,
            attachments::attachment_pick,
            attachments::attachment_remove,
            attachments::attachment_preview,
            guidance_pictures::guidance_picture_upload,
            commands::attachment_check,
            checkpoints::thread_turns,
            checkpoints::thread_turn_diff,
            checkpoints::thread_turn_file_diff,
            checkpoints::thread_rewind,
            checkpoints::thread_line_authors,
            lanes::thread_side,
            lanes::thread_side_stop,
            lanes::thread_fork,
            lanes::thread_pause,
            lanes::thread_continue,
            lanes::thread_usage,
            lanes::thread_raw_output,
            lanes::thread_proof,
            lanes::thread_proof_picture,
            lanes::project_proof,
            lanes::thread_review,
            lanes::thread_review_stop,
            coordinator::coordinator_start,
            coordinator::coordinator_stop,
            across_plan::across_plan_start,
            across_plan::across_plan_stop,
            across_plan::across_plan_check,
            here_plan::here_plan_make,
            here_plan::here_plan_stop,
            bots::bots_list,
            bots::bots_save,
            bots::bots_remove,
            bots::bots_run,
            bots::bots_stop,
            bots::bots_messages,
            bots::bots_note,
            bots::bots_rate,
            bots::bots_read,
            bots::bots_sources,
            bots::bots_connectors,
            bots::bots_memory,
            bots::bots_memory_add,
            bots::bots_memory_remove,
            bots::bots_memory_clear,
            bot_chat::bots_say,
            bot_chat::bots_do,
            bot_chat::bots_again,
            bot_chat::bots_say_stop,
            bot_chat::bots_draft,
            bot_chat::bots_open_draft,
            connectors::connectors_list,
            connectors::connectors_linear_issues,
            connectors::connectors_connect,
            connectors::connectors_open_stripe_keys,
            connectors::connectors_disconnect,
            publish::thread_publish_preflight,
            publish::thread_request_diff,
            publish::thread_publish,
            publish::thread_merge_base,
            folder_try::folder_try,
            folder_try::folder_put_back,
            folder_try::folder_tries,
            sync_base::thread_base_news,
            sync_base::thread_sync_base,
            sync_base::thread_undo_sync,
            lane_conflicts::thread_lane_conflicts,
            lane_conflicts::thread_join_lanes,
            lane_conflicts::thread_undo_join,
            lane_messages::thread_messaging,
            summarise::thread_summarise,
            background_stop::thread_stop_background,
            local_review::thread_publish_review,
            local_review::thread_share_review,
            local_review::thread_publish_without_review,
            publish::thread_github_recovery,
            publish::open_pull_request,
            publish::open_new_pull_request,
            pull_status::github_ready,
            pull_status::pull_request_status,
            project_pulls::project_pulls,
            pull_request::pull_request_page,
            pull_request::pull_request_comment,
            pull_request::pull_request_reply,
            pull_request::pull_request_request_reviewers,
            pull_request::pull_request_change,
            pull_request::pull_request_merge,
            pull_request::pull_request_disable_auto_merge,
            pull_request::pull_request_check_log,
            pull_request::pull_request_writers,
            avatars::pull_request_picture,
            merge_queue::pull_request_queue,
            merge_queue::pull_request_queue_add,
            merge_queue::pull_request_queue_remove,
            merge_request::merge_request_page,
            merge_request::merge_request_merge,
            merge_request::merge_request_comment,
            merge_request::merge_request_reply,
            merge_request::merge_request_request_reviewers,
            merge_request::merge_request_open,
            pull_deployments::pull_request_deployments,
            pull_deployments::pull_request_open_deployment,
            pull_links::pull_request_link,
            pull_stack::pull_request_stack,
            pull_stack::pull_request_retarget,
            publish::open_work_on_web,
            slack::slack_open_connections,
            slack::slack_open_thread,
            goals::goals_load,
            goals::goals_save,
            night::night_load,
            night::night_save,
            night::night_watch,
            scheduled::scheduled_load,
            scheduled::scheduled_save,
            personal_env::project_variables,
            personal_env::project_variable_set,
            personal_env::project_variable_reference,
            personal_env::project_variables_agents,
            personal_env::project_variables_pick,
            personal_env::project_variables_import,
            shell_env::project_shell_variables,
            shell_env::project_shell_read,
            shell_env::project_shell_take,
            shell_env::project_shell_off,
            links::link_take,
            worktrees::project_worktrees,
            worktrees::project_ready,
            session_search::session_search_state,
            session_search::session_search_set,
            session_search::session_search,
            session_search::session_read,
            session_search::session_continue,
            session_share::session_shares,
            session_share::session_share,
            session_share::session_share_remove,
            session_share::session_save,
            restore::requests_restore,
            restore::requests_save,
            restore::requests_history,
            restore::requests_search,
            restore::thread_resume,
            restore::thread_archive,
            login_item::login_item_state,
            login_item::login_item_set,
            login_item::login_item_open_settings,
            power::power_state,
            power::power_set,
            power::power_open_login_items,
            menu::menu_state,
            menu::menu_accelerators,
            comfort::comfort_load,
            comfort::comfort_save,
            comfort::comfort_play_sound,
            comfort::code_fonts,
            tray::attention_report,
            tray::attention_capabilities,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_ack,
            terminal::terminal_close,
            terminal::terminal_new,
            terminal::terminal_tabs,
            terminal::terminal_rename,
            local_servers::local_servers,
            profile::account_profile,
            profile::account_set_name,
            profile::account_set_picture,
            profile::account_clear_picture,
            profile::account_set_password,
            publish::account_open_web,
            running::running_list,
            running::running_stop,
            running::running_open,
            terminal::terminal_running,
            terminal_page::terminal_pages,
            terminal_page::terminal_page_open,
            terminal_page::terminal_sign_in,
            terminal_page::terminal_open_link,
            machine::machines_list,
            machine::machine_add,
            machine::machine_edit,
            machine::machine_remove,
            machine::machine_open,
            remote::remote_connected,
            remote::remote_check,
            remote::remote_set_up,
            remote::remote_remove_engine,
            remote::remote_connect,
            remote::remote_disconnect,
            remote::remote_start,
            remote::remote_ask,
            remote::remote_known,
            remote::remote_keep,
            machine_ports::machine_ports,
            machine_ports::machine_port_open,
            machine_ports::machine_port_close,
            updater::updater_status,
            updater::updater_check,
            updater::updater_restart,
            diagnostics::open_feedback,
            diagnostics::diagnostics_preview,
            diagnostics::diagnostics_export,
            diagnostics::diagnostics_finish,
            run_log::request_note,
            export_all::export_begin,
            export_all::export_write,
            diagnostics::github_recover,
            preview_window::preview_support,
            preview_window::preview_open_window,
            preview_window::preview_reload,
            preview_window::preview_pick,
            preview_window::preview_close,
            file_preview::file_preview_open,
            team_page::team_page_file,
            team_page::team_page_open,
            extra_windows::window_support,
            extra_windows::window_prepare,
            extra_windows::window_show,
            extra_windows::window_close,
            extra_windows::window_focus,
            extra_windows::window_drag,
            cloud_change::cloud_change_take,
            cloud_change::cloud_change_discard,
            cloud_preview::cloud_preview_open,
            cloud_terminal::cloud_terminal_read,
            cloud_terminal::cloud_terminal_open,
            cloud_terminal::cloud_terminal_write,
            cloud_terminal::cloud_terminal_resize,
            cloud_terminal::cloud_terminal_ack,
            cloud_terminal::cloud_terminal_take,
            cloud_terminal::cloud_terminal_close,
            browser::browser_support,
            browser::browser_state,
            browser::browser_open,
            browser::browser_navigate,
            browser::browser_back,
            browser::browser_forward,
            browser::browser_reload,
            browser::browser_show,
            browser::browser_width,
            browser::browser_close,
            browser::browser_pick,
            browser::browser_console,
            browser::browser_check_page,
            browser::browser_set_profile,
            browser::browser_forget_profile,
            browser::browser_stop_agent,
            browser::browser_allow_agent,
            browser_tabs::browser_page_open,
            browser_tabs::browser_page_place,
            browser_tabs::browser_page_picture,
            browser_tabs::browser_page_pop_out,
            browser_tabs::browser_page_close,
            voice::voice_support,
            voice::voice_languages,
            voice::voice_start,
            voice::voice_stop,
            voice::voice_here,
            voice::voice_open_settings,
        ])
        .on_window_event(|window, event| {
            extra_windows::on_event(window, event);
            voice::on_event(window, event);
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    tray::close_requested(window, api);
                }
            }
            // Terminals never outlive the window they're shown in (the main window; a preview window has none).
            if matches!(event, tauri::WindowEvent::Destroyed) && window.label() == "main" {
                if let Some(terminals) = window.try_state::<Arc<terminal::Terminals>>() {
                    terminals.close_all();
                }
                cloud_terminal::close_all(window.app_handle());
                browser::close_unseen(window.app_handle(), None);
            }
        })
        .build(context)
        .expect("Vix Code couldn't start")
        .run(|app, event| {
            // A link to a place in Vix Code (links.rs); macOS sends it here, at launch too.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                links::opened(app, &urls.iter().map(|url| url.as_str().to_owned()).collect::<Vec<_>>());
            }
            // A click on the Dock icon; only macOS has the event.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                tray::reopen(app);
            }
            // After Quit's drain: a waiting update installs, and relaunches when the exit was its own.
            if let tauri::RunEvent::Exit = &event {
                updater::at_exit(app);
            }
            // Drain hosting and stop local agents before exit. Repeated quit requests must not bypass the drain.
            if let tauri::RunEvent::ExitRequested { api, .. } = &event {
                // While agents run here, the person chooses first (Stop agents and quit, or Cancel).
                if tray::hold_exit(app) {
                    api.prevent_exit();
                    return;
                }
                #[cfg(target_os = "macos")]
                if tray::macos::hold_for_shutdown(app) {
                    api.prevent_exit();
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let state = app.state::<AppState>();
                    close_local(app, std::time::Duration::from_millis(500));
                    if !state.exiting.swap(true, std::sync::atomic::Ordering::SeqCst) {
                        api.prevent_exit();
                        let engine = state.engine.clone();
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            engine.shutdown().await;
                            app.exit(0);
                        });
                    } else if matches!(event, tauri::RunEvent::ExitRequested { code: None, .. }) {
                        api.prevent_exit();
                    }
                }
            }
        });
}

// Local resources also need closing when AppKit takes the immediate, idle exit.
fn close_local(app: &tauri::AppHandle, grace: std::time::Duration) {
    voice::close(app);
    // A Google sign-in in progress ends and its port closes.
    if let Some(flows) = app.try_state::<Arc<google::GoogleFlows>>() {
        flows.cancel();
    }
    if let Some(terminals) = app.try_state::<Arc<terminal::Terminals>>() {
        // Hang up, wait briefly, then kill what's left before the app can exit.
        terminals.close_all_at_quit(grace);
    }
    cloud_terminal::close_all(app);
    if let Some(remotes) = app.try_state::<Arc<remote::Remotes>>() {
        remotes.close_all();
    }
    // Sleep is allowed again, and the idle-sleep assertion released, before Vix Code goes (power.rs).
    if let Some(awake) = app.try_state::<Arc<power::Awake>>() {
        awake.shutdown();
    }
    // Lanes' preview windows close with the app.
    preview_window::close_all(app);
    file_preview::close_all(app);
    browser::close_all(app);
    extra_windows::close_all(app);
    // Every exit path comes here: the saved requests are marked as quit on purpose (restore.rs).
    if let Some(requests) = app.try_state::<Arc<restore::Requests>>() {
        let _ = requests.flush_at_quit();
    }
}
