//! Where a model app is: the one kind of address this computer ever dials for a model, and the rule for which addresses those are.
//!
//! An address is an IP literal (or the word `localhost`, which is never looked up: it means `127.0.0.1` and then `::1`), a port and an optional path
//! prefix, typed by the person in the app on this computer. Allowed, and nothing else:
//! - loopback (`127.0.0.0/8`, `::1`) on a port from 1024 up that is not the runtime's own;
//! - a private network address, on any port: `10/8`, `172.16/12`, `192.168/16`, `100.64/10` (Tailscale's), and the unique local `fc00::/7`.
//!
//! Refused: a host name of any kind (nothing is resolved, so nothing can be rebound), `https://` (the client has no TLS, deliberately), a user name or
//! a query in the address, `0.0.0.0/8`, link-local (`169.254/16`, which holds cloud metadata, and `fe80::/10`), multicast, broadcast, every public
//! address, the IPv4-mapped form of any of those, and the well-known cloud metadata addresses (`METADATA`) even where they fall inside a range above. The choice file is read through the same rule on every call (`Target::from_parts`), so a file that
//! names anything else is no choice at all.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

/// The lowest port a loopback target may name.
pub const LOWEST_LOOPBACK_PORT: u16 = 1024;
/// The longest path prefix kept.
const MAX_PREFIX: usize = 128;
/// The longest address text taken.
const MAX_ADDRESS: usize = 300;
/// The longest key (a bearer token) taken.
pub const MAX_KEY: usize = 512;

/// Why an address is not one this computer dials. The words are what the page is told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// Not an address at all: empty, malformed, a user name, a query, a scheme other than `http`.
    Invalid,
    /// `https://`: loopback and home network apps don't use TLS, and this client has none.
    Https,
    /// A host name. Only an IP literal or `localhost` is taken.
    Name,
    /// An IP address that is not this computer's own or on a private network.
    Public,
    /// A port that may not be used: 0, below 1024 on the loopback, or the runtime's own.
    Port,
    /// No port was typed, and the one assumed (80) is not one this computer dials for that host: a loopback app needs its own port, 1024 or more.
    PortNeeded,
}

impl Refusal {
    pub const fn code(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::Https => "https",
            Self::Name => "name",
            Self::Public => "public",
            Self::Port => "port",
            Self::PortNeeded => "port_needed",
        }
    }
}

/// How an IP address is treated.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Class {
    Loopback,
    Private,
    Refused,
}

/// The addresses where a cloud's instance metadata (credentials among it) answers, from one list. The link-local ones are refused with their whole range
/// anyway; the others fall inside a range this computer allows (`fc00::/7`, `100.64/10`), so every one is named and refused wherever it is typed or kept.
/// Tailscale's `100.100.100.100` (its own DNS) is not here: it holds no credentials.
const METADATA: [IpAddr; 7] = [
    // AWS, Azure, Google, DigitalOcean, OpenStack and most others: link-local.
    IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254)),
    // AWS container credentials (ECS, EKS pod identity), and its resolver.
    IpAddr::V4(Ipv4Addr::new(169, 254, 170, 2)),
    IpAddr::V4(Ipv4Addr::new(169, 254, 169, 253)),
    // Alibaba Cloud ECS, inside 100.64/10.
    IpAddr::V4(Ipv4Addr::new(100, 100, 100, 200)),
    // Oracle Cloud's older address, and Azure's wire server.
    IpAddr::V4(Ipv4Addr::new(192, 0, 0, 192)),
    IpAddr::V4(Ipv4Addr::new(168, 63, 129, 16)),
    // AWS over IPv6 (Nitro instances), inside fc00::/7.
    IpAddr::V6(Ipv6Addr::new(0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254)),
];

fn classify(ip: IpAddr) -> Class {
    // `::ffff:a.b.c.d` is a.b.c.d everywhere below, the list included.
    if METADATA.contains(&ip.to_canonical()) {
        return Class::Refused;
    }
    match ip {
        IpAddr::V4(ip) => classify_v4(ip),
        IpAddr::V6(ip) => match ip.to_ipv4_mapped() {
            // `::ffff:a.b.c.d` is a.b.c.d: it is judged as that, so a refused address can't pass in this form.
            Some(mapped) => classify_v4(mapped),
            None if ip == Ipv6Addr::LOCALHOST => Class::Loopback,
            // fc00::/7, the unique local addresses (Tailscale's fd7a:115c:a1e0::/48 among them).
            None if ip.segments()[0] & 0xfe00 == 0xfc00 => Class::Private,
            None => Class::Refused,
        },
    }
}

fn classify_v4(ip: Ipv4Addr) -> Class {
    let [a, b, ..] = ip.octets();
    if a == 127 {
        Class::Loopback
    } else if a == 10 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168) || (a == 100 && (64..=127).contains(&b)) {
        Class::Private
    } else {
        // 0/8, 169.254/16, multicast, broadcast, reserved and every public address.
        Class::Refused
    }
}

