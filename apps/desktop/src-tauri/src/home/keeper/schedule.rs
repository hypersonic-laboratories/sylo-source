//! A routine's schedule, its occurrences and the due check (key release spec, rules 8, 9 and 12), as the keeper decides them for a home's
//! release: the same text the key-release Worker and your Sylo follow (`@sylo/protocol/keyrelease/schedule`), here over the system's own time
//! zone database (Core Foundation's on a Mac, ICU's on Windows), so a zone the computer knows names the instants the person's device meant.
//!
//! A wall-clock time is written as the UTC time with the same date and clock reading, in milliseconds. A time that occurs twice is the earlier;
//! one in a gap takes the offset in force just before it (ECMAScript Temporal's `compatible`), as rule 9 says.

#![allow(unsafe_code)]

use std::collections::BTreeSet;

#[cfg(target_os = "macos")]
use core_foundation::array::CFArray;
#[cfg(target_os = "macos")]
use core_foundation::base::{TCFType, kCFAllocatorDefault};
#[cfg(target_os = "macos")]
use core_foundation::string::CFString;
#[cfg(target_os = "macos")]
use core_foundation::timezone::{CFTimeZone, CFTimeZoneCopyKnownNames, CFTimeZoneCreateWithName, CFTimeZoneGetSecondsFromGMT};
use serde_json::Value;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
use self::windows::{Zone, zone};
#[cfg(target_os = "macos")]
type Zone = CFTimeZone;

/// How early an occurrence may be asked for: the crypto objects spec's two minutes of skew.
pub const EARLY_MS: i64 = 120_000;
/// How late an occurrence may still be served, unless the next one begins first (provisional).
pub const LATE_MS: i64 = 21_600_000;
const MAX_TIMES: usize = 48;
/// The most entries `dates` takes: the days 1 to 31 and the last.
const MAX_DATES: usize = 32;
/// In `dates`, the last day of whichever month it is.
const LAST_DATE: i64 = -1;
/// How far apart two occurrences of a schedule with `dates` are at most, in days: the 31st alone, from March to May (rule 9).
const DATES_GAP_DAYS: usize = 62;
const MINUTES_PER_DAY: i64 = 1440;
const DAY_MS: i64 = 86_400_000;
/// How far a zone's clock runs ahead of UTC at most, and behind it, each with an hour to spare.
const AHEAD_MS: i64 = 15 * 3_600_000;
const BEHIND_MS: i64 = 13 * 3_600_000;
/// Seconds from 1970 to Core Foundation's reference date, 2001-01-01.
#[cfg(target_os = "macos")]
const CF_EPOCH_S: f64 = 978_307_200.0;

/// A schedule `check` took.
#[derive(Clone, Debug)]
pub struct Schedule {
    zone: Zone,
    at: Vec<i64>,
    days: Option<BTreeSet<i64>>,
    dates: Option<BTreeSet<i64>>,
}

/// Why the due check refuses, in its order (rule 12).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    InvalidSchedule,
    NotAnOccurrence,
    NotDue,
    TooLate,
}

impl Refused {
    pub const fn code(self) -> &'static str {
        match self {
            Self::InvalidSchedule => "invalid_schedule",
            Self::NotAnOccurrence => "not_an_occurrence",
            Self::NotDue => "not_due",
            Self::TooLate => "too_late",
        }
    }
}

