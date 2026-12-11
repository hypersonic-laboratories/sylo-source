//! Which runner runs which vector cases. Each side keeps a claims file (`crypto/vectors/coverage.json` for the Rust core and its WebAssembly
//! module, `packages/vectors/coverage.json` for every TypeScript runner, wherever it lives): every claim names a runner, where it lives, a
//! spec, the operations it runs, and, when it runs only some of their cases, which. A runner names the code that runs the cases (the core,
//! the backend, the edge), so the table says where each case runs. A pending entry names cases no code runs yet, the package that will, and
//! why. [`check`] holds every vector file to both.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value as Json};

use crate::VectorFile;

/// One runner's claim on one spec.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Claim {
    /// The runner's name, as the table shows it.
    pub runner: String,
    /// Where the runner lives, from the repository root.
    pub location: String,
    /// The spec.
    pub spec: String,
    /// The operations it runs.
    pub operations: Vec<String>,
    /// The ids of the cases of those operations it runs, or every case of them when `None`.
    pub cases: Option<Vec<String>>,
}

/// Cases no code runs yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pending {
    /// The spec.
    pub spec: String,
    /// The operation.
    pub operation: String,
    /// The case ids, or every case of the operation when `None`.
    pub cases: Option<Vec<String>>,
    /// The package whose code will run them.
    pub package: String,
    /// Why nothing runs them yet.
    pub reason: String,
}

/// One side's claims file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Coverage {
    /// The claims.
    pub claims: Vec<Claim>,
    /// The pending entries.
    pub pending: Vec<Pending>,
}

/// A claims file that can't be read, or doesn't hold claims.
#[derive(Debug)]
pub struct CoverageError(String);

impl fmt::Display for CoverageError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for CoverageError {}

fn fail(path: &Path, message: &str) -> CoverageError {
    CoverageError(format!("{}: {message}", path.display()))
}

/// The repository's root, from this crate's own directory.
fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// The Rust side's claims file.
pub fn rust_side() -> PathBuf {
    root().join("crypto/vectors/coverage.json")
}

/// The TypeScript side's claims file.
pub fn typescript_side() -> PathBuf {
    root().join("packages/vectors/coverage.json")
}

fn members<'a>(json: &'a Json, path: &Path, required: &[&str], optional: &[&str]) -> Result<&'a Map<String, Json>, CoverageError> {
    let Json::Object(map) = json else {
        return Err(fail(path, "an entry isn't an object"));
    };
    if let Some(unknown) = map.keys().find(|key| !required.contains(&key.as_str()) && !optional.contains(&key.as_str())) {
        return Err(fail(path, &format!("an entry has a member `{unknown}` the format doesn't define")));
    }
    if let Some(missing) = required.iter().find(|key| !map.contains_key(**key)) {
        return Err(fail(path, &format!("an entry lacks `{missing}`")));
    }
    Ok(map)
}

fn text(map: &Map<String, Json>, name: &str, path: &Path) -> Result<String, CoverageError> {
    map.get(name).and_then(Json::as_str).filter(|text| !text.is_empty()).map(String::from).ok_or_else(|| fail(path, &format!("`{name}` isn't text")))
}

fn texts(map: &Map<String, Json>, name: &str, path: &Path) -> Result<Vec<String>, CoverageError> {
    let items = map.get(name).and_then(Json::as_array).ok_or_else(|| fail(path, &format!("`{name}` isn't an array")))?;
    items.iter().map(|item| item.as_str().map(String::from).ok_or_else(|| fail(path, &format!("`{name}` holds a non-text item")))).collect()
}

/// Reads a claims file.
///
/// # Errors
/// [`CoverageError`] if it can't be read or breaks the format.
pub fn read(path: &Path) -> Result<Coverage, CoverageError> {
    let text_of_file = std::fs::read_to_string(path).map_err(|error| fail(path, &error.to_string()))?;
    let json: Json = serde_json::from_str(&text_of_file).map_err(|error| fail(path, &error.to_string()))?;
    let top = members(&json, path, &["claims", "pending"], &["notes", "$schema"])?;
    let claims = top
        .get("claims")
        .and_then(Json::as_array)
        .ok_or_else(|| fail(path, "`claims` isn't an array"))?
        .iter()
        .map(|claim| {
            let claim = members(claim, path, &["runner", "where", "spec", "operations"], &["cases"])?;
            Ok(Claim {
                runner: text(claim, "runner", path)?,
                location: text(claim, "where", path)?,
                spec: text(claim, "spec", path)?,
                operations: texts(claim, "operations", path)?,
                cases: if claim.contains_key("cases") { Some(texts(claim, "cases", path)?) } else { None },
            })
        })
        .collect::<Result<_, CoverageError>>()?;
    let pending = top
        .get("pending")
        .and_then(Json::as_array)
        .ok_or_else(|| fail(path, "`pending` isn't an array"))?
        .iter()
        .map(|entry| {
            let entry = members(entry, path, &["spec", "operation", "package", "reason"], &["cases"])?;
            Ok(Pending {
                spec: text(entry, "spec", path)?,
                operation: text(entry, "operation", path)?,
                cases: if entry.contains_key("cases") { Some(texts(entry, "cases", path)?) } else { None },
                package: text(entry, "package", path)?,
                reason: text(entry, "reason", path)?,
            })
        })
        .collect::<Result<_, CoverageError>>()?;
    Ok(Coverage { claims, pending })
}

