/**
 * How the sidebar is arranged. Groups only sort what someone can already see:
 * a page left out of every group lands in a last one, so it can't vanish.
 */
export interface NavGroup {
  /** Shown above the group. A group that starts closed needs one: it's the button. */
  label?: string;
  /** Full paths, in order: '/modules/crm/contacts', '/users'. */
  pages: string[];
  /** Closed until someone opens it or lands on one of its pages. */
  closed?: boolean;
}

export interface NavLinkItem {
  to: string;
  label: string;
  icon?: string;
  /** Match this path only, not the pages under it. */
  end?: boolean;
}

export interface ArrangedGroup {
  label?: string;
  closed: boolean;
  items: NavLinkItem[];
}

export function arrangeNav(items: readonly NavLinkItem[], groups: readonly NavGroup[]): ArrangedGroup[] {
  const left = new Map(items.map((i) => [i.to, i]));
  const out: ArrangedGroup[] = groups.map((g) => ({
    label: g.label,
    closed: Boolean(g.closed && g.label),
    items: g.pages.flatMap((to) => {
      const item = left.get(to);
      left.delete(to);
      return item ? [item] : [];
    }),
  }));
  if (left.size) out.push({ label: groups.length ? 'More' : undefined, closed: false, items: [...left.values()] });
  return out.filter((g) => g.items.length > 0);
}

export function isCurrent(item: NavLinkItem, pathname: string): boolean {
  return pathname === item.to || (!item.end && pathname.startsWith(`${item.to}/`));
}
