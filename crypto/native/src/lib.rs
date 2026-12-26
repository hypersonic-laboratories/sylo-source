//! The crypto core as one native instance, for the platforms that run it natively: the calls of the WebAssembly module (`crypto/wasm`), the
//! same tapes through the same dispatcher. The phones reach it through uniffi (`crypto/mobile`, the app's `@sylo/crypto-mobile`), and the
//! desktop app links it as a path crate; neither adds behaviour of its own. Each [`Instance`] holds its objects behind handles, so the
//! caller's side (JavaScript on a phone, the desktop's window) holds a number, never a key; and the calls that would carry key material across
//! are refused here, whatever that side asks: a service key's or the key-release Worker's secrets, and a dev device's file. A device's keys
//! are the platform's (`device.*`): the Secure Enclave, `StrongBox` or the TEE on a phone, the platform's own on the desktop. The core builds
//! what each key signs and takes the platform's signature back, so no platform key passes through here either; see [`REFUSED`].

pub mod alert;
pub mod https;
pub mod notice;
pub mod soft;

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Waker};

use sylo_crypto_core::Code;
use sylo_crypto_core::processor::{self, Transport, Unsent};
use sylo_crypto_core::random::Random;
use sylo_crypto_wasm::ops::{self, State, Status};
use sylo_crypto_wasm::tape::{self, Tape};
use zeroize::Zeroize;

/// The operations an instance refuses, with why: each would move key material between the core and the caller's side (JavaScript on a
/// phone, the page in the desktop's window). The reasons name no platform: a phone and the desktop give the same words.
///
/// `dev.import` stays open for one step: a device that kept a dev device's file before its keys moved to the platform (a phone from before,
/// the desktop window's interim device) reads it once, hands its account to a platform device (`device.from_dev`) and deletes it.
pub const REFUSED: [(&str, &str); 7] = [
    ("dev.export", "this device's keys are the platform's: a dev device's file never leaves a native instance"),
    ("service_key.create", "a service key is the edge's, never a device's"),
    ("service_key.import", "a service key is the edge's, never a device's"),
    ("keyrelease.create", "the key-release Worker's keys are its own, never a device's"),
    ("keyrelease.import", "the key-release Worker's keys are its own, never a device's"),
    ("server_key.create", "a server's identity key is the server's own, never a device's"),
    ("server_key.import", "a server's identity key is the server's own, never a device's"),
];

/// How a call ended, as the WebAssembly module's `call` gives it: the status (0 done, 1 refused, 2 misuse) and the output's tape.
#[derive(Debug)]
pub struct Outcome {
    /// 0: the output is the result. 1: the operation refused, and the output is its spec's code, or a map of `code` and the one member its
    /// rule lets it report. 2: the call broke the contract, and the output says how.
    pub status: u8,
    /// The output, a tape.
    pub output: Vec<u8>,
}

/// One instance of the core: the environment it serves and the objects its handles name. A holder of one person's keys makes one of its own.
#[derive(Debug)]
pub struct Instance {
    // None once the instance ended: every object it held was dropped, wiping its keys, and every later call is refused.
    state: Mutex<Option<State>>,
    /// What a payment from the card store is sent with (`device.card_pay`): the core's own HTTPS client.
    client: Arc<https::Client>,
}

impl Default for Instance {
    fn default() -> Self {
        Self::new()
    }
}

impl Instance {
    /// A new instance, holding nothing; its first calls are `version` and `instance.init`, as the WebAssembly module's are.
    pub fn new() -> Self {
        Self { state: Mutex::new(Some(State::default())), client: Arc::new(https::Client::new()) }
    }

    /// Runs the call `request` holds: a tape of an array of the operation's name and a map of its arguments. The request is wiped after.
    /// `device.card_pay` sends no card here (it uses the code up and says so): [`Instance::card_pay`] sends it.
    pub fn call(&self, mut request: Vec<u8>) -> Outcome {
        let mut state = self.state();
        let outcome = match (state.as_mut(), refusal(&request)) {
            (None, _) => misuse("this instance ended: make a new one"),
            (Some(_), Some(why)) => misuse(why),
            (Some(held), None) => {
                let (status, output) = ops::call_with(&request, held, &mut Os, None);
                Outcome { status: code(status), output }
            }
        };
        request.zeroize();
        outcome
    }

