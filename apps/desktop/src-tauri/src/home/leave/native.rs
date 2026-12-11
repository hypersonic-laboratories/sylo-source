//! The presence signatures that bring your Sylo back to the cloud, made by this app's own native code behind its sheet (crypto objects spec,
//! rules 114, 115, 266, 267 and 278). The page can neither prepare nor sign a home or move statement (`keys::native_kinds`), so these are the
//! only ways a desktop device signs one:
//! - **Leaving** (`sign_leave`), on the computer that hosts: one presence check, under which its presence key signs a move statement to the cloud and
//!   the home statement leaving it; its root key then signs the head without the home, which the core checks extends the chain.
//! - **Without the computer** (`sign_drop`), on any other desktop that is a full device: one presence check, under which its presence key signs
//!   the home statement leaving the home device and, when the person removes that computer too, the device-change statement removing it; the
//!   root key then signs the one head that does both. A device never signs its own removal (rule 115), so the home itself makes no drop.
//!
//! Nothing is taken on the page's word: the chain is checked from its genesis with the core, and the device is opened from this computer's own
//! key store under the tag the page names, and must be one the chain's last head lists. The core's instance ends before anything returns.

use sylo_crypto_wasm::tape::Tape;

use super::Signed;
use crate::hands::b64u;
use crate::home::keeper::core::{self, Core, Fault, int, map};
use crate::home::keeper::device::{Device, is_tag};
use crate::home::take_in::Stop;
use crate::home::take_in::native::{MAX_CHAIN_BYTES, MAX_HEADS, STATEMENT_MS, finish, home_of, lists, open_chain, prepare, presence_role};
use crate::keys::Store;

/// What the system's check says the signature is for: on a Mac after the app's name, in Windows Hello's dialog on its own.
#[cfg(target_os = "macos")]
pub const LEAVE_PROMPT: &str = "move your Sylo to the cloud";
#[cfg(target_os = "macos")]
pub const DROP_PROMPT: &str = "move your Sylo to the cloud without its computer";
#[cfg(target_os = "windows")]
pub const LEAVE_PROMPT: &str = "Move your Sylo to the cloud";
#[cfg(target_os = "windows")]
pub const DROP_PROMPT: &str = "Move your Sylo to the cloud without its computer";

/// The chain the page handed, checked, and the device under `tag`, listed in its last head: the core, the chain's handle, its account, the
/// last head's id and the next `seq`.
struct Opened<'a> {
    chain: Tape,
    account: [u8; 32],
    prev: [u8; 32],
    seq: u32,
    device: Device<'a>,
    home: Option<[u8; 16]>,
}

fn stop_of(fault: &Fault) -> Stop {
    match fault {
        Fault::Refused(code) if code == "no_device" => Stop::Refused("no_device"),
        Fault::Refused(code) if code == "unavailable" => Stop::Failed("keys"),
        Fault::Refused(_) => Stop::Refused("chain"),
        Fault::Broken => Stop::Failed("core"),
    }
}

fn opened<'a>(core: &'a Core, keys: &'a dyn Store, tag: &str, heads: &[Vec<u8>]) -> Result<Opened<'a>, Stop> {
    if !is_tag(tag) || heads.is_empty() || heads.len() > MAX_HEADS || heads.iter().map(Vec::len).sum::<usize>() > MAX_CHAIN_BYTES {
        return Err(Stop::Refused("chain"));
    }
    let (chain, summary) = open_chain(core, heads).map_err(|_| Stop::Refused("chain"))?;
    let account: [u8; 32] = core::array(&summary, "account").map_err(|fault| stop_of(&fault))?;
    let prev: [u8; 32] = core::array(&summary, "head").map_err(|fault| stop_of(&fault))?;
    let seq = core::uint(&summary, "seq").ok().and_then(|seq| u32::try_from(seq).ok()).and_then(|seq| seq.checked_add(1)).ok_or(Stop::Refused("chain"))?;
    let device = Device::open_tagged(core, keys, tag).map_err(|fault| stop_of(&fault))?;
    if !lists(core, &chain, device.id()).map_err(|fault| stop_of(&fault))? {
        return Err(Stop::Refused("not_listed"));
    }
    let home = home_of(core, &chain).map_err(|fault| stop_of(&fault))?;
    Ok(Opened { chain, account, prev, seq, device, home })
}

