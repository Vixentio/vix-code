//! Keeping this Mac awake for its agents (Settings › Hosting; the owner's decision of 2026-12-19).
//!
//! What macOS allows, and so what this does:
//! - **Lid open.** While hosting is on, agents run on this computer or a night shift is on (night.rs), Vix Code holds a `PreventUserIdleSystemSleep`
//!   power assertion, so the Mac doesn't fall asleep from idleness. No setting, no privilege: the display still
//!   sleeps, and closing the lid still sleeps the Mac (an assertion can't stop that).
//! - **Lid closed** (opt-in, off by default). Only system-wide `pmset -a disablesleep 1` keeps a Mac with its lid
//!   closed and no external display awake, and only root may set it. A launchd daemon does that one thing (`helper.rs`):
//!   the person approves it once in System Settings › General › Login Items. Vix Code asks it to keep the Mac awake only
//!   while the setting is on, the helper is approved, the Mac is **on power** (a closed Mac kept awake in a bag on
//!   battery gets hot and drains) and hosting is on or agents run, then for two more minutes so one run ending and the
//!   next starting don't let it sleep in between. Otherwise sleep is allowed again at once.
//! - **Restoring sleep** never depends on Vix Code behaving: the helper allows sleep again when Vix Code quits (here,
//!   `shutdown`), crashes (its connection drops), hangs (it stops renewing a 45-second lease), when the daemon stops,
//!   and when it starts (so after a reboot too).
//!
//! The webview reads the state, turns the setting on or off and opens Login Items; none of the three takes more than a
//! boolean. The helper is sent a boolean and nothing else.

#[cfg(target_os = "macos")]
mod macos;

pub mod helper;

#[cfg(test)]
mod tests;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{Emitter, Manager};

use crate::failure::Failure;
use crate::projects::Projects;

/// How often the app renews the helper's lease and reads the power source: well inside `helper::LEASE_SECONDS`.
pub(crate) const RENEW: Duration = Duration::from_secs(15);
/// After the last run ends (or hosting stops), the Mac stays awake this long before sleep is allowed again.
pub(crate) const GRACE_SECONDS: u64 = 120;

/// The helper's registration, as `SMAppService` reports it.
// Only macOS answers with a code; the tests read every state on any system.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Registration {
    NotRegistered,
    /// Registered and allowed: it answers.
    Ready,
    /// Registered, waiting for the person in System Settings › General › Login Items.
    NeedsApproval,
    /// Not a signed, installed Vix Code (a development build), or not a Mac.
    Unavailable,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl Registration {
    /// `SMAppServiceStatus`: 0 not registered, 1 enabled, 2 requires approval, 3 not found. Anything else: unavailable.
    pub(crate) fn from_code(code: isize) -> Self {
        match code {
            0 => Registration::NotRegistered,
            1 => Registration::Ready,
            2 => Registration::NeedsApproval,
            _ => Registration::Unavailable,
        }
    }
}

/// What the setting is doing now, in one word for the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Phase {
    /// The setting is off.
    Off,
    /// This build can't do it (not the signed, installed app).
    Unavailable,
    /// On, waiting for the person to allow the helper in Login Items.
    Approval,
    /// On; nothing to keep awake for right now (not hosting, no agents running).
    Waiting,
    /// On, but the Mac is on battery: it sleeps as usual.
    Battery,
    /// The helper confirms this Mac stays awake with the lid closed.
    On,
    /// It should be on, but the helper didn't confirm it: sleep is allowed, and Vix Code tries again.
    Problem,
}

impl Phase {
    pub(crate) fn word(self) -> &'static str {
        match self {
            Phase::Off => "off",
            Phase::Unavailable => "unavailable",
            Phase::Approval => "approval",
            Phase::Waiting => "waiting",
            Phase::Battery => "battery",
            Phase::On => "on",
            Phase::Problem => "problem",
        }
    }
}

