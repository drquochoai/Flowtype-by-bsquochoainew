"use strict";
// FFmpeg integration (main process). Not bundled with the app (size): we use
// an ffmpeg.exe the user already has (settings path → app's own copy → PATH),
// and otherwise download the official gyan.dev "essentials" build on request
// into %APPDATA%\FlowType\bin.
//
// Media pipeline used by the "Âm thanh & Video → Chữ" page:
//   probe(file)                 → duration, has audio / video, codec text
//   extractPcm(file, out)       → 16 kHz mono s16le raw file (any length, streamed by ffmpeg)
//   encodeChunk(pcm, s, d, out) → Ogg/Opus 24 kbps mono piece for the AI (≈ 180 KB/min)

const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");

const DOWNLOAD_URL = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";

function exists(p) {
  try {
    return !!p && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function run(exe, args, { timeoutMs = 0, onStderr } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true });
    let err = "";
    let out = "";
    let timer = null;
    if (timeoutMs) timer = setTimeout(() => p.kill(), timeoutMs);
    p.stdout.on("data", (d) => (out += d.toString()));
    p.stderr.on("data", (d) => {
      const s = d.toString();
      err += s;
      if (err.length > 200000) err = err.slice(-100000);
      if (onStderr) onStderr(s);
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err, proc: p });
    });
  });
}

function whereFfmpeg() {
  return new Promise((resolve) => {
    execFile("where.exe", ["ffmpeg"], { windowsHide: true }, (e, stdout) => {
      const first = !e && String(stdout).split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      resolve(first || null);
    });
  });
}

/** Find a working ffmpeg: explicit path → app-managed copy → PATH. */
async function locate(customPath, binDir) {
  const candidates = [customPath, path.join(binDir, "ffmpeg.exe"), await whereFfmpeg()].filter(Boolean);
  for (const exe of candidates) {
    if (!exists(exe)) continue;
    try {
      const r = await run(exe, ["-hide_banner", "-version"], { timeoutMs: 8000 });
      const m = r.out.match(/ffmpeg version (\S+)/);
      if (r.code === 0 && m) {
        return { ok: true, path: exe, version: m[1], managed: exe.startsWith(binDir), source: exe === customPath ? "custom" : exe.startsWith(binDir) ? "app" : "path" };
      }
    } catch {
      /* try the next one */
    }
  }
  return { ok: false };
}

function httpGet(url, onResponse, redirects = 5) {
  const req = https.get(url, { headers: { "user-agent": "FlowType-ffmpeg-setup" } }, (res) => {
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
      res.resume();
      return httpGet(new URL(res.headers.location, url).toString(), onResponse, redirects - 1);
    }
    onResponse(null, res);
  });
  req.on("error", (e) => onResponse(e));
  return req;
}

/** Download + unzip the essentials build; keeps only ffmpeg.exe (+ ffprobe.exe). */
function download(binDir, onProgress) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(binDir, { recursive: true });
    const zip = path.join(binDir, "ffmpeg-download.zip");
    const out = fs.createWriteStream(zip);
    httpGet(DOWNLOAD_URL, (err, res) => {
      if (err) return reject(err);
      if (res.statusCode !== 200) return reject(new Error(`Tải FFmpeg lỗi HTTP ${res.statusCode}`));
      const total = Number(res.headers["content-length"]) || 0;
      let got = 0;
      let last = 0;
      res.on("data", (d) => {
        got += d.length;
        const now = Date.now();
        if (now - last > 250) {
          last = now;
          onProgress({ phase: "download", got, total });
        }
      });
      res.pipe(out);
      out.on("finish", async () => {
        onProgress({ phase: "extract", got, total });
        const dest = path.join(binDir, "unzip");
        try {
          fs.rmSync(dest, { recursive: true, force: true });
          const ps = `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`;
          const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { timeoutMs: 300000 });
          if (r.code !== 0) throw new Error(`Giải nén lỗi: ${r.err.slice(-300)}`);
          const found = [];
          const walk = (d) => {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
              const p = path.join(d, e.name);
              if (e.isDirectory()) walk(p);
              else if (/^(ffmpeg|ffprobe)\.exe$/i.test(e.name)) found.push(p);
            }
          };
          walk(dest);
          if (!found.some((p) => /ffmpeg\.exe$/i.test(p))) throw new Error("Không thấy ffmpeg.exe trong gói tải về");
          for (const p of found) fs.copyFileSync(p, path.join(binDir, path.basename(p).toLowerCase()));
          resolve(path.join(binDir, "ffmpeg.exe"));
        } catch (e) {
          reject(e);
        } finally {
          fs.rmSync(dest, { recursive: true, force: true });
          fs.rmSync(zip, { force: true });
        }
      });
      out.on("error", reject);
    });
  });
}

