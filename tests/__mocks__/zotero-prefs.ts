// tests/__mocks__/zotero-prefs.ts
import { vi } from "vitest";

type PrefValue = boolean | string | number;

const prefs = new Map<string, PrefValue>();

/** Zotero prefixes non-global pref names with its own branch, like Zotero.Prefs. */
function prefName(pref: string, global?: boolean): string {
  return global ? pref : `extensions.zotero.${pref}`;
}

export function createMockPrefs() {
  return {
    get: vi.fn((pref: string, global?: boolean): PrefValue | undefined =>
      prefs.get(prefName(pref, global)),
    ),
    set: vi.fn((pref: string, value: PrefValue, global?: boolean): void => {
      prefs.set(prefName(pref, global), value);
    }),
    clear: vi.fn((pref: string, global?: boolean): void => {
      prefs.delete(prefName(pref, global));
    }),
  };
}

export function clearPrefs(): void {
  prefs.clear();
}
