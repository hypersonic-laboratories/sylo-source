//! Every case of every vector file runs somewhere: some runner claims its operation, or a pending entry names the package that will run it
//! and why nothing does yet. Run with `--nocapture` to see the table of which cases run where.

use std::error::Error;

use sylo_vectors::coverage::{self, Report};
use sylo_vectors::load;

fn report() -> Result<Report, Box<dyn Error>> {
    let files = coverage::vector_files()?.into_iter().map(|(spec, major)| load(&spec, major)).collect::<Result<Vec<_>, _>>()?;
    let sides = [coverage::read(&coverage::rust_side())?, coverage::read(&coverage::typescript_side())?];
    Ok(coverage::check(&files, &sides))
}

#[test]
fn every_case_runs_somewhere() {
    let report = report().expect("every vector file and both claims files read");
    let table: Vec<String> = report
        .rows
        .iter()
        .map(|row| {
            let waiting = if row.pending.is_empty() { String::new() } else { format!("; pending: {}", row.pending.join(", ")) };
            format!("{:<16} {:<26} {:>4}  {}{waiting}", row.spec, row.operation, row.cases, row.runners.join(", "))
        })
        .collect();
    #[expect(clippy::print_stdout, reason = "the table of which cases run where is this test's report, shown with --nocapture")]
    {
        println!("{}", table.join("\n"));
    }
    assert!(report.problems.is_empty(), "{}", report.problems.join("\n"));
}

#[test]
fn the_check_finds_an_unclaimed_case_a_stale_claim_and_a_stale_pending_entry() {
    let files = vec![load("base64url", 1).expect("the base64url vectors read")];
    let claim = |operations: &[&str]| coverage::Claim {
        runner: String::from("test"),
        location: String::from("here"),
        spec: String::from("base64url"),
        operations: operations.iter().map(|operation| String::from(*operation)).collect(),
        cases: None,
    };
    let side = |claims, pending| coverage::Coverage { claims, pending };
    assert_eq!(coverage::check(&files, &[side(vec![claim(&["encode", "decode"])], vec![])]).problems, Vec::<String>::new());
    assert_eq!(coverage::check(&files, &[side(vec![claim(&["encode"])], vec![])]).problems.len(), 1);
    assert_eq!(coverage::check(&files, &[side(vec![claim(&["encode", "decode", "compress"])], vec![])]).problems.len(), 1);
    let pending = coverage::Pending {
        spec: String::from("base64url"),
        operation: String::from("decode"),
        cases: None,
        package: String::from("packages/none"),
        reason: String::from("a test of the check"),
    };
    assert_eq!(coverage::check(&files, &[side(vec![claim(&["encode"])], vec![pending.clone()])]).problems, Vec::<String>::new());
    assert_eq!(coverage::check(&files, &[side(vec![claim(&["encode", "decode"])], vec![pending])]).problems.len(), 1);
}

#[test]
fn a_runner_may_claim_some_cases_of_an_operation_and_the_check_counts_only_those() {
    let files = vec![load("base64url", 1).expect("the base64url vectors read")];
    let ids: Vec<String> = files[0].cases.iter().filter(|case| case.operation == "decode").map(|case| case.id.clone()).collect();
    let (first, rest) = ids.split_first().expect("decode has cases");
    let claim = |runner: &str, operations: &[&str], cases: Option<Vec<String>>| coverage::Claim {
        runner: String::from(runner),
        location: String::from("here"),
        spec: String::from("base64url"),
        operations: operations.iter().map(|operation| String::from(*operation)).collect(),
        cases,
    };
    let side = |claims| coverage::Coverage { claims, pending: vec![] };
    let whole = claim("whole", &["encode"], None);
    let one = claim("a consumer", &["decode"], Some(vec![first.clone()]));
    let others = claim("another consumer", &["decode"], Some(rest.to_vec()));
    let report = coverage::check(&files, &[side(vec![whole.clone(), one.clone(), others])]);
    assert_eq!(report.problems, Vec::<String>::new());
    let decode = report.rows.iter().find(|row| row.operation == "decode").expect("a row for decode");
    assert_eq!(decode.runners, vec![format!("a consumer (1 of {})", ids.len()), format!("another consumer ({} of {})", rest.len(), ids.len())]);

    assert_eq!(coverage::check(&files, &[side(vec![whole.clone(), one])]).problems.len(), 1);
    let stale = claim("a consumer", &["decode"], Some(vec![String::from("no-such-case")]));
    assert_eq!(coverage::check(&files, &[side(vec![whole, claim("all", &["decode"], None), stale])]).problems.len(), 1);
}
