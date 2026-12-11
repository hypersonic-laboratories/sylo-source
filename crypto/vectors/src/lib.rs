//! Loads the shared test-vector files under `docs/specs` and runs every case through a check.
//! The file format is described in `docs/specs/README.md` and `docs/specs/vectors.schema.json`.

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fmt;
use std::path::{Path, PathBuf};

use serde_json::{Map, Number, Value as Json};

pub mod coverage;

/// The largest magnitude an integer in a vector file may have, 2^53 - 1: every implementation, JavaScript's included, reads it exactly.
pub const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// One spec's vectors for one major version: the contents of `docs/specs/<spec>/v<major>.vectors.json`, or of all its parts in order when the file
/// is written in parts (`v<major>.part<n>.vectors.json` from 2 on).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VectorFile {
    /// The spec's subject, which is also its directory under `docs/specs`.
    pub spec: String,
    /// The spec version these cases belong to.
    pub version: Version,
    /// Every case, in file order, a later part's after an earlier one's. Ids are unique across the parts.
    pub cases: Vec<Case>,
}

/// A spec version, `major.minor`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version {
    /// Goes up when the contract breaks.
    pub major: u32,
    /// Goes up when the contract grows in a way the version before already allowed for.
    pub minor: u32,
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}", self.major, self.minor)
    }
}

/// One test case.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Case {
    /// Unique within the file, in kebab-case.
    pub id: String,
    /// What the case checks, in a sentence.
    pub description: String,
    /// The spec operation the case exercises, in `snake_case`.
    pub operation: String,
    /// The operation's named inputs.
    pub inputs: Fields,
    /// What the operation must produce.
    pub outcome: Outcome,
}

/// What a case expects of its operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The operation succeeds with these named outputs.
    Expected(Fields),
    /// The operation fails with this code from the spec's error table.
    Error(String),
}

/// A value in a case's inputs or outputs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Value {
    /// JSON `null`.
    Null,
    /// JSON `true` or `false`.
    Bool(bool),
    /// An integer within plus or minus [`MAX_SAFE_INTEGER`].
    Integer(i64),
    /// A JSON string.
    Text(String),
    /// A byte string, written in the file as `{"hex": "..."}`.
    Bytes(Vec<u8>),
    /// A JSON array.
    Array(Vec<Value>),
    /// Any other JSON object.
    Object(Fields),
}

impl Value {
    /// The value's type, as the format names it.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Null => "null",
            Self::Bool(_) => "boolean",
            Self::Integer(_) => "integer",
            Self::Text(_) => "text",
            Self::Bytes(_) => "bytes",
            Self::Array(_) => "array",
            Self::Object(_) => "object",
        }
    }
}

/// Named values: a case's inputs or expected outputs, or a nested object.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Fields(BTreeMap<String, Value>);

impl Fields {
    /// The field names, sorted.
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.0.keys().map(String::as_str)
    }

    /// The value of field `name`, whatever its type.
    ///
    /// # Errors
    /// [`FieldError`] if the field is missing.
    pub fn get(&self, name: &str) -> Result<&Value, FieldError> {
        self.0.get(name).ok_or_else(|| FieldError { name: name.to_owned(), problem: FieldProblem::Missing })
    }

    /// Field `name` as bytes.
    ///
    /// # Errors
    /// [`FieldError`] if the field is missing or isn't bytes.
    pub fn bytes(&self, name: &str) -> Result<&[u8], FieldError> {
        self.typed(name, "bytes", |value| if let Value::Bytes(bytes) = value { Some(bytes.as_slice()) } else { None })
    }

    /// Field `name` as text.
    ///
    /// # Errors
    /// [`FieldError`] if the field is missing or isn't text.
    pub fn text(&self, name: &str) -> Result<&str, FieldError> {
        self.typed(name, "text", |value| if let Value::Text(text) = value { Some(text.as_str()) } else { None })
    }

    /// Field `name` as an integer.
    ///
    /// # Errors
    /// [`FieldError`] if the field is missing or isn't an integer.
    pub fn integer(&self, name: &str) -> Result<i64, FieldError> {
        self.typed(name, "integer", |value| if let Value::Integer(integer) = value { Some(*integer) } else { None })
    }

    /// Field `name` as a boolean.
    ///
    /// # Errors
    /// [`FieldError`] if the field is missing or isn't a boolean.
    pub fn boolean(&self, name: &str) -> Result<bool, FieldError> {
        self.typed(name, "boolean", |value| if let Value::Bool(boolean) = value { Some(*boolean) } else { None })
    }

    /// Field `name` as a nested object.
    ///
    /// # Errors
    /// [`FieldError`] if the field is missing or isn't an object.
    pub fn object(&self, name: &str) -> Result<&Fields, FieldError> {
        self.typed(name, "object", |value| if let Value::Object(fields) = value { Some(fields) } else { None })
    }

    /// Field `name` as an array.
    ///
    /// # Errors
    /// [`FieldError`] if the field is missing or isn't an array.
    pub fn array(&self, name: &str) -> Result<&[Value], FieldError> {
        self.typed(name, "array", |value| if let Value::Array(items) = value { Some(items.as_slice()) } else { None })
    }

    fn typed<'a, T>(&'a self, name: &str, expected: &'static str, project: impl FnOnce(&'a Value) -> Option<T>) -> Result<T, FieldError> {
        let value = self.get(name)?;
        project(value).ok_or_else(|| FieldError { name: name.to_owned(), problem: FieldProblem::WrongType { expected, found: value.kind() } })
    }
}