/// The id of a signed object of `kind`, decoded with the core.
fn id_of(core: &Core, kind: &str, bytes: &[u8]) -> Result<[u8; 32], Stop> {
    let decoded = core.call("object.decode", vec![("type", Tape::text(kind)), ("bytes", Tape::bytes(bytes))]).map_err(|fault| stop_of(&fault))?;
    core::array(&decoded, "id").map_err(|fault| stop_of(&fault))
}

/// The leave's signatures on the computer that hosts, over the chain `heads` (the module's first point): the device under `tag` must be the home
/// the chain names. Gives what the record keeps, the account and the device.
///
/// # Errors
/// `Refused("not_home")` for a device that isn't the home; `Refused("presence")` when the person or the system refused the check; the
/// chain's and the core's otherwise.
pub fn sign_leave(keys: &dyn Store, environment: &str, tag: &str, heads: &[Vec<u8>], now: u64) -> Result<(Signed, [u8; 32], [u8; 16]), Stop> {
    let core = Core::open(environment).map_err(|_| Stop::Failed("core"))?;
    let opened = opened(&core, keys, tag, heads)?;
    let id = *opened.device.id();
    if opened.home != Some(id) {
        return Err(Stop::Refused("not_home"));
    }
    let role = presence_role(&core, &opened.device).map_err(|fault| stop_of(&fault))?;
    let exp = now.saturating_add(STATEMENT_MS);
    let moving = map(vec![
        ("account", Tape::bytes(&opened.account)),
        ("bundle", Tape::bytes(&opened.prev)),
        ("to", Tape::text("cloud")),
        ("at", int(now)),
        ("exp", int(exp)),
    ]);
    let homing = map(vec![
        ("account", Tape::bytes(&opened.account)),
        ("prev", Tape::bytes(&opened.prev)),
        ("seq", int(u64::from(opened.seq))),
        ("from", Tape::bytes(&id)),
        ("at", int(now)),
    ]);
    let moving = prepare(&core, &opened.device, "home-move", moving, role).map_err(|fault| stop_of(&fault))?;
    let homing = prepare(&core, &opened.device, "home", homing, role).map_err(|fault| stop_of(&fault))?;
    // One check of the person for both: the system's own sheet, Touch ID or the Mac's password, or Windows Hello, which nothing the page sends answers.
    let alias = format!("sylo.{tag}.{role}");
    let mut check = keys.check(LEAVE_PROMPT);
    let move_signature = check.sign(&alias, &moving.message).map_err(|_| Stop::Refused("presence"))?;
    let home_signature = check.sign(&alias, &homing.message).map_err(|_| Stop::Refused("presence"))?;
    drop(check);
    let statement = finish(&core, &opened.device, "home-move", role, moving, move_signature).map_err(|fault| stop_of(&fault))?;
    let homing = finish(&core, &opened.device, "home", role, homing, home_signature).map_err(|fault| stop_of(&fault))?;
    let signed = core
        .call(
            "device.sign_home_head",
            vec![
                ("handle", opened.device.handle()),
                ("chain", opened.chain.clone()),
                ("statement", Tape::Bytes(homing)),
                ("home", Tape::Null),
                ("at", int(now)),
            ],
        )
        .map_err(|fault| stop_of(&fault))?;
    let head = core::bytes(&signed, "head").map_err(|fault| stop_of(&fault))?;
    let head_id = id_of(&core, "bundle", &head)?;
    let statement_id = id_of(&core, "home-move", &statement)?;
    let account = opened.account;
    let seq = opened.seq;
    drop(opened);
    core.end();
    Ok((
        Signed {
            statement: b64u::encode(&statement),
            statement_id: b64u::encode(&statement_id),
            exp,
            head: b64u::encode(&head),
            seq,
            id: b64u::encode(&head_id),
        },
        account,
        id,
    ))
}

