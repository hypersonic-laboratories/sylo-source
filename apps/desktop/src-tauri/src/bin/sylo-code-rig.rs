//! The code rig's program (`crate::rig`): needs the `code-rig` feature and a Mac. `pnpm dev:code-host` builds and runs it.

#[cfg(target_os = "macos")]
fn main() {
    // The helper modes the host starts this same program in come first, as the app's own main does.
    if let Some(code) = sylo_desktop::helper_if_asked(&std::env::args_os().collect::<Vec<_>>()) {
        std::process::exit(code);
    }
    std::process::exit(sylo_desktop::rig::run(std::env::args().skip(1).collect()));
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("sylo-code-rig: the code rig runs on a Mac only");
    std::process::exit(2);
}
