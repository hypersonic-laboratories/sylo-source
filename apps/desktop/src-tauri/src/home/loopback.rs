//! What Windows says about a port of 127.0.0.1, for the two checks that stand in for a Mac's unix socket: a listener nobody else can bind beside, and
//! who holds a connection's other end or a listening port, read from the system's TCP table.
//!
//! - **`SO_EXCLUSIVEADDRUSE`** is Windows' documented way to keep others off an address: a second bind of the same address fails, whatever it sets. It has
//!   to be set before `bind`, which `std::net::TcpListener` gives no moment for, so the socket is made here and handed to `std`. A bind of the wildcard on
//!   the same port still succeeds, as nothing refuses it, but it gets nothing: what is addressed to 127.0.0.1 goes to the socket bound to exactly that.
//! - **The TCP table** (`GetExtendedTcpTable`) has a row for each end of a connection on this computer, each with the process that owns it. The
//!   row of the other end of an accepted connection is the one whose local address is that connection's remote address, and the reverse. A row's
//!   `dwOwningPid` is the process that made the socket; it stays that process's while the row lives, whoever else was handed the socket since.
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::io;
use std::net::{Ipv4Addr, SocketAddrV4, TcpListener};
use std::os::windows::io::{AsRawSocket as _, FromRawSocket as _, OwnedSocket};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR};
use windows::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, MIB_TCP_STATE_ESTAB, MIB_TCP_STATE_LISTEN, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID, TCP_TABLE_CLASS,
    TCP_TABLE_OWNER_PID_CONNECTIONS, TCP_TABLE_OWNER_PID_LISTENER,
};
use windows::Win32::Networking::WinSock::{
    AF_INET, IN_ADDR, IN_ADDR_0, IPPROTO_TCP, POLLRDNORM, SO_EXCLUSIVEADDRUSE, SOCK_STREAM, SOCKADDR, SOCKADDR_IN, SOCKET, SOCKET_ERROR, SOL_SOCKET,
    WSA_FLAG_NO_HANDLE_INHERIT, WSA_FLAG_OVERLAPPED, WSADATA, WSAGetLastError, WSAPOLL_EVENT_FLAGS, WSAPOLLFD, WSAPoll, WSASocketW, WSAStartup, bind, listen,
    setsockopt,
};

/// How many connections wait to be accepted, as `std` asks for its own listeners.
const BACKLOG: i32 = 128;
/// How many times the table is asked for when it keeps growing between asking its size and reading it.
const TABLE_TRIES: u32 = 4;

/// One row of the TCP table, in plain numbers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Row {
    state: u32,
    local: SocketAddrV4,
    remote: SocketAddrV4,
    pid: u32,
}

/// A row as the system writes it: each address in network order in a `u32`'s memory, each port in network order in the low 16 bits of its `u32`, whose
/// upper 16 bits the documentation says may hold anything.
fn read(row: &MIB_TCPROW_OWNER_PID) -> Row {
    let end = |address: u32, port: u32| SocketAddrV4::new(Ipv4Addr::from(address.to_ne_bytes()), u16::from_be((port & 0xFFFF) as u16));
    Row { state: row.dwState, local: end(row.dwLocalAddr, row.dwLocalPort), remote: end(row.dwRemoteAddr, row.dwRemotePort), pid: row.dwOwningPid }
}

/// The system's table of `class`, for IPv4; `None` when it won't say, which every caller here takes as a refusal.
fn table(class: TCP_TABLE_CLASS) -> Option<Vec<Row>> {
    let mut size = 0_u32;
    for _ in 0..TABLE_TRIES {
        // Four-byte units: the table holds nothing but `u32`s.
        let mut buffer = vec![0_u32; (size as usize).div_ceil(size_of::<u32>())];
        let place = (!buffer.is_empty()).then(|| buffer.as_mut_ptr().cast::<c_void>());
        // SAFETY: `place` is `size` bytes of writable memory at the table's alignment, or none to ask how large it is; the size is this function's own.
        let status = unsafe { GetExtendedTcpTable(place, &raw mut size, false, u32::from(AF_INET.0), class, 0) };
        if status == NO_ERROR.0 {
            return rows(&buffer);
        }
        if status != ERROR_INSUFFICIENT_BUFFER.0 {
            return None;
        }
    }
    None
}

