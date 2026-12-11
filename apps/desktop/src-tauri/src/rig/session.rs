//! The session the rig's `claude` runs in: a settings folder in the rig's home and the local Claude Unlimited pool as its gateway, and nothing else. It
//! stands in for the person's own session (`claude_env::Person`), so the rig's `claude` does no OAuth, reads no Keychain item and inherits none of the
//! person's tokens, proxies or shell.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use sylo_host_core::claude_env::Session;

/// The pool's default port, on this computer's loopback only.
pub const POOL_PORT: u16 = 4317;

/// Exactly these three variables, and no more: where `claude` keeps its settings, and the pool's address and its routing placeholder.
pub struct RigSession {
    config_dir: String,
    base_url: String,
    token: String,
}

impl RigSession {
    /// The session for a `claude` whose settings live in `config_dir`, reaching the pool at `port` on the loopback address.
    ///
    /// # Errors
    /// One plain line when the pool isn't running: the rig then stops.
    pub fn open(config_dir: &Path, port: u16) -> Result<Self, String> {
        let token = placeholder_token(port)
            .ok_or_else(|| format!("the Claude Unlimited pool is not running on 127.0.0.1:{port}: start it, then start the rig again"))?;
        Ok(Self { config_dir: config_dir.to_string_lossy().into_owned(), base_url: format!("http://127.0.0.1:{port}"), token })
    }
}

impl Session for RigSession {
    fn variables(&self) -> Vec<(String, String)> {
        vec![
            (String::from("CLAUDE_CONFIG_DIR"), self.config_dir.clone()),
            (String::from("ANTHROPIC_BASE_URL"), self.base_url.clone()),
            (String::from("ANTHROPIC_AUTH_TOKEN"), self.token.clone()),
        ]
    }
}

// The pool's daemon hands out one routing placeholder at `/api/placeholder-token`, as `claude-unlimited code` reads it. It routes; it is not a credential.
fn placeholder_token(port: u16) -> Option<String> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    stream.write_all(format!("GET /api/placeholder-token HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n").as_bytes()).ok()?;
    let mut answer = Vec::new();
    stream.take(16 * 1024).read_to_end(&mut answer).ok()?;
    let text = String::from_utf8(answer).ok()?;
    let (head, body) = text.split_once("\r\n\r\n")?;
    if !head.starts_with("HTTP/1.") || !head.contains(" 200") {
        return None;
    }
    let found: serde_json::Value = serde_json::from_str(body).ok()?;
    found.get("token")?.as_str().filter(|token| !token.is_empty()).map(String::from)
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use sylo_host_core::claude_env::Session as _;

    use super::RigSession;

    #[test]
    fn session_names_only_the_rig_config_and_gateway() {
        let rig_home = Path::new("/Users/x/.sylo/code-rig/dev-bench/home");
        let session = RigSession {
            config_dir: rig_home.join(".claude").to_string_lossy().into_owned(),
            base_url: String::from("http://127.0.0.1:4317"),
            token: String::from("placeholder"),
        };
        let variables = session.variables();
        let names: Vec<&str> = variables.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"]);
        let config = variables.iter().find(|(name, _)| name == "CLAUDE_CONFIG_DIR").map(|(_, value)| value.as_str()).expect("a config folder");
        assert!(Path::new(config).starts_with(rig_home), "the settings folder is in the rig's home");
        assert!(variables.iter().any(|(name, value)| name == "ANTHROPIC_BASE_URL" && value.starts_with("http://127.0.0.1:")), "the gateway is on the loopback");
    }

    #[test]
    fn a_pool_that_is_not_running_stops_the_rig_with_one_line() {
        // port 1 is never a pool
        let refused = RigSession::open(Path::new("/x"), 1).err().expect("no pool");
        assert!(refused.contains("not running") && !refused.contains('\n'));
    }
}
