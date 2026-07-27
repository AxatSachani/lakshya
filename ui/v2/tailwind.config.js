/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/**/*.{html,js,svelte,ts}'],
  theme: {
    extend: {
      colors: {
        // Dark theme inspired by the existing /public/index.html
        bg: {
          900: '#0a0d12',
          800: '#11151c',
          700: '#161b24',
          600: '#1d2330'
        },
        line: {
          DEFAULT: '#222a37',
          strong: '#2c3645'
        },
        ink: {
          DEFAULT: '#e6edf3',
          muted: '#8b96a8',
          dim: '#5e6877'
        },
        accent: {
          bull: '#26d782',
          bear: '#ff5577',
          warn: '#ffaa33',
          info: '#5aa9ff',
          neutral: '#8b96a8'
        }
      },
      fontFamily: {
        mono: ['ui-monospace', 'SFMono-Regular', 'SF Mono', 'Menlo', 'monospace'],
        sans: ['-apple-system', 'BlinkMacSystemFont', 'Inter', 'system-ui', 'sans-serif']
      },
      boxShadow: {
        card: '0 1px 0 0 rgba(255,255,255,0.04) inset, 0 8px 24px -12px rgba(0,0,0,0.6)'
      }
    }
  },
  plugins: []
};
