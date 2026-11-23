// Output / translation languages (AI edit "output language" and subtitle translation).
// `prompt` is the name given to the model (English names are the most reliable
// across Gemini and Gemma); `label` is what the user sees.

// Shared with the main process (tray menu) → data lives in src-tauri/langs.json.
import LANG_DATA from "../../../src-tauri/langs.json";

export interface Lang {
  code: string;
  label: string;
  /** compact native name for the overlay chips / tray */
  short: string;
  prompt: string;
  rtl?: boolean;
}

export const LANGS: Lang[] = LANG_DATA;

/** "keep" = answer in the language that was spoken (no translation). */
export const KEEP = "keep";

export function findLang(code: string | undefined | null): Lang | undefined {
  return LANGS.find((l) => l.code === code);
}

/** Old configs stored the language name ("Tiếng Việt", "English"…) — map to a code. */
export function langCode(v: string | undefined | null, fallback = "vi"): string {
  const s = String(v ?? "").trim();
  if (!s) return fallback;
  if (findLang(s) || s === KEEP) return s;
  const low = s.toLowerCase();
  const hit = LANGS.find((l) => l.label.toLowerCase().startsWith(low) || l.prompt.toLowerCase().includes(low));
  return hit?.code ?? fallback;
}
