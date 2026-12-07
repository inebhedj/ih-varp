import { defineConfig } from 'vite';
import ihVARP from '@inebhedj/ih-varp';
/* other codes */

export default defineConfig({
  /* vite configuration settings... */
  plugins: [
    /* other plugins... */
    ihVARP({
      assetPaths: ['./src/assets'],
      exceptHTML: ['ignore-this.html'],
      exceptAssets: ['ignore-this.png'],
      mapExtensions: ['.css', '.js'],
      verbose: true
    })
    /* other plugins... */
  ]
  /* other configuration settings... */
});
