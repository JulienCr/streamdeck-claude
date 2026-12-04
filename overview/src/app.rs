use crate::details::{self, Hub, Kill};
use crate::model::{age_label, in_group, now_ms, Session, GROUPS};
use crate::net::{self, NetState, Poller, Shared};
use crate::search;
use crate::settings::{self, Mode, Settings, CONTEXT_WINDOWS};
use crate::{cmd, edge, platform};
use crate::theme::{self, bold, icon, regular, Palette};
use eframe::egui::{
    self, epaint::RectShape, Event, Key, Modifiers, pos2, vec2, Align, Color32, CornerRadius, CursorIcon, FontId, Layout,
    Rect, Response, RichText, Sense, Shape, Stroke, StrokeKind, Ui, UiBuilder, Vec2, ViewportCommand,
    WindowLevel,
};
use egui::text::{LayoutJob, TextFormat};
use egui_phosphor::regular as ph;
use std::net::TcpListener;
use std::sync::atomic::Ordering::{AcqRel, Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MIN_COLUMN_WIDTH: f32 = 340.0;
const MAX_COLUMNS: usize = 4;
const GAP: f32 = 12.0;
const RADIUS: u8 = 8;
/// Height of the hover details strip.
const DETAILS_H: f32 = 82.0;
const RING_SIZE: f32 = 16.0;

const DEFAULT_WINDOW: [f32; 4] = [f32::NAN, f32::NAN, 420.0, 760.0];
const GEOMETRY_WRITE_EVERY: Duration = Duration::from_secs(2);
/// Passes during which a freshly changed geometry is not recorded as the user's choice.
const GEOMETRY_FREEZE: u8 = 6;

pub struct App {
    shared: Shared,
    hub: Hub,
    settings: Settings,
    app_id: &'static str,
    demo: bool,
    resident: bool,
    poller: Option<Poller>,
    inbox: Arc<cmd::Inbox>,
    edge: Arc<edge::Shared>,
    edge_ui: edge::EdgeUi,
    hwnd: Option<isize>,
    mode_applied: Option<Mode>,
    /// Window mode only: whether the window is logically shown (vs hidden by close/startup).
    window_shown: bool,
    /// Startup `--background` in window mode: eframe re-shows the window after its first frame.
    hide_passes: u8,
    /// The window sits at an off-screen spot and must be moved back before being shown.
    needs_geometry_restore: bool,
    quitting: bool,
    active: bool,
    geometry_freeze: u8,
    geometry_dirty: bool,
    geometry_written: Instant,
    pin_applied: Option<(bool, Mode)>,
    persist_geometry: bool,
    start_visible: bool,
    query: String,
    selected: Option<String>,
    /// Set when the selection changed, so the next paint scrolls it into view once.
    scroll_to_selected: bool,
}

impl App {
    pub fn new(
        cc: &eframe::CreationContext<'_>,
        cli: crate::cli::Cli,
        mut settings: Settings,
        app_id: &'static str,
        listener: Option<TcpListener>,
    ) -> Self {
        theme::install_fonts(&cc.egui_ctx);
        settings.dark |= cli.dark;
        let shared: Shared = Arc::new(Mutex::new(NetState::default()));
        let poller = if cli.demo {
            let mut st = shared.lock().unwrap();
            st.sessions = crate::demo::sessions();
            st.reachable = Some(!cli.offline);
            None
        } else {
            Some(net::spawn_poller(shared.clone(), cc.egui_ctx.clone()))
        };
        let inbox = Arc::new(cmd::Inbox::default());
        if let Some(l) = listener {
            cmd::serve(l, inbox.clone(), cc.egui_ctx.clone());
        }
        let edge = Arc::new(edge::Shared::default());
        edge::spawn_probe(edge.clone(), cc.egui_ctx.clone());
        let start_visible = !cli.start_hidden();
        Self {
            hub: Hub::new(shared.clone(), cc.egui_ctx.clone(), cli.demo),
            shared,
            settings,
            app_id,
            demo: cli.demo,
            resident: cli.resident(),
            poller,
            inbox,
            edge,
            edge_ui: edge::EdgeUi::default(),
            hwnd: None,
            mode_applied: None,
            window_shown: start_visible,
            hide_passes: if start_visible { 0 } else { 4 },
            needs_geometry_restore: !start_visible,
            quitting: false,
            active: false,
            geometry_freeze: GEOMETRY_FREEZE,
            geometry_dirty: false,
            geometry_written: Instant::now(),
            pin_applied: None,
            persist_geometry: cli.size.is_none(),
            start_visible,
            query: String::new(),
            selected: None,
            scroll_to_selected: false,
        }
    }
}

fn state_icon(state: &str) -> &'static str {
    match state.strip_prefix("bg_").unwrap_or(state) {
        "awaiting_permission" => ph::LOCK,
        "awaiting_plan" => ph::CLIPBOARD_TEXT,
        "awaiting_question" => ph::QUESTION,
        "awaiting" => ph::BELL,
        "idle" => ph::MOON,
        "error" => ph::LIGHTNING,
        "working" => ph::CIRCLE_NOTCH,
        "subagent" => ph::GIT_BRANCH,
        "throttled" => ph::HOURGLASS,
        "compacting" => ph::ARROWS_IN,
        _ => ph::CIRCLE,
    }
}

