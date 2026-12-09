// The Business OS Tailwind preset. Every color, the radius scale and the
// fonts point at CSS variables defined in `styles.css`, so a client skins
// its install by overriding those variables in one CSS file (see
// THEMING.md), never by editing class names or copying this config.
//
// The shell's tailwind.config.js does:
//
//   import { businessOsPreset } from '@frontrangesystems/business-os-ui/tailwind-preset';
//   import { tailwindContent } from '@frontrangesystems/business-os-ui/tailwind-content';
//   export default {
//     presets: [businessOsPreset],
//     content: ['./src/ui/**/*.{ts,tsx,html}', ...tailwindContent],
//   };
//
// Variables hold space-separated RGB channels (`--accent: 15 118 110`), not
// hex, so opacity modifiers (`bg-accent/10`, `bg-ink-800/50`) keep working.

/** `rgb(var(--name) / <alpha-value>)`: a color Tailwind can apply opacity to. */
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;

const inkSteps = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];

/** ok / warn / bad: the solid color plus the soft panel set (background, border, text) that flips in dark mode. */
const status = (name) => ({
  DEFAULT: v(name),
  soft: v(`${name}-soft`),
  line: v(`${name}-line`),
  ink: v(`${name}-ink`),
});

/** @type {import('tailwindcss').Config} */
export const businessOsPreset = {
  content: [],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)'],
        mono: ['var(--font-mono)'],
      },
      colors: {
        // Neutral scale. Fixed per install: it does not flip in dark mode
        // (pages pair `bg-ink-50 dark:bg-ink-950` themselves). A client may
        // retint it (warmer, cooler) by overriding all eleven steps.
        ink: Object.fromEntries(inkSteps.map((s) => [s, v(`ink-${s}`)])),
        // The brand color: primary buttons, links, focus rings, selection.
        accent: {
          DEFAULT: v('accent'),
          hover: v('accent-hover'),
          // Text on a solid accent background. White unless the brand color is light.
          fg: v('accent-fg'),
        },
        ok: status('ok'),
        warn: status('warn'),
        bad: status('bad'),
      },
      borderRadius: {
        sm: 'var(--radius-sm)',
        DEFAULT: 'var(--radius)',
        md: 'var(--radius-md)',
        lg: 'var(--radius-lg)',
      },
    },
  },
  plugins: [],
};

export default businessOsPreset;
