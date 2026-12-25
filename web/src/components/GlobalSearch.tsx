// Port of GlobalSearchField (Sources/.../Views/Shell/NavRail.swift).
//
// A floating glass quick-search pill anchored top-right: magnifier glyph, a
// ~184px text field, and a clear (xmark) button once there's text. In the
// native app submitting routes to the Search screen via pendingSearchQuery;
// here it's wired through a callback (Search is a placeholder this phase).

import { memo, useRef, useState } from "react";
import { useAppActions } from "../store/AppStore";
import { Icon } from "./Icon";
import "./GlobalSearch.css";

export const GlobalSearch = memo(function GlobalSearch() {
  const { search } = useAppActions();
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);

  function submit() {
    const q = text.trim();
    if (!q) return;
    search(q);
  }

  return (
    <div className="global-search glass-raised glass-lit field">
      <Icon name="search" size={14} className="t-secondary" />
      <input
        ref={input}
        type="text"
        enterKeyHint="search"
        placeholder="Search movies & shows"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
        }}
        aria-label="Search movies and shows"
      />
      {text.length > 0 && (
        <button
          type="button"
          className="global-search-clear"
          onClick={() => {
            setText("");
            // This button is about to go.
            input.current?.focus();
          }}
          title="Clear"
          aria-label="Clear search"
        >
          <Icon name="xmark" size={14} />
        </button>
      )}
    </div>
  );
});
