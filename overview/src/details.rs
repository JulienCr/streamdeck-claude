//! Per-card hover details (memory fetch cache) and the two-step kill state, plus display formatting.

use crate::model::{Details, Session};
use crate::net::{self, Shared};
use crate::platform;
use eframe::egui;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const DETAILS_TTL: Duration = Duration::from_secs(5);
const ARM_WINDOW: Duration = Duration::from_secs(3);
/// A kill that never made the session disappear stops hiding the card after this.
const STOP_TIMEOUT: Duration = Duration::from_secs(15);
const DEMO_DETAILS_DELAY: Duration = Duration::from_millis(400);

struct Entry {
    value: Option<Details>,
    fetched: Instant,
    pending: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kill {
    Armed(Instant),
    Stopping(Instant),
}

pub struct Hub {
    shared: Shared,
    ctx: egui::Context,
    demo: bool,
    details: Arc<Mutex<HashMap<String, Entry>>>,
    kills: HashMap<String, Kill>,
    /// Set while drawing: a >= 90 % ring is visible and needs animation frames.
    pub pulsing: bool,
    /// Soonest moment the UI must repaint by itself (armed-kill expiry).
    pub next_repaint: Option<Duration>,
}

impl Hub {
    pub fn new(shared: Shared, ctx: egui::Context, demo: bool) -> Self {
        Self { shared, ctx, demo, details: Default::default(), kills: HashMap::new(), pulsing: false, next_repaint: None }
    }

    pub fn begin_frame(&mut self, sessions: &[Session]) {
        self.pulsing = false;
        self.next_repaint = None;
        let mut soonest: Option<Duration> = None;
        self.kills.retain(|id, k| match *k {
            Kill::Armed(at) => {
                let left = ARM_WINDOW.checked_sub(at.elapsed());
                if let Some(l) = left {
                    soonest = Some(soonest.map_or(l, |s| s.min(l)));
                }
                left.is_some()
            }
            Kill::Stopping(at) => at.elapsed() < STOP_TIMEOUT && sessions.iter().any(|s| &s.session_id == id),
        });
        self.next_repaint = soonest;
    }

    /// `(last known value, a fetch is in flight)`.
    pub fn details(&self, id: &str) -> (Option<Details>, bool) {
        self.details.lock().unwrap().get(id).map_or((None, false), |e| (e.value, e.pending))
    }

    /// Starts a background fetch unless one is running or the cached value is under 5 s old.
    pub fn request_details(&self, id: &str) {
        {
            let mut map = self.details.lock().unwrap();
            if let Some(e) = map.get(id) {
                if e.pending || e.fetched.elapsed() < DETAILS_TTL {
                    return;
                }
            }
            let prev = map.get(id).and_then(|e| e.value);
            map.insert(id.to_owned(), Entry { value: prev, fetched: Instant::now(), pending: true });
        }
        let (map, ctx, demo, id) = (self.details.clone(), self.ctx.clone(), self.demo, id.to_owned());
        thread::spawn(move || {
            let value = if demo {
                thread::sleep(DEMO_DETAILS_DELAY);
                Some(crate::demo::details(&id))
            } else {
                net::fetch_details(&id)
            };
            map.lock().unwrap().insert(id, Entry { value, fetched: Instant::now(), pending: false });
            ctx.request_repaint();
        });
    }

    pub fn kill_state(&self, id: &str) -> Option<Kill> {
        self.kills.get(id).copied()
    }

    /// First click arms the button; a second one within 3 s (or Shift) kills.
    pub fn click_kill(&mut self, id: &str, shift: bool) {
        if shift || matches!(self.kills.get(id), Some(Kill::Armed(_))) {
            self.kills.insert(id.to_owned(), Kill::Stopping(Instant::now()));
            self.spawn_kill(id.to_owned());
        } else {
            self.kills.insert(id.to_owned(), Kill::Armed(Instant::now()));
        }
    }