fn corners(nw: u8, ne: u8, sw: u8, se: u8) -> CornerRadius {
    CornerRadius { nw, ne, sw, se }
}

fn layout(text: &str, font: FontId, color: Color32, width: f32, max_rows: usize, italics: bool) -> LayoutJob {
    let mut job = LayoutJob::single_section(
        text.to_owned(),
        TextFormat { font_id: font, color, italics, ..Default::default() },
    );
    job.wrap.max_width = width;
    job.wrap.max_rows = max_rows;
    job
}

fn paint_job(ui: &mut Ui, job: LayoutJob) {
    let galley = ui.painter().layout_job(job);
    let (rect, _) = ui.allocate_exact_size(galley.size(), Sense::hover());
    ui.painter().galley(rect.min, galley, Color32::WHITE);
}

fn pill(ui: &mut Ui, job: LayoutJob, bg: Color32, pad: Vec2) {
    let galley = ui.painter().layout_job(job);
    let (rect, _) = ui.allocate_exact_size(galley.size() + pad * 2.0, Sense::hover());
    ui.painter().rect_filled(rect, 6, bg);
    ui.painter().galley(rect.min + pad, galley, Color32::WHITE);
}

fn slot_square(ui: &mut Ui, slot: Option<u32>, pal: &Palette) {
    let (rect, _) = ui.allocate_exact_size(vec2(24.0, 22.0), Sense::hover());
    ui.painter().rect_filled(rect, 5, pal.chip_neutral);
    let text = slot.map_or("—".to_string(), |n| n.to_string());
    ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, text, bold(12.5), pal.text);
}

fn state_chip(ui: &mut Ui, s: &Session, accent: Color32, pal: &Palette) {
    let fg = pal.accent_text(accent);
    let label = match &s.tool {
        Some(t) => format!("{} · {}", s.state_label, t),
        None => s.state_label.clone(),
    };
    let mut job = LayoutJob::default();
    job.append(state_icon(&s.state), 0.0, TextFormat::simple(icon(15.0), fg));
    job.append(&label, 6.0, TextFormat::simple(bold(12.5), fg));
    pill(ui, job, theme::tint(accent, pal.bg, if pal.dark { 0.22 } else { 0.15 }), vec2(8.0, 3.0));
}

/// Lays out one card at `pos` and returns its content height. Paint order is
/// fixed up later so a whole row can share the tallest height.
fn card_content(ui: &mut Ui, pos: egui::Pos2, width: f32, s: &Session, grid: bool, stopping: bool, pal: &Palette) -> (f32, Option<Rect>) {
    let (pad_l, pad_t, pad_r, pad_b) = if grid { (14.0, 15.0, 14.0, 13.0) } else { (18.0, 12.0, 14.0, 12.0) };
    let accent = theme::parse_hex(&s.accent);
    let inner = Rect::from_min_size(pos + vec2(pad_l, pad_t), vec2(width - pad_l - pad_r, 5000.0));
    let mut cu = ui.new_child(UiBuilder::new().max_rect(inner));
    cu.spacing_mut().item_spacing = vec2(8.0, 6.0);
    cu.spacing_mut().interact_size.y = 22.0;
    let w = inner.width();

    let mut ring_rect = None;
    cu.horizontal(|ui| {
        slot_square(ui, s.slot, pal);
        state_chip(ui, s, accent, pal);
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if stopping {
                ui.label(RichText::new("arrêt…").font(regular(12.5)).italics().color(pal.faint));
                return;
            }
            if s.context_tokens.is_some() {
                ring_rect = Some(ui.allocate_exact_size(vec2(RING_SIZE, RING_SIZE), Sense::hover()).0);
            }
            if let Some(at) = s.recap_at {
                let mut job = LayoutJob::default();
                job.append(ph::CLOCK, 0.0, TextFormat::simple(icon(13.0), pal.muted));
                job.append(&age_label(at, now_ms()), 6.0, TextFormat::simple(regular(12.0), pal.muted));
                ui.label(job);
            }
        });
    });
    paint_job(&mut cu, layout(&s.title, bold(15.5), pal.text, w, 2, false));
    match s.recap.as_deref() {
        None => paint_job(&mut cu, layout("pas encore de récap", regular(13.0), pal.faint, w, 1, true)),
        Some(recap) => {
            let (color, italics) = if s.stale { (pal.faint, true) } else { (pal.muted, false) };
            if s.stale {
                let job = layout("récap précédent", regular(11.0), pal.muted, f32::INFINITY, 1, false);
                pill(&mut cu, job, pal.chip_neutral, vec2(7.0, 2.0));
            }
            let rows = if grid { 3 } else { 4 };
            paint_job(&mut cu, layout(recap, regular(13.0), color, w, rows, italics));
        }
    }
    (cu.min_rect().bottom() - pos.y + pad_b, ring_rect)
}

