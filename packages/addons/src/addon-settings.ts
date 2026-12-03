/**
 * addon-settings.ts — the settings an add-on asks its user for, on its card.
 *
 * An add-on's `addon.json` can declare `settings`: a few fields (a folder, a city, an option
 * from a list, a number, a switch). HydraOps draws them as a form on the add-on's card with
 * its own components; no code of the add-on runs in the browser. The user's values are kept
 * by HydraOps, and the add-on's code reads them with `context.hydra.settings()`.
 *
 * A setting is not a place for a key: a key goes in `services`, to the encrypted key store,
 * and never reaches the add-on's code. A field whose name says it holds one is refused.
 *
 * No I/O here: the manifest reader, the API and `hydra` ask this module what a declaration
 * means and whether a value fits it.
 */

export type AddonSettingType = 'text' | 'number' | 'boolean' | 'select' | 'folder';

export interface AddonSetting {
  type: AddonSettingType;
  /** What the card calls it; its name when absent. */
  label?: string;
  /** One line under the field. */
  help?: string;
  /** The value before the user gives one. */
  default?: string | number | boolean;
  /** The user has to give it before the add-on can work: the card says so while it is missing. */
  required?: boolean;
  /** select: the values to choose from. */
  options?: string[];
  /** number: the range. */
  min?: number;
  max?: number;
}

export const ADDON_SETTING_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const ADDON_SETTINGS_LIMITS = { maxSettings: 12, maxText: 500, maxOptions: 20 };
const TYPES: readonly AddonSettingType[] = ['text', 'number', 'boolean', 'select', 'folder'];
/** Names that say the field would hold a key. */
const SECRET_NAME = /(^|_)(key|apikey|api_key|token|secret|password|passwd|pwd|credential|credentials|auth)(_|$)/;

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Reads the `settings` of an `addon.json`: strict on what decides behaviour, lenient on the prose. */
export function parseAddonSettings(raw: unknown): { settings: Record<string, AddonSetting> } | { error: string } {
  if (raw === undefined) return { settings: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '"settings" must be a map of each setting to its type' };
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > ADDON_SETTINGS_LIMITS.maxSettings) return { error: `"settings" declares more than ${ADDON_SETTINGS_LIMITS.maxSettings} settings` };
  const settings: Record<string, AddonSetting> = {};
  for (const [name, v] of entries) {
    const at = `settings.${String(name).slice(0, 40)}`;
    if (!ADDON_SETTING_NAME_RE.test(name)) return { error: `setting name "${String(name).slice(0, 40)}" is not valid (lower case, digits and "_", starting with a letter)` };
    if (SECRET_NAME.test(name)) return { error: `${at} looks like a key: a key goes in "services", where HydraOps keeps it encrypted and the add-on's code never holds it` };
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: `${at} must be an object with its "type"` };
    const d = v as Record<string, unknown>;
    if (!TYPES.includes(d.type as AddonSettingType)) return { error: `${at}.type must be one of: ${TYPES.join(', ')}` };
    const type = d.type as AddonSettingType;
    const out: AddonSetting = { type };
    const label = str(d.label, 60); if (label) out.label = label;
    const help = str(d.help, 200); if (help) out.help = help;
    if (d.required === true) out.required = true;
    if (type === 'select') {
      if (!Array.isArray(d.options) || !d.options.length || d.options.length > ADDON_SETTINGS_LIMITS.maxOptions) return { error: `${at}.options must list 1 to ${ADDON_SETTINGS_LIMITS.maxOptions} values` };
      const options = d.options.map((o) => str(o, 80));
      if (options.some((o) => !o) || new Set(options).size !== options.length) return { error: `${at}.options must be distinct, non-empty texts` };
      out.options = options;
    }
    if (type === 'number') {
      for (const k of ['min', 'max'] as const) {
        if (d[k] === undefined) continue;
        if (typeof d[k] !== 'number' || !Number.isFinite(d[k])) return { error: `${at}.${k} must be a number` };
        out[k] = d[k] as number;
      }
      if (out.min !== undefined && out.max !== undefined && out.min > out.max) return { error: `${at}.min is above its max` };
    }
    if (d.default !== undefined) {
      const ok = settingValue(out, d.default);
      if ('error' in ok) return { error: `${at}.default: ${ok.error}` };
      if ('value' in ok) out.default = ok.value;
    }
    settings[name] = out;
  }
  return { settings };
}

/**
 * Whether a value fits a setting, and the value as it is kept. `null` clears it (the default
 * applies again). A folder's existence is not checked here: that is the API's, which can look.
 */
export function settingValue(setting: AddonSetting, value: unknown): { value: string | number | boolean } | { cleared: true } | { error: string } {
  if (value === null || value === '') return { cleared: true };
  switch (setting.type) {
    case 'boolean':
      return typeof value === 'boolean' ? { value } : { error: 'must be true or false' };
    case 'number': {
      const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
      if (!Number.isFinite(n)) return { error: 'must be a number' };
      if (setting.min !== undefined && n < setting.min) return { error: `must be ${setting.min} or more` };
      if (setting.max !== undefined && n > setting.max) return { error: `must be ${setting.max} or less` };
      return { value: n };
    }
    case 'select':
      return typeof value === 'string' && setting.options?.includes(value) ? { value } : { error: `must be one of: ${(setting.options ?? []).join(', ')}` };
    case 'text':
    case 'folder': {
      if (typeof value !== 'string') return { error: 'must be text' };
      const t = value.trim();
      if (!t) return { cleared: true };
      if (t.length > ADDON_SETTINGS_LIMITS.maxText) return { error: `is longer than ${ADDON_SETTINGS_LIMITS.maxText} characters` };
      if (/[\u0000-\u001f\u007f]/.test(t)) return { error: 'has characters a setting cannot hold' };
      return { value: t };
    }
  }
}

/** What the add-on's code gets: each declared setting with the user's value, or its default, or null. */
export function effectiveSettings(declared: Record<string, AddonSetting>, stored: Record<string, unknown> | undefined): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [name, s] of Object.entries(declared)) {
    const v = stored && Object.prototype.hasOwnProperty.call(stored, name) ? settingValue(s, stored[name]) : null;
    out[name] = v && 'value' in v ? v.value : s.default ?? null;
  }
  return out;
}

/** The required settings that have no value yet (neither the user's nor a default). */
export function missingSettings(declared: Record<string, AddonSetting>, stored: Record<string, unknown> | undefined): string[] {
  const now = effectiveSettings(declared, stored);
  return Object.entries(declared).filter(([name, s]) => s.required && now[name] === null).map(([name]) => name);
}
