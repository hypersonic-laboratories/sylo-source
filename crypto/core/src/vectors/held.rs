//! Held records (crypto objects spec, rule 194) over the vectors' values: a script of steps on sets, each step's outcome, so what a set is bound
//! to, bounded by and ends with is pinned by cases whichever implementation runs them.

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;

use super::{Failure, In, Members, Out, Outcome, Tree, misuse};
use crate::error::Code;
use crate::held::{Held, Purpose, Who, check_total};

fn who_of(step: In<'_>) -> Result<Who, Failure> {
    let purpose = match step.text("purpose")? {
        "import" => Purpose::Import,
        "handoff" => Purpose::Handoff,
        _ => return Err(misuse("purpose is import or handoff")),
    };
    let device = if matches!(step.get("device")?, Tree::Null) {
        None
    } else {
        Some(u32::try_from(step.uint("device")?).map_err(|_| misuse("a device is a 32-bit number"))?)
    };
    Ok(Who::new(purpose, device, step.array_of("account")?))
}

/// What a step on a set that is not there gives: it ended with a refusal or its consuming step, or was never begun.
const GONE: &str = "gone";

pub(super) fn run(_operation: &str, inputs: In<'_>) -> Outcome {
    let mut sets: BTreeMap<String, Held<()>> = BTreeMap::new();
    let mut outcomes = Vec::new();
    for step in inputs.items("steps")? {
        let (name, who, now) = (step.text("set")?, who_of(step)?, step.uint("now")?);
        let (code, held): (Option<&str>, usize) = match step.text("do")? {
            "begin" => {
                sets.insert(String::from(name), Held::begin(who, now));
                (None, 0)
            }
            action @ ("add" | "charge") => {
                let weight = usize::try_from(step.uint("weight")?).map_err(|_| misuse("a weight is a size"))?;
                let count = step.uint("count")?;
                if let Some(set) = sets.get_mut(name) {
                    let mut refused = set.check(&who, now).err();
                    for _ in 0..if refused.is_none() { count } else { 0 } {
                        let done = if action == "add" { set.add(&who, now, (), weight) } else { set.charge(&who, now, weight) };
                        if let Err(code) = done {
                            refused = Some(code);
                            break;
                        }
                    }
                    let held = set.len();
                    // The call ends, and the instance's sets are weighed together, as the instance does.
                    if refused.is_none() {
                        refused = check_total(sets.values().map(Held::weight)).err();
                    }
                    if refused.is_some() {
                        // A refused call ends the set it was for.
                        sets.remove(name);
                    }
                    (refused.map(Code::as_str), held)
                } else {
                    (Some(GONE), 0)
                }
            }
            "finish" => match sets.remove(name) {
                None => (Some(GONE), 0),
                Some(set) => {
                    let held = set.len();
                    match set.finish(&who, now) {
                        Ok(entries) => (None, entries.len()),
                        Err(refused) => (Some(refused.as_str()), held),
                    }
                }
            },
            _ => return Err(misuse("do is begin, add, charge or finish")),
        };
        let held = i64::try_from(held).map_err(|_| misuse("a count past the profile's integers"))?;
        outcomes.push(Tree::Map(Members::from([
            (String::from("code"), code.map_or(Tree::Null, |name| Tree::Text(String::from(name)))),
            (String::from("held"), Tree::Int(held)),
        ])));
    }
    Out::new().tree("steps", Tree::Array(outcomes)).done()
}
