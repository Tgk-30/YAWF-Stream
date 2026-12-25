/** Where a picked Settings search result ends up: scrolled into view, its
 *  folded group opened, marked for a moment. The page is found by the words on
 *  it, so the search index stays the only list to maintain. */

const NAMES = "label, legend, summary, h2, h3, h4, strong, span, button, [aria-label], input[placeholder]";
const BLOCKS = ".settings-field, .settings-toggle, .settings-section, .settings-source, details, label, section";
const NAVIGATION = ".settings-search, .settings-tabs, .settings-tab-select, .sr-only";

const STEP_MS = 120;
/** A page that loads from the server first needs a moment. */
const GIVE_UP_AFTER = 40;
const MARK_MS = 2400;

const plain = (text: string | null) =>
  (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** False for the phone version of a control on a desktop, and the reverse. A
 *  setting inside a closed group still counts. */
function isLaidOut(el: HTMLElement): boolean {
  for (let at: HTMLElement | null = el; at != null; at = at.parentElement) {
    if (getComputedStyle(at).display === "none") return false;
  }
  return true;
}

function findSetting(root: HTMLElement, names: string[]): HTMLElement | null {
  const all = [...root.querySelectorAll<HTMLElement>(NAMES)].filter(
    (el) => el.closest(NAVIGATION) == null,
  );
  for (const name of names.map(plain)) {
    const el = all.find(
      (e) =>
        (plain(e.textContent) === name ||
          plain(e.getAttribute("aria-label")) === name ||
          plain(e.getAttribute("placeholder")) === name) &&
        isLaidOut(e),
    );
    if (el != null) return el;
  }
  return null;
}

/** Goes to the setting with the first of these names that is on the page. */
export function revealSetting(root: HTMLElement, names: string[]): void {
  let tries = 0;
  let lastTop: number | null = null;
  const step = () => {
    if (!root.isConnected || ++tries > GIVE_UP_AFTER) return;
    const el = findSetting(root, names);
    if (el == null) {
      window.setTimeout(step, STEP_MS);
      return;
    }
    for (
      let group = el.closest("details");
      group != null;
      group = group.parentElement?.closest("details") ?? null
    ) {
      group.open = true;
    }
    el.scrollIntoView({ block: "center" });
    // Sections off screen only have an estimated height, so the first scroll
    // can land beside the setting. Repeat until it stays put.
    const top = el.getBoundingClientRect().top;
    if (lastTop == null || Math.abs(top - lastTop) > 2) {
      lastTop = top;
      window.setTimeout(step, STEP_MS);
      return;
    }
    // Mark the setting's own row or card, but not a group many screens long.
    const around = el.closest<HTMLElement>(BLOCKS);
    const block =
      around != null && around.offsetHeight <= window.innerHeight / 2 ? around : el;
    block.tabIndex = block.hasAttribute("tabindex") ? block.tabIndex : -1;
    block.focus({ preventScroll: true });
    block.classList.add("settings-found");
    window.setTimeout(() => block.classList.remove("settings-found"), MARK_MS);
  };
  window.setTimeout(step, 0);
}
