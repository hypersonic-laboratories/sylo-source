use std::collections::HashMap;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use super::{Arch, Check, PROGRAM, code_digest, safe_place, verify};
use crate::hands::testing::TempDir;
use crate::home::component::{Pin, Refusal, Source, fetch, ready};
use crate::home::pin::PIN;
use crate::home::private;
use crate::updates::testing::TestKey;

/// A program as the linker leaves one, then as signtool leaves it when `signature` is given: an x64 PE32+ of one section holding `code`, its
/// headers in 512 bytes, and the certificate table at its end with the checksum set. tools/src/home-component.fixture.ts makes the same bytes.
fn pe(code: &[u8], signature: Option<&[u8]>, checksum: u32) -> Vec<u8> {
    let raw = code.len().div_ceil(512) * 512;
    let mut head = vec![0_u8; 512];
    let put = |head: &mut Vec<u8>, at: usize, bytes: &[u8]| head[at..at + bytes.len()].copy_from_slice(bytes);
    put(&mut head, 0, b"MZ");
    put(&mut head, 0x3c, &64_u32.to_le_bytes());
    put(&mut head, 64, b"PE\0\0");
    for (at, value) in [(68, 0x8664_u16), (70, 1), (84, 240), (86, 0x22)] {
        put(&mut head, at, &value.to_le_bytes());
    }
    let header = 88;
    put(&mut head, header, &0x20b_u16.to_le_bytes());
    for (at, value) in [(32, 0x1000_u32), (36, 512), (60, 512), (64, checksum), (108, 16)] {
        put(&mut head, header + at, &value.to_le_bytes());
    }
    let section = header + 240;
    put(&mut head, section, b".text\0\0\0");
    let length = u32::try_from(code.len()).expect("small");
    for (at, value) in [(8, length), (12, 0x1000), (16, u32::try_from(raw).expect("small")), (20, 512)] {
        put(&mut head, section + at, &value.to_le_bytes());
    }
    let mut out = head;
    out.extend(code);
    out.resize(512 + raw, 0);
    if let Some(signature) = signature {
        let mut padded = signature.to_vec();
        padded.resize(signature.len().div_ceil(8) * 8, 0);
        let (offset, size) = (u32::try_from(out.len()).expect("small"), u32::try_from(padded.len()).expect("small"));
        put(&mut out, header + 144, &offset.to_le_bytes());
        put(&mut out, header + 148, &size.to_le_bytes());
        out.extend(padded);
    }
    out
}

fn digest_of(program: &[u8]) -> Option<[u8; 32]> {
    code_digest(program, program.len() as u64)
}

