//! The operations a caller asks of an instance, by name: each reads its arguments from a tape and writes its results to one. Keys stay in
//! the instance, behind handles: JavaScript holds a number, never the key.

mod activation;
mod app_seal;
mod backup;
mod calls;
mod card;
mod chain;
mod chat;
mod device;
mod fill;
mod home;
mod hub;
mod invite;
mod keyrelease;
mod lock;
mod log;
mod objects;
mod pairing;
mod peers;
mod platform;
mod remote;
mod root;
mod server;
mod service;
mod site;
mod sso;
mod talk;
mod trace;
mod view;
mod web;
mod web_device;

#[cfg(feature = "card-pay")]
pub use card::CardPayment;

use std::collections::BTreeMap;

use sylo_crypto_core::Code;
use sylo_crypto_core::backup::{BackupOpener, BackupSealer, RestoreKey};
use sylo_crypto_core::cbor::{Map, Value};
use sylo_crypto_core::chain::{Chain, Deployment};
use sylo_crypto_core::dev::DevDevice;
use sylo_crypto_core::fill::FillKey;
use sylo_crypto_core::held;
use sylo_crypto_core::keyrelease::KeyRelease;
use sylo_crypto_core::keyring::Keyring;
use sylo_crypto_core::keys::Activation;
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use sylo_crypto_core::line::Act;
use sylo_crypto_core::pair::Pairing;
use sylo_crypto_core::platform::PlatformDevice;
use sylo_crypto_core::processor::Transport;
use sylo_crypto_core::random::Random;
use sylo_crypto_core::recording::PartSealer;
use sylo_crypto_core::restore::HeldHandoff;
use sylo_crypto_core::root::{HeldLogins, Root};
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use sylo_crypto_core::rotate::{Held as HeldRotation, Pending};
use sylo_crypto_core::service::ServiceKey;
use sylo_crypto_core::talk_handle::Talk;
use sylo_crypto_core::trace::TraceKey;
use sylo_crypto_core::vault::Blind;
use sylo_crypto_core::version::CORE_VERSION;
use sylo_crypto_core::view::View;
use sylo_crypto_core::web_device::WebDevice;
use sylo_crypto_core::web_rest::RestKey;

use crate::tape::{self, Tape};

/// This ABI's version, which the JavaScript side checks before its first call.
pub const ABI: i64 = 2;

/// How a call ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    /// The output is the result.
    Done = 0,
    /// The operation refused; the output is its spec's code, or for a refusal its spec lets report more, a map of `code` and that member.
    Refused = 1,
    /// The call broke this API's contract; the output says how. A bug on the caller's side, never a verdict on its input.
    Misuse = 2,
}

