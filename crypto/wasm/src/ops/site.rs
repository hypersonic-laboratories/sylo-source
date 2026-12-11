//! What holds no key of the one-time codes and allowances (crypto objects spec, rules 175, 180 and 181): a host's registrable domain by the
//! public suffix list the build pins, what a login's or seed's origins and allowance take in, and what a key URI says of a seed, its secret
//! left behind in the core.

use sylo_crypto_core::allow;
use sylo_crypto_core::otp;
use sylo_crypto_core::suffix;

use super::{Args, Fault, results, unknown};
use crate::tape::Tape;

pub(super) fn dispatch(operation: &str, args: Args<'_>) -> Result<Tape, Fault> {
    match operation {
        "site.registrable_domain" => Ok(results([("domain", Tape::text(suffix::registrable_domain(args.text("host")?)?))])),
        "site.login_match" => {
            let found = allow::login_match(&args.text_list("origins")?, args.optional_text("allow")?, args.text("origin")?)?;
            Ok(results([("match", Tape::text(found.name()))]))
        }
        "otp.read_uri" => {
            // The secret is read and dropped here: a device seals a seed from the text itself (`seal_otp`).
            let read = otp::from_uri(args.text("text")?)?;
            let text = |value: &Option<String>| value.as_deref().map_or(Tape::Null, Tape::text);
            Ok(results([
                ("algorithm", Tape::text(read.hash.name())),
                ("digits", Tape::Int(i64::from(read.digits))),
                ("period", Tape::Int(i64::from(read.period))),
                ("issuer", text(&read.issuer)),
                ("username", text(&read.username)),
            ]))
        }
        _ => Err(unknown(operation)),
    }
}
