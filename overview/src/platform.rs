//! Thin Win32 layer for the edge panel. All coordinates are physical pixels
//! (winit makes the process per-monitor DPI aware before any of this runs).

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Px {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Px {
    pub fn width(&self) -> i32 {
        self.right - self.left
    }
}

#[derive(Clone, Copy, Debug)]
pub struct MonitorGeom {
    pub bounds: Px,
    pub work: Px,
    pub dpi: u32,
}

impl MonitorGeom {
    pub fn to_px(&self, logical: f32) -> i32 {
        (logical * self.dpi as f32 / 96.0).round() as i32
    }
}

pub use imp::*;

#[cfg(windows)]
mod imp {
    use super::{MonitorGeom, Px};
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
    use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, GetWindowRect, SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    use winit::platform::windows::WindowExtWindows;
    use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};

    pub const EDGE_SUPPORTED: bool = true;

    pub fn cursor_pos() -> Option<(i32, i32)> {
        let mut p = POINT { x: 0, y: 0 };
        (unsafe { GetCursorPos(&mut p) } != 0).then_some((p.x, p.y))
    }

    pub fn left_button_down() -> bool {
        (unsafe { GetAsyncKeyState(VK_LBUTTON as i32) } as u16 & 0x8000) != 0
    }

    unsafe extern "system" fn collect(mon: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> i32 {
        let out = &mut *(data as *mut Vec<MonitorGeom>);
        let mut info: MONITORINFO = zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(mon, &mut info) != 0 {
            let (mut dx, mut dy) = (96u32, 96u32);
            if GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &mut dx, &mut dy) != 0 || dx == 0 {
                dx = 96;
            }
            let px = |r: RECT| Px { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
            out.push(MonitorGeom { bounds: px(info.rcMonitor), work: px(info.rcWork), dpi: dx });
        }
        1
    }

    /// The monitor with the smallest left coordinate (ties: the topmost).
    pub fn leftmost_monitor() -> Option<MonitorGeom> {
        let mut all: Vec<MonitorGeom> = Vec::new();
        unsafe {
            EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(collect), &mut all as *mut _ as LPARAM);
        }
        all.into_iter().min_by_key(|m| (m.bounds.left, m.bounds.top))
    }

    pub fn hwnd(frame: &eframe::Frame) -> Option<isize> {
        let window = frame.winit_window()?;
        match window.window_handle().ok()?.as_raw() {
            RawWindowHandle::Win32(h) => Some(h.hwnd.get()),
            _ => None,
        }
    }

    pub fn window_rect(hwnd: isize) -> Option<Px> {
        let mut r: RECT = unsafe { zeroed() };
        (unsafe { GetWindowRect(hwnd as HWND, &mut r) } != 0)
            .then_some(Px { left: r.left, top: r.top, right: r.right, bottom: r.bottom })
    }

    /// Moves/resizes without activating, skipping the call when nothing differs.
    pub fn place(hwnd: isize, r: Px) {
        let Some(cur) = window_rect(hwnd) else { return };
        let (w, h) = (r.width(), r.bottom - r.top);
        let mut flags = SWP_NOACTIVATE;
        if cur.width() == w && cur.bottom - cur.top == h {
            flags |= SWP_NOSIZE;
        }
        if cur.left == r.left && cur.top == r.top {
            flags |= SWP_NOMOVE;
        }
        if flags == SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOMOVE {
            return;
        }
        unsafe { SetWindowPos(hwnd as HWND, HWND_TOPMOST, r.left, r.top, w, h, flags) };
    }

    pub fn set_skip_taskbar(frame: &eframe::Frame, skip: bool) {
        if let Some(w) = frame.winit_window() {
            w.set_skip_taskbar(skip);
        }
    }

    /// Local-time offset from UTC (DST included) at the given instant.
    pub fn local_offset_secs(utc_secs: i64) -> i64 {
        use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
        use windows_sys::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTime};
        // FILETIME counts 100 ns ticks since 1601-01-01.
        let ticks = ((utc_secs + 11_644_473_600).max(0) as u64) * 10_000_000;
        let utc = FILETIME { dwLowDateTime: ticks as u32, dwHighDateTime: (ticks >> 32) as u32 };
        unsafe {
            let (mut st, mut local): (SYSTEMTIME, SYSTEMTIME) = (zeroed(), zeroed());
            let mut out: FILETIME = zeroed();
            if FileTimeToSystemTime(&utc, &mut st) == 0
                || SystemTimeToTzSpecificLocalTime(std::ptr::null(), &st, &mut local) == 0
                || SystemTimeToFileTime(&local, &mut out) == 0
            {
                return 0;
            }
            let local_ticks = ((out.dwHighDateTime as u64) << 32) | out.dwLowDateTime as u64;
            (local_ticks as i64 - ticks as i64) / 10_000_000
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{MonitorGeom, Px};

    pub const EDGE_SUPPORTED: bool = false;
    pub fn cursor_pos() -> Option<(i32, i32)> {
        None
    }
    pub fn left_button_down() -> bool {
        false
    }
    pub fn leftmost_monitor() -> Option<MonitorGeom> {
        None
    }
    pub fn hwnd(_: &eframe::Frame) -> Option<isize> {
        None
    }
    pub fn window_rect(_: isize) -> Option<Px> {
        None
    }
    pub fn place(_: isize, _: Px) {}
    pub fn set_skip_taskbar(_: &eframe::Frame, _: bool) {}
    /// No timezone source without Win32: dates render in UTC.
    pub fn local_offset_secs(_: i64) -> i64 {
        0
    }
}
