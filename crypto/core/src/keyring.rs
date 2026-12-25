//! What the person's Durable Object holds while it is awake: the scope secrets intents and releases gave it, and the reading and writing of
//! records, blobs and log entries with them (backend API spec, rules 24 and 32 to 34, 53 and 59; crypto objects spec, rules 52 and 62).

use alloc::string::String;
use alloc::vec::Vec;

use crate::backup::{self, BACKUP_ID_LEN, RestoreTarget};
use crate::cbor::Map;
use crate::chain::Chain;
use crate::check::{PEERS_SCOPE, ScopeEpoch};
use crate::envelope::{self, Authentication, Header, Opened, RewrapTo};
use crate::error::{Code, Result};
use crate::hash::{HASH_LEN, KeyAlg, key_id};
use crate::kem::{KEM_X25519, Recipient};
use crate::link;
use crate::object::{self, EpochEntry, Intent, IntentKind, ObjectType, ScopeKey};
use crate::peers;
use crate::pod;
use crate::random::Random;
use crate::recording::{self, CutPart};
use crate::root::own_calls_only;
use crate::secret::Secret;
use crate::unlock_log::{self, Event};

/// The current epoch of a scope (crypto objects spec, rule 24): of the epochs the chain's last head lists for it, the one with the latest
/// `from` that is not after `now`. After a rotation (rule 339) an epoch older than the scope's rotation epoch is never current, whatever
/// its `from` says, and the rotation epoch is current while neither it nor an epoch above it has a `from` at or before `now`.
///
/// # Errors
/// [`Code::NoCurrentEpoch`] when the scope has none; [`Code::UnknownKem`] when its KEM isn't one this version implements.
pub fn current_epoch<'a>(chain: &'a Chain, scope: &str, now: u64) -> Result<&'a EpochEntry> {
    let rotation = chain.rotation_epoch(scope);
    let listed = || chain.last().scopes.iter().filter(|entry| entry.scope == scope && rotation.is_none_or(|rotation| entry.epoch >= rotation));
    let entry = listed()
        .filter(|entry| entry.from <= now)
        .max_by_key(|entry| entry.from)
        .or_else(|| listed().find(|entry| Some(entry.epoch) == rotation))
        .ok_or(Code::NoCurrentEpoch)?;
    if entry.kem != KEM_X25519 {
        return Err(Code::UnknownKem);
    }
    Ok(entry)
}

/// Seals `plaintext` unauthenticated to the scope's current epoch: what anyone holding only the bundle can write, such as the items that wait
/// in the Durable Object's storage until it holds the secret (backend API spec, rule 34).
///
/// # Errors
/// As [`current_epoch`], then as [`envelope::seal`].
pub fn seal_to_current(chain: &Chain, scope: &str, ctx: &Map, plaintext: &[u8], now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    let entry = current_epoch(chain, scope, now)?;
    envelope::seal(entry.kem.into(), &entry.pk, ctx, plaintext, None, random)
}

/// Seals an Unlock Log entry as the backend or the person's Sylo writes one (backend API spec, rules 59, 67 and 75): the body for `event`,
/// unauthenticated, to the current `core` epoch by `now`.
///
/// # Errors
/// [`Code::LogUnavailable`] when `core` has no current epoch or its KEM isn't one this version implements.
pub fn seal_log_entry(chain: &Chain, event: &Event, at: u64, now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    let entry =
        current_epoch(chain, "core", now).map_err(|code| if matches!(code, Code::NoCurrentEpoch | Code::UnknownKem) { Code::LogUnavailable } else { code })?;
    let body = unlock_log::entry_body(event, at, None, random)?;
    unlock_log::seal_entry(chain.account(), &entry.pk, &body, random)
}

