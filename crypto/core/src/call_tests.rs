//! Phone calls beyond their vectors (crypto objects spec, rules 162 to 173): a dev device's approvals, consents and envelopes checked as the
//! person's Sylo checks them, a background key refused on both sides, each of the envelope's caps, and a recording sealed part by part by
//! one sealer and opened by a device, with segments moved, repeated, dropped and taken from another part.

use alloc::vec::Vec;

use crate::call::{self, CallPart, EnvelopeTerms, ProposedCall, Uncovered};
use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::DevDevice;
use crate::error::Code;
use crate::hash::{object_id, sha256};
use crate::kem::{KEM_X25519, Recipient};
use crate::keyring;
use crate::make;
use crate::object::{ObjectType, Role};
use crate::platform::{PlatformDevice, PlatformKey};
use crate::recording::{self, PartSealer, SEGMENT_MAX};
use crate::sign::SigningKey;
use crate::test_support::{Counter, T0, plans};

const HOUR: u64 = 3_600_000;
const DAY: u64 = 24 * HOUR;
const NOW: u64 = T0 + HOUR;
const CALL: &str = "call-Qx81";
const RUN: &str = "run_call_9";

fn int(value: u64) -> Value {
    Value::Int(i64::try_from(value).unwrap())
}

fn account() -> (DevDevice, Chain, Vec<u8>) {
    let random = &mut Counter(70);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    (device, chain, genesis)
}

