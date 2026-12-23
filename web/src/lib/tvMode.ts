const TV_QUERY_KEY = "tv";

export function isTVMode(location: Pick<Location, "pathname" | "search"> = window.location): boolean {
  const path = location.pathname.replace(/\/+$/, "");
  return (
    path.endsWith("/tv") ||
    new URLSearchParams(location.search).get(TV_QUERY_KEY) === "1"
  );
}

export function isPhoneRemoteRoute(
  location: Pick<Location, "pathname"> = window.location,
): boolean {
  return location.pathname.replace(/\/+$/, "").endsWith("/remote");
}
