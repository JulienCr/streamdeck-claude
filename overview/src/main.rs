#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod cli;
mod cmd;
mod demo;
mod details;
mod edge;
mod edge_logic;
mod model;
mod net;
mod platform;
mod search;
mod settings;
mod theme;

use eframe::egui::ViewportBuilder;
use settings::Mode;

/// Parking spot for windows that must not flash before they are hidden or docked.
const OFFSCREEN: [f32; 2] = [-32000.0, -32000.0];

fn main() -> eframe::Result {
    let cli = cli::Cli::parse();
    let port = if cli.demo { cmd::DEMO_PORT } else { cmd::PORT };
    let listener = match cmd::acquire(port, cli.show.then_some("show")) {
        cmd::Acquired::Primary(l) => Some(l),
        cmd::Acquired::Forwarded => return Ok(()),
        cmd::Acquired::Unavailable => None,
    };

    // Separate id so demo runs never overwrite the real window geometry/settings.
    let app_id = if cli.demo { "claude-overview-demo" } else { "claude-overview" };
    let mut settings = settings::load(app_id);
    if let Some(mode) = cli.mode {
        settings.mode = mode;
    }
    if !platform::EDGE_SUPPORTED {
        settings.mode = Mode::Window;
    }

    let mut viewport = ViewportBuilder::default().with_title("Claude — sessions").with_min_inner_size([320.0, 300.0]);
    viewport = match settings.mode {
        Mode::Edge => viewport
            .with_inner_size([edge::PANEL_WIDTH, 600.0])
            .with_decorations(false)
            .with_taskbar(false)
            .with_always_on_top()
            .with_position(OFFSCREEN),
        Mode::Window => {
            let [x, y, w, h] = settings.window.unwrap_or([f32::NAN, f32::NAN, 420.0, 760.0]);
            let v = viewport.with_inner_size(cli.size.unwrap_or([w, h]));
            if cli.size.is_some() {
                v.with_position([40.0, 40.0])
            } else if cli.start_hidden() {
                v.with_position(OFFSCREEN)
            } else if x.is_finite() {
                v.with_position([x, y])
            } else {
                v
            }
        }
    };
    let options = eframe::NativeOptions { viewport, persist_window: false, ..Default::default() };
    eframe::run_native(
        app_id,
        options,
        Box::new(move |cc| Ok(Box::new(app::App::new(cc, cli, settings, app_id, listener)))),
    )
}
