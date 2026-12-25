import { useCallback, useEffect, useRef, useState } from "react";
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

/** The same for what a page loads without a message of its own, such as the
 * marks for watched titles. Call `missed` when a load failed; the number goes
 * up when the server is back, so an effect that depends on it loads again. */
export function useQuietRetry(): readonly [round: number, missed: () => void] {
  const [round, setRound] = useState(0);
  const missedRef = useRef(false);
  useEffect(() => {
    const again = () => {
      if (!missedRef.current) return;
      missedRef.current = false;
      setRound((n) => n + 1);
    };
    window.addEventListener(SERVER_RETURNED_EVENT, again);
    return () => window.removeEventListener(SERVER_RETURNED_EVENT, again);
  }, []);
  return [round, useCallback(() => { missedRef.current = true; }, [])];
}
