//! What a group adds to a chat (crypto objects spec, rules 384 to 387): the member entry, which says who is in a group and who is an admin; what
//! a check of a group's log keeps of who is in it; and the group's name and the names its members give themselves, which the log holds only as
//! salted hashes and which travel sealed: in each key set, in an invite's box, and in the entry that gives a member's own name.
//!
//! Nobody but the group's people reads a name: the chat's object sees the hashes, and the salt is sealed with the name, so a short name can't be
//! tried against its hash.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value};
use crate::chat::{exact, is_group};
use crate::check::{
    MAX_U32, array_of, bytes_of, check_ext, invalid, is_bytes, is_bytes_in, is_int, is_text, is_time, members, optional_array_of, strictly_increasing, u32_of,
    u64_of,
};
use crate::contact::is_card_name;
use crate::envelope::{self, Authentication};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag};
use crate::item_body::is_item_text;
use crate::kem::{KEM_X25519, Recipient};
use crate::make::sign_object_of;
use crate::object::ObjectType;
use crate::random::Random;
use crate::secret::Secret;
use crate::sign::SigningKey;
use crate::talk::{Keys, is_number};

/// The most people a group has, members and open invites together (rule 385).
pub const GROUP_MOST: usize = 20;
/// How long an invite stands: 30 days (rule 385).
pub const INVITE_LASTS: u64 = 2_592_000_000;
/// The length of a name's salt (rule 387).
pub const SALT_LEN: usize = 16;
/// The longest a name may be in bytes, and in code points (rule 387).
const NAME_BYTES: usize = 256;
const NAME_CHARS: usize = 64;
/// The sizes the payloads of a set's names, a member's own name and an invite's box are padded to (rule 387).
const SET_NAMES_LEN: usize = 8192;
const SELF_LEN: usize = 320;
const INVITE_LEN: usize = 384;
/// The longest an invite's box, or a sealed own name, may be (rules 384 and 387).
pub const BOX_LIMIT: usize = 1024;

/// A member entry's kind (rule 384).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// The group's maker, at its beginning.
    Make,
    /// An admin invites someone.
    Invite,
    /// The one invited joins.
    Join,
    /// The one invited says "Not now".
    Decline,
    /// A member leaves.
    Leave,
    /// An admin takes out a member or an invite.
    Remove,
    /// An admin makes a member an admin.
    Admin,
    /// An admin renames the group.
    Rename,
    /// A member gives themselves another name in the group ("My name").
    Name,
}

impl Kind {
    const ALL: [Self; 9] = [Self::Make, Self::Invite, Self::Join, Self::Decline, Self::Leave, Self::Remove, Self::Admin, Self::Rename, Self::Name];

    /// Its name, as `kind` holds it.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Make => "make",
            Self::Invite => "invite",
            Self::Join => "join",
            Self::Decline => "decline",
            Self::Leave => "leave",
            Self::Remove => "remove",
            Self::Admin => "admin",
            Self::Rename => "rename",
            Self::Name => "name",
        }
    }

    pub(crate) fn named(map: &Map) -> Result<Self> {
        let name = map.get("kind").and_then(Value::as_text);
        Self::ALL.into_iter().find(|kind| Some(kind.name()) == name).ok_or(Code::InvalidObject)
    }

    /// Whether its signer writes it about themselves (rule 385's table).
    pub(crate) const fn is_own(self) -> bool {
        !matches!(self, Self::Invite | Self::Remove | Self::Admin)
    }
}

