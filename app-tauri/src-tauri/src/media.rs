// FFmpeg + media files (port of electron/ffmpeg.cjs (branch electron) and the media:* handlers).
// ffmpeg.exe is not bundled: custom path → app copy (%APPDATA%\…\bin) → PATH, or
// downloaded on request (gyan.dev essentials build, via Windows' curl.exe + tar.exe).

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const DOWNLOAD_URL: &str = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
const NO_WINDOW: u32 = 0x0800_0000;

fn cmd(exe: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut c = Command::new(exe);
    c.creation_flags(NO_WINDOW).stdin(Stdio::null());
    c
}

/// Run to completion with a timeout; returns (exit ok, stdout, stderr).
fn run(mut c: Command, timeout: Duration) -> Result<(bool, String, String), String> {
    let mut child = c.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let mut so = child.stdout.take().unwrap();
    let mut se = child.stderr.take().unwrap();
    let to = std::thread::spawn(move || {
        let mut v = vec![];
        let _ = so.read_to_end(&mut v);
        v
    });
    let te = std::thread::spawn(move || {
        let mut v = vec![];
        let _ = se.read_to_end(&mut v);
        v
    });
    let t0 = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break Some(s);
        }
        if t0.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(30));
    };
    let out = String::from_utf8_lossy(&to.join().unwrap_or_default()).into_owned();
    let err = String::from_utf8_lossy(&te.join().unwrap_or_default()).into_owned();
    Ok((status.map(|s| s.success()).unwrap_or(false), out, err))
}

fn is_file(p: &Path) -> bool {
    p.is_file()
}

fn where_ffmpeg() -> Option<PathBuf> {
    let mut c = cmd("where.exe");
    c.arg("ffmpeg");
    let (ok, out, _) = run(c, Duration::from_secs(8)).ok()?;
    if !ok {
        return None;
    }
    out.lines().map(|s| s.trim()).find(|s| !s.is_empty()).map(PathBuf::from)
}

/// Find a working ffmpeg: explicit path → app-managed copy → PATH.
pub fn locate(custom: &str, bin: &Path) -> Value {
    let mut cands: Vec<(PathBuf, &str)> = vec![];
    if !custom.trim().is_empty() {
        cands.push((PathBuf::from(custom.trim()), "custom"));
    }
    cands.push((bin.join("ffmpeg.exe"), "app"));
    if let Some(p) = where_ffmpeg() {
        cands.push((p, "path"));
    }
    for (exe, source) in cands {
        if !is_file(&exe) {
            continue;
        }
        let mut c = cmd(&exe);
        c.args(["-hide_banner", "-version"]);
        if let Ok((true, out, _)) = run(c, Duration::from_secs(8)) {
            if let Some(v) = out.split_whitespace().skip_while(|w| *w != "version").nth(1) {
                return json!({ "ok": true, "path": exe, "version": v, "managed": source == "app", "source": source });
            }
        }
    }
    json!({ "ok": false })
}

fn parse_time(s: &str) -> f64 {
    let mut it = s.split(':');
    let (Some(h), Some(m), Some(sec)) = (it.next(), it.next(), it.next()) else { return 0.0 };
    let sec: String = sec.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    h.trim().parse::<f64>().unwrap_or(0.0) * 3600.0 + m.parse::<f64>().unwrap_or(0.0) * 60.0 + sec.parse::<f64>().unwrap_or(0.0)
}

fn after<'a>(text: &'a str, pat: &str) -> Option<&'a str> {
    text.find(pat).map(|i| &text[i + pat.len()..])
}

