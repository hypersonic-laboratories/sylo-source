//! The host's own limits (rules 31 and 33), on a clock the caller reads: token buckets for its rates, one Ask at a time, and the cooldown
//! after three Noes. A clock that goes back refills nothing and ends no cooldown early.

use std::collections::HashMap;

/// A bucket of `capacity` tokens that refills completely over `period_ms`, a little at a time.
#[derive(Clone, Debug)]
pub struct TokenBucket {
    capacity: u64,
    period_ms: u64,
    // Tokens times `period_ms`, so refilling stays in whole numbers: each millisecond adds `capacity` of these.
    level: u64,
    last: u64,
}

impl TokenBucket {
    /// A full bucket at `now`. A period of 0 is read as 1 ms.
    pub fn new(capacity: u64, period_ms: u64, now: u64) -> Self {
        let period_ms = period_ms.max(1);
        Self { capacity, period_ms, level: capacity.saturating_mul(period_ms), last: now }
    }

    fn refill(&mut self, now: u64) {
        let elapsed = now.saturating_sub(self.last);
        self.level = self.level.saturating_add(elapsed.saturating_mul(self.capacity)).min(self.capacity.saturating_mul(self.period_ms));
        self.last = self.last.max(now);
    }

    /// How full the bucket is at `now`, to compare buckets of one capacity and period: the more, the less has been taken lately.
    pub fn level(&mut self, now: u64) -> u64 {
        self.refill(now);
        self.level
    }

    /// Whether `count` tokens are there at `now`, without taking them.
    pub fn has(&mut self, count: u64, now: u64) -> bool {
        self.refill(now);
        self.level >= count.saturating_mul(self.period_ms)
    }

    /// Takes `count` tokens at `now`, or none when fewer are there.
    pub fn take(&mut self, count: u64, now: u64) -> bool {
        let has = self.has(count, now);
        if has {
            self.level -= count.saturating_mul(self.period_ms);
        }
        has
    }
}

const SECOND: u64 = 1000;
const MINUTE: u64 = 60 * SECOND;
const HOUR: u64 = 60 * MINUTE;
const SENDS_PER_HOUR: u64 = 10;
const TRASH_PER_HOUR: u64 = 20;

/// What the host counts against its rates (rule 33).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rate {
    /// Input events. Not paced (change `host-unpaced`; 10 a second and 600 a minute before it).
    Input,
    /// Pictures of windows. Not paced (30 a minute before it).
    Picture,
    /// App scripting. Not paced (60 calls a minute before it).
    Scripting,
    /// Changes. Not paced (30 a minute before it).
    Change,
    /// Moves to the Trash: 20 an hour, in every build but the staging channel's.
    Trash,
}

/// The host's rates. Since change `host-unpaced` the only ones left are the hourly counts of sends in each app and of moves to the Trash, which are
/// safety gates and not pacing, and which the staging channel's build turns off (`build_gates`). A call that would pass one is refused with
/// `rate_limited`, and nothing is taken from the others.
#[derive(Clone, Debug)]
pub struct Rates {
    gates: bool,
    trash: TokenBucket,
    sends: HashMap<String, TokenBucket>,
}

impl Rates {
    /// The rates this build keeps.
    pub fn new(now: u64) -> Self {
        Self::in_build(super::build_gates::gates_off(), now)
    }

    /// The rates of a build that turns the gates off (`gates_off`) or keeps them.
    pub fn in_build(gates_off: bool, now: u64) -> Self {
        Self { gates: !gates_off, trash: TokenBucket::new(TRASH_PER_HOUR, HOUR, now), sends: HashMap::new() }
    }

    /// Takes `count` of `rate` at `now`, or nothing when that would pass a limit.
    pub fn take(&mut self, rate: Rate, count: u64, now: u64) -> bool {
        match rate {
            Rate::Input | Rate::Picture | Rate::Scripting | Rate::Change => true,
            Rate::Trash => !self.gates || self.trash.take(count, now),
        }
    }

    /// Takes one send in `app` at `now`: 10 an hour in each app, each still asked.
    pub fn take_send(&mut self, app: &str, now: u64) -> bool {
        !self.gates || self.sends.entry(app.to_ascii_lowercase()).or_insert_with(|| TokenBucket::new(SENDS_PER_HOUR, HOUR, now)).take(1, now)
    }
}

/// How long the window for three Noes is, and how long the cooldown after them lasts.
pub const COOLDOWN_MS: u64 = 10 * MINUTE;
const NOES: usize = 3;