/// Rule 8: exactly `tz`, `at` and optionally `days` or `dates` (not both), each within its row, the zone one this Mac knows.
///
/// # Errors
/// [`Refused::InvalidSchedule`].
pub fn check(value: &Value) -> Result<Schedule, Refused> {
    let refused = Refused::InvalidSchedule;
    let members = value.as_object().ok_or(refused)?;
    if !members.keys().all(|name| matches!(name.as_str(), "tz" | "at" | "days" | "dates")) {
        return Err(refused);
    }
    let tz = members.get("tz").and_then(Value::as_str).ok_or(refused)?;
    let first_letter = tz.bytes().next().is_some_and(|byte| byte.is_ascii_alphabetic());
    let spelled = tz.len() <= 64 && tz.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'+' | b'/' | b'-'));
    if !first_letter || !spelled {
        return Err(refused);
    }
    let zone = zone(tz).ok_or(refused)?;
    let at = increasing(members.get("at"), MAX_TIMES, 0, MINUTES_PER_DAY - 1).ok_or(refused)?;
    if members.contains_key("days") && members.contains_key("dates") {
        return Err(refused);
    }
    let days = match members.get("days") {
        None => None,
        Some(days) => Some(increasing(Some(days), 7, 1, 7).ok_or(refused)?.into_iter().collect()),
    };
    let dates = match members.get("dates") {
        None => None,
        Some(dates) => Some(dates_of(dates).ok_or(refused)?),
    };
    Ok(Schedule { zone, at, days, dates })
}

/// 1 to 32 integers: the days 1 to 31 strictly increasing, then -1 (the month's last day) if it is there.
fn dates_of(value: &Value) -> Option<BTreeSet<i64>> {
    let items = value.as_array()?;
    if items.is_empty() || items.len() > MAX_DATES {
        return None;
    }
    let numbers: Vec<i64> = items.iter().map(|item| item.as_i64().filter(|_| item.is_i64())).collect::<Option<_>>()?;
    let days = match numbers.split_last() {
        Some((&LAST_DATE, rest)) => rest,
        _ => &numbers[..],
    };
    let in_order = days.iter().all(|day| (1..=31).contains(day)) && days.windows(2).all(|pair| pair[0] < pair[1]);
    in_order.then(|| numbers.into_iter().collect())
}

/// The day of the month of the `days`th day since 1970-01-01 (the civil calendar, proleptic Gregorian).
const fn day_of_month(days: i64) -> i64 {
    let shifted = days + 719_468;
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_from_march = (5 * day_of_year + 2) / 153;
    day_of_year - (153 * month_from_march + 2) / 5 + 1
}

/// Whether the wall-clock day starting at `day` is one of `dates`: its day of the month, or the last of the month when -1 is listed.
fn is_listed_date(dates: &BTreeSet<i64>, day: i64) -> bool {
    let number = day.div_euclid(DAY_MS);
    dates.contains(&day_of_month(number)) || (dates.contains(&LAST_DATE) && day_of_month(number + 1) == 1)
}

/// Strictly increasing integers from `low` to `high`, 1 to `most` of them.
fn increasing(value: Option<&Value>, most: usize, low: i64, high: i64) -> Option<Vec<i64>> {
    let items = value?.as_array()?;
    if items.is_empty() || items.len() > most {
        return None;
    }
    let numbers: Vec<i64> = items.iter().map(|item| item.as_i64().filter(|number| (low..=high).contains(number) && item.is_i64())).collect::<Option<_>>()?;
    numbers.windows(2).all(|pair| pair[0] < pair[1]).then_some(numbers)
}

/// The zone a name names, a zone's or a link's, its letters matched without regard to case, as ECMA-402 matches them; never an
/// abbreviation or an offset.
#[cfg(target_os = "macos")]
fn zone(name: &str) -> Option<CFTimeZone> {
    let named = |name: &str| {
        let text = CFString::new(name);
        // SAFETY: a live string for the call; the zone made, if any, is this function's under the create rule.
        let made = unsafe { CFTimeZoneCreateWithName(kCFAllocatorDefault, text.as_concrete_TypeRef(), 0) };
        // SAFETY: a zone the create call just gave, owned here.
        (!made.is_null()).then(|| unsafe { CFTimeZone::wrap_under_create_rule(made) })
    };
    if let Some(found) = named(name) {
        return Some(found);
    }
    // SAFETY: the array of the database's names, owned here under the create rule.
    let known: CFArray<CFString> = unsafe { CFArray::wrap_under_create_rule(CFTimeZoneCopyKnownNames()) };
    let spelled = known.iter().map(|known| known.to_string()).find(|known| known.eq_ignore_ascii_case(name))?;
    named(&spelled)
}

impl Schedule {
    /// The zone's UTC offset at `instant`, in milliseconds.
    #[cfg(target_os = "windows")]
    fn offset(&self, instant: i64) -> i64 {
        self.zone.offset(instant)
    }

