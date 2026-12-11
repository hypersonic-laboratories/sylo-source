//! The rig's life: it enters its root (`root`), makes its host, door, keys and session, writes its pidfile, and ends at `--hours`, at a SIGTERM (which
//! ends the harness's runs first) or never otherwise. Options: `--user <name>` (default `dev-bench`), `--port <n>` (the door's, default 47110),
//! `--pool-port <n>` (Claude Unlimited's, default 4317), `--hours <n>` (default 4) and `--computer <name>` (the name it gives its computer, default the Mac's own).

use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tauri::Manager;

use super::door::{self, Door};
use super::root::Root;
use super::session::{POOL_PORT, RigSession};
use super::{consent, keys};
use crate::hands::macos::{Seams, SecretsFrom, connect_with, open_with};
use crate::native::Native;

const DOOR_PORT: u16 = 47110;

static TERMINATED: AtomicBool = AtomicBool::new(false);

extern "C" fn on_terminate(_: libc::c_int) {
    TERMINATED.store(true, Ordering::SeqCst);
}

#[allow(unsafe_code, reason = "a signal handler is a C call")]
fn handle_terminate() {
    // SAFETY: the handler only stores into an atomic, which is async-signal-safe, and it outlives the process.
    unsafe {
        libc::signal(libc::SIGTERM, on_terminate as extern "C" fn(libc::c_int) as libc::sighandler_t);
        libc::signal(libc::SIGINT, on_terminate as extern "C" fn(libc::c_int) as libc::sighandler_t);
    }
}

// The system's random numbers, for the door's secret.
#[allow(unsafe_code, reason = "the system's random numbers are a C call")]
fn random(bytes: &mut [u8]) {
    // SAFETY: fills exactly `bytes`, which outlives the call. arc4random_buf never fails.
    unsafe { libc::arc4random_buf(bytes.as_mut_ptr().cast::<libc::c_void>(), bytes.len()) };
}

fn option<T: std::str::FromStr>(args: &[String], name: &str, default: T) -> T {
    args.iter().position(|arg| arg == name).and_then(|at| args.get(at + 1)).and_then(|value| value.parse().ok()).unwrap_or(default)
}

// A file only this person reads, made new.
fn private(path: &Path, contents: &str) -> std::io::Result<()> {
    let _ = std::fs::remove_file(path);
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    file.write_all(contents.as_bytes())
}

// What the driver checks before it signals this process: its pid, when it started (as `ps` says) and the program it is.
fn pidfile(root: &Root) -> std::io::Result<()> {
    let pid = std::process::id();
    let started = std::process::Command::new("/bin/ps")
        .args(["-o", "lstart=", "-p", &pid.to_string()])
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .unwrap_or_default();
    let exe = std::env::current_exe().ok().and_then(|exe| std::fs::canonicalize(exe).ok()).map(|exe| exe.to_string_lossy().into_owned()).unwrap_or_default();
    private(&root.base.join("rig.pid"), &serde_json::json!({"pid": pid, "started": started, "exe": exe}).to_string())
}

/// Runs the rig until it ends; the process's exit code.
pub fn run(args: Vec<String>) -> i32 {
    let root = match Root::enter(&args) {
        Ok(root) => Arc::new(root),
        Err(line) => {
            eprintln!("{line}");
            return 2;
        }
    };
    let (port, pool, hours) = (option(&args, "--port", DOOR_PORT), option(&args, "--pool-port", POOL_PORT), option(&args, "--hours", 4u64));
    if let Some(name) = args.iter().position(|arg| arg == "--computer").and_then(|at| args.get(at + 1)) {
        crate::hands::macos::name::named_as(name);
    }
    let session = match RigSession::open(&root.home.join(".claude"), pool) {
        Ok(session) => session,
        Err(line) => {
            eprintln!("{line}");
            return 2;
        }
    };
    let mut secret = [0u8; 32];
    random(&mut secret);
    let secret: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
    if private(&root.base.join("door.secret"), &secret).is_err() || pidfile(&root).is_err() {
        eprintln!("the code rig did not start: no files to keep its secret and its pid in");
        return 2;
    }
    handle_terminate();
    let native = Arc::new(Native::new(Some(keys::keys(root.base.join("keys")))));
    let door = Arc::new(Door::new(secret, Arc::clone(&native)));
    let mut seams = Seams {
        confirm: Some(consent::confirm()),
        pick: Some(consent::pick(root.work())),
        login_items: false,
        secrets: SecretsFrom::LinkFile,
        edge_identifier: Some(sylo_host_core::own_config::DEV_ENV_APP),
        door: false,
        monitor: false,
        session: Some(Box::new(session)),
    };
    let (setup_root, setup_door) = (Arc::clone(&root), Arc::clone(&door));
    let built = tauri::Builder::default()
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
            app.manage(Arc::clone(&native));
            let hands = Arc::new(open_with(app.handle(), &mut seams).ok_or("the host did not open")?);
            connect_with(app.handle(), &hands, &seams);
            app.manage(Arc::clone(&hands));
            setup_door.serve(Arc::clone(&hands));
            door::listen(&setup_door, port)?;
            crate::hands::log::event("rig.up", &[("port", u64::from(port))]);
            let root = setup_root;
            std::thread::spawn(move || {
                let until = Instant::now() + Duration::from_secs(hours.saturating_mul(3600));
                while !TERMINATED.load(Ordering::SeqCst) && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(200));
                }
                // The harness stops its runs, then the files that say the rig is up go.
                hands.end_runs();
                let _ = std::fs::remove_file(root.base.join("rig.pid"));
                let _ = std::fs::remove_file(root.base.join("door.secret"));
                crate::hands::log::event("rig.down", &[]);
                std::process::exit(0);
            });
            Ok(())
        })
        .build(tauri::generate_context!("rig/tauri.conf.json"));
    match built {
        Ok(app) => {
            app.run(|_, _| {});
            0
        }
        Err(error) => {
            eprintln!("the code rig did not start: {error}");
            1
        }
    }
}
