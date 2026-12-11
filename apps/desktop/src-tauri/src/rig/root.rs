//! The rig's one boundary (`Root::enter`): it starts only in a home of its own, in a closed environment, for the dev edge, and on a build made for no
//! update channel. Everything else of the rig (its keys, its session, its scratch folder) is under the home this makes, so nothing of the person's is in
//! reach: `HOME` is what the system's folders (`dirs`, Tauri's data folder, the host's own `~`) are read from.

use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};

/// The edge the rig links to: the dev environment's, and no other.
pub const DEV_EDGE: &str = "wss://edge.dev.sylo.im/connect";

/// What a re-exec is marked with, so a start that still fails the check after one stops instead of starting itself again.
pub const REEXEC: &str = "SYLO_CODE_RIG_REEXEC";

/// The variables a re-exec keeps. Every other one of the person's, tokens and proxies included, goes.
const KEPT: [&str; 6] = ["PATH", "TMPDIR", "USER", "LOGNAME", "SHELL", "LANG"];

/// The folder the rigs are in, under the real home.
// (not under a hidden folder: the host protects every path with a hidden segment, so no folder of a rig under `~/.sylo` could ever be chosen)
const UNDER: &str = "sylo-rig";

#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    /// The test account's name is not a short plain word.
    User,
    /// `HOME` is not this rig's home.
    Home,
    /// A variable of Sylo's, Claude's or Anthropic's came in.
    Variable,
    /// The edge this program was made for is not the dev environment's.
    Edge,
    /// This program was made for an update channel.
    Channel,
}

/// A rig that has entered: its folder, which holds the home, the keys and the files the driver reads.
#[derive(Debug)]
pub struct Root {
    pub user: String,
    /// `~/sylo-rig/<user>`
    pub base: PathBuf,
    /// `<base>/home`: what `HOME` is.
    pub home: PathBuf,
}

fn plain(user: &str) -> bool {
    !user.is_empty() && user.len() <= 32 && user.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// The home folder of rig `user` for a `HOME` that is the real one or already a rig's.
fn expected(home: &str, user: &str) -> PathBuf {
    let real = home.split_once(&format!("/{UNDER}/")).map_or(home, |(real, _)| real);
    Path::new(real).join(UNDER).join(user).join("home")
}

impl Root {
    /// Whether this process may run as rig `user`: `env` is its environment, `edge` the address this program was made for and `channel` the update channel
    /// it was made for. The same check runs before a re-exec (which fixes `HOME` and the variables) and after it (which refuses).
    ///
    /// # Errors
    /// What is wrong, first thing first.
    pub fn check(env: &[(String, String)], user: &str, edge: Option<&str>, channel: Option<&str>) -> Result<Self, Refused> {
        if !plain(user) {
            return Err(Refused::User);
        }
        if channel.is_some() {
            return Err(Refused::Channel);
        }
        if edge != Some(DEV_EDGE) {
            return Err(Refused::Edge);
        }
        let home = env.iter().find(|(name, _)| name == "HOME").map(|(_, value)| value.as_str()).ok_or(Refused::Home)?;
        let want = expected(home, user);
        if Path::new(home) != want || !want.is_absolute() {
            return Err(Refused::Home);
        }
        let forbidden = |name: &str| (name.starts_with("SYLO_") && name != REEXEC) || name.starts_with("CLAUDE") || name.starts_with("ANTHROPIC");
        if env.iter().any(|(name, _)| forbidden(name)) {
            return Err(Refused::Variable);
        }
        let base = want.parent().map(Path::to_path_buf).ok_or(Refused::Home)?;
        Ok(Self { user: user.to_owned(), base, home: want })
    }

    /// Starts the rig's life: the account to run as comes from `--user` (default `dev-bench`). A wrong `HOME` or a variable that must not be there is
    /// fixed by running this program again once, in a cleared environment; a start that fails the check then, or for any other reason, is refused.
    ///
    /// # Errors
    /// One plain line saying why the rig did not start.
    pub fn enter(args: &[String]) -> Result<Self, String> {
        let user = args.iter().position(|arg| arg == "--user").and_then(|at| args.get(at + 1)).map_or("dev-bench", String::as_str);
        let env: Vec<(String, String)> = std::env::vars().collect();
        let edge = crate::hands::edge::of_this_build(sylo_host_core::own_config::DEV_ENV_APP).map(|edge| edge.url().to_owned());
        let channel = crate::updates::channel::compiled();
        let again = env.iter().any(|(name, _)| name == REEXEC);
        match Self::check(&env, user, edge.as_deref(), channel) {
            Ok(root) => {
                root.make()?;
                Ok(root)
            }
            Err(Refused::Home | Refused::Variable) if !again => Err(Self::reexec(&env, user, args)),
            Err(why) => Err(format!("the code rig did not start: {why:?}")),
        }
    }

    // Runs this program again, in the rig's home and a closed environment. Only returns the failure to.
    fn reexec(env: &[(String, String)], user: &str, args: &[String]) -> String {
        use std::os::unix::process::CommandExt;
        let real = env.iter().find(|(name, _)| name == "HOME").map(|(_, value)| value.as_str());
        let Some(real) = real.filter(|home| Path::new(home).is_absolute()) else { return String::from("the code rig did not start: no home") };
        let home = expected(real, user);
        let Ok(exe) = std::env::current_exe() else { return String::from("the code rig did not start: no program path") };
        let mut command = std::process::Command::new(exe);
        command.args(args).env_clear().env("HOME", &home).env(REEXEC, "1");
        for (name, value) in env.iter().filter(|(name, _)| KEPT.contains(&name.as_str())) {
            command.env(name, value);
        }
        format!("the code rig did not start: {}", command.exec())
    }

    // The rig's folders, each private to the person; the home is checked to be a real folder, not a link.
    fn make(&self) -> Result<(), String> {
        for folder in [&self.base, &self.home, &self.home.join("work"), &self.home.join(".claude"), &self.base.join("keys")] {
            let mut builder = std::fs::DirBuilder::new();
            builder.recursive(true).mode(0o700);
            builder.create(folder).map_err(|error| format!("the code rig did not start: no folder ({error})"))?;
            std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))
                .map_err(|error| format!("the code rig did not start: no folder ({error})"))?;
        }
        match std::fs::canonicalize(&self.home) {
            Ok(real) if real == self.home => Ok(()),
            _ => Err(String::from("the code rig did not start: its home is reached through a link")),
        }
    }

    /// The scratch folder the rig's consent picks: the only folder it ever allows.
    pub fn work(&self) -> PathBuf {
        self.home.join("work")
    }
}

