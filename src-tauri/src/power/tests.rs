use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use super::helper::{self, parse_request, pmset_arguments, Field, Lease, LEASE_SECONDS};
use super::*;

#[derive(Default)]
struct FakeHardware {
    ac: AtomicBool,
    lid: AtomicBool,
    holding: AtomicBool,
}

impl Hardware for Arc<FakeHardware> {
    fn on_ac(&self) -> bool {
        self.ac.load(Ordering::SeqCst)
    }
    fn lid_closed(&self) -> bool {
        self.lid.load(Ordering::SeqCst)
    }
    fn prevent_idle_sleep(&self, on: bool) -> bool {
        self.holding.store(on, Ordering::SeqCst);
        on
    }
}

/// The helper as the app sees it. Its one message is recorded as what it is: a boolean.
struct FakeHelper {
    registration: Mutex<Registration>,
    /// What a registration leads to: allowed already, or waiting for the person.
    registers_as: Registration,
    answers: AtomicBool,
    sent: Mutex<Vec<bool>>,
    registered: Mutex<Vec<bool>>,
    opened: AtomicBool,
}

impl FakeHelper {
    fn new(registration: Registration) -> Arc<Self> {
        Arc::new(FakeHelper {
            registration: Mutex::new(registration),
            registers_as: Registration::NeedsApproval,
            answers: AtomicBool::new(true),
            sent: Mutex::default(),
            registered: Mutex::default(),
            opened: AtomicBool::new(false),
        })
    }
    fn sent(&self) -> Vec<bool> {
        self.sent.lock().unwrap().clone()
    }
}

impl SleepHelper for Arc<FakeHelper> {
    fn registration(&self) -> Registration {
        *self.registration.lock().unwrap()
    }
    fn register(&self) -> Result<(), ()> {
        self.registered.lock().unwrap().push(true);
        *self.registration.lock().unwrap() = self.registers_as;
        Ok(())
    }
    fn unregister(&self) -> Result<(), ()> {
        self.registered.lock().unwrap().push(false);
        *self.registration.lock().unwrap() = Registration::NotRegistered;
        Ok(())
    }
    fn open_login_items(&self) {
        self.opened.store(true, Ordering::SeqCst);
    }
    fn keep_awake(&self, awake: bool) -> Option<bool> {
        self.sent.lock().unwrap().push(awake);
        self.answers.load(Ordering::SeqCst).then_some(awake)
    }
}

#[derive(Default)]
struct FakePreference(Mutex<bool>);

impl Preference for FakePreference {
    fn get(&self) -> bool {
        *self.0.lock().unwrap()
    }
    fn set(&self, on: bool) -> Result<(), Failure> {
        *self.0.lock().unwrap() = on;
        Ok(())
    }
}

struct Rig {
    awake: Awake,
    hardware: Arc<FakeHardware>,
    helper: Arc<FakeHelper>,
    preference: Arc<FakePreference>,
    clock: Arc<AtomicU64>,
    reports: Arc<Mutex<Vec<Report>>>,
}

impl Rig {
    fn new(registration: Registration, enabled: bool) -> Self {
        let hardware = Arc::new(FakeHardware::default());
        hardware.ac.store(true, Ordering::SeqCst);
        let helper = FakeHelper::new(registration);
        let preference = Arc::new(FakePreference(Mutex::new(enabled)));
        let clock = Arc::new(AtomicU64::new(1000));
        let time = clock.clone();
        let awake = Awake::new(
            Box::new(hardware.clone()),
            Box::new(helper.clone()),
            preference.clone(),
            Box::new(move || time.load(Ordering::SeqCst)),
        );
        let reports = Arc::new(Mutex::new(Vec::new()));
        let log = reports.clone();
        awake.listen(Box::new(move |report| log.lock().unwrap().push(report)));
        Rig {
            awake,
            hardware,
            helper,
            preference,
            clock,
            reports,
        }
    }

    /// Allowed and on, on power, and engaged: hosting is on.
    fn engaged() -> Self {
        let rig = Rig::new(Registration::Ready, true);
        rig.awake.activity(true, 0);
        assert_eq!(rig.phase(), "on");
        rig
    }

    fn phase(&self) -> String {
        self.awake.state()["state"].as_str().unwrap().to_string()
    }

