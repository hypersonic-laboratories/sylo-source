//! Records the core holds between calls, for an operation on more of them than one call carries (crypto objects spec, rule 194).
//!
//! A call's arguments are bounded (the binding's `maxCallBytes`, 2 MiB by default), so an operation that takes every record of a vault, or of
//! a restore, in one call fails past a size, however many it could do. Such an operation takes its records in as many calls as they need into
//! a [`Held`], which the instance keeps behind a handle, and then names that handle: this one mechanism serves every operation of that shape.
//! It is **consumed** by the operation that names it, whatever comes of it, so it serves one operation and is wiped at once; it is **bound** to
//! what made it (the operation it is for, the device and the account's chain), so another is refused; and it is **bounded** in size and in
//! age, by the core, whatever its caller does.
//!
//! What a held record keeps is the record's own type's to wipe: a login's content is wiped when it drops (`cbor::Value`'s drop), and
//! nothing here copies an entry or lets one out but to the operation that consumes the whole.

use alloc::vec::Vec;

use crate::error::{Code, Result};
use crate::hash::HASH_LEN;

/// How long a held set lives, in milliseconds of the caller's clock, from the call that began it: past it every call that names it is
/// refused `expired` and the instance drops it when another set begins. Ten minutes: an import of the largest file the core reads holds a
/// vault in seconds.
pub const MAX_AGE_MS: u64 = 600_000;

/// How many held sets an instance keeps at once: one operation at a time is the app's use, so a few take any caller's retries and concurrent
/// holders, and no more.
pub const MAX_SETS: usize = 8;

/// How much all the sets of one instance weigh together at most, whatever their number and purposes: the most one hand-off's set may weigh,
/// so eight sets never hold more than one of the largest does. A call that takes the instance's sets past it is refused `too_large` and ends
/// the set it was for ([`check_total`]).
pub const MAX_TOTAL_WEIGHT: usize = 256 * 1024 * 1024;

/// Whether sets that weigh `weights` in all are within [`MAX_TOTAL_WEIGHT`].
///
/// # Errors
/// [`Code::TooLarge`] for more.
pub fn check_total(weights: impl IntoIterator<Item = usize>) -> Result<()> {
    let total = weights.into_iter().try_fold(0_usize, usize::checked_add).ok_or(Code::TooLarge)?;
    if total > MAX_TOTAL_WEIGHT {
        return Err(Code::TooLarge);
    }
    Ok(())
}

/// The operation a held set is for. A set is consumed by that operation alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
    /// `import_logins`: the logins the vault holds, opened (rule 194).
    Import,
    /// `handoff.verify`: a restore's records and blobs, as their digests (backend API spec, rule 41).
    Handoff,
}

impl Purpose {
    /// What a set of this purpose may hold at most.
    #[must_use]
    pub const fn limits(self) -> Limits {
        match self {
            // 65,536 entries of 2 KiB: more than 6 times the logins an import file may hold (`import::ROWS`).
            Self::Import => Limits { entries: 65_536, weight: 128 * 1024 * 1024 },
            // A restore's records are every kind and scope the account has: a million of them, of 256 bytes of address and digest each.
            Self::Handoff => Limits { entries: 1_048_576, weight: 256 * 1024 * 1024 },
        }
    }
}

/// What a held set may hold at most: how many entries, and how much they weigh (bytes the entries and their text take, as the operation counts).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// The most entries.
    pub entries: usize,
    /// The most weight.
    pub weight: usize,
}

/// What a held set is bound to, which every call that names it must be too: its purpose, the device that made it (none where the operation
/// has no device) and the account whose chain it was made under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Who {
    purpose: Purpose,
    device: Option<u32>,
    account: [u8; HASH_LEN],
}

impl Who {
    /// A binding to `purpose`, `device` (the binding's own token for the device, such as its handle) and `account`.
    #[must_use]
    pub const fn new(purpose: Purpose, device: Option<u32>, account: [u8; HASH_LEN]) -> Self {
        Self { purpose, device, account }
    }