/// Why a call didn't give a result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fault {
    /// A spec's refusal.
    Refused(Code),
    /// A spec's refusal with the one member its rule lets it report (a server proof's, rule 364), which the core checked. Boxed, so every
    /// operation's result stays the size it was.
    Reported(Box<(Code, &'static str, String)>),
    /// A broken contract.
    Misuse(String),
}

impl From<Code> for Fault {
    fn from(code: Code) -> Self {
        Self::Refused(code)
    }
}

pub(crate) fn misuse(message: impl Into<String>) -> Fault {
    Fault::Misuse(message.into())
}

/// The account's ARK a device object holds, if it is a device.
fn root_of(object: &mut Object) -> Option<&mut Root> {
    if let Object::Device(device) = object {
        return Some(device.root_mut());
    }
    if let Object::Platform(device) = object {
        return Some(device.root_mut());
    }
    None
}

/// Whether `operation` is one of a home's (crypto objects spec, rules 265 to 289), which an instance with a server never makes (rule 365):
/// no chain naming a server carries a home.
fn is_home_operation(operation: &str) -> bool {
    let (family, action) = operation.split_once('.').unwrap_or((operation, ""));
    matches!(
        family,
        "home_ticket"
            | "tunnel_proof"
            | "channel_proof"
            | "home_move"
            | "home_receipt"
            | "home_manifest"
            | "home_channel"
            | "package"
            | "package_open"
            | "file_list_read"
            | "file_list_write"
            | "mailbox_item"
    ) || (family == "activation" && matches!(action, "channel_key" | "sign_manifest" | "begin_package" | "open_home_release"))
        || (matches!(family, "dev" | "device") && matches!(action, "sign_home_head" | "home_release_scopes" | "seal_home_release"))
}

/// The person's Durable Object's keys for one activation: its own, and the scope secrets released to it.
#[derive(Debug)]
pub(crate) struct Sylo {
    pub(crate) activation: Activation,
    pub(crate) keyring: Keyring,
}

/// An object a handle names.
#[derive(Debug)]
pub(crate) enum Object {
    ServiceKey(ServiceKey),
    Chain(Box<Chain>),
    Sylo(Box<Sylo>),
    Device(Box<DevDevice>),
    Platform(Box<PlatformDevice>),
    VaultRequest(Box<Blind>),
    KeyRelease(Box<KeyRelease>),
    Pairing(Box<Pairing>),
    FillKey(Box<FillKey>),
    View(Box<View>),
    TraceKey(Box<TraceKey>),
    PartSealer(Box<PartSealer>),
    BackupSealer(Box<BackupSealer>),
    RestoreKey(Box<RestoreKey>),
    BackupOpener(Box<BackupOpener>),
    Home(home::End),
    PackageOpening(Box<home::Opening>),
    /// A file list being read in pieces or made from pages of files (crypto objects spec, rule 298).
    FileList(Box<home::FileList>),
    RestKey(Box<RestKey>),
    /// A web entry's device: the vault's secrets and the recipient it holds, as a pairing's transfer gave them (rule 112).
    WebDevice(Box<WebDevice>),
    /// Records held for an operation on more of them than one call carries (crypto objects spec, rule 194).
    Held(Box<Stage>),
    /// A nonce the core drew for one server proof asked over HTTP, and the origin dialled (crypto objects spec, rule 364).
    ServerChallenge(Box<server::Challenge>),
    /// A connection's nonce, kept until it closes (crypto objects spec, rule 364).
    ServerConnection(Box<server::Connection>),
    /// A proven activation, bound to the connection whose proof gave it (crypto objects spec, rule 369).
    Proven(Box<server::ProvenAt>),
    /// A person's server's identity key (crypto objects spec, rule 368), which signs server proofs and nothing else.
    ServerKey(Box<sylo_crypto_core::server::ServerKey>),
    /// A rotation a device began (crypto objects spec, rule 340): the new ARK and the head it will sign, until it is finished or dropped.
    /// Native instances only, as the calls that make one are.
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    Rotation(Box<Pending>),
    /// A rotation whose head is made and held back while its handoff waits for the `biometric` key's signature (rule 357).
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    HeldRotation(Box<HeldRotation>),
    /// A head that changes the trusted set, held back until its line statement is signed (rule 357).
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    LineAct(Box<Act>),
    /// A talk record's keys and the chat secrets opened with them (crypto objects spec, rule 374): a full device's, on a native instance, and a
    /// web device's, which holds the talk secret alone, on every instance (rule 390).
    Talk(Box<Talk>),
    /// What opening a chat's alert waits with for the phone key's answer (crypto objects spec, rule 382).
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    AlertRequest(Box<Blind>),
    #[cfg(feature = "card-pay")]
    CardCode(Box<card::CardCode>),
}

/// What an instance holds for an operation on more records than one call carries, behind a handle (crypto objects spec, rule 194): the core's
/// [`held::Held`] of its purpose. It is `Stage::purpose`'s operation's alone.
#[derive(Debug)]
pub(crate) enum Stage {
    /// The logins the vault holds, for `import_logins`.
    Logins(HeldLogins),
    /// A restore's records and blobs, for `handoff.verify`.
    Handoff(HeldHandoff),
}

impl Stage {
    /// Whether it is past its age at `now`.
    fn expired(&self, now: u64) -> bool {
        match self {
            Self::Logins(held) => held.expired(now),
            Self::Handoff(held) => held.expired(now),
        }
    }

    /// What it weighs.
    fn weight(&self) -> usize {
        match self {
            Self::Logins(held) => held.weight(),
            Self::Handoff(held) => held.weight(),
        }
    }
}

/// What an instance holds between calls: the environment it serves, set once, and the objects its handles name.
#[derive(Debug, Default)]
pub struct State {
    environment: Option<(String, Deployment)>,
    // The instance's server (crypto objects spec, rule 367): set with the environment, never changed; `None` for Sylo's deployments and an
    // install with no pin.
    server: Option<[u8; 32]>,
    // Whether the bundle that started the instance has the connection proofs' wiring (`activations: "proven"`): it only lets the core set
    // rule 369's mark, never accept anything it would refuse.
    wired: bool,
    // Whether the instance holds, or held, a device carrying rule 369's mark: from then on it seals to no activation's bytes. Never cleared.
    proven_only: bool,
    handles: BTreeMap<u32, Object>,
    next: u32,
    /// The ids of the view offers this instance accepted, oldest first, so a repeated offer is refused (browser box spec, rule 146).
    offers: Vec<[u8; 32]>,
}

const NO_HANDLE: &str = "no such handle; dropped, or another instance's";

impl State {
    /// Fixes the environment the instance serves, once, before any other call: every chain it opens is verified as that environment's verifier
    /// verifies one, so production's refuse a dev device in every head (crypto objects spec, rule 63) and no call can choose otherwise. Its
    /// handles start at a random offset, so a number another instance gave, or one guessed, is unlikely to name a live object here.
    ///
    /// Its server is fixed with it (crypto objects spec, rule 367): every chain it verifies, offer it opens and record it reopens must name that
    /// server, none for none, and every head its devices sign names it.
    fn init(&mut self, args: Args<'_>, random: &mut dyn Random) -> Result<Tape, Fault> {
        if self.environment.is_some() {
            return Err(misuse("an instance's environment is set once"));
        }
        let environment = args.text("environment")?;
        let deployment = Deployment::from_name(environment).map_err(|_| misuse("no such environment: local, preview, staging or production"))?;
        let server = args.optional_array_of::<32>("server").map_err(|_| misuse("an instance's server is a 32-byte key id, or absent for none"))?.copied();
        let wired = match args.optional_text("activations")? {
            None => false,
            Some("proven") => true,
            Some(_) => return Err(misuse("activations is \"proven\", or absent")),
        };
        let mut offset = [0u8; 4];
        random.fill(&mut offset)?;
        // Below 2^31, so at least 2^31 handles remain before `keep` runs out.
        self.next = u32::from_le_bytes(offset) >> 1;
        self.environment = Some((String::from(environment), deployment));
        self.server = server;
        self.wired = wired;
        Ok(results([]))
    }

    /// The instance's server (crypto objects spec, rule 367).
    pub(crate) fn server(&self) -> Option<&[u8; 32]> {
        self.server.as_ref()
    }

    /// The verifier the instance's environment checks chains as.
    pub(crate) fn deployment(&self) -> Result<Deployment, Fault> {
        self.environment.as_ref().map(|(_, deployment)| *deployment).ok_or_else(|| misuse("the instance's environment isn't set"))
    }

    /// The name of the environment the instance serves: what a service request's signed string and a request digest name, which no call
    /// chooses (backend API spec, rules 12 and 15; crypto objects spec, rule 96).
    pub(crate) fn environment(&self) -> Result<&str, Fault> {
        self.environment.as_ref().map(|(name, _)| name.as_str()).ok_or_else(|| misuse("the instance's environment isn't set"))
    }

    /// Keeps `object` behind a new handle. A device's root is bound here to the instance's server, so no way a device enters an instance
    /// leaves it unbound (crypto objects spec, rule 367).
    pub(crate) fn keep(&mut self, object: Object) -> Result<Tape, Fault> {
        self.keep_with(object, None)
    }

    /// [`State::keep`] for a device that is in the chain of `account`: one that recovered on it or joined it, bound to it as well.
    pub(crate) fn keep_in_account(&mut self, object: Object, account: &[u8; 32]) -> Result<Tape, Fault> {
        self.keep_with(object, Some(account))
    }

    fn keep_with(&mut self, mut object: Object, account: Option<&[u8; 32]>) -> Result<Tape, Fault> {
        let mut marks = false;
        if let Some(root) = root_of(&mut object) {
            root.bind(self.server.as_ref())?;
            if let Some(account) = account {
                root.bind_account(account)?;
            }
            // A marked device marks the instance that holds it, whatever its options, and a marked instance marks every device it takes in
            // (crypto objects spec, rule 369).
            marks = root.marked();
            if self.proven_only {
                root.mark();
            }
        }
        if marks {
            self.mark_all();
        }
        self.next = self.next.checked_add(1).ok_or_else(|| misuse("out of handles"))?;
        self.handles.insert(self.next, object);
        Ok(Tape::Int(i64::from(self.next)))
    }

    fn get(&self, handle: u32) -> Result<&Object, Fault> {
        self.handles.get(&handle).ok_or_else(|| misuse(NO_HANDLE))
    }

    /// Marks the instance and every device it holds, for good (crypto objects spec, rule 369). Every bound device is marked; an unbound one
    /// takes no mark, and an instance with no server holds no bound device.
    fn mark_all(&mut self) {
        self.proven_only = true;
        for object in self.handles.values_mut() {
            if let Some(root) = root_of(object) {
                root.mark();
            }
        }
    }

    /// Whether the instance holds, or held, a device carrying rule 369's mark (crypto objects spec).
    pub(crate) const fn proven_only(&self) -> bool {
        self.proven_only
    }

    /// Whether a device it holds was marked since its record was last sealed (crypto objects spec, rule 369).
    pub(crate) fn holds_unsealed_mark(&self) -> bool {
        self.handles.values().any(|object| {
            if let Object::Device(device) = object {
                return device.root().unsealed_mark();
            }
            if let Object::Platform(device) = object {
                return device.root().unsealed_mark();
            }
            false
        })
    }

    /// What a passing server proof with `use` `"server"` does to the instance (crypto objects spec, rule 369): with a server, the wiring and a
    /// proof whose `ext` says `proves`, it marks the instance and its devices. Gives whether the instance is marked.
    pub(crate) fn passed_server_proof(&mut self, verified: &sylo_crypto_core::server::Verified) -> bool {
        if self.server.is_some() && self.wired && verified.proves {
            self.mark_all();
        }
        self.proven_only
    }

    /// Takes a challenge out of the instance: a proof's check spends it, whatever comes of it.
    pub(crate) fn take_challenge(&mut self, handle: u32) -> Result<Box<server::Challenge>, Fault> {
        if !matches!(self.handles.get(&handle), Some(Object::ServerChallenge(_))) {
            return Err(misuse("not a server proof's challenge: spent by its check, dropped, or another instance's"));
        }
        match self.handles.remove(&handle) {
            Some(Object::ServerChallenge(challenge)) => Ok(challenge),
            _ => Err(misuse(NO_HANDLE)),
        }
    }

    pub(crate) fn server_key(&self, handle: u32) -> Result<&sylo_crypto_core::server::ServerKey, Fault> {
        if let Object::ServerKey(key) = self.get(handle)? { Ok(key) } else { Err(misuse("not a server key")) }
    }

    pub(crate) fn server_connection(&self, handle: u32) -> Result<&server::Connection, Fault> {
        if let Object::ServerConnection(connection) = self.get(handle)? { Ok(connection) } else { Err(misuse("not a connection's nonce")) }
    }

    pub(crate) fn server_connection_mut(&mut self, handle: u32) -> Result<&mut server::Connection, Fault> {
        if let Some(Object::ServerConnection(connection)) = self.handles.get_mut(&handle) { Ok(connection) } else { Err(misuse("not a connection's nonce")) }
    }

    /// A proven activation, while the connection whose proof gave it is open (crypto objects spec, rule 369).
    pub(crate) fn proven(&self, handle: u32) -> Result<&sylo_crypto_core::server::Proven, Fault> {
        let Object::Proven(at) = self.get(handle)? else {
            return Err(misuse("not a proven activation"));
        };
        let Some(Object::ServerConnection(connection)) = self.handles.get(&at.connection) else {
            return Err(misuse("a proven activation lives no longer than its connection, which is closed"));
        };
        // A connection's activations move forward as its proofs do: one it has moved past seals to and names nothing (rule 364).
        if connection.latest() != Some(at.proven.id()) {
            return Err(Fault::Refused(Code::SupersededActivation));
        }
        Ok(&at.proven)
    }

    /// Drops the object a handle names, wiping any key it held, if it is of the kind the caller names: a handle of another kind, or of none,
    /// is refused and drops nothing.
    fn drop_one(&mut self, handle: u32, kind: &str) -> Result<Tape, Fault> {
        let object = self.get(handle)?;
        let (named, refusal) = match kind {
            "service_key" => (matches!(object, Object::ServiceKey(_)), "not a service key"),
            "chain" => (matches!(object, Object::Chain(_)), "not a chain"),
            "activation" => (matches!(object, Object::Sylo(_)), "not an activation"),
            "dev" => (matches!(object, Object::Device(_)), "not a dev device"),
            "device" => (matches!(object, Object::Platform(_)), "not a platform device"),
            "vault_request" => (matches!(object, Object::VaultRequest(_)), "not a vault request"),
            "keyrelease" => (matches!(object, Object::KeyRelease(_)), "not the key-release Worker's keys"),
            "pairing" => (matches!(object, Object::Pairing(_)), "not a pairing"),
            "fill_key" => (matches!(object, Object::FillKey(_)), "not a fill key"),
            "view" => (matches!(object, Object::View(_)), "not a view"),
            "trace_key" => (matches!(object, Object::TraceKey(_)), "not a trace key"),
            "recording_part" => (matches!(object, Object::PartSealer(_)), "not a recording part"),
            "backup_sealer" => (matches!(object, Object::BackupSealer(_)), "not a backup's sealer"),
            "restore_key" => (matches!(object, Object::RestoreKey(_)), "not a restore key"),
            "backup_opener" => (matches!(object, Object::BackupOpener(_)), "not a backup's opener"),
            "home_channel" => (matches!(object, Object::Home(_)), "not a home channel"),
            "package_opening" => (matches!(object, Object::PackageOpening(_)), "not a package's opening"),
            "file_list" => (matches!(object, Object::FileList(_)), "not a file list"),
            "rest_key" => (matches!(object, Object::RestKey(_)), "not a web device's key at rest"),
            "web_device" => (matches!(object, Object::WebDevice(_)), "not a web device"),
            "held" => (matches!(object, Object::Held(_)), "not held records"),
            "server_challenge" => (matches!(object, Object::ServerChallenge(_)), "not a server proof's challenge"),
            "server_connection" => (matches!(object, Object::ServerConnection(_)), "not a connection's nonce"),
            "proven" => (matches!(object, Object::Proven(_)), "not a proven activation"),
            "server_key" => (matches!(object, Object::ServerKey(_)), "not a server key"),
            #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
            "rotation" => (matches!(object, Object::Rotation(_) | Object::HeldRotation(_)), "not a rotation"),
            #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
            "line_act" => (matches!(object, Object::LineAct(_)), "not a head held for its line statement"),
            "talk" => (matches!(object, Object::Talk(_)), "not talk keys"),
            #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
            "alert_request" => (matches!(object, Object::AlertRequest(_)), "not an alert's request"),
            #[cfg(feature = "card-pay")]
            "card_code" => (matches!(object, Object::CardCode(_)), "not a card's code"),
            _ => {
                return Err(misuse(
                    "kind is service_key, chain, activation, dev, device, vault_request, keyrelease, pairing, fill_key, view, trace_key, recording_part, \
                     backup_sealer, restore_key, backup_opener, home_channel, package_opening, file_list, rest_key, web_device, held, server_challenge, \
                     server_connection, proven, server_key, rotation, line_act, talk, alert_request or card_code",
                ));
            }
        };
        if !named {
            return Err(misuse(refusal));
        }
        self.handles.remove(&handle);
        // A connection's proven activations close with it (crypto objects spec, rule 369).
        if kind == "server_connection" {
            self.handles.retain(|_, object| !matches!(object, Object::Proven(at) if at.connection == handle));
        }
        Ok(results([]))
    }

    pub(crate) fn service_key(&self, handle: u32) -> Result<&ServiceKey, Fault> {
        if let Object::ServiceKey(key) = self.get(handle)? { Ok(key) } else { Err(misuse("not a service key")) }
    }

    pub(crate) fn chain(&self, handle: u32) -> Result<&Chain, Fault> {
        if let Object::Chain(chain) = self.get(handle)? { Ok(chain) } else { Err(misuse("not a chain")) }
    }

    pub(crate) fn chain_mut(&mut self, handle: u32) -> Result<&mut Chain, Fault> {
        if let Some(Object::Chain(chain)) = self.handles.get_mut(&handle) { Ok(chain) } else { Err(misuse("not a chain")) }
    }

    pub(crate) fn sylo_mut(&mut self, handle: u32) -> Result<&mut Sylo, Fault> {
        if let Some(Object::Sylo(sylo)) = self.handles.get_mut(&handle) { Ok(sylo) } else { Err(misuse("not an activation")) }
    }

    pub(crate) fn sylo(&self, handle: u32) -> Result<&Sylo, Fault> {
        if let Object::Sylo(sylo) = self.get(handle)? { Ok(sylo) } else { Err(misuse("not an activation")) }
    }

    pub(crate) fn device_mut(&mut self, handle: u32) -> Result<&mut DevDevice, Fault> {
        if let Some(Object::Device(device)) = self.handles.get_mut(&handle) { Ok(device) } else { Err(misuse("not a dev device")) }
    }

    pub(crate) fn platform_mut(&mut self, handle: u32) -> Result<&mut PlatformDevice, Fault> {
        if let Some(Object::Platform(device)) = self.handles.get_mut(&handle) { Ok(device) } else { Err(misuse("not a platform device")) }
    }

    pub(crate) fn device(&self, handle: u32) -> Result<&DevDevice, Fault> {
        if let Object::Device(device) = self.get(handle)? { Ok(device) } else { Err(misuse("not a dev device")) }
    }

    /// The ARK a device of `family` holds: a dev device's (`dev`) or a platform device's (`device`); a handle of the other kind is refused.
    pub(crate) fn root(&self, handle: u32, family: &str) -> Result<&Root, Fault> {
        match (self.get(handle)?, family) {
            (Object::Device(device), "dev") => Ok(device.root()),
            (Object::Platform(device), "device") => Ok(device.root()),
            _ if family == "dev" => Err(misuse("not a dev device")),
            _ => Err(misuse("not a platform device")),
        }
    }

    /// The ARK a dev or platform device holds, whichever the handle names.
    pub(crate) fn any_root(&self, handle: u32) -> Result<&Root, Fault> {
        match self.get(handle)? {
            Object::Device(device) => Ok(device.root()),
            Object::Platform(device) => Ok(device.root()),
            Object::ServiceKey(_)
            | Object::Chain(_)
            | Object::Sylo(_)
            | Object::VaultRequest(_)
            | Object::KeyRelease(_)
            | Object::Pairing(_)
            | Object::FillKey(_)
            | Object::View(_)
            | Object::TraceKey(_)
            | Object::PartSealer(_)
            | Object::BackupSealer(_)
            | Object::RestoreKey(_)
            | Object::BackupOpener(_)
            | Object::Home(_)
            | Object::PackageOpening(_)
            | Object::FileList(_)
            | Object::RestKey(_)
            | Object::WebDevice(_)
            | Object::Held(_)
            | Object::ServerChallenge(_)
            | Object::ServerConnection(_)
            | Object::Proven(_)
            | Object::ServerKey(_) => Err(misuse("not a dev or platform device")),
            #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
            Object::Rotation(_) | Object::HeldRotation(_) | Object::LineAct(_) | Object::AlertRequest(_) => Err(misuse("not a dev or platform device")),
            Object::Talk(_) => Err(misuse("not a dev or platform device")),
            #[cfg(feature = "card-pay")]
            Object::CardCode(_) => Err(misuse("not a dev or platform device")),
        }
    }

    pub(crate) fn pairing_mut(&mut self, handle: u32) -> Result<&mut Pairing, Fault> {
        if let Some(Object::Pairing(pairing)) = self.handles.get_mut(&handle) { Ok(pairing) } else { Err(misuse("not a pairing")) }
    }

    /// Runs `operate` on a pairing with the rest of the state at hand (a chain, a device), as [`State::with_sylo_and_chain`] does.
    pub(crate) fn with_pairing_and<T>(&mut self, handle: u32, operate: impl FnOnce(&mut Pairing, &State) -> Result<T, Fault>) -> Result<T, Fault> {
        let taken = if matches!(self.handles.get(&handle), Some(Object::Pairing(_))) { self.handles.remove(&handle) } else { None };
        let Some(Object::Pairing(mut taken)) = taken else {
            return Err(misuse("not a pairing"));
        };
        let result = operate(&mut taken, self);
        self.handles.insert(handle, Object::Pairing(taken));
        result
    }

    pub(crate) fn fill_key(&self, handle: u32) -> Result<&FillKey, Fault> {
        if let Object::FillKey(key) = self.get(handle)? { Ok(key) } else { Err(misuse("not a fill key")) }
    }

    pub(crate) fn view(&self, handle: u32) -> Result<&View, Fault> {
        if let Object::View(view) = self.get(handle)? { Ok(view) } else { Err(misuse("not a view")) }
    }

    pub(crate) fn view_mut(&mut self, handle: u32) -> Result<&mut View, Fault> {
        if let Some(Object::View(view)) = self.handles.get_mut(&handle) { Ok(view) } else { Err(misuse("not a view")) }
    }

    pub(crate) fn seen_offer(&self, id: [u8; 32]) -> bool {
        self.offers.contains(&id)
    }

    pub(crate) fn remember_offer(&mut self, id: [u8; 32], most: usize) {
        if self.offers.len() >= most {
            self.offers.remove(0);
        }
        self.offers.push(id);
    }

    /// Takes the held records `handle` names out of the instance, so what names them ends them: the operation that takes them owns them, and
    /// they are wiped when it lets them go, whatever it does (crypto objects spec, rule 194). A handle that names no held records is refused and
    /// nothing is taken.
    pub(crate) fn take_held(&mut self, handle: u32) -> Result<Box<Stage>, Fault> {
        if !matches!(self.handles.get(&handle), Some(Object::Held(_))) {
            return Err(misuse("not held records: dropped, consumed by the operation that named them, or another instance's"));
        }
        match self.handles.remove(&handle) {
            Some(Object::Held(stage)) => Ok(stage),
            _ => Err(misuse("not held records")),
        }
    }

    /// Puts held records taken by [`State::take_held`] back under their handle, once the call that added to them is done.
    pub(crate) fn put_held(&mut self, handle: u32, stage: Box<Stage>) {
        self.handles.insert(handle, Object::Held(stage));
    }

    /// Makes room for a new set of held records: drops (wiping) every one past its age at `now`, and refuses when the instance holds
    /// [`held::MAX_SETS`] already, so an instance holds a few sets whatever its caller does.
    pub(crate) fn make_room_for_held(&mut self, now: u64) -> Result<(), Fault> {
        self.handles.retain(|_, object| !matches!(object, Object::Held(held) if held.expired(now)));
        if self.handles.values().filter(|object| matches!(object, Object::Held(_))).count() >= held::MAX_SETS {
            return Err(Fault::Refused(Code::TooLarge));
        }
        Ok(())
    }

    /// Refuses `too_large` when `set`, which a call has just added to and is not under its handle at the moment, and the sets the instance keeps
    /// weigh more than [`held::MAX_TOTAL_WEIGHT`] together: the caller drops `set`, so a refused call ends the set it was for as any other does.
    pub(crate) fn check_held_total(&self, set: &Stage) -> Result<(), Fault> {
        let kept = self.handles.values().filter_map(|object| if let Object::Held(held) = object { Some(held.weight()) } else { None });
        held::check_total(kept.chain(core::iter::once(set.weight()))).map_err(Fault::Refused)
    }

    pub(crate) fn rest_key(&self, handle: u32) -> Result<&RestKey, Fault> {
        if let Object::RestKey(key) = self.get(handle)? { Ok(key) } else { Err(misuse("not a web device's key at rest")) }
    }

    pub(crate) fn web_device(&self, handle: u32) -> Result<&WebDevice, Fault> {
        if let Object::WebDevice(device) = self.get(handle)? { Ok(device) } else { Err(misuse("not a web device")) }
    }

    /// Runs `operate` on a web device and a chain at once, as [`State::with_sylo_and_chain`] does: the device is taken out of the map for the
    /// call and always put back, and a handle of another kind is refused before anything is taken.
    pub(crate) fn with_web_device_and_chain<T>(
        &mut self,
        device: u32,
        chain: u32,
        operate: impl FnOnce(&mut WebDevice, &Chain) -> Result<T, Fault>,
    ) -> Result<T, Fault> {
        let taken = if matches!(self.handles.get(&device), Some(Object::WebDevice(_))) { self.handles.remove(&device) } else { None };
        let Some(Object::WebDevice(mut taken)) = taken else {
            return Err(misuse("not a web device"));
        };
        let result = self.chain(chain).and_then(|chain| operate(&mut taken, chain));
        self.handles.insert(device, Object::WebDevice(taken));
        result
    }

    pub(crate) fn trace_key(&self, handle: u32) -> Result<&TraceKey, Fault> {
        if let Object::TraceKey(key) = self.get(handle)? { Ok(key) } else { Err(misuse("not a trace key")) }
    }

    pub(crate) fn part_sealer_mut(&mut self, handle: u32) -> Result<&mut PartSealer, Fault> {
        if let Some(Object::PartSealer(sealer)) = self.handles.get_mut(&handle) { Ok(sealer) } else { Err(misuse("not a recording part")) }
    }

    pub(crate) fn backup_sealer_mut(&mut self, handle: u32) -> Result<&mut BackupSealer, Fault> {
        if let Some(Object::BackupSealer(sealer)) = self.handles.get_mut(&handle) { Ok(sealer) } else { Err(misuse("not a backup's sealer")) }
    }

    pub(crate) fn restore_key(&self, handle: u32) -> Result<&RestoreKey, Fault> {
        if let Object::RestoreKey(key) = self.get(handle)? { Ok(key) } else { Err(misuse("not a restore key")) }
    }

    pub(crate) fn backup_opener_mut(&mut self, handle: u32) -> Result<&mut BackupOpener, Fault> {
        if let Some(Object::BackupOpener(opener)) = self.handles.get_mut(&handle) { Ok(opener) } else { Err(misuse("not a backup's opener")) }
    }

    pub(crate) fn home_channel_mut(&mut self, handle: u32) -> Result<&mut sylo_crypto_core::home::channel::Channel, Fault> {
        if let Some(Object::Home(home::End::Channel(channel))) = self.handles.get_mut(&handle) { Ok(channel) } else { Err(misuse("not a home channel")) }
    }

    /// Runs `operate` on a package's opening, which stays behind its handle whatever the outcome: its own refusal is kept inside it.
    pub(crate) fn with_package_opening<T>(&mut self, handle: u32, operate: impl FnOnce(&mut Self, &mut home::Opening) -> Result<T, Fault>) -> Result<T, Fault> {
        let taken = if matches!(self.handles.get(&handle), Some(Object::PackageOpening(_))) { self.handles.remove(&handle) } else { None };
        let Some(Object::PackageOpening(mut opening)) = taken else {
            return Err(misuse("not a package's opening"));
        };
        let result = operate(self, &mut opening);
        self.handles.insert(handle, Object::PackageOpening(opening));
        result
    }

    /// A file list being read or made, which stays behind its handle.
    pub(crate) fn file_list_mut(&mut self, handle: u32) -> Result<&mut home::FileList, Fault> {
        if let Some(Object::FileList(list)) = self.handles.get_mut(&handle) { Ok(list) } else { Err(misuse("not a file list")) }
    }

    /// Takes a file list being read or made out of the instance, its handle gone with it: the call that ends it consumes it.
    pub(crate) fn take_file_list(&mut self, handle: u32) -> Result<home::FileList, Fault> {
        if !matches!(self.handles.get(&handle), Some(Object::FileList(_))) {
            return Err(misuse("not a file list"));
        }
        match self.handles.remove(&handle) {
            Some(Object::FileList(list)) => Ok(*list),
            _ => Err(misuse("not a file list")),
        }
    }

    /// Takes a home channel's end out of the instance, its handle gone with it: one of the kind `what` names, or nothing is taken.
    pub(crate) fn take_home(&mut self, handle: u32, what: &str) -> Result<home::End, Fault> {
        if !matches!(self.handles.get(&handle), Some(Object::Home(_))) {
            return Err(misuse(format!("not {what}")));
        }
        match self.handles.remove(&handle) {
            Some(Object::Home(end)) => Ok(end),
            _ => Err(misuse(format!("not {what}"))),
        }
    }

    pub(crate) fn platform(&self, handle: u32) -> Result<&PlatformDevice, Fault> {
        if let Object::Platform(device) = self.get(handle)? { Ok(device) } else { Err(misuse("not a platform device")) }
    }

    /// Takes a card's code out of the map, so it goes with the one call that sends it: a handle of another kind is refused and stays.
    #[cfg(feature = "card-pay")]
    pub(crate) fn take_card_code(&mut self, handle: u32) -> Result<Box<card::CardCode>, Fault> {
        if !matches!(self.get(handle)?, Object::CardCode(_)) {
            return Err(misuse("not a card's code"));
        }
        if let Some(Object::CardCode(code)) = self.handles.remove(&handle) { Ok(code) } else { Err(misuse(NO_HANDLE)) }
    }

    /// Takes a rotation out of the map, so it is finished at most once: a handle of another kind is refused and stays.
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    pub(crate) fn take_rotation(&mut self, handle: u32) -> Result<Box<Pending>, Fault> {
        if !matches!(self.get(handle)?, Object::Rotation(_)) {
            return Err(misuse("not a rotation"));
        }
        if let Some(Object::Rotation(pending)) = self.handles.remove(&handle) { Ok(pending) } else { Err(misuse(NO_HANDLE)) }
    }

    /// Takes a held rotation out of the map, so its handoff is finished at most once: a handle of another kind is refused and stays.
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    pub(crate) fn take_held_rotation(&mut self, handle: u32) -> Result<Box<HeldRotation>, Fault> {
        if !matches!(self.get(handle)?, Object::HeldRotation(_)) {
            return Err(misuse("not a rotation held for its handoff"));
        }
        if let Some(Object::HeldRotation(held)) = self.handles.remove(&handle) { Ok(held) } else { Err(misuse(NO_HANDLE)) }
    }

    /// Takes a head held for its line statement out of the map, so it is given at most once: a handle of another kind is refused and stays.
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    pub(crate) fn take_line_act(&mut self, handle: u32) -> Result<Box<Act>, Fault> {
        if !matches!(self.get(handle)?, Object::LineAct(_)) {
            return Err(misuse("not a head held for its line statement"));
        }
        if let Some(Object::LineAct(act)) = self.handles.remove(&handle) { Ok(act) } else { Err(misuse(NO_HANDLE)) }
    }

    pub(crate) fn talk(&self, handle: u32) -> Result<&Talk, Fault> {
        if let Object::Talk(talk) = self.get(handle)? { Ok(talk) } else { Err(misuse("not talk keys")) }
    }

    /// Runs `operate` on talk keys with the rest of the state at hand (the account's chain), as [`State::with_pairing_and`] does. For the
    /// calls that keep a chat's secret behind the handle, which the Workers' release module (the `workers` feature) leaves out.
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors", not(feature = "workers")))]
    pub(crate) fn with_talk<T>(&mut self, handle: u32, operate: impl FnOnce(&mut Talk, &State) -> Result<T, Fault>) -> Result<T, Fault> {
        let taken = if matches!(self.handles.get(&handle), Some(Object::Talk(_))) { self.handles.remove(&handle) } else { None };
        let Some(Object::Talk(mut taken)) = taken else {
            return Err(misuse("not talk keys"));
        };
        let result = operate(&mut taken, self);
        self.handles.insert(handle, Object::Talk(taken));
        result
    }

    /// Takes a vault request out of the map, so it opens at most one vault: a handle of another kind is refused and stays.
    pub(crate) fn take_vault_request(&mut self, handle: u32) -> Result<Box<Blind>, Fault> {
        if !matches!(self.get(handle)?, Object::VaultRequest(_)) {
            return Err(misuse("not a vault request"));
        }
        if let Some(Object::VaultRequest(blind)) = self.handles.remove(&handle) { Ok(blind) } else { Err(misuse(NO_HANDLE)) }
    }

    /// Takes an alert's request out of the map, so it opens at most one alert: a handle of another kind is refused and stays.
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    pub(crate) fn take_alert_request(&mut self, handle: u32) -> Result<Box<Blind>, Fault> {
        if !matches!(self.get(handle)?, Object::AlertRequest(_)) {
            return Err(misuse("not an alert's request"));
        }
        if let Some(Object::AlertRequest(blind)) = self.handles.remove(&handle) { Ok(blind) } else { Err(misuse(NO_HANDLE)) }
    }

    /// Runs `operate` on an activation's keys and a chain at once: the activation is taken out of the map for the call and always put back. A
    /// handle of another kind is refused before anything is taken, so the object it names stays.
    pub(crate) fn with_sylo_and_chain<T>(&mut self, sylo: u32, chain: u32, operate: impl FnOnce(&mut Sylo, &Chain) -> Result<T, Fault>) -> Result<T, Fault> {
        let taken = if matches!(self.handles.get(&sylo), Some(Object::Sylo(_))) { self.handles.remove(&sylo) } else { None };
        let Some(Object::Sylo(mut taken)) = taken else {
            return Err(misuse("not an activation"));
        };
        let result = self.chain(chain).and_then(|chain| operate(&mut taken, chain));
        self.handles.insert(sylo, Object::Sylo(taken));
        result
    }

    /// Runs `operate` on the key-release Worker's keys alone.
    pub(crate) fn with_keyrelease<T>(&mut self, worker: u32, operate: impl FnOnce(&KeyRelease) -> Result<T, Fault>) -> Result<T, Fault> {
        match self.handles.get(&worker) {
            Some(Object::KeyRelease(worker)) => operate(worker),
            _ => Err(misuse("not the key-release Worker's keys")),
        }
    }

    /// Runs `operate` on the key-release Worker's keys and a chain at once, as [`State::with_sylo_and_chain`] does.
    pub(crate) fn with_keyrelease_and_chain<T>(
        &mut self,
        worker: u32,
        chain: u32,
        operate: impl FnOnce(&mut KeyRelease, &Chain) -> Result<T, Fault>,
    ) -> Result<T, Fault> {
        let taken = if matches!(self.handles.get(&worker), Some(Object::KeyRelease(_))) { self.handles.remove(&worker) } else { None };
        let Some(Object::KeyRelease(mut taken)) = taken else {
            return Err(misuse("not the key-release Worker's keys"));
        };
        let result = self.chain(chain).and_then(|chain| operate(&mut taken, chain));
        self.handles.insert(worker, Object::KeyRelease(taken));
        result
    }

    /// Drops every object, wiping every key it held: the idle tail's one call.
    pub fn drop_all(&mut self) {
        self.handles.clear();
    }
}

/// A call's arguments.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Args<'a>(pub(crate) &'a BTreeMap<String, Tape>);

impl<'a> Args<'a> {
    pub(crate) fn get(self, name: &str) -> Result<&'a Tape, Fault> {
        self.0.get(name).ok_or_else(|| misuse(format!("argument `{name}` is missing")))
    }

    fn typed<T>(self, name: &str, project: impl FnOnce(&'a Tape) -> Option<T>) -> Result<T, Fault> {
        project(self.get(name)?).ok_or_else(|| misuse(format!("argument `{name}` has another type")))
    }

    pub(crate) fn present(self, name: &str) -> bool {
        self.0.get(name).is_some_and(|value| *value != Tape::Null)
    }

    pub(crate) fn bytes(self, name: &str) -> Result<&'a [u8], Fault> {
        self.typed(name, |value| if let Tape::Bytes(bytes) = value { Some(bytes.as_slice()) } else { None })
    }

    pub(crate) fn optional_bytes(self, name: &str) -> Result<Option<&'a [u8]>, Fault> {
        if self.present(name) { self.bytes(name).map(Some) } else { Ok(None) }
    }

    pub(crate) fn array_of<const N: usize>(self, name: &str) -> Result<&'a [u8; N], Fault> {
        self.bytes(name)?.try_into().map_err(|_| misuse(format!("argument `{name}` isn't {N} bytes")))
    }

    pub(crate) fn optional_array_of<const N: usize>(self, name: &str) -> Result<Option<&'a [u8; N]>, Fault> {
        if self.present(name) { self.array_of(name).map(Some) } else { Ok(None) }
    }

    pub(crate) fn text(self, name: &str) -> Result<&'a str, Fault> {
        self.typed(name, |value| if let Tape::Text(text) = value { Some(text.as_str()) } else { None })
    }

    pub(crate) fn optional_text(self, name: &str) -> Result<Option<&'a str>, Fault> {
        if self.present(name) { self.text(name).map(Some) } else { Ok(None) }
    }

    pub(crate) fn uint(self, name: &str) -> Result<u64, Fault> {
        self.typed(name, |value| if let Tape::Int(int) = value { u64::try_from(*int).ok() } else { None })
    }

    /// A member every caller gives, as a number or null: left out is misuse.
    pub(crate) fn nullable_uint(self, name: &str) -> Result<Option<u64>, Fault> {
        if *self.get(name)? == Tape::Null { Ok(None) } else { self.uint(name).map(Some) }
    }

    pub(crate) fn boolean(self, name: &str) -> Result<bool, Fault> {
        self.typed(name, |value| if let Tape::Bool(boolean) = value { Some(*boolean) } else { None })
    }

    pub(crate) fn handle(self, name: &str) -> Result<u32, Fault> {
        u32::try_from(self.uint(name)?).map_err(|_| misuse(format!("argument `{name}` isn't a handle")))
    }

    pub(crate) fn optional_handle(self, name: &str) -> Result<Option<u32>, Fault> {
        if self.present(name) { self.handle(name).map(Some) } else { Ok(None) }
    }

    pub(crate) fn map(self, name: &str) -> Result<Args<'a>, Fault> {
        self.typed(name, |value| if let Tape::Map(members) = value { Some(Args(members)) } else { None })
    }

    pub(crate) fn array(self, name: &str) -> Result<&'a [Tape], Fault> {
        self.typed(name, |value| if let Tape::Array(items) = value { Some(items.as_slice()) } else { None })
    }

    pub(crate) fn maps(self, name: &str) -> Result<Vec<Args<'a>>, Fault> {
        self.array(name)?
            .iter()
            .map(|item| if let Tape::Map(members) = item { Ok(Args(members)) } else { Err(misuse(format!("`{name}` holds a non-map item"))) })
            .collect()
    }

    pub(crate) fn byte_list(self, name: &str) -> Result<Vec<&'a [u8]>, Fault> {
        self.array(name)?
            .iter()
            .map(|item| if let Tape::Bytes(bytes) = item { Ok(bytes.as_slice()) } else { Err(misuse(format!("`{name}` holds a non-bytes item"))) })
            .collect()
    }

    pub(crate) fn text_list(self, name: &str) -> Result<Vec<&'a str>, Fault> {
        self.array(name)?
            .iter()
            .map(|item| if let Tape::Text(text) = item { Ok(text.as_str()) } else { Err(misuse(format!("`{name}` holds a non-text item"))) })
            .collect()
    }

    /// A map argument as a map of the CBOR profile: a context, or an object's members.
    pub(crate) fn cbor_map(self, name: &str) -> Result<Map, Fault> {
        let mut value = to_value(self.get(name)?)?;
        match &mut value {
            Value::Map(map) => Ok(std::mem::take(map)),
            Value::Int(_) | Value::Bytes(_) | Value::Text(_) | Value::Array(_) | Value::Bool(_) => Err(misuse(format!("argument `{name}` isn't a map"))),
        }
    }
}

