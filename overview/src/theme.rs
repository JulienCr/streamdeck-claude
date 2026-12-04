use eframe::egui::{self, Color32, FontData, FontDefinitions, FontFamily, FontId};

pub const CLAUDE_ORANGE: Color32 = Color32::from_rgb(0xD9, 0x77, 0x57);
pub const GREEN: Color32 = Color32::from_rgb(0x22, 0xC5, 0x5E);
pub const RED: Color32 = Color32::from_rgb(0xEF, 0x44, 0x44);

pub fn bold_family() -> FontFamily {
    FontFamily::Name("bold".into())
}

pub fn icon_family() -> FontFamily {
    FontFamily::Name("icons".into())
}

pub fn icon(size: f32) -> FontId {
    FontId::new(size, icon_family())
}

pub fn bold(size: f32) -> FontId {
    FontId::new(size, bold_family())
}

pub fn regular(size: f32) -> FontId {
    FontId::new(size, FontFamily::Proportional)
}

pub fn install_fonts(ctx: &egui::Context) {
    let mut fonts = FontDefinitions::default();
    fonts.font_data.insert(
        "inter".into(),
        FontData::from_static(include_bytes!("../assets/Inter-Regular.ttf")).into(),
    );
    fonts.font_data.insert(
        "inter-bold".into(),
        FontData::from_static(include_bytes!("../assets/Inter-SemiBold.ttf")).into(),
    );
    fonts
        .families
        .get_mut(&FontFamily::Proportional)
        .unwrap()
        .insert(0, "inter".into());
    // Icons live in their own family: Inter owns some of the same private-use codepoints.
    fonts.font_data.insert(
        "phosphor".into(),
        FontData::from_static(egui_phosphor::bytes::regular::FONT).into(),
    );
    fonts.families.insert(icon_family(), vec!["phosphor".into()]);
    let mut bold = vec!["inter-bold".to_string()];
    bold.extend(fonts.families[&FontFamily::Proportional].iter().cloned());
    fonts.families.insert(bold_family(), bold);
    ctx.set_fonts(fonts);
}

#[derive(Clone, Copy)]
pub struct Palette {
    pub dark: bool,
    pub bg: Color32,
    pub card: Color32,
    pub card_hover: Color32,
    pub border: Color32,
    pub text: Color32,
    pub muted: Color32,
    pub faint: Color32,
    pub chip_neutral: Color32,
}

impl Palette {
    pub fn new(dark: bool) -> Self {
        if dark {
            Self {
                dark,
                bg: Color32::from_rgb(0x16, 0x17, 0x1A),
                card: Color32::from_rgb(0x1E, 0x1F, 0x23),
                card_hover: Color32::from_rgb(0x26, 0x27, 0x2C),
                border: Color32::from_rgb(0x2F, 0x31, 0x37),
                text: Color32::from_rgb(0xF3, 0xF4, 0xF6),
                muted: Color32::from_rgb(0x9C, 0xA0, 0xAB),
                faint: Color32::from_rgb(0x6B, 0x6F, 0x7A),
                chip_neutral: Color32::from_rgb(0x32, 0x34, 0x3B),
            }
        } else {
            Self {
                dark,
                bg: Color32::WHITE,
                card: Color32::from_rgb(0xF8, 0xF8, 0xF9),
                card_hover: Color32::from_rgb(0xF0, 0xF1, 0xF3),
                border: Color32::from_rgb(0xE5, 0xE7, 0xEB),
                text: Color32::from_rgb(0x11, 0x13, 0x18),
                muted: Color32::from_rgb(0x5F, 0x65, 0x73),
                faint: Color32::from_rgb(0x9A, 0xA0, 0xAC),
                chip_neutral: Color32::from_rgb(0xE8, 0xE9, 0xEC),
            }
        }
    }

    pub fn apply(&self, ctx: &egui::Context) {
        let mut v = if self.dark { egui::Visuals::dark() } else { egui::Visuals::light() };
        v.panel_fill = self.bg;
        v.window_fill = self.bg;
        ctx.set_visuals(v);
        ctx.all_styles_mut(|s| s.interaction.selectable_labels = false);
    }

    /// Accent colour readable as text on its own tinted background.
    pub fn accent_text(&self, accent: Color32) -> Color32 {
        mix(accent, if self.dark { Color32::WHITE } else { Color32::BLACK }, if self.dark { 0.25 } else { 0.38 })
    }
}

pub fn mix(a: Color32, b: Color32, t: f32) -> Color32 {
    let f = |x: u8, y: u8| (x as f32 + (y as f32 - x as f32) * t).round() as u8;
    Color32::from_rgb(f(a.r(), b.r()), f(a.g(), b.g()), f(a.b(), b.b()))
}

/// `accent` at `alpha` (0..1) over an opaque background.
pub fn tint(accent: Color32, over: Color32, alpha: f32) -> Color32 {
    mix(over, accent, alpha)
}

pub fn parse_hex(hex: &str) -> Color32 {
    let h = hex.trim_start_matches('#');
    if h.len() == 6 {
        if let Ok(n) = u32::from_str_radix(h, 16) {
            return Color32::from_rgb((n >> 16) as u8, (n >> 8) as u8, n as u8);
        }
    }
    Color32::from_rgb(0x9C, 0xA3, 0xAF)
}