/// The policy's inputs at one moment.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Inputs {
    pub(crate) enabled: bool,
    pub(crate) registration: Registration,
    pub(crate) on_ac: bool,
    pub(crate) hosting: bool,
    pub(crate) agents: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Decision {
    /// Hold the idle-sleep assertion (lid open).
    pub(crate) assertion: bool,
    /// Ask the helper to keep the Mac awake with the lid closed.
    pub(crate) keep_awake: bool,
    /// Hosting, agents running, or within the grace after them.
    pub(crate) busy: bool,
}

/// Pure: decides from the inputs and monotonic seconds.
#[derive(Default)]
pub(crate) struct Policy {
    last_active: Option<u64>,
}

impl Policy {
    pub(crate) fn decide(&mut self, inputs: &Inputs, now: u64) -> Decision {
        let active = inputs.hosting || inputs.agents > 0;
        if active {
            self.last_active = Some(now);
        }
        let busy = active || self.last_active.is_some_and(|at| now < at.saturating_add(GRACE_SECONDS));
        Decision {
            assertion: active,
            keep_awake: inputs.enabled && inputs.registration == Registration::Ready && inputs.on_ac && busy,
            busy,
        }
    }

    /// Quit, or the setting turned off: the next activity starts afresh, with no grace left over.
    pub(crate) fn reset(&mut self) {
        self.last_active = None;
    }
}

pub(crate) fn phase(inputs: &Inputs, decision: &Decision, confirmed: Option<bool>) -> Phase {
    if inputs.registration == Registration::Unavailable {
        return Phase::Unavailable;
    }
    if !inputs.enabled {
        return Phase::Off;
    }
    match inputs.registration {
        Registration::NotRegistered | Registration::NeedsApproval => Phase::Approval,
        _ if decision.keep_awake => {
            if confirmed == Some(true) {
                Phase::On
            } else {
                Phase::Problem
            }
        }
        _ if decision.busy && !inputs.on_ac => Phase::Battery,
        _ => Phase::Waiting,
    }
}

/// This Mac's power: its source, its lid and the idle-sleep assertion.
pub(crate) trait Hardware: Send + Sync {
    /// On AC power. Unknown reads as not: the safe answer, since it only ever stops the Mac staying awake.
    fn on_ac(&self) -> bool;
    fn lid_closed(&self) -> bool;
    /// Holds or releases the idle-sleep assertion; answers whether it's held now.
    fn prevent_idle_sleep(&self, on: bool) -> bool;
}

/// The privileged helper, seen from the app.
pub(crate) trait SleepHelper: Send + Sync {
    fn registration(&self) -> Registration;
    fn register(&self) -> Result<(), ()>;
    fn unregister(&self) -> Result<(), ()>;
    fn open_login_items(&self);
    /// The one message the helper takes: keep this Mac awake with the lid closed, or allow sleep. The answer is the
    /// helper's confirmed state, or `None` when it didn't answer (the connection is then dropped, which also allows
    /// sleep).
    fn keep_awake(&self, awake: bool) -> Option<bool>;
}

/// The person's setting, kept with this computer's hosting settings (`settings.json`).
pub(crate) trait Preference: Send + Sync {
    fn get(&self) -> bool;
    fn set(&self, on: bool) -> Result<(), Failure>;
}

impl Preference for Projects {
    fn get(&self) -> bool {
        self.host().awake_with_lid_closed()
    }

    fn set(&self, on: bool) -> Result<(), Failure> {
        self.update_host(|host| host.set_awake_with_lid_closed(on))
    }
}

/// What the window and the team are told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Report {
    pub(crate) phase: Phase,
    /// The helper confirms the Mac stays awake and its lid is closed: the one fact the team's host status shows.
    pub(crate) awake_with_lid_closed: bool,
}

impl Report {
    pub(crate) fn json(&self) -> Value {
        json!({ "state": self.phase.word() })
    }
}

