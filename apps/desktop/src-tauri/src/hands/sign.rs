//! What this Mac's device signs for its host (the client protocol, rules 972 to 977; the device-host spec, rules 93 to 96): a host proof for
//! each connection, made with the device's background key and no prompt, and an approval of each send or delete a prepare carries, made with
//! the device's background key, signed right after the person's yes in the host's own Ask, with no fingerprint or password (the yes is the Ask,
//! which only a click on the host's own panel gives; rule 96). Payments and the Vault keep their presence keys; nothing here signs those.
//!
//! The device is the window's own platform device, whose keys are the system's (the Secure Enclave on a Mac with its profile, the TPM through
//! CNG on a PC) and whose vault
//! the system keeps under the tag its keys were made with. The page names that tag and the newest head it verified (`hands_token`'s `device`),
//! and nothing it names is taken on its word: the vault is opened here, in a crypto core instance of this host's own made for that one use and
//! ended right after, and the head must be the linked account's, list that device, and be no older than the last one named. So a page can make
//! this host sign as no device but the one the link's account lists here, and never sign anything the host didn't build.
//!
//! Nothing here logs a proof, an action, an approval, a tag or a key.

use serde_json::{Map, Value};

use super::ops::{self, Code};
use super::policy;
use super::wire::HostCall;

/// How long an approval this host signs is good for (rule 96).
pub const APPROVAL_LIFETIME_MS: u64 = 300_000;

/// Where the person's Sylo lives by the newest head the window named (the crypto objects spec's home fact, rule 265).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Home {
    /// The head names no home: the Sylo lives in the cloud.
    None,
    /// The head names this Mac's own device as the home.
    This,
    /// The head names another device as the home: its id.
    Other([u8; 16]),
}

/// Where the Sylo lives as the named head says, and the version of what was named: a number that grows each time the device or the head
/// the window names changes, so a host held back knows when to try again (the device-host spec, rules 89 and 92).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Placed {
    pub home: Home,
    pub version: u64,
}

/// What a device signs for its host, as the connection and the single entry reach it.
pub trait Sign: Send + Sync {
    /// A host proof (crypto objects spec, rule 238) for `host_id` and the activation key object `activation_key`, made at `now` with the
    /// background key: `None` when no device to sign as is named, or its keys don't open now.
    fn proof(&self, host_id: &str, activation_key: &[u8], now: u64) -> Option<Vec<u8>>;
    /// Whether a device to sign as is named now: a prepare is refused with `cannot_sign` before anyone is asked when none is.
    fn can_sign(&self) -> bool;
    /// The id of the action object `action` when it is exactly `call`'s (rule 93): the linked account, this host's id, the op as `!host-op`,
    /// and the call's summary as its kind and members. `invalid_args` when it isn't; `cannot_sign` with no device named.
    ///
    /// # Errors
    /// The device-host code a prepare is refused with.
    fn check(&self, action: &[u8], call: &HostCall, host_id: &str) -> Result<[u8; 32], Code>;
    /// An approval of the action object whose id is `action`, one use, `!acting` this host, signed with the device's background key right
    /// after the person's yes in the Ask (rule 96): the approval and its id, both in base64url. It shows the person nothing.
    ///
    /// # Errors
    /// `declined` for a key that refused or failed to sign; `cannot_sign` with no device to sign as.
    fn approve(&self, action: &[u8; 32], host_id: &str, now: u64) -> Result<(String, String), Code>;
    /// The account this Mac's own device belongs to, read from the system and not from the page: the device kept under `tag`, opened from
    /// its vault, holds the account's root key, and `heads` (the account's chain of bundle heads from its genesis, as the device kept
    /// them) must be a chain signed by the identity key that root key makes and list that device. `None` for anything else, and for a host
    /// that signs nothing: it links to nothing. A first link is taken only for this account, with no question to the person.
    fn anchor(&self, _tag: &str, _heads: &[Vec<u8>]) -> Option<[u8; 32]> {
        None
    }
    /// As [`Self::anchor`], with the id of the device that was opened under `tag` when the signer knows it: a link records the device it
    /// was made under (`link::Identity::device`). A signer that knows no device ids names none.
    fn anchored(&self, tag: &str, heads: &[Vec<u8>]) -> Option<([u8; 32], Option<[u8; 16]>)> {
        self.anchor(tag, heads).map(|account| (account, None))
    }
    /// The id of the device the page named and this signer checked, whose background key makes the proofs: none until one is named, and
    /// none again when the account the host is linked to changes. A link made under another device than this one never says `host_hello`
    /// (`connection::Phase::Moved`).
    fn device(&self) -> Option<[u8; 16]> {
        None
    }
    /// The account the host is linked to now, or none: a device named for another is let go.
    fn pin(&self, _account: Option<[u8; 32]>) {}
    /// Takes the device the page named: the tag its keys were made under and the newest head it verified (a bundle head's bytes).
    ///
    /// # Errors
    /// Why it isn't taken, as a content-free word; what was named before stays.
    fn name(&self, _tag: &str, _head: &[u8]) -> Result<(), &'static str> {
        Err("unsupported")
    }
    /// Where the Sylo lives by the head named, once a device is named; none before.
    fn placed(&self) -> Option<Placed> {
        None
    }
    /// Checks a Remote grant in the crypto core (device-host rule 122): a signer's device key in the account's verified chain, the account the
    /// host is linked to, a `seq` above `last_seq`, and `nbf` not after `now` (ms). What it says if it checks, or the core's code (`no_chain`
    /// when the chain isn't known yet, `unsupported` for a host that signs nothing).
    ///
    /// # Errors
    /// The code the grant is refused with.
    fn remote_grant(&self, _grant: &[u8], _last_seq: u64, _now: u64) -> Result<policy::RemoteGrant, String> {
        Err(String::from("unsupported"))
    }
}