fn paint_card(ui: &mut Ui, idx: egui::layers::ShapeIdx, rect: Rect, s: &Session, grid: bool, hovered: bool, pal: &Palette) {
    let accent = theme::parse_hex(&s.accent);
    let base = if s.group == "attention" { theme::tint(accent, pal.bg, 0.07) } else { pal.card };
    let fill = if hovered { theme::mix(base, pal.text, 0.04) } else { base };
    let r = RADIUS;
    let rail = 4.0;
    let (body, rounding) = if grid {
        (Rect::from_min_max(rect.min + vec2(0.0, rail - 1.0), rect.max), corners(0, 0, r, r))
    } else {
        (Rect::from_min_max(rect.min + vec2(rail, 0.0), rect.max), corners(0, r, 0, r))
    };
    let shapes = vec![
        Shape::Rect(RectShape::filled(rect, r, accent)),
        Shape::Rect(RectShape::filled(body, rounding, fill)),
        Shape::Rect(RectShape::stroke(rect, r, Stroke::new(1.0, pal.border), StrokeKind::Inside)),
    ];
    ui.painter().set(idx, Shape::Vec(shapes));
}

struct Env<'a> {
    pal: &'a Palette,
    hub: &'a mut Hub,
    demo: bool,
    context_window: u64,
    selected: Option<&'a str>,
    scroll_to_selected: bool,
}

fn ring_color(ratio: f32, pal: &Palette) -> Color32 {
    match ratio {
        r if r >= 0.8 => theme::RED,
        r if r >= 0.65 => Color32::from_rgb(0xF5, 0x9E, 0x0B),
        _ => pal.muted,
    }
}

fn context_ring(ui: &mut Ui, rect: Rect, id: egui::Id, tokens: u64, env: &mut Env) {
    let pal = env.pal;
    let ratio = details::context_ratio(tokens, env.context_window);
    let mut color = ring_color(ratio, pal);
    if ratio >= 0.9 && ui.is_rect_visible(rect) {
        env.hub.pulsing = true;
        let phase = ui.input(|i| i.time) * std::f64::consts::TAU;
        color = color.gamma_multiply(0.6 + 0.4 * phase.sin() as f32);
    }
    let (center, radius) = (rect.center(), RING_SIZE / 2.0 - 1.5);
    let p = ui.painter();
    p.circle_stroke(center, radius, Stroke::new(2.5, theme::mix(pal.chip_neutral, pal.faint, 0.25)));
    let frac = ratio.clamp(0.0, 1.0);
    if frac >= 0.995 {
        p.circle_stroke(center, radius, Stroke::new(2.5, color));
    } else if frac > 0.0 {
        let steps = ((frac * 48.0).ceil() as usize).max(2);
        let pts: Vec<_> = (0..=steps)
            .map(|k| {
                let a = -std::f32::consts::FRAC_PI_2 + frac * std::f32::consts::TAU * k as f32 / steps as f32;
                center + vec2(a.cos(), a.sin()) * radius
            })
            .collect();
        p.add(Shape::line(pts, Stroke::new(2.5, color)));
    }
    ui.interact(rect, id, Sense::hover()).on_hover_text(details::context_tooltip(tokens, env.context_window));
}

/// Paints `glyph` + `text` on one clipped row and returns the width used.
fn icon_row(p: &egui::Painter, pos: egui::Pos2, glyph: &str, text: &str, color: Color32, max_w: f32) -> f32 {
    let mut job = LayoutJob::default();
    job.wrap.max_width = max_w.max(1.0);
    job.wrap.max_rows = 1;
    job.append(glyph, 0.0, TextFormat::simple(icon(13.0), color));
    job.append(text, 6.0, TextFormat::simple(regular(12.5), color));
    let galley = p.layout_job(job);
    let w = galley.size().x;
    p.galley(pos, galley, Color32::WHITE);
    w
}