    /// Runs a `device.card_pay` call (crypto objects spec, rule 161) off the calling thread (on a phone, JavaScript's): the purchase
    /// and the code's handle are taken out of the instance at once, so its other calls go on while the card is sent once from a thread of its
    /// own, and the outcome comes back as `call`'s would. However the send ends, the code is gone; `sent` is true whenever the card may have
    /// gone, a thread that ended without an outcome included; nothing is sent twice, and nothing of the card comes back.
    pub async fn card_pay(&self, mut request: Vec<u8>) -> Outcome {
        let taken = match self.state().as_mut() {
            None => Err(misuse("this instance ended: make a new one")),
            Some(held) => ops::take_card_payment(&request, held).map_err(|(status, output)| Outcome { status: code(status), output }),
        };
        request.zeroize();
        let payment = match taken {
            Ok(payment) => payment,
            Err(outcome) => return outcome,
        };
        let (slot, arrival) = handoff();
        let client = Arc::clone(&self.client);
        let sending = std::thread::Builder::new().name(String::from("sylo-card-pay")).spawn(move || {
            let (status, output) = ops::send_card_payment(payment, &mut Carrier(&client));
            slot.fill(Outcome { status: code(status), output });
        });
        if sending.is_err() {
            // The thread never started, and its closure, the purchase in it, was dropped: nothing left the phone.
            let (status, output) = ops::card_payment_ended(Unsent::NotSent);
            return Outcome { status: code(status), output };
        }
        arrival.await
    }

    /// Runs a `device.import_logins` call (crypto objects spec, rule 194) on the export file at `path`, which the person picked: read here,
    /// in Rust, so none of its passwords or keys passes through the caller's side, at most one byte past the core's limit, wiped once the call
    /// returns. A file that can't be read is the caller's mistake (status 2); the core refuses one over 5 MiB (`too_large`).
    pub fn import_logins(&self, path: String, mut request: Vec<u8>) -> Outcome {
        let file = read_export(path);
        let mut state = self.state();
        let outcome = match (state.as_mut(), file) {
            (None, _) => misuse("this instance ended: make a new one"),
            (Some(_), Err(why)) => misuse(&why),
            (Some(held), Ok(file)) => {
                let (status, output) = ops::call_import(&request, held, &mut Os, &file);
                Outcome { status: code(status), output }
            }
        };
        request.zeroize();
        outcome
    }

    /// Drops every object, wiping every key, and refuses every later call: what renewing an instance, or a call that failed inside it,
    /// leaves.
    pub fn end(&self) {
        *self.state() = None;
    }
}

impl Instance {
    /// The state, for one call at a time. A call that panicked holding it left it mid-way, so the instance ends: everything it held is
    /// dropped, as a trap ends a WebAssembly instance.
    fn state(&self) -> MutexGuard<'_, Option<State>> {
        self.state.lock().unwrap_or_else(|poisoned: PoisonError<_>| {
            let mut state = poisoned.into_inner();
            *state = None;
            self.state.clear_poison();
            state
        })
    }
}

/// The core's HTTPS client as the card store's [`Transport`]: the request built with the card moves into the client's, so no copy of it is
/// left, and a failure tells the core whether the card may have gone.
struct Carrier<'a>(&'a https::Client);

impl Transport for Carrier<'_> {
    fn send(&mut self, host: &str, mut request: processor::Request) -> Result<processor::Answer, Unsent> {
        let outgoing = https::Request {
            method: core::mem::take(&mut request.method),
            url: core::mem::take(&mut request.url),
            headers: core::mem::take(&mut request.headers),
            body: core::mem::take(&mut request.body),
        };
        match self.0.send(host, &outgoing) {
            Ok(mut answer) => Ok(processor::Answer {
                status: i64::from(answer.status),
                headers: core::mem::take(&mut answer.headers),
                body: core::mem::take(&mut answer.body),
            }),
            Err(https::Failure::Refused(_) | https::Failure::NotSent(_)) => Err(Unsent::NotSent),
            Err(https::Failure::MaybeSent(_)) => Err(Unsent::MaybeSent),
        }
    }
}

