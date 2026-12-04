use crate::edge_logic::{EdgeMachine, Sample};
use crate::platform::{self, MonitorGeom, Px};
use eframe::egui;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU8, Ordering::Relaxed};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, Thread};
use std::time::{Duration, Instant};

pub const PANEL_WIDTH: f32 = 380.0;
const SLIDE: Duration = Duration::from_millis(150);
const PROBE_INTERVAL: Duration = Duration::from_millis(50);
const GEOMETRY_REFRESH: Duration = Duration::from_secs(2);
/// Window mode: a drag released within this many physical px of the edge docks the window.
const DOCK_DISTANCE_PX: i32 = 12;
/// Edge mode: a drag released further than this (logical px) from the edge undocks the panel.
const UNDOCK_DISTANCE: f32 = 40.0;

pub const WATCH_OFF: u8 = 0;
pub const WATCH_EDGE: u8 = 1;
pub const WATCH_WINDOW: u8 = 2;

/// State shared between the UI thread and the probe thread.
#[derive(Default)]
pub struct Shared {
    pub machine: Mutex<EdgeMachine>,
    watch: AtomicU8,
    hwnd: AtomicIsize,
    /// Set by the UI when it starts a native drag of the panel.
    pub edge_dragging: AtomicBool,
    pub dock_request: AtomicBool,
    pub near_edge: AtomicBool,
    undock: Mutex<Option<(i32, i32)>>,
    waker: OnceLock<Thread>,
}

impl Shared {
    /// Selects what the probe thread samples; `WATCH_OFF` parks it (zero wake-ups).
    pub fn set_watch(&self, watch: u8) {
        if self.watch.swap(watch, Relaxed) != watch {
            if let Some(t) = self.waker.get() {
                t.unpark();
            }
        }
    }

    pub fn set_hwnd(&self, hwnd: isize) {
        self.hwnd.store(hwnd, Relaxed);
    }

    /// Physical top-left of the panel where an undocking drag was released.
    pub fn take_undock(&self) -> Option<(i32, i32)> {
        self.undock.lock().unwrap().take()
    }
}

pub fn spawn_probe(shared: Arc<Shared>, ctx: egui::Context) {
    if platform::EDGE_SUPPORTED {
        let _ = thread::Builder::new().name("edge-probe".into()).spawn(move || probe_loop(&shared, &ctx));
    }
}

#[derive(Default)]
struct WindowDrag {
    was_down: bool,
    press: Option<Px>,
}

fn near_edge(g: &MonitorGeom, r: Px) -> bool {
    (r.left - g.bounds.left).abs() <= DOCK_DISTANCE_PX && r.top < g.bounds.bottom && r.bottom > g.bounds.top
}

fn moved_only(press: Option<Px>, now: Px) -> bool {
    press.is_some_and(|p| {
        (p.left, p.top) != (now.left, now.top) && p.width() == now.width() && p.bottom - p.top == now.bottom - now.top
    })
}

fn probe_loop(shared: &Shared, ctx: &egui::Context) {
    let _ = shared.waker.set(thread::current());
    let mut geom: Option<MonitorGeom> = None;
    let mut geom_at: Option<Instant> = None;
    let mut drag = WindowDrag::default();
    loop {
        let watch = shared.watch.load(Relaxed);
        if watch == WATCH_OFF {
            thread::park();
            geom_at = None;
            drag = WindowDrag::default();
            continue;
        }
        thread::sleep(PROBE_INTERVAL);
        let now = Instant::now();
        if geom_at.is_none_or(|t| now.duration_since(t) > GEOMETRY_REFRESH) {
            geom = platform::leftmost_monitor();
            geom_at = Some(now);
        }
        let Some(g) = geom else { continue };
        if watch == WATCH_EDGE {
            edge_tick(shared, ctx, &g, now);
        } else {
            window_tick(shared, ctx, &g, &mut drag);
        }
    }
}