/// Hover details below the recap; `rect` is the whole (animated) card, `top` the strip's y.
#[allow(clippy::too_many_arguments)]
fn details_strip(ui: &mut Ui, rect: Rect, top: f32, alpha: f32, s: &Session, grid: bool, id: egui::Id, env: &mut Env) {
    let pal = env.pal;
    let pad_l = if grid { 14.0 } else { 18.0 };
    let (x0, x1) = (rect.left() + pad_l, rect.right() - 14.0);
    let p = ui.painter().with_clip_rect(rect);
    let fade = |c: Color32| c.gamma_multiply(alpha);
    p.hline(x0..=x1, top + 0.5, Stroke::new(1.0, fade(pal.border)));

    let strip = Rect::from_min_max(pos2(rect.left(), top), rect.max);
    ui.interact(strip, id.with("strip"), Sense::click());

    let row1 = top + 8.0;
    let (info, pending) = env.hub.details(&s.session_id);
    let text = match (info, pending) {
        (Some(d), _) => details::fmt_details(&d),
        (None, true) => "…".to_string(),
        (None, false) => "—".to_string(),
    };
    let kill = env.hub.kill_state(&s.session_id);
    let armed = matches!(kill, Some(Kill::Armed(_)));
    let (label, glyph) = if armed { ("Confirmer ?", ph::WARNING) } else { ("Tuer", ph::X_CIRCLE) };
    let btn_w = if !s.killable { 0.0 } else if armed { 112.0 } else { 68.0 };
    let btn = Rect::from_min_size(pos2(x1 - btn_w, row1), vec2(btn_w, 24.0));
    let text_w = if s.killable { btn.left() - x0 - 10.0 } else { x1 - x0 };
    icon_row(&p, pos2(x0, row1 + 4.0), ph::MEMORY, &text, fade(pal.muted), text_w);

    let resp = (s.killable && alpha > 0.6).then(|| ui.interact(btn, id.with("kill"), Sense::click()));
    let hovered = resp.as_ref().is_some_and(|r| r.hovered());
    let (fill, fg) = match (armed, hovered) {
        (true, _) => (theme::RED, Color32::WHITE),
        (false, true) => (theme::tint(theme::RED, pal.card, 0.16), pal.accent_text(theme::RED)),
        (false, false) => (pal.chip_neutral, pal.muted),
    };
    if s.killable {
    p.rect_filled(btn, 6, fade(fill));
    let mut job = LayoutJob::default();
    job.append(glyph, 0.0, TextFormat::simple(icon(14.0), fade(fg)));
    job.append(label, 5.0, TextFormat::simple(bold(12.0), fade(fg)));
    let galley = p.layout_job(job);
    p.galley(btn.center() - galley.size() / 2.0, galley, Color32::WHITE);
    }
    if let Some(r) = resp {
        if r.hovered() {
            ui.ctx().set_cursor_icon(CursorIcon::PointingHand);
        }
        let r = r.on_hover_text("Shift+clic : tuer sans confirmation");
        if r.clicked() {
            let shift = ui.input(|i| i.modifiers.shift);
            env.hub.click_kill(&s.session_id, shift);
        }
    }

    if let Some(at) = s.started_at {
        let label = details::started_label(at, now_ms());
        icon_row(&p, pos2(x0, row1 + 32.0), ph::CALENDAR_BLANK, &label, fade(pal.muted), x1 - x0);
    }
    let model = s.model.as_deref().map(details::pretty_model);
    let mut x = x0;
    if let Some(m) = &model {
        x += icon_row(&p, pos2(x, row1 + 52.0), ph::SPARKLE, m, fade(pal.muted), x1 - x) + 16.0;
    }
    if let Some(b) = &s.branch {
        if x1 - x > 40.0 {
            icon_row(&p, pos2(x, row1 + 52.0), ph::GIT_BRANCH, b, fade(pal.muted), x1 - x);
        }
    }
}

fn section(ui: &mut Ui, title: &str, sessions: &[&Session], cols: usize, env: &mut Env) {
    let pal = env.pal;
    ui.add_space(8.0);
    ui.horizontal(|ui| {
        let text = RichText::new(format!("{title} · {}", sessions.len())).font(bold(12.0)).color(pal.muted);
        let r = ui.label(text);
        if cols > 1 {
            let (x0, x1, y) = (r.rect.right() + 10.0, ui.max_rect().right(), r.rect.center().y);
            ui.painter().hline(x0..=x1, y, Stroke::new(1.0, pal.border));
        }
    });
    ui.add_space(4.0);

    let avail = ui.available_width();
    let card_w = (avail - GAP * (cols as f32 - 1.0)) / cols as f32;
    let grid = cols > 1;
    for row in sessions.chunks(cols) {
        let origin = ui.available_rect_before_wrap().min;
        let mut placed = Vec::new();
        let mut row_h: f32 = 0.0;
        for (i, s) in row.iter().enumerate() {
            let pos = pos2(origin.x + i as f32 * (card_w + GAP), origin.y);
            let idx = ui.painter().add(Shape::Noop);
            let stopping = matches!(env.hub.kill_state(&s.session_id), Some(Kill::Stopping(_)));
            let (h, ring) = card_content(ui, pos, card_w, s, grid, stopping, pal);
            row_h = row_h.max(h);
            placed.push((pos, idx, *s, ring, stopping));
        }
        // Cards of a row share the collapsed height; only the hovered one grows past it.
        let mut grow: f32 = 0.0;
        let mut drawn = Vec::new();
        for (pos, idx, s, ring, stopping) in placed {
            let id = ui.id().with(&s.session_id);
            let was_hovered = ui.data(|d| d.get_temp::<bool>(id.with("hover"))).unwrap_or(false);
            let t = ui.ctx().animate_bool_with_time(id.with("expand"), was_hovered && !stopping, 0.12);
            let extra = DETAILS_H * t;
            grow = grow.max(extra);
            let rect = Rect::from_min_size(pos, vec2(card_w, row_h + extra));
            let hovered = ui.rect_contains_pointer(rect) && !stopping;
            if hovered != was_hovered {
                ui.data_mut(|d| d.insert_temp(id.with("hover"), hovered));
                ui.ctx().request_repaint();
            }
            drawn.push((idx, s, ring, stopping, id, rect, t, hovered));
        }
        ui.allocate_space(vec2(avail, row_h + grow + GAP));
        for (idx, s, ring, stopping, id, rect, t, hovered) in drawn {
            let resp = ui.interact(rect, id, Sense::click());
            let in_strip = ui.input(|i| i.pointer.hover_pos()).is_some_and(|p| p.y > rect.top() + row_h);
            if hovered && !in_strip {
                ui.ctx().set_cursor_icon(CursorIcon::PointingHand);
            }
            if resp.clicked() && !env.demo && !stopping {
                net::focus(&s.session_id);
            }
            paint_card(ui, idx, rect, s, grid, hovered, pal);
            if env.selected == Some(s.session_id.as_str()) {
                ui.painter().rect_stroke(rect, RADIUS, Stroke::new(2.0, theme::CLAUDE_ORANGE), StrokeKind::Inside);
                if env.scroll_to_selected {
                    ui.scroll_to_rect(rect, None);
                }
            }
            if stopping {
                ui.painter().rect_filled(rect, RADIUS, pal.bg.gamma_multiply(0.45));
            }
            if let (Some(r), Some(tokens), false) = (ring, s.context_tokens, stopping) {
                context_ring(ui, r, id.with("ring"), tokens, env);
            }
            if hovered || t > 0.0 {
                if hovered {
                    env.hub.request_details(&s.session_id);
                }
                if t > 0.0 {
                    details_strip(ui, rect, rect.top() + row_h, t, s, grid, id, env);
                }
            }
        }
    }
}

