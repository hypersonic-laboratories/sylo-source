//! The address of a bucket's service, as the one rule for where this computer sends a request for it.
//!
//! - `https://<DNS name>[:port]` goes to the name over TLS, through the system's network (`keeper::net`).
//! - `http://<IP literal>[:port]` goes only to an address this computer dials for a model app too (`local_model::literal`): its own loopback, or a private
//!   network's, never an address that names a cloud's metadata service, and over the plain client that follows no redirect and resolves no name.
//!
//! Anything else is refused where the person types it: an `http` name (a name resolves to whoever the network says), an `https` IP literal (a certificate
//! rarely names one), a user name, a path, a query or a fragment. This is the only parser of the address; the places file keeps its `canonical` text and
//! reads it back through the same rule.

use std::net::IpAddr;

use crate::local_model::literal::Literal;

/// The longest address text taken.
const MAX_ADDRESS: usize = 255;

/// An address this computer will not send a bucket request to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Refused;

/// Where a bucket's service is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Site {
    /// A DNS name over TLS; `port` is 443 unless the person gave one.
    Tls { host: String, port: u16 },
    /// An IP literal on this computer or a private network, over plain HTTP.
    Plain(Literal),
}

impl Site {
    /// The address as the places file keeps it, which `parse` reads back as the same endpoint.
    pub fn canonical(&self) -> String {
        match self {
            Self::Tls { host, port: 443 } => format!("https://{host}"),
            Self::Tls { host, port } => format!("https://{host}:{port}"),
            Self::Plain(literal) => literal.canonical(),
        }
    }

    /// The `host` header a request to this service carries, and so what a signature covers.
    pub fn host(&self) -> String {
        match self {
            Self::Tls { host, port: 443 } => host.clone(),
            Self::Tls { host, port } => format!("{host}:{port}"),
            Self::Plain(literal) => literal.authority(),
        }
    }
}

/// `text` as an endpoint, for a computer whose runtime listens on `runtime` (0 where it doesn't), or why not.
///
/// # Errors
/// [`Refused`] for any address the rule above does not take.
pub fn parse(text: &str, runtime: u16) -> Result<Site, Refused> {
    let text = text.trim();
    if text.is_empty() || text.len() > MAX_ADDRESS || text.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(Refused);
    }
    if let Some(rest) = strip_scheme(text, "https://") {
        return tls(rest);
    }
    if strip_scheme(text, "http://").is_some() {
        // A path is never part of a bucket's address; the literal takes none.
        return Literal::parse(text, runtime).map(Site::Plain).ok_or(Refused);
    }
    Err(Refused)
}

fn strip_scheme<'a>(text: &'a str, scheme: &str) -> Option<&'a str> {
    let head = text.get(..scheme.len())?;
    head.eq_ignore_ascii_case(scheme).then(|| &text[scheme.len()..])
}

fn tls(rest: &str) -> Result<Site, Refused> {
    // Only a lone trailing slash may follow the authority.
    let authority = rest.strip_suffix('/').unwrap_or(rest);
    if authority.is_empty() || authority.contains(['/', '?', '#', '@', '[', ']', '\\', '%']) {
        return Err(Refused);
    }
    let (host, port) = match authority.split_once(':') {
        Some((host, port)) if !port.is_empty() && !port.contains(':') && port.bytes().all(|byte| byte.is_ascii_digit()) => {
            (host, port.parse::<u16>().ok().filter(|port| *port != 0).ok_or(Refused)?)
        }
        Some(_) => return Err(Refused),
        None => (authority, 443),
    };
    let host = host.to_ascii_lowercase();
    dns_name(&host).then_some(Site::Tls { host, port }).ok_or(Refused)
}

/// Whether `host` is a DNS name: labels of letters, digits and hyphens, none starting or ending with a hyphen, and a last label that is not all digits (that is
/// how an address like `127.1` or `2130706433` is written, which a name is not).
fn dns_name(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 || host.parse::<IpAddr>().is_ok() {
        return false;
    }
    let labels: Vec<&str> = host.split('.').collect();
    let fine = labels.iter().all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    });
    let last = labels.last().copied().unwrap_or_default();
    fine && !last.bytes().all(|byte| byte.is_ascii_digit()) && !host.starts_with("0x")
}

#[cfg(test)]
mod tests {
    use super::{Site, parse};

    #[test]
    fn refuses_http_names_https_literals_metadata_and_paths() {
        for text in [
            "http://minio.local",
            "http://minio.local:9000",
            "http://s3.wasabisys.com",
            "https://127.0.0.1",
            "https://[::1]:9000",
            "https://10.0.0.5",
            "https://2130706433",
            "https://127.1",
            "http://169.254.169.254",
            "http://169.254.169.254:8080",
            "http://[fd00:ec2::254]:9000",
            "http://8.8.8.8:9000",
            "http://127.0.0.1:9000/bucket",
            "http://127.0.0.1:9000?x=1",
            "https://s3.wasabisys.com/bucket",
            "https://s3.wasabisys.com?x=1",
            "https://s3.wasabisys.com#frag",
            "https://user@s3.wasabisys.com",
            "https://user:pass@s3.wasabisys.com",
            "https://s3.wasabisys.com:0",
            "https://s3.wasabisys.com:99999",
            "https://-bad.example.com",
            "https://exa_mple.com",
            "ftp://example.com",
            "s3.wasabisys.com",
            "127.0.0.1:9000",
            "",
            "https://",
            "http://",
        ] {
            assert!(parse(text, 0).is_err(), "{text} is refused");
        }
    }

    #[test]
    fn takes_an_https_name_and_an_http_address_on_this_computer_or_its_network() {
        assert_eq!(parse("https://s3.wasabisys.com", 0).expect("a name"), Site::Tls { host: "s3.wasabisys.com".into(), port: 443 });
        assert_eq!(parse(" HTTPS://S3.Wasabisys.com/ ", 0).expect("case and a slash").canonical(), "https://s3.wasabisys.com");
        assert_eq!(parse("https://minio.example.com:9000", 0).expect("a port").canonical(), "https://minio.example.com:9000");
        assert_eq!(parse("https://minio.example.com:9000", 0).expect("a port").host(), "minio.example.com:9000");
        for text in ["http://127.0.0.1:9000", "http://192.168.1.20:9000", "http://10.1.2.3", "http://[::1]:9000", "http://localhost:9000"] {
            let endpoint = parse(text, 0).unwrap_or_else(|_| panic!("{text} is taken"));
            assert_eq!(parse(&endpoint.canonical(), 0).expect("its canonical text reads back"), endpoint, "{text}");
        }
        assert!(parse("http://127.0.0.1:9000", 9000).is_err(), "never the runtime's own port");
        assert!(parse("http://127.0.0.1:80", 0).is_err(), "a loopback port below 1024");
    }
}