/// The head that brings the Sylo back to the cloud without its computer, from another desktop that is a full device (the module's second
/// point), over the chain `heads`; with `remove`, the same head removes the computer from the account's devices.
///
/// # Errors
/// `Refused("not_home")` when the chain names no home; `Refused("this_device")` on the computer that hosts (it leaves with `sign_leave`);
/// `Refused("presence")` for a refused check; the chain's and the core's otherwise.
pub fn sign_drop(keys: &dyn Store, environment: &str, tag: &str, heads: &[Vec<u8>], remove: bool, now: u64) -> Result<Vec<u8>, Stop> {
    let core = Core::open(environment).map_err(|_| Stop::Failed("core"))?;
    let opened = opened(&core, keys, tag, heads)?;
    let Some(home) = opened.home else { return Err(Stop::Refused("not_home")) };
    if home == *opened.device.id() {
        return Err(Stop::Refused("this_device"));
    }
    let role = presence_role(&core, &opened.device).map_err(|fault| stop_of(&fault))?;
    let homing = map(vec![
        ("account", Tape::bytes(&opened.account)),
        ("prev", Tape::bytes(&opened.prev)),
        ("seq", int(u64::from(opened.seq))),
        ("from", Tape::bytes(&home)),
        ("at", int(now)),
    ]);
    let homing = prepare(&core, &opened.device, "home", homing, role).map_err(|fault| stop_of(&fault))?;
    let removal = if remove {
        let members = core
            .call("chain.change_members", vec![("chain", opened.chain.clone()), ("remove", Tape::bytes(&home)), ("at", int(now))])
            .map_err(|fault| stop_of(&fault))?;
        let members = core::member(&members, "members").cloned().ok_or(Stop::Failed("core"))?;
        Some(prepare(&core, &opened.device, "device-change", members, role).map_err(|fault| stop_of(&fault))?)
    } else {
        None
    };
    let alias = format!("sylo.{tag}.{role}");
    let mut check = keys.check(DROP_PROMPT);
    let home_signature = check.sign(&alias, &homing.message).map_err(|_| Stop::Refused("presence"))?;
    let removal_signature = match removal.as_ref() {
        Some(prepared) => Some(check.sign(&alias, &prepared.message).map_err(|_| Stop::Refused("presence"))?),
        None => None,
    };
    drop(check);
    let homing = finish(&core, &opened.device, "home", role, homing, home_signature).map_err(|fault| stop_of(&fault))?;
    let signed = match (removal, removal_signature) {
        (Some(prepared), Some(signature)) => {
            let change = finish(&core, &opened.device, "device-change", role, prepared, signature).map_err(|fault| stop_of(&fault))?;
            core.call(
                "device.sign_change_head",
                vec![
                    ("handle", opened.device.handle()),
                    ("chain", opened.chain.clone()),
                    ("statement", Tape::Bytes(change)),
                    ("entry", Tape::Null),
                    ("homing", Tape::Bytes(homing)),
                    ("at", int(now)),
                ],
            )
        }
        _ => core.call(
            "device.sign_home_head",
            vec![
                ("handle", opened.device.handle()),
                ("chain", opened.chain.clone()),
                ("statement", Tape::Bytes(homing)),
                ("home", Tape::Null),
                ("at", int(now)),
            ],
        ),
    }
    .map_err(|fault| stop_of(&fault))?;
    let head = core::bytes(&signed, "head").map_err(|fault| stop_of(&fault))?;
    drop(opened);
    core.end();
    Ok(head)
}
