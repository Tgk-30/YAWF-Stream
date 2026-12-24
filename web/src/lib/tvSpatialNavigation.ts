/** D-pad navigation for the Android TV app. Only TVs load this module (see
 *  main.tsx), so it stays out of every other platform's startup download. */
type FocusCandidate = Pick<HTMLElement, "getBoundingClientRect">;
type Direction = "left" | "right" | "up" | "down";

export function nextSpatialCandidate<T extends FocusCandidate>(
  current: FocusCandidate,
  candidates: readonly T[],
  direction: Direction,
): T | null {
  const from = current.getBoundingClientRect();
  const fromX = from.left + from.width / 2;
  const fromY = from.top + from.height / 2;
  const horizontal = direction === "left" || direction === "right";
  type Scored = { candidate: T; inBeam: boolean; score: number; primary: number; far: number; weighted: number };
  // Like Android's focus search, a control overlapping the current one on the
  // cross axis (in its "beam") beats a control outside it. Sideways that always
  // holds. Up and down it holds only while the other control is not a whole
  // row closer; otherwise, an aligned control far away would skip every row
  // between (the checkbox rows in Settings, for one). Controls outside the
  // beam compare as Android compares them, by distance with the direction of
  // travel weighted 13 to 1, so the next row comes before a better-aligned
  // control two rows on.
  const better = (a: Scored, b: Scored) => {
    if (a.inBeam && b.inBeam) return a.score < b.score;
    if (a.inBeam !== b.inBeam) {
      const beam = a.inBeam ? a : b;
      const other = a.inBeam ? b : a;
      if (horizontal || beam.primary < other.far) return a === beam;
    }
    return a.weighted < b.weighted;
  };
  let best: Scored | null = null;

  for (const candidate of candidates) {
    if (candidate === current) continue;
    const rect = candidate.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const right = rect.left + rect.width;
    const bottom = rect.top + rect.height;
    // The candidate must start past the current control's middle in the
    // requested direction. A focused card lifts above its neighbours, so a
    // centre-only test would treat the next card in the same row as "below".
    const beyond =
      direction === "left" ? right < fromX : direction === "right" ? rect.left > fromX : direction === "up" ? bottom < fromY : rect.top > fromY;
    const ahead =
      direction === "left" ? fromX - x : direction === "right" ? x - fromX : direction === "up" ? fromY - y : y - fromY;
    // A small button on a card (Remove, on a poster) lies inside the card's box.
    // Towards the middle of the card, the card itself comes next.
    const under =
      rect.left <= from.left &&
      rect.top <= from.top &&
      right >= from.left + from.width &&
      bottom >= from.top + from.height &&
      !(candidate as { contains?: Node["contains"] }).contains?.(current as unknown as Node);
    if ((!beyond && !under) || ahead <= 1) continue;
    // Measure between edges, not centres: a full-width row directly below a
    // small chip is the next stop, even though its centre is far to the side.
    const primary = Math.max(
      0,
      direction === "left"
        ? from.left - right
        : direction === "right"
          ? rect.left - (from.left + from.width)
          : direction === "up"
            ? from.top - bottom
            : rect.top - (from.top + from.height),
    );
    const cross = horizontal
      ? Math.max(0, rect.top - (from.top + from.height), from.top - bottom)
      : Math.max(0, rect.left - (from.left + from.width), from.left - right);
    // Within the beam the nearest control wins, and centre offset only
    // breaks ties.
    const inBeam = cross === 0;
    const centerOffset = horizontal ? Math.abs(y - fromY) : Math.abs(x - fromX);
    const score = primary + centerOffset * 0.001;
    // How far the candidate's far edge lies in the direction of travel.
    const far =
      direction === "left"
        ? from.left - rect.left
        : direction === "right"
          ? right - (from.left + from.width)
          : direction === "up"
            ? from.top - rect.top
            : bottom - (from.top + from.height);
    const weighted = 13 * primary * primary + centerOffset * centerOffset;
    const scored: Scored = { candidate, inBeam, score, primary, far, weighted };
    if (best == null || better(scored, best)) best = scored;
  }
  return best?.candidate ?? null;
}

/** Focus on a container (the page itself after a route change, for example)
 *  rather than on a control in it. Measuring from the container's middle would
 *  skip everything above that line, so Down and Right enter it at its first
 *  control on screen, and Up and Left leave it from its own edge. */
