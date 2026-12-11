//! Windows' side of an update: before the downloaded setup may run, Windows itself must find its Authenticode signature valid
//! (`WinVerifyTrust`, with no window and nothing asked), and the certificate it was signed with must be issued to the publisher compiled into
//! this build (`SYLO_WIN_PUBLISHER`, the organization the release signing certificate names). The second check, after the channel key's, so a
//! leaked update key alone can't ship code.
//!
//! A build made without a publisher (before the signing certificate exists, every Windows build so far) checks the minisign signature alone,
//! and says so once in its log at launch. The publisher is read at build time like the channel, never from the page or the feed.

/// The publisher compiled into this build, when there is one.
fn compiled() -> Option<&'static str> {
    option_env!("SYLO_WIN_PUBLISHER").filter(|publisher| !publisher.trim().is_empty())
}

/// The publisher this build's updates, and on a PC that hosts its runtime component (`home::component`), must be signed by, when it names one.
#[cfg(windows)]
pub fn publisher() -> Option<&'static str> {
    compiled()
}

#[cfg(windows)]
pub use trust::signer_organization;

/// Whether a signer's organization, as the certificate names it, is the publisher's: exactly, as Windows shows it.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn ours(publisher: &str, signer: &str) -> bool {
    !publisher.trim().is_empty() && signer == publisher
}

/// Whether this build's updates go without the publisher check: a Windows build made with no publisher. Other systems have their own check.
pub fn checks_nothing() -> bool {
    cfg!(windows) && compiled().is_none()
}

/// The second check of a downloaded setup, where a publisher is compiled in.
#[cfg(windows)]
pub fn vouch(archive: &[u8]) -> Result<(), super::Failure> {
    use std::io::Write;

    let Some(publisher) = compiled() else {
        return Ok(());
    };
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.as_nanos()).unwrap_or_default();
    let path = std::env::temp_dir().join(format!("sylo-update-{}-{nanos}.exe", std::process::id()));
    let written = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).and_then(|mut file| file.write_all(archive));
    let signer = written.ok().and_then(|()| trust::signer_organization(&path));
    let _ = std::fs::remove_file(&path);
    match signer {
        Some(signer) if ours(publisher, &signer) => Ok(()),
        _ => Err(super::Failure::Publisher),
    }
}

/// `WinVerifyTrust` and the signer's certificate, by hand: wintrust's and crypt32's declarations as their headers (WinTrust.h, WinCrypt.h)
/// give them, for x64 and ARM64.
#[cfg(windows)]
#[allow(unsafe_code)]
mod trust {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    type Handle = *mut c_void;

    #[repr(C)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    /// WINTRUST_ACTION_GENERIC_VERIFY_V2: Authenticode's policy.
    const GENERIC_VERIFY_V2: Guid = Guid { data1: 0x00AA_C56B, data2: 0xCD44, data3: 0x11D0, data4: [0x8C, 0xC2, 0x00, 0xC0, 0x4F, 0xC2, 0x95, 0xEE] };

    #[repr(C)]
    struct FileInfo {
        size: u32,
        path: *const u16,
        file: Handle,
        known_subject: *const Guid,
    }

    #[repr(C)]
    struct TrustData {
        size: u32,
        policy_callback_data: *mut c_void,
        sip_client_data: *mut c_void,
        ui_choice: u32,
        revocation_checks: u32,
        union_choice: u32,
        file: *mut FileInfo,
        state_action: u32,
        state_data: Handle,
        url_reference: *mut u16,
        provider_flags: u32,
        ui_context: u32,
        signature_settings: *mut c_void,
    }

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    /// The start of CRYPT_PROVIDER_SGNR: only the chain is read.
    #[repr(C)]
    struct Signer {
        size: u32,
        verify_as_of: FileTime,
        chain_length: u32,
        chain: *const ProviderCert,
    }

    /// The start of CRYPT_PROVIDER_CERT: only the certificate is read.
    #[repr(C)]
    struct ProviderCert {
        size: u32,
        cert: *const c_void,
    }

    const WTD_UI_NONE: u32 = 2;
    const WTD_REVOKE_NONE: u32 = 0;
    const WTD_CHOICE_FILE: u32 = 1;
    const WTD_STATEACTION_VERIFY: u32 = 1;
    const WTD_STATEACTION_CLOSE: u32 = 2;
    const WTD_REVOCATION_CHECK_NONE: u32 = 0x10;
    const CERT_NAME_ATTR_TYPE: u32 = 3;
    /// szOID_ORGANIZATION_NAME, the certificate subject's O.
    const ORGANIZATION: &std::ffi::CStr = c"2.5.4.10";
    /// INVALID_HANDLE_VALUE as the window: no interactive user is asked anything.
    const NO_WINDOW: Handle = std::ptr::without_provenance_mut(usize::MAX);