/// Download + unzip the essentials build; keeps only ffmpeg.exe (+ ffprobe.exe).
pub fn download(bin: &Path, progress: impl Fn(Value)) -> Result<PathBuf, String> {
    fs::create_dir_all(bin).map_err(|e| e.to_string())?;
    let zip = bin.join("ffmpeg-download.zip");
    let _ = fs::remove_file(&zip);
    // size for the progress bar (last Content-Length after redirects)
    let mut head = cmd("curl.exe");
    head.args(["-sIL", "--max-time", "20", DOWNLOAD_URL]);
    let total: u64 = run(head, Duration::from_secs(25))
        .ok()
        .map(|(_, out, _)| {
            out.lines()
                .filter_map(|l| l.to_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<u64>().unwrap_or(0)))
                .last()
                .unwrap_or(0)
        })
        .unwrap_or(0);
    let mut c = cmd("curl.exe");
    c.args(["-fsSL", "--retry", "2", "-o"]).arg(&zip).arg(DOWNLOAD_URL).stdout(Stdio::null()).stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|e| format!("Không chạy được curl.exe: {e}"))?;
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break s;
        }
        let got = fs::metadata(&zip).map(|m| m.len()).unwrap_or(0);
        progress(json!({ "phase": "download", "got": got, "total": total }));
        std::thread::sleep(Duration::from_millis(250));
    };
    if !status.success() {
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut err);
        }
        let _ = fs::remove_file(&zip);
        return Err(format!("Tải FFmpeg lỗi: {}", err.trim()));
    }
    let got = fs::metadata(&zip).map(|m| m.len()).unwrap_or(0);
    progress(json!({ "phase": "extract", "got": got, "total": total }));
    let dest = bin.join("unzip");
    let _ = fs::remove_dir_all(&dest);
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    let result = (|| {
        let mut t = cmd("tar.exe");
        t.arg("-xf").arg(&zip).arg("-C").arg(&dest);
        let (ok, _, err) = run(t, Duration::from_secs(300))?;
        if !ok {
            return Err(format!("Giải nén lỗi: {}", err.chars().rev().take(300).collect::<String>().chars().rev().collect::<String>()));
        }
        let mut found = vec![];
        let mut stack = vec![dest.clone()];
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(&d).map_err(|e| e.to_string())?.flatten() {
                let p = e.path();
                if p.is_dir() {
                    stack.push(p);
                } else if let Some(n) = p.file_name().and_then(|n| n.to_str()) {
                    let n = n.to_lowercase();
                    if n == "ffmpeg.exe" || n == "ffprobe.exe" {
                        found.push((p.clone(), n));
                    }
                }
            }
        }
        if !found.iter().any(|(_, n)| n == "ffmpeg.exe") {
            return Err("Không thấy ffmpeg.exe trong gói tải về".to_string());
        }
        for (p, n) in found {
            fs::copy(&p, bin.join(n)).map_err(|e| e.to_string())?;
        }
        Ok(bin.join("ffmpeg.exe"))
    })();
    let _ = fs::remove_dir_all(&dest);
    let _ = fs::remove_file(&zip);
    result
}

/// Duration + streams from ffmpeg's banner (no ffprobe needed).
pub fn probe(exe: &Path, file: &str) -> Result<Value, String> {
    let mut c = cmd(exe);
    c.args(["-hide_banner", "-i", file]);
    let (_, _, err) = run(c, Duration::from_secs(30))?;
    let dur = after(&err, "Duration:").map(|s| parse_time(s.trim_start())).unwrap_or(0.0);
    let line_after = |pat: &str| -> Option<String> {
        err.lines().find(|l| l.contains("Stream #") && l.contains(pat)).and_then(|l| after(l, pat)).map(|s| s.trim().to_string())
    };
    let Some(audio) = line_after("Audio:") else {
        let low = err.to_lowercase();
        let why = if low.contains("invalid data") || low.contains("could not find codec") || low.contains("no such file") {
            "File không đọc được hoặc không phải âm thanh/video."
        } else {
            "File không có luồng âm thanh."
        };
        return Err(why.into());
    };
    let video = line_after("Video:").map(|v| v.split(',').next().unwrap_or("").trim().to_string());
    Ok(json!({
        "durationSec": dur,
        "audio": audio.split(',').take(3).collect::<Vec<_>>().join(",").trim(),
        "video": video,
    }))
}

// ------------------------------------------------------------------ jobs
struct Job {
    dir: PathBuf,
    pcm: PathBuf,
    samples: u64,
    child: Arc<Mutex<Option<Child>>>,
}

fn jobs() -> std::sync::MutexGuard<'static, HashMap<String, Job>> {
    static J: OnceLock<Mutex<HashMap<String, Job>>> = OnceLock::new();
    J.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap_or_else(|e| e.into_inner())
}

pub fn root() -> PathBuf {
    std::env::temp_dir().join("FlowType-media")
}

pub fn release(id: &str) {
    if let Some(j) = jobs().remove(id) {
        if let Some(mut c) = j.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = c.kill();
        }
        let dir = j.dir;
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            let _ = fs::remove_dir_all(dir);
        });
    }
}

pub fn release_all() {
    let ids: Vec<String> = jobs().keys().cloned().collect();
    for id in ids {
        release(&id);
    }
}

