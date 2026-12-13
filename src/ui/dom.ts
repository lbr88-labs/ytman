export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | undefined> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null) continue;
    if (key === 'class') node.className = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
}

export function clear(node: HTMLElement): void {
  node.replaceChildren();
}

function remembersScroll(node: HTMLElement): boolean {
  return node.scrollTop > 0 || node.scrollLeft > 0;
}

function isScrollable(node: HTMLElement): boolean {
  const style = getComputedStyle(node);
  return /\b(auto|scroll)\b/.test(`${style.overflow} ${style.overflowY} ${style.overflowX}`);
}

/**
 * Swap children in one call. Emptying a scroller first collapses its height and
 * mobile browsers then clamp scrollTop to 0. Scroll is written back only when
 * the user had moved; a top-of-list clamp is left alone.
 */
export function replaceChildrenPreservingScroll(container: HTMLElement, nodes: readonly Node[]): void {
  const saved: { el: HTMLElement; top: number; left: number }[] = [];
  const seen = new Set<HTMLElement>();
  const remember = (el: HTMLElement | null) => {
    if (!el || seen.has(el) || !remembersScroll(el)) return;
    seen.add(el);
    saved.push({ el, top: el.scrollTop, left: el.scrollLeft });
  };
  remember(container);
  let parent = container.parentElement;
  while (parent) {
    if (isScrollable(parent)) remember(parent);
    parent = parent.parentElement;
  }
  const scrolling = document.scrollingElement;
  if (scrolling instanceof HTMLElement) remember(scrolling);

  const fragment = document.createDocumentFragment();
  for (const node of nodes) fragment.append(node);
  container.replaceChildren(fragment);
  for (const item of saved) {
    if (item.top > 0) item.el.scrollTop = item.top;
    if (item.left > 0) item.el.scrollLeft = item.left;
  }
}

export function letter(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : '?';
}

export function avatar(url: string | undefined, name: string, className: string): HTMLElement {
  const wrap = el('span', { class: `${className}-wrap` });
  const fallback = el('span', { class: `${className}-fallback`, 'aria-hidden': 'true' }, [letter(name)]);
  if (!url) {
    wrap.append(fallback);
    return wrap;
  }
  const image = el('img', { class: className, alt: '', src: url, loading: 'lazy' });
  image.addEventListener('error', () => {
    image.remove();
    fallback.hidden = false;
  });
  fallback.hidden = true;
  wrap.append(image, fallback);
  return wrap;
}
