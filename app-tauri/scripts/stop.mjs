// Before building/copying: close FlowType Tauri if it runs from the file we are about to
// overwrite (Windows cannot replace a running exe → "Access is denied (os error 5)").
// Only processes started from these exact paths are closed — never the Electron build.
//   node scripts/stop.mjs            → src-tauri/target/release/flowtype.exe
//   node scripts/stop.mjs portable   → release/FlowType-Tauri-<version>-portable.exe as well
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const { version } = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const paths = [fileURLToPath(new URL("src-tauri/target/release/flowtype.exe", root))];
if (process.argv.includes("portable")) paths.push(fileURLToPath(new URL(`release/FlowType-Tauri-${version}-portable.exe`, root)));

const list = paths.map((p) => `'${p.replace(/'/g, "''")}'`).join(",");
const ps = `$want=@(${list}); Get-Process | Where-Object { $_.Path -and ($want -contains $_.Path) } | ForEach-Object { $_.Path; Stop-Process -Id $_.Id -Force; Wait-Process -Id $_.Id -Timeout 5 -ErrorAction SilentlyContinue }`;
let out = "";
try {
  out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" }).trim();
} catch (e) {
  console.warn(`(Không kiểm tra được FlowType đang chạy: ${e.message.split("\n")[0]})`);
}
for (const p of new Set(out.split(/\r?\n/).filter(Boolean))) console.log(`Đã tắt FlowType đang chạy để ghi đè: ${p}`);