/// The rows in `buffer`, which holds a `MIB_TCPTABLE_OWNER_PID`: a count, then that many rows. `None` if it counts more than it can hold.
fn rows(buffer: &[u32]) -> Option<Vec<Row>> {
    let count = usize::try_from(*buffer.first()?).ok()?;
    let held = buffer.len().checked_mul(size_of::<u32>())?;
    let wanted = count.checked_mul(size_of::<MIB_TCPROW_OWNER_PID>())?.checked_add(std::mem::offset_of!(MIB_TCPTABLE_OWNER_PID, table))?;
    if wanted > held {
        return None;
    }
    let first = buffer.as_ptr().cast::<MIB_TCPTABLE_OWNER_PID>();
    // SAFETY: `count` rows lie inside `buffer`, as just checked, at their alignment (a row is `u32`s), and nothing writes to it while they are read.
    let found = unsafe { std::slice::from_raw_parts((&raw const (*first).table).cast::<MIB_TCPROW_OWNER_PID>(), count) };
    Some(found.iter().map(read).collect())
}

/// The owner of the established connection's end at `end`, whose other end is at `other`: an exact match on all four, in a state where the row names its
/// owner. A row in `TIME_WAIT` has lost it, and any later state means the connection is going anyway.
fn owner_in(rows: &[Row], end: SocketAddrV4, other: SocketAddrV4) -> Option<u32> {
    rows.iter().find(|row| row.state == MIB_TCP_STATE_ESTAB.0 as u32 && row.local == end && row.remote == other).map(|row| row.pid).filter(|pid| *pid != 0)
}

/// Which process holds the end at `end` of the established connection to `other`, as the system says now.
pub fn owner(end: SocketAddrV4, other: SocketAddrV4) -> Option<u32> {
    owner_in(&table(TCP_TABLE_OWNER_PID_CONNECTIONS)?, end, other)
}

/// As `owner`, looking again for up to `within` while no row says.
pub fn settled_owner(end: SocketAddrV4, other: SocketAddrV4, within: Duration) -> Option<u32> {
    let until = Instant::now() + within;
    loop {
        let found = owner(end, other);
        if found.is_some() || Instant::now() >= until {
            return found;
        }
        std::thread::sleep(Duration::from_millis(1));
    }
}

fn listening_in(rows: &[Row], pid: u32, at: SocketAddrV4) -> bool {
    rows.iter().any(|row| row.state == MIB_TCP_STATE_LISTEN.0 as u32 && row.local == at && row.pid == pid)
}

/// Whether `pid` listens at `at`, as the system says now: no connection is made to find out, which on Windows would take two seconds to fail.
pub fn listening(pid: u32, at: SocketAddrV4) -> bool {
    table(TCP_TABLE_OWNER_PID_LISTENER).is_some_and(|rows| listening_in(&rows, pid, at))
}

// A program that set `SO_REUSEADDR` can listen at the very address beside a socket that didn't, as workerd's doesn't keep others off, and which of the
// two then takes a connection is undefined: so `pid` must be there, and nobody else at that address.
fn alone_in(rows: &[Row], pid: u32, at: SocketAddrV4) -> bool {
    let mut listeners = rows.iter().filter(|row| row.state == MIB_TCP_STATE_LISTEN.0 as u32 && row.local == at).peekable();
    listeners.peek().is_some() && listeners.all(|row| row.pid == pid)
}

/// Whether `pid` listens at `at` and no other process does, as the system says now. A table it won't give is a no.
pub fn listening_alone(pid: u32, at: SocketAddrV4) -> bool {
    table(TCP_TABLE_OWNER_PID_LISTENER).is_some_and(|rows| alone_in(&rows, pid, at))
}

