use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Default, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Window,
    Edge,
}

pub const CONTEXT_WINDOWS: [(u64, &str); 2] = [(200_000, "200 k"), (1_000_000, "1 M")];

fn default_context_window() -> u64 {
    1_000_000
}

#[derive(Serialize, Deserialize, Clone, Copy)]
pub struct Settings {
    pub dark: bool,
    pub pinned: bool,
    #[serde(default)]
    pub mode: Mode,
    /// Window-mode geometry in logical points: x, y, width, height.
    #[serde(default)]
    pub window: Option<[f32; 4]>,
    /// Token budget the context ring is measured against.
    #[serde(default = "default_context_window")]
    pub context_window: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self { dark: false, pinned: false, mode: Mode::default(), window: None, context_window: default_context_window() }
    }
}

fn path(app_id: &str) -> Option<PathBuf> {
    eframe::storage_dir(app_id).map(|d| d.join("settings.json"))
}

pub fn load(app_id: &str) -> Settings {
    path(app_id)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(app_id: &str, settings: &Settings) {
    let Some(p) = path(app_id) else { return };
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(json) = serde_json::to_string_pretty(settings) {
        let _ = std::fs::write(p, json);
    }
}
