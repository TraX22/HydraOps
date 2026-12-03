/**
 * addon-actions.ts — buttons on an add-on's card.
 *
 * An add-on's `addon.json` can declare `actions`: a few buttons ("Sync now", "Export"), each
 * running one of the add-on's own tools with fixed arguments. The user presses it on the card,
 * HydraOps runs the tool itself (no agent, no model) and shows what it returned on the card.
 *
 *   "actions": {
 *     "sync": { "label": "Sync now", "tool": "notes_sync" },
 *     "export": { "label": "Export", "tool": "notes_export", "args": { "format": "md" },
 *                 "confirm": "This writes the whole notebook to a file." }
 *   }
 *
 * Pressing a button is the user's decision, so it is not held for approval; a tool that acts
 * or asks for approval still asks "are you sure?" on the card first (with `confirm`, in the
 * add-on's words). The arguments are the ones written in addon.json, checked against the
 * tool's own schema when it runs: nothing typed on the card reaches the tool.
 *
 * No I/O here: the manifest reader and the API ask this module what a declaration means.
 */

export interface AddonAction {
  /** The button's text. */
  label: string;
  /** One of the add-on's own tools, as its `tools` names it. */
  tool: string;
  /** The tool's arguments, fixed. */
  args?: Record<string, unknown>;
  /** What the card says before running it (always asked for a tool that acts). */
  confirm?: string;
  /** One line under the button. */
  help?: string;
}

export const ADDON_ACTION_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const ADDON_ACTIONS_LIMITS = { maxActions: 6, maxArgsChars: 2000 };

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Reads the `actions` of an `addon.json`, against the tools it declares. */
export function parseAddonActions(raw: unknown, tools: Record<string, unknown>): { actions: Record<string, AddonAction> } | { error: string } {
  if (raw === undefined) return { actions: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '"actions" must be a map of each button to the tool it runs' };
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > ADDON_ACTIONS_LIMITS.maxActions) return { error: `"actions" declares more than ${ADDON_ACTIONS_LIMITS.maxActions} buttons` };
  const actions: Record<string, AddonAction> = {};
  for (const [name, v] of entries) {
    const at = `actions.${String(name).slice(0, 40)}`;
    if (!ADDON_ACTION_NAME_RE.test(name)) return { error: `action name "${String(name).slice(0, 40)}" is not valid (lower case, digits and "_", starting with a letter)` };
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: `${at} must be an object with its "label" and "tool"` };
    const d = v as Record<string, unknown>;
    const label = str(d.label, 40);
    if (!label) return { error: `${at}.label is the button's text, and it is missing` };
    const tool = typeof d.tool === 'string' ? d.tool : '';
    if (!tool || !Object.prototype.hasOwnProperty.call(tools, tool)) return { error: `${at}.tool must be one of the add-on's own tools (its "tools")` };
    const out: AddonAction = { label, tool };
    if (d.args !== undefined) {
      if (!d.args || typeof d.args !== 'object' || Array.isArray(d.args)) return { error: `${at}.args must be an object: the tool's arguments` };
      let json = '';
      try { json = JSON.stringify(d.args); } catch { return { error: `${at}.args cannot be written as JSON` }; }
      if (json.length > ADDON_ACTIONS_LIMITS.maxArgsChars) return { error: `${at}.args is longer than ${ADDON_ACTIONS_LIMITS.maxArgsChars} characters` };
      out.args = JSON.parse(json);
    }
    const confirm = str(d.confirm, 200); if (confirm) out.confirm = confirm;
    const help = str(d.help, 200); if (help) out.help = help;
    actions[name] = out;
  }
  return { actions };
}
