//! Signing in with another company's account (crypto objects spec, rules 293 and 294), as a device and the paired Chrome use it. A device makes
//! the action object of a sign-in from the request the person's Sylo sent and the Chrome saw; the Chrome checks the approval of it
//! (`approval.verify_sso`, in the chain's calls). No call here gives the person's account away: the request carries it in.

use sylo_crypto_core::random::Random;
use sylo_crypto_core::sso::{self, SsoRequest};

use super::{Args, Fault, State, results, unknown};
use crate::tape::Tape;

/// A sign-in request as a call passes it (crypto objects spec, rule 294; the client protocol's `signin` request).
pub(super) fn sso_request(request: Args<'_>) -> Result<SsoRequest<'_>, Fault> {
    Ok(SsoRequest {
        id: request.text("id")?,
        run: request.text("run")?,
        origin: request.text("origin")?,
        top: request.text("top")?,
        provider: request.text("provider")?,
        user: request.optional_text("user")?,
        expires: request.uint("expires")?,
    })
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "dev.sso_action" | "device.sso_action" => {
            let chain = state.chain(args.handle("chain")?)?;
            let request = sso_request(args.map("request")?)?;
            let action = sso::action(chain.account(), &request, args.uint("exp")?, random)?;
            let id = sylo_crypto_core::hash::object_id(&action)?;
            Ok(results([("action", Tape::Bytes(action)), ("id", Tape::bytes(&id))]))
        }
        _ => Err(unknown(operation)),
    }
}
