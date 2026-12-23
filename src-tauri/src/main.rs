// Hides the console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Vix Code never runs as root. Started as root, this binary is only the sleep helper launchd runs
    // (src/power/helper.rs), and it hands over before anything of the app starts; any other root start exits.
    #[cfg(target_os = "macos")]
    // SAFETY: geteuid has no preconditions.
    if unsafe { libc::geteuid() } == 0 {
        vix_code_lib::power::helper::run_as_root();
    }
    vix_code_lib::run()
}
