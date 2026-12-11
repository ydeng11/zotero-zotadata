import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PreferencesManager } from "@/ui/PreferencesManager";

interface PaneControl {
  value: string;
  checked: boolean;
}

interface SettingsPane {
  control(id: string): PaneControl;
  save(): void;
}

const addonData = { id: "zotadata@zotero.org", version: "1.0.0", rootURI: "" };

/** Runs the settings pane's own script against the test Zotero.Prefs. */
function openSettingsPane(): SettingsPane {
  const markup = readFileSync(
    resolve(process.cwd(), "addon/content/options.xhtml"),
    "utf8",
  );
  const script = markup.match(/<!\[CDATA\[([\s\S]*?)\]\]>/)?.[1] ?? "";
  const controls = new Map<string, PaneControl>();
  const control = (id: string): PaneControl => {
    const existing = controls.get(id) ?? { value: "", checked: false };
    controls.set(id, existing);
    return existing;
  };
  const pane = new Function(
    "Zotero",
    "document",
    "window",
    `${script}\nreturn ZotadataPreferences;`,
  )(Zotero, { getElementById: control }, {}) as {
    init(): void;
    save(): boolean;
  };
  pane.init();
  return { control, save: () => void pane.save() };
}

describe("PreferencesManager", () => {
  it("reads defaults when nothing is saved", () => {
    const prefs = new PreferencesManager(addonData);

    expect(prefs.isGoogleBooksEnabled()).toBe(true);
    expect(prefs.isSciHubEnabled()).toBe(false);
    expect(prefs.getGoogleBooksApiKey()).toBe("");
  });

  it("reads what the settings pane saved", () => {
    const pane = openSettingsPane();
    expect(pane.control("googlebooks-enabled-checkbox").checked).toBe(true);
    expect(pane.control("scihub-enabled-checkbox").checked).toBe(false);

    pane.control("googlebooks-enabled-checkbox").checked = false;
    pane.control("scihub-enabled-checkbox").checked = true;
    pane.control("googlebooks-key-textbox").value = "books-key";
    pane.control("email-textbox").value = "me@example.org";
    pane.control("core-api-key-textbox").value = "core-key";
    pane.save();

    const prefs = new PreferencesManager(addonData);
    expect(prefs.isGoogleBooksEnabled()).toBe(false);
    expect(prefs.isSciHubEnabled()).toBe(true);
    expect(prefs.getGoogleBooksApiKey()).toBe("books-key");
    expect(prefs.getPreference("email", "")).toBe("me@example.org");
    expect(prefs.getPreference("coreApiKey", "")).toBe("core-key");

    const reopened = openSettingsPane();
    expect(reopened.control("googlebooks-enabled-checkbox").checked).toBe(
      false,
    );
    expect(reopened.control("scihub-enabled-checkbox").checked).toBe(true);
  });

  it("moves values saved by older versions onto the plugin's pref branch", async () => {
    // Older versions saved without Zotero's `global` flag, so Zotero stored
    // them under extensions.zotero.extensions.zotero.zotadata.*.
    Zotero.Prefs.set(
      "extensions.zotero.zotadata.api.googlebooks.enabled",
      false,
    );
    Zotero.Prefs.set("extensions.zotero.zotadata.email", "old@example.org");

    await new PreferencesManager(addonData).init();

    const prefs = new PreferencesManager(addonData);
    expect(prefs.isGoogleBooksEnabled()).toBe(false);
    expect(prefs.getPreference("email", "")).toBe("old@example.org");
    expect(
      Zotero.Prefs.get("extensions.zotero.zotadata.api.googlebooks.enabled"),
    ).toBeUndefined();

    const pane = openSettingsPane();
    pane.control("googlebooks-enabled-checkbox").checked = true;
    pane.save();
    await new PreferencesManager(addonData).init();

    expect(prefs.isGoogleBooksEnabled()).toBe(true);
  });
});