/// A host that signs nothing: every prepare is `cannot_sign`, and its `host_hello` carries no proof.
pub struct Unsigned;

impl Sign for Unsigned {
    fn proof(&self, _host_id: &str, _activation_key: &[u8], _now: u64) -> Option<Vec<u8>> {
        None
    }

    fn can_sign(&self) -> bool {
        false
    }

    fn check(&self, _action: &[u8], _call: &HostCall, _host_id: &str) -> Result<[u8; 32], Code> {
        Err(Code::CannotSign)
    }

    fn approve(&self, _action: &[u8; 32], _host_id: &str, _now: u64) -> Result<(String, String), Code> {
        Err(Code::CannotSign)
    }
}

/// The ops a device signs in two steps (rule 93; crypto objects rule 242).
pub const SIGNED_OPS: [&str; 6] = ["mail_send", "messages_send", "whatsapp_send", "notes_delete", "calendar_delete", "files_trash"];

/// Whether `op` is a send or a delete that a device signs.
pub fn is_signed_op(op: &str) -> bool {
    SIGNED_OPS.contains(&op)
}

/// The members of the action object a call of a signed op is (rule 93): its summary's fields under their names, with its kind's name. `None`
/// for another op or arguments that don't check.
pub fn action_members(call: &HostCall) -> Option<(&'static str, Vec<(&'static str, Value)>)> {
    if !is_signed_op(&call.op) {
        return None;
    }
    let summary = ops::summarize(&call.op, &Value::Object(call.args.clone())).ok()?;
    Some((summary.kind?.name(), summary.fields))
}

/// Whether a prepare's arguments and its commit's are exactly the same: every member and value, an array's items in their order (rule 95).
pub fn same_arguments(prepared: &Map<String, Value>, committed: &Map<String, Value>) -> bool {
    prepared == committed
}

// A PC's device signs through the CNG store as a Mac's does through the Secure Enclave: the same objects, background key, no prompt.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub use device::{DeviceSigner, Unnamed};

#[cfg(any(target_os = "macos", target_os = "windows"))]
mod device {
    use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

    use serde_json::Value;
    use sylo_crypto_wasm::tape::Tape;