/// The intent or release a key came in under. A key is used only while one of its sources is live: before its intent's `exp`, under the
/// account's own chain, and with every key its validity rests on still listed by that chain's last head (crypto objects spec, rules 52 and
/// 70, Security considerations), so neither an expired intent, a removed device nor another account's chain keeps the keys usable, whatever
/// the caller remembers to drop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    /// The id of the intent the keys were released under: a session or sub-intent's own, or a routine, task or renewal intent's.
    pub intent: [u8; HASH_LEN],
    /// The intent's `parent`: a sub-intent's session, or a renewal's renewed intent; dropping that intent drops this source too.
    pub parent: Option<[u8; HASH_LEN]>,
    /// The id of the receipt of the release that carried them, for keys from the key-release Worker.
    pub receipt: Option<[u8; HASH_LEN]>,
    /// The account the intent is for: the source counts only under that account's chain.
    pub account: [u8; HASH_LEN],
    /// The intent's `exp`: the source is dead from then on.
    pub exp: u64,
    /// The key ids of every key the intent's validity rests on: its own signer's, and for a renewal the renewed intent's signer's too (rule 70
    /// checks the renewed intent as well). The source is dead once the chain's last head no longer lists any one of them.
    pub signers: Vec<[u8; HASH_LEN]>,
    /// The routine the intent serves: a routine intent's own, or for a renewal the renewed intent's.
    pub routine: Option<String>,
    /// The task the intent serves: a task intent's own, or for a renewal the renewed intent's.
    pub task: Option<String>,
}

impl Source {
    /// The source an intent gives, with the receipt of the release that carried its keys, if one did. A renewal (rule 67) names neither
    /// routine nor task and rests on the intent it renews, so it comes with that intent's bytes, `renewed`: a routine or task intent of the
    /// same account whose id, computed here, is the renewal's `parent`. The source then serves that intent's routine or task and rests on both
    /// signers.
    ///
    /// # Errors
    /// Rule 48's codes for `renewed`; [`Code::WrongParent`] for a renewal without the intent it renews, with another one, with one that is
    /// no routine or task intent (a renewal renews no renewal, rule 70) or of another account, or a renewed intent given for anything else.
    pub fn of(intent: &[u8; HASH_LEN], body: &Intent, renewed: Option<&[u8]>, receipt: Option<[u8; HASH_LEN]>) -> Result<Self> {
        let source = |routine: &Option<String>, task: &Option<String>, signers: Vec<[u8; HASH_LEN]>| Self {
            intent: *intent,
            parent: body.parent,
            receipt,
            account: body.account,
            exp: body.exp,
            signers,
            routine: routine.clone(),
            task: task.clone(),
        };
        let renewed = match renewed {
            Some(bytes) => {
                let decoded = object::decode(ObjectType::Intent, bytes)?;
                Some((decoded.id()?, Intent::from_decoded(&decoded)?))
            }
            None => None,
        };
        match (body.kind == IntentKind::Renewal, renewed) {
            (false, None) => Ok(source(&body.routine, &body.task, Vec::from([body.by]))),
            (true, Some((id, parent)))
                if body.parent == Some(id) && parent.account == body.account && matches!(parent.kind, IntentKind::Routine | IntentKind::Task) =>
            {
                Ok(source(&parent.routine, &parent.task, Vec::from([body.by, parent.by])))
            }
            _ => Err(Code::WrongParent),
        }
    }

    /// Whether the source still allows its keys' use at `now` under `chain`.
    fn live(&self, chain: &Chain, now: u64) -> bool {
        now < self.exp && *chain.account() == self.account && self.signers.iter().all(|signer| chain.signer(signer, Some(now)).is_some())
    }
}

/// One released scope secret and its recipient.
#[derive(Debug)]
struct Held {
    scope: ScopeEpoch,
    secret: Secret<32>,
    recipient: Recipient,
    sources: Vec<Source>,
}

impl Held {
    fn usable(&self, chain: &Chain, now: u64) -> bool {
        self.sources.iter().any(|source| source.live(chain, now))
    }
}

/// A secret a reader opens with: one released to it, or one it reached from a released one through the chain's epoch links (crypto objects
/// spec, rule 292), which lives only as long as the call that derived it.
enum Reading<'a> {
    Held(&'a Held),
    Linked { epoch: u32, secret: Secret<32>, recipient: Recipient },
}

