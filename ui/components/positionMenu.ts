// React 19 callback ref. Keep menus in the same DOM subtree for focus and
// outside-click handling, but position them beyond scrollable list edges.
export function positionMenu(menu: HTMLDivElement | null) {
  const anchor = menu?.previousElementSibling;
  if (!menu || !anchor) return;

  const place = () => {
    const rect = anchor.getBoundingClientRect();
    const margin = 8;
    const gap = 4;
    const below = window.innerHeight - Math.max(0, rect.bottom) - margin - gap;
    const above = Math.min(window.innerHeight, rect.top) - margin - gap;
    const preferUp = menu.classList.contains('up');
    const height = menu.scrollHeight;
    const up = preferUp ? above >= height || above > below : below < height && above > below;
    const style = menu.style;
    style.position = 'fixed';
    style.top = up ? 'auto' : `${Math.max(0, rect.bottom) + gap}px`;
    style.bottom = up ? `${Math.max(0, window.innerHeight - rect.top) + gap}px` : 'auto';
    style.setProperty('--menu-space', `${Math.max(0, up ? above : below)}px`);
    style.setProperty('--anchor-width', `${rect.width}px`);
    style.right = 'auto';
    const width = menu.offsetWidth;
    const left = menu.matches('.right, .ws-popover:not(.ws-status-menu)') ? rect.right - width : rect.left;
    style.left = `${Math.max(margin, Math.min(left, window.innerWidth - margin - width))}px`;
  };

  const onScroll = (event: Event) => {
    if (!menu.contains(event.target as Node)) place();
  };
  place();
  const observer = new ResizeObserver(place);
  observer.observe(anchor);
  observer.observe(menu);
  window.addEventListener('resize', place);
  document.addEventListener('scroll', onScroll, true);
  return () => {
    observer.disconnect();
    window.removeEventListener('resize', place);
    document.removeEventListener('scroll', onScroll, true);
  };
}