export function nextFromContainer<T extends FocusCandidate>(
  container: FocusCandidate,
  inside: readonly T[],
  outside: readonly T[],
  direction: Direction,
  viewport: { width: number; height: number },
): T | null {
  const box = container.getBoundingClientRect();
  const left = Math.max(box.left, 0);
  const top = Math.max(box.top, 0);
  const right = Math.min(box.left + box.width, viewport.width);
  const bottom = Math.min(box.top + box.height, viewport.height);
  if (direction === "down" || direction === "right") {
    const onScreen = inside.filter((candidate) => {
      const rect = candidate.getBoundingClientRect();
      return rect.top + rect.height > 0 && rect.top < viewport.height && rect.left + rect.width > 0 && rect.left < viewport.width;
    });
    const pool = onScreen.length > 0 ? onScreen : inside;
    // Reading order: the top row first (within a small tolerance, since
    // controls in one row rarely share an exact top), then the leftmost.
    const firstTop = Math.min(...pool.map((candidate) => candidate.getBoundingClientRect().top));
    const firstRow = pool.filter((candidate) => candidate.getBoundingClientRect().top <= firstTop + 24);
    return firstRow.reduce<T | null>(
      (best, candidate) =>
        best == null || candidate.getBoundingClientRect().left < best.getBoundingClientRect().left ? candidate : best,
      null,
    );
  }
  const edge =
    direction === "up"
      ? { left, top, width: Math.max(0, right - left), height: 0 }
      : { left, top, width: 0, height: Math.max(0, bottom - top) };
  return nextSpatialCandidate({ getBoundingClientRect: () => edge as DOMRect }, outside, direction);
}

// Grid cells count even when out of the tab order: a grid (the release
// calendar) keeps only its selected cell there, and the remote moves to any.
const GRID_CELL = '[role="gridcell"]';
const FOCUSABLE =
  `button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"]), ${GRID_CELL}[tabindex]`;

/** Inside a closed `<details>`, and not its summary. Such a control keeps its
 *  size and place in the layout but cannot take focus, so choosing it as the
 *  next stop would leave the remote stuck on the control above it. */
function inClosedDetails(element: HTMLElement): boolean {
  let details = element.closest("details:not([open])");
  while (details != null) {
    if (details.querySelector(":scope > summary")?.contains(element) !== true) return true;
    details = details.parentElement?.closest("details:not([open])") ?? null;
  }
  return false;
}

const visible = (element: HTMLElement) => {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && !inClosedDetails(element);
};

/** Controls the remote can move to inside a scope: inert subtrees and
 *  aria-hidden controls are behind a cover, and hidden ones cannot show focus. */
function focusCandidates(scope: HTMLElement | Document): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (candidate) =>
      candidate.getAttribute("aria-hidden") !== "true" &&
      candidate.closest("[inert]") == null &&
      // "Skip to content" is for the Tab key. Up from the top row reached it.
      // The invisible cover behind a menu is for a tap. The remote has Back.
      !candidate.matches('.skip-to-content, [class*="-scrim"]') &&
      visible(candidate),
  );
}

/** The open modal the remote must stay inside: the last visible, non-inert
 *  `aria-modal` dialog in document order, so a nested or later-opened dialog
 *  wins. Without one, the whole document. */
function navigationScope(): HTMLElement | Document {
  const open = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter(
    (dialog) =>
      dialog.closest("[inert]") == null &&
      dialog.getAttribute("aria-hidden") !== "true" &&
      visible(dialog),
  );
  return open[open.length - 1] ?? document;
}

/** The nearest fixed or sticky box an element floats in, or null for page
 *  content. A sticky header (a title page's Back button) sits above the rows
 *  it scrolls over, so measured purely by position it is often the "nearest"
 *  control above whatever row has focus. */
function floatingLayer(element: Element, cache: Map<Element, Element | null>): Element | null {
  if (cache.has(element)) return cache.get(element)!;
  let layer: Element | null = null;
  if (element !== document.body && element !== document.documentElement) {
    const position = getComputedStyle(element).position;
    layer =
      position === "fixed" || position === "sticky"
        ? element
        : element.parentElement == null
          ? null
          : floatingLayer(element.parentElement, cache);
  }
  cache.set(element, layer);
  return layer;
}

