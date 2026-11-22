// One UI kit for the whole app: Shoelace web components (MIT, shoelace.style),
// dark theme, mapped to FlowType's colour tokens in app.css. Every form
// control (select, input, textarea, switch, checkbox, radio, range, tabs,
// buttons, dialogs, alerts, progress) comes from here so all pages look and
// behave the same — no hand-made dropdowns.
//
// Only the components below are bundled (cherry-picked). The "system" icons
// Shoelace uses (select chevron, checkbox tick, close ×) are inline SVG, so
// the app works offline and needs no icon assets.

import "@shoelace-style/shoelace/dist/themes/dark.css";
import "@shoelace-style/shoelace/dist/components/alert/alert.js";
import "@shoelace-style/shoelace/dist/components/badge/badge.js";
import "@shoelace-style/shoelace/dist/components/button/button.js";
import "@shoelace-style/shoelace/dist/components/checkbox/checkbox.js";
import "@shoelace-style/shoelace/dist/components/dialog/dialog.js";
import "@shoelace-style/shoelace/dist/components/divider/divider.js";
import "@shoelace-style/shoelace/dist/components/input/input.js";
import "@shoelace-style/shoelace/dist/components/option/option.js";
import "@shoelace-style/shoelace/dist/components/progress-bar/progress-bar.js";
import "@shoelace-style/shoelace/dist/components/radio/radio.js";
import "@shoelace-style/shoelace/dist/components/radio-group/radio-group.js";
import "@shoelace-style/shoelace/dist/components/radio-button/radio-button.js";
import "@shoelace-style/shoelace/dist/components/details/details.js";
import "@shoelace-style/shoelace/dist/components/range/range.js";
import "@shoelace-style/shoelace/dist/components/select/select.js";
import "@shoelace-style/shoelace/dist/components/switch/switch.js";
import "@shoelace-style/shoelace/dist/components/tab/tab.js";
import "@shoelace-style/shoelace/dist/components/tab-group/tab-group.js";
import "@shoelace-style/shoelace/dist/components/tab-panel/tab-panel.js";
import "@shoelace-style/shoelace/dist/components/textarea/textarea.js";
import "@shoelace-style/shoelace/dist/components/tooltip/tooltip.js";

document.documentElement.classList.add("sl-theme-dark");

/** Elements whose value is a boolean "checked". */
const CHECKABLE = new Set(["SL-SWITCH", "SL-CHECKBOX"]);

export function isCheckable(el: Element): boolean {
  return CHECKABLE.has(el.tagName) || (el instanceof HTMLInputElement && el.type === "checkbox");
}

/** Write a config value into any control (skips a text field the user is typing in). */
export function writeValue(el: HTMLElement, v: unknown): void {
  if (isCheckable(el)) (el as unknown as { checked: boolean }).checked = !!v;
  else if (Array.isArray(v)) (el as unknown as { value: string[] }).value = [...v]; // <sl-select multiple>
  else if (document.activeElement !== el) (el as unknown as { value: string }).value = String(v ?? "");
}

/** Read a control's value; data-type="number" | "bool" convert. */
export function readValue(el: HTMLElement): unknown {
  if (isCheckable(el)) return (el as unknown as { checked: boolean }).checked;
  const raw = (el as unknown as { value: unknown }).value;
  if (Array.isArray(raw)) return [...raw];
  const v = String((el as unknown as { value: unknown }).value ?? "");
  if (el.dataset.type === "number") return Number(v);
  if (el.dataset.type === "bool") return v === "true";
  return v;
}

/** Committed-change listener for native and Shoelace controls. */
export function onChange(el: Element, cb: (e: Event) => void): void {
  el.addEventListener(el.tagName.startsWith("SL-") ? "sl-change" : "change", cb);
}

/** Live (every keystroke / drag) listener. */
export function onInput(el: Element, cb: (e: Event) => void): void {
  el.addEventListener(el.tagName.startsWith("SL-") ? "sl-input" : "input", cb);
}

const escAttr = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Option markup for <sl-select>. Shoelace option values may not contain
 * spaces, so values are encoded with encodeValue()/decodeValue().
 */
export function optionsHtml(items: { value: string; label: string; group?: string }[]): string {
  let group: string | undefined;
  let html = "";
  for (const it of items) {
    if (it.group !== undefined && it.group !== group) {
      if (group !== undefined) html += "<sl-divider></sl-divider>";
      html += `<small class="opt-group">${escAttr(it.group)}</small>`;
      group = it.group;
    }
    html += `<sl-option value="${escAttr(encodeValue(it.value))}">${escAttr(it.label)}</sl-option>`;
  }
  return html;
}
export const encodeValue = (v: string) => v.replace(/ /g, "␣");
export const decodeValue = (v: string) => v.replace(/␣/g, " ");

/** A Shoelace button created from code (lists, tables). */
export function button(label: string, opts: { variant?: "primary" | "default" | "text" | "danger" | "neutral"; size?: "small" | "medium"; title?: string } = {}): HTMLElement {
  const b = document.createElement("sl-button");
  b.setAttribute("variant", opts.variant ?? "default");
  b.setAttribute("size", opts.size ?? "small");
  if (opts.title) b.title = opts.title;
  b.textContent = label;
  return b;
}

/** Disable/enable a native or Shoelace button. */
export function setDisabled(el: Element, on: boolean): void {
  (el as unknown as { disabled: boolean }).disabled = on;
}
