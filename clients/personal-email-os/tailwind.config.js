/** @type {import('tailwindcss').Config} */
import { businessOsPreset } from '@frontrangesystems/business-os-ui/tailwind-preset';
import { tailwindContent } from '@frontrangesystems/business-os-ui/tailwind-content';

// Colors, radius and fonts come from the framework preset (THEMING.md in @frontrangesystems/business-os-ui).
export default {
  presets: [businessOsPreset],
  // The install's own UI files AND @frontrangesystems/business-os-ui's source, so every class either uses is emitted.
  content: ['./src/ui/**/*.{ts,tsx,html}', ...tailwindContent],
};
