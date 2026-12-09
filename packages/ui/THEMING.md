# Theming an install

An install's look is set in two places. No component or page changes per client.

1. **Tokens:** CSS variables, overridden in the client's `src/ui/theme.css`.
2. **Branding:** name, logo, tab title and favicon, passed to `createOperatorApp({ branding })` in `src/ui/main.tsx`.

## Setup

`tailwind.config.js` uses the framework preset. Don't copy colors into it.

```js
import { businessOsPreset } from '@frontrangesystems/business-os-ui/tailwind-preset';
import { tailwindContent } from '@frontrangesystems/business-os-ui/tailwind-content';

export default {
  presets: [businessOsPreset],
  content: ['./src/ui/**/*.{ts,tsx,html}', ...tailwindContent],
};
```

`src/ui/main.tsx` imports the framework styles first, then the skin:

```ts
import '@frontrangesystems/business-os-ui/styles.css';
import './theme.css';
```

The preset is required from `business-os-ui` 0.0.25. The framework's own CSS uses classes that only the preset defines (`bg-ok-soft`, `text-accent-fg`), so a client still on a copied config fails to build.

## Tokens

Colors are **space-separated RGB channels**, not hex: `--accent: 0 110 79;`, not `#006E4F`. That's what makes opacity modifiers like `bg-accent/10` work.

| Variable | What it is | Default |
|---|---|---|
| `--accent` | Brand color: primary buttons, links, focus ring, selection | `15 118 110` (teal) |
| `--accent-hover` | Primary button hover | `13 105 99` |
| `--accent-fg` | Text on a solid accent background. Set it dark when the brand color is light | `255 255 255` |
| `--font-sans`, `--font-mono` | Font stacks. Load web fonts with a `<link>` in `index.html` | system fonts |
| `--radius-sm`, `--radius`, `--radius-md`, `--radius-lg` | Corner radius scale (`rounded-sm` to `rounded-lg`) | `.25 / .375 / .5 / .5rem` |
| `--ink-50` … `--ink-950` | Neutral scale. Override all eleven steps together to make it warmer or cooler | cool grey |
| `--ok`, `--warn`, `--bad` | Solid status colors | green, amber, red |
| `--{ok,warn,bad}-soft`, `-line`, `-ink` | Status panel background, border and text. The framework redefines these under `.dark`, so **override one in both `:root` and `.dark`**, or the framework's dark value wins | |

**Dark mode.** Pages pick an ink step per mode themselves (`bg-ink-50 dark:bg-ink-950`), so **the ink scale must not change under `.dark`**. Brand tokens can, and usually should. A deep brand color fails contrast on a dark background, so set a lighter one in `.dark`:

```css
:root { --accent: 0 110 79; --accent-hover: 0 90 64; --accent-fg: 255 255 255; }
.dark { --accent: 144 199 74; --accent-hover: 125 181 58; --accent-fg: 10 10 11; }
```

`.btn-danger` puts white text on `--bad`, so keep `--bad` dark enough for white (4.5:1).

Not skinnable yet: card, input, dialog and sidebar surfaces are white in light mode and `ink-900` in dark (`bg-white` at the call sites). Retint the ink scale for a warmer or cooler look. A `--surface` token is the next step if a client needs a colored surface.

Check contrast: `--accent` against white (light mode) and against `ink-950` (dark mode) should be at least 4.5:1 for text. `--accent-fg` on `--accent` should be too.

## Classes to use

- **Status panels:** `notice-ok`, `notice-warn`, `notice-bad` (border, background and text). Add padding and radius at the call site.
- **Pills:** `pill-ok`, `pill-warn`, `pill-bad`, `pill-muted`.
- **Buttons:** `btn-primary`, `btn-secondary`, `btn-ghost`, `btn-danger`. Plus `card`, `input`, `label`.

**Never use raw palette classes** (`red-50`, `green-700`, `gray-*`) or hex in markup: they don't follow the skin.

## Branding

```ts
createOperatorApp({
  branding: {
    businessName: 'Thunder',   // sidebar and login heading; tab title by default
    logoUrl: '/logo.png',      // sidebar and login page
    logoTone: 'dark',          // optional, monochrome logos only
    headerBackground: 'dark',  // optional, for multi-color logos
    title: 'Thunder',          // optional tab title
    faviconUrl: '/favicon.png' // optional
  },
});
```

Also set `<title>` and the favicon `<link>` in `index.html`. They show before the app mounts.
