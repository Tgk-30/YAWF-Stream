// What was typed in Settings but not saved when the screen was left. It stays
// for as long as the app is open. The menu marks Settings meanwhile, through an
// attribute and Settings.css, so that nothing here is loaded before Settings is.

import type { AppSettings } from "../../data/settings";
import { PROFILE_CHANGED_EVENT } from "../../lib/serverFetch";

export interface UnsavedSettings {
  profileId: string;
  /** The stored settings the changes were made to. */
  base: AppSettings;
  draft: AppSettings;
  /** The category that was changed last; Settings opens there again. */
  tab: string;
}

const kept = new Map<string, UnsavedSettings>();
let shownProfile: string | null = null;

function mark(profileId: string | null): void {
  shownProfile = profileId;
  document.documentElement.toggleAttribute(
    "data-unsaved-settings",
    profileId != null && kept.has(profileId),
  );
}

/** Null forgets the changes of every profile. */
export function keepUnsavedSettings(next: UnsavedSettings | null): void {
  if (next == null) kept.clear();
  else kept.set(next.profileId, next);
  mark(next?.profileId ?? shownProfile);
}

export function forgetUnsavedSettings(profileId: string): void {
  kept.delete(profileId);
  mark(profileId);
}

export function unsavedSettingsOf(profileId: string): UnsavedSettings | null {
  return kept.get(profileId) ?? null;
}

if (typeof window !== "undefined") {
  window.addEventListener(PROFILE_CHANGED_EVENT, (event) => mark((event as CustomEvent<string>).detail));
}