/// Rule 384's members of a member entry's body: each kind with exactly its own.
pub(crate) fn check_member(body: &Map) -> Result<()> {
    members(body, &["v", "type", "chat", "n", "prev", "kind", "by", "of", "at"], &["first", "named", "box", "epoch", "me", "self", "ext"])?;
    invalid(is_group(body.get("chat")) && is_int(body.get("n"), 1, MAX_U32) && is_bytes(body.get("of"), HASH_LEN) && is_time(body.get("at")))?;
    invalid(is_bytes(body.get("prev"), HASH_LEN) && (!is_int(body.get("n"), 1, 1) || body.get("prev") == Some(&Value::bytes(&[0; HASH_LEN]))))?;
    let kind = Kind::named(body)?;
    let by = exact(body.get("by"), &["account", "rotations", "n"])?;
    invalid(is_bytes(by.get("account"), HASH_LEN) && is_number(by))?;
    let has = |name: &str, kinds: &[Kind]| body.contains(name) == kinds.contains(&kind);
    invalid(has("first", &[Kind::Invite]) && has("box", &[Kind::Invite]) && has("named", &[Kind::Make, Kind::Rename]))?;
    invalid(
        has("epoch", &[Kind::Invite, Kind::Name]) && has("me", &[Kind::Make, Kind::Join, Kind::Name]) && has("self", &[Kind::Make, Kind::Join, Kind::Name]),
    )?;
    let optional = |name: &str, good: fn(Option<&Value>) -> bool| !body.contains(name) || good(body.get(name));
    invalid(optional("first", |value| is_bytes(value, HASH_LEN)) && optional("named", |value| is_bytes(value, HASH_LEN)))?;
    invalid(optional("me", |value| is_bytes(value, HASH_LEN)) && optional("epoch", |value| is_int(value, 1, MAX_U32)))?;
    invalid(optional("box", |value| is_bytes_in(value, 1, BOX_LIMIT)) && optional("self", |value| is_bytes_in(value, 1, BOX_LIMIT)))?;
    check_ext(body)
}

/// A member entry a device signs (rule 384, operation `make_member_entry`): `said` has its members but `v`, `type` and `by`, which are those of
/// `keys`.
///
/// # Errors
/// Rule 48's codes for the entry.
pub(crate) fn make_member(keys: &Keys, said: &Map, random: &mut dyn Random) -> Result<Vec<u8>> {
    let members = said.without(&["v", "type", "by"]).with("by", Value::Map(keys.holder().write(Map::new())?))?;
    sign_object_of(ObjectType::ChatMember, &members, SigningKey::Ed25519(&keys.signing()?), random)
}

/// Whether `name` is a group's name: 1 to 64 code points, at most 256 bytes, in the form of the people spec's rule 64 (rule 387).
pub(crate) fn is_group_name(name: &str) -> bool {
    name.len() <= NAME_BYTES && is_text(Some(&Value::text(name)), 1, NAME_CHARS) && is_item_text(name)
}

/// Whether `name` is a member's own: in the form of the people spec's rule 55, at most 256 bytes (rule 387).
pub(crate) fn is_member_name(name: &str) -> bool {
    name.len() <= NAME_BYTES && is_card_name(name)
}

/// What a `make` or `rename` says of the group's name (rule 387).
///
/// # Errors
/// [`Code::InvalidObject`] for a name of another form.
pub fn group_hash(chat: &str, salt: &[u8; SALT_LEN], name: &str) -> Result<[u8; HASH_LEN]> {
    invalid(is_group_name(name))?;
    Ok(hash::sha256(&hash::tagged(Tag::GroupName, &[Value::text(chat), Value::bytes(salt), Value::text(name)])?))
}

/// What a `make`, `join` or `name` says of the name `of` gives themselves (rule 387).
///
/// # Errors
/// [`Code::InvalidObject`] for a name of another form.
pub fn member_hash(chat: &str, of: &[u8; HASH_LEN], salt: &[u8; SALT_LEN], name: &str) -> Result<[u8; HASH_LEN]> {
    invalid(is_member_name(name))?;
    Ok(hash::sha256(&hash::tagged(Tag::MemberName, &[Value::text(chat), Value::bytes(of), Value::bytes(salt), Value::text(name)])?))
}

/// The join key of the invite number `n` of `chat`, drawn from the chat secret of the invite's epoch (rule 387, operation `join_key`).
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn join_key(chat: &str, n: u32, secret: &[u8]) -> Result<Secret<32>> {
    let key = hash::sha256(&hash::tagged(Tag::GroupJoin, &[Value::text(chat), Value::Int(i64::from(n)), Value::bytes(secret)])?);
    Secret::copy_from(&key)
}