    fn later(&self, seconds: u64) {
        self.clock.fetch_add(seconds, Ordering::SeqCst);
    }
}

#[test]
fn the_setting_is_off_by_default_and_never_reaches_the_helper() {
    assert!(!crate::host::HostSettings::default().awake_with_lid_closed());
    let rig = Rig::new(Registration::NotRegistered, false);
    rig.awake.start();
    rig.awake.activity(true, 3);
    rig.awake.tick();
    assert_eq!(rig.phase(), "off");
    assert!(rig.helper.sent().is_empty());
    assert!(rig.helper.registered.lock().unwrap().is_empty());
    // The lid-open part needs no setting: hosting or agents hold the idle-sleep assertion.
    assert!(rig.hardware.holding.load(Ordering::SeqCst));
    rig.awake.activity(false, 0);
    assert!(!rig.hardware.holding.load(Ordering::SeqCst));
}

#[test]
fn turning_it_on_registers_the_helper_and_waits_for_the_persons_approval() {
    let rig = Rig::new(Registration::NotRegistered, false);
    assert_eq!(rig.awake.set(true).unwrap()["state"], "approval");
    assert_eq!(*rig.helper.registered.lock().unwrap(), vec![true]);
    assert!(rig.preference.get());
    rig.awake.activity(true, 1);
    assert!(rig.helper.sent().is_empty(), "nothing is asked of a helper that isn't allowed yet");
    rig.awake.open_login_items();
    assert!(rig.helper.opened.load(Ordering::SeqCst));
    // Allowed in System Settings: the next renewal keeps the Mac awake.
    *rig.helper.registration.lock().unwrap() = Registration::Ready;
    rig.awake.tick();
    assert_eq!(rig.phase(), "on");
    assert_eq!(rig.helper.sent(), vec![true]);
}

#[test]
fn a_build_that_cant_do_it_says_so_and_stays_off() {
    let rig = Rig::new(Registration::Unavailable, false);
    assert_eq!(rig.awake.set(true).unwrap_err().reason, "awakeUnavailable");
    assert!(!rig.preference.get());
    assert_eq!(rig.phase(), "unavailable");
    assert!(rig.helper.registered.lock().unwrap().is_empty());
}

#[test]
fn it_keeps_the_mac_awake_only_on_power_while_hosting_or_running_and_renews_the_lease() {
    let rig = Rig::new(Registration::Ready, true);
    rig.awake.activity(false, 0);
    assert_eq!(rig.phase(), "waiting");
    assert_eq!(rig.helper.sent(), vec![false]);
    rig.awake.activity(false, 2);
    assert_eq!(rig.phase(), "on");
    rig.awake.tick();
    rig.awake.tick();
    assert_eq!(rig.helper.sent(), vec![false, true, true, true], "each tick renews the lease");
    // Unplugged: sleep is allowed at once, and the person sees why.
    rig.hardware.ac.store(false, Ordering::SeqCst);
    rig.awake.tick();
    assert_eq!(rig.phase(), "battery");
    assert_eq!(rig.helper.sent().last(), Some(&false));
    rig.hardware.ac.store(true, Ordering::SeqCst);
    rig.awake.tick();
    assert_eq!(rig.phase(), "on");
}

#[test]
fn it_turns_off_when_hosting_stops_after_a_short_grace() {
    let rig = Rig::engaged();
    rig.awake.activity(false, 0);
    assert_eq!(
        rig.phase(),
        "on",
        "a run ending and the next starting don't let it sleep in between"
    );
    assert!(
        !rig.hardware.holding.load(Ordering::SeqCst),
        "the idle assertion follows activity alone"
    );
    rig.later(GRACE_SECONDS);
    rig.awake.tick();
    assert_eq!(rig.phase(), "waiting");
    assert_eq!(rig.helper.sent().last(), Some(&false));
    let sent = rig.helper.sent().len();
    rig.awake.tick();
    assert_eq!(rig.helper.sent().len(), sent, "nothing more is sent while sleep is allowed");
}

