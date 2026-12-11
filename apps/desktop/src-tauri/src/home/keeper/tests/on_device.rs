//! The keeper with this computer's own keys, with no window, as the agent holds them: the device's keys made through `cng` on a PC and `keys::macos` on a
//! Mac, opened the way the keeper opens them, and a real home ticket signed through the crypto core and checked as the relay and the person's devices check
//! one. They need a real computer and are run by hand, from the person's own terminal:
//! `cargo test --lib home::keeper::tests::on_device -- --ignored --nocapture`.
//!
//! The keys are named under an identifier of their own (`example.home-keeper-test`), so no key of the app's is ever opened, replaced or removed, and they
//! go however the test ends. The presence key a real device has stands in here as a second background key, as Hello or Touch ID would need a person at the
//! computer: the test plays the window with it, to make the chain, and the keeper never touches it. A Mac's build with no entitlement for the Keychain (a
//! developer's, and this test program) keeps software keys in files, in the test's own folder.

#![cfg_attr(target_os = "windows", allow(unsafe_code))]

use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};
#[cfg(target_os = "windows")]
use std::time::Duration;
use std::time::Instant;

use serde_json::json;
use sylo_crypto_wasm::tape::Tape;
#[cfg(target_os = "windows")]
use windows::Win32::System::RemoteDesktop::{
    WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNKNOWN, WTSFreeMemory, WTSINFOEXW, WTSQuerySessionInformationW, WTSSessionInfoEx,
};
#[cfg(target_os = "windows")]
use windows::core::PWSTR;

use super::{Backend, DAY, HOUR, Net, T0, TAG, alias, bytes};
use crate::hands::b64u;
use crate::hands::testing::TempDir;
use crate::home::Places;
use crate::home::keeper::core::{self, Core, int, map};
use crate::home::keeper::device::Hosted;
use crate::home::keeper::{Keeper, system_keys};
use crate::home::logs::Recorded;
use crate::home::move_in;
use crate::home::operations::{Call, Operation};
use crate::home::take_in::{self, Ready, Record, Signed, Step};
#[cfg(target_os = "windows")]
use crate::keys::cng;
use crate::keys::{Level, Purpose, Refusal, Store};

/// The app identifier these keys are named under: never a real build's.
const IDENTIFIER: &str = "example.home-keeper-test";

/// Removes this test's keys however it ends, so a failed run leaves nothing in the person's TPM or Keychain.
struct RemovedAtEnd;

impl Drop for RemovedAtEnd {
    fn drop(&mut self) {
        let _ = crate::keys::remove_all(IDENTIFIER);
    }
}

/// Signs `kind` of `members` with the device's key of `role`, as the window's page does.
fn signed_by_window(core: &Core, keys: &dyn Store, device: &Tape, kind: &str, members: Tape, role: &str) -> Vec<u8> {
    let prepared = core
        .call("device.prepare", vec![("handle", device.clone()), ("type", Tape::text(kind)), ("members", members), ("role", Tape::text(role))])
        .expect("prepared");
    let signature = keys.sign_now(&alias(role), &bytes(&prepared, "message")).expect("signed");
    let args = vec![
        ("handle", device.clone()),
        ("type", Tape::text(kind)),
        ("role", Tape::text(role)),
        ("body", Tape::Bytes(bytes(&prepared, "body"))),
        ("signature", Tape::Bytes(signature)),
    ];
    bytes(&core.call("device.finish", args).expect("finished"), "signed")
}

/// What the keeper signs for: the chain it serves, the device's record, and the level its signing key was made at.
struct Device {
    heads: Vec<Vec<u8>>,
    hosted: Hosted,
    level: Level,
}

