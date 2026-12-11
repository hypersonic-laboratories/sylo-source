//! What the page's commands answer, apart from the window: the apps and models this computer has, the app at a typed address, a model's test, and the choice
//! kept once it has passed (`commands` hands each of them what the window asked, and the folders and port of this installation). Nothing here names the window
//! or the app's own handle, so a worker on a computer that can't build the window can run exactly this.

use serde_json::{Value, json};

use super::choice::{Choice, Files, MAX_MODEL};
use super::http::{self, Deadline, Request, Waits, Within};
use super::probe::{self, Report, Where};
use super::target::{Endpoint, Target, is_key};
use super::trial::{self, Ask};
use super::{App, PROBE_LIMIT, memory};

/// The range of room for chat (in tokens) a choice may ask.
const CONTEXT_RANGE: std::ops::RangeInclusive<u64> = 2048..=2_097_152;

pub fn probed() -> Value {
    let places =
        Where { ollama: App::Ollama.default_port().unwrap_or(11434), lmstudio: App::LmStudio.default_port().unwrap_or(1234), installed: &probe::installed };
    report(&places, memory::physical())
}

pub fn report(places: &Where<'_>, memory: u64) -> Value {
    let apps: Vec<Value> = probe::all(places, memory, Within::new(Waits::QUICK, Deadline::after(PROBE_LIMIT))).iter().map(probe::Report::to_json).collect();
    json!({ "ok": true, "memoryBytes": memory, "apps": apps })
}

fn refused(code: &str) -> Value {
    json!({"ok": false, "code": code})
}

/// The app at a typed `address`. A loopback app is judged against this computer's memory; one on another computer of the home network is judged by its
/// owner, so nothing is left out for size.
pub fn probed_address(address: &str, key: Option<&str>, runtime: u16, memory: u64) -> Value {
    if key.is_some_and(|key| !is_key(key)) {
        return refused("invalid");
    }
    let target = match Target::parse(address, runtime) {
        Ok(target) => target,
        Err(refusal) => return refused(refusal.code()),
    };
    let memory = if target.is_loopback() { memory } else { 0 };
    let within = Within::new(Waits::QUICK, Deadline::after(PROBE_LIMIT));
    let at = Endpoint::keyed(&target, key);
    let seen =
        probe::ollama(at, memory, within).or_else(|| probe::lmstudio(at, memory, within)).or_else(|| probe::openai(at, within).map(|(report, _)| report));
    match seen {
        Some(seen) => json!({ "ok": true, "memoryBytes": memory, "apps": [seen.to_json()] }),
        // Told apart for the person: nothing there to answer, or something that is not a model app.
        None if answers(at, within) => refused("not_model_app"),
        None => refused("not_running"),
    }
}

/// Whether anything answers HTTP at `at`, whatever it says.
fn answers(at: Endpoint<'_>, within: Within) -> bool {
    !within.deadline.passed() && http::send(&Request::get(at, "/"), within.cut()).is_ok()
}

/// What the page asks of a model: the kind of app, the model, the room, and where the app is when the person typed an address.
pub struct Asked<'a> {
    pub app: &'a str,
    pub model: &'a str,
    pub context: u64,
    pub address: Option<&'a str>,
    pub key: Option<&'a str>,
}

/// Says whether there is an address and a key, never what they are: a `{:?}` of what was asked is safe to log.
impl std::fmt::Debug for Asked<'_> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Asked")
            .field("app", &self.app)
            .field("model", &self.model)
            .field("context", &self.context)
            .field("typed_address", &self.address.is_some())
            .field("keyed", &self.key.is_some())
            .finish()
    }
}

/// The kind of app and where it is, from what the page asked: a model name and room for chat it may name, an address this computer dials (or an app's own
/// default port on the loopback), and a key that fits a header. Otherwise the answer that says why.
pub fn dial(asked: &Asked<'_>, runtime: u16) -> Result<(App, Target), Value> {
    let app = valid(asked.app, asked.model, asked.context).ok_or_else(|| refused("invalid"))?;
    if asked.key.is_some_and(|key| !is_key(key)) {
        return Err(refused("invalid"));
    }
    let target = match (asked.address, app.default_port()) {
        (Some(address), _) => Target::parse(address, runtime).map_err(|refusal| refused(refusal.code()))?,
        (None, Some(port)) => Target::loopback(port),
        (None, None) => return Err(refused("invalid")),
    };
    // An app's own default port is held to the same rule: it is never the runtime's.
    target.allowed(runtime).map_err(|refusal| refused(refusal.code()))?;
    // Ollama's and LM Studio's routes are at the address's root, whatever prefix was typed.
    Ok((app, if app == App::OpenAi { target } else { target.root() }))
}