fn last_socket_error() -> io::Error {
    // SAFETY: reads this thread's own last error.
    io::Error::from_raw_os_error(unsafe { WSAGetLastError() }.0)
}

/// A listener on 127.0.0.1 at a port the system picks, whose address nobody else can bind, and which no child process inherits.
///
/// # Errors
/// The system's.
pub fn exclusive() -> io::Result<TcpListener> {
    let mut started = WSADATA::default();
    // SAFETY: `started` is a place for the answer. Winsock counts its starts and `std` makes its own: this one stands until the process ends, as `std`'s
    // does, and is only needed when this comes before `std`'s first socket.
    let status = unsafe { WSAStartup(0x0202, &raw mut started) };
    if status != 0 {
        return Err(io::Error::from_raw_os_error(status));
    }
    // A plain `socket()` makes a handle every child process would inherit, which would keep this port open past the agent's end.
    // SAFETY: plain values, and no protocol information to read.
    let made = unsafe { WSASocketW(i32::from(AF_INET.0), SOCK_STREAM.0, IPPROTO_TCP.0, None, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT) }
        .map_err(|_| last_socket_error())?;
    // SAFETY: the socket WSASocketW just gave, which nothing else owns; this closes it however the rest goes.
    let socket = unsafe { OwnedSocket::from_raw_socket(made.0 as u64) };
    let on = 1_i32.to_ne_bytes();
    // SAFETY: an open socket and an option value alive for the call, whose bytes are the int this option takes.
    if unsafe { setsockopt(made, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, Some(&on)) } == SOCKET_ERROR {
        return Err(last_socket_error());
    }
    let address = SOCKADDR_IN {
        sin_family: AF_INET,
        sin_port: 0,
        sin_addr: IN_ADDR { S_un: IN_ADDR_0 { S_addr: u32::from_ne_bytes(Ipv4Addr::LOCALHOST.octets()) } },
        sin_zero: [0; 8],
    };
    // SAFETY: an open socket and the address, of the length given, alive for the call.
    if unsafe { bind(made, (&raw const address).cast::<SOCKADDR>(), size_of::<SOCKADDR_IN>() as i32) } == SOCKET_ERROR {
        return Err(last_socket_error());
    }
    // SAFETY: an open, bound socket.
    if unsafe { listen(made, BACKLOG) } == SOCKET_ERROR {
        return Err(last_socket_error());
    }
    Ok(TcpListener::from(socket))
}

/// Waits up to `wait_ms` for a connection to accept on `listener`; false when none came.
pub fn connection_waits(listener: &TcpListener, wait_ms: i32) -> bool {
    let mut waiting = WSAPOLLFD { fd: SOCKET(listener.as_raw_socket() as usize), events: POLLRDNORM, revents: WSAPOLL_EVENT_FLAGS(0) };
    // SAFETY: one WSAPOLLFD of a listener alive for the call, which `listener` keeps open.
    unsafe { WSAPoll(&raw mut waiting, 1, wait_ms) > 0 }
}

#[cfg(test)]
pub(super) mod tests {
    use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
    use std::os::windows::io::{AsRawSocket as _, FromRawSocket as _, OwnedSocket, RawSocket};
    use std::time::{Duration, Instant};

    use windows::core::PSTR;

    use windows::Win32::Foundation::{GetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT};
    use windows::Win32::NetworkManagement::IpHelper::{MIB_TCP_STATE_ESTAB, MIB_TCP_STATE_LISTEN, MIB_TCP_STATE_TIME_WAIT, MIB_TCPROW_OWNER_PID};
    use windows::Win32::Networking::WinSock::{
        AF_INET, AF_INET6, IN6_ADDR, IN6_ADDR_0, IPPROTO_TCP, SO_EXCLUSIVEADDRUSE, SO_REUSEADDR, SOCK_STREAM, SOCKADDR, SOCKADDR_IN, SOCKADDR_IN6, SOCKET,
        SOL_SOCKET, WSA_FLAG_NO_HANDLE_INHERIT, WSA_FLAG_OVERLAPPED, WSAGetLastError, WSASocketW, bind, getsockopt, listen, setsockopt,
    };