/// The host of a target.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Host {
    /// The word `localhost`: `127.0.0.1`, then `::1`. Never looked up.
    Localhost,
    Ip(IpAddr),
}

/// One address a model app is dialled at: a host, a port and a path prefix (`""` or `/v1`, never ending in a slash).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Target {
    host: Host,
    port: u16,
    prefix: String,
}

impl Target {
    /// This computer's own loopback at `port`, with no prefix: where Ollama and LM Studio are found by default.
    pub const fn loopback(port: u16) -> Self {
        Self { host: Host::Localhost, port, prefix: String::new() }
    }

    /// A target at an IP address, checked by the same rule as a typed one. `runtime` is the port the runtime listens on (0 while it does not), which is
    /// never a target.
    ///
    /// # Errors
    /// Why the address isn't one.
    pub fn at(ip: IpAddr, port: u16, prefix: &str, runtime: u16) -> Result<Self, Refusal> {
        let target = Self { host: Host::Ip(ip.to_canonical()), port, prefix: clean_prefix(prefix)? };
        target.allowed(runtime)?;
        Ok(target)
    }

    /// The same rule, for a target as the choice file keeps it: `host` an IP literal or `localhost`, `port` a number, `prefix` as `prefix()` says.
    pub fn from_parts(host: &str, port: u64, prefix: &str, runtime: u16) -> Option<Self> {
        let port = u16::try_from(port).ok()?;
        if !host.eq_ignore_ascii_case("localhost") {
            return Self::at(host.parse().ok()?, port, prefix, runtime).ok();
        }
        let target = Self { host: Host::Localhost, port, prefix: clean_prefix(prefix).ok()? };
        target.allowed(runtime).ok()?;
        Some(target)
    }

    /// Parses what a person typed, `[http://]host[:port][/prefix]`, where `host` is an IP literal (an IPv6 one in brackets) or `localhost`. A missing port is
    /// 80.
    ///
    /// # Errors
    /// Why the address isn't one this computer dials.
    pub fn parse(text: &str, runtime: u16) -> Result<Self, Refusal> {
        let text = text.trim();
        if text.is_empty() || text.len() > MAX_ADDRESS || text.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err(Refusal::Invalid);
        }
        let rest = match text.get(..8).filter(|scheme| scheme.eq_ignore_ascii_case("https://")) {
            Some(_) => return Err(Refusal::Https),
            None => match text.get(..7).filter(|scheme| scheme.eq_ignore_ascii_case("http://")) {
                Some(_) => &text[7..],
                None if text.contains("://") => return Err(Refusal::Invalid),
                None => text,
            },
        };
        let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let (authority, tail) = rest.split_at(end);
        if authority.is_empty() || authority.contains('@') || tail.contains(['?', '#']) {
            return Err(Refusal::Invalid);
        }
        let (host, port) = split_authority(authority)?;
        let typed_port = port.is_some();
        let port = match port {
            Some(digits) => digits.parse::<u16>().map_err(|_| Refusal::Invalid)?,
            None => 80,
        };
        if port == 0 {
            return Err(Refusal::Port);
        }
        let prefix = clean_prefix(tail)?;
        let target = match host {
            Typed::Localhost => Self { host: Host::Localhost, port, prefix },
            // `::ffff:a.b.c.d` is kept, and judged, as a.b.c.d
            Typed::Ip(ip) => Self { host: Host::Ip(ip.to_canonical()), port, prefix },
            Typed::Name => return Err(Refusal::Name),
        };
        // A port nobody typed is only ever the default 80: say that the address needs one, rather than that 80 is refused.
        target.allowed(runtime).map_err(|refusal| if refusal == Refusal::Port && !typed_port { Refusal::PortNeeded } else { refusal })?;
        Ok(target)
    }

    /// Whether this target may be dialled: its host's class and its port.
    ///
    /// # Errors
    /// The refusal.
    pub fn allowed(&self, runtime: u16) -> Result<(), Refusal> {
        if self.port == 0 {
            return Err(Refusal::Port);
        }
        let class = match &self.host {
            Host::Localhost => Class::Loopback,
            Host::Ip(ip) => classify(*ip),
        };
        match class {
            Class::Refused => Err(Refusal::Public),
            Class::Loopback if self.port < LOWEST_LOOPBACK_PORT || self.port == runtime => Err(Refusal::Port),
            Class::Loopback | Class::Private => Ok(()),
        }
    }

    pub fn is_loopback(&self) -> bool {
        match &self.host {
            Host::Localhost => true,
            Host::Ip(ip) => classify(*ip) == Class::Loopback,
        }
    }

    pub const fn port(&self) -> u16 {
        self.port
    }

    /// The path prefix: empty, or a `/` and segments without a trailing slash.
    pub fn prefix(&self) -> &str {
        &self.prefix
    }

    /// The same target with `prefix` (checked) as its path prefix.
    pub fn with_prefix(&self, prefix: &str) -> Option<Self> {
        Some(Self { prefix: clean_prefix(prefix).ok()?, ..self.clone() })
    }

    /// The target without its prefix: the app's own routes (`/api/version`, `/props`) are at the address's root.
    pub fn root(&self) -> Self {
        Self { prefix: String::new(), ..self.clone() }
    }

    /// The host as the choice file keeps it: an IP literal or `localhost`.
    pub fn host_text(&self) -> String {
        match &self.host {
            Host::Localhost => String::from("localhost"),
            Host::Ip(ip) => ip.to_string(),
        }
    }

    /// `route` (which starts with a slash) under this target's prefix.
    pub fn path(&self, route: &str) -> String {
        format!("{}{route}", self.prefix)
    }

    /// The socket addresses to dial, in order: the IPv4 loopback then the IPv6 one for `localhost`, the one address otherwise.
    pub fn addresses(&self) -> Vec<SocketAddr> {
        match &self.host {
            Host::Localhost => vec![SocketAddr::from((Ipv4Addr::LOCALHOST, self.port)), SocketAddr::from((Ipv6Addr::LOCALHOST, self.port))],
            Host::Ip(ip) => vec![SocketAddr::new(*ip, self.port)],
        }
    }

    /// The `host` header of a request to it.
    pub fn host_header(&self) -> String {
        match &self.host {
            Host::Localhost => format!("127.0.0.1:{}", self.port),
            Host::Ip(IpAddr::V4(ip)) => format!("{ip}:{}", self.port),
            Host::Ip(IpAddr::V6(ip)) => format!("[{ip}]:{}", self.port),
        }
    }
}