/// A new account on a device of this PC's own keys, as the window makes one, whose second head takes its Sylo in.
fn device_with(keys: &dyn Store) -> Device {
    let background = keys.generate(&alias("background"), Purpose::Background).expect("the background key");
    let presence = keys.generate(&alias("passcode"), Purpose::Background).expect("the presence key's stand-in");
    let vault_pk = keys.generate(&alias("vault"), Purpose::Vault).expect("the vault key").public;
    let listed = vec![
        map(vec![("role", Tape::text("background")), ("pk", Tape::bytes(&background.public))]),
        map(vec![("role", Tape::text("passcode")), ("pk", Tape::bytes(&presence.public))]),
    ];
    let core = Core::open("local").expect("a core");
    let created = core.call("device.create", vec![("keys", Tape::Array(listed)), ("marker", Tape::text("dev"))]).expect("a device");
    let device = core::member(&created, "handle").cloned().expect("its handle");
    let plans = ["connectors", "conversation", "core", "files", "profile"]
        .into_iter()
        .map(|scope| map(vec![("scope", Tape::text(scope)), ("epoch", Tape::Int(1)), ("from", int(T0))]))
        .collect();
    let genesis =
        bytes(&core.call("device.genesis", vec![("handle", device.clone()), ("at", int(T0)), ("epochs", Tape::Array(plans))]).expect("a genesis"), "head");
    let opened = core.call("chain.open", vec![("heads", core::byte_list(std::slice::from_ref(&genesis))), ("pinned", Tape::Null)]).expect("its chain");
    let chain = core::member(&opened, "handle").cloned().expect("a chain");
    let info = core.call("device.info", vec![("handle", device.clone())]).expect("its info");
    let id: [u8; 16] = core::array(&info, "id").expect("its id");
    let account: [u8; 32] = core::array(&opened, "account").expect("its account");
    let statement = map(vec![
        ("account", Tape::bytes(&account)),
        ("prev", Tape::Bytes(bytes(&opened, "head"))),
        ("seq", Tape::Int(1)),
        ("to", Tape::bytes(&id)),
        ("at", int(T0 + HOUR)),
    ]);
    let statement = signed_by_window(&core, keys, &device, "home", statement, "passcode");
    let taken = core
        .call(
            "device.sign_home_head",
            vec![("handle", device.clone()), ("chain", chain), ("statement", Tape::Bytes(statement)), ("home", Tape::bytes(&id)), ("at", int(T0 + DAY))],
        )
        .expect("the head that takes it in");
    let head = bytes(&taken, "head");
    let sealed = core.call("device.seal_vault", vec![("handle", device), ("vaultPk", Tape::bytes(&vault_pk))]).expect("its vault");
    keys.store(&format!("sylo.vault.{TAG}"), &bytes(&sealed, "vault")).expect("kept");
    let heads = vec![genesis, head];
    let reopened = core.call("chain.open", vec![("heads", core::byte_list(&heads)), ("pinned", Tape::Null)]).expect("the chain");
    let pin: [u8; 32] = core::array(&reopened, "head").expect("its head");
    let hosted =
        Hosted { account, device: id, tag: String::from(TAG), environment: String::from("local"), backend: String::from("http://127.0.0.1:1"), pin: (1, pin) };
    Device { heads, hosted, level: background.level }
}

