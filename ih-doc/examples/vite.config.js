import { defineConfig } from 'vite';
import ihVARP from '@inebhedj/ih-varp';

export default defineConfig({
  plugins: [
    ihVARP({
      assetPaths: ['./src/assets'],
      exceptHTML: ['ignore-this.html'],
      exceptAssets: ['ignore-this.png'],
      mapExtensions: ['.css', '.js'],
      verbose: true
    })
  ]
});
