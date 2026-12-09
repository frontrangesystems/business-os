/** @type {import('tailwindcss').Config} */
import { businessOsPreset } from './src/lib/tailwind-preset.js';

export default {
  presets: [businessOsPreset],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
};
