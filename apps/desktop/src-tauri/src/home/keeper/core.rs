//! The crypto core as the keeper uses it: one native instance (`crypto/native`, the phones' own and the window's) for each request that
//! needs the home device, made for that request and ended when it is dropped, so whatever it opened (the device's root key above all) is
//! wiped before the keeper answers. Calls and answers are the module's tapes; this file only builds and reads them.

use std::cell::Cell;
use std::collections::BTreeMap;

use sylo_crypto_native::Instance;
use sylo_crypto_wasm::tape::{self, Tape};

/// How a call to the core went wrong.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Fault {
    /// The operation refused, with the spec's code.
    Refused(String),
    /// The call broke the core's contract, or its answer didn't read: a bug here, never the request's fault.
    Broken,
}

impl Fault {
    /// The spec's code of a refusal, or `internal` for a broken call.
    pub fn code(&self) -> &str {
        match self {
            Self::Refused(code) => code,
            Self::Broken => "internal",
        }
    }
}

thread_local! {
    /// The instances open on this thread: each request runs on one thread, so a test reads here that its request ended every one it made.
    static OPEN: Cell<usize> = const { Cell::new(0) };
}

/// How many instances are open on this thread now.
pub fn open_now() -> usize {
    OPEN.with(Cell::get)
}

/// One instance of the core for one request. Dropping it ends the instance: every object it held is dropped and its keys wiped.
pub struct Core(Instance);

impl std::fmt::Debug for Core {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Core").finish_non_exhaustive()
    }
}

impl Core {
    /// A new instance for `environment`, the account's crypto environment.
    ///
    /// # Errors
    /// [`Fault`] when the core doesn't take the environment.
    pub fn open(environment: &str) -> Result<Self, Fault> {
        let core = Self(Instance::new());
        OPEN.with(|open| open.set(open.get() + 1));
        core.call("instance.init", vec![("environment", Tape::text(environment))])?;
        Ok(core)
    }

    /// Runs `operation` with `args`, giving its result.
    ///
    /// # Errors
    /// [`Fault::Refused`] with the spec's code, or [`Fault::Broken`].
    pub fn call(&self, operation: &str, args: Vec<(&str, Tape)>) -> Result<Tape, Fault> {
        let members: BTreeMap<String, Tape> = args.into_iter().map(|(name, value)| (String::from(name), value)).collect();
        let mut request = Vec::new();
        tape::write(&Tape::Array(vec![Tape::text(operation), Tape::Map(members)]), &mut request).map_err(|_| Fault::Broken)?;
        let outcome = self.0.call(request);
        let answer = tape::read(&outcome.output).map_err(|_| Fault::Broken)?;
        match (outcome.status, &answer) {
            (0, _) => Ok(answer),
            (1, Tape::Text(code)) => Err(Fault::Refused(code.clone())),
            _ => Err(Fault::Broken),
        }
    }

    /// Ends the instance now; dropping it does the same.
    pub fn end(&self) {
        self.0.end();
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        self.0.end();
        OPEN.with(|open| open.set(open.get().saturating_sub(1)));
    }
}

/// A map's member, if it has one.
pub fn member<'a>(value: &'a Tape, name: &str) -> Option<&'a Tape> {
    match value {
        Tape::Map(members) => members.get(name).filter(|found| **found != Tape::Null),
        _ => None,
    }
}

/// A member's bytes, copied out (a tape wipes what it holds when dropped).
pub fn bytes(value: &Tape, name: &str) -> Result<Vec<u8>, Fault> {
    match member(value, name) {
        Some(Tape::Bytes(bytes)) => Ok(bytes.clone()),
        _ => Err(Fault::Broken),
    }
}

/// A member's bytes of exactly `N`.
pub fn array<const N: usize>(value: &Tape, name: &str) -> Result<[u8; N], Fault> {
    bytes(value, name)?.try_into().map_err(|_| Fault::Broken)
}

/// A member's integer, when it is one 0 or more.
pub fn uint(value: &Tape, name: &str) -> Result<u64, Fault> {
    match member(value, name) {
        Some(Tape::Int(number)) => u64::try_from(*number).map_err(|_| Fault::Broken),
        _ => Err(Fault::Broken),
    }
}

/// A member's text.
pub fn text(value: &Tape, name: &str) -> Result<String, Fault> {
    match member(value, name) {
        Some(Tape::Text(text)) => Ok(text.clone()),
        _ => Err(Fault::Broken),
    }
}

/// A map from its members.
pub fn map(members: Vec<(&str, Tape)>) -> Tape {
    Tape::Map(members.into_iter().map(|(name, value)| (String::from(name), value)).collect())
}

/// An integer as the tape holds one: times and counts stay far below 2^63.
pub fn int(value: u64) -> Tape {
    Tape::Int(i64::try_from(value).unwrap_or(i64::MAX))
}

/// A list of byte strings.
pub fn byte_list(items: &[Vec<u8>]) -> Tape {
    Tape::Array(items.iter().map(|item| Tape::bytes(item)).collect())
}

/// A scope epoch, as intents and receipts name one.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, serde::Serialize, serde::Deserialize)]
pub struct ScopeEpoch {
    pub scope: String,
    pub epoch: u32,
}

impl ScopeEpoch {
    pub fn tape(&self) -> Tape {
        map(vec![("scope", Tape::text(&self.scope)), ("epoch", Tape::Int(i64::from(self.epoch)))])
    }

    /// The scope epochs a result's member `name` lists.
    pub fn list(value: &Tape, name: &str) -> Result<Vec<Self>, Fault> {
        let Some(Tape::Array(items)) = member(value, name) else { return Err(Fault::Broken) };
        items.iter().map(|item| Ok(Self { scope: text(item, "scope")?, epoch: u32::try_from(uint(item, "epoch")?).map_err(|_| Fault::Broken)? })).collect()
    }
}
