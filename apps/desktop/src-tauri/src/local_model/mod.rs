//! The computer's own model apps, Ollama, LM Studio and any other that speaks the OpenAI format (llama.cpp, vLLM, Jan, LocalAI) at an address the person
//! types here, as a choice for Sylo's main model. The window asks (`commands`, granted by `capabilities/local-model.json`): what is there (`probe`), whether
//! a model can really do the work (`trial`), and which one to use (the choice file, `choice`, which `forward` reads when your Sylo's runtime, or the
//! computer's link, asks for the model). Everything goes to one address `target` allows (the loopback, or a private network's IP literal) and nowhere else,
//! and the page never fetches an address itself.

mod app;
pub mod choice;
mod commands;
pub mod forward;
pub mod http;
pub mod literal;
mod memory;
pub mod page;
pub mod probe;
#[cfg(test)]
pub mod stub;
pub mod target;
pub mod trial;

pub use commands::{COMMANDS, handler};

pub use app::{App, PROBE_LIMIT, call_json, call_json_within};
