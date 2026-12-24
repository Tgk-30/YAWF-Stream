// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTVRemoteSession,
  fetchTVRemoteSession,
  revokeTVRemoteSession,
  type TVRemoteSession,
} from "../lib/serverApi";
import { getTVRemoteSession, setTVRemoteSession } from "../lib/tvRemoteSession";
import { TVPairingDock } from "./TVPairingDock";

const noop = () => {};

let server = "http://192.168.1.20:43110/";
vi.mock("../lib/serverMode", () => ({
  isServerMode: () => true,
  configuredServerURL: () => server,
}));

vi.mock("../lib/serverApi", () => ({
  createTVRemoteSession: vi.fn(),
  fetchTVRemoteSession: vi.fn(),
  revokeTVRemoteSession: vi.fn(),
}));

const createSession = vi.mocked(createTVRemoteSession);
const fetchSession = vi.mocked(fetchTVRemoteSession);
const revokeSession = vi.mocked(revokeTVRemoteSession);

function session(
  id: string,
  pairingCode: string,
  pairingExpiresAt: string,
): TVRemoteSession {
  return {
    id,
    pairingCode,
    pairingExpiresAt,
    expiresAt: "2026-07-25T00:00:00.000Z",
  };
}

describe("TVPairingDock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-24T12:00:00.000Z"));
    createSession.mockReset();
    fetchSession.mockReset().mockResolvedValue({
      paired: false,
      controllerName: null,
      expiresAt: "2026-07-25T00:00:00.000Z",
      state: null as never,
      commands: [],
    });
    revokeSession.mockReset().mockResolvedValue(undefined);
    setTVRemoteSession(null);
  });

  afterEach(() => {
    setTVRemoteSession(null);
    vi.useRealTimers();
  });

  it("keeps the pairing code out of the normal TV UI until requested", async () => {
    createSession.mockResolvedValue(
      session("session-1", "123456", "2026-07-24T12:15:00.000Z"),
    );

    const { container, rerender } = render(<TVPairingDock onClose={noop} />);

    await act(async () => {
      await Promise.resolve();
    });
    // Nothing floats over the TV screens while closed; the session is ready.
    expect(container).toBeEmptyDOMElement();
    expect(createSession).toHaveBeenCalledTimes(1);
    rerender(<TVPairingDock open onClose={noop} />);
    const dialog = screen.getByRole("dialog", { name: "Phone remote" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText("123456")).toBeInTheDocument();
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["http://192.168.1.20:43110/", "On your phone, open 192.168.1.20:43110/remote and enter"],
    ["https://films.example/yawf", "On your phone, open films.example/yawf/remote and enter"],
    ["http://localhost:43110", "On your phone, open this server’s address with /remote after it"],
  ])("tells a phone where to go for %s", async (address, text) => {
    server = address;
    createSession.mockResolvedValue(session("session-1", "123456", "2026-07-24T12:15:00.000Z"));
    render(<TVPairingDock open onClose={noop} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("dialog", { name: "Phone remote" })).toHaveTextContent(text);
  });

  it("replaces a code the server no longer knows when the dialog opens", async () => {
    // After a server restart the TV still holds its old session in memory.
    setTVRemoteSession(session("session-1", "123456", "2026-07-24T12:15:00.000Z"));
    fetchSession.mockRejectedValueOnce(
      Object.assign(new Error("Remote session not found."), { status: 404 }),
    );
    createSession.mockResolvedValue(
      session("session-2", "654321", "2026-07-24T12:15:00.000Z"),
    );

    render(<TVPairingDock open onClose={noop} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(fetchSession).toHaveBeenCalledWith("session-1", 0);
    // A session the server dropped cannot be revoked; it is simply replaced.
    expect(revokeSession).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("123456")).not.toBeInTheDocument();
    expect(screen.getByText("654321")).toBeInTheDocument();
  });

  it("keeps a live code, and a code a network error could not check", async () => {
    setTVRemoteSession(session("session-1", "123456", "2026-07-24T12:15:00.000Z"));
    const { rerender } = render(<TVPairingDock open onClose={noop} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("123456")).toBeInTheDocument();

    rerender(<TVPairingDock open={false} onClose={noop} />);
    fetchSession.mockRejectedValueOnce(new Error("Network unavailable"));
    rerender(<TVPairingDock open onClose={noop} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchSession).toHaveBeenCalledTimes(2);
    expect(screen.getByText("123456")).toBeInTheDocument();
    expect(createSession).not.toHaveBeenCalled();
  });

  it("says when a phone has used the code, and offers to pair another", async () => {
    setTVRemoteSession(session("session-1", "123456", "2026-07-24T12:15:00.000Z"));
    const { rerender } = render(<TVPairingDock open onClose={noop} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("123456")).toBeInTheDocument();

    fetchSession.mockResolvedValue({ paired: true, controllerName: "Linux armv8l", expiresAt: "2026-07-25T00:00:00.000Z", state: null as never, commands: [] });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByRole("status")).toHaveTextContent("Your phone is paired");
    expect(screen.queryByText("123456")).not.toBeInTheDocument();

    createSession.mockResolvedValue(session("session-2", "654321", "2026-07-24T12:15:00.000Z"));
    const another = screen.getByRole("button", { name: "Pair another phone" });
    expect(another).toHaveAccessibleDescription("Pairing another phone disconnects this one.");
    fetchSession.mockResolvedValue({ paired: false, controllerName: null, expiresAt: "2026-07-25T00:00:00.000Z", state: null as never, commands: [] });
    await act(async () => { fireEvent.click(another); });
    expect(screen.getByText("654321")).toBeInTheDocument();
    expect(screen.queryByText("Your phone is paired")).not.toBeInTheDocument();

    rerender(<TVPairingDock open={false} onClose={noop} />);
    const asked = fetchSession.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(fetchSession).toHaveBeenCalledTimes(asked);
  });

  it("closes on Escape (the TV's Back) and on Close", async () => {
    setTVRemoteSession(session("session-1", "123456", "2026-07-24T12:15:00.000Z"));
    const onClose = vi.fn();
    render(<TVPairingDock open onClose={onClose} />);

    fireEvent.keyDown(screen.getByRole("dialog", { name: "Phone remote" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("does not create a session while the initial TV screen is covered", async () => {
    createSession.mockResolvedValue(session("session-1", "123456", "2026-07-24T12:15:00.000Z"));
    const { rerender } = render(<TVPairingDock covered onClose={noop} />);
    await act(async () => { await Promise.resolve(); });
    expect(createSession).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerender(<TVPairingDock onClose={noop} />);
    await act(async () => { await Promise.resolve(); });
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("123456")).not.toBeInTheDocument();
  });

  it("closes when Detail covers it, without recreating its session", () => {
    setTVRemoteSession(session("session-1", "123456", "2026-07-24T12:15:00.000Z"));
    const onClose = vi.fn();
    const { rerender } = render(<TVPairingDock open onClose={onClose} />);
    expect(screen.getByText("123456")).toBeInTheDocument();
    rerender(<TVPairingDock open covered onClose={onClose} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it("expires the code without revoking the viewer or replacing it automatically", async () => {
    const existing = session("session-1", "123456", "2026-07-24T12:00:01.000Z");
    setTVRemoteSession(existing);
    createSession.mockResolvedValue(
      session("session-2", "654321", "2026-07-24T12:15:01.000Z"),
    );

    render(<TVPairingDock open onClose={noop} />);
    expect(screen.getByText("123456")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(screen.queryByText("123456")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("The pairing code has expired.");
    expect(getTVRemoteSession()).toBe(existing);
    expect(revokeSession).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();

    const newCode = screen.getByRole("button", { name: "New code" });
    expect(newCode).toHaveAccessibleDescription("Creating a new code disconnects any paired phone.");
    await act(async () => { fireEvent.click(newCode); });

    expect(revokeSession).toHaveBeenCalledExactlyOnceWith("session-1");
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(screen.getByText("654321")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does not rotate the session when its code expires behind the player", async () => {
    const existing = session("session-1", "123456", "2026-07-24T12:00:01.000Z");
    setTVRemoteSession(existing);
    const { rerender } = render(<TVPairingDock covered onClose={noop} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(getTVRemoteSession()).toBe(existing);
    expect(revokeSession).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerender(<TVPairingDock open onClose={noop} />);
    expect(screen.queryByText("123456")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("The pairing code has expired.");
  });

  it.each(["2026-07-24T11:59:00.000Z", "invalid"])(
    "does not expose a stale or unusable code on opening (%s)",
    (expiresAt) => {
      const existing = session("session-1", "123456", expiresAt);
      setTVRemoteSession(existing);
      render(<TVPairingDock open onClose={noop} />);
      expect(screen.queryByText("123456")).not.toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("The pairing code has expired.");
      expect(getTVRemoteSession()).toBe(existing);
    },
  );
});
