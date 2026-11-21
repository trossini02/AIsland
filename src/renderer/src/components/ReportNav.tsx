import { useEffect, useState, type RefObject } from 'react';

interface Entry { id: string; title: string }

/** The report's sections as they are drawn now: each section right under the report with a titled h3, if it shows. */
export function readSections(report: HTMLElement): Entry[] {
  const out: Entry[] = [];
  for (const el of report.children) {
    if (el.tagName !== 'SECTION' || el.getClientRects().length === 0) continue;   // one a stylesheet hides isn't offered
    const h = el.querySelector('h3[id]');
    const title = h?.textContent?.trim();
    if (h && title) out.push({ id: h.id, title });
  }
  return out;
}

/**
 * The section being read: the last whose title is above a line a little under the top of the scrolling page, or the last
 * section once the page is scrolled to its end (a short last section's title never reaches that line).
 */
export function currentSection(tops: { id: string; top: number }[], line: number, atEnd = false): string | null {
  if (atEnd && tops.length > 0) return tops[tops.length - 1].id;
  let current: string | null = tops[0]?.id ?? null;
  for (const t of tops) if (t.top <= line) current = t.id;
  return current;
}

const reduced = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Links to the report's sections (launch UX pass, audit U-I1): a report has up to fifteen of them over many screens. A row
 * of teal links under the masthead, or a rail beside the column on a wide window; the section being read is marked (in ink,
 * with the square mark: a state, not a press). Pressing one scrolls to its section and moves focus to its title. Built from
 * the sections as drawn, so a section the run doesn't have, or that a page hides (the web viewer's desktop-only ones), has
 * no link.
 */
export function ReportNav({ report }: { report: RefObject<HTMLElement | null> }) {
  const [sections, setSections] = useState<Entry[]>([]);
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    const el = report.current;
    if (!el) return undefined;
    let key = '';
    const read = (): void => {
      const next = readSections(el);
      const k = JSON.stringify(next);
      if (k !== key) { key = k; setSections(next); }
    };
    read();
    const watch = new MutationObserver(read);               // sections come and go as the run list and ranking load
    watch.observe(el, { childList: true });
    return () => watch.disconnect();
  }, [report]);

  useEffect(() => {
    const scroller = report.current?.closest('.app__scroll');
    if (!scroller || sections.length === 0) return undefined;
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top;
      const tops = sections.flatMap((s) => {
        const h = document.getElementById(s.id);
        return h ? [{ id: s.id, top: h.getBoundingClientRect().top - top }] : [];
      });
      const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      setCurrent(currentSection(tops, 120, atEnd));
    };
    const onScroll = (): void => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => { scroller.removeEventListener('scroll', onScroll); cancelAnimationFrame(frame); };
  }, [report, sections]);

  /** Scrolls to a section: smoothly from a click, at once from the keyboard (Emil: never animate a keyboard action) or with reduced motion. */
  const jump = (id: string, keyboard: boolean): void => {
    const h = document.getElementById(id);
    if (!h) return;
    (h.closest('section') ?? h).scrollIntoView({ block: 'start', behavior: keyboard || reduced() ? 'auto' : 'smooth' });
    if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1');
    h.focus({ preventScroll: true });
  };

  if (sections.length < 2) return null;
  return (
    <nav className="report-nav" aria-label="Report sections" data-testid="report-nav">
      <ul className="report-nav__list">
        {sections.map((s) => (
          <li key={s.id}>
            <button type="button" className="report-nav__link" aria-current={s.id === current ? 'location' : undefined} onClick={(e) => jump(s.id, e.detail === 0)}>
              {s.title}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