fn call_action(chain: &Chain, changes: &[(&str, Value)]) -> Vec<u8> {
    let mut members = Map::new()
        .with("kind", Value::text("call"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("run", Value::text(RUN))
        .unwrap()
        .with("idem", Value::bytes(&[7; 16]))
        .unwrap()
        .with("connection", Value::text(CALL))
        .unwrap();
    for (name, value) in [
        ("to", Value::text("+12025550142")),
        ("name", Value::text("Luigi's Trattoria")),
        ("topic", Value::text("A table for two")),
        ("purpose", Value::text("Book a table for two at 8pm on Friday.")),
        ("for", Value::text("Ana")),
        ("line", Value::text("fixed")),
        ("voice", Value::text("aster")),
        ("voicemail", Value::text("standard")),
        ("minutes", int(10)),
        ("hold", int(5)),
        ("record", Value::Bool(true)),
    ] {
        members.insert(name, value).unwrap();
    }
    for (name, value) in changes {
        members = members.without(&[name]);
        members.insert(name, value.clone()).unwrap();
    }
    make::encode_object(ObjectType::Action, &members).unwrap()
}

fn approval(device: &DevDevice, chain: &Chain, action: &[u8], count: u64, role: Role) -> Vec<u8> {
    let members = Map::new()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("action", Value::bytes(&object_id(action).unwrap()))
        .unwrap()
        .with("count", int(count))
        .unwrap()
        .with("nbf", int(NOW - 60_000))
        .unwrap()
        .with("exp", int(NOW + HOUR))
        .unwrap()
        .with("nonce", Value::bytes(&[1; 16]))
        .unwrap();
    device.sign(ObjectType::Approval, &members, role, &mut Counter(5)).unwrap()
}

#[test]
fn a_call_goes_out_once_under_a_presence_keys_approval() {
    let (device, chain, _) = account();
    let action = call_action(&chain, &[]);
    let once = approval(&device, &chain, &action, 1, Role::Passcode);
    let verified =
        call::verify_call_approval(&chain, &once, &action, ProposedCall { call: CALL, run: RUN }, NOW, 0, Some(T0), crate::verify::Taken::Unproved).unwrap();
    assert_eq!(verified.signed.role, Role::Passcode);
    assert_eq!(
        call::verify_call_approval(&chain, &once, &action, ProposedCall { call: CALL, run: RUN }, NOW, 1, Some(T0), crate::verify::Taken::Unproved).err(),
        Some(Code::ApprovalUsedUp)
    );
    let twice = approval(&device, &chain, &action, 2, Role::Passcode);
    assert_eq!(
        call::verify_call_approval(&chain, &twice, &action, ProposedCall { call: CALL, run: RUN }, NOW, 0, None, crate::verify::Taken::Unproved).err(),
        Some(Code::WrongAction)
    );
    let background = approval(&device, &chain, &action, 1, Role::Background);
    assert_eq!(
        call::verify_call_approval(&chain, &background, &action, ProposedCall { call: CALL, run: RUN }, NOW, 0, None, crate::verify::Taken::Unproved).err(),
        Some(Code::WrongKeyRole)
    );
    assert_eq!(
        call::verify_call_approval(&chain, &once, &action, ProposedCall { call: "call-other", run: RUN }, NOW, 0, None, crate::verify::Taken::Unproved).err(),
        Some(Code::WrongAction)
    );
}

#[test]
fn a_calls_members_hold_to_their_rules() {
    let (_, chain, _) = account();
    let refused = |changes: &[(&str, Value)]| {
        let mut members = crate::cbor::decode(&call_action(&chain, &[]), 262_144).unwrap().as_map().unwrap().clone();
        for (name, value) in changes {
            members = members.without(&[name]);
            members.insert(name, value.clone()).unwrap();
        }
        make::encode_object(ObjectType::Action, &members).err()
    };
    assert_eq!(refused(&[("to", Value::text("+12021550142"))]), Some(Code::InvalidObject), "an exchange of 1");
    assert_eq!(refused(&[("to", Value::text("+442071838750"))]), Some(Code::InvalidObject), "outside North America");
    assert_eq!(refused(&[("voicemail", Value::text("custom"))]), Some(Code::InvalidObject), "custom without its text");
    assert_eq!(refused(&[("vmText", Value::text("Call back"))]), Some(Code::InvalidObject), "a text without custom");
    let share = Value::Array(Vec::from([Value::text("Party of two"), Value::text("Party of two")]));
    assert_eq!(refused(&[("share", share)]), Some(Code::InvalidObject), "a fact repeated");
    assert_eq!(refused(&[("callback", Value::text("+0123456789"))]), Some(Code::InvalidObject), "a callback starting 0");
    assert_eq!(refused(&[("minutes", int(16))]), Some(Code::InvalidObject));
    assert_eq!(refused(&[("record", int(1))]), Some(Code::InvalidObject));
    assert_eq!(refused(&[("voicemail", Value::text("custom")), ("vmText", Value::text("Please call Ana back."))]), None);
}

#[test]
fn a_call_speaks_in_any_of_the_twelve_voices_or_the_persons_and_nothing_else() {
    let (_, chain, _) = account();
    let encoded = |voice: &str| {
        let mut members = crate::cbor::decode(&call_action(&chain, &[]), 262_144).unwrap().as_map().unwrap().clone();
        members = members.without(&["voice"]);
        members.insert("voice", Value::text(voice)).unwrap();
        make::encode_object(ObjectType::Action, &members).err()
    };
    for voice in ["aster", "hazel", "linden", "rowan", "robin", "finch", "sage", "cedar", "moss", "wren", "alder", "heron", "own"] {
        assert_eq!(encoded(voice), None, "{voice}");
    }
    // What a core before version 1.26 did with the eight it adds, it still does with any voice it doesn't know.
    for voice in ["Hazel", "maeve", "ember", ""] {
        assert_eq!(encoded(voice), Some(Code::InvalidObject), "{voice}");
    }
}

#[test]
fn a_call_to_a_number_the_person_allowed_says_so_and_its_approval_holds_to_it() {
    let (device, chain, _) = account();
    let line = |line: &str| {
        let mut members = crate::cbor::decode(&call_action(&chain, &[]), 262_144).unwrap().as_map().unwrap().clone();
        members = members.without(&["line"]);
        members.insert("line", Value::text(line)).unwrap();
        make::encode_object(ObjectType::Action, &members)
    };
    for each in ["fixed", "toll_free", "voip", "allowed"] {
        assert!(line(each).is_ok(), "{each}");
    }
    // What a core before version 1.28 did with `allowed`, it still does with any line it doesn't know.
    for each in ["Allowed", "mobile", ""] {
        assert_eq!(line(each).err(), Some(Code::InvalidObject), "{each}");
    }
    let allowed = call_action(&chain, &[("line", Value::text("allowed"))]);
    let once = approval(&device, &chain, &allowed, 1, Role::Passcode);
    assert!(
        call::verify_call_approval(&chain, &once, &allowed, ProposedCall { call: CALL, run: RUN }, NOW, 0, Some(T0), crate::verify::Taken::Unproved).is_ok()
    );
    let fixed = call_action(&chain, &[("line", Value::text("fixed"))]);
    assert_eq!(
        call::verify_call_approval(&chain, &once, &fixed, ProposedCall { call: CALL, run: RUN }, NOW, 0, None, crate::verify::Taken::Unproved).err(),
        Some(Code::WrongAction)
    );
}

fn consent(device: &DevDevice, chain: &Chain, take: &[u8], passage: &str, role: Role) -> Vec<u8> {
    let members = Map::new()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("take", Value::bytes(&sha256(take)))
        .unwrap()
        .with("ms", int(30_000))
        .unwrap()
        .with("passage", Value::bytes(&sha256(passage.as_bytes())))
        .unwrap()
        .with("at", int(NOW))
        .unwrap()
        .with("nonce", Value::bytes(&[3; 16]))
        .unwrap();
    device.sign(ObjectType::VoiceConsent, &members, role, &mut Counter(6)).unwrap()
}

#[test]
fn a_consent_names_one_recording_and_one_passage_and_takes_any_key_of_a_full_device() {
    let (device, chain, _) = account();
    let (take, passage) = (b"a recording of the person".as_slice(), "The quick brown hedgehog.");
    let signed = consent(&device, &chain, take, passage, Role::Passcode);
    let verified = call::verify_voice_consent(&chain, &signed, take, passage, NOW, crate::verify::Taken::Unproved).unwrap();
    assert_eq!((verified.at, verified.ms, verified.signed.role), (NOW, 30_000, Role::Passcode));
    assert_eq!(call::verify_voice_consent(&chain, &signed, b"another recording", passage, NOW, crate::verify::Taken::Unproved).err(), Some(Code::WrongTake));
    assert_eq!(call::verify_voice_consent(&chain, &signed, take, "Another passage.", NOW, crate::verify::Taken::Unproved).err(), Some(Code::WrongTake));
    assert_eq!(call::verify_voice_consent(&chain, &signed, take, passage, NOW - 120_001, crate::verify::Taken::Unproved).err(), Some(Code::NotYetValid));
    for role in [Role::Background, Role::Passcode] {
        let other = consent(&device, &chain, take, passage, role);
        let verified = call::verify_voice_consent(&chain, &other, take, passage, NOW, crate::verify::Taken::Unproved).unwrap();
        assert_eq!(verified.signed.role, role);
    }
}

/// A web entry (rule 246) listed beside the phone: `browser`'s background key, its passcode key as the entry's passkey, lasting a day.
fn web_entry(browser: &DevDevice) -> Value {
    let value = browser.device_entry().unwrap();
    let entry = value.as_map().unwrap();
    let keys = entry.get("keys").and_then(Value::as_array).unwrap().iter().map(|key| {
        let key = key.as_map().unwrap();
        if key.get("role").and_then(Value::as_text) == Some("passcode") {
            Value::Map(
                Map::new()
                    .with("role", Value::text("passkey"))
                    .unwrap()
                    .with("alg", Value::text("webauthn-es256"))
                    .unwrap()
                    .with("pk", key.get("pk").unwrap().clone())
                    .unwrap(),
            )
        } else {
            Value::Map(key.clone())
        }
    });
    let recipient = Map::new()
        .with("kem", Value::Int(i64::from(KEM_X25519)))
        .unwrap()
        .with("pk", Value::bytes(Recipient::derive(KEM_X25519.into(), &[9; 32]).unwrap().public()))
        .unwrap();
    Value::Map(
        Map::new()
            .with("id", entry.get("id").unwrap().clone())
            .unwrap()
            .with("keys", Value::Array(keys.collect()))
            .unwrap()
            .with("web", Value::Bool(true))
            .unwrap()
            .with("until", int(T0 + DAY))
            .unwrap()
            .with("recipient", Value::Map(recipient))
            .unwrap(),
    )
}

/// The phone and a browser, the account's head listing the phone as a full device and the browser as a web entry.
fn account_with_a_web_entry() -> (DevDevice, DevDevice, Chain) {
    let random = &mut Counter(80);
    let (phone, browser) = (DevDevice::generate(random).unwrap(), DevDevice::generate(random).unwrap());
    let scopes: Vec<Value> = plans().iter().map(|plan| phone.epoch_entry(plan).unwrap()).collect();
    let members = Map::new()
        .with("at", int(T0))
        .unwrap()
        .with("devices", Value::Array(Vec::from([phone.device_entry().unwrap(), web_entry(&browser)])))
        .unwrap()
        .with("scopes", Value::Array(scopes))
        .unwrap()
        .with("seq", Value::Int(0))
        .unwrap()
        .with("identity", Value::bytes(&phone.identity().unwrap().public().unwrap()))
        .unwrap();
    let head = phone.sign_head(&members, random).unwrap();
    (phone, browser, Chain::verify(&[&head], Verifier::Development, None).unwrap())
}

#[test]
fn a_web_entrys_background_key_signs_no_consent_though_a_full_devices_does() {
    let (phone, browser, chain) = account_with_a_web_entry();
    let (take, passage) = (b"a recording of the person".as_slice(), "The quick brown hedgehog.");
    let by_phone = consent(&phone, &chain, take, passage, Role::Background);
    let verified = call::verify_voice_consent(&chain, &by_phone, take, passage, NOW, crate::verify::Taken::Unproved).unwrap();
    assert_eq!(verified.signed.role, Role::Background);
    let by_browser = consent(&browser, &chain, take, passage, Role::Background);
    assert_eq!(call::verify_voice_consent(&chain, &by_browser, take, passage, NOW, crate::verify::Taken::Unproved).err(), Some(Code::WrongKeyRole));
}

fn terms<'a>(chain: &'a Chain, head: &'a [u8; 32], call: CallPart, exp: u64) -> EnvelopeTerms<'a> {
    EnvelopeTerms { account: chain.account(), bundle: head, nbf: NOW, exp, nonce: &[9; 16], call }
}

#[test]
fn an_envelope_holds_each_cap_to_its_bounds_and_lasts_at_most_90_days() {
    let (device, chain, _) = account();
    let head = chain.head().unwrap();
    let key = SigningKey::Es256(device.key(Role::Passcode).unwrap());
    let random = &mut Counter(8);
    let sign = |call: CallPart, exp: u64, random: &mut Counter| call::sign_envelope(&terms(&chain, &head, call, exp), key, random);
    let defaults = CallPart::default();
    assert_eq!(defaults, CallPart { per_day: 3, minutes: 10, own: false, share: false });
    let month = NOW + 30 * DAY;
    for (call, accepted) in [
        (CallPart { per_day: 1, minutes: 1, ..defaults }, true),
        (CallPart { per_day: 10, minutes: 15, own: true, share: true }, true),
        (CallPart { per_day: 0, ..defaults }, false),
        (CallPart { per_day: 11, ..defaults }, false),
        (CallPart { minutes: 0, ..defaults }, false),
        (CallPart { minutes: 16, ..defaults }, false),
    ] {
        let signed = sign(call, month, random);
        assert_eq!(signed.is_ok(), accepted, "{call:?}");
        if let Ok(signed) = signed {
            assert_eq!(call::verify_envelope(&chain, &signed, NOW, crate::verify::Taken::Unproved).unwrap().call, call);
        }
    }
    assert!(sign(defaults, NOW + call::ENVELOPE_LIFETIME, random).is_ok());
    assert_eq!(sign(defaults, NOW + call::ENVELOPE_LIFETIME + 1, random).err(), Some(Code::InvalidObject));

    let signed = sign(defaults, month, random).unwrap();
    let verified = call::verify_envelope(&chain, &signed, NOW, crate::verify::Taken::Unproved).unwrap();
    assert_eq!((verified.nbf, verified.exp, verified.signed.role), (NOW, month, Role::Passcode));
    assert_eq!(call::verify_envelope(&chain, &signed, month, crate::verify::Taken::Unproved).err(), Some(Code::Expired));
    assert_eq!(call::verify_envelope(&chain, &signed, NOW - 120_001, crate::verify::Taken::Unproved).err(), Some(Code::NotYetValid));
    let background = call::sign_envelope(&terms(&chain, &head, defaults, month), SigningKey::Es256(device.key(Role::Background).unwrap()), random).unwrap();
    assert_eq!(call::verify_envelope(&chain, &background, NOW, crate::verify::Taken::Unproved).err(), Some(Code::WrongKeyRole));
}

#[test]
fn an_envelope_covers_a_call_within_every_cap_and_names_the_first_it_passes() {
    let (device, chain, _) = account();
    let head = chain.head().unwrap();
    let random = &mut Counter(9);
    let caps = CallPart { per_day: 2, minutes: 8, own: false, share: false };
    let envelope = call::sign_envelope(&terms(&chain, &head, caps, NOW + DAY), SigningKey::Es256(device.key(Role::Passcode).unwrap()), random).unwrap();
    let covers = |changes: &[(&str, Value)], used: u64| {
        call::covers_call(&chain, &envelope, &call_action(&chain, changes), NOW, used, crate::verify::Taken::Unproved).map(|(_, why)| why)
    };
    assert_eq!(covers(&[("minutes", int(8))], 1), Ok(None));
    assert_eq!(covers(&[("minutes", int(9))], 0), Ok(Some(Uncovered::Minutes)));
    assert_eq!(covers(&[("minutes", int(8))], 2), Ok(Some(Uncovered::PerDay)));
    assert_eq!(covers(&[("voice", Value::text("own")), ("minutes", int(8))], 0), Ok(Some(Uncovered::Own)));
    assert_eq!(covers(&[("callback", Value::text("+447700900123")), ("minutes", int(8))], 0), Ok(Some(Uncovered::Share)));
    let share = Value::Array(Vec::from([Value::text("Party of two")]));
    assert_eq!(covers(&[("share", share), ("minutes", int(15))], 5), Ok(Some(Uncovered::Share)), "share comes before minutes and the day");
    assert_eq!(Uncovered::PerDay.as_str(), "per_day");
    // A number the person allowed is never placed under an envelope, and says so before any cap (rule 263).
    assert_eq!(covers(&[("line", Value::text("allowed")), ("minutes", int(8))], 0), Ok(Some(Uncovered::Line)));
    assert_eq!(covers(&[("line", Value::text("allowed")), ("voice", Value::text("own")), ("minutes", int(15))], 5), Ok(Some(Uncovered::Line)));
    assert_eq!(Uncovered::Line.as_str(), "line");

    // A platform device's background key never gets to sign one: the core refuses before the platform is asked.
    let mut keys = Vec::new();
    for (role, byte) in [(Role::Background, 1u8), (Role::Passcode, 2)] {
        let private = crate::es256::PrivateKey::from_bytes(&[byte; 32]).unwrap();
        keys.push(PlatformKey { role, public: private.public().unwrap() });
    }
    let phone = PlatformDevice::generate(keys, random).unwrap();
    let members = call::envelope_members(&terms(&chain, &head, caps, NOW + DAY)).unwrap();
    assert_eq!(phone.prepare(ObjectType::Transcendence, &members, Role::Background).err(), Some(Code::WrongKeyRole));
    assert!(phone.prepare(ObjectType::Transcendence, &members, Role::Passcode).is_ok());
}

#[test]
fn your_sylo_cuts_a_part_into_parts_a_device_opens_to_the_same_audio_and_only_with_the_conversations_key() {
    use crate::check::ScopeEpoch;
    use crate::keyring::{Keyring, Source};
    use crate::recording::Cut;

    let (device, chain, _) = account();
    let random = &mut Counter(11);
    let epoch = keyring::current_epoch(&chain, "conversation", NOW).unwrap();
    let (mut sealer, header) = PartSealer::begin(epoch.kem.into(), &epoch.pk, CALL, random).unwrap();
    let audio: Vec<Vec<u8>> =
        [80_000usize, 80_000, 80_000, 80_000, 1_234].iter().enumerate().map(|(n, len)| alloc::vec![u8::try_from(n).unwrap() + 1; *len]).collect();
    let mut whole = header.clone();
    for stretch in &audio {
        whole.extend(sealer.seal_next(stretch).unwrap());
    }
    let id = *sealer.part();
    let head = &whole[..4096];
    let ark = crate::keys::Ark::from_secret(crate::secret::Secret::copy_from(device.root().expose()).unwrap());
    let keyring_of = |scope: &str| {
        let secret = ark.data_key().unwrap().scope_secret(scope, 1).unwrap();
        let mut keyring = Keyring::default();
        let key = crate::object::ScopeKey { scope: ScopeEpoch { scope: scope.into(), epoch: 1 }, secret };
        let source = Source {
            intent: [1; 32],
            parent: None,
            receipt: None,
            account: *chain.account(),
            exp: NOW + HOUR,
            signers: alloc::vec![device.kid(Role::Background).unwrap()],
            routine: None,
            task: None,
        };
        keyring.add(alloc::vec![key], &source).unwrap();
        keyring
    };
    let sylo = keyring_of("conversation");

    let (mut at, mut first, mut joined, mut parts) = (0usize, 0u64, Vec::new(), Vec::new());
    while at < whole.len() {
        let cut = Cut { part: &id, head, data: &whole[at..], first, most: 2 };
        let made = sylo.cut_part(&chain, CALL, &cut, NOW, random).unwrap();
        let opened = device.root().open_part(&chain, "conversation", CALL, &made.bytes).unwrap();
        assert_eq!((opened.part, opened.segments, u64::try_from(opened.audio.len()).unwrap()), (made.part, made.segments, made.audio));
        joined.extend(opened.audio);
        parts.push(made.part);
        at += usize::try_from(made.used).unwrap();
        first += made.segments;
    }
    assert_eq!((joined, parts.len()), (audio.concat(), 3));
    assert!(!parts.contains(&id) && parts[0] != parts[1]);

    let cut = Cut { part: &id, head, data: &whole, first: 0, most: 2 };
    let mut refused = |keyring: &Keyring, call: &str, cut: Cut<'_>, now: u64| keyring.cut_part(&chain, call, &cut, now, random).err();
    assert_eq!(refused(&keyring_of("core"), CALL, cut, NOW), Some(Code::WrongRecipient));
    assert_eq!(refused(&sylo, CALL, cut, NOW + HOUR), Some(Code::WrongRecipient), "the intent ended");
    assert_eq!(refused(&sylo, "call-other", cut, NOW), Some(Code::WrongContext));
    assert_eq!(refused(&sylo, CALL, Cut { part: &[9; 16], ..cut }, NOW), Some(Code::WrongPart));
    let later = &whole[header.len()..];
    assert_eq!(refused(&sylo, CALL, Cut { data: later, first: 1, ..cut }, NOW), Some(Code::OutOfOrder));
    assert_eq!(refused(&sylo, CALL, Cut { data: &later[..100], first: 1, ..cut }, NOW), Some(Code::Malformed), "a segment cut short");
    assert_eq!(refused(&sylo, CALL, Cut { data: &[], first: 5, ..cut }, NOW), Some(Code::InvalidObject), "nothing there to take");
}

#[test]
fn a_recording_sealed_part_by_part_opens_on_a_device_and_refuses_segments_out_of_place() {
    let (device, chain, _) = account();
    let random = &mut Counter(10);
    let epoch = keyring::current_epoch(&chain, "conversation", NOW).unwrap();
    let (mut sealer, header) = PartSealer::begin(epoch.kem.into(), &epoch.pk, CALL, random).unwrap();
    let audio: Vec<Vec<u8>> = [80_000usize, 80_000, 1_234].iter().enumerate().map(|(n, len)| alloc::vec![u8::try_from(n).unwrap() + 1; *len]).collect();
    let segments: Vec<Vec<u8>> = audio.iter().map(|stretch| sealer.seal_next(stretch).unwrap()).collect();
    assert_eq!(sealer.sealed(), 3);
    let part = |order: &[usize]| [header.clone(), order.iter().flat_map(|&n| segments[n].clone()).collect()].concat();

    let opened = device.root().open_part(&chain, "conversation", CALL, &part(&[0, 1, 2])).unwrap();
    assert_eq!(opened.audio, audio.concat(), "the audio comes back bit for bit");
    assert_eq!((opened.part, opened.segments), (*sealer.part(), 3));
    assert_eq!(device.root().open_part(&chain, "conversation", CALL, &part(&[0, 2, 1])).err(), Some(Code::OutOfOrder));
    assert_eq!(device.root().open_part(&chain, "conversation", CALL, &part(&[0, 0])).err(), Some(Code::OutOfOrder));
    assert_eq!(device.root().open_part(&chain, "conversation", CALL, &part(&[1, 2])).err(), Some(Code::OutOfOrder));
    assert_eq!(device.root().open_part(&chain, "conversation", "call-other", &part(&[0])).err(), Some(Code::WrongContext));
    assert_eq!(device.root().open_part(&chain, "core", CALL, &part(&[0])).err(), Some(Code::WrongRecipient));

    // After a lost stream the call's object opens a new part, with a new key: its segments don't belong in the first.
    let (mut next, _) = PartSealer::begin(epoch.kem.into(), &epoch.pk, CALL, random).unwrap();
    assert_ne!(next.part(), sealer.part());
    let foreign = next.seal_next(&audio[1]).unwrap();
    let mixed = [header.clone(), segments[0].clone(), foreign].concat();
    assert_eq!(device.root().open_part(&chain, "conversation", CALL, &mixed).err(), Some(Code::WrongPart));

    assert_eq!(sealer.seal_next(&[]).err(), Some(Code::InvalidObject));
    assert_eq!(sealer.seal_next(&alloc::vec![0; SEGMENT_MAX + 1]).err(), Some(Code::InvalidObject));
    assert_eq!(sealer.sealed(), 3, "a refused segment takes no index");
    let longest = sealer.seal_next(&alloc::vec![9; SEGMENT_MAX]).unwrap();
    let opened = device.root().open_part(&chain, "conversation", CALL, &[part(&[0, 1, 2]), longest].concat()).unwrap();
    assert_eq!((opened.segments, opened.audio.len()), (4, 161_234 + SEGMENT_MAX));
    assert_eq!(PartSealer::begin(epoch.kem.into(), &epoch.pk, "call 7", random).err(), Some(Code::InvalidObject));
    assert_eq!(recording::context(CALL).unwrap().len(), 2);
}
