//! Single-instance lock and command channel: one `show\n` line over a loopback TCP port.
use eframe::egui;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

pub const PORT: u16 = 53978;
/// Demo runs must not talk to (or evict) the resident instance.
pub const DEMO_PORT: u16 = 53988;

pub enum Acquired {
    Primary(TcpListener),
    /// Another instance holds the port; the startup command was handed over.
    Forwarded,
    /// The port is taken by something that does not answer: run without a command channel.
    Unavailable,
}

pub fn acquire(port: u16, startup_command: Option<&str>) -> Acquired {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    if let Ok(listener) = TcpListener::bind(addr) {
        return Acquired::Primary(listener);
    }
    match TcpStream::connect_timeout(&addr, Duration::from_millis(500)) {
        Ok(mut stream) => {
            if let Some(cmd) = startup_command {
                let _ = stream.write_all(format!("{cmd}\n").as_bytes());
            }
            Acquired::Forwarded
        }
        Err(_) => Acquired::Unavailable,
    }
}

#[derive(Default)]
pub struct Inbox {
    pub show: AtomicBool,
}

pub fn serve(listener: TcpListener, inbox: Arc<Inbox>, ctx: egui::Context) {
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
            let mut line = String::new();
            let _ = BufReader::new(stream.take(64)).read_line(&mut line);
            if line.trim() == "show" {
                inbox.show.store(true, Ordering::Release);
                ctx.request_repaint();
            }
        }
    });
}