/// A check asked for a field that is missing or has another type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FieldError {
    /// The field's name.
    pub name: String,
    /// What is wrong with it.
    pub problem: FieldProblem,
}

/// What is wrong with a field a check asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FieldProblem {
    /// The case has no such field.
    Missing,
    /// The field holds another type.
    WrongType {
        /// The type the check asked for.
        expected: &'static str,
        /// The type the field holds.
        found: &'static str,
    },
}

impl fmt::Display for FieldError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.problem {
            FieldProblem::Missing => write!(f, "field `{}` is missing", self.name),
            FieldProblem::WrongType { expected, found } => write!(f, "field `{}` is {found}, not {expected}", self.name),
        }
    }
}

impl Error for FieldError {}

/// A vector file that doesn't follow the format.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormatError {
    /// Where in the file, as a path from the root `$`, for example `$.cases[2].inputs.key`.
    pub path: String,
    /// What is wrong there.
    pub problem: Problem,
}

/// What is wrong in a vector file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Problem {
    /// The file isn't JSON.
    NotJson {
        /// The line `serde_json` stopped at.
        line: usize,
        /// The column `serde_json` stopped at.
        column: usize,
    },
    /// A member holds another JSON type.
    WrongType {
        /// The type the format requires.
        expected: &'static str,
    },
    /// A required member is missing.
    Missing,
    /// A member the format doesn't define.
    Unknown,
    /// A string doesn't have the form the format requires.
    Malformed {
        /// The required form.
        form: &'static str,
    },
    /// A number that isn't an integer literal within plus or minus [`MAX_SAFE_INTEGER`].
    NotSafeInteger,
    /// `cases` is empty.
    NoCases,
    /// A case id appears twice.
    DuplicateId,
    /// A case has both `expected` and `error`, or neither.
    Outcome,
    /// The file belongs to another spec.
    WrongSpec {
        /// The spec the caller asked for.
        expected: String,
    },
    /// The file belongs to another major version.
    WrongMajor {
        /// The major version the caller asked for.
        expected: u32,
    },
    /// A part of a file written in parts holds another version than its first part.
    OtherVersion {
        /// The part, counted from 1.
        part: usize,
    },
}

impl FormatError {
    fn new(path: &str, problem: Problem) -> Self {
        Self { path: path.to_owned(), problem }
    }
}

impl fmt::Display for FormatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let path = &self.path;
        match &self.problem {
            Problem::NotJson { line, column } => write!(f, "not JSON at line {line}, column {column}"),
            Problem::WrongType { expected } => write!(f, "{path}: should be {expected}"),
            Problem::Missing => write!(f, "{path}: missing"),
            Problem::Unknown => write!(f, "{path}: not a member the format defines"),
            Problem::Malformed { form } => write!(f, "{path}: should be {form}"),
            Problem::NotSafeInteger => write!(f, "{path}: numbers must be integer literals within plus or minus 2^53 - 1"),
            Problem::NoCases => write!(f, "{path}: no cases"),
            Problem::DuplicateId => write!(f, "{path}: another case has this id"),
            Problem::Outcome => write!(f, "{path}: needs exactly one of `expected` and `error`"),
            Problem::WrongSpec { expected } => write!(f, "{path}: should be `{expected}`"),
            Problem::WrongMajor { expected } => write!(f, "{path}: should be major version {expected}"),
            Problem::OtherVersion { part } => write!(f, "{path}: part {part} holds another version than part 1"),
        }
    }
}

impl Error for FormatError {}

