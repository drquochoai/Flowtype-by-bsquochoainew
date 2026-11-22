// Bounded end-to-end smoke test of the real Electron app (SMOKE mode):
//  1. loads both windows, prepares the 16 kHz audio graph,
//  2. opens a Gemini Live session (setup only),
//  3. E2E: synthesizes a spoken sentence with Windows TTS and pushes it through
//     the real engine in place of the mic → Gemini → finals → finalize,
//  4. prints a JSON report + the step-by-step log, then exits. Never left running.
// Use --no-e2e to skip step 3 (0 audio tokens).
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const electron = require("electron"); // path to electron.exe
const appDir = fileURLToPath(new URL("..", import.meta.url));
const out = join(tmpdir(), `flowtype-smoke-${process.pid}.txt`);
const wav = join(tmpdir(), `flowtype-smoke-${process.pid}.wav`);
const e2e = !process.argv.includes("--no-e2e");

if (e2e) {
  // Two sentences with a pause, so segmenting/finals are exercised too.
  const ps = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile('${wav}', $f)
$p = New-Object System.Speech.Synthesis.PromptBuilder
$p.AppendText('Hello team, this is a dictation test for FlowType.')
$p.AppendBreak([TimeSpan]::FromMilliseconds(1300))
$p.AppendText('Please confirm the meeting on Wednesday at ten thirty.')
$s.Speak($p)
$s.Dispose()`;
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
  if (r.status !== 0 || !existsSync(wav)) {
    console.error("TTS failed:", r.stderr || r.stdout);
    process.exit(2);
  }
}

const env = { ...process.env, FLOWTYPE_SMOKE: "1", FLOWTYPE_SMOKE_OUT: out };
if (e2e) env.FLOWTYPE_SMOKE_WAV = wav;
delete env.ELECTRON_RUN_AS_NODE; // set by VS Code; would make Electron act as plain Node
const child = spawn(electron, [appDir], { env, stdio: ["ignore", "ignore", "ignore"] });
const kill = setTimeout(() => child.kill(), 75000);

// FLOWTYPE_SMOKE_MOUSE=1: overlay tests with the REAL mouse (SendInput), exactly as
// a user would: drag-to-place and clicking the output-mode chips. The app writes
// `<out>.mouse` = {op:"drag"|"click", x, y, dx, dy} in physical px; we act and
// answer with `<out>.mouse.done`. Moves the cursor for a few seconds.
if (process.env.FLOWTYPE_SMOKE_MOUSE) {
  const psHead = `
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Threading;
public static class M {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, uint d, IntPtr e);
  public static void Drag(int x, int y, int dx, int dy) {
    SetProcessDPIAware(); SetCursorPos(x, y); Thread.Sleep(150);
    mouse_event(2, 0, 0, 0, IntPtr.Zero); Thread.Sleep(120);
    for (int i = 1; i <= 20; i++) { SetCursorPos(x + dx * i / 20, y + dy * i / 20); Thread.Sleep(25); }
    Thread.Sleep(200); mouse_event(4, 0, 0, 0, IntPtr.Zero);
  }
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, IntPtr e);
  public static void Key(int vk) { keybd_event((byte)vk, 0, 0, IntPtr.Zero); Thread.Sleep(40); keybd_event((byte)vk, 0, 2, IntPtr.Zero); }
  public static void Click(int x, int y) {
    SetProcessDPIAware();
    SetCursorPos(x, y); Thread.Sleep(150);
    mouse_event(2, 0, 0, 0, IntPtr.Zero); Thread.Sleep(120); mouse_event(4, 0, 0, 0, IntPtr.Zero);
  }
}
"@
`;
  const busy = { on: false };
  setInterval(() => {
    if (busy.on || !existsSync(`${out}.mouse`)) return;
    busy.on = true;
    const m = JSON.parse(readFileSync(`${out}.mouse`, "utf8"));
    rmSync(`${out}.mouse`, { force: true });
    const cmd = m.op === "drag" ? `[M]::Drag(${m.x}, ${m.y}, ${m.dx}, ${m.dy})` : m.op === "key" ? `[M]::Key(${m.vk})` : `[M]::Click(${m.x}, ${m.y})`;
    spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", psHead + cmd], { encoding: "utf8" });
    writeFileSync(`${out}.mouse.done`, "1");
    busy.on = false;
  }, 100);
}
child.on("exit", (code) => {
  clearTimeout(kill);
  rmSync(wav, { force: true });
  let line = "";
  try {
    line = readFileSync(out, "utf8");
    rmSync(out, { force: true });
  } catch {
    line = 'SMOKE_RESULT {"ok":false,"error":"no result file"}';
  }
  const res = JSON.parse(line.replace(/^SMOKE_RESULT /, ""));
  const logLines = res.log ?? [];
  delete res.log;
  console.log(JSON.stringify(res, null, 2));
  console.log("\n===== LOG =====");
  for (const l of logLines) console.log(l);
  process.exit(code ?? (res.ok ? 0 : 1));
});
