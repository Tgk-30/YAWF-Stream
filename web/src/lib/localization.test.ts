import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyDocumentLocale,
  normalizeMetadataLanguage,
  normalizeMetadataRegion,
  resolveInterfaceLocale,
  translate,
} from "./localization";

describe("localization", () => {
  it("uses a supported device locale and falls back safely", () => {
    expect(resolveInterfaceLocale("system", ["fr-CA", "en-US"])).toBe("fr");
    expect(resolveInterfaceLocale("system", ["pt-PT"])).toBe("pt-BR");
    expect(resolveInterfaceLocale("system", ["ja-JP"])).toBe("en");
    expect(resolveInterfaceLocale("ar", ["en-US"])).toBe("ar");
  });

  it("normalizes metadata language and region without throwing", () => {
    expect(normalizeMetadataLanguage("fr-fr")).toBe("fr-FR");
    expect(normalizeMetadataLanguage("not_a_locale")).toBe("en-US");
    expect(normalizeMetadataRegion("ae")).toBe("AE");
    expect(normalizeMetadataRegion("USA")).toBe("US");
  });

  afterEach(() => vi.unstubAllGlobals());

  it("keeps the mostly English page left to right when Arabic is chosen", () => {
    const root = { lang: "", dir: "" };
    vi.stubGlobal("document", { documentElement: root });
    expect(applyDocumentLocale("ar")).toBe("ar");
    expect(root).toEqual({ lang: "en", dir: "ltr" });
  });

  it("translates the navigation section headings", () => {
    expect(translate("ar", "nav.group.account", "Account")).toBe("الحساب");
    expect(translate("fr", "nav.more", "More")).toBe("Plus");
  });

  it("falls back to the caller's English copy for untranslated keys", () => {
    expect(translate("de", "nav.settings", "Settings")).toBe("Einstellungen");
    expect(translate("en", "nav.settings", "Settings")).toBe("Settings");
  });
});
