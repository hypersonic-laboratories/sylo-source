//! The take-in's own work with the crypto core, this computer's keys and the backend, the same on a Mac and on Windows: who the take-in is for, the
//! presence signatures, and the host requests it makes before this computer is the home.
//!
//! - **Who** (`identify`): the page names its device's tag and hands the account's chain, both public. Nothing is taken on the page's word:
//!   the chain is checked from its genesis with the core (so its account is the genesis's id), the device is opened from this computer's own key
//!   store under the tag and must be one the chain's last head lists, and a device whose keys were made in software (`soft`, crypto objects
//!   spec, rule 244) is never a home. The environment and the backend are this build's, never the page's.
//! - **The signatures** (`sign`): one presence check, Touch ID or the Mac's password, or Windows Hello, and under it the computer's presence key signs
//!   the move statement (rule 278) and the home statement (rule 266) as the core prepares them; then the device's root key signs the head that names
//!   this computer as the home (rule 265), which the core checks extends the chain. The core's instance ends before anything returns.
//! - **Host requests** (backend API spec, rules 157 to 160): signed with the device's background key, under the move statement (`Sylo-Move`)
//!   until the head naming this Mac is stored, and only to read: the newest chain, whether the account has anything to move, and the head
//!   once the page posted it.

use serde_json::Value;
use sylo_crypto_wasm::tape::Tape;

use super::{Newest, Record, Signed, Stop, Stored, Wanted};
use crate::hands::b64u;
use crate::home::keeper::core::{self, Core, Fault, byte_list, int, map};
use crate::home::keeper::device::{Device, Hosted, ProofOf, Signer, Signs, is_tag};
use crate::home::keeper::host::{self, headers};
use crate::home::keeper::net::{self, Answered, Asked, Network, Unreached};
use crate::keys::Store;

/// The most heads a page may hand over, and the most bytes they may hold in all.
pub const MAX_HEADS: usize = 4096;
pub const MAX_CHAIN_BYTES: usize = 16 * 1024 * 1024;
/// The most pages of a listing read before giving up on it.
const MAX_PAGES: usize = 64;
/// A move statement's life: rule 278's 30 minutes, less one for the clocks between this Mac and the backend.
pub(crate) const STATEMENT_MS: u64 = 29 * 60_000;
/// What the system's check says the signature is for: on a Mac after the app's name, in Windows Hello's dialog on its own.
#[cfg(target_os = "macos")]
pub const PROMPT: &str = "keep your Sylo on this Mac";
#[cfg(target_os = "windows")]
pub const PROMPT: &str = "Keep your Sylo on this PC";
/// The scope that stays at the backend for every account (backend API spec, rule 161): a record there is no Sylo to move.
const VAULT: &str = "vault";

/// This build's own environment and backend: the account's crypto environment, and the origin of the backend of the app's channel.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Build {
    pub environment: String,
    pub backend: String,
}

/// The take-in's native side: this Mac's keys, the network and the clock.
pub struct Native {
    pub keys: Box<dyn Store>,
    pub network: Box<dyn Network>,
    pub clock: Box<dyn Fn() -> u64 + Send + Sync>,
}

impl std::fmt::Debug for Native {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Native").finish_non_exhaustive()
    }
}

/// The chain `heads` opened in `core`, checked from its genesis: its handle and its summary (`account`, `seq`, `head`).
pub(crate) fn open_chain(core: &Core, heads: &[Vec<u8>]) -> Result<(Tape, Tape), Fault> {
    let (genesis, rest) = heads.split_first().ok_or_else(|| Fault::Refused(String::from("chain_broken")))?;
    let mut summary = core.call("chain.open", vec![("heads", byte_list(std::slice::from_ref(genesis))), ("pinned", Tape::Null)])?;
    let chain = core::member(&summary, "handle").cloned().ok_or(Fault::Broken)?;
    for head in rest {
        summary = core.call("chain.extend", vec![("chain", chain.clone()), ("head", Tape::bytes(head))])?;
    }
    Ok((chain, summary))
}

/// The device the chain's last head names as the home.
pub(crate) fn home_of(core: &Core, chain: &Tape) -> Result<Option<[u8; 16]>, Fault> {
    let home = core.call("chain.home", vec![("chain", chain.clone())])?;
    Ok(match core::member(&home, "device") {
        Some(_) => Some(core::array(&home, "device")?),
        None => None,
    })
}

