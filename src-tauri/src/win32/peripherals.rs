//! Battery of the wireless mouse (Rapoo) and headset (MCHOSE X9), read from their USB receivers.
//!
//! * Rapoo, receiver 24AE:14A1 (24AE:46A1 while the mouse is on its cable): the vendor collection
//!   FF00:0002 pushes report `07` by itself every ~3 s; byte 7 is 1 on battery / 2 charging, byte 8 the
//!   level. Only listened to: nothing is written to the mouse.
//! * MCHOSE X9, 3837:6045: on usage page FF90, `55 65 01` asks for the battery and the reply is
//!   `55 65 level status` (2 on battery, 3 charging, 4 full, 26 asleep), the request MCHOSE HUB sends.
//!   The headset also pushes that reply by itself when its state changes.

use std::ffi::{CStr, CString};
use std::sync::{Mutex, MutexGuard, Once};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use hidapi::{HidApi, HidDevice};
use serde::Serialize;

const RAPOO: u16 = 0x24AE;
const RAPOO_PIDS: [u16; 2] = [0x14A1, 0x46A1];
const MCHOSE: u16 = 0x3837;
const X9: u16 = 0x6045;

const SCAN_EVERY: Duration = Duration::from_secs(10);
const ASK_EVERY: Duration = Duration::from_secs(60);
/// MCHOSE HUB gives up after 1 s; no reply after this means the headset is off or asleep.
const REPLY_WITHIN: Duration = Duration::from_secs(3);
/// The mouse reports every ~3 s while awake.
const MOUSE_SILENT: Duration = Duration::from_secs(20);
const TICK: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Charge {
    Battery,
    Charging,
    Full,
    Asleep,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Peripheral {
    /// "mouse" | "headset"
    pub id: &'static str,
    pub name: &'static str,
    /// Last level read, kept while the device sleeps.
    pub percent: Option<u8>,
    pub charge: Charge,
    /// Unix ms of the last level read.
    pub read_at: Option<u64>,
    /// The maker's app, when installed.
    pub app: Option<String>,
}

pub fn decode_rapoo(r: &[u8]) -> Option<(u8, Charge)> {
    if r.len() < 9 || r[0] != 0x07 || !(1..=100).contains(&r[8]) {
        return None;
    }
    let charge = match r[7] {
        1 => Charge::Battery,
        2 => Charge::Charging,
        _ => return None,
    };
    Some((r[8], charge))
}

/// `None` level: the headset answered that it sleeps.
pub fn decode_mchose(r: &[u8]) -> Option<(Option<u8>, Charge)> {
    if r.len() < 4 || r[0] != 0x55 || r[1] != 0x65 {
        return None;
    }
    let charge = match r[3] {
        2 => Charge::Battery,
        3 => Charge::Charging,
        4 => Charge::Full,
        26 => return Some((None, Charge::Asleep)),
        _ => return None,
    };
    (r[2] <= 100).then_some((Some(r[2]), charge))
}

fn battery_request() -> [u8; 64] {
    let mut req = [0u8; 64];
    req[..3].copy_from_slice(&[0x55, 0x65, 0x01]);
    req
}

struct Slot {
    present: bool,
    percent: Option<u8>,
    charge: Charge,
    read_at: Option<u64>,
    heard: Option<Instant>,
}

impl Slot {
    const fn new() -> Self {
        Slot { present: false, percent: None, charge: Charge::Battery, read_at: None, heard: None }
    }
}

const MOUSE: usize = 0;
const HEADSET: usize = 1;
static SLOTS: Mutex<[Slot; 2]> = Mutex::new([Slot::new(), Slot::new()]);
static START: Once = Once::new();

fn slots() -> MutexGuard<'static, [Slot; 2]> {
    SLOTS.lock().unwrap_or_else(|e| e.into_inner())
}

/// What the receivers plugged in right now report; the first call starts the reader thread.
pub fn status() -> Vec<Peripheral> {
    START.call_once(|| {
        std::thread::Builder::new().name("peripherals".into()).spawn(run).ok();
    });
    let s = slots();
    let mut out = Vec::new();
    if shown(&s[MOUSE]) {
        out.push(view(&s[MOUSE], "mouse", "Rapoo", app("A HUB", "A HUB.exe")));
    }
    if shown(&s[HEADSET]) {
        out.push(view(&s[HEADSET], "headset", "MCHOSE X9", app("MCHOSE HUB", "MCHOSE HUB.exe")));
    }
    out
}

