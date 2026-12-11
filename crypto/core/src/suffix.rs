//! The registrable domain of a host by the Public Suffix List (crypto objects spec, rule 180): the list's ICANN and private sections
//! together, as one pinned copy carried with the core (`src/psl/`, which `src/psl/refresh.py` moves on), read by the list's own algorithm.

use alloc::string::String;
use alloc::vec::Vec;
use core::cmp::Ordering;

use crate::check::is_host_text;
use crate::error::{Code, Result};

/// The list's rules, one per line in A-labels, sorted by their bytes, under a header of `//` lines (`psl/refresh.py` writes them).
const LIST: &str = include_str!("psl/rules.txt");

/// The hosts the list leaves out that give each unrelated customer a host of their own (rule 181), one per line in A-labels, sorted by their bytes,
/// under a header of `//` lines naming the list's version and the commit of the list they were checked against (`psl/shared_hosts.txt`).
const SHARED: &str = include_str!("psl/shared_hosts.txt");

/// The shared hosts without their header (rule 181's login site).
pub(crate) fn shared_hosts() -> impl Iterator<Item = &'static str> {
    SHARED.lines().filter(|line| !line.is_empty() && !line.starts_with("//"))
}

/// The rules without their header.
fn rules() -> &'static [u8] {
    let mut rest = LIST.as_bytes();
    while rest.starts_with(b"//") {
        let next = rest.iter().position(|byte| *byte == b'\n').and_then(|at| at.checked_add(1)).unwrap_or(rest.len());
        rest = rest.get(next..).unwrap_or_default();
    }
    rest
}

/// Whether `rule` is one of the list's, written as the list writes it (`!` and `*` included), by a binary search over its sorted lines.
fn listed(rule: &[u8]) -> bool {
    let text = rules();
    // `low` is always a line's start and `high` a line's start or the end, so the line holding `mid` starts at or after `low`.
    let (mut low, mut high) = (0usize, text.len());
    while low < high {
        let mid = low.saturating_add(high.saturating_sub(low).checked_div(2).unwrap_or(0));
        let start = text.get(..mid).and_then(|before| before.iter().rposition(|byte| *byte == b'\n')).map_or(0, |at| at.saturating_add(1));
        let rest = text.get(start..).unwrap_or_default();
        let end = start.saturating_add(rest.iter().position(|byte| *byte == b'\n').unwrap_or(rest.len()));
        match text.get(start..end).unwrap_or_default().cmp(rule) {
            Ordering::Equal => return true,
            Ordering::Less => low = end.saturating_add(1).min(text.len()),
            Ordering::Greater => high = start,
        }
    }
    false
}

fn listed_with(prefix: &str, tail: &str) -> bool {
    let mut rule = String::with_capacity(prefix.len().saturating_add(tail.len()));
    rule.push_str(prefix);
    rule.push_str(tail);
    listed(rule.as_bytes())
}

/// The registrable domain of `host` (rule 180): of the list's rules that match it, an exception rule with its leftmost label taken off,
/// else the one of the most labels, else `*`, is its public suffix, and the domain is that suffix and the one label before it.
///
/// # Errors
/// [`Code::InvalidObject`] for text that isn't a host (rule 124); [`Code::PublicSuffix`] for a host that is its own public suffix.
pub fn registrable_domain(host: &str) -> Result<&str> {
    if !is_host_text(host) {
        return Err(Code::InvalidObject);
    }
    // Where each label starts, so `host[starts[i]..]` is the host from its label `i` on.
    let starts: Vec<usize> = core::iter::once(0).chain(host.match_indices('.').map(|(at, _)| at.saturating_add(1))).collect();
    let count = starts.len();
    let (mut longest, mut exception) = (None::<usize>, None::<usize>);
    for (index, start) in starts.iter().enumerate() {
        let tail = host.get(*start..).ok_or(Code::Internal)?;
        let labels = count.saturating_sub(index);
        if listed(tail.as_bytes()) {
            longest = longest.max(Some(labels));
        }
        // The list writes `*` only as a rule's leftmost label, so a wildcard rule takes in the label before `tail`.
        if index > 0 && listed_with("*.", tail) {
            longest = longest.max(Some(labels.saturating_add(1)));
        }
        if listed_with("!", tail) {
            exception = exception.max(Some(labels.saturating_sub(1)));
        }
    }
    let suffix = exception.or(longest).unwrap_or(1);
    if count <= suffix {
        return Err(Code::PublicSuffix);
    }
    let start = starts.get(count.saturating_sub(suffix).saturating_sub(1)).ok_or(Code::Internal)?;
    host.get(*start..).ok_or(Code::Internal)
}
