//! Running a helper program with a time limit, standard library only.

use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Runs `program` with `arguments`, waits at most `limit`, and gives its standard output when it exited with success. A program that is
/// missing or that doesn't finish in time gives `None` (and is killed).
pub fn run(program: &str, arguments: &[&str], limit: Duration) -> Option<String> {
    let mut child = Command::new(program).args(arguments).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let until = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut out = String::new();
                child.stdout.take()?.read_to_string(&mut out).ok()?;
                return status.success().then_some(out);
            }
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(15)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::run;

    #[test]
    fn output_is_given_only_for_a_program_that_succeeds_in_time() {
        assert_eq!(run("echo", &["hello"], Duration::from_secs(2)).as_deref(), Some("hello\n"));
        assert_eq!(run("false", &[], Duration::from_secs(2)), None);
        assert_eq!(run("a-program-that-does-not-exist", &[], Duration::from_secs(1)), None);
        let started = std::time::Instant::now();
        assert_eq!(run("sleep", &["5"], Duration::from_millis(150)), None);
        assert!(started.elapsed() < Duration::from_secs(2), "a slow program is killed at the limit");
    }
}
