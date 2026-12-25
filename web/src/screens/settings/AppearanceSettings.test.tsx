// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { defaultSettings } from "../../data/settings";

const iconRender = vi.hoisted(() => vi.fn(() => null));

vi.mock("../../components/Icon", () => ({
  Icon: iconRender,
}));

import {
  AppearanceSettings,
  type AppearanceSettingsProps,
} from "./AppearanceSettings";

describe("AppearanceSettings memoization", () => {
  it("bails out for identical props and renders when the draft changes", () => {
    const props: AppearanceSettingsProps = {
      draft: defaultSettings(),
      serverMode: false,
      smartPreload: false,
      onApplyAppearance: vi.fn(),
      onSmartPreloadChange: vi.fn(),
      onReplayWelcomeGuide: vi.fn(),
      onReplayTierWelcome: vi.fn(),
    };
    const { rerender } = render(<AppearanceSettings {...props} />);
    const initialIconRenders = iconRender.mock.calls.length;
    expect(initialIconRenders).toBeGreaterThan(0);

    rerender(<AppearanceSettings {...props} />);
    expect(iconRender).toHaveBeenCalledTimes(initialIconRenders);

    const changedDraft = {
      ...props.draft,
      appearanceDensity:
        props.draft.appearanceDensity === "compact" ? "comfortable" : "compact",
    } as const;
    rerender(<AppearanceSettings {...props} draft={changedDraft} />);
    expect(iconRender.mock.calls.length).toBeGreaterThan(initialIconRenders);
  });
});

describe("AppearanceSettings style cards", () => {
  it("keeps the Default badge beside the style name instead of over it", () => {
    const { container } = render(
      <AppearanceSettings
        draft={defaultSettings()}
        serverMode={false}
        smartPreload={false}
        onApplyAppearance={vi.fn()}
        onSmartPreloadChange={vi.fn()}
        onReplayWelcomeGuide={vi.fn()}
        onReplayTierWelcome={vi.fn()}
      />,
    );
    const badge = container.querySelector(".appearance-style-default");
    expect(badge?.textContent).toBe("Default");
    // In the name row, so it wraps under a long name on a narrow card.
    expect(badge?.parentElement?.classList.contains("appearance-style-name")).toBe(true);
    expect(badge?.parentElement?.querySelector("strong")).not.toBeNull();
  });
});

describe("AppearanceSettings subtitle look", () => {
  const show = () => render(
    <AppearanceSettings
      draft={defaultSettings()}
      serverMode={false}
      smartPreload={false}
      onApplyAppearance={vi.fn()}
      onSmartPreloadChange={vi.fn()}
      onReplayWelcomeGuide={vi.fn()}
      onReplayTierWelcome={vi.fn()}
    />,
  );
  afterEach(() => vi.unstubAllGlobals());

  it("says nothing extra in a browser", () => {
    show();
    expect(screen.queryByText(/caption settings|uses the size only/)).toBeNull();
  });

  it("says that a TV follows its own caption settings", () => {
    vi.stubGlobal("YawfAndroidTV", { play: vi.fn(), stop: vi.fn() });
    show();
    expect(screen.getByText(/follow the TV's own caption settings/)).toBeInTheDocument();
  });

  it("says what a desktop app's own player uses", () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    vi.stubGlobal("navigator", { ...navigator, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 0 });
    show();
    expect(screen.getByText(/own player uses the size only/)).toBeInTheDocument();
  });
});
