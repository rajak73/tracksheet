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
import { useUniversityZone } from "@/app/_lib/zone";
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
  IconSearch,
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
  universityName = null,
  children,
}: {
  role: Role;
  userName: string;
  /**
   * The university this session belongs to, or null for a global admin.
   *
   * Handed down from the layout, which already reads the row for its timezone.
   * The sidebar states it beside the zone — see `SidebarFooter`.
   */
  universityName?: string | null;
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
        <aside className="fixed inset-y-0 left-0 z-50 hidden w-[var(--ref-sidebar-w)] border-r border-ref-line bg-ref-sidebar lg:flex lg:flex-col">
          <SidebarContent
            nav={nav}
            pathname={pathname}
            universityName={universityName}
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
                nav={nav}
                pathname={pathname}
                universityName={universityName}
                onClose={() => setDrawerOpen(false)}
              />
            </aside>
          </div>
        ) : null}

        <div className="lg:pl-[var(--ref-sidebar-w)]">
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
          {/* ── The desktop top bar ──────────────────────────────────────
           * Page identity on the left; search, notifications and the account on
           * the right, in that order, at the reference's height.
           *
           * The search field is DELIBERATELY inert. The reference shows one and
           * this product has no global search behind it, so it renders as a
           * read-only control that submits nothing rather than as a box that
           * looks like it searches and silently does not. Adding a search
           * backend for visual parity would be inventing a feature. */}
          <header className="sticky top-0 z-40 hidden border-b border-ref-line bg-ref-surface lg:block">
            <div className="flex h-[5.6875rem] items-center gap-6 px-10">
              <div className="min-w-0 flex-1">
                {shown ? (
                  <>
                    <h1 className="truncate text-[1.5rem] font-extrabold leading-tight tracking-tight text-ref-ink 2xl:text-[1.72rem]">
                      {shown.title}
                    </h1>
                    {shown.description ? (
                      <p className="truncate text-[0.94rem] leading-snug text-ref-ink-2">
                        {shown.description}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-4">
                {/* ── Decoration, and the first thing to go when space is short
                    This field is inert: the render carries it and this product
                    has no global search behind it, so it renders as a read-only
                    control rather than as a box that looks like it searches.

                    It also costs 256px of a bar whose left half has to hold the
                    page's name AND the sentence under it. Below the render's
                    own width that sentence was being cut off — on nine screens
                    at 1280 — to keep a control that does nothing. So it is
                    shown from `2xl` up, where the render's width exists, and
                    the words get the room everywhere else. */}
                <div
                  className="hidden h-11 w-[16rem] items-center gap-2.5 rounded-full bg-ref-page px-4 text-ref-ink-3 2xl:flex"
                  aria-hidden
                >
                  <IconSearch size={20} />
                  <span className="truncate text-[0.94rem]">Search anything...</span>
                </div>

                <NotificationBell placement="header" />

                <span aria-hidden className="h-9 w-px bg-ref-line" />

                <UserMenu userName={userName} role={role} account={account} tone="light" />
              </div>
            </div>
          </header>

          <main
            id="main"
            /* Reference gutters: 40px either side, 28px above the first band. */
            className="mx-auto w-full max-w-[104rem] px-4 py-6 sm:px-6 lg:px-10 lg:py-7"
          >
            {/* ── The trail sits on the page, not in the bar ────────────────
                The render puts it as the first row of the content area, below
                the header's rule and above the first card — where a trail
                reads as "how you got to this page". Stacked above the title
                inside the bar it pushed the title down and made the drill-down
                screens' top bar a line taller than every other screen's. */}
            {shown?.breadcrumb ? (
              <div className="mb-5 hidden text-[0.85rem] text-ref-ink-3 lg:block">
                {shown.breadcrumb}
              </div>
            ) : null}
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

/**
 * The EduLog mark: an open book, in the product's one blue.
 *
 * Drawn rather than imported, so the rail carries no runtime image request and
 * the mark inherits `currentColor` like every other icon here.
 */
function BrandMark() {
  return (
    <svg width="38" height="38" viewBox="0 0 38 38" fill="none" aria-hidden>
      <path
        d="M4 8.5C4 7.4 4.9 6.5 6 6.5h9.2c2 0 3.8 1.3 3.8 3.2V31c0-1.6-1.6-2.8-3.5-2.8H6c-1.1 0-2-.9-2-2V8.5Z"
        fill="currentColor"
      />
      <path
        d="M34 8.5c0-1.1-.9-2-2-2h-9.2c-2 0-3.8 1.3-3.8 3.2V31c0-1.6 1.6-2.8 3.5-2.8H32c1.1 0 2-.9 2-2V8.5Z"
        fill="currentColor"
        opacity="0.62"
      />
    </svg>
  );
}

/**
 * The rail: brand, navigation, and which university this session reads.
 *
 * Shared by the desktop sidebar and the mobile drawer, so the two cannot drift
 * into different navigation.
 */
function SidebarContent({
  nav,
  pathname,
  universityName,
  onClose,
}: {
  universityName: string | null;
  nav: NavItem[];
  pathname: string;
  onClose?: () => void;
}) {
  const timeZone = useUniversityZone();
  return (
    <>
      {/* The wordmark row is the same height as the page header beside it, so
          the rail's foot and the title's baseline sit on one line across the
          whole screen. The product is NIAT — the reference's own brand is a
          mock and does not travel with its layout. */}
      {/* ── The brand block ────────────────────────────────────────────
          The reference runs the sidebar as ONE continuous surface: no rule
          under the logo, and the product name sits over a small strapline
          rather than over the role. Logo, wordmark and strapline are the three
          things in it, at the reference's sizes. */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-6 pb-2 pt-7">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden className="shrink-0 text-ref-primary">
            <BrandMark />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[1.35rem] font-extrabold leading-none tracking-tight text-ref-ink">
              EduLog
            </span>
            <span className="mt-1 block truncate text-[0.7rem] leading-tight text-ref-ink-3">
              For a brighter learning tomorrow
            </span>
          </span>
        </div>
        {onClose ? (
          <IconButton
            label="Close navigation"
            onClick={onClose}
            className="-mr-2 text-ref-ink-3 hover:bg-ref-primary-soft hover:text-ref-primary"
          >
            <IconClose size={20} />
          </IconButton>
        ) : null}
      </div>

      <nav aria-label="Main" className="flex-1 overflow-y-auto px-4 pt-4">
        {GROUP_ORDER.map((group, groupIndex) => {
          const items = nav.filter((item) => item.group === group);
          if (items.length === 0) return null;

          return (
            <ul key={group} className={groupIndex > 0 ? "mt-2 space-y-1 pt-2" : "space-y-1"}>
              {items.map((item) => {
                const Icon = item.icon;
                const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <li key={item.href} className="relative">
                    {/* ── The selected row ────────────────────────────────
                        A soft blue pill, blue icon and label, and a short blue
                        bar pinned to the rail's own left edge — OUTSIDE the
                        pill, which is where the reference puts it. Drawn as a
                        sibling rather than a border so an unselected row is
                        not a pixel narrower than its neighbours. */}
                    {active ? (
                      <span
                        aria-hidden
                        className="absolute left-[-1rem] top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-r-full bg-ref-primary"
                      />
                    ) : null}
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={`flex h-[3.1rem] items-center gap-3.5 rounded-ref-control px-3.5 text-[0.97rem] transition-colors ${
                        active
                          ? "bg-ref-primary-soft font-semibold text-ref-primary"
                          : "font-medium text-ref-ink-2 hover:bg-ref-primary-soft/60 hover:text-ref-ink"
                      }`}
                    >
                      <Icon
                        size={20}
                        className={`shrink-0 ${active ? "text-ref-primary" : "text-ref-ink-3"}`}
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

      {/* ── Which university, and in whose clock ────────────────────────
          This was a promo panel — "A more engaged teaching community", a
          sparkle in a bubble, two bold lines and a slogan. It is what the
          reference carries, and on a reference that makes sense: a mockup is
          itself a pitch. Nobody who opens this product every morning needs to
          be sold it, and the panel was not a control — nothing was wired
          behind it.

          What replaced it is the one fact the chrome never stated. EVERY date
          in this product — a day's boundary, a week's start, what "today"
          means — is judged in the university's zone, not the reader's. A
          manager reading Monday from another country had nothing on screen
          telling them why it did not match their own clock. Now the rail says
          so, quietly, on every page.

          An admin belongs to no university and gets the honest version of the
          same sentence rather than a blank space. */}
      <div className="shrink-0 px-4 pb-6">
        <p className="text-[0.82rem] font-semibold leading-snug text-ref-ink-2">
          {universityName ?? "All universities"}
        </p>
        <p className="mt-0.5 text-[0.75rem] leading-snug text-ref-ink-3">
          {timeZone ? `${timeZone} \u00b7 all dates` : "Dates follow each university"}
        </p>
      </div>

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
          size={light ? 44 : 28}
          className={light ? "bg-ref-primary-soft text-ref-primary" : "bg-white/20 text-white"}
        />
        {light ? (
          <span className="hidden min-w-0 text-left sm:block">
            <span className="block max-w-40 truncate text-[0.97rem] font-bold leading-tight text-ref-ink">
              {name}
            </span>
            {role ? (
              <span className="block text-[0.82rem] leading-tight text-ref-ink-3">
                {ROLE_LABEL[role]}
              </span>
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
