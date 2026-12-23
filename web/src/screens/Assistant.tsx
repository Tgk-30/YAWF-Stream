// Assistant screen - a one-shot AI recommend call wired to a ported provider.
//
// When an AI provider is configured (Settings → AI), submitting a prompt calls
// provider.recommend(...) and renders the returned recommendations (title · year
// · reason · score). Without a key it shows a clear "configure an AI provider"
// state. The provider is built read-only from settings (services.ai). The DB-
// backed context assembler / candidate enrichment is deferred to the storage
// port - we pass an empty candidate set, which the provider handles.

import { useState } from "react";
import { useAppStore } from "../store/AppStore";
import type { AIMovieRecommendation } from "../services/ai/models";
import type { MediaPreview } from "../models/media";
import { isServerMode } from "../lib/serverMode";
import { recommendServerAI, searchServerMedia } from "../lib/serverApi";
import { EmptyState } from "../components/EmptyState";
import { ErrorNote } from "../components/ErrorNote";
import { Icon } from "../components/Icon";
import { resolveAIRecommendation } from "../data/aiRecommendations";
import "./Assistant.css";

const SUGGESTIONS = [
  "Mind-bending sci-fi from the 2010s",
  "Cozy mysteries for a rainy night",
  "Underrated heist thrillers",
  "Feel-good animated movies",
];

export function Assistant() {
  const { services, openSettingsSection, openDetail } = useAppStore();

  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Array<{
    recommendation: AIMovieRecommendation;
    item: MediaPreview;
  }> | null>(null);

  const provider = services.ai;
  // In Server Mode the provider key lives on the server; the Assistant routes to
  // /api/ai/recommend instead of building a local provider. Available whenever a
  // local provider is configured OR we're in Server Mode (the server reports a
  // missing key as a 400, surfaced via the error state below).
  const serverMode = isServerMode();
  const aiAvailable = serverMode || provider != null;

  async function recommend(text: string) {
    const q = text.trim();
    if (q.length === 0 || !aiAvailable) return;
    setLoading(true);
    setError(null);
    try {
      const result = serverMode
        ? await recommendServerAI({ prompt: q, count: 8 })
        : await provider!.recommend(q, [], 8);
      const resolved = await Promise.all(
        result.recommendations.map(async (recommendation) => {
          const item = await resolveAIRecommendation(
            recommendation,
            serverMode
              ? async (title, type) => (await searchServerMedia({ query: title, type })).items
              : services.tmdb == null
                ? null
                : async (title, type) => (await services.tmdb!.search(title, type, 1)).items,
          ).catch(() => null);
          return item == null ? null : { recommendation, item };
        }),
      );
      setResults(
        resolved.filter(
          (entry): entry is { recommendation: AIMovieRecommendation; item: MediaPreview } =>
            entry != null,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setResults(null);
    } finally {
      setLoading(false);
    }
  }

  if (!aiAvailable) {
    return (
      <div className="assistant-screen is-empty">
        <h1 className="assistant-h1">AI Assistant</h1>
        <EmptyState
          icon="assistant"
          title="Configure an AI provider"
          subtitle="Add an AI provider in Settings to turn mood prompts into focused watch recommendations."
          actions={
            <button
              type="button"
              className="btn btn-prominent"
              onClick={() => openSettingsSection("assistant")}
            >
              <Icon name="settings" size={15} />
              Open settings
            </button>
          }
        />
      </div>
    );
  }

  return (
    <div className="assistant-screen">
      <h1 className="assistant-h1">AI Assistant</h1>
      <p className="assistant-sub t-secondary">
        Describe what you're in the mood for and the assistant will suggest a
        lineup.
      </p>

      <div className="assistant-prompt glass-raised glass-lit field">
        <Icon name="wand-search" size={18} className="t-accent" />
        <input
          type="text"
          enterKeyHint="go"
          placeholder="e.g. slow-burn psychological thrillers"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void recommend(prompt);
          }}
          aria-label="Describe what to watch"
        />
        <button
          type="button"
          className="btn btn-prominent"
          disabled={prompt.trim().length === 0 || loading}
          onClick={() => void recommend(prompt)}
        >
          {loading ? "Thinking…" : "Recommend"}
        </button>
      </div>

      <div className="assistant-chips">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            className="chip"
            onClick={() => {
              setPrompt(s);
              void recommend(s);
            }}
          >
            {s}
          </button>
        ))}
      </div>

      {error && <ErrorNote className="assistant-error">{error}</ErrorNote>}

      {results != null && (
        <section className="assistant-results">
          {results.length === 0 ? (
            <p className="t-secondary">No recommendations came back. Try rephrasing.</p>
          ) : (
            results.map(({ recommendation, item }) => (
              <button
                key={`${recommendation.title}-${recommendation.year ?? 0}-${item.id}`}
                type="button"
                className="assistant-rec glass-rest glass-lit"
                onClick={() => openDetail(item)}
                aria-label={`Open ${recommendation.title}`}
              >
                <div className="assistant-rec-head">
                  <span className="assistant-rec-title">{recommendation.title}</span>
                  {recommendation.year != null && (
                    <span className="assistant-rec-year t-secondary">
                      {recommendation.year}
                    </span>
                  )}
                  <span className="assistant-rec-score">
                    {Math.round(recommendation.score * 100)}%
                  </span>
                </div>
                <p className="assistant-rec-reason t-secondary">{recommendation.reason}</p>
              </button>
            ))
          )}
        </section>
      )}
    </div>
  );
}