/// A vector file that can't be read or doesn't follow the format.
#[derive(Debug)]
pub enum LoadError {
    /// The spec name isn't kebab-case, so it can't name a directory under `docs/specs`.
    SpecName(String),
    /// The file can't be read.
    Read {
        /// The file.
        path: PathBuf,
        /// Why.
        source: std::io::Error,
    },
    /// The file doesn't follow the format.
    Format {
        /// The file.
        path: PathBuf,
        /// What is wrong in it.
        error: FormatError,
    },
}

impl fmt::Display for LoadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SpecName(spec) => write!(f, "`{spec}` isn't a spec name"),
            Self::Read { path, source } => write!(f, "can't read {}: {source}", path.display()),
            Self::Format { path, error } => write!(f, "{}: {error}", path.display()),
        }
    }
}

impl Error for LoadError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::SpecName(_) => None,
            Self::Read { source, .. } => Some(source),
            Self::Format { error, .. } => Some(error),
        }
    }
}

/// Some cases failed their check. `Debug` prints the same report as `Display`, because a test that returns this error prints it with `Debug`.
#[derive(Clone, PartialEq, Eq)]
pub struct RunError {
    /// The spec.
    pub spec: String,
    /// The spec version.
    pub version: Version,
    /// How many cases ran.
    pub cases: usize,
    /// Each failed case, in file order.
    pub failures: Vec<CaseFailure>,
}

/// One case that failed its check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaseFailure {
    /// The case id.
    pub id: String,
    /// The check's message.
    pub message: String,
}

impl fmt::Display for RunError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} of {} cases of {} {} failed:", self.failures.len(), self.cases, self.spec, self.version)?;
        self.failures.iter().try_for_each(|failure| write!(f, "\n  {}: {}", failure.id, failure.message))
    }
}

impl fmt::Debug for RunError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

impl Error for RunError {}

/// Where the vector file for `spec`'s major version `major` lives in this repository: its first part, when it has parts.
pub fn file_path(spec: &str, major: u32) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/specs").join(spec).join(format!("v{major}.vectors.json"))
}

/// Every part of the vector file for `spec`'s major version `major`, in order: the first part, then `v<major>.part<n>.vectors.json` for each n
/// from 2 that exists, up to the first that doesn't.
pub fn file_paths(spec: &str, major: u32) -> Vec<PathBuf> {
    let first = file_path(spec, major);
    let part = |number: u32| first.with_file_name(format!("v{major}.part{number}.vectors.json"));
    std::iter::once(first.clone()).chain((2..=u32::MAX).map(part).take_while(|path| path.is_file())).collect()
}

/// Reads and checks the vector file for `spec`'s major version `major`, every part of it when it is written in parts.
///
/// # Errors
/// [`LoadError`] if a part can't be read, doesn't follow the format, or belongs to another spec or major version, or if the parts disagree.
pub fn load(spec: &str, major: u32) -> Result<VectorFile, LoadError> {
    if !is_kebab(spec) {
        return Err(LoadError::SpecName(spec.to_owned()));
    }
    let paths = file_paths(spec, major);
    let mut jsons = Vec::with_capacity(paths.len());
    for path in &paths {
        jsons.push(std::fs::read_to_string(path).map_err(|source| LoadError::Read { path: path.clone(), source })?);
    }
    let texts: Vec<&str> = jsons.iter().map(String::as_str).collect();
    parse_parts(&texts, spec, major).map_err(|(part, error)| LoadError::Format { path: paths.get(part).cloned().unwrap_or_default(), error })
}

/// Checks the texts of a vector file's parts, in order, and returns their cases joined: each part is checked as a file, they hold one version,
/// and a case id is unique across all of them. One text is a file in one part.
///
/// # Errors
/// The index of the part at fault, from 0, and its [`FormatError`].
pub fn parse_parts(jsons: &[&str], spec: &str, major: u32) -> Result<VectorFile, (usize, FormatError)> {
    let mut joined: Option<VectorFile> = None;
    let mut ids = BTreeSet::new();
    for (index, json) in jsons.iter().enumerate() {
        let part = parse(json, spec, major).map_err(|error| (index, error))?;
        for (at, case) in part.cases.iter().enumerate() {
            if !ids.insert(case.id.clone()) {
                return Err((index, FormatError::new(&format!("$.cases[{at}].id"), Problem::DuplicateId)));
            }
        }
        match joined.as_mut() {
            None => joined = Some(part),
            Some(file) if file.version != part.version => {
                return Err((index, FormatError::new("$.version", Problem::OtherVersion { part: index.saturating_add(1) })));
            }
            Some(file) => file.cases.extend(part.cases),
        }
    }
    joined.ok_or_else(|| (0, FormatError::new("$", Problem::NoCases)))
}

