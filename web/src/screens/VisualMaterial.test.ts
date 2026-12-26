import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("overlay material regressions", () => {
  it("keeps Detail's aurora layers over an opaque base without a backdrop filter", () => {
    const css = readFileSync("src/screens/Detail.css", "utf8");
    const detailRule = css.match(/\.detail\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(css).toMatch(
      /\.detail\s*\{[\s\S]*?radial-gradient\([\s\S]*?radial-gradient\([\s\S]*?var\(--bg-1\);/,
    );
    expect(detailRule).not.toMatch(/^\s*(?:-webkit-)?backdrop-filter\s*:/m);
  });

  it("keeps the episode streams overlay opaque without a full-viewport filter", () => {
    const css = readFileSync("src/screens/Detail.css", "utf8");
    const episodeStreamsRule = css.match(/\.episode-streams\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(episodeStreamsRule).toMatch(/background:\s*var\(--bg-1\);/);
    expect(episodeStreamsRule).not.toMatch(/^\s*(?:-webkit-)?backdrop-filter\s*:/m);
  });

  it("keeps Browse opaque over its covered screen without a full-viewport filter", () => {
    const css = readFileSync("src/screens/Browse.css", "utf8");
    const surface = css.match(/\.browse::before\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(surface).toMatch(/background:\s*var\(--bg-1\);/);
    expect(surface).not.toMatch(/^\s*(?:-webkit-)?backdrop-filter\s*:/m);
  });

  it("uses an opaque captions popover over live video", () => {
    const css = readFileSync("src/components/VideoPlayer.css", "utf8");
    expect(css).toMatch(
      /\.captions-menu\s*\{[^}]*background:\s*rgba\(12, 14, 22, 1\);/s,
    );
  });

  it("keeps clean-save status legible and the profiles checkbox aligned with other toggles", () => {
    const css = readFileSync("src/screens/Settings.css", "utf8");
    expect(css).toMatch(
      /\.settings-footer\.is-clean \.btn\.btn-prominent:disabled\s*\{[^}]*opacity:\s*1;[^}]*color:\s*var\(--text-primary\);/s,
    );
    expect(css).toMatch(
      /\.settings-profiles \.settings-toggle-row\s*\{[^}]*justify-content:\s*flex-start;/s,
    );
  });

  it("keeps the Detail hero's ratings and secondary buttons light on the dark hero art", () => {
    // The hero art is dark in every theme, but Daylight's inherited text color
    // is near black, which made these rows unreadable there.
    const css = readFileSync("src/components/DetailHero.css", "utf8");
    expect(css).toMatch(
      /\.detail-hero-ratings,\s*\.detail-hero-meta\s*\{[^}]*color:\s*rgba\(255, 255, 255, 0\.84\);/s,
    );
    expect(css).toMatch(
      /\.detail-watch,\s*\.detail-library,\s*\.detail-request,\s*\.detail-download,\s*\.detail-watched\s*\{[^}]*color:\s*rgba\(255, 255, 255, 0\.92\);/s,
    );
    expect(css).toMatch(
      /:root\[data-theme="light"\] \.detail-library\.is-on,[^{]*\{[^}]*color:\s*rgb\(196, 190, 255\);/s,
    );
    expect(css).toMatch(
      /:root\[data-theme="light"\] \.detail-watched\.is-on\s*\{[^}]*color:\s*rgb\(196, 190, 255\);/s,
    );
  });

  it("does not underline links styled as buttons", () => {
    // "Download desktop app" on Downloads and Debrid is a link with the
    // button look, and kept the browser's link underline.
    const css = readFileSync("src/theme/theme.css", "utf8");
    const rule = css.match(/\n\.btn\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/text-decoration:\s*none;/);
  });

  it("gives the always-dark player the dark text and glass tokens in Daylight", () => {
    // Daylight's near-black text tokens made the player title, menu labels and
    // chip text unreadable on the black player and its menus.
    const css = readFileSync("src/components/VideoPlayer.css", "utf8");
    const rule = css.match(/:root\[data-theme="light"\] \.player\s*\{([^}]*)\}/)?.[1] ?? "";
    for (const token of ["--text-primary", "--text-secondary", "--text-tertiary", "--glass-tint-control", "--accent-rgb"]) {
      expect(rule).toMatch(new RegExp(`${token}:`));
    }
    expect(rule).toMatch(/--text-primary:\s*rgba\(235, 238, 245, 0\.95\);/);
    expect(rule).toMatch(/--glass-tint-control:\s*rgba\(255, 255, 255, 0\.05\);/);
  });

  it("lets the subtitle search row shrink inside a narrow player panel", () => {
    // Without this the row kept its min-content width (379px in a 340px
    // panel), so the Search button was cut off and the panel scrolled sideways.
    const css = readFileSync("src/components/VideoPlayer.css", "utf8");
    const rule = css.match(/\n\.captions-search-row\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/width:\s*100%;/);
    expect(rule).toMatch(/min-width:\s*0;/);
  });
  it("lets the reload Connecting check follow the saved theme", () => {
    const css = readFileSync("src/components/ServerModeGate.css", "utf8");
    const rule = css.match(/\.server-gate\.is-themed\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/background:\s*var\(--bg-1\);/);
    expect(rule).toMatch(/color:\s*var\(--text-primary\);/);
    expect(css).toMatch(/\.server-gate\.is-themed \.server-gate-copy\s*\{\s*color:\s*var\(--text-secondary\);/);
  });

  it("keeps profile form placeholders light on the always-dark picker", () => {
    // The global placeholder uses the theme's tertiary text, which is dark in
    // the light themes and vanished against this fixed dark surface.
    const css = readFileSync("src/components/ProfilePicker.css", "utf8");
    const rule = css.match(/\.profile-field input::placeholder\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/color:\s*rgba\(248, 250, 252, 0\.55\);/);
  });

  it("keeps avatar tiles palette-sized in wide panels", () => {
    // With 1fr columns each square tile stretched to about 95px around a
    // 20px emoji in Settings > Profiles.
    const css = readFileSync("src/components/AvatarPicker.css", "utf8");
    const rule = css.match(/^\.avatar-picker-grid\s*\{([^}]*)\}/m)?.[1] ?? "";
    expect(rule).toMatch(/grid-template-columns:\s*repeat\(8, minmax\(36px, 3\.5rem\)\);/);
  });

  it("pads the bordered API key cards at every width", () => {
    // The padding lived only in the phone layout, so on wider screens the
    // labels, inputs and links sat on the card's border.
    const css = readFileSync("src/screens/Settings.css", "utf8");
    const rule = css.match(/^\.settings-key-card\s*\{([^}]*)\}/m)?.[1] ?? "";
    expect(rule).toMatch(/padding:\s*var\(--sp-md\);/);
  });

  it("leaves room for the tails of letters where tight lines are cut off", () => {
    // Lines closer than about 1.15 are lower than the letters of most system
    // fonts. A box that hides what sticks out then cuts p, y and accents.
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".css"));
    const tight = files.flatMap((name) => [...readFileSync(`src/${name}`, "utf8").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , rule]) => Number(rule.match(/line-height:\s*([\d.]+);/)?.[1] ?? 2) < 1.15 && /overflow:\s*(hidden|clip)|line-clamp/.test(rule))
      .map(([, selector, rule]) => ({ selector: selector.replace(/\/\*[^]*?\*\//g, "").trim(), room: /padding-block:\s*0\.06em 0\.1em;/.test(rule) })));
    expect(tight.map((t) => t.selector)).toContain(".hero-title");
    expect(tight.filter((t) => !t.room)).toEqual([]);
  });

  it("does not take the menu's room from the width of the large title", () => {
    const css = readFileSync("src/screens/Discover.css", "utf8");
    const rule = css.match(/\.discover > \.hero \.hero-content\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/padding-left:\s*calc\(\s*var\(--nav-safe-left\)/);
    expect(rule).toMatch(/max-width:\s*calc\([^;]*\+ var\(--nav-safe-left\)\);/);
  });

  it("shows that a small button cannot be pressed", () => {
    const css = readFileSync("src/theme/theme.css", "utf8");
    expect(css.match(/^\.chip:disabled\s*\{([^}]*)\}/m)?.[1] ?? "").toMatch(/opacity:\s*0\.62;/);
    // After the hover rule, so the mouse does not light it up.
    expect(css.indexOf(".chip:disabled:not(.is-active):hover {")).toBeGreaterThan(css.indexOf("\n.chip:hover {"));
  });

  it("puts the desktop player's times on the dark ground of its buttons", () => {
    const css = readFileSync("src/components/EmbeddedPlayer.css", "utf8");
    expect(css.match(/^\.embed-time\s*\{([^}]*)\}/m)?.[1] ?? "").toMatch(/background:\s*var\(--embed-ground\);/);
  });

  it("does not let the loading page slide sideways", () => {
    const css = readFileSync("src/screens/Discover.css", "utf8");
    expect(css.match(/^\.skel-cards\s*\{([^}]*)\}/m)?.[1] ?? "").toMatch(/overflow:\s*hidden;/);
  });
});
