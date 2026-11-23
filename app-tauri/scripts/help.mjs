// `npm run help`: prints what every npm script does (descriptions live in package.json → "//").
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const docs = pkg["//"] ?? {};
const names = Object.keys(pkg.scripts ?? {});
const w = Math.max(...names.map((n) => n.length));
console.log(`\n${pkg.name} ${pkg.version} — các lệnh (npm run <tên>):\n`);
for (const n of names) console.log(`  ${n.padEnd(w)}  ${docs[n] ?? ""}`);
console.log("");