/// A payload of exactly `size` bytes: the canonical CBOR of `map`, then zero bytes (rule 387). The zeros are outside the CBOR, so every length of a
/// name up to its limit pads, which a `pad` member whose head grows with it couldn't.
fn padded_to(map: &Map, size: usize) -> Result<Zeroizing<Vec<u8>>> {
    let mut payload = Zeroizing::new(cbor::encode(&Value::Map(map.clone()))?);
    invalid(payload.len() <= size)?;
    payload.resize(size, 0);
    Ok(payload)
}

/// The map an opened payload holds: exactly `names`, in canonical CBOR at its front, and nothing after it but zero bytes, to `size` in all.
fn unpadded(payload: &[u8], names: &[&str], size: usize) -> Result<Map> {
    invalid(payload.len() == size)?;
    let (value, used, canonical) = cbor::decode_prefix(payload, size, cbor::Window::Whole).map_err(|_| Code::InvalidObject)?;
    invalid(canonical && payload.get(used..).is_some_and(|rest| rest.iter().all(|byte| *byte == 0)))?;
    let map = value.as_map().ok_or(Code::InvalidObject)?;
    members(map, names, &[])?;
    Ok(map.clone())
}

fn salt_of(map: &Map) -> Result<[u8; SALT_LEN]> {
    invalid(is_bytes(map.get("salt"), SALT_LEN))?;
    array_of(map, "salt")
}

fn number_of(map: &Map) -> Result<u32> {
    invalid(is_int(map.get("n"), 1, MAX_U32))?;
    u32_of(map, "n")
}

/// A name and the salt made with it, and the number of the entry whose hash it goes with.
#[derive(Clone, PartialEq, Eq)]
pub struct Named {
    /// The name.
    pub name: String,
    /// Its salt.
    pub salt: [u8; SALT_LEN],
    /// The number of the `make` or `rename` (a group's name), or of the `make`, `join` or `name` (a member's own).
    pub n: u32,
}

impl core::fmt::Debug for Named {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Named").field("n", &self.n).finish_non_exhaustive()
    }
}

/// A member's own name, as a key set carries it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonName {
    /// The member.
    pub account: [u8; HASH_LEN],
    /// Their name.
    pub named: Named,
}

/// The names a key set carries (rule 387): the group's, and its members' own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Names {
    /// The group's name.
    pub group: Named,
    /// Members' own names, in increasing order of their accounts, each once.
    pub people: Vec<PersonName>,
}

/// A hash the log holds, and the number of the entry that holds it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hashed {
    /// The entry's number.
    pub n: u32,
    /// Its `named` or `me`.
    pub hash: [u8; HASH_LEN],
}

/// The hash of a member's newest `make`, `join` or `name`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MemberHash {
    /// The member.
    pub account: [u8; HASH_LEN],
    /// Their newest entry that gives their name.
    pub hashed: Hashed,
}

fn set_names_context(chat: &str, epoch: u32) -> Result<Map> {
    Map::new().with("use", Value::text("group-name"))?.with("chat", Value::text(chat))?.with("epoch", Value::Int(i64::from(epoch)))
}

fn invite_context(chat: &str, n: u32, account: &[u8; HASH_LEN]) -> Result<Map> {
    Map::new()
        .with("use", Value::text("group-invite"))?
        .with("chat", Value::text(chat))?
        .with("n", Value::Int(i64::from(n)))?
        .with("account", Value::bytes(account))
}

fn self_context(chat: &str, of: &[u8; HASH_LEN], n: u32) -> Result<Map> {
    Map::new().with("use", Value::text("member-name"))?.with("chat", Value::text(chat))?.with("account", Value::bytes(of))?.with("n", Value::Int(i64::from(n)))
}

fn named_map(named: &Named) -> Result<Map> {
    Map::new().with("name", Value::text(&named.name))?.with("salt", Value::bytes(&named.salt))?.with("n", Value::Int(i64::from(named.n)))
}

