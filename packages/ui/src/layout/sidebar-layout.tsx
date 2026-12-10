import { ChevronRight, Menu, PanelLeft, PanelLeftClose, Search, Star, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'

import { cn } from '../cn'
import { Button } from '../controls/button'
import { Input } from '../controls/input'

// ─── The frame: top bar, a left sidebar, the page ─────────────────────────────

export type SidebarLayoutProps = {
  /** The bar across the top (an app's name, the signed-in person, sign out). 4rem tall: see `TopBar`. */
  top: ReactNode
  /** What the sidebar holds, usually a `SidebarNav`. */
  sidebar: ReactNode
  /** Changes on navigation (the pathname): closes the phone drawer. */
  location?: string
  /** Where the collapsed choice is remembered in localStorage. */
  storageKey?: string
  children: ReactNode
}

/**
 * The app frame: a sticky top bar, a sidebar on the left that collapses to a
 * strip (remembered per browser), and the page beside it. Below `lg` the
 * sidebar is a drawer opened from a Menu button at the bottom right.
 */
export function SidebarLayout({ top, sidebar, location, storageKey = 'nexus-sidebar-collapsed', children }: SidebarLayoutProps) {
  const [collapsed, setCollapsed] = useState(false)
  useEffect(() => {
    setCollapsed(window.localStorage.getItem(storageKey) === 'true')
  }, [storageKey])
  const [drawer, setDrawer] = useState(false)
  useEffect(() => setDrawer(false), [location])
  const toggle = () => {
    const next = !collapsed
    setCollapsed(next)
    window.localStorage.setItem(storageKey, String(next))
  }
  return (
    <div data-block="sidebar-layout" className="bg-background flex min-h-screen flex-col">
      {top}
      <div className="flex min-h-0 flex-1">
        <aside
          className={cn(
            'border-border sticky top-16 hidden h-[calc(100vh-4rem)] shrink-0 overflow-y-auto border-r transition-all lg:block',
            collapsed ? 'w-12' : 'w-64',
          )}
        >
          <div className="flex items-center justify-end p-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 p-0"
              onClick={toggle}
              title={collapsed ? 'Show the sidebar' : 'Hide the sidebar'}
            >
              {collapsed ? <PanelLeft className="size-4" /> : <PanelLeftClose className="size-4" />}
            </Button>
          </div>
          {!collapsed && <div className="px-2 pb-4">{sidebar}</div>}
        </aside>

        <div className="fixed right-4 bottom-4 z-40 lg:hidden">
          <Button variant="outline" size="sm" className="shadow-lg" onClick={() => setDrawer(true)}>
            <Menu className="size-4" />
            Menu
          </Button>
        </div>
        {drawer && (
          <div className="fixed inset-0 z-50 lg:hidden">
            <div className="absolute inset-0 bg-black/50" onClick={() => setDrawer(false)} />
            <aside className="bg-background border-border absolute top-0 bottom-0 left-0 w-80 max-w-[90vw] overflow-y-auto border-r p-4">
              <div className="mb-4 flex items-center justify-between">
                <span className="text-sm font-semibold">Navigation</span>
                <Button variant="ghost" size="sm" onClick={() => setDrawer(false)} title="Close">
                  <X className="size-4" />
                </Button>
              </div>
              {sidebar}
            </aside>
          </div>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </div>
    </div>
  )
}

/** The sticky 4rem bar `SidebarLayout` expects on top: a title on the left, whatever else on the right. */
export function TopBar({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <header
      data-block="top-bar"
      className="border-border bg-background/95 supports-[backdrop-filter]:bg-background/60 sticky top-0 z-50 w-full border-b backdrop-blur"
    >
      <div className="flex h-16 w-full items-center justify-between gap-4 px-4 sm:px-6">
        <div className="text-foreground flex min-w-0 shrink-0 items-center gap-2 text-xl font-bold">{title}</div>
        <div className="flex items-center gap-3">{children}</div>
      </div>
    </header>
  )
}

// ─── The navigation inside it ─────────────────────────────────────────────────

export type SidebarItem = { key: string; href: string; label: string }

export type SidebarGroup = {
  key: string
  label: string
  items: ReadonlyArray<SidebarItem>
  /** Opens collapsed (drafts, an archive). */
  collapsed?: boolean
}

/** How a link is drawn, so the app's router owns navigation. */
export type SidebarLinkRenderer = (link: { href: string; className: string; children: ReactNode }) => ReactNode

export type SidebarNavProps = {
  /** The section's heading ("Pages"), with its icon. */
  title: string
  icon?: ReactNode
  groups: ReadonlyArray<SidebarGroup>
  /** The current path; an item whose `href` it is shows as the active one. */
  current: string
  link: SidebarLinkRenderer
  /** Where pinned items are kept in localStorage; omit for no favorites. */
  favoritesKey?: string
  searchPlaceholder?: string
}

function useFavorites(storageKey: string | undefined) {
  const [favorites, setFavorites] = useState<Array<string>>([])
  useEffect(() => {
    if (!storageKey) return
    try {
      const raw = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]')
      setFavorites(Array.isArray(raw) ? raw.map(String) : [])
    } catch {
      setFavorites([])
    }
  }, [storageKey])
  const toggle = useCallback(
    (key: string) => {
      setFavorites((prev) => {
        const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
        if (storageKey) window.localStorage.setItem(storageKey, JSON.stringify(next))
        return next
      })
    },
    [storageKey],
  )
  return { favorites, toggle }
}

/**
 * A sidebar section of grouped links: a search box, pinned favorites, and
 * groups that fold, with the current page highlighted. The groups and their
 * order are the app's; the search only hides what doesn't match the name.
 */
export function SidebarNav({ title, icon, groups, current, link, favoritesKey, searchPlaceholder = 'Search' }: SidebarNavProps) {
  const [open, setOpen] = useState(true)
  const [query, setQuery] = useState('')
  const searching = query.trim().length > 0
  const { favorites, toggle } = useFavorites(favoritesKey)
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return groups
      .map((group) => ({ ...group, items: needle ? group.items.filter((i) => i.label.toLowerCase().includes(needle)) : group.items }))
      .filter((group) => group.items.length > 0)
  }, [groups, query])
  const byKey = useMemo(() => new Map(groups.flatMap((g) => g.items.map((i) => [i.key, i] as const))), [groups])
  const pinned = favorites.map((key) => byKey.get(key)).filter((i): i is SidebarItem => i !== undefined)
  const item = (entry: SidebarItem) => (
    <NavItem key={entry.key} item={entry} active={current === entry.href} link={link} pinned={favorites.includes(entry.key)} onPin={favoritesKey ? toggle : undefined} />
  )

  return (
    <nav data-block="sidebar-nav" aria-label={title} className="space-y-1">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="text-foreground hover:bg-accent/50 flex w-full items-center gap-1 rounded px-2 py-1.5 text-sm font-medium transition-colors"
      >
        <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
        {icon}
        <span>{title}</span>
      </button>
      {open && (
        <div className="mt-1 space-y-1">
          <div className="relative mr-2 ml-5">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2" aria-hidden />
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setQuery('')
              }}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="h-7 pl-7 text-sm"
            />
          </div>
          {!searching && pinned.length > 0 && (
            <div>
              <div className="text-foreground flex items-center gap-1 px-2 py-1.5 text-sm font-medium">
                <Star className="size-3.5 shrink-0 fill-current text-yellow-500" />
                <span>Favorites</span>
              </div>
              <div className="border-border mt-0.5 ml-2 space-y-0.5 border-l pl-1">{pinned.map(item)}</div>
            </div>
          )}
          {shown.length > 0 ? (
            <div className="space-y-1 pt-1">
              {shown.map((group) => (
                <NavGroup key={group.key} group={group} current={current} forceOpen={searching}>
                  {group.items.map(item)}
                </NavGroup>
              ))}
            </div>
          ) : (
            searching && <p className="text-muted-foreground mr-2 ml-5 py-1.5 text-sm">Nothing matches that name.</p>
          )}
        </div>
      )}
    </nav>
  )
}

