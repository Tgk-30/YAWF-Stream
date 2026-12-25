// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

let serverMode = true;
let session: { profileId: string; role: string; isKid?: boolean } | null = null;
let profiles: Array<Record<string, unknown>> = [];

vi.mock("../lib/serverMode", () => ({ isServerMode: () => serverMode }));
vi.mock("../lib/ServerSessionContext", () => ({
  useServerSession: () => session,
  useServerProfiles: () => profiles,
}));

import { BandwidthWarningBanner } from "./BandwidthWarningBanner";

function active(
  status: "ok" | "approaching" | "over",
  who: { role?: string; isKid?: boolean } = {},
) {
  session = { profileId: "p1", role: "member", ...who };
  profiles = [
    {
      id: "p1",
      bandwidthCapBytes: 1024 ** 3,
      bandwidthUsageBytes: status === "over" ? 1024 ** 3 : 0.8 * 1024 ** 3,
      bandwidthStatus: status,
    },
  ];
}

describe("BandwidthWarningBanner", () => {
  it("shows approaching usage for the active member profile and can be dismissed", async () => {
    const user = userEvent.setup();
    active("approaching");
    render(<BandwidthWarningBanner />);

    expect(screen.getByText(/You've used .* of your .* monthly cap/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss bandwidth warning" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows the explicit over-cap reassurance", () => {
    active("over");
    render(<BandwidthWarningBanner />);
    expect(
      screen.getByText(/You've used .* this month, over your .* cap\. Films still play\./),
    ).toBeInTheDocument();
  });

  it.each(["owner", "admin"])(
    "shows for a viewer inside the %s's account, the only place a cap can be set",
    (role) => {
      active("over", { role });
      render(<BandwidthWarningBanner />);
      expect(screen.getByRole("status")).toBeInTheDocument();
    },
  );

  it("does not show to a kids profile, which can't change anything about it", () => {
    active("over", { role: "owner", isKid: true });
    render(<BandwidthWarningBanner />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does not show for ok status", () => {
    active("ok");
    render(<BandwidthWarningBanner />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
