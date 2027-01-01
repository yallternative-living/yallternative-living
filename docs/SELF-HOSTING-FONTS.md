# Self-hosting the fonts (Reference Guide)

> **Note**: Self-hosting is fully active sitewide using **Gloock** (display serif) and **DM Sans** (sans-serif) vendored in `assets/fonts/` (`gloock-400.woff2`, `dm-sans-400.woff2`, `dm-sans-500.woff2`, `dm-sans-600.woff2`, `dm-sans-700.woff2`; see `docs/DEVELOPMENT.md` §3 and §15). Google Fonts is completely removed from the runtime path. This document is preserved as the reference guide on font self-hosting principles, metric-matched fallback overrides, and layout stability.

## 1. Download the fonts

```bash
node scripts/self-host-fonts.js
```

This writes `assets/fonts/gloock-400.woff2`, `dm-sans-400.woff2`,
`dm-sans-500.woff2`, `dm-sans-600.woff2`, `dm-sans-700.woff2`.

## 2. Add @font-face + metric-matched fallbacks

Declare the self-hosted `@font-face` rules (using paths relative to
`assets/css/styles.css`), the calibrated fallback faces, and the `--font-*`
stacks:

```css
/* Self-hosted webfonts + metric-matched fallbacks (assets/css/styles.css) */
@font-face {
  font-family: "Gloock";
  src: url("../fonts/gloock-400.woff2") format("woff2");
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "DM Sans";
  src: url("../fonts/dm-sans-400.woff2") format("woff2");
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "DM Sans";
  src: url("../fonts/dm-sans-500.woff2") format("woff2");
  font-weight: 500;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "DM Sans";
  src: url("../fonts/dm-sans-600.woff2") format("woff2");
  font-weight: 600;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "DM Sans";
  src: url("../fonts/dm-sans-700.woff2") format("woff2");
  font-weight: 700;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "DM Sans Fallback";
  src: local("Arial"), local("Helvetica Neue"), local("Liberation Sans");
  size-adjust: 103.8%;
  ascent-override: 99%;
  descent-override: 31%;
  line-gap-override: 0%;
}
@font-face {
  font-family: "Gloock Fallback";
  src: local("Georgia");
  size-adjust: 101.5%;
  ascent-override: 98%;
  descent-override: 23%;
  line-gap-override: 0%;
}
@font-face {
  font-family: "Gloock Serif Fallback";
  src: local("Times New Roman"), local("Liberation Serif");
  size-adjust: 110.5%;
  ascent-override: 90%;
  descent-override: 21%;
  line-gap-override: 0%;
}

:root {
  --font-display: "Gloock", "Gloock Fallback", "Gloock Serif Fallback", "Georgia", serif;
  --font-body: "DM Sans", "DM Sans Fallback", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
```

> The `DM Sans Fallback` (`size-adjust: 103.8%`, `ascent-override: 99%`,
> `descent-override: 31%`), `Gloock Fallback` (`size-adjust: 101.5%`,
> `ascent-override: 98%`, `descent-override: 23%` for Georgia), and
> `Gloock Serif Fallback` (`size-adjust: 110.5%`, `ascent-override: 90%`,
> `descent-override: 21%` for Times New Roman / Liberation Serif) overrides above are
> calibrated against real rendered copy across the site so the swap from
> fallback to webfont does not reflow paragraphs or headings. Re-measure
> against real copy (or run `@capsizecss/core` / Fontaine as a starting point)
> if the font families ever change.

## 3. Remove Google Fonts `<head>` links (and do not add font preloads)

In each HTML file, remove the Google Fonts `<link>` tags:

```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="preload" as="style" href="https://fonts.googleapis.com/css2?...">
<link rel="stylesheet" ... href="https://fonts.googleapis.com/css2?..." media="print" onload="...">
<noscript><link rel="stylesheet" href="https://fonts.googleapis.com/css2?..."></noscript>
```

No replacement `<link>` tag is needed in `<head>`, and **`index.html`
deliberately omits `<link rel="preload" as="font">`**: a high-priority font
preload measurably delayed first paint by ~70ms on a throttled mobile profile
and competed with the render-blocking stylesheet and the homepage hero LCP
image preload. With `font-display: swap` and the metric-matched `DM Sans
Fallback` and `Gloock Fallback` rules in `assets/css/styles.css`, fonts swap in
without layout shift and without racing the hero LCP image (see also
`docs/DEVELOPMENT.md` §15).

## 4. Update the CSP

In `scripts/build-security-headers.js`, remove
`https://fonts.googleapis.com` from `style-src` and
`https://fonts.gstatic.com` from `font-src` (the self-hosted files are covered
by `'self'`). Then:

```bash
npm run build-security-headers
```

## 5. Add the fonts to the service-worker precache (optional but nice)

Add all five `/assets/fonts/*.woff2` paths (`gloock-400.woff2`,
`dm-sans-400.woff2`, `dm-sans-500.woff2`, `dm-sans-600.woff2`, and
`dm-sans-700.woff2`) to `ASSETS_TO_CACHE` in `sw.js` so they're available
offline.

## 6. Verify

```bash
npm run test          # qa-check.js
npm run test:integration
```

Then load the site and confirm headings (Gloock) and body (DM Sans) render, with
no flash of a different font and no layout jump.