function NavGroup({
  group,
  current,
  forceOpen,
  children,
}: {
  group: SidebarGroup
  current: string
  forceOpen: boolean
  children: ReactNode
}) {
  const hasActive = group.items.some((i) => i.href === current)
  const [open, setOpen] = useState(!group.collapsed)
  useEffect(() => {
    if (hasActive) setOpen(true)
  }, [hasActive])
  const expanded = open || forceOpen
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="text-foreground hover:bg-accent/50 flex w-full items-center gap-1 rounded px-2 py-1.5 text-sm font-medium transition-colors"
      >
        <ChevronRight className={cn('size-3 shrink-0 transition-transform', expanded && 'rotate-90')} />
        <span>{group.label}</span>
      </button>
      {expanded && <div className="border-border mt-0.5 ml-2 space-y-0.5 border-l pl-1">{children}</div>}
    </div>
  )
}

function NavItem({
  item,
  active,
  link,
  pinned,
  onPin,
}: {
  item: SidebarItem
  active: boolean
  link: SidebarLinkRenderer
  pinned: boolean
  onPin?: (key: string) => void
}) {
  return (
    <div className={cn('group/fav ml-5 flex items-center rounded transition-colors', active ? 'bg-accent' : 'hover:bg-accent/50')}>
      {link({
        href: item.href,
        className: cn(
          'flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-sm',
          active ? 'text-accent-foreground font-medium' : 'text-muted-foreground group-hover/fav:text-foreground',
        ),
        children: <span className="truncate">{item.label}</span>,
      })}
      {onPin && (
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onPin(item.key)
          }}
          aria-label={pinned ? `Unpin ${item.label} from favorites` : `Pin ${item.label} to favorites`}
          title={pinned ? 'Unpin from favorites' : 'Pin to favorites'}
          className={cn(
            'hover:bg-accent mr-1 shrink-0 rounded p-1 transition-opacity',
            pinned ? 'text-yellow-500' : 'text-muted-foreground opacity-0 group-hover/fav:opacity-100 focus:opacity-100',
          )}
        >
          <Star className={cn('size-3.5', pinned && 'fill-current')} />
        </button>
      )}
    </div>
  )
}

