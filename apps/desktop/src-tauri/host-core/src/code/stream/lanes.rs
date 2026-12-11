//! The threads that read for a data plane's opens. The frames of a plane are served by one thread, in the order they came, and that thread must stay quick:
//! a session open reads a transcript and a picture open a file, which take seconds, and while one of them ran on the serving thread whatever was opened after
//! it sent nothing, not even its `data_ok` (a picture's viewer sat at 0%). So the serving thread only takes an open's channel ([`Plane::begin`]) and hands the
//! reading to another thread: one for a picture or a page, one for everything else. (The scan for a list is neither's: the plane has a thread of its own for
//! it. And an `attach_put` is opened where it came, ahead of its own parts.)
//!
//! Nothing here keeps the order of a channel's frames: the plane does. A channel is taken before its open is handed over, so the credit or close that follows
//! on the serving thread finds it whichever thread is reading ([`super::streams::Opening::finish`]).

use std::sync::mpsc::{self, SendError, Sender};
use std::thread;

use super::streams::{Plane, Timed};
use crate::wire::DataOpen;

type Job = Box<dyn FnOnce() + Send>;

pub struct Lanes {
    quick: Sender<Job>,
    streams: Sender<Job>,
}

fn lane(name: String) -> std::io::Result<Sender<Job>> {
    let (jobs, inbox) = mpsc::channel::<Job>();
    thread::Builder::new().name(name).spawn(move || {
        for job in inbox {
            job();
        }
    })?;
    Ok(jobs)
}

impl Lanes {
    /// Starts the two threads, named after the serving thread. They end when this is dropped, after what they were handed.
    pub fn start(name: &str) -> std::io::Result<Self> {
        Ok(Self { quick: lane(format!("{name}-quick"))?, streams: lane(format!("{name}-streams"))? })
    }

    /// Serves one `data_open` from the serving thread: the channel is taken here, at once, and the reading is another thread's. `told` hears how it ended and
    /// what it cost, on the thread that ended it.
    pub fn open(&self, plane: &Plane, frame: &DataOpen, now: u64, told: impl FnOnce(&'static str, Timed) + Send + 'static) {
        let opening = match plane.begin(frame, now) {
            Ok(opening) => opening,
            Err((code, timed)) => return told(code, timed),
        };
        // The parts of an `attach_put` follow its open with nothing between, and a part is taken only by a channel that is there: its open is answered
        // here, in its place among them. What it reads is one check of the session's folder.
        if frame.kind == "attach_put" {
            let (code, timed) = opening.finish();
            return told(code, timed);
        }
        let job: Job = Box::new(move || {
            let (code, timed) = opening.finish();
            told(code, timed);
        });
        // A thread that is gone (it could only have panicked) leaves the open to this one: served late, never lost.
        if let Err(SendError(job)) = self.of_kind(frame).send(job) {
            job();
        }
    }

    fn of_kind(&self, frame: &DataOpen) -> &Sender<Job> {
        match frame.kind.as_str() {
            "blob" | "page" => &self.quick,
            _ => &self.streams,
        }
    }
}
