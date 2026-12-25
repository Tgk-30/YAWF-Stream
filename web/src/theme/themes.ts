// Selectable themes / skins.
//
// Each theme is a complete set of CSS-variable overrides applied to the document
// root via a `data-theme` attribute. The base values live in theme.css (the
// Aurora-glass dark default); a `[data-theme="…"]` block there retunes accent +
// background + glass tints for each alternative skin. This module is the pure
// SOURCE OF TRUTH for the theme list (ids, labels, swatch colors) plus the
// apply/persist logic - all unit-tested without a DOM.
//
// Adding a theme = add an entry here + a matching `[data-theme="id"]` block in
// theme.css. The default ("midnight") intentionally has NO override block so it
// renders from the root token set.

/** A selectable theme. `swatch*` drive the Settings preview card (no DOM read
 * needed to render the picker). */
export interface ThemeDef {
  id: string;
  label: string;
  description: string;
  /** Whether the OS color-scheme hint should be light (affects form controls). */
  light: boolean;
  /** Preview swatch: background gradient stops + accent dot. */
  swatchBg: [string, string];
  swatchAccent: string;
}

export interface AccentDef {
  id: string;
  label: string;
  color: string;
  rgb: string;
  secondaryColor: string;
  secondaryRgb: string;
  /** Deeper version for a light theme, where the pastel is unreadable as text
   * or under white labels. */
  light?: { rgb: string; secondaryRgb: string };
}

/** The shipped themes. Order = display order in the picker. */
export const THEMES: ThemeDef[] = [
  {
    id: "aurora",
    label: "Aurora",
    description: "Violet glass with a brighter cinematic glow.",
    light: false,
    swatchBg: ["#0d0f1a", "#171729"],
    swatchAccent: "rgb(140,133,250)",
  },
  {
    id: "light",
    label: "Daybreak",
    description: "Bright frosted glass for daylight.",
    light: true,
    swatchBg: ["#eef1f8", "#dfe4f2"],
    swatchAccent: "rgb(99,91,232)",
  },
  {
    id: "midnight",
    label: "Midnight",
    description: "Neutral blue-black with restrained depth.",
    light: false,
    swatchBg: ["#06070a", "#0c0d12"],
    swatchAccent: "rgb(120,176,224)",
  },
  {
    id: "sunset",
    label: "Sunset",
    description: "Warm amber-and-rose aurora.",
    light: false,
    swatchBg: ["#1c1014", "#241419"],
    swatchAccent: "rgb(250,138,92)",
  },
];

export const ACCENTS: AccentDef[] = [
  {
    id: "theme", label: "Theme", color: "var(--accent)", rgb: "",
    secondaryColor: "var(--accent-secondary)", secondaryRgb: "",
  },
  {
    id: "violet", label: "Violet", color: "rgb(140, 133, 250)", rgb: "140, 133, 250",
    secondaryColor: "rgb(92, 189, 250)", secondaryRgb: "92, 189, 250",
    light: { rgb: "82, 73, 208", secondaryRgb: "0, 104, 158" },
  },
  {
    id: "cyan", label: "Cyan", color: "rgb(92, 189, 250)", rgb: "92, 189, 250",
    secondaryColor: "rgb(140, 133, 250)", secondaryRgb: "140, 133, 250",
    light: { rgb: "0, 104, 158", secondaryRgb: "82, 73, 208" },
  },
  {
    id: "rose", label: "Rose", color: "rgb(250, 117, 189)", rgb: "250, 117, 189",
    secondaryColor: "rgb(250, 184, 92)", secondaryRgb: "250, 184, 92",
    light: { rgb: "184, 30, 110", secondaryRgb: "140, 84, 8" },
  },
  {
    id: "green", label: "Green", color: "rgb(92, 217, 140)", rgb: "92, 217, 140",
    secondaryColor: "rgb(92, 189, 250)", secondaryRgb: "92, 189, 250",
    light: { rgb: "20, 112, 64", secondaryRgb: "0, 104, 158" },
  },
  {
    id: "amber", label: "Amber", color: "rgb(250, 184, 92)", rgb: "250, 184, 92",
    secondaryColor: "rgb(250, 117, 189)", secondaryRgb: "250, 117, 189",
    light: { rgb: "140, 84, 8", secondaryRgb: "184, 30, 110" },
  },
];

export function accentById(id: string | null | undefined): AccentDef {
  return ACCENTS.find((accent) => accent.id === id) ?? ACCENTS[0];
}

/** The accent channels to paint for a theme, or null when the theme's own
 * accent applies. Pure. */
export function accentChannels(
  accentId: string | null | undefined,
  themeId: string | null | undefined,
): { rgb: string; secondaryRgb: string } | null {
  const accent = accentById(accentId);
  if (accent.id === "theme") return null;
  return themeById(themeId).light && accent.light != null
    ? accent.light
    : { rgb: accent.rgb, secondaryRgb: accent.secondaryRgb };
}

/** The default theme id for new profiles. */
export const DEFAULT_THEME_ID = "midnight";

/** Whether `id` names a shipped theme. Pure. */
export function isValidThemeId(id: string | null | undefined): id is string {
  return id != null && THEMES.some((t) => t.id === id);
}

/** Resolve a raw stored value to a valid theme id, falling back to the default
 * for unknown/empty input. Pure. */
export function resolveThemeId(id: string | null | undefined): string {
  return isValidThemeId(id) ? id : DEFAULT_THEME_ID;
}

/** Look up a theme def by id (or the default). Pure. */
export function themeById(id: string | null | undefined): ThemeDef {
  return THEMES.find((t) => t.id === resolveThemeId(id)) ?? THEMES[0];
}

/** Apply a theme to a document root by setting `data-theme` (and the
 * `color-scheme` hint so native form controls match). The default theme removes
 * the attribute so the base theme.css values apply unchanged. DOM side effect
 * only - the id resolution is the pure `resolveThemeId`. Accepts any
 * `Element & { style }`-ish root so tests can pass a stub. */
export function applyTheme(
  id: string | null | undefined,
  root: {
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
    style: { setProperty(prop: string, value: string): void };
  },
): string {
  const resolved = resolveThemeId(id);
  const def = themeById(resolved);
  if (resolved === DEFAULT_THEME_ID) {
    root.removeAttribute("data-theme");
  } else {
    root.setAttribute("data-theme", resolved);
  }
  root.style.setProperty("color-scheme", def.light ? "light" : "dark");
  return resolved;
}