// ─── Fixed links under the pages (integrations, comments, settings) ───────────

export type SidebarLink = {
  key: string
  href: string
  label: string
  icon?: ReactNode
  /** At the right end: an unread count. Nothing for 0 or null. */
  badge?: number | null
}

export type SidebarLinksProps = {
  links: ReadonlyArray<SidebarLink>
  /** The current path; a link is active on its own path and below it. */
  current: string
  link: SidebarLinkRenderer
}

/** The app's standing places under the pages, set off by a rule, as in Nexus. */
export function SidebarLinks({ links, current, link }: SidebarLinksProps) {
  return (
    <div data-block="sidebar-links" className="border-border mt-4 space-y-0.5 border-t pt-4">
      {links.map((entry) => {
        const active = current === entry.href || current.startsWith(`${entry.href}/`)
        return (
          <div key={entry.key}>
            {link({
              href: entry.href,
              className: cn(
                'flex items-center gap-2 rounded px-2 py-1.5 text-sm transition-colors',
                active ? 'bg-accent text-accent-foreground font-medium' : 'text-muted-foreground hover:text-foreground hover:bg-accent/50',
              ),
              children: (
                <>
                  {entry.icon}
                  <span className="flex-1 truncate">{entry.label}</span>
                  {entry.badge ? (
                    <span className="bg-primary text-primary-foreground rounded-full px-1.5 text-[0.7rem] leading-4 font-medium">
                      {entry.badge}
                    </span>
                  ) : null}
                </>
              ),
            })}
          </div>
        )
      })}
    </div>
  )
}