fn hex(digest: [u8; 32]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The digest of a program of `code`, however it is signed.
fn digest(code: &[u8]) -> [u8; 32] {
    digest_of(&pe(code, Some(b"any signature at all"), 7)).expect("a digest")
}

#[test]
fn a_programs_code_digest_is_the_tools_and_the_same_however_it_is_signed() {
    let ours = digest_of(&pe(b"the runtime", None, 0)).expect("a digest");
    // The vector tools/src/home-component.test.ts checks its own digest against: the two must agree.
    assert_eq!(hex(ours), "bc2365105ebab713aca7280d9ca4fbac3babab7b4dd37cc611a0e103a6eb4308");
    assert_eq!(digest_of(&pe(b"the runtime", Some(b"our signature"), 0x1234)), Some(ours), "signed");
    assert_eq!(digest_of(&pe(b"the runtime", Some(b"another, much longer signature, with a certificate chain"), 99)), Some(ours), "signed again");
    let other = digest_of(&pe(b"the runtimf", None, 0)).expect("a digest");
    assert_eq!(hex(other), "70c86f5df3efb63624fd98c57786933a82a95c94cc5200f6c155de90ba53e6af", "a byte of the code changed");
    // A program read from a file the same as from memory.
    let dir = TempDir::new("home-pe-digest");
    let path = dir.path().join("program.exe");
    fs::write(&path, pe(b"the runtime", Some(b"our signature"), 1)).expect("written");
    let file = fs::File::open(&path).expect("opened");
    assert_eq!(code_digest(file, fs::metadata(&path).expect("there").len()), Some(ours));
}

#[test]
fn a_program_whose_code_cant_be_read_has_no_digest() {
    let program = pe(b"the runtime", None, 0);
    let signed = pe(b"the runtime", Some(b"our signature"), 0);
    let changed = |base: &[u8], at: usize, bytes: &[u8]| {
        let mut copy = base.to_vec();
        copy[at..at + bytes.len()].copy_from_slice(bytes);
        copy
    };
    let mut appended = signed.clone();
    appended.push(0);
    assert_eq!(digest_of(&appended), None, "a byte after the certificate table");
    let mut after_code = program.clone();
    after_code.push(1);
    assert_eq!(digest_of(&after_code), None, "a byte after the code of an unsigned program");
    let mut zeros = program.clone();
    zeros.extend([0_u8; 8]);
    assert_eq!(digest_of(&zeros), None, "more zeros than signtool's padding");
    assert_eq!(digest_of(&signed[..signed.len() - 1]), None, "cut short");
    assert_eq!(digest_of(&program[..600]), None, "its section cut short");
    assert_eq!(digest_of(b""), None, "nothing");
    assert_eq!(digest_of(&changed(&program, 0, b"ZM")), None, "no MZ");
    assert_eq!(digest_of(&changed(&program, 64, b"PE\0\x01")), None, "no PE");
    assert_eq!(digest_of(&changed(&program, 68, &0x014c_u16.to_le_bytes())), None, "a 32-bit program");
    assert_eq!(digest_of(&changed(&program, 68, &0xaa64_u16.to_le_bytes())), None, "an ARM64 program");
    assert_eq!(digest_of(&changed(&program, 88, &0x10b_u16.to_le_bytes())), None, "PE32");
    assert_eq!(digest_of(&changed(&program, 70, &0_u16.to_le_bytes())), None, "no section");
    assert_eq!(digest_of(&changed(&program, 88 + 108, &4_u32.to_le_bytes())), None, "no certificate table's entry");
    assert_eq!(digest_of(&changed(&program, 88 + 60, &4096_u32.to_le_bytes())), None, "headers past the file");
    assert_eq!(digest_of(&changed(&program, 328 + 20, &256_u32.to_le_bytes())), None, "a section inside the headers");
    assert_eq!(digest_of(&changed(&program, 88 + 144, &16_u32.to_le_bytes())), None, "a certificate table's place with no size");
    let offset = u32::try_from(program.len()).expect("small");
    assert_eq!(digest_of(&changed(&signed, 88 + 144, &(offset + 4).to_le_bytes())), None, "a certificate table off its 8 bytes");
}

/// Code that doesn't end on 8 bytes: signtool puts zeros after it before the certificate table, which change nothing, and nothing else may be there.
#[test]
fn signtools_padding_is_read_as_nothing_and_anything_else_there_refuses_the_program() {
    let mut code = pe(b"the runtime", None, 0);
    code[328 + 16..328 + 20].copy_from_slice(&11_u32.to_le_bytes());
    code.truncate(512 + 11);
    let unsigned = digest_of(&code).expect("a program whose code ends at its end");
    let signed = |padding: &[u8]| {
        let mut bytes = code.clone();
        bytes.extend(padding);
        let offset = u32::try_from(bytes.len()).expect("small");
        bytes[88 + 144..88 + 148].copy_from_slice(&offset.to_le_bytes());
        bytes[88 + 148..88 + 152].copy_from_slice(&16_u32.to_le_bytes());
        bytes.extend(b"our signature\0\0\0");
        bytes
    };
    assert_eq!(digest_of(&signed(&[0; 5])), Some(unsigned), "signed, with signtool's padding");
    assert_eq!(digest_of(&signed(&[0, 0, 1, 0, 0])), None, "something but zeros there");
    let mut padded = code.clone();
    padded.extend([0; 5]);
    assert_eq!(digest_of(&padded), Some(unsigned), "an unsigned copy padded the same way");
}

/// Cloudflare's own program, as pnpm installed it on this computer for the pinned version (none where its packages for Windows aren't installed).
fn installed_workerd() -> Option<PathBuf> {
    let package = format!("@cloudflare+workerd-windows-64@{}", PIN.version);
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../node_modules/.pnpm")
        .join(package)
        .join("node_modules/@cloudflare/workerd-windows-64/bin/workerd.exe");
    path.is_file().then_some(path)
}

/// The real program: its code is what the pin says, unsigned as Cloudflare publishes it and with a certificate table appended and the checksum set,
/// as signtool leaves it. tools/ci/rust.sh desktop home-component checks it again in the release, before and after it is signed.
#[test]
fn cloudflares_program_has_the_pinned_digest_signed_or_not() {
    let Some(path) = installed_workerd() else {
        eprintln!("no workerd.exe for {} installed here: nothing to read", PIN.version);
        return;
    };
    let program = fs::read(&path).expect("the program");
    assert_eq!(digest_of(&program), Some(PIN.windows_x64), "unsigned, as published");
    let file = fs::File::open(&path).expect("opened");
    assert_eq!(code_digest(file, program.len() as u64), Some(PIN.windows_x64), "read from its file");
    let mut signed = program.clone();
    let header = usize::try_from(u32::from_le_bytes(program[0x3c..0x40].try_into().expect("four bytes"))).expect("small") + 24;
    let certificates = b"a certificate table, as signtool writes one".repeat(40);
    signed[header + 64..header + 68].copy_from_slice(&0x05f5_e100_u32.to_le_bytes());
    let (offset, size) = (u32::try_from(program.len()).expect("small"), u32::try_from(certificates.len().div_ceil(8) * 8).expect("small"));
    signed[header + 144..header + 148].copy_from_slice(&offset.to_le_bytes());
    signed[header + 148..header + 152].copy_from_slice(&size.to_le_bytes());
    signed.extend(&certificates);
    signed.resize(program.len() + size as usize, 0);
    assert_eq!(digest_of(&signed), Some(PIN.windows_x64), "signed");
    let middle = program.len() / 2;
    signed[middle] ^= 0xff;
    assert_ne!(digest_of(&signed), Some(PIN.windows_x64), "its code changed");
}

/// A check that takes whatever `signer` says the file's signer is, for this build's publisher `publisher`.
fn check(publisher: Option<&'static str>, signer: fn(&Path) -> Option<String>) -> Check {
    Check { publisher, signer }
}

fn unsigned(_: &Path) -> Option<String> {
    None
}

fn signed_by_us(_: &Path) -> Option<String> {
    Some(String::from("Example Publisher Ltd"))
}

fn signed_by_others(_: &Path) -> Option<String> {
    Some(String::from("Someone Else Ltd"))
}

/// A private `runtime\` folder with a program of `code` in its version's folder.
fn runtime_with(dir: &TempDir, code: &[u8]) -> (PathBuf, PathBuf) {
    let runtime = dir.path().join("runtime");
    private::folder(&runtime).expect("a private folder");
    private::folder(&runtime.join("1.2.3")).expect("a private folder");
    let path = runtime.join("1.2.3").join(PROGRAM);
    private::new_file(&path).expect("a program").write_all(&pe(code, None, 0)).expect("written");
    (runtime, path)
}

#[test]
fn a_component_is_vouched_for_only_in_its_private_place_with_the_pinned_digest() {
    let dir = TempDir::new("home-component-win");
    let (runtime, path) = runtime_with(&dir, b"the runtime");
    let pinned = digest(b"the runtime");
    let verified = verify(&path, &runtime, "1.2.3", &pinned, Arch::X64, &check(None, unsigned)).expect("vouched for");
    assert_eq!((verified.path(), verified.version()), (path.as_path(), "1.2.3"));
    assert_eq!(verify(&path, &runtime, "1.2.3", &digest(b"another"), Arch::X64, &check(None, unsigned)), Err(Refusal::Digest));
    // Anything after its code, which no signature would cover.
    let longer = runtime.join("1.2.3").join("longer.exe");
    let mut bytes = pe(b"the runtime", None, 0);
    bytes.extend(b"more");
    private::new_file(&longer).expect("made").write_all(&bytes).expect("written");
    assert_eq!(verify(&longer, &runtime, "1.2.3", &pinned, Arch::X64, &check(None, unsigned)), Err(Refusal::Digest));
    // Reachable by others, the file or its folder.
    crate::home::private::tests::opened_up(&path);
    assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::X64, &check(None, unsigned)), Err(Refusal::Place));
    let other = TempDir::new("home-component-win-folder");
    let (runtime, path) = runtime_with(&other, b"the runtime");
    crate::home::private::tests::opened_up(path.parent().expect("its folder"));
    assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::X64, &check(None, unsigned)), Err(Refusal::Place));
}