fn shown(s: &Slot) -> bool {
    s.present && (s.percent.is_some() || s.charge == Charge::Asleep)
}

fn view(s: &Slot, id: &'static str, name: &'static str, app: Option<String>) -> Peripheral {
    Peripheral { id, name, percent: s.percent, charge: s.charge, read_at: s.read_at, app }
}

fn app(dir: &str, exe: &str) -> Option<String> {
    let path = std::path::Path::new(&std::env::var_os("ProgramFiles")?).join(dir).join(exe);
    path.is_file().then(|| path.to_string_lossy().into_owned())
}

fn record(i: usize, percent: Option<u8>, charge: Charge) {
    let mut s = slots();
    if percent.is_some() {
        s[i].percent = percent;
        s[i].read_at = SystemTime::now().duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as u64);
    }
    s[i].charge = charge;
    s[i].heard = Some(Instant::now());
}

struct Open {
    path: CString,
    dev: HidDevice,
}

fn open(api: &HidApi, path: &CStr) -> Option<Open> {
    let dev = api.open_path(path).ok()?;
    dev.set_blocking_mode(false).ok()?;
    Some(Open { path: path.to_owned(), dev })
}

/// Hands every queued input report to `on`; false once the device is gone.
fn drain(dev: &HidDevice, buf: &mut [u8], mut on: impl FnMut(&[u8])) -> bool {
    loop {
        match dev.read(buf) {
            Ok(0) => return true,
            Ok(n) => on(&buf[..n]),
            Err(_) => return false,
        }
    }
}

fn run() {
    let Ok(mut api) = HidApi::new() else { return };
    let mut mice: Vec<Open> = Vec::new();
    let mut headset: Option<Open> = None;
    let mut next_scan = Instant::now();
    let mut next_ask = Instant::now();
    let mut asked: Option<Instant> = None;
    let mut buf = [0u8; 65];
    loop {
        let now = Instant::now();
        if now >= next_scan {
            next_scan = now + SCAN_EVERY;
            if scan(&mut api, &mut mice, &mut headset) {
                next_ask = now;
            }
        }

        mice.retain(|m| drain(&m.dev, &mut buf, |r| {
            if let Some((level, charge)) = decode_rapoo(r) {
                record(MOUSE, Some(level), charge);
            }
        }));
        {
            let mut s = slots();
            if s[MOUSE].present && s[MOUSE].heard.is_some_and(|t| t.elapsed() > MOUSE_SILENT) {
                s[MOUSE].charge = Charge::Asleep;
            }
        }

        if let Some(h) = &headset {
            let mut alive = drain(&h.dev, &mut buf, |r| {
                if let Some((level, charge)) = decode_mchose(r) {
                    record(HEADSET, level, charge);
                    asked = None;
                }
            });
            if alive && now >= next_ask {
                next_ask = now + ASK_EVERY;
                alive = h.dev.write(&battery_request()).is_ok();
                asked.get_or_insert(now);
            }
            if asked.is_some_and(|t| now.duration_since(t) > REPLY_WITHIN) {
                asked = None;
                slots()[HEADSET].charge = Charge::Asleep;
            }
            if !alive {
                headset = None;
                asked = None;
            }
        }
        std::thread::sleep(TICK);
    }
}

