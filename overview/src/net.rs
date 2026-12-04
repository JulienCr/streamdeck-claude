use crate::model::{Details, Payload, Session};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

const DEFAULT_BASE: &str = "http://127.0.0.1:53977";

/// `CLAUDE_OVERVIEW_API` lets tests point the app at a fake plugin endpoint.
fn base() -> String {
    std::env::var("CLAUDE_OVERVIEW_API").unwrap_or_else(|_| DEFAULT_BASE.into())
}

#[derive(Default)]
pub struct NetState {
    pub sessions: Vec<Session>,
    /// `None` until the first poll completes.
    pub reachable: Option<bool>,
}

pub type Shared = Arc<Mutex<NetState>>;

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(2)))
        .build()
        .into()
}

fn fetch(agent: &ureq::Agent) -> Option<Vec<Session>> {
    let mut resp = agent.get(format!("{}/sessions", base())).call().ok()?;
    resp.body_mut().read_json::<Payload>().ok().map(|p| p.sessions)
}

#[derive(Default)]
struct Gate {
    active: bool,
    kick: u64,
}

/// Handle on the polling thread; it sleeps on a condvar while inactive (no HTTP, no wake-ups).
#[derive(Clone)]
pub struct Poller(Arc<(Mutex<Gate>, Condvar)>);

impl Poller {
    /// Resuming bumps `kick` so the thread fetches immediately instead of finishing its sleep.
    pub fn set_active(&self, active: bool) {
        let (lock, cv) = &*self.0;
        let mut g = lock.lock().unwrap();
        if g.active == active {
            return;
        }
        g.active = active;
        if active {
            g.kick += 1;
        }
        cv.notify_all();
    }
}

pub fn spawn_poller(shared: Shared, ctx: eframe::egui::Context) -> Poller {
    let gate = Arc::new((Mutex::new(Gate::default()), Condvar::new()));
    let handle = Poller(gate.clone());
    thread::spawn(move || {
        let agent = agent();
        let (lock, cv) = &*gate;
        loop {
            let seen = {
                let g = cv.wait_while(lock.lock().unwrap(), |g| !g.active).unwrap();
                g.kick
            };
            let result = fetch(&agent);
            {
                let mut st = shared.lock().unwrap();
                match result {
                    Some(sessions) => {
                        st.sessions = sessions;
                        st.reachable = Some(true);
                    }
                    // Keep the last list so the UI can show it greyed out.
                    None => st.reachable = Some(false),
                }
            }
            ctx.request_repaint();
            let g = lock.lock().unwrap();
            let _ = cv.wait_timeout_while(g, Duration::from_secs(1), |g| g.active && g.kick == seen).unwrap();
        }
    });
    handle
}

pub fn focus(session_id: &str) {
    let url = format!("{}/focus/{session_id}", base());
    thread::spawn(move || {
        let _ = agent().post(url).send_empty();
    });
}

pub fn fetch_details(session_id: &str) -> Option<Details> {
    let mut resp = agent().get(format!("{}/sessions/{session_id}/details", base())).call().ok()?;
    resp.body_mut().read_json::<Details>().ok()
}

/// Blocking: call from a worker thread.
pub fn kill(session_id: &str) {
    let _ = agent().post(format!("{}/kill/{session_id}", base())).send_empty();
}