/// Whether the chain's last head lists `device`.
pub(crate) fn lists(core: &Core, chain: &Tape, device: &[u8; 16]) -> Result<bool, Fault> {
    let last = core.call("chain.last", vec![("chain", chain.clone())])?;
    let Some(Tape::Array(devices)) = core::member(&last, "devices") else { return Err(Fault::Broken) };
    Ok(devices.iter().any(|entry| core::bytes(entry, "id").is_ok_and(|id| id.as_slice() == device)))
}

/// A refusal of the core's as the take-in's stop: a device or key that isn't there or isn't right is the person's to see as refused.
fn stop_of(fault: &Fault) -> Stop {
    match fault {
        Fault::Refused(code) if code == "no_device" => Stop::Refused("no_device"),
        Fault::Refused(code) if code == "unavailable" => Stop::Failed("keys"),
        Fault::Refused(_) => Stop::Refused("chain"),
        Fault::Broken => Stop::Failed("core"),
    }
}

/// The presence key a device signs with: its passcode key, which takes Touch ID or the Mac's password, or Windows Hello, else its biometric one.
pub(crate) fn presence_role(core: &Core, device: &Device<'_>) -> Result<&'static str, Fault> {
    let info = core.call("device.info", vec![("handle", device.handle())])?;
    let Some(Tape::Array(keys)) = core::member(&info, "keys") else { return Err(Fault::Broken) };
    let roles: Vec<String> = keys.iter().filter_map(|key| core::text(key, "role").ok()).collect();
    ["passcode", "biometric"].into_iter().find(|role| roles.iter().any(|held| held == role)).ok_or_else(|| Fault::Refused(String::from("no_presence_key")))
}

/// A device's prepared object: the body and the message its key signs.
pub(crate) struct Prepared {
    pub(crate) body: Vec<u8>,
    pub(crate) message: Vec<u8>,
}

pub(crate) fn prepare(core: &Core, device: &Device<'_>, kind: &str, members: Tape, role: &str) -> Result<Prepared, Fault> {
    let prepared =
        core.call("device.prepare", vec![("handle", device.handle()), ("type", Tape::text(kind)), ("members", members), ("role", Tape::text(role))])?;
    Ok(Prepared { body: core::bytes(&prepared, "body")?, message: core::bytes(&prepared, "message")? })
}

pub(crate) fn finish(core: &Core, device: &Device<'_>, kind: &str, role: &str, prepared: Prepared, signature: Vec<u8>) -> Result<Vec<u8>, Fault> {
    let finished = core.call(
        "device.finish",
        vec![
            ("handle", device.handle()),
            ("type", Tape::text(kind)),
            ("role", Tape::text(role)),
            ("body", Tape::Bytes(prepared.body)),
            ("signature", Tape::Bytes(signature)),
        ],
    )?;
    core::bytes(&finished, "signed")
}

/// A listing's next cursor, when the backend says a later page exists.
fn next_of(page: &Value) -> Option<String> {
    match page.get("next") {
        Some(Value::String(next)) => Some(next.clone()),
        Some(Value::Number(next)) => Some(next.to_string()),
        _ => None,
    }
}

impl Native {
    fn now(&self) -> u64 {
        (self.clock)()
    }

    /// Who a take-in is for: the account of the chain `heads` and the device of this Mac whose keys `tag` names, in this build's
    /// environment, checked as the module says.
    ///
    /// # Errors
    /// `Unsupported` for a device whose keys are in software; `Refused` for a chain that doesn't check, a device that isn't here or isn't
    /// listed, or a Sylo that lives on another computer; `Failed` when the core or the key store can't be used.
    pub fn identify(&self, tag: &str, heads: &[Vec<u8>], build: &Build) -> Result<Wanted, Stop> {
        if !is_tag(tag) || heads.is_empty() || heads.len() > MAX_HEADS || heads.iter().map(Vec::len).sum::<usize>() > MAX_CHAIN_BYTES {
            return Err(Stop::Refused("chain"));
        }
        let core = Core::open(&build.environment).map_err(|_| Stop::Failed("core"))?;
        let (chain, summary) = open_chain(&core, heads).map_err(|_| Stop::Refused("chain"))?;
        let account: [u8; 32] = core::array(&summary, "account").map_err(|fault| stop_of(&fault))?;
        let device = Device::open_tagged(&core, self.keys.as_ref(), tag).map_err(|fault| stop_of(&fault))?;
        let info = core.call("device.info", vec![("handle", device.handle())]).map_err(|fault| stop_of(&fault))?;
        // An always-on computer that holds the whole Sylo keeps its keys in secure hardware (rule 265).
        if core::text(&info, "marker").is_ok_and(|marker| marker == "soft") {
            return Err(Stop::Unsupported);
        }
        let id = *device.id();
        if !lists(&core, &chain, &id).map_err(|fault| stop_of(&fault))? {
            return Err(Stop::Refused("not_listed"));
        }
        if home_of(&core, &chain).map_err(|fault| stop_of(&fault))?.is_some_and(|home| home != id) {
            return Err(Stop::Refused("elsewhere"));
        }
        core.end();
        Ok(Wanted {
            account,
            device: id,
            tag: String::from(tag),
            environment: build.environment.clone(),
            backend: build.backend.clone(),
            heads: heads.to_vec(),
            answered: None,
        })
    }

    /// The id (base64url) of the move statement `signed` holds, decoded with the core (crypto objects spec, rule 278).
    ///
    /// # Errors
    /// `Failed` for a statement that doesn't read.
    pub fn move_id(&self, signed: &Signed) -> Result<String, Stop> {
        let statement = b64u::decode(&signed.statement).map_err(|_| Stop::Failed("record"))?;
        let core = Core::open("local").map_err(|_| Stop::Failed("core"))?;
        let decoded = core.call("object.decode", vec![("type", Tape::text("home-move")), ("bytes", Tape::Bytes(statement))]);
        core.end();
        let id: [u8; 32] = core::array(&decoded.map_err(|_| Stop::Failed("record"))?, "id").map_err(|_| Stop::Failed("record"))?;
        Ok(b64u::encode(&id))
    }

    /// The keys step's signatures over the chain `heads`, under one presence check (the module's second point).
    ///
    /// # Errors
    /// `Refused("presence")` when the person or the system refused the check; `Refused` or `Failed` as `identify` for the rest.
    pub fn sign(&self, wanted: &Wanted, heads: &[Vec<u8>]) -> Result<Signed, Stop> {
        let core = Core::open(&wanted.environment).map_err(|_| Stop::Failed("core"))?;
        let (chain, summary) = open_chain(&core, heads).map_err(|_| Stop::Refused("chain"))?;
        let account: [u8; 32] = core::array(&summary, "account").map_err(|fault| stop_of(&fault))?;
        let prev: [u8; 32] = core::array(&summary, "head").map_err(|fault| stop_of(&fault))?;
        let seq = core::uint(&summary, "seq").ok().and_then(|seq| u32::try_from(seq).ok()).and_then(|seq| seq.checked_add(1)).ok_or(Stop::Refused("chain"))?;
        if account != wanted.account {
            return Err(Stop::Refused("chain"));
        }
        let device = Device::open_tagged(&core, self.keys.as_ref(), &wanted.tag).map_err(|fault| stop_of(&fault))?;
        if *device.id() != wanted.device {
            return Err(Stop::Refused("no_device"));
        }
        let role = presence_role(&core, &device).map_err(|fault| stop_of(&fault))?;
        let (at, exp) = (self.now(), self.now().saturating_add(STATEMENT_MS));
        let moving = map(vec![
            ("account", Tape::bytes(&account)),
            ("bundle", Tape::bytes(&prev)),
            ("to", Tape::bytes(&wanted.device)),
            ("at", int(at)),
            ("exp", int(exp)),
        ]);
        let homing = map(vec![
            ("account", Tape::bytes(&account)),
            ("prev", Tape::bytes(&prev)),
            ("seq", int(u64::from(seq))),
            ("to", Tape::bytes(&wanted.device)),
            ("at", int(at)),
        ]);
        let moving = prepare(&core, &device, "home-move", moving, role).map_err(|fault| stop_of(&fault))?;
        let homing = prepare(&core, &device, "home", homing, role).map_err(|fault| stop_of(&fault))?;
        // One check of the person for both: the system's own, Touch ID or the Mac's password, or Windows Hello, which nothing the page sends answers.
        let alias = format!("sylo.{}.{role}", wanted.tag);
        let mut check = self.keys.check(PROMPT);
        let move_signature = check.sign(&alias, &moving.message).map_err(|_| Stop::Refused("presence"))?;
        let home_signature = check.sign(&alias, &homing.message).map_err(|_| Stop::Refused("presence"))?;
        drop(check);
        let statement = finish(&core, &device, "home-move", role, moving, move_signature).map_err(|fault| stop_of(&fault))?;
        let homing = finish(&core, &device, "home", role, homing, home_signature).map_err(|fault| stop_of(&fault))?;
        let signed = core
            .call(
                "device.sign_home_head",
                vec![("handle", device.handle()), ("chain", chain), ("statement", Tape::Bytes(homing)), ("home", Tape::bytes(&wanted.device)), ("at", int(at))],
            )
            .map_err(|fault| stop_of(&fault))?;
        let head = core::bytes(&signed, "head").map_err(|fault| stop_of(&fault))?;
        let decoded = core.call("object.decode", vec![("type", Tape::text("bundle")), ("bytes", Tape::bytes(&head))]).map_err(|fault| stop_of(&fault))?;
        let id: [u8; 32] = core::array(&decoded, "id").map_err(|fault| stop_of(&fault))?;
        core.end();
        Ok(Signed { statement: b64u::encode(&statement), exp, head: b64u::encode(&head), seq, id: b64u::encode(&id), prev: b64u::encode(&prev) })
    }

    /// One host request of the take-in's own (rule 160): signed with the device's background key against the head the statement follows,
    /// under the move statement while it hasn't ended, reading only.
    fn host(&self, record: &Record, target: &str) -> Result<Answered, Unreached> {
        let signed = record.signed.as_ref().ok_or(Unreached)?;
        let hosted = record.hosted().ok_or(Unreached)?;
        if host::route("GET", target).is_none() {
            return Err(Unreached);
        }
        let mut nonce = [0_u8; 16];
        crate::home::keeper::fill_random(&mut nonce).map_err(|_| Unreached)?;
        let at = self.now();
        let proof = {
            // Signed with the background key alone, in an instance that ends before the request goes out.
            let core = Core::open(&hosted.environment).map_err(|_| Unreached)?;
            let signer = Signer::open(&core, self.keys.as_ref(), &hosted).map_err(|_| Unreached)?;
            let request = ProofOf { account: &hosted.account, bundle: &hosted.pin.1, method: "GET", target, body: &[], at, nonce: &nonce };
            signer.request_proof(&request).map_err(|_| Unreached)?
        };
        let mut sent = vec![
            (String::from(headers::ACCOUNT), b64u::encode(&hosted.account)),
            (String::from(headers::TIME), at.to_string()),
            (String::from(headers::NONCE), b64u::encode(&nonce)),
            (String::from(headers::PROOF), b64u::encode(&proof)),
        ];
        if signed.exp > at {
            sent.push((String::from(headers::MOVE), signed.statement.clone()));
        }
        let asked = Asked {
            method: String::from("GET"),
            url: format!("{}{target}", hosted.backend),
            headers: sent,
            body: Vec::new(),
            timeout: net::timeout_of("GET", target, 0),
        };
        self.network.send(&asked, &host::ANSWERED)
    }

    /// A host request's JSON answer: `Ok` for 200, `Refused` when the backend refused the statement or the device, `Offline` otherwise.
    fn json(&self, record: &Record, target: &str) -> Result<Value, Stop> {
        let answer = self.host(record, target).map_err(|Unreached| Stop::Offline)?;
        let body: Value = serde_json::from_slice(&answer.body).unwrap_or(Value::Null);
        match answer.status {
            200 => Ok(body),
            403 if body["error"] == "not_the_home" => Err(Stop::Refused("not_the_home")),
            401 | 403 => Err(Stop::Refused("backend")),
            _ => Err(Stop::Offline),
        }
    }

    /// Every head the backend serves from `from` on, page by page.
    fn heads_from(&self, record: &Record, from: usize, limit: Option<usize>) -> Result<Vec<Vec<u8>>, Stop> {
        let mut heads = Vec::new();
        let mut at = from;
        for _ in 0..MAX_PAGES {
            let target = limit.map_or_else(|| format!("/v1/bundle?from={at}"), |limit| format!("/v1/bundle?from={at}&limit={limit}"));
            let page = self.json(record, &target)?;
            let fetched: Vec<Vec<u8>> = page["heads"]
                .as_array()
                .ok_or(Stop::Offline)?
                .iter()
                .map(|head| head.as_str().and_then(|text| b64u::decode(text).ok()))
                .collect::<Option<_>>()
                .ok_or(Stop::Offline)?;
            at += fetched.len();
            heads.extend(fetched);
            match page.get("next").and_then(Value::as_u64) {
                Some(next) if limit.is_none() && usize::try_from(next).is_ok_and(|next| next == at) => {}
                _ => return Ok(heads),
            }
        }
        Ok(heads)
    }

    /// The backend's newest chain, checked from its genesis, for the take-in's account.
    ///
    /// # Errors
    /// `Offline`; `Refused` for a chain that doesn't check or isn't the account's, or a statement the backend refused.
    pub fn newest(&self, record: &Record) -> Result<Newest, Stop> {
        let heads = self.heads_from(record, 0, None)?;
        let core = Core::open(&record.environment).map_err(|_| Stop::Failed("core"))?;
        let (chain, summary) = open_chain(&core, &heads).map_err(|_| Stop::Refused("chain"))?;
        let account: [u8; 32] = core::array(&summary, "account").map_err(|fault| stop_of(&fault))?;
        if Some(account) != record.account() {
            return Err(Stop::Refused("chain"));
        }
        let head: [u8; 32] = core::array(&summary, "head").map_err(|fault| stop_of(&fault))?;
        let seq = core::uint(&summary, "seq").ok().and_then(|seq| u32::try_from(seq).ok()).ok_or(Stop::Refused("chain"))?;
        let home = home_of(&core, &chain).map_err(|fault| stop_of(&fault))?;
        core.end();
        Ok(Newest { seq, head, home, heads })
    }

    /// Whether the account has nothing to move: no change in any scope but the vault at the backend, and no backup.
    ///
    /// # Errors
    /// As `newest`.
    pub fn empty(&self, record: &Record) -> Result<bool, Stop> {
        let mut after = String::from("0");
        for _ in 0..MAX_PAGES {
            let page = self.json(record, &format!("/v1/changes?after={after}&limit=1000"))?;
            let changes = page["changes"].as_array().ok_or(Stop::Offline)?;
            if changes.iter().any(|change| change["scope"].as_str() != Some(VAULT)) {
                return Ok(false);
            }
            match next_of(&page) {
                Some(next) if next.bytes().all(|byte| byte.is_ascii_digit()) && next != after => after = next,
                _ => break,
            }
        }
        let packages = self.json(record, "/v1/packages")?;
        Ok(packages["stored"].as_array().is_some_and(Vec::is_empty))
    }

    /// Whether the backend holds the head the take-in signed, read back from it.
    ///
    /// # Errors
    /// `Offline` when it can't be told.
    pub fn stored(&self, record: &Record) -> Result<Stored, Stop> {
        let signed = record.signed.as_ref().ok_or(Stop::Failed("record"))?;
        let ours = b64u::decode(&signed.head).map_err(|_| Stop::Failed("record"))?;
        let seq = usize::try_from(signed.seq).map_err(|_| Stop::Failed("record"))?;
        match self.heads_from(record, seq, Some(1)) {
            Ok(heads) => Ok(match heads.first() {
                Some(head) if *head == ours => Stored::Yes,
                Some(_) => Stored::Other,
                None => Stored::NotYet,
            }),
            // Past the statement's end the device is no home until its head is stored: the backend's refusal says it isn't.
            Err(Stop::Refused("not_the_home")) if signed.exp <= self.now() => Ok(Stored::NotYet),
            Err(Stop::Refused(_)) => Err(Stop::Offline),
            Err(stop) => Err(stop),
        }
    }

    /// Whether `hosted`'s keys are on this Mac: its vault and its background key under its tag.
    pub fn keys_here(&self, hosted: &Hosted) -> bool {
        matches!(self.keys.load(&hosted.vault()), Ok(Some(_))) && matches!(self.keys.public(&hosted.alias("background")), Ok(Some(_)))
    }
}
