import { useEffect, type RefObject } from "react";

/** Keep a row that shows its first card there when the window changes size.
 *
 * Rows snap to their cards, and a browser snaps again after a resize. While a
 * short row fits completely, every card counts as snapped. Older Android web
 * engines then stay with the last one, so turning the phone upright showed the
 * end of the row. */
export function useKeepRowStart(rowRef: RefObject<HTMLElement | null>, filled: boolean): void {
  useEffect(() => {
    const row = rowRef.current;
    if (row == null) return;
    let atStart = row.scrollLeft < 2;
    let timer: number | undefined;
    const onScroll = () => {
      if (timer == null) atStart = row.scrollLeft < 2;
    };
    const onResize = () => {
      window.clearTimeout(timer);
      // The browser snaps after its own layout, and turning a phone resizes twice.
      timer = window.setTimeout(() => {
        timer = undefined;
        if (atStart && row.scrollLeft !== 0) row.scrollLeft = 0;
        else atStart = row.scrollLeft < 2;
      }, 250);
    };
    row.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      window.clearTimeout(timer);
      row.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
  }, [rowRef, filled]);
}