    use super::{BACKLOG, Row, alone_in, connection_waits, exclusive, listening_alone, listening_in, owner, owner_in, read, rows, settled_owner};

    /// A socket bound at `address`, with `option` set first, as any other program could: the Win32 error if it is refused.
    pub(in crate::home) fn bound_with(address: SocketAddr, option: Option<i32>) -> Result<OwnedSocket, i32> {
        drop(exclusive().expect("Winsock started"));
        let family = if address.is_ipv4() { AF_INET } else { AF_INET6 };
        // SAFETY: plain values, and no protocol information to read.
        let made = unsafe { WSASocketW(i32::from(family.0), SOCK_STREAM.0, IPPROTO_TCP.0, None, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT) }
            .expect("a socket");
        // SAFETY: the socket WSASocketW just gave, which nothing else owns.
        let socket = unsafe { OwnedSocket::from_raw_socket(made.0 as RawSocket) };
        if let Some(option) = option {
            let on = 1_i32.to_ne_bytes();
            // SAFETY: an open socket and an option value alive for the call.
            assert_eq!(unsafe { setsockopt(made, SOL_SOCKET, option, Some(&on)) }, 0);
        }
        // SAFETY: an open socket, and each address of the length given, alive for the call.
        let status = unsafe {
            match address {
                SocketAddr::V4(address) => {
                    let mut raw = SOCKADDR_IN { sin_family: AF_INET, sin_port: address.port().to_be(), ..Default::default() };
                    raw.sin_addr.S_un.S_addr = u32::from_ne_bytes(address.ip().octets());
                    bind(made, (&raw const raw).cast::<SOCKADDR>(), size_of::<SOCKADDR_IN>() as i32)
                }
                SocketAddr::V6(address) => {
                    let sin6_addr = IN6_ADDR { u: IN6_ADDR_0 { Byte: address.ip().octets() } };
                    let raw = SOCKADDR_IN6 { sin6_family: AF_INET6, sin6_port: address.port().to_be(), sin6_addr, ..Default::default() };
                    bind(made, (&raw const raw).cast::<SOCKADDR>(), size_of::<SOCKADDR_IN6>() as i32)
                }
            }
        };
        if status != 0 {
            // SAFETY: reads this thread's own last error.
            return Err(unsafe { WSAGetLastError() }.0);
        }
        Ok(socket)
    }

    /// `socket`, bound, made to listen.
    pub(in crate::home) fn listening(socket: OwnedSocket) -> TcpListener {
        // SAFETY: an open, bound socket.
        assert_eq!(unsafe { listen(SOCKET(socket.as_raw_socket() as usize), BACKLOG) }, 0);
        TcpListener::from(socket)
    }

    /// A listener at `port` of 127.0.0.1 with `SO_REUSEADDR` set, as a program could make to sit on a port or beside whoever holds it.
    pub(in crate::home) fn listening_beside(port: u16) -> TcpListener {
        listening(bound_with(SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Some(SO_REUSEADDR)).expect("bound"))
    }

    fn at(port: u16) -> SocketAddrV4 {
        SocketAddrV4::new(Ipv4Addr::LOCALHOST, port)
    }

    fn v4(address: SocketAddr) -> SocketAddrV4 {
        match address {
            SocketAddr::V4(address) => address,
            SocketAddr::V6(_) => panic!("a loopback address of IPv4"),
        }
    }

    fn inherits(socket: RawSocket) -> bool {
        let mut flags = 0_u32;
        // SAFETY: a socket's handle alive for the call and a place for its flags.
        unsafe { GetHandleInformation(HANDLE(socket as *mut _), &raw mut flags) }.expect("its flags");
        flags & HANDLE_FLAG_INHERIT.0 != 0
    }