/// Checks a vector file's text and returns its cases. `spec` and `major` are what the caller expects the file to hold.
///
/// # Errors
/// [`FormatError`] at the first place the file breaks the format, or if it belongs to another spec or major version.
pub fn parse(json: &str, spec: &str, major: u32) -> Result<VectorFile, FormatError> {
    let root: Json = serde_json::from_str(json).map_err(|error| FormatError::new("$", Problem::NotJson { line: error.line(), column: error.column() }))?;
    let top = Object::new(&root, "$", &["$schema", "spec", "version", "cases"])?;
    if let Some((schema, path)) = top.optional("$schema") {
        text(schema, &path)?;
    }
    let (name, path) = top.required("spec")?;
    let name = formed(name, &path, "a kebab-case name", is_kebab)?;
    if name != spec {
        return Err(FormatError::new(&path, Problem::WrongSpec { expected: spec.to_owned() }));
    }
    let (version, path) = top.required("version")?;
    let version = parse_version(text(version, &path)?).ok_or_else(|| FormatError::new(&path, Problem::Malformed { form: "major.minor, from 1.0" }))?;
    if version.major != major {
        return Err(FormatError::new(&path, Problem::WrongMajor { expected: major }));
    }
    let (cases, path) = top.required("cases")?;
    let Json::Array(items) = cases else {
        return Err(FormatError::new(&path, Problem::WrongType { expected: "an array" }));
    };
    if items.is_empty() {
        return Err(FormatError::new(&path, Problem::NoCases));
    }
    let mut ids = BTreeSet::new();
    let mut parsed = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        parsed.push(parse_case(item, &format!("{path}[{index}]"), &mut ids)?);
    }
    Ok(VectorFile { spec: name.to_owned(), version, cases: parsed })
}

/// Runs `check` on every case, in file order, and reports every case that failed rather than stopping at the first.
///
/// # Errors
/// [`RunError`] listing each failed case's id and message.
pub fn run<E: fmt::Display>(file: &VectorFile, mut check: impl FnMut(&Case) -> Result<(), E>) -> Result<(), RunError> {
    let failures: Vec<CaseFailure> =
        file.cases.iter().filter_map(|case| check(case).err().map(|error| CaseFailure { id: case.id.clone(), message: error.to_string() })).collect();
    if failures.is_empty() {
        return Ok(());
    }
    Err(RunError { spec: file.spec.clone(), version: file.version, cases: file.cases.len(), failures })
}

/// A JSON object whose members have been checked against the names the format allows there.
struct Object<'a> {
    path: &'a str,
    members: &'a Map<String, Json>,
}

impl<'a> Object<'a> {
    fn new(json: &'a Json, path: &'a str, allowed: &[&str]) -> Result<Self, FormatError> {
        let Json::Object(members) = json else {
            return Err(FormatError::new(path, Problem::WrongType { expected: "an object" }));
        };
        if let Some(unknown) = members.keys().find(|name| !allowed.contains(&name.as_str())) {
            return Err(FormatError::new(&member_path(path, unknown), Problem::Unknown));
        }
        Ok(Self { path, members })
    }

    fn optional(&self, name: &str) -> Option<(&'a Json, String)> {
        self.members.get(name).map(|member| (member, member_path(self.path, name)))
    }

    fn required(&self, name: &str) -> Result<(&'a Json, String), FormatError> {
        self.optional(name).ok_or_else(|| FormatError::new(&member_path(self.path, name), Problem::Missing))
    }
}

fn member_path(parent: &str, name: &str) -> String {
    format!("{parent}.{name}")
}