#[test]
fn where_this_build_names_a_publisher_only_its_signature_vouches() {
    let dir = TempDir::new("home-component-publisher");
    let (runtime, path) = runtime_with(&dir, b"the runtime");
    let pinned = digest(b"the runtime");
    let ours = Some("Example Publisher Ltd");
    assert!(verify(&path, &runtime, "1.2.3", &pinned, Arch::X64, &check(ours, signed_by_us)).is_ok());
    assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::X64, &check(ours, unsigned)), Err(Refusal::Unsigned), "no valid signature");
    assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::X64, &check(ours, signed_by_others)), Err(Refusal::Publisher));
    assert!(verify(&path, &runtime, "1.2.3", &pinned, Arch::X64, &check(None, signed_by_others)).is_ok(), "a build that names none checks no signature");
    // Windows' own check, on a file it finds no signature on: this test program.
    let program = std::env::current_exe().expect("this test program");
    assert_eq!(crate::updates::signer_organization(&program), None);
}

/// A junction at `link` to `target`, which needs no privilege, as `mklink /J` makes it.
fn junction(link: &Path, target: &Path) -> bool {
    std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[test]
fn a_link_or_a_second_name_in_the_components_place_is_refused() {
    let dir = TempDir::new("home-component-win-link");
    let (runtime, path) = runtime_with(&dir, b"the runtime");
    let pinned = digest(b"the runtime");
    // Its version's folder a junction to the real one.
    let version = runtime.join("9.9.9");
    if junction(&version, path.parent().expect("its folder")) {
        assert_eq!(verify(&version.join(PROGRAM), &runtime, "9.9.9", &pinned, Arch::X64, &check(None, unsigned)), Err(Refusal::Place));
    } else {
        eprintln!("no junction could be made here");
    }
    // A second name for it, which a hard link gives.
    let hard = runtime.join("1.2.3").join("hard.exe");
    fs::hard_link(&path, &hard).expect("a hard link");
    assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::X64, &check(None, unsigned)), Err(Refusal::Place));
    fs::remove_file(&hard).expect("removed");
    // A file link, where this account may make one.
    let linked = runtime.join("1.2.3").join("linked.exe");
    if std::os::windows::fs::symlink_file(&path, &linked).is_ok() {
        assert_eq!(verify(&linked, &runtime, "1.2.3", &pinned, Arch::X64, &check(None, unsigned)), Err(Refusal::Place));
    }
    // Outside the runtime's folder, or reached through `..`.
    assert_eq!(safe_place(&dir.path().join(PROGRAM), &runtime), Err(Refusal::Place));
    assert_eq!(safe_place(&runtime.join("1.2.3").join("..").join("1.2.3").join(PROGRAM), &runtime), Err(Refusal::Place));
    assert_eq!(safe_place(&path, &runtime), Ok(()));
}

