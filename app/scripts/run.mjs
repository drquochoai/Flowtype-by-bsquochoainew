// Launch the desktop app from source. Strips ELECTRON_RUN_AS_NODE, which
// VS Code terminals can inherit and which turns Electron into plain Node.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const electron = createRequire(import.meta.url)("electron");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [fileURLToPath(new URL("..", import.meta.url))], {
  env,
  stdio: "inherit",
  detached: process.platform === "win32",
});
child.unref();
console.log("FlowType đã mở — tìm biểu tượng ở khay hệ thống (góc phải thanh taskbar).");