/// A map of results.
pub(crate) fn results<const N: usize>(members: [(&str, Tape); N]) -> Tape {
    Tape::Map(members.into_iter().map(|(name, value)| (String::from(name), value)).collect())
}

pub(crate) fn int(value: u64) -> Result<Tape, Fault> {
    i64::try_from(value).map(Tape::Int).map_err(|_| misuse("an integer past 2^63"))
}

pub(crate) fn optional_bytes(value: Option<&[u8]>) -> Tape {
    value.map_or(Tape::Null, Tape::bytes)
}

/// A value of the profile on the tape.
pub(crate) fn from_value(value: &Value) -> Tape {
    match value {
        Value::Bool(boolean) => Tape::Bool(*boolean),
        Value::Int(int) => Tape::Int(*int),
        Value::Bytes(bytes) => Tape::bytes(bytes),
        Value::Text(text) => Tape::text(text),
        Value::Array(items) => Tape::Array(items.iter().map(from_value).collect()),
        Value::Map(map) => Tape::Map(map.iter().map(|(name, value)| (String::from(name), from_value(value))).collect()),
    }
}

/// A value from the tape in the profile, which has no `null`.
pub(crate) fn to_value(tape: &Tape) -> Result<Value, Fault> {
    Ok(match tape {
        Tape::Null => return Err(misuse("null isn't a value of the CBOR profile")),
        Tape::Bool(boolean) => Value::Bool(*boolean),
        Tape::Int(int) => Value::Int(*int),
        Tape::Bytes(bytes) => Value::bytes(bytes),
        Tape::Text(text) => Value::text(text),
        Tape::Array(items) => Value::Array(items.iter().map(to_value).collect::<Result<_, _>>()?),
        Tape::Map(members) => {
            let mut map = Map::new();
            for (name, value) in members {
                map.insert(name, to_value(value)?).map_err(|_| misuse("a repeated key"))?;
            }
            Value::Map(map)
        }
    })
}

/// Runs the call `request` holds: a tape of an array of the operation's name and a map of its arguments. Gives how it ended and its output.
/// A build with no HTTPS client calls this: it sends no card.
pub fn call(request: &[u8], state: &mut State, random: &mut dyn Random) -> (Status, Vec<u8>) {
    call_with(request, state, random, None)
}

/// [`call`], with the HTTPS client a payment from the card store is sent with (crypto objects spec, rule 161): the mobile binding's.
pub fn call_with(request: &[u8], state: &mut State, random: &mut dyn Random, transport: Option<&mut dyn Transport>) -> (Status, Vec<u8>) {
    finish(read_call(request, |operation, args| dispatch(operation, args, state, random, transport)))
}

/// Takes a `device.card_pay` call's purchase out of `state` (crypto objects spec, rule 161), the code's handle with it, so the card is sent
/// with [`send_card_payment`] while the instance serves other calls. Any other call, or one the core refuses before the send, ends here.
///
/// # Errors
/// The call's status and output, as [`call`] would give them.
#[cfg(feature = "card-pay")]
pub fn take_card_payment(request: &[u8], state: &mut State) -> Result<CardPayment, (Status, Vec<u8>)> {
    read_call(request, |operation, args| match operation {
        _ if state.environment.is_none() => Err(misuse("the instance's environment isn't set: `instance.init` comes first")),
        "device.card_pay" => CardPayment::take(args, state),
        _ => Err(misuse("only `device.card_pay` is sent this way")),
    })
    .map_err(|fault| finish(Err(fault)))
}

/// Sends a purchase [`take_card_payment`] took, once, and gives the call's status and output, as [`call`] would.
#[cfg(feature = "card-pay")]
pub fn send_card_payment(payment: CardPayment, transport: &mut dyn Transport) -> (Status, Vec<u8>) {
    finish(payment.send(transport))
}

/// The output of a card's send that gave no answer, as [`send_card_payment`] gives it: `sent` false when nothing of it left the device,
/// true when the card may have gone (`outcome_unknown`).
#[cfg(feature = "card-pay")]
pub fn card_payment_ended(unsent: sylo_crypto_core::processor::Unsent) -> (Status, Vec<u8>) {
    finish(Ok(CardPayment::ended(unsent)))
}

/// Runs a `device.import_logins` call with the export file's bytes `file`, which the mobile binding read from the path the person picked,
/// in place of a `file` argument (crypto objects spec, rule 194). Any other call ends here.
pub fn call_import(request: &[u8], state: &mut State, random: &mut dyn Random, file: &[u8]) -> (Status, Vec<u8>) {
    finish(read_call(request, |operation, args| match operation {
        _ if state.environment.is_none() => Err(misuse("the instance's environment isn't set: `instance.init` comes first")),
        "device.import_logins" => {
            let named = root::take_set(args, state)?;
            root::import(args, state, state.root(args.handle("handle")?, "device")?, file, named, random)
        }
        _ => Err(misuse("only `device.import_logins` reads a file this way")),
    }))
}