#[cfg(test)]
mod tests {
    use super::{DEV_EDGE, REEXEC, Refused, Root};

    fn env(home: &str, more: &[(&str, &str)]) -> Vec<(String, String)> {
        std::iter::once(("HOME", home)).chain(more.iter().copied()).map(|(name, value)| (name.to_owned(), value.to_owned())).collect()
    }

    const RIG: &str = "/Users/x/sylo-rig/dev-bench/home";

    #[test]
    fn a_rig_home_with_the_dev_edge_enters() {
        let root = Root::check(&env(RIG, &[("PATH", "/usr/bin")]), "dev-bench", Some(DEV_EDGE), None).expect("it enters");
        assert_eq!(root.home.to_str(), Some(RIG));
        assert_eq!(root.base.to_str(), Some("/Users/x/sylo-rig/dev-bench"));
        assert!(Root::check(&env(RIG, &[(REEXEC, "1")]), "dev-bench", Some(DEV_EDGE), None).is_ok());
    }

    #[test]
    fn refuses_a_home_outside_the_rig() {
        for home in
            ["/Users/x", "/Users/maya", "/Users/x/sylo-rig/dev-bench", "/Users/x/sylo-rig/other/home", "/Users/x/sylo-rig/dev-bench/home/..", "relative", ""]
        {
            assert_eq!(Root::check(&env(home, &[]), "dev-bench", Some(DEV_EDGE), None).unwrap_err(), Refused::Home, "{home}");
        }
        assert_eq!(Root::check(&[], "dev-bench", Some(DEV_EDGE), None).unwrap_err(), Refused::Home, "no home");
        assert_eq!(Root::check(&env(RIG, &[]), "../x", Some(DEV_EDGE), None).unwrap_err(), Refused::User);
    }

    #[test]
    fn refuses_a_non_dev_edge() {
        for edge in [None, Some("wss://edge.staging.sylo.im/connect"), Some("wss://edge.sylo.im/connect"), Some("ws://127.0.0.1:8787/connect")] {
            assert_eq!(Root::check(&env(RIG, &[]), "dev-bench", edge, None).unwrap_err(), Refused::Edge, "{edge:?}");
        }
        assert_eq!(Root::check(&env(RIG, &[]), "dev-bench", Some(DEV_EDGE), Some("staging")).unwrap_err(), Refused::Channel);
    }

    #[test]
    fn refuses_a_variable_of_sylos_claudes_or_anthropics() {
        for name in ["SYLO_EDGE_URL", "CLAUDE_CONFIG_DIR", "CLAUDECODE", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"] {
            assert_eq!(Root::check(&env(RIG, &[(name, "x")]), "dev-bench", Some(DEV_EDGE), None).unwrap_err(), Refused::Variable, "{name}");
        }
    }

    // The gate's socket is in the app's data folder under the rig home, and a socket's path may be 100 bytes at most (host-core `permission.rs`): a longer identifier
    // or folder name leaves every run with no gate, and Code cannot be turned on.
    #[test]
    fn the_gates_socket_path_fits() {
        let identifier =
            include_str!("../../rig/tauri.conf.json").split("\"identifier\": \"").nth(1).and_then(|rest| rest.split('"').next()).expect("an identifier");
        let path =
            format!("/Users/example/sylo-rig/dev-bench/home/Library/Application Support/{identifier}/hands/{}", sylo_host_core::code::permission::SOCKET);
        assert!(path.len() <= 100, "{} bytes: {path}", path.len());
    }
}
