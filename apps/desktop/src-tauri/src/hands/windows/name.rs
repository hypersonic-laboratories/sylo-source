//! The PC's name as the person gave it under Settings, System, About ("Rename this PC"), which their other devices show for this host: its DNS
//! host name, in the letters they typed and at its full length, where `COMPUTERNAME` holds the NetBIOS form of it, in capitals and cut to 15
//! characters. Read from the system each time it is said, never from the page or a frame. The host's connection, its hands and the extension's
//! native host all say this one name, so the sheet that sets a name the extension said beside this computer's compares like with like.
//!
//! The name is whatever the person or an administrator set: content, shown through the fences every label goes through, and never read as
//! anything else.

#![allow(unsafe_code)]

use windows::Win32::System::SystemInformation::{ComputerNamePhysicalDnsHostname, GetComputerNameExW};
use windows::core::PWSTR;

/// Room for the name in UTF-16 units, its ending zero included: a DNS host name is 63 characters at most.
const ROOM: u32 = 256;

/// The name typed for this PC itself, not for a cluster it is part of; `None` when the system gives none.
fn typed() -> Option<String> {
    let mut buffer = [0_u16; ROOM as usize];
    let mut length = ROOM;
    // SAFETY: a buffer of `length` units alive for the call, which writes no more and sets `length` to the units it wrote, the zero not counted.
    unsafe { GetComputerNameExW(ComputerNamePhysicalDnsHostname, Some(PWSTR(buffer.as_mut_ptr())), &raw mut length) }.ok()?;
    String::from_utf16(buffer.get(..usize::try_from(length).ok()?)?).ok()
}

/// The first of `names` that says anything, trimmed.
fn said(names: [Option<String>; 2]) -> Option<String> {
    names.into_iter().flatten().map(|name| String::from(name.trim())).find(|name| !name.is_empty())
}

/// The computer's name: the one typed, else the session's `COMPUTERNAME`, or `None` when both are missing or blank.
pub fn computer() -> Option<String> {
    said([typed(), std::env::var("COMPUTERNAME").ok()])
}

#[cfg(test)]
mod tests {
    use super::{computer, said, typed};

    #[test]
    fn the_name_is_the_one_typed_and_not_its_short_form_in_capitals() {
        let name = computer().expect("a name");
        assert_eq!(Some(&name), typed().as_ref(), "the system gives this PC's name with nothing to trim");
        assert!(!name.trim().is_empty() && name == name.trim());
        assert!(name.chars().count() <= 63, "a DNS host name's length");
        assert_eq!(computer(), Some(name.clone()), "the same when asked again");
        let short: String = name.to_uppercase().chars().take(15).collect();
        match std::env::var("COMPUTERNAME") {
            Ok(netbios) if netbios == short => {}
            // A policy can set the two names apart, and then nothing ties one to the other.
            _ => eprintln!("skipped: this PC's NetBIOS name is not its DNS host name in capitals, cut to 15"),
        }
        // The system's own `hostname` program prints the host name as typed: read apart from this code, it is the same text.
        let system = std::env::var_os("SystemRoot").map(std::path::PathBuf::from).expect("the Windows folder");
        let printed = std::process::Command::new(system.join("System32").join("hostname.exe")).output().expect("hostname runs");
        assert_eq!(String::from_utf8_lossy(&printed.stdout).trim(), name);
        let code = include_str!("name.rs").split("#[cfg(test)]").next().expect("the code");
        assert!(code.contains("GetComputerNameExW(ComputerNamePhysicalDnsHostname,") && !code.contains("NetBIOS,") && !code.contains("ComputerNameDns"));
        assert!(code.contains(r#"said([typed(), std::env::var("COMPUTERNAME").ok()])"#), "the session's name stands in only where none was typed");
    }

    #[test]
    fn a_blank_name_falls_back_and_two_blank_names_are_none() {
        let name = |text: &str| Some(String::from(text));
        assert_eq!(said([name(" Anas-Workstation-2 "), name("ANAS-WORKSTATIO")]), name("Anas-Workstation-2"));
        assert_eq!(said([name(" \t"), name(" ANAS-PC ")]), name("ANAS-PC"));
        assert_eq!(said([None, name("ANAS-PC")]), name("ANAS-PC"));
        assert_eq!(said([name("Anas-PC"), None]), name("Anas-PC"));
        assert_eq!(said([name(""), name("  ")]), None);
        assert_eq!(said([None, None]), None);
    }
}
