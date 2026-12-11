//! The app's versions as a computer that hosts compares them itself: `X.Y.Z` for a release, `X.Y.Z-staging.N` for a staging build, and nothing
//! else (no other pre-release, no build metadata), so the agent's own feed reading takes exactly the forms the window's updater takes
//! (`updates::feed::offered`). Ordered as semver orders them: a release after every pre-release of its number, staging builds by their run.
//! This build's own version is the one exception, read without its build metadata (`without_build`), as the window's updater reads its own.

use std::cmp::Ordering;

/// One version in one of the two forms.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Version {
    core: (u64, u64, u64),
    /// The staging build's run, `None` for a release.
    staging: Option<u64>,
}

/// A number as semver writes one: digits, no leading zero but for 0 itself, small enough to hold.
fn number(text: &str) -> Option<u64> {
    let digits = !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()) && (text == "0" || !text.starts_with('0'));
    digits.then(|| text.parse().ok()).flatten()
}

impl Version {
    /// `text` read strictly; `None` for anything but the two forms.
    pub fn parse(text: &str) -> Option<Self> {
        if text.len() > 64 {
            return None;
        }
        let (core, staging) = match text.split_once('-') {
            Some((core, pre)) => (core, Some(number(pre.strip_prefix("staging.")?)?)),
            None => (text, None),
        };
        let mut parts = core.split('.');
        let (major, minor, patch) = (number(parts.next()?)?, number(parts.next()?)?, number(parts.next()?)?);
        parts.next().is_none().then_some(Self { core: (major, minor, patch), staging })
    }

    /// Whether it is in `channel`'s form: a staging build on staging, a release on production.
    pub fn in_channel(&self, channel: &str) -> bool {
        match channel {
            "staging" => self.staging.is_some(),
            "production" => self.staging.is_none(),
            _ => false,
        }
    }
}

impl Ord for Version {
    fn cmp(&self, other: &Self) -> Ordering {
        self.core.cmp(&other.core).then_with(|| match (self.staging, other.staging) {
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Greater,
            (Some(_), None) => Ordering::Less,
            (Some(run), Some(other)) => run.cmp(&other),
        })
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// This build's own version as the agent compares, records and prints it: without the build metadata a release may stamp on it (a PC's staging
/// build carries its run there for Windows' fourth part, `0.0.0-staging.57+57`). Never for a version the feed names, which stays strict.
pub fn without_build(version: &str) -> &str {
    version.split_once('+').map_or(version, |(version, _)| version)
}

/// Whether `offered` may be installed by a build of `channel` running `running` (its build metadata dropped), which once installed `highest`: in
/// the channel's form, and strictly newer than both. The highest only ever raises the floor; it never lets a version in that the running one alone wouldn't.
pub fn may_install(channel: &str, running: &str, highest: Option<&str>, offered: &str) -> bool {
    let (Some(running), Some(offered)) = (Version::parse(without_build(running)), Version::parse(offered)) else {
        return false;
    };
    let floor = highest.and_then(Version::parse).filter(|highest| *highest > running).unwrap_or_else(|| running.clone());
    running.in_channel(channel) && offered.in_channel(channel) && offered > floor
}

#[cfg(test)]
mod tests {
    use super::{Version, may_install};

    #[test]
    fn only_the_two_forms_are_read() {
        for good in ["1.2.3", "0.0.0-staging.57", "10.0.1-staging.0"] {
            assert!(Version::parse(good).is_some(), "{good}");
        }
        for bad in ["1.2", "1.2.3.4", "v1.2.3", "1.2.3-beta.1", "1.2.3+meta", "1.2.3-staging.", "01.2.3", "1.2.3-staging.07", "1.2.x", "", "1..3"] {
            assert!(Version::parse(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn versions_order_as_semver_does() {
        let order = ["0.0.0-staging.9", "0.0.0-staging.10", "0.0.0", "0.0.1-staging.1", "0.1.0", "1.0.0"];
        for pair in order.windows(2) {
            assert!(Version::parse(pair[0]) < Version::parse(pair[1]), "{pair:?}");
        }
    }

    #[test]
    fn only_a_newer_build_of_the_same_channel_is_installed_and_the_highest_only_raises_the_floor() {
        assert!(may_install("staging", "0.0.0-staging.5", None, "0.0.0-staging.6"));
        assert!(!may_install("staging", "0.0.0-staging.5", None, "0.0.0-staging.5"), "the same build");
        assert!(!may_install("staging", "0.0.0-staging.5", None, "0.0.0-staging.4"), "an older one");
        assert!(!may_install("staging", "0.0.0-staging.5", None, "0.0.1"), "the other channel's");
        assert!(!may_install("production", "1.0.0", None, "1.0.1-staging.3"));
        assert!(may_install("production", "1.0.0", None, "1.0.1"));
        // Once 7 was installed, a feed offering 6 to a Mac that went back to 5 is still refused.
        assert!(!may_install("staging", "0.0.0-staging.5", Some("0.0.0-staging.7"), "0.0.0-staging.6"));
        assert!(may_install("staging", "0.0.0-staging.5", Some("0.0.0-staging.7"), "0.0.0-staging.8"));
        // A highest below the running one (a record from before) lowers nothing.
        assert!(!may_install("staging", "0.0.0-staging.5", Some("0.0.0-staging.1"), "0.0.0-staging.3"));
        assert!(!may_install("staging", "0.0.0-staging.5", Some("garbage"), "0.0.0-staging.4"));
    }

    #[test]
    fn this_builds_own_version_is_compared_without_its_build_metadata_and_the_feeds_stays_strict() {
        // A PC's staging build knows itself as `0.0.0-staging.2401+2401`, the run stamped again for Windows' fourth part.
        let running = "0.0.0-staging.2401+2401";
        assert!(may_install("staging", running, None, "0.0.0-staging.2443"));
        for not_newer in ["0.0.0-staging.2401", "0.0.0-staging.2400", "0.0.0-staging.9"] {
            assert!(!may_install("staging", running, None, not_newer), "{not_newer}");
        }
        assert!(may_install("staging", running, Some("0.0.0-staging.2443"), "0.0.0-staging.2449"), "the highest still raises the floor");
        assert!(!may_install("staging", running, Some("0.0.0-staging.2443"), "0.0.0-staging.2420"));
        assert!(!may_install("staging", running, None, "0.0.1"), "nor the other channel's");
        assert!(may_install("production", "1.2.3+45", None, "1.2.4"));
        for not_newer in ["1.2.3", "1.2.2", "1.0.0"] {
            assert!(!may_install("production", "1.2.3+45", None, not_newer), "{not_newer}");
        }
        assert!(!may_install("production", "1.2.3+45", None, "1.2.4-staging.1"));
        // A version the feed names with build metadata is no version at all.
        assert!(!may_install("staging", running, None, "0.0.0-staging.2443+2443"));
        assert!(!may_install("production", "1.2.3", None, "1.2.4+1"));
        assert!(Version::parse("0.0.0-staging.2443+2443").is_none());
        assert!(!may_install("staging", "+2401", None, "0.0.0-staging.2443"), "nor is metadata alone a running version");
    }
}