/// Reads a call's tape, an array of the operation's name and a map of its arguments, and gives them to `run`.
fn read_call<T>(request: &[u8], run: impl FnOnce(&str, Args<'_>) -> Result<T, Fault>) -> Result<T, Fault> {
    let request = tape::read(request).map_err(Fault::Misuse)?;
    let Tape::Array(parts) = &request else {
        return Err(misuse("a call is an array of the operation and its arguments"));
    };
    match parts.as_slice() {
        [Tape::Text(operation), Tape::Map(arguments)] => run(operation, Args(arguments)),
        _ => Err(misuse("a call is an array of the operation and its arguments")),
    }
}

/// A call's outcome as its status and output's tape.
fn finish(outcome: Result<Tape, Fault>) -> (Status, Vec<u8>) {
    let (status, value) = match outcome {
        Ok(value) => (Status::Done, value),
        // The core's `internal` is no spec's refusal: a call it can't make sense of, which the caller hears as a broken contract.
        Err(Fault::Refused(Code::Internal)) => (Status::Misuse, Tape::text("the core met a state its own checks rule out, or a call it can't serve")),
        Err(Fault::Refused(code)) => (Status::Refused, Tape::text(code.as_str())),
        Err(Fault::Reported(report)) => {
            let (code, name, value) = *report;
            (Status::Refused, results([("code", Tape::text(code.as_str())), (name, Tape::Text(value))]))
        }
        Err(Fault::Misuse(message)) => (Status::Misuse, Tape::Text(message)),
    };
    let mut out = Vec::new();
    match tape::write(&value, &mut out) {
        Ok(()) => (status, out),
        Err(message) => {
            out.clear();
            // A message's own tape always fits: it is short text.
            let _written = tape::write(&Tape::Text(message), &mut out);
            (Status::Misuse, out)
        }
    }
}

/// What only a person's full device makes for other people: a line's statements and the heads held for them, a card, talk keys, and what it
/// signs, seals and opens in a chat. Native instances only.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
fn between_people(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation.split_once('.').unwrap_or((operation, "")) {
        // a line statement, and a head held back for one (crypto objects rule 357)
        ("line", _) | ("device", "sign_head_on_line" | "sign_change_head_on_line") => peers::device::dispatch(operation, args, state, random),
        (family @ ("dev" | "device"), "peer_card") => peers::device::card(family, args, state, random),
        (family @ ("dev" | "device"), action @ ("make_talk" | "open_talk")) => talk::device::dispatch(family, action, args, state, random),
        // the talk keys a rotation made, until they are stored (crypto objects rule 383)
        ("device", "rotated_talk") => talk::device::rotated(args, state, random),
        ("device", "talk_stored") => {
            state.platform_mut(args.handle("handle")?)?.talk_stored();
            Ok(results([]))
        }
        // a talk wrap of a talk secret for a browser the person gave their chats (crypto objects rule 389)
        ("talk", "seal_wrap") => talk::device::seal_wrap(args, state, random),
        // the calls that put a chat's secret behind a talk handle, and the others (crypto objects rules 374 and 378 to 382)
        ("talk", action @ ("open_key_set" | "make_key_set" | "make_group" | "open_invite")) => chat::device::key_set(action, args, state, random),
        ("talk", action) => chat::device::dispatch(action, args, state, random),
        // an alert opened with what a talk handle sealed for the phone's notification code (crypto objects rule 382)
        ("alert", _) => chat::device::alert(operation, args, state, random),
        _ => Err(unknown(operation)),
    }
}

/// The calls of a talk handle a web device's key page makes (crypto objects rule 390; the client protocol's rule 1176): opening a key set, a
/// message, an invite and a group's names, and making a key set, a message with its alerts, a removal and an entry that brings the other person's
/// card. What a web device never makes (a group's beginning, a member entry, the phone's alert keys, a talk wrap) is not among them. Only a key
/// page holds a web device's handle, opened from a talk wrap or its own storage (`web_device`), so they are in the key page's module and the test
/// build, and the Workers' release module (the `workers` feature) leaves them out; a native instance runs them for a full device's handle too.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors", not(feature = "workers")))]
const WEB_TALK: [&str; 11] = [
    "talk.open_key_set",
    "talk.make_key_set",
    "talk.open_invite",
    "talk.open_message",
    "talk.seal_message",
    "talk.open_group_name",
    "talk.open_member_name",
    "talk.make_removal",
    "talk.make_entries",
    "talk.make_alert",
    "talk.make_group_alert",
];

/// [`WEB_TALK`]'s calls, as a native instance runs them for any talk handle.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors", not(feature = "workers")))]
fn web_talk(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation.split_once('.').map_or("", |(_, action)| action) {
        action @ ("open_key_set" | "make_key_set" | "open_invite") => chat::device::key_set(action, args, state, random),
        action => chat::device::dispatch(action, args, state, random),
    }
}

#[expect(clippy::too_many_lines, reason = "one arm for each family of calls, which reads as the module's whole surface in one place")]
fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random, transport: Option<&mut dyn Transport>) -> Result<Tape, Fault> {
    let (family, _) = operation.split_once('.').unwrap_or((operation, ""));
    match family {
        "version" => Ok(results([
            ("abi", Tape::Int(ABI)),
            ("testInputs", Tape::Bool(cfg!(feature = "vectors"))),
            // what a device reports with its registration (backend API spec, rule 24); the same for every instance of this build
            ("core", Tape::Int(i64::from(CORE_VERSION))),
        ])),
        "instance" if operation == "instance.init" => state.init(args, random),
        _ if state.environment.is_none() => Err(misuse("the instance's environment isn't set: `instance.init` comes first")),
        _ if state.server.is_some() && is_home_operation(operation) => {
            Err(misuse("an instance with a server makes no home operation: an account on a person's server has no home (crypto objects rule 365)"))
        }
        "drop" => state.drop_one(args.handle("handle")?, args.text("kind")?),
        "drop_all" => {
            state.drop_all();
            Ok(results([]))
        }
        "service_key" | "service" | "request" | "ed25519" | "place" => service::dispatch(operation, args, state, random),
        "server_proof" | "server_key" | "server" => server::dispatch(operation, args, state, random),
        "object" => objects::dispatch(operation, args),
        "remote_grant" => remote::dispatch(operation, args, state),
        "app_seal" => app_seal::dispatch(operation, args, random),
        "lock" => lock::dispatch(operation, args, state, random),
        "recording" => calls::dispatch(operation, args, state, random),
        "backup" | "restore_key" | "backup_open" => backup::dispatch(operation, args, state, random),
        "consent" | "transcendence" if operation.ends_with(".members") => calls::dispatch(operation, args, state, random),
        // a browser's channel proof is made as a companion proof is, with no chain (crypto objects rule 285)
        "channel_proof" if matches!(operation, "channel_proof.prepare" | "channel_proof.finish") => home::browser_proof(operation, args),
        // a web device's retire is made by its key page with no chain (crypto objects rule 258)
        "cancel" if matches!(operation, "cancel.retire_prepare" | "cancel.retire_finish") => chain::retire(operation, args),
        // What a device holding the recovery words makes for a head (crypto objects spec, rules 330 and 332): native instances only.
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "bundle" if matches!(operation, "bundle.members_digest" | "bundle.recovery_key" | "bundle.recovery_statement") => {
            platform::words(operation, args, state.server(), random)
        }
        // a card, a line, a contact's record and a signed item checked with no key (crypto objects rules 347, 349, 350, 358 and 359)
        "peer_card" | "peer_line" | "contact_pin" | "person" | "peer_item" => peers::dispatch(operation, args, state),
        // a talk card on its account's own chain, and a contact's on a native instance (crypto objects rule 376)
        "talk_card" => talk::dispatch(operation, args, state),
        // a chat's name, running hash and log, and the checks of what its people sign (crypto objects rules 377 to 381)
        "chat" => chat::dispatch(operation, args),
        // A line statement's members and its signature (crypto objects spec, rule 357): native instances, and the test build, where a dev
        // account signs its first statement with its identity key for the tools that stand in for a phone; never the release module.
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "line" if matches!(operation, "line.first_members" | "line.sign") => peers::statement::dispatch(operation, args, state, random),
        // what a key page asks of a web device's talk handle (crypto objects rule 390), in every build but the Workers' release module: see
        // [`WEB_TALK`]
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors", not(feature = "workers")))]
        "talk" if WEB_TALK.contains(&operation) => web_talk(operation, args, state, random),
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "line" | "talk" | "alert" => between_people(operation, args, state, random),
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "dev" | "device"
            if matches!(
                operation.split_once('.'),
                Some((_, "sign_head_on_line" | "sign_change_head_on_line" | "peer_card" | "make_talk" | "open_talk" | "rotated_talk" | "talk_stored"))
            ) =>
        {
            between_people(operation, args, state, random)
        }
        "bundle" | "chain" | "request_proof" | "intent" | "activation_request" | "cancel" | "connection" | "approval" | "receipt" | "consent"
        | "transcendence" | "preapproval" | "host_proof" | "home_ticket" | "tunnel_proof" | "channel_proof" | "home_move" | "home_receipt"
        | "home_manifest" => chain::dispatch(operation, args, state),
        "activation" if matches!(operation, "activation.channel_key" | "activation.sign_manifest" | "activation.begin_package") => {
            home::dispatch(operation, args, state, random)
        }
        "activation" if operation == "activation.open_home_release" => home::open_home_release(args, state),
        "home_channel" | "package" | "package_open" | "file_list_read" | "file_list_write" => home::dispatch(operation, args, state, random),
        // a mailbox item's `!item` needs no chain; its check does (crypto objects rule 289)
        "mailbox_item" if operation == "mailbox_item.binding" => home::dispatch(operation, args, state, random),
        "mailbox_item" => chain::dispatch(operation, args, state),
        "activation" => activation::dispatch(operation, args, state, random),
        "card" => card::dispatch(operation, args, state, random, transport),
        "dev" | "device" if matches!(operation.split_once('.'), Some((_, "card_action" | "card_pay"))) => {
            card::dispatch(operation, args, state, random, transport)
        }
        "dev" | "device" if matches!(operation.split_once('.'), Some((_, "sso_action"))) => sso::dispatch(operation, args, state, random),
        "dev" | "device" if matches!(operation.split_once('.'), Some((_, "import_hold"))) => root::hold(family, args, state),
        "dev" | "device" if matches!(operation.split_once('.'), Some((_, "import_logins"))) => root::import_call(family, args, state, random),
        "dev" | "device" => {
            let action = operation.split_once('.').map_or("", |(_, action)| action);
            match root::dispatch(family, action, args, state, random) {
                Some(done) => done,
                None if family == "dev" => device::dispatch(operation, args, state, random),
                None => platform::dispatch(operation, args, state, random),
            }
        }
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "background" => platform::background(operation, args),
        "keyrelease" => keyrelease::dispatch(operation, args, state, random),
        "pairing" | "companion" | "hands" if !matches!(operation, "companion.verify" | "hands.verify") => pairing::dispatch(operation, args, state, random),
        "companion" | "hands" => chain::dispatch(operation, args, state),
        "handoff" => log::handoff(operation, args, state),
        "log" | "envelope" => log::dispatch(operation, args, state, random),
        "host_fill_key" if operation == "host_fill_key.verify" => chain::dispatch(operation, args, state),
        "fill" | "host_fill_key" => fill::dispatch(operation, args, state, random),
        "view" => view::dispatch(operation, args, state, random),
        "site" | "otp" => site::dispatch(operation, args),
        "hub" => hub::dispatch(operation, args),
        "invite" => invite::dispatch(operation, args),
        // A contact card's box (the people spec, rules 55 and 56) is a phone's alone: native instances only.
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "contact_card" => invite::card(operation, args, random),
        // Its photo's box (rules 61 and 62), likewise.
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "contact_photo" => invite::photo(operation, args, random),
        "trace" => trace::dispatch(operation, args, state, random),
        "web_unlock" if operation == "web_unlock.verify" => chain::dispatch(operation, args, state),
        "web_rest" | "web_unlock" => web::dispatch(operation, args, state, random),
        "web_device" => web_device::dispatch(operation, args, state, random),
        "web_proof" => web_device::proof(operation, args, random),
        #[cfg(feature = "vectors")]
        "vectors" if operation == "vectors.run" => crate::vectors::run(args),
        _ => Err(unknown(operation)),
    }
}

