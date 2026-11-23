// `npm run portable`: copy the release exe to release/FlowType-Tauri-<version>-portable.exe.
// (Tauri has no "portable" target: the exe already contains the UI, so the copy IS the portable app.)
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const { version } = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const exe = fileURLToPath(new URL("src-tauri/target/release/flowtype.exe", root));
if (!existsSync(exe)) {
  console.error("Không thấy src-tauri/target/release/flowtype.exe — build trước đã.");
  process.exit(1);
}
const outDir = fileURLToPath(new URL("release/", root));
mkdirSync(outDir, { recursive: true });
const out = `${outDir}FlowType-Tauri-${version}-portable.exe`;
try {
  copyFileSync(exe, out);
} catch (e) {
  console.error(`Không chép được (file portable đang mở?): ${e.message}`);
  process.exit(1);
}
console.log(`✓ ${out} (${(statSync(out).size / 1048576).toFixed(1)} MB)`);