    fn exclusive_is_set(listener: &TcpListener) -> bool {
        let (mut value, mut length) = (0_i32, size_of::<i32>() as i32);
        // SAFETY: an open socket, and a place for the int this option is, of the length given.
        let status = unsafe {
            getsockopt(SOCKET(listener.as_raw_socket() as usize), SOL_SOCKET, SO_EXCLUSIVEADDRUSE, PSTR((&raw mut value).cast::<u8>()), &raw mut length)
        };
        assert_eq!(status, 0);
        value != 0
    }

    #[test]
    fn a_row_is_read_as_the_system_writes_it() {
        let row = MIB_TCPROW_OWNER_PID {
            dwState: MIB_TCP_STATE_ESTAB.0 as u32,
            dwLocalAddr: u32::from_ne_bytes([127, 0, 0, 1]),
            // Port 8080 is 0x1F90, 0x1F 0x90 in memory in network order. Its upper 16 bits may hold anything.
            dwLocalPort: u32::from(8080_u16.to_be()) | 0xABCD_0000,
            dwRemoteAddr: u32::from_ne_bytes([127, 0, 0, 2]),
            dwRemotePort: u32::from(443_u16.to_be()),
            dwOwningPid: 77,
        };
        assert_eq!(
            read(&row),
            Row {
                state: MIB_TCP_STATE_ESTAB.0 as u32,
                local: SocketAddrV4::new(Ipv4Addr::new(127, 0, 0, 1), 8080),
                remote: SocketAddrV4::new(Ipv4Addr::new(127, 0, 0, 2), 443),
                pid: 77,
            }
        );
    }

    #[test]
    fn a_table_that_counts_more_than_it_holds_is_no_table() {
        assert_eq!(rows(&[]), None);
        assert_eq!(rows(&[0]), Some(Vec::new()));
        assert_eq!(rows(&[1]), None);
        assert_eq!(rows(&[u32::MAX]), None);
        let row = [5, u32::from_ne_bytes([127, 0, 0, 1]), u32::from(1_u16.to_be()), u32::from_ne_bytes([127, 0, 0, 1]), u32::from(2_u16.to_be()), 9];
        let mut whole = vec![1];
        whole.extend_from_slice(&row);
        assert_eq!(rows(&whole).expect("a row")[0].pid, 9);
        assert_eq!(rows(&whole[..whole.len() - 1]), None, "cut short");
    }

    #[test]
    fn only_the_exact_four_numbers_name_an_owner() {
        let established = MIB_TCP_STATE_ESTAB.0 as u32;
        let (client, server) = (at(50_000), at(60_000));
        let table = [
            Row { state: established, local: server, remote: client, pid: 11 },
            Row { state: established, local: client, remote: server, pid: 22 },
            Row { state: established, local: at(50_001), remote: server, pid: 33 },
            Row { state: MIB_TCP_STATE_TIME_WAIT.0 as u32, local: at(50_002), remote: server, pid: 44 },
            Row { state: established, local: at(50_003), remote: server, pid: 0 },
        ];
        assert_eq!(owner_in(&table, client, server), Some(22), "the other end's row, not this end's");
        assert_eq!(owner_in(&table, server, client), Some(11));
        assert_eq!(owner_in(&table, at(50_001), at(60_001)), None, "another port at the far end");
        assert_eq!(owner_in(&table, SocketAddrV4::new(Ipv4Addr::new(127, 0, 0, 2), 50_001), server), None, "another address");
        assert_eq!(owner_in(&table, at(50_002), server), None, "a connection going away names nobody");
        assert_eq!(owner_in(&table, at(50_003), server), None, "the system's own row names nobody");
        assert_eq!(owner_in(&[], client, server), None);
        let listening_row = [Row { state: MIB_TCP_STATE_LISTEN.0 as u32, local: server, remote: at(0), pid: 11 }];
        assert!(listening_in(&listening_row, 11, server));
        assert!(!listening_in(&listening_row, 12, server), "someone else's");
        assert!(!listening_in(&listening_row, 11, at(60_001)), "another port");
        assert!(!listening_in(&table, 11, server), "a connection isn't a listener");
    }