impl Reading<'_> {
    const fn epoch(&self) -> u32 {
        match self {
            Self::Held(held) => held.scope.epoch,
            Self::Linked { epoch, .. } => *epoch,
        }
    }

    const fn secret(&self) -> &Secret<32> {
        match self {
            Self::Held(held) => &held.secret,
            Self::Linked { secret, .. } => secret,
        }
    }

    const fn recipient(&self) -> &Recipient {
        match self {
            Self::Held(held) => &held.recipient,
            Self::Linked { recipient, .. } => recipient,
        }
    }
}

/// The scope secrets an activation holds, wiped when dropped.
#[derive(Debug, Default)]
pub struct Keyring {
    held: Vec<Held>,
}

impl Keyring {
    /// Takes keys an intent's or a release's checks accepted (crypto objects spec, rules 74 and 86). A key already held keeps its secret and
    /// gains the source.
    ///
    /// # Errors
    /// [`Code::Internal`] only if a recipient can't be derived, which a checked key always can.
    pub fn add(&mut self, keys: Vec<ScopeKey>, source: &Source) -> Result<()> {
        for key in keys {
            if let Some(held) = self.held.iter_mut().find(|held| held.scope == key.scope) {
                if !held.sources.contains(source) {
                    held.sources.push(source.clone());
                }
                continue;
            }
            let recipient = Recipient::derive(KEM_X25519.into(), key.secret.expose())?;
            self.held.push(Held { scope: key.scope, secret: key.secret, recipient, sources: Vec::from([source.clone()]) });
        }
        Ok(())
    }

    /// Drops the sources `stops` names, and every key left with none: a key another source also gave stays.
    fn drop_sources(&mut self, stops: impl Fn(&Source) -> bool) {
        for held in &mut self.held {
            held.sources.retain(|source| !stops(source));
        }
        self.held.retain(|held| !held.sources.is_empty());
    }

    /// Drops what an intent gave, as rule 98 has a cancelled intent's keys dropped, with what its sub-intents and renewals gave.
    pub fn drop_intent(&mut self, intent: &[u8; HASH_LEN]) {
        self.drop_sources(|source| source.intent == *intent || source.parent == Some(*intent));
    }

    /// Drops what a routine's intents gave, as a cancel naming the routine stops it (rule 98). A renewal names no routine of its own: dropping
    /// the intent it renews drops it.
    pub fn drop_routine(&mut self, routine: &str) {
        self.drop_sources(|source| source.routine.as_deref() == Some(routine));
    }

    /// Drops what a task's intents gave, as a cancel naming the task stops it (rule 98).
    pub fn drop_task(&mut self, task: &str) {
        self.drop_sources(|source| source.task.as_deref() == Some(task));
    }

    /// Forgets every source that is no longer live at `now` under `chain` (its intent expired, or its signing key gone from the last head),
    /// and every secret whose epoch the last head no longer lists or that no live source holds (crypto objects spec, rule 52).
    pub fn forget(&mut self, chain: &Chain, now: u64) {
        self.drop_sources(|source| !source.live(chain, now));
        self.held.retain(|held| listed(chain, held).is_some());
    }

    /// Drops every key.
    pub fn clear(&mut self) {
        self.held.clear();
    }

    /// The scope epochs held.
    pub fn scopes(&self) -> Vec<ScopeEpoch> {
        self.held.iter().map(|held| held.scope.clone()).collect()
    }

