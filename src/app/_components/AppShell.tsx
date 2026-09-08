/**
 * The chrome every signed-in page sits inside.
 *
 * ONE shell for all three roles (§12). An earlier design gave admin, manager
 * and instructor their own header colour, which read as three products sharing
 * a login. Orientation now comes from a small role label and from the
 * navigation itself — the layout, spacing and interaction are identical, so
 * moving between roles never feels like moving between applications.
 *
 * Desktop is a fixed sidebar plus a sticky context header. Below `lg` the
 * sidebar becomes a drawer: the same markup, the same order, the same active
 * state — not a second navigation implementation that can drift.
 */

"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { NAV_BY_ROLE, ROLE_LABEL, type NavItem, type Role } from "@/app/_components/nav";
import { PageHeadingSlot, type PageHeading } from "@/app/_components/page-heading";
import { IconButton } from "@/app/_components/ui";
import { ConfirmDialog, ToastProvider } from "@/app/_components/interactive";
import { NotificationBell } from "@/app/_components/NotificationBell";
import {
  AccountDialog,
  Avatar,
  useMyProfile,
  type MyProfile,
} from "@/app/_components/AccountDialogs";
import {
  IconChevronDown,
  IconClose,
  IconLock,
  IconMenu,
  IconOverview,
  IconSettings,
  IconSignOut,
} from "@/app/_components/icons";

const GROUP_ORDER: NavItem["group"][] = ["main", "intelligence", "admin"];

/**
 * What the top bar says before the page has told it.
 *
 * ── Why a fallback exists at all ──────────────────────────────────────────
 * `PageHeader` publishes from an effect, and effects do not run while the page
 * is being rendered on the server. Without this the bar would ship empty and
 * fill in after hydration — the page title visibly arriving a beat late on
 * every navigation.
 *
 * So the path names the page for the first paint, and whatever `PageHeader`
 * publishes replaces it. Anything not listed falls back to the nav item's own
 * label, which is right for every screen reached from the rail; only pages with
 * a title the route cannot know — one instructor's name, one university's —
 * need the published value, and those get it a moment later without a flash of
 * the wrong words.
 */
const TITLE_BY_PATH: Array<[string, string]> = [
  ["/instructor/dashboard", "Instructor Dashboard"],
  ["/instructor/worklog", "My Worklog"],
  ["/instructor/profile", "Profile"],
  ["/manager/dashboard", "Manager Dashboard"],
  ["/manager/worklog", "Team Worklogs"],
  ["/manager/instructors", "Instructors"],
  ["/admin/dashboard", "Admin Dashboard"],
  ["/admin/worklog", "Organization Worklogs"],
  ["/admin/instructors", "Instructors"],
  ["/admin/managers", "Managers"],
  ["/admin/universities", "Universities"],
];




