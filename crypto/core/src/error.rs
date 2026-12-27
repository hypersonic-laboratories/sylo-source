//! The refusal codes of the crypto objects spec and of the other specs' core operations (backend API, key release, hub, people), and the one
//! code that isn't a refusal.

use core::fmt;

/// Why an operation refused its input. Each code is the `snake_case` name its spec's error table gives it ([`Code::as_str`]); when several
/// could apply, every operation reports the first in the order its rule lists.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Code {
    /// An input is longer than its limit.
    TooLarge,
    /// Not one complete value of the CBOR profile, or not a map.
    Malformed,
    /// An over-long head, or map keys out of order or repeated.
    NonCanonical,
    /// `v` missing or not 1.
    UnsupportedVersion,
    /// `type` missing or not the type expected.
    WrongType,
    /// A KEM id this implementation doesn't implement.
    UnknownKem,
    /// A member missing, unlisted, of the wrong type or outside its limits.
    InvalidObject,
    /// A critical extension the reader doesn't know.
    UnknownCriticalExtension,
    /// A head out of place in its chain, or a receipt out of place in its own.
    ChainBroken,
    /// A public key that isn't valid, or that can't be sealed to.
    InvalidKey,
    /// The signature doesn't verify.
    BadSignature,
    /// A scope epoch's entry changed, or a dropped or older epoch came back.
    EpochKeyChanged,
    /// A production verifier met a dev device.
    DevDevice,
    /// Another account's chain or object.
    WrongAccount,
    /// The chain ends before the pinned head.
    StaleBundle,
    /// The chain's head at the pinned `seq` isn't the pinned head.
    BundleFork,
    /// The object names a head the verifier's chain doesn't hold.
    UnknownBundleHead,
    /// The signing key isn't one the verifier takes.
    UnknownKey,
    /// A background key signed what only a presence key may sign.
    WrongKeyRole,
    /// Before `nbf`, beyond the skew.
    NotYetValid,
    /// At or after `exp`.
    Expired,
    /// A renewal checked without the intent it renews, or that doesn't match it or widens it.
    WrongParent,
    /// Addressed to another activation, or the wrong kind of intent for the operation.
    WrongAudience,
    /// A connection proof for another connection.
    WrongChallenge,
    /// A receipt or an activation request for another intent.
    WrongIntent,
    /// A request proof or activation request for another request.
    WrongRequest,
    /// An intent, the root of a renewal, or their routine or task, that a device cancelled.
    Cancelled,
    /// The envelope is sealed to another key or KEM, or to an epoch the reader doesn't take.
    WrongRecipient,
    /// The context isn't the one expected.
    WrongContext,
    /// Authentication required, and the envelope isn't authenticated.
    NotAuthenticated,
    /// A re-wrap given an authentication key for an unauthenticated envelope, or none for an authenticated one.
    AuthMismatch,
    /// The wrap or a chunk doesn't open, or the payload isn't the one the wrap hashes.
    OpenFailed,
    /// A released key the intent or receipt doesn't name.
    ScopeNotGranted,
    /// A released secret or an unwrapped ARK doesn't match the bundle; a peer card whose keys aren't its epoch's (rule 347), or a line
    /// statement's members that name another key than their signer's (rule 357).
    KeyMismatch,
    /// The approval names another action, or the action isn't the command's.
    WrongAction,
    /// The action belongs to another run.
    WrongRun,
    /// The approval was already used `count` times, or may have been before the handler's storage began.
    ApprovalUsedUp,
    /// Not 24 recovery words.
    WrongWordCount,
    /// A recovery word not in the list.
    UnknownWord,
    /// The recovery words' checksum doesn't match.
    BadChecksum,
    /// A service request's header missing, repeated or malformed (backend API spec, rule 15).
    ServiceAuthMalformed,
    /// No service key by that name (backend API spec, rule 15).
    UnknownServiceKey,
    /// A request's time is more than 60 seconds from now (backend API spec, rule 15).
    StaleRequest,
    /// The request's nonce was accepted before (backend API spec, rule 15).
    ReplayedRequest,
    /// A restore hand-off that isn't for the pending request, or that no restore key of the build signed (backend API spec, rule 41).
    HandoffRefused,
    /// The served Unlock Log ends before the log pin (backend API spec, rule 72).
    LogStale,
    /// The served Unlock Log differs from the log pin, a kept hash or a carried log pin (backend API spec, rule 72).
    LogFork,
    /// The served Unlock Log's entries don't form a chain (backend API spec, rule 72).
    LogBroken,
    /// No current `core` epoch the backend can seal an Unlock Log entry to (backend API spec, rule 59).
    LogUnavailable,
    /// The scope has no current epoch (crypto objects spec, rule 24), so a writer has nothing to seal to and writes nothing.
    NoCurrentEpoch,
    /// A head would take the chain past the scopes or known keys it may list over its life (crypto objects spec, rule 65).
    ChainTooLarge,
    /// A device-change statement for another place in the chain, or a head whose devices don't change as its statement says (crypto objects
    /// spec, rule 115).
    ChangeMismatch,
    /// A place token that isn't the edge's, or is more than two minutes from now (backend API spec, rule 141).
    PlaceRefused,
    /// The other side's pairing share isn't 32 bytes, doesn't decode, or gives the identity (crypto objects spec, rule 106).
    InvalidShare,
    /// A pairing box of another pairing, or of the other step (crypto objects spec, rule 108).
    WrongPairing,
    /// An offer that doesn't open: the two sides took different codes, or a share that wasn't the other side's (crypto objects spec, rule 108).
    #[expect(clippy::enum_variant_names, reason = "the spec's own name for the code, wrong_code")]
    WrongCode,
    /// An offered device the chain already lists, or a transfer whose head or grant isn't for the device or session key offered (crypto
    /// objects spec, rules 110 and 112).
    WrongDevice,
    /// A head that carries no vault security version, or a lower one, after a head that carried one (crypto objects spec, rule 120).
    VaultDowngrade,
    /// A vault security version above the highest this implementation knows (crypto objects spec, rule 120).
    VaultUnsupported,
    /// A vault item that names another record, kind or version than the one it is sealed as (crypto objects spec, rule 123).
    WrongItem,
    /// A version of a vault record older than one the device met (crypto objects spec, rule 123).
    StaleItem,
    /// A fill that names another fill key or fill than its context (crypto objects spec, rule 128).
    WrongFill,
    /// A fill for another frame's origin, or for another top-level page (crypto objects spec, rule 128); a passkey assertion made for another
    /// origin, top origin or relying party than the environment's key page (rule 249).
    WrongOrigin,
    /// A passkey assertion without user presence or user verification (crypto objects spec, rule 249).
    NotVerified,
    /// A web entry's `until` out of bounds, a web entry changed in place, kept or renewed at or after its `until`, or listed again once
    /// dropped (crypto objects spec, rule 251).
    WrongUntil,
    /// A head dropping a web entry without a new epoch of each scope it could hold (crypto objects spec, rule 257).
    RotationMissing,
    /// A login for a field other than a password's, or a code for a field other than a code's (crypto objects spec, rule 128).
    WrongKind,
    /// A card item with a member for the card's code (crypto objects spec, rule 149).
    #[expect(clippy::enum_variant_names, reason = "the spec's own name for the code, card_code")]
    CardCode,
    /// A recogniser other than the one the approval names, or for another host (crypto objects spec, rule 158).
    WrongRecogniser,
    /// A paused request to any address but `https://` and the approval's host (crypto objects spec, rules 158 and 159).
    WrongHost,
    /// An amount or currency other than the approval's, or none where the recogniser says (crypto objects spec, rules 158 and 159).
    WrongAmount,
    /// A card other than the one the approval names (crypto objects spec, rule 158).
    WrongCard,
    /// A processor's answer that isn't one (crypto objects spec, rule 160).
    BadAnswer,
    /// An answer that, rewritten, still holds the card's number (crypto objects spec, rule 160).
    AnswerHoldsCard,
    /// A host that is a public suffix, and so of no registrable domain (crypto objects spec, rule 180).
    PublicSuffix,
    /// A key URI or key that isn't one, a parameter twice, a bad escape or UTF-8, or no secret of 10 to 128 bytes in base32 (crypto objects
    /// spec, rule 175).
    InvalidOtp,
    /// A key URI for codes of another kind than time-based, or of another hash, length or period than a seed takes (crypto objects spec, rule
    /// 175).
    UnsupportedOtp,
    /// An origin the login or seed already takes in (crypto objects spec, rule 182).
    AlreadyAllowed,
    /// A login that doesn't say `own` in its `ext.fills`, asked to be sealed for the pod (crypto objects spec, rule 300).
    NotOwn,
    /// A page, or a top-level page, whose host one of the person's own never-fill items names, asked to be filled from a pod copy (crypto
    /// objects spec, rule 301).
    NeverFill,
    /// A pod copy without `ext.made` of `pod`, asked to be adopted into the Vault (crypto objects spec, rule 362).
    NotMade,
    /// A voice consent for another recording or another passage (crypto objects spec, rule 165).
    WrongTake,
    /// A routine's allowances object other than the one its intent names, or one beside an intent that names none (crypto objects spec,
    /// rule 218).
    WrongAllow,
    /// A sealed segment of another part than its header's (crypto objects spec, rule 173).
    WrongPart,
    /// A sealed segment out of its place in its part: moved, repeated, or after one left out (crypto objects spec, rules 173 and 236).
    OutOfOrder,
    /// A header of another backup than the one meant, a backup's own header other than the one wrapped again for the box, or a segment of
    /// another backup (crypto objects spec, rules 235 and 236).
    WrongBackup,
    /// A backup whose bytes end before its last segment does (crypto objects spec, rule 236).
    Truncated,
    /// A head for another environment than the reader's (the hub spec, rule 6).
    WrongEnv,
    /// A head older than the newest the reader accepted (the hub spec, rule 6).
    RolledBack,
    /// An index that breaks the hub spec's rule 9.
    InvalidIndex,
    /// An entry that breaks the hub spec's rules 10 to 13.
    InvalidEntry,
    /// An entry whose body the index withdraws (the hub spec, rule 14).
    Withdrawn,
    /// A head whose home changes without a home statement, or carries one when it doesn't, a home moved straight to another device, or a
    /// statement for another place in the chain or another change (rule 267).
    HomeMismatch,
    /// A ticket, tunnel proof, receipt or manifest checked against a chain whose head names no home, or a move to the cloud of a Sylo that
    /// isn't on a computer (rules 269 to 284).
    NotHome,
    /// A move to a computer of a Sylo that already lives on one (rule 279).
    AlreadyHome,
    /// A ticket older than the newest the verifier took for the account (rule 269).
    OldTicket,
    /// A manifest for another purpose or move, an activation's manifest not for a move, or a part whose length or hash isn't the manifest's
    /// (rule 283).
    WrongPackage,
    /// A one-turn intent the home runtime took before, or a move statement taken before (rules 277 and 279).
    AlreadyUsed,
    /// A Sylo that answers outside a home channel, with an activation of its own, while the last head is a home head (rule 284).
    HomeOnly,
    /// A head that carries `recovery`, names another `wrap` under a committed recovery key, or rotates, without the trusted statement that act
    /// needs, or a plain head past its epoch caps (rules 334 and 335).
    StatementMissing,
    /// A head signed by an identity a rotation of the chain replaced (rules 65 and 338), or a peer card signed by one (rules 347 and 350).
    OldIdentity,
    /// A released secret of an epoch older than its scope's rotation epoch (rules 74 and 339), or a card, or a peer item's signing epoch,
    /// older than the `peers` rotation epoch (rules 347, 350 and 353).
    RotatedEpoch,
    /// A peer item signed under an epoch that is neither the sender's newest card's nor the card before it within its 15 minutes (rules 353
    /// and 354).
    StaleSenderKey,
    /// A peer item whose `from`, `to`, `id`, `at` or `exp` is not its envelope's context's (rule 353).
    ItemMismatch,
    /// Another line statement 0 than the pin names, another statement at the number it names, a pin that says of its statement what the
    /// statement doesn't, or a pin that names another of either than the pin held (rules 349 and 350).
    ContactMismatch,
    /// A card of a lower epoch than the pinned one, under the same identity (rule 350); a talk card older than the one the reader holds, or
    /// of another count of rotations than the chain's or the line's (rule 376).
    StaleCard,
    /// A talk card with the number of the one the reader holds and other bytes (rule 376).
    CardConflict,
    /// The talk card the reader itself holds of a contact doesn't decode, or isn't that contact's, while the line and the card served passed
    /// (rule 376).
    HeldBroken,
    /// An object of another chat, epoch, sender or message than the one asked for, or one whose people don't make its chat's name (rules 378
    /// to 382).
    WrongChat,
    /// A card entry that doesn't follow the one before it, or carries a card again for neither of the two reasons to (rule 381).
    EntryBroken,
    /// A message past the last one its card signed, or one that isn't among those the card's cut is of (rule 381).
    CardVoid,
    /// A member entry its signer may not sign at that place in a group's log (rule 385).
    NotAllowed,
    /// An invite that would make a group's members and invited accounts more than 20 (rule 385).
    GroupFull,
    /// A group's name, or a member's own, whose hash isn't the `named` or `me` of the newest entry it goes with (rule 387).
    WrongName,
    /// A contact pin signed before a rotation of the reader's own account, or behind the one the reader holds (rule 349).
    StalePin,
    /// No statement 0 served, a line that doesn't go on from number 1, or one that doesn't reach the pinned statement (rule 350); no
    /// statement at all, or a new first statement whose `at` is not after the held one's (rule 358).
    StaleLine,
    /// A line statement that doesn't follow the one before it: its number, its `prev`, or what its step may change (rule 356); a line
    /// that doesn't begin at number 0, or the held line's own statement 0 sent again (rule 358).
    LineBroken,
    /// A line statement that says something the account's own chain doesn't, a line that skips a head or lags the chain, or a new first
    /// statement with statements after it (rule 358); a head made on a line that neither changes the trusted set nor rotates, or a
    /// statement that isn't the one its act asked for (rule 357).
    LineMismatch,
    /// An invite's secret, id or account id of the wrong size (the people spec, rules 27 and 29).
    MalformedInvite,
    /// A join proof that isn't 32 bytes or doesn't verify (the people spec, rule 29).
    BadJoinProof,
    /// An account id or an identity key that isn't 32 bytes (the people spec, rule 33).
    MalformedInput,
    /// A contact card or a box not of its shape, or a key, an id or an `n` of the wrong size (the people spec, rules 55 and 56).
    MalformedCard,
    /// A box that doesn't open under the contact key with what it was given, or whose card names another `from`, `to` or `rev` (the
    /// people spec, rule 56).
    BadContactCard,
    /// A picture, a contact photo or a photo box not of its shape, or a key, an id or an `n` of the wrong size (the people spec, rules 61
    /// and 62).
    MalformedPhoto,
    /// A photo box that doesn't open under the contact key with what it was given, or whose photo names another `from`, `to` or `rev` (the
    /// people spec, rule 62).
    BadContactPhoto,
    /// A kind that isn't one of the items with words (the people spec, rule 64).
    UnknownItemKind,
    /// An item's body that isn't canonical CBOR, or whose members or text are not as the people spec's rule 64 says.
    MalformedItemBody,
    /// A server proof of the other `use` (crypto objects spec, rule 364).
    WrongUse,
    /// A server proof signed by another key than the one the instance's server names (crypto objects spec, rule 364).
    ServerChanged,
    /// A head whose `!server` isn't the genesis's (crypto objects spec, rule 65's step 15).
    ServerMoved,
    /// A chain, pairing offer, transfer's head or kept record of another server than the instance's, or of one where it has none, or of none
    /// where it has one (crypto objects spec, rule 367).
    WrongServer,
    /// A seal to an activation, or an object naming one, from an activation's bytes on an instance holding a marked device (crypto objects
    /// spec, rule 369).
    UnprovenActivation,
    /// A seal to an activation, or an object naming one, by a device the core marked since its record was last sealed (crypto objects spec,
    /// rule 369).
    RecordUnsealed,
    /// A connection's proof naming an activation the connection proved before its latest (crypto objects spec, rule 364): a connection's
    /// proofs move forward.
    SupersededActivation,
    /// Not a refusal: the caller broke this API's contract, or the core met a state its own checks rule out. Never a spec's code.
    Internal,
}