/// A set's names under its chat secret `secret` (rule 387, operation `seal_group_name`).
///
/// # Errors
/// [`Code::InvalidObject`] for a name of another form, a number of 0, or people out of order or repeated.
pub fn seal_set_names(secret: &[u8], chat: &str, epoch: u32, names: &Names, random: &mut dyn Random) -> Result<Vec<u8>> {
    invalid(is_group_name(&names.group.name) && names.group.n != 0)?;
    invalid(strictly_increasing(&names.people.iter().map(|person| person.account).collect::<Vec<_>>()))?;
    let mut people = Vec::with_capacity(names.people.len());
    for person in &names.people {
        invalid(is_member_name(&person.named.name) && person.named.n != 0)?;
        let map = Map::new().with("account", Value::bytes(&person.account))?.with("name", Value::text(&person.named.name))?;
        people.push(Value::Map(map.with("salt", Value::bytes(&person.named.salt))?.with("n", Value::Int(i64::from(person.named.n)))?));
    }
    let payload = padded_to(&named_map(&names.group)?.with("people", Value::Array(people))?, SET_NAMES_LEN)?;
    let recipient = Recipient::derive(KEM_X25519.into(), secret)?;
    envelope::seal(KEM_X25519.into(), recipient.public(), &set_names_context(chat, epoch)?, &payload, Some(recipient.auth_key()), random)
}

/// A name of a payload, its salt and its number, in the form `good` says.
fn read_named(map: &Map, good: fn(&str) -> bool) -> Result<Named> {
    let name = map.get("name").and_then(Value::as_text).filter(|name| good(name)).ok_or(Code::InvalidObject)?;
    Ok(Named { name: String::from(name), salt: salt_of(map)?, n: number_of(map)? })
}

/// Refuses a name whose number or hash isn't the entry's.
fn check_hash(named: &Named, hashed: &Hashed, hash: [u8; HASH_LEN]) -> Result<()> {
    if named.n == hashed.n && hash == hashed.hash { Ok(()) } else { Err(Code::WrongName) }
}

/// Opens a set's names with its chat secret `secret` (rule 387, operation `open_group_name`), and holds each to the hash the log holds: `named`
/// the group's newest `make` or `rename` at the entry the set names, `people` each member's newest `make`, `join` or `name` there. `to` has the
/// accounts of the set's own `to`, the only ones whose names it may carry.
///
/// # Errors
/// Rule 41's codes for the envelope; [`Code::InvalidObject`] for a payload of another form; [`Code::WrongName`] for a name whose number or hash
/// isn't the entry's, of someone not in `to`, or of someone `people` doesn't have.
pub fn open_set_names(secret: &[u8], chat: &str, epoch: u32, sealed: &[u8], named: &Hashed, people: &[MemberHash], to: &[[u8; HASH_LEN]]) -> Result<Names> {
    let opened = envelope::open(secret, KEM_X25519.into(), &set_names_context(chat, epoch)?, Authentication::Required, sealed)?;
    let map = unpadded(&opened.plaintext, &["name", "salt", "n", "people"], SET_NAMES_LEN)?;
    let group = read_named(&map, is_group_name)?;
    let mut read = Vec::new();
    for person in map.get("people").and_then(Value::as_array).ok_or(Code::InvalidObject)? {
        let person = exact(Some(person), &["account", "name", "salt", "n"])?;
        invalid(is_bytes(person.get("account"), HASH_LEN))?;
        read.push(PersonName { account: array_of(person, "account")?, named: read_named(person, is_member_name)? });
    }
    invalid(strictly_increasing(&read.iter().map(|person| person.account).collect::<Vec<_>>()))?;
    check_hash(&group, named, group_hash(chat, &group.salt, &group.name)?)?;
    for person in &read {
        if !to.contains(&person.account) {
            return Err(Code::WrongName);
        }
        let hashed = people.iter().find(|hashed| hashed.account == person.account).ok_or(Code::WrongName)?;
        check_hash(&person.named, &hashed.hashed, member_hash(chat, &person.account, &person.named.salt, &person.named.name)?)?;
    }
    Ok(Names { group, people: read })
}

/// What an invite's box holds (rule 387): the group's name, and the invite's join key.
pub struct InviteBox {
    /// The group's name, of the newest `make` or `rename` before the invite.
    pub group: Named,
    /// The join key.
    pub join: Secret<32>,
}