export function AppShell({
  role,
  userName,
  children,
}: {
  role: Role;
  userName: string;
  children: ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  // The account dialogs are mounted ONCE here and opened from either profile
  // control, so the sidebar and the mobile header cannot drift into two
  // different account experiences.
  const { profile, setProfile } = useMyProfile();
  const [accountTab, setAccountTab] = useState<"profile" | "password" | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const account = {
    profile,
    openProfile: () => setAccountTab("profile"),
    openPassword: () => setAccountTab("password"),
    requestSignOut: () => setConfirmSignOut(true),
  };
  const pathname = usePathname();
  const nav = NAV_BY_ROLE[role];

  /* Published by whichever `PageHeader` is mounted. `useCallback` so the
     context value is stable and a page's publish effect does not re-run on
     every shell render. */
  const [heading, setHeading] = useState<PageHeading | null>(null);
  const publishHeading = useCallback((h: PageHeading | null) => setHeading(h), []);

  /* The published heading wins; the path names the page until it arrives. */
  const fallbackTitle =
    TITLE_BY_PATH.find(([href]) => pathname.startsWith(href))?.[1] ??
    nav.find((item) => pathname.startsWith(item.href))?.label ??
    "";
  const shown: PageHeading | null = heading ?? (fallbackTitle ? { title: fallbackTitle } : null);

  // Navigating closes the drawer. Without this it stays open over the page the
  // user just asked for, which on a phone looks like the tap did nothing.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDrawerOpen(false);
  }, [pathname]);

  return (
    <ToastProvider>
      <div className="min-h-screen bg-canvas">
        {/* Skip link: the first tab stop on every page, so a keyboard user is
            not walked through nine nav items to reach the content (§36). */}
        <a
          href="#main"
          className="sr-only-text focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-control focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:text-white"
        >
          Skip to content
        </a>

        {/* Desktop sidebar — a light rail separated from the canvas by a
            hairline rather than by a colour change, so the product reads as one
            surface with navigation down its left edge instead of a dark chrome
            with a light document pinned to it. The colours come from the
            `sidebar-*` tokens; globals.css records why they moved. */}
        <aside className="fixed inset-y-0 left-0 z-50 hidden w-60 border-r border-sidebar-border bg-sidebar-bg lg:flex lg:flex-col">
          <SidebarContent
            role={role}
            nav={nav}
            pathname={pathname}
          />
        </aside>

        {/* Mobile drawer. */}
        {drawerOpen ? (
          <div className="fixed inset-0 z-[60] lg:hidden">
            <button
              aria-label="Close navigation"
              onClick={() => setDrawerOpen(false)}
              className="absolute inset-0 bg-black/40"
            />
            <aside className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-sidebar-bg">
              <SidebarContent
                role={role}
                nav={nav}
                pathname={pathname}
                onClose={() => setDrawerOpen(false)}
              />
            </aside>
          </div>
        ) : null}

        <div className="lg:pl-60">
          {/* ── Mobile only, deliberately ──────────────────────────────────
           * On a phone this bar earns its height: it carries the button that
           * opens the nav drawer, the wordmark, and the profile menu, none of
           * which have anywhere else to live without a persistent sidebar.
           *
           * On desktop every one of those was already `lg:hidden`, so the bar
           * was fifty-six pixels of white with a single bell floating at the
           * right of it — a band above every page that said nothing. The bell
           * moved into the sidebar footer beside the profile, where the other
           * "about me" control already lives, and the bar stops existing at
           * `lg`. Every page gains that height back.
           *
           * z-50: chrome, above anything the page content can stick. It was
           * z-20 — under the manager sheet's own sticky header — so the bell
           * and profile panels opened UNDERNEATH the table. */}
          <header
            /* Mobile only. The desktop rail and its top bar are `lg:`-gated, so
               this bar and they are never on screen together. */
            /* ── Light, like the rest of the chrome ─────────────────────
               It was `bg-brand-navy` with white controls on it — the last
               surviving piece of the dark shell. The rail beside it is white
               now and the desktop bar above the same content is white, so a
               phone was the one place the product still opened dark. Same
               surface, same hairline, same controls as the desktop bar. */
            className="sticky top-0 z-50 border-b border-line bg-surface lg:hidden"
          >
            <div className="flex h-14 items-center gap-2 px-4 sm:px-6 lg:px-8">
              <IconButton
                label="Open navigation"
                onClick={() => setDrawerOpen(true)}
                className="-ml-2 lg:hidden"
              >
                <IconMenu size={20} />
              </IconButton>

              <span className="font-display text-sm font-semibold tracking-tight text-content lg:hidden">
                NIAT
              </span>

              <div className="ml-auto flex items-center gap-1">
                <NotificationBell placement="header" />
                {/* The profile menu lives in the sidebar footer on desktop
                    (§7). This whole bar is mobile-only now, so no `lg:hidden`
                    is needed here any more. */}
                <UserMenu userName={userName} account={account} tone="light" />
              </div>
            </div>
          </header>

          {/* ── The desktop top bar ──────────────────────────────────────
           * Page identity on the left, account on the right, one rule beneath.
           * It is the same height as the wordmark row in the rail, so the two
           * meet on a single line across the width of the screen.
           *
           * There is deliberately NO search field here. The reference carries
           * one; this product has no global search behind it, and a box that
           * looks like it searches and does nothing is worse than an honest
           * gap. The bell, by contrast, is real — it is backed by the
           * notifications the product already sends. */}
          <header className="sticky top-0 z-40 hidden border-b border-line bg-surface lg:block">
            <div className="flex h-16 items-center gap-4 px-6 lg:px-8">
              <div className="min-w-0 flex-1">
                {shown ? (
                  <>
                    {shown.breadcrumb ? (
                      <div className="mb-0.5 text-xs text-muted">{shown.breadcrumb}</div>
                    ) : null}
                    <h1 className="truncate text-xl font-bold tracking-tight text-content">
                      {shown.title}
                    </h1>
                    {shown.description ? (
                      <p className="truncate text-[13px] text-muted">{shown.description}</p>
                    ) : null}
                  </>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <NotificationBell placement="header" />
                <UserMenu userName={userName} role={role} account={account} tone="light" />
              </div>
            </div>
          </header>

          <main
            id="main"
            className="mx-auto w-full max-w-[96rem] px-4 py-6 sm:px-6 lg:px-8 lg:py-7"
          >
            <PageHeadingSlot.Provider value={publishHeading}>{children}</PageHeadingSlot.Provider>
          </main>
        </div>
      </div>

      {/* Mounted once, for every role and every page. */}
      <AccountDialog
        key={`account-${accountTab ?? "closed"}`}
        open={accountTab !== null}
        initialTab={accountTab ?? "profile"}
        profile={profile}
        onClose={() => setAccountTab(null)}
        onSaved={setProfile}
      />
      <SignOutConfirm open={confirmSignOut} onClose={() => setConfirmSignOut(false)} />
    </ToastProvider>
  );
}

/** What both profile controls need in order to behave identically. */
type AccountControls = {
  profile: MyProfile | null;
  openProfile: () => void;
  openPassword: () => void;
  requestSignOut: () => void;
};

function AccountMenuItems({
  account,
  onPicked,
}: {
  account: AccountControls;
  onPicked: () => void;
}) {
  const item =
    "flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm transition-colors hover:bg-hovered";
  return (
    <>
      <button
        role="menuitem"
        onClick={() => {
          onPicked();
          account.openProfile();
        }}
        className={`${item} text-muted hover:text-content`}
      >
        <IconSettings size={16} />
        Profile settings
      </button>
      <button
        role="menuitem"
        onClick={() => {
          onPicked();
          account.openPassword();
        }}
        className={`${item} text-muted hover:text-content`}
      >
        <IconLock size={16} />
        Change password
      </button>
      <button
        role="menuitem"
        onClick={() => {
          onPicked();
          account.requestSignOut();
        }}
        className={`${item} border-t border-line text-danger-text`}
      >
        <IconSignOut size={16} />
        Logout
      </button>
    </>
  );
}

function useSignOut() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function signOut() {
    setBusy(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      // A full navigation, not router.push: signing out must drop every piece
      // of client state, and a soft navigation keeps the cached page tree.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/login";
    } catch {
      setBusy(false);
      router.refresh();
    }
  }

  return { signOut, busy };
}

