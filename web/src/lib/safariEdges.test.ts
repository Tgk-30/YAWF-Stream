// @vitest-environment jsdom
import { expect, it } from "vitest";
import { installSafariEdges } from "./safariEdges";

it("puts one hidden strip along each edge of the page", () => {
  installSafariEdges();
  const strips = [...document.querySelectorAll("body > .safari-edge")];
  expect(strips.map((strip) => strip.className)).toEqual(["safari-edge is-top", "safari-edge is-bottom"]);
  for (const strip of strips) expect(strip).toHaveAttribute("aria-hidden", "true");
});
