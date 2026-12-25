// What was typed in Settings but not saved when the screen was left. It stays
// for as long as the app is open. The menu marks Settings meanwhile, through an
// attribute and Settings.css, so that nothing here is loaded before Settings is.

import type { AppSettings } from "../../data/settings";

export interface UnsavedSettings {
  profileId: string;
  /** The stored settings the changes were made to. */
  base: AppSettings;
  draft: AppSettings;
  /** The category that was changed last; Settings opens there again. */
  tab: string;
}

let kept: UnsavedSettings | null = null;

export function keepUnsavedSettings(next: UnsavedSettings | null): void {
  kept = next;
  document.documentElement.toggleAttribute("data-unsaved-settings", next != null);
}

export function unsavedSettingsOf(profileId: string): UnsavedSettings | null {
  return kept?.profileId === profileId ? kept : null;
}
