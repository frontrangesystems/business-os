# @frontrangesystems/business-os-ui

Operator console. Vite + React + Tailwind.

## What's here

- **Login** (with TOTP step-up handled inline).
- **Sidebar.** From md up, an inline rail; open or collapsed is remembered in localStorage (`businessos.nav.open`). Below md, a drawer behind the hamburger: closed on every load, opens over the page, closes on a link, the X, a tap outside, Escape or turning wide, and never changes the desktop setting.
- **One page that scrolls.** The document scrolls, menu included, under a sticky top bar. There is no inner scroll area, so a page's `position: sticky` and `scrollIntoView` work against the window; `scroll-padding-top` on `html` keeps targets clear of the bar. A new page starts at the top, and Back returns to where someone was once the page has loaded (`lib/scroll-memory.ts`). When the menu has scrolled away, the bar's button goes back up to it.
- **Menu groups.** `createOperatorApp({ navGroups: [{ label, pages, closed }] })` arranges the menu; `pages` are full paths. Groups only sort what a user may already see, an unlisted page shows under "More", Account is at the bottom by Sign out, and focused users keep one plain list. Without it, the menu is the framework's pages, Modules and Operator.
- **Agents list + detail.** Auto-rendered settings form derived from the manifest's Zod schema via `zodToFieldSchema`. Manual run button, recent runs table, required-connector pills.
- **Connectors page.** Capability → registered providers → operator-configured instances. Add instance (provider picker + display name), set encrypted credentials, expand inline settings form, activate/deactivate with capability-exclusive semantics, cascade delete.
- **Audit log.** Filterable by action / agent / time bucket.
- **Settings.** TOTP enroll / disable, account.

## Run

```sh
pnpm dev      # Vite dev server on http://localhost:4937
pnpm build    # Vite production build → dist/ (served by @frontrangesystems/business-os-core)
```

Dev server proxies `/api`, `/auth`, `/healthz`, `/readyz` to the running Fastify on `API_PORT`.

## Built artifacts

The built `dist/` directory is what `@frontrangesystems/business-os-core` serves at `/` in production via `@fastify/static`. SPA fallback to `index.html` for any path that isn't an API route.