/** The TV app's Back button. An open dialog closes the way Escape closes it,
 *  and the native app only goes back in history when this returns false, so
 *  Back never leaves a dialog open over the page it returned to. */
export function handleTVBack(): boolean {
  if (navigationScope() === document) return false;
  // Answer the native app at once and close the dialog on the next task:
  // closing can re-render a whole title page, and a slow answer would make
  // the app fall back to its own Back as well.
  setTimeout(() => {
    const scope = navigationScope();
    if (scope === document) return;
    const dialog = scope as HTMLElement;
    const active = document.activeElement;
    const target = active instanceof HTMLElement && dialog.contains(active) ? active : dialog;
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  }, 0);
  return true;
}

// Android opens its on-screen keyboard as soon as a text field takes focus,
// and the next D-pad presses then type into it. When the remote moves onto a
// field, the field holds the keyboard back (inputmode "none") until Select:
// the TV app then calls handleTVEdit and opens the keyboard itself.
const TEXT_ENTRY =
  'textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="color"]):not([type="file"]):not([type="hidden"]):not([type="image"])';
const heldKeyboard = new WeakMap<HTMLElement, { inputMode: string | null; readOnly?: boolean }>();
// For these types the WebView opens a keyboard even with inputmode "none", but
// not for a read-only field, so they are held that way too.
const ignoresInputMode = (element: HTMLElement): element is HTMLInputElement =>
  element.matches('input[type="number"], input[type="url"], input[type="email"], input[type="tel"]');

function holdKeyboard(element: HTMLElement) {
  if (heldKeyboard.has(element) || !element.matches(TEXT_ENTRY)) return;
  const inputMode = element.getAttribute("inputmode");
  if (ignoresInputMode(element)) {
    heldKeyboard.set(element, { inputMode, readOnly: element.readOnly });
    element.readOnly = true;
  } else {
    heldKeyboard.set(element, { inputMode });
  }
  element.setAttribute("inputmode", "none");
}

function releaseKeyboard(element: HTMLElement): boolean {
  const own = heldKeyboard.get(element);
  if (own == null) return false;
  heldKeyboard.delete(element);
  if (own.readOnly != null && ignoresInputMode(element)) element.readOnly = own.readOnly;
  if (own.inputMode == null) element.removeAttribute("inputmode");
  else element.setAttribute("inputmode", own.inputMode);
  return true;
}

/** The keyboard's tick is Enter. The keyboard would stay on top of what that
 *  did: search results, or the line saying the password was wrong. Leaving the
 *  field and returning closes it, and the remote still stands on the field. */
function closeKeyboardAfterEnter() {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement) || !field.matches(TEXT_ENTRY) || heldKeyboard.has(field)) return;
  setTimeout(() => {
    if (document.activeElement !== field || heldKeyboard.has(field)) return;
    field.blur();
    // Android only closes it if the page has no field in focus for a moment.
    setTimeout(() => {
      if (document.activeElement === document.body && field.isConnected) field.focus({ preventScroll: true });
    }, 120);
  }, 0);
}

/** The TV app's Select. true: a held field is focused; it is typeable
 *  again and the app opens the keyboard. "select": a combobox with an active
 *  option (the command palette), where Select picks the option; the field
 *  stays held and the app sends the Enter the WebView dropped. */
export function handleTVEdit(): boolean | "select" {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  const option = active.getAttribute("role") === "combobox"
    ? active.getAttribute("aria-activedescendant")
    : null;
  if (option != null && option !== "" && document.getElementById(option) != null) {
    return heldKeyboard.has(active) ? "select" : false;
  }
  return releaseKeyboard(active);
}

declare global {
  interface Window {
    __yawfTVBack?: () => boolean;
    __yawfTVEdit?: () => boolean | "select";
  }
}

/** With nowhere to move, scroll the nearest area that can, one step, as the
 *  browser would. Its own TV spatial navigation must not have the key: it
 *  can focus a decorative or hidden part of a card, where Select then acts,
 *  and it scrolls the page behind an open dialog. */
