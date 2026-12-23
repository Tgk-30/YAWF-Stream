// @vitest-environment jsdom

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useConfirm } from "./useConfirm";

function Page({ onAnswer }: { onAnswer: (answer: string | null) => void }) {
  const [ask, question] = useConfirm();
  return (
    <>
      <button
        onClick={() => void ask({ title: "Delete it?", body: "Gone.", action: "Delete" }).then(onAnswer)}
      >
        Open
      </button>
      {question}
    </>
  );
}

describe("useConfirm", () => {
  it("answers with the choice and hands focus back", async () => {
    const onAnswer = vi.fn();
    render(<Page onAnswer={onAnswer} />);
    const open = screen.getByRole("button", { name: "Open" });
    open.focus();

    fireEvent.click(open);
    expect(screen.getByRole("alertdialog", { name: "Delete it?" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith(null));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(open);

    fireEvent.click(open);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith(""));
  });

  it("counts leaving the screen as backing out", async () => {
    const onAnswer = vi.fn();
    const { unmount } = render(<Page onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    unmount();
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(null));
  });

  // The Mac app's web view answers these with "no" without showing anything.
  it("is the only way the app asks", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter(
      (name) => /\.tsx?$/.test(name) && !/\.test\./.test(name),
    );
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter((name) =>
      /window\.(confirm|prompt|alert)\(/.test(readFileSync(join("src", name), "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