/// The operations `runner` claims of `spec` in `coverage`, which the runner's own test compares with what it runs.
pub fn claimed(coverage: &Coverage, runner: &str, spec: &str) -> BTreeSet<String> {
    coverage.claims.iter().filter(|claim| claim.runner == runner && claim.spec == spec).flat_map(|claim| claim.operations.iter().cloned()).collect()
}

/// Every vector file under `docs/specs`, as `(spec, major)`.
///
/// # Errors
/// [`CoverageError`] if the directory can't be read.
pub fn vector_files() -> Result<Vec<(String, u32)>, CoverageError> {
    let specs = root().join("docs/specs");
    let mut found = Vec::new();
    for spec in std::fs::read_dir(&specs).map_err(|error| fail(&specs, &error.to_string()))? {
        let spec = spec.map_err(|error| fail(&specs, &error.to_string()))?.path();
        let Some(name) = spec.file_name().and_then(|name| name.to_str()).map(String::from) else {
            continue;
        };
        for file in std::fs::read_dir(&spec).into_iter().flatten().flatten() {
            let file_name = file.file_name();
            let major = file_name
                .to_str()
                .and_then(|file| file.strip_prefix('v'))
                .and_then(|file| file.strip_suffix(".vectors.json"))
                .and_then(|major| major.parse().ok());
            if let Some(major) = major {
                found.push((name.clone(), major));
            }
        }
    }
    found.sort();
    Ok(found)
}

/// One row of the table: a spec's operation, its case count, and the runners that run it, or what it waits for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    /// The spec.
    pub spec: String,
    /// The operation.
    pub operation: String,
    /// How many cases it has.
    pub cases: usize,
    /// The runners that run them, each with how many it runs when that isn't all.
    pub runners: Vec<String>,
    /// The packages its pending cases wait for.
    pub pending: Vec<String>,
}

/// What [`check`] found: the table of which cases run where, and every problem.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Report {
    /// One row per operation of every file.
    pub rows: Vec<Row>,
    /// Cases no runner runs and nothing names pending, claims of operations no file has, and stale pending entries.
    pub problems: Vec<String>,
}

/// Holds every vector file to the claims and pending entries of both sides.
pub fn check(files: &[VectorFile], sides: &[Coverage]) -> Report {
    let mut report = Report::default();
    let claims: Vec<&Claim> = sides.iter().flat_map(|side| side.claims.iter()).collect();
    let pending: Vec<&Pending> = sides.iter().flat_map(|side| side.pending.iter()).collect();
    for file in files {
        let mut operations: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for case in &file.cases {
            operations.entry(case.operation.as_str()).or_default().push(case.id.as_str());
        }
        for (operation, ids) in &operations {
            let mut covered: BTreeSet<&str> = BTreeSet::new();
            let mut runners = Vec::new();
            for claim in claims.iter().filter(|claim| claim.spec == file.spec && claim.operations.iter().any(|claimed| claimed == operation)) {
                if let Some(cases) = &claim.cases {
                    let runs: Vec<&str> = ids.iter().copied().filter(|id| cases.iter().any(|case| case == id)).collect();
                    runners.push(format!("{} ({} of {})", claim.runner, runs.len(), ids.len()));
                    covered.extend(runs);
                } else {
                    runners.push(claim.runner.clone());
                    covered.extend(ids.iter().copied());
                }
            }
            let waiting: Vec<&&Pending> = pending.iter().filter(|entry| entry.spec == file.spec && entry.operation == *operation).collect();
            let waiting_ids: BTreeSet<&str> =
                waiting.iter().flat_map(|entry| entry.cases.as_ref().map_or_else(|| ids.clone(), |cases| cases.iter().map(String::as_str).collect())).collect();
            if covered.iter().any(|id| waiting_ids.contains(id)) {
                report.problems.push(format!("{} {operation}: claimed by {} and still pending", file.spec, runners.join(", ")));
            }
            let unclaimed = ids.iter().filter(|id| !covered.contains(**id) && !waiting_ids.contains(**id)).count();
            if unclaimed > 0 {
                report.problems.push(format!("{} {operation}: {unclaimed} cases no runner runs and nothing names pending", file.spec));
            }
            if let Some(stale) = waiting_ids.iter().find(|id| !ids.contains(*id)) {
                report.problems.push(format!("{} {operation}: pending case `{stale}` isn't in the file", file.spec));
            }
            report.rows.push(Row {
                spec: file.spec.clone(),
                operation: String::from(*operation),
                cases: ids.len(),
                runners,
                pending: waiting.iter().map(|entry| entry.package.clone()).collect(),
            });
        }
        for claim in claims.iter().filter(|claim| claim.spec == file.spec) {
            for operation in claim.operations.iter().filter(|operation| !operations.contains_key(operation.as_str())) {
                report.problems.push(format!("{} claims {} {operation}, which the file has no case of", claim.runner, file.spec));
            }
            let of_its_operations = |id: &str| claim.operations.iter().any(|operation| operations.get(operation.as_str()).is_some_and(|ids| ids.contains(&id)));
            for case in claim.cases.iter().flatten().filter(|case| !of_its_operations(case)) {
                report.problems.push(format!("{} claims {} case `{case}`, which none of its operations has", claim.runner, file.spec));
            }
        }
    }
    let known: BTreeSet<&str> = files.iter().map(|file| file.spec.as_str()).collect();
    for claim in claims.iter().filter(|claim| !known.contains(claim.spec.as_str())) {
        report.problems.push(format!("{} claims spec {}, which has no vector file", claim.runner, claim.spec));
    }
    for entry in pending.iter().filter(|entry| !known.contains(entry.spec.as_str())) {
        report.problems.push(format!("pending {} {}: no such vector file", entry.spec, entry.operation));
    }
    report
}
