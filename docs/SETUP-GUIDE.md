# Y'allternative Living Website, Setup Guide

The click-by-click launch checklist. For the technical _why_ behind any
step, see the matching section in [DEVELOPMENT.md](DEVELOPMENT.md).

Create every account below yourself, not me on your behalf, your
email, your two-factor login, your recovery options, so nothing about
your business is locked behind my login. Step 3B is the only one that
also needs technical help: you make the account, then invite me in as
a helper, just like Step 1 invites you into the GitHub organization.

## Step 1: Accept Your GitHub Invitation

1. Find the GitHub invitation email to join the `yallternative-living`
   organization and accept it.

## Step 2: Hosting, DNS & Workers Cutover (Cloudflare & Porkbun)

Cloudflare Workers with Static Assets hosts the storefront for free (static
asset requests are free and unlimited), alongside the decoupled checkout Worker
(`yallternative-checkout`) and CMS auth Worker (`yallternative-cms-auth`).
`netlify.toml` is retired and deleted.

> [!IMPORTANT]
> Use the **Y'allternative Living Cloudflare account** (the one owning
> `yallternative-checkout` and `yallternative-cms-auth`) — **NOT** the
> personal DarkBiome Cloudflare account.

**A. Add the zone in Cloudflare (Free plan)**

1. Log into the **Y'allternative Living** Cloudflare account → **Add a site /
   Onboard a domain** → enter `yallternativeliving.com` → choose the **Free**
   plan.
2. When Cloudflare shows its two assigned nameservers, note them down — do
   **not** flip Porkbun yet.

**B. Import and verify ALL existing DNS records BEFORE switching nameservers**

Copy every active record verbatim from Netlify DNS (**Domain management →
yallternativeliving.com → DNS records**) into Cloudflare DNS (**DNS →
Records**), confirming zero missing mail or verification records:

1. **Google Workspace email (zero downtime):**
   - `MX` `@` priority `1` → `smtp.google.com.`
   - `TXT` `@` → `"v=spf1 include:_spf.google.com ~all"`
   - `TXT` `@` → `"google-site-verification=zVjBiNn6u3PaZfhoKQZHxjQDg6eiP9P24Uwa8P399zg"`
2. **Resend email records:** copy every Resend DKIM, SPF, and DMARC record
   verbatim from Netlify DNS before changing nameservers.
3. **`www` redirect to apex:**
   - Add a **proxied** placeholder record: `A` `www` → `192.0.2.1` (Proxy
     status: **Proxied** / orange cloud).
   - Add a Cloudflare Redirect Rule (**Rules → Redirect Rules → Create rule**):
     - Match: `www.yallternativeliving.com/*`
     - Target: `https://yallternativeliving.com/$1`
     - Status: **301** (Permanent Redirect), **Preserve query string** enabled.

**C. Switch nameservers at Porkbun & check Web Analytics**

1. In Porkbun: **Domain Management → yallternativeliving.com → Details → edit
   Nameservers** → replace `dns1.p06.nsone.net` .. `dns4.p06.nsone.net` with
   the two nameservers Cloudflare assigned → **Submit**. Propagation usually
   takes under an hour (occasionally up to 48 hours).
2. In Cloudflare (**Analytics & Logs → Web Analytics** / **Speed →
   Optimization**): keep Cloudflare Web Analytics **auto-beacon OFF** — injecting
   Cloudflare's beacon script would violate the site's strict Content Security
   Policy. If the beacon (`static.cloudflareinsights.com/beacon.min.js`) ever
   ghost-injects on browser HTML requests while the dashboard shows no site
   configured, run a toggle-reset: complete Web Analytics onboarding for
   `yallternativeliving.com`, set **Real User Measurements** to **Disable**,
   click **Update**, **Delete** the site entry, and run **Caching →
   Configuration → Purge Everything**.

**D. Deploy `yallternative-site` and `yallternative-checkout`**