impl Code {
    /// The code as its spec's error table writes it.
    #[expect(clippy::too_many_lines, reason = "one arm for each code of the two specs' tables, in the enum's order")]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::TooLarge => "too_large",
            Self::Malformed => "malformed",
            Self::NonCanonical => "non_canonical",
            Self::UnsupportedVersion => "unsupported_version",
            Self::WrongType => "wrong_type",
            Self::UnknownKem => "unknown_kem",
            Self::InvalidObject => "invalid_object",
            Self::UnknownCriticalExtension => "unknown_critical_extension",
            Self::ChainBroken => "chain_broken",
            Self::InvalidKey => "invalid_key",
            Self::BadSignature => "bad_signature",
            Self::EpochKeyChanged => "epoch_key_changed",
            Self::DevDevice => "dev_device",
            Self::WrongAccount => "wrong_account",
            Self::StaleBundle => "stale_bundle",
            Self::BundleFork => "bundle_fork",
            Self::UnknownBundleHead => "unknown_bundle_head",
            Self::UnknownKey => "unknown_key",
            Self::WrongKeyRole => "wrong_key_role",
            Self::NotYetValid => "not_yet_valid",
            Self::Expired => "expired",
            Self::WrongParent => "wrong_parent",
            Self::WrongAudience => "wrong_audience",
            Self::WrongChallenge => "wrong_challenge",
            Self::WrongIntent => "wrong_intent",
            Self::WrongRequest => "wrong_request",
            Self::Cancelled => "cancelled",
            Self::WrongRecipient => "wrong_recipient",
            Self::WrongContext => "wrong_context",
            Self::NotAuthenticated => "not_authenticated",
            Self::AuthMismatch => "auth_mismatch",
            Self::OpenFailed => "open_failed",
            Self::ScopeNotGranted => "scope_not_granted",
            Self::KeyMismatch => "key_mismatch",
            Self::WrongAction => "wrong_action",
            Self::WrongRun => "wrong_run",
            Self::ApprovalUsedUp => "approval_used_up",
            Self::WrongWordCount => "wrong_word_count",
            Self::UnknownWord => "unknown_word",
            Self::BadChecksum => "bad_checksum",
            Self::ServiceAuthMalformed => "service_auth_malformed",
            Self::UnknownServiceKey => "unknown_service_key",
            Self::StaleRequest => "stale_request",
            Self::ReplayedRequest => "replayed_request",
            Self::HandoffRefused => "handoff_refused",
            Self::LogStale => "log_stale",
            Self::LogFork => "log_fork",
            Self::LogBroken => "log_broken",
            Self::LogUnavailable => "log_unavailable",
            Self::NoCurrentEpoch => "no_current_epoch",
            Self::ChainTooLarge => "chain_too_large",
            Self::ChangeMismatch => "change_mismatch",
            Self::PlaceRefused => "place_refused",
            Self::InvalidShare => "invalid_share",
            Self::WrongPairing => "wrong_pairing",
            Self::WrongCode => "wrong_code",
            Self::WrongDevice => "wrong_device",
            Self::VaultDowngrade => "vault_downgrade",
            Self::VaultUnsupported => "vault_unsupported",
            Self::WrongItem => "wrong_item",
            Self::StaleItem => "stale_item",
            Self::WrongFill => "wrong_fill",
            Self::WrongOrigin => "wrong_origin",
            Self::NotVerified => "not_verified",
            Self::WrongUntil => "wrong_until",
            Self::RotationMissing => "rotation_missing",
            Self::WrongKind => "wrong_kind",
            Self::CardCode => "card_code",
            Self::WrongRecogniser => "wrong_recogniser",
            Self::WrongHost => "wrong_host",
            Self::WrongAmount => "wrong_amount",
            Self::WrongCard => "wrong_card",
            Self::BadAnswer => "bad_answer",
            Self::AnswerHoldsCard => "answer_holds_card",
            Self::PublicSuffix => "public_suffix",
            Self::InvalidOtp => "invalid_otp",
            Self::UnsupportedOtp => "unsupported_otp",
            Self::AlreadyAllowed => "already_allowed",
            Self::NotOwn => "not_own",
            Self::NeverFill => "never_fill",
            Self::NotMade => "not_made",
            Self::WrongTake => "wrong_take",
            Self::WrongAllow => "wrong_allow",
            Self::WrongPart => "wrong_part",
            Self::OutOfOrder => "out_of_order",
            Self::WrongBackup => "wrong_backup",
            Self::Truncated => "truncated",
            Self::WrongEnv => "wrong_env",
            Self::RolledBack => "rolled_back",
            Self::InvalidIndex => "invalid_index",
            Self::InvalidEntry => "invalid_entry",
            Self::Withdrawn => "withdrawn",
            Self::HomeMismatch => "home_mismatch",
            Self::NotHome => "not_home",
            Self::AlreadyHome => "already_home",
            Self::OldTicket => "old_ticket",
            Self::WrongPackage => "wrong_package",
            Self::AlreadyUsed => "already_used",
            Self::HomeOnly => "home_only",
            Self::StatementMissing => "statement_missing",
            Self::OldIdentity => "old_identity",
            Self::RotatedEpoch => "rotated_epoch",
            Self::StaleSenderKey => "stale_sender_key",
            Self::ItemMismatch => "item_mismatch",
            Self::ContactMismatch => "contact_mismatch",
            Self::StaleCard => "stale_card",
            Self::CardConflict => "card_conflict",
            Self::HeldBroken => "held_broken",
            Self::WrongChat => "wrong_chat",
            Self::EntryBroken => "entry_broken",
            Self::CardVoid => "card_void",
            Self::NotAllowed => "not_allowed",
            Self::GroupFull => "group_full",
            Self::WrongName => "wrong_name",
            Self::StalePin => "stale_pin",
            Self::StaleLine => "stale_line",
            Self::LineBroken => "line_broken",
            Self::LineMismatch => "line_mismatch",
            Self::MalformedInvite => "malformed_invite",
            Self::BadJoinProof => "bad_join_proof",
            Self::MalformedInput => "malformed_input",
            Self::MalformedCard => "malformed_card",
            Self::BadContactCard => "bad_contact_card",
            Self::MalformedPhoto => "malformed_photo",
            Self::BadContactPhoto => "bad_contact_photo",
            Self::UnknownItemKind => "unknown_item_kind",
            Self::MalformedItemBody => "malformed_item_body",
            Self::WrongUse => "wrong_use",
            Self::ServerChanged => "server_changed",
            Self::ServerMoved => "server_moved",
            Self::WrongServer => "wrong_server",
            Self::UnprovenActivation => "unproven_activation",
            Self::RecordUnsealed => "record_unsealed",
            Self::SupersededActivation => "superseded_activation",
            Self::Internal => "internal",
        }
    }

    /// Every code, in the order of the enum: the specs' tables, then [`Code::Internal`].
    pub const ALL: [Self; 135] = [
        Self::TooLarge,
        Self::Malformed,
        Self::NonCanonical,
        Self::UnsupportedVersion,
        Self::WrongType,
        Self::UnknownKem,
        Self::InvalidObject,
        Self::UnknownCriticalExtension,
        Self::ChainBroken,
        Self::InvalidKey,
        Self::BadSignature,
        Self::EpochKeyChanged,
        Self::DevDevice,
        Self::WrongAccount,
        Self::StaleBundle,
        Self::BundleFork,
        Self::UnknownBundleHead,
        Self::UnknownKey,
        Self::WrongKeyRole,
        Self::NotYetValid,
        Self::Expired,
        Self::WrongParent,
        Self::WrongAudience,
        Self::WrongChallenge,
        Self::WrongIntent,
        Self::WrongRequest,
        Self::Cancelled,
        Self::WrongRecipient,
        Self::WrongContext,
        Self::NotAuthenticated,
        Self::AuthMismatch,
        Self::OpenFailed,
        Self::ScopeNotGranted,
        Self::KeyMismatch,
        Self::WrongAction,
        Self::WrongRun,
        Self::ApprovalUsedUp,
        Self::WrongWordCount,
        Self::UnknownWord,
        Self::BadChecksum,
        Self::ServiceAuthMalformed,
        Self::UnknownServiceKey,
        Self::StaleRequest,
        Self::ReplayedRequest,
        Self::HandoffRefused,
        Self::LogStale,
        Self::LogFork,
        Self::LogBroken,
        Self::LogUnavailable,
        Self::NoCurrentEpoch,
        Self::ChainTooLarge,
        Self::ChangeMismatch,
        Self::PlaceRefused,
        Self::InvalidShare,
        Self::WrongPairing,
        Self::WrongCode,
        Self::WrongDevice,
        Self::VaultDowngrade,
        Self::VaultUnsupported,
        Self::WrongItem,
        Self::StaleItem,
        Self::WrongFill,
        Self::WrongOrigin,
        Self::NotVerified,
        Self::WrongUntil,
        Self::RotationMissing,
        Self::WrongKind,
        Self::CardCode,
        Self::WrongRecogniser,
        Self::WrongHost,
        Self::WrongAmount,
        Self::WrongCard,
        Self::BadAnswer,
        Self::AnswerHoldsCard,
        Self::PublicSuffix,
        Self::InvalidOtp,
        Self::UnsupportedOtp,
        Self::AlreadyAllowed,
        Self::NotOwn,
        Self::NeverFill,
        Self::NotMade,
        Self::WrongTake,
        Self::WrongAllow,
        Self::WrongPart,
        Self::OutOfOrder,
        Self::WrongBackup,
        Self::Truncated,
        Self::WrongEnv,
        Self::RolledBack,
        Self::InvalidIndex,
        Self::InvalidEntry,
        Self::Withdrawn,
        Self::HomeMismatch,
        Self::NotHome,
        Self::AlreadyHome,
        Self::OldTicket,
        Self::WrongPackage,
        Self::AlreadyUsed,
        Self::HomeOnly,
        Self::StatementMissing,
        Self::OldIdentity,
        Self::RotatedEpoch,
        Self::StaleSenderKey,
        Self::ItemMismatch,
        Self::ContactMismatch,
        Self::StaleCard,
        Self::CardConflict,
        Self::HeldBroken,
        Self::WrongChat,
        Self::EntryBroken,
        Self::CardVoid,
        Self::NotAllowed,
        Self::GroupFull,
        Self::WrongName,
        Self::StalePin,
        Self::StaleLine,
        Self::LineBroken,
        Self::LineMismatch,
        Self::MalformedInvite,
        Self::BadJoinProof,
        Self::MalformedInput,
        Self::MalformedCard,
        Self::BadContactCard,
        Self::MalformedPhoto,
        Self::BadContactPhoto,
        Self::UnknownItemKind,
        Self::MalformedItemBody,
        Self::WrongUse,
        Self::ServerChanged,
        Self::ServerMoved,
        Self::WrongServer,
        Self::UnprovenActivation,
        Self::RecordUnsealed,
        Self::SupersededActivation,
        Self::Internal,
    ];
}

impl fmt::Display for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl core::error::Error for Code {}

/// What every fallible operation of the core returns.
pub type Result<T> = core::result::Result<T, Code>;

#[cfg(test)]
mod tests {
    use alloc::collections::BTreeSet;

    use super::Code;

    #[test]
    fn every_code_has_its_own_name() {
        let names: BTreeSet<&str> = Code::ALL.iter().map(|code| code.as_str()).collect();
        assert_eq!(names.len(), Code::ALL.len());
    }
}