    #[test]
    fn the_system_names_this_process_at_both_ends_of_its_own_connection() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a listener");
        let client = TcpStream::connect(listener.local_addr().expect("its address")).expect("connected");
        let (accepted, _) = listener.accept().expect("accepted");
        let (near, far) = (v4(accepted.local_addr().expect("this end")), v4(accepted.peer_addr().expect("that end")));
        let this = std::process::id();
        assert_eq!(owner(far, near), Some(this));
        assert_eq!(owner(near, far), Some(this));
        assert_eq!(owner(far, at(near.port().wrapping_add(1))), None);
        assert_eq!(settled_owner(far, near, Duration::ZERO), Some(this));
        let started = Instant::now();
        assert_eq!(settled_owner(far, at(near.port().wrapping_add(1)), Duration::from_millis(20)), None);
        assert!(started.elapsed() >= Duration::from_millis(20), "looked for as long as it was told");
        drop((client, accepted));
    }

    #[test]
    fn a_port_is_held_alone_only_when_every_listener_at_that_very_address_is_its_owners() {
        let listen = |local: SocketAddrV4, pid: u32| Row { state: MIB_TCP_STATE_LISTEN.0 as u32, local, remote: at(0), pid };
        let (server, any) = (at(60_000), SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 60_000));
        assert!(alone_in(&[listen(server, 11)], 11, server));
        assert!(alone_in(&[listen(server, 11), listen(server, 11)], 11, server), "two sockets of one process");
        assert!(!alone_in(&[listen(server, 11), listen(server, 12)], 11, server), "another process beside it");
        assert!(!alone_in(&[listen(server, 12), listen(server, 11)], 11, server), "whichever row comes first");
        assert!(!alone_in(&[listen(server, 12)], 11, server), "someone else's");
        assert!(!alone_in(&[], 11, server), "nobody listens");
        assert!(!alone_in(&[listen(at(60_001), 11)], 11, server), "another port");
        // What is addressed to 127.0.0.1 goes to the socket bound to exactly that, never to one on the wildcard beside it.
        assert!(alone_in(&[listen(server, 11), listen(any, 12)], 11, server));
        let connected = Row { state: MIB_TCP_STATE_ESTAB.0 as u32, local: server, remote: at(50_000), pid: 12 };
        assert!(alone_in(&[listen(server, 11), connected], 11, server), "a connection isn't a listener");
    }

    #[test]
    fn this_process_listens_alone_on_a_port_of_its_own() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a listener");
        let port = v4(listener.local_addr().expect("its address"));
        assert!(listening_alone(std::process::id(), port));
        assert!(!listening_alone(std::process::id().wrapping_add(4), port));
        drop(listener);
        assert!(!listening_alone(std::process::id(), port), "not once it stopped");
    }

    #[test]
    fn a_port_is_said_to_listen_only_for_its_owner_and_only_while_it_does() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a listener");
        let port = v4(listener.local_addr().expect("its address"));
        assert!(super::listening(std::process::id(), port));
        assert!(!super::listening(std::process::id().wrapping_add(4), port));
        drop(listener);
        assert!(!super::listening(std::process::id(), port));
    }

    #[test]
    fn an_exclusive_listener_is_on_loopback_at_a_port_of_its_own_and_no_child_inherits_it() {
        let listener = exclusive().expect("a listener");
        let address = v4(listener.local_addr().expect("its address"));
        assert_eq!(*address.ip(), Ipv4Addr::LOCALHOST);
        assert_ne!(address.port(), 0);
        assert!(exclusive_is_set(&listener));
        assert!(!exclusive_is_set(&TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a plain listener")), "as `std` would make it");
        assert!(!inherits(listener.as_raw_socket()), "a child holding it would keep the port past the agent's end");
        assert!(!connection_waits(&listener, 0), "nobody yet");
        let client = TcpStream::connect(address).expect("connected");
        assert!(connection_waits(&listener, 5000));
        let (accepted, _) = listener.accept().expect("accepted");
        assert_eq!(accepted.peer_addr().expect("that end"), client.local_addr().expect("this end"));
    }
}
