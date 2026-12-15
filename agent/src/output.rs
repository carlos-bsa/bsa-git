//! stdout, shared by the request loop, git runs and the watchers: one JSON line at a time.

use std::io::Write;
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::protocol::{Event, Response};

#[derive(Clone)]
pub struct Output(Arc<Mutex<std::io::Stdout>>);

impl Output {
    pub fn new() -> Self {
        Self(Arc::new(Mutex::new(std::io::stdout())))
    }

    fn line(&self, value: &impl Serialize) {
        let Ok(mut text) = serde_json::to_string(value) else { return };
        text.push('\n');
        let mut out = self.0.lock().unwrap_or_else(|e| e.into_inner());
        // The app has gone when stdout is closed: stop.
        if out.write_all(text.as_bytes()).and_then(|_| out.flush()).is_err() {
            std::process::exit(0);
        }
    }

    pub fn ok<T: Serialize>(&self, id: u64, result: T) {
        self.line(&Response { id, ok: true, result: Some(result), error: None });
    }

    pub fn err(&self, id: u64, error: impl Into<String>) {
        self.line(&Response::<()> { id, ok: false, result: None, error: Some(error.into()) });
    }

    pub fn event(&self, event: &Event) {
        self.line(event);
    }
}
