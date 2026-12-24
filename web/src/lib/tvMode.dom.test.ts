// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleTVBack, handleTVEdit, installTVSpatialNavigation } from "./tvSpatialNavigation";

// jsdom has no layout, so each element gets an explicit box. The body box is
// the TV viewport, which is where a remote press starts when nothing is focused.
function place(element: HTMLElement, left: number, top: number, width = 120, height = 44) {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }),
  });
  return element;
}

function button(label: string, left: number, top: number, parent: HTMLElement = document.body) {
  const element = document.createElement("button");
  element.textContent = label;
  parent.append(place(element, left, top));
  return element;
}

function press(key: string) {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

/** A remote press as the WebView delivers it: to the focused control. */
function pressOnFocus(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
}

describe("TV spatial navigation", () => {
  let uninstall: () => void;

  beforeEach(() => {
    document.body.innerHTML = "";
    place(document.body, 0, 0, 960, 540);
    Element.prototype.scrollIntoView = vi.fn();
    uninstall = installTVSpatialNavigation();
  });

  afterEach(() => {
    uninstall();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  function openDialog() {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(place(dialog, 240, 60, 480, 420));
    const skip = button("Skip", 580, 80, dialog);
    const next = button("Next", 420, 420, dialog);
    return { skip, next };
  }

  it("moves the remote into an open dialog, not to a control behind it", () => {
    const behind = button("Poster behind the tour", 420, 300);
    const { next } = openDialog();
    (document.activeElement as HTMLElement | null)?.blur();

    press("ArrowDown");

    expect(document.activeElement).toBe(next);
    expect(document.activeElement).not.toBe(behind);
  });

  it("keeps D-pad movement inside the dialog when a background control is nearer", () => {
    const behind = button("Poster behind the tour", 420, 300);
    const { skip, next } = openDialog();
    next.focus();

    press("ArrowUp");

    expect(document.activeElement).toBe(skip);
    expect(document.activeElement).not.toBe(behind);
  });

  it("never lands on the invisible cover behind a menu", () => {
    const cover = document.createElement("button");
    cover.className = "profile-menu-scrim";
    cover.getBoundingClientRect = () => new DOMRect(0, 0, 960, 540);
    document.body.append(cover);
    const current = button("Rename", 800, 100);
    current.focus();

    press("ArrowLeft");

    expect(document.activeElement).toBe(current);
  });

  it("skips controls in an inert subtree", () => {
    const covered = document.createElement("div");
    covered.setAttribute("inert", "");
    document.body.append(covered);
    const hidden = button("Covered", 420, 300, covered);
    const reachable = button("Reachable", 420, 440);

    press("ArrowDown");

    expect(document.activeElement).toBe(reachable);
    expect(document.activeElement).not.toBe(hidden);
  });

  it("moves off a choice group without changing its choice", () => {
    // Settings' rating scale and a title's 1-10 rating pick the next option
    // on an arrow key. On a TV the arrow moves focus instead; Select picks.
    const group = document.createElement("div");
    group.setAttribute("role", "radiogroup");
    document.body.append(group);
    const first = button("1-10", 220, 200, group);
    const second = button("0-100", 360, 200, group);
    const below = button("Maximum quality", 220, 300);
    const picks: string[] = [];
    group.addEventListener("keydown", (event) => picks.push(event.key));
    first.focus();

    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(below);
    first.focus();
    pressOnFocus("ArrowRight");
    expect(document.activeElement).toBe(second);

    expect(picks).toEqual([]);
  });

  it("moves day by day through a calendar grid and out of it", () => {
    // The release calendar keeps only the selected day in the tab order; the
    // remote still reaches every day, and leaves the grid at its edge.
    const grid = document.createElement("div");
    grid.setAttribute("role", "grid");
    document.body.append(grid);
    const day = (label: string, left: number, selected: boolean) => {
      const cell = document.createElement("div");
      cell.setAttribute("role", "gridcell");
      cell.tabIndex = selected ? 0 : -1;
      cell.textContent = label;
      grid.append(place(cell, left, 200, 100, 120));
      return cell;
    };
    const eleventh = day("11", 220, true);
    const twelfth = day("12", 320, false);
    const below = button("Today's releases", 220, 400);
    eleventh.focus();

    pressOnFocus("ArrowRight");
    expect(document.activeElement).toBe(twelfth);
    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(below);
  });

  it("enters a day's releases with Down and returns to the day with Up", () => {
    const grid = document.createElement("div");
    grid.setAttribute("role", "grid");
    document.body.append(grid);
    const day = (label: string, top: number) => {
      const cell = document.createElement("div");
      cell.setAttribute("role", "gridcell");
      cell.tabIndex = -1;
      cell.textContent = label;
      grid.append(place(cell, 720, top, 100, 128));
      return cell;
    };
    const eighteenth = day("18", 283);
    const release = button("Signal Lines, S02E02", 727, 320, eighteenth);
    place(release, 727, 320, 90, 66);
    const twentyFifth = day("25", 411);
    eighteenth.focus();

    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(release);
    pressOnFocus("ArrowUp");
    expect(document.activeElement).toBe(eighteenth);
    release.focus();
    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(twentyFifth);
  });

  it("keeps the keyboard closed when the remote lands on a text field until Select", () => {
    // Android opens its on-screen keyboard as soon as a field takes focus, and
    // the next D-pad presses then type. The remote only moves onto the field;
    // Select (through the TV app) opens the keyboard.
    const above = button("All", 220, 100);
    const field = document.createElement("input");
    field.type = "search";
    document.body.append(place(field, 220, 200, 430, 44));
    const numeric = document.createElement("input");
    numeric.setAttribute("inputmode", "numeric");
    document.body.append(place(numeric, 220, 300, 200, 44));
    above.focus();

    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("inputmode")).toBe("none");

    expect(handleTVEdit()).toBe(true);
    expect(field.hasAttribute("inputmode")).toBe(false);
    expect(handleTVEdit()).toBe(false);

    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(numeric);
    expect(numeric.getAttribute("inputmode")).toBe("none");
    pressOnFocus("ArrowUp");
    expect(numeric.getAttribute("inputmode")).toBe("numeric");
    expect(field.getAttribute("inputmode")).toBe("none");
  });

  it.each(["number", "url", "email", "tel"])("keeps a %s field read-only until Select, since its keyboard ignores inputmode", (type) => {
    const above = button("Kid mode", 220, 100);
    const field = document.createElement("input");
    field.type = type;
    document.body.append(place(field, 220, 200, 200, 44));
    const fixed = document.createElement("input");
    fixed.type = type;
    fixed.readOnly = true;
    document.body.append(place(fixed, 220, 300, 200, 44));
    above.focus();

    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(field);
    expect(field.readOnly).toBe(true);
    expect(handleTVEdit()).toBe(true);
    expect(field.readOnly).toBe(false);
    expect(field.hasAttribute("inputmode")).toBe(false);

    pressOnFocus("ArrowDown");
    pressOnFocus("ArrowUp");
    expect(fixed.readOnly).toBe(true);
    expect(field.readOnly).toBe(true);
    field.blur();
    expect(field.readOnly).toBe(false);
  });

  it("closes the keyboard after its tick, so what it did can be seen", async () => {
    // A wrong password's message lies under the keyboard, and so do results.
    const above = button("Cancel", 220, 100);
    const field = document.createElement("input");
    field.type = "password";
    document.body.append(place(field, 220, 200, 200, 44));
    above.focus();
    pressOnFocus("ArrowDown");
    expect(handleTVEdit()).toBe(true);
    expect(field.hasAttribute("inputmode")).toBe(false);

    // Android's keyboard leaves the last word "composing" when the tick comes.
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true }));
    await new Promise((done) => setTimeout(done, 5));
    expect(document.activeElement).toBe(document.body);
    await new Promise((done) => setTimeout(done, 200));
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("inputmode")).toBe("none");
    expect(handleTVEdit()).toBe(true);

    // The page may move on itself, as a finished form does.
    pressOnFocus("Enter");
    above.focus();
    await new Promise((done) => setTimeout(done, 200));
    expect(document.activeElement).toBe(above);
  });

  it("holds the keyboard on a field the page focuses itself", () => {
    // The command palette focuses its search when it opens. While Android's
    // keyboard owned that field, no D-pad press reached the page.
    const search = document.createElement("input");
    search.setAttribute("aria-label", "Command palette search");
    document.body.append(place(search, 240, 80, 460, 44));

    search.focus();

    expect(search.getAttribute("inputmode")).toBe("none");
    expect(handleTVEdit()).toBe(true);
    expect(search.hasAttribute("inputmode")).toBe(false);
    // Typing is now up to the keyboard; leaving and coming back holds it again.
    search.blur();
    search.focus();
    expect(search.getAttribute("inputmode")).toBe("none");
  });

  it("asks the app to send Select on to a combobox's active option, not open the keyboard", () => {
    const list = document.createElement("ul");
    list.id = "palette-list";
    const option = document.createElement("li");
    option.id = "palette-list-0";
    option.setAttribute("role", "option");
    list.append(option);
    const search = document.createElement("input");
    search.setAttribute("role", "combobox");
    search.setAttribute("aria-controls", "palette-list");
    search.setAttribute("aria-activedescendant", "palette-list-0");
    document.body.append(place(search, 240, 80, 460, 44), list);
    search.focus();

    // The app sends the Enter that the WebView drops on a field; the page's
    // own Enter handler then runs the option.
    expect(handleTVEdit()).toBe("select");
    expect(search.getAttribute("inputmode")).toBe("none");

    // With no active option it is a field like any other.
    search.removeAttribute("aria-activedescendant");
    expect(handleTVEdit()).toBe(true);
  });

  it("does not report a typeable field when focus is elsewhere", () => {
    button("Play", 220, 100).focus();
    expect(handleTVEdit()).toBe(false);
  });

  it("leaves Left and Right to a slider so the remote can adjust it", () => {
    const slider = document.createElement("input");
    slider.type = "range";
    document.body.append(place(slider, 220, 200, 320, 44));
    button("Beside", 600, 200);
    const below = button("Below", 220, 300);
    slider.focus();

    const right = pressOnFocus("ArrowRight");
    expect(document.activeElement).toBe(slider);
    expect(right.defaultPrevented).toBe(false);

    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(below);
  });

  it("passes an arrow key to the page, not the browser, when there is nowhere to move", () => {
    const only = button("Only", 220, 200);
    const seen: string[] = [];
    only.addEventListener("keydown", (event) => seen.push(event.key));
    only.focus();
    const scrollPage = vi.spyOn(window, "scrollBy").mockImplementation(() => {});

    const event = pressOnFocus("ArrowDown");

    // The page's own handlers still get it (the welcome tour pages on Right).
    expect(seen).toEqual(["ArrowDown"]);
    // The WebView's own spatial navigation would otherwise take it.
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(only);
    expect(scrollPage).toHaveBeenCalledWith({ top: window.innerHeight * 0.4, behavior: "smooth" });
    scrollPage.mockRestore();
  });

  it("scrolls a dialog's own content, not the page behind it, with nowhere to move", () => {
    const { next } = openDialog();
    const dialog = next.parentElement!;
    dialog.style.overflowY = "auto";
    Object.defineProperty(dialog, "scrollHeight", { configurable: true, value: 1_200 });
    Object.defineProperty(dialog, "clientHeight", { configurable: true, value: 420 });
    const scrollDialog = vi.fn();
    Object.defineProperty(dialog, "scrollBy", { configurable: true, value: scrollDialog });
    const scrollPage = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    next.focus();

    const event = pressOnFocus("ArrowDown");

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(next);
    expect(scrollDialog).toHaveBeenCalledWith({ top: 168, behavior: "smooth" });

    // A dialog that cannot scroll leaves the page behind it alone too.
    Object.defineProperty(dialog, "scrollHeight", { configurable: true, value: 420 });
    pressOnFocus("ArrowDown");
    expect(scrollDialog).toHaveBeenCalledTimes(1);
    expect(scrollPage).not.toHaveBeenCalled();
    scrollPage.mockRestore();
  });

  it("leaves a text field's own arrow keys alone when there is nowhere to move", () => {
    const field = document.createElement("input");
    document.body.append(place(field, 220, 200, 300, 44));
    field.focus();

    expect(pressOnFocus("ArrowLeft").defaultPrevented).toBe(false);
    expect(pressOnFocus("ArrowRight").defaultPrevented).toBe(false);
  });

  it("does not walk into the nav rail with Down at the end of a page, or out of it", () => {
    const nav = document.createElement("nav");
    nav.className = "nav-rail";
    nav.style.position = "fixed";
    document.body.append(place(nav, 10, 0, 160, 540));
    const calendar = button("Calendar", 25, 340, nav);
    const history = button("History", 25, 410, nav);
    const lastCard = button("Last card", 220, 100, document.body);
    place(lastCard, 220, 100, 220, 400);
    vi.spyOn(window, "scrollBy").mockImplementation(() => {});

    lastCard.focus();
    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(lastCard);

    history.focus();
    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(history);
    pressOnFocus("ArrowUp");
    expect(document.activeElement).toBe(calendar);
  });

  it("navigates the whole page when no dialog is open", () => {
    const first = button("First", 420, 300);
    button("Second", 420, 440);

    press("ArrowDown");

    expect(document.activeElement).toBe(first);
  });

  // After a route change the page itself has focus. It spans the whole screen,
  // so its middle is far below the first row of controls.
  function focusedPage() {
    const nav = button("Library", 20, 260);
    const search = button("Search", 220, 20, document.body);
    const page = document.createElement("section");
    page.tabIndex = -1;
    document.body.append(place(page, 200, 100, 740, 1400));
    const first = button("First card", 240, 140, page);
    const second = button("Second card", 420, 140, page);
    const lower = button("Card further down", 240, 760, page);
    page.focus();
    return { nav, search, page, first, second, lower };
  }

  it("stays on the menu item it used when that opens a page, so a ring is visible", () => {
    const nav = document.createElement("nav");
    document.body.append(nav);
    const library = button("Library", 20, 120, nav);
    library.setAttribute("aria-current", "page");
    const page = document.createElement("div");
    page.className = "route-frame";
    page.tabIndex = -1;
    document.body.append(place(page, 200, 0, 760, 540));
    const poster = button("Poster", 220, 120, page);

    page.focus();
    expect(document.activeElement).toBe(library);

    press("ArrowRight");
    expect(document.activeElement).toBe(poster);
  });

  it("enters a focused page at its first control on screen", () => {
    const { first, lower } = focusedPage();

    press("ArrowDown");

    expect(document.activeElement).toBe(first);
    expect(document.activeElement).not.toBe(lower);
  });

  it("starts Right from a focused page at the same first control", () => {
    const { first } = focusedPage();

    press("ArrowRight");

    expect(document.activeElement).toBe(first);
  });

  it.each(["the page itself", "a poster"])("goes Left from %s to the section you are in", (from) => {
    const nav = document.createElement("nav");
    nav.className = "nav-rail";
    document.body.append(place(nav, 0, 0, 150, 540));
    button("Collapse navigation", 60, 20, nav);
    const section = button("Calendar", 10, 440, nav);
    section.setAttribute("aria-current", "page");
    const page = document.createElement("div");
    page.tabIndex = -1;
    document.body.append(place(page, 188, 0, 760, 1500));
    const poster = button("Poster", 212, 20, page);
    (from === "a poster" ? poster : page).focus();
    pressOnFocus("ArrowLeft");
    expect(document.activeElement).toBe(section);
  });

  it("stops on a closed section's heading and never on what it hides", () => {
    const above = button("Glass blur", 240, 40);
    const details = document.createElement("details");
    document.body.append(place(details, 240, 120, 600, 64));
    const heading = document.createElement("summary");
    heading.tabIndex = 0;
    details.append(place(heading, 240, 120, 600, 64));
    // A closed section's controls keep a box in the layout in Chromium.
    const hidden = button("Reduced motion", 240, 200, details);
    const below = button("Reset", 240, 320);
    above.focus();
    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(heading);
    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(below);
    details.open = true;
    heading.focus();
    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(hidden);
  });

  it("leaves a focused page upward and to the side from its edges", () => {
    const { nav, search, page } = focusedPage();

    press("ArrowUp");
    expect(document.activeElement).toBe(search);

    page.focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(nav);
  });

  // Android Back reaches the page through window.__yawfTVBack. Dialogs close
  // on Escape (useModalA11y listens on window), so Back must send that first.
  it("closes the open dialog on the TV Back button instead of going back", async () => {
    const { next } = openDialog();
    next.focus();
    const keys: string[] = [];
    const listener = (event: KeyboardEvent) => keys.push(event.key);
    window.addEventListener("keydown", listener);

    expect(window.__yawfTVBack).toBe(handleTVBack);
    expect(window.__yawfTVBack?.()).toBe(true);
    // The answer comes back first; the dialog closes on the next task.
    expect(keys).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    window.removeEventListener("keydown", listener);
    expect(keys).toEqual(["Escape"]);
  });

  it("leaves Back to the native app when no dialog is open", async () => {
    button("Poster", 420, 300).focus();
    const keys: string[] = [];
    const listener = (event: KeyboardEvent) => keys.push(event.key);
    window.addEventListener("keydown", listener);

    expect(window.__yawfTVBack?.()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));

    window.removeEventListener("keydown", listener);
    expect(keys).toEqual([]);
  });

  it("removes the Back and Select hooks when navigation is uninstalled", () => {
    expect(window.__yawfTVEdit).toBe(handleTVEdit);
    uninstall();
    expect(window.__yawfTVBack).toBeUndefined();
    expect(window.__yawfTVEdit).toBeUndefined();
    uninstall = installTVSpatialNavigation();
  });

  // A title page is a fixed overlay with a sticky header holding its Back
  // button. Scrolled down, that header sits just above the stream rows.
  function titlePage() {
    const page = document.createElement("div");
    page.style.position = "fixed";
    document.body.append(place(page, 0, 0, 960, 540));
    const chrome = document.createElement("div");
    chrome.style.position = "sticky";
    page.append(place(chrome, 0, 0, 960, 70));
    const back = button("Back", 16, 16, chrome);
    // The row above has scrolled up out of view, behind the sticky header.
    const upper = place(button("1080p stream", 24, -40, page), 24, -40, 900, 44);
    const lower = place(button("480p stream", 24, 90, page), 24, 90, 900, 44);
    return { back, upper, lower };
  }

  it("moves Up to the stream row above before the sticky Back button", () => {
    const { upper, lower } = titlePage();
    lower.focus();

    press("ArrowUp");

    expect(document.activeElement).toBe(upper);
  });

  it("still reaches the sticky Back button when no row is above", () => {
    const { back, upper, lower } = titlePage();
    upper.remove();
    lower.focus();

    press("ArrowUp");

    expect(document.activeElement).toBe(back);
  });

  it("moves Down from the sticky Back button to the row below it", () => {
    const { back, lower } = titlePage();
    back.focus();

    press("ArrowDown");

    expect(document.activeElement).toBe(lower);
  });

  function skipLinkAndNav() {
    const skip = document.createElement("a");
    skip.className = "skip-to-content";
    skip.href = "#main-content";
    document.body.append(place(skip, 10, -60));
    const nav = document.createElement("nav");
    document.body.append(nav);
    button("Search", 20, 200, nav);
    const current = button("Discover", 20, 140, nav);
    current.setAttribute("aria-current", "page");
    return { skip, current };
  }

  it("starts on the current nav item when the app first focuses the skip link", () => {
    const { skip, current } = skipLinkAndNav();

    skip.focus();

    expect(document.activeElement).toBe(current);
  });

  it("moves off the skip link if it already had focus when navigation loaded", () => {
    // main.tsx loads this module after the page starts, so the WebView can
    // focus the skip link first.
    uninstall();
    const { skip, current } = skipLinkAndNav();
    skip.focus();
    expect(document.activeElement).toBe(skip);

    uninstall = installTVSpatialNavigation();

    expect(document.activeElement).toBe(current);
  });

  function openTour() {
    const tour = document.createElement("div");
    tour.className = "welcome-scrim";
    tour.setAttribute("role", "dialog");
    tour.setAttribute("aria-modal", "true");
    tour.tabIndex = -1;
    document.body.append(place(tour, 0, 0));
    button("Skip", 580, 80, tour);
    const foot = document.createElement("div");
    foot.className = "welcome-foot";
    tour.append(foot);
    const next = button("Next", 580, 420, foot);
    next.className = "btn btn-prominent";
    return { tour, next };
  }

  it("starts on Next, not on the menu behind it, when the tour is already open", async () => {
    const { skip } = skipLinkAndNav();
    const { tour, next } = openTour();
    tour.focus();

    skip.focus();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(next);
  });

  it("goes to the menu when a tour that was open from the start closes", async () => {
    const { current } = skipLinkAndNav();
    const { tour } = openTour();
    tour.focus();
    await new Promise((resolve) => setTimeout(resolve, 120));

    pressOnFocus("Enter");
    tour.remove();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(current);
  });

  it("starts on Next when the tour opened before navigation loaded", async () => {
    uninstall();
    const { tour, next } = openTour();
    tour.focus();

    uninstall = installTVSpatialNavigation();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(next);
  });

  it("leaves the skip link reachable once the remote has been used", () => {
    const { skip } = skipLinkAndNav();
    press("ArrowDown");

    skip.focus();

    expect(document.activeElement).toBe(skip);
  });

  it("lands the first press on the current nav item when nothing has focus", () => {
    const { current } = skipLinkAndNav();
    const content = button("See all", 840, 330);
    (document.activeElement as HTMLElement | null)?.blur();

    press("ArrowRight");
    expect(document.activeElement).toBe(current);

    press("ArrowRight");
    expect(document.activeElement).toBe(content);
  });

  it("puts focus back on the card that opened a dialog if closing it left focus nowhere", async () => {
    const card = button("Continue Synthetic Fixture Movie", 134, 156);
    card.focus();
    const { next } = openDialog();
    next.focus();
    // The dialog closes on Escape, but its own restore found nothing to focus.
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        next.closest('[aria-modal="true"]')?.remove();
        (document.activeElement as HTMLElement | null)?.blur();
      },
      { once: true },
    );

    press("Escape");
    expect(document.activeElement).toBe(document.body);
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(card);
  });

  it("scrolls back to the card a closed title returned focus to, if it moved off screen", async () => {
    // History moves the title just opened to the front of its list.
    const card = button("Signal Lines", 213, 94);
    card.focus();
    const { next } = openDialog();
    next.focus();
    const scrolled = vi.fn();
    card.scrollIntoView = scrolled;
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        next.closest('[aria-modal="true"]')?.remove();
        place(card, 213, -231);
        card.focus({ preventScroll: true });
      },
      { once: true },
    );

    pressOnFocus("Escape");

    await vi.waitFor(() => expect(scrolled).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" }));
    expect(document.activeElement).toBe(card);
  });

  it("moves focus to the control now in its place when the focused one is removed", async () => {
    // Watchlist: Select on a title's remove button removes the title, button
    // and all, and the next title slides into its place.
    const remove = button("Remove Signal Lines from watchlist", 360, 163);
    const nextRemove = button("Remove Synthetic Fixture Movie from watchlist", 600, 163);
    button("Show phone remote code", 752, 428);
    remove.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      remove.remove();
      place(nextRemove, 360, 163);
    });
    remove.focus();

    pressOnFocus("Enter");
    expect(document.activeElement).toBe(document.body);
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(nextRemove);
  });

  it("starts on the menu when signing in took longer than it waits", () => {
    const form = document.createElement("form");
    document.body.append(form);
    const signIn = button("Sign in", 420, 300, form);
    signIn.focus();
    pressOnFocus("ArrowRight");
    form.remove();
    const nav = document.createElement("nav");
    document.body.append(nav);
    const discover = button("Discover", 20, 60, nav);
    discover.setAttribute("aria-current", "page");
    button("Poster", 420, 300);
    expect(document.activeElement).toBe(document.body);

    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(discover);
  });

  it("never stops on the skip link above the page", () => {
    const skip = document.createElement("a");
    skip.className = "skip-to-content";
    skip.href = "#main";
    document.body.append(place(skip, 16, 0, 140, 40));
    const profile = button("Your profile", 880, 60);
    profile.focus();
    pressOnFocus("ArrowUp");
    expect(document.activeElement).toBe(profile);
  });

  it("starts the sign-in page on its first field after signing out", () => {
    // Signing out replaces the page and leaves nothing in focus. The field in
    // the middle of the screen is the password.
    press("Enter");
    const field = (top: number) => {
      const input = document.createElement("input");
      document.body.append(place(input, 280, top, 400, 52));
      return input;
    };
    const username = field(140);
    field(250);
    expect(document.activeElement).toBe(document.body);
    pressOnFocus("ArrowDown");
    expect(document.activeElement).toBe(username);
  });

  it("starts on the menu after signing in, not on what lies where the form was", async () => {
    const form = document.createElement("form");
    document.body.append(form);
    const signIn = button("Sign in", 420, 300, form);
    signIn.focus();
    const { skip } = openDialog();
    skip.focus();
    form.remove();
    const nav = document.createElement("nav");
    document.body.append(nav);
    const discover = button("Discover", 20, 60, nav);
    discover.setAttribute("aria-current", "page");
    button("Search field", 420, 300);
    window.addEventListener("keydown", () => skip.closest('[aria-modal="true"]')?.remove(), { once: true });

    press("Enter");
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(discover);
  });

  it("still restores focus when the control goes away a moment after Select", async () => {
    // The Watchlist removes the title after saving the change, so the
    // focused button is still there when Select is pressed.
    const remove = button("Remove Signal Lines from watchlist", 360, 163);
    const nextRemove = button("Remove Synthetic Fixture Movie from watchlist", 600, 163);
    remove.focus();

    pressOnFocus("Enter");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(document.activeElement).toBe(remove);
    remove.remove();
    place(nextRemove, 360, 163);
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(nextRemove);
  });

  it("leaves focus alone when the dialog restored it itself", async () => {
    const card = button("Card", 134, 156);
    const other = button("Other", 400, 156);
    card.focus();
    const { next } = openDialog();
    next.focus();
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        next.closest('[aria-modal="true"]')?.remove();
        other.focus();
      },
      { once: true },
    );

    press("Escape");
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(other);
  });

  /** A title page: it takes focus itself, and Play arrives with its data. */
  function openTitlePage() {
    const page = document.createElement("div");
    page.className = "detail";
    page.tabIndex = -1;
    page.setAttribute("role", "dialog");
    page.setAttribute("aria-modal", "true");
    document.body.append(place(page, 0, 0, 960, 540));
    const back = button("Back", 20, 20, page);
    const loaded = () => {
      const play = button("Play", 80, 300, page);
      play.className = "btn detail-play";
      return play;
    };
    return { page, back, loaded };
  }

  it("starts on Play when a title page opens, also when the title loads later", async () => {
    const { page, loaded } = openTitlePage();
    page.focus();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(document.activeElement).toBe(page);

    const play = loaded();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(play);
  });

  it("starts on the first title of a See all list, not on its Back button", async () => {
    const list = document.createElement("div");
    list.className = "browse";
    list.tabIndex = -1;
    list.setAttribute("role", "dialog");
    list.setAttribute("aria-modal", "true");
    document.body.append(place(list, 0, 0, 960, 540));
    button("Back", 20, 20, list);
    list.focus();

    const grid = document.createElement("div");
    grid.className = "browse-grid";
    list.append(grid);
    const first = button("Quiet Harbor", 40, 150, grid);
    first.className = "media-card";
    button("Glass Mountain", 220, 150, grid).className = "media-card";
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(first);
  });

  it("starts on the first stream when Play opens the list below", async () => {
    const { page } = openTitlePage();
    const list = document.createElement("section");
    list.className = "streams";
    page.append(list);
    const heading = document.createElement("h2");
    heading.className = "streams-title";
    heading.tabIndex = -1;
    list.append(place(heading, 30, 60));
    heading.focus();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(document.activeElement).toBe(heading);

    const first = button("1080p", 30, 300, list);
    first.className = "stream-row";
    button("480p", 30, 380, list).className = "stream-row";
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(first);
  });

  it("starts on the first stream of an episode, not on its Back button", async () => {
    openTitlePage();
    const page = document.createElement("div");
    page.className = "episode-streams";
    page.tabIndex = -1;
    page.setAttribute("role", "dialog");
    page.setAttribute("aria-modal", "true");
    document.body.append(place(page, 0, 0, 960, 540));
    button("Episodes", 20, 20, page);
    const first = button("1080p", 30, 300, page);
    first.className = "stream-row";

    page.focus();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(first);
  });

  it("starts on the profile in use when Who's watching opens", async () => {
    openTitlePage();
    const picker = document.createElement("div");
    picker.className = "profile-picker";
    picker.tabIndex = -1;
    picker.setAttribute("role", "dialog");
    picker.setAttribute("aria-modal", "true");
    document.body.append(place(picker, 0, 0, 960, 540));
    button("Kim", 200, 200, picker).className = "profile-tile";
    const inUse = button("Walker", 400, 200, picker);
    inUse.className = "profile-tile is-active";
    button("Close", 400, 440, picker);

    picker.focus();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(inUse);
  });

  it("starts on Close in the phone remote dialog, not on New code", async () => {
    openTitlePage();
    const dialog = document.createElement("div");
    dialog.className = "tv-pairing-dock";
    dialog.tabIndex = -1;
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(place(dialog, 300, 150, 360, 240));
    button("New code", 400, 280, dialog);
    const close = button("Close", 400, 330, dialog);
    close.className = "btn tv-pairing-close";

    dialog.focus();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(close);
  });

  it("goes back to Play when loading the title replaces the button", async () => {
    const { page, loaded } = openTitlePage();
    const first = loaded();
    page.focus();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(document.activeElement).toBe(first);

    first.remove();
    expect(document.activeElement).toBe(document.body);
    const second = loaded();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(document.activeElement).toBe(second);
  });

  it("leaves the remote where it was moved before Play had loaded", async () => {
    const { page, back, loaded } = openTitlePage();
    page.focus();
    press("ArrowDown");
    expect(document.activeElement).toBe(back);

    loaded();
    await new Promise((resolve) => setTimeout(resolve, 160));

    expect(document.activeElement).toBe(back);
  });

  it("does not scroll a title page back up to Play", async () => {
    const { page, loaded } = openTitlePage();
    loaded();
    page.scrollTop = 600;
    page.focus();
    await new Promise((resolve) => setTimeout(resolve, 160));

    expect(document.activeElement).toBe(page);
  });
});
