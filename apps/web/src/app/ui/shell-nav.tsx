'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { Icon, type IconName } from './icons';

export interface NavItem { href: string; label: string; icon: IconName; count?: number; exact?: boolean; color?: string }

const isCurrent = (pathname: string, item: NavItem) => (item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`));

/** Sidebar links, with the one you're on marked for the eye and for screen readers. */
export function NavLinks({ items, label }: { items: NavItem[]; label: string }) {
  const pathname = usePathname();
  return (
    <nav className="nav" aria-label={label}>
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={isCurrent(pathname, i) ? 'page' : undefined}>
          {i.color ? <span className="dot" style={{ ['--biz' as string]: i.color }} /> : <Icon name={i.icon} />}
          <span className="clip">{i.label}</span>
          {!!i.count && <span className="count" title={`${i.count} need you`}>{i.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The sidebar's business picker: shows the business you're in (or "All businesses") and opens a list of every
 * business with how many posts wait on you there. Replaces a long list that pushed the rest of the sidebar down.
 */
export function BusinessSwitcher({ current, businesses, total }: { current?: { name: string; color: string; href: string }; businesses: NavItem[]; total: number }) {
  const pathname = usePathname();
  useEffect(() => {
    document.querySelectorAll<HTMLDetailsElement>('.switch[open]').forEach((d) => { d.open = false; });
  }, [pathname]);
  return (
    <details className="menu switch plain-summary">
      <summary aria-label={`Business: ${current?.name ?? 'All businesses'}. Switch business`}>
        {current ? <span className="dot" style={{ ['--biz' as string]: current.color }} /> : <Icon name="home" />}
        <span className="clip" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{current?.name ?? 'All businesses'}</span>
        {!current && total > 0 && <span className="count" title={`${total} need you`}>{total}</span>}
        <span className="chev"><Icon name="down" size={16} /></span>
      </summary>
      <div className="pop">
        <Link href="/" aria-current={pathname === '/' ? 'page' : undefined}>
          <Icon name="home" /> All businesses{total > 0 && <span className="count" title={`${total} need you`}>{total}</span>}
        </Link>
        {businesses.map((b) => (
          <Link key={b.href} href={b.href} className={current?.href === b.href ? 'on' : undefined} aria-current={current?.href === b.href ? 'true' : undefined}>
            <span className="dot" style={{ ['--biz' as string]: b.color }} />
            <span className="clip">{b.label}</span>
            {!!b.count && <span className="count" title={`${b.count} need you`}>{b.count}</span>}
          </Link>
        ))}
        <Link href="/onboarding"><Icon name="plus" /> Add a business</Link>
      </div>
    </details>
  );
}

/** The phone's bottom bar: four places and a round New post button; everything else sits under More. */
export function TabBar({ items, more, newHref }: { items: NavItem[]; more: NavItem[]; newHref: string | null }) {
  const pathname = usePathname();
  // Close the More sheet after a tap on one of its links.
  useEffect(() => {
    document.querySelectorAll<HTMLDetailsElement>('.tabbar details[open]').forEach((d) => { d.open = false; });
  }, [pathname]);
  const [a, b, ...rest] = items;
  const link = (i: NavItem) => (
    <Link key={i.href} href={i.href} aria-current={isCurrent(pathname, i) ? 'page' : undefined}>
      <Icon name={i.icon} size={22} />{i.label}
    </Link>
  );
  return (
    <nav className="tabbar" aria-label="Main">
      {a && link(a)}
      {b && link(b)}
      {newHref ? <Link href={newHref} className="plus" aria-label="New post"><Icon name="plus" size={24} /></Link> : <span />}
      {rest.map(link)}
      <details>
        <summary><Icon name="more" size={22} />More</summary>
        <div className="sheet">
          {more.map((i) => (
            <Link key={i.href} href={i.href}>
              {i.color ? <span className="dot" style={{ ['--biz' as string]: i.color }} /> : <Icon name={i.icon} size={20} />}
              {i.label}
            </Link>
          ))}
        </div>
      </details>
    </nav>
  );
}

/** Keyboard shortcuts: N starts a post, / jumps to search. Ignored while typing in a field. */
export function Shortcuts({ newHref }: { newHref: string | null }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)))) return;
      if (e.key === 'n' && newHref) { e.preventDefault(); window.location.assign(newHref); }
      if (e.key === '/') {
        const search = document.querySelector<HTMLInputElement>('input[type="search"]');
        if (search) { e.preventDefault(); search.focus(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [newHref]);
  return null;
}