fn edge_tick(shared: &Shared, ctx: &egui::Context, g: &MonitorGeom, now: Instant) {
    if shared.edge_dragging.load(Relaxed) {
        if platform::left_button_down() {
            shared.machine.lock().unwrap().hold();
            return;
        }
        shared.edge_dragging.store(false, Relaxed);
        if let Some(r) = platform::window_rect(shared.hwnd.load(Relaxed)) {
            if r.left - g.work.left > g.to_px(UNDOCK_DISTANCE) {
                *shared.undock.lock().unwrap() = Some((r.left, r.top));
            }
        }
        ctx.request_repaint();
        return;
    }
    let Some((x, y)) = platform::cursor_pos() else { return };
    let in_bounds_y = y >= g.bounds.top && y < g.bounds.bottom;
    let sample = Sample {
        at_edge: in_bounds_y && x <= g.bounds.left,
        in_panel: y >= g.work.top
            && y < g.work.bottom
            && x >= g.bounds.left
            && x < g.work.left + g.to_px(PANEL_WIDTH),
    };
    if shared.machine.lock().unwrap().tick(now, sample) {
        ctx.request_repaint();
    }
}

fn window_tick(shared: &Shared, ctx: &egui::Context, g: &MonitorGeom, drag: &mut WindowDrag) {
    let Some(r) = platform::window_rect(shared.hwnd.load(Relaxed)) else { return };
    let down = platform::left_button_down();
    if down && !drag.was_down {
        drag.press = Some(r);
    }
    let near = down && moved_only(drag.press, r) && near_edge(g, r);
    if shared.near_edge.swap(near, Relaxed) != near {
        ctx.request_repaint();
    }
    if !down && drag.was_down {
        if moved_only(drag.press, r) && near_edge(g, r) {
            shared.dock_request.store(true, Relaxed);
            ctx.request_repaint();
        }
        drag.press = None;
    }
    drag.was_down = down;
}

struct Slide {
    from: i32,
    to: i32,
    start: Instant,
}

/// UI-thread side: moves the window between "parked off-screen" and "docked".
#[derive(Default)]
pub struct EdgeUi {
    x: Option<i32>,
    target_open: Option<bool>,
    slide: Option<Slide>,
    settle: u8,
}

impl EdgeUi {
    /// Forget the last position; call when (re-)entering edge mode.
    pub fn reset(&mut self) {
        *self = Self { settle: 3, ..Self::default() };
    }

    /// Drives the window towards `want_open`; returns true while the panel needs frames/polling.
    pub fn update(&mut self, ctx: &egui::Context, hwnd: isize, want_open: bool) -> bool {
        let Some(g) = platform::leftmost_monitor() else { return want_open };
        let w = g.to_px(PANEL_WIDTH);
        // 20 px of margin so no drop shadow peeks in at the screen edge.
        let parked = g.work.left - w - 20;
        let rect_at = |x: i32| Px { left: x, top: g.work.top, right: x + w, bottom: g.work.bottom };
        let cur = *self.x.get_or_insert_with(|| {
            platform::place(hwnd, rect_at(parked));
            parked
        });
        if self.target_open != Some(want_open) {
            self.target_open = Some(want_open);
            let to = if want_open { g.work.left } else { parked };
            self.slide = (to != cur).then(|| Slide { from: cur, to, start: Instant::now() });
        }
        let mut now_x = cur;
        if let Some(s) = &self.slide {
            let t = (s.start.elapsed().as_secs_f32() / SLIDE.as_secs_f32()).min(1.0);
            let eased = 1.0 - (1.0 - t).powi(3);
            now_x = s.from + ((s.to - s.from) as f32 * eased).round() as i32;
            if t >= 1.0 {
                self.slide = None;
            }
            ctx.request_repaint();
        } else if self.settle > 0 {
            self.settle -= 1;
            ctx.request_repaint();
        }
        // Re-applied on every pass: a DPI change can make winit rescale the window behind our back.
        self.x = Some(now_x);
        if self.slide.is_some() || self.settle > 0 || want_open {
            platform::place(hwnd, rect_at(now_x));
        }
        want_open || self.slide.is_some()
    }
}
