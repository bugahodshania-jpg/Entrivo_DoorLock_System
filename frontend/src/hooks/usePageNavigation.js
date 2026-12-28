import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

const openPageEvent = 'entrivo:open-page';

/**
 * On the public pages the old page blends into the new one, with no blank moment
 * between them. The portals keep their sidebar and ease in only the content (CSS).
 */
function showPage(update) {
  const isPortal = document.querySelector('.super-admin-content');
  if (isPortal || !document.startViewTransition
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  document.startViewTransition(() => flushSync(update));
}

/** Go to another page from code, without reloading when App allows it. */
export function openPage(href) {
  const request = new CustomEvent(openPageEvent, { cancelable: true, detail: href });
  if (window.dispatchEvent(request)) {
    window.location.assign(href);
  }
}

/**
 * Opens links between pages without reloading the site, so what they share (such
 * as the sidebar) stays in place. canSwitch(from, to) tells which pages allow it.
 * Returns a number that changes with every page opened this way.
 */
export function usePageNavigation(canSwitch) {
  const [navigationId, setNavigationId] = useState(0);
  // Counts arrivals by any route, including Back and Forward.
  const [arrivals, setArrivals] = useState(0);
  const pathRef = useRef(window.location.pathname);

  useEffect(() => {
    // Returns false when the browser should open the address itself.
    function open(address) {
      const { origin, pathname, search, hash, href } = new URL(address, window.location.href);
      const isSamePage = pathname === window.location.pathname && search === window.location.search;
      if (origin !== window.location.origin || (isSamePage && hash)
        || !canSwitch(window.location.pathname, pathname)) return false;

      // Opening the current page again starts it fresh, without another Back step.
      showPage(() => {
        window.history[pathname === window.location.pathname ? 'replaceState' : 'pushState'](null, '', href);
        pathRef.current = pathname;
        setNavigationId((current) => current + 1);
        setArrivals((current) => current + 1);
      });
      return true;
    }

    function handleClick(event) {
      if (event.defaultPrevented || event.button !== 0
        || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!link || link.target || link.hasAttribute('download')) return;
      if (open(link.href)) event.preventDefault();
    }

    function handleRequest(event) {
      if (open(event.detail)) event.preventDefault();
    }

    // Back and Forward. Moving between sections of one page also lands here.
    function handlePopState() {
      if (window.location.pathname === pathRef.current) return;
      pathRef.current = window.location.pathname;
      showPage(() => setArrivals((current) => current + 1));
    }

    document.addEventListener('click', handleClick);
    window.addEventListener(openPageEvent, handleRequest);
    window.addEventListener('popstate', handlePopState);
    return () => {
      document.removeEventListener('click', handleClick);
      window.removeEventListener(openPageEvent, handleRequest);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [canSwitch]);

  // Before the new page is painted, so it never shows at the old scroll position.
  useLayoutEffect(() => {
    if (arrivals === 0) return;
    // Pages open at the top, or at the section named in the address.
    document.querySelector('.super-admin-content')?.scrollTo({ top: 0, behavior: 'instant' });
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (window.location.hash) {
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ behavior: 'instant' });
    }
  }, [arrivals]);

  return navigationId;
}