function parseTime(s) {
  const m = String(s).match(/(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

/** Duration + streams from ffmpeg's banner (no ffprobe needed). */
async function probe(exe, file) {
  const r = await run(exe, ["-hide_banner", "-i", file], { timeoutMs: 30000 });
  const dur = r.err.match(/Duration:\s*(\d+:\d+:\d+(?:\.\d+)?)/);
  const audio = r.err.match(/Stream #[^\n]*Audio:\s*([^\n]*)/);
  const video = r.err.match(/Stream #[^\n]*Video:\s*([^\n,]*)/);
  if (!audio) {
    const why = /Invalid data|could not find codec|No such file/i.test(r.err) ? "File không đọc được hoặc không phải âm thanh/video." : "File không có luồng âm thanh.";
    throw new Error(why);
  }
  return {
    durationSec: dur ? parseTime(dur[1]) : 0,
    audio: audio[1].split(",").slice(0, 3).join(",").trim(),
    video: video ? video[1].trim() : null,
  };
}

/** Whole file → 16 kHz mono s16le. Progress from ffmpeg's "time=" lines. */
function extractPcm(exe, file, outFile, durationSec, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, ["-hide_banner", "-nostdin", "-y", "-i", file, "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", "-f", "s16le", outFile], {
      windowsHide: true,
    });
    let tail = "";
    const kill = () => p.kill();
    signal?.addEventListener("abort", kill, { once: true });
    p.stderr.on("data", (d) => {
      const s = d.toString();
      tail = (tail + s).slice(-4000);
      const m = s.match(/time=(\d+:\d+:\d+(?:\.\d+)?)/);
      if (m && durationSec > 0) onProgress(Math.min(1, parseTime(m[1]) / durationSec));
    });
    p.on("error", reject);
    p.on("close", (code) => {
      signal?.removeEventListener("abort", kill);
      if (signal?.aborted) return reject(new Error("Đã hủy"));
      if (code !== 0) return reject(new Error(`FFmpeg lỗi (${code}): ${tail.split("\n").filter(Boolean).slice(-2).join(" ")}`));
      resolve(fs.statSync(outFile).size / 2);
    });
  });
}

/** A [startSec, startSec+durSec) piece of the raw PCM → Ogg/Opus (FLAC if the build lacks libopus). */
async function encodeChunk(exe, pcmFile, startSec, durSec, outBase) {
  const input = ["-hide_banner", "-nostdin", "-y", "-f", "s16le", "-ar", "16000", "-ac", "1", "-ss", String(startSec), "-t", String(durSec), "-i", pcmFile];
  let out = `${outBase}.ogg`;
  let r = await run(exe, [...input, "-c:a", "libopus", "-b:a", "24k", "-application", "voip", out], { timeoutMs: 300000 });
  if (r.code === 0) return { file: out, mime: "audio/ogg" };
  out = `${outBase}.flac`;
  r = await run(exe, [...input, "-c:a", "flac", out], { timeoutMs: 300000 });
  if (r.code === 0) return { file: out, mime: "audio/flac" };
  throw new Error(`FFmpeg không mã hóa được đoạn âm thanh: ${r.err.split("\n").filter(Boolean).slice(-1)[0] || r.code}`);
}

module.exports = { locate, download, probe, extractPcm, encodeChunk, DOWNLOAD_URL };