#[test]
fn it_allows_sleep_on_quit_and_never_again_after() {
    let rig = Rig::engaged();
    rig.awake.shutdown();
    assert_eq!(rig.helper.sent().last(), Some(&false));
    assert!(!rig.hardware.holding.load(Ordering::SeqCst));
    rig.awake.activity(true, 4);
    rig.awake.tick();
    assert_eq!(rig.helper.sent().last(), Some(&false));
    assert!(!rig.hardware.holding.load(Ordering::SeqCst));
}

#[test]
fn at_launch_a_helper_left_keeping_the_mac_awake_is_told_to_allow_sleep() {
    let rig = Rig::new(Registration::Ready, true);
    rig.awake.start();
    assert_eq!(rig.helper.sent(), vec![false]);
    assert_eq!(rig.phase(), "waiting");
}

#[test]
fn turning_it_off_allows_sleep_and_removes_the_helper() {
    let rig = Rig::engaged();
    assert_eq!(rig.awake.set(false).unwrap()["state"], "off");
    assert_eq!(rig.helper.sent().last(), Some(&false));
    assert_eq!(*rig.helper.registered.lock().unwrap(), vec![false]);
    assert!(!rig.preference.get());
    rig.awake.tick();
    assert_eq!(rig.phase(), "off");
}

#[test]
fn a_helper_that_doesnt_answer_reads_as_a_problem_and_is_tried_again() {
    let rig = Rig::new(Registration::Ready, true);
    rig.helper.answers.store(false, Ordering::SeqCst);
    rig.awake.activity(true, 0);
    assert_eq!(rig.phase(), "problem");
    rig.helper.answers.store(true, Ordering::SeqCst);
    rig.awake.tick();
    assert_eq!(rig.phase(), "on");
    // A restore that wasn't confirmed is sent again until it is.
    rig.helper.answers.store(false, Ordering::SeqCst);
    rig.awake.activity(false, 0);
    rig.later(GRACE_SECONDS);
    rig.awake.tick();
    let before = rig.helper.sent().len();
    rig.helper.answers.store(true, Ordering::SeqCst);
    rig.awake.tick();
    assert_eq!(rig.helper.sent()[before..], [false]);
    rig.awake.tick();
    assert_eq!(rig.helper.sent().len(), before + 1);
}

#[test]
fn the_team_hears_awake_with_the_lid_closed_only_when_the_helper_confirms_it_and_the_lid_is_closed() {
    let rig = Rig::new(Registration::Ready, true);
    rig.hardware.lid.store(true, Ordering::SeqCst);
    rig.awake.tick();
    rig.awake.activity(true, 0);
    rig.hardware.lid.store(false, Ordering::SeqCst);
    rig.awake.tick();
    let told: Vec<(&str, bool)> = rig
        .reports
        .lock()
        .unwrap()
        .iter()
        .map(|r| (r.phase.word(), r.awake_with_lid_closed))
        .collect();
    assert_eq!(told, vec![("waiting", false), ("on", true), ("on", false)]);
    // Renewals that change nothing tell nobody.
    rig.awake.tick();
    assert_eq!(rig.reports.lock().unwrap().len(), 3);
}

#[test]
fn registration_follows_sm_app_service_status_codes() {
    assert_eq!(Registration::from_code(0), Registration::NotRegistered);
    assert_eq!(Registration::from_code(1), Registration::Ready);
    assert_eq!(Registration::from_code(2), Registration::NeedsApproval);
    assert_eq!(Registration::from_code(3), Registration::Unavailable);
    assert_eq!(Registration::from_code(-1), Registration::Unavailable);
}

// MARK: The helper's side

fn recorder(log: &mut Vec<bool>, works: bool) -> impl FnMut(bool) -> bool + '_ {
    move |awake| {
        log.push(awake);
        works
    }
}

#[test]
fn a_request_is_exactly_one_boolean_and_nothing_else() {
    assert_eq!(parse_request(1, Some(Field::Bool(true))), Some(true));
    assert_eq!(parse_request(1, Some(Field::Bool(false))), Some(false));
    // A string (a path, a command), another key beside it, or nothing at all is refused.
    assert_eq!(parse_request(1, Some(Field::Other)), None);
    assert_eq!(parse_request(2, Some(Field::Bool(true))), None);
    assert_eq!(parse_request(1, None), None);
    assert_eq!(parse_request(0, None), None);
}

