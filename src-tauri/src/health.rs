//! The engine's health: its child reaper (docs/plans/2026-12-17-vix-code-design.md § 10.1 in the app repository) and
//! when Vix Code restarts the engine by itself. Pure: the supervisor (engine.rs) feeds it what it knows, so every rule
//! here is tested without a process.
//!
//! The engine fails closed: while its reaper isn't running, running work goes on and every new agent, command and dev
//! server is refused until the engine restarts. Vix Code restarts it once it's safe (nothing would stop), at most
//! `AUTO_RESTARTS` times in `AUTO_WINDOW`; after that the person restarts it.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::failure::Failure;

/// The child reaper as `hello` and `engine.reaper` describe it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reaper {
    /// An engine that has none: older ones, Windows (where Vix Code's job object stands in), tests. Not an error.
    None,
    Running,
    /// It couldn't be started.
    Unavailable,
    /// It ended while the engine lives.
    Lost,
}

impl Reaper {
    /// `hello`'s `reaper`. A missing field, or a word this version doesn't know, is `None`.
    pub fn from_hello(hello: &Value) -> Self {
        match hello["reaper"].as_str() {
            Some("running") => Reaper::Running,
            Some("unavailable") => Reaper::Unavailable,
            Some("lost") => Reaper::Lost,
            _ => Reaper::None,
        }
    }

    pub fn word(self) -> &'static str {
        match self {
            Reaper::None => "none",
            Reaper::Running => "running",
            Reaper::Unavailable => "unavailable",
            Reaper::Lost => "lost",
        }
    }

    /// The engine refuses new agents, commands and dev servers until it restarts.
    pub fn refuses_new_work(self) -> bool {
        matches!(self, Reaper::Unavailable | Reaper::Lost)
    }
}

/// What a restart would stop or break.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Activity {
    /// Agents on this computer, as the window last reported them (the count Quit asks about: tray.rs).
    pub local_agents: u32,
    /// `thread.start` requests in flight (a copy being made).
    pub starting: u32,
    /// Publishes in flight: never interrupted.
    pub publishing: u32,
    /// Moves to the cloud in flight (`host.move`, sealing and activation): never interrupted.
    pub moving: u32,
    /// Hosting has a teammate's run here that hasn't ended.
    pub hosted_runs: bool,
}

impl Activity {
    /// Nothing would stop if the engine restarted now.
    pub fn quiet(&self) -> bool {
        self.local_agents == 0 && self.starting == 0 && self.publishing == 0 && self.moving == 0 && !self.hosted_runs
    }
}

/// At most this many automatic restarts in `AUTO_WINDOW`, so a reaper that can never start doesn't loop.
pub const AUTO_RESTARTS: usize = 2;
pub const AUTO_WINDOW: Duration = Duration::from_secs(600);

/// The automatic restarts of the last `AUTO_WINDOW`.
#[derive(Debug, Default)]
pub struct Budget(VecDeque<Instant>);

impl Budget {
    pub fn available(&mut self, now: Instant) -> bool {
        while self.0.front().is_some_and(|at| now.duration_since(*at) >= AUTO_WINDOW) {
            self.0.pop_front();
        }
        self.0.len() < AUTO_RESTARTS
    }

