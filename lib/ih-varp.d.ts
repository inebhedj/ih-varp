import type { Plugin } from 'vite';

export interface IhVarpOptions {
  assetPaths?: string | string[];
  exceptHTML?: string | string[];
  exceptAssets?: string | string[];
  mapExtensions?: string | string[];
  verbose?: boolean;
}

declare function ihVARP(options?: IhVarpOptions): Plugin;

declare namespace ihVARP {
  export type { IhVarpOptions };
  export { ihVARP };
}

export = ihVARP;