fn parse_case(json: &Json, path: &str, ids: &mut BTreeSet<String>) -> Result<Case, FormatError> {
    let case = Object::new(json, path, &["id", "description", "operation", "inputs", "expected", "error"])?;
    let (id, id_path) = case.required("id")?;
    let id = formed(id, &id_path, "a kebab-case id", is_kebab)?;
    if !ids.insert(id.to_owned()) {
        return Err(FormatError::new(&id_path, Problem::DuplicateId));
    }
    let (description, description_path) = case.required("description")?;
    let description = formed(description, &description_path, "a sentence", |text| !text.is_empty())?;
    let (operation, operation_path) = case.required("operation")?;
    let operation = formed(operation, &operation_path, "a snake_case name", is_snake)?;
    let (inputs, inputs_path) = case.required("inputs")?;
    let inputs = fields(inputs, &inputs_path)?;
    let outcome = match (case.optional("expected"), case.optional("error")) {
        (Some((expected, expected_path)), None) => Outcome::Expected(fields(expected, &expected_path)?),
        (None, Some((error, error_path))) => Outcome::Error(formed(error, &error_path, "a snake_case error code", is_snake)?.to_owned()),
        (Some(_), Some(_)) | (None, None) => return Err(FormatError::new(path, Problem::Outcome)),
    };
    Ok(Case { id: id.to_owned(), description: description.to_owned(), operation: operation.to_owned(), inputs, outcome })
}

fn fields(json: &Json, path: &str) -> Result<Fields, FormatError> {
    let Json::Object(members) = json else {
        return Err(FormatError::new(path, Problem::WrongType { expected: "an object" }));
    };
    members.iter().map(|(name, member)| Ok((name.clone(), value(member, &member_path(path, name))?))).collect::<Result<_, _>>().map(Fields)
}

fn value(json: &Json, path: &str) -> Result<Value, FormatError> {
    match json {
        Json::Null => Ok(Value::Null),
        Json::Bool(boolean) => Ok(Value::Bool(*boolean)),
        Json::Number(number) => integer(number, path).map(Value::Integer),
        Json::String(text) => Ok(Value::Text(text.clone())),
        Json::Array(items) => {
            items.iter().enumerate().map(|(index, item)| value(item, &format!("{path}[{index}]"))).collect::<Result<_, _>>().map(Value::Array)
        }
        Json::Object(members) => match members.get("hex") {
            Some(hex) if members.len() == 1 => bytes(hex, &member_path(path, "hex")).map(Value::Bytes),
            _ => fields(json, path).map(Value::Object),
        },
    }
}

fn integer(number: &Number, path: &str) -> Result<i64, FormatError> {
    // serde_json gives an i64 only for integer literals: `1.0`, `1e2` and `-0` arrive as floats and are refused, as the TypeScript loader does.
    number.as_i64().filter(|integer| integer.unsigned_abs() <= MAX_SAFE_INTEGER.unsigned_abs()).ok_or_else(|| FormatError::new(path, Problem::NotSafeInteger))
}

fn bytes(json: &Json, path: &str) -> Result<Vec<u8>, FormatError> {
    let malformed = || FormatError::new(path, Problem::Malformed { form: "lowercase hex of even length" });
    let (pairs, []) = text(json, path)?.as_bytes().as_chunks::<2>() else {
        return Err(malformed());
    };
    pairs.iter().map(|&[high, low]| Some(nibble(high)?.checked_mul(16)? | nibble(low)?)).collect::<Option<_>>().ok_or_else(malformed)
}

fn nibble(digit: u8) -> Option<u8> {
    let lowercase = digit.is_ascii_digit() || (b'a'..=b'f').contains(&digit);
    u8::try_from(char::from(digit).to_digit(16).filter(|_| lowercase)?).ok()
}

fn text<'a>(json: &'a Json, path: &str) -> Result<&'a str, FormatError> {
    match json {
        Json::String(text) => Ok(text),
        Json::Null | Json::Bool(_) | Json::Number(_) | Json::Array(_) | Json::Object(_) => Err(FormatError::new(path, Problem::WrongType { expected: "text" })),
    }
}

fn formed<'a>(json: &'a Json, path: &str, form: &'static str, is_formed: impl Fn(&str) -> bool) -> Result<&'a str, FormatError> {
    let text = text(json, path)?;
    if is_formed(text) { Ok(text) } else { Err(FormatError::new(path, Problem::Malformed { form })) }
}

fn is_kebab(text: &str) -> bool {
    text.split('-').all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit()))
}

fn is_snake(text: &str) -> bool {
    let starts_with_letter = text.bytes().next().is_some_and(|byte| byte.is_ascii_lowercase());
    starts_with_letter && text.split('_').all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit()))
}

fn parse_version(text: &str) -> Option<Version> {
    let (major, minor) = text.split_once('.')?;
    let major = version_number(major).filter(|major| *major >= 1)?;
    Some(Version { major, minor: version_number(minor)? })
}

fn version_number(text: &str) -> Option<u32> {
    let no_leading_zero = text == "0" || text.bytes().next().is_some_and(|byte| byte != b'0');
    let digits = (1..=9).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit());
    if no_leading_zero && digits { text.parse().ok() } else { None }
}