1. Authenticate locally to the **Y'allternative Living** Cloudflare account
   (`account_id = "82a609d5472582e7e8da06e7396002d0"`, pinned across
   `wrangler.toml`, `workers/wrangler.toml`, and `cms-auth/wrangler.toml`):
   - **Recommended (project-scoped, never overwritten by other repos):** save
     `CLOUDFLARE_API_TOKEN=<token>` in gitignored `.env.local` at the repo root.
     `scripts/deploy-site.js` loads `.env.local` automatically and verifies the
     account via `wrangler whoami` before deploying.
   - **Or** export `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in your
     shell, or use interactive `npx wrangler login` (machine-global).
2. From the repository root, run:
   ```bash
   npm run deploy -- --deploy-worker
   ```
   This builds and minifies `dist/` (`scripts/deploy-site.js`), attaches the
   `yallternativeliving.com` Custom Domain to `yallternative-site` (root
   `wrangler.toml`), attaches the `yallternativeliving.com/api/*` Route to
   `yallternative-checkout` (`workers/wrangler.toml`, disabling `workers_dev`
   on `yallternative-checkout`), and verifies live `_version.txt`, `sw.js`
   `CACHE_NAME`, minified `styles.css`, and `/api/health`.

**E. Enable automatic production deploys in GitHub Actions (`main`, `/admin` & search enrichment)**

1. In the **Y'allternative Living** Cloudflare account, create an API token
   with **Workers Scripts: Edit**, **D1: Edit**, and **Workers Routes: Edit**
   permissions (required for D1 schema verification in `deploy.yml` and the
   `yallternativeliving.com/api/*` route on `yallternative-checkout`) and copy
   the Account ID.
2. In GitHub: **Settings → Environments → `main-publish`** (the `main`-only
   deploy environment), add:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   Once set, `.github/workflows/deploy.yml` is the sole serialized production
   deploy workflow (under workflow-level `concurrency: deploy-production`,
   deploying via `cloudflare/wrangler-action` with `wranglerVersion: "4.177.0"`):
   - Verified `main` commits deploy automatically after `QA checks` passes
     (`yallternative-checkout` before `yallternative-site` when `workers/`
     changed, `yallternative-site`, and `yallternative-cms-auth` when
     `cms-auth/` changed).
   - `.github/workflows/cms-publish.yml` dispatches `deploy.yml`
     (`storefront_only=true`) after publishing Savanna's batched `/admin` saves.
   - `.github/workflows/search-enrich.yml` dispatches `deploy.yml`
     (`storefront_only=true`, `notify_indexnow=false`) after pushing updated
     search vocabulary and `sw.js` to `main`.
   - `.github/workflows/daily-build-hook.yml` (when activated) dispatches
     `deploy.yml` (`storefront_only=true`, `allow_same_sha=true`,
     `notify_indexnow=false`) for event rollover rebuilds.
   If either secret is absent in `main-publish`, `deploy.yml` emits a warning
   and skips deployment cleanly.

**F. Retire Netlify & tidy git auto-deploys**

1. After DNS propagates and `npm run deploy -- --deploy-worker` passes live
   verification, disable/delete the old Netlify site (and remove any leftover
   environment variables there).
2. If you deploy 100% locally via `npm run deploy:worker`, disconnect
   Cloudflare Workers Builds git auto-deploys for `yallternative-checkout` (or
   scope its dashboard settings to production branch `main` and watch path
   `workers/*` only).

**G. Logging into `/admin`, skip Netlify entirely**

Netlify's old "Git Gateway / OAuth" login is **deprecated** (that's the
"This feature is deprecated" warning you may have seen, not your fault,
it just doesn't work anymore). You don't need it. Your `/admin` login
supports both **Sign in with GitHub** (OAuth backed by the site's `cms-auth/`
Cloudflare Worker) and **Sign In Using Access Token** (using a GitHub Personal Access
Token — see **Step 9** below), so move straight on to Step 3.

## Step 3: Payments & Cart (Stripe)

On-site cart + direct Stripe Checkout, $0/month, just Stripe's normal
per-transaction fee.

**A. Stripe account**

1. Sign up at [Stripe.com](https://stripe.com) and activate with your
   business details, EIN/tax ID, and bank routing number.
2. Stay in **Test Mode** for now (top-right toggle).
3. **Developers → API keys** → copy the **Secret key** (`sk_test_...`).
   Ignore "Publishable key" and "Create restricted key", I'll handle
   the restricted one later.
4. **Developers → Webhooks → Add endpoint** → paste
   `https://yallternativeliving.com/api/stripe-webhook`
   → choose **sixteen** events, not one:
   - `checkout.session.completed` (delivers the gift card, commits stock,
     records the order, and sends notifications once the payment has actually
     gone through)
   - `checkout.session.async_payment_succeeded` and
     `checkout.session.async_payment_failed` (only matter if you ever turn on
     a bank-transfer style payment method that settles days later; harmless
     to tick now, and the site is ready for them)
   - `checkout.session.expired` (cleans up the temporary coupon and releases
     held stock behind an abandoned checkout, without it they pile up in your
     Stripe account forever)
   - `charge.refunded` (puts a fully refunded order's gift-card balance and
     stock back and marks the order refunded; a partial refund of the card
     payment leaves the gift card and stock alone)
   - `payment_intent.succeeded` (fulfills paid Express Checkout orders and
     records Stripe Tax transactions; non-express payments are ignored)
   - `payment_intent.canceled` (releases gift-card holds and held stock when
     an Express Checkout payment is canceled)
   - `payment_intent.payment_failed` (logs payment failures and alerts you on
     systemic Stripe errors while ignoring ordinary card declines)
   - `charge.dispute.created` (marks the order as disputed, pauses pending
     follow-up emails for it, and sends you an immediate alert with the
     evidence deadline)
   - `charge.dispute.closed` (updates the order status with the final dispute
     outcome and alerts you)
   - `customer.subscription.created` (records new Subscribe-and-Save plans)
   - `customer.subscription.updated` (updates plan status and renewal date)
   - `customer.subscription.deleted` (marks canceled Subscribe-and-Save plans)
   - `invoice.paid` (advances renewal dates and sends stock heads-up alerts)
   - `invoice.upcoming` (sends subscribers an advance renewal reminder before
     billing; set the lead time under **Settings → Billing → Subscriptions and
     emails**)
   - `invoice.payment_failed` (marks plans `past_due`, alerts you, and emails
     the subscriber to update their payment method)

   Also enable **Customer Portal** in Stripe Dashboard (**Settings → Billing → Customer portal**) so subscribers can pause, update payment methods, or cancel from `orders.html`.

   (You will not find a `payment_intent.updated` event: Stripe has none. Saving
   a fulfillment status in `/admin/fulfillment.html` (`POST /api/fulfill-order`
   in `workers/routes/fulfillment.js`, supporting both `payment_intent` and
   `session_id`) updates D1 and sends milestone emails (`shipped`, `delivered`,
   `fulfilled`, `ready_for_pickup`) immediately on save, while manual Stripe
   Dashboard metadata edits are picked up by the Worker's hourly sweep; see
   "Marking an order shipped" in `workers/README.md`.)

   Do **not** also tick `refund.created`: it fires for the same money and the
   code deliberately ignores it. Then copy the **Signing secret**
   (`whsec_...`).

   > Keep that signing secret. **Rotating it changes every gift-card code the
   > site would generate**, codes are derived from it, so a rotation makes
   > cards already in customers' inboxes underivable. Rotate only with a plan
   > for the cards already out there.

**B. Cloudflare account, you create it, I set it up**

Cloudflare runs the code that actually charges the card. It holds your
Stripe key, so it needs to be your account, not mine.

1. Sign up free at [Cloudflare](https://dash.cloudflare.com/sign-up)
   with your own email.
2. **Manage Account → Members → Invite** → my email. That lets me work
   inside your account without it ever becoming mine, remove my
   access any time.
3. **Do not send anyone your Secret key or Signing secret**, not by email,
   not by text, not in a chat. A Stripe secret key can charge cards and move
   money; once it has been in a message thread it is compromised, and the only
   safe response is to roll it. Paste it yourself, into the dashboard, where
   it is going to live:

   - **Secret key** and **Signing secret** → Cloudflare: your Worker →
     **Settings → Variables and Secrets** → add both as **Secrets**:
     - `STRIPE_SECRET_KEY` (your Stripe Secret key, e.g. `sk_test_...`)
     - `STRIPE_WEBHOOK_SECRET` (your Stripe Signing secret, e.g. `whsec_...`)
       (Note: `yallternative-site` serves only static assets and requires no Stripe secrets.)

   Because you invited me into your Cloudflare account in step 2, I can see
   that the variables are set and finish the wiring without ever seeing their
   values. Tell me when they are in, then move to Part C. (If a key ever does
   end up in a message: **Developers → API keys → Roll key** in Stripe,
   immediately.)

**C. Test, then go live**

1. Run a test purchase, one regular product and one gift card, with
   [Stripe's test cards](https://docs.stripe.com/testing). Confirm it
   reaches the thank-you page and the gift-card email arrives.
2. Switch Stripe to **Live Mode** (same toggle), copy the **live** Secret key
   and the **live** Webhook Signing secret, and paste them yourself into
   Cloudflare (your Worker → **Settings → Variables and Secrets**) exactly as in
   Part B step 3, replacing the `sk_test_...` and `whsec_...` values. The
   static storefront Worker holds no Stripe secrets. Same rule: the live key
   never travels through a message to anyone, including me.

**D. Sales tax, you almost certainly need this on**

SC businesses must collect sales tax from their first sale (no
small-seller exemption). Confirm with your accountant, but expect a yes.

1. Get a **SC retail license** if you don't have one, [MyDORWAY](https://dor.sc.gov/register).
2. In Stripe: **Tax → Settings** → your address, then **Tax → Registrations** → South Carolina.
3. An hour later, check for a tax line on a test purchase. Missing the
   next day? Tell me.

Also add a **ZIP code** to any pickup market (`/admin` → Markets), so
those orders tax correctly.

**E. Promo codes, made in Stripe, shown in the cart**

A promo code is two things in Stripe: a **coupon** (what it takes off) and a
**promotion code** (the word shoppers type). The cart's "Add promo code" box
checks the code with Stripe as soon as it is typed and shows the discount and
the new total before checkout, so nobody discovers on the payment page that a
code did nothing. Click by click:

1. Stripe Dashboard → **Products** (left sidebar) → **Coupons** → **+ New**
   (or **Create coupon**).
2. Name: what you will see on receipts and reports, e.g. `Spring 10% off`.
3. Type: pick **Percentage discount** and enter the percent (e.g. `10`),
   *or* **Fixed amount discount** and enter the dollars, with the currency
   set to **USD**. Both kinds work in the cart; anything not in USD is
   refused as "doesn't apply".
4. Duration: **Once** is right for a shop (it only matters for
   subscriptions). Leave **Apply to specific products** *unticked*, the
   shop prices its own goods at checkout, so a coupon pinned to Stripe
   products never matches anything and the cart says the code doesn't apply.
5. Optional: **Redemption limits**, a **redeem-by date** and a **maximum
   number of times** the coupon can be used across everyone. Then
   **Create coupon**.
6. On the new coupon's page, find **Promotion codes** → **+ New** (or
   **Create promotion code**).
7. Code: the word shoppers will type, letters, numbers and dashes, up to
   40 characters, e.g. `YALL10`, `PRIDE-2026`. Stripe ignores upper/lower
   case; the cart upper-cases what is typed. Do **not** start it with
   `YALL-` followed by groups of four, that is the gift-card format and the
   cart will send the shopper to the gift card box instead.
8. Optional restrictions on that page, every one of these is honoured by the
   cart:
   - **Minimum order value** (e.g. `$50`): under it the cart says
     "This code needs a subtotal of at least $50" and adds the discount the
     moment the cart reaches it. The minimum is against the goods, before
     shipping.
   - First-time customers only: the cart shows "first order only" next
     to the code; Stripe enforces it at checkout.
   - **Expiration date** and **limit to a number of uses** for the code
     itself.
9. **Create**. The code works immediately. Test it: add something to the
   cart on the live site, click **Add promo code**, type it, and watch the
   "Promo code (…)" line and the total change.

Three rules the cart handles for shoppers so you do not have to:

- **Promo codes stack with gift cards.** Shoppers can combine a promo code
  with up to 5 gift cards at checkout. The promo code discounts eligible
  goods first, and any applied gift cards cover the remaining goods and
  shipping automatically.
- **Codes discount goods, not shipping.** Stripe never applies a coupon to
  the shipping rate. For free shipping use the free-shipping threshold.
- **Codes never discount a gift card.** A shopper buying a gift card sees
  "Codes can't be used to buy gift cards" in the cart, and
  `workers/routes/checkout-discounts.js` rejects promo codes on gift-card
  checkouts (Stripe's hosted promo field is never enabled). Otherwise a 10%
  code would sell $25 of store credit for $22.50, and the card would still
  redeem at $25.

To pause the whole thing, `/admin` → **Site Settings → Switches & branding**
→ untick **Shop · Accept promo codes in the cart**. The box disappears from
the cart and `workers/routes/checkout-discounts.js` rejects promo codes at
checkout (Stripe's hosted promo field is never enabled). To
retire one code, deactivate the promotion code in Stripe (**Products →
Coupons → the coupon → Promotion codes → ⋯ → Archive**), the cart then
answers "That code has expired or has already been used" and takes it off
any cart that still has it applied.

## Step 4: Newsletter (Kit)

1. Sign up at [Kit.com](https://kit.com) → **Grow → Landing Pages &
   Forms → Create new → Form → Inline** → pick any template → **Publish
   → HTML**.
2. Copy the URL inside `action="..."` (`https://app.kit.com/forms/1234567/subscriptions`).

## Step 5: Forms (Contact, Reviews & Restock Alerts), built in

Contact inquiries, customer reviews, and restock alerts are handled directly
by the shop's first-party Cloudflare Worker routes (`POST /api/contact`,
`POST /api/review`, and `POST /api/restock` in `workers/checkout.js`) using
the same Resend key from Step 6, so no Formspree account is required.

(Legacy optional Formspree fallback fields — `formspreeContactId`,
`formspreeReviewId`, and `formspreeRestockId` — still exist in
`assets/data/content.json`, but leave them blank unless you explicitly want
a Formspree fallback.)

## Step 6: Gift-Card Emails (Resend), required

This is what actually sends the gift-card email once someone buys one.
**Two parts, and both are required**, the email is sent from
`gifts@yallternativeliving.com`, and Resend won't let anyone send from
your domain until you prove you own it (step 1). Skipping that doesn't
error loudly: the purchase still completes, but the recipient's email
silently never arrives.

1. **Verify your domain in Resend** (do this first): [Resend.com](https://resend.com)
   sign up → **Domains → Add Domain** → enter `yallternativeliving.com` →
   Resend shows you a few DNS records (a couple of TXT records and an
   MX record) → add each one, exactly as shown, wherever your domain's
   DNS is managed. **Since Step 2 pointed this domain's nameservers at
   Cloudflare, manage these in Cloudflare DNS → Records** (not Porkbun or
   Netlify anymore). Back in Resend,
   click **Verify**, usually confirms within 15 minutes, occasionally
   up to 24 hours.
2. **API Keys → Create API Key** → copy it (`re_...`).
3. In Cloudflare: your Worker → **Settings → Variables and Secrets** → add
   `RESEND_API_KEY` as a **Secret** (pasting it yourself, see Step 3).
   The gift-card email turns itself on once all three secrets (`STRIPE_SECRET_KEY`,
   `STRIPE_WEBHOOK_SECRET`, and `RESEND_API_KEY`) are set in Cloudflare AND the
   domain above shows Verified in Resend. The static storefront Worker holds
   none of these secrets.

   Optional extras in Cloudflare (Workers Settings → Variables and Secrets),
   only if you want to change a default:
   `FROM_EMAIL` (the address gift-card emails come from),
   `RESTOCK_NOTIFY_EMAIL` (where "tell me when this is back" requests land)
   and `GIFT_CARD_FROM_EMAIL` (which defaults to
   `gifts@yallternativeliving.com`). Whatever you set has to be a sender
   address Resend has verified for your domain. The full list of every
   variable, and which Worker route reads it, is in
   `workers/README.md`.
4. **Shop alerts use this same key**, nothing extra to set up. Once
   `RESEND_API_KEY` is in place, the checkout Worker emails you when
   something behind the scenes fails (a payment webhook that keeps erroring,
   sales tax that could not be switched on, an hourly job that died, a
   customer email given up on). They go to the address in your dashboard
   under **Site Settings → Switches & branding → Emails to me · Where shop alerts go**, or to the
   shop's order mailbox (`ORDER_NOTIFY_EMAIL`, set in Cloudflare) when that
   is blank. One email per problem every six hours at most. If the Resend
   key is missing, the alert is written to the Worker's log instead
   (Cloudflare → the Worker → **Logs**, search `owner-alert`), which is
   the one place nobody looks, so set the key.

5. **The "Your Orders" page needs nothing extra.** `/orders.html` lets a
   returning customer email themselves a one-time link to their order
   history (no account, no password). It runs on this same `RESEND_API_KEY`
   and on `MAGIC_LINK_SECRET`, the signing secret the points and unsubscribe
   links already use (`workers/README.md` step 3). If both are set in
   Cloudflare, the page already works; if either is missing, the page says
   "temporarily unavailable" rather than pretending. The wording and the
   on/off switch are in your dashboard (`docs/EDITING-GUIDE.md`,
   Walkthrough 5c).

## Step 7: Live Chat (Tawk.to), optional

1. Sign up at [Tawk.to](https://www.tawk.to) → **Administration → Chat
   Widget → Direct Chat Link** → copy the **Property ID** and **Widget
   ID**. (Skipping it? Tell me and I'll strip the placeholder out for a
   small speed boost.)

## Step 8: Analytics (Umami), optional, privacy-friendly

1. Sign up at [Umami.is](https://umami.is), add
   `yallternativeliving.com`, copy the **Website ID**.

## Step 9: Your Dashboard (Sveltia CMS)

Once the site is live, everything below is yours to edit at
`yallternativeliving.com/admin/`, no code, no file edits.

**Logging in (Netlify is NOT involved):**

- Visit `yallternativeliving.com/admin/` and choose either:
  - **Sign in with GitHub** (one-click GitHub OAuth flow backed by the
    `cms-auth/` Cloudflare Worker), **or**
  - **Sign In Using Access Token** (paste a fine-grained GitHub Personal Access Token
    scoped to `yallternative-living/yallternative-living` with **Contents: Read
    and write** and **Pull requests: Read and write**).
  `admin/config.yml` sets `auth_methods: [oauth, token]` (see **DEVELOPMENT.md
  Section 20**). Your browser remembers you after signing in.

Once you're in:

1. Visit `/admin` → click **Sign in with GitHub** (or **Sign In Using Access Token** if you're using an access token).
2. **Switches & branding** (first thing in the Site Settings section):
   - **Integration codes (developer-managed, hidden in `/admin`)**: All nine
     integration fields — `stripePublishableKey` (Stripe publishable key),
     `turnstileSiteKey` (Cloudflare Turnstile site key), `kitFormAction` (Kit
     newsletter link), `tawkToPropertyId` and `tawkToWidgetId` (Tawk.to live
     chat), `formspreeContactId`, `formspreeReviewId`, and `formspreeRestockId`
     (legacy optional Formspree fallbacks), and `umamiWebsiteId` (Umami
     analytics) — use `widget: hidden` in `admin/config.yml` so they cannot be
     overwritten by mistake. They do not appear in `/admin` and require a
     developer edit in `assets/data/content.json` to change (send your values
     from the handoff checklist below whenever you want them updated).
   - **Feature switches (on/off)**, Journal, Social Feed, Restock Alerts,
     Ingredients Info, Custom Box Builder, Scent Filter, Local Pickup,
     Countdown Ticker, Order Lookup, Rewards Points, Apothecary Quiz.
   - **Rewards Points**, rename "Alt-Points," set points per $1, pick
     an icon emoji.
   - **Markets & Pop-Ups**, pickup markets need a ZIP for
     tax (Step 3D).
   - **Products & Markets**, prices, descriptions, pop-up dates, FAQ.

## Step 10: Your Square Register (recommended, you already pay for it)

Your Square register and your website sell off the **same shelf**. Once this
is connected, every sale you ring up at a market, cash, card, tap, even a
freebie you ring as a 100% discount, comes off the site's Stock count within
seconds, and the register shows the same "3 left" the site does. No more
recounting on Sunday night.

**A. Give every item a SKU in Square (this is the whole trick)**

1. Square Dashboard → **Items & Orders → Items** → open an item. Each size or
   variation has a **SKU** field.
2. Type the product's **ID from the website**, the last part of the product
   page's address: `yallternativeliving.com/products/lavender-soak.html` →
   `lavender-soak`.
3. If an item has sizes, give each size the ID plus the size:
   `lavender-soak/10-oz`, `lavender-soak/24-oz`. They all count the same
   shelf, unless you have given each size its own Stock count in `/admin`
   (EDITING-GUIDE, "Sizes that run out separately"): then each one counts
   its own size, which is exactly why the size goes on the end.
4. Gift sets: use the set's ID (e.g. `starter-self-care-set`). Ringing one up
   counts each product inside it.
5. Turn **Track inventory** on for the item, so the count the site sends has
   somewhere to show up.

Already have SKUs you don't want to retype? Fine, in `/admin`, open the
product and list them under **Square SKUs**.

**B. Connect it, you create, I set up** (same idea as Cloudflare)

1. Sign in at [developer.squareup.com](https://developer.squareup.com) with
   the Square account your register uses → **+ Create application** → name it
   "Y'allternative site".
2. Invite me to it (or share your screen) and I'll copy two things into the
   Cloudflare Worker: the **Production Access Token** and the webhook
   **Signature Key**. **Don't email them.**
3. Ring up a $0 test item at the register and watch the site's count drop.

**C. Two rules once it's live**

- **Ring everything through Square.** A cash sale that only lives in your
  head is a sale the site never hears about.
- **Fix counts in `/admin`, not in Square.** The website is the boss of the
  number; anything typed into Square's stock field is overwritten within the
  hour. If an item you sell at the table isn't matched to the site, you get an
  email naming it, fix its SKU, then adjust the Stock count for the ones
  already sold.

**Site Settings → Switches & branding → Shop · Sync stock with Square** pauses the whole thing if
you ever need to.

## Complete Handoff Checklist

**Required**

1. Stripe Secret Key: `_____________________`
2. Stripe Webhook Signing Secret: `_____________________`
3. Has Steven confirmed the payment code is connected (Step 3B)? ☐ Yes ☐ Not yet
4. Kit Newsletter Form Link: `_____________________`
5. Resend API Key: `_____________________`
6. Sales tax registered and confirmed on a test purchase (Step 3D)? ☐ Yes ☐ Not yet ☐ Not needed

**Optional**

7. Tawk.to Property ID: `_____________________`
8. Tawk.to Widget ID: `_____________________`
9. Umami Website ID: `_____________________`
10. Square application created and Steven invited (Step 10B)? ☐ Yes ☐ Not yet
11. Square Location ID: `_____________________`
12. Every Square item has a SKU matching its product ID (Step 10A)? ☐ Yes ☐ Not yet

_Standard hosted Stripe Checkout does not need a Stripe Publishable Key. If
you later enable optional embedded or express checkout, set
`site.stripePublishableKey` in `assets/data/content.json`._