/// A take-in's record and its move's at the import, of a device of this PC's own keys under `tag`, with no head stored: what the agent starts as the take-in's
/// keeper from. Its backend is one no system's way out goes to (`net::windows` takes https alone), so whatever the keeper asks is `unavailable`, and nothing
/// leaves this PC.
#[cfg_attr(target_os = "macos", allow(dead_code, reason = "a PC's agent tests start from it"))]
pub(crate) fn at_the_import(keys: &dyn Store, now: u64, places: &Places) {
    let device = device_with(keys);
    let core = Core::open("local").expect("a core");
    let opened = core.call("chain.open", vec![("heads", core::byte_list(&device.heads[..1])), ("pinned", Tape::Null)]).expect("its genesis");
    let genesis: [u8; 32] = core::array(&opened, "head").expect("its id");
    let handle = crate::home::keeper::device::Device::open(&core, keys, &device.hosted).expect("the device").handle();
    let exp = now + 29 * 60_000;
    let members = map(vec![
        ("account", Tape::bytes(&device.hosted.account)),
        ("bundle", Tape::bytes(&genesis)),
        ("to", Tape::bytes(&device.hosted.device)),
        ("nonce", Tape::bytes(&[4; 16])),
        ("at", int(now)),
        ("exp", int(exp)),
    ]);
    let statement = signed_by_window(&core, keys, &handle, "home-move", members, "passcode");
    let decoded = core.call("object.decode", vec![("type", Tape::text("home-move")), ("bytes", Tape::bytes(&statement))]).expect("the statement");
    let id: [u8; 32] = core::array(&decoded, "id").expect("its id");
    let cloud = core.call("activation.create", vec![]).expect("an activation");
    let signer = core::member(&cloud, "handle").cloned().expect("its handle");
    let manifest = core
        .call(
            "activation.sign_manifest",
            vec![
                ("handle", signer),
                ("account", Tape::bytes(&device.hosted.account)),
                ("bundle", Tape::bytes(&genesis)),
                ("package", Tape::bytes(&[6; 16])),
                ("move", Tape::bytes(&id)),
                ("seq", int(1)),
                ("storage", int(1)),
                ("parts", Tape::Array(vec![map(vec![("hash", Tape::bytes(&[9; 32])), ("size", int(100))])])),
                ("at", int(now)),
            ],
        )
        .expect("the manifest");
    let (account, device_id) = (b64u::encode(&device.hosted.account), b64u::encode(&device.hosted.device));
    let signed = Signed {
        statement: b64u::encode(&statement),
        exp,
        head: b64u::encode(&device.heads[1]),
        seq: 1,
        id: b64u::encode(&device.hosted.pin.1),
        prev: b64u::encode(&genesis),
    };
    let ready = Ready {
        statement: b64u::encode(&id),
        manifest: b64u::encode(&bytes(&manifest, "manifest")),
        storage: 1,
        activation: b64u::encode(&bytes(&cloud, "keyObject")),
    };
    let moving = move_in::Moving::begun(&account, &device_id, &signed.statement, &ready.statement, exp, now);
    let record = Record {
        version: 1,
        account,
        device: device_id,
        tag: device.hosted.tag.clone(),
        environment: device.hosted.environment.clone(),
        backend: device.hosted.backend.clone(),
        step: Step::Importing,
        at: now,
        restored: false,
        signed: Some(signed),
        failed: None,
        moving: Some(take_in::MoveIn { begun: Some(ready.statement.clone()), ready: Some(ready), ..take_in::MoveIn::default() }),
    };
    take_in::write(&places.root().join(take_in::FILE), &record).expect("the take-in's record");
    move_in::write(&places.moving(), &moving).expect("the move's record");
}

/// A keeper of `device` holding the system's keys for a process with no window, opened as the agent opens them, with the fake backend behind it.
fn keeper_of(device: &Device, places: &Places) -> Keeper {
    let keys = system_keys(IDENTIFIER, places).expect("the keys' folder");
    let backend = Arc::new(Backend { heads: Mutex::new(device.heads.clone()), ..Backend::default() });
    let clock = Arc::new(AtomicU64::new(T0 + 2 * DAY));
    let ticking = move || clock.load(std::sync::atomic::Ordering::SeqCst);
    Keeper::new(device.hosted.clone(), places.root(), keys, Box::new(Net(backend)), Box::new(ticking), Arc::new(Recorded::default())).expect("a keeper")
}

