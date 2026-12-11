//! The box's backups (crypto objects spec, rules 231 to 236), the calls that hold no chain: the box's sealer, which seals with the
//! `workspace` scope's public key alone, its content key held in the instance behind a handle; and the box's restore key and the opener it
//! gives, which open a backup as its bytes stream in. The person's Sylo's wrap of a backup's key is the activation's call
//! (`activation.rewrap_backup`), as only it holds the scope's secret.

use sylo_crypto_core::Code;
use sylo_crypto_core::backup::{self, BackupSealer, RestoreKey};
use sylo_crypto_core::random::Random;

use super::{Args, Fault, Object, State, int, results, unknown};
use crate::tape::Tape;

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "backup.begin" => {
            let kem = i64::try_from(args.uint("kem")?).map_err(|_| Code::UnknownKem)?;
            let (sealer, header) = BackupSealer::begin(kem, args.bytes("pk")?, random)?;
            let backup = Tape::bytes(sealer.backup());
            let handle = state.keep(Object::BackupSealer(Box::new(sealer)))?;
            Ok(results([("handle", handle), ("backup", backup), ("header", Tape::Bytes(header))]))
        }
        "backup.seal" | "backup.finish" => {
            let sealer = state.backup_sealer_mut(args.handle("handle")?)?;
            let index = sealer.sealed();
            let data = args.bytes("data")?;
            let segment = if operation == "backup.seal" { sealer.seal(data)? } else { sealer.finish(data)? };
            Ok(results([("segment", Tape::Bytes(segment)), ("index", int(index)?)]))
        }
        "restore_key.create" => {
            let key = RestoreKey::generate(random)?;
            let (kem, pk, kid) = (Tape::Int(i64::from(RestoreKey::KEM)), Tape::bytes(key.public()), Tape::bytes(key.kid()));
            let handle = state.keep(Object::RestoreKey(Box::new(key)))?;
            Ok(results([("handle", handle), ("kem", kem), ("pk", pk), ("kid", kid)]))
        }
        "restore_key.open" => {
            let opener = state.restore_key(args.handle("handle")?)?.open(args.bytes("header")?, &backup::context()?)?;
            let backup = Tape::bytes(opener.backup());
            let handle = state.keep(Object::BackupOpener(Box::new(opener)))?;
            Ok(results([("handle", handle), ("backup", backup)]))
        }
        "backup_open.push" => {
            let opener = state.backup_opener_mut(args.handle("handle")?)?;
            let data = opener.push(args.bytes("bytes")?)?;
            Ok(results([("data", Tape::Bytes(data)), ("segments", int(opener.segments())?), ("ended", Tape::Bool(opener.ended()))]))
        }
        "backup_open.finish" => {
            let (backup, segments) = state.backup_opener_mut(args.handle("handle")?)?.finish()?;
            Ok(results([("backup", Tape::bytes(&backup)), ("segments", int(segments)?)]))
        }
        _ => Err(unknown(operation)),
    }
}