struct Inner {
    policy: Policy,
    hosting: bool,
    agents: u32,
    holding: bool,
    /// The helper's last confirmed state; `None` before the first answer or after a failed one.
    confirmed: Option<bool>,
    report: Option<Report>,
    stopped: bool,
    /// A night shift is on (night.rs): it counts as hosting does, also between two of its requests.
    queue: bool,
}

type Listener = Box<dyn Fn(Report) + Send + Sync>;

/// Every method may wait on the helper (a few seconds at most): call them off the main thread and the async runtime.
pub struct Awake {
    hardware: Box<dyn Hardware>,
    helper: Box<dyn SleepHelper>,
    preference: Arc<dyn Preference>,
    clock: Box<dyn Fn() -> u64 + Send + Sync>,
    inner: Mutex<Inner>,
    listener: Mutex<Option<Listener>>,
}

fn unavailable() -> Failure {
    Failure::new(
        "awakeUnavailable",
        "Keeping this Mac awake with the lid closed works in the installed, signed Vix Code app.",
    )
}

impl Awake {
    pub(crate) fn new(
        hardware: Box<dyn Hardware>,
        helper: Box<dyn SleepHelper>,
        preference: Arc<dyn Preference>,
        clock: Box<dyn Fn() -> u64 + Send + Sync>,
    ) -> Self {
        Awake {
            hardware,
            helper,
            preference,
            clock,
            inner: Mutex::new(Inner {
                policy: Policy::default(),
                hosting: false,
                agents: 0,
                holding: false,
                confirmed: None,
                report: None,
                stopped: false,
                queue: false,
            }),
            listener: Mutex::new(None),
        }
    }

    /// Called with every change of the report (not on every renewal).
    pub(crate) fn listen(&self, listener: Listener) {
        *self.listener.lock().unwrap() = Some(listener);
    }

    /// At launch: a helper left keeping the Mac awake (a crash it hasn't noticed yet) is told to allow sleep.
    pub(crate) fn start(&self) {
        {
            let mut inner = self.inner.lock().unwrap();
            if self.helper.registration() == Registration::Ready {
                inner.confirmed = self.helper.keep_awake(false);
            }
        }
        self.evaluate(false);
    }