/// A model name and room for chat the page may name; `None` for anything else.
pub fn valid(app: &str, model: &str, context: u64) -> Option<App> {
    let app = App::parse(app)?;
    (!model.is_empty()
        && model.len() <= MAX_MODEL
        && !model.chars().any(char::is_control)
        // an Ollama cloud model runs on someone else's computer: never one this computer names (the probe leaves them out the same way)
        && !(app == App::Ollama && model.ends_with("cloud"))
        && CONTEXT_RANGE.contains(&context))
    .then_some(app)
}

/// An OpenAI app's target with its prefix settled: a typed address with none is asked at `/v1` and then at the root, and the one that lists models is kept.
fn settled(app: App, target: Target, key: Option<&str>) -> Option<Target> {
    if app != App::OpenAi || !target.prefix().is_empty() {
        return Some(target);
    }
    probe::openai(Endpoint::keyed(&target, key), Within::new(Waits::QUICK, Deadline::after(PROBE_LIMIT))).map(|(_, settled)| settled)
}

/// The memory an app's models are judged against: this computer's where the app is, none where it is on another computer.
fn memory_for(target: &Target, physical: u64) -> u64 {
    if target.is_loopback() { physical } else { 0 }
}

pub fn tested(asked: &Asked<'_>, runtime: u16) -> Value {
    let (app, target) = match dial(asked, runtime) {
        Ok(found) => found,
        Err(refusal) => return refusal,
    };
    let Some(target) = settled(app, target, asked.key) else { return json!({"ok": true, "verdict": trial::Verdict::NotRunning.word()}) };
    let memory = memory_for(&target, memory::physical());
    run_test(&Ask { app, target, key: asked.key, model: asked.model, context: asked.context, memory })
}

fn run_test(ask: &Ask<'_>) -> Value {
    trial::run(ask, trial::LIMIT).to_json()
}

/// What the app offers, the way the probe lists it.
fn offered(app: App, at: Endpoint<'_>, memory: u64, within: Within) -> Option<Report> {
    match app {
        App::Ollama => probe::ollama(at, memory, within),
        App::LmStudio => probe::lmstudio(at, memory, within),
        App::OpenAi => probe::openai(at, within).map(|(report, _)| report),
    }
}

/// `local_model_use`'s answer: the choice is kept only if this computer ran the test of exactly this model of this app at this address with this room and it passed
/// (`not_tested`), and the app answers now and offers `model` the way the probe lists it (it uses tools where it says, fits this computer where it is here, and
/// is run here, never an Ollama cloud model) with at least `context` of room, so what runs later is what this computer's own look found, whatever a page or
/// another device asks for.
pub fn chosen(files: &Files, asked: &Asked<'_>, runtime: u16, physical: u64) -> Value {
    let (app, target) = match dial(asked, runtime) {
        Ok(found) => found,
        Err(refusal) => return refusal,
    };
    let Some(target) = settled(app, target, asked.key) else { return refused("not_running") };
    if !trial::was_tested(app, &target, asked.model, asked.context) {
        return refused("not_tested");
    }
    choose(files, app, &target, asked, memory_for(&target, physical))
}

fn choose(files: &Files, app: App, target: &Target, asked: &Asked<'_>, memory: u64) -> Value {
    let within = Within::new(Waits::QUICK, Deadline::after(PROBE_LIMIT));
    let Some(seen) = offered(app, Endpoint::keyed(target, asked.key), memory, within) else { return refused("not_running") };
    let Some(model) = seen.models.iter().find(|offered| offered.id == asked.model) else { return refused("invalid") };
    if model.max_context.is_some_and(|most| asked.context > most) {
        return refused("invalid");
    }
    let choice = Choice { app, target: target.clone(), model: asked.model.to_owned(), context: asked.context, keyed: asked.key.is_some() };
    match files.write(&choice, asked.key) {
        Ok(()) => json!({"ok": true}),
        Err(_) => refused("unavailable"),
    }
}

pub fn forgotten(files: &Files) -> Value {
    match files.forget() {
        Ok(()) => json!({"ok": true}),
        Err(_) => refused("unavailable"),
    }
}

#[cfg(test)]
mod proof;
#[cfg(test)]
mod tests;
