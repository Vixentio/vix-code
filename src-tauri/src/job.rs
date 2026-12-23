//! Windows only: a job object that ends the engine and everything it started together. The engine has no child reaper
//! on Windows (docs/security-notes.md › Engine health), so the engine's process joins a job with
//! `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` right after it's spawned; every process it starts later joins the same job
//! (breakaway isn't allowed). The job's one handle lives in the `Sidecar` guard (engine.rs): when the guard drops (a
//! restart, quit) or Vix Code itself dies and Windows closes its handles, every process in the job is ended.

use std::io;
use std::os::windows::io::RawHandle;

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
    JOBOBJECT_BASIC_LIMIT_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

/// One job object, closed exactly once (on drop).
pub struct Job(HANDLE);

// The handle is an owned kernel handle; the job functions may be called from any thread.
unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Job {
    /// An anonymous job whose processes all end when its last handle closes. The handle isn't inheritable, so no
    /// process in the job holds it open.
    pub fn new() -> io::Result<Self> {
        // SAFETY: no security attributes (default, not inheritable) and no name; the result is checked before use.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Job(handle);
        let limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
            BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION {
                LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                ..Default::default()
            },
            ..Default::default()
        };
        // SAFETY: `limits` is a valid JOBOBJECT_EXTENDED_LIMIT_INFORMATION of the size passed, alive for the call.
        let set = unsafe {
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if set == 0 {
            // `job` drops here and closes the handle.
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }

    /// Puts a running process (the engine, before it was asked anything) in the job.
    ///
    /// # Safety
    ///
    /// `process` must be an open handle to a process, alive for the call (a `Child`'s own handle while it's held).
    pub unsafe fn assign(&self, process: RawHandle) -> io::Result<()> {
        // SAFETY: the caller keeps `process` open for the call; the job's handle is open until drop.
        if unsafe { AssignProcessToJobObject(self.0, process) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Ends every process in the job now (the engine's own kill path); the handle stays open until drop.
    pub fn terminate(&self) {
        // SAFETY: the handle is open until drop. A job that's already empty is no error worth reporting.
        unsafe {
            TerminateJobObject(self.0, 1);
        }
    }

    /// The ids of the processes in the job now (tests).
    #[cfg(test)]
    pub fn process_ids(&self) -> Vec<u32> {
        use windows_sys::Win32::System::JobObjects::{JobObjectBasicProcessIdList, QueryInformationJobObject};
        // JOBOBJECT_BASIC_PROCESS_ID_LIST: two u32 counts, then the ids as pointer-sized values.
        let mut buffer = vec![0usize; 2 + 64];
        // SAFETY: the buffer is writable for its whole length, which is passed in bytes.
        let ok = unsafe {
            QueryInformationJobObject(
                self.0,
                JobObjectBasicProcessIdList,
                buffer.as_mut_ptr().cast(),
                (buffer.len() * std::mem::size_of::<usize>()) as u32,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Vec::new();
        }
        // SAFETY: the first u32 pair is NumberOfAssignedProcesses and NumberOfProcessIdsInList.
        let counts = unsafe { *(buffer.as_ptr() as *const [u32; 2]) };
        // The list starts after the two u32 counts, which take one usize on 64-bit Windows and two on 32-bit.
        let start = 8 / std::mem::size_of::<usize>();
        let listed = (counts[1] as usize).min(buffer.len() - start);
        buffer[start..start + listed].iter().map(|&id| id as u32).collect()
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: the handle was opened in `new` and is closed only here. With KILL_ON_JOB_CLOSE this ends every
        // process still in the job.
        unsafe {
            CloseHandle(self.0);
        }
    }
}

/// For tests: a process the test didn't start itself (the engine's grandchild), watched by its id.
#[cfg(test)]
pub(crate) mod testing {
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

    /// A handle to wait on, closed once.
    pub(crate) struct Watched(HANDLE);

    impl Watched {
        pub(crate) fn open(id: u32) -> Option<Self> {
            // SAFETY: SYNCHRONIZE only; the result is checked.
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, id) };
            (!handle.is_null()).then_some(Watched(handle))
        }

        pub(crate) fn ended_within(&self, limit: Duration) -> bool {
            // SAFETY: the handle is open until drop.
            unsafe { WaitForSingleObject(self.0, limit.as_millis() as u32) == WAIT_OBJECT_0 }
        }
    }

    impl Drop for Watched {
        fn drop(&mut self) {
            // SAFETY: opened in `open`, closed only here.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::Watched;
    use super::*;
    use std::os::windows::io::AsRawHandle;
    use std::process::{Command, Stdio};
    use std::time::Duration;

    /// Closing the job's last handle (what happens to it when Vix Code dies) ends the child and its grandchild,
    /// without a `terminate` first.
    #[test]
    fn closing_the_job_ends_the_child_and_its_grandchild() {
        let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let ping = format!(r"{system}\System32\PING.EXE");
        let job = Job::new().unwrap();
        let mut child = Command::new(format!(r"{system}\System32\cmd.exe"))
            .args(["/d", "/c", &ping, "-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        // SAFETY: `child` holds its handle open.
        unsafe { job.assign(child.as_raw_handle()) }.unwrap();
        let mut ids = Vec::new();
        for _ in 0..100 {
            ids = job.process_ids();
            if ids.len() >= 2 {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(ids.len() >= 2, "the grandchild joined the job: {ids:?}");
        let watched: Vec<Watched> = ids.iter().filter_map(|&id| Watched::open(id)).collect();
        assert_eq!(watched.len(), ids.len());
        drop(job);
        for process in &watched {
            assert!(process.ended_within(Duration::from_secs(5)));
        }
        assert!(child.try_wait().unwrap().is_some());
    }
}
