import { useEffect, useRef } from "react";
import { SERVER_RETURNED_EVENT } from "./serverFetch";

/** Loads a page that failed once more when the server is back, so nobody has to
 * press "Try again" for something that already works. */
export function useRetryWhenServerReturns(failed: boolean, retry: () => void): void {
  const retryRef = useRef(retry);
  retryRef.current = retry;
  useEffect(() => {
    if (!failed) return;
    const again = () => retryRef.current();
    window.addEventListener(SERVER_RETURNED_EVENT, again);
    return () => window.removeEventListener(SERVER_RETURNED_EVENT, again);
  }, [failed]);
}