/// Files served by a test, by name.
#[derive(Default)]
struct Served(HashMap<String, Vec<u8>>);

impl Source for Served {
    fn get(&self, name: &str) -> Result<Vec<u8>, Refusal> {
        self.0.get(name).cloned().ok_or(Refusal::Download)
    }
}

fn gzip(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(bytes).expect("written");
    encoder.finish().expect("gzipped")
}

const PACK: &str = "workerd-windows-x64.gz";

fn served(key: &TestKey, code: &[u8]) -> Served {
    let archive = gzip(&pe(code, None, 0));
    let signature = key.sign(&archive, "1.2.3");
    Served(HashMap::from([(String::from(PACK), archive), (format!("{PACK}.sig"), signature.into_bytes())]))
}

fn pin(code: &[u8]) -> Pin {
    Pin { version: "1.2.3", arm64: [0; 32], x64: [0; 32], windows_x64: digest(code) }
}

#[test]
fn a_components_file_is_named_for_windows_on_x64() {
    assert_eq!(Pin::file(Arch::X64), PACK);
    assert_eq!(Arch::this(), Arch::X64);
    assert_eq!(PIN.digest(Arch::X64), PIN.windows_x64);
}

#[test]
fn a_download_is_put_in_place_only_signed_by_the_channel_and_with_the_pinned_digest() {
    let dir = TempDir::new("home-fetch-win");
    private::folder(&dir.path().join("runtime")).expect("a private folder");
    let folder = dir.path().join("runtime").join("1.2.3");
    let key = TestKey::new();
    let code = b"the runtime, as published";
    let path = fetch(&served(&key, code), &pin(code), Arch::X64, &key.public(), &folder).expect("fetched");
    assert_eq!(path, folder.join(PROGRAM));
    assert_eq!(fs::read(&path).expect("the program"), pe(code, None, 0));
    let found = private::look(&path).expect("there");
    assert!(found.file && found.own && found.private, "this person's alone: {found:?}");
    assert_eq!(fs::read_dir(&folder).expect("the folder").count(), 1, "no temporary file left behind");
    let other = TestKey::new();
    assert_eq!(fetch(&served(&key, code), &pin(code), Arch::X64, &other.public(), &folder), Err(Refusal::Signature), "another key's");
    let mut changed = served(&key, code);
    if let Some(archive) = changed.0.get_mut(PACK) {
        let last = archive.len() - 1;
        archive[last] ^= 1;
    }
    assert_eq!(fetch(&changed, &pin(code), Arch::X64, &key.public(), &folder), Err(Refusal::Signature), "a changed archive");
    assert_eq!(fetch(&served(&key, code), &pin(b"another runtime"), Arch::X64, &key.public(), &folder), Err(Refusal::Digest));
    assert_eq!(fetch(&Served::default(), &pin(code), Arch::X64, &key.public(), &folder), Err(Refusal::Download));
    let mut mac = served(&key, code);
    let archive = mac.0.remove(PACK).expect("the pack");
    mac.0.insert(String::from("workerd-darwin-x64.gz"), archive);
    assert_eq!(fetch(&mac, &pin(code), Arch::X64, &key.public(), &folder), Err(Refusal::Download), "only Windows' own file is asked for");
    let mut not_gzip = Served::default();
    not_gzip.0.insert(String::from(PACK), b"plain".to_vec());
    not_gzip.0.insert(format!("{PACK}.sig"), key.sign(b"plain", "1.2.3").into_bytes());
    assert_eq!(fetch(&not_gzip, &pin(code), Arch::X64, &key.public(), &folder), Err(Refusal::Unpack));
}

