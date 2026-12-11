//! An invite's keys bound to its inviter and the join proof (people spec 1.0, rules 25 to 29). The secret comes in with the link it is part
//! of; what goes out is the lookup key, which a redeemer sends the backend, its lookup, which the inviter posts, and a proof. The MAC key
//! stays here: a proof is made and checked in the core, so no call hands it out.

use sylo_crypto_core::invite;

use super::{Args, Fault, results, unknown};
use crate::tape::Tape;

/// The link's parts every call takes: the secret, the inviter's account id and the invite's id.
type Parts<'a> = (&'a [u8], &'a [u8], &'a [u8]);

fn parts(args: Args<'_>) -> Result<Parts<'_>, Fault> {
    Ok((args.bytes("secret")?, args.bytes("inviter")?, args.bytes("invite")?))
}

pub(super) fn dispatch(operation: &str, args: Args<'_>) -> Result<Tape, Fault> {
    match operation {
        "invite.keys" => {
            let (secret, inviter, invite) = parts(args)?;
            let keys = invite::keys(secret, inviter, invite)?;
            Ok(results([("lookupKey", Tape::bytes(keys.lookup_key())), ("lookup", Tape::bytes(keys.lookup()))]))
        }
        "invite.join_proof" => {
            let (secret, inviter, invite) = parts(args)?;
            Ok(results([("proof", Tape::bytes(&invite::join_proof(secret, inviter, invite, args.bytes("redeemer")?)?))]))
        }
        "invite.check_join_proof" => {
            let (secret, inviter, invite) = parts(args)?;
            invite::check_join_proof(secret, inviter, invite, args.bytes("redeemer")?, args.bytes("proof")?)?;
            Ok(results([("valid", Tape::Bool(true))]))
        }
        _ => Err(unknown(operation)),
    }
}
