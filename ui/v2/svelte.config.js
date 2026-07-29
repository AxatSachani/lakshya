import adapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  kit: {
    adapter: adapter({
      pages: 'build',
      assets: 'build',
      fallback: 'index.html',
      precompress: false,
      strict: false
    }),
    paths: {
      // P3.V1.4: served from the site root. Previously mounted at /v2 while
      // the legacy static dashboard held /. Legacy dashboard is retired; V2
      // is the only dashboard.
      base: ''
    },
    alias: {
      $lib: 'src/lib'
    }
  }
};

export default config;
