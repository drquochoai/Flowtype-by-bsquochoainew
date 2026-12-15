// Settings → "API key AI Studio": many keys, rotated automatically by the key
// pool (src/engine/keypool.ts). Keys are stored DPAPI-encrypted by the main
// process; this view only shows the last 4 characters.

import type { FlowtypeBridge, StoredKey } from "../bridge";
import { keyPool, classify } from "../engine/keypool";
import { log } from "../engine/log";
import { tip } from "./ui";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hhmm = (t: number) => new Date(t).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });

export function keysCardHtml(): string {
  return `
  <div class="card" id="keys-card">
    <div class="card-title">API key AI Studio${tip(
      "Lấy key miễn phí tại <b>aistudio.google.com/apikey</b> rồi dán vào ô bên dưới. Mỗi dòng một key; có thể đặt tên: <code>Tài khoản A: AIza…</code><br>Thêm bao nhiêu key cũng được (tối đa 500). Khi một key hết hạn mức, ứng dụng <b>tự chuyển sang key kế tiếp</b>:<ul><li>hết lượt/phút → nghỉ, dùng lại sau 1 phút</li><li>hết lượt/ngày → chờ Google đặt lại (≈ 14–15 h giờ Việt Nam)</li><li>key sai/bị thu hồi → tự tắt khỏi vòng quay</li></ul>Key được mã hóa bằng Windows DPAPI, không bao giờ ghi vào log.",
    )} <span class="muted small" id="keys-sum"></span></div>
    <sl-textarea id="keys-add" rows="2" resize="vertical" spellcheck="false" placeholder="Dán 1 hoặc nhiều key (AIza… hoặc AQ.…), mỗi dòng một key"></sl-textarea>
    <div class="row">
      <sl-button id="keys-add-btn" variant="primary">＋ Thêm key</sl-button>
      <sl-button id="keys-check-all" data-adv>✓ Kiểm tra tất cả</sl-button>
      <span class="muted small" id="keys-msg"></span>
    </div>
    <div class="keys-wrap">
      <table class="keys" id="keys-table">
        <thead><tr><th>Bật</th><th>Tên</th><th>Key</th><th title="Số yêu cầu thành công hôm nay (theo ngày của Google)">Hôm nay</th><th>Trạng thái</th><th></th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <p class="muted small" id="key-hint"></p>
    <p class="muted small key-note">Nhiều key cùng một project dùng chung hạn mức${tip("Hạn mức của Google tính <b>theo dự án (project)</b>, không theo key: nhiều key tạo trong cùng một project dùng chung một hạn mức — muốn cộng dồn, mỗi key phải thuộc một project riêng.<br>Dùng nhiều tài khoản/dự án để vượt giới hạn miễn phí có thể trái Điều khoản của Google; bạn tự chịu trách nhiệm với cách dùng key của mình.")}</p>
  </div>`;
}

/** "label: key" / "key" lines → entries (keys validated by the main process too). */
export function parseKeyLines(text: string): { key: string; label: string }[] {
  const out: { key: string; label: string }[] = [];
  for (const line of text.split(/[\r\n]+/)) {
    const t = line.trim();
    if (!t) continue;
    const m = t.match(/([A-Za-z0-9_.-]{30,200})\s*$/);
    if (!m) continue;
    const label = t
      .slice(0, m.index)
      .replace(/[:=|,\-–\s]+$/, "")
      .trim();
    out.push({ key: m[1], label });
  }
  return out;
}

