import { useRef, useState } from 'react';
import { ScrollTrigger, useGSAP, gsap } from '@/lib/gsap';
import { getLenis } from '@/lib/scroll';
import { cn } from '@/lib/utils';
import { CHAPTERS } from './shared';

/** Smooth-scrolls to a chapter through the global Lenis (falls back to native). */
export function scrollToChapter(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  const lenis = getLenis();
  if (lenis) lenis.scrollTo(el, { offset: -140, duration: 1.2 });
  else el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/**
 * Sticky chapter sub-nav (top 80px, glass bar, z-30).
 * Active chapter auto-highlights via ScrollTrigger and updates the URL hash;
 * on mobile it collapses to a horizontally scrollable strip.
 */
export default function ChapterNav() {
  const [active, setActive] = useState<string>(CHAPTERS[0].id);
  const barRef = useRef<HTMLDivElement>(null);

  useGSAP(() => {
    /* entrance - pills stagger 40ms */
    gsap.from('.chapter-pill', { y: -8, opacity: 0, duration: 0.5, stagger: 0.04, ease: 'expo.out', delay: 1 });

    /* while GSAP creates and measures, the scroll position is not the visitor's */
    let measuring = true;
    let shown = '';
    const triggers = CHAPTERS.map((c) => ScrollTrigger.create({ trigger: `#${c.id}`, start: 'top 55%' }));
    /* every scroll counts: a fast one can jump over a whole chapter */
    const page = ScrollTrigger.create({
      start: 0,
      end: 'max',
      onUpdate: () => {
        if (!measuring) follow(true);
      },
    });

    /* The last chapter whose start has passed; above all of them, the first. */
    function follow(writeHash: boolean) {
      const passed = triggers.filter((t) => window.scrollY >= t.start).length;
      const { id } = CHAPTERS[Math.max(0, passed - 1)];
      if (writeHash) {
        const { pathname, search, hash } = window.location;
        const next = passed ? `#${id}` : '';
        if (hash !== next) window.history.replaceState(window.history.state, '', pathname + search + next);
      }
      if (id === shown) return;
      shown = id;
      setActive(id);
      /* keep the active pill visible inside the horizontal strip */
      const bar = barRef.current;
      const pill = bar?.querySelector<HTMLElement>(`[data-chapter="${id}"]`);
      if (bar && pill) {
        bar.scrollTo({
          left: pill.offsetLeft - bar.clientWidth / 2 + pill.clientWidth / 2,
          behavior: 'smooth',
        });
      }
    }
    /* positions can change while pictures load, or after "Back" */
    const onMeasure = () => {
      measuring = true;
    };
    const onRefresh = () => {
      measuring = false;
      follow(false);
    };
    onRefresh();
    ScrollTrigger.addEventListener('refreshInit', onMeasure);
    ScrollTrigger.addEventListener('refresh', onRefresh);
    return () => {
      ScrollTrigger.removeEventListener('refreshInit', onMeasure);
      ScrollTrigger.removeEventListener('refresh', onRefresh);
      page.kill();
      triggers.forEach((t) => t.kill());
    };
  }, { dependencies: [] });

  return (
    <div className="sticky top-[80px] z-30 flex justify-center px-4">
      <div
        ref={barRef}
        className="flex max-w-full items-center gap-1 overflow-x-auto rounded-chip border border-line bg-bg-2/95 px-2 py-2 shadow-card backdrop-blur-[18px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="navigation"
        aria-label="Feature chapters"
      >
        {CHAPTERS.map((c) => (
          <button
            key={c.id}
            type="button"
            data-chapter={c.id}
            onClick={() => scrollToChapter(c.id)}
            className={cn(
              'chapter-pill flex shrink-0 items-center gap-1.5 rounded-chip px-3 py-1.5 font-mono text-[0.75rem] leading-none tracking-[0.04em] transition-colors duration-200',
              active === c.id ? 'bg-[var(--surface-glass)] text-brand' : 'text-ink-3 hover:text-ink-1',
            )}
            aria-current={active === c.id ? 'true' : undefined}
          >
            {active === c.id && <span className="h-1 w-1 rounded-full bg-brand shadow-glow-brand" />}
            {c.nav}
          </button>
        ))}
      </div>
    </div>
  );
}
