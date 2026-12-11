//! A Remote grant (crypto objects spec, rules 308 and 309): its signer's two entry points, one for a presence key and one for the background
//! key, which the platform device finishes with the platform's signature; reading one with no check; and checking one against a chain.

use sylo_crypto_core::Code;
use sylo_crypto_core::object::{ObjectType, Role};
use sylo_crypto_core::remote;

use super::platform::role_named;
use super::{Args, Fault, State, int, misuse, results};
use crate::tape::Tape;

/// The members a grant's signer gives: the account, the newest head it verified, whether Remote is on, the `seq` and its clock.
fn members(args: Args<'_>) -> Result<sylo_crypto_core::cbor::Map, Fault> {
    let (account, bundle) = (args.array_of::<32>("account")?, args.array_of::<32>("bundle")?);
    let switch = if args.boolean("on")? { remote::Switch::On } else { remote::Switch::Off };
    Ok(remote::grant_members(account, bundle, switch, args.uint("seq")?, args.uint("nbf")?)?)
}

fn prepared(args: Args<'_>, state: &State, role: Role) -> Result<Tape, Fault> {
    let device = state.platform(args.handle("handle")?)?;
    let prepared = device.prepare(ObjectType::RemoteGrant, &members(args)?, role)?;
    Ok(results([("body", Tape::Bytes(prepared.body)), ("message", Tape::Bytes(prepared.message))]))
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &State) -> Result<Tape, Fault> {
    match operation {
        // Presence signs either way: a grant that turns Remote on needs it, and one that turns it off may use it too.
        "remote_grant.sign_presence" => {
            let role = role_named(args.text("role")?)?;
            if !role.is_presence() {
                return Err(Code::WrongKeyRole.into());
            }
            prepared(args, state, role)
        }
        // The background key signs a grant that turns Remote off, and never one that turns it on (checked in the core's `prepare`).
        "remote_grant.sign_background" => prepared(args, state, Role::Background),
        "remote_grant.finish" => {
            let device = state.platform(args.handle("handle")?)?;
            let signed = device.finish(ObjectType::RemoteGrant, role_named(args.text("role")?)?, args.bytes("body")?, args.bytes("signature")?)?;
            Ok(results([("signed", Tape::Bytes(signed))]))
        }
        "remote_grant.decode" => {
            let grant = remote::decode_grant(args.bytes("grant")?)?;
            Ok(results([
                ("id", Tape::bytes(&grant.id)),
                ("account", Tape::bytes(&grant.account)),
                ("bundle", Tape::bytes(&grant.bundle)),
                ("on", Tape::Bool(grant.on)),
                ("seq", int(grant.seq)?),
                ("nbf", int(grant.nbf)?),
                ("signer", Tape::bytes(&grant.signer)),
            ]))
        }
        "remote_grant.verify" => {
            let chain = state.chain(args.handle("chain")?)?;
            let verified = remote::verify_grant(chain, args.bytes("grant")?, args.array_of::<32>("account")?, args.uint("lastSeq")?, args.uint("now")?)?;
            Ok(results([
                ("id", Tape::bytes(&verified.id)),
                ("device", Tape::bytes(&verified.signed.device)),
                ("role", Tape::text(verified.signed.role.name())),
                ("on", Tape::Bool(verified.on)),
                ("seq", int(verified.seq)?),
                ("nbf", int(verified.nbf)?),
            ]))
        }
        _ => Err(misuse("unknown remote_grant operation")),
    }
}