/// Re-lists the receivers and opens the collections not open yet; true when the headset was (re)opened.
fn scan(api: &mut HidApi, mice: &mut Vec<Open>, headset: &mut Option<Open>) -> bool {
    let _ = api.reset_devices();
    for pid in RAPOO_PIDS {
        let _ = api.add_devices(RAPOO, pid);
    }
    let _ = api.add_devices(MCHOSE, X9);

    let mouse_paths: Vec<&CStr> = api
        .device_list()
        .filter(|d| d.vendor_id() == RAPOO && RAPOO_PIDS.contains(&d.product_id()) && d.usage_page() == 0xFF00 && d.usage() == 0x0002)
        .map(|d| d.path())
        .collect();
    mice.retain(|m| mouse_paths.contains(&m.path.as_c_str()));
    for path in &mouse_paths {
        if !mice.iter().any(|m| m.path.as_c_str() == *path) {
            mice.extend(open(api, path));
        }
    }

    let head_path = api.device_list().find(|d| d.vendor_id() == MCHOSE && d.product_id() == X9 && d.usage_page() == 0xFF90).map(|d| d.path());
    let mut reopened = false;
    if head_path != headset.as_ref().map(|h| h.path.as_c_str()) {
        *headset = head_path.and_then(|p| open(api, p));
        reopened = headset.is_some();
    }

    let mut s = slots();
    let mouse_now = !mouse_paths.is_empty();
    if mouse_now && !s[MOUSE].present {
        s[MOUSE].heard = Some(Instant::now());
    }
    s[MOUSE].present = mouse_now;
    s[HEADSET].present = head_path.is_some();
    reopened
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rapoo_frame_captured_on_battery() {
        let r = [0x07, 0x20, 0x02, 0x40, 0x06, 0x40, 0x06, 0x01, 0x62, 0x00, 0x03, 0x84, 0x00, 0xA1, 0x46, 0x10, 0x02, 0x02, 0xBA];
        assert_eq!(decode_rapoo(&r), Some((98, Charge::Battery)));
    }

    #[test]
    fn rapoo_charging_and_rejected_frames() {
        let mut r = [0x07, 0x20, 0x02, 0x40, 0x06, 0x40, 0x06, 0x02, 0x37, 0x00];
        assert_eq!(decode_rapoo(&r), Some((55, Charge::Charging)));
        r[7] = 0;
        assert_eq!(decode_rapoo(&r), None, "unknown charge byte");
        r[7] = 1;
        r[8] = 0;
        assert_eq!(decode_rapoo(&r), None, "level 0 is a placeholder after plugging in");
        r[8] = 101;
        assert_eq!(decode_rapoo(&r), None);
        r[8] = 50;
        r[0] = 0xBB;
        assert_eq!(decode_rapoo(&r), None, "another report");
        assert_eq!(decode_rapoo(&[0x07, 0x20, 0x02]), None, "short frame");
        assert_eq!(decode_rapoo(&[]), None);
    }

    #[test]
    fn mchose_reply_captured_on_battery() {
        assert_eq!(decode_mchose(&[0x55, 0x65, 100, 2, 0, 0]), Some((Some(100), Charge::Battery)));
    }

    #[test]
    fn mchose_states_and_rejected_replies() {
        assert_eq!(decode_mchose(&[0x55, 0x65, 37, 3]), Some((Some(37), Charge::Charging)));
        assert_eq!(decode_mchose(&[0x55, 0x65, 100, 4]), Some((Some(100), Charge::Full)));
        assert_eq!(decode_mchose(&[0x55, 0x65, 0, 26]), Some((None, Charge::Asleep)));
        assert_eq!(decode_mchose(&[0x55, 0x65, 150, 2]), None, "level out of range");
        assert_eq!(decode_mchose(&[0x55, 0x65, 50, 9]), None, "unknown status");
        assert_eq!(decode_mchose(&[0x55, 0x11, 2, 0]), None, "audio-mode reply on the same report");
        assert_eq!(decode_mchose(&[0x55, 0x65, 50]), None, "short reply");
    }

    #[test]
    fn a_device_shows_once_read_or_known_asleep() {
        let mut s = Slot::new();
        assert!(!shown(&s), "no receiver");
        s.present = true;
        assert!(!shown(&s), "receiver plugged in, nothing heard yet: not asleep, just unknown");
        s.charge = Charge::Asleep;
        assert!(shown(&s), "silent past the delay");
        s.percent = Some(97);
        s.charge = Charge::Battery;
        assert!(shown(&s));
    }

    /// Against the receivers plugged in here: `cargo test --lib live_receivers -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_receivers() {
        for _ in 0..12 {
            std::thread::sleep(Duration::from_secs(1));
            println!("{:?}", status());
        }
    }

    #[test]
    fn battery_request_is_the_hub_command() {
        let req = battery_request();
        assert_eq!(req.len(), 64);
        assert_eq!(&req[..3], &[0x55, 0x65, 0x01]);
        assert!(req[3..].iter().all(|&b| b == 0));
    }
}