/**
 * Signing out asks first.
 *
 * A misplaced click on a menu should not discard an unsaved form. It shares
 * `useSignOut()` with nothing else — the confirmation IS the only path now, so
 * neither menu can sign somebody out on a single click.
 */
function SignOutConfirm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { signOut, busy } = useSignOut();
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onConfirm={signOut}
      pending={busy}
      title="Sign out?"
      description="You will be returned to the sign-in page. Anything you have not saved will be lost."
      confirmLabel="Sign out"
      destructive
    />
  );
}

function SidebarContent({
  role,
  nav,
  pathname,
  onClose,
}: {
  role: Role;
  nav: NavItem[];
  pathname: string;
  onClose?: () => void;
}) {
  return (
    <>
      {/* The wordmark row is the same height as the page header beside it, so
          the rail's foot and the title's baseline sit on one line across the
          whole screen. The product is NIAT — the reference's own brand is a
          mock and does not travel with its layout. */}
      <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden
            className="grid size-9 shrink-0 place-items-center rounded-control bg-primary text-inverted"
          >
            <IconOverview size={20} />
          </span>
          <span className="min-w-0">
            <span className="font-display block truncate text-sm font-semibold tracking-tight text-sidebar-text">
              NIAT
            </span>
            <span className="block truncate text-[11px] leading-tight text-sidebar-text-muted">
              {ROLE_LABEL[role]}
            </span>
          </span>
        </div>
        {onClose ? (
          <IconButton
            label="Close navigation"
            onClick={onClose}
            className="-mr-2 text-sidebar-text-muted hover:bg-sidebar-hover-bg hover:text-sidebar-text"
          >
            <IconClose size={20} />
          </IconButton>
        ) : null}
      </div>

      <nav aria-label="Main" className="flex-1 overflow-y-auto p-3">
        {GROUP_ORDER.map((group, groupIndex) => {
          const items = nav.filter((item) => item.group === group);
          if (items.length === 0) return null;

          return (
            <ul
              key={group}
              className={
                groupIndex > 0
                  ? "mt-3 space-y-0.5 border-t border-sidebar-border pt-3"
                  : "space-y-0.5"
              }
            >
              {items.map((item) => {
                const Icon = item.icon;
                const active =
                  pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <li key={item.href}>
                    {/* Selected is a soft blue wash, blue text and a short
                        indicator bar at the leading edge — three quiet signals
                        rather than one loud one. On a white rail an inverted
                        pill would be the loudest object on the screen, which is
                        not what "you are here" needs to be.

                        The bar is drawn with a pseudo-element rather than a
                        border so an unselected item is not one transparent
                        border-width narrower than its neighbours. */}
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={`relative flex items-center gap-3 rounded-control px-3 py-2.5 text-sm font-medium transition-colors ${
                        active
                          ? "bg-sidebar-active-bg text-primary-text before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-sidebar-active-accent before:content-['']"
                          : "text-sidebar-text hover:bg-sidebar-hover-bg"
                      }`}
                    >
                      <Icon
                        size={20}
                        className={`shrink-0 ${active ? "text-primary" : "text-sidebar-text-muted"}`}
                      />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          );
        })}
      </nav>

      {/* The bell and the profile used to sit down here. They moved to the top
          bar, where "who am I, and what wants my attention" reads as one group
          beside the page's own title rather than as a footnote under the
          navigation. */}
    </>
  );
}

function UserMenu({
  userName,
  account,
  role,
  tone = "dark",
}: {
  userName: string;
  account: AccountControls;
  /** Shown under the name on the light bar, as the reference does. */
  role?: Role;
  /**
   * Which surface the trigger sits on. One component rather than two, because
   * the MENU it opens is identical on both and a second copy would be a second
   * account experience waiting to drift.
   */
  tone?: "dark" | "light";
}) {
  const [open, setOpen] = useState(false);
  const light = tone === "light";
  const name = account.profile?.name ?? userName;

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        className={`flex items-center gap-2.5 rounded-control px-1.5 py-1.5 transition-colors ${
          light ? "hover:bg-sunken" : "hover:bg-white/15"
        }`}
      >
        <Avatar
          name={name}
          avatarUrl={account.profile?.avatarUrl ?? null}
          size={light ? 34 : 28}
          className={light ? "bg-primary-subtle text-primary-text" : "bg-white/20 text-white"}
        />
        {light ? (
          <span className="hidden min-w-0 text-left sm:block">
            <span className="block max-w-36 truncate text-sm font-semibold text-content">
              {name}
            </span>
            {role ? (
              <span className="block text-xs text-muted">{ROLE_LABEL[role]}</span>
            ) : null}
          </span>
        ) : (
          <span className="hidden max-w-32 truncate text-sm text-white sm:inline">{name}</span>
        )}
        <IconChevronDown
          size={16}
          className={`hidden shrink-0 sm:block ${light ? "text-subtle" : "text-white/80"}`}
        />
      </button>

      {open ? (
        <>
          <button
            aria-hidden
            tabIndex={-1}
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-10 cursor-default"
          />
          <div
            role="menu"
            /* No name/photo header block — the trigger this opens from
               already shows the name, right beside it. */
            className="absolute right-0 z-20 mt-1 w-60 overflow-hidden rounded-card border border-line bg-surface shadow-raised"
          >
            <AccountMenuItems account={account} onPicked={() => setOpen(false)} />
          </div>
        </>
      ) : null}
    </div>
  );
}