    /// The zone's UTC offset at `instant`, in milliseconds.
    #[cfg(target_os = "macos")]
    fn offset(&self, instant: i64) -> i64 {
        #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation)]
        let seconds = {
            let at = (instant.div_euclid(1000)) as f64 - CF_EPOCH_S;
            // SAFETY: a live zone for the call.
            unsafe { CFTimeZoneGetSecondsFromGMT(self.zone.as_concrete_TypeRef(), at) as i64 }
        };
        seconds * 1000
    }

    /// The local date of `instant`, as the wall-clock midnight starting it.
    fn date(&self, instant: i64) -> i64 {
        (instant + self.offset(instant)).div_euclid(DAY_MS) * DAY_MS
    }

    /// The instant a wall-clock time names (rule 9).
    fn instant(&self, wall: i64) -> i64 {
        let before = self.offset(wall - DAY_MS);
        let after = self.offset(wall + DAY_MS);
        if before == after {
            return wall - before;
        }
        [wall - before, wall - after].into_iter().filter(|time| self.offset(*time) == wall - time).min().unwrap_or(wall - before)
    }

    /// The first `count` occurrences at or after `from` (rule 9), and none after `until`.
    pub fn occurrences(&self, from: i64, count: usize, until: i64) -> Vec<i64> {
        let start = self.date(from) - DAY_MS;
        let mut found = BTreeSet::new();
        // Each listed day holds at least one occurrence, and a week holds at least one listed day (two months, one listed date).
        let reach = if self.dates.is_some() { DATES_GAP_DAYS } else { 7 };
        let span = i64::try_from(reach * count + 4).unwrap_or(i64::MAX);
        for index in 0..span {
            let day = start + index * DAY_MS;
            let earliest = day - AHEAD_MS;
            if earliest > until {
                break;
            }
            let held: Vec<i64> = found.iter().copied().filter(|time| *time >= from && *time <= until).collect();
            if held.len() >= count && held.get(count - 1).is_some_and(|last| earliest > *last) {
                break;
            }
            let weekday = (day.div_euclid(DAY_MS) + 4).rem_euclid(7);
            let iso = if weekday == 0 { 7 } else { weekday };
            let listed = match &self.dates {
                Some(dates) => is_listed_date(dates, day),
                None => self.days.as_ref().is_none_or(|days| days.contains(&iso)),
            };
            if listed {
                for minutes in &self.at {
                    let wall = day + minutes * 60_000;
                    if wall + BEHIND_MS >= from {
                        found.insert(self.instant(wall));
                    }
                }
            }
        }
        found.into_iter().filter(|time| *time >= from && *time <= until).take(count).collect()
    }
}

