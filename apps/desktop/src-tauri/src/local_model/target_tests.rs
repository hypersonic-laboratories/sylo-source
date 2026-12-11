use std::net::{IpAddr, Ipv4Addr};

use super::{Refusal, Target, is_key};

fn parsed(text: &str) -> Result<Target, Refusal> {
    Target::parse(text, 0)
}

#[test]
fn a_host_name_is_refused_whatever_it_looks_like_and_is_never_looked_up() {
    for name in [
        "http://example.com:8000",
        "example.com",
        "my-box.local:8080",
        "http://localhost.evil.com:8080",
        "evil.localhost:8080",
        "http://llama.lan:8080/v1",
        "http://metadata.google.internal",
        // not dotted quads: a lenient resolver would read these as 127.0.0.1, so they are names here
        "http://0x7f.1:8080",
        "http://2130706433:8080",
        "http://127.1:8080",
        "http://0177.0.0.1:8080",
        "http://192.168.1:8000",
        "http://①②⑦.0.0.1:8080",
    ] {
        assert_eq!(parsed(name), Err(Refusal::Name), "{name}");
    }
    assert_eq!(Refusal::Name.code(), "name");
}

#[test]
fn a_public_address_is_refused_and_so_is_every_non_private_range() {
    for address in [
        "http://8.8.8.8:8000",
        "1.1.1.1:80",
        "http://203.0.113.9:8080",
        "http://172.15.0.1:8000",
        "http://172.32.0.1:8000",
        "http://100.63.255.255:8000",
        "http://100.128.0.1:8000",
        "http://169.254.169.254/latest/meta-data",
        "http://169.254.1.1:8000",
        "http://0.0.0.0:8080",
        "http://0.1.2.3:8080",
        "http://224.0.0.1:8080",
        "http://239.255.255.250:8080",
        "http://255.255.255.255:8080",
        "http://240.0.0.1:8080",
        "http://[fe80::1]:8080",
        "http://[::]:8080",
        "http://[2001:4860:4860::8888]:8080",
        "http://[ff02::1]:8080",
        "http://[64:ff9b::808:808]:8080",
        "http://[fec0::1]:8080",
        // the mapped form of a refused address is that address
        "http://[::ffff:8.8.8.8]:8080",
        "http://[::ffff:169.254.169.254]:80",
        "http://[::ffff:0.0.0.0]:8080",
    ] {
        assert_eq!(parsed(address), Err(Refusal::Public), "{address}");
    }
    assert_eq!(Refusal::Public.code(), "public");
}

#[test]
fn a_cloud_metadata_address_is_refused_even_inside_an_allowed_range() {
    // Each one is in a range that is otherwise taken (`fc00::/7`, `100.64/10`) or is link-local, in every spelling a person or a file could give it.
    for address in [
        "http://100.100.100.200",
        "http://100.100.100.200:80/latest/meta-data",
        "http://100.100.100.200:8080",
        "http://[fd00:ec2::254]:80",
        "http://[FD00:EC2:0:0:0:0:0:254]:8080",
        "http://[fd00:ec2::0254]:8080",
        "http://[::ffff:100.100.100.200]:8080",
        "http://169.254.169.254",
        "http://169.254.170.2:80",
    ] {
        assert_eq!(parsed(address), Err(Refusal::Public), "{address}");
    }
    for (host, port) in [("100.100.100.200", 80), ("100.100.100.200", 8080), ("fd00:ec2::254", 80), ("fd00:ec2::254", 8080), ("::ffff:100.100.100.200", 80)] {
        assert!(Target::from_parts(host, port, "", 0).is_none(), "the choice file may not name {host}:{port}");
    }
    // the neighbours of each are as ordinary as the range they are in
    for address in ["http://100.100.100.100:8080", "http://100.100.100.201:8080", "http://[fd00:ec2::255]:8080", "http://[fd00:ec3::254]:8080"] {
        assert!(parsed(address).is_ok(), "{address}");
    }
}