function scrollInstead(current: HTMLElement, scope: HTMLElement | Document, direction: Direction): void {
  const vertical = direction === "up" || direction === "down";
  const sign = direction === "down" || direction === "right" ? 1 : -1;
  for (let element: HTMLElement | null = current; element != null && element !== document.body; element = element.parentElement) {
    const style = getComputedStyle(element);
    const overflow = vertical ? style.overflowY : style.overflowX;
    const room = vertical
      ? element.scrollHeight - element.clientHeight
      : element.scrollWidth - element.clientWidth;
    if (room > 1 && (overflow === "auto" || overflow === "scroll")) {
      const step = (vertical ? element.clientHeight : element.clientWidth) * 0.4;
      element.scrollBy(vertical ? { top: sign * step, behavior: "smooth" } : { left: sign * step, behavior: "smooth" });
      return;
    }
    // A dialog's own content scrolls; the page behind it stays put.
    if (element === scope) return;
  }
  if (scope !== document) return;
  const step = (vertical ? window.innerHeight : window.innerWidth) * 0.4;
  window.scrollBy(vertical ? { top: sign * step, behavior: "smooth" } : { left: sign * step, behavior: "smooth" });
}

/** What takes focus as a whole when it opens, and the button the remote starts
 *  on: Play, Resume or Set up streaming on a title page, Next in the welcome
 *  tour, the first title in a "See all" list, the first stream in a list of
 *  streams, the profile now in use, Close on the phone remote's code. */
const START_ON: [holder: string, button: string][] = [
  [".detail", ".detail-play:not([disabled])"],
  [".welcome-scrim", ".welcome-foot .btn-prominent"],
  [".browse", ".browse-grid button.media-card:not([disabled])"],
  [".streams-title, .episode-streams", "button.stream-row:not([disabled])"],
  [".profile-picker", ".profile-tile.is-active:not([disabled])"],
  [".tv-pairing-dock", ".tv-pairing-close"],
];

const inNavRail = (element: Element) => element.closest(".nav-rail") != null;

/** Up and Down stay among controls in the same layer as the focused one
 *  (page content, the nav rail, a title page, its sticky header) while that
 *  layer has anything in that direction, and only then cross into another.
 *  They never cross between the nav rail and the page: at the end of a list
 *  Down stays put rather than walking down the nav. Left and Right do that. */
function nextInLayer(current: HTMLElement, candidates: HTMLElement[], direction: Direction): HTMLElement | null {
  if (direction === "up" || direction === "down") {
    const cache = new Map<Element, Element | null>();
    const layer = floatingLayer(current, cache);
    const same = candidates.filter((candidate) => floatingLayer(candidate, cache) === layer);
    const next = nextSpatialCandidate(current, same, direction);
    if (next != null) return next;
    const rail = inNavRail(current);
    return nextSpatialCandidate(
      current,
      candidates.filter((candidate) => inNavRail(candidate) === rail),
      direction,
    );
  }
  return nextSpatialCandidate(current, candidates, direction);
}

