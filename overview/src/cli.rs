use crate::settings::Mode;

pub struct Cli {
    pub demo: bool,
    pub dark: bool,
    pub offline: bool,
    pub show: bool,
    pub background: bool,
    pub mode: Option<Mode>,
    /// `--size=WxH` pins the initial size and skips persisted geometry (screenshots).
    pub size: Option<[f32; 2]>,
}

impl Cli {
    pub fn parse() -> Self {
        let args: Vec<String> = std::env::args().collect();
        let has = |flag: &str| args.iter().any(|a| a == flag);
        Self {
            demo: has("--demo"),
            dark: has("--dark"),
            offline: has("--offline"),
            show: has("--show"),
            background: has("--background"),
            mode: args.iter().find_map(|a| match a.strip_prefix("--mode=")? {
                "edge" => Some(Mode::Edge),
                "window" => Some(Mode::Window),
                _ => None,
            }),
            size: args.iter().find_map(|a| {
                let (w, h) = a.strip_prefix("--size=")?.split_once('x')?;
                Some([w.parse::<f32>().ok()?, h.parse::<f32>().ok()?])
            }),
        }
    }

    /// Hidden at startup unless `--show` says otherwise.
    pub fn start_hidden(&self) -> bool {
        self.background && !self.show
    }

    /// A resident instance hides on close instead of exiting.
    pub fn resident(&self) -> bool {
        self.background || self.show
    }
}