#[test]
fn the_helper_runs_one_fixed_command_by_its_absolute_path() {
    assert_eq!(helper::PMSET, "/usr/bin/pmset");
    assert_eq!(pmset_arguments(true), ["-a", "disablesleep", "1"]);
    assert_eq!(pmset_arguments(false), ["-a", "disablesleep", "0"]);
}

#[test]
fn the_lease_sets_once_renews_quietly_and_allows_sleep_when_it_lapses() {
    let mut log = Vec::new();
    let mut lease = Lease::default();
    assert!(lease.request(7, true, 0, &mut recorder(&mut log, true)));
    assert!(lease.request(7, true, 10, &mut recorder(&mut log, true)));
    lease.tick(10 + LEASE_SECONDS - 1, &mut recorder(&mut log, true));
    assert_eq!(log, vec![true]);
    assert!(lease.applied());
    lease.tick(10 + LEASE_SECONDS, &mut recorder(&mut log, true));
    assert_eq!(log, vec![true, false]);
    assert!(!lease.applied());
}

#[test]
fn the_lease_ends_with_its_connection_and_allowing_sleep_is_always_written() {
    let mut log = Vec::new();
    let mut lease = Lease::default();
    // At start, believed off already: written anyway (a reboot may have left it on).
    lease.release(&mut recorder(&mut log, true));
    lease.request(1, true, 0, &mut recorder(&mut log, true));
    lease.disconnected(2, &mut recorder(&mut log, true));
    assert!(lease.applied(), "another connection going doesn't end this one's lease");
    lease.disconnected(1, &mut recorder(&mut log, true));
    assert_eq!(log, vec![false, true, false]);
    assert!(!lease.applied());
}

#[test]
fn a_failed_restore_is_retried_until_it_works() {
    let mut log = Vec::new();
    let mut lease = Lease::default();
    lease.request(1, true, 0, &mut recorder(&mut log, true));
    assert!(!lease.request(1, false, 1, &mut recorder(&mut log, false)));
    assert!(lease.applied());
    lease.tick(2, &mut recorder(&mut log, false));
    lease.tick(3, &mut recorder(&mut log, true));
    lease.tick(4, &mut recorder(&mut log, true));
    assert_eq!(log, vec![true, false, false, false]);
    assert!(!lease.applied());
}

#[test]
fn the_daemon_plist_runs_this_app_in_helper_mode_and_ships_where_sm_app_service_looks() {
    let plist = include_str!("../../power/ai.vixentio.code.power.plist");
    assert!(plist.contains(&format!("<key>Label</key><string>{}</string>", helper::SERVICE)));
    assert!(plist.contains(&format!("<key>{}</key><true/>", helper::SERVICE)));
    assert!(plist.contains("<key>BundleProgram</key><string>Contents/MacOS/vix-code</string>"));
    assert!(plist.contains(&format!("<string>{}</string>", helper::ARGUMENT)));
    assert!(plist.contains("<key>RunAtLoad</key><true/>"), "it allows sleep at boot");
    let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    assert_eq!(
        config["bundle"]["macOS"]["files"][format!("Library/LaunchDaemons/{}", helper::PLIST)],
        "power/ai.vixentio.code.power.plist"
    );
    // Both ends require this app's own identifier, signed by Vixentio's team.
    let identifier = config["identifier"].as_str().unwrap();
    assert!(helper::REQUIREMENT.contains(&format!("identifier \"{identifier}\"")));
    assert!(helper::REQUIREMENT.contains("W49S3K9V48"));
}

#[test]
fn a_night_shift_keeps_the_mac_awake_between_its_requests_and_lets_go_when_it_ends() {
    let rig = Rig::new(Registration::Ready, true);
    rig.awake.queue(true);
    assert!(
        rig.hardware.holding.load(Ordering::SeqCst),
        "waiting for its start time, no agent runs yet"
    );
    assert_eq!(rig.phase(), "on");
    rig.awake.activity(false, 2);
    rig.awake.activity(false, 0);
    assert!(rig.hardware.holding.load(Ordering::SeqCst));
    rig.awake.queue(false);
    assert!(!rig.hardware.holding.load(Ordering::SeqCst));
    rig.clock.fetch_add(GRACE_SECONDS, Ordering::SeqCst);
    rig.awake.tick();
    assert_eq!(rig.phase(), "waiting");
}
