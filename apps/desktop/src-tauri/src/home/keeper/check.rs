//! The keeper's checks of a home's release in their order (key release spec, rule 62; operation `home_release_check`), its choice of a kept
//! receipt (rule 66, as rule 33 says) and its log (rule 63), over what each step finds. The keeper's own `redeem` asks each step only when the
//! one before passed, so nothing is fetched, opened or derived for a request an earlier step refuses; the spec's vectors run the same order
//! over given results.

/// A refusal: the code, with the crypto objects spec's code as `detail` where rule 26 gives one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    pub code: &'static str,
    pub detail: Option<String>,
}

fn refuse(code: &'static str) -> Refusal {
    Refusal { code, detail: None }
}

fn refuse_with(code: &'static str, detail: String) -> Refusal {
    Refusal { code, detail: Some(detail) }
}

/// What a request passes to: a release made afresh, or a kept one served again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Release,
    Retry,
}

/// The kind of the root intent: a routine's, a task's or a web intent's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Routine,
    Task,
    Web,
}

/// The keeper's clock against the edge's (rule 65).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Clock {
    Ok,
    /// More than five minutes off the newest edge time.
    Skew,
    /// No edge time taken in the last ten minutes.
    None,
}

/// What each step finds, asked in rule 62's order. Each result is `Ok(())` or the crypto objects spec's (or rule 12's) code.
pub trait Steps {
    /// Step 1: the activation key object, and that it is the runtime's.
    fn activation(&mut self) -> Result<(), String>;
    /// Step 2.
    fn clock(&mut self) -> Clock;
    /// Step 3: the chain checked against the pin; `not_home` for a last head that doesn't name this device as the home.
    fn chain(&mut self) -> Result<(), String>;
    /// Step 4: the intent, and a renewal's parent.
    fn intent(&mut self) -> Result<(), String>;
    /// The root's kind, read once the intent passed.
    fn kind(&mut self) -> Kind;
    /// Whether the request names an occurrence.
    fn has_occurrence(&self) -> bool;
    /// Whether the request carries a proof.
    fn has_proof(&self) -> bool;
    /// Step 5, for a routine with an occurrence: the due check.
    fn due(&mut self) -> Result<(), String>;
    /// Step 5, for a web intent with a proof: the channel proof.
    fn proof(&mut self) -> Result<(), String>;
    /// Step 6, for a routine: the inactivity rule at home.
    fn active(&mut self) -> bool;
    /// Whether the keeper keeps a receipt for this root and occurrence (a task or web intent: this activation) whose `aud` is this one.
    fn kept(&mut self) -> bool;
    /// Whether the occurrence was served before.
    fn known(&mut self) -> bool;
    /// The root's occurrences served (a task's or web intent's releases made), and its `releases`.
    fn served(&mut self) -> u64;
    fn releases(&mut self) -> u64;
    /// The releases made for this occurrence.
    fn made(&mut self) -> u64;
    /// Step 8: the keys, `key_mismatch` for a secret that doesn't match the chain.
    fn keys(&mut self) -> Result<(), String>;
    /// How many scope epochs step 8 gave.
    fn left(&mut self) -> usize;
    /// Whether they include every one the kept receipt names.
    fn covered(&mut self) -> bool;
    /// Rule 63: the Unlock Log entry of a release made afresh, appended (true) or not.
    fn logged(&mut self) -> bool;
}

/// The releases one occurrence may have (rule 15).
const RELEASES_PER_OCCURRENCE: u64 = 4;

/// Rule 62's order, rule 66's choice of a kept receipt and rule 63's log.
///
/// # Errors
/// The first refusal that applies, `unavailable` among them.
pub fn home_release_check(steps: &mut dyn Steps) -> Result<Outcome, Refusal> {
    steps.activation().map_err(|code| refuse_with("activation_refused", code))?;
    match steps.clock() {
        Clock::Ok => {}
        Clock::Skew => return Err(refuse("clock_skew")),
        Clock::None => return Err(refuse("unavailable")),
    }
    match steps.chain() {
        Ok(()) => {}
        Err(code) if code == "not_home" => return Err(refuse("not_home")),
        Err(code) if code == "unavailable" => return Err(refuse("unavailable")),
        Err(code) => return Err(refuse_with("chain_refused", code)),
    }
    steps.intent().map_err(|code| refuse_with("intent_refused", code))?;
    let kind = steps.kind();
    occurrence(steps, kind)?;
    if kind == Kind::Routine && !steps.active() {
        return Err(refuse("inactive"));
    }
    let kept = steps.kept();
    if !kept && spent(steps, kind) {
        return Err(refuse("budget_exhausted"));
    }
    match steps.keys() {
        Ok(()) => {}
        Err(code) if code == "unavailable" => return Err(refuse("unavailable")),
        Err(code) => return Err(refuse_with("release_refused", code)),
    }
    if steps.left() == 0 {
        return Err(refuse("nothing_released"));
    }
    if kept && steps.covered() {
        return Ok(Outcome::Retry);
    }
    if steps.logged() { Ok(Outcome::Release) } else { Err(refuse("unavailable")) }
}