export function installTVSpatialNavigation(): () => void {
  window.__yawfTVBack = handleTVBack;
  window.__yawfTVEdit = handleTVEdit;
  // When the TV app focuses the page after it loads, the WebView sometimes
  // gives focus to its first control, the "Skip to content" link above the
  // nav, and sometimes to nothing. Either way, start on the current nav item,
  // or in the dialog that covers it, until the remote has been used.
  let pressed = false;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  // Some pages take focus as a whole when they open (see START_ON). That shows
  // no ring anywhere, OK does nothing, and the first press landed on a title
  // page's Back button. Start on the main button instead, unless the remote
  // moved first. This watches for ten seconds, because loading a title or its
  // streams brings the button later, or replaces it.
  const startInside = (holder: HTMLElement, button: string, attempt = 0) => {
    clearTimeout(startTimer);
    startTimer = setTimeout(() => {
      const active = document.activeElement;
      // The heading of a list takes focus for the list below it.
      const within = holder.matches(".streams-title") ? holder.closest(".streams") : holder;
      const first = within?.querySelector<HTMLElement>(button) ?? null;
      if (!holder.isConnected || holder.scrollTop > 0 || (active !== holder && active !== document.body && active !== first)) return;
      const scope = navigationScope();
      if (first != null && active !== first && scope.contains(holder) && visible(first)) focusAgain(first);
      if (attempt < 200) startInside(holder, button, attempt + 1);
    }, 50);
  };
  const startIfOpening = (target: HTMLElement) => {
    const start = START_ON.find(([holder]) => target.matches(holder));
    if (start != null) startInside(target, start[1]);
  };
  const currentNavItem = () => document.querySelector<HTMLElement>('nav [aria-current="page"]');
  const leaveSkipLink = () => {
    const front = navigationScope();
    (front instanceof HTMLElement ? front : currentNavItem())?.focus({ preventScroll: true });
  };
  // The last control focused outside any dialog. When a dialog closes, the
  // dialog itself returns focus to whatever opened it, but a title page that
  // loads lazily can find focus already gone, leaving the remote nowhere.
  let lastOutside: HTMLElement | null = null;
  // Where that control last was on screen. Removing a title from the
  // Watchlist removes its focused button too, and the next title slides into
  // the same place.
  let lastOutsideBox: DOMRect | null = null;
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || target === document.body) return;
    // A field the page focuses itself (the command palette, an autofocused
    // form) gets the same hold: while Android's keyboard owns a field, the
    // D-pad never reaches the page, so the remote could not leave it.
    holdKeyboard(target);
    if (!pressed && target.matches(".skip-to-content")) {
      leaveSkipLink();
      return;
    }
    // Opening a page from the menu gives focus to the page as a whole, which
    // shows no ring anywhere. The remote stays on the menu item it used.
    if (target.matches(".route-frame")) {
      const item = currentNavItem();
      if (item != null && visible(item)) {
        focusAgain(item);
        return;
      }
    }
    startIfOpening(target);
    if (target.closest('[aria-modal="true"]') == null) {
      lastOutside = target;
      lastOutsideBox = target.getBoundingClientRect();
    }
  };
  document.addEventListener("focusin", onFocusIn);
  const onFocusOut = (event: FocusEvent) => {
    if (event.target instanceof HTMLElement) releaseKeyboard(event.target);
  };
  document.addEventListener("focusout", onFocusOut);
  // This module loads after the page starts, so the WebView may have focused
  // the skip link already, or the tour may be open.
  const early = document.activeElement;
  if (early instanceof HTMLElement && early.matches(".skip-to-content")) leaveSkipLink();
  else if (early instanceof HTMLElement) {
    holdKeyboard(early);
    startIfOpening(early);
  }
  let restoreTimer: ReturnType<typeof setTimeout> | undefined;
  const focusAgain = (target: HTMLElement) => {
    holdKeyboard(target);
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  // Keeps checking for a second: what Select did (closing a dialog, removing
  // a title) can finish a little later.
  const restoreLostFocus = (attempt = 0) => {
    clearTimeout(restoreTimer);
    restoreTimer = setTimeout(() => {
      if (document.activeElement === document.body && navigationScope() === document) {
        const target = lastOutside;
        if (target != null && target.isConnected && target.closest("[inert]") == null && visible(target)) {
          focusAgain(target);
          return;
        }
        // Signing in replaces the whole page. What now lies where the password
        // field was is a matter of chance, so start on the menu. The same goes
        // when nothing had focus before, such as after a tour that was open
        // from the start.
        const start = currentNavItem();
        const noPlace = target == null || (!target.isConnected && target.closest("form") != null);
        if (noPlace && start != null && visible(start)) {
          focusAgain(start);
          return;
        }
        if (target != null && !target.isConnected && lastOutsideBox != null) {
          const box = lastOutsideBox;
          const centre = (rect: DOMRect) => [rect.left + rect.width / 2, rect.top + rect.height / 2];
          const [x, y] = centre(box);
          const nearest = focusCandidates(document).reduce<{ element: HTMLElement; distance: number } | null>(
            (best, candidate) => {
              const [cx, cy] = centre(candidate.getBoundingClientRect());
              const distance = Math.hypot(cx - x, cy - y);
              return best == null || distance < best.distance ? { element: candidate, distance } : best;
            },
            null,
          );
          if (nearest != null) {
            focusAgain(nearest.element);
            return;
          }
        }
      }
      // Closing a title gives focus back to its card without scrolling. In
      // History the title just opened moves to the front, and its card with
      // it, sometimes off the screen.
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.matches(FOCUSABLE) && navigationScope() === document) {
        const rect = active.getBoundingClientRect();
        if (rect.top < 0 || rect.top + rect.height > window.innerHeight) {
          active.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }
      if (attempt < 20) restoreLostFocus(attempt + 1);
    }, 50);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const firstPress = !pressed;
    pressed = true;
    // Smooth scrolling moves the focused control after it takes focus.
    if (document.activeElement === lastOutside && lastOutside != null) lastOutsideBox = lastOutside.getBoundingClientRect();
    // Escape, Enter or Space can close a dialog (Back sends Escape).
    if (event.key === "Escape" || event.key === "Enter" || event.key === " ") restoreLostFocus();
    // Android still calls the last word unfinished here (isComposing).
    if (event.key === "Enter") closeKeyboardAfterEnter();
    const direction =
      event.key === "ArrowLeft"
        ? "left"
        : event.key === "ArrowRight"
          ? "right"
          : event.key === "ArrowUp"
            ? "up"
            : event.key === "ArrowDown"
              ? "down"
              : null;
    if (direction == null) return;
    const current = document.activeElement;
    if (!(current instanceof HTMLElement)) return;
    // A slider keeps Left and Right, so the remote can adjust it; Up and
    // Down still leave it.
    if ((direction === "left" || direction === "right") && current.matches('input[type="range"], [role="slider"]')) return;
    if (current === document.body && navigationScope() === document) {
      const menu = currentNavItem();
      // The sign-in page has no menu. Start on its first field, not on the
      // one in the middle of the screen, which is the password.
      // A slow server can take longer to sign in than restoreLostFocus waits.
      const signedIn = lastOutside != null && !lastOutside.isConnected && lastOutside.closest("form") != null;
      const start = menu == null ? focusCandidates(document)[0] : firstPress || signedIn ? menu : null;
      if (start != null && visible(start)) {
        event.preventDefault();
        event.stopPropagation();
        start.focus({ preventScroll: true });
        return;
      }
    }
    // An open modal (the welcome tour, a dialog, the player) keeps the remote
    // inside it: controls behind its scrim stay focusable in the DOM, and
    // moving there would hide the focus and act on an unseen control. Inert
    // controls cannot take focus, so they are never candidates either.
    const scope = navigationScope();
    const candidates = focusCandidates(scope);
    const outside = scope !== document && !(scope as HTMLElement).contains(current);
    const inside =
      current === document.body || candidates.includes(current)
        ? []
        : candidates.filter((candidate) => current.contains(candidate));
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    // A calendar day holds its releases: Down from the day enters them, and
    // Up from a release returns to its day rather than skipping a week.
    const dayItems =
      direction === "down" && current.matches(GRID_CELL)
        ? candidates.filter((candidate) => candidate !== current && current.contains(candidate))
        : [];
    const day = direction === "up" ? current.parentElement?.closest<HTMLElement>(GRID_CELL) : null;
    let next: HTMLElement | null;
    if (day != null && candidates.includes(day)) next = day;
    else if (dayItems.length > 0) next = nextFromContainer(current, dayItems, [], direction, viewport);
    else if (inside.length > 0)
      next = nextFromContainer(
        current,
        inside,
        candidates.filter((candidate) => !current.contains(candidate)),
        direction,
        viewport,
      );
    else next = nextInLayer(current, candidates, direction);
    if (next == null && outside) next = candidates[0] ?? null;
    // Left into the menu goes to the section you are in, not to the menu's
    // collapse button or whatever else is level with the control you leave.
    if (direction === "left" && next != null && inNavRail(next) && !inNavRail(current)) {
      const section = currentNavItem();
      if (section != null && candidates.includes(section)) next = section;
    }
    if (next == null) {
      // A text field keeps its caret keys and a list its own choice.
      if (current.matches(`${TEXT_ENTRY}, select`)) return;
      // The page's own handlers still see the key (the welcome tour pages on
      // Right); only the browser's default is replaced.
      event.preventDefault();
      scrollInstead(current, scope, direction);
      return;
    }
    // This runs before the page's own key handlers (see below) and the move
    // is the whole answer: a choice group, the 1-10 rating or the calendar
    // grid would otherwise also act on the same press and change a value.
    event.preventDefault();
    event.stopPropagation();
    holdKeyboard(next);
    next.focus({ preventScroll: true });
    next.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
  };
  // Capture: the remote's arrow keys reach this before any control's own
  // handler. A press with nowhere to move still reaches the page's handlers.
  document.addEventListener("keydown", onKeyDown, true);
  return () => {
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", onFocusOut);
    clearTimeout(restoreTimer);
    clearTimeout(startTimer);
    if (window.__yawfTVBack === handleTVBack) delete window.__yawfTVBack;
    if (window.__yawfTVEdit === handleTVEdit) delete window.__yawfTVEdit;
  };
}