    fn spawn_kill(&self, id: String) {
        let (shared, ctx, demo) = (self.shared.clone(), self.ctx.clone(), self.demo);
        thread::spawn(move || {
            if demo {
                thread::sleep(Duration::from_millis(600));
                shared.lock().unwrap().sessions.retain(|s| s.session_id != id);
            } else {
                net::kill(&id);
            }
            ctx.request_repaint();
        });
    }
}

/// Fraction of the context window in use (may exceed 1).
pub fn context_ratio(tokens: u64, window: u64) -> f32 {
    tokens as f32 / window.max(1) as f32
}

fn fmt_count(n: u64) -> String {
    let (div, unit) = if n >= 1_000_000 { (1_000_000.0, "M") } else { (1_000.0, "k") };
    let v = n as f64 / div;
    if (v - v.round()).abs() < 0.05 || v >= 100.0 {
        format!("{} {unit}", v.round())
    } else {
        format!("{v:.1} {unit}").replace('.', ",")
    }
}

/// `Contexte : 268 k / 1 M (27 %)`.
pub fn context_tooltip(tokens: u64, window: u64) -> String {
    let pct = (context_ratio(tokens, window) * 100.0).round();
    format!("Contexte : {} / {} ({pct} %)", fmt_count(tokens), fmt_count(window))
}

pub fn fmt_memory(bytes: u64) -> String {
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    let b = bytes as f64;
    if b >= GB {
        format!("{:.1} Go", b / GB).replace('.', ",")
    } else {
        format!("{} Mo", (b / (1024.0 * 1024.0)).round())
    }
}

pub fn fmt_details(d: &Details) -> String {
    let mem = d.memory_bytes.map_or("mémoire inconnue".to_string(), fmt_memory);
    match d.process_count {
        Some(1) => format!("{mem} · 1 processus"),
        Some(n) => format!("{mem} · {n} processus"),
        None => mem,
    }
}

/// `claude-opus-5-5` -> `Opus 5.5`, `claude-3-5-haiku-20241022` -> `Haiku 3.5`.
pub fn pretty_model(raw: &str) -> String {
    let base = raw.split('[').next().unwrap_or(raw);
    let mut family = None;
    let mut versions = Vec::new();
    for part in base.split('-').filter(|p| *p != "claude") {
        if part.len() == 8 && part.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        if !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()) {
            versions.push(part);
        } else if family.is_none() {
            family = Some(part);
        }
    }
    let Some(f) = family else { return raw.to_string() };
    let mut c = f.chars();
    let mut name: String = c.next().map(|h| h.to_uppercase().chain(c).collect()).unwrap_or_default();
    if !versions.is_empty() {
        name = format!("{name} {}", versions.join("."));
    }
    name
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// Local `(day number, "dd/mm", "HH:MM")` of an epoch-ms instant, given the offset in seconds.
fn local_parts(ms: i64, offset_secs: i64) -> (i64, String, String) {
    let secs = ms.div_euclid(1000) + offset_secs;
    let day = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (_, m, d) = civil_from_days(day);
    (day, format!("{d:02}/{m:02}"), format!("{:02}:{:02}", rem / 3600, rem % 3600 / 60))
}

pub fn started_label(started_ms: i64, now_ms: i64) -> String {
    started_label_with(started_ms, now_ms, platform::local_offset_secs)
}

fn started_label_with(started_ms: i64, now_ms: i64, offset: impl Fn(i64) -> i64) -> String {
    let (day, date, time) = local_parts(started_ms, offset(started_ms.div_euclid(1000)));
    let (today, _, _) = local_parts(now_ms, offset(now_ms.div_euclid(1000)));
    if day == today {
        format!("Démarré aujourd'hui à {time}")
    } else {
        format!("Démarré le {date} à {time}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tooltip_matches_spec() {
        assert_eq!(context_tooltip(268_000, 1_000_000), "Contexte : 268 k / 1 M (27 %)");
        assert_eq!(context_tooltip(150_000, 200_000), "Contexte : 150 k / 200 k (75 %)");
    }

    #[test]
    fn model_names() {
        assert_eq!(pretty_model("claude-opus-5-5"), "Opus 5.5");
        assert_eq!(pretty_model("claude-sonnet-4-5-20250929"), "Sonnet 4.5");
        assert_eq!(pretty_model("claude-3-5-haiku-20241022"), "Haiku 3.5");
        assert_eq!(pretty_model("claude-opus-4-7[1m]"), "Opus 4.7");
        assert_eq!(pretty_model("weird"), "Weird");
        assert_eq!(pretty_model("claude-élan-2"), "Élan 2");
        assert_eq!(pretty_model("claude-ôpus"), "Ôpus");
    }

    #[test]
    fn memory_and_processes() {
        let gb = 1024u64.pow(3);
        let d = Details { memory_bytes: Some(gb * 9 / 5), process_count: Some(24) };
        assert_eq!(fmt_details(&d), "1,8 Go · 24 processus");
        assert_eq!(fmt_memory(512 * 1024 * 1024), "512 Mo");
    }

    #[test]
    fn start_date_today_or_dated() {
        // 2026-12-04 14:32 UTC, offset +1 h -> 15:32 local.
        let at = 1_796_394_720_000;
        assert_eq!(started_label_with(at, at + 3_600_000, |_| 3600), "Démarré aujourd'hui à 15:32");
        assert_eq!(started_label_with(at, at + 86_400_000, |_| 3600), "Démarré le 04/12 à 15:32");
    }
}
