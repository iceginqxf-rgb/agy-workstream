// Fixed menus escape their ancestors' clipping. Intersect the trigger with
// the viewport and each scrollport, excluding borders and scrollbars.
function isTriggerVisible(trigger: Element) {
  const rect = trigger.getBoundingClientRect();
  let left = Math.max(0, rect.left);
  let top = Math.max(0, rect.top);
  let right = Math.min(window.innerWidth, rect.right);
  let bottom = Math.min(window.innerHeight, rect.bottom);
  for (let parent = trigger.parentElement; parent && left < right && top < bottom; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    if (overflowX === 'visible' && overflowY === 'visible') continue;
    const bounds = parent.getBoundingClientRect();
    if (overflowX !== 'visible') {
      const x = bounds.left + parent.clientLeft;
      left = Math.max(left, x);
      right = Math.min(right, x + parent.clientWidth);
    }
    if (overflowY !== 'visible') {
      const y = bounds.top + parent.clientTop;
      top = Math.max(top, y);
      bottom = Math.min(bottom, y + parent.clientHeight);
    }
  }
  return left < right && top < bottom;
}

// React 19 callback ref. Keep menus in the same DOM subtree for focus and
// outside-click handling, but position them beyond scrollable list edges.
export function positionMenu(menu: HTMLDivElement | null, onDismiss: () => void) {
  const anchor = menu?.previousElementSibling;
  if (!menu || !anchor) return;

  // The PR split button and mode group position the menu as a unit, but
  // visibility follows the actual toggle within that group.
  const trigger = anchor.querySelector('button[aria-expanded="true"]') ?? anchor;
  let dismissed = false;
  const stillOpen = () => {
    if (dismissed) return false;
    if (isTriggerVisible(trigger)) return true;
    dismissed = true;
    onDismiss();
    return false;
  };

  const place = () => {
    if (!stillOpen()) return;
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
  // A click (including keyboard activation) can precede the scroll event.
  const guardClick = (event: MouseEvent) => {
    if (stillOpen()) return;
    event.preventDefault();
    event.stopPropagation();
  };
  place();
  menu.addEventListener('click', guardClick, true);
  const observer = new ResizeObserver(place);
  observer.observe(anchor);
  observer.observe(menu);
  window.addEventListener('resize', place);
  document.addEventListener('scroll', onScroll, true);
  return () => {
    observer.disconnect();
    menu.removeEventListener('click', guardClick, true);
    window.removeEventListener('resize', place);
    document.removeEventListener('scroll', onScroll, true);
  };
}