/// Where a card's send leaves its outcome for the call awaiting it, and the waker of that call.
#[derive(Default)]
struct Meeting {
    outcome: Option<Outcome>,
    waker: Option<Waker>,
}

fn meet(meeting: &Mutex<Meeting>) -> MutexGuard<'_, Meeting> {
    meeting.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The sending thread's end: it gives the outcome once, and one dropped without giving it, as a thread that panicked drops it, gives
/// `sent` true, since the card may have gone.
struct Slot(Option<Arc<Mutex<Meeting>>>);

/// The awaiting call's end: ready once the slot gave its outcome.
struct Arrival(Arc<Mutex<Meeting>>);

fn handoff() -> (Slot, Arrival) {
    let meeting = Arc::new(Mutex::new(Meeting::default()));
    (Slot(Some(Arc::clone(&meeting))), Arrival(meeting))
}

impl Slot {
    fn fill(mut self, outcome: Outcome) {
        if let Some(meeting) = self.0.take() {
            give(&meeting, outcome);
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        if let Some(meeting) = self.0.take() {
            let (status, output) = ops::card_payment_ended(Unsent::MaybeSent);
            give(&meeting, Outcome { status: code(status), output });
        }
    }
}

fn give(meeting: &Mutex<Meeting>, outcome: Outcome) {
    let waker = {
        let mut met = meet(meeting);
        met.outcome = Some(outcome);
        met.waker.take()
    };
    if let Some(waker) = waker {
        waker.wake();
    }
}

impl Future for Arrival {
    type Output = Outcome;

    fn poll(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Outcome> {
        let mut met = meet(&self.0);
        if let Some(outcome) = met.outcome.take() {
            return Poll::Ready(outcome);
        }
        met.waker = Some(context.waker().clone());
        Poll::Pending
    }
}

/// The operating system's generator: `getrandom(2)` on Android and Linux, `CCRandomGenerateBytes` on iOS and macOS, `ProcessPrng` on
/// Windows.
struct Os;

impl Random for Os {
    fn fill(&mut self, out: &mut [u8]) -> Result<(), Code> {
        getrandom::fill(out).map_err(|_| Code::Internal)
    }
}

fn code(status: Status) -> u8 {
    match status {
        Status::Done => 0,
        Status::Refused => 1,
        Status::Misuse => 2,
    }
}

fn misuse(message: &str) -> Outcome {
    let mut output = Vec::new();
    // A short text's tape always fits; an empty output is a broken tape, which the caller refuses as misuse too.
    if tape::write(&Tape::text(message), &mut output).is_err() {
        output.clear();
    }
    Outcome { status: 2, output }
}

/// Why the call `request` holds is refused here, if it names one of [`REFUSED`]. It reads the operation's name where the dispatcher does:
/// a tape array's first item, as text.
fn refusal(request: &[u8]) -> Option<&'static str> {
    let [6, _, _, _, _, 5, a, b, c, d, rest @ ..] = request else {
        return None;
    };
    let length = usize::try_from(u32::from_le_bytes([*a, *b, *c, *d])).ok()?;
    let operation = std::str::from_utf8(rest.get(..length)?).ok()?;
    REFUSED.iter().find(|(refused, _)| *refused == operation).map(|(_, why)| *why)
}

#[cfg(test)]
mod card_tests;
#[cfg(test)]
mod tests;

/// The export file at `path`, at most one byte past the core's limit so a larger file is refused there without being read whole.
fn read_export(path: String) -> Result<zeroize::Zeroizing<Vec<u8>>, String> {
    use std::io::Read;
    let limit = u64::try_from(sylo_crypto_core::import::LIMIT).map_err(|_| String::from("the limit is past 2^64"))?.saturating_add(1);
    let file = std::fs::File::open(path).map_err(|_| String::from("the export file couldn't be opened"))?;
    // Sized up front, so reading grows no buffer that would leave a copy of the file unwiped.
    let size = file.metadata().map_or(0, |metadata| metadata.len()).min(limit);
    let mut bytes = zeroize::Zeroizing::new(Vec::with_capacity(usize::try_from(size).unwrap_or(0)));
    file.take(limit).read_to_end(&mut bytes).map_err(|_| String::from("the export file couldn't be read"))?;
    Ok(bytes)
}
