// Ask before doing something that can't be undone.
//
// Never use window.confirm or window.prompt: the Mac app's web view shows
// nothing for them and answers "no", so the button behind them did nothing.
//
//   const [ask, question] = useConfirm();
//   if ((await ask({ title, body, action: "Delete" })) == null) return;
//   ...
//   return <>{page}{question}</>;

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useModalA11y } from "./useModalA11y";
import "./Confirm.css";

export interface Question {
  title: string;
  body: ReactNode;
  /** What the agreeing button does, as a verb: "Delete". */
  action: string;
  /** Label for an optional line of text to send along with the answer. */
  note?: string;
  /** A statement to tick before the agreeing button works. */
  acknowledge?: string;
}

/** Null when the viewer backed out, otherwise the note (empty without one). */
type Answer = string | null;

export function useConfirm(): [(question: Question) => Promise<Answer>, ReactNode] {
  const [question, setQuestion] = useState<Question | null>(null);
  const reply = useRef<((answer: Answer) => void) | null>(null);

  const answer = useCallback((value: Answer) => {
    reply.current?.(value);
    reply.current = null;
    setQuestion(null);
  }, []);
  const ask = useCallback((next: Question) => {
    reply.current?.(null);
    setQuestion(next);
    return new Promise<Answer>((resolve) => {
      reply.current = resolve;
    });
  }, []);
  // Leaving the screen is the same as backing out.
  useEffect(() => () => reply.current?.(null), []);

  return [
    ask,
    question && <ConfirmDialog key={question.title} question={question} onAnswer={answer} />,
  ];
}

function ConfirmDialog({
  question,
  onAnswer,
}: {
  question: Question;
  onAnswer: (answer: Answer) => void;
}) {
  const [note, setNote] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const cancel = () => onAnswer(null);
  const ref = useModalA11y<HTMLFormElement>(cancel);
  return createPortal(
    <div className="confirm-backdrop" onClick={cancel}>
      <form
        ref={ref}
        className="confirm glass-hero glass-lit"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-body"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          onAnswer(note.trim());
        }}
      >
        <h2 id="confirm-title">{question.title}</h2>
        <p id="confirm-body" className="t-secondary">
          {question.body}
        </p>
        {question.note != null && (
          <label className="confirm-note">
            <span className="t-secondary">{question.note}</span>
            <span className="field glass-rest">
              <input value={note} onChange={(event) => setNote(event.target.value)} />
            </span>
          </label>
        )}
        {question.acknowledge != null && (
          <label className="confirm-acknowledge">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
            />
            {question.acknowledge}
          </label>
        )}
        <div className="confirm-actions">
          <button type="button" className="btn" onClick={cancel}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn confirm-yes"
            disabled={question.acknowledge != null && !acknowledged}
          >
            {question.action}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
