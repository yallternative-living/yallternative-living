# Y'allternative Living, website

A fast, dependency-free, static website for **Y'allternative Living**
(Landrum, SC), handmade salves, soaks, body care and apparel, sold on
Etsy and at Upstate SC farmers markets / Pride events.

> **Documentation ownership boundaries:** This file is the architectural entry
> point for the storefront (Savanna's Quick-Start Guide, design system, page
> boilerplate, and CMS overview). Fast-moving inventories and subsystem specs
> live in their canonical owners — update those files rather than duplicating
> counts or tables here:
>
> | Domain | Canonical Owner |
> | :--- | :--- |
> | Cloudflare Worker `/api/*` routes, env vars, secrets, Kit v4 & deployment | [`workers/README.md`](../workers/README.md) |
> | GitHub Actions workflows (`.github/workflows/`), npm scripts & QA gates | [`AGENTS.md`](../AGENTS.md) |
> | Umami analytics, `/porch-light/` first-party proxy, events & UTMs | [`docs/ANALYTICS.md`](ANALYTICS.md) |
> | Cloudflare D1 schema, Durable Objects & state-layer architecture | [`docs/STATE-LAYER.md`](STATE-LAYER.md) |

## 🌸 Savanna's Quick-Start Guide

Hey Savanna! Welcome to your website. I put this quick guide together at the top of the README to make it super easy for you to manage the shop, update content, and get everything hooked up for launch without having to dig through a bunch of code.

### 1. How to Edit Your Products, Events & FAQs (No Code Required)

I've set up a simple **Website Dashboard** where you can edit the site's content using friendly forms (so you never have to touch a text editor or type any code):

- Where to go: `https://yallternativeliving.com/admin`
- What you can do here:
  - Products: Add new items, change prices, update descriptions, ingredients, or inventory levels.
  - Markets & Events: Add upcoming market dates or move past dates to "recent appearances."
  - FAQ List: Change the customer questions and answers.
  - Shop Info: Edit the shop description or banner texts.