#[test]
fn a_refused_component_is_removed_and_downloaded_once_again() {
    let dir = TempDir::new("home-ready-win");
    let code = b"the runtime, as published";
    let (runtime, path) = runtime_with(&dir, b"tampered");
    private::folder(&runtime.join("0.9.0")).expect("an older version");
    private::folder(&runtime.join("fixture")).expect("the configuration's folder");
    let key = TestKey::new();
    let source = served(&key, code);
    let done = ready(&runtime, &pin(code), Arch::X64, Some((&source, &key.public())), &check(None, unsigned), "fixture");
    assert_eq!(done.refused, [Refusal::Digest], "the tampered one was refused");
    assert_eq!(done.component.as_ref().map(|verified| verified.path().to_path_buf()), Ok(path.clone()));
    assert_eq!(fs::read(&path).expect("the program"), pe(code, None, 0), "and replaced");
    assert!(!runtime.join("0.9.0").exists() && runtime.join("fixture").exists(), "older versions go; the configuration stays");
    let again = ready(&runtime, &pin(code), Arch::X64, None, &check(None, unsigned), "fixture");
    assert!(again.component.is_ok() && again.refused.is_empty(), "ready as it is: nothing downloaded");
    // Refused, and the download refused too: nothing is left to run.
    let theirs = check(Some("Example Publisher Ltd"), signed_by_others);
    let refused = ready(&runtime, &pin(code), Arch::X64, Some((&source, &key.public())), &theirs, "fixture");
    assert_eq!(refused.component, Err(Refusal::Publisher));
    assert_eq!(refused.refused, [Refusal::Publisher, Refusal::Publisher]);
    assert!(!path.exists(), "a component that failed its check is never left to run");
    assert_eq!(ready(&runtime, &pin(code), Arch::X64, None, &check(None, unsigned), "fixture").component, Err(Refusal::NoSource));
}

