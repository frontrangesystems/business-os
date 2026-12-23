import { useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

/** How long Back waits for a list to load before it gives up on the old place. */
const WAIT_MS = 3000;
const places = new Map<string, number>();

/**
 * The document scrolls, so moving between pages has to set its place: a new
 * page starts at the top, and Back or Forward returns to where someone was.
 * The browser tries that too, but before the page's data has loaded, while
 * it's still too short.
 */
export function useScrollMemory(): void {
  const { key, pathname, hash } = useLocation();
  const arrivedBy = useNavigationType();

  // Before paint and before the page's own effects, so a page can still scroll to an item.
  useLayoutEffect(() => {
    if (arrivedBy !== 'POP' && !hash) window.scrollTo(0, 0);
    // Only a different page: a filter in the query string keeps its place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // A layout effect too: the old page's listener must be gone before the jump to the top is reported.
  useLayoutEffect(() => {
    const wanted = arrivedBy === 'POP' && !hash ? places.get(key) : undefined;
    let restoring = wanted !== undefined;
    const note = (): void => { if (!restoring) places.set(key, window.scrollY); };
    window.addEventListener('scroll', note, { passive: true });
    if (wanted === undefined) return () => window.removeEventListener('scroll', note);

    const stop = (): void => {
      restoring = false;
      sized.disconnect();
      clearTimeout(timer);
      for (const e of ['wheel', 'touchstart', 'keydown', 'pointerdown']) window.removeEventListener(e, stop);
    };
    const tryIt = (): void => {
      if (document.documentElement.scrollHeight - window.innerHeight < wanted) return;
      window.scrollTo(0, wanted);
      stop();
    };
    const sized = new ResizeObserver(tryIt);
    const timer = setTimeout(stop, WAIT_MS);
    // Someone who starts moving the page themselves wins.
    for (const e of ['wheel', 'touchstart', 'keydown', 'pointerdown']) window.addEventListener(e, stop, { passive: true });
    const main = document.querySelector('main');
    if (main) sized.observe(main);
    return () => { stop(); window.removeEventListener('scroll', note); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
