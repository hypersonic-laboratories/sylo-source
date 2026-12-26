//! The crypto core for iOS and Android, through uniffi: the native instance of `crypto/native` (the calls of the WebAssembly module, the same
//! tapes through the same dispatcher), exported for the app's `@sylo/crypto-mobile` package. This crate adds the foreign-function layer and
//! nothing else: each [`Instance`] here is one `sylo_crypto_native::Instance`, which holds its objects behind handles, so JavaScript holds a
//! number, never a key, and which refuses the calls that would carry key material across, whatever the JavaScript side asks: a service key's
//! or the key-release Worker's secrets, and a dev device's file. A phone's device keys are the platform's (`device.*`); see [`REFUSED`].

uniffi::setup_scaffolding!();

use std::sync::Arc;

pub use sylo_crypto_native::REFUSED;

pub mod alert;
pub mod notice;

/// How a call ended, as the WebAssembly module's `call` gives it: the status (0 done, 1 refused, 2 misuse) and the output's tape.
#[derive(Debug, uniffi::Record)]
pub struct Outcome {
    /// 0: the output is the result. 1: the operation refused, and the output is its spec's code, or a map of `code` and the one member its
    /// rule lets it report. 2: the call broke the contract, and the output says how.
    pub status: u8,
    /// The output, a tape.
    pub output: Vec<u8>,
}

/// The native instance's outcome, moved across as it is: the output's bytes change hands, and no copy of them is left behind.
impl From<sylo_crypto_native::Outcome> for Outcome {
    fn from(outcome: sylo_crypto_native::Outcome) -> Self {
        Self { status: outcome.status, output: outcome.output }
    }
}

/// One instance of the core: the environment it serves and the objects its handles name. A holder of one person's keys makes one of its own.
#[derive(Debug, uniffi::Object)]
pub struct Instance(sylo_crypto_native::Instance);

#[uniffi::export]
impl Instance {
    /// A new instance, holding nothing; its first calls are `version` and `instance.init`, as the WebAssembly module's are.
    #[uniffi::constructor]
    pub fn new() -> Arc<Self> {
        Arc::new(Self(sylo_crypto_native::Instance::new()))
    }

    /// Runs the call `request` holds: a tape of an array of the operation's name and a map of its arguments. The request is wiped after.
    /// `device.card_pay` sends no card here (it uses the code up and says so): [`Instance::card_pay`] sends it.
    pub fn call(&self, request: Vec<u8>) -> Outcome {
        self.0.call(request).into()
    }

    /// Runs a `device.card_pay` call (crypto objects spec, rule 161) off the calling thread, which on a phone is JavaScript's: the purchase
    /// and the code's handle are taken out of the instance at once, so its other calls go on while the card is sent once from a thread of its
    /// own, and the outcome comes back as `call`'s would. However the send ends, the code is gone; `sent` is true whenever the card may have
    /// gone, a thread that ended without an outcome included; nothing is sent twice, and nothing of the card comes back.
    pub async fn card_pay(&self, request: Vec<u8>) -> Outcome {
        self.0.card_pay(request).await.into()
    }

    /// Runs a `device.import_logins` call (crypto objects spec, rule 194) on the export file at `path`, which the person picked: read here,
    /// in Rust, so none of its passwords or keys passes through JavaScript, at most one byte past the core's limit, wiped once the call
    /// returns. A file that can't be read is the caller's mistake (status 2); the core refuses one over 5 MiB (`too_large`).
    pub fn import_logins(&self, path: String, request: Vec<u8>) -> Outcome {
        self.0.import_logins(path, request).into()
    }

    /// Drops every object, wiping every key, and refuses every later call: what renewing an instance, or a call that failed inside it,
    /// leaves.
    pub fn end(&self) {
        self.0.end();
    }
}

#[cfg(test)]
mod tests;