    pub fn record(&mut self, now: Instant) {
        self.0.push_back(now);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plan {
    /// The reaper runs (or the engine has none): nothing to do.
    Nothing,
    /// Restart now.
    Restart,
    /// Restart once nothing would stop: "waiting".
    Wait,
    /// The automatic restarts are spent: the person restarts it ("needed").
    GiveUp,
}

impl Plan {
    /// The word `EngineStatus.restart` carries for it.
    pub fn word(self) -> Option<&'static str> {
        match self {
            Plan::Wait => Some("waiting"),
            Plan::GiveUp => Some("needed"),
            Plan::Nothing | Plan::Restart => None,
        }
    }
}

pub fn plan(reaper: Reaper, activity: Activity, budget_available: bool) -> Plan {
    if !reaper.refuses_new_work() {
        Plan::Nothing
    } else if !budget_available {
        Plan::GiveUp
    } else if activity.quiet() {
        Plan::Restart
    } else {
        Plan::Wait
    }
}

/// Why the person's Restart engine can't run now: a Publish or a move to the cloud must never be interrupted. Agents
/// that work are no reason (they come back stopped, with Resume; the window asked first).
pub fn person_refusal(activity: Activity) -> Option<Failure> {
    if activity.publishing > 0 {
        Some(Failure::new(
            "publishInProgress",
            "A publish is running. Restart the engine when it finishes.",
        ))
    } else if activity.moving > 0 {
        Some(Failure::new(
            "moveInProgress",
            "A move to the cloud is running. Restart the engine when it finishes.",
        ))
    } else {
        None
    }
}

pub const REAPER_REFUSAL: &str = "childReaperUnavailable";

/// What a new agent, command or dev server gets while the reaper isn't running.
pub fn refusal() -> Failure {
    Failure::new(REAPER_REFUSAL, "The engine needs a restart before it can start new agents.")
}

/// The engine's own refusal (its word may arrive as the reason or inside its message) becomes the fixed one; any
/// other failure is unchanged.
pub fn normalize(failure: Failure) -> Failure {
    if failure.reason == REAPER_REFUSAL || failure.message.contains(REAPER_REFUSAL) {
        refusal()
    } else {
        failure
    }
}

/// Words a hosted run's `state` has once it has ended. Anything else, unknown words included, counts as running, so
/// an automatic restart never stops a run Vix Code can't read.
const HOSTED_ENDED: &[&str] = &[
    "readyForReview",
    "needsReview",
    "accepted",
    "undone",
    "undoConflict",
    "interrupted",
    "cancelled",
    "failed",
    "stoppedByGuard",
    "complete",
    "stopped",
];

/// Whether hosting has something to hand back: a teammate's run here, a held lease or a host request being answered.
/// An idle host (online or not) has nothing to drain; its lease expires as before.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn hosting_busy(state: &Value) -> bool {
    state["holdsWork"] == true || state["isAnswering"] == true || hosted_runs(state)
}

/// Whether hosting does something here that a restart would stop: a teammate's run at work, or a request being answered.
/// Narrower than `hosting_busy`: a result that waits for the team's answer (`holdsWork` for a day after each run) comes
/// back with the app.
pub(crate) fn hosting_at_work(state: &Value) -> bool {
    state["isAnswering"] == true || hosted_runs(state)
}

