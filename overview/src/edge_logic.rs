use std::time::{Duration, Instant};

pub const DWELL: Duration = Duration::from_millis(300);
pub const LINGER: Duration = Duration::from_millis(500);

/// What the cursor probe observed at one instant.
#[derive(Clone, Copy, Default)]
pub struct Sample {
    /// Cursor against the leftmost monitor's left edge.
    pub at_edge: bool,
    /// Cursor inside the docked panel rectangle (edge column included).
    pub in_panel: bool,
}

/// Open/close decisions of the edge panel. Pure: time is injected so it can be unit-tested.
#[derive(Default)]
pub struct EdgeMachine {
    open: bool,
    pinned: bool,
    /// Cursor has been inside the panel since it opened; closing is only armed after that.
    entered: bool,
    /// Closed by a command while the cursor sat on the edge: it must leave before re-triggering.
    rearm: bool,
    edge_since: Option<Instant>,
    outside_since: Option<Instant>,
}

impl EdgeMachine {
    pub fn is_open(&self) -> bool {
        self.open
    }

    pub fn set_pinned(&mut self, pinned: bool) {
        self.pinned = pinned;
        self.outside_since = None;
    }

    /// Advances the machine; returns true when `is_open()` changed.
    pub fn tick(&mut self, now: Instant, s: Sample) -> bool {
        if !self.open {
            if !s.at_edge {
                self.rearm = false;
                self.edge_since = None;
                return false;
            }
            if self.rearm {
                return false;
            }
            let since = *self.edge_since.get_or_insert(now);
            if now.duration_since(since) >= DWELL {
                self.open_with(true);
                return true;
            }
            return false;
        }
        if s.in_panel {
            self.entered = true;
            self.outside_since = None;
            return false;
        }
        if !self.entered || self.pinned {
            return false;
        }
        let since = *self.outside_since.get_or_insert(now);
        if now.duration_since(since) >= LINGER {
            self.close();
            return true;
        }
        false
    }

    /// Keeps the panel open without evaluating the cursor (window being dragged).
    pub fn hold(&mut self) {
        if self.open {
            self.entered = true;
            self.outside_since = None;
        }
    }

    /// Opens the panel; `armed` tells whether the cursor is already considered to be inside it.
    pub fn open_with(&mut self, armed: bool) {
        self.open = true;
        self.entered = armed;
        self.edge_since = None;
        self.outside_since = None;
    }

    /// Toggle requested by a `show` command; returns the new open state.
    pub fn toggle_show(&mut self) -> bool {
        if self.open {
            self.close();
            self.rearm = true;
        } else {
            self.open_with(false);
        }
        self.open
    }

    pub fn close(&mut self) {
        self.open = false;
        self.entered = false;
        self.edge_since = None;
        self.outside_since = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EDGE: Sample = Sample { at_edge: true, in_panel: true };
    const INSIDE: Sample = Sample { at_edge: false, in_panel: true };
    const AWAY: Sample = Sample { at_edge: false, in_panel: false };

    fn ms(t0: Instant, n: u64) -> Instant {
        t0 + Duration::from_millis(n)
    }

    #[test]
    fn opens_only_after_dwell() {
        let t0 = Instant::now();
        let mut m = EdgeMachine::default();
        assert!(!m.tick(t0, EDGE));
        assert!(!m.tick(ms(t0, 250), EDGE));
        assert!(m.tick(ms(t0, 300), EDGE));
        assert!(m.is_open());
    }

    #[test]
    fn leaving_the_edge_resets_the_dwell() {
        let t0 = Instant::now();
        let mut m = EdgeMachine::default();
        m.tick(t0, EDGE);
        m.tick(ms(t0, 200), AWAY);
        m.tick(ms(t0, 250), EDGE);
        assert!(!m.tick(ms(t0, 500), EDGE));
        assert!(m.tick(ms(t0, 550), EDGE));
    }

    #[test]
    fn closes_after_linger_outside_and_reentering_resets_it() {
        let t0 = Instant::now();
        let mut m = EdgeMachine::default();
        m.open_with(true);
        m.tick(t0, AWAY);
        m.tick(ms(t0, 400), INSIDE);
        assert!(!m.tick(ms(t0, 450), AWAY));
        assert!(!m.tick(ms(t0, 900), AWAY));
        assert!(m.tick(ms(t0, 950), AWAY));
        assert!(!m.is_open());
    }

    #[test]
    fn pinned_stays_open() {
        let t0 = Instant::now();
        let mut m = EdgeMachine::default();
        m.open_with(true);
        m.set_pinned(true);
        m.tick(t0, AWAY);
        assert!(!m.tick(ms(t0, 5000), AWAY));
        assert!(m.is_open());
    }

    #[test]
    fn show_command_waits_for_the_cursor_to_enter_then_leave() {
        let t0 = Instant::now();
        let mut m = EdgeMachine::default();
        assert!(m.toggle_show());
        assert!(!m.tick(t0, AWAY));
        assert!(!m.tick(ms(t0, 5000), AWAY));
        m.tick(ms(t0, 5100), INSIDE);
        m.tick(ms(t0, 5200), AWAY);
        assert!(m.tick(ms(t0, 5700), AWAY));
    }

    #[test]
    fn show_command_closes_and_does_not_retrigger_while_on_the_edge() {
        let t0 = Instant::now();
        let mut m = EdgeMachine::default();
        m.open_with(false);
        assert!(!m.toggle_show());
        assert!(!m.tick(t0, EDGE));
        assert!(!m.tick(ms(t0, 1000), EDGE));
        m.tick(ms(t0, 1100), AWAY);
        m.tick(ms(t0, 1200), EDGE);
        assert!(m.tick(ms(t0, 1500), EDGE));
    }

    #[test]
    fn hold_keeps_the_panel_open_while_the_cursor_is_elsewhere() {
        let t0 = Instant::now();
        let mut m = EdgeMachine::default();
        m.open_with(false);
        m.hold();
        m.tick(t0, AWAY);
        assert!(!m.tick(ms(t0, 400), AWAY));
        assert!(m.tick(ms(t0, 500), AWAY));
    }
}
