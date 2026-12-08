# Changelog

## 1.0.1

### Fixed

- Removed top-level `export` from `IhVarpOptions` in `lib/ih-varp.d.ts` so `export = ihVARP` compiles without `TS2309` when `skipLibCheck` is disabled.

## 1.0.0

### Added

- Initial release of `@inebhedj/ih-varp` (IH Vite Assets Replicator Plugin), supporting Vite 6, 7, and 8.
- Copies assets referenced in HTML files (`src`, `href`, `srcset`, `poster`, `og:image` / `twitter:image` meta tags, and quoted `src="..."` / `href="..."`) from `assetPaths` or next to the HTML file into the output directory.
- Supports `<base href>`, Vite `base` (including relative `./` and server-absolute `/app/`), query strings, fragments, percent-encoded and entity-encoded references, `../` above output, large-file streaming, and `.map` files via `mapExtensions`.
- Respects `public/` and Vite/plugin-generated files (never overwrites them).
- Never copies or serves `.env`, `.env.*`, `*.pem`, or `*.crt` files (case-insensitive by filename, logging a warning even when `verbose: false`).
- Dev server middleware serving referenced assets (respecting `public/`, `exceptHTML`, `exceptAssets`, `base`, and path safety).
- Watch mode support for updated source files and newly created missing files.
- Supports both ESM `import` and CommonJS `require`, with TypeScript type declarations.