fn icon_button(ui: &mut Ui, icon: &str, active: bool, size: f32, pal: &Palette, tip: &str) -> Response {
    let (rect, resp) = ui.allocate_exact_size(vec2(size, size), Sense::click());
    let resp = resp.on_hover_text(tip);
    let (fill, fg) = if active {
        (theme::tint(theme::CLAUDE_ORANGE, pal.bg, 0.16), theme::CLAUDE_ORANGE)
    } else if resp.hovered() {
        (pal.card_hover, pal.muted)
    } else {
        (pal.bg, pal.muted)
    };
    ui.painter().rect_filled(rect, RADIUS, fill);
    ui.painter().rect_stroke(rect, RADIUS, Stroke::new(1.0, pal.border), StrokeKind::Inside);
    ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, icon, theme::icon(16.0), fg);
    resp
}

fn status_pill(ui: &mut Ui, reachable: Option<bool>, compact: bool, pal: &Palette) {
    let (dot, text, bg) = match reachable {
        Some(true) => (theme::GREEN, "à jour", theme::tint(theme::GREEN, pal.bg, 0.12)),
        Some(false) => (theme::RED, "injoignable", theme::tint(theme::RED, pal.bg, 0.12)),
        None => (pal.faint, "connexion…", pal.chip_neutral),
    };
    let mut job = LayoutJob::default();
    job.append("●", 0.0, TextFormat::simple(regular(10.0), dot));
    if !compact {
        job.append(text, 6.0, TextFormat::simple(regular(12.5), pal.text));
    }
    pill(ui, job, bg, vec2(9.0, 4.0));
}

impl eframe::App for App {
    fn logic(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        if self.hwnd.is_none() {
            self.hwnd = platform::hwnd(frame);
            self.edge.set_hwnd(self.hwnd.unwrap_or(0));
        }
        self.handle_close_request(ctx);
        self.handle_drag_switches(ctx);
        self.sync_mode(ctx, frame);
        if self.inbox.show.swap(false, AcqRel) {
            self.on_show(ctx);
        }
        self.active = match self.settings.mode {
            Mode::Window => self.window_logic(ctx),
            Mode::Edge => self.edge_logic(ctx),
        };
        if let Some(p) = &self.poller {
            p.set_active(self.active);
        }
        self.sync_watch(ctx);
        self.track_geometry(ctx);
    }

    fn ui(&mut self, ui: &mut Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        let pal = Palette::new(self.settings.dark);
        pal.apply(&ctx);
        if self.active {
            ctx.request_repaint_after(Duration::from_secs(1));
        }
        let edge_mode = self.settings.mode == Mode::Edge;

        let (sessions, reachable) = {
            let st = self.shared.lock().unwrap();
            (st.sessions.clone(), st.reachable)
        };
        self.hub.begin_frame(&sessions);
        self.handle_search_keys(&ctx, &sessions);
        let frame = egui::Frame::NONE.fill(pal.bg).inner_margin(egui::Margin::symmetric(16, 14));
        egui::CentralPanel::default().frame(frame).show(ui, |ui| {
            let width = ui.available_width();
            self.header(ui, &pal, sessions.len(), reachable, width);
            ui.add_space(6.0);
            let matched = sessions.iter().filter(|s| search::matches(s, &self.query)).count();
            if !self.query.is_empty() {
                search_bar(ui, &self.query, matched, sessions.len(), width, &pal);
            }
            if reachable == Some(false) {
                banner(ui, &pal);
            }
            let cols = if edge_mode { 1 } else { ((width / MIN_COLUMN_WIDTH).floor() as usize).clamp(1, MAX_COLUMNS) };
            egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
                if sessions.is_empty() && reachable == Some(true) {
                    ui.add_space(24.0);
                    ui.label(RichText::new("Aucune session active").font(regular(13.0)).color(pal.faint));
                }
                if matched == 0 && !sessions.is_empty() {
                    ui.add_space(24.0);
                    ui.label(RichText::new("Aucune session ne correspond").font(regular(13.0)).color(pal.faint));
                }
                let mut env = Env {
                    pal: &pal,
                    hub: &mut self.hub,
                    demo: self.demo,
                    context_window: self.settings.context_window,
                    selected: self.selected.as_deref(),
                    scroll_to_selected: self.scroll_to_selected,
                };
                for (group, title) in GROUPS {
                    let mut items = in_group(&sessions, group);
                    items.retain(|s| search::matches(s, &self.query));
                    if !items.is_empty() {
                        section(ui, title, &items, cols, &mut env);
                    }
                }
                if reachable == Some(false) {
                    ui.painter().rect_filled(ui.clip_rect(), 0, pal.bg.gamma_multiply(0.6));
                }
            });
        });
        self.scroll_to_selected = false;
        if self.active {
            if self.hub.pulsing {
                ctx.request_repaint_after(Duration::from_millis(33));
            }
            if let Some(d) = self.hub.next_repaint {
                ctx.request_repaint_after(d);
            }
        }
        let screen = ctx.content_rect();
        let painter = ui.painter();
        if edge_mode {
            painter.vline(screen.right() - 0.5, screen.y_range(), Stroke::new(1.0, pal.border));
        } else if self.edge.near_edge.load(Relaxed) {
            let strip = Rect::from_min_size(screen.min, vec2(5.0, screen.height()));
            painter.rect_filled(strip, 0, theme::CLAUDE_ORANGE);
        }
    }

    fn save(&mut self, _storage: &mut dyn eframe::Storage) {
        self.persist();
    }
}

