//! The test build's way into the core's vector dispatcher, so the WebAssembly runners run every case the native tests run, through the same
//! code compiled to WebAssembly.

use sylo_crypto_core::vectors::{self, Failure, Members, Tree};

use crate::ops::Fault;
use crate::tape::Tape;

fn tree(tape: &Tape) -> Tree {
    match tape {
        Tape::Null => Tree::Null,
        Tape::Bool(boolean) => Tree::Bool(*boolean),
        Tape::Int(int) => Tree::Int(*int),
        Tape::Bytes(bytes) => Tree::Bytes(bytes.clone()),
        Tape::Text(text) => Tree::Text(text.clone()),
        Tape::Array(items) => Tree::Array(items.iter().map(tree).collect()),
        Tape::Map(members) => Tree::Map(members.iter().map(|(name, value)| (name.clone(), tree(value))).collect()),
    }
}

fn tape(tree: &Tree) -> Tape {
    match tree {
        Tree::Null => Tape::Null,
        Tree::Bool(boolean) => Tape::Bool(*boolean),
        Tree::Int(int) => Tape::Int(*int),
        Tree::Bytes(bytes) => Tape::bytes(bytes),
        Tree::Text(text) => Tape::text(text),
        Tree::Array(items) => Tape::Array(items.iter().map(tape).collect()),
        Tree::Map(members) => Tape::Map(members.iter().map(|(name, value)| (name.clone(), tape(value))).collect()),
    }
}

/// Runs one case: `spec`, `operation` and `inputs` as the vector file has them.
pub(crate) fn run(args: crate::ops::Args<'_>) -> Result<Tape, Fault> {
    let inputs: Members = match args.get("inputs")? {
        Tape::Map(members) => members.iter().map(|(name, value)| (name.clone(), tree(value))).collect(),
        Tape::Null | Tape::Bool(_) | Tape::Int(_) | Tape::Bytes(_) | Tape::Text(_) | Tape::Array(_) => {
            return Err(Fault::Misuse(String::from("inputs is a map")));
        }
    };
    match vectors::run(args.text("spec")?, args.text("operation")?, &inputs) {
        Ok(outputs) => Ok(tape(&Tree::Map(outputs))),
        Err(Failure::Refused(code)) => Err(Fault::Refused(code)),
        Err(Failure::Misuse(message)) => Err(Fault::Misuse(message)),
    }
}
