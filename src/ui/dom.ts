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