pub(crate) fn unknown(operation: &str) -> Fault {
    misuse(format!("no operation `{operation}`"))
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, BTreeSet};

    use sylo_crypto_core::Code;
    use sylo_crypto_core::hash::sha256;
    use sylo_crypto_core::random::Random;

    use super::{CORE_VERSION, State, Status, call, is_home_operation};
    use crate::tape::{self, Tape};

    const T0: i64 = 1_790_000_000_000;

    /// A deterministic stand-in for the platform's generator: SHA-256 of a counter.
    struct Counter(u64);

    impl Random for Counter {
        fn fill(&mut self, out: &mut [u8]) -> Result<(), Code> {
            for chunk in out.chunks_mut(32) {
                self.0 = self.0.wrapping_add(1);
                chunk.copy_from_slice(&sha256(&self.0.to_le_bytes())[..chunk.len()]);
            }
            Ok(())
        }
    }

    fn map(members: Vec<(&str, Tape)>) -> Tape {
        Tape::Map(members.into_iter().map(|(name, value)| (String::from(name), value)).collect::<BTreeMap<_, _>>())
    }

    fn run(state: &mut State, random: &mut Counter, operation: &str, args: Vec<(&str, Tape)>) -> (Status, Tape) {
        let mut request = Vec::new();
        tape::write(&Tape::Array(vec![Tape::text(operation), map(args)]), &mut request).unwrap();
        let (status, output) = call(&request, state, random);
        (status, tape::read(&output).unwrap())
    }

    fn member(value: &Tape, name: &str) -> Tape {
        let Tape::Map(members) = value else { panic!("not a map: {value:?}") };
        members[name].clone()
    }

    fn handle(value: &Tape) -> Tape {
        member(value, "handle")
    }

    /// An instance in `environment`, with a dev device, its account's chain, an activation and the key-release Worker's keys.
    fn instance(environment: &str, seed: u64) -> (State, Counter, [Tape; 4]) {
        let (mut state, mut random) = (State::default(), Counter(seed));
        assert_eq!(run(&mut state, &mut random, "instance.init", vec![("environment", Tape::text(environment))]).0, Status::Done);
        let device = handle(&run(&mut state, &mut random, "dev.create", vec![]).1);
        let epochs = Tape::Array(vec![map(vec![("scope", Tape::text("core")), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))])]);
        let genesis = run(&mut state, &mut random, "dev.genesis", vec![("handle", device.clone()), ("at", Tape::Int(T0)), ("epochs", epochs)]).1;
        let heads = Tape::Array(vec![member(&genesis, "head")]);
        let (status, opened) = run(&mut state, &mut random, "chain.open", vec![("heads", heads), ("pinned", Tape::Null)]);
        assert_eq!(status, Status::Done, "{opened:?}");
        let activation = handle(&run(&mut state, &mut random, "activation.create", vec![]).1);
        let worker = handle(&run(&mut state, &mut random, "keyrelease.import", vec![("master", Tape::bytes(&[7; 32]))]).1);
        (state, random, [device, handle(&opened), activation, worker])
    }

    #[test]
    fn version_says_the_cores_own_version_before_and_after_the_environment_is_set() {
        let (mut state, mut random) = (State::default(), Counter(0));
        let (status, before) = run(&mut state, &mut random, "version", vec![]);
        assert_eq!((status, member(&before, "core")), (Status::Done, Tape::Int(i64::from(CORE_VERSION))));
        assert_eq!(run(&mut state, &mut random, "instance.init", vec![("environment", Tape::text("production"))]).0, Status::Done);
        let (_, after) = run(&mut state, &mut random, "version", vec![]);
        assert_eq!(member(&after, "core"), member(&before, "core"), "the same before and after: it is the build's, not the instance's");
        // A deliberate pin: the change that raises CORE_VERSION (a core that learns what an older one refuses) changes this line with it.
        assert_eq!(CORE_VERSION, 7);
    }

    #[test]
    fn nothing_runs_before_the_environment_is_set_and_it_is_set_once() {
        let (mut state, mut random) = (State::default(), Counter(0));
        assert_eq!(run(&mut state, &mut random, "dev.create", vec![]).0, Status::Misuse);
        assert_eq!(run(&mut state, &mut random, "version", vec![]).0, Status::Done);
        assert_eq!(run(&mut state, &mut random, "instance.init", vec![("environment", Tape::text("prod"))]).0, Status::Misuse);
        assert_eq!(run(&mut state, &mut random, "instance.init", vec![("environment", Tape::text("staging"))]).0, Status::Done);
        assert_eq!(run(&mut state, &mut random, "instance.init", vec![("environment", Tape::text("production"))]).0, Status::Misuse);
        assert_eq!(run(&mut state, &mut random, "dev.create", vec![]).0, Status::Done);
    }

    #[test]
    fn production_refuses_a_dev_devices_chain_when_it_opens_and_other_environments_take_it() {
        let (mut state, mut random, [device, ..]) = instance("staging", 0);
        let epochs = Tape::Array(vec![map(vec![("scope", Tape::text("core")), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))])]);
        let genesis = member(&run(&mut state, &mut random, "dev.genesis", vec![("handle", device), ("at", Tape::Int(T0)), ("epochs", epochs)]).1, "head");
        let (mut production, mut other) = (State::default(), Counter(9));
        run(&mut production, &mut other, "instance.init", vec![("environment", Tape::text("production"))]);
        for operation in ["chain.open", "bundle.verify"] {
            let refused = run(&mut production, &mut other, operation, vec![("heads", Tape::Array(vec![genesis.clone()])), ("pinned", Tape::Null)]);
            assert_eq!(refused, (Status::Refused, Tape::text("dev_device")));
            assert_eq!(run(&mut state, &mut random, operation, vec![("heads", Tape::Array(vec![genesis.clone()])), ("pinned", Tape::Null)]).0, Status::Done);
        }
    }

    #[test]
    fn handles_start_at_a_random_offset() {
        let (_, _, [first, ..]) = instance("local", 0);
        let (_, _, [other, ..]) = instance("local", 1000);
        assert_ne!(first, Tape::Int(1));
        assert_ne!(first, other);
    }

    #[test]
    fn a_web_devices_retire_is_made_by_its_key_page_with_no_chain() {
        use sylo_crypto_core::es256::PrivateKey;
        use sylo_crypto_core::hash::{KeyAlg, key_id};
        let (mut state, mut random, _) = instance("staging", 0);
        let key = PrivateKey::from_bytes(&[5; 32]).unwrap();
        let public = key.public().unwrap();
        let by = key_id(KeyAlg::Named("es256"), &public).unwrap();
        let prepared = run(
            &mut state,
            &mut random,
            "cancel.retire_prepare",
            vec![
                ("account", Tape::bytes(&[1; 32])),
                ("bundle", Tape::bytes(&[2; 32])),
                ("by", Tape::bytes(&by)),
                ("device", Tape::bytes(&[3; 16])),
                ("at", Tape::Int(T0)),
            ],
        );
        assert_eq!(prepared.0, Status::Done, "{:?}", prepared.1);
        let (body, message) = (member(&prepared.1, "body"), member(&prepared.1, "message"));
        let (Tape::Bytes(body), Tape::Bytes(message)) = (&body, &message) else { panic!("body and message are bytes") };
        let signature = key.sign(message, &mut random).unwrap();
        let other = PrivateKey::from_bytes(&[6; 32]).unwrap();
        let wrong = other.sign(message, &mut random).unwrap();
        let finish = |state: &mut State, random: &mut Counter, key: &[u8], signature: &[u8]| {
            run(state, random, "cancel.retire_finish", vec![("body", Tape::bytes(body)), ("key", Tape::bytes(key)), ("signature", Tape::bytes(signature))])
        };
        let finished = finish(&mut state, &mut random, &public, &signature);
        assert_eq!(finished.0, Status::Done, "{:?}", finished.1);
        assert!(matches!(member(&finished.1, "cancel"), Tape::Bytes(_)));
        // A signature of another key, or another message, finishes nothing.
        assert_eq!(finish(&mut state, &mut random, &public, &wrong), (Status::Refused, Tape::text("bad_signature")));
        assert_eq!(finish(&mut state, &mut random, &other.public().unwrap(), &signature), (Status::Refused, Tape::text("unknown_key")));
    }

    /// A web device of the id `[3; 16]` that holds epoch 1 of `core` and of `vault`, kept in the instance, and the keys at rest for it.
    fn web_device_in(state: &mut State, random: &mut Counter) -> [Tape; 3] {
        use sylo_crypto_core::secret::Secret;
        use sylo_crypto_core::web_device::WebDevice;
        let mut device = WebDevice::new([3; 16], [1; 32], Secret::copy_from(&[9; 32]).unwrap());
        device.insert_scope("core", 1, Secret::copy_from(&[10; 32]).unwrap()).unwrap();
        device.insert_scope("vault", 1, Secret::copy_from(&[11; 32]).unwrap()).unwrap();
        let handle = state.keep(super::Object::WebDevice(Box::new(device))).unwrap();
        let key = |state: &mut State, random: &mut Counter, purpose: &str| {
            let made =
                run(state, random, "web_rest.key", vec![("prf", Tape::bytes(&[7; 32])), ("id", Tape::bytes(&[3; 16])), ("purpose", Tape::text(purpose))]);
            member(&made.1, "handle")
        };
        let (unlock, vault) = (key(state, random, "unlock"), key(state, random, "vault"));
        [handle, unlock, vault]
    }

    #[test]
    fn a_web_device_is_sealed_and_opened_again_and_its_secrets_stay_in_the_instance() {
        let (mut state, mut random, _) = instance("staging", 0);
        let [device, unlock, vault] = web_device_in(&mut state, &mut random);
        let sealed =
            run(&mut state, &mut random, "web_device.seal_rest", vec![("handle", device.clone()), ("unlock", unlock.clone()), ("vault", vault.clone())]);
        assert_eq!(sealed.0, Status::Done, "{:?}", sealed.1);
        let held = member(&sealed.1, "scopes");
        let Tape::Array(held) = &held else { panic!("scopes are a list") };
        assert_eq!(held.len(), 2);
        assert_eq!(member(&held[1], "scope"), Tape::text("vault"));
        // No secret is in what comes back, in the clear.
        let mut written = Vec::new();
        tape::write(&sealed.1, &mut written).unwrap();
        for secret in [9u8, 10, 11] {
            assert!(!written.windows(32).any(|window| window == [secret; 32]), "a secret of {secret} is in the output");
        }
        let open = |state: &mut State, random: &mut Counter, unlock: &Tape, vault: &Tape, scopes: Tape| {
            run(
                state,
                random,
                "web_device.open_rest",
                vec![
                    ("id", Tape::bytes(&[3; 16])),
                    ("account", Tape::bytes(&[1; 32])),
                    ("unlock", unlock.clone()),
                    ("vault", vault.clone()),
                    ("recipient", member(&sealed.1, "recipient")),
                    ("scopes", scopes),
                ],
            )
        };
        let opened = open(&mut state, &mut random, &unlock, &vault, member(&sealed.1, "scopes"));
        assert_eq!(opened.0, Status::Done, "{:?}", opened.1);
        let epochs = run(&mut state, &mut random, "web_device.epochs", vec![("handle", member(&opened.1, "handle"))]);
        let epochs = member(&epochs.1, "scopes");
        let Tape::Array(epochs) = &epochs else { panic!("scopes are a list") };
        assert_eq!((member(&epochs[0], "scope"), member(&epochs[0], "epoch")), (Tape::text("core"), Tape::Int(1)));
        assert_eq!((member(&epochs[1], "scope"), member(&epochs[1], "epoch")), (Tape::text("vault"), Tape::Int(1)));
        // The generic open refuses everything `seal_rest` made (a separate associated-data domain), so no op returns those secrets to script.
        let refused_open = |state: &mut State, random: &mut Counter, key: &Tape, sealed: Tape| {
            run(state, random, "web_rest.open", vec![("handle", key.clone()), ("sealed", sealed)])
        };
        assert_eq!(refused_open(&mut state, &mut random, &unlock, member(&sealed.1, "recipient")), (Status::Refused, Tape::text("open_failed")));
        assert_eq!(refused_open(&mut state, &mut random, &vault, member(&held[1], "sealed")), (Status::Refused, Tape::text("open_failed")));
        // The unlock key's seal of a scope given as the vault's, as a page that mixed them up would store it, doesn't open.
        let under_unlock = member(&held[0], "sealed");
        let mixed = Tape::Array(vec![map(vec![("scope", Tape::text("vault")), ("epoch", Tape::Int(1)), ("sealed", under_unlock)])]);
        assert_eq!(open(&mut state, &mut random, &unlock, &vault, mixed), (Status::Refused, Tape::text("open_failed")));
        // The keys swapped, or of another device, are refused.
        assert_eq!(open(&mut state, &mut random, &vault, &unlock, member(&sealed.1, "scopes")), (Status::Refused, Tape::text("invalid_key")));
        let swapped = run(&mut state, &mut random, "web_device.seal_rest", vec![("handle", device.clone()), ("unlock", vault), ("vault", unlock)]);
        assert_eq!(swapped, (Status::Refused, Tape::text("invalid_key")));
        let stranger = run(
            &mut state,
            &mut random,
            "web_rest.key",
            vec![("prf", Tape::bytes(&[7; 32])), ("id", Tape::bytes(&[4; 16])), ("purpose", Tape::text("unlock"))],
        );
        let other_vault =
            run(&mut state, &mut random, "web_rest.key", vec![("prf", Tape::bytes(&[7; 32])), ("id", Tape::bytes(&[4; 16])), ("purpose", Tape::text("vault"))]);
        let refused = run(
            &mut state,
            &mut random,
            "web_device.seal_rest",
            vec![("handle", device), ("unlock", member(&stranger.1, "handle")), ("vault", member(&other_vault.1, "handle"))],
        );
        assert_eq!(refused, (Status::Refused, Tape::text("wrong_device")));
    }

    #[test]
    fn a_web_devices_calls_take_a_web_device_and_no_other_handle() {
        let (mut state, mut random, [dev, chain, ..]) = instance("staging", 0);
        for operation in [
            "web_device.epochs",
            "web_device.seal_rest",
            "web_device.open_scope_wrap",
            "web_device.open_login_labels",
            "web_device.open_lock_item",
            "web_device.seal_chats",
            "web_device.open_chats",
        ] {
            let args = vec![
                ("handle", dev.clone()),
                ("unlock", dev.clone()),
                ("vault", dev.clone()),
                ("chain", chain.clone()),
                ("scope", Tape::text("vault")),
                ("epoch", Tape::Int(1)),
                ("envelope", Tape::bytes(&[0; 10])),
                ("kind", Tape::text("login")),
                ("id", Tape::text("x")),
                ("version", Tape::Int(1)),
                ("seen", Tape::Null),
                ("slot", Tape::text("chat:1")),
                ("plaintext", Tape::bytes(&[1; 4])),
                ("now", Tape::Int(1)),
            ];
            let (status, _) = run(&mut state, &mut random, operation, args);
            assert_eq!(status, Status::Misuse, "{operation}");
        }
        assert_eq!(run(&mut state, &mut random, "web_device.nothing", vec![]).0, Status::Misuse);
        assert_eq!(run(&mut state, &mut random, "web_proof.nothing", vec![]).0, Status::Misuse);
        // The chain stays after a refused call that named it.
        assert_eq!(run(&mut state, &mut random, "chain.last", vec![("chain", chain)]).0, Status::Done);
    }

    #[test]
    fn a_web_devices_proofs_are_made_by_its_key_page_with_no_chain() {
        use sylo_crypto_core::es256::PrivateKey;
        use sylo_crypto_core::hash::{KeyAlg, key_id};
        let (mut state, mut random, _) = instance("staging", 0);
        let key = PrivateKey::from_bytes(&[5; 32]).unwrap();
        let public = key.public().unwrap();
        let by = key_id(KeyAlg::Named("es256"), &public).unwrap();
        let other = PrivateKey::from_bytes(&[6; 32]).unwrap();
        let request = |state: &mut State, random: &mut Counter| {
            run(
                state,
                random,
                "web_proof.request_prepare",
                vec![
                    ("account", Tape::bytes(&[1; 32])),
                    ("bundle", Tape::bytes(&[2; 32])),
                    ("by", Tape::bytes(&by)),
                    ("request", Tape::bytes(&[4; 32])),
                    ("at", Tape::Int(T0)),
                ],
            )
        };
        let connection = run(
            &mut state,
            &mut random,
            "web_proof.connection_prepare",
            vec![
                ("account", Tape::bytes(&[1; 32])),
                ("bundle", Tape::bytes(&[2; 32])),
                ("by", Tape::bytes(&by)),
                ("aud", Tape::bytes(&[5; 32])),
                ("challenge", Tape::bytes(&[6; 32])),
            ],
        );
        for (kind, prepared) in [("request", request(&mut state, &mut random)), ("connection", connection)] {
            assert_eq!(prepared.0, Status::Done, "{kind}: {:?}", prepared.1);
            let (body, message) = (member(&prepared.1, "body"), member(&prepared.1, "message"));
            let (Tape::Bytes(body), Tape::Bytes(message)) = (&body, &message) else { panic!("body and message are bytes") };
            let finish = |state: &mut State, random: &mut Counter, key: &[u8], signature: &[u8], kind: &str| {
                run(
                    state,
                    random,
                    "web_proof.finish",
                    vec![("type", Tape::text(kind)), ("body", Tape::bytes(body)), ("key", Tape::bytes(key)), ("signature", Tape::bytes(signature))],
                )
            };
            let signature = key.sign(message, &mut random).unwrap();
            let finished = finish(&mut state, &mut random, &public, &signature, kind);
            assert_eq!(finished.0, Status::Done, "{kind}: {:?}", finished.1);
            assert!(matches!(member(&finished.1, "proof"), Tape::Bytes(_)));
            // A signature of another key, a body naming another key, or the other type, finishes nothing.
            let wrong = other.sign(message, &mut random).unwrap();
            assert_eq!(finish(&mut state, &mut random, &public, &wrong, kind), (Status::Refused, Tape::text("bad_signature")));
            assert_eq!(finish(&mut state, &mut random, &other.public().unwrap(), &wrong, kind), (Status::Refused, Tape::text("unknown_key")));
            let both = if kind == "request" { "connection" } else { "request" };
            assert_eq!(finish(&mut state, &mut random, &public, &signature, both), (Status::Refused, Tape::text("wrong_type")));
            assert_eq!(finish(&mut state, &mut random, &public, &signature, "retire").0, Status::Misuse);
        }
        // Each request proof's body carries a nonce of the core's own.
        assert_ne!(member(&request(&mut state, &mut random).1, "body"), member(&request(&mut state, &mut random).1, "body"));
    }

    #[test]
    fn a_device_seals_a_scope_wrap_only_to_a_web_entry_its_chain_lists() {
        let (mut state, mut random, [device, chain, ..]) = instance("staging", 0);
        let args = || {
            vec![("handle", device.clone()), ("chain", chain.clone()), ("web", Tape::bytes(&[9; 16])), ("scope", Tape::text("vault")), ("epoch", Tape::Int(1))]
        };
        assert_eq!(run(&mut state, &mut random, "dev.seal_scope_wrap", args()), (Status::Refused, Tape::text("wrong_device")));
        // The call belongs to the device family its handle is of.
        assert_eq!(run(&mut state, &mut random, "device.seal_scope_wrap", args()), (Status::Misuse, Tape::text("not a platform device")));
    }

    #[test]
    fn the_scope_logins_is_neither_opened_nor_sealed_by_any_general_call() {
        let (mut state, mut random, [device, chain, activation, _]) = instance("staging", 0);
        let ctx = || map(vec![("use", Tape::text("record")), ("scope", Tape::text("logins")), ("kind", Tape::text("pod-login"))]);
        let refused = (
            Status::Misuse,
            Tape::text(
                "a login's pod copy is made by `seal_pod_login` and opened only inside `activation.seal_pod_fill`: the scope `logins` is neither opened nor sealed here",
            ),
        );
        for operation in ["dev.open", "dev.seal"] {
            let args = vec![
                ("handle", device.clone()),
                ("chain", chain.clone()),
                ("scope", Tape::text("logins")),
                ("ctx", ctx()),
                ("envelope", Tape::bytes(&[1; 8])),
                ("plaintext", Tape::bytes(&[1; 8])),
                ("authenticated", Tape::Bool(true)),
                ("now", Tape::Int(1)),
            ];
            assert_eq!(run(&mut state, &mut random, operation, args), refused, "{operation}");
        }
        // A recording part is opened with a scope's secret too: neither `logins` nor `peers` is one it takes.
        let peers = (
            Status::Misuse,
            Tape::text(
                "a peer item is signed and sealed by `activation.seal_peer_item` and opened by `activation.open_peer_item`: the scope `peers` is neither opened nor sealed here",
            ),
        );
        // Nor is the epoch name `talk-box`, whose secrets open a talk record's box alone (rule 371).
        let talk = (
            Status::Misuse,
            Tape::text("a talk record's box is sealed by `make_talk` and opened by `open_talk`: the epoch name `talk-box` is neither opened nor sealed here"),
        );
        for (scope, answer) in [("logins", &refused), ("peers", &peers), ("talk-box", &talk)] {
            let args = vec![
                ("handle", device.clone()),
                ("chain", chain.clone()),
                ("scope", Tape::text(scope)),
                ("call", Tape::text("c_1")),
                ("part", Tape::bytes(&[1; 8])),
            ];
            assert_eq!(&run(&mut state, &mut random, "dev.open_part", args), answer, "dev.open_part of {scope}");
        }
        for operation in ["activation.open", "activation.seal", "activation.seal_waiting", "activation.rewrap"] {
            let args = vec![
                ("handle", activation.clone()),
                ("chain", chain.clone()),
                ("scope", Tape::text("logins")),
                ("ctx", ctx()),
                ("envelope", Tape::bytes(&[1; 8])),
                ("plaintext", Tape::bytes(&[1; 8])),
                ("now", Tape::Int(1)),
            ];
            assert_eq!(run(&mut state, &mut random, operation, args), refused, "{operation}");
        }
    }

    #[test]
    fn a_handle_of_the_wrong_kind_is_refused_and_the_object_it_names_stays() {
        let (mut state, mut random, [device, chain, activation, worker]) = instance("staging", 0);
        let with_chain = ["activation.open_intent_keys", "activation.open_release", "activation.forget", "activation.open", "activation.seal"];
        for wrong in [&device, &chain, &worker] {
            for operation in with_chain.iter().copied().chain(["activation.rewrap"]) {
                let args = vec![("handle", wrong.clone()), ("chain", chain.clone())];
                assert_eq!(run(&mut state, &mut random, operation, args), (Status::Misuse, Tape::text("not an activation")), "{operation}");
            }
        }
        for wrong in [&device, &chain, &worker] {
            for (operation, name, value) in [
                ("activation.drop_keys", "unused", Tape::Null),
                ("activation.drop_intent", "intent", Tape::bytes(&[1; 32])),
                ("activation.drop_routine", "routine", Tape::text("r")),
                ("activation.drop_task", "task", Tape::text("t")),
            ] {
                let args = vec![("handle", wrong.clone()), (name, value)];
                assert_eq!(run(&mut state, &mut random, operation, args), (Status::Misuse, Tape::text("not an activation")), "{operation}");
            }
        }
        for wrong in [&device, &chain, &activation] {
            for operation in ["keyrelease.open_deposit", "keyrelease.redeem"] {
                let args = vec![("handle", wrong.clone()), ("chain", chain.clone())];
                assert_eq!(run(&mut state, &mut random, operation, args), (Status::Misuse, Tape::text("not the key-release Worker's keys")), "{operation}");
            }
        }
        assert_eq!(run(&mut state, &mut random, "dev.info", vec![("handle", device)]).0, Status::Done);
        assert_eq!(run(&mut state, &mut random, "chain.last", vec![("chain", chain.clone())]).0, Status::Done);
        assert_eq!(run(&mut state, &mut random, "activation.scopes", vec![("handle", activation)]).0, Status::Done);
        // The Worker's keys answer as themselves: past the kind check, to the first argument this call lacks.
        let reached = run(&mut state, &mut random, "keyrelease.open_deposit", vec![("handle", worker), ("chain", chain)]);
        assert_eq!(reached, (Status::Misuse, Tape::text("argument `cancelled` is missing")));
    }

    fn drop(state: &mut State, random: &mut Counter, handle: &Tape, kind: &str) -> (Status, Tape) {
        run(state, random, "drop", vec![("handle", handle.clone()), ("kind", Tape::text(kind))])
    }

    #[test]
    fn drop_drops_only_the_kind_it_names_and_refuses_a_handle_that_names_nothing() {
        let (mut state, mut random, [device, chain, activation, worker]) = instance("staging", 0);
        let key = handle(&run(&mut state, &mut random, "service_key.import", vec![("secret", Tape::bytes(&[3; 32]))]).1);
        for (held, wrong, refusal) in [
            (&device, "chain", "not a chain"),
            (&chain, "dev", "not a dev device"),
            (&activation, "keyrelease", "not the key-release Worker's keys"),
            (&worker, "activation", "not an activation"),
            (&key, "chain", "not a chain"),
            (&chain, "service_key", "not a service key"),
        ] {
            assert_eq!(drop(&mut state, &mut random, held, wrong), (Status::Misuse, Tape::text(refusal)));
        }
        assert_eq!(drop(&mut state, &mut random, &device, "device").0, Status::Misuse);
        assert_eq!(run(&mut state, &mut random, "drop", vec![("handle", device.clone())]).0, Status::Misuse);
        // Every object is still there after the refusals.
        assert_eq!(run(&mut state, &mut random, "dev.info", vec![("handle", device.clone())]).0, Status::Done);
        assert_eq!(run(&mut state, &mut random, "chain.last", vec![("chain", chain.clone())]).0, Status::Done);
        assert_eq!(run(&mut state, &mut random, "activation.scopes", vec![("handle", activation.clone())]).0, Status::Done);
        assert_eq!(run(&mut state, &mut random, "service_key.public", vec![("handle", key.clone())]).0, Status::Done);

        let gone = (Status::Misuse, Tape::text(super::NO_HANDLE));
        for (held, kind) in [(&device, "dev"), (&chain, "chain"), (&activation, "activation"), (&worker, "keyrelease"), (&key, "service_key")] {
            assert_eq!(drop(&mut state, &mut random, held, kind), (Status::Done, map(vec![])));
            assert_eq!(drop(&mut state, &mut random, held, kind), gone);
        }
        assert_eq!(drop(&mut state, &mut random, &Tape::Int(3_000_000_000), "chain"), gone);
    }

    #[test]
    fn the_service_operations_use_the_instances_environment_whatever_a_call_says() {
        use sylo_crypto_core::service::{Body, ServiceKey, Signed};
        use sylo_crypto_core::verify::request_digest;

        let (mut staging, mut random, _) = instance("staging", 0);
        let (mut production, mut other) = (State::default(), Counter(1));
        assert_eq!(run(&mut production, &mut other, "instance.init", vec![("environment", Tape::text("production"))]).0, Status::Done);
        let request = |extra: Vec<(&'static str, Tape)>| {
            let mut args = vec![("method", Tape::text("POST")), ("target", Tape::text("/v1/x"))];
            args.extend(extra);
            args
        };
        let body = || ("body", Tape::bytes(b"{}"));
        let digest = |state: &mut State, random: &mut Counter, args| {
            let (status, value) = run(state, random, "request.digest", args);
            assert_eq!(status, Status::Done, "{value:?}");
            member(&value, "digest")
        };
        let staged = Tape::bytes(&request_digest("staging", "POST", "/v1/x", b"{}").unwrap());
        assert_eq!(digest(&mut staging, &mut random, request(vec![body()])), staged);
        assert_eq!(digest(&mut staging, &mut random, request(vec![body(), ("environment", Tape::text("production"))])), staged);
        assert_eq!(digest(&mut staging, &mut random, request(vec![("bodyDigest", Tape::bytes(&sha256(b"{}")))])), staged);
        let produced = Tape::bytes(&request_digest("production", "POST", "/v1/x", b"{}").unwrap());
        assert_eq!(digest(&mut production, &mut other, request(vec![body(), ("environment", Tape::text("staging"))])), produced);
        let both = request(vec![body(), ("bodyDigest", Tape::bytes(&sha256(b"{}")))]);
        assert_eq!(run(&mut staging, &mut random, "request.digest", both).0, Status::Misuse);
        assert_eq!(run(&mut staging, &mut random, "request.digest", request(vec![])).0, Status::Misuse);

        let key = handle(&run(&mut staging, &mut random, "service_key.import", vec![("secret", Tape::bytes(&[3; 32]))]).1);
        let fields = |env: &str| {
            let mut args = vec![("handle", key.clone()), ("key", Tape::text("edge")), ("method", Tape::text("GET")), ("target", Tape::text("/v1/bundle"))];
            args.extend([("account", Tape::text("AAAA")), ("time", Tape::text("1")), ("nonce", Tape::text("AAAA")), body(), ("env", Tape::text(env))]);
            args
        };
        let signed = Signed {
            env: "staging",
            key: "edge",
            method: "GET",
            target: "/v1/bundle",
            account: "AAAA",
            intent: None,
            time: "1",
            nonce: "AAAA",
            body: Body::Bytes(b"{}"),
        };
        let expected = Tape::bytes(&ServiceKey::from_bytes(&[3; 32]).unwrap().sign(&signed).unwrap());
        for env in ["staging", "production"] {
            let (status, value) = run(&mut staging, &mut random, "service_key.sign", fields(env));
            assert_eq!((status, member(&value, "signature")), (Status::Done, expected.clone()));
        }
    }

    #[test]
    fn a_chain_opens_or_verifies_only_with_pinned_given_as_a_pin_or_null() {
        let (mut state, mut random, [device, ..]) = instance("staging", 0);
        let epochs = Tape::Array(vec![map(vec![("scope", Tape::text("core")), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))])]);
        let genesis = member(&run(&mut state, &mut random, "dev.genesis", vec![("handle", device), ("at", Tape::Int(T0)), ("epochs", epochs)]).1, "head");
        let heads = || ("heads", Tape::Array(vec![genesis.clone()]));
        for operation in ["chain.open", "bundle.verify"] {
            assert_eq!(run(&mut state, &mut random, operation, vec![heads()]), (Status::Misuse, Tape::text("argument `pinned` is missing")));
            let (status, opened) = run(&mut state, &mut random, operation, vec![heads(), ("pinned", Tape::Null)]);
            assert_eq!(status, Status::Done);
            let pinned = map(vec![("account", member(&opened, "account"))]);
            assert_eq!(run(&mut state, &mut random, operation, vec![heads(), ("pinned", pinned)]).0, Status::Done);
            let other = map(vec![("account", Tape::bytes(&[9; 32]))]);
            assert_eq!(run(&mut state, &mut random, operation, vec![heads(), ("pinned", other)]).0, Status::Refused);
        }
    }

    #[test]
    fn a_dev_devices_input_never_reaches_a_state_the_core_rules_out() {
        let (mut state, mut random, [device, chain, ..]) = instance("staging", 0);
        let other = handle(&run(&mut state, &mut random, "dev.create", vec![]).1);
        let entry =
            |held: &Tape, state: &mut State, random: &mut Counter| member(&run(state, random, "dev.device_entry", vec![("handle", held.clone())]).1, "entry");
        let not_listed = (Status::Misuse, Tape::text("a dev device signs only a head that lists it, with `dev`: add its `deviceEntry()` to `devices`"));
        let others = entry(&other, &mut state, &mut random);
        for members in [map(vec![]), map(vec![("devices", Tape::Array(vec![]))]), map(vec![("devices", Tape::Array(vec![others]))])] {
            assert_eq!(run(&mut state, &mut random, "dev.sign_head", vec![("handle", device.clone()), ("members", members)]), not_listed);
        }
        let own = entry(&device, &mut state, &mut random);
        let past = run(&mut state, &mut random, "dev.sign_head", vec![("handle", device.clone()), ("members", map(vec![("devices", Tape::Array(vec![own]))]))]);
        assert_eq!(past, (Status::Refused, Tape::text("invalid_object")));

        let open = |ctx: Tape, state: &mut State, random: &mut Counter| {
            let args = vec![
                ("handle", device.clone()),
                ("chain", chain.clone()),
                ("scope", Tape::text("core")),
                ("ctx", ctx),
                ("envelope", Tape::bytes(&[1; 8])),
                ("authenticated", Tape::Bool(false)),
            ];
            run(state, random, "dev.open", args)
        };
        let record = map(vec![("use", Tape::text("record")), ("scope", Tape::text("core"))]);
        let refused = (Status::Misuse, Tape::text("a device reads only an Unlock Log entry unauthenticated: open anything else with `authenticated: true`"));
        assert_eq!(open(record, &mut state, &mut random), refused);
        let log = map(vec![("use", Tape::text("unlock-log")), ("account", Tape::bytes(&[1; 32]))]);
        assert_eq!(open(log, &mut state, &mut random), (Status::Refused, Tape::text("malformed")));
    }

    #[test]
    fn a_platform_device_takes_the_marker_its_call_names_and_lists_it() {
        use sylo_crypto_core::es256::PrivateKey;

        let (mut state, mut random, _) = instance("staging", 0);
        let key = |role: &str, random: &mut Counter| {
            map(vec![("role", Tape::text(role)), ("pk", Tape::bytes(&PrivateKey::generate(random).unwrap().public().unwrap()))])
        };
        for (marker, member_name) in [(Tape::text("soft"), Some("soft")), (Tape::text("dev"), Some("dev")), (Tape::Null, None)] {
            let keys = Tape::Array(vec![key("background", &mut random), key("passcode", &mut random)]);
            let made = run(&mut state, &mut random, "device.create", vec![("keys", keys), ("marker", marker.clone())]);
            let device = handle(&made.1);
            let info = run(&mut state, &mut random, "device.info", vec![("handle", device.clone())]).1;
            assert_eq!(member(&info, "marker"), marker);
            let entry = member(&run(&mut state, &mut random, "device.device_entry", vec![("handle", device)]).1, "entry");
            let Tape::Map(entry) = &entry else { panic!("an entry is a map") };
            assert_eq!(entry.keys().filter(|name| *name == "soft" || *name == "dev").map(String::as_str).collect::<Vec<_>>(), Vec::from_iter(member_name));
        }
        let biometric = Tape::Array(vec![key("background", &mut random), key("biometric", &mut random)]);
        let refused = run(&mut state, &mut random, "device.create", vec![("keys", biometric), ("marker", Tape::text("soft"))]);
        assert_eq!(refused, (Status::Refused, Tape::text("invalid_object")), "a soft device has no biometric key (rule 244)");
        let keys = Tape::Array(vec![key("background", &mut random), key("passcode", &mut random)]);
        let unknown = run(&mut state, &mut random, "device.create", vec![("keys", keys), ("marker", Tape::text("tpm"))]);
        assert_eq!(unknown, (Status::Misuse, Tape::text("marker is soft or dev")));
    }

    #[test]
    fn no_family_signs_a_head_listing_a_vault_epoch_without_its_security_version() {
        use sylo_crypto_core::es256::PrivateKey;

        let (mut state, mut random, [dev, ..]) = instance("staging", 0);
        let key = |role: &str, random: &mut Counter| {
            map(vec![("role", Tape::text(role)), ("pk", Tape::bytes(&PrivateKey::generate(random).unwrap().public().unwrap()))])
        };
        let keys = Tape::Array(vec![key("background", &mut random), key("passcode", &mut random)]);
        let platform = handle(&run(&mut state, &mut random, "device.create", vec![("keys", keys)]).1);
        for (family, held) in [("dev", dev), ("device", platform)] {
            let entry = member(&run(&mut state, &mut random, &format!("{family}.device_entry"), vec![("handle", held.clone())]).1, "entry");
            let epoch = vec![("scope", Tape::text("vault")), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0)), ("handle", held.clone())];
            let vault = member(&run(&mut state, &mut random, &format!("{family}.epoch_entry"), epoch).1, "entry");
            let members = |ext: Option<Tape>| {
                let mut members = vec![
                    ("seq", Tape::Int(0)),
                    ("at", Tape::Int(T0)),
                    ("devices", Tape::Array(vec![entry.clone()])),
                    ("scopes", Tape::Array(vec![vault.clone()])),
                ];
                members.push(("identity", Tape::bytes(&[0; 32])));
                members.extend(ext.map(|ext| ("ext", ext)));
                map(members)
            };
            let sign = |members: Tape, state: &mut State, random: &mut Counter| {
                run(state, random, &format!("{family}.sign_head"), vec![("handle", held.clone()), ("members", members)])
            };
            let (status, said) = sign(members(None), &mut state, &mut random);
            assert_eq!(status, Status::Misuse, "{family}");
            assert!(matches!(&said, Tape::Text(text) if text.contains("ext.vault")), "{said:?}");
            assert_eq!(sign(members(Some(map(vec![("vault", Tape::Int(0))]))), &mut state, &mut random).0, Status::Misuse);
            // Past the guard, to the head's own checks: an identity of zeros isn't the device's, but rule 48 doesn't look at that.
            assert_eq!(sign(members(Some(map(vec![("vault", Tape::Int(1))]))), &mut state, &mut random).0, Status::Done, "{family}");
        }
    }

    #[test]
    fn a_platform_device_and_a_vault_request_answer_only_as_themselves_and_a_request_opens_once() {
        use sylo_crypto_core::es256::PrivateKey;

        let (mut state, mut random, [device, ..]) = instance("staging", 0);
        let key = |role: &str, random: &mut Counter| {
            let public = PrivateKey::generate(random).unwrap().public().unwrap();
            map(vec![("role", Tape::text(role)), ("pk", Tape::bytes(&public))])
        };
        let keys = Tape::Array(vec![key("background", &mut random), key("passcode", &mut random)]);
        let platform = handle(&run(&mut state, &mut random, "device.create", vec![("keys", keys)]).1);
        assert_eq!(run(&mut state, &mut random, "dev.info", vec![("handle", platform.clone())]), (Status::Misuse, Tape::text("not a dev device")));
        assert_eq!(run(&mut state, &mut random, "device.info", vec![("handle", device.clone())]), (Status::Misuse, Tape::text("not a platform device")));
        let deposit = vec![("handle", platform.clone()), ("keyreleasePk", Tape::bytes(&[1; 32])), ("intent", Tape::bytes(&[1; 8]))];
        assert_eq!(run(&mut state, &mut random, "dev.deposit", deposit.clone()), (Status::Misuse, Tape::text("not a dev device")));
        assert_eq!(run(&mut state, &mut random, "device.deposit", deposit), (Status::Refused, Tape::text("malformed")));

        let vault_pk = PrivateKey::generate(&mut random).unwrap().public().unwrap();
        let vault =
            member(&run(&mut state, &mut random, "device.seal_vault", vec![("handle", platform.clone()), ("vaultPk", Tape::bytes(&vault_pk))]).1, "vault");
        let request = handle(&run(&mut state, &mut random, "device.vault_request", vec![("vault", vault.clone())]).1);
        let open = |request: &Tape, state: &mut State, random: &mut Counter| {
            run(state, random, "device.open_vault", vec![("request", request.clone()), ("vault", vault.clone()), ("shared", Tape::bytes(&[7; 32]))])
        };
        assert_eq!(open(&platform, &mut state, &mut random), (Status::Misuse, Tape::text("not a vault request")));
        assert_eq!(run(&mut state, &mut random, "device.info", vec![("handle", platform.clone())]).0, Status::Done, "a refused handle stays");
        assert_eq!(open(&request, &mut state, &mut random), (Status::Refused, Tape::text("open_failed")));
        assert_eq!(open(&request, &mut state, &mut random), (Status::Misuse, Tape::text(super::NO_HANDLE)), "a request is used once");
        assert_eq!(drop(&mut state, &mut random, &platform, "dev"), (Status::Misuse, Tape::text("not a dev device")));
        assert_eq!(drop(&mut state, &mut random, &platform, "device"), (Status::Done, map(vec![])));
    }

    #[test]
    fn a_use_key_is_of_a_use_from_1_to_100() {
        let (mut state, mut random, _) = instance("staging", 0);
        let refused = (Status::Misuse, Tape::text("idem is 16 bytes and n from 1 to 100"));
        for n in [0, 101] {
            assert_eq!(run(&mut state, &mut random, "object.use_key", vec![("idem", Tape::bytes(&[1; 16])), ("n", Tape::Int(n))]), refused);
        }
        assert_eq!(run(&mut state, &mut random, "object.use_key", vec![("idem", Tape::bytes(&[1; 16])), ("n", Tape::Int(100))]).0, Status::Done);
    }

    /// An instance with two dev devices and two accounts' chains that list a vault: the first device with the first chain, the second device
    /// and the second chain. Gives the state, the generator and `[device one, chain one, device two, chain two]`.
    fn vault_instance(seed: u64) -> (State, Counter, [Tape; 4]) {
        let (mut state, mut random) = (State::default(), Counter(seed));
        assert_eq!(run(&mut state, &mut random, "instance.init", vec![("environment", Tape::text("staging"))]).0, Status::Done);
        let mut made = Vec::new();
        for _ in 0..2 {
            let device = handle(&run(&mut state, &mut random, "dev.create", vec![]).1);
            let epochs = Tape::Array(
                ["core", "vault"].iter().map(|scope| map(vec![("scope", Tape::text(scope)), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))])).collect(),
            );
            let genesis = run(&mut state, &mut random, "dev.genesis", vec![("handle", device.clone()), ("at", Tape::Int(T0)), ("epochs", epochs)]).1;
            let heads = Tape::Array(vec![member(&genesis, "head")]);
            let (status, opened) = run(&mut state, &mut random, "chain.open", vec![("heads", heads), ("pinned", Tape::Null)]);
            assert_eq!(status, Status::Done, "{opened:?}");
            made.push((device, handle(&opened)));
        }
        let [(one, chain_one), (two, chain_two)] = [made[0].clone(), made[1].clone()];
        (state, random, [one, chain_one, two, chain_two])
    }

    /// A vault's login that holds nothing a record opens to: the core leaves it out as unreadable, so a set of them is a set whose life the
    /// tests watch without a vault's real records.
    fn entry() -> Tape {
        map(vec![
            ("origin", Tape::text("https://a.example.com")),
            ("username", Tape::text("ana")),
            ("hasPassword", Tape::Bool(false)),
            ("id", Tape::text("garbage-id-000000000000")),
            ("version", Tape::Int(1)),
            ("seen", Tape::Null),
            ("envelope", Tape::bytes(&[1, 2, 3])),
        ])
    }

    fn hold_args(device: &Tape, chain: &Tape, now: i64, chosen: Option<&Tape>) -> Vec<(&'static str, Tape)> {
        let mut args = vec![("handle", device.clone()), ("chain", chain.clone()), ("held", Tape::Array(vec![entry()])), ("now", Tape::Int(now))];
        if let Some(chosen) = chosen {
            args.push(("stage", chosen.clone()));
        }
        args
    }

    fn import_args(device: &Tape, chain: &Tape, now: i64, chosen: &Tape) -> Vec<(&'static str, Tape)> {
        let file = Tape::bytes(b"url,username,password\nhttps://b.example.com,bob,fake-pw\n");
        vec![
            ("handle", device.clone()),
            ("chain", chain.clone()),
            ("stage", chosen.clone()),
            ("file", file),
            ("neverFill", Tape::Array(vec![])),
            ("now", Tape::Int(now)),
        ]
    }

    fn staged(state: &mut State, random: &mut Counter, device: &Tape, chain: &Tape) -> Tape {
        member(&run(state, random, "dev.import_hold", hold_args(device, chain, T0, None)).1, "stage")
    }

    fn gone() -> (Status, Tape) {
        (Status::Misuse, Tape::text("not held records: dropped, consumed by the operation that named them, or another instance's"))
    }

    #[test]
    fn held_logins_are_consumed_by_the_import_that_names_them_whatever_comes_of_it() {
        let (mut state, mut random, [device, chain, ..]) = vault_instance(40);
        let hold = |state: &mut State, random: &mut Counter| {
            let held = run(state, random, "dev.import_hold", hold_args(&device, &chain, T0, None));
            assert_eq!(held.0, Status::Done, "{held:?}");
            member(&held.1, "stage")
        };
        // An import that names a set ends it: another naming it is refused, and so is dropping it, as nothing is left.
        let chosen = hold(&mut state, &mut random);
        let imported = run(&mut state, &mut random, "dev.import_logins", import_args(&device, &chain, T0, &chosen));
        assert_eq!(imported.0, Status::Done, "{imported:?}");
        assert_eq!(member(&member(&imported.1, "counts"), "logins"), Tape::Int(1));
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", import_args(&device, &chain, T0, &chosen)), gone());
        assert_eq!(run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0, Some(&chosen))), gone());
        assert_eq!(drop(&mut state, &mut random, &chosen, "held"), (Status::Misuse, Tape::text(super::NO_HANDLE)));
        // One the import refuses is ended just the same: no retry compares with it.
        let chosen = hold(&mut state, &mut random);
        let mut bad = import_args(&device, &chain, T0, &chosen);
        bad.retain(|(name, _)| *name != "file");
        bad.push(("file", Tape::bytes(b"site,user\n")));
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", bad), (Status::Refused, Tape::text("invalid_object")));
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", import_args(&device, &chain, T0, &chosen)), gone());
        // And one whose call has both `held` and `chosen`: refused, and ended.
        let chosen = hold(&mut state, &mut random);
        let mut both = import_args(&device, &chain, T0, &chosen);
        both.push(("held", Tape::Array(vec![])));
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", both).0, Status::Misuse);
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", import_args(&device, &chain, T0, &chosen)), gone());
    }

    #[test]
    fn held_logins_are_the_device_and_the_account_that_held_them_and_any_other_call_that_names_them_ends_them() {
        let (mut state, mut random, [one, chain_one, two, chain_two]) = vault_instance(50);
        // Another device, the same account's chain: `wrong_context`, to add to the set or to import from it.
        let chosen = staged(&mut state, &mut random, &one, &chain_one);
        assert_eq!(
            run(&mut state, &mut random, "dev.import_hold", hold_args(&two, &chain_one, T0, Some(&chosen))),
            (Status::Refused, Tape::text("wrong_context"))
        );
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", import_args(&one, &chain_one, T0, &chosen)), gone(), "the refused call ended it");
        let chosen = staged(&mut state, &mut random, &one, &chain_one);
        assert_eq!(
            run(&mut state, &mut random, "dev.import_logins", import_args(&two, &chain_one, T0, &chosen)),
            (Status::Refused, Tape::text("wrong_context"))
        );
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", import_args(&one, &chain_one, T0, &chosen)), gone());
        // The same device, another account's chain: `wrong_account`.
        let chosen = staged(&mut state, &mut random, &one, &chain_one);
        assert_eq!(
            run(&mut state, &mut random, "dev.import_hold", hold_args(&one, &chain_two, T0, Some(&chosen))),
            (Status::Refused, Tape::text("wrong_account"))
        );
        let chosen = staged(&mut state, &mut random, &one, &chain_one);
        assert_eq!(
            run(&mut state, &mut random, "dev.import_logins", import_args(&one, &chain_two, T0, &chosen)),
            (Status::Refused, Tape::text("wrong_account"))
        );
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", import_args(&one, &chain_one, T0, &chosen)), gone());
        // Another operation's call: a hand-off's check names it and is refused, and the set is gone.
        let chosen = staged(&mut state, &mut random, &one, &chain_one);
        let verify = |chosen: &Tape| {
            let handoff = map(vec![("request", Tape::bytes(&[1; 16])), ("sig", Tape::bytes(&[0; 64]))]);
            vec![
                ("keys", Tape::Array(vec![])),
                ("account", Tape::bytes(&[2; 32])),
                ("pending", Tape::Null),
                ("now", Tape::Int(T0)),
                ("stage", chosen.clone()),
                ("handoff", handoff),
            ]
        };
        assert_eq!(run(&mut state, &mut random, "handoff.verify", verify(&chosen)).0, Status::Misuse);
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", import_args(&one, &chain_one, T0, &chosen)), gone());
        // The right device and chain import from it.
        let chosen = staged(&mut state, &mut random, &one, &chain_one);
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", import_args(&one, &chain_one, T0, &chosen)).0, Status::Done);
    }

    #[test]
    fn held_logins_live_ten_minutes_an_instance_keeps_eight_sets_and_a_new_set_sweeps_the_old() {
        let max = i64::try_from(sylo_crypto_core::held::MAX_AGE_MS).unwrap();
        let (mut state, mut random, [device, chain, ..]) = vault_instance(60);
        let chosen = member(&run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0, None)).1, "stage");
        // At its age it still serves, a millisecond past it is refused `expired` and ended.
        let aged = member(&run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0, Some(&chosen))).1, "stage");
        assert_eq!(aged, chosen);
        let stage_again = member(&run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0, None)).1, "stage");
        assert_eq!(
            run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0 + max + 1, Some(&chosen))),
            (Status::Refused, Tape::text("expired"))
        );
        assert_eq!(
            run(&mut state, &mut random, "dev.import_logins", import_args(&device, &chain, T0 + max + 1, &stage_again)),
            (Status::Refused, Tape::text("expired"))
        );
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", import_args(&device, &chain, T0, &stage_again)), gone());
        let young = member(&run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0, None)).1, "stage");
        assert_eq!(run(&mut state, &mut random, "dev.import_logins", import_args(&device, &chain, T0 + max, &young)).0, Status::Done);
        // A set begun later drops the ones past their age without being named: they are wiped with no call of their own.
        let old = member(&run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0, None)).1, "stage");
        run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0 + max + 1, None));
        assert_eq!(drop(&mut state, &mut random, &old, "held"), (Status::Misuse, Tape::text(super::NO_HANDLE)));
        // Eight at once, and the ninth refused `too_large`, whoever asks; dropping one makes room.
        let (mut state, mut random, [device, chain, ..]) = vault_instance(70);
        let sets: Vec<Tape> =
            (0..8).map(|_| member(&run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0, None)).1, "stage")).collect();
        assert_eq!(run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0, None)), (Status::Refused, Tape::text("too_large")));
        assert_eq!(drop(&mut state, &mut random, &sets[3], "held"), (Status::Done, map(vec![])));
        assert_eq!(run(&mut state, &mut random, "dev.import_hold", hold_args(&device, &chain, T0, None)).0, Status::Done);
        // And the instance's end wipes them all.
        run(&mut state, &mut random, "drop_all", vec![]);
        assert_eq!(drop(&mut state, &mut random, &sets[0], "held"), (Status::Misuse, Tape::text(super::NO_HANDLE)));
    }

    /// A restored hand-off: its records, its blobs, the restore key's signature, the key's public half and the account.
    type Restored = (Vec<Tape>, Vec<Tape>, Vec<u8>, [u8; 32], [u8; 32]);

    /// A restore's records as a hand-off carries them (`count` of several kilobytes), with the restore key's signature over their digests.
    fn restore(count: usize, size: usize) -> Restored {
        use sylo_crypto_core::ed25519::Seed;
        use sylo_crypto_core::restore::{BlobDigest, RecordDigest, handoff_input};
        use sylo_crypto_core::secret::Secret;
        let seed = Seed::from_secret(Secret::copy_from(&[42; 32]).unwrap());
        let (mut records, mut digests) = (Vec::new(), Vec::new());
        for index in 0..count {
            let envelope = vec![u8::try_from(index % 251).unwrap(); size];
            let (scope, id) = (if index % 2 == 0 { "core" } else { "vault" }, format!("id-{index}"));
            records.push(map(vec![
                ("scope", Tape::text(scope)),
                ("kind", Tape::text("login")),
                ("id", Tape::text(&id)),
                ("version", Tape::Int(1)),
                ("envelope", Tape::bytes(&envelope)),
            ]));
            digests.push(RecordDigest { scope: scope.into(), kind: "login".into(), id, version: 1, digest: sha256(&envelope) });
        }
        let blob = BlobDigest { id: "blob-1".into(), scope: "core".into(), digest: [5; 32] };
        let blobs = vec![map(vec![("id", Tape::text("blob-1")), ("scope", Tape::text("core")), ("digest", Tape::bytes(&[5; 32]))])];
        let message = handoff_input("staging", &[2; 32], &[1; 16], &digests, &[blob]).unwrap();
        (records, blobs, seed.sign(&message).unwrap().to_vec(), seed.public().unwrap(), [2; 32])
    }

    #[test]
    fn a_restores_records_held_in_chunks_are_checked_as_in_one_call_and_a_vault_far_over_two_mib_is_checked() {
        // 2,600 records of 1 KiB are 2.6 MiB of envelopes, more than the default call cap of 2 MiB; held 100 at a time.
        let (records, blobs, sig, key, account) = restore(2600, 1024);
        let (mut state, mut random, _) = vault_instance(80);
        let mut chosen: Option<Tape> = None;
        for chunk in records.chunks(100) {
            let mut args =
                vec![("account", Tape::bytes(&account)), ("records", Tape::Array(chunk.to_vec())), ("blobs", Tape::Array(vec![])), ("now", Tape::Int(T0))];
            if let Some(chosen) = &chosen {
                args.push(("stage", chosen.clone()));
            }
            let held = run(&mut state, &mut random, "handoff.hold", args);
            assert_eq!(held.0, Status::Done, "{held:?}");
            chosen = Some(member(&held.1, "stage"));
        }
        let chosen = chosen.unwrap();
        let more = vec![
            ("account", Tape::bytes(&account)),
            ("records", Tape::Array(vec![])),
            ("blobs", Tape::Array(blobs)),
            ("now", Tape::Int(T0)),
            ("stage", chosen.clone()),
        ];
        assert_eq!(member(&run(&mut state, &mut random, "handoff.hold", more).1, "held"), Tape::Int(2601));
        let verify = |chosen: &Tape, account: &[u8; 32], sig: &[u8], pending: Tape| {
            let handoff = map(vec![("request", Tape::bytes(&[1; 16])), ("sig", Tape::bytes(sig))]);
            vec![
                ("keys", Tape::Array(vec![Tape::bytes(&key)])),
                ("account", Tape::bytes(account)),
                ("pending", pending),
                ("now", Tape::Int(T0)),
                ("stage", chosen.clone()),
                ("handoff", handoff),
            ]
        };
        let checked = run(&mut state, &mut random, "handoff.verify", verify(&chosen, &account, &sig, Tape::bytes(&[1; 16])));
        assert_eq!(checked.0, Status::Done, "{:?}", checked.1);
        let Tape::Array(ref items) = member(&checked.1, "records") else { panic!("records") };
        assert_eq!(items.len(), 2600);
        assert_eq!(member(&items[7], "id"), Tape::text("id-7"));
        // The check consumed the set, and a second check of the same is refused as there is none.
        assert_eq!(run(&mut state, &mut random, "handoff.verify", verify(&chosen, &account, &sig, Tape::bytes(&[1; 16]))), gone());
    }

    #[test]
    fn a_held_handoff_with_a_record_missing_a_wrong_account_or_request_or_signature_is_refused_and_ended() {
        let (records, blobs, sig, key, account) = restore(30, 64);
        let (mut state, mut random, _) = vault_instance(90);
        let held = |state: &mut State, random: &mut Counter, records: Vec<Tape>, account: &[u8; 32]| {
            let args =
                vec![("account", Tape::bytes(account)), ("records", Tape::Array(records)), ("blobs", Tape::Array(blobs.clone())), ("now", Tape::Int(T0))];
            member(&run(state, random, "handoff.hold", args).1, "stage")
        };
        let verify = |chosen: &Tape, account: &[u8; 32], sig: &[u8], pending: Tape| {
            vec![
                ("keys", Tape::Array(vec![Tape::bytes(&key)])),
                ("account", Tape::bytes(account)),
                ("pending", pending),
                ("now", Tape::Int(T0)),
                ("stage", chosen.clone()),
                ("handoff", map(vec![("request", Tape::bytes(&[1; 16])), ("sig", Tape::bytes(sig))])),
            ]
        };
        let refused = (Status::Refused, Tape::text("handoff_refused"));
        let good = held(&mut state, &mut random, records.clone(), &account);
        assert_eq!(run(&mut state, &mut random, "handoff.verify", verify(&good, &account, &sig, Tape::bytes(&[1; 16]))).0, Status::Done);
        // A record dropped on the way: its digest is no longer what the key signed.
        let short = held(&mut state, &mut random, records[1..].to_vec(), &account);
        assert_eq!(run(&mut state, &mut random, "handoff.verify", verify(&short, &account, &sig, Tape::bytes(&[1; 16]))), refused);
        // Not the pending request, none pending, a signature of another message.
        for (pending, signature) in [(Tape::bytes(&[9; 16]), sig.clone()), (Tape::Null, sig.clone()), (Tape::bytes(&[1; 16]), vec![0; 64])] {
            let chosen = held(&mut state, &mut random, records.clone(), &account);
            assert_eq!(run(&mut state, &mut random, "handoff.verify", verify(&chosen, &account, &signature, pending)), refused);
            assert_eq!(run(&mut state, &mut random, "handoff.verify", verify(&chosen, &account, &sig, Tape::bytes(&[1; 16]))), gone(), "ended by the refusal");
        }
        // Another account names it: `wrong_account`, and ended; and a set past its age is `expired`.
        let chosen = held(&mut state, &mut random, records.clone(), &account);
        assert_eq!(
            run(&mut state, &mut random, "handoff.verify", verify(&chosen, &[3; 32], &sig, Tape::bytes(&[1; 16]))),
            (Status::Refused, Tape::text("wrong_account"))
        );
        assert_eq!(run(&mut state, &mut random, "handoff.verify", verify(&chosen, &account, &sig, Tape::bytes(&[1; 16]))), gone());
        let chosen = held(&mut state, &mut random, records.clone(), &account);
        let mut late = verify(&chosen, &account, &sig, Tape::bytes(&[1; 16]));
        late.retain(|(name, _)| *name != "now");
        late.push(("now", Tape::Int(T0 + i64::try_from(sylo_crypto_core::held::MAX_AGE_MS).unwrap() + 1)));
        assert_eq!(run(&mut state, &mut random, "handoff.verify", late), (Status::Refused, Tape::text("expired")));
        // Records and a chosen together in one call are refused, whichever the order.
        let chosen = held(&mut state, &mut random, records.clone(), &account);
        let mut both = verify(&chosen, &account, &sig, Tape::bytes(&[1; 16]));
        both.retain(|(name, _)| *name != "handoff");
        both.push((
            "handoff",
            map(vec![("request", Tape::bytes(&[1; 16])), ("sig", Tape::bytes(&sig)), ("records", Tape::Array(vec![])), ("blobs", Tape::Array(vec![]))]),
        ));
        assert_eq!(run(&mut state, &mut random, "handoff.verify", both).0, Status::Misuse);
        // The refused call ended the set it named, as every call that names a set does.
        assert_eq!(run(&mut state, &mut random, "handoff.verify", verify(&chosen, &account, &sig, Tape::bytes(&[1; 16]))), gone());
    }

    #[test]
    fn all_the_sets_of_an_instance_weigh_at_most_what_one_of_the_largest_does_and_the_call_that_takes_them_past_it_ends_its_set() {
        let (mut state, mut random, _) = vault_instance(95);
        let account = Tape::bytes(&[4; 32]);
        let record = |id: &str| {
            map(vec![("scope", Tape::text("s")), ("kind", Tape::text("k")), ("id", Tape::text(id)), ("version", Tape::Int(1)), ("envelope", Tape::bytes(&[0]))])
        };
        let hold = |state: &mut State, random: &mut Counter, id: &str, chosen: Option<&Tape>| {
            let mut args =
                vec![("account", account.clone()), ("records", Tape::Array(vec![record(id)])), ("blobs", Tape::Array(vec![])), ("now", Tape::Int(T0))];
            if let Some(chosen) = chosen {
                args.push(("stage", chosen.clone()));
            }
            run(state, random, "handoff.hold", args)
        };
        // One record whose address weighs a little over half the most, so two sets of them are past it.
        let half = "x".repeat(sylo_crypto_core::held::MAX_TOTAL_WEIGHT / 2 + 1024);
        let first = member(&hold(&mut state, &mut random, &half, None).1, "stage");
        let small = member(&hold(&mut state, &mut random, "a", None).1, "stage");
        // The second large one takes the instance's sets past the most: refused, and the set it was for is gone.
        assert_eq!(hold(&mut state, &mut random, &half, Some(&small)), (Status::Refused, Tape::text("too_large")));
        assert_eq!(hold(&mut state, &mut random, "a", Some(&small)), gone());
        // A new set the same, and the first still serves.
        assert_eq!(hold(&mut state, &mut random, &half, None), (Status::Refused, Tape::text("too_large")));
        assert_eq!(hold(&mut state, &mut random, "a", Some(&first)).0, Status::Done);
    }

    #[test]
    fn an_invites_calls_give_its_lookup_key_and_lookup_never_its_mac_key_and_check_a_proof_in_the_core() {
        let (mut state, mut random) = (State::default(), Counter(0));
        run(&mut state, &mut random, "instance.init", vec![("environment", Tape::text("staging"))]);
        let link = |inviter: [u8; 32]| vec![("secret", Tape::bytes(&[0x5e; 32])), ("inviter", Tape::bytes(&inviter)), ("invite", Tape::bytes(&[0x1d; 16]))];
        let (status, keys) = run(&mut state, &mut random, "invite.keys", link([0x1a; 32]));
        assert_eq!(status, Status::Done, "{keys:?}");
        let Tape::Map(members) = &keys else { panic!("not a map: {keys:?}") };
        assert_eq!(members.keys().map(String::as_str).collect::<Vec<_>>(), ["lookup", "lookupKey"]);
        let core = sylo_crypto_core::invite::keys(&[0x5e; 32], &[0x1a; 32], &[0x1d; 16]).unwrap();
        assert_eq!(member(&keys, "lookupKey"), Tape::bytes(core.lookup_key()));
        assert_eq!(member(&keys, "lookup"), Tape::bytes(core.lookup()));
        // The map holds exactly the lookup key and the lookup, so the MAC key, which differs from both (the core's own tests), is not in it;
        // outside the vector build the core has no way to hand the MAC key out at all.

        let with = |mut args: Vec<(&'static str, Tape)>, more: Vec<(&'static str, Tape)>| {
            args.extend(more);
            args
        };
        let redeemer = ("redeemer", Tape::bytes(&[0x2b; 32]));
        let (status, made) = run(&mut state, &mut random, "invite.join_proof", with(link([0x1a; 32]), vec![redeemer.clone()]));
        assert_eq!(status, Status::Done, "{made:?}");
        let proof = member(&made, "proof");
        let checked = run(&mut state, &mut random, "invite.check_join_proof", with(link([0x1a; 32]), vec![redeemer.clone(), ("proof", proof)]));
        assert_eq!(checked, (Status::Done, map(vec![("valid", Tape::Bool(true))])));

        // A proof made from a link whose inviter was edited is refused at the real inviter.
        let edited = member(&run(&mut state, &mut random, "invite.join_proof", with(link([0x1b; 32]), vec![redeemer.clone()])).1, "proof");
        let refused = run(&mut state, &mut random, "invite.check_join_proof", with(link([0x1a; 32]), vec![redeemer, ("proof", edited)]));
        assert_eq!(refused, (Status::Refused, Tape::text("bad_join_proof")));
        let short = vec![("secret", Tape::bytes(&[0x5e; 31])), ("inviter", Tape::bytes(&[0x1a; 32])), ("invite", Tape::bytes(&[0x1d; 16]))];
        assert_eq!(run(&mut state, &mut random, "invite.keys", short), (Status::Refused, Tape::text("malformed_invite")));
        assert_eq!(run(&mut state, &mut random, "invite.mac_key", link([0x1a; 32])).0, Status::Misuse);
    }

    /// A real encoder's picture of 8 by 8 grey pixels, with a JFIF segment.
    const GREY: &str = concat!(
        "ffd8ffe000104a46494600010100000100010000ffdb004300140e0f120f0d14121012171514181e32211e1c1c1e3d2c2e243249404c4b4740464550",
        "5a736250556d5645466488656d777b8182814e608d978c7d96737e817cffc0000b080008000801011100ffc400140001000000000000000000000000",
        "00000003ffc4001810000203000000000000000000000000000004052231ffda0008010100003f0014e2b2a7ffd9",
    );

    #[test]
    fn a_link_gives_its_contact_key_and_a_1_6_proof_and_cards_seal_with_an_n_the_core_draws() {
        let (mut state, mut random) = (State::default(), Counter(0));
        run(&mut state, &mut random, "instance.init", vec![("environment", Tape::text("staging"))]);
        let link = vec![("secret", Tape::bytes(&[0x5e; 32])), ("inviter", Tape::bytes(&[0x1a; 32])), ("invite", Tape::bytes(&[0x1d; 16]))];
        let (status, key) = run(&mut state, &mut random, "invite.contact_key", link.clone());
        assert_eq!(status, Status::Done, "{key:?}");
        let core = sylo_crypto_core::invite::contact_key(&[0x5e; 32], &[0x1a; 32], &[0x1d; 16]).unwrap();
        assert_eq!(member(&key, "key"), Tape::bytes(core.expose()));

        // The proof of 1.6 binds the redeemer's first id: another first id fails at the inviter.
        let accept = |first: u8| [link.clone(), vec![("redeemer", Tape::bytes(&[0x2b; 32])), ("first", Tape::bytes(&[first; 32]))]].concat();
        let proof = member(&run(&mut state, &mut random, "invite.accept_proof", accept(0x3c)).1, "proof");
        let check = |first: u8, proof: Tape| [accept(first), vec![("proof", proof)]].concat();
        let checked = run(&mut state, &mut random, "invite.check_accept_proof", check(0x3c, proof.clone()));
        assert_eq!(checked, (Status::Done, map(vec![("valid", Tape::Bool(true))])));
        let refused = run(&mut state, &mut random, "invite.check_accept_proof", check(0x3d, proof));
        assert_eq!(refused, (Status::Refused, Tape::text("bad_join_proof")));

        // A card is sealed with an n drawn here, never the caller's, so two seals of one card differ, and each opens for its reader alone.
        let card = map(vec![
            ("from", Tape::bytes(&[0x2b; 32])),
            ("to", Tape::bytes(&[0x1a; 32])),
            ("rev", Tape::Int(1)),
            ("name", Tape::text("Sam")),
            ("creature", Tape::text("fox")),
            ("birthday", Tape::Null),
            ("at", Tape::Int(1_800_000_000_000)),
        ]);
        let seal = vec![("key", member(&key, "key")), ("invite", Tape::bytes(&[0x1d; 16])), ("card", card.clone()), ("n", Tape::bytes(&[0; 32]))];
        let first = member(&run(&mut state, &mut random, "contact_card.seal", seal.clone()).1, "box");
        let second = member(&run(&mut state, &mut random, "contact_card.seal", seal).1, "box");
        assert_ne!(first, second);
        let opening = |sealed: Tape, to: u8| {
            vec![
                ("key", member(&key, "key")),
                ("box", sealed),
                ("from", Tape::bytes(&[0x2b; 32])),
                ("to", Tape::bytes(&[to; 32])),
                ("invite", Tape::bytes(&[0x1d; 16])),
                ("rev", Tape::Int(1)),
            ]
        };
        for sealed in [first.clone(), second] {
            assert_eq!(run(&mut state, &mut random, "contact_card.open", opening(sealed, 0x1a)), (Status::Done, map(vec![("card", card.clone())])));
        }
        assert_eq!(run(&mut state, &mut random, "contact_card.open", opening(first, 0x1b)), (Status::Refused, Tape::text("bad_contact_card")));
        let named = map(vec![("from", Tape::bytes(&[0x2b; 32])), ("to", Tape::bytes(&[0x1a; 32])), ("rev", Tape::Int(1)), ("name", Tape::text(" Sam"))]);
        let unnamed = vec![("key", member(&key, "key")), ("invite", Tape::bytes(&[0x1d; 16])), ("card", named)];
        assert_eq!(run(&mut state, &mut random, "contact_card.seal", unnamed).0, Status::Misuse, "a card without its creature is the caller's mistake");

        // Its photo likewise: made clean first, sealed with an n of its own, and never opened as a card.
        let picture: Vec<u8> = GREY.as_bytes().chunks(2).map(|pair| u8::from_str_radix(core::str::from_utf8(pair).unwrap(), 16).unwrap()).collect();
        let cleaned = run(&mut state, &mut random, "contact_photo.clean", vec![("picture", Tape::bytes(&picture))]);
        assert_eq!(cleaned.0, Status::Done);
        let photo = |jpeg: Tape| {
            map(vec![
                ("from", Tape::bytes(&[0x2b; 32])),
                ("to", Tape::bytes(&[0x1a; 32])),
                ("rev", Tape::Int(1)),
                ("jpeg", jpeg),
                ("at", Tape::Int(1_800_000_000_000)),
            ])
        };
        let sealing = |jpeg: Tape| vec![("key", member(&key, "key")), ("invite", Tape::bytes(&[0x1d; 16])), ("photo", photo(jpeg))];
        for jpeg in [member(&cleaned.1, "jpeg"), Tape::Null] {
            let sealed = member(&run(&mut state, &mut random, "contact_photo.seal", sealing(jpeg.clone())).1, "box");
            let again = member(&run(&mut state, &mut random, "contact_photo.seal", sealing(jpeg.clone())).1, "box");
            assert_ne!(sealed, again);
            assert_eq!(run(&mut state, &mut random, "contact_photo.open", opening(sealed.clone(), 0x1a)), (Status::Done, map(vec![("photo", photo(jpeg))])));
            assert_eq!(run(&mut state, &mut random, "contact_photo.open", opening(sealed.clone(), 0x1b)), (Status::Refused, Tape::text("bad_contact_photo")));
            assert_eq!(run(&mut state, &mut random, "contact_card.open", opening(sealed, 0x1a)), (Status::Refused, Tape::text("bad_contact_card")));
        }
        let unclean = run(&mut state, &mut random, "contact_photo.seal", sealing(Tape::bytes(&picture)));
        assert_eq!(unclean, (Status::Refused, Tape::text("malformed_photo")), "a picture with its application segment still in it");

        let safety = run(&mut state, &mut random, "person.safety_code", vec![("account", Tape::bytes(&[1; 32])), ("identity", Tape::bytes(&[2; 32]))]);
        let (want, text) = sylo_crypto_core::contact::safety_code(&[1; 32], &[2; 32]).unwrap();
        assert_eq!(safety, (Status::Done, map(vec![("code", Tape::bytes(&want)), ("text", Tape::text(&text))])));
        let short = run(&mut state, &mut random, "person.safety_code", vec![("account", Tape::bytes(&[1; 31])), ("identity", Tape::bytes(&[2; 32]))]);
        assert_eq!(short, (Status::Refused, Tape::text("malformed_input")));
    }

    /// An instance in `environment` with `server` (crypto objects rule 367), a dev device it keeps and that device's genesis.
    fn served(environment: &str, server: Option<[u8; 32]>, seed: u64) -> (State, Counter, Tape, Tape) {
        let (mut state, mut random) = (State::default(), Counter(seed));
        let mut init = vec![("environment", Tape::text(environment))];
        if let Some(server) = server {
            init.push(("server", Tape::bytes(&server)));
        }
        assert_eq!(run(&mut state, &mut random, "instance.init", init).0, Status::Done);
        let device = handle(&run(&mut state, &mut random, "dev.create", vec![]).1);
        let epochs = Tape::Array(vec![map(vec![("scope", Tape::text("core")), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))])]);
        let genesis =
            member(&run(&mut state, &mut random, "dev.genesis", vec![("handle", device.clone()), ("at", Tape::Int(T0)), ("epochs", epochs)]).1, "head");
        (state, random, device, genesis)
    }

    fn open(state: &mut State, random: &mut Counter, genesis: &Tape) -> (Status, Tape) {
        run(state, random, "chain.open", vec![("heads", Tape::Array(vec![genesis.clone()])), ("pinned", Tape::Null)])
    }

    #[test]
    fn an_instance_with_a_server_writes_it_into_its_heads_and_opens_only_chains_of_it() {
        let server = [0x5e; 32];
        let (mut state, mut random, _, genesis) = served("staging", Some(server), 70);
        assert_eq!(open(&mut state, &mut random, &genesis).0, Status::Done, "its own account's chain");
        let (mut cloud, mut cloud_random, _, cloud_genesis) = served("staging", None, 71);
        assert_eq!(open(&mut cloud, &mut cloud_random, &genesis), (Status::Refused, Tape::text("wrong_server")), "an instance with none refuses it");
        assert_eq!(open(&mut cloud, &mut cloud_random, &cloud_genesis).0, Status::Done, "and opens its own as before");
        assert_eq!(open(&mut state, &mut random, &cloud_genesis), (Status::Refused, Tape::text("wrong_server")), "a chain with none, on a pinned instance");
        let (mut other, mut other_random, _, _) = served("staging", Some([0x0e; 32]), 72);
        assert_eq!(open(&mut other, &mut other_random, &genesis), (Status::Refused, Tape::text("wrong_server")), "another server");
        let bundle = run(&mut cloud, &mut cloud_random, "bundle.verify", vec![("heads", Tape::Array(vec![genesis])), ("pinned", Tape::Null)]);
        assert_eq!(bundle, (Status::Refused, Tape::text("wrong_server")));
    }

    #[test]
    fn an_instances_server_is_a_key_id_or_none_and_a_pinned_instance_makes_no_home_operation() {
        let (mut state, mut random) = (State::default(), Counter(73));
        let short = vec![("environment", Tape::text("staging")), ("server", Tape::bytes(&[1; 31]))];
        assert_eq!(run(&mut state, &mut random, "instance.init", short).0, Status::Misuse);
        let none = vec![("environment", Tape::text("staging")), ("server", Tape::Null)];
        assert_eq!(run(&mut state, &mut random, "instance.init", none).0, Status::Done, "null is none");
        let (mut pinned, mut pinned_random, device, _) = served("staging", Some([0x5e; 32]), 74);
        for (operation, args) in [
            ("home_channel.initiate", vec![]),
            ("package.check_file", vec![]),
            ("tunnel_proof.verify", vec![]),
            ("mailbox_item.binding", vec![]),
            ("channel_proof.prepare", vec![]),
            ("activation.open_home_release", vec![]),
            ("dev.sign_home_head", vec![("handle", device.clone())]),
            ("dev.seal_home_release", vec![("handle", device.clone())]),
        ] {
            let (status, message) = run(&mut pinned, &mut pinned_random, operation, args);
            assert_eq!(status, Status::Misuse, "{operation}");
            assert!(matches!(&message, Tape::Text(text) if text.contains("no home")), "{operation}: {message:?}");
        }
        // The same calls on an instance with none reach their own checks, as before.
        let (mut cloud, mut cloud_random, cloud_device, _) = served("staging", None, 75);
        let (_, message) = run(&mut cloud, &mut cloud_random, "dev.sign_home_head", vec![("handle", cloud_device)]);
        assert!(!matches!(&message, Tape::Text(text) if text.contains("no home")), "{message:?}");
    }
    /// The dispatcher's sources, read as text: `ops.rs` and each module it declares, by name.
    const SOURCES: [(&str, &str); 30] = [
        ("activation", include_str!("ops/activation.rs")),
        ("app_seal", include_str!("ops/app_seal.rs")),
        ("backup", include_str!("ops/backup.rs")),
        ("calls", include_str!("ops/calls.rs")),
        ("card", include_str!("ops/card.rs")),
        ("chain", include_str!("ops/chain.rs")),
        ("chat", include_str!("ops/chat.rs")),
        ("device", include_str!("ops/device.rs")),
        ("fill", include_str!("ops/fill.rs")),
        ("home", include_str!("ops/home.rs")),
        ("hub", include_str!("ops/hub.rs")),
        ("invite", include_str!("ops/invite.rs")),
        ("keyrelease", include_str!("ops/keyrelease.rs")),
        ("lock", include_str!("ops/lock.rs")),
        ("log", include_str!("ops/log.rs")),
        ("objects", include_str!("ops/objects.rs")),
        ("pairing", include_str!("ops/pairing.rs")),
        ("peers", include_str!("ops/peers.rs")),
        ("platform", include_str!("ops/platform.rs")),
        ("remote", include_str!("ops/remote.rs")),
        ("root", include_str!("ops/root.rs")),
        ("server", include_str!("ops/server.rs")),
        ("service", include_str!("ops/service.rs")),
        ("site", include_str!("ops/site.rs")),
        ("sso", include_str!("ops/sso.rs")),
        ("talk", include_str!("ops/talk.rs")),
        ("trace", include_str!("ops/trace.rs")),
        ("view", include_str!("ops/view.rs")),
        ("web", include_str!("ops/web.rs")),
        ("web_device", include_str!("ops/web_device.rs")),
    ];

    /// Every operation name a source writes as a literal (`family.action`), as the match arms that serve them do.
    fn operation_names(source: &str) -> BTreeSet<&str> {
        let name = |text: &str| {
            text.split_once('.').is_some_and(|(family, action)| {
                [family, action].iter().all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_lowercase() || byte == b'_'))
            })
        };
        source.split('"').skip(1).step_by(2).filter(|text| name(text)).collect()
    }

    #[test]
    fn a_pinned_instance_refuses_exactly_the_operations_of_a_home() {
        let declared: Vec<&str> = include_str!("ops.rs").lines().filter_map(|line| line.strip_prefix("mod ")?.strip_suffix(';')).collect();
        assert_eq!(declared, SOURCES.map(|(module, _)| module), "every module the dispatcher declares is read here");
        let all: BTreeSet<&str> = SOURCES.iter().flat_map(|(_, source)| operation_names(source)).chain(operation_names(include_str!("ops.rs"))).collect();
        // A home's operations are the home module's and any that name a home (crypto objects rules 265 to 289). `chain.home` only reads where the
        // account lives (rule 267), which for a server's account is always nowhere, as `!server` never stands beside `!home`: it stays open.
        let module = operation_names(include_str!("ops/home.rs"));
        let of_a_home = |name: &str| name != "chain.home" && (module.contains(name) || name.contains("home"));
        assert!(all.len() > 250 && all.iter().filter(|name| of_a_home(name)).count() > 30, "the sources were read");
        for name in &all {
            assert_eq!(is_home_operation(name), of_a_home(name), "{name}");
            if let Some(action) = name.strip_prefix("dev.") {
                assert_eq!(is_home_operation(&format!("device.{action}")), of_a_home(name), "device.{action}");
            }
        }
    }
}