impl App {
    fn persist(&mut self) {
        if !self.demo || self.persist_geometry {
            settings::save(self.app_id, &self.settings);
        }
        self.geometry_dirty = false;
        self.geometry_written = Instant::now();
    }

    fn window_level(&self) -> WindowLevel {
        if self.settings.pinned || self.settings.mode == Mode::Edge {
            WindowLevel::AlwaysOnTop
        } else {
            WindowLevel::Normal
        }
    }

    fn quit(&mut self, ctx: &egui::Context) {
        self.quitting = true;
        self.persist();
        ctx.send_viewport_cmd(ViewportCommand::Close);
    }

    /// A resident instance hides instead of exiting (Shift+close really quits).
    fn handle_close_request(&mut self, ctx: &egui::Context) {
        let (requested, shift) = ctx.input(|i| (i.viewport().close_requested(), i.modifiers.shift));
        if !requested || self.quitting || !self.resident || shift {
            return;
        }
        ctx.send_viewport_cmd(ViewportCommand::CancelClose);
        self.hide(ctx);
    }

    fn hide(&mut self, ctx: &egui::Context) {
        match self.settings.mode {
            Mode::Window => {
                self.window_shown = false;
                self.persist();
                ctx.send_viewport_cmd(ViewportCommand::Visible(false));
            }
            Mode::Edge => self.edge.machine.lock().unwrap().close(),
        }
    }

    fn on_show(&mut self, ctx: &egui::Context) {
        self.query.clear();
        self.selected = None;
        match self.settings.mode {
            Mode::Window => {
                self.show_window(ctx);
            }
            Mode::Edge => {
                self.edge.machine.lock().unwrap().toggle_show();
            }
        }
        ctx.request_repaint();
    }

    fn show_window(&mut self, ctx: &egui::Context) {
        if self.needs_geometry_restore {
            self.needs_geometry_restore = false;
            self.restore_window_geometry(ctx);
        }
        self.hide_passes = 0;
        self.window_shown = true;
        ctx.send_viewport_cmd(ViewportCommand::Visible(true));
        ctx.send_viewport_cmd(ViewportCommand::Minimized(false));
        ctx.send_viewport_cmd(ViewportCommand::Focus);
    }

    fn restore_window_geometry(&mut self, ctx: &egui::Context) {
        let [x, y, w, h] = self.settings.window.unwrap_or(DEFAULT_WINDOW);
        ctx.send_viewport_cmd(ViewportCommand::InnerSize(vec2(w, h)));
        ctx.send_viewport_cmd(ViewportCommand::OuterPosition(if x.is_finite() { pos2(x, y) } else { pos2(80.0, 80.0) }));
        self.geometry_freeze = GEOMETRY_FREEZE;
    }

    /// Applies window chrome when the mode changes (and once at startup).
    fn sync_mode(&mut self, ctx: &egui::Context, frame: &eframe::Frame) {
        let mode = self.settings.mode;
        if self.mode_applied == Some(mode) {
            return;
        }
        let first = self.mode_applied.is_none();
        self.mode_applied = Some(mode);
        ctx.send_viewport_cmd(ViewportCommand::WindowLevel(self.window_level()));
        self.pin_applied = Some((self.settings.pinned, mode));
        self.edge.machine.lock().unwrap().set_pinned(self.settings.pinned);
        match mode {
            Mode::Edge => {
                ctx.send_viewport_cmd(ViewportCommand::Decorations(false));
                ctx.send_viewport_cmd(ViewportCommand::Minimized(false));
                platform::set_skip_taskbar(frame, true);
                self.edge_ui.reset();
                self.window_shown = true;
                if self.start_visible || !first {
                    self.edge.machine.lock().unwrap().open_with(false);
                }
                self.geometry_freeze = GEOMETRY_FREEZE;
            }
            Mode::Window => {
                self.edge.machine.lock().unwrap().close();
                if !first {
                    ctx.send_viewport_cmd(ViewportCommand::Decorations(true));
                    platform::set_skip_taskbar(frame, false);
                    self.restore_window_geometry(ctx);
                    self.show_window(ctx);
                }
            }
        }
        self.persist();
        ctx.request_repaint();
    }

