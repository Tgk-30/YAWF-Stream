/** Safari on iPhone and iPad colours the strips behind the clock and behind its
 * own toolbar like the page's edges. When an edge is not a plain colour, such as
 * the gradient over a film, it photographs the page and everything waits for
 * that: up to 15 seconds each time a film opened. These two faint strips lie
 * over everything and give it a plain colour to read (App.css). */
export function installSafariEdges(): void {
  for (const edge of ["top", "bottom"]) {
    const strip = document.createElement("div");
    strip.className = `safari-edge is-${edge}`;
    strip.setAttribute("aria-hidden", "true");
    document.body.append(strip);
  }
}