    // SAFETY: wintrust's declarations, as WinTrust.h gives them.
    #[link(name = "wintrust")]
    unsafe extern "system" {
        fn WinVerifyTrust(window: Handle, action: *mut Guid, data: *mut c_void) -> i32;
        fn WTHelperProvDataFromStateData(state: Handle) -> *mut c_void;
        fn WTHelperGetProvSignerFromChain(provider: *mut c_void, signer: u32, counter_signer: i32, counter_index: u32) -> *const Signer;
    }

    // SAFETY: crypt32's declaration, as WinCrypt.h gives it.
    #[link(name = "crypt32")]
    unsafe extern "system" {
        fn CertGetNameStringW(cert: *const c_void, kind: u32, flags: u32, type_parameter: *const c_void, name: *mut u16, length: u32) -> u32;
    }

    /// The organization the file's Authenticode signer certificate names, when Windows finds the signature valid; `None` otherwise.
    pub fn signer_organization(path: &Path) -> Option<String> {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut file = FileInfo { size: size_of::<FileInfo>() as u32, path: wide.as_ptr(), file: std::ptr::null_mut(), known_subject: std::ptr::null() };
        let mut data = TrustData {
            size: size_of::<TrustData>() as u32,
            policy_callback_data: std::ptr::null_mut(),
            sip_client_data: std::ptr::null_mut(),
            ui_choice: WTD_UI_NONE,
            revocation_checks: WTD_REVOKE_NONE,
            union_choice: WTD_CHOICE_FILE,
            file: &raw mut file,
            state_action: WTD_STATEACTION_VERIFY,
            state_data: std::ptr::null_mut(),
            url_reference: std::ptr::null_mut(),
            provider_flags: WTD_REVOCATION_CHECK_NONE,
            ui_context: 0,
            signature_settings: std::ptr::null_mut(),
        };
        let mut action = GENERIC_VERIFY_V2;
        // SAFETY: `action` and `data` (with the `file` and `wide` it points to) live across both calls; the second releases the state the first made.
        let trusted = unsafe { WinVerifyTrust(NO_WINDOW, &raw mut action, (&raw mut data).cast()) } == 0;
        let organization = if trusted { organization(data.state_data) } else { None };
        data.state_action = WTD_STATEACTION_CLOSE;
        // SAFETY: as above; closing a state that is null or already released is a no-op the API allows.
        let _ = unsafe { WinVerifyTrust(NO_WINDOW, &raw mut action, (&raw mut data).cast()) };
        organization
    }

    /// The signer certificate's organization, from the state a successful verification left.
    fn organization(state: Handle) -> Option<String> {
        // SAFETY: `state` is the verification's live state, still open.
        let provider = unsafe { WTHelperProvDataFromStateData(state) };
        if provider.is_null() {
            return None;
        }
        // SAFETY: `provider` is the state's provider data; the first signer, not a counter-signer.
        let signer = unsafe { WTHelperGetProvSignerFromChain(provider, 0, 0, 0) };
        if signer.is_null() {
            return None;
        }
        // SAFETY: a non-null signer the API gave, valid while the state is open; its chain holds `chain_length` entries, the signer's own first.
        let cert = unsafe {
            let signer = &*signer;
            if signer.chain_length == 0 || signer.chain.is_null() {
                return None;
            }
            (*signer.chain).cert
        };
        if cert.is_null() {
            return None;
        }
        // SAFETY: `cert` is a live certificate context; a null buffer asks for the length, terminator included.
        let length = unsafe { CertGetNameStringW(cert, CERT_NAME_ATTR_TYPE, 0, ORGANIZATION.as_ptr().cast(), std::ptr::null_mut(), 0) };
        if length <= 1 {
            return None;
        }
        let mut name = vec![0_u16; length as usize];
        // SAFETY: `name` is `length` writable UTF-16 units.
        let written = unsafe { CertGetNameStringW(cert, CERT_NAME_ATTR_TYPE, 0, ORGANIZATION.as_ptr().cast(), name.as_mut_ptr(), length) };
        let written = (written as usize).saturating_sub(1).min(name.len());
        String::from_utf16(&name[..written]).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::{checks_nothing, compiled, ours};

    #[test]
    fn only_the_compiled_publisher_signs_an_update() {
        assert!(ours("Example Publisher Ltd", "Example Publisher Ltd"));
        assert!(!ours("Example Publisher Ltd", "Example Publisher"));
        assert!(!ours("Example Publisher Ltd", "example publisher ltd"), "exactly as the certificate names it");
        assert!(!ours("Example Publisher Ltd", "Example Publisher Ltd "));
        assert!(!ours("", ""), "no publisher is nobody's");
        assert!(!ours(" ", " "));
    }

    #[test]
    fn a_windows_build_without_a_publisher_says_its_check_is_off() {
        assert_eq!(checks_nothing(), cfg!(windows) && compiled().is_none());
        if !cfg!(windows) {
            assert!(!checks_nothing(), "the Mac and Linux have their own check, or none to make");
        }
    }
}
