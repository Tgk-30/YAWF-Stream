import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tvCss = readFileSync("src/components/TVMode.css", "utf8");
const firstRunCss = readFileSync("src/components/FirstRunWizard.css", "utf8");

function ruleFrom(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (match == null) throw new Error(`Missing CSS rule for ${selector}`);
  return match[1];
}

function rule(selector: string): string {
  return ruleFrom(tvCss, selector);
}

describe("TV header clearance", () => {
  it("puts shell actions in regular TV grid cells before route controls", () => {
    const content = rule('html[data-tv-mode="true"] .app-content');
    expect(content).toContain("display: grid;");
    expect(content).toContain('"tv-search tv-profile"');
    expect(content).toContain('"tv-route tv-route"');
    expect(content).not.toContain("scroll-padding-top");

    const search = rule('html[data-tv-mode="true"] .app-content > .global-search');
    expect(search).toContain("grid-area: tv-search;");
    expect(search).toContain("position: relative;");
    expect(search).toContain("top: auto;");
    expect(search).toContain("right: auto;");
    expect(search).toContain("justify-self: stretch;");
    expect(search).toContain("width: auto;");

    const profile = rule('html[data-tv-mode="true"] .app-content > .profile-menu');
    expect(profile).toContain("grid-area: tv-profile;");
    expect(profile).toContain("position: relative;");
    expect(profile).toContain("top: auto;");
    expect(profile).toContain("right: auto;");
  });

  it("sets no minimum width on large buttons, which would let a full row squeeze their label", () => {
    expect(tvCss).toContain('html[data-tv-mode="true"] :where(button:not(.btn)),');
    expect(tvCss).not.toMatch(/:where\(button\)\s*[,{]/);
  });

  it("removes duplicate reserves and keeps the TV avatar circular", () => {
    expect(rule('html[data-tv-mode="true"] .discover > .discover-body:first-child')).toContain("padding-top: 0;");
    const avatar = rule('html[data-tv-mode="true"] .app-content > .profile-menu .profile-menu-avatar');
    expect(avatar).toContain("width: 3.25rem;");
    expect(avatar).toContain("height: 3.25rem;");
    expect(avatar).toContain("border-radius: 50%;");
  });

  it("keeps the Watchlist dialog opaque and its TV icon controls square", () => {
    const dialog = rule('html[data-tv-mode="true"] .wli-dialog.glass-hero');
    expect(dialog).toContain("max-height: calc(var(--screen-height) - var(--sp-xl) - var(--sp-xl));");
    expect(dialog).toContain("overflow-y: auto;");
    expect(dialog).toContain("background: var(--bg-2);");
    expect(dialog).toContain("backdrop-filter: none;");

    const controls = rule('html[data-tv-mode="true"] :is(.wli-close, .detail-back, .lib-remove)');
    expect(controls).toContain("width: 3.25rem;");
    expect(controls).toContain("height: 3.25rem;");
    expect(controls).toContain("min-height: 3.25rem;");
  });

  it("keeps the TV profile presets focusable inside the viewport", () => {
    const popover = rule('html[data-tv-mode="true"] .profile-menu-pop');
    expect(popover).toContain("width: min(20rem, calc(100vw - var(--sp-xl) - var(--sp-xl)));");
    expect(popover).toContain("max-height: calc(var(--screen-height) - 3.25rem - var(--sp-xl) - var(--sp-xl));");
    expect(popover).toContain("overflow-y: auto;");

    const grid = rule('html[data-tv-mode="true"] .profile-menu-presets-grid');
    expect(grid).toContain("grid-template-columns: repeat(4, 3.25rem);");
    expect(grid).toContain("grid-template-rows: repeat(2, 3.25rem);");
    expect(grid).toContain("gap: 1rem;");

    const preset = rule('html[data-tv-mode="true"] .profile-menu-preset');
    expect(preset).toContain("width: 3.25rem;");
    expect(preset).toContain("height: 3.25rem;");
    expect(preset).toContain("min-height: 3.25rem;");
  });

  it("keeps the TV server setup skip control clear of the progress rail", () => {
    const skip = ruleFrom(
      firstRunCss,
      'html[data-tv-mode="true"] .server-setup-card .first-run-skip',
    );
    expect(skip).toContain("margin-bottom: var(--sp-sm);");
  });
});
