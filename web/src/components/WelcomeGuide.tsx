// WelcomeGuide - a short, beautiful feature tour shown once to new users (after
// the setup onboarding) and re-openable from Settings / ⌘K. It introduces the
// signature features as a sequence of focused "boxes" rather than dumping
// everything at once - progressive disclosure, fully skippable, keyboard-driven.
//
// Design principles applied: one idea per step, a clear icon→title→one-line copy
// hierarchy, an always-visible Skip, a visible progress indicator, motion that
// the global reduced-motion rule damps, and tokens so it themes everywhere.

import { useCallback, useEffect, useState } from "react";
import { Icon, type IconName } from "./Icon";
import { deviceKind } from "../lib/platform";
import { isTVMode } from "../lib/tvMode";
import "./WelcomeGuide.css";
import { useModalA11y } from "./useModalA11y";

interface Step {
  icon: IconName;
  title: string;
  body: string;
  /** Optional keycap chips rendered under the copy (e.g. the ⌘K shortcut). */
  keys?: string[];
}

/** How the person moves around, so the tour names controls they actually have. */
export type TourInput = "mac" | "ctrl" | "touch" | "tv";

export function tourInput(): TourInput {
  if (isTVMode()) return "tv";
  const kind = deviceKind();
  if (kind === "ios" || kind === "android") return "touch";
  return kind === "mac" ? "mac" : "ctrl";
}

const MOVE_FAST: Record<TourInput, Pick<Step, "body" | "keys">> = {
  mac: {
    body: "Press ⌘K any time to jump to a screen, search, or switch themes. In the player, press ? to see the playback shortcuts.",
    keys: ["⌘", "K"],
  },
  ctrl: {
    body: "Press Ctrl K any time to jump to a screen, search, or switch themes. In the player, press ? to see the playback shortcuts.",
    keys: ["Ctrl", "K"],
  },
  touch: {
    body: "Use the navigation bar to jump between screens, and Search to find any title. In the player, tap More for audio, subtitles, and display settings.",
  },
  tv: {
    body: "Use the arrows on your remote to move and OK to select. Press Back to close a menu or leave the player.",
  },
};

const REACH: Record<TourInput, string> = {
  mac: "one click (or ⌘K)",
  ctrl: "one click (or Ctrl K)",
  touch: "one tap",
  tv: "a few presses",
};

export function tourSteps(input: TourInput): Step[] {
  return [
    {
      icon: "sparkles",
      title: "Welcome to YAWF Stream",
      body: "Your movies and shows, from every source, in one beautiful place. Here's the 60-second tour - including how to get your first stream playing.",
    },
    {
      icon: "play",
      title: "How it works",
      body: "Open any title and pick a stream. A green “Instant” plays in seconds; not every debrid service shows it. It all comes straight from your service, with no downloading or seeding.",
    },
    {
      icon: "settings",
      title: "A one-time setup",
      body: "To find those streams you'll add a debrid service (Real-Debrid, TorBox…) and a source in Settings - or just sign in to a server someone already set up. It takes about two minutes.",
    },
    {
      icon: "wand-search",
      title: "Find something to watch",
      body: "Browse Discover or search any title without AI. If you configure AI later, you can also describe a vibe like “cozy fall mysteries” for a tailored lineup.",
    },
    { icon: "sliders", title: "Move fast", ...MOVE_FAST[input] },
    {
      icon: "history",
      title: "Keep your place",
      body: "Continue Watching and resume bars pick up where you left off. Turn on watch stats, or import your list from IMDb or Letterboxd, from Settings.",
    },
    {
      icon: "check",
      title: "You're all set",
      body: `Dive in from Discover - anything here is ${REACH[input]} away. If a title shows “No sources yet”, finish setup in Settings.`,
    },
  ];
}

export function WelcomeGuide({
  onClose,
  onOpenSettings,
}: {
  onClose: () => void;
  /** When provided, the final step offers a direct path into Settings so a new
   *  user can finish setup instead of landing on an unconfigured app. */
  onOpenSettings?: () => void;
}) {
  const [steps] = useState(() => tourSteps(tourInput()));
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const last = step === steps.length - 1;
  const current = steps[step];
  const ref = useModalA11y<HTMLDivElement>(onClose);

  const next = useCallback(() => {
    if (last) {
      onClose();
    } else {
      setDir(1);
      setStep((s) => s + 1);
    }
  }, [last, onClose]);

  const back = useCallback(() => {
    setDir(-1);
    setStep((s) => Math.max(0, s - 1));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" || e.key === "Enter") {
        if (
          e.key === "Enter" &&
          e.target instanceof Element &&
          e.target.closest(
            "button, a[href], input, select, textarea, [contenteditable='true'], [role='button'], [role='link']",
          ) != null
        ) {
          return;
        }
        e.preventDefault();
        next();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        back();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, back]);

  return (
    <div
      ref={ref}
      className="welcome-scrim"
      role="dialog"
      aria-modal="true"
      aria-label="Welcome tour"
      tabIndex={-1}
    >
      <div className="welcome-card">
        <button
          type="button"
          className="welcome-skip"
          onClick={onClose}
          aria-label="Skip the tour"
        >
          Skip
        </button>

        <div className="welcome-stage" key={step}>
            <div
              className={`welcome-step ${dir > 0 ? "welcome-step-forward" : "welcome-step-backward"}`}
            >
              <div className="welcome-halo">
                <Icon name={current.icon} size={30} />
              </div>
              <h2 className="welcome-title">{current.title}</h2>
              <p className="welcome-body">{current.body}</p>
              {current.keys && (
                <div className="welcome-keys" aria-hidden>
                  {current.keys.map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                </div>
              )}
              {last && onOpenSettings && (
                <button
                  type="button"
                  className="btn welcome-cta"
                  onClick={() => {
                    onOpenSettings();
                    onClose();
                  }}
                >
                  <Icon name="settings" size={15} />
                  Set up streaming in Settings
                </button>
              )}
            </div>
        </div>

        <div className="welcome-dots" aria-hidden>
          {steps.map((_, i) => (
            <span
              key={i}
              className={`welcome-dot${i === step ? " is-active" : ""}`}
            />
          ))}
        </div>

        <div className="welcome-foot">
          <button
            type="button"
            className="btn welcome-back"
            onClick={back}
            disabled={step === 0}
          >
            Back
          </button>
          <span className="welcome-count">
            {step + 1} / {steps.length}
          </span>
          <button type="button" className="btn btn-prominent" onClick={next}>
            {last ? "Get started" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