#[test]
fn loopback_and_private_network_addresses_are_the_only_ones_taken() {
    for (address, host, port) in [
        ("localhost:8080", "localhost", 8080),
        ("LocalHost:8080", "localhost", 8080),
        ("http://localhost:11434", "localhost", 11434),
        ("http://127.0.0.1:8080", "127.0.0.1", 8080),
        ("http://127.5.6.7:8080", "127.5.6.7", 8080),
        ("[::1]:8080", "::1", 8080),
        ("http://10.0.0.2:8000", "10.0.0.2", 8000),
        ("192.168.1.20:8000", "192.168.1.20", 8000),
        ("http://172.16.0.1:80", "172.16.0.1", 80),
        ("http://172.31.255.255:8000", "172.31.255.255", 8000),
        ("http://100.64.0.1:8000", "100.64.0.1", 8000),
        ("http://100.127.255.254:8000", "100.127.255.254", 8000),
        ("http://[fd7a:115c:a1e0::1]:8000", "fd7a:115c:a1e0::1", 8000),
        ("http://[fc00::5]:8000", "fc00::5", 8000),
        // the mapped form of an allowed address is that address
        ("http://[::ffff:192.168.1.20]:8000", "192.168.1.20", 8000),
        ("http://192.168.1.20", "192.168.1.20", 80),
    ] {
        let target = parsed(address).unwrap_or_else(|why| panic!("{address}: {why:?}"));
        assert_eq!((target.host_text().as_str(), target.port()), (host, port), "{address}");
    }
}

#[test]
fn a_loopback_port_is_1024_or_more_and_never_the_runtimes_while_a_network_one_is_any() {
    // a typed address with no port is port 80, which the loopback does not take: the person is told to give one, not that 80 is refused
    for no_port in ["localhost", "http://localhost/v1", "127.0.0.1", "http://[::1]/v1", "http://127.0.0.2"] {
        assert_eq!(parsed(no_port), Err(Refusal::PortNeeded), "{no_port}");
    }
    assert_eq!(Refusal::PortNeeded.code(), "port_needed");
    assert_eq!(parsed("http://localhost:80/v1"), Err(Refusal::Port), "a port that was typed is refused as a port");
    assert_eq!(parsed("127.0.0.1:1023"), Err(Refusal::Port));
    assert!(parsed("127.0.0.1:1024").is_ok());
    assert_eq!(Target::parse("127.0.0.1:8123", 8123), Err(Refusal::Port), "the runtime's own port, where the keeper's secret is served");
    assert_eq!(Target::parse("localhost:8123", 8123), Err(Refusal::Port));
    assert!(Target::parse("127.0.0.1:8124", 8123).is_ok());
    assert!(Target::parse("192.168.1.20:8123", 8123).is_ok(), "the runtime listens on the loopback alone");
    assert!(parsed("192.168.1.20:1").is_ok() && parsed("192.168.1.20:65535").is_ok());
    for bad in ["127.0.0.1:0", "192.168.1.20:0"] {
        assert_eq!(parsed(bad), Err(Refusal::Port), "{bad}");
    }
    for bad in ["127.0.0.1:65536", "127.0.0.1:-1", "127.0.0.1:80a", "127.0.0.1:", "[::1]:", "[::1]x"] {
        assert_eq!(parsed(bad), Err(Refusal::Invalid), "{bad}");
    }
}

#[test]
fn https_other_schemes_users_queries_and_odd_text_are_refused() {
    assert_eq!(parsed("https://192.168.1.20:8000"), Err(Refusal::Https));
    assert_eq!(parsed("HTTPS://localhost:8080"), Err(Refusal::Https));
    for bad in [
        "",
        "   ",
        "ftp://192.168.1.20:8000",
        "file:///etc/passwd",
        "//192.168.1.20:8000",
        "http://user@192.168.1.20:8000",
        "http://user:pw@192.168.1.20:8000",
        "http://192.168.1.20:8000?x=1",
        "http://192.168.1.20:8000/v1?x=1",
        "http://192.168.1.20:8000/v1#frag",
        "http://192.168.1.20:8000 /v1",
        "http://::1:8080",
        "http://[::1",
        "http://[fe80::1%en0]:8080",
        "http:///v1",
        "http://:8080",
    ] {
        assert!(parsed(bad).is_err(), "{bad:?}");
    }
    assert!(parsed(&format!("http://192.168.1.20:8000/{}", "a".repeat(400))).is_err());
}

