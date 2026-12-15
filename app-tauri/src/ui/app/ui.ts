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

// ---------------------------------------------------------------- info tips (ⓘ)
// Every explanation lives behind a small ⓘ icon instead of text under the
// control. Desktop (mouse): hover to read, click to pin. Touch: tap to open,
// tap elsewhere to close. Keyboard: focus shows it, Esc closes. Content is
// HTML (lists, bold, kbd) kept in an inert <template> next to the icon.

/** Markup for an ⓘ icon that explains something. `html` is trusted app markup. */
export function tip(html: string, label = "Giải thích"): string {
  return `<button type="button" class="tip" aria-label="${escAttr(label)}" tabindex="0">i<template>${html}</template></button>`;
}

/** Tip content explaining each choice of a select / radio group (pass it to tip()). */
export function tipOptions(intro: string, items: { title: string; hint: string }[], outro = ""): string {
  return `${intro ? `<p>${intro}</p>` : ""}<dl>${items.map((i) => `<dt>${i.title}</dt><dd>${i.hint}</dd>`).join("")}</dl>${outro ? `<p class="tip-foot">${outro}</p>` : ""}`;
}

let tipsInstalled = false;
export function installTips(): void {
  if (tipsInstalled) return;
  tipsInstalled = true;
  const pop = document.createElement("div");
  pop.className = "tip-pop";
  pop.setAttribute("role", "tooltip");
  pop.hidden = true;
  document.body.appendChild(pop);
  const canHover = () => matchMedia("(hover: hover) and (pointer: fine)").matches;
  let owner: HTMLElement | null = null;
  let pinned = false;
  let showT = 0;
  let hideT = 0;

  const place = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const vw = innerWidth;
    const vh = innerHeight;
    pop.style.maxWidth = `${Math.min(360, vw - 16)}px`;
    pop.style.left = "0px";
    pop.style.top = "0px";
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(8, Math.min(vw - w - 8, left));
    let top = r.bottom + 8;
    if (top + h > vh - 8 && r.top - h - 8 > 8) top = r.top - h - 8;
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(Math.max(8, top))}px`;
  };
  const show = (el: HTMLElement, pin: boolean) => {
    clearTimeout(hideT);
    const tpl = el.querySelector("template");
    if (!tpl) return;
    if (owner !== el) {
      owner?.classList.remove("open");
      pop.replaceChildren(tpl.content.cloneNode(true));
      owner = el;
    }
    pinned = pin || pinned;
    el.classList.add("open");
    el.setAttribute("aria-expanded", "true");
    pop.hidden = false;
    pop.classList.toggle("pinned", pinned);
    place(el);
  };
  const hide = () => {
    clearTimeout(showT);
    owner?.classList.remove("open");
    owner?.setAttribute("aria-expanded", "false");
    owner = null;
    pinned = false;
    pop.hidden = true;
  };
  const tipOf = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>(".tip") : null);

  document.addEventListener(
    "click",
    (e) => {
      const el = tipOf(e.target);
      if (el) {
        // never let the click reach a label / switch row / radio around the icon
        e.preventDefault();
        e.stopPropagation();
        if (owner === el && (pinned || !canHover())) hide();
        else show(el, true);
        return;
      }
      if (owner && !pop.contains(e.target as Node)) hide();
    },
    true,
  );
  document.addEventListener("mouseover", (e) => {
    if (!canHover()) return;
    const el = tipOf(e.target);
    if (el) {
      clearTimeout(hideT);
      if (owner !== el && !pinned) {
        clearTimeout(showT);
        showT = window.setTimeout(() => show(el, false), 120);
      }
    } else if (pop.contains(e.target as Node)) clearTimeout(hideT);
  });
  document.addEventListener("mouseout", (e) => {
    if (!canHover() || pinned) return;
    const from = tipOf(e.target) ?? (pop.contains(e.target as Node) ? pop : null);
    if (!from) return;
    const to = e.relatedTarget as Node | null;
    if (to && (pop.contains(to) || (owner && owner.contains(to)))) return;
    clearTimeout(showT);
    hideT = window.setTimeout(hide, 220);
  });
  document.addEventListener("focusin", (e) => {
    const el = tipOf(e.target);
    if (el && !pinned && e.target instanceof HTMLElement && e.target.matches(":focus-visible")) show(el, false);
  });
  document.addEventListener("focusout", (e) => {
    if (tipOf(e.target) && !pinned) hide();
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && owner) {
        e.stopPropagation();
        hide();
      }
    },
    true,
  );
  for (const ev of ["resize", "scroll"]) window.addEventListener(ev, () => owner && !pop.hidden && place(owner), true);
}