// Step 5: a routine's occurrence, which must be asked for and due, and no proof; a task takes neither; a web intent takes no occurrence and a
// proof that verifies.
fn occurrence(steps: &mut dyn Steps, kind: Kind) -> Result<(), Refusal> {
    match kind {
        Kind::Task => (!steps.has_occurrence() && !steps.has_proof()).then_some(()).ok_or_else(|| refuse("invalid_request")),
        Kind::Web => {
            if steps.has_occurrence() || !steps.has_proof() {
                return Err(refuse("invalid_request"));
            }
            steps.proof().map_err(|code| refuse_with("companion_refused", code))
        }
        Kind::Routine => {
            if !steps.has_occurrence() {
                return Err(refuse("invalid_request"));
            }
            steps.due().map_err(|code| match code.as_str() {
                "not_an_occurrence" => refuse("not_an_occurrence"),
                "not_due" => refuse("not_due"),
                "too_late" => refuse("too_late"),
                _ => refuse("invalid_schedule"),
            })?;
            if steps.has_proof() { Err(refuse("invalid_request")) } else { Ok(()) }
        }
    }
}

// Step 7: a routine's served occurrences against `releases`, and one occurrence's releases against four; a task's or web intent's releases
// against its own.
fn spent(steps: &mut dyn Steps, kind: Kind) -> bool {
    if kind != Kind::Routine {
        return steps.served() >= steps.releases();
    }
    if steps.known() { steps.made() >= RELEASES_PER_OCCURRENCE } else { steps.served() >= steps.releases() }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::{Clock, Kind, Outcome, Steps, home_release_check};

    /// One vector's inputs, as the steps' results.
    struct Given<'a>(&'a Value);

    impl Given<'_> {
        fn code(&self, name: &str) -> Result<(), String> {
            match self.0[name].as_str() {
                Some("ok") => Ok(()),
                Some(code) => Err(String::from(code)),
                None => panic!("no {name}"),
            }
        }

        fn number(&self, name: &str) -> u64 {
            self.0[name].as_u64().unwrap_or_else(|| panic!("no {name}"))
        }

        fn flag(&self, name: &str) -> bool {
            self.0[name].as_bool().unwrap_or_else(|| panic!("no {name}"))
        }
    }

    impl Steps for Given<'_> {
        fn activation(&mut self) -> Result<(), String> {
            self.code("activation")
        }
        fn clock(&mut self) -> Clock {
            match self.0["clock"].as_str() {
                Some("ok") => Clock::Ok,
                Some("skew") => Clock::Skew,
                Some("none") => Clock::None,
                other => panic!("clock {other:?}"),
            }
        }
        fn chain(&mut self) -> Result<(), String> {
            self.code("chain")
        }
        fn intent(&mut self) -> Result<(), String> {
            self.code("intent")
        }
        fn kind(&mut self) -> Kind {
            match self.0["kind"].as_str() {
                Some("routine") => Kind::Routine,
                Some("task") => Kind::Task,
                Some("web") => Kind::Web,
                other => panic!("kind {other:?}"),
            }
        }
        fn has_occurrence(&self) -> bool {
            !self.0["occurrence"].is_null()
        }
        fn has_proof(&self) -> bool {
            self.0.get("proof").is_some_and(|proof| !proof.is_null())
        }
        fn due(&mut self) -> Result<(), String> {
            self.code("due")
        }
        fn proof(&mut self) -> Result<(), String> {
            self.code("proof")
        }
        fn active(&mut self) -> bool {
            self.flag("active")
        }
        fn kept(&mut self) -> bool {
            self.flag("kept")
        }
        fn known(&mut self) -> bool {
            self.flag("known")
        }
        fn served(&mut self) -> u64 {
            self.number("served")
        }
        fn releases(&mut self) -> u64 {
            self.number("releases")
        }
        fn made(&mut self) -> u64 {
            self.number("made")
        }
        fn keys(&mut self) -> Result<(), String> {
            self.code("keys")
        }
        fn left(&mut self) -> usize {
            usize::try_from(self.number("left")).expect("a count")
        }
        fn covered(&mut self) -> bool {
            self.flag("covered")
        }
        fn logged(&mut self) -> bool {
            self.flag("logged")
        }
    }

    /// This runner's claim in crypto/vectors/coverage.json, which crypto/vectors/tests/coverage.rs holds every vector file to: exactly the
    /// operation it runs.
    #[test]
    fn its_claim_names_exactly_what_runs_here() {
        let claims: Value = serde_json::from_str(include_str!("../../../../../../crypto/vectors/coverage.json")).expect("the claims");
        let mine: Vec<&Value> = claims["claims"].as_array().expect("claims").iter().filter(|claim| claim["runner"] == "desktop keeper (Rust)").collect();
        assert_eq!(mine.len(), 1);
        assert_eq!(mine[0]["spec"], "key-release");
        assert_eq!(mine[0]["operations"], serde_json::json!(["home_release_check"]));
        assert!(mine[0].get("cases").is_none(), "every case of it");
    }

    /// The key release spec's `home_release_check` cases (version 1.5), every one, through the keeper's own order.
    #[test]
    fn the_spec_s_home_release_vectors_pass_through_the_keeper() {
        let file: Value = serde_json::from_str(include_str!("../../../../../../docs/specs/key-release/v1.vectors.json")).expect("the vectors");
        let cases: Vec<&Value> = file["cases"].as_array().expect("cases").iter().filter(|case| case["operation"] == "home_release_check").collect();
        assert!(cases.len() >= 37, "every case of version 1.5: {}", cases.len());
        for case in cases {
            let got = home_release_check(&mut Given(&case["inputs"]));
            match case["error"].as_str() {
                Some(code) => assert_eq!(got.map_err(|refusal| refusal.code), Err(code), "{}", case["id"]),
                None => {
                    let outcome = match case["expected"]["outcome"].as_str() {
                        Some("release") => Outcome::Release,
                        Some("retry") => Outcome::Retry,
                        other => panic!("outcome {other:?}"),
                    };
                    assert_eq!(got, Ok(outcome), "{}", case["id"]);
                }
            }
        }
    }
}
