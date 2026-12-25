/** A headline whose letters rise in one by one (the parent carries text styles).
 * Letters are masked separately, so each word is kept together. Without that a
 * line could break in the middle of one. */
export default function CascadeChars({ text }: { text: string }) {
  return (
    <>
      {text.split(' ').map((word, w, words) => (
        <span key={w} aria-hidden="true">
          <span className="inline-block whitespace-nowrap">
            {[...word].map((c, i) => (
              <span key={i} className="char-mask">
                <span className="char">{c}</span>
              </span>
            ))}
          </span>
          {w < words.length - 1 && (
            <span className="char-mask">
              <span className="char char-space">{'\u00a0'}</span>
            </span>
          )}
        </span>
      ))}
    </>
  );
}