/// A target and, when the app asks for one, its key: what a request is made to. Its `Debug` says whether there is a key, never what it is.
#[derive(Clone, Copy)]
pub struct Endpoint<'a> {
    pub target: &'a Target,
    pub key: Option<&'a str>,
}

impl std::fmt::Debug for Endpoint<'_> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Endpoint").field("target", self.target).field("keyed", &self.key.is_some()).finish()
    }
}

impl<'a> Endpoint<'a> {
    pub const fn of(target: &'a Target) -> Self {
        Self { target, key: None }
    }

    pub const fn keyed(target: &'a Target, key: Option<&'a str>) -> Self {
        Self { target, key }
    }
}

/// Whether `key` may be sent as a bearer token: 1 to `MAX_KEY` printable ASCII characters with no space, so it can never end the header it is put in.
pub fn is_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= MAX_KEY && key.bytes().all(|byte| byte.is_ascii_graphic())
}

enum Typed {
    Localhost,
    Ip(IpAddr),
    Name,
}

/// `host[:port]` or `[v6][:port]`.
fn split_authority(authority: &str) -> Result<(Typed, Option<&str>), Refusal> {
    if let Some(inside) = authority.strip_prefix('[') {
        let (host, after) = inside.split_once(']').ok_or(Refusal::Invalid)?;
        let port = match after {
            "" => None,
            after => Some(after.strip_prefix(':').filter(|digits| !digits.is_empty()).ok_or(Refusal::Invalid)?),
        };
        // A zone (`fe80::1%en0`) is link-local, which is refused anyway, and is not part of an address this computer dials.
        let ip: Ipv6Addr = host.parse().map_err(|_| Refusal::Invalid)?;
        return Ok((Typed::Ip(IpAddr::V6(ip)), port));
    }
    let (host, port) = match authority.split_once(':') {
        Some((host, port)) if !port.is_empty() && !port.contains(':') => (host, Some(port)),
        Some(_) => return Err(Refusal::Invalid),
        None => (authority, None),
    };
    if host.eq_ignore_ascii_case("localhost") {
        return Ok((Typed::Localhost, port));
    }
    // Only a dotted quad, as `Ipv4Addr` reads it: `0x7f.1`, `2130706433` and `127.1` are names here, never addresses.
    Ok(host.parse::<Ipv4Addr>().map_or((Typed::Name, port), |ip| (Typed::Ip(IpAddr::V4(ip)), port)))
}

/// A path prefix as the file keeps it: empty, or segments of letters, digits and `. _ ~ -` after a slash, none `.` or `..`, no trailing slash, at most
/// `MAX_PREFIX` bytes.
fn clean_prefix(prefix: &str) -> Result<String, Refusal> {
    let prefix = prefix.strip_suffix('/').unwrap_or(prefix);
    if prefix.is_empty() {
        return Ok(String::new());
    }
    let segments = prefix.strip_prefix('/').ok_or(Refusal::Invalid)?;
    let fine = prefix.len() <= MAX_PREFIX
        && segments.split('/').all(|segment| {
            !segment.is_empty()
                && segment != "."
                && segment != ".."
                && segment.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'~' | b'-'))
        });
    if fine { Ok(prefix.to_owned()) } else { Err(Refusal::Invalid) }
}

#[cfg(test)]
#[path = "target_tests.rs"]
mod tests;
