//! The one backend this build's host may send its session to: the origin compiled into the build (`SYLO_API_URL`), never taken from the page, a
//! file or a frame. A build given none, or one that is not a backend for the environment of its edge, has no backend, and mints no token of its
//! own: its page hands it every token, as before.

#[cfg(any(target_os = "macos", target_os = "windows"))]
use crate::home::keeper::device::is_backend;

/// Linux has no `home::keeper`; this is the same rule as `keeper::device::is_backend`, for the tests that run there (a Linux build has no host to mint).
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn is_backend(origin: &str, environment: &str) -> bool {
    let host_ok = |host: &str| {
        !host.is_empty()
            && host.len() <= 253
            && host.split('.').all(|label| !label.is_empty() && label.len() <= 63 && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'))
    };
    if let Some(host) = origin.strip_prefix("https://") {
        return host_ok(host) && host.bytes().any(|byte| byte == b'.');
    }
    environment == "local"
        && origin.strip_prefix("http://127.0.0.1:").is_some_and(|port| port.parse::<u16>().is_ok_and(|port| port > 0) && !port.starts_with('0'))
}

/// This build's backend. The only constructor outside the tests reads the origin the build was compiled with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Backend {
    origin: String,
}

impl Backend {
    /// The backend this build was made for, when its origin is one for the environment `env` of this build's edge.
    pub fn of_this_build(env: &str) -> Option<Self> {
        Self::given(option_env!("SYLO_API_URL")?, env)
    }

    fn given(origin: &str, env: &str) -> Option<Self> {
        is_backend(origin, env).then(|| Self { origin: String::from(origin) })
    }

    /// The origin, `https://` and a host and nothing after it.
    pub fn origin(&self) -> &str {
        &self.origin
    }

    /// A backend at `origin` for the tests, which are given none by the build.
    #[cfg(test)]
    pub fn for_tests(origin: &str) -> Self {
        Self::given(origin, "staging").expect("a backend origin")
    }
}

#[cfg(test)]
mod tests {
    use super::Backend;

    #[test]
    fn takes_only_a_backend_origin_and_adds_one_fixed_path() {
        assert_eq!(Backend::given("https://api.example.com", "staging").as_ref().map(Backend::origin), Some("https://api.example.com"));
        for refused in
            ["http://api.example.com", "https://api.example.com/", "https://api.example.com/x", "https://user@api.example.com", "https://localhost", ""]
        {
            assert!(Backend::given(refused, "staging").is_none(), "{refused}");
        }
        assert!(Backend::given("http://127.0.0.1:8787", "staging").is_none(), "a local backend is for a local build alone");
        assert!(Backend::given("http://127.0.0.1:8787", "local").is_some());
    }
}