    /// Hosting and the agents running on this computer, as the window last reported them.
    pub(crate) fn activity(&self, hosting: bool, agents: u32) {
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.hosting == hosting && inner.agents == agents {
                return;
            }
            inner.hosting = hosting;
            inner.agents = agents;
        }
        self.evaluate(false);
    }

    /// A night shift turned on or off (night.rs).
    pub(crate) fn queue(&self, on: bool) {
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.queue == on {
                return;
            }
            inner.queue = on;
        }
        self.evaluate(false);
    }

    /// Every `RENEW`: renews the helper's lease while it keeps the Mac awake, and follows the power source.
    pub(crate) fn tick(&self) {
        self.evaluate(true);
    }

    pub(crate) fn state(&self) -> Value {
        if let Some(report) = self.inner.lock().unwrap().report {
            return report.json();
        }
        self.evaluate(false);
        self.inner
            .lock()
            .unwrap()
            .report
            .map(|r| r.json())
            .unwrap_or_else(|| json!({ "state": "off" }))
    }

    /// The switch. On registers the helper (macOS then asks the person to allow it); off allows sleep at once and
    /// removes the helper from Login Items.
    pub(crate) fn set(&self, on: bool) -> Result<Value, Failure> {
        let registration = self.helper.registration();
        if on {
            if registration == Registration::Unavailable {
                return Err(unavailable());
            }
            if registration == Registration::NotRegistered && self.helper.register().is_err() {
                return Err(Failure::new(
                    "awakeHelperFailed",
                    "Vix Code couldn't add its sleep helper. Try again, or allow Vix Code in System Settings › General › Login Items.",
                ));
            }
            self.preference.set(true)?;
        } else {
            self.preference.set(false)?;
            {
                let mut inner = self.inner.lock().unwrap();
                inner.policy.reset();
                if registration == Registration::Ready && inner.confirmed != Some(false) {
                    inner.confirmed = self.helper.keep_awake(false);
                }
            }
            if matches!(registration, Registration::Ready | Registration::NeedsApproval) {
                // Removing it stops the daemon, and a stopping daemon allows sleep. A failure leaves an idle helper.
                let _ = self.helper.unregister();
            }
        }
        self.evaluate(false);
        Ok(self.state())
    }

    /// System Settings › General › Login Items. With the setting on and the helper removed there meanwhile, it's
    /// added again first, so there is something to allow.
    pub(crate) fn open_login_items(&self) {
        if self.preference.get() && self.helper.registration() == Registration::NotRegistered {
            let _ = self.helper.register();
        }
        self.helper.open_login_items();
        self.evaluate(false);
    }

    /// Every exit path: sleep is allowed and the assertion released before Vix Code goes. Nothing re-engages after.
    pub(crate) fn shutdown(&self) {
        let report = {
            let mut inner = self.inner.lock().unwrap();
            inner.stopped = true;
            inner.policy.reset();
            if inner.confirmed != Some(false) && self.helper.registration() == Registration::Ready {
                inner.confirmed = self.helper.keep_awake(false);
            }
            if inner.holding {
                inner.holding = self.hardware.prevent_idle_sleep(false);
            }
            let report = Report {
                phase: if self.preference.get() { Phase::Waiting } else { Phase::Off },
                awake_with_lid_closed: false,
            };
            (inner.report != Some(report)).then(|| {
                inner.report = Some(report);
                report
            })
        };
        if let Some(report) = report {
            self.tell(report);
        }
    }

    fn evaluate(&self, renew: bool) {
        let report = {
            let mut inner = self.inner.lock().unwrap();
            if inner.stopped {
                return;
            }
            let inputs = Inputs {
                enabled: self.preference.get(),
                registration: self.helper.registration(),
                on_ac: self.hardware.on_ac(),
                hosting: inner.hosting || inner.queue,
                agents: inner.agents,
            };
            let now = (self.clock)();
            let decision = inner.policy.decide(&inputs, now);
            if decision.assertion != inner.holding {
                inner.holding = self.hardware.prevent_idle_sleep(decision.assertion);
            }
            if decision.keep_awake {
                if renew || inner.confirmed != Some(true) {
                    inner.confirmed = self.helper.keep_awake(true);
                }
            } else if inputs.registration == Registration::Ready && inner.confirmed != Some(false) {
                // Also retries a restore that failed. A helper that isn't Ready can't be reached; it allows sleep on
                // its own when its lease lapses or the daemon stops.
                inner.confirmed = self.helper.keep_awake(false);
            }
            let report = Report {
                phase: phase(&inputs, &decision, inner.confirmed),
                awake_with_lid_closed: inner.confirmed == Some(true) && self.hardware.lid_closed(),
            };
            (inner.report != Some(report)).then(|| {
                inner.report = Some(report);
                report
            })
        };
        if let Some(report) = report {
            self.tell(report);
        }
    }

    fn tell(&self, report: Report) {
        if let Some(listener) = self.listener.lock().unwrap().as_ref() {
            listener(report);
        }
    }
}

