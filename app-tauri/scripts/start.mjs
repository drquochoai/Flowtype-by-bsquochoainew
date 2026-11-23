// `npm start`: open the last release build (src-tauri/target/release/flowtype.exe) without rebuilding.
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const exe = fileURLToPath(new URL("../src-tauri/target/release/flowtype.exe", import.meta.url));
if (!existsSync(exe)) {
  console.error("Chưa có bản build. Chạy `npm run build` trước (hoặc `npm run dev` để chạy thử).");
  process.exit(1);
}
spawn(exe, process.argv.slice(2), { detached: true, stdio: "ignore" }).unref();
console.log(`Đã mở ${exe}`);