    /// The key that opens `header` as a record or blob of `scope` (backend API spec, rule 32): of the secrets released to it and still held
    /// by a live source, one whose epoch is of `scope`, whose entry the pinned last head lists with the header's key id and KEM; or one reached
    /// from such a secret through the chain's epoch links (crypto objects spec, rule 292).
    fn reader(&self, chain: &Chain, scope: &str, header: &Header, now: u64) -> Result<Reading<'_>> {
        self.held_for(chain, scope, header.kem, &header.kid, now)
    }

    /// The key of `scope` with the key id `kid`, whose epoch the pinned last head lists with that key id and the KEM `kem`: held from a live
    /// source, or derived through epoch links from a newer epoch's secret so held (rule 292).
    ///
    /// # Errors
    /// [`Code::WrongRecipient`] when no held secret is of that epoch and no chain of links the last head's epochs carry reaches it from one;
    /// [`Code::KeyMismatch`] when a link opens to a secret whose key id isn't the one the last head lists for its epoch.
    fn held_for(&self, chain: &Chain, scope: &str, kem: u16, kid: &[u8; HASH_LEN], now: u64) -> Result<Reading<'_>> {
        let held = self
            .held
            .iter()
            .filter(|held| held.scope.scope == scope && held.recipient.kid() == kid && held.usable(chain, now))
            .find(|held| listed(chain, held).is_some_and(|entry| entry.kem == kem));
        if let Some(held) = held {
            return Ok(Reading::Held(held));
        }
        let entry = chain
            .last()
            .scopes
            .iter()
            .find(|entry| entry.scope == scope && entry.kem == kem && key_id(KeyAlg::Kem(entry.kem), &entry.pk).is_ok_and(|listed| listed == *kid))
            .ok_or(Code::WrongRecipient)?;
        self.linked(chain, entry, now)
    }

    /// Rule 292: from `entry`'s epoch, the links the chain keeps up to the first epoch whose secret a live source holds, each to an epoch the
    /// last head lists; then back down, each older secret opened from the newer one and taken only when it derives the key id the last head
    /// lists for its epoch. Links only go from a newer epoch back to an older one, and every link's `to` is above its `epoch`, so the climb ends.
    fn linked(&self, chain: &Chain, entry: &EpochEntry, now: u64) -> Result<Reading<'_>> {
        let scope = entry.scope.as_str();
        let mut path = Vec::new();
        let mut epoch = entry.epoch;
        let top = loop {
            let link = chain.link(scope, epoch).filter(|link| chain.epoch_entry(scope, link.to).is_some()).ok_or(Code::WrongRecipient)?;
            path.push(link);
            let held = self
                .held
                .iter()
                .find(|held| held.scope.scope == scope && held.scope.epoch == link.to && listed(chain, held).is_some() && held.usable(chain, now));
            if let Some(held) = held {
                break held;
            }
            epoch = link.to;
        };
        let mut secret = Secret::<32>::copy_from(top.secret.expose())?;
        let mut recipient = None;
        for link in path.iter().rev() {
            let older = link::open(link, secret.expose())?;
            let listed = chain.epoch_entry(scope, link.epoch).ok_or(Code::WrongRecipient)?;
            let derived = Recipient::derive(listed.kem.into(), older.expose())?;
            if key_id(KeyAlg::Kem(listed.kem), &listed.pk)? != *derived.kid() {
                return Err(Code::KeyMismatch);
            }
            secret = older;
            recipient = Some(derived);
        }
        let recipient = recipient.ok_or(Code::Internal)?;
        Ok(Reading::Linked { epoch: entry.epoch, secret, recipient })
    }

    /// The held key of the scope's current epoch, which seals authenticated: listed with its own key id, as the reader requires, and held by
    /// a live source.
    fn writer<'a>(&'a self, chain: &'a Chain, scope: &str, now: u64) -> Result<(&'a EpochEntry, &'a Held)> {
        let entry = current_epoch(chain, scope, now)?;
        let held = self
            .held
            .iter()
            .find(|held| held.scope.scope == scope && held.scope.epoch == entry.epoch && listed(chain, held).is_some() && held.usable(chain, now))
            .ok_or(Code::ScopeNotGranted)?;
        Ok((entry, held))
    }

    /// Opens a record's or blob's envelope as the person's Sylo reads one at `now`: expecting `scope` and the context its own request gives,
    /// from an epoch its pinned last head lists, authenticated (backend API spec, rules 32 and 34).
    ///
    /// # Errors
    /// Rule 48's codes for the envelope; [`Code::WrongRecipient`] when no held secret is of an epoch of `scope` with the header's key id; then
    /// the crypto objects spec's rule 41, authentication required.
    pub fn open(&self, chain: &Chain, scope: &str, ctx: &Map, envelope: &[u8], now: u64) -> Result<Opened> {
        refuse_pod(scope)?;
        let header = Header::decode(envelope)?;
        let held = self.reader(chain, scope, &header, now)?;
        envelope::open_with(held.recipient(), header.kem.into(), ctx, Authentication::Required, envelope)
    }

    /// The secret of `epoch` of `scope` as a reader would open with it: held, or reached through epoch links (crypto objects spec, rule 292),
    /// for the vectors' `open_epoch_link`.
    ///
    /// # Errors
    /// [`Code::WrongRecipient`] for an epoch the last head doesn't list, then as [`Keyring::held_for`].
    #[cfg(feature = "test-inputs")]
    pub fn reach(&self, chain: &Chain, scope: &str, epoch: u32, now: u64) -> Result<Secret<32>> {
        let entry = chain.epoch_entry(scope, epoch).ok_or(Code::WrongRecipient)?;
        let kid = key_id(KeyAlg::Kem(entry.kem), &entry.pk)?;
        Secret::copy_from(self.held_for(chain, scope, entry.kem, &kid, now)?.secret().expose())
    }

    /// Seals `plaintext` authenticated to the scope's current epoch, with that epoch's released secret: what the backend stores.
    ///
    /// # Errors
    /// As [`current_epoch`]; [`Code::ScopeNotGranted`] when no secret of the current epoch is held, so the item waits sealed with
    /// [`seal_to_current`]; then as [`envelope::seal`].
    pub fn seal(&self, chain: &Chain, scope: &str, ctx: &Map, plaintext: &[u8], now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        refuse_pod(scope)?;
        let (entry, held) = self.writer(chain, scope, now)?;
        envelope::seal(entry.kem.into(), &entry.pk, ctx, plaintext, Some(held.recipient.auth_key()), random)
    }

    /// Re-wraps an envelope it can open into the scope's current epoch (backend API spec, rule 53), keeping its context, authentication and
    /// payload. `None` when it is in the current epoch already.
    ///
    /// # Errors
    /// As [`Keyring::open`], authentication required, then as [`Keyring::seal`] for the current epoch, then the crypto objects spec's rule 40.
    pub fn rewrap(&self, chain: &Chain, scope: &str, ctx: &Map, envelope: &[u8], now: u64, random: &mut dyn Random) -> Result<Option<Vec<u8>>> {
        refuse_pod(scope)?;
        let header = Header::decode(envelope)?;
        let from = self.reader(chain, scope, &header, now)?;
        // Refused before the current-epoch shortcut, so an unauthenticated envelope never reads as one already in place.
        if !header.auth {
            return Err(Code::NotAuthenticated);
        }
        let (entry, to) = self.writer(chain, scope, now)?;
        if from.epoch() >= entry.epoch {
            return Ok(None);
        }
        let auth_key = header.auth.then(|| to.recipient.auth_key().expose());
        let target = RewrapTo { kem: entry.kem.into(), public: &entry.pk, auth_key };
        // Your Sylo re-wraps only what it reads (backend API spec, rules 34 and 53), and it reads only authenticated envelopes.
        envelope::rewrap(from.secret().expose(), header.kem.into(), ctx, Authentication::Required, envelope, target, random).map(Some)
    }

    /// Wraps a backup's content key again to the box's restore key (crypto objects spec, rule 235), with the secret of the `workspace` epoch
    /// its header names, held by a live source: `backup` is the id this Sylo's own record of the newest backup names. The content key never
    /// leaves the core.
    ///
    /// # Errors
    /// Rule 235's codes, in its order: [`Code::WrongRecipient`] too when no live source holds that epoch's secret, as a restore with no
    /// device online waits for one.
    pub fn rewrap_backup(
        &self,
        chain: &Chain,
        header: &[u8],
        backup: &[u8; BACKUP_ID_LEN],
        to: RestoreTarget<'_>,
        now: u64,
        random: &mut dyn Random,
    ) -> Result<Vec<u8>> {
        let (named, kem, kid) = backup::backup_of(header)?;
        if named != *backup {
            return Err(Code::WrongBackup);
        }
        let held = self.held_for(chain, backup::SCOPE, kem, &kid, now)?;
        backup::rewrap(held.secret().expose(), kem.into(), &backup::context()?, header, backup, to, random)
    }

    /// Cuts a recording's part that is too long for one call of the core into another of the same call (crypto objects spec, rule 173), with the
    /// `conversation` secret its header names, held by a live source, and seals that one to the scope's current epoch.
    ///
    /// # Errors
    /// Rule 173's codes, with [`Code::WrongRecipient`] too when no live source holds that epoch's secret; [`current_epoch`]'s.
    pub fn cut_part(&self, chain: &Chain, call: &str, cut: &recording::Cut<'_>, now: u64, random: &mut dyn Random) -> Result<CutPart> {
        let (kem, kid) = recording::recipient_of(cut.head)?;
        let held = self.held_for(chain, recording::SCOPE, kem, &kid, now)?;
        let to = current_epoch(chain, recording::SCOPE, now)?;
        recording::cut_part(held.secret().expose(), kem.into(), call, cut, (to.kem.into(), &to.pk), random)
    }

    /// The next piece of a package's part opened with the `core` secrets held (crypto objects spec, rule 288), the part with the secret of the
    /// epoch its own header names: what the home runtime or the cloud's object imports under a live intent, one piece at a time.
    ///
    /// # Errors
    /// As [`crate::home::package::PackageOpening::part`], with [`Keyring::open`]'s codes for a part whose epoch no held secret is of.
    pub fn open_package_part(
        &self,
        chain: &Chain,
        opening: &mut crate::home::package::PackageOpening,
        index: u64,
        bytes: &[u8],
        now: u64,
    ) -> Result<crate::home::package::Piece> {
        opening.part(index, bytes, &|header, ctx| {
            let (kem, kid) = header.recipient()?;
            let held = self.held_for(chain, crate::home::package::SCOPE, kem, &kid, now)?;
            header.opener(held.secret().expose(), kem.into(), ctx)
        })
    }

    /// A login filled from its pod copy (rule 301): the stored copy opened with the held secret of the `logins` epoch its header names, requiring
    /// authentication and its record context, checked against the chain's account and the request as [`pod::fill_of`] says, and sealed in base
    /// mode to the request's fill key as a `login` fill (rule 126) with the copy's item as `item`. Gives the seal alone: the copy and the password
    /// are wiped before it returns, and no other operation gives a copy's contents.
    ///
    /// # Errors
    /// [`pod::prepare`]'s; rule 48's codes for the seal's header; [`Code::WrongRecipient`] when no held secret is of the epoch it names (the
    /// scope isn't held under a live intent); then rule 41, authentication required; then [`pod::fill_of`]'s; then `invalid_key` for a fill key
    /// that can't be sealed to.
    pub fn seal_pod_fill(&self, chain: &Chain, stored: &pod::Stored<'_>, request: &pod::Request<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
        let checked = pod::prepare(stored, request)?;
        let header = Header::decode(stored.sealed)?;
        let held = self.reader(chain, pod::SCOPE, &header, request.now)?;
        let opened =
            envelope::open_with(held.recipient(), header.kem.into(), &pod::context(stored.item, stored.version)?, Authentication::Required, stored.sealed)?;
        let encoded = pod::fill_of(chain.account(), stored, request, &checked, &opened.plaintext)?;
        crate::fill::seal_encoded(&checked, request.fill, &encoded, random)
    }

    /// A login made for one sign-up (rule 361): the checks of rule 301's first step and the top-level page on the frame's login site, then the
    /// secret of the `logins` epoch that is current at the request's `now`, held under a live intent (never an older one), the request not run
    /// out, and the item's id and the password drawn from `random`. Gives the copy sealed authenticated to that epoch (rule 360), the item and
    /// the domains it is filed under, and the `login` fill of that copy sealed in base mode to the request's fill key. The password is in
    /// those two seals alone and is wiped before this returns.
    ///
    /// # Errors
    /// [`pod::check_make`]'s; [`Code::NoCurrentEpoch`] and [`Code::UnknownKem`] as [`current_epoch`]; [`Code::WrongRecipient`] when no live source
    /// holds the secret of that epoch; [`Code::Expired`]; [`Code::InvalidObject`] for a `username` that isn't a vault item's text; then
    /// `invalid_key` for a fill key that can't be sealed to.
    pub fn make_pod_login(&self, chain: &Chain, request: &pod::Request<'_>, username: Option<&str>, random: &mut dyn Random) -> Result<pod::MadeLogin> {
        let checked = pod::check_make(request)?;
        let entry = current_epoch(chain, pod::SCOPE, request.now)?;
        let kid = key_id(KeyAlg::Kem(entry.kem), &entry.pk)?;
        let held = self.held_for(chain, pod::SCOPE, entry.kem, &kid, request.now)?;
        let fresh = pod::fresh(chain.account(), &checked, request, username, random)?;
        let copy = pod::seal(entry.kem.into(), &entry.pk, held.recipient().auth_key(), &fresh.item, 1, &fresh.copy, random)?;
        let sealed = crate::fill::seal_encoded(&checked, request.fill, &fresh.fill, random)?;
        Ok(pod::MadeLogin { item: fresh.item.clone(), domains: fresh.domains.clone(), copy, sealed })
    }

    /// Signs and seals a peer item as the person's own Sylo sends one (crypto objects spec, rules 352 and 354): with the secret of the
    /// `peers` epoch of its account's own newest card, held under a live sub-intent. `own` is that card, checked here against the chain
    /// (rule 347) and against the secret itself, whose peer signing key must be the card's `spk`; `to` is the receiver's card, which the
    /// caller has checked against its pin for the receiver. It never falls back to an older epoch it still holds. Gives the envelope, and the
    /// signed item inside it for the sender to keep.
    ///
    /// # Errors
    /// Rule 347's codes for `own`; [`Code::WrongAccount`] for an item that isn't from the chain's account; [`Code::ScopeNotGranted`] when
    /// no live source holds the secret of the card's epoch; [`Code::KeyMismatch`] for a card whose `spk` that secret doesn't give; then as
    /// [`peers::seal_item`].
    pub fn seal_peer_item(&self, chain: &Chain, own: &[u8], item: &peers::Item<'_>, to: &[u8], now: u64, random: &mut dyn Random) -> Result<peers::SealedItem> {
        let held = self.peer_signer(chain, own, item, now)?;
        peers::seal_item(held.secret.expose(), held.scope.epoch, item, to, random)
    }

    /// [`Keyring::seal_peer_item`] with the envelope's file key and HPKE's ephemeral seed given, as the vectors give them. Tests only.
    ///
    /// # Errors
    /// As [`Keyring::seal_peer_item`].
    #[cfg(feature = "test-inputs")]
    pub fn seal_peer_item_with(
        &self,
        chain: &Chain,
        own: &[u8],
        item: &peers::Item<'_>,
        to: &[u8],
        now: u64,
        seeds: (&[u8], &[u8]),
    ) -> Result<peers::SealedItem> {
        struct Unused;
        impl Random for Unused {
            fn fill(&mut self, _: &mut [u8]) -> Result<()> {
                Err(Code::Internal)
            }
        }
        let held = self.peer_signer(chain, own, item, now)?;
        peers::seal_item_with(held.secret.expose(), held.scope.epoch, item, to, seeds.0, seeds.1, &mut Unused)
    }

    /// The held secret a peer item is signed with: of the `peers` epoch of the account's own newest card, which the chain and the secret
    /// both agree with.
    fn peer_signer(&self, chain: &Chain, own: &[u8], item: &peers::Item<'_>, now: u64) -> Result<&Held> {
        let card = peers::verify_own_card(chain, own)?;
        if item.from != chain.account() {
            return Err(Code::WrongAccount);
        }
        let held = self
            .held
            .iter()
            .find(|held| held.scope.scope == PEERS_SCOPE && held.scope.epoch == card.epoch && listed(chain, held).is_some() && held.usable(chain, now))
            .ok_or(Code::ScopeNotGranted)?;
        if peers::peer_signing(held.secret.expose())?.public()? != card.spk {
            return Err(Code::KeyMismatch);
        }
        Ok(held)
    }

    /// Opens and checks a peer item as the person's own Sylo reads one (crypto objects spec, rule 353): with the held secret of the
    /// `peers` epoch the envelope's header names, an epoch the pinned last head lists or one a rotation's link reaches (rules 292 and
    /// 339), under a live sub-intent.
    ///
    /// # Errors
    /// Rule 48's codes for the envelope; [`Code::WrongAccount`] for an opening that isn't the chain's account's; [`Code::WrongRecipient`]
    /// when no held secret is of an epoch of `peers` with the header's key id; then as [`peers::open_item`].
    pub fn open_peer_item(&self, chain: &Chain, envelope: &[u8], opening: &peers::Opening<'_>) -> Result<peers::OpenedItem> {
        if opening.account != chain.account() {
            return Err(Code::WrongAccount);
        }
        // The sender's cards first, as `peers::open_item` has them: a card that isn't the sender's is told before a key that isn't held.
        let cards = peers::sender_cards(opening)?;
        let header = Header::decode(envelope)?;
        let held = self.reader(chain, PEERS_SCOPE, &header, opening.now)?;
        peers::open_item_with(held.recipient(), envelope, opening, &cards)
    }

    /// Seals what waits again, authenticated (backend API spec, rule 34; crypto objects spec, rule 62): opens an unauthenticated envelope of
    /// `scope`, expecting `ctx`, with the held secret of its epoch, and seals its plaintext authenticated to the scope's current epoch, as
    /// [`Keyring::seal`] does. The plaintext never leaves the core. Nothing here tells an envelope the object sealed with [`seal_to_current`]
    /// and kept in its own storage from one sealed by anyone else holding the bundle: the caller passes only what it recorded itself.
    ///
    /// # Errors
    /// Rule 48's codes for the envelope; [`Code::Internal`] for an authenticated one, which doesn't wait; as [`Keyring::open`] for its epoch,
    /// and as [`Keyring::seal`] for the current one, both checked before anything is opened; then rule 41, authentication optional.
    pub fn seal_waiting(&self, chain: &Chain, scope: &str, ctx: &Map, envelope: &[u8], now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        refuse_pod(scope)?;
        let header = Header::decode(envelope)?;
        if header.auth {
            return Err(Code::Internal);
        }
        let from = self.reader(chain, scope, &header, now)?;
        let (entry, to) = self.writer(chain, scope, now)?;
        let opened = envelope::open_with(from.recipient(), header.kem.into(), ctx, Authentication::Optional, envelope)?;
        envelope::seal(entry.kem.into(), &entry.pk, ctx, &opened.plaintext, Some(to.recipient.auth_key()), random)
    }
}

/// Rule 301: a pod copy's scope `logins` is opened and sealed by `seal_pod_fill` alone, so no general read, write or re-wrap serves it, and the
/// copy's plaintext reaches no caller. Rules 344 and 345: nothing is stored sealed to `peers`, whose recipient's authentication key is never
/// used, so a peer item is made and opened by `seal_peer_item` and `open_peer_item` alone, with every check of rules 352 and 353. Rule 371:
/// a person's Sylo never holds a secret of `talk-box`.
fn refuse_pod(scope: &str) -> Result<()> {
    if own_calls_only(scope) { Err(Code::Internal) } else { Ok(()) }
}

/// The pinned last head's entry for a held secret's epoch, when it lists one with the same key id.
fn listed<'a>(chain: &'a Chain, held: &Held) -> Option<&'a EpochEntry> {
    chain
        .epoch_entry(&held.scope.scope, held.scope.epoch)
        .filter(|entry| key_id(KeyAlg::Kem(entry.kem), &entry.pk).is_ok_and(|kid| kid == *held.recipient.kid()))
}