    use super::super::b64u;
    use super::super::ops::Code;
    use super::super::wire::HostCall;
    use super::super::{policy, remote_grant};
    use super::{APPROVAL_LIFETIME_MS, Home, Placed, Sign, action_members};
    use crate::home::keeper::core::{self, Core, Fault, int, map};
    use crate::keys::{Refusal, Store};

    /// The members every action object has (crypto objects spec, rule 75), besides its kind's own.
    const ACTION_MEMBERS: [&str; 8] = ["v", "type", "kind", "account", "run", "idem", "connection", "ext"];
    /// The longest tag the app makes keys under: base64url of a few random bytes.
    const MAX_TAG: usize = 32;

    /// Why the device a page named isn't taken.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Unnamed {
        /// No account is linked to compare it with.
        NotLinked,
        /// A tag or a head that doesn't read as one.
        Malformed,
        /// No device's vault under that tag, or keys that aren't its.
        NoDevice,
        /// A head of another account than the link's, or one that doesn't list the device.
        OtherAccount,
        /// A head older than the one named before.
        Stale,
    }

    impl Unnamed {
        pub const fn name(self) -> &'static str {
            match self {
                Self::NotLinked => "not_linked",
                Self::Malformed => "malformed",
                Self::NoDevice => "no_device",
                Self::OtherAccount => "other_account",
                Self::Stale => "stale",
            }
        }
    }

    /// The device the page named, as it was checked here.
    #[derive(Clone, PartialEq, Eq)]
    struct Named {
        tag: String,
        device: [u8; 16],
        head: [u8; 32],
        seq: u64,
        home: Home,
    }

    #[derive(Default)]
    struct State {
        account: Option<[u8; 32]>,
        named: Option<Named>,
        /// The account's chain of bundle heads from its genesis, as the core verified it when the page last gave it: the account it is the
        /// chain of, and its heads. What a Remote grant is checked against; kept in memory only, given again by the window at each start.
        chain: Option<([u8; 32], Vec<Vec<u8>>)>,
        /// Grows each time the device or the head named changes.
        version: u64,
    }

    /// The window's platform device, signing for this Mac's host through the system's keys.
    pub struct DeviceSigner {
        store: Arc<dyn Store>,
        environment: &'static str,
        state: Mutex<State>,
    }

    impl DeviceSigner {
        /// Signs with the keys `store` keeps, in the crypto environment of this build's edge.
        pub fn new(store: Arc<dyn Store>, environment: &'static str) -> Self {
            Self { store, environment, state: Mutex::new(State::default()) }
        }

        fn state(&self) -> MutexGuard<'_, State> {
            self.state.lock().unwrap_or_else(PoisonError::into_inner)
        }

        /// The account the host is linked to now, or none: a device named for another is let go.
        pub fn pin_account(&self, account: Option<[u8; 32]>) {
            let mut state = self.state();
            if state.account != account {
                state.named = None;
            }
            // A chain of another account than the link's is let go; one made for the first link, before the pin, stays for it.
            if state.chain.as_ref().is_some_and(|(chain_of, _)| Some(*chain_of) != account) {
                state.chain = None;
            }
            state.account = account;
        }

        /// Takes the device the page named: the tag its keys were made under and the newest head it verified, a bundle head's bytes. The
        /// vault under the tag must open to a device the head lists, and the head must be the linked account's and no older than the last.
        ///
        /// # Errors
        /// [`Unnamed`], and then whatever was named before stays.
        pub fn name_device(&self, tag: &str, head: &[u8]) -> Result<(), Unnamed> {
            let account = self.state().account.ok_or(Unnamed::NotLinked)?;
            if tag.is_empty() || tag.len() > MAX_TAG || !tag.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_') {
                return Err(Unnamed::Malformed);
            }
            let core = Core::open(self.environment).map_err(|_| Unnamed::NoDevice)?;
            let decoded = core.call("object.decode", vec![("type", Tape::text("bundle")), ("bytes", Tape::bytes(head))]).map_err(|_| Unnamed::Malformed)?;
            let id: [u8; 32] = core::array(&decoded, "id").map_err(|_| Unnamed::Malformed)?;
            let object = core::member(&decoded, "object").ok_or(Unnamed::Malformed)?;
            let seq = core::uint(object, "seq").map_err(|_| Unnamed::Malformed)?;
            // The account id is the genesis head's own id; every later head names it (crypto objects spec, rules 55 and 56).
            let of_account = if seq == 0 { id } else { core::array::<32>(object, "account").map_err(|_| Unnamed::Malformed)? };
            if of_account != account {
                return Err(Unnamed::OtherAccount);
            }
            let (_, device) = open(&core, &*self.store, tag).map_err(|_| Unnamed::NoDevice)?;
            let listed = match core::member(object, "devices") {
                Some(Tape::Array(entries)) => entries.iter().any(|entry| core::array::<16>(entry, "id").ok() == Some(device)),
                _ => false,
            };
            if !listed {
                return Err(Unnamed::OtherAccount);
            }
            // The home fact names a device this head lists (crypto objects spec, rule 265), checked by the core as it decoded the head.
            let home = match core::member(object, "ext").and_then(|ext| core::member(ext, "!home")) {
                None => Home::None,
                Some(fact) => match core::array::<16>(fact, "device") {
                    Ok(named) if named == device => Home::This,
                    Ok(other) => Home::Other(other),
                    Err(_) => return Err(Unnamed::Malformed),
                },
            };
            let mut state = self.state();
            if state.account != Some(account) {
                return Err(Unnamed::NotLinked);
            }
            // The newest head joins the chain the core verified, when it is the next one in it: the core checks it, so a head that isn't leaves
            // the chain as it was and a grant signed at a later head waits until the window gives the chain whole.
            if let Some((chain_of, heads)) = state.chain.as_mut()
                && *chain_of == account
                && heads.last().is_some_and(|last| last.as_slice() != head)
                && let Ok(next) = remote_grant::extended(self.environment, heads, head)
            {
                *heads = next;
            }
            if state.named.as_ref().is_some_and(|named| named.device == device && named.seq > seq) {
                return Err(Unnamed::Stale);
            }
            if state.named.as_ref().is_none_or(|named| named.device != device || named.head != id) {
                state.version = state.version.saturating_add(1);
            }
            state.named = Some(Named { tag: String::from(tag), device, head: id, seq, home });
            Ok(())
        }

        /// The account this Mac's own device belongs to, read from the system and not from the page. The device under `tag` is opened from
        /// its vault, which holds the account's root key; `heads`, the account's chain from its genesis, is checked head by head by the
        /// crypto core, and must carry the identity key that root key makes and list this device. A page can name the tag and the heads, but
        /// it can't make a chain signed by another account's identity key that this device's root key matches.
        ///
        /// # Errors
        /// [`Unnamed`]: `NoDevice` when the vault doesn't open to a device, `Malformed` for a tag or chain that doesn't read, `OtherAccount`
        /// for a chain of another identity, or one that doesn't list the device.
        pub fn anchor_account(&self, tag: &str, heads: &[Vec<u8>]) -> Result<[u8; 32], Unnamed> {
            self.anchor_device(tag, heads).map(|(account, _)| account)
        }

        /// As [`Self::anchor_account`], with the id of the device opened under `tag`.
        ///
        /// # Errors
        /// As [`Self::anchor_account`].
        pub fn anchor_device(&self, tag: &str, heads: &[Vec<u8>]) -> Result<([u8; 32], [u8; 16]), Unnamed> {
            if tag.is_empty() || tag.len() > MAX_TAG || !tag.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_') {
                return Err(Unnamed::Malformed);
            }
            let (genesis, rest) = heads.split_first().ok_or(Unnamed::Malformed)?;
            let core = Core::open(self.environment).map_err(|_| Unnamed::NoDevice)?;
            let (handle, device) = open(&core, &*self.store, tag).map_err(|_| Unnamed::NoDevice)?;
            let info = core.call("device.info", vec![("handle", Tape::Int(handle))]).map_err(|_| Unnamed::NoDevice)?;
            let identity = core::bytes(&info, "identity").map_err(|_| Unnamed::NoDevice)?;
            let opened = core
                .call("chain.open", vec![("heads", core::byte_list(std::slice::from_ref(genesis))), ("pinned", Tape::Null)])
                .map_err(|_| Unnamed::Malformed)?;
            let chain = core::member(&opened, "handle").cloned().ok_or(Unnamed::Malformed)?;
            for head in rest {
                core.call("chain.extend", vec![("chain", chain.clone()), ("head", Tape::bytes(head))]).map_err(|_| Unnamed::Malformed)?;
            }
            let last = core.call("chain.last", vec![("chain", chain)]).map_err(|_| Unnamed::Malformed)?;
            if core::bytes(&last, "identity").map_err(|_| Unnamed::Malformed)? != identity {
                return Err(Unnamed::OtherAccount);
            }
            let listed = match core::member(&last, "devices") {
                Some(Tape::Array(entries)) => entries.iter().any(|entry| core::array::<16>(entry, "id").ok() == Some(device)),
                _ => false,
            };
            if !listed {
                return Err(Unnamed::OtherAccount);
            }
            let account = core::array::<32>(&last, "account").map_err(|_| Unnamed::Malformed)?;
            // The core checked each head and the identity key, and the device is listed: the chain a Remote grant is checked against.
            self.state().chain = Some((account, heads.to_vec()));
            Ok((account, device))
        }

        fn named(&self) -> Option<([u8; 32], Named)> {
            let state = self.state();
            state.account.zip(state.named.clone())
        }

        /// The object `what.kind` of `what.members`, signed with the key of `what.role` of the device open in `core` as `handle`: the core
        /// prepares it, the system signs (with the person's check, showing `what.reason`, for a presence key; with none for the background
        /// key), the core finishes and checks it.
        fn signed(&self, core: &Core, tag: &str, handle: i64, what: Signed<'_>) -> Result<Vec<u8>, Signing> {
            let Signed { kind, members, role, reason } = what;
            let prepared = core
                .call("device.prepare", vec![("handle", Tape::Int(handle)), ("type", Tape::text(kind)), ("members", members), ("role", Tape::text(role))])
                .map_err(|_| Signing::Device)?;
            let message = core::bytes(&prepared, "message").map_err(|_| Signing::Device)?;
            let alias = format!("sylo.{tag}.{role}");
            let signature = if role == "background" { self.store.sign_now(&alias, &message) } else { self.store.check(reason).sign(&alias, &message) }
                .map_err(Signing::Refused)?;
            let body = core::bytes(&prepared, "body").map_err(|_| Signing::Device)?;
            let args = vec![
                ("handle", Tape::Int(handle)),
                ("type", Tape::text(kind)),
                ("role", Tape::text(role)),
                ("body", Tape::Bytes(body)),
                ("signature", Tape::Bytes(signature)),
            ];
            let finished = core.call("device.finish", args).map_err(|_| Signing::Device)?;
            core::bytes(&finished, "signed").map_err(|_| Signing::Device)
        }
    }

    /// What one signature is of: an object's type and members, the key's role, and the words of the person's check for a presence key.
    struct Signed<'a> {
        kind: &'a str,
        members: Tape,
        role: &'a str,
        reason: &'a str,
    }

    enum Signing {
        Device,
        Refused(Refusal),
    }

    impl Sign for DeviceSigner {
        fn pin(&self, account: Option<[u8; 32]>) {
            self.pin_account(account);
        }

        fn anchor(&self, tag: &str, heads: &[Vec<u8>]) -> Option<[u8; 32]> {
            self.anchor_account(tag, heads).ok()
        }

        fn anchored(&self, tag: &str, heads: &[Vec<u8>]) -> Option<([u8; 32], Option<[u8; 16]>)> {
            self.anchor_device(tag, heads).ok().map(|(account, device)| (account, Some(device)))
        }

        fn device(&self) -> Option<[u8; 16]> {
            self.state().named.as_ref().map(|named| named.device)
        }

        fn name(&self, tag: &str, head: &[u8]) -> Result<(), &'static str> {
            self.name_device(tag, head).map_err(Unnamed::name)
        }

        fn remote_grant(&self, grant: &[u8], last_seq: u64, now: u64) -> Result<policy::RemoteGrant, String> {
            let (account, heads) = {
                let state = self.state();
                let account = state.account.ok_or_else(|| String::from("not_linked"))?;
                match &state.chain {
                    Some((chain_of, heads)) if *chain_of == account => (account, heads.clone()),
                    _ => return Err(String::from("no_chain")),
                }
            };
            remote_grant::verify(self.environment, &heads, &account, grant, last_seq, now)
        }

        fn placed(&self) -> Option<Placed> {
            let state = self.state();
            state.account?;
            state.named.as_ref().map(|named| Placed { home: named.home, version: state.version })
        }

        fn proof(&self, host_id: &str, activation_key: &[u8], now: u64) -> Option<Vec<u8>> {
            let (account, named) = self.named()?;
            let core = Core::open(self.environment).ok()?;
            let decoded = core.call("object.decode", vec![("type", Tape::text("activation-key")), ("bytes", Tape::bytes(activation_key))]).ok()?;
            let aud: [u8; 32] = core::array(&decoded, "id").ok()?;
            let (handle, device) = open(&core, &*self.store, &named.tag).ok()?;
            if device != named.device {
                return None;
            }
            let members = map(vec![
                ("account", Tape::bytes(&account)),
                ("bundle", Tape::bytes(&named.head)),
                ("host", Tape::text(host_id)),
                ("aud", Tape::bytes(&aud)),
                ("at", int(now)),
            ]);
            self.signed(&core, &named.tag, handle, Signed { kind: "host-proof", members, role: "background", reason: "" }).ok()
        }

        fn can_sign(&self) -> bool {
            self.named().is_some()
        }

        fn check(&self, action: &[u8], call: &HostCall, host_id: &str) -> Result<[u8; 32], Code> {
            let (account, _) = self.named().ok_or(Code::CannotSign)?;
            let (kind, fields) = action_members(call).ok_or(Code::InvalidArgs)?;
            let core = Core::open(self.environment).map_err(|_| Code::CannotSign)?;
            let decoded = core.call("object.decode", vec![("type", Tape::text("action")), ("bytes", Tape::bytes(action))]).map_err(|_| Code::InvalidArgs)?;
            let id: [u8; 32] = core::array(&decoded, "id").map_err(|_| Code::InvalidArgs)?;
            let object = core::member(&decoded, "object").ok_or(Code::InvalidArgs)?;
            let Tape::Map(members) = object else { return Err(Code::InvalidArgs) };
            let host_op = core::member(object, "ext").and_then(|ext| core::text(ext, "!host-op").ok());
            let exact = core::text(object, "kind").ok().as_deref() == Some(kind)
                && core::array::<32>(object, "account").ok() == Some(account)
                && core::text(object, "connection").ok().as_deref() == Some(host_id)
                && host_op.as_deref() == Some(call.op.as_str())
                && members.keys().filter(|name| !ACTION_MEMBERS.contains(&name.as_str())).count() == fields.len()
                && fields.iter().all(|(name, value)| members.get(*name).is_some_and(|member| same_value(member, value)));
            if exact { Ok(id) } else { Err(Code::InvalidArgs) }
        }

        fn approve(&self, action: &[u8; 32], host_id: &str, now: u64) -> Result<(String, String), Code> {
            let (account, named) = self.named().ok_or(Code::CannotSign)?;
            let core = Core::open(self.environment).map_err(|_| Code::CannotSign)?;
            let (handle, device) = open(&core, &*self.store, &named.tag).map_err(|_| Code::CannotSign)?;
            if device != named.device {
                return Err(Code::CannotSign);
            }
            let members = map(vec![
                ("account", Tape::bytes(&account)),
                ("bundle", Tape::bytes(&named.head)),
                ("action", Tape::bytes(action)),
                ("count", Tape::Int(1)),
                ("nbf", int(now)),
                ("exp", int(now.saturating_add(APPROVAL_LIFETIME_MS))),
                ("ext", map(vec![("!acting", Tape::text(host_id))])),
            ]);
            // The background key signs it with no prompt (rule 96, from 1.15): the person's yes is the Ask this host showed, and a presence
            // key's check would be a second question about the same send.
            let signed =
                self.signed(&core, &named.tag, handle, Signed { kind: "approval", members, role: "background", reason: "" }).map_err(
                    |failed| match failed {
                        // The key refused or failed to sign: no approval, and the send is not carried out.
                        Signing::Refused(Refusal::Cancelled | Refusal::Failed(_) | Refusal::Invalidated) => Code::Declined,
                        Signing::Refused(_) | Signing::Device => Code::CannotSign,
                    },
                )?;
            let decoded = core.call("object.decode", vec![("type", Tape::text("approval")), ("bytes", Tape::bytes(&signed))]).map_err(|_| Code::CannotSign)?;
            let id = core::bytes(&decoded, "id").map_err(|_| Code::CannotSign)?;
            Ok((b64u::encode(&signed), b64u::encode(&id)))
        }
    }

    /// A summary field's value as the action object holds it: text as text, a list of texts as an array of them.
    fn same_value(member: &Tape, value: &Value) -> bool {
        match (member, value) {
            (Tape::Text(held), Value::String(given)) => held == given,
            (Tape::Array(held), Value::Array(given)) => {
                held.len() == given.len() && held.iter().zip(given).all(|(held, given)| matches!((held, given), (Tape::Text(a), Value::String(b)) if a == b))
            }
            _ => false,
        }
    }

    /// The platform device kept under `tag`, opened in `core` from its vault with the vault key's answer, its keys checked against those the
    /// system holds under the tag now: its handle and id. The vault key and the background key ask nobody (crypto objects spec, rule 31).
    fn open(core: &Core, store: &dyn Store, tag: &str) -> Result<(i64, [u8; 16]), Fault> {
        let gone = || Fault::Refused(String::from("no_device"));
        let vault = store.load(&format!("sylo.vault.{tag}")).map_err(|_| gone())?.ok_or_else(gone)?;
        let vault_pk = store.public(&format!("sylo.{tag}.vault")).map_err(|_| gone())?.ok_or_else(gone)?;
        let named = core.call("device.vault_key", vec![("vault", Tape::bytes(&vault))])?;
        if core::bytes(&named, "vaultPk")? != vault_pk {
            return Err(gone());
        }
        let asked = core.call("device.vault_request", vec![("vault", Tape::bytes(&vault))])?;
        let Some(Tape::Int(request)) = core::member(&asked, "handle") else { return Err(Fault::Broken) };
        let shared = store.agree(&format!("sylo.{tag}.vault"), &core::bytes(&asked, "point")?).map_err(|_| gone())?;
        let opened =
            core.call("device.open_vault", vec![("request", Tape::Int(*request)), ("vault", Tape::bytes(&vault)), ("shared", Tape::bytes(shared.as_slice()))])?;
        let Some(Tape::Int(handle)) = core::member(&opened, "handle") else { return Err(Fault::Broken) };
        let handle = *handle;
        let info = core.call("device.info", vec![("handle", Tape::Int(handle))])?;
        let Some(Tape::Array(listed)) = core::member(&info, "keys") else { return Err(Fault::Broken) };
        for key in listed {
            let now = store.public(&format!("sylo.{tag}.{}", core::text(key, "role")?)).map_err(|_| gone())?;
            if now.as_ref().map(<[u8; 65]>::as_slice) != Some(core::bytes(key, "pk")?.as_slice()) {
                return Err(gone());
            }
        }
        Ok((handle, core::array(&info, "id")?))
    }

    #[cfg(test)]
    mod tests;
}
