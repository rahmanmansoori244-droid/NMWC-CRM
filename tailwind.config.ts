import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#EFF6FF',
          100: '#DBEAFE',
          200: '#BFDBFE',
          500: '#3B82F6',
          600: '#2563EB',
          700: '#1D4ED8',
          800: '#1E40AF',
          900: '#1E3A8A',
        },
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        lg: '0.5rem',
        md: '0.375rem',
        sm: '0.25rem',
      },
      // Qareen (2026-12): cards rise, the ring and the bars draw in. Behind motion-safe: only, and
      // each ends at the element's own look, so without motion everything stands as it is.
      keyframes: {
        'q-rise': { from: { opacity: '0', transform: 'translateY(14px)' } },
        'q-ring': { from: { strokeDashoffset: '264' } },
        'q-bar': { from: { width: '0' } },
      },
      animation: {
        'q-rise': 'q-rise .5s ease-out both',
        'q-ring': 'q-ring 1.2s ease-out both',
        'q-bar': 'q-bar 1.2s ease-out both',
      },
    },
  },
  plugins: [],
};

export default config;