    /// Mode switches triggered by dragging: docking a window, undocking the panel.
    fn handle_drag_switches(&mut self, ctx: &egui::Context) {
        match self.settings.mode {
            Mode::Window => {
                if self.edge.dock_request.swap(false, Relaxed) {
                    self.edge.near_edge.store(false, Relaxed);
                    self.settings.mode = Mode::Edge;
                    self.edge.machine.lock().unwrap().open_with(true);
                }
            }
            Mode::Edge => {
                if let Some((px, py)) = self.edge.take_undock() {
                    let ppp = ctx.pixels_per_point();
                    let [_, _, w, h] = self.settings.window.unwrap_or(DEFAULT_WINDOW);
                    self.settings.window = Some([px as f32 / ppp, py as f32 / ppp, w, h]);
                    self.settings.mode = Mode::Window;
                }
            }
        }
    }

    /// Returns whether the window is shown (and thus worth polling/repainting for).
    fn window_logic(&mut self, ctx: &egui::Context) -> bool {
        if self.hide_passes > 0 {
            self.hide_passes -= 1;
            ctx.send_viewport_cmd(ViewportCommand::Visible(false));
            ctx.request_repaint();
        }
        let minimized = ctx.input(|i| i.viewport().minimized) == Some(true);
        self.window_shown && !minimized
    }

    fn edge_logic(&mut self, ctx: &egui::Context) -> bool {
        let want_open = self.edge.machine.lock().unwrap().is_open();
        let Some(hwnd) = self.hwnd else { return want_open };
        if self.edge.edge_dragging.load(Relaxed) {
            return true;
        }
        self.edge_ui.update(ctx, hwnd, want_open)
    }

    /// Tells the probe thread what to sample; hidden window mode parks it entirely.
    fn sync_watch(&mut self, ctx: &egui::Context) {
        let watch = match self.settings.mode {
            Mode::Edge => edge::WATCH_EDGE,
            Mode::Window if self.active => edge::WATCH_WINDOW,
            Mode::Window => edge::WATCH_OFF,
        };
        self.edge.set_watch(if platform::EDGE_SUPPORTED { watch } else { edge::WATCH_OFF });
        let level = (self.settings.pinned, self.settings.mode);
        if self.pin_applied != Some(level) {
            self.pin_applied = Some(level);
            self.edge.machine.lock().unwrap().set_pinned(self.settings.pinned);
            ctx.send_viewport_cmd(ViewportCommand::WindowLevel(self.window_level()));
        }
    }

    fn track_geometry(&mut self, ctx: &egui::Context) {
        if self.settings.mode != Mode::Window || !self.window_shown || !self.persist_geometry {
            return;
        }
        if self.geometry_freeze > 0 {
            self.geometry_freeze -= 1;
            return;
        }
        let (inner, outer, minimized, maximized) = ctx.input(|i| {
            let v = i.viewport();
            (v.inner_rect, v.outer_rect, v.minimized == Some(true), v.maximized == Some(true))
        });
        let (Some(inner), Some(outer)) = (inner, outer) else { return };
        if minimized || maximized || outer.min.x < -10000.0 {
            return;
        }
        let now = [outer.min.x, outer.min.y, inner.width(), inner.height()];
        let changed = self.settings.window.is_none_or(|w| w.iter().zip(now).any(|(a, b)| (a - b).abs() > 0.5));
        if changed {
            self.settings.window = Some(now);
            self.geometry_dirty = true;
        }
        if self.geometry_dirty {
            if self.geometry_written.elapsed() >= GEOMETRY_WRITE_EVERY {
                self.persist();
            } else {
                ctx.request_repaint_after(GEOMETRY_WRITE_EVERY);
            }
        }
    }

    /// Type-to-filter and arrow/Enter navigation; handled keys are consumed from the input queue.
    fn handle_search_keys(&mut self, ctx: &egui::Context, sessions: &[Session]) {
        if !ctx.input(|i| i.focused) || egui::Popup::is_any_open(ctx) {
            return;
        }
        let before = self.query.clone();
        let (enter, down, up) = ctx.input_mut(|i| {
            if i.consume_key(Modifiers::NONE, Key::Escape) && (!self.query.is_empty() || self.selected.is_some()) {
                self.query.clear();
                self.selected = None;
            }
            if i.consume_key(Modifiers::NONE, Key::Backspace) {
                self.query.pop();
            }
            i.events.retain(|e| match e {
                Event::Text(text) => {
                    for c in text.chars().filter(|c| !c.is_control()) {
                        if !(c == ' ' && self.query.is_empty()) {
                            self.query.push(c);
                        }
                    }
                    false
                }
                _ => true,
            });
            (
                i.consume_key(Modifiers::NONE, Key::Enter),
                i.consume_key(Modifiers::NONE, Key::ArrowDown),
                i.consume_key(Modifiers::NONE, Key::ArrowUp),
            )
        });

        let mut order: Vec<&Session> = Vec::new();
        for (group, _) in GROUPS {
            order.extend(in_group(sessions, group).into_iter().filter(|s| search::matches(s, &self.query)));
        }
        let ids: Vec<&str> = order.iter().map(|s| s.session_id.as_str()).collect();
        let previous = self.selected.clone();
        if self.query != before && !self.query.is_empty() {
            self.selected = ids.first().map(|id| id.to_string());
        }
        if down != up {
            self.selected = search::step(&ids, self.selected.as_deref(), if down { 1 } else { -1 });
        }
        if self.selected.as_deref().is_some_and(|sel| !ids.contains(&sel)) {
            self.selected = ids.first().map(|id| id.to_string());
        }

        if enter {
            let target = order.iter().find(|s| self.selected.as_deref() == Some(s.session_id.as_str()));
            if let Some(s) = target {
                let stopping = matches!(self.hub.kill_state(&s.session_id), Some(Kill::Stopping(_)));
                if !self.demo && !stopping {
                    net::focus(&s.session_id);
                }
                self.query.clear();
                self.selected = None;
            }
        }
        if self.selected != previous {
            self.scroll_to_selected = true;
            ctx.request_repaint();
        }
    }

