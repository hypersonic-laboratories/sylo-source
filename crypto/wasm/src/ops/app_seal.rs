//! The app seal (crypto objects spec, rule 302): `app_seal.seal` and `app_seal.open`, keyless in the sense that no handle is needed, the folder
//! key being an argument the host holds. `r` is drawn from the instance's own randomness here; no call takes one.

use sylo_crypto_core::app_seal::{app_open, app_seal};
use sylo_crypto_core::random::Random;

use super::{Args, Fault, results, unknown};
use crate::tape::Tape;

pub(super) fn dispatch(operation: &str, args: Args<'_>, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "app_seal.seal" => {
            let sealed = app_seal(args.bytes("fk")?, args.text("app")?, args.bytes("kid")?, &args.cbor_map("ctx")?, args.bytes("plaintext")?, random)?;
            Ok(results([("sealed", Tape::Bytes(sealed))]))
        }
        "app_seal.open" => {
            let opened = app_open(args.bytes("fk")?, args.text("app")?, args.bytes("kid")?, &args.cbor_map("ctx")?, args.bytes("sealed")?)?;
            Ok(results([("plaintext", Tape::bytes(&opened))]))
        }
        _ => Err(unknown(operation)),
    }
}