export function initKeysCard(bridge: FlowtypeBridge, onKeysChanged: () => void): { refresh(): void; load(): Promise<void> } {
  let keys: StoredKey[] = [];
  const tbody = document.querySelector<HTMLTableSectionElement>("#keys-table tbody")!;
  const msg = document.querySelector<HTMLElement>("#keys-msg")!;
  const sum = document.querySelector<HTMLElement>("#keys-sum")!;
  const say = (t: string) => (msg.textContent = t);

  const save = async (list: StoredKey[]) => {
    keys = await bridge.setKeys(list.map(({ key, label, enabled }) => ({ key, label, enabled })));
    keyPool.setKeys(keys);
    onKeysChanged();
    refresh();
  };

  async function check(k: StoredKey): Promise<boolean> {
    try {
      const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", {
        headers: { "x-goog-api-key": k.key },
        signal: AbortSignal.timeout(15000),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        keyPool.markChecked(k.id, true);
        return true;
      }
      const c = classify(res.status, json);
      keyPool.markChecked(k.id, c.kind !== "key", c.detail);
      return c.kind !== "key";
    } catch (e) {
      say(`Lỗi mạng: ${(e as Error).message}`);
      return false;
    }
  }

  function refresh(): void {
    const view = new Map(keyPool.view().map((v) => [v.id, v]));
    const now = Date.now();
    let okCount = 0;
    let today = 0;
    tbody.innerHTML = keys.length
      ? keys
          .map((k, i) => {
            const v = view.get(k.id);
            today += v?.today ?? 0;
            let status = '<span class="ok">● Sẵn sàng</span>';
            if (!k.enabled) status = '<span class="muted">Đã tắt</span>';
            else if (v?.invalid) status = `<span class="bad" title="${esc(v.invalid)}">✕ Key bị từ chối</span>`;
            else {
              okCount++;
              const cool = (v?.cooling ?? []).filter((c) => c.until > now);
              if (cool.length)
                status = cool
                  .map(
                    (c) =>
                      `<span class="${c.reason === "day" ? "bad" : "warn"}" title="${esc(c.error ?? "")}">${c.reason === "day" ? "Hết lượt ngày" : "Nghỉ"} · ${esc(c.model.replace(/^gemini-|^gemma-/, ""))} → ${hhmm(c.until)}</span>`,
                  )
                  .join("<br>");
            }
            return `<tr data-i="${i}">
              <td><sl-switch size="small" data-act="toggle" ${k.enabled ? "checked" : ""}></sl-switch></td>
              <td><sl-input size="small" class="key-label" data-act="label" value="${esc(k.label)}" placeholder="Key ${i + 1}" maxlength="60"></sl-input></td>
              <td class="mono">…${esc(k.key.slice(-4))}</td>
              <td class="num">${v?.today ?? 0}</td>
              <td class="small">${status}</td>
              <td class="acts"><sl-button size="small" data-act="check">Kiểm tra</sl-button>${v?.invalid || v?.cooling.length ? '<sl-button size="small" variant="text" data-act="reset">Dùng lại</sl-button>' : ""}<sl-button size="small" variant="text" data-act="del" title="Xóa key">✕</sl-button></td>
            </tr>`;
          })
          .join("")
      : '<tr><td colspan="6" class="muted small">Chưa có key nào — lấy key miễn phí tại aistudio.google.com/apikey rồi dán vào ô trên.</td></tr>';
    sum.textContent = keys.length ? `· ${okCount}/${keys.length} key dùng được · ${today} yêu cầu hôm nay` : "";
  }

  tbody.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    const row = btn?.closest<HTMLElement>("tr[data-i]");
    if (!btn || !row) return;
    const k = keys[Number(row.dataset.i)];
    const act = btn.dataset.act;
    if (act === "del") {
      if (!confirm(`Xóa key …${k.key.slice(-4)}${k.label ? ` (${k.label})` : ""}?`)) return;
      await save(keys.filter((x) => x !== k));
      say("Đã xóa key.");
    } else if (act === "check") {
      say("Đang kiểm tra…");
      say((await check(k)) ? `Key …${k.key.slice(-4)} hoạt động.` : `Key …${k.key.slice(-4)} bị từ chối.`);
      refresh();
    } else if (act === "reset") {
      keyPool.reactivate(k.id);
      refresh();
    }
  });
  tbody.addEventListener("sl-change", async (e) => {
    const el = e.target as HTMLInputElement; // sl-switch (checked) or sl-input (value)
    const row = el.closest<HTMLElement>("tr[data-i]");
    if (!row) return;
    const i = Number(row.dataset.i);
    const next = keys.map((k, j) => (j !== i ? k : el.dataset.act === "toggle" ? { ...k, enabled: el.checked } : { ...k, label: el.value.trim() }));
    await save(next);
  });

  document.querySelector<HTMLButtonElement>("#keys-add-btn")!.onclick = async () => {
    const ta = document.querySelector<HTMLTextAreaElement>("#keys-add")!;
    const found = parseKeyLines(ta.value);
    if (!found.length) return say("Không thấy key hợp lệ (key AI Studio dạng AIza… hoặc AQ.…).");
    const before = keys.length;
    const fresh = found.filter((f) => !keys.some((k) => k.key === f.key));
    await save([...keys, ...fresh.map((f) => ({ id: "", key: f.key, label: f.label, enabled: true }))]);
    ta.value = "";
    const added = keys.length - before;
    say(`Đã thêm ${added} key${found.length > added ? ` (${found.length - added} trùng/không hợp lệ bị bỏ qua)` : ""}. Đang kiểm tra…`);
    log.info("ui", "Thêm API key", { added, total: keys.length });
    const newOnes = keys.filter((k) => fresh.some((f) => f.key === k.key));
    let good = 0;
    for (const k of newOnes) if (await check(k)) good++;
    say(`Đã thêm ${added} key — ${good}/${newOnes.length} hoạt động.`);
    refresh();
  };

  document.querySelector<HTMLButtonElement>("#keys-check-all")!.onclick = async () => {
    const list = keys.filter((k) => k.enabled);
    let good = 0;
    let done = 0;
    const queue = [...list];
    const worker = async () => {
      for (let k = queue.shift(); k; k = queue.shift()) {
        if (await check(k)) good++;
        say(`Đang kiểm tra ${++done}/${list.length}…`);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    say(`${good}/${list.length} key hoạt động.`);
    refresh();
  };

  let pending = 0;
  keyPool.onChange(() => {
    if (pending) return;
    pending = window.setTimeout(() => {
      pending = 0;
      refresh();
    }, 500);
  });
  window.setInterval(() => {
    if (!document.querySelector<HTMLElement>('[data-page="settings"]')?.hidden) refresh();
  }, 30000);

  return {
    refresh,
    async load() {
      keys = await bridge.listKeys();
      keyPool.setKeys(keys);
      refresh();
    },
  };
}