impl core::fmt::Debug for InviteBox {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("InviteBox").field("group", &self.group).finish_non_exhaustive()
    }
}

/// An invite's box (rule 387, operation `seal_group_name`): the group's name and the join key, to the `pk` of the card of the one invited.
///
/// # Errors
/// [`Code::InvalidObject`] for a name of another form or a number of 0; [`envelope::seal`]'s codes.
pub fn seal_invite_box(pk: &[u8], chat: &str, n: u32, account: &[u8; HASH_LEN], group: &Named, join: &Secret<32>, random: &mut dyn Random) -> Result<Vec<u8>> {
    invalid(is_group_name(&group.name) && group.n != 0)?;
    let payload = padded_to(&named_map(group)?.with("join", Value::bytes(join.expose()))?, INVITE_LEN)?;
    // No authentication: the invite's signature says who made the box.
    let sealed = envelope::seal(KEM_X25519.into(), pk, &invite_context(chat, n, account)?, &payload, None, random)?;
    invalid(sealed.len() <= BOX_LIMIT)?;
    Ok(sealed)
}

/// Opens an invite's box with the invited person's talk keys (rule 387, operation `open_group_name`), and holds the name to `named`, the newest
/// `make` or `rename` before the invite.
///
/// # Errors
/// Rule 41's codes for the box; [`Code::InvalidObject`] for a payload of another form; [`Code::WrongName`].
pub(crate) fn open_invite_box(recipient: &Recipient, chat: &str, n: u32, account: &[u8; HASH_LEN], sealed: &[u8], named: &Hashed) -> Result<InviteBox> {
    let opened = envelope::open_with(recipient, KEM_X25519.into(), &invite_context(chat, n, account)?, Authentication::Optional, sealed)?;
    let map = Zeroizing::new(unpadded(&opened.plaintext, &["name", "salt", "n", "join"], INVITE_LEN)?);
    let group = read_named(&map, is_group_name)?;
    invalid(is_bytes(map.get("join"), 32))?;
    let join = Secret::copy_from(bytes_of(&map, "join")?)?;
    check_hash(&group, named, group_hash(chat, &group.salt, &group.name)?)?;
    Ok(InviteBox { group, join })
}

/// A member's own name, sealed (rule 387, operation `seal_member_name`), with the hash its entry holds: to `secret`, the chat secret of epoch 1
/// for a `make`, of the entry's `epoch` for a `name`, and the invite's join key for a `join`.
///
/// # Errors
/// [`Code::InvalidObject`] for a name of another form; [`envelope::seal`]'s codes.
pub fn seal_self(
    secret: &[u8],
    chat: &str,
    of: &[u8; HASH_LEN],
    n: u32,
    name: &str,
    salt: &[u8; SALT_LEN],
    random: &mut dyn Random,
) -> Result<(Vec<u8>, [u8; HASH_LEN])> {
    let me = member_hash(chat, of, salt, name)?;
    let payload = padded_to(&Map::new().with("name", Value::text(name))?.with("salt", Value::bytes(salt))?, SELF_LEN)?;
    let recipient = Recipient::derive(KEM_X25519.into(), secret)?;
    let sealed = envelope::seal(KEM_X25519.into(), recipient.public(), &self_context(chat, of, n)?, &payload, Some(recipient.auth_key()), random)?;
    invalid(sealed.len() <= BOX_LIMIT)?;
    Ok((sealed, me))
}

/// Opens a member's own name (rule 387, operation `open_member_name`) of the entry number `n` about `of`, and holds it to that entry's `me`.
///
/// # Errors
/// Rule 41's codes for the envelope; [`Code::InvalidObject`] for a payload of another form; [`Code::WrongName`] for one whose hash isn't `me`.
pub fn open_self(secret: &[u8], chat: &str, of: &[u8; HASH_LEN], n: u32, sealed: &[u8], me: &[u8; HASH_LEN]) -> Result<Named> {
    let opened = envelope::open(secret, KEM_X25519.into(), &self_context(chat, of, n)?, Authentication::Required, sealed)?;
    let map = unpadded(&opened.plaintext, &["name", "salt"], SELF_LEN)?;
    let name = map.get("name").and_then(Value::as_text).filter(|name| is_member_name(name)).ok_or(Code::InvalidObject)?;
    let salt = salt_of(&map)?;
    if member_hash(chat, of, &salt, name)? != *me {
        return Err(Code::WrongName);
    }
    Ok(Named { name: String::from(name), salt, n })
}