    /// The operation it is for.
    #[must_use]
    pub const fn purpose(&self) -> Purpose {
        self.purpose
    }
}

/// Records held for one operation: bound to a [`Who`], bounded by its purpose's [`Limits`] and by [`MAX_AGE_MS`], consumed by [`Held::finish`].
/// `Debug` shows how many, never an entry.
pub struct Held<T> {
    who: Who,
    born: u64,
    entries: Vec<T>,
    /// Entries counted against the limits that are not kept ([`Held::charge`]).
    charged: usize,
    weight: usize,
}

impl<T> core::fmt::Debug for Held<T> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Held").field("purpose", &self.who.purpose).field("held", &self.entries.len()).finish_non_exhaustive()
    }
}

impl<T> Held<T> {
    /// An empty set for `who`, begun at `now`, the caller's clock in milliseconds.
    #[must_use]
    pub const fn begin(who: Who, now: u64) -> Self {
        Self { who, born: now, entries: Vec::new(), charged: 0, weight: 0 }
    }

    /// Whether `who` is what the set is bound to and it is not past its age at `now`.
    ///
    /// # Errors
    /// [`Code::WrongAccount`] for another account's chain; [`Code::WrongContext`] for another operation's or another device's call;
    /// [`Code::Expired`] for a set begun more than [`MAX_AGE_MS`] before `now` (a clock that goes back keeps a set alive, which the limits bound).
    pub fn check(&self, who: &Who, now: u64) -> Result<()> {
        if self.who.account != who.account {
            return Err(Code::WrongAccount);
        }
        if self.who.purpose != who.purpose || self.who.device != who.device {
            return Err(Code::WrongContext);
        }
        if now.saturating_sub(self.born) > MAX_AGE_MS {
            return Err(Code::Expired);
        }
        Ok(())
    }

    /// Whether the set is past its age at `now`, whoever asks: what the instance sweeps.
    #[must_use]
    pub const fn expired(&self, now: u64) -> bool {
        now.saturating_sub(self.born) > MAX_AGE_MS
    }

    /// Adds an entry of `weight`.
    ///
    /// # Errors
    /// [`Held::check`]'s; [`Code::TooLarge`] for an entry that takes the set past its purpose's [`Limits`].
    pub fn add(&mut self, who: &Who, now: u64, entry: T, weight: usize) -> Result<()> {
        let total = self.room(who, now, weight)?;
        self.entries.push(entry);
        self.weight = total;
        Ok(())
    }

    /// Counts an entry of `weight` against the set's limits without keeping it, for what the operation holds a trace of and not the thing itself
    /// (an import's record ids left out as unreadable): what takes memory is bounded as an entry is, whether or not it is returned.
    ///
    /// # Errors
    /// As [`Held::add`].
    pub fn charge(&mut self, who: &Who, now: u64, weight: usize) -> Result<()> {
        let total = self.room(who, now, weight)?;
        self.charged = self.charged.saturating_add(1);
        self.weight = total;
        Ok(())
    }

    /// The set's weight after one more entry of `weight`, if it is for `who`, within its age and the limits.
    fn room(&self, who: &Who, now: u64, weight: usize) -> Result<usize> {
        self.check(who, now)?;
        let limits = self.who.purpose.limits();
        let total = self.weight.checked_add(weight).ok_or(Code::TooLarge)?;
        if self.entries.len().saturating_add(self.charged) >= limits.entries || total > limits.weight {
            return Err(Code::TooLarge);
        }
        Ok(total)
    }

    /// What the set weighs, kept entries and counted ones together.
    #[must_use]
    pub const fn weight(&self) -> usize {
        self.weight
    }

    /// How many entries are held.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Whether none is held.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Ends the set, giving its entries to the one operation that consumes it. On any refusal the set is dropped here, so what it held is wiped
    /// whatever came of the call.
    ///
    /// # Errors
    /// [`Held::check`]'s.
    pub fn finish(self, who: &Who, now: u64) -> Result<Vec<T>> {
        self.check(who, now)?;
        Ok(self.entries)
    }
}