    fn header(&mut self, ui: &mut Ui, pal: &Palette, count: usize, reachable: Option<bool>, width: f32) {
        let edge_mode = self.settings.mode == Mode::Edge;
        let compact = width < 440.0;
        let size = if compact { 28.0 } else { 32.0 };
        let row = Rect::from_min_size(ui.cursor().min, vec2(ui.available_width(), size));
        // Registered before the buttons so they stay on top and keep their clicks.
        let handle = ui.interact(row, ui.id().with("drag-handle"), Sense::drag());
        if edge_mode && handle.drag_started_by(egui::PointerButton::Primary) {
            self.edge.edge_dragging.store(true, Relaxed);
            ui.ctx().send_viewport_cmd(ViewportCommand::StartDrag);
        }
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 10.0;
            ui.label(RichText::new(ph::ASTERISK).font(icon(26.0)).color(theme::CLAUDE_ORANGE));
            ui.label(RichText::new("Sessions").font(bold(20.0)).color(pal.text));
            let noun = if compact { "" } else if count == 1 { " session" } else { " sessions" };
            ui.label(RichText::new(format!("{count}{noun}")).font(regular(13.0)).color(pal.muted));
            status_pill(ui, reachable, compact, pal);
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                ui.spacing_mut().item_spacing.x = if compact { 6.0 } else { 8.0 };
                let menu = icon_button(ui, ph::DOTS_THREE, false, size, pal, "Menu");
                egui::Popup::menu(&menu).show(|ui| {
                    ui.label(RichText::new("Fenêtre de contexte").font(regular(12.0)).color(pal.muted));
                    for (tokens, label) in CONTEXT_WINDOWS {
                        if ui.selectable_label(self.settings.context_window == tokens, label).clicked() {
                            self.settings.context_window = tokens;
                            self.persist();
                        }
                    }
                    ui.separator();
                    if ui.button("Quitter").clicked() {
                        self.quit(ui.ctx());
                    }
                });
                let pin_tip = if edge_mode { "Garder le panneau ouvert" } else { "Toujours au premier plan" };
                if icon_button(ui, ph::PUSH_PIN, self.settings.pinned, size, pal, pin_tip).clicked() {
                    self.settings.pinned = !self.settings.pinned;
                    self.persist();
                }
                let (icon, tip) = if pal.dark { (ph::SUN, "Thème clair") } else { (ph::MOON, "Thème sombre") };
                if icon_button(ui, icon, false, size, pal, tip).clicked() {
                    self.settings.dark = !self.settings.dark;
                    self.persist();
                }
                if platform::EDGE_SUPPORTED {
                    let (icon, tip) = if edge_mode {
                        (ph::APP_WINDOW, "Mode fenêtre")
                    } else {
                        (ph::SIDEBAR_SIMPLE, "Panneau sur le bord gauche")
                    };
                    if icon_button(ui, icon, false, size, pal, tip).clicked() {
                        self.settings.mode = if edge_mode { Mode::Window } else { Mode::Edge };
                        ui.ctx().request_repaint();
                    }
                }
            });
        });
    }
}

fn search_bar(ui: &mut Ui, query: &str, matched: usize, total: usize, width: f32, pal: &Palette) {
    egui::Frame::NONE
        .fill(pal.card)
        .stroke(Stroke::new(1.0, pal.border))
        .corner_radius(RADIUS)
        .inner_margin(egui::Margin::symmetric(12, 8))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 8.0;
                ui.label(RichText::new(ph::MAGNIFYING_GLASS).font(icon(15.0)).color(pal.muted));
                ui.label(RichText::new(query).font(regular(13.5)).color(pal.text));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    ui.label(RichText::new(format!("{matched} / {total}")).font(regular(12.5)).color(pal.muted));
                    if width >= 440.0 {
                        ui.label(RichText::new("Échap pour effacer").font(regular(11.5)).color(pal.faint));
                    }
                });
            });
        });
    ui.add_space(4.0);
}

fn banner(ui: &mut Ui, pal: &Palette) {
    let bg = theme::tint(theme::RED, pal.bg, 0.10);
    egui::Frame::NONE.fill(bg).corner_radius(RADIUS).inner_margin(egui::Margin::symmetric(12, 8)).show(ui, |ui| {
        ui.set_width(ui.available_width());
        ui.label(RichText::new("Plugin injoignable — nouvelle tentative…").font(regular(12.5)).color(pal.accent_text(theme::RED)));
    });
    ui.add_space(4.0);
}