/// A member of a group, as a check of its log gives them (rule 385).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member {
    /// The account.
    pub account: [u8; HASH_LEN],
    /// Whether they are an admin.
    pub admin: bool,
    /// The number of their `join`, or of `make`.
    pub since: u32,
    /// The number of their newest `invite`; none for the maker, who was never invited.
    pub invite: Option<u32>,
    /// The first id of their line that the log vouches for: their newest invite's, or the maker's own first line's.
    pub first: [u8; HASH_LEN],
    /// Their newest `make`, `join` or `name`.
    pub name: Hashed,
}

/// An open invite.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invited {
    /// The account invited.
    pub account: [u8; HASH_LEN],
    /// The invite's number.
    pub invite: u32,
    /// The admin who signed it.
    pub by: [u8; HASH_LEN],
    /// The first id it names.
    pub first: [u8; HASH_LEN],
    /// Its time, from which its 30 days count.
    pub at: u64,
}

/// Who is in a group at the newest entry of its log, and its name's hash (rule 385).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Group {
    /// Its maker.
    pub maker: [u8; HASH_LEN],
    /// Its members, in increasing order of their accounts.
    pub members: Vec<Member>,
    /// Its open invites, in increasing order of their accounts.
    pub invited: Vec<Invited>,
    /// Its newest `make` or `rename`.
    pub named: Hashed,
}

fn hashed_value(hashed: &Hashed, name: &str) -> Result<Value> {
    Ok(Value::Map(Map::new().with("n", Value::Int(i64::from(hashed.n)))?.with(name, Value::bytes(&hashed.hash))?))
}

fn hashed_of(value: Option<&Value>, name: &str) -> Result<Hashed> {
    let map = exact(value, &["n", name])?;
    invalid(is_bytes(map.get(name), HASH_LEN))?;
    Ok(Hashed { n: number_of(map)?, hash: array_of(map, name)? })
}

impl Group {
    pub(crate) fn member(&self, account: &[u8; HASH_LEN]) -> Option<&Member> {
        self.members.iter().find(|member| member.account == *account)
    }

    pub(crate) fn invited(&self, account: &[u8; HASH_LEN]) -> Option<&Invited> {
        self.invited.iter().find(|invited| invited.account == *account)
    }

    pub(crate) fn is_admin(&self, account: &[u8; HASH_LEN]) -> bool {
        self.member(account).is_some_and(|member| member.admin)
    }

    /// The first id the log vouches for of an account in the group.
    pub(crate) fn first_of(&self, account: &[u8; HASH_LEN]) -> Option<[u8; HASH_LEN]> {
        self.invited(account).map(|invited| invited.first).or_else(|| self.member(account).map(|member| member.first))
    }

    pub(crate) fn add_member(&mut self, member: Member) {
        let at = self.members.partition_point(|other| other.account < member.account);
        self.members.insert(at, member);
    }

    pub(crate) fn add_invited(&mut self, invited: Invited) {
        let at = self.invited.partition_point(|other| other.account < invited.account);
        self.invited.insert(at, invited);
    }