/// A ticket from `keeper` for a new activation, checked against the chain as the relay and the person's devices check one.
fn ticket(keeper: &Keeper, device: &Device) -> Result<(), String> {
    let runtime = Core::open("local").map_err(|fault| String::from(fault.code()))?;
    let made = runtime.call("activation.create", vec![]).map_err(|fault| String::from(fault.code()))?;
    let handle = core::member(&made, "handle").cloned().ok_or("no handle")?;
    let key = core::bytes(&runtime.call("activation.channel_key", vec![("handle", handle)]).map_err(|fault| String::from(fault.code()))?, "key")
        .map_err(|fault| String::from(fault.code()))?;
    let body = json!({ "activation": b64u::encode(&core::bytes(&made, "keyObject").map_err(|fault| String::from(fault.code()))?), "key": b64u::encode(&key) })
        .to_string();
    let reply = keeper.answer(Operation::Ticket, &Call { method: "POST", target: "/ticket", headers: &[], body: body.as_bytes() });
    if reply.status != 200 {
        return Err(format!("status {}: {}", reply.status, String::from_utf8_lossy(&reply.body)));
    }
    let answer: serde_json::Value = serde_json::from_slice(&reply.body).map_err(|_| "no JSON")?;
    let signed = b64u::decode(answer["ticket"].as_str().ok_or("no ticket")?).map_err(|_| "no bytes")?;
    let window = Core::open("local").map_err(|fault| String::from(fault.code()))?;
    let opened =
        window.call("chain.open", vec![("heads", core::byte_list(&device.heads)), ("pinned", Tape::Null)]).map_err(|fault| String::from(fault.code()))?;
    let chain = core::member(&opened, "handle").cloned().ok_or("no chain")?;
    let verified = window
        .call("home_ticket.verify", vec![("chain", chain), ("ticket", Tape::Bytes(signed)), ("now", int(T0 + 2 * DAY))])
        .map_err(|fault| format!("the ticket doesn't verify: {}", fault.code()))?;
    if core::bytes(&verified, "device").map_err(|fault| String::from(fault.code()))? != device.hosted.device {
        return Err(String::from("another device's ticket"));
    }
    Ok(())
}

/// Whether this session is unlocked, from the session's own state: on Windows 11 a locked PC's input desktop still opens, so asking for the desktop can't tell.
#[cfg(target_os = "windows")]
fn screen_open() -> bool {
    let (mut info, mut size) = (PWSTR::null(), 0_u32);
    // SAFETY: this computer and this session, and places for the buffer the call allocates and its size; the buffer is freed once, below.
    unsafe { WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &raw mut info, &raw mut size) }.expect("the session's state");
    // SAFETY: for this class a successful call leaves a WTSINFOEXW in the buffer, and level 1 is the only level Windows has.
    let flags = unsafe { (*info.0.cast::<WTSINFOEXW>()).Data.WTSInfoExLevel1.SessionFlags }.cast_unsigned();
    // SAFETY: the buffer the call gave, freed once and not read again.
    unsafe { WTSFreeMemory(info.0.cast()) };
    assert_ne!(flags, WTS_SESSIONSTATE_UNKNOWN, "Windows doesn't know whether this session is locked");
    flags != WTS_SESSIONSTATE_LOCK
}

/// The keys made through `cng` with no window sign, as the keeper opens them, what the relay and the person's devices then take, and nothing stays behind.
#[cfg(target_os = "windows")]
#[test]
#[ignore = "needs a real PC, and uses its TPM"]
fn on_device_the_keeper_signs_a_ticket_with_this_pcs_keys_and_no_window() {
    let dir = TempDir::new("keeper-on-device");
    let _removed = RemovedAtEnd;
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    let keys = system_keys(IDENTIFIER, &places).expect("the keys' folder");
    let device = device_with(keys.as_ref());
    println!("key level: {}", device.level.name());
    assert_eq!(cng::hardware_keys(), device.level == Level::Tpm, "what hosting is told is where the signing key went");
    let keeper = keeper_of(&device, &places);
    ticket(&keeper, &device).expect("a ticket the relay takes");
    println!("the keeper signed a home ticket with no window, and it verifies against the chain");
    assert!(matches!(keys.sign_now(&alias("vault"), b"x"), Err(Refusal::Misuse(_))), "a vault key never signs");
    // A real presence key: none is made where Hello isn't set up, and one made can't sign here, with no window for Hello's dialog to sit on.
    let presence = alias("real-presence");
    match keys.generate(&presence, Purpose::Passcode) {
        Ok(_) => {
            assert!(matches!(keys.sign_now(&presence, b"x"), Err(Refusal::Misuse(_))), "a presence key signs with no check");
            assert_eq!(keys.check("not shown").sign(&presence, b"x"), Err(Refusal::Unavailable), "and no check is shown");
            println!("Windows Hello is set up: a presence key was made, and it was refused with nothing shown");
        }
        Err(refusal) => {
            assert_eq!(refusal, Refusal::Unavailable);
            println!("Windows Hello isn't set up: no presence key can be made");
        }
    }
    drop(keeper);
    drop(keys);
    assert!(cng::remove_all(IDENTIFIER));
    assert!(cng::tests::names_under(IDENTIFIER).is_empty(), "a key was left in its provider");
    println!("the test's keys are gone from their provider");
}

