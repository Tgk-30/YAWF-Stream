// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("./Icon", () => ({ Icon: () => <span data-testid="icon" /> }));

const place = vi.hoisted(() => ({ tauri: false, server: false, role: null as string | null }));
vi.mock("../lib/tauri", () => ({ isTauri: () => place.tauri, isDesktopTauri: () => place.tauri }));
vi.mock("../lib/serverMode", () => ({ isServerMode: () => place.server }));
vi.mock("../lib/ServerSessionContext", () => ({
  useServerSession: () => (place.role == null ? null : { role: place.role }),
}));

import { SettingsSearch } from "./SettingsSearch";

const ALL = new Set([
  "appearance",
  "playback",
  "privacy",
  "profiles",
  "keys",
  "debrid",
  "sources",
  "updates",
  "install",
  "server",
]);

describe("SettingsSearch", () => {
  beforeEach(() => Object.assign(place, { tauri: false, server: false, role: null }));

  it("offers a setting only where it exists", async () => {
    const user = userEvent.setup();
    const found = async (query: string) => {
      const { unmount } = render(<SettingsSearch onJump={vi.fn()} visibleTabs={ALL} />);
      await user.type(screen.getByLabelText("Search settings"), query);
      const labels = screen.queryAllByRole("button").map((b) => b.textContent ?? "");
      unmount();
      return labels.join("|");
    };
    // Local Mode in a browser.
    expect(await found("trakt")).toContain("Trakt");
    expect(await found("player")).not.toContain("Built-in player");
    expect(await found("tailscale")).not.toContain("Remote access");
    expect(await found("glass")).toContain("Glass blur");
    expect(await found("backup")).toContain("Back up or move your data");
    // The desktop app.
    place.tauri = true;
    expect(await found("player")).toContain("Built-in player");
    expect(await found("offline")).toContain("Downloads folder");
    // The desktop app on a server, where nothing is downloaded.
    place.server = true;
    expect(await found("player")).toContain("Built-in player");
    expect(await found("offline")).not.toContain("Downloads folder");
    // A server, as a member and as its owner.
    Object.assign(place, { tauri: false, server: true, role: "member" });
    expect(await found("trakt")).not.toContain("Trakt");
    expect(await found("sign out")).toContain("Sign out");
    expect(await found("invite")).not.toContain("Household");
    place.role = "owner";
    expect(await found("invite")).toContain("Household accounts and invites");
  });

  it("names every setting in words its page has, so a result can scroll to it", () => {
    const pages = ["src/screens", "src/screens/settings"]
      .flatMap((dir) =>
        readdirSync(dir)
          .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
          .map((f) => readFileSync(`${dir}/${f}`, "utf8")),
      )
      .join("\n")
      .replace(/&amp;/g, "&")
      .toLowerCase();
    const index = readFileSync("src/components/SettingsSearch.tsx", "utf8");
    const entries = [...index.matchAll(/\{ label: "([^"]+)",(?: on: ("[^"]+"|\[[^\]]+\]),)? tab:/g)];
    expect(entries.length).toBeGreaterThan(50);
    const lost = entries
      .map(([, label, on]) => [label, [JSON.parse(on ?? `"${label}"`)].flat() as string[]] as const)
      .filter(([, names]) => !names.every((name) => pages.includes(name.toLowerCase())))
      .map(([label]) => label);
    expect(lost).toEqual([]);
  });

  it("backs floating search results with an opaque theme surface and 44px actions", () => {
    const css = readFileSync("src/components/SettingsSearch.css", "utf8");
    const surface = css.match(/\.settings-search-results\.glass-raised\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(surface, "floating search results must obscure underlying category labels without blur").toMatch(/background:\s*var\(--bg-1\)\s*;/);
    for (const selector of [".settings-search-result", ".settings-search-empty button"]) {
      const block = css.slice(css.indexOf(`${selector} {`)).split("}")[0];
      expect(block, `${selector} must retain a 44px minimum action target`).toMatch(/min-height:\s*44px/);
    }
  });

  it("surfaces matches and jumps to the setting's tab on click", async () => {
    place.tauri = true;
    const onJump = vi.fn();
    const user = userEvent.setup();
    render(<SettingsSearch onJump={onJump} visibleTabs={ALL} />);
    await user.type(screen.getByLabelText("Search settings"), "player");
    const result = await screen.findByRole("button", { name: /Built-in player/ });
    await user.click(result);
    expect(onJump).toHaveBeenCalledWith("playback");
  });

  it("finds the tour replays and names the collapsed Extras group", async () => {
    const onJump = vi.fn();
    const user = userEvent.setup();
    render(<SettingsSearch onJump={onJump} visibleTabs={ALL} />);
    await user.type(screen.getByLabelText("Search settings"), "welcome");
    const result = await screen.findByRole("button", { name: /Replay welcome guide/ });
    expect(result).toHaveTextContent("Appearance › Extras");
    await user.click(result);
    expect(onJump).toHaveBeenCalledWith("appearance");

    await user.type(screen.getByLabelText("Search settings"), "tour");
    expect(await screen.findByRole("button", { name: /Replay welcome guide/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Replay getting-started/ })).toBeInTheDocument();
  });

  it("finds the other Extras rows by their visible labels", async () => {
    const user = userEvent.setup();
    render(<SettingsSearch onJump={vi.fn()} visibleTabs={ALL} />);
    for (const label of ["Smart preloading", "Show watch stats", "Show ratings on posters"]) {
      await user.clear(screen.getByLabelText("Search settings"));
      await user.type(screen.getByLabelText("Search settings"), label.toLowerCase());
      expect(await screen.findByRole("button", { name: new RegExp(label) })).toBeInTheDocument();
    }
  });

  it("matches on keywords not present in the visible label", async () => {
    const onJump = vi.fn();
    const user = userEvent.setup();
    render(<SettingsSearch onJump={onJump} visibleTabs={ALL} />);
    // "landing" is a keyword of the "Start on (default tab)" entry.
    await user.type(screen.getByLabelText("Search settings"), "landing");
    await user.click(await screen.findByRole("button", { name: /Start on/ }));
    expect(onJump).toHaveBeenCalledWith("appearance");
  });

  it("hides results whose tab is not currently visible", async () => {
    const user = userEvent.setup();
    render(
      <SettingsSearch onJump={vi.fn()} visibleTabs={new Set(["appearance"])} />,
    );
    // "debrid" lives on the Providers tab, which isn't visible here.
    await user.type(screen.getByLabelText("Search settings"), "debrid");
    expect(screen.queryByRole("button", { name: /Debrid provider/ })).toBeNull();
    expect(screen.getByText("No settings match “debrid”")).toBeInTheDocument();
  });

  it("shows nothing for a query shorter than 2 characters", async () => {
    const user = userEvent.setup();
    render(<SettingsSearch onJump={vi.fn()} visibleTabs={ALL} />);
    await user.type(screen.getByLabelText("Search settings"), "a");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("searches profile appearance and protection controls", async () => {
    const onJump = vi.fn();
    const user = userEvent.setup();
    render(<SettingsSearch onJump={onJump} visibleTabs={ALL} />);

    await user.type(screen.getByLabelText("Search settings"), "avatar");
    await user.click(screen.getByRole("button", { name: /Avatar and profile color/ }));

    expect(onJump).toHaveBeenCalledWith("profiles");
  });

  it("shows a clear action when no settings match", async () => {
    const user = userEvent.setup();
    render(<SettingsSearch onJump={vi.fn()} visibleTabs={ALL} />);

    const input = screen.getByLabelText("Search settings");
    await user.type(input, "definitely missing");
    expect(screen.getByText("No settings match “definitely missing”")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
    expect(screen.queryByText(/No settings match/)).toBeNull();
  });

  it.each([
    ["audio", "Default audio language"],
    ["subtitle", "Default subtitles"],
    ["speed", "Default playback speed"],
    ["volume", "Default volume"],
    ["remember", "Remember audio and subtitle choices per title"],
  ])("finds the real %s playback setting and jumps to the reachable Playback tab", async (query, label) => {
    const onJump = vi.fn();
    render(<SettingsSearch onJump={onJump} visibleTabs={ALL} />);
    await userEvent.type(screen.getByLabelText("Search settings"), query);
    const result = screen.getByRole("button", { name: `${label}Playback` });
    expect(readFileSync("src/screens/Settings.tsx", "utf8")).toContain(label);
    await userEvent.click(result);
    expect(onJump).toHaveBeenCalledWith("playback");
  });

  it.each(["audio", "default subtitles"])("does not expose %s matches when Playback is unreachable", async (query) => {
    const onJump = vi.fn();
    render(<SettingsSearch onJump={onJump} visibleTabs={new Set(["appearance"])} />);
    await userEvent.type(screen.getByLabelText("Search settings"), query);
    expect(screen.getByText(`No settings match “${query}”`)).toBeInTheDocument();
    expect(onJump).not.toHaveBeenCalled();
  });

});