- How it works: When you make changes and click **Save**, the system waits through a 1-minute quiet debounce window (`sleep 60` in `.github/workflows/cms-publish.yml`) to batch consecutive edits together, then runs the ~3–5 minute build and QA pipeline (`admin/config.yml`) before updating the live site — or tap **Publish Now** in the bottom-right corner of `/admin` to skip the 1-minute wait.
- For technical setup (if you want me to walk you through it): See [Section 20 (CMS Auth Setup)](#20-product-editor-sveltia-cms-at-admin-explained).

### 2. Checklist to Launch Your Store (Linking Your Tools)

To start taking payments, sending newsletters, or moderating reviews directly on the site, you'll need to create accounts on these external platforms and link them to the site. **For the click-by-click version of every step below (exact menu paths, a fill-in-the-blank handoff sheet at the end), see [docs/SETUP-GUIDE.md](SETUP-GUIDE.md)**, this list is just the summary.

1. [ ] Hosting & Domain (Cloudflare & Porkbun): Host the static storefront on Cloudflare Workers with Static Assets (`yallternative-site`) for free and point your custom domain at Cloudflare DNS. (Setup steps in [Section 12](#12-deployment)).
2. [ ] Customer Checkout & Credit Cards (Stripe + Cloudflare): Two accounts, not one, but you create both yourself, same as everything else on this list. **(a)** Sign up for Stripe and grab a secret key, same as any account here. **(b)** Sign up for Cloudflare too, then invite me in as a Member. That key doesn't do anything by itself: it has to be installed on a small piece of backend code (`workers/checkout.js`) that also has to be _deployed_ inside your Cloudflare account using a command-line tool called Wrangler, that part is genuinely my job, not a form to fill out. Ask me to run it once you've invited me in. (Full steps in [Section 8](#8-the-shopping-system-explained) and `workers/README.md`.)
3. [ ] Email Newsletters (Kit): Collects customer email addresses from the signup box in the footer so you can send them updates. (Setup steps in [Section 13](#13-newsletter-signup-explained)).
4. [ ] Contact Form, Customer Reviews & Restock Alerts (First-party Cloudflare Worker + Resend): Handled directly by the checkout Worker (`POST /api/contact`, `POST /api/review`, and `POST /api/restock`) and delivered through Resend, no third-party Formspree account required. (Details in [Section 16](#16-on-site-review-submissions-explained) and `workers/README.md`).
5. [ ] Gift Card Emails (Resend): Required for the built-in gift-card system (item 2's checkout Worker uses it) to actually email a redeemable code once someone buys one, not optional. (Setup steps in `workers/README.md`.)
6. [ ] Customer Live Chat (Tawk.to - Optional): Adds a small chat bubble to the bottom of the pages so customers can ask you questions. (Setup steps in [Section 19](#19-live-chat-explained)).
7. [ ] Store Management (Sveltia CMS): Log in to your secure admin panel at `https://yallternativeliving.com/admin` using either **Sign In with GitHub** (backed by the `cms-auth/` Cloudflare Worker) or **Sign In Using Access Token** (`auth_methods: [oauth, token]` in `admin/config.yml`). **Netlify is not involved** (its old Git Gateway login is deprecated). See [Section 20](#20-product-editor-sveltia-cms-at-admin-explained).

### 3. Website Domain (`yallternativeliving.com`)

The live site runs at `https://yallternativeliving.com`. All canonical URLs, Open Graph tags, JSON-LD structured data, `sitemap.xml`, and `robots.txt` are generated for that domain by `scripts/build-site-data.js` (see [Section 10](#10-seo--ai-agent-optimization-already-in-place)).

This file is both **maintenance documentation** for whoever edits the
site later, and the **build spec** every page in the site follows, so
keep it in sync if you change the design system.

## 1. Brand facts (source: the business's own Facebook page & Etsy shop)

- Name: Y'allternative Living
- Positioning: Queer-owned • Southern-raised • Alt-inspired. "Handmade
  self-care. Scrubs, soaks & scents for the black sheep & bold hearts.
  Taking up space & smelling AMAZING."
- Location: Landrum, SC (Upstate South Carolina). Sells at local
  farmers markets and Pride events (e.g. Upstate Pride).
- Founder: Savanna
- Email: hello@yallternativeliving.com
- Etsy shop: https://www.etsy.com/shop/YallternativeLivinCO, 4.9★ (35 ratings)
- Facebook: https://www.facebook.com/p/Yallternative-Living-61577943406316/ (308 followers)
- Instagram: https://www.instagram.com/yallternativeliving
- TikTok: https://www.tiktok.com/@yallternativeliving
- Voice: warm, funny, a little irreverent, proudly Southern and
  proudly queer. Not corporate. Think "goth meets Southern meets your
  favorite cousin who makes soap." Never mock the customer; the edge is
  self-aware, not mean. Uses a 3-tier pronoun split: personal `I`/`me`/`my`
  for maker, brand, and community touchpoints; clean neutral copy for navigation
  (`About`, `Get in Touch`) and automated/system UI; and business-entity `we`
  strictly in legal/regulatory pages (`safety.html`, `privacy.html`, `terms.html`).

The canonical catalog sources live in `assets/data/products/*.json` (one file
per product) and `assets/data/catalog-config.json` (product order, volume
pricing, sales, bundles, FAQ, concerns, categories, and shop settings) — edit
those files directly or through the no-code product editor at `/admin` (see
section 20), matching `AGENTS.md`. `loadCatalog()` in
`scripts/build-site-data.js` compiles those canonical sources into
`assets/data/products.json` (the compiled catalog artifact read by the checkout
Worker and `llms.txt`) and `assets/js/products-data.js` (wrapped in a
`window.YL_PRODUCTS = ...` assignment so the site loads it with zero network
request and zero `fetch()`/CORS complications, even off `file://`). **Never
hand-edit `assets/data/products.json` or `assets/js/products-data.js`
directly** — your changes will be overwritten the next time `npm run build-data`
runs.

## 2. File structure

```
./ (repository root — top-level pages in scripts/lib/site-metadata.js, plus generated products/*.html; optional journal/*.html when Journal is enabled)
  index.html            Home
  shop.html             Full catalog (products & bundles from assets/data/products.json) with category filters + sort
  events.html           Markets, fairs & Pride pop-ups (upcoming + past)
  about.html            Brand story / founder note
  contact.html          Contact, socials, where to find me in person
  orders.html           Passwordless Your Orders history + receipt-code lookup (section 22)
  faq.html              Frequently Asked Questions (generated from assets/data/products.json)
  reviews.html          Customer reviews
  journal.html          Optional Journal index (currently disabled — withheld from dist/ so /journal.html returns HTTP 404; no journal/ folder is generated while disabled)
  policies.html         Shipping, returns & shop policies
  privacy.html          Plain-language privacy policy (see section 14)
  terms.html            Terms & conditions
  safety.html           Cosmetic safety / adverse-event reporting (/safety)
  wholesale.html        Wholesale inquiries & stockist details (/wholesale)
  ingredients.html      Static A-Z Ingredient Glossary directory (/ingredients)
  welcome.html          Newsletter confirmation welcome page
  offline.html          Service-worker offline fallback
  404.html              Custom not-found page
  thank-you.html        Order confirmation page -- Stripe Checkout's
                         success_url target (section 8) & Birthday Club signup (section 21)
  products/*.html       Auto-generated product detail pages (one per product in assets/data/products.json)
  journal/*.html        Optional auto-generated journal post pages (currently disabled — no journal/ folder is generated and /journal/* returns HTTP 404; when enabled, one per published post in assets/data/journal/)
  sw.js                 Service worker: offline caching, precache list
  site.webmanifest
  robots.txt            Explicitly allows major AI crawlers too (section 10)
  sitemap.xml           Auto-generated -- see scripts/build-site-data.js
  llms.txt              AI-agent-facing summary -- auto-generated (section 10)
  wrangler.toml         Cloudflare Workers Static Assets config (`yallternative-site`, directory = "./dist")
  site-worker/index.js  Companion Worker for /porch-light/* proxy, /404 enforcement, and missing /products/* 302
  _headers              Generated Cloudflare response headers, CSP, and cache rules
  _redirects            Generated Cloudflare static internal 200/301 redirect rules
  .gitignore
  .github/workflows/    CI, CMS auto-publish, claims review, search enrichment, build-hook,
                         and uptime workflows (canonical index in AGENTS.md)
  admin/index.html      Sveltia CMS loader (section 20) — the no-code
                         editor Savanna uses instead of a text editor
  admin/config.yml      Sveltia CMS field schema, mapped to the canonical
                         JSON sources in assets/data/ (section 20)
  scripts/build-site-data.js   Regenerates every derived JS/HTML/SEO file from
                                assets/data/*.json (section 10)
  scripts/build-security-headers.js  Regenerates Cloudflare _headers and _redirects
                                       (CSP, redirects, cache rules, and security headers; section 14)
  scripts/optimize-images.js   Generates responsive AVIF/WebP variants +
                                assets/js/image-manifest.js (section 15)
  scripts/generate-maskable-icons.js  Generates maskable PWA icons from the logo
  scripts/generate-og-cards.js        Generates Open Graph social preview cards
  scripts/prepare-publish.js          Copies the allow-listed site files into dist/
  scripts/minify-assets.js            Minifies CSS/JS inside dist/ (--root dist) after prepare-publish.js
  scripts/deploy-site.js              Local-first build, minify, verify, and wrangler deploy CLI
  package.json          Dev-time tooling & npm scripts (canonical script table in AGENTS.md) --
                         never ships to the live site, see sections 12 and 15
  workers/checkout.js   Unified Cloudflare Worker router for all /api/* routes
                         (canonical route table in workers/README.md; see section 8a)
  workers/routes/       Modular Worker route handlers (checkout, Stripe/Square webhooks,
                         orders, inventory, loyalty, retention, contact/review forms, etc.)
  workers/state/        Cloudflare D1 and Durable Object state layer (see docs/STATE-LAYER.md)
  cms-auth/             Standalone Cloudflare Worker for Sveltia CMS GitHub OAuth (section 20)
  assets/
    css/styles.css      Shared base stylesheet (design tokens + shared components,
                         self-hosted @font-face rules); page/print styles live in
                         dedicated sheets (print.css, longform.css, home.css,
                         restock-modal.css, orders-panels.css, orders-print.css, etc.)
    css/cart.css        On-site cart drawer styling (section 8)
    fonts/*.woff2       Self-hosted Gloock + DM Sans (gloock-400, dm-sans-400/500/600/700; section 15)
    js/main.js          Shared behavior: theme toggle, scroll reveal, product
                         card + <picture> rendering, wishlist, Add to Cart
                         button builder; lazy-loads js/mobile-nav.js and
                         js/newsletter-signup.js on demand
    js/shop-filters.js  Shop-page catalog filters, sorting, buildFilters(),
                         and query-time search synonyms (shop.html)
    js/cart.js          Core on-site cart state, pricing & checkout (section 8) --
                         talks to workers/checkout.js, hands off to Stripe,
                         and lazy-loads js/cart-drawer.js, js/cart-ops.js, and
                         js/promo-banner.js (promo copy & apply flow)
    js/cart-drawer.js   Lazy-loaded cart drawer DOM renderer, line-item controls,
                         and seasonalNotice rendering (loaded on demand by
                         js/cart.js alongside js/cart-ops.js)
    js/telemetry.js     Core Web Vitals (reported to Umami), PII-scrubbed JS error
                         reporting (/api/client-report), and lazy Turnstile loader
    js/thank-you.js     Order-confirmation page logic (thank-you.html only)
    js/products-data.js AUTO-GENERATED from compiled assets/data/products.json -- product
                         catalog as a JS global (window.YL_PRODUCTS), paired with
                         js/products-details-data.js (pairsWith) and js/search-data.js
                         (product keywords). Don't hand-edit (section 20).
    js/events-data.js   AUTO-GENERATED from assets/data/events.json -- upcoming
                         markets & workshops as a JS global (window.YL_EVENTS),
                         paired with js/events-past-data.js (past non-workshop
                         markets). Don't hand-edit (section 9).
    js/site-reviews-data.js  AUTO-GENERATED from assets/data/site-reviews.json --
                              hand-curated, site-submitted reviews (section 16). Don't hand-edit.
    js/image-manifest.js  Auto-generated -- maps each photo to its AVIF/WebP
                           variants (section 15). Don't hand-edit.
    data/products/*.json     Canonical per-product files -- edit directly or via /admin (section 20)
    data/catalog-config.json Canonical catalog order, volume pricing, sales, bundles, FAQ,
                              concerns, categories & shop settings -- edit directly or via /admin
    data/products.json  AUTO-GENERATED compiled catalog artifact overwritten by loadCatalog()
                         in scripts/build-site-data.js from data/products/*.json and
                         data/catalog-config.json -- do not hand-edit
    data/events.json    Canonical markets, workshops & pop-ups -- edit directly or via /admin
    data/site-reviews.json  Canonical on-site customer reviews -- edit directly or via /admin
    data/content.json   Canonical site copy, feature toggles & settings -- edit directly or via /admin
    img/*.jpg           Real product photos + logo
    img-optimized/      Auto-generated responsive AVIF/WebP variants (section 15)
```

The storefront itself is 100% static HTML/CSS/JS with zero runtime framework
dependencies, built into `dist/` by `scripts/deploy-site.js` for Cloudflare
Workers with Static Assets (see section 12). Run `npm run build-data` from the repository root
whenever you hand-edit canonical JSON files in `assets/data/`. For the complete
list of npm scripts, verification gates, and `.github/workflows/` jobs, see
[`AGENTS.md`](../AGENTS.md).

**Code style (dev-time only, also optional):** `npm install` also pulls
in ESLint and Prettier for all hand-authored JS/MJS across `scripts/`,
`assets/js/`, `admin/`, `site-worker/`, `workers/`, `cms-auth/`, `sw.js`, and
`eslint.config.mjs`. Neither is required to edit or deploy the site, but
both run in CI (`.github/workflows/test.yml`) alongside `npm test`, so a
PR that introduces a real lint error or an unformatted file will show a
failing check. To run the headless browser suites locally after
`npm install`, install Playwright's Chromium once with
`npx playwright install chromium` (and `firefox webkit` for
`npm run test:cross-browser`).

```
npm run lint             # ESLint (--max-warnings 0): scripts/, assets/js/, admin/, site-worker/, workers/, cms-auth/, sw.js, eslint.config.mjs
npm run format           # Prettier, writes fixes in place (all hand-authored JS/MJS)
npm run format:check     # Prettier, fails without writing (what CI runs)
```

`format` covers all hand-authored JS/MJS paths (`scripts/**/*.js`,
`assets/js/**/*.js`, `admin/**/*.js`, `site-worker/**/*.js`, `workers/**/*.js`,
`cms-auth/**/*.js`, `sw.js`, `eslint.config.mjs`, skipping generated data files
listed in `.prettierignore`) -- HTML, CSS, JSON, and markdown in this project are
intentionally left to hand-formatting, not Prettier's opinions.

## 3. Design system (do not hand-roll new colors/fonts, use these)

Everything routes through CSS custom properties in `assets/css/styles.css`,
themed for **dark (default) and light mode** via `[data-theme]` + a
`prefers-color-scheme` fallback, toggled with zero flash by `main.js`.

- `--ink / --ink-2 / --ink-3`, background layers (elevated dark grey in
  dark mode, warm paper in light mode, never pure `#000`/`#fff`)
- `--paper / --paper-dim`, text (primary / muted; `--paper-dim` lifted to
  `#dfd4c2` in dark mode and `#4a3e31` in light mode for crisp readability
  alongside bright display headings)
- `--hide`, hairline borders (leather brown)
- `--whiskey` / `--whiskey-dim`, amber accent
- `--rose` / `--rose-dim`, wine/rose accent (primary CTA color)
- `--pride`, 6-stop rainbow gradient, used **sparingly** as a small
  accent (underline on the active nav link, a rule under the hero) , 
  never as a full background wash
- `--font-display` (**Gloock**, a high-contrast display serif) for all headings;
  `--font-body` (**DM Sans**, a clean geometric sans-serif) for everything else.
  Both font families are self-hosted as `.woff2` files in `assets/fonts/`
  (`gloock-400.woff2`, `dm-sans-400.woff2`, `dm-sans-500.woff2`, `dm-sans-600.woff2`, `dm-sans-700.woff2`)
  and declared via `@font-face` rules with metric-matched system fallbacks in
  `assets/css/styles.css` (see section 15 and `docs/SELF-HOSTING-FONTS.md`).
- Layout: `.container` (max 1320px), `section` (88px vertical rhythm),
  `.grid.grid-3` / `.grid-4` for card grids
- Components already built: `.btn` (`.btn-primary` / `.btn-outline` /
  `.btn-ghost`, `.btn-sm`), `.card` (product card), `.quote-card`
  (testimonial), `.tag`, `.value-item`, `.filter-pill`, `.field` (forms)
- `.reveal` class + `main.js`'s IntersectionObserver = fade/slide-in on
  scroll. Add `.reveal` to any section child you want animated in.
- Page-specific one-off styling belongs in a `<style>` block at the
  bottom of that page's `<head>`, scoped with a page-prefixed class
  (e.g. `.about-*`, `.contact-*`), never edit shared tokens per-page.

## 4. Required `<head>` boilerplate (every page)

```html
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="view-transition" content="same-origin" />
    <title>PAGE TITLE — Y'allternative Living</title>
    <meta name="description" content="PAGE-SPECIFIC 150-160 CHAR DESCRIPTION" />
    <link rel="canonical" href="https://yallternativeliving.com/PAGE.html" />

    <meta property="og:type" content="website" />
    <meta property="og:title" content="PAGE TITLE — Y'allternative Living" />
    <meta property="og:description" content="PAGE-SPECIFIC DESCRIPTION" />
    <meta property="og:image" content="https://yallternativeliving.com/assets/img/og-image.jpg" />
    <meta property="og:url" content="https://yallternativeliving.com/PAGE.html" />
    <meta name="twitter:card" content="summary_large_image" />

    <link rel="icon" href="assets/img/favicon-32.png" sizes="32x32" type="image/png" />
    <link rel="icon" href="assets/img/favicon-192.png" sizes="192x192" type="image/png" />
    <link rel="apple-touch-icon" href="assets/img/apple-touch-icon.png" />
    <link rel="manifest" href="site.webmanifest" />
    <meta name="theme-color" content="#c65a6d" />

    <!-- Gloock + DM Sans are self-hosted from assets/fonts/ (gloock-400.woff2,
         dm-sans-400/500/600/700.woff2). Their @font-face rules and metric-matched
         fallbacks live in assets/css/styles.css (see docs/SELF-HOSTING-FONTS.md).
         No third-party font links or preconnects are used at runtime. -->
    <link rel="stylesheet" href="assets/css/styles.css" />

    <script>
      // No-flash theme init: runs before paint, before main.js.
      (function () {
        var t = localStorage.getItem("yl-theme");
        if (!t) {
          t = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
        }
        document.documentElement.setAttribute("data-theme", t);
      })();
    </script>
    <!-- + a page-specific LocalBusiness / BreadcrumbList JSON-LD <script type="application/ld+json"> block -- see any existing page's <head> for the pattern. -->
  </head>
</html>
```

## 5. Required scripts + header (right after `<body>`, on every page)

No inline cart script needed anymore, the on-site cart (`cart.js`) is a
regular `defer`red script tag alongside the others near the end of the page
(see section 8), not something that has to load first. `<body>` just opens
straight into the skip link and header. Swap the `class="active"` onto
whichever nav link matches the current page; the others should have no
`active` class.

```html
<body>
  <a class="skip-link" href="#main-content">Skip to content</a>
  <header class="site-header">
    <nav class="nav" aria-label="Main Navigation">
      <a class="brand" href="/" aria-label="Y'allternative Living home">
        <picture>
          <source type="image/avif" srcset="/assets/img-optimized/logo-48.avif 48w, /assets/img-optimized/logo-96.avif 96w, /assets/img-optimized/logo-144.avif 144w, /assets/img-optimized/logo-192.avif 192w" sizes="48px" />
          <source type="image/webp" srcset="/assets/img-optimized/logo-48.webp 48w, /assets/img-optimized/logo-96.webp 96w, /assets/img-optimized/logo-144.webp 144w, /assets/img-optimized/logo-192.webp 192w" sizes="48px" />
          <img src="/assets/img/logo.png" alt="Y'allternative Living icon" width="48" height="48" decoding="async" class="logo-desktop" />
        </picture>
        <picture>
          <source type="image/avif" srcset="/assets/img-optimized/logo-48.avif 48w, /assets/img-optimized/logo-96.avif 96w, /assets/img-optimized/logo-144.avif 144w, /assets/img-optimized/logo-192.avif 192w" sizes="48px" />
          <source type="image/webp" srcset="/assets/img-optimized/logo-48.webp 48w, /assets/img-optimized/logo-96.webp 96w, /assets/img-optimized/logo-144.webp 144w, /assets/img-optimized/logo-192.webp 192w" sizes="48px" />
          <img src="/assets/img/logo.png" alt="Y'allternative Living logo" width="48" height="48" decoding="async" class="logo-mobile" />
        </picture>
        <span class="brand-word">Y'allternative <small>Living</small></span>
      </a>
      <ul class="nav-links" id="navLinks">
        <li><a href="/">Home</a></li>
        <li><a href="shop.html">Shop</a></li>
        <li><a href="events.html">Events</a></li>
        <li><a href="about.html">About</a></li>
        <li><a href="contact.html">Contact</a></li>
        <!--YL:nav.journal--><!--/YL:nav.journal-->
      </ul>
      <div class="nav-cta">
        <button class="nav-search-btn" id="globalSearchTrigger" type="button" aria-label="Search catalog, articles &amp; FAQ" title="Search (Cmd+K)" aria-haspopup="dialog" aria-expanded="false" aria-controls="global-search-modal">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-search" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
        </button>
        <button class="cart-toggle" type="button" aria-label="View your cart">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <circle cx="9" cy="21" r="1" />
            <circle cx="19" cy="21" r="1" />
            <path d="M2.5 3h2l2.6 12.6a2 2 0 0 0 2 1.6h8.4a2 2 0 0 0 2-1.6L21 8H6" />
          </svg>
          <span class="badge cart-count" aria-live="polite"></span>
        </button>
        <button
          type="button"
          class="theme-toggle"
          id="themeToggle"
          role="switch"
          aria-checked="false"
          aria-label="Toggle dark and light mode"
        >
          <span class="knob" aria-hidden="true"><!-- moon/sun SVGs --></span>
        </button>
        <button type="button" class="nav-toggle" aria-label="Open menu" aria-expanded="false" aria-controls="navLinks">
          <!-- menu SVG -->
        </button>
      </div>
    </nav>
  </header>
  <main id="main-content"></main>
</body>
```

Note the wishlist heart icon isn't in this markup, it's injected at
runtime by `main.js` (`initWishNavButton`) as the very first child of
`.nav-cta`, so on a live page the final left-to-right order is: heart
(wishlist) → search (`#globalSearchTrigger`) → cart (opens the on-site cart
drawer) → theme toggle → hamburger. There is no "Shop Etsy" button in the
header. You never need to hand-add the heart button.

## 6. Required footer + closing scripts (every page, before `</body>`)

**The footer is single-source now, don't hand-edit it on individual
pages.** The shared `<footer class="site-footer">...</footer>` block is
injected across all `TOP_PAGES` defined in `scripts/lib/site-metadata.js` (as
well as every generated product page in `products/*.html` and journal post page
in `journal/*.html`) from one source file, `assets/data/footer.html` (everything
_inside_ the `<footer>` tag, the outer tag itself is added by the build). To
change anything in the footer (a new social link, copy, or a policy link), edit
`assets/data/footer.html` once, then run:

```
npm run build-data
```

That regenerates every page in `TOP_PAGES` (`scripts/lib/site-metadata.js`) plus
all generated `products/*.html` and `journal/*.html` pages by replacing each
page's existing `<footer class="site-footer">...</footer>` block wholesale with
the current contents of `assets/data/footer.html` (`welcome.html` omits the
redundant `#footerSignup` newsletter card). No per-page marker comments are
needed, the replacement regex anchors on the `site-footer` class, so the small
`<footer>` tags inside review quote-cards are never touched. The copyright year
is still filled in live by `main.js` (`getFullYear()`), so it stays correct
without a yearly rebuild.

If you're adding a brand-new top-level page that doesn't exist yet, add its
filename to `TOP_PAGES` in `scripts/lib/site-metadata.js` so
`scripts/build-site-data.js` injects the shared footer (and header/chrome) onto
it, and make sure the page has a `<footer class="site-footer">` placeholder
(even an empty one) for the build to find and replace.

The closing `<script>` tags stay hand-written on each page, right
after the footer, before `</body>`:

```html
<script src="assets/js/content-data.js?v=2.0" defer></script>
<script src="assets/js/products-data.js?v=2.0" defer></script>
<script src="assets/js/events-data.js?v=2.0" defer></script>
<script src="assets/js/social-feed-data.js?v=2.0" defer></script>
<script src="assets/js/image-manifest.js?v=2.0" defer></script>
<script src="assets/js/storefront-utils.js?v=2.0" defer></script>
<script src="assets/js/event-time-utils.js?v=2.0" defer></script>
<script src="assets/js/product-card-utils.js?v=2.0" defer></script>
<script src="assets/js/product-card-helpers.js?v=2.0" defer></script>
<script src="assets/js/workshop-utils.js?v=2.0" defer></script>
<script src="assets/js/modules/a11y-focus-live.js?v=2.0" defer></script>
<script src="assets/js/dispatch.js?v=2.0" defer></script>
<script src="assets/js/product-compare.js?v=2.0" defer></script>
<script src="assets/js/countdown-ticker.js?v=2.0" defer></script>
<script src="assets/js/ugc-feed.js?v=2.0" defer></script>
<script src="assets/js/product-card-grid.js?v=2.0" defer></script>
<script src="assets/js/main.js?v=2.0" defer></script>
<script src="assets/js/cart.js" defer></script>
<script src="assets/js/telemetry.js?v=2.0" defer></script>
</body>
</html>
```

Notes:

- `<main id="main-content">` opens in the header block above and is closed
  right before the footer, everything page-specific goes between them.
- Every internal link inside `assets/data/footer.html` uses a root-absolute
  path (`/`, `/shop.html`, `/faq.html`, etc.) so the same injected
  footer resolves cleanly from top-level pages, nested `products/*.html` and
  `journal/*.html` pages, and `404.html` served at arbitrary paths (and matches
  the 301 redirect from `/index.html` to canonical `/` in `_redirects`).
- The deferred script list above matches `index.html`; other pages load the
  shared core (`content-data.js`, `products-data.js`, `storefront-utils.js`,
  `modules/a11y-focus-live.js`, `dispatch.js`, `main.js`, `cart.js`,
  `telemetry.js`) plus only the page-specific modules they need (for example
  `welcome.js` on `welcome.html`, `reviews-engine.js` and `review-form.js` on
  `reviews.html`, `shared-cart.js` and `shop-tools.js` on `shop.html`, `orders.js` on `orders.html`,
  and `thank-you.js` on `thank-you.html`). Leaving `cart.js` off a new page
  means clicking Add to Cart there does nothing. Do **not** add an eager
  stylesheet `<link>` for `cart.css` in `<head>`: `assets/js/cart.js`
  lazy-loads `/assets/css/cart.css` on demand via `ensureCartCss()` when cart
  UI opens or loads (and `scripts/cart.test.js` fails if any storefront HTML
  page links `cart.css` eagerly).

## 7. Content already researched (use real facts, never placeholders)

The live product catalog, bundles, categories (apparel, salves & balms, body &
skin, soaks, potions & spellwork, ritual & home), prices, blurbs, and Etsy
links live in the canonical sources `assets/data/products/*.json` and
`assets/data/catalog-config.json` (editable by hand or via `/admin`, see
section 20, and compiled into `assets/data/products.json` by `loadCatalog()` in
`scripts/build-site-data.js`). Two real Etsy review snippets worth
quoting on the homepage:

> "second purchase, works well. good scent.", Eric, Etsy review
> "Smells GREAT! Haven't tried it yet, but look forward to using it :)", Leese, Etsy review

Shop stats: **4.9★ average, 35 ratings (25 of them with written text, republished on /reviews.html), 1 year on Etsy.**

## 8. The shopping system, explained

The site sells directly, a real "Add to Cart" button, a real on-site cart,
and a real checkout, using an **on-site cart the site owns**
(`assets/js/cart.js`) that hands off to **[Stripe Checkout](https://stripe.com/payments/checkout)**
(Stripe's own hosted payment page) for the actual card entry. This replaced
Snipcart (see `docs/STRIPE-MIGRATION.md` for the full history of that switch)
specifically to drop Snipcart's $20/month minimum, Stripe only charges a
per-transaction fee (2.9% + 30¢), nothing monthly. Etsy stays visible
as a trust signal (reviews and sale count) but is no longer the only way to buy.

**What's already wired in:**

- Every product card (`cardHTML()` in `assets/js/product-card-grid.js`) renders a primary
  **"Add to Cart"** button (class `yl-add-item`, built by the
  `addToCartHTML()` helper) and does not render a secondary Etsy listing link
  underneath, keeping storefront browsing focused on the on-site cart.
- A cart icon next to the wishlist heart in the nav (`.cart-toggle`) opens
  the cart drawer; it shows a live item count via the `.cart-count` badge.
- Clicking Add to Cart opens a slide-out drawer (`cart.js`, styled by
  `assets/css/cart.css`) showing every line item, a free-shipping progress
  meter, one-click upsells, and a Checkout button. Everything is stored in
  the visitor's own browser (`localStorage`) until they check out, no
  account, no backend, syncs across open tabs.
- The **"Saved For Later"** wishlist drawer (heart icon on every
  product card; saves to the visitor's own browser via `localStorage`,
  key `yl-wishlist`, separate from the cart) has its own "Add to
  Cart" button per saved item, plus a "View Cart & Checkout" button at
  the bottom, so saving something and buying it later both happen
  without leaving the site.
- Clicking Checkout POSTs the cart to a small backend piece (a Cloudflare
  Worker, `workers/checkout.js`) that re-derives every price from
  `assets/data/products.json` itself, it never trusts whatever price the
  browser sent, then redirects to a real Stripe-hosted payment page. Order
  confirmation happens on `thank-you.html`.
- Order-integrity note: since prices are re-derived server-side from
  `assets/data/products.json` on every checkout attempt, there's no
  separate manifest file to keep in sync (unlike Snipcart's old
  `snipcart-products.json`), **any time you change a price** in the
  Website Dashboard (`/admin`) or by hand-editing `assets/data/products/*.json`
  / `assets/data/catalog-config.json`, the next build (`npm run build-data`)
  compiles `assets/data/products.json` automatically and the very next checkout
  charges the new price. Nothing extra to remember.
- Gift cards are a special case: buying one triggers the Stripe webhook handler in the Cloudflare Worker
  (`/api/stripe-webhook`, implemented in `workers/routes/stripe-webhook.js`) that emails the recipient a
  redeemable code once payment actually completes, using
  **[Resend](https://resend.com)** to actually send that email (a separate
  free account/API key from Stripe, see Part B below). See section 18.
- Shipping: a flat $10 charge (`FLAT_SHIPPING_CENTS = 1000` assigned to `shippingCents`
  in `workers/checkout.js`, exported from `workers/checkout-internals.js`) applies below the free-shipping threshold, and shipping
  is free at or above it. The threshold is **not** hardcoded in the Worker:
  `resolveFreeShippingThresholdCents(catalog)` in `workers/checkout-internals.js` reads
  `shop.freeShippingThreshold` dynamically from `assets/data/products.json`
  (editable via `/admin` so the announcement bar, cart drawer, and Stripe
  Checkout stay in sync), falling back to `DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS`
  (`4000` cents / $40.00) if missing or non-numeric, or `0` to disable free
  shipping entirely.
- Taxes: **built, and switches itself on.** There's nothing to deploy and
  nobody to notify. `workers/checkout.js` asks Stripe once an hour whether
  Tax is ready on the account (`GET /v1/tax/settings` → `status: "active"`,
  cached per site+mode) and starts sending `automatic_tax` the moment it is.
  So the only step is the paperwork:

  **In the Stripe Dashboard** (Savanna, or whoever handles the business's
  taxes): set a head-office address under Tax → Settings, then add a
  registration under Tax → Registrations for South Carolina, and any other
  state where enough sales accumulate to create an obligation. Stripe's
  Tax → Monitoring page watches those thresholds for you. Whether a
  registration is required at all is a tax question, not a technical one;
  for an in-state SC business the answer is almost certainly yes (see
  `docs/SETUP-GUIDE.md` Step 3D), but confirm rather than assume.

  Why the probe exists instead of just always sending `automatic_tax`:
  calling it while Tax is still `pending` makes Stripe **reject the entire
  Checkout Session**. A premature "on" doesn't quietly skip the tax line, it
  breaks every purchase. Everything uncertain therefore resolves to _off_ , 
  probe unreachable, key lacking Tax read scope, unexpected response. An
  order that should have charged tax is a bookkeeping problem; an order
  Stripe refuses to create is a lost sale.

  The `STRIPE_TAX_ENABLED` Worker variable overrides the probe if needed:
  `"true"` forces tax on (skips the probe), `"false"` or `"off"` is a kill
  switch for stopping collection faster than a Dashboard change allows.
  Omit it for the automatic behaviour. Note the probe needs the Stripe key
  to carry **Tax Settings read** access, a restricted key without it fails
  closed, which looks like "tax never turns on."

  Once on, the Worker sends `automatic_tax[enabled]=true`, creates a Customer
  so Stripe has an address to rate against, marks every price
  tax-exclusive (site prices are pre-tax), and tags each line with a real
  product tax code instead of leaning on the account default: gift cards
  `txcd_10502000`, apparel `txcd_30011000`, everything else
  `txcd_99999999`, with shipping tagged `txcd_92010001` so states that tax
  delivery charges get it right. Stripe Tax is a paid add-on, check
  [current pricing](https://stripe.com/tax/pricing) before flipping it on.

  **Which address the rate comes from:** South Carolina uses
  destination-based sourcing, the rate follows the point of delivery, not
  the seller's location, and that includes local county add-ons of 1–3% on
  top of the 6% state rate. So an order shipped to Charleston is rated at
  Charleston's combined rate, not Landrum's. This works correctly already:
  the Worker collects a shipping address whenever the order contains
  physical goods, and Stripe rates against it. Orders shipped outside SC are
  rated at 0% unless a registration exists for that state, which is the
  correct outcome for a business with nexus only in SC.

  _Market pickup is handled too._ A pickup order is delivered at the market,
  so that county's rate applies, not the buyer's home county. Stripe's
  purpose-built feature for this (performance locations) isn't supported by
  Checkout Sessions, so the Worker takes the route that is: it creates a
  Stripe Customer already carrying the market's address, passes that
  `customer` to the session, and skips collecting a shipping address
  (a collected one always wins over the Customer's). `customer_update
[address]=never` stops the billing address from displacing it afterward.

  For this to work, the market needs a **ZIP code** filled in under
  _Markets & Pop-Ups_ in the CMS, Stripe needs country, state,
  and a 5-digit ZIP to resolve a US jurisdiction. The state is read off the
  end of the `location` string (`"Flat Rock, NC"` → `NC`), so out-of-state
  markets work without a separate field.

  Every failure here degrades to the ordinary buyer-address flow rather than
  blocking a sale: no ZIP recorded, a `pickupMarket` label that doesn't match
  the calendar, `events.json` unreachable, or the Customer create failing.
  The label is re-derived server-side from `events.json` and compared, never
  trusted, the same rule prices follow, so a forged label can't pin an
  order to a cheaper jurisdiction. All of these paths are covered in
  `scripts/backend-functions.test.js`.

  One coupling to know about: `pickupLabelFor()` in `workers/routes/stripe-webhook.js`
  must stay byte-identical to `window.YLCart.pickupLabelFor()` in `assets/js/cart.js`,
  which all storefront pickup consumers (`assets/js/cart-pickup.js`,
  `assets/js/thank-you.js`, and `assets/js/orders-change-request.js`) delegate to.
  Change one and change the other; the test suite pins both.

  **Discounts and tax together:** Stripe rates the subtotal _after_
  discounts, which is the right answer for this site's own markdowns, a
  bundle's `discountPercent` and the custom box's 10% are already baked into
  the price sent to Stripe, and a sale price is a genuinely lower price, so
  tax should follow it down. The imperfect case is gift cards: see
  [Section 18](#18-digital-gift-cards-explained).

**What you (Savanna) still need to do, I can't do this part for you,
since it requires creating an account and entering real payment details,
and none of it could be tested against a real Stripe account in the
environment this was built in.**

**A. Stripe account**

1. [Sign up for a Stripe account](https://dashboard.stripe.com/register)
   (no fee to sign up; you only pay the per-transaction rate once you're
   live). Stripe starts you in **Test mode**, a toggle in the dashboard , 
   where nothing touches a real card until you flip it.
2. Under **Developers → API keys**, grab a **secret key**. A _restricted_
   key limited to Checkout Sessions + Coupons + Promotion Codes write
   access is safer than the default full-access secret key, if you want to
   set that up.

**B. Deploy the two backend pieces**

This is the part that's more setup than Snipcart used to be (Snipcart
needed zero servers; Stripe Checkout needs these two small pieces to create
sessions and handle gift cards), but full step-by-step instructions are in
`workers/README.md`, written for exactly this handoff:

3. Deploy `workers/checkout.js` to Cloudflare Workers (free tier is plenty
   for a shop this size) with your Stripe secret key and site domain.
4. Sign up for a free **[Resend](https://resend.com)** account and grab an
   API key, this is what actually sends the gift-card email, and it's
   easy to miss since it's not a Stripe or Cloudflare static-asset product. Set the three
   secrets the Worker needs in Cloudflare Workers settings (**Settings → Variables and Secrets**:
   `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and
   `RESEND_API_KEY`), then register the Worker endpoint (`https://yallternativeliving.com/api/stripe-webhook`)
   as a Stripe webhook endpoint (Developers → Webhooks in the Stripe Dashboard) so gift cards
   actually get emailed.

**C. Store details**

5. **Currency**, every price on the site (and the `priceCurrency: "USD"`
   already in the JSON-LD) assumes USD; nothing to configure on Stripe's
   side for a US-only shop.
6. **Notification email**, Stripe's dashboard sends its own payment
   receipts/notifications automatically once live; check
   **Settings → Business settings → Public details** for the name/email
   customers see.

**D. Growth features (optional, but worth doing)**

7. **First-order discount code**, Stripe supports Coupons + Promotion
   Codes directly (the same mechanism the gift-card system uses
   for gift-card redemption codes). Create one in
   **Product catalog → Coupons**: `workers/checkout.js` never enables Stripe's
   hosted promo field, and instead validates promo codes through the on-site
   cart and `workers/routes/checkout-discounts.js` (so disabling the cart promo
   switch rejects promo codes at checkout). Any active code you create in Stripe
   is immediately usable in the cart with no code changes.
8. **Abandoned-checkout recovery** — **built and active** in the Cloudflare
   Worker retention layer. When a Stripe Checkout session expires unpaid, the
   Worker records the recovery candidate in D1 and the hourly cron dispatches a
   recovery email via Resend (honouring the suppression list and using the
   CMS-editable `site.automations.recoveryEmailIntro` copy). See
   [`docs/STATE-LAYER.md`](STATE-LAYER.md) §4.6 and
   [`workers/README.md`](../workers/README.md) for the schema and schedule.

**E. Before trusting this with real money**

9. Run a full test-mode purchase end to end, regular product, a product
   with variants, and a gift card, using
   [Stripe's test card numbers](https://docs.stripe.com/testing). Confirm
   the order redirects to `thank-you.html` correctly, and confirm the
   gift-card webhook actually fires and the email arrives with a working
   code (this specifically could not be verified in the sandbox this was
   built in, it's the one piece that genuinely needs a live test).
10. Only after that: swap in your **live** Stripe secret key on the Worker
    and re-deploy.

Etsy still works as a second sales channel in parallel alongside the direct
storefront, while product cards route shoppers straight to the on-site cart
rather than rendering secondary Etsy listing links.

## 8a. Backend surface: architecture overview and canonical references

The entire backend runs on Cloudflare Workers — `yallternative-site` (root
`wrangler.toml` + `site-worker/index.js`) serves static assets from `dist/`,
and `yallternative-checkout` (`workers/wrangler.toml`) attaches directly via
the Cloudflare Worker Route `yallternativeliving.com/api/*` (with
`compatibility_flags = ["global_fetch_strictly_public"]` and `workers_dev = false`).
Legacy `/.netlify/functions/` routes are retired and deleted (answering HTTP 404).

- **Unified Storefront Worker (`workers/checkout.js`):**
  Handles all `/api/*` backend routes — including checkout (`POST /api/checkout`),
  express checkout (`POST /api/express-checkout`), Stripe webhooks
  (`POST /api/stripe-webhook`), gift-card balances (`POST /api/gift-card-balance`),
  promo previews (`POST /api/promo-preview`), live inventory (`GET /api/inventory`)
  and Square POS sync (`POST /api/square-webhook`), passwordless order history
  (`POST /api/orders/request-link`, `GET /api/orders`) and receipt-code lookup
  (`POST /api/order-status`, consolidated into `orders.html` —
  `/order-status.html` and `/order-status` permanently 301-redirect to
  `/orders.html` in `_redirects`), first-party contact/review/restock forms
  (`POST /api/contact`, `POST /api/review`, `POST /api/restock` via Resend),
  newsletter signup (`POST /api/newsletter-signup`), Birthday Club
  (`POST /api/birthday-club`), safety reporting, loyalty balance
  (`POST /api/loyalty-balance`), browser telemetry (`POST /api/client-report`),
  and owner fulfillment routes.
- **State Layer (`workers/state/`):** Strongly consistent gift-card balances and
  rate-limit counters live in Cloudflare Durable Objects; webhook claims, D1
  inventory, order history, Alt-Points loyalty, and retention schedules live in
  Cloudflare D1.
- **CMS Auth Worker (`cms-auth/sveltia-auth.js`):** Standalone Cloudflare Worker
  performing the GitHub OAuth handshake for `/admin` (always requesting `public_repo`
  scope; see section 20).

For the authoritative route tables, Stripe webhook subscription list, environment
variables, secrets, and deploy checklists, do not duplicate them here — use the
canonical subsystem guides:

- **Complete Worker HTTP route table, environment variables, secrets, webhooks, and deploy steps:**
  [`workers/README.md`](../workers/README.md)
- **D1 tables, Durable Object ledgers, retention cron, inventory, loyalty, and order history schemas:**
  [`docs/STATE-LAYER.md`](STATE-LAYER.md)
- **Umami analytics events, first-party proxy, and revenue booking:**
  [`docs/ANALYTICS.md`](ANALYTICS.md)

## 9. Events page, how to add a market or fair

The canonical event schedule lives in `assets/data/events.json` (editable via
`/admin` → Markets & Pop-Ups, or by hand). `assets/js/events-data.js` is
auto-generated — **never hand-edit `assets/js/events-data.js`**, because the
build overwrites it. To add a real, confirmed date by hand:

1. Open `assets/data/events.json`.
2. Add or copy an object inside `upcoming: [ ... ]`.
3. Fill in `date` (`YYYY-MM-DD`, used for sorting and automatic rollover),
   `dateLabel` (however you want it displayed), `name`, `type`, `location`
   (plus `zip` for market-pickup tax rating), and optionally a `url`.
4. Save and run `npm run build-data` (`node scripts/build-site-data.js && prettier --write sw.js`) to
   regenerate `assets/js/events-data.js`, `assets/js/events-past-data.js`,
   `events.html`, and search data.

Only put confirmed dates in `upcoming`, real customers may plan to
show up in person. When a market or fair has passed, `main.js` automatically
rolls it into "Recent Appearances" on page load, and moving or archiving it in
`assets/data/events.json` (followed by `npm run build-data`) updates the
pre-rendered static HTML as well.

## 10. SEO + AI-agent optimization, already in place

**Traditional SEO:**

- Unique `<title>`, meta description, canonical URL, and Open Graph /
  Twitter card tags on every page.
- `LocalBusiness` structured data (JSON-LD) on every page, and
  `BreadcrumbList` structured data on every inner page.
- A full `Product`/`ItemList` JSON-LD block on `shop.html` covering every
  active listing in `assets/data/products.json` (name, image, price, category,
  and a direct link to buy), this is what lets Google show rich product
  results.
- `FAQPage` structured data and visible FAQ prose on `faq.html`, both generated
  from the `faq` array in `assets/data/catalog-config.json` (compiled into
  `assets/data/products.json` by `loadCatalog()`) by `scripts/build-site-data.js`
  so the structured data and visible Q&A never drift out of sync.
- `sitemap.xml` and `robots.txt` at the site root.
- Semantic heading hierarchy (one `<h1>` per page), descriptive `alt`
  text on every image, and `fetchpriority="high"` on each page's
  above-the-fold hero image for faster perceived load.

**AI-agent optimization (2026):** this is a small business that _wants_
visibility, so the approach here is "make it easy for AI to find and
describe accurately," not "block AI crawlers":

- `robots.txt` explicitly allows the major AI crawlers by name (OpenAI's
  GPTBot/OAI-SearchBot/ChatGPT-User, Anthropic's ClaudeBot/
  Claude-SearchBot/Claude-User, Perplexity's PerplexityBot/
  Perplexity-User, Google-Extended, CCBot, Bingbot) in addition to the
  wildcard `Allow: /` that already covered them, explicit rather than
  just implicit, so intent reads unambiguously to anyone auditing the
  file. If you ever want to block AI _training_ specifically while still
  allowing AI _search/citation_ crawlers, that's the distinction between
  e.g. `GPTBot`/`Google-Extended` (training) vs. `OAI-SearchBot`/
  `Claude-SearchBot`/`Perplexity-User` (live answer citations), for now
  all are allowed.
- **`llms.txt`** at the site root, a plain-Markdown summary of the
  business, its pages, and its full product catalog, following the
  community "llms.txt" convention for helping AI assistants/agents
  describe a site accurately instead of guessing (not an official
  W3C/IETF standard as of mid-2026, but real, growing adoption). It
  explicitly tells AI readers to treat `assets/data/products.json` as
  the live source of truth for pricing, and explicitly warns against
  reading product names like "Miracle" or "Heal" as medical claims.

**Auto-adapt pipeline, the important part:** almost everything above
that mentions specific products (the shop JSON-LD, `products-data.js`,
`llms.txt`'s product list) is **generated, not hand-written** by
`scripts/build-site-data.js`. Run this one command from the repository root
any time you add, edit, or remove a product (or add a new top-level page):

```
node scripts/build-site-data.js
```

It compiles `assets/data/products/*.json` and `assets/data/catalog-config.json`
via `loadCatalog()` into `assets/data/products.json` (and
`assets/data/product-draft-refs.json`), then regenerates everything derived from
the canonical sources in `assets/data/` (`products/*.json`,
`catalog-config.json`, `events.json`, `site-reviews.json`, `content.json`,
`quiz.json`, and `journal/<slug>.json` — see `AGENTS.md` and section 20):
`assets/js/products-data.js`, `events-data.js`, and `site-reviews-data.js`;
`shop.html`'s Product/ItemList JSON-LD block (and compact top-FAQ accordion);
`faq.html`'s FAQPage JSON-LD + visible FAQ prose; `products/*.html` and
`journal/*.html`; `index.html`/`about.html`'s page copy; every page's shared
`<footer>` (see section 6); `sitemap.xml`; `robots.txt`; and `llms.txt`. It's
safe to run as many times as you want — it only overwrites those compiled and
generated files, never your canonical source JSON files, copy, or photos. This
is the single-source-of-truth pattern: edit a canonical data file once (by hand
or via `/admin`), run `npm run build-data`, and everything downstream updates.

**Why the direction evolved:** earlier versions of this site had
`products-data.js` as canonical and `products.json` as generated, then moved to
a single `products.json` when Sveltia CMS (section 20) arrived. Today the
canonical catalog is split into per-product files
(`assets/data/products/*.json`) plus `assets/data/catalog-config.json`, which
`loadCatalog()` in `scripts/build-site-data.js` compiles into
`assets/data/products.json` and `assets/js/products-data.js` on every build. Do
not hand-edit `assets/data/products.json` or `assets/js/products-data.js`.

**Live domain and analytics:** the live domain is `https://yallternativeliving.com`,
configured in `scripts/build-site-data.js` so canonical URLs, Open Graph tags,
JSON-LD `@id`/`url`/`image`/breadcrumb fields, `sitemap.xml`, and `robots.txt`
all emit live URLs across all storefront HTML pages. Cookieless analytics run through
**Umami** (loaded via `assets/js/porch-light.js` with a first-party fallback
proxy at `/porch-light/` and server-side revenue booking in
`workers/routes/analytics.js`). See [`docs/ANALYTICS.md`](ANALYTICS.md) for the
full Umami setup, event catalog, and UTM rules.

## 11. Updating the site later

- Add/edit a product: either use the no-code product editor at
  `/admin` (section 20, the easiest path, no text editor needed and no
  build step to remember), or edit the canonical per-product file in
  `assets/data/products/<slug>.json` (and `assets/data/catalog-config.json`
  for product ordering, volume pricing, sales, bundles, FAQ, categories,
  concerns, or shop settings). Never hand-edit `assets/data/products.json` or
  `assets/js/products-data.js` — `loadCatalog()` in `scripts/build-site-data.js`
  overwrites both on every build. Drop a new photo in `assets/img/`. After
  editing canonical JSON files by hand, run `npm run build-data`
  (`node scripts/build-site-data.js && prettier --write sw.js`) from the repository
  root to compile `assets/data/products.json` and regenerate
  `products-data.js`, `products/*.html`, `shop.html`'s Product JSON-LD,
  `sitemap.xml`, and `llms.txt` all in one step (see section 10). (If you
  used `/admin` instead, the site's own deploy step does this for you
  automatically, see section 12 and section 20.) The checkout Worker
  (`workers/checkout.js`) re-derives every price straight from the live
  compiled `assets/data/products.json` on the deployed site at checkout time,
  so skipping the rebuild means both the shop page and checkout keep using the
  old compiled data until the next build. Treat `npm run build-data` as a
  required part of editing a product by hand.
- Add/edit an event: either use `/admin` (section 20) or hand-edit
  `assets/data/events.json` directly, then run
  `node scripts/build-site-data.js`, this regenerates
  `assets/js/events-data.js` from it (see section 9 for the event
  fields themselves).
- Change colors/fonts: edit the CSS custom properties at the top of
  `assets/css/styles.css`, every page updates automatically, in both
  dark and light mode, including the on-site cart drawer (`cart.css`
  reads the same custom properties).
- Deploy: see section 12 below.

## 12. Deployment

**A real build command is now required** (this changed once the Sveltia
CMS product editor at `/admin` entered the picture, see section 20): a
CMS commit updates the canonical source files (such as
`assets/data/products/*.json`, `assets/data/catalog-config.json`,
`assets/data/events.json`, or `assets/data/content.json`), and
`loadCatalog()` in `scripts/build-site-data.js` must compile
`assets/data/products.json` and regenerate everything derived from it
(`products-data.js`, `products/*.html`, `shop.html`/`faq.html`'s
JSON-LD, `sitemap.xml`, `llms.txt`) on every deploy,
not just when a human remembers to run
`npm run build-data` by hand.

**The build does need `npm install`.** `scripts/build-site-data.js` and
`scripts/build-security-headers.js` really do use only Node's built-in
`fs`/`path`/`crypto`, but the full deploy build pipeline in
`scripts/deploy-site.js` (`npm run build:dist` / `npm run deploy`) runs:

```
node scripts/optimize-images.js --require-sharp && node scripts/generate-maskable-icons.js && node scripts/generate-og-cards.js && node scripts/build-site-data.js && node scripts/build-security-headers.js && node scripts/prepare-publish.js && node scripts/minify-assets.js --root dist
```

followed by stamping ephemeral `dist/_version.txt` with the HEAD commit SHA and
re-verifying `dist/` via `verifyPublishDir()`. `optimize-images.js`,
`generate-maskable-icons.js`, and `generate-og-cards.js` require **sharp**,
while `minify-assets.js` requires **esbuild**. Both are declared in
`package.json`'s `dependencies` (deploy-time build tools only — `prepare-publish.js`
withholds `package.json`, `package-lock.json`, and `node_modules` so nothing
from npm ever ships in `dist/`). Crucially, `scripts/minify-assets.js` runs
**after** `scripts/prepare-publish.js` using `--root dist`: it shrinks
`assets/js/*.js`, `assets/js/modules/*.js`, `assets/js/locales/*.js`,
`admin/*.js`, `assets/css/*.css`, and `admin/*.css` inside `dist/` only and
never mutates the repository checkout. It never touches `sw.js` or any HTML,
and file names do not change. `scripts/minified-build.browser.test.js` proves
that a minified copy still runs the shop. All test/lint/CMS tooling (`eslint`,
`prettier`, `puppeteer-core`, `playwright`, `@sveltia/cms`, `happy-dom`, etc.)
lives in `devDependencies`.

Cloudflare Workers with Static Assets is the sole static hosting platform for
the site:

- **Cloudflare Workers Static Assets (`yallternative-site`)**, configured in
  root `wrangler.toml` (`directory = "./dist"`, `html_handling = "none"`,
  `not_found_handling = "none"`, `run_worker_first = ["/porch-light/*", "/404", "/404.html"]`)
  plus `site-worker/index.js`. Static asset requests are free and unlimited
  and never invoke the Worker script. Verified `main` commits auto-deploy via
  `.github/workflows/deploy.yml` after `QA checks` passes (deploying
  `yallternative-checkout` before `yallternative-site` when `workers/` changed
  since live `_version.txt`, plus `yallternative-cms-auth` when `cms-auth/`
  changed); Savanna's `/admin` saves auto-deploy via
  `.github/workflows/cms-publish.yml`, search enrichment commits auto-deploy
  via `.github/workflows/search-enrich.yml`, and event rollover rebuilds run via
  `.github/workflows/daily-build-hook.yml` — all three dispatch
  `.github/workflows/deploy.yml` with `storefront_only=true` (serialized under
  one `deploy-production` concurrency group, using `cloudflare/wrangler-action`,
  `wranglerVersion: "4.177.0"` when `CLOUDFLARE_API_TOKEN` and
  `CLOUDFLARE_ACCOUNT_ID` are configured). Deploy
  locally with `npm run deploy` (or `npm run deploy:dry-run` /
  `npm run preview:cf`).
- **Netlify**, Retired. `netlify.toml` has been removed from the repository
  after migrating static hosting to Cloudflare Workers with Static Assets.
- **Vercel**, Retired. `vercel.json` has been removed from the repository.
- **GitHub Pages**, no longer wired up (historical `.github/workflows/deploy-pages.yml`
  was removed because Pages was never enabled and cannot serve custom CSP headers).

**Deploying requires a real GitHub repo** now that `/admin`'s
Sveltia CMS backend is GitHub-based (section 20), if this project isn't
in a GitHub repo yet, that's the actual first step, before any of the
above.

**The backend is a separate deploy from the static site.** The entire backend
(checkout session creation, Stripe webhook processing, gift-card ledger, and
restock routing) runs as a decoupled Cloudflare Worker (`yallternative-checkout`
in `workers/wrangler.toml`), attached directly via the Cloudflare Worker Route
`yallternativeliving.com/api/*` with `compatibility_flags = ["global_fetch_strictly_public"]`
and `workers_dev = false` in production. Deploy both together with
`npm run deploy:worker`. See section 8 and `workers/README.md` for details.

Also included:

- **`404.html`**, a custom not-found page (served with HTTP 404 by `site-worker/index.js` when `not_found_handling = "none"` in
  root `wrangler.toml`, plus `/404` & `/404.html` 404 enforcement in
  `site-worker/index.js`).
- **`.gitignore`**, excludes `node_modules/`, OS junk, logs, local
  `.env`/`.env.*` files (with `!.env.example`), `.vercel/`, `.netlify/`,
  `.wrangler/`, `dist/`, and `.claude/`. The `.env` entries matter more here
  than on a normal project: a committed secret is a leaked secret whether or not
  the site serves it. Cloudflare publishes only `dist/`, which
  `scripts/prepare-publish.js` fills from an allow-list, so a new top-level file
  or folder is not served until it is added to `PUBLISHED_ENTRIES` or
  `WITHHELD_ENTRIES` (`npm test` fails on a tracked entry that is on neither list).

**Remember to also deploy the Cloudflare Workers:** `workers/checkout.js` (and
optionally `cms-auth/sveltia-auth.js`) deploy independently to Cloudflare
Workers with real Stripe, Resend, and D1/Durable Object bindings (see section 8a
and `workers/README.md`).

## 13. Newsletter signup, explained

Every page's shared footer (except `welcome.html`) includes an email signup box
(`.footer-signup` in `assets/data/footer.html`) backed by our **first-party
Cloudflare Worker proxy (`POST /api/newsletter-signup`)**, which forwards
subscriptions to **[Kit](https://kit.com)** (formerly ConvertKit) via the Kit
v4 API (falling back to the public Kit form endpoint when `KIT_API_KEY` is not
set) and emails a single-use welcome code + signed `welcome.html?t=...` claim
link via Resend. The markup is a plain `<form action="/api/newsletter-signup"
method="post">` so it still submits with JavaScript off; with JavaScript on,
`main.js` intercepts the submit event and lazy-loads
`assets/js/newsletter-signup.js`, which posts JSON (`email_address` + honeypot)
via `fetch` so the visitor stays on the page.

**What's already wired in:**

- A honeypot field (`footer_website`) that is invisible and untabbable for real
  visitors. `assets/js/newsletter-signup.js` (wired from `main.js`) silently
  drops the submission client-side if filled in,
  and the Worker enforces honeypot validation and per-IP rate limiting
  server-side as well.
- `assets/js/newsletter-signup.js` posts JSON to `/api/newsletter-signup` with
  `Accept: application/json` and checks both `res.ok` and the JSON response
  body. It shows the subscribed confirmation only when the Worker accepts the
  submission; a rejection or network failure restores the button and tells the
  visitor plainly that they are **not** subscribed, offering the shop email
  address instead.
- A `?subscribed=1` check in `main.js` swaps the footer box to the subscribed
  state and cleans the flag out of the URL for plain HTML (no-JS) form
  redirects back to the site.
- Because the form posts same-origin to `/api/newsletter-signup` (proxied to
  `workers/checkout.js`), no third-party Kit script (`ck.5.js`) is loaded in the
  browser; CSP keeps `connect-src 'self'` and `form-action` scoped cleanly.
- The signup box is injected identically across all `TOP_PAGES` (except
  `welcome.html`) and generated product/journal pages from
  `assets/data/footer.html` by `npm run build-data`.

**Kit v4 configuration & Worker secrets:** See
[`workers/README.md`](../workers/README.md) for the authoritative
`/api/newsletter-signup` and `/api/kit-webhook` route specs, `KIT_API_KEY`,
`KIT_FORM_ID`, `KIT_WEBHOOK_SECRET`, and fallback behavior. (`site.kitFormAction`
in `assets/data/content.json` remains stored for legacy/fallback reference.)

**Original setup steps (completed):**

1. [Sign up for a free Kit account](https://kit.com) (no credit card
   required for the free tier).
2. In Kit's dashboard, create a Form (Grow → Landing Pages & Forms →
   Create Form). Choose the plain "Inline" or "HTML" form type.
3. In that form's settings, find the "redirect to a URL after
   subscribing" option and set it to `index.html?subscribed=1` on your
   real domain once you have one (e.g.
   `https://yallternativeliving.com/index.html?subscribed=1`).
4. Grab the form's real HTML embed code from Kit's "Embed" tab and copy
   just its `<form action="...">` URL (looks like
   `https://app.kit.com/forms/1234567/subscriptions`).
5. Edit `site.kitFormAction` in `assets/data/content.json` (the field is declared as `widget: hidden` under **Site Settings → Switches & branding** in `admin/config.yml` so editors do not accidentally break it; to edit it in `/admin`, temporarily unhide it as `widget: string`). The build script will automatically propagate it to all pages.
6. Test a real signup once deployed: submit the form, confirm you land
   back on the site with the "you're on the list" message, and check
   that the email actually lands in your Kit subscriber list.

Nothing about the honeypot or confirmation JS needs to change once you do
this, they're driven entirely by the form's real action URL and Kit's
own redirect setting, not by anything hardcoded to a fake key.

### Delivering the 10% welcome code

Every page's footer promises **"Get 10% Off Your First Order"** for signing
up. The welcome-code flow is **built and shipped** in the Cloudflare Worker
(`workers/routes/retention.js`) and delivered via **Resend** — it does **not**
depend on a paid Kit automation plan. `workers/checkout.js` never enables
Stripe's hosted promo field; minted Stripe promotion codes are validated through
the on-site cart and `workers/routes/checkout-discounts.js` (and disabling the
cart promo switch rejects promo codes at checkout).

**How it works, end to end:**

1. **Newsletter signup (`POST /api/newsletter-signup` in `workers/routes/retention.js`):**
   Validates the address, checks the `footer_website` honeypot and rate limits,
   and subscribes the address in Kit (via the Kit v4 API, or public form
   fallback if `KIT_API_KEY` is unset). Unless Kit double opt-in is enabled
   (in which case minting is deferred until the authenticated
   `subscriber.subscriber_activate` webhook fires on `/api/kit-webhook`), the
   Worker immediately mints an idempotent, per-address, single-use Stripe
   promotion code (`max_redemptions: 1`, 45-day expiry, first-order only,
   backed by `STRIPE_WELCOME_COUPON_ID`) and emails both the code and a signed
   `welcome.html?t=...` claim link via **Resend**. If Resend fails transiently,
   the Worker enqueues a `welcome-code` retry in the D1 email queue drained by
   the hourly cron. Every accepted request receives the same neutral
   confirmation message and never exposes a code in the HTTP response.
2. **Welcome page (`welcome.html` + `assets/js/welcome.js` + `POST /api/welcome-code`):**
   `welcome.html` is `noindex, nofollow` and absent from `sitemap.xml`.
   **`assets/js/welcome.js` owns `welcome.html`** and loads as a deferred
   `<script>` **before** `assets/js/main.js` (renaming `#welcomeCode`'s `id` so
   `main.js`'s legacy welcome-code block does not race or flash a shared code).
   - **Signed inbox link (`welcome.html?t=<token>`):** `welcome.js` posts
     `{ token }` to `POST /api/welcome-code`. The Worker verifies the HMAC
     signature (`MAGIC_LINK_SECRET`), expiry, purpose (`welcome-claim`), and
     stored `welcome_codes` D1 row, returning `{ configured: true, code,
     expiresAt }` so the page can reveal and copy the subscriber's single-use
     code. Invalid or expired tokens return `403`.
   - **Email-only claim form:** Submitting an email address on `welcome.html`
     posts `{ email }` to `POST /api/welcome-code`. To prevent subscriber
     enumeration, an email-only request **never** returns a code in JSON — it
     always returns the same neutral message (`{ configured: true, emailed:
     true, message }`) and emails the code to the address via Resend if it is
     eligible.
   - **Unconfigured fallback:** Only when `STRIPE_WELCOME_COUPON_ID` or
     `STRIPE_SECRET_KEY` is unset does `POST /api/welcome-code` answer
     `{ configured: false }`, letting `welcome.js` fall back to
     `site.welcomeCode` from `assets/data/content.json` (hiding the card if
     blank or still `YOUR_WELCOME_CODE`).

See [`workers/README.md`](../workers/README.md) and
[`docs/STATE-LAYER.md`](STATE-LAYER.md) for the `STRIPE_WELCOME_COUPON_ID`,
`MAGIC_LINK_SECRET`, `RESEND_API_KEY`, and `welcome_codes` D1 table details.

Note for whoever sets the promotion code's restrictions: sale prices are
baked into `unit_amount` before Stripe ever sees them (see the comment
above `applySales()` in `workers/checkout-internals.js`), so a percentage promotion
code stacks on top of an active sale. A minimum order value on the
promotion code is the practical guard.

## 14. Privacy policy page

**`privacy.html`**, a plain-language privacy policy, explicitly framed
as not legal advice, written to accurately reflect what this specific
site does: theme preference and the "Saved For Later" wishlist live only
in browser `localStorage` and never touch a server; the cart lives
on-site too, but checkout itself happens on a page hosted by
[Stripe](https://stripe.com) (linked out to
[Stripe's own privacy policy](https://stripe.com/privacy) rather than
restating it), card details are entered there, never on this site's own
servers; page-view analytics run through [Umami](https://umami.is), a
cookieless analytics tool (no cookie-consent banner needed as a result);
the email newsletter signup is described generically (no specific
provider named, to stay accurate regardless of whether Kit is still the
provider); Etsy is disclosed honestly as a linked third party. No
compliance claims (GDPR/CCPA/cookie-consent) are made since none of that
machinery exists on the site, it just offers to help with rights
requests case-by-case via email. Uses the same head boilerplate,
header/footer, and JSON-LD pattern as the other top-level pages in `TOP_PAGES`
(`scripts/lib/site-metadata.js`), linked from every footer. Last updated
November 27, 2026, **have an actual lawyer review
this before treating it as a real legal document**, especially if the
shop starts collecting more customer data than it does today (e.g. if
Stripe's dashboard is configured to also handle marketing consent, or if
a database of customer order history gets added later).

### Analytics, see `docs/ANALYTICS.md`

Every event the site sends, its properties, the Umami dashboard setup, and the
UTM naming convention for Instagram / Etsy / market QR codes live in
[`docs/ANALYTICS.md`](ANALYTICS.md). Four things worth knowing from here:

- **Keeping your own visits out of the numbers.** Run
  `localStorage.setItem("umami.disabled", 1)` in the browser console on the live
  site. That browser stops being counted until you run
  `localStorage.removeItem("umami.disabled")`. Once per browser, per device.
  It is the only self-exclusion Umami offers on the free plan, and since the
  tracker is now served first-party (below), it is the only one that works at
  all: a DNS-blocking router no longer keeps your own visits out.
- **The tracker is loaded direct first, proxied only as a fallback.** Pages load
  `assets/js/porch-light.js`, which injects `https://cloud.umami.is/script.js`
  and, only if that fires an `error`, `/porch-light/script.js` with
  `data-host-url` and `data-tag="fallback"`. The `/porch-light/*` proxy lives
  in `site-worker/index.js` (`run_worker_first` in root `wrangler.toml`),
  matching the constants in `scripts/lib/analytics-proxy.js`, and the tag in
  every page's `<head>` is built from the same file. **The CSP must allow all four of**
  `script-src 'self' https://cloud.umami.is` and
  `connect-src 'self' https://gateway.umami.is`, dropping the `cloud.umami.is`
  entry does not break analytics, it silently demotes every visitor to the proxy,
  where their session id and country become Cloudflare's edge location. `npm test` asserts each
  entry separately. `docs/ANALYTICS.md` §0 and §7 have the whole trade-off.
- **Revenue is booked by the Worker, not the browser.** `workers/routes/analytics.js`,
  called from the Stripe webhook. `UMAMI_WEBSITE_ID` in `workers/wrangler.toml`
  must match `site.umamiWebsiteId` in `assets/data/content.json`; a test enforces it.
- **Local and preview traffic is already excluded.** The tracker tag carries
  `data-domains`, so it disables itself on anything that is not the production
  hostname, `localhost`, the `127.0.0.1` port the Puppeteer suites serve on, and
  staging Workers (`*.workers.dev`) included. Do not remove that attribute to "test
  analytics locally": a single integration run would otherwise post hundreds of
  page views into the real dataset, and Umami's bot filter does not catch
  headless Chrome. `scripts/analytics.test.js` fails the build if it goes missing.

## 15. Performance: responsive images + self-hosted fonts

Two changes, both aimed at real Core Web Vitals wins, not just theory:

**Responsive AVIF & WebP images.** Image assets now render as optimized
`<picture>` elements serving next-generation AVIF (with WebP fallback) to phones and desktops.

- Product Photos: Rendered dynamically at runtime by `pictureHTML()` in `assets/js/main.js` reading from the manifest.
- Static Editorial Images (hero, bio, logos, etc.): Compiled and statically injected at build time by `node scripts/build-site-data.js` parsing clean outer HTML comments (e.g., `<!--YL:home.heroImage-->...<!--/YL:home.heroImage-->`).
- Format & Skip Support: Accepts `.jpg`, `.jpeg`, `.png`, and `.webp` source files in `assets/img/` as first-class inputs (including Sveltia browser-converted WebP uploads). The optimizer (`scripts/optimize-images.js`) caches processed images and runs in milliseconds on subsequent builds by comparing file sizes, completely avoiding deployment timeouts. Real stats: AVIF brings up to **89% smaller** payloads for mobile devices!

**How to add a new photo and keep this working:**

```
1. Drop the new .jpg, .jpeg, .png, or .webp into assets/img/ (or upload it via /admin).
2. Run node scripts/build-site-data.js (rebuilds data and wires static images).
3. npm run optimize-images   (or: node scripts/optimize-images.js to generate the modern variants; it only processes new/modified files).
```

That's it, the new photo gets the same responsive treatment
automatically. If step 3 never happens, nothing breaks: the site falls back to the original image path for any image missing from the manifest.
`sharp` and `esbuild` live in `package.json`'s `dependencies` as deploy-time
build tools only, while local lint, format, CMS-schema, and test tools (`eslint`,
`prettier`, `puppeteer-core`, `playwright`, `axe-core`, `js-yaml`, `isbot`, etc.)
live in `devDependencies` and are omitted from `dist/` — none of them ever ship to
the deployed site.

**Self-hosted fonts.** **Gloock** (display serif) and **DM Sans** (sans-serif)
are self-hosted from `assets/fonts/` as five static `.woff2` files:
`gloock-400.woff2`, `dm-sans-400.woff2`, `dm-sans-500.woff2`,
`dm-sans-600.woff2`, and `dm-sans-700.woff2`. Their `@font-face` rules and
metric-matched system fallbacks (`DM Sans Fallback`, `Gloock Fallback`), plus
`Gloock Serif Fallback` for `Times New Roman` and `Liberation Serif` on systems
without Georgia, are declared directly in `assets/css/styles.css` with
`font-display: swap`. This removes all third-party
font DNS/TLS round trips at runtime, keeps visitor IPs off third-party font
CDNs (see the Fonts section of `privacy.html`), and avoids layout shift on font
swap without racing the hero LCP image preload. To refresh or inspect the font
files, run `node scripts/self-host-fonts.js` and follow
[`docs/SELF-HOSTING-FONTS.md`](SELF-HOSTING-FONTS.md).

The homepage hero photo and the "About" founder photo both also get
an explicit `<link rel="preload" as="image">` in their page's `<head>`,
since each is that page's LCP (largest contentful paint) element , 
telling the browser to fetch it immediately instead of discovering it
only once it parses down to the `<picture>` tag in the body.

## 16. On-site review submissions, explained

`reviews.html` hosts the Customer Reviews wall and the `#reviewForm` submission
section (and generated product detail pages in `products/*.html` also include a
product-scoped `.review-form`) where visitors can leave their own review right
on the site — a second, independent channel alongside the Etsy reviews shown in
the trust line. The two are kept **deliberately separate** and never
mathematically combined: Etsy's verified-purchase rating and review count are
verified-purchase data, while site-submitted reviews are submitted via the
on-site form (with verified-buyer badges added only when matched to an order).
Folding the second into the first would misrepresent both to customers and to
Google (the `aggregateRating` JSON-LD is reserved for backed ratings only, see
section 10).

**How it works, end to end:**

1. A visitor fills out `#reviewForm` on `reviews.html` (name, optional private
   email, product, star rating, review text, and optional photos — up to 3
   JPEG/PNG/WebP images) and submits it.
2. The form posts to our **first-party Cloudflare Worker** (`POST /api/review`
   in `workers/routes/contact.js`, alongside `POST /api/contact` for contact
   messages and `POST /api/restock` in `workers/routes/restock.js` for restock
   alerts). The Worker enforces honeypot validation, per-IP rate limiting, and
   optional Cloudflare Turnstile verification, then delivers submissions via
   **Resend** to Savanna's inbox (with an automatic confirmation email to the
   sender). **Nothing is published automatically.**
3. Savanna reads the email and decides whether it's real and appropriate. If
   yes, she adds it via `/admin` → **Customer Reviews** (or by editing the
   canonical `assets/data/site-reviews.json` file and running
   `npm run build-data`). Never hand-edit `assets/js/site-reviews-data.js` — it
   is auto-generated from `assets/data/site-reviews.json`.
4. **`assets/js/reviews-engine.js`** (loaded as a deferred `<script>` before
   `main.js` on `reviews.html`, publishing `window.YL_REVIEWS_ENGINE`) powers
   the interactive review wall — filtering, star distribution, and `.quote-card`
   rendering from `site-reviews-data.js` — while **`assets/js/review-form.js`**
   (loaded as a deferred `<script>` before `main.js` on `reviews.html` and
   product detail pages, publishing `window.YL_REVIEW_FORM`) owns `#reviewForm`
   submission, photo upload validation/tray state, and product dropdown
   wiring. Both modules live outside `main.js` to stay within the core bundle
   budget (`npm run test:perf`).
5. `npm test` validates every entry's shape (rating 1–5, required fields,
   `productId` matches a real product if set), so a typo gets caught by CI
   instead of shipping broken.

**Why moderation is manual, not automatic:** publishing arbitrary
visitor-submitted text straight to a live business page with no human
review is a real spam/abuse/legal risk. This mirrors the same rule
already applied to the automated Etsy sync (`scripts/apply-etsy-
snapshot.js`), which never auto-adds a new product or auto-removes one
either, anything that reaches the live site as "real" content gets a
person's eyes on it first.

**How to publish an approved review:**

1. Add the approved review in `/admin` → **Customer Reviews** (or add an entry
   to `assets/data/site-reviews.json` by hand and run `npm run build-data`).
2. Commit and deploy (or publish from `/admin`); `scripts/build-site-data.js`
   regenerates `assets/js/site-reviews-data.js` automatically.

All first-party form endpoints post to same-origin `/api/*` paths proxied to
the Cloudflare Worker (covered by `connect-src 'self'` and `form-action 'self'`
in `_headers`; see `workers/README.md` for route details).

## 17. Shop-page search, bundles, and inventory signals

Added together since they all live on `shop.html` and all work with zero
new accounts (unlike gift cards/live chat below):

**Search.** A plain client-side search box (`#shopSearch`, wired in
`buildFilters()` in `assets/js/shop-filters.js`) filters the visible grid by name, blurb,
and category as you type, no external search service needed for a small-batch
catalog. Combines with the existing category pills and sort, not
instead of them.

**Quick FAQ.** The site has one canonical FAQ source — the `faq` array in
`assets/data/catalog-config.json` (edit directly, or via `/admin`, section 20).
`loadCatalog()` in `scripts/build-site-data.js` compiles it into
`assets/data/products.json`, and `scripts/build-site-data.js` generates both
`faq.html`'s `FAQPage` JSON-LD and its visible Q&A prose from that array (and
also populates `shop.html`'s compact top-FAQ accordion between
`<!-- SHOP_FAQ:START -->` and `<!-- SHOP_FAQ:END -->` from the same source), so
there is only ever one place to add, edit, or reorder a question. `npm test`
verifies that `faq.html`'s generated JSON-LD and visible prose stay in sync with
the compiled catalog.

**Bundles / gift sets.** The canonical `bundles` array lives in
`assets/data/catalog-config.json` (compiled into `assets/data/products.json` by
`loadCatalog()` in `scripts/build-site-data.js`) and combines real existing
products into curated sets. Shipped bundles carry an explicit numeric `price`
field alongside `discountPercent` (when `price` is present it is used directly;
when omitted, `discountPercent` off the sum of component prices is used as the
fallback, with any chosen member variant `priceDelta` added on top). Both the
browser (`main.js` / `cart.js` for display) and the checkout Worker
(`resolveBundlePriceDollars()` in `workers/checkout-internals.js` for the actual Stripe
charge) validate and derive the authoritative bundle price from the compiled
`assets/data/products.json`, so a tampered client price is never trusted (see
section 8). Bundles can be edited or expanded at any time: use `/admin`
(section 20), or copy an existing object in `assets/data/catalog-config.json`'s
`bundles` array, pick 2+ real product IDs, set `price` and `discountPercent`,
then run `npm run build-data && npm test`.

**Inventory signals & Square POS sync.** `products.json` supports an optional
`stock` field per product (set in `/admin` or `assets/data/products/<slug>.json`).
For tracked products, live inventory is maintained server-side in **Cloudflare D1**
(`workers/state/inventory.js`):

- `GET /api/inventory` (`workers/routes/inventory.js`) serves live available
  counts so `main.js` overrides static badges ("Only N left" / "Sold out") and
  `cart.js` caps quantities accordingly (when `site.showLiveStock` is enabled;
  degrading safely to static `stock` if D1 is unreachable).
- `POST /api/checkout` reserves stock and `POST /api/stripe-webhook` commits
  paid orders or releases expired holds automatically (workshop tickets fail
  closed to prevent overselling).
- **Square POS sync** (`POST /api/square-webhook`, `workers/routes/square-webhook.js`,
  controlled by `site.enableSquareSync`) deducts in-person market register sales
  from the same D1 inventory ledger (matching Square item SKU to product ID),
  restores full refunds, and writes the updated count back to Square. See
  [`workers/README.md`](../workers/README.md) and
  [`docs/STATE-LAYER.md`](STATE-LAYER.md) for setup and schema details.

**Product Image Lightbox.** Clicking on any non-gift card product image (on the home page or shop page grids) opens a premium glassmorphic lightbox modal (`#imageLightboxModal`). It displays an enlarged view of the product photo and includes interactive next/prev control arrows + gallery navigation indicator dots to cycle through the alternative images in that product's gallery. The modal uses the modern HTML5 `<dialog>` API with keyboard accessibility support (dismisses instantly on hitting `Esc` or clicking the backdrop overlay).

## 18. Digital gift cards, explained

**Custom Stripe-integrated checkout by default.** The Digital Gift Card is fully integrated as a featured item inside the catalog (`products.json`). When a user clicks "Configure Card" on the shop grid, it triggers a state-of-the-art native `<dialog id="giftCardModal">` modal. This modal allows customers to choose preset amounts (`$25`, `$50`, `$100`, `$200`) or select **Custom** to enter any whole-dollar amount from `$10` to `$500`. They can fill out Recipient Email, Your Name, an optional **Send on** scheduled delivery date (`#giftDeliverOn`, validated in Eastern Time from today up to 365 days ahead in `assets/js/gift-card.js` — leave blank to send right away, or pick a future date to send at 9:00 AM ET), and an optional Personal Message, then add the gift card directly to the on-site cart alongside any physical products, checking out in one Stripe session.

Fulfillment is automatic, not manual: once payment completes, the Stripe webhook handler in `workers/routes/stripe-webhook.js` (listening at `/api/stripe-webhook`, see section 8) generates a redemption code, registers it in the Durable Object ledger, and emails it to the recipient via Resend, Savanna doesn't have to read orders and hand-create anything. The recipient later enters that code at checkout to redeem it.

**Balances ARE tracked now.** This section used to say gift cards had no
balance tracking; that has not been true since the ledger landed. A partial
redemption rolls the remainder onto a fresh code, a refund restores the
balance, and shoppers can look a card up themselves:
`POST /api/gift-card-balance` with `{"code":"YALL-..."}`
returns the code's current and original amounts from the Durable Object ledger. See the endpoint reference in
section 8a.

**Gift cards and sales tax, a known gap, only relevant once tax is on.**
Gift card balances live in the `GiftCardLedger` Durable Object
(`workers/state/gift-card-ledger.js`), and at checkout `workers/checkout.js`
applies a redemption to Stripe as a single-use ephemeral `amount_off` Stripe
Coupon (`duration: "once"`, `max_redemptions: "1"` — not a Stripe Promotion
Code; `workers/routes/stripe-webhook.js` ignores Promotion Codes altogether).
Because the redemption reaches Stripe as an `amount_off` coupon, Stripe
classifies it as a _discount_ and rates the reduced amount. Tax law generally
treats a gift card as a _payment method_ instead: tax the full price, then let
the card pay part of the total including that tax. Combined with the fact that
gift cards are correctly untaxed at purchase (tax code `txcd_10502000`), an
order paid entirely with a gift card currently collects no sales tax at either
end, purchase or redemption. Nobody is over-charged; the shortfall would land
on Savanna at filing time.

Scale matters here before anyone panics: this only bites once
`STRIPE_TAX_ENABLED` is on (see section 8), and only in proportion to how
much of the shop's revenue actually moves through gift cards. Three options,
cheapest first:

1. **Accept and reconcile.** Stripe's tax reports show the gift-card orders;
   account for the difference manually at filing time. Fine at low volume,
   and it costs nothing.
2. **Tax gift cards at purchase**, change `TAX_CODE_GIFT_CARD` in
   `workers/checkout.js` to `txcd_99999999`. This collects roughly the right
   _total_ tax, just at the wrong moment and from the buyer rather than the
   recipient. Most states specifically prohibit taxing a gift-card sale, so
   check before choosing this.
3. **Apply stored-value balances after tax at payment time.** The
   `GiftCardLedger` Durable Object in `workers/state/` already tracks real
   balances, holds, partial redemptions, and refunds; the remaining blocker is
   that Stripe Checkout does not accept external stored value as a post-tax
   payment method, so changing the tax treatment would require Stripe support
   for stored-value tender or a custom payment flow.

## 19. Live chat, explained

**[Tawk.to](https://www.tawk.to) is disabled by default** (`site.enableLiveChat: false`
in `assets/data/content.json`). Real property and widget IDs
(`site.tawkToPropertyId`, `site.tawkToWidgetId`) are stored in `content.json` so
the widget can be turned on at any time from `/admin` → **Site Settings**
(`enableLiveChat`), and turned back off with one toggle whenever nobody is
available to staff it. **Only turn it on when someone can answer it** — an
unanswered chat bubble looks worse than no chat at all.

When `enableLiveChat` is `false`, `renderTawkChatHtml` in
`scripts/build-site-data.js` still emits the inline Tawk.to loader on site
pages with empty `propertyId` and `widgetId` strings; the loader's guard exits
immediately as a no-op so the page CSP inline-script hash stays stable across
builds without requesting `embed.tawk.to`. When enabled,
`scripts/build-security-headers.js` adds `embed.tawk.to` and `*.tawk.to` to the
CSP, and Tawk.to is disclosed in `privacy.html` as a third-party processor.

**The steps that were originally needed to turn it on (kept for reference):**

1. [Sign up for a free Tawk.to account](https://www.tawk.to).
2. From Administration → Chat Widget, copy your real embed script , 
   it has your real property ID and widget ID baked into the `src` URL.
3. Edit `site.tawkToPropertyId` and `site.tawkToWidgetId` in `assets/data/content.json` (`tawkToPropertyId` and `tawkToWidgetId` are declared as `widget: hidden` under **Site Settings → Switches & branding** in `admin/config.yml` so they stay protected from accidental edits; temporarily unhide them as `widget: string` if you ever need to change them in `/admin`).
4. Set your availability hours in the Tawk.to dashboard so it shows
   "offline" (with a leave-a-message form) outside them, rather than
   looking staffed 24/7 when no one's actually watching it.

**Before you turn this on, decide whether you actually want it
staffed**, unlike Stripe/Kit/Resend, live chat has an ongoing
cost (someone has to answer it, or it just becomes an unanswered
inbox that looks worse than no chat at all). The placeholder ships
inert on purpose so that decision stays yours, not a default.

## 20. Product editor (Sveltia CMS at `/admin`), explained

Everything in sections 7/9/17/18 above that talks about editing the canonical
catalog files (`assets/data/products/*.json` and
`assets/data/catalog-config.json`) by hand has a friendlier alternative: a real,
no-code editing UI at `/admin` on the deployed site, built on **[Sveltia
CMS](https://sveltiacms.app)** — a form for editing products, bundles, the FAQ,
and shop info that edits `assets/data/products/*.json` and
`assets/data/catalog-config.json` (plus events, reviews, journal, quiz, and site
settings) in the GitHub repo, no text editor or JSON syntax required.
`loadCatalog()` in `scripts/build-site-data.js` then compiles those canonical
files into `assets/data/products.json` on deploy. Since 2026-09-08 it runs
Sveltia's editorial workflow (configured in object form in `admin/config.yml` as
`publish_mode:` with `type: editorial_workflow` and
`allow_incomplete_drafts: false` so required fields and inline
`CMS.registerValidator()` checks stay enforced on Save): **Save** commits to a `cms/...` branch and opens a
pull request, and the three-job **CMS Auto-Publisher** workflow
(`.github/workflows/cms-publish.yml`) handles publishing automatically without
manual PR merges — `debounce` (`cancel-in-progress: true`) waits out a 1-minute
quiet window to batch consecutive saves (or is bypassed immediately via
**Publish Now**), `batch-and-publish` (`cancel-in-progress: false`) enforces
a content-only allow-list, runs content QA (`smoke`, `npm test`, and parallel
`a11y-check.js` and `text-layout-check.js` on cached Playwright Chromium), and
merges all valid branches into `main` in one push, and `notify-downstream`
dispatches `.github/workflows/deploy.yml` (`storefront_only=true`) plus
`claims-review.yml` / `search-enrich.yml` when copy or catalog data changed.

**Why Sveltia over Decap CMS** (the older, much more widely-known
option this space defaults to): Decap is still functional but is now in
low-maintenance mode, and its authentication layer depended on
Netlify Identity, which Netlify deprecated. Sveltia is a newer,
actively-developed rewrite of the same idea, lighter (no React, much
smaller bundle), a modernized editing UI, and it doesn't depend on the
deprecated Netlify Identity service. It reads the exact same
`config.yml` format Decap popularized, so switching later (either
direction) wouldn't require re-learning a schema.

**Pinned version and Subresource Integrity (SRI).** `package.json`
(`devDependencies["@sveltia/cms"]`, pinned exact without `^` or `latest`) is the
single source of truth for `@sveltia/cms`. `admin/index.html` loads
`@sveltia/cms@5.26.2` from `unpkg.com` with a SHA-384 `integrity="sha384-..."`
attribute and `crossorigin="anonymous"` so the browser verifies the exact bundle
bytes before executing them in a page that holds a GitHub write token. To
upgrade `@sveltia/cms`, bump the exact version in `package.json`, run
`npm install`, and run `npm run sync-sveltia` (`scripts/sync-sveltia.js`), which
automatically derives the SHA-384 SRI hash and transitive `unpkg.com` CSP pins
from the installed bundle and updates `admin/index.html`, `admin/config.yml`,
and `_headers` (plus `scripts/lib/sveltia-pins.json`).

**What's already built and wired in (nothing left for me to do here):**

- `admin/index.html`, the CDN-loader snippet from Sveltia's own docs (no build
  step; the browser loads pinned `@sveltia/cms@5.26.2` with SHA-384 SRI straight
  from `unpkg.com`, synced from `package.json` via `npm run sync-sveltia`, while
  `package.json` also supplies `@sveltia/cms` in `devDependencies` for the CI
  `npm run test:cms-schema` gate).
- `admin/config.yml`, the full field schema, mapped 1:1 to the canonical catalog
  sources — the `assets/data/products/*.json` folder collection (per-product
  fields including variants/ratings/stock/ingredients) and
  `assets/data/catalog-config.json` (shop info, categories, concerns, volume
  pricing, sales, bundles, and the FAQ), plus events, customer reviews, journal
  posts, quiz, and site settings. Every field has a plain-English hint where
  the underlying data has a rule worth knowing (e.g. "don't rename a product's
  `id` once it's had real orders," bundle `price` vs. `discountPercent`
  fallback and server-side validation). Nothing was invented — if a field isn't
  in this file, it isn't part of the real catalog schema.
- `cms-auth/`, the self-hosted GitHub login Worker
  (`sveltia-auth.js` + `wrangler.toml`) for the permanent "Sign In with
  GitHub" button (**Option A** under authentication below). Already deployed to
  `https://yallternative-cms-auth.y-allternative-living.workers.dev` and wired
  to `backend.base_url` in `admin/config.yml`. Nothing secret is in the repo.
  (It's a top-level folder, deliberately not under `workers/`, so it doesn't
  share the checkout Worker's Workers Builds root, see its `wrangler.toml`
  header.)
- A path-scoped CSP for `/admin/*` in `_headers` (using Cloudflare `! Content-Security-Policy`
  and `! Referrer-Policy` detach directives, separate from and more permissive
  than the main site's strict CSP — see the `adminCsp` comment in
  `scripts/build-security-headers.js` for exactly what it allows and
  why). The OAuth login popup (Option A) needs no CSP change: it's a
  `window.open` navigation to the login Worker plus a `postMessage` back,
  neither of which the page's CSP governs.
- The required build step (section 12) in the deploy config, so
  a commit from `/admin` automatically compiles `assets/data/products.json`
  from `assets/data/products/*.json` + `assets/data/catalog-config.json` and
  regenerates everything derived from it before going live.
- `npm test` validates `config.yml`'s structure (backend type, the file
  paths, and that every real catalog key has a matching field)
  and checks `products-data.js` stays a fresh, faithful mirror of the compiled
  `assets/data/products.json`, so a schema drift or a missed rebuild gets caught
  the same way every other freshness check on this site does.

**What you (Savanna/Steven) still need to do:**

1. GitHub Repository Access: The repository lives under the `yallternative-living/yallternative-living` GitHub organization (`backend.repo` in `admin/config.yml`). If the repository is ever transferred to a different owner or renamed in the future (GitHub → repo → Settings → "Transfer ownership"), make sure to update `admin/config.yml`'s `backend.repo` to the new `owner/repo-name` and commit the change (otherwise Sveltia CMS won't be able to save edits, and `npm test` will flag the mismatch).
2. **Authentication (GitHub OAuth via `cms-auth/` or Personal Access Token).**
   **Do NOT use Netlify's old "Git Gateway / OAuth", Netlify deprecated it**
   (that is the exact dead end the earlier version of this doc sent people to;
   the CMS login kept landing on Netlify's "This feature is deprecated"
   warning). Sveltia does not need Netlify for login at all.

   `admin/config.yml` enables `auth_methods: [oauth, token]`, so `/admin`
   offers both **Option A — "Sign In with GitHub"** (1-click OAuth via the
   already-deployed `cms-auth/` Cloudflare Worker at
   `https://yallternative-cms-auth.y-allternative-living.workers.dev`) and
   **Option B — "Sign In Using Access Token"** (a fine-grained GitHub Personal
   Access Token scoped to `yallternative-living/yallternative-living` with
   **Contents: Read and write** and **Pull requests: Read and write** — instant
   backup fallback on any device).

   - **Option A: Self-hosted GitHub OAuth on Cloudflare Workers
     ("Sign In with GitHub").** This is the modern replacement for the
     deprecated Netlify path, and it reuses the Cloudflare Workers setup
     this site already runs for checkout. The login Worker lives in the
     repo at **`cms-auth/`** (`sveltia-auth.js` + `wrangler.toml`), a
     clean-room build of the canonical [Sveltia CMS Authenticator](https://github.com/sveltia/sveltia-cms-auth).
     One-time setup (Steven does this once):
     1. **Create a GitHub OAuth App**, GitHub → **Settings → Developer
        settings → OAuth Apps → New OAuth App**. This is the short
        **"OAuth App"** form; it is **not** the long "GitHub App" form
        (that's the wrong thing, if you land on a page asking for a
        "Webhook", per-resource "Repository permissions", and a generated
        `.pem` key, back out; you want plain _OAuth Apps_). Set
        **Homepage URL** to `https://yallternativeliving.com`. Create it,
        copy the **Client ID**, then **Generate a new client secret** and
        copy that. You'll set the **Authorization callback URL** in step 4,
        once step 2 gives you the Worker URL.
     2. **Deploy `cms-auth/`** to Cloudflare, already deployed to
        `https://yallternative-cms-auth.y-allternative-living.workers.dev`
        (in the `y-allternative-living` Cloudflare account).
     3. **Add the two secrets**, in that Worker's Cloudflare dashboard
        (or via `wrangler secret put GITHUB_CLIENT_ID` and
        `wrangler secret put GITHUB_CLIENT_SECRET` in `cms-auth/`), add
        `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` as **Secrets** (from step 1).
        `ALLOWED_DOMAINS` is already set in `cms-auth/wrangler.toml`
        (`yallternativeliving.com,www.yallternativeliving.com`) and restricts
        token issuance to the production hosts. `localhost` is intentionally
        excluded because `sveltia-auth.js` prefixes each host with `https://`
        and revokes tokens for non-matching origins.
     4. **Connect the URLs.** The Worker URL is already configured in
        `admin/config.yml` as `backend.base_url: https://yallternative-cms-auth.y-allternative-living.workers.dev`.
        Set the GitHub OAuth App's **Redirect URI** (formerly "Authorization
        callback URL", step 1) to:
        `https://yallternative-cms-auth.y-allternative-living.workers.dev/callback`,
        and leave **Allow wildcard matching**, **Enable Device Flow**, and
        **Expire user access tokens** unchecked (`sveltia-auth.js` does not
        implement refresh-token rotation). These must match exactly.
        After that, `/admin` provides a 1-click **Sign In with GitHub** button and
        nobody has to manually paste tokens. The Worker never touches catalog data, it only
        performs the OAuth handshake and hands the browser an authentication token; the client
        secret lives securely as a Cloudflare Secret, never in the repository.

3. **Visit `https://yallternativeliving.com/admin` and click Sign In with GitHub**
   (1-click GitHub OAuth). You will see:
   - **Products** (folder collection with dedicated per-product editors, search, and sorting)
   - **Shop & Catalog Settings** (bundles, multi-buy deals, category sales, FAQ, shop details)
   - **Markets & Pop-Ups**, **Customer Reviews**, **Journal**, **Site Settings**, and **Quiz** (plus **Social Feed Backup** under **Administration → Site Settings**; on mobile, **Menu → Administration → Site Settings**).
   Editing any product writes directly to `assets/data/products/<slug>.json`, and
   saving commits to a `cms/...` editorial workflow branch so the three-job
   **CMS Auto-Publisher** (`.github/workflows/cms-publish.yml`: `debounce` →
   `batch-and-publish` → `notify-downstream`) validates, merges, dispatches
   `.github/workflows/deploy.yml` (`storefront_only=true`), and triggers
   downstream workflows automatically. On deploy,
   `node scripts/build-site-data.js` compiles the
   catalog into `assets/data/products.json` and regenerates the static site.
4. **Test with something low-stakes first**, e.g. edit one product's
   `blurb` by a word, save, confirm the live site updates after the
   deploy finishes, then move on to real catalog changes.

**Local testing, before any of the above exists:** Sveltia CMS also has
a **local backend mode** for testing the editor UI against a local git
clone with zero authentication at all (useful for trying out the field
layout before a real GitHub repo/OAuth setup exists), see
[Sveltia's "Working with a Local Git Repository" docs](https://sveltiacms.app/en/docs/start)
for the current steps, since this wasn't set up or verified as part of
this project (it needs a real local git repo, which this project didn't
have during development).

**Uploaded images get a leading slash; existing ones don't, this is
harmless.** Sveltia's `public_folder` setting requires a leading `/`
(`/assets/img`), so any new photo uploaded through `/admin` gets stored
as `/assets/img/whatever.jpg` in `assets/data/products/*.json` (and compiled
`assets/data/products.json`), while existing
product photos use the old, slash-less `assets/img/whatever.jpg` form.
Both resolve to the exact same file when the browser loads them, and
`npm test`'s image-path check already accounts for this (it matches the
`assets/img/...` substring regardless of a leading slash), nothing to
fix here, just don't be surprised if you notice the inconsistency
browsing the raw JSON.

## 21. Birthday Rewards & Kit Visual Automation (TODO / Setup Guide)

Birthday capture lives exclusively on the post-purchase order confirmation page
(`thank-you.html`, `#birthdayClubForm`) and is **not** present in the shared
footer (`assets/data/footer.html`). It posts directly to our first-party
Cloudflare Worker (`POST /api/birthday-club`), not to Kit (Kit's free tier does
not include automations).

**Data Flow:**

1. Shoppers submit `email` and `birthday` in `MM/DD` format (e.g. `06/14`,
   never a birth year) from `#birthdayClubForm` on `thank-you.html` to
   `POST /api/birthday-club` (`assets/js/thank-you.js` upgrades the submission
   to `fetch`; plain HTML form POST also works with JavaScript off).
2. The Worker stores the address, `MM/DD`, and consent timestamp in Cloudflare
   D1, and the Worker's hourly cron mints and emails a $5 birthday reward code
   on the member's birthday (with signed `GET/POST /api/birthday-club/confirm`
   links for birthday updates).
3. For complete endpoint specs, rate limits, and D1 table schemas, see
   [`workers/README.md`](../workers/README.md) and
   [`docs/STATE-LAYER.md`](STATE-LAYER.md).

> **Alt-Points loyalty ledger (`site.enableLoyaltyPoints`).** The server-side
> Alt-Points ledger is wired in Cloudflare D1 (`workers/state/loyalty.js`,
> `POST /api/loyalty-balance`, credited automatically on
> `checkout.session.completed` and auto-issued as a reward at threshold; see
> [`docs/STATE-LAYER.md`](STATE-LAYER.md) §4.5–4.7). Display and customer-facing
> loyalty UI are controlled by the `site.enableLoyaltyPoints` toggle in
> `assets/data/content.json` (enabled — `true` — by default). Birthday rewards
> issue a $5 voucher code rather than bonus points.

## 22. Your Orders (`orders.html`): order history without accounts

**The gap it fills.** `orders.html` consolidates both passwordless order history
(via one-time emailed magic link) and the single-order receipt-code lookup panel
(`POST /api/order-status`, which requires both the `cs_…` reference and email).
The legacy `/order-status.html` and `/order-status` URLs were retired and now
permanently 301-redirect to `/orders.html` in `_redirects` (preserving query
strings such as `?session_id=...`). Repeat buyers can see what they bought last
time, reorder in one click, or check parcel tracking without accounts or
passwords — reusing `MAGIC_LINK_SECRET` and `RESEND_API_KEY`.

**The flow.**

1. The shopper types the email they ordered with on `orders.html`. The page
   POSTs `{email}` to `/api/orders/request-link` and shows the confirmation
   from `content.json` (`orders.confirmation`), the same wording for every
   address, because the Worker's answer is the same for every address.
2. If the shop has orders or pending restock waitlists
   (`hasPendingRestockSignups`) for that address — and `sendOrderLink()` in
   `workers/routes/orders.js` sees neither a `"bounce"` nor `"invalid"`
   suppression (marketing opt-outs still receive transactional order links) —
   the Worker mints a 24-hour, single-use token whose subject is the
   SHA-256 of the address, never the address, and emails
   `orders.html?token=…` through Resend.
3. Clicking it, `assets/js/orders.js` reads the token, removes it from the
   address bar (`history.replaceState`), and GETs `/api/orders?token=…`. The
   Worker verifies, burns, and returns the newest 25 orders (date, lines with
   quantity and unit price, total, status, tracking link) plus the points
   balance when the loyalty switch is on. A second click is a 403 and the
   form comes back with a note.
4. **Reorder** resolves each line's `productId` and `variant` against the live
   catalog (`window.YL_PRODUCTS`) and calls `window.YLCart.addItems`, the
   same door the shop's own buttons use, so pricing stays server-side at
   checkout. Alongside standard products, Reorder reconstructs custom boxes
   (`custom-box`) and gift sets / bundles (`gift-set` / `bundle`) with their
   saved per-member choices (`REORDERABLE_KINDS` in `workers/state/orders.js`
   and `cartLinesFor()` in `assets/js/orders.js`). Gift cards and any sold-out
   or unavailable options are skipped, and the page says so.

**Where the data lives.** `orders` in D1 (schema v9; `workers/state/orders.js`),
written by the webhook once per paid order, updated immediately on save with
status/tracking and milestone emails (`shipped`, `delivered`, `fulfilled`,
`ready_for_pickup`, including `session_id` support for `$0` orders) by
`workers/routes/fulfillment.js`, and reconciled for manual Stripe Dashboard
edits by the hourly ship-notice sweep. `docs/STATE-LAYER.md` §4.10 has the design and the
reasons; `workers/README.md` §2b-ii has the routes and limits.

**What the owner controls.** Everything the page says, small line, headline,
intro, email label and hint, button text, confirmation, is under **Site
Settings → Your Orders page** in `/admin` (`content.json` `orders.*`), and the
whole feature is one switch, **Shop · Show the Your Orders page**
(`site.enableOrderHistory`, default on). Off hides every link to the page
(footer, thank-you page, the `.orders-history-link`
selector in `FEATURE_SELECTORS`), the page shows an "email us" note, and all 7
exported order route handlers gated by `switchedOff()` in
`workers/routes/orders.js` answer 404.

**Rules that keep it honest.** `assets/js/orders.js` never assigns
`innerHTML` from a server string, only renders `http(s)` tracking links, and
sends no analytics event (`docs/ANALYTICS.md`). The page is `noindex` and
absent from `sitemap.xml`. `scripts/worker-orders.test.js` pins neutrality,
both rate limits, mint/verify/burn, cross-address isolation, the list shape,
the tracking merge and the webhook write; `scripts/orders-page.browser.test.js`
drives the page with the Worker mocked, form, neutral confirmation (the DOM
after a known and an unknown address is byte-identical), list rendering,
token scrubbing, and a Reorder into the real cart.

## 23. Automated Event Rollover & Cloudflare Deploy Workflow

**The challenge.** In `assets/data/events.json`, markets carry `date` and `endDate`. While visitor browsers running `assets/js/main.js` automatically roll over past events on page load (`todayInEastern()`), the pre-rendered static HTML (`events.html`, `assets/js/events-data.js`, `assets/js/search-data.js`) only updates when `node scripts/build-site-data.js` executes during a build.

**The design:**
1. `scripts/check-events-rollover.js --require-content` checks `site.enableAutoEventRollover` in `assets/data/content.json` (fail-closed; toggleable in `/admin` under **Site Settings** → **Switches & branding** → **Site · Auto-archive past market dates daily**, off by default) and evaluates whether any compiled upcoming event in `assets/js/events-data.js` has expired against today's date in Eastern Time.
2. `.github/workflows/daily-build-hook.yml` (**Event Rollover Deploy**) runs daily at `09:00 UTC` (5:00 AM EDT / 4:00 AM EST) and dispatches `.github/workflows/deploy.yml` with `storefront_only=true` (`allow_same_sha=true`, `notify_indexnow=false`) when the CMS toggle is on and an event has expired (or when triggered manually via `workflow_dispatch` with `force_build: true`).

See [`docs/TODO.md`](TODO.md) for the operations checklist.

