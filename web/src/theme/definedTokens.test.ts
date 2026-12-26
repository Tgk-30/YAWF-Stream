import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCENTS, accentChannels } from "./themes";

// A misspelt or never-defined custom property fails silently: the rule falls
// back to a fixed colour that ignores the theme, or the whole declaration is
// dropped. The app tour, calendar grid and phone remote all shipped that way.
function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path, ext);
    return ext.test(entry.name) && !entry.name.includes(".test.") ? [path] : [];
  });
}

/** Optional hooks: the fallback is the normal value. */
const OPTIONAL = new Set([
  "--font-display",
  "--font-mono",
  "--native-player-control-gutter-left",
  "--native-player-control-gutter-right",
]);

describe("theme tokens", () => {
  it("defines every custom property the stylesheets read", () => {
    const sheets = files("src", /\.css$/).map((path) => [
      path,
      readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""),
    ] as const);
    const defined = new Set<string>(OPTIONAL);
    for (const [, css] of sheets) {
      for (const match of css.matchAll(/(--[\w-]+)\s*:/g)) defined.add(match[1]);
    }
    for (const path of files("src", /\.tsx?$/)) {
      for (const match of readFileSync(path, "utf8").matchAll(/["'`](--[\w-]+)["'`]/g)) {
        defined.add(match[1]);
      }
    }
    const missing = sheets.flatMap(([path, css]) =>
      [...css.matchAll(/var\(\s*(--[\w-]+)/g)]
        .filter((match) => !defined.has(match[1]))
        .map((match) => `${path}: ${match[1]}`),
    );
    expect(missing).toEqual([]);
  });

  it("connects every appearance choice to something that is drawn", () => {
    // Nav surface once changed only --nav-rail-bg, which no rule read.
    const theme = readFileSync("src/theme/theme.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const everything = [...files("src", /\.css$/), ...files("src", /\.tsx?$/)]
      .map((path) => readFileSync(path, "utf8")).join("\n");
    const read = new Set([...everything.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1]));
    const dead = [...theme.matchAll(/:root((?:\[data-[\w-]+="[\w-]+"\])+)\s*\{([^}]*)\}/g)]
      .filter((match) => match[1] !== "" && /--/.test(match[2]))
      .filter((match) => ![...match[2].matchAll(/(--[\w-]+)\s*:/g)].some((name) => read.has(name[1])))
      .map((match) => match[1]);
    expect(dead).toEqual([]);
    const rail = readFileSync("src/components/NavRail.css", "utf8");
    expect(rail).toContain("background: var(--nav-rail-bg);");
  });

  it("gives each theme readable text on its accent and main buttons", () => {
    const css = readFileSync("src/theme/theme.css", "utf8");
    const block = (start: string) => {
      const from = css.indexOf(start);
      expect(from).toBeGreaterThanOrEqual(0);
      return css.slice(from, css.indexOf("\n}", from));
    };
    const rgb = (value: string) =>
      value.trim() === "#fff" ? [255, 255, 255] : (value.match(/\d+/g) ?? []).slice(0, 3).map(Number);
    const luminance = (channels: number[]) => {
      const [r, g, b] = channels.map((channel) => {
        const v = channel / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const base = block(":root {");
    const read = (source: string, name: string) =>
      new RegExp(`^\\s*${name}: ([^;]+);`, "m").exec(source)?.[1];

    // The button paints the accent, solid, under this text colour.
    const button = block(".btn-prominent {").replace(/\s+/g, " ");
    expect(button).toContain("color: var(--on-accent);");
    expect(button).toContain("background: var(--accent);");
    for (const [path, selector] of [
      ["src/components/MoodStrip.css", ".mood-curate {"],
      ["src/screens/LibraryScreens.css", ".btn-danger {"],
    ]) {
      const other = readFileSync(path, "utf8").split(`\n${selector}`)[1].split("}")[0];
      expect(other, selector).not.toMatch(/\n\s*color: (?!var\(--on-accent\))/);
    }

    for (const theme of ["", "aurora", "light", "sunset"]) {
      const source = theme === "" ? base : block(`:root[data-theme="${theme}"] {`);
      const value = (name: string) => rgb(read(source, name) ?? read(base, name) ?? "");
      const text = luminance(value("--on-accent"));
      const contrast = (channels: number[]) => {
        const colour = luminance(channels);
        return (Math.max(colour, text) + 0.05) / (Math.min(colour, text) + 0.05);
      };
      const name = theme || "midnight";
      const accents = [
        { id: "theme", stops: [value("--accent-rgb"), value("--accent-secondary-rgb")] },
        // A chosen accent replaces the theme's first two colours only.
        ...ACCENTS.filter((entry) => entry.id !== "theme").map(({ id }) => {
          const chosen = accentChannels(id, name);
          return { id, stops: [rgb(chosen?.rgb ?? ""), rgb(chosen?.secondaryRgb ?? "")] };
        }),
      ];
      expect(contrast(value("--accent")), name).toBeGreaterThan(4.5);
      // "Delete" paints the danger colour under the same text colour.
      expect(contrast(value("--danger")), `danger on ${name}`).toBeGreaterThan(4.5);
      for (const { id, stops } of accents) {
        const path = [...stops, value("--accent-tertiary-rgb")];
        for (let step = 0; step <= 40; step += 1) {
          const at = (step / 40) * 2;
          const from = Math.min(Math.floor(at), 1);
          const mix = path[from].map((c, k) => c + (path[from + 1][k] - c) * (at - from));
          expect(contrast(mix), `${id} on ${name}, step ${step}`).toBeGreaterThan(4.5);
        }
      }
    }
  });

  it("keeps light text on surfaces that stay dark in the light theme", () => {
    // The setup welcome and the desktop player's menus showed the light
    // theme's near-black text on their own dark panels.
    for (const [path, selector] of [
      ["src/components/VideoPlayer.css", ".player"],
      ["src/components/EmbeddedPlayer.css", ".embed-player"],
      ["src/components/TierOnboarding.css", ".tier-onboarding-card"],
    ]) {
      const css = readFileSync(path, "utf8");
      const from = css.indexOf(`:root[data-theme="light"] ${selector} {`);
      expect(from, selector).toBeGreaterThanOrEqual(0);
      const rule = css.slice(from, css.indexOf("}", from));
      for (const token of ["--text-primary", "--text-secondary", "--text-tertiary", "--glass-border"]) {
        expect(rule, `${selector} ${token}`).toMatch(new RegExp(`${token}: rgba\\(2[35]`));
      }
    }
    // The focus ring is mixed once on the root, so it stays the light theme's
    // dark violet unless the surface sets it again.
    for (const [path, selector] of [
      ["src/components/VideoPlayer.css", ".player"],
      ["src/components/EmbeddedPlayer.css", ".embed-player"],
      ["src/components/TierOnboarding.css", ".tier-onboarding-card"],
      ["src/components/ServerModeGate.css", ".server-gate"],
    ]) {
      const css = readFileSync(path, "utf8");
      const from = css.indexOf(`:root[data-theme="light"] ${selector} {`);
      expect(from, selector).toBeGreaterThanOrEqual(0);
      const rule = css.slice(from, css.indexOf("}", from));
      expect(rule, selector).toContain("--accent: rgb(140, 133, 250);");
      expect(rule, selector).toContain("--focus-ring-color: rgba(140, 133, 250");
      expect(rule, selector).toContain("--focus-ring: 0 0 0 2px rgba(140, 133, 250");
    }
    const tiles = readFileSync("src/components/GenreCatalogGrid.css", "utf8");
    expect(tiles).toMatch(/\.genre-tile\.has-art \.genre-tile-label \{\s*color: rgba\(255, 255, 255/);
    expect(readFileSync("src/components/ServerModeGate.css", "utf8")).toMatch(
      /\.server-gate-field input::placeholder \{\s*color: rgba\(248, 250, 252/,
    );
  });

  it("gives dialogs over a dark scrim a solid surface in the light theme", () => {
    for (const [path, selector] of [
      ["src/components/FilterSlideover.css", ".fs-panel"],
      ["src/components/HashListDialog.css", ".hl-dialog"],
      ["src/components/KeyboardShortcuts.css", ".ksh-dialog"],
      ["src/components/TrailerModal.css", ".trailer-dialog"],
      ["src/components/TraktConnectDialog.css", ".trakt-connect-dialog"],
      ["src/components/WatchlistImportDialog.css", ".wli-dialog"],
      ["src/screens/Settings.css", ".settings-reset-dialog"],
    ]) {
      const css = readFileSync(path, "utf8");
      const from = css.indexOf(`:root[data-theme="light"] ${selector} {`);
      expect(from, selector).toBeGreaterThanOrEqual(0);
      expect(css.slice(from, css.indexOf("}", from)), selector).toContain("var(--bg-2);");
    }
  });
});