/// Why an Ask can't open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AskRefused {
    /// Another Ask is open: one at a time.
    Busy,
    /// Three Noes within 10 minutes turn new Asks away for the next 10 (`ask_cooldown`).
    Cooldown,
}

/// How the person answered an Ask, or what closed it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answer {
    Yes,
    No,
    /// Nobody answered in time, or a cancel or Pause withdrew it: none of these counts as a No.
    Closed,
}

/// The Ask's own limits: one open at a time, and the cooldown after three Noes.
#[derive(Clone, Debug, Default)]
pub struct Asks {
    open: bool,
    noes: Vec<u64>,
    cooling_until: Option<u64>,
}

/// The one open Ask, which only `Asks::open` makes and `Asks::close` takes back.
#[derive(Debug)]
pub struct OpenAsk(());

impl Asks {
    /// No Ask open and no No yet, as a `static` can hold one.
    pub const fn new() -> Self {
        Self { open: false, noes: Vec::new(), cooling_until: None }
    }

    /// Whether an Ask is open now.
    pub const fn is_open(&self) -> bool {
        self.open
    }

    /// Whether the cooldown runs at `now`. A clock that went back keeps it running, since it is then still before the cooldown's end.
    pub fn cooling(&self, now: u64) -> bool {
        self.cooling_until.is_some_and(|until| now < until)
    }

    /// Opens an Ask at `now`, when none is open and the cooldown isn't running.
    pub fn open(&mut self, now: u64) -> Result<OpenAsk, AskRefused> {
        if self.open {
            return Err(AskRefused::Busy);
        }
        if self.cooling(now) {
            return Err(AskRefused::Cooldown);
        }
        self.open = true;
        Ok(OpenAsk(()))
    }

    /// Closes the open Ask with its answer at `now`. The third No within 10 minutes starts the cooldown.
    pub fn close(&mut self, ask: OpenAsk, answer: Answer, now: u64) {
        self.close_in(super::build_gates::gates_off(), ask, answer, now);
    }