/// Whether hosting's last `host.state` lists a run that hasn't ended.
pub fn hosted_runs(state: &Value) -> bool {
    state["tasks"].as_array().is_some_and(|tasks| {
        tasks
            .iter()
            .any(|task| !task["state"].as_str().is_some_and(|word| HOSTED_ENDED.contains(&word)))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hello_names_the_reaper_and_an_engine_without_one_is_none() {
        assert_eq!(Reaper::from_hello(&json!({"reaper":"running"})), Reaper::Running);
        assert_eq!(Reaper::from_hello(&json!({"reaper":"unavailable"})), Reaper::Unavailable);
        assert_eq!(Reaper::from_hello(&json!({"reaper":"lost"})), Reaper::Lost);
        for hello in [
            json!({"protocol":1}),
            json!({"reaper":null}),
            json!({"reaper":"sideways"}),
            json!({"reaper":3}),
        ] {
            assert_eq!(Reaper::from_hello(&hello), Reaper::None, "{hello}");
        }
        assert!(!Reaper::None.refuses_new_work() && !Reaper::Running.refuses_new_work());
        assert!(Reaper::Unavailable.refuses_new_work() && Reaper::Lost.refuses_new_work());
        assert_eq!(
            [Reaper::None, Reaper::Running, Reaper::Unavailable, Reaper::Lost].map(Reaper::word),
            ["none", "running", "unavailable", "lost"]
        );
    }

    #[test]
    fn a_result_that_waits_for_an_answer_is_no_work_a_restart_would_stop() {
        for state in ["readyForReview", "accepted", "interrupted", "undoConflict", "failed"] {
            let waiting = json!({"holdsWork":true,"isAnswering":false,"tasks":[{"state":state}]});
            assert!(!hosting_at_work(&waiting) && hosting_busy(&waiting), "{state}");
        }
        for state in ["executing", "awaitingPermission", "publishing", "somethingNew"] {
            assert!(hosting_at_work(&json!({"tasks":[{"state":"accepted"},{"state":state}]})), "{state}");
        }
        assert!(hosting_at_work(&json!({"isAnswering":true})) && !hosting_at_work(&Value::Null));
    }

    #[test]
    fn a_restart_happens_only_when_nothing_would_stop() {
        let quiet = Activity::default();
        assert_eq!(plan(Reaper::Running, quiet, true), Plan::Nothing);
        assert_eq!(plan(Reaper::None, quiet, true), Plan::Nothing);
        assert_eq!(plan(Reaper::Lost, quiet, true), Plan::Restart);
        assert_eq!(plan(Reaper::Unavailable, quiet, true), Plan::Restart);
        let busy = [
            Activity { local_agents: 1, ..quiet },
            Activity { starting: 1, ..quiet },
            Activity { publishing: 1, ..quiet },
            Activity { moving: 1, ..quiet },
            Activity {
                hosted_runs: true,
                ..quiet
            },
        ];
        for activity in busy {
            assert_eq!(plan(Reaper::Lost, activity, true), Plan::Wait, "{activity:?}");
            assert_eq!(plan(Reaper::Running, activity, true), Plan::Nothing);
        }
        assert_eq!(plan(Reaper::Lost, quiet, false), Plan::GiveUp);
        assert_eq!(plan(Reaper::Lost, busy[0], false), Plan::GiveUp);
        assert_eq!(Plan::Wait.word(), Some("waiting"));
        assert_eq!(Plan::GiveUp.word(), Some("needed"));
        assert_eq!(Plan::Restart.word(), None);
    }

    #[test]
    fn two_automatic_restarts_in_ten_minutes_then_none_until_the_first_ages_out() {
        let mut budget = Budget::default();
        let start = Instant::now();
        assert!(budget.available(start));
        budget.record(start);
        assert!(budget.available(start + Duration::from_secs(60)));
        budget.record(start + Duration::from_secs(60));
        assert!(!budget.available(start + Duration::from_secs(120)));
        assert!(!budget.available(start + AUTO_WINDOW - Duration::from_secs(1)));
        assert!(budget.available(start + AUTO_WINDOW));
    }

    #[test]
    fn the_person_may_stop_agents_but_never_a_publish_or_a_move() {
        assert_eq!(person_refusal(Activity::default()), None);
        assert_eq!(
            person_refusal(Activity {
                local_agents: 3,
                starting: 1,
                hosted_runs: true,
                ..Default::default()
            }),
            None
        );
        let publishing = Activity {
            publishing: 1,
            ..Default::default()
        };
        assert_eq!(person_refusal(publishing).unwrap().reason, "publishInProgress");
        let moving = Activity {
            moving: 1,
            ..Default::default()
        };
        assert_eq!(person_refusal(moving).unwrap().reason, "moveInProgress");
    }

    #[test]
    fn the_engines_refusal_becomes_the_fixed_sentence() {
        let raw = Failure::new("engineError", "ProcessSupervisorError.childReaperUnavailable");
        assert_eq!(normalize(raw), refusal());
        assert_eq!(normalize(Failure::new(REAPER_REFUSAL, "raw words")), refusal());
        let other = Failure::new("threadNotFound", "That thread isn't available.");
        assert_eq!(normalize(other.clone()), other);
    }

    #[test]
    fn hosted_runs_count_until_they_end_and_unknown_states_count_as_running() {
        assert!(!hosted_runs(&json!({})));
        assert!(!hosted_runs(&json!({"tasks":[]})));
        assert!(!hosted_runs(&json!({"tasks":[{"state":"readyForReview"},{"state":"failed"}]})));
        assert!(hosted_runs(&json!({"tasks":[{"state":"readyForReview"},{"state":"executing"}]})));
        assert!(hosted_runs(&json!({"tasks":[{"state":"somethingNew"}]})));
        assert!(hosted_runs(&json!({"tasks":[{}]})));
    }
}