/// The real Mac: IOKit, ServiceManagement and the helper's XPC service. Elsewhere: no assertion and no helper, so
/// the setting reads as unavailable.
pub(crate) fn for_this_computer(preference: Arc<dyn Preference>) -> Awake {
    let started = std::time::Instant::now();
    let clock = Box::new(move || started.elapsed().as_secs());
    #[cfg(target_os = "macos")]
    {
        Awake::new(
            Box::new(macos::Power::default()),
            Box::new(macos::Helper::default()),
            preference,
            clock,
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        Awake::new(Box::new(Elsewhere), Box::new(Elsewhere), preference, clock)
    }
}

#[cfg(not(target_os = "macos"))]
struct Elsewhere;

#[cfg(not(target_os = "macos"))]
impl Hardware for Elsewhere {
    fn on_ac(&self) -> bool {
        false
    }
    fn lid_closed(&self) -> bool {
        false
    }
    fn prevent_idle_sleep(&self, _on: bool) -> bool {
        false
    }
}

#[cfg(not(target_os = "macos"))]
impl SleepHelper for Elsewhere {
    fn registration(&self) -> Registration {
        Registration::Unavailable
    }
    fn register(&self) -> Result<(), ()> {
        Err(())
    }
    fn unregister(&self) -> Result<(), ()> {
        Err(())
    }
    fn open_login_items(&self) {}
    fn keep_awake(&self, _awake: bool) -> Option<bool> {
        None
    }
}

/// Wires the controller into the app: the window hears `power://state`, the team hears whether the Mac is awake with
/// its lid closed (through hosting's next configuration), and the lease is renewed every `RENEW`.
pub(crate) fn install(app: &tauri::AppHandle, awake: Arc<Awake>, host: Arc<crate::host::Host>) {
    let handle = app.clone();
    let host = Arc::downgrade(&host);
    awake.listen(Box::new(move |report| {
        let _ = handle.emit("power://state", report.json());
        if let Some(host) = host.upgrade() {
            tauri::async_runtime::spawn(async move { host.set_awake_with_lid_closed(report.awake_with_lid_closed).await });
        }
    }));
    app.manage(awake.clone());
    let weak = Arc::downgrade(&awake);
    tauri::async_runtime::spawn(async move {
        if let Some(awake) = weak.upgrade() {
            let _ = tauri::async_runtime::spawn_blocking(move || awake.start()).await;
        }
        loop {
            tokio::time::sleep(RENEW).await;
            let Some(awake) = weak.upgrade() else { break };
            let _ = tauri::async_runtime::spawn_blocking(move || awake.tick()).await;
        }
    });
}

/// The window's report of hosting and agents on this computer (tray.rs), handed on without waiting.
pub(crate) fn activity(app: &tauri::AppHandle, hosting: bool, agents: u32) {
    if let Some(awake) = app.try_state::<Arc<Awake>>() {
        let awake = awake.inner().clone();
        tauri::async_runtime::spawn_blocking(move || awake.activity(hosting, agents));
    }
}

/// A night shift's queue is on or off, handed on without waiting.
pub(crate) fn queue(app: &tauri::AppHandle, on: bool) {
    if let Some(awake) = app.try_state::<Arc<Awake>>() {
        let awake = awake.inner().clone();
        tauri::async_runtime::spawn_blocking(move || awake.queue(on));
    }
}

fn internal() -> Failure {
    Failure::new("internal", "Something went wrong.")
}

/// `{ state }`: off, unavailable, approval, waiting, battery, on or problem.
#[tauri::command]
pub async fn power_state(awake: tauri::State<'_, Arc<Awake>>) -> Result<Value, Failure> {
    let awake = awake.inner().clone();
    tauri::async_runtime::spawn_blocking(move || awake.state())
        .await
        .map_err(|_| internal())
}

#[tauri::command]
pub async fn power_set(awake: tauri::State<'_, Arc<Awake>>, on: bool) -> Result<Value, Failure> {
    let awake = awake.inner().clone();
    tauri::async_runtime::spawn_blocking(move || awake.set(on))
        .await
        .map_err(|_| internal())?
}

/// System Settings › General › Login Items, where the person allows the helper.
#[tauri::command]
pub async fn power_open_login_items(awake: tauri::State<'_, Arc<Awake>>) -> Result<(), Failure> {
    let awake = awake.inner().clone();
    tauri::async_runtime::spawn_blocking(move || awake.open_login_items())
        .await
        .map_err(|_| internal())
}