/// The keeper signing every 5 seconds for 90 seconds, each outcome printed, so a person can lock the screen during it and see whether the TPM's background
/// key still signs. Run by hand, with the screen locked on purpose.
#[cfg(target_os = "windows")]
#[test]
#[ignore = "needs a real PC, and a person to lock its screen while it runs"]
fn on_device_the_keeper_signs_every_five_seconds_while_the_person_locks_the_screen() {
    let dir = TempDir::new("keeper-on-device-locked");
    let _removed = RemovedAtEnd;
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    let keys = system_keys(IDENTIFIER, &places).expect("the keys' folder");
    let device = device_with(keys.as_ref());
    let keeper = keeper_of(&device, &places);
    println!("key level: {}. Lock the screen now, and unlock it after 90 seconds.", device.level.name());
    let (began, mut failed, mut while_locked) = (Instant::now(), 0_u32, 0_u32);
    for round in 0..18 {
        let open = screen_open();
        let outcome = ticket(&keeper, &device);
        let said = match &outcome {
            Ok(()) => "signed",
            Err(why) => why.as_str(),
        };
        println!("{:>3} s  screen {}  {said}", began.elapsed().as_secs(), if open { "open  " } else { "locked" });
        failed += u32::from(outcome.is_err());
        while_locked += u32::from(!open && outcome.is_ok());
        if round < 17 {
            std::thread::sleep(Duration::from_secs(5));
        }
    }
    println!("signed {} of 18, {while_locked} of them with the screen locked", 18 - failed);
    drop(keeper);
    drop(keys);
    assert!(cng::remove_all(IDENTIFIER));
    assert_eq!(failed, 0);
    assert!(while_locked > 0, "the screen was never seen locked, so this run says nothing about a locked screen");
}

/// The keys a Mac's keeper opens with no window sign a ticket the relay and the person's devices take, at the level this build makes them (a developer's
/// build's software keys, in files of the test's own folder), a vault key never signs, and a presence key never signs without the person's check. Nothing
/// here asks the person anything: no presence check is shown.
#[cfg(target_os = "macos")]
#[test]
#[ignore = "needs a real Mac, and its keys"]
fn on_device_the_keeper_signs_a_ticket_with_this_macs_keys_and_no_window() {
    let dir = TempDir::new("keeper-on-device-mac");
    let _removed = RemovedAtEnd;
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    let keys = system_keys(IDENTIFIER, &places).expect("the keys' folder");
    let device = device_with(keys.as_ref());
    println!("key level: {}", device.level.name());
    let enclave = crate::keys::macos::hardware_keys(IDENTIFIER);
    assert_eq!(enclave, device.level == Level::SecureEnclave, "what hosting is told is where the signing key went");
    if !enclave {
        assert!(places.keys().is_some_and(|folder| folder.starts_with(dir.path())), "software keys, in the test's own folder");
    }
    let keeper = keeper_of(&device, &places);
    let began = Instant::now();
    ticket(&keeper, &device).expect("a ticket the relay takes");
    println!("the keeper signed a home ticket with no window in {:?}, and it verifies against the chain", began.elapsed());
    for _ in 0..3 {
        ticket(&keeper, &device).expect("and again, as each start of the runtime asks");
    }
    assert!(matches!(keys.sign_now(&alias("vault"), b"x"), Err(Refusal::Misuse(_))), "a vault key never signs");
    let presence = alias("real-presence");
    keys.generate(&presence, Purpose::Passcode).expect("a presence key");
    assert!(matches!(keys.sign_now(&presence, b"x"), Err(Refusal::Misuse(_))), "a presence key signs only with the person's check");
    drop(keeper);
    drop(keys);
    println!("the test's keys go with its folder");
}