    /// The group as a map, for whoever keeps the log.
    pub(crate) fn to_value(&self) -> Result<Value> {
        let members = self.members.iter().map(|member| {
            let map = Map::new()
                .with("account", Value::bytes(&member.account))?
                .with("admin", Value::Bool(member.admin))?
                .with("since", Value::Int(i64::from(member.since)))?
                .with("first", Value::bytes(&member.first))?
                .with("name", hashed_value(&member.name, "me")?)?;
            Ok(Value::Map(member.invite.iter().try_fold(map, |map, invite| map.with("invite", Value::Int(i64::from(*invite))))?))
        });
        let invited = self.invited.iter().map(|invited| {
            let map = Map::new()
                .with("account", Value::bytes(&invited.account))?
                .with("invite", Value::Int(i64::from(invited.invite)))?
                .with("by", Value::bytes(&invited.by))?
                .with("first", Value::bytes(&invited.first))?;
            Ok(Value::Map(map.with("at", crate::check::time_value(invited.at)?)?))
        });
        let map = Map::new()
            .with("maker", Value::bytes(&self.maker))?
            .with("members", Value::Array(members.collect::<Result<_>>()?))?
            .with("invited", Value::Array(invited.collect::<Result<_>>()?))?
            .with("named", hashed_value(&self.named, "named")?)?;
        Ok(Value::Map(map))
    }

    /// The group a reader kept as [`Group::to_value`] gave it. It was checked then, so only its form is read here.
    pub(crate) fn of_value(value: &Value) -> Result<Self> {
        let map = exact(Some(value), &["maker", "members", "invited", "named"])?;
        invalid(is_bytes(map.get("maker"), HASH_LEN))?;
        let list = |name: &str| map.get(name).and_then(Value::as_array).filter(|list| list.len() <= GROUP_MOST).ok_or(Code::InvalidObject);
        let mut members = Vec::new();
        for member in list("members")? {
            let member = member.as_map().ok_or(Code::InvalidObject)?;
            members_of(member, &["account", "admin", "since", "first", "name"], &["invite"])?;
            let admin = member.get("admin").and_then(Value::as_bool).ok_or(Code::InvalidObject)?;
            let invite = if member.contains("invite") { Some(int_member(member, "invite")?) } else { None };
            let name = hashed_of(member.get("name"), "me")?;
            members.push(Member { account: account_of(member)?, admin, since: int_member(member, "since")?, invite, first: first_of(member)?, name });
        }
        let mut invited = Vec::new();
        for one in list("invited")? {
            let one = exact(Some(one), &["account", "invite", "by", "first", "at"])?;
            invalid(is_bytes(one.get("by"), HASH_LEN) && is_time(one.get("at")))?;
            let at = u64_of(one, "at")?;
            invited.push(Invited { account: account_of(one)?, invite: int_member(one, "invite")?, by: array_of(one, "by")?, first: first_of(one)?, at });
        }
        invalid(strictly_increasing(&members.iter().map(|member| member.account).collect::<Vec<_>>()))?;
        invalid(strictly_increasing(&invited.iter().map(|invited| invited.account).collect::<Vec<_>>()))?;
        Ok(Self { maker: array_of(map, "maker")?, members, invited, named: hashed_of(map.get("named"), "named")? })
    }
}

fn members_of(map: &Map, required: &[&str], optional: &[&str]) -> Result<()> {
    members(map, required, optional).map_err(|_| Code::InvalidObject)
}

fn account_of(map: &Map) -> Result<[u8; HASH_LEN]> {
    invalid(is_bytes(map.get("account"), HASH_LEN))?;
    array_of(map, "account")
}

fn first_of(map: &Map) -> Result<[u8; HASH_LEN]> {
    optional_array_of(map, "first")?.ok_or(Code::InvalidObject)
}

fn int_member(map: &Map, name: &str) -> Result<u32> {
    invalid(is_int(map.get(name), 1, MAX_U32))?;
    u32_of(map, name)
}

/// A message's `mentions` (rule 388): 1 to 19 accounts, in increasing order, none its sender's; a group's message alone.
pub(crate) fn check_mentions(body: &Map) -> Result<()> {
    let Some(mentions) = body.get("mentions") else {
        return Ok(());
    };
    invalid(is_group(body.get("chat")))?;
    let mentions = mentions.as_array().filter(|list| (1..GROUP_MOST).contains(&list.len())).ok_or(Code::InvalidObject)?;
    invalid(mentions.iter().all(|account| is_bytes(Some(account), HASH_LEN) && Some(account) != body.get("from")))?;
    invalid(strictly_increasing(&mentions.iter().filter_map(Value::as_bytes).collect::<Vec<_>>()))
}
