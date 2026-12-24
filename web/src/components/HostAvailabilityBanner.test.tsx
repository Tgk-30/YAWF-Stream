// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SERVER_REQUEST_FAILED_EVENT, SERVER_RETURNED_EVENT } from "../lib/serverFetch";
import { HostAvailabilityBanner } from "./HostAvailabilityBanner";

vi.mock("../lib/serverMode", () => ({
  configuredServerURL: () => "https://server.example",
  isServerMode: () => true,
}));

describe("HostAvailabilityBanner", () => {
  beforeEach(() => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stays hidden while the server health check succeeds", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true }) as typeof fetch;
    render(<HostAvailabilityBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("distinguishes a device that is offline", async () => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
    global.fetch = vi.fn() as typeof fetch;
    render(<HostAvailabilityBanner />);
    expect(
      await screen.findByText("This device is offline"),
    ).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("explains an unreachable host and clears the warning after retry", async () => {
    global.fetch = vi
      .fn()
      // What Chrome throws, word for word.
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ ok: true }) as typeof fetch;
    render(<HostAvailabilityBanner />);
    expect(
      await screen.findByText("Server connection lost"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^The server could not be reached\. The host may be asleep, powered off, or unavailable/),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps a highlight for the keyboard and the TV remote after Retry", async () => {
    const answers: Array<(ok: boolean) => void> = [];
    global.fetch = vi.fn(
      () =>
        new Promise((resolve, reject) => {
          answers.push((ok) =>
            ok ? resolve({ ok: true }) : reject(new TypeError("Failed to fetch")),
          );
        }),
    ) as unknown as typeof fetch;
    const answer = (ok: boolean) => act(async () => answers.pop()!(ok));
    render(
      <>
        <HostAvailabilityBanner />
        <div className="route-frame" tabIndex={-1} data-testid="page" />
      </>,
    );
    await answer(false);
    const retry = screen.getByRole("button", { name: "Retry" });
    await userEvent.click(retry);
    expect(retry).toHaveTextContent("Checking");
    await userEvent.click(retry);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    await answer(false);
    expect(retry).toHaveTextContent("Retry");
    expect(retry).toHaveFocus();

    await userEvent.click(retry);
    await answer(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("page")).toHaveFocus();
  });

  it("looks at once when a page could not reach the server, and once for several", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValue(new TypeError("Failed to fetch")) as typeof fetch;
    render(<HostAvailabilityBanner />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));

    now.mockReturnValue(1_010_000);
    window.dispatchEvent(new Event(SERVER_REQUEST_FAILED_EVENT));
    window.dispatchEvent(new Event(SERVER_REQUEST_FAILED_EVENT));
    expect(await screen.findByText("Server connection lost")).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("lets a page load again after a short hiccup, but not over and over", async () => {
    vi.useFakeTimers();
    const again = vi.fn();
    window.addEventListener(SERVER_RETURNED_EVENT, again);
    try {
      global.fetch = vi.fn().mockResolvedValue({ ok: true }) as typeof fetch;
      render(<HostAvailabilityBanner />);
      // Within the gap after the first check: looked at a little later, not dropped.
      window.dispatchEvent(new Event(SERVER_REQUEST_FAILED_EVENT));
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(again).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event(SERVER_REQUEST_FAILED_EVENT));
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(again).toHaveBeenCalledTimes(1);

      await act(() => vi.advanceTimersByTimeAsync(60_000));
      window.dispatchEvent(new Event(SERVER_REQUEST_FAILED_EVENT));
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(again).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener(SERVER_RETURNED_EVENT, again);
      vi.useRealTimers();
    }
  });

  it("goes away by itself soon after the server is back", async () => {
    vi.useFakeTimers();
    try {
      global.fetch = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValue({ ok: true }) as typeof fetch;
      render(<HostAvailabilityBanner />);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByText("Server connection lost")).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