#[test]
fn a_prefetch_leaves_every_other_version_where_it_is() {
    let dir = TempDir::new("home-prefetch-win");
    let code = b"the runtime, as published";
    let runtime = dir.path().join("runtime");
    private::folder(&runtime).expect("a private folder");
    private::folder(&runtime.join("0.9.0")).expect("the version running now");
    let key = TestKey::new();
    let done = crate::home::component::prefetch(&runtime, &pin(code), Arch::X64, Some((&served(&key, code), &key.public())), &check(None, unsigned));
    assert!(done.component.is_ok());
    assert!(runtime.join("0.9.0").exists(), "a build that may be put back keeps its own");
}

#[cfg(debug_assertions)]
#[test]
fn a_developers_build_runs_the_program_it_is_told() {
    let path = Path::new(r"C:\anything\workerd.exe");
    let program = super::given(path, "developer");
    assert_eq!((program.path(), program.version()), (path, "developer"));
    assert!(crate::updates::channel::compiled().is_none(), "and no channel's build is one");
}

/// The way to a program nobody vouched for is compiled with debug assertions alone, beside the assertion that no channel's build has them.
#[test]
fn the_only_way_to_an_unvouched_program_is_under_debug_assertions() {
    let source = include_str!("../windows.rs");
    let code = &source[..source.find("#[cfg(test)]\nmod tests;").expect("the tests")];
    assert_eq!(code.matches("Verified { path").count(), 2, "verify's and given's");
    let given = code.find("pub fn given(").expect("given");
    assert!(code[..given].rfind("#[cfg(").is_some_and(|guard| code[guard..].starts_with("#[cfg(debug_assertions)]")), "given's guard");
    let assertion = code.find("const _: () = assert!(crate::updates::channel::compiled().is_none()").expect("the assertion");
    assert!(code[..assertion].rfind("#[cfg(").is_some_and(|guard| code[guard..].starts_with("#[cfg(debug_assertions)]")));
}