/// Whole file → 16 kHz mono s16le. Progress from ffmpeg's "time=" lines.
pub fn prepare(exe: &Path, file: &str, duration: f64, progress: impl Fn(&str, f64)) -> Result<Value, String> {
    release_all(); // one media job at a time
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let id = format!("{:x}{:04x}", now.as_millis(), now.subsec_nanos() & 0xffff);
    let dir = root().join(&id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let pcm = dir.join("audio.pcm");
    let mut c = cmd(exe);
    c.args(["-hide_banner", "-nostdin", "-y", "-i", file, "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", "-f", "s16le"])
        .arg(&pcm)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    let mut se = child.stderr.take().unwrap();
    let slot = Arc::new(Mutex::new(Some(child)));
    jobs().insert(id.clone(), Job { dir: dir.clone(), pcm: pcm.clone(), samples: 0, child: slot.clone() });
    let mut tail = String::new();
    let mut buf = [0u8; 4096];
    loop {
        let n = se.read(&mut buf).unwrap_or(0);
        if n == 0 {
            break;
        }
        let s = String::from_utf8_lossy(&buf[..n]).into_owned();
        if let Some(t) = s.rfind("time=").map(|i| &s[i + 5..]) {
            if duration > 0.0 {
                progress(&id, (parse_time(t) / duration).min(1.0));
            }
        }
        tail.push_str(&s);
        if tail.len() > 8000 {
            tail = tail[tail.len() - 4000..].to_string();
        }
    }
    let status = {
        let mut g = slot.lock().unwrap_or_else(|e| e.into_inner());
        match g.as_mut() {
            Some(c) => c.wait().ok(),
            None => None, // killed by release()
        }
    };
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let Some(status) = status else {
        release(&id);
        return Err("Đã hủy".into());
    };
    if !status.success() {
        release(&id);
        let last: Vec<&str> = tail.lines().filter(|l| !l.trim().is_empty()).collect();
        return Err(format!("FFmpeg lỗi ({}): {}", status.code().unwrap_or(-1), last[last.len().saturating_sub(2)..].join(" ")));
    }
    let samples = fs::metadata(&pcm).map(|m| m.len() / 2).unwrap_or(0);
    match jobs().get_mut(&id) {
        Some(j) => j.samples = samples,
        None => return Err("Đã hủy".into()),
    }
    Ok(json!({ "id": id, "samples": samples }))
}

pub fn read(id: &str, offset: u64, count: u64) -> Result<Vec<u8>, String> {
    let (pcm, samples) = {
        let j = jobs();
        let j = j.get(id).ok_or("Phiên xử lý file đã đóng")?;
        (j.pcm.clone(), j.samples)
    };
    let n = count.min(samples.saturating_sub(offset));
    let mut buf = vec![0u8; (n * 2) as usize];
    if n > 0 {
        use std::io::{Seek, SeekFrom};
        let mut f = fs::File::open(&pcm).map_err(|e| e.to_string())?;
        f.seek(SeekFrom::Start(offset * 2)).map_err(|e| e.to_string())?;
        f.read_exact(&mut buf).map_err(|e| e.to_string())?;
    }
    Ok(buf)
}

/// A [start, start+dur) piece of the raw PCM → Ogg/Opus (FLAC if the build lacks libopus).
pub fn chunk(exe: &Path, id: &str, start: f64, dur: f64, index: u64) -> Result<Vec<u8>, String> {
    let (pcm, dir) = {
        let j = jobs();
        let j = j.get(id).ok_or("Phiên xử lý file đã đóng")?;
        (j.pcm.clone(), j.dir.clone())
    };
    let input = |c: &mut Command| {
        c.args(["-hide_banner", "-nostdin", "-y", "-f", "s16le", "-ar", "16000", "-ac", "1", "-ss", &start.to_string(), "-t", &dur.to_string(), "-i"]).arg(&pcm);
    };
    let ogg = dir.join(format!("part-{index}.ogg"));
    let mut c = cmd(exe);
    input(&mut c);
    c.args(["-c:a", "libopus", "-b:a", "24k", "-application", "voip"]).arg(&ogg);
    let (ok, _, _) = run(c, Duration::from_secs(300))?;
    let out = if ok {
        ogg
    } else {
        let flac = dir.join(format!("part-{index}.flac"));
        let mut c = cmd(exe);
        input(&mut c);
        c.args(["-c:a", "flac"]).arg(&flac);
        let (ok, _, err) = run(c, Duration::from_secs(300))?;
        if !ok {
            return Err(format!("FFmpeg không mã hóa được đoạn âm thanh: {}", err.lines().filter(|l| !l.trim().is_empty()).last().unwrap_or("")));
        }
        flac
    };
    let data = fs::read(&out).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&out);
    Ok(data)
}