#[test]
fn a_path_prefix_is_kept_plain_and_nothing_climbs_out_of_it() {
    assert_eq!(parsed("localhost:8080/v1").expect("ok").prefix(), "/v1");
    assert_eq!(parsed("localhost:8080/v1/").expect("ok").prefix(), "/v1", "a trailing slash is dropped");
    assert_eq!(parsed("localhost:8080/").expect("ok").prefix(), "");
    assert_eq!(parsed("localhost:8080/openai/v1").expect("ok").prefix(), "/openai/v1");
    assert_eq!(parsed("localhost:8080/v1").expect("ok").path("/chat/completions"), "/v1/chat/completions");
    assert_eq!(parsed("localhost:8080").expect("ok").path("/models"), "/models");
    for bad in [
        "localhost:8080/../x",
        "localhost:8080/a/./b",
        "localhost:8080//v1",
        "localhost:8080/a//b",
        "localhost:8080/%2e%2e",
        "localhost:8080/a b",
        "localhost:8080/v1/..",
    ] {
        assert_eq!(parsed(bad), Err(Refusal::Invalid), "{bad}");
    }
    let target = parsed("192.168.1.20:8000/v1").expect("ok");
    assert_eq!(target.root().prefix(), "");
    assert_eq!(target.root().path("/props"), "/props");
    assert!(target.with_prefix("/x/../y").is_none());
}

#[test]
fn the_choice_file_is_held_to_the_same_rule_on_every_read() {
    assert!(Target::from_parts("localhost", 11434, "", 0).is_some());
    assert!(Target::from_parts("192.168.1.20", 8000, "/v1", 0).is_some());
    for (host, port, prefix) in [
        ("example.com", 8000, ""),
        ("8.8.8.8", 8000, ""),
        ("169.254.169.254", 80, ""),
        ("localhost", 80, ""),
        ("127.0.0.1", 0, ""),
        ("192.168.1.20", 70_000, ""),
        ("192.168.1.20", 8000, "../x"),
        ("::ffff:8.8.8.8", 8000, ""),
        ("", 8000, ""),
    ] {
        assert!(Target::from_parts(host, port, prefix, 0).is_none(), "{host}:{port}{prefix}");
    }
    assert!(Target::from_parts("localhost", 8123, "", 8123).is_none(), "the runtime's own port");
    let target = Target::at(IpAddr::V4(Ipv4Addr::new(10, 1, 2, 3)), 9000, "/v1", 0).expect("private");
    let again = Target::from_parts(&target.host_text(), u64::from(target.port()), target.prefix(), 0).expect("round trip");
    assert_eq!(again, target);
}

#[test]
fn the_dialled_addresses_and_the_host_header_name_the_target_alone() {
    let local = parsed("localhost:8080").expect("ok");
    let dialled: Vec<String> = local.addresses().iter().map(ToString::to_string).collect();
    assert_eq!(dialled, ["127.0.0.1:8080", "[::1]:8080"], "the IPv4 loopback, then the IPv6 one");
    assert_eq!(local.host_header(), "127.0.0.1:8080");
    let lan = parsed("192.168.1.20:8000").expect("ok");
    assert_eq!(lan.addresses().len(), 1);
    assert_eq!(lan.host_header(), "192.168.1.20:8000");
    assert_eq!(parsed("[fd7a:115c:a1e0::1]:8000").expect("ok").host_header(), "[fd7a:115c:a1e0::1]:8000");
}

#[test]
fn a_key_is_one_printable_token_that_cannot_end_its_header() {
    assert!(is_key("sk-abc_123.XYZ~+/="));
    for bad in ["", "a b", "a\r\nx-evil: 1", "a\nb", "é", &"k".repeat(513)] {
        assert!(!is_key(bad), "{bad:?}");
    }
}

#[test]
fn an_endpoint_never_shows_its_key_when_it_is_printed() {
    let target = parsed("192.168.1.20:8000").expect("ok");
    let shown = format!("{:?}", super::Endpoint::keyed(&target, Some("sk-secret-1")));
    assert!(!shown.contains("sk-secret-1") && shown.contains("keyed: true"), "{shown}");
}
