// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPhoneRemoteState, pairPhoneRemote, sendPhoneRemoteCommand } from "../lib/serverApi";
import { PhoneRemote } from "./PhoneRemote";

vi.mock("../lib/serverApi", () => ({
  fetchPhoneRemoteState: vi.fn(),
  pairPhoneRemote: vi.fn(),
  sendPhoneRemoteCommand: vi.fn(),
}));
vi.mock("../lib/ServerSessionContext", () => ({ useServerSession: () => ({ profileId: "p1" }) }));

const fetchState = vi.mocked(fetchPhoneRemoteState);
const pairPhone = vi.mocked(pairPhoneRemote);
const send = vi.mocked(sendPhoneRemoteCommand);
const playing = { title: "Quiet Harbor", subtitle: null, playing: true, positionSeconds: 10, durationSeconds: 100, volume: 1, muted: false, updatedAt: "" };
const httpError = (status: number) => Object.assign(new Error("Remote session not found."), { status });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function pairedPhone() {
  render(<PhoneRemote />);
  fireEvent.change(screen.getByLabelText("Code shown on the TV"), { target: { value: "123456" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Pair remote" })); });
  await wait(0);
}

describe("PhoneRemote", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    fetchState.mockReset().mockResolvedValue(playing);
    pairPhone.mockReset().mockResolvedValue({ id: "r1", controllerToken: "t", expiresAt: "", state: playing });
    send.mockReset().mockResolvedValue({ sequence: 1, type: "pause", createdAt: "" });
  });
  afterEach(() => { vi.useRealTimers(); });

  it("keeps the pairing through a dropped connection and reconnects by itself", async () => {
    await pairedPhone();
    expect(screen.getByRole("button", { name: "Pause" })).toBeEnabled();

    fetchState.mockRejectedValue(new TypeError("Failed to fetch"));
    await wait(1_000);
    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting to the TV…");
    expect(screen.getByRole("button", { name: "Pause" })).toBeDisabled();
    const before = fetchState.mock.calls.length;
    await wait(1_000 + 2_000 + 4_000 + 8_000 + 8_000);
    expect(fetchState).toHaveBeenCalledTimes(before + 5);
    fetchState.mockRejectedValueOnce(httpError(503));
    fetchState.mockResolvedValue(playing);
    await wait(9_000);
    await wait(9_000);
    expect(screen.getByRole("status")).toHaveTextContent("Connected");
    expect(screen.getByRole("button", { name: "Pause" })).toBeEnabled();
    expect(pairPhone).toHaveBeenCalledTimes(1);
  });

  it("asks for the new code once the TV has dropped it", async () => {
    await pairedPhone();
    fetchState.mockRejectedValue(httpError(404));
    await wait(1_000);
    expect(screen.getByRole("status")).toHaveTextContent("The TV has disconnected this phone. Enter the code it shows now.");
    expect(screen.getByLabelText("Code shown on the TV")).toHaveValue("");
    expect(sessionStorage.length).toBe(0);
    const calls = fetchState.mock.calls.length;
    await wait(20_000);
    expect(fetchState).toHaveBeenCalledTimes(calls);
  });

  it("says that it is disconnected and forgets the used code", async () => {
    await pairedPhone();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect this phone" }));
    expect(screen.getByRole("status")).toHaveTextContent("This phone is disconnected from the TV.");
    expect(screen.getByLabelText("Code shown on the TV")).toHaveValue("");
    expect(sessionStorage.length).toBe(0);
  });

  it("pairs with the Go key of the phone's keyboard", async () => {
    render(<PhoneRemote />);
    const code = screen.getByLabelText("Code shown on the TV");
    fireEvent.change(code, { target: { value: "123456" } });
    await act(async () => { fireEvent.submit(code.closest("form")!); });
    expect(pairPhone).toHaveBeenCalledTimes(1);
  });

  it("says when a press didn't reach the TV, and stays paired", async () => {
    await pairedPhone();
    send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Pause" })); });
    expect(screen.getByRole("status")).toHaveTextContent("That didn't reach the TV. Try again.");
    expect(send).toHaveBeenCalledTimes(1);
    // The connection itself is fine, so the next poll must not wipe it away.
    await wait(1_000);
    expect(screen.getByRole("status")).toHaveTextContent("That didn't reach the TV. Try again.");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Pause" })); });
    expect(screen.getByRole("status")).toHaveTextContent("Connected");
  });

  it("greets a new pairing without the old failure", async () => {
    await pairedPhone();
    send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Pause" })); });
    fireEvent.click(screen.getByRole("button", { name: "Disconnect this phone" }));
    fireEvent.change(screen.getByLabelText("Code shown on the TV"), { target: { value: "654321" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Pair remote" })); });
    await wait(0);
    expect(screen.getByRole("status")).toHaveTextContent("Connected");
  });

  it("has nothing to press while the TV isn't playing", async () => {
    fetchState.mockResolvedValue({ ...playing, title: null, playing: false });
    await pairedPhone();
    expect(screen.getByRole("heading", { name: "Nothing playing" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Playback" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Disconnect this phone" })).toBeEnabled();
  });
});
