//! The box's backups' operations (crypto objects spec, rules 231 to 236) over the vectors' values: a header and segments sealed from fixed
//! keys, a header wrapped again with a fixed ephemeral seed, and a backup opened whole.

use alloc::format;
use alloc::vec::Vec;

use super::{Failure, In, Out, Outcome, context, misuse};
use crate::backup::{self, BACKUP_ID_LEN, Mark, RestoreTarget};
use crate::error::Code;
use crate::kem;

/// The operations this module runs.
pub(super) const OPERATIONS: [&str; 4] = ["seal_backup", "seal_backup_segment", "rewrap_backup", "open_backup"];

/// The bytes `name` holds, with `pad` zero bytes after them when the case gives it, so a case reaches a limit without a huge file.
fn padded(inputs: In<'_>, name: &str) -> Result<Vec<u8>, Failure> {
    let mut bytes = inputs.bytes(name)?.to_vec();
    if inputs.has("pad") {
        let pad = usize::try_from(inputs.uint("pad")?).map_err(|_| misuse("pad too large"))?;
        bytes.resize(bytes.len().checked_add(pad).ok_or_else(|| misuse("pad overflows"))?, 0);
    }
    Ok(bytes)
}

/// A backup's id; one of another length is the case's flaw, which the member table refuses.
fn backup_id(inputs: In<'_>) -> Result<[u8; BACKUP_ID_LEN], Failure> {
    inputs.bytes("backup")?.try_into().map_err(|_| Failure::Refused(Code::InvalidObject))
}

pub(super) fn run(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "seal_backup" => {
            let kem = inputs.int("kem")?;
            let Some(ctx) = context(inputs, "ctx")? else {
                // A null among the context's values breaks rule 35, which sealing checks after the KEM.
                kem::check_kem(kem)?;
                return Err(Failure::Refused(Code::InvalidObject));
            };
            let header = backup::seal_header_with(kem, inputs.bytes("pk")?, &ctx, &backup_id(inputs)?, inputs.bytes("content_key")?, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("header", &header).done()
        }
        "seal_backup_segment" => {
            let data = padded(inputs, "data")?;
            let mark = if inputs.boolean("last")? { Mark::Last } else { Mark::Inner };
            let segment = backup::seal_segment_with(inputs.bytes("content_key")?, &backup_id(inputs)?, inputs.uint("i")?, mark, &data)?;
            Out::new().bytes("segment", &segment).done()
        }
        "rewrap_backup" => {
            let ctx = context(inputs, "ctx")?.ok_or_else(|| misuse("a null in the expected context"))?;
            let to = RestoreTarget { kem: inputs.int("to_kem")?, public: inputs.bytes("to_pk")? };
            let (secret, kem, header, ikm_e) = (inputs.bytes("secret")?, inputs.int("kem")?, inputs.bytes("header")?, inputs.bytes("ikm_e")?);
            let wrapped = backup::rewrap_with(secret, kem, &ctx, header, &inputs.array_of("backup")?, to, ikm_e)?;
            Out::new().bytes("header", &wrapped).done()
        }
        "open_backup" => {
            let ctx = context(inputs, "ctx")?.ok_or_else(|| misuse("a null in the expected context"))?;
            let data = padded(inputs, "bytes")?;
            let opened = backup::open_backup(inputs.bytes("secret")?, inputs.int("kem")?, &ctx, inputs.optional_bytes("header")?, &data)?;
            Out::new().bytes("backup", &opened.backup).bytes("data", &opened.data).int("segments", opened.segments)?.done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}