    /// As [`Asks::close`] in a build that turns the gates off (`gates_off`), whose Noes start no cooldown, or keeps them.
    pub fn close_in(&mut self, gates_off: bool, ask: OpenAsk, answer: Answer, now: u64) {
        let OpenAsk(()) = ask;
        self.open = false;
        if answer != Answer::No || gates_off {
            return;
        }
        // A No the clock went back past still counts.
        self.noes.retain(|at| now.saturating_sub(*at) < COOLDOWN_MS);
        self.noes.push(now);
        if self.noes.len() >= NOES {
            self.cooling_until = Some(now.saturating_add(COOLDOWN_MS));
            self.noes.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Answer, AskRefused, Asks, COOLDOWN_MS, Rate, Rates, TokenBucket};

    // Change `host-unpaced`: no pacing in any build. Far past each old number, in one instant and over a minute, nothing is refused.
    #[test]
    fn nothing_is_paced_far_past_the_old_rates() {
        for gates_off in [false, true] {
            let start = 5_000_000;
            let mut rates = Rates::in_build(gates_off, start);
            for rate in [Rate::Input, Rate::Picture, Rate::Scripting, Rate::Change] {
                // The old numbers were 10 a second, 30, 60 and 30 a minute: a thousand in a single millisecond, then a thousand more, and a single take of a hundred thousand.
                for tick in 0..2_000 {
                    assert!(rates.take(rate, 1, start + tick / 1000), "{rate:?} number {tick}");
                }
                assert!(rates.take(rate, 100_000, start), "{rate:?} in one take");
                assert!(rates.take(rate, 1_000, start - 10_000), "{rate:?} after a clock that went back");
            }
        }
    }

    // The production build keeps both hourly counts, exactly as before; the staging channel's turns them off.
    #[test]
    fn the_hourly_counts_stay_in_production_and_go_in_staging() {
        let mut production = Rates::in_build(false, 0);
        for _ in 0..20 {
            assert!(production.take(Rate::Trash, 1, 0));
        }
        assert!(!production.take(Rate::Trash, 1, 60_000), "the 21st move to the Trash in an hour");
        for _ in 0..10 {
            assert!(production.take_send("com.apple.MobileSMS", 0));
        }
        assert!(!production.take_send("com.apple.MobileSMS", 0));
        assert!(!production.take_send("COM.APPLE.MOBILESMS", 0), "one app whatever its spelling");
        assert!(production.take_send("com.apple.mail", 0), "each app counts apart");
        assert!(production.take_send("com.apple.MobileSMS", 360_000), "an hour's tenth refills one");

        let mut staging = Rates::in_build(true, 0);
        for at in 0..1_000 {
            assert!(staging.take(Rate::Trash, 1, at) && staging.take_send("com.apple.MobileSMS", at), "number {at}");
        }
    }

    // The tests run with every gate on, whatever the channel, so the rates they check are the production ones.
    #[test]
    fn the_rates_a_test_builds_are_production_s() {
        let mut rates = Rates::new(0);
        assert!(rates.take(Rate::Trash, 20, 0) && !rates.take(Rate::Trash, 1, 0));
    }

    #[test]
    fn a_clock_that_goes_back_refills_nothing() {
        let mut bucket = TokenBucket::new(2, 1000, 10_000);
        assert!(bucket.take(2, 10_000));
        assert!(!bucket.take(1, 0));
        assert!(!bucket.take(1, 10_000));
        assert!(bucket.take(1, 10_500));
        let mut huge = TokenBucket::new(u64::MAX, u64::MAX, 0);
        assert!(huge.take(1, u64::MAX));
    }

    #[test]
    fn one_ask_at_a_time() {
        let mut asks = Asks::default();
        let first = asks.open(0).expect("an Ask");
        assert_eq!(asks.open(0).err(), Some(AskRefused::Busy));
        asks.close(first, Answer::Yes, 1);
        assert!(asks.open(2).is_ok());
    }

    #[test]
    fn three_noes_cooldown() {
        let mut asks = Asks::default();
        let no = |asks: &mut Asks, at| {
            let ask = asks.open(at).expect("an Ask");
            asks.close(ask, Answer::No, at);
        };
        no(&mut asks, 0);
        no(&mut asks, 1000);
        let closed = asks.open(2000).expect("an Ask");
        asks.close(closed, Answer::Closed, 2000);
        assert!(!asks.cooling(2000), "an Ask nobody answered isn't a No");
        no(&mut asks, COOLDOWN_MS - 1);
        assert!(asks.cooling(COOLDOWN_MS - 1));
        assert_eq!(asks.open(COOLDOWN_MS).err(), Some(AskRefused::Cooldown));
        assert_eq!(asks.open(2 * COOLDOWN_MS - 2).err(), Some(AskRefused::Cooldown));
        assert_eq!(asks.open(0).err(), Some(AskRefused::Cooldown), "a clock that went back keeps it running");
        let after = asks.open(2 * COOLDOWN_MS - 1).expect("the cooldown ended");
        asks.close(after, Answer::No, 2 * COOLDOWN_MS - 1);
        assert!(!asks.cooling(2 * COOLDOWN_MS - 1), "one No after the cooldown starts a new count");

        // Noes the clock went back past still count: a clock edge never lets more Asks through.
        let mut asks = Asks::default();
        no(&mut asks, 1000);
        no(&mut asks, 2000);
        no(&mut asks, 500);
        assert!(asks.cooling(500) && asks.cooling(2000));

        // Noes spread over more than 10 minutes never start one.
        let mut asks = Asks::default();
        for at in [0, COOLDOWN_MS / 2, COOLDOWN_MS] {
            no(&mut asks, at);
        }
        assert!(!asks.cooling(COOLDOWN_MS));

        // A clock that goes back after a cooldown ended, past a single No, starts none.
        let mut asks = Asks::default();
        for at in [0, 1000, 2000] {
            no(&mut asks, at);
        }
        no(&mut asks, 3 * COOLDOWN_MS);
        assert!(!asks.cooling(3 * COOLDOWN_MS - 1000));
    }

    // The staging channel's build starts no cooldown however many Noes come; the production build's three Noes still do.
    #[test]
    fn noes_start_no_cooldown_in_staging_and_still_do_in_production() {
        for (gates_off, cools) in [(false, true), (true, false)] {
            let mut asks = Asks::default();
            for at in 0..10 {
                let ask = asks.open(at).unwrap_or_else(|refused| panic!("Ask {at} (gates off: {gates_off}): {refused:?}"));
                asks.close_in(gates_off, ask, Answer::No, at);
                if at >= 2 {
                    assert_eq!(asks.cooling(at), cools, "after No {at}");
                    if cools {
                        break;
                    }
                }
            }
            assert_eq!(asks.open(10).is_err(), cools);
        }
    }
}