/// Rule 12: whether `occurrence` is served at `now`, for a root whose schedule and `nbf` these are, given when the keeper's storage began.
/// Gives the occurrence's end.
///
/// # Errors
/// The first [`Refused`] that applies.
pub fn due(schedule: &Value, nbf: i64, since: i64, occurrence: i64, now: i64) -> Result<i64, Refused> {
    let schedule = check(schedule)?;
    if schedule.occurrences(occurrence, 1, i64::MAX).first() != Some(&occurrence) || occurrence < nbf {
        return Err(Refused::NotAnOccurrence);
    }
    if now < occurrence - EARLY_MS {
        return Err(Refused::NotDue);
    }
    let next = schedule.occurrences(occurrence + 1, 1, i64::MAX).first().copied().unwrap_or(i64::MAX);
    let until = next.min(occurrence + LATE_MS);
    if now >= until || occurrence < since {
        return Err(Refused::TooLate);
    }
    Ok(until)
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{Refused, check, day_of_month, due};

    /// The civil calendar's day of the month, against dates worked out by hand: a leap February, a century that isn't one, the epoch.
    #[test]
    fn the_day_of_the_month_follows_the_calendar() {
        assert_eq!(day_of_month(0), 1);
        assert_eq!(day_of_month(-1), 31);
        // 2000-02-29 is 11016 days after 1970-01-01, and the day after it is March 1.
        assert_eq!(day_of_month(11_016), 29);
        assert_eq!(day_of_month(11_017), 1);
        // 2028-02-29 is 21243 days after it.
        assert_eq!(day_of_month(21_243), 29);
        assert_eq!(day_of_month(21_244), 1);
        // 2100 is not a leap year: 2100-02-28 is 47540 days after the epoch.
        assert_eq!(day_of_month(47_540), 28);
        assert_eq!(day_of_month(47_541), 1);
    }

    /// Rule 8's dates, in the members that matter beside the vectors: both `days` and `dates` is refused, and so is a float.
    #[test]
    fn dates_are_refused_beside_days_and_when_not_integers() {
        assert!(check(&json!({"tz": "UTC", "at": [540], "dates": [1, 15, -1]})).is_ok());
        assert!(check(&json!({"tz": "UTC", "at": [540], "dates": [-1]})).is_ok());
        for bad in [json!({"days": [1], "dates": [1]}), json!({"dates": [1.5]}), json!({"dates": [1.0]}), json!({"dates": [-1, 1]}), json!({"dates": []})] {
            let mut schedule = json!({"tz": "UTC", "at": [540]});
            schedule.as_object_mut().expect("a map").extend(bad.as_object().expect("a map").clone());
            assert_eq!(check(&schedule).err(), Some(Refused::InvalidSchedule), "{schedule}");
        }
    }

    /// The key release spec's own cases for the schedule, its occurrences and the due check, every one, through this Mac's zone database:
    /// the keeper names the instants the Worker and your Sylo name.
    #[test]
    fn the_spec_s_schedule_vectors_hold_on_this_mac() {
        let file: Value = serde_json::from_str(include_str!("../../../../../../docs/specs/key-release/v1.vectors.json")).expect("the vectors");
        let mut ran = 0;
        for case in file["cases"].as_array().expect("cases") {
            let (operation, inputs, id) = (case["operation"].as_str().expect("an operation"), &case["inputs"], &case["id"]);
            let refused = case["error"].as_str();
            let int = |name: &str| inputs[name].as_i64().expect(name);
            match operation {
                "check_schedule" => {
                    let got = check(&inputs["schedule"]).map(|_| ()).map_err(Refused::code);
                    assert_eq!(got.err(), refused, "{id}");
                }
                "occurrences" => {
                    let got =
                        check(&inputs["schedule"]).map(|schedule| schedule.occurrences(int("from"), usize::try_from(int("count")).expect("a count"), i64::MAX));
                    match refused {
                        Some(code) => assert_eq!(got.err().map(Refused::code), Some(code), "{id}"),
                        None => assert_eq!(json!(got.expect("occurrences")), case["expected"]["times"], "{id}"),
                    }
                }
                "due_check" => {
                    let got = due(&inputs["schedule"], int("nbf"), int("since"), int("occurrence"), int("now"));
                    match refused {
                        Some(code) => assert_eq!(got.err().map(Refused::code), Some(code), "{id}"),
                        None => assert_eq!(Some(got.expect("due")), case["expected"]["until"].as_i64(), "{id}"),
                    }
                }
                _ => continue,
            }
            ran += 1;
        }
        assert!(ran > 50, "the schedule's cases ran: {ran}");
    }

    /// This runner's claim in crypto/vectors/coverage.json: exactly the three operations it runs, every case of each.
    #[test]
    fn its_claim_names_exactly_what_runs_here() {
        let claims: Value = serde_json::from_str(include_str!("../../../../../../crypto/vectors/coverage.json")).expect("the claims");
        let mine: Vec<&Value> =
            claims["claims"].as_array().expect("claims").iter().filter(|claim| claim["runner"] == "desktop keeper's schedule (Rust)").collect();
        assert_eq!(mine.len(), 1);
        assert_eq!(mine[0]["spec"], "key-release");
        assert_eq!(mine[0]["operations"], json!(["check_schedule", "occurrences", "due_check"]));
        assert!(mine[0].get("cases").is_none(), "every case of them");
    }
}
