/**
 * @fileoverview Cloudflare Worker: the entire money path for this shop.
 *
 * This file is the Worker's entrypoint. It creates Stripe Checkout Sessions
 * (its original job, backing the on-site cart in assets/js/cart.js -- see
 * docs/STRIPE-MIGRATION.md) and now routes the shop's full API surface
 * (including the four endpoints that used to be Netlify Functions):
 *
 *   POST /api/checkout               create a Checkout Session   (this file)
 *   POST /api/gift-card-balance      what is left on a card      (routes/gift-card-balance.js)
 *   POST /api/promo-preview          preview a promo code        (routes/promo-preview.js)
 *   POST /api/stripe-webhook         Stripe events               (routes/stripe-webhook.js)
 *   POST /api/square-webhook         Square POS events           (routes/square-webhook.js)
 *   POST /api/order-status           look up a real order        (routes/order-status.js)
 *   POST /api/order-summary          thank-you page summary      (routes/order-summary.js)
 *   POST /api/restock                "tell me when it's back"    (routes/restock.js)
 *   POST /api/contact                contact page inquiry        (routes/contact.js)
 *   POST /api/review                 customer review submission  (routes/contact.js)
 *   POST /api/safety-report          report a reaction (MoCRA)     (routes/safety-report.js)
 *   GET  /api/gift-note              printable gift note (owner, signed link) (routes/gift-note.js)
 *   GET  /api/inventory              live stock counts           (routes/inventory.js)
 *   POST /api/market-alerts          "email me the next market date" (routes/market-alerts.js)
 *   GET/POST /api/unsubscribe        opt out of marketing email  (routes/retention.js)
 *   POST /api/newsletter-signup      subscribe in Kit + email welcome code
 *   POST /api/kit-webhook            Kit subscriber.subscriber_activate webhook
 *   POST /api/welcome-code           mint/email or claim (signed token) welcome code
 *   POST /api/birthday-club          store an MM/DD birthday
 *   GET/POST /api/birthday-club/confirm  confirm a birthday change
 *   POST /api/loyalty-balance        read a points balance (token required)
 *   POST /api/orders/request-link    email a one-time order-history link (routes/orders.js)
 *   GET  /api/orders?token=          the orders behind that link, once
 *   POST /api/orders/claims          self-serve exchange / damage claim  (routes/claims.js)
 *   POST /api/orders/change-request  pre-fulfillment cancel / address edit (routes/change-requests.js)
 *   POST /api/orders/gift-card-resend self-serve gift card resend / send-now (routes/gift-card-deliveries.js)
 *   POST /api/orders/gift-card-update self-serve gift card recipient/schedule/message editor (routes/gift-card-deliveries.js)
 *   POST /api/orders/email-preferences self-serve email topic preferences (routes/orders.js)
 *   GET  /api/unfulfilled-orders     admin fulfillment order list (routes/fulfillment.js)
 *   GET  /api/fulfillment/orders     admin fulfillment order list (routes/fulfillment.js)
 *   GET/POST /api/fulfillment/inventory  admin live inventory read/update (routes/fulfillment.js)
 *   POST /api/fulfillment/change-request  resolve or decline an order hold (routes/fulfillment.js)
 *   POST /api/fulfill-order          mark an order fulfilled     (routes/fulfillment.js)
 *   GET  /api/health                 service health check        (routes/health.js)
 *   POST /api/client-report          client error reports        (routes/client-report.js)
 *   GET  /api/catalog.json           live catalog JSON feed      (routes/live-feeds.js)
 *   GET  /api/merchant-feed.xml      live Merchant Center feed   (routes/live-feeds.js)
 *
 * WHY ONE WORKER. The state those endpoints need -- the gift-card ledger, the
 * exactly-once webhook claim, the rate-limit counters -- lives in Cloudflare
 * Durable Objects and D1, which a Netlify Function cannot reach. Splitting the
 * money path across two providers also meant splitting it across two failure
 * modes: audit H-23 notes the Netlify free plan pauses EVERY project at its
 * 300-credit cap, which would have taken the Stripe webhook down with it.
 * Netlify keeps serving the static site and proxies `/api/*` here.
 *
 * PATH NORMALISATION. That proxy rule forwards `/api/<rest>` as `/<rest>`
 * (netlify.toml's `:splat`), while a Cloudflare route on the apex domain would
 * deliver the full `/api/<rest>`. The router accepts both -- see routeOf --
 * so the same build works whichever way traffic arrives.
 *
 * The Durable Object classes are re-exported at the foot of this file. A
 * `[[durable_objects.bindings]]` entry is only valid if the Worker's `main`
 * module exports its `class_name`, so those two lines are what make the
 * bindings in wrangler.toml legal.
 *
 * Corrections applied vs. the original SOTA-report draft this started from:
 *   - CORS is locked to the real site origin(s), NOT "*".
 *   - Prices are validated server-side against the canonical products.json,
 *     including per-variant priceDelta, so a tampered client price is ignored.
 *   - Quantities are parsed as integers and clamped to a sane range.
 *   - Both `products` and `bundles` arrays are searched. Bundle line items
 *     arrive as "bundle-<id>" (see main.js's bundlesHTML()) but a bundle's
 *     own `id` in products.json never carries that prefix -- findEntry()
 *     strips it before searching. Bundles resolve their price through
 *     resolveBundlePriceDollars() (using explicit `price` when set, or
 *     computing from their component products and `discountPercent`
 *     otherwise) instead of a plain product price lookup -- get either of
 *     these wrong and every bundle checkout 404s or throws "not purchasable" (this was in fact broken until it was
 *     tested end-to-end against the real catalog while writing this file).
 *   - products.json is fetched from the deployed site and cached, so this
 *     Worker never drifts from the single source of truth in assets/data/.
 *
 * Shipping: a flat $10 rate applies below the free-shipping threshold on the
 * physical-items subtotal, free at or above it -- matching the "Free shipping
 * on orders over $X" promise already shown on every page. The threshold is
 * NOT hardcoded here: it comes from the same catalog these prices do
 * (products.json shop.freeShippingThreshold, editable in the CMS), so
 * changing it in /admin moves the site copy and what Stripe charges together
 * -- see resolveFreeShippingThresholdCents. The $10 flat rate itself is a
 * business constant with no CMS field, hardcoded below; change it there (not
 * in the Stripe Dashboard) if real rates differ. All-gift-card orders skip
 * shipping entirely -- nothing physical to ship.
 *
 * Gift cards are a special case (see resolveGiftCardAmountCents below):
 * products.json's own `variants.options` for the gift card is a short
 * preset list ($10/$25/$50/$100/$200) used for display, but the actual
 * button on shop.html offers a continuous $10-$500 range via a
 * "Preset $NN[+delta]" custom-field string generated at build time
 * (scripts/build-site-data.js). Rather than require those two lists to ever
 * be kept in sync, the Worker parses the dollar amount directly out of the
 * "Preset $NN" label and clamps it to $10-$500 server-side -- the client
 * still never controls the charged amount, it only picks a preset off a
 * list whose bounds are enforced here. The resolved cents amount is also
 * written to session metadata (gift_card_N_amount_cents) so the webhook route
 * (routes/stripe-webhook.js, listening for checkout.session.completed) knows
 * how much to put on the card it issues on the ledger and emails to the
 * recipient -- see that file for the rest of the flow.
 *
 * Sales tax: self-enabling. The Worker asks Stripe once an hour whether Tax
 * is ready on the account (GET /v1/tax/settings, status "active") and turns
 * automatic_tax on as soon as it is -- so finishing the registration in the
 * Stripe Dashboard is the entire switch, with no code change or redeploy.
 * See isTaxEnabled below, including the STRIPE_TAX_ENABLED override for
 * forcing it on/off. It can't simply be sent unconditionally: calling
 * automatic_tax[enabled]=true while Tax is still `pending` makes Stripe
 * reject the whole Checkout Session, so an always-on version would break
 * every purchase until that paperwork is done. When on, this Worker:
 *   - sends automatic_tax[enabled]=true and customer_creation=always (Stripe
 *     needs a Customer to hang the collected address off of for new buyers),
 *   - marks every price tax_behavior=exclusive, since displayed prices on
 *     the site are pre-tax,
 *   - tags each line with a real product tax code rather than leaning on the
 *     account default: gift cards txcd_10502000 (multi-purpose gift card --
 *     not taxed at purchase in most US states, taxed at redemption instead,
 *     so getting this wrong double-taxes a gift), apparel txcd_30011000,
 *     everything else txcd_99999999 (general tangible goods),
 *   - tags shipping txcd_92010001, since some states tax delivery charges
 *     on taxable orders and some don't -- let Stripe decide per-address.
 *
 * Which address gets rated: SC is destination-based, so the rate follows
 * the delivery address (including its county add-on), not this business's
 * own location. Collecting a shipping address for physical orders is what
 * makes that work -- Stripe prefers the shipping address over billing.
 * Market pickups are rated at the market instead, since that's where the
 * buyer actually takes possession -- handled by pinning a Customer that
 * carries the market address and skipping shipping-address collection (see
 * resolvePickupAddress/createPickupCustomer). Needs a ZIP on the market in
 * events.json; without one it falls back to the buyer's address.
 *
 * Tax vs. discounts: Stripe Tax rates the subtotal AFTER discounts are
 * applied (https://docs.stripe.com/tax/calculating), which is the correct
 * treatment for this site's built-in markdowns -- bundle discountPercent and
 * the custom box's 10% are baked into unit_amount before Stripe ever sees
 * the line, and a sale price is genuinely a lower price, so tax should
 * follow it down. One caveat worth knowing: a gift-card redemption reaches
 * Stripe as a single-use `amount_off` coupon, so Stripe treats it as a
 * discount and rates the reduced amount. Tax law generally treats a gift card
 * as a payment method instead -- tax the full price, then let the card pay part
 * of the total. Since these cards are also untaxed at purchase (see the
 * gift-card tax code above), an order fully covered by one still collects no
 * tax at either end. The BALANCE is now real (it lives in the GiftCardLedger
 * Durable Object rather than in a coupon), but the tax treatment is unchanged:
 * fixing it needs Stripe to accept stored value as a payment method, which it
 * does not. See docs/DEVELOPMENT.md section 18, and section 8 for the
 * non-technical version.
 *
 * Required Worker secrets / vars (wrangler secret put / [vars]):
 *   - STRIPE_SECRET_KEY      (secret) Stripe restricted or secret key. Needs
 *                                     Tax Settings *read* if you want tax to
 *                                     switch itself on; without that scope the
 *                                     probe just fails closed (tax stays off).
 *   - STRIPE_WEBHOOK_SECRET  (secret) signing secret for /api/stripe-webhook.
 *                                     Also keys the gift-card code derivation.
 *   - RESEND_API_KEY         (secret) gift-card, restock and reaction-report
 *                                     email.
 *   - SITE_ORIGIN            (var)    e.g. "https://yallternativeliving.com"
 *   - STRIPE_TAX_ENABLED     (var)    optional override: "true" forces tax on,
 *                                     "false" forces it off. Omit for auto.
 *   - RESTOCK_NOTIFY_EMAIL   (var)    optional; where restock alerts go.
 *   - ORDER_NOTIFY_EMAIL     (var)    optional; where the "gift note to print"
 *                                     email for a gift order goes. Falls back
 *                                     to RESTOCK_NOTIFY_EMAIL, then the shop
 *                                     contact address.
 *   - GIFT_CARD_FROM_EMAIL   (var)    optional; verified Resend sender.
 *   - SAFETY_REPORT_EMAIL    (var)    optional; where MoCRA reaction reports
 *                                     go. Falls back to RESTOCK_NOTIFY_EMAIL,
 *                                     then safety@yallternativeliving.com.
 *
 * Retention layer (workers/routes/retention*.js) -- see workers/README.md:
 *   - MAGIC_LINK_SECRET          (secret) signs unsubscribe and points links.
 *                                         Without it NO marketing email sends,
 *                                         on purpose: an email with no working
 *                                         opt-out is not one we will send.
 *   - STRIPE_WELCOME_COUPON_ID   (var)    the shared 10%-off Coupon the welcome
 *                                         Promotion Codes are minted against.
 *                                         Unset = /api/welcome-code answers
 *                                         `configured: false` and welcome.html
 *                                         falls back to the CMS welcomeCode.
 *   - KIT_API_KEY                (secret) optional Kit v4 key: /api/welcome-code
 *                                         then mints only for an ACTIVE
 *                                         newsletter subscriber (routes/kit.js).
 *   - STRIPE_BIRTHDAY_COUPON_ID  (var)    shared $5-off Coupon, birthday club.
 *   - STRIPE_LOYALTY_COUPON_ID   (var)    shared $5-off Coupon for points
 *                                         payouts; falls back to the birthday
 *                                         coupon when unset.
 *   - LOYALTY_REDEEM_THRESHOLD   (var)    points that trigger a payout (100).
 *   - LOYALTY_REWARD_CENTS       (var)    what a payout is worth (500 = $5).
 *   - RETENTION_FROM_EMAIL       (var)    optional; verified Resend sender for
 *                                         the retention sends specifically.
 *
 * Bindings (workers/wrangler.toml): GIFT_CARD_LEDGER and RATE_LIMIT_COUNTER
 * (Durable Objects) and STATE_DB (D1). Checkout itself runs without them; the
 * routes that cannot are guarded and return 503 rather than pretending.
 */

import {
  ClientError,
  clientErrorBody,
  clientIp,
  isAllowedOrigin,
  json,
  preflight,
  readJson,
  stripControlChars
} from "./routes/http.js";
import { checkRateLimit } from "./state/rate-limit.js";
// The Stripe API version used to be "ONE VALUE, FOUR FILES" -- this file plus
// three Netlify functions, all reading and writing the same Stripe objects,
// each with its own copy of the string. The functions are retired and the
// version is pinned once, in routes/stripe.js.
import {
  STRIPE_API_VERSION,
  cancelPaymentIntent,
  stripeGet,
  deleteCoupon,
  expireSession,
  stripePost,
  stripePostDetailed
} from "./routes/stripe.js";
import { isGiftCardCode } from "./routes/gift-cards.js";
import {
  ALERT_WINDOW_MS,
  DAILY_ALERT_WINDOW_MS,
  TRANSIENT_ALERT_MIN_FAILURES,
  alertOwner,
  clearTransientFailure,
  maskGiftCardCode,
  recordTransientFailure
} from "./routes/alerts.js";
import { handleGiftCardBalance } from "./routes/gift-card-balance.js";
import {
  PROMO_COPY,
  copyFor as promoCopyFor,
  evaluatePromotion,
  findPromotionCode,
  handlePromoPreview,
  welcomeCodeOwnerHasOrdered
} from "./routes/promo-preview.js";
import { handleStripeWebhook } from "./routes/stripe-webhook.js";
import { handleOrderStatus } from "./routes/order-status.js";
import { handleOrderSummary } from "./routes/order-summary.js";
import { handleRestock } from "./routes/restock.js";
import { handleContact, handleReview } from "./routes/contact.js";
import { handleSafetyReport } from "./routes/safety-report.js";
import { handleGiftNote } from "./routes/gift-note.js";
import { handleGiftReceipt } from "./routes/gift-receipt.js";
import { handleMarketAlerts } from "./routes/market-alerts.js";
import { handleSquareWebhook } from "./routes/square-webhook.js";
import {
  handleOrdersEmailPreferences,
  handleOrdersList,
  handleOrdersRequestCode,
  handleOrdersRequestLink,
  handleOrdersVerifyCode
} from "./routes/orders.js";
import { handleOrderClaim } from "./routes/claims.js";
import { handleOrderChangeRequest, US_STATE_CODES } from "./routes/change-requests.js";
import { handleGiftCardResend, handleGiftCardUpdate } from "./routes/gift-card-deliveries.js";
import { validateGiftCardDeliverOn } from "./routes/gift-cards.js";
import {
  handleUnfulfilledOrders,
  handleFulfillOrder,
  handleFulfillmentInventoryGet,
  handleFulfillmentInventorySet,
  handleResolveChangeRequest
} from "./routes/fulfillment.js";
import { handleHealth } from "./routes/health.js";
import { handleClientReport } from "./routes/client-report.js";
import { handleCatalogJson, handleMerchantFeed } from "./routes/live-feeds.js";
import {
  handleBirthdayClub,
  handleBirthdayConfirm,
  handleBirthdayConfirmGet,
  handleKitWebhook,
  handleLoyaltyBalance,
  handleLoyaltyRedeem,
  handleNewsletterSignup,
  handleUnsubscribe,
  handleUnsubscribeGet,
  handleWelcomeCode,
  renderUnsubscribeErrorResponse,
  wantsUnsubscribeHtml
} from "./routes/retention.js";
import { bytesToHex, hmacSha256, isUsableSecret, timingSafeEqualStrings } from "./state/crypto.js";
import { handleReferralIssue } from "./routes/referrals.js";
import { getRewardByPromoId } from "./state/loyalty.js";
import {
  getReferralAttributionByRewardPromoId,
  hasPriorBuyerOrder,
  hasReferredCanonical
} from "./state/referrals.js";
import { canonicalEmailForDedupe, hashEmail, normalizeEmail } from "./state/retention.js";
import { giftCardLedger, LedgerError, normalizeCode } from "./state/gift-card-ledger.js";
import {
  hasPromoRedemptionCap,
  isPromoExhaustedInD1,
  releasePromoRedemption,
  reservePromoRedemption,
  sweepStalePromoHolds
} from "./state/promo-redemptions.js";
// Read-only and degrading (an unreachable content.json reads as "codes on"),
// so the money path gains no new way to fail from it.
import { loadSiteSettings } from "./state/site-data.js";
import { easternToday, ticketEntriesOf } from "./state/tickets.js";
import {
  availabilityForCheckout,
  handleInventory,
  holdsFromAllocation,
  releaseInventoryForSession,
  reserveForCheckout,
  TICKETS_UNCOUNTED_MESSAGE,
  uncountedTickets,
  unwindRefusedSession
} from "./routes/inventory.js";
import { fetchCachedSiteResponse, responseServedAt } from "./state/site-fetch.js";
import { productStock, unitFor } from "./state/stock-units.js";

const GIFT_CARD_ID = "yallternative-gift-card";
const GIFT_CARD_MIN = 10;
const GIFT_CARD_MAX = 500;
const MAX_GIFT_CARDS_PER_ORDER = 5;

// Stripe product tax codes (https://docs.stripe.com/tax/tax-codes).
// Only consulted when STRIPE_TAX_ENABLED is on -- see the file header.
const TAX_CODE_GIFT_CARD = "txcd_10502000"; // Gift Card (multi-purpose)
const TAX_CODE_APPAREL = "txcd_30011000"; // Clothing & Footwear
const TAX_CODE_GOODS = "txcd_99999999"; // General - Tangible Goods
const TAX_CODE_SHIPPING = "txcd_92010001"; // Shipping
// Workshop tickets are sold tax-free (the owner's call, 2026-10-08). The
// code has to be sent explicitly: a line with NO tax code falls back to the
// account's preset code in Stripe Tax, which is a taxable one.
const TAX_CODE_NONTAXABLE = "txcd_00000000"; // Nontaxable

const MAX_QTY_PER_ITEM = 99;
const MAX_LINE_ITEMS = 50;
// The site offers English and Spanish, and cart.js sends only those two. The rest
// were offered until October 2026 and are still valid Stripe locales. This Worker's own JSON
// error strings stay English on purpose -- cart.js renders them, and
// translating them here would put shop copy in two places at once.
const CHECKOUT_LOCALES = new Set(["en", "es", "de", "fr", "ja", "zh", "vi", "ko", "pt"]);
const CHECKOUT_SOURCES = new Set(["cart", "buy_now"]);

function normalizeCheckoutSource(raw) {
  return typeof raw === "string" && CHECKOUT_SOURCES.has(raw) ? raw : "cart";
}
/* Site code -> the value Stripe wants, for the two languages where they are
   not the same string. Stripe's `es` is peninsular Spanish and its `pt` is
   European Portuguese; our dictionaries are neither. es.json is written for
   Latin American readers in the United States (Stripe calls that `es-419`)
   and pt.json is Brazilian (`pt-BR`), so sending the bare code would hand a
   shopper a payment page in a different variety of their own language than
   the shop they just read -- vosotros forms and "carrinho" spellings at the
   one step where confusion costs the order.

   The mapping lives here rather than in cart.js because sw.js precaches
   cart.js: a returning shopper can be running a cart.js from before this
   change for as long as their service worker holds it, and that client sends
   the site code. Doing it Worker-side means every client, cached or fresh,
   reaches the right Checkout. Codes absent from this map pass through
   unchanged -- they are already the value Stripe wants. */
const STRIPE_LOCALES = { es: "es-419", pt: "pt-BR" };
const MAX_GIFT_TEXT_LEN = 500;
// Stripe's own limit is 50 metadata keys per object; stop short of it so the
// session-level keys (pickup, discount, gift flags, gift-card redemption)
// always fit alongside the per-gift-card groups. See the guard in fetch().
const MAX_METADATA_KEYS = 45;

// ClientError, corsHeaders and json now live in routes/http.js, shared with
// every other route this Worker answers -- three copies of an origin allowlist
// is three chances for one of them to drift open.

// Bake active sales into a freshly loaded catalog, mirroring
// scripts/build-site-data.js's "Process Products" step (and qa-check.js's
// copy of it -- change one, change all three). The shop pages render prices
// from the generated, sale-adjusted catalog, so the raw products.json this
// Worker fetches must get the same transform before any price is validated
// against it: without this, a live category sale displays one price on the
// site and charges another at checkout. Bundle math is unaffected on
// purpose -- resolveBundlePriceDollars() prefers originalPrice (the
// pre-sale price), exactly like main.js's bundlesHTML(), so bundle
// discounts don't stack with a sale on either side.
function applySales(catalog) {
  const salesByCategory = {};
  for (const s of Array.isArray(catalog.sales) ? catalog.sales : []) {
    if (s && s.category) salesByCategory[s.category] = s;
  }
  for (const p of Array.isArray(catalog.products) ? catalog.products : []) {
    if (p.sale && p.sale.price) {
      p.originalPrice = p.price;
      p.price = p.sale.price;
    } else if (salesByCategory[p.category] && typeof p.price === "number") {
      const catSale = salesByCategory[p.category];
      p.originalPrice = p.price;
      p.price = Math.round(p.price * (1 - catSale.percentOff / 100) * 100) / 100;
      p.sale = { label: catSale.label };
    }
  }
  return catalog;
}

// Fetch + cache the canonical catalog from the deployed site so prices here
// always match assets/data/products.json (the single source of truth).
async function loadCatalog(env, ctx) {
  const res = await fetchCachedSiteResponse(`${env.SITE_ORIGIN}/assets/data/products.json`, ctx);
  if (!res || !res.ok) throw new Error("Could not load product catalog");
  const catalog = applySales(await res.json());
  /* When the site served this copy, in the site's own clock (Netlify's Date
     header survives the edge cache, so a cache hit still reports the ORIGIN
     fetch). The inventory ledger uses it to refuse a reseed from a catalog
     older than the last owner correction. Non-enumerable: nothing that
     serialises or fingerprints the catalog should see it. */
  const served = responseServedAt(res);
  Object.defineProperty(catalog, "fetchedAt", {
    value: served !== null ? served : Date.now(),
    enumerable: false,
    configurable: true,
    writable: true
  });
  /* Workshop tickets sold on the site are catalogue entries too, built from
     events.json's "Workshops & classes" list (workers/state/tickets.js), so
     pricing, the sold-out refusals and the inventory ledger treat a ticket
     exactly like a tracked product. Added after applySales on purpose: a
     category sale never touches a ticket, which is priced as the CMS says on
     the card. When the calendar cannot be read, no ticket can be sold (its
     line is refused as unknown) and the catalogue is flagged so
     availabilityForCheckout does not sync a ticket-less list into the ledger
     -- that would mark every ticket row untracked and erase the sales. */
  if (!Array.isArray(catalog.products)) catalog.products = [];
  try {
    const events = await loadEvents(env, ctx);
    const eventsFetchedAt = events && events.fetchedAt;
    /* Each ticket carries the fetch time of events.json, where its spots
       come from, so the ledger's reseed guard judges it by that file and
       the products by theirs (workers/state/inventory.js syncInventory). */
    const ticketEntries = ticketEntriesOf(events, easternToday()).map((t) =>
      Number.isFinite(eventsFetchedAt) ? { ...t, fetchedAt: eventsFetchedAt } : t
    );
    catalog.products = catalog.products.concat(ticketEntries);
  } catch (err) {
    console.warn("checkout: events.json unreachable, no tickets on sale:", err && err.message);
    Object.defineProperty(catalog, "ticketsUnavailable", {
      value: true,
      enumerable: false,
      configurable: true
    });
  }
  return catalog;
}

// Same fetch+cache treatment for the market calendar. Only needed when a
// pickup order has to be taxed at the market rather than the buyer's home
// address, so failures here are non-fatal -- see resolvePickupAddress.
async function loadEvents(env, ctx) {
  const res = await fetchCachedSiteResponse(`${env.SITE_ORIGIN}/assets/data/events.json`, ctx);
  if (!res || !res.ok) throw new Error("Could not load events");
  const events = await res.json();
  // When the site served it (see loadCatalog): ticket rows in the inventory
  // ledger are seeded from this file, guarded by this time.
  const served = responseServedAt(res);
  if (events && typeof events === "object" && served !== null) {
    Object.defineProperty(events, "fetchedAt", {
      value: served,
      enumerable: false,
      configurable: true
    });
  }
  return events;
}

/**
 * Decide whether to send automatic_tax on this Checkout Session.
 *
 * Default is "auto": ask Stripe whether Tax is actually ready
 * (GET /v1/tax/settings -> status "active" means the account has the
 * required info to calculate), and turn tax on the moment it is. That means
 * Savanna finishing her registration in the Stripe Dashboard is the whole
 * switch -- no code change, no redeploy, nobody to notify. It also handles
 * test vs. live correctly for free, since Tax settings are per-mode and the
 * answer follows whichever key this Worker is using.
 *
 * Why not simply always send automatic_tax and let Stripe sort it out:
 * calling it while Tax is still `pending` makes Stripe reject the entire
 * Checkout Session, so an unconditional version breaks every purchase until
 * the paperwork is done. Hence the probe.
 *
 * Env override (`STRIPE_TAX_ENABLED`):
 *   unset / "auto"  -> probe Stripe (default)
 *   "true"          -> force on, skip the probe
 *   "false" / "off" -> force off; kill switch if tax ever needs stopping
 *                      faster than a Dashboard change can be made
 *
 * Anything unrecognised falls back to "auto" rather than guessing.
 *
 * The probe is cached for an hour and keyed per site+mode, so this is not a
 * per-checkout API call. Any failure -- network, bad key, unexpected shape
 * -- resolves to false, which is the safe direction: an order that should
 * have charged tax is a bookkeeping problem, an order Stripe refuses to
 * create is a lost sale.
 */
async function isTaxEnabled(env, ctx) {
  const override = String(env.STRIPE_TAX_ENABLED || "auto").toLowerCase();
  if (override === "true") return true;
  if (override === "false" || override === "off") return false;

  const mode = String(env.STRIPE_SECRET_KEY || "").includes("_live_") ? "live" : "test";
  const cache = typeof caches !== "undefined" ? caches.default : null;
  // Synthetic key: never contains the API key, only site + mode.
  const cacheKey = new Request(`${env.SITE_ORIGIN}/__internal/tax-status?mode=${mode}`);

  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      try {
        const cached = await hit.json();
        return Boolean(cached.active);
      } catch (e) {
        // Fall through and re-probe on an unreadable cache entry.
      }
    }
  }

  let active = false;
  // Did we actually get a definitive answer from Stripe? A probe that never
  // reached a good response (network error, non-2xx, unparseable body) leaves
  // this false. We still fail open -- active stays false, so the order is
  // created without tax -- but a *failed* probe must not be cached like a
  // genuine "tax is off" result. Otherwise one transient Stripe blip would
  // pin every SC order to untaxed for the full hour-long cache window.
  let probeSucceeded = false;
  let probeFailure = "";
  try {
    const res = await fetch("https://api.stripe.com/v1/tax/settings", {
      headers: {
        Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        "Stripe-Version": STRIPE_API_VERSION
      }
    });
    if (res.ok) {
      const settings = await res.json();
      active = settings && settings.status === "active";
      probeSucceeded = true;
    } else {
      probeFailure = `Stripe answered HTTP ${res.status || "?"}`;
    }
  } catch (e) {
    active = false;
    probeFailure = (e && e.message) || "network error";
  }

  if (!probeSucceeded) {
    // Failing open is the right call for the shopper, but it is invisible to
    // the shop: every order created while the probe is down is untaxed and
    // nothing else says so. One alert per six hours, not per checkout.
    alertOwner(env, ctx, {
      key: "tax-probe",
      subject: "Sales-tax check failed -- orders are being created WITHOUT tax",
      details: {
        cause: probeFailure,
        mode,
        "what happens":
          "checkout keeps working; Stripe Tax is left off until the check succeeds again",
        "what to check":
          "Stripe Dashboard -> Tax -> Settings, and that STRIPE_SECRET_KEY has Tax Settings read"
      }
    });
  }

  if (cache && ctx) {
    // Cache a real result for the full hour; cache a failed probe for only
    // 60s so we re-probe soon instead of serving stale "no tax" for an hour.
    const maxAge = probeSucceeded ? 3600 : 60;
    const toCache = new Response(JSON.stringify({ active }), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `max-age=${maxAge}`
      }
    });
    ctx.waitUntil(cache.put(cacheKey, toCache));
  }
  return active;
}

// Rebuild the exact <option> label cart.js renders for a market, so a
// client-sent pickupMarket string can be matched against the real calendar
// instead of being trusted. Must stay byte-identical to the label built in
// cart.js's pickup <select> -- if that format changes, change it here too
// (the backend test suite pins both).
function pickupLabelFor(evt) {
  return (
    (evt.name || "Pop-up Market") +
    " — " +
    (evt.dateLabel || "") +
    " (" +
    (evt.location || "Landrum, SC") +
    ")"
  );
}

/**
 * Work out where a pickup order is actually delivered, for tax purposes.
 *
 * South Carolina (like most states) sources sales tax to the point of
 * delivery, and for a market pickup that's the market -- not wherever the
 * buyer happens to live. Counties add 1-3% on top of the 6% state rate, so
 * rating a Landrum pickup at a Charleston home address is simply the wrong
 * number.
 *
 * The market label arrives from the client, so it's re-derived from
 * events.json here rather than trusted -- same rule as prices. A caller who
 * invents a label, or picks a market with no ZIP recorded, gets null back
 * and the checkout quietly falls back to collecting a shipping address,
 * which is the pre-existing behaviour. Returning null is always safe.
 *
 * Stripe needs country + state + 5-digit ZIP to resolve a US jurisdiction;
 * the state is read off the tail of the "City, ST" location string, since
 * markets aren't always in SC (past events include Flat Rock, NC).
 */
// Is this label a market that's actually on the calendar? This is the single
// gate on whether an order is treated as a pickup at all -- it runs on every
// checkout, tax on or off (an unvalidated label used to waive shipping on any
// order that merely sent the field). Returns the calendar event, or null.
function findPickupEvent(events, pickupMarket, todayStr = easternToday()) {
  if (!events || !pickupMarket || typeof pickupMarket !== "string") return null;
  // Workshops are on the calendar too (the events page and cart.js list them
  // with the markets), and an order can be picked up at one.
  const upcoming = (Array.isArray(events.upcoming) ? events.upcoming : []).concat(
    Array.isArray(events.workshops) ? events.workshops : []
  );
  return (
    upcoming.find(
      (e) => e && isStillOnCalendar(e, todayStr) && pickupLabelFor(e) === pickupMarket
    ) || null
  );
}

/**
 * Is this entry still one a shopper could collect at? Exactly the rule the
 * build archives by (scripts/build-site-data.js: an entry moves to "Where
 * We've Been" once `endDate || date` sorts before today), judged on today in
 * Eastern time rather than on the day of the last build. events.json's
 * `upcoming` keeps a market until someone moves it, and `workshops` keeps
 * every class ever listed, so without this a pickup label for "Old Class --
 * Jan 1, 2020" waived shipping (red team, 2026-10-09). An entry with no date
 * at all -- a standing market like "Saturdays 9am-12pm" -- stays, as the
 * build keeps it.
 */
function isStillOnCalendar(evt, todayStr) {
  const lastDay = evt.endDate || evt.date;
  return !lastDay || !(String(lastDay) < todayStr);
}

function resolvePickupAddress(events, pickupMarket) {
  const evt = findPickupEvent(events, pickupMarket);
  if (!evt) return null;

  const zip = String(evt.zip || "").trim();
  if (!/^\d{5}$/.test(zip)) return null;

  const stateMatch = String(evt.location || "").match(/,\s*([A-Za-z]{2})\s*$/);
  const state = stateMatch ? stateMatch[1].toUpperCase() : "SC";

  return { state, postal_code: zip, country: "US" };
}

// Stripe rates an order against a Customer's saved shipping address when the
// session itself doesn't collect one, which is the only way to pin a pickup
// order to the market inside Checkout. (Stripe's purpose-built feature for
// this, performance locations, is not supported by Checkout Sessions.)
async function createPickupCustomer(env, address, marketLabel) {
  const params = new URLSearchParams();
  params.append("shipping[name]", truncate(marketLabel, 250));
  params.append("shipping[address][state]", address.state);
  params.append("shipping[address][postal_code]", address.postal_code);
  params.append("shipping[address][country]", address.country);
  params.append("metadata[pickup_market]", truncate(marketLabel, 250));

  const res = await fetch("https://api.stripe.com/v1/customers", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Version": STRIPE_API_VERSION
    },
    body: params.toString()
  });
  if (!res.ok) return null;
  const customer = await res.json();
  return customer && customer.id ? customer.id : null;
}

// Bundle buttons render data-item-id="bundle-<id>" (see main.js's
// bundlesHTML()), but a bundle's own `id` in products.json never carries
// that prefix (e.g. button id "bundle-starter-self-care-set" vs. catalog id
// "starter-self-care-set") -- strip it back off before searching the
// bundles array, or every bundle checkout would 404 against its own catalog.
// A single checkout validates every line item against the same catalog, so
// each item was rebuilding an identical id->product (and id->bundle) Map and
// running O(N) `.find()` scans. Build each lookup Map once per catalog object
// and cache it in a WeakMap keyed by that catalog, turning findEntry and the
// price resolvers into O(1) lookups with no repeated allocation. The WeakMap
// key means a fresh catalog (e.g. after cache expiry) transparently gets its
// own maps, and old ones are garbage-collected with the catalog they belong to.
const productMapCache = new WeakMap();
const bundleMapCache = new WeakMap();

function productMapOf(catalog) {
  let map = productMapCache.get(catalog);
  if (!map) {
    const products = Array.isArray(catalog.products) ? catalog.products : [];
    map = new Map(products.map((p) => [p.id, p]));
    productMapCache.set(catalog, map);
  }
  return map;
}

function bundleMapOf(catalog) {
  let map = bundleMapCache.get(catalog);
  if (!map) {
    const bundles = Array.isArray(catalog.bundles) ? catalog.bundles : [];
    map = new Map(bundles.map((b) => [b.id, b]));
    bundleMapCache.set(catalog, map);
  }
  return map;
}

function findEntry(catalog, id) {
  const found = productMapOf(catalog).get(id);
  if (found) return found;
  const bundleId = id.startsWith("bundle-") ? id.slice("bundle-".length) : id;
  return bundleMapOf(catalog).get(bundleId) || null;
}

// Variant labels arrive from the client and are matched against the catalog's
// own option list, never trusted as free text. Normalisation is deliberately
// forgiving about the things a copy/paste or a stale cart mangles (case and
// whitespace, ALL of it: "2oz" and "2 oz" are one size, and a cart saved
// before the catalog's labels were tidied must keep checking out rather than
// be refused for a space) and deliberately strict about everything else:
// "S " is the sold-out "S", but "24 oz" is not "4 oz".
function normalizeVariantLabel(value) {
  return String(value === null || value === undefined ? "" : value)
    .toLowerCase()
    .replace(/\s+/g, "");
}

/**
 * Resolve a client-sent variant label to the real catalog option.
 *
 * Returns the matching option object, or null when the item is not
 * purchasable as sent. Callers must treat null as "fail closed":
 *   - the entry has options and the client named one that doesn't exist
 *     (previously this silently charged the base price -- a shopper who
 *     edited the label got a real product at a price no page ever offered),
 *   - the named option is sold out,
 *   - the entry has options and the client named none (an order can't be
 *     packed without knowing which size shipped).
 * An entry with no options at all returns null too; callers distinguish that
 * case with hasVariantOptions() before deciding it's an error.
 */
function hasVariantOptions(entry) {
  return Boolean(
    entry &&
    entry.variants &&
    Array.isArray(entry.variants.options) &&
    entry.variants.options.length
  );
}

function findVariantOption(entry, variantLabel) {
  if (!hasVariantOptions(entry)) return null;
  if (variantLabel === null || variantLabel === undefined || variantLabel === "") return null;
  const wanted = normalizeVariantLabel(variantLabel);
  if (!wanted) return null;
  const opt = entry.variants.options.find((o) => o && normalizeVariantLabel(o.label) === wanted);
  return opt || null;
}

/**
 * Which members of a gift set are sold in sizes/scents/blends, and therefore
 * need a choice from the shopper before the set can be packed.
 *
 * Derived from the bundle's own productIds against the live catalog -- the
 * bundle records carry no variant slot of their own, and the client derives
 * the identical list in main.js's bundleVariantMembers(). A product that
 * grows an option starts being required here on the next catalog fetch,
 * with no data migration and nothing for the client to assert.
 */
function bundleVariantMembers(catalog, bundle) {
  if (!bundle || !Array.isArray(bundle.productIds)) return [];
  const productMap = productMapOf(catalog);
  const members = [];
  for (const id of bundle.productIds) {
    const p = productMap.get(id);
    if (!hasVariantOptions(p)) continue;
    members.push({ productId: id, product: p });
  }
  return members;
}

/**
 * Validate the per-member choices a gift-set line arrived with.
 *
 * Until the 2026-09-02 live audit a gift set checked out as `{id, qty}` with
 * no variant field anywhere in the payload, and this Worker never asked:
 * $45 was taken for a Pride Set containing a tee (4 sizes) and an oil
 * (3 scents), and the order carried neither. Every choice is now matched
 * against the catalog's real option list -- an unknown label, a sold-out
 * one, or a missing one is a 400 the cart drawer surfaces, never a silent
 * fallback to "the first size".
 *
 * Returns [{productId, productName, variantName, label, priceDelta}] using
 * the CATALOG's spelling of every label, which is what reaches Stripe.
 */
function resolveBundleVariantChoices(catalog, bundle, rawChoices, lineId) {
  const members = bundleVariantMembers(catalog, bundle);
  if (!members.length) return [];
  const choices =
    rawChoices && typeof rawChoices === "object" && !Array.isArray(rawChoices) ? rawChoices : {};
  const setName = bundle.name || bundle.id;

  // A choice naming something that is not a variant-bearing member of THIS
  // set is a tampered or stale payload, not a harmless extra.
  const memberIds = new Set(members.map((m) => m.productId));
  for (const key of Object.keys(choices)) {
    if (!memberIds.has(key)) {
      throw new ClientError(`"${key}" is not part of the ${setName}.`, 400, {
        errorCode: "bundle_invalid_choice",
        errorParams: { key: String(key), set: String(setName) }
      });
    }
  }

  const resolved = [];
  for (const m of members) {
    const variantName = (m.product.variants && m.product.variants.name) || "Option";
    const requested = choices[m.productId];
    if (requested === undefined || requested === null || requested === "") {
      throw new ClientError(
        `Please choose a ${variantName.toLowerCase()} for the ${m.product.name} in the ${setName}.`,
        400,
        {
          errorCode: "bundle_missing_choice",
          errorParams: {
            variant: variantName.toLowerCase(),
            product: String(m.product.name),
            set: String(setName)
          }
        }
      );
    }
    const opt = findVariantOption(m.product, requested);
    if (!opt) {
      throw new ClientError(
        `That ${variantName.toLowerCase()} isn't available for the ${m.product.name} in the ${setName}.`,
        400,
        {
          errorCode: "bundle_unavailable_choice",
          errorParams: {
            variant: variantName.toLowerCase(),
            product: String(m.product.name),
            set: String(setName)
          }
        }
      );
    }
    if (opt.soldOut) {
      throw new ClientError(
        `${m.product.name} (${opt.label}) is sold out, so the ${setName} can't be made up that way.`,
        400,
        {
          ...unavailableDetails({
            id: lineId || bundle.id,
            variant: opt.label,
            reason: "sold_out",
            member: m.productId
          }),
          errorCode: "bundle_member_sold_out",
          errorParams: {
            product: String(m.product.name),
            variant: String(opt.label),
            set: String(setName)
          }
        }
      );
    }
    resolved.push({
      productId: m.productId,
      productName: m.product.name,
      variantName,
      label: opt.label,
      priceDelta: typeof opt.priceDelta === "number" ? opt.priceDelta : 0
    });
  }
  return resolved;
}

/**
 * The members of a build-your-own box that are sold in sizes/scents/blends,
 * with all valid catalog options eligible. Each chosen option's catalog
 * priceDelta is folded into the box subtotal before the box discount in
 * resolveCustomBoxCents(). cart.js's boxChoiceMembers() holds the identical
 * rule and the two MUST agree.
 */
function boxVariantMembers(catalog, productIds) {
  const productMap = productMapOf(catalog);
  const seen = new Set();
  const members = [];
  for (const rawId of Array.isArray(productIds) ? productIds : []) {
    const id = String(rawId);
    if (seen.has(id)) continue;
    seen.add(id);
    const p = productMap.get(id);
    if (!hasVariantOptions(p)) continue;
    const boxable = p.variants.options.filter((o) => o && typeof o.label === "string" && o.label);
    members.push({ productId: id, product: p, boxable, open: boxable.filter((o) => !o.soldOut) });
  }
  return members;
}

/**
 * Validate the per-member choices a build-your-own box arrived with.
 *
 * Until the 2026-12 audit a box checked out as `{id, qty, boxProductIds}` and
 * nothing else: a box holding the Shimmer Body Oil (three scents) or a tee
 * was paid for with no scent or size anywhere on the order, and its stock
 * hold was taken from whichever size the product page happens to pre-select.
 * Same contract as resolveBundleVariantChoices() above -- an unknown,
 * sold-out or missing choice is a 400 the drawer surfaces -- with one
 * difference: a member with exactly ONE option a box may hold needs no
 * choice, because there is nothing to choose.
 *
 * Returns [{productId, productName, variantName, label}] in the catalog's
 * own spelling.
 */
function resolveBoxVariantChoices(catalog, productIds, rawChoices) {
  const members = boxVariantMembers(catalog, productIds);
  const choices =
    rawChoices && typeof rawChoices === "object" && !Array.isArray(rawChoices) ? rawChoices : {};
  const memberIds = new Set(members.map((m) => m.productId));
  for (const key of Object.keys(choices)) {
    if (!memberIds.has(key)) {
      throw new ClientError(`"${key}" is not a choice this box needs.`, 400, {
        errorCode: "box_invalid_choice",
        errorParams: { key: String(key) }
      });
    }
  }
  const resolved = [];
  for (const m of members) {
    const variantName = (m.product.variants && m.product.variants.name) || "Option";
    const requested = choices[m.productId];
    let opt;
    if (requested === undefined || requested === null || requested === "") {
      if (m.open.length !== 1) {
        throw new ClientError(
          m.open.length
            ? `Please choose a ${variantName.toLowerCase()} for the ${m.product.name} in your box.`
            : `Sold out: ${m.product.name}`,
          400,
          m.open.length
            ? {
                errorCode: "box_missing_choice",
                errorParams: {
                  variant: variantName.toLowerCase(),
                  product: String(m.product.name)
                }
              }
            : {
                ...unavailableDetails({
                  id: CUSTOM_BOX_ID,
                  reason: "member_unavailable",
                  member: m.productId
                }),
                errorCode: "item_sold_out",
                errorParams: { item: String(m.product.name) }
              }
        );
      }
      opt = m.open[0];
    } else {
      opt = findVariantOption(m.product, requested);
      if (!opt || !m.boxable.includes(opt)) {
        throw new ClientError(
          `That ${variantName.toLowerCase()} of the ${m.product.name} can't go in a box.`,
          400,
          {
            errorCode: "box_unavailable_choice",
            errorParams: {
              variant: variantName.toLowerCase(),
              product: String(m.product.name)
            }
          }
        );
      }
      if (opt.soldOut) {
        throw new ClientError(
          `${m.product.name} (${opt.label}) is sold out, so the box can't be made up that way.`,
          400,
          {
            ...unavailableDetails({
              id: CUSTOM_BOX_ID,
              variant: opt.label,
              reason: "member_unavailable",
              member: m.productId
            }),
            errorCode: "box_member_sold_out",
            errorParams: {
              product: String(m.product.name),
              variant: String(opt.label)
            }
          }
        );
      }
    }
    resolved.push({
      productId: m.productId,
      productName: m.product.name,
      variantName,
      label: opt.label,
      priceDelta: typeof opt.priceDelta === "number" ? opt.priceDelta : 0
    });
  }
  return resolved;
}

/**
 * The same choices as a plain `{memberId: label}` map, WITHOUT refusing
 * anything: allocateStock() runs before the line is validated and only needs
 * to know which size's count to draw from. A choice that will be refused a
 * moment later simply contributes nothing here.
 */
function boxChoiceLabels(catalog, productIds, rawChoices) {
  const choices =
    rawChoices && typeof rawChoices === "object" && !Array.isArray(rawChoices) ? rawChoices : {};
  const labels = {};
  for (const m of boxVariantMembers(catalog, productIds)) {
    const asked = findVariantOption(m.product, choices[m.productId]);
    const opt = asked && m.boxable.includes(asked) ? asked : m.open.length === 1 ? m.open[0] : null;
    if (opt) labels[m.productId] = opt.label;
  }
  return labels;
}

// A bundle's price is either set outright (`price`) or worked out as a
// percentage off the sum of its parts (`discountPercent`, the older form
// and still the fallback). A chosen member option that costs more (the
// 8 oz shea, the 24 oz soak) is added ON TOP:
//   - explicit price: at face value, so a $5 upgrade costs $5;
//   - percentage: folded into the full price before the discount, which is
//     what that model has always done.
// Either way the picker never hands out a free upgrade. The identical rule
// lives in assets/js/cart.js, workers/checkout.js and
// scripts/build-site-data.js and the three MUST agree -- the Worker is the
// one that actually charges, and a mismatch means the drawer quotes a price
// the customer is not billed.
// The deltas come from the catalog options resolved above, never from the
// payload.
function resolveBundlePriceDollars(catalog, bundle, variantChoices) {
  if (!bundle || !Array.isArray(bundle.productIds) || !bundle.productIds.length) return null;
  const productMap = productMapOf(catalog);
  let baseSum = 0;
  for (const id of bundle.productIds) {
    const p = productMap.get(id);
    if (!p || typeof p.price !== "number") return null; // referential integrity issue -- fail closed
    baseSum += typeof p.originalPrice === "number" ? p.originalPrice : p.price;
  }
  let deltaSum = 0;
  if (Array.isArray(variantChoices)) {
    for (const choice of variantChoices) {
      deltaSum += Number(choice.priceDelta) || 0;
    }
  }
  const fixed = bundle.price;
  if (typeof fixed === "number" && Number.isFinite(fixed) && fixed > 0) {
    return Math.round((fixed + deltaSum) * 100) / 100;
  }
  return Math.round((baseSum + deltaSum) * (1 - (bundle.discountPercent || 0) / 100) * 100) / 100;
}

/**
 * The structured half of an availability refusal. It rides on the ClientError
 * as `details` and reaches the browser as a top-level `unavailable` array next
 * to the human `error`, so the cart drawer can drop the line it names instead
 * of just quoting the refusal (assets/js/cart.js dropUnavailableLines()).
 *   id      the cart line id exactly as the client sent it
 *   variant the chosen option label, when the refusal is about one option
 *   reason  "sold_out" | "coming_soon" | "member_unavailable"
 *   member  for a set or box, the member product id that is unavailable
 */
function unavailableDetails(entry) {
  return { unavailable: [entry] };
}

/**
 * Refuses a cart asking for more than is left, when the caller asked to be
 * told (`exactQuantities`, which cart.js sends). Without it the order was
 * quietly made smaller and the shopper found out on Stripe's page, if at all
 * (live audit 2026-12-11). A caller that does not send the flag -- a drawer
 * cached before it existed -- still gets the smaller order.
 * `shortened` gives each line's index in the cart as sent, and what is left.
 */
function assertQuantitiesMet(items, allocation, lineItems) {
  const shortened = [];
  items.forEach((item, line) => {
    const qty = allocation[line].qty;
    if (qty > 0 && qty < sellableQty(item && item.qty, null)) {
      shortened.push({ line, id: item.id, qty });
    }
  });
  if (!shortened.length) return;
  const first = shortened[0];
  const named = lineItems[first.line];
  throw new ClientError(
    `Only ${first.qty} left of ${(named && named.name) || first.id}. Lower the quantity and try again.`,
    400,
    { shortened }
  );
}

/** `live` is the ledger's count by unit id; the catalogue's stands in without it. */
function unavailableReasonOf(product, live) {
  if (!product) return "Product not found";
  if (product.comingSoon) return "Not available yet";
  if (product.inStock === false) return "Sold out";
  // What the product has left as a whole: its own count, or across its sizes
  // when they are counted separately (workers/state/stock-units.js).
  const left = productStock(product, live);
  if (left !== undefined && left <= 0) return "Sold out";
  return null;
}

/**
 * A gift set is only sellable when every one of its members is. Until the
 * 2026-09-08 audit only the bundle's OWN `inStock` was checked, so a member
 * that had sold out as a standalone product could still be sold inside a set
 * (the member's variant options were checked; the member itself was not).
 * Throws the same ClientError a sold-out variant does, naming the member and
 * the set, so the drawer can show it -- fail closed, never take money for a
 * set that cannot be made up.
 */
function assertBundleMembersAvailable(catalog, bundle, lineId, availability) {
  if (!bundle || !Array.isArray(bundle.productIds)) return;
  const productMap = productMapOf(catalog);
  const live = availability instanceof Map ? availability : null;
  const setName = bundle.name || bundle.id;
  for (const id of bundle.productIds) {
    const p = productMap.get(id);
    const reason = unavailableReasonOf(p, live);
    if (!reason) continue;
    const memberName = (p && p.name) || id;
    throw new ClientError(
      `${reason}: ${memberName}, so the ${setName} can't be made up right now.`,
      400,
      {
        ...unavailableDetails({
          id: lineId || bundle.id,
          reason: "member_unavailable",
          member: id
        }),
        errorCode: "bundle_member_unavailable",
        errorParams: { product: String(memberName), set: String(setName) }
      }
    );
  }
}

/**
 * The quantity of a line the Worker will actually sell, from the client's
 * `qty` and the catalog entry it resolved to. Two caps, applied in order:
 * the per-line ceiling (MAX_QTY_PER_ITEM), then the tracked on-hand `stock`
 * where the CMS records one (null/absent = not tracked, e.g. made to order).
 * A shopper who asks for 10 of the 3 that exist gets 3 -- charged for what
 * can actually be shipped. A tracked stock of 0 returns 0; the line-item
 * path refuses that before pricing, this helper only counts.
 *
 * ONE function on purpose: the volume-price tiers count units across the
 * cart BEFORE each line is priced, and until the 2026-09-08 audit that count
 * used the raw client qty while the line itself was capped later -- so qty 2
 * of a stock-1 salve unlocked the multi-buy price on the single unit that
 * shipped. Both places now count through here, so they cannot disagree.
 */
function sellableQty(rawQty, entry) {
  const parsed = parseInt(rawQty, 10);
  let qty = Number.isNaN(parsed) || parsed < 1 ? 1 : Math.min(parsed, MAX_QTY_PER_ITEM);
  if (entry && typeof entry.stock === "number" && Number.isFinite(entry.stock)) {
    qty = Math.min(qty, Math.max(0, Math.floor(entry.stock)));
  }
  return qty;
}

/**
 * Sellable quantity of EVERY line, allocated against tracked stock across the
 * whole cart -- one pass, in cart order, so the volume-tier count and the
 * line items below agree with each other AND with the shelf.
 *
 * sellableQty() caps one line. Stock is counted per STOCK UNIT
 * (workers/state/stock-units.js): the product, or each of its sizes when the
 * owner counts them separately. Lines are per product-and-option and a
 * custom box is a line that holds several products at once, so a per-line
 * cap alone oversold (2026-09-09 audit): a tee with `stock: 3` sold as a
 * Small line and a Medium line was capped at 3 twice and sold 6, and five
 * boxes each holding a stock-1 salve went through with no stock check on the
 * contents at all. Here each line takes what is left of its unit's count
 * after the lines before it, a box takes one unit of each of its contents
 * per box, a gift set takes the size chosen for each member, and a line that
 * finds nothing left gets 0 -- which the line-item mapping refuses by name,
 * so the drawer drops exactly that line.
 *
 * @returns {Array<{qty: number, exhausted: (string|null)}>} one entry per
 *   cart line; `exhausted` names the product that ran out when qty is 0.
 */
function allocateStock(items, catalog, availability) {
  const remaining = new Map();
  const productMap = productMapOf(catalog);
  // The ledger's live count where it has one (routes/inventory.js), else the
  // catalog's own `stock` -- the pre-ledger behaviour, and the fail-open one.
  const live = availability instanceof Map ? availability : null;
  const opening = (unit) => (live && live.has(unit.id) ? live.get(unit.id) : unit.stock);
  const left = (unit) => (remaining.has(unit.id) ? remaining.get(unit.id) : opening(unit));
  // `unit` is null for anything nothing counts (made to order, a gift card).
  const take = (unit, wanted) => {
    if (!unit) return wanted;
    const got = Math.min(wanted, left(unit));
    remaining.set(unit.id, left(unit) - got);
    return got;
  };

  const bundleMap = bundleMapOf(catalog);
  // `choices` is `{memberId: option label}` for a gift set or a custom box
  // (boxChoiceLabels); a member nobody chose a size for draws from the size
  // its own page pre-selects (stock-units.js unitFor).
  const allocateComposite = (memberIds, wanted, choices) => {
    const picked = choices && typeof choices === "object" ? choices : {};
    const perUnit = new Map();
    for (const rawId of memberIds) {
      const member = productMap.get(String(rawId));
      const unit = member ? unitFor(member, picked[member.id]) : null;
      if (!unit) continue;
      const prior = perUnit.get(unit.id);
      perUnit.set(unit.id, { unit, member, units: (prior ? prior.units : 0) + 1 });
    }
    let qty = wanted;
    let exhausted = null;
    for (const { unit, member, units } of perUnit.values()) {
      const sets = Math.floor(left(unit) / units);
      if (sets < qty) {
        qty = sets;
        if (qty <= 0) exhausted = member.id;
      }
    }
    qty = Math.max(0, qty);
    for (const { unit, units } of perUnit.values()) take(unit, qty * units);
    const holds = [...perUnit.values()].map(({ unit, units }) => ({
      productId: unit.id,
      name: unit.name,
      units,
      ...(unit.label ? { label: unit.label } : {})
    }));
    return { qty, exhausted, holds };
  };

  return items.map((item) => {
    const wanted = sellableQty(item && item.qty, null);
    if (!item || typeof item.id !== "string") return { qty: wanted, exhausted: null, holds: [] };
    if (item.id === CUSTOM_BOX_ID) {
      const ids = Array.isArray(item.boxProductIds) ? item.boxProductIds : [];
      return allocateComposite(ids, wanted, boxChoiceLabels(catalog, ids, item.bundleVariants));
    }
    // The storefront sends a gift set as "bundle-<id>" (cart.js) while the
    // catalog keys it by the bare id. Looking the line up by the id as sent
    // missed every real gift-set line, which then fell through to findEntry,
    // resolved to the bundle itself (no tracked stock of its own) and held
    // nothing: sets sold past their members' stock and a paid set never
    // decremented a member. Resolve it exactly the way findEntry does, a
    // product id winning over a bundle of the same name.
    const bundle = productMap.has(item.id)
      ? null
      : bundleMap.get(item.id.startsWith("bundle-") ? item.id.slice("bundle-".length) : item.id);
    if (bundle && Array.isArray(bundle.productIds)) {
      return allocateComposite(bundle.productIds, wanted, item.bundleVariants);
    }
    const entry = findEntry(catalog, item.id);
    if (!entry) return { qty: wanted, exhausted: null, holds: [] };
    // The count this line draws from: the size it names when the product's
    // sizes are counted separately, else the product's one count.
    const unit = unitFor(entry, item.variant);
    const qty = take(unit, wanted);
    // A workshop ticket's hold says so: when the ledger cannot count or hold
    // it, checkout refuses the line instead of selling it on its starting
    // spots (routes/inventory.js uncountedTickets).
    const holds = unit
      ? [
          {
            productId: unit.id,
            name: unit.name,
            units: 1,
            // The size, where it is counted on its own: a refusal names it
            // so the drawer drops that size's line and not its siblings.
            ...(unit.label ? { label: unit.label } : {}),
            ...(entry.isTicket === true ? { isTicket: true } : {})
          }
        ]
      : [];
    return { qty, exhausted: qty <= 0 && unit ? entry.id : null, holds };
  });
}

// The least Stripe will charge in USD. A total of exactly zero is allowed (a
// card that covers everything); anything between is refused at session
// creation.
const STRIPE_MIN_CHARGE_CENTS = 50;

const QUALIFYING_2OZ_SALVE_PRICE_CENTS = 1500;

const DEFAULT_VOLUME_PRICING = [
  {
    id: "salves-2oz",
    name: "2 oz Salve Multi-Buy",
    category: "salves",
    qualifyingVariant: "2 oz",
    minQuantity: 2,
    unitPrice: QUALIFYING_2OZ_SALVE_PRICE_CENTS / 100,
    label: "2+ for $15 each",
    enabled: true
  }
];

function getVolumePricingRules(catalog) {
  if (catalog && Array.isArray(catalog.volumePricing)) {
    return catalog.volumePricing.filter((r) => r && r.enabled !== false);
  }
  if (catalog && catalog.shop && Array.isArray(catalog.shop.volumePricing)) {
    return catalog.shop.volumePricing.filter((r) => r && r.enabled !== false);
  }
  return DEFAULT_VOLUME_PRICING;
}

// Volume pricing decides how many units of a rule's product are in the cart,
// which is what unlocks the cheaper unit price. Every input to that decision
// therefore has to come from the catalog, not from the payload (F11): a
// client that could assert its own `category`, or have an unrecognised
// `variant` string taken at face value, could mix two unrelated products and
// still collect the multi-buy price. So:
//   - the category is ONLY ever the catalog entry's category (no
//     item.category fallback, no per-id hardcodes for products whose entry
//     failed to load -- an unknown id simply doesn't qualify),
//   - a variant claim is resolved against the entry's real option list and
//     the CATALOG's label is what gets compared to the rule.
// Products with no options at all can still qualify (Sleep Salve is a 2oz
// salve with nothing to choose), but only on the catalog's own text.
function itemMatchesVolumeRule(item, rule, catalog) {
  if (!item || !item.id || !rule || rule.enabled === false) return false;
  if (!catalog) return false;
  const entry = findEntry(catalog, String(item.id));
  if (!entry) return false;
  if ((entry.category || "") !== rule.category) return false;

  if (rule.qualifyingVariant) {
    // Whitespace is stripped entirely here (not just collapsed) so a rule
    // written "2 oz" still matches a catalog option labelled "2oz".
    const normQ = String(rule.qualifyingVariant).trim().toLowerCase().replace(/\s+/g, "");
    if (hasVariantOptions(entry)) {
      const opt = findVariantOption(entry, item.variant || item.variantLabel);
      if (!opt || opt.soldOut) return false;
      return String(opt.label).trim().toLowerCase().replace(/\s+/g, "") === normQ;
    }
    const text = (
      String(entry.name || "") +
      " " +
      String(entry.blurb || "") +
      " " +
      String(entry.description || "")
    )
      .toLowerCase()
      .replace(/\s+/g, "");
    return text.includes(normQ);
  }
  return true;
}

function isQualifying2ozSalve(item, catalog) {
  const rules = getVolumePricingRules(catalog);
  const salveRule = rules.find((r) => r.category === "salves") || DEFAULT_VOLUME_PRICING[0];
  return itemMatchesVolumeRule(item, salveRule, catalog);
}

// Resolve a validated unit price (in cents) for an item, honoring a chosen
// variant's priceDelta when one is supplied and valid. `isBundle` picks the
// bundle-pricing path above instead of a plain product's own `price` field.
function resolveUnitAmountCents(
  catalog,
  entry,
  variantLabel,
  isBundle,
  ruleCountsOrSalveCount,
  bundleVariantChoices
) {
  let matchedDiscountCents = null;
  if (!isBundle && entry) {
    const rules = getVolumePricingRules(catalog);

    if (typeof ruleCountsOrSalveCount === "number") {
      if (
        ruleCountsOrSalveCount >= 2 &&
        isQualifying2ozSalve(
          { id: entry.id, category: entry.category, variant: variantLabel },
          catalog
        )
      ) {
        const salveRule = rules.find((r) => r.category === "salves") || DEFAULT_VOLUME_PRICING[0];
        matchedDiscountCents = Math.round(Number(salveRule.unitPrice) * 100);
      }
    } else if (ruleCountsOrSalveCount && typeof ruleCountsOrSalveCount.get === "function") {
      for (const rule of rules) {
        const ruleKey = rule.id || rule.name || rule.category;
        const count = ruleCountsOrSalveCount.get(ruleKey) || 0;
        const minQ = typeof rule.minQuantity === "number" ? rule.minQuantity : 2;
        if (
          count >= minQ &&
          itemMatchesVolumeRule(
            { id: entry.id, category: entry.category, variant: variantLabel },
            rule,
            catalog
          )
        ) {
          const discountCents = Math.round(Number(rule.unitPrice) * 100);
          if (matchedDiscountCents === null || discountCents < matchedDiscountCents) {
            matchedDiscountCents = discountCents;
          }
        }
      }
    }
  }

  let price;
  if (isBundle) {
    price = resolveBundlePriceDollars(catalog, entry, bundleVariantChoices);
  } else {
    price = typeof entry.price === "number" ? entry.price : null;
  }
  if (price === null || price === undefined) return null;
  if (!isBundle && hasVariantOptions(entry)) {
    // A product with options is only sold AS one of those options. Anything
    // else -- an unknown label, a sold-out one, or no label at all -- is not
    // purchasable, rather than quietly falling back to the base price:
    //   - an unknown label used to charge base price for a product no page
    //     ever offered at that price (and left fulfilment with no size),
    //   - "no label" can only reach here from a stale cart or a tampered
    //     client, since every add-to-cart control picks an option.
    // Matching is by the CATALOG's label (normalised for case/whitespace),
    // and the matched option is what names the Stripe line item.
    const opt = findVariantOption(entry, variantLabel);
    if (!opt || opt.soldOut) return null;
    if (typeof opt.priceDelta === "number") price += opt.priceDelta;
  }

  const baseCents = Math.round(price * 100);
  if (matchedDiscountCents !== null) {
    return Math.min(baseCents, matchedDiscountCents);
  }
  return baseCents;
}

// Gift card: parse "Preset $NN" -- see the file-level comment above for why
// this doesn't go through the normal variants.options lookup. Anything that
// is not a well-formed preset inside the allowed range is NOT purchasable
// (null, the same answer an unknown variant gets), never clamped: until the
// 2026-09-09 audit an unparseable label sold a $10 card and a "$999" label
// sold a $500 one, the only fallback-to-a-price left in a file whose rule is
// to fail closed -- and a card issued for an amount nobody chose is a refund.
function resolveGiftCardAmountCents(variantLabel) {
  const m = /^Preset \$(\d+(?:\.\d{1,2})?)$/.exec(String(variantLabel || "").trim());
  const raw = m ? parseFloat(m[1]) : NaN;
  if (!Number.isFinite(raw) || raw < GIFT_CARD_MIN || raw > GIFT_CARD_MAX) return null;
  return Math.round(raw * 100);
}

function truncate(s, max) {
  return String(s || "").slice(0, max);
}

// stripControlChars (imported from routes/http.js) drops the control
// characters that have no business in Stripe metadata and would otherwise land
// unescaped in the gift-card email the webhook sends. Tabs and newlines
// survive: a gift message is allowed to have lines.

/**
 * Validate a gift-card recipient address before it becomes the destination of
 * a real email carrying real money.
 *
 * This is the one client-supplied string this Worker hands to an outbound
 * mailer: routes/stripe-webhook.js sends the redeemable code to whatever address
 * lands in session metadata. An unvalidated value meant a typo silently
 * burned the card (the code exists, nobody can receive it), and a value
 * carrying a CR/LF or a control byte is header-injection material on the way
 * out. Reject at checkout, where the shopper can still fix it, with a message
 * they're allowed to see (ClientError -> 400 with this text).
 */
const MAX_EMAIL_LEN = 254; // RFC 5321 practical maximum

function validateGiftRecipientEmail(raw) {
  const clean = stripControlChars(raw).replace(/\s+/g, "");
  if (
    !clean ||
    clean.length > MAX_EMAIL_LEN ||
    !/^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/.test(clean)
  ) {
    throw new ClientError("Please enter a valid email address for your gift card recipient.", 400, {
      errorCode: "gift_card_invalid_email"
    });
  }
  return clean;
}

// Automatic free gift resolution. Reads the dedicated CMS-editable
// `shop.freeGift` object ({ threshold, name }) so editors can disable (0),
// rename, or change the threshold without icon/keyword guessing. Only falls
// back to the legacy `shop.shippingMilestones` scan and $60 pocket salve
// default when `shop.freeGift` is completely absent from an older products.json.
const DEFAULT_FREE_GIFT_THRESHOLD_CENTS = 6000; // $60.00
const DEFAULT_FREE_GIFT_NAME = "Free Handcrafted Pocket Salve";
const FREE_GIFT_LINE_NAME = "Free Handcrafted Pocket Salve (gift)";

function normalizeFreeGiftName(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return DEFAULT_FREE_GIFT_NAME;
  return /^free /i.test(trimmed) ? trimmed : `Free ${trimmed}`;
}

function formatFreeGiftLineName(name) {
  const normalized = normalizeFreeGiftName(name);
  return /\(gift\)\s*$/i.test(normalized) ? normalized : `${normalized} (gift)`;
}

function resolveFreeGift(catalog) {
  const shop = catalog && catalog.shop && typeof catalog.shop === "object" ? catalog.shop : null;
  const fg = shop ? shop.freeGift : undefined;
  if (fg === false) return null;
  if (fg && typeof fg === "object") {
    if (fg.enabled === false) return null;
    const raw = fg.threshold;
    let thresholdCents;
    if (raw === null || raw === undefined || raw === "") {
      thresholdCents = DEFAULT_FREE_GIFT_THRESHOLD_CENTS;
    } else {
      const dollars = Number(raw);
      if (!Number.isFinite(dollars)) {
        thresholdCents = DEFAULT_FREE_GIFT_THRESHOLD_CENTS;
      } else if (dollars <= 0) {
        return null;
      } else {
        thresholdCents = Math.round(dollars * 100);
      }
    }
    const name = normalizeFreeGiftName(fg.name);
    const options = Array.isArray(fg.options)
      ? fg.options
          .map((id) => (typeof id === "string" ? id.trim() : ""))
          .filter(Boolean)
      : null;
    return { thresholdCents, name, lineName: formatFreeGiftLineName(name), options };
  }
  const milestones = shop && Array.isArray(shop.shippingMilestones) ? shop.shippingMilestones : [];
  for (const m of milestones) {
    if (!m) continue;
    const reward = String(m.reward || "").trim();
    const isGiftMilestone = m.icon === "gift" || /salve|gift/i.test(reward);
    const dollars = Number(m.threshold);
    if (isGiftMilestone && Number.isFinite(dollars) && dollars > 0) {
      const name = normalizeFreeGiftName(reward);
      return {
        thresholdCents: Math.round(dollars * 100),
        name,
        lineName: formatFreeGiftLineName(name)
      };
    }
  }
  return {
    thresholdCents: DEFAULT_FREE_GIFT_THRESHOLD_CENTS,
    name: DEFAULT_FREE_GIFT_NAME,
    lineName: FREE_GIFT_LINE_NAME
  };
}

function resolveFreeGiftThresholdCents(catalog) {
  const gift = resolveFreeGift(catalog);
  return gift ? gift.thresholdCents : 0;
}

function applyFreeGift(
  body,
  catalog,
  physicalSubtotalCents,
  metadata,
  lineItems,
  availability = null
) {
  const freeGift = resolveFreeGift(catalog);
  if (!freeGift || freeGift.thresholdCents <= 0 || physicalSubtotalCents < freeGift.thresholdCents) {
    return;
  }
  const optedOut = Boolean(
    body &&
      (body.freeGiftOptOut === true ||
        body.freeGiftOptOut === "true" ||
        body.free_gift_opt_out === true ||
        body.free_gift_opt_out === "true")
  );
  if (optedOut) {
    metadata.free_gift = "declined";
    return;
  }

  const rawId = body && (body.freeGiftId !== undefined ? body.freeGiftId : body.free_gift_id);
  const requestedId = typeof rawId === "string" ? rawId.trim() : "";
  const products = catalog && Array.isArray(catalog.products) ? catalog.products : [];
  const byId = new Map(products.filter((p) => p && p.id).map((p) => [String(p.id), p]));
  const optionIds = Array.isArray(freeGift.options) ? freeGift.options : [];
  const validOptions = optionIds
    .map((id) => byId.get(id))
    .filter(
      (p) =>
        p &&
        !p.comingSoon &&
        p.inStock !== false &&
        productStock(p, availability) !== 0
    );
  if (optionIds.length && !validOptions.length) {
    return;
  }
  const chosen = validOptions.find((p) => String(p.id) === requestedId) || validOptions[0] || null;

  metadata.free_gift = "true";
  if (chosen) {
    metadata.free_gift_id = String(chosen.id);
    const ingList = Array.isArray(chosen.ingredients)
      ? chosen.ingredients
          .map((i) => (typeof i === "string" ? i : (i && i.name) || ""))
          .filter(Boolean)
      : [];
    const descParts = [];
    if (ingList.length) descParts.push(`Ingredients: ${ingList.join(", ")}`);
    if (chosen.ingredientsNote) descParts.push(String(chosen.ingredientsNote).trim());
    lineItems.push({
      name: formatFreeGiftLineName(`${freeGift.name} — ${chosen.name}`),
      image: null,
      description: descParts.length ? descParts.join(". ") : null,
      unitAmount: 0,
      qty: 1,
      isGiftCard: false,
      taxCode: null,
      noTax: true
    });
    return;
  }

  lineItems.push({
    name: freeGift.lineName,
    image: null,
    description: null,
    unitAmount: 0,
    qty: 1,
    isGiftCard: false,
    taxCode: null,
    noTax: true
  });
}

function formatGiftWrapLineName(label) {
  const cleaned = String(label || "")
    .trim()
    .replace(/^add\s+/i, "")
    .trim();
  if (!cleaned) return "Gift wrapping";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function resolveGiftWrap(catalog) {
  const shop = catalog && catalog.shop && typeof catalog.shop === "object" ? catalog.shop : null;
  const gw = shop ? shop.giftWrap : undefined;
  if (!gw || typeof gw !== "object" || Array.isArray(gw) || gw.enabled !== true) return null;
  if (typeof gw.price === "boolean" || (typeof gw.price === "object" && gw.price !== null)) {
    return null;
  }
  const dollars = Number(gw.price);
  if (!Number.isFinite(dollars) || dollars < 0.01 || dollars > 100) return null;
  const priceCents = Math.round(dollars * 100);
  if (!(priceCents > 0)) return null;
  const label = String(gw.label || "").trim() || "Add gift wrapping";
  const description = String(gw.description || "").trim();
  return {
    enabled: true,
    label,
    description,
    priceCents,
    lineName: formatGiftWrapLineName(label)
  };
}

function applyGiftOptions(body, hasPhysicalItems, catalog, metadata, lineItems, requirePhysical) {
  const isGift = Boolean(
    body &&
    (body.is_gift_order === true ||
      body.is_gift_order === "true" ||
      body.isGiftOrder === true ||
      body.isGiftOrder === "true")
  );
  if (!isGift || (requirePhysical && !hasPhysicalItems)) return 0;
  metadata.is_gift_order = "true";
  const rawGiftMessage =
    body && (body.gift_message !== undefined ? body.gift_message : body.giftMessage);
  if (typeof rawGiftMessage === "string") {
    metadata.gift_message = rawGiftMessage
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
      .trim()
      .slice(0, 500);
  } else {
    metadata.gift_message = "";
  }
  const rawHidePrices =
    body && (body.hide_prices !== undefined ? body.hide_prices : body.hidePrices);
  const hidePrices = !(rawHidePrices === false || rawHidePrices === "false");
  metadata.hide_prices = hidePrices ? "true" : "false";

  const giftWrapRequested = Boolean(
    body &&
    (body.gift_wrap === true ||
      body.gift_wrap === "true" ||
      body.giftWrap === true ||
      body.giftWrap === "true")
  );
  const giftWrap = hasPhysicalItems && giftWrapRequested ? resolveGiftWrap(catalog) : null;
  if (giftWrap) {
    metadata.gift_wrap = "true";
    lineItems.push({
      name: giftWrap.lineName,
      image: null,
      description: giftWrap.description || null,
      unitAmount: giftWrap.priceCents,
      qty: 1,
      isGiftCard: false,
      isGiftWrap: true,
      taxCode: TAX_CODE_GOODS
    });
    return giftWrap.priceCents;
  }
  metadata.gift_wrap = "false";
  return 0;
}

// Build-your-own box. The shopper picks their own mix, so unlike a bundle
// there's no fixed catalog entry to price against -- the contents arrive from
// the client. That makes this the one place a tampered payload could try to
// invent a cheap "box", so everything is re-validated here against
// products.json and the shop's own customBox rules:
//   - the feature must actually be configured,
//   - every chosen id must be a real product,
//   - every chosen product must be in an eligible category,
//   - the count must sit within the configured min/max,
//   - the price is recomputed from the real product prices, never trusted.
// Any failure throws, which the caller turns into a 400 -- fail closed.
const CUSTOM_BOX_ID = "custom-box";

function resolveCustomBoxCents(catalog, productIds, live, rawChoices) {
  const cfg = (catalog.shop && catalog.shop.customBox) || null;
  if (!cfg) {
    throw new ClientError("Custom boxes are not enabled.", 400, {
      errorCode: "custom_box_disabled"
    });
  }
  if (!Array.isArray(productIds) || !productIds.length) {
    throw new ClientError("Custom box is empty.", 400, { errorCode: "custom_box_empty" });
  }

  const minItems = Number.isFinite(cfg.minItems) ? cfg.minItems : 1;
  const maxItems = Number.isFinite(cfg.maxItems) ? cfg.maxItems : 12;
  if (productIds.length < minItems || productIds.length > maxItems) {
    throw new ClientError(
      `A custom box must contain between ${minItems} and ${maxItems} items.`,
      400,
      {
        errorCode: "custom_box_count",
        errorParams: { min: String(minItems), max: String(maxItems) }
      }
    );
  }

  const eligible = Array.isArray(cfg.eligibleCategories) ? cfg.eligibleCategories : null;
  const productMap = productMapOf(catalog);

  const products = [];
  for (const rawId of productIds) {
    const p = productMap.get(String(rawId));
    if (!p || typeof p.price !== "number") {
      throw new ClientError(`Product not found in box: ${rawId}`, 400, {
        errorCode: "custom_box_product_not_found",
        errorParams: { item: String(rawId) }
      });
    }
    // Coming soon, `inStock === false` or a tracked stock of 0: the same
    // three fields the shop hides a product behind, so a stale builder or an
    // edited payload cannot put an unsellable product in a box.
    const unavailable = unavailableReasonOf(p, live);
    if (unavailable) {
      throw new ClientError(`${unavailable}: ${p.name || rawId}`, 400, {
        ...unavailableDetails({
          id: CUSTOM_BOX_ID,
          reason: "member_unavailable",
          member: String(rawId)
        }),
        errorCode: unavailable === "Not available yet" ? "item_coming_soon" : "item_sold_out",
        errorParams: { item: String(p.name || rawId) }
      });
    }
    if (eligible && eligible.indexOf(p.category) === -1) {
      throw new ClientError(`Not eligible for a custom box: ${rawId}`, 400, {
        errorCode: "custom_box_not_eligible",
        errorParams: { item: String(rawId) }
      });
    }
    products.push(p);
  }

  // Resolve variant choices against the catalog so priceDelta is always
  // derived server-side and never trusted from client payloads.
  const choiceMapInput = Array.isArray(rawChoices)
    ? Object.fromEntries(
        rawChoices
          .filter((c) => c && typeof c.productId === "string" && typeof c.label === "string")
          .map((c) => [c.productId, c.label])
      )
    : rawChoices;
  const resolvedChoices = resolveBoxVariantChoices(catalog, productIds, choiceMapInput);
  const deltaById = new Map(resolvedChoices.map((c) => [c.productId, Number(c.priceDelta) || 0]));

  let fullPrice = 0;
  for (const p of products) {
    const delta = deltaById.get(String(p.id)) || 0;
    fullPrice += Math.max(0, p.price + delta);
  }
  fullPrice = Math.max(0, fullPrice);

  const pct = Number.isFinite(cfg.discountPercent) ? cfg.discountPercent : 0;
  // Clamp the discount defensively: a mis-typed 500 in the CMS shouldn't be
  // able to produce a negative line total.
  const safePct = Math.min(Math.max(pct, 0), 90);
  return Math.round(fullPrice * (1 - safePct / 100) * 100);
}

// Free-shipping threshold, in cents, straight from the catalog the site is
// already rendering from (products.json shop.freeShippingThreshold, editable
// in the CMS). Keeping this out of a constant is the whole point: the
// announcement bar, the product cards and the cart drawer all read that
// value, so hardcoding it here means changing it in the CMS updates every
// promise on the site while Stripe quietly keeps billing at the old number.
//
// Semantics match the client (assets/js/cart.js freeShipThreshold() and
// main.js's announcement bar):
//   missing / non-numeric -> DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS
//   <= 0                  -> free shipping disabled (admin/config.yml:
//                            "Set to 0 to disable"), flat rate always applies
const DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS = 4000; // $40.00

function resolveFreeShippingThresholdCents(catalog) {
  const raw = catalog && catalog.shop ? catalog.shop.freeShippingThreshold : undefined;
  if (raw === null || raw === undefined || raw === "") {
    return DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS;
  }
  const dollars = Number(raw);
  if (!Number.isFinite(dollars)) return DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS;
  if (dollars <= 0) return 0; // promise switched off
  return Math.round(dollars * 100);
}

/**
 * Price and validate every cart line against the catalog -- the ONE place
 * the shop turns `{id, qty, variant}` into a Stripe line item. handleCheckout
 * calls it to build the session; priceCart() below calls it so the promo-code
 * preview (routes/promo-preview.js) estimates a discount over exactly the
 * amounts Stripe will be sent, never a second implementation of them.
 *
 * Throws ClientError for anything that cannot be sold (unknown product,
 * sold out, bad gift-set choice, bad recipient email). `metadata` is written
 * to as a side effect (gift-card groups, custom-box contents, gift-set
 * choices) exactly as it always was; pass a throwaway object when only the
 * prices matter.
 *
 * @returns {{lineItems: object[], retentionProductIds: string[],
 *   retentionCategories: string[], recoveryCart: string}}
 */
function buildLineItems(catalog, items, allocation, env, metadata, availability) {
  let giftLineIndex = 0;

  let boxLineIndex = 0;
  let bundleLineIndex = 0;
  const boxProductMap = productMapOf(catalog);

  const volumeRules = getVolumePricingRules(catalog);
  const ruleCounts = new Map();
  for (const rule of volumeRules) {
    // Count the units that will actually be sold, not the units asked
    // for: tracked `stock` caps each line (allocateStock), and a tier
    // unlocked by units that never ship is a discount on nothing.
    const count = items.reduce((sum, item, idx) => {
      if (itemMatchesVolumeRule(item, rule, catalog)) {
        return sum + allocation[idx].qty;
      }
      return sum;
    }, 0);
    ruleCounts.set(rule.id || rule.name || rule.category, count);
  }

  // What the retention layer needs off this order, collected as the line
  // items are validated so it costs nothing extra: the ids and categories
  // of what was bought. The webhook copies these into `order_signals` and
  // they decide which "how to use your …" copy gets sent and whether the
  // review ask waits 7 days or 12. Ids only -- no names, no quantities, no
  // prices; Stripe metadata is world-readable in the Dashboard.
  const retentionProductIds = [];
  const retentionCategories = [];
  const recoveryTokens = [];

  const lineItems = items.map((item, lineIndex) => {
    if (!item || typeof item.id !== "string" || !item.id.trim()) {
      throw new ClientError("Invalid cart item.", 400, { errorCode: "invalid_cart_item" });
    }
    const allocated = allocation[lineIndex];
    // Custom boxes have no catalog entry of their own -- priced and
    // validated entirely from their contents. Handled before findEntry(),
    // which would (correctly) fail to find "custom-box" in the catalog.
    if (item.id === CUSTOM_BOX_ID) {
      const ids = Array.isArray(item.boxProductIds) ? item.boxProductIds : [];
      const unitAmount = resolveCustomBoxCents(catalog, ids, availability, item.bundleVariants);
      const boxChoices = resolveBoxVariantChoices(catalog, ids, item.bundleVariants);
      // Boxes are capped by their scarcest tracked content, after the
      // lines before this one took their share (allocateStock). Nothing
      // left for even one box is refused by the member that ran out.
      const boxQty = allocated.qty;
      if (boxQty <= 0) {
        const ran = boxProductMap.get(String(allocated.exhausted)) || {};
        throw new ClientError(`Sold out: ${ran.name || allocated.exhausted}`, 400, {
          ...unavailableDetails({
            id: CUSTOM_BOX_ID,
            reason: "member_unavailable",
            member: String(allocated.exhausted)
          }),
          errorCode: "item_sold_out",
          errorParams: { item: String(ran.name || allocated.exhausted) }
        });
      }
      const contents = ids.map((id) => (boxProductMap.get(String(id)) || {}).name || id).join(", ");
      for (const id of ids) {
        const boxed = boxProductMap.get(String(id));
        if (!boxed) continue;
        retentionProductIds.push(boxed.id || String(id));
        if (boxed.category) retentionCategories.push(boxed.category);
      }
      boxLineIndex += 1;
      // Record the exact contents so the packing slip / fulfilment side
      // knows what actually goes in the box.
      metadata[`custom_box_${boxLineIndex}`] = truncate(contents, MAX_GIFT_TEXT_LEN);
      /* The scent/size picked for each member, in the gift-set format
         (`gift_set_N`). A key of its own, not appended to the contents:
         order-digest.js splits `custom_box_N` on commas into product names,
         and a "(Lavender)" suffix would stop those names resolving. */
      const choiceText = boxChoices
        .map((c) => `${c.productName} — ${c.variantName}: ${c.label}`)
        .join(" · ");
      if (choiceText) {
        metadata[`custom_box_${boxLineIndex}_choices`] = truncate(choiceText, MAX_GIFT_TEXT_LEN);
      }
      const boxChoiceMap = new Map(boxChoices.map((c) => [c.productId, c.label]));
      const boxPairs = ids
        .map(
          (pid) =>
            `${encodeURIComponent(String(pid))}=${encodeURIComponent(boxChoiceMap.get(String(pid)) || "")}`
        )
        .join("|");
      const boxBundleVariants = boxChoices.length
        ? Object.fromEntries(
            boxChoices.map((c) => [c.productId, c.label]).sort(([a], [b]) => a.localeCompare(b))
          )
        : null;
      const boxIds = ids.map((pid) => String(pid));
      recoveryTokens.push(`${CUSTOM_BOX_ID}:${boxQty}:~${boxPairs}`);
      return {
        name: `Build-Your-Own Box (${ids.length} items)`,
        image: null,
        description: [contents, choiceText].filter(Boolean).join(" | ") || null,
        unitAmount,
        qty: boxQty,
        isGiftCard: false,
        // A box only ever holds physical apothecary goods (the builder
        // excludes apparel and gift cards), so the general goods code is
        // always right here -- no need to inspect its contents.
        taxCode: TAX_CODE_GOODS,
        productId: CUSTOM_BOX_ID,
        variant: "",
        kind: "custom-box",
        boxProductIds: boxIds,
        ...(boxBundleVariants ? { bundleVariants: boxBundleVariants } : {})
      };
    }

    const entry = findEntry(catalog, String(item.id));
    if (!entry) {
      throw new ClientError(`Product not found: ${item.id}`, 400, {
        errorCode: "product_not_found",
        errorParams: { item: String(item.id) }
      });
    }

    // Availability, from the same catalog fields the shop pages render
    // from. A "Coming Soon" card has no working buy button and a sold-out
    // product isn't offered at all, so an order for one can only come
    // from a stale cart or an edited payload -- and taking the money for
    // something that cannot ship is worse than losing the sale.
    if (entry.comingSoon) {
      throw new ClientError(`Not available yet: ${entry.name || item.id}`, 400, {
        ...unavailableDetails({ id: String(item.id), reason: "coming_soon" }),
        errorCode: "item_coming_soon",
        errorParams: { item: String(entry.name || item.id) }
      });
    }
    if (entry.inStock === false) {
      throw new ClientError(`Sold out: ${entry.name || item.id}`, 400, {
        ...unavailableDetails({ id: String(item.id), reason: "sold_out" }),
        errorCode: "item_sold_out",
        errorParams: { item: String(entry.name || item.id) }
      });
    }

    const isGiftCard = entry.id === GIFT_CARD_ID;
    // A workshop ticket (workers/state/tickets.js): priced and counted like a
    // product, but nothing ships -- see physicalSubtotalCents below.
    const isTicket = entry.isTicket === true;
    const isBundle = !isGiftCard && bundleMapOf(catalog).has(entry.id);
    // A set is only as available as its members: a sold-out or
    // coming-soon member refuses the whole set, exactly as it would be
    // refused on its own line.
    if (isBundle) assertBundleMembersAvailable(catalog, entry, item.id, availability);
    // A chosen option that exists but is sold out. resolveUnitAmountCents
    // refuses it too, with the same "not purchasable" answer an unknown
    // label gets -- that text is kept (cart.js and the challenger suites
    // quote it); the structured field is what names the option, so the
    // drawer can drop exactly that line and say why.
    if (!isGiftCard && !isBundle) {
      const chosen = findVariantOption(entry, item.variant);
      if (chosen && chosen.soldOut) {
        throw new ClientError(`Product not purchasable: ${item.id}`, 400, {
          ...unavailableDetails({
            id: String(item.id),
            variant: chosen.label,
            reason: "sold_out"
          }),
          errorCode: "product_not_purchasable",
          errorParams: { item: String(item.id) }
        });
      }
    }
    // Throws a ClientError (-> 400 with the message) when a gift set
    // arrives with a missing, unknown or sold-out member choice.
    const bundleChoices = isBundle
      ? resolveBundleVariantChoices(catalog, entry, item.bundleVariants, String(item.id))
      : [];
    const unitAmount = isGiftCard
      ? resolveGiftCardAmountCents(item.variant)
      : resolveUnitAmountCents(catalog, entry, item.variant, isBundle, ruleCounts, bundleChoices);
    if (unitAmount === null || unitAmount < 0) {
      throw new ClientError(`Product not purchasable: ${item.id}`, 400, {
        errorCode: "product_not_purchasable",
        errorParams: { item: String(item.id) }
      });
    }

    // `stock` is the on-hand count the CMS tracks (null/absent = not
    // tracked, e.g. made to order). Where it IS tracked, 0 means there is
    // nothing to sell at all, and otherwise it caps the quantity --
    // allocateStock() / allocation[idx].qty is the same cap the volume-price
    // tiers counted with above, so a tier can never be unlocked by units that
    // will not ship.
    // The count is the chosen size's own where sizes are counted
    // separately (workers/state/stock-units.js), and the refusal then names
    // that size so the drawer drops exactly that line.
    const staticUnit = isGiftCard ? null : unitFor(entry, item.variant);
    /* The ledger's count wins where it has one: a product the CMS has at 0 may
       have been restocked since in /admin's Live Inventory (2026-12-11). */
    const counted = staticUnit && availability instanceof Map && availability.has(staticUnit.id);
    if (staticUnit && !counted && staticUnit.stock <= 0) {
      throw new ClientError(`Sold out: ${staticUnit.name || item.id}`, 400, {
        ...unavailableDetails(
          Object.assign(
            { id: String(item.id), reason: "sold_out" },
            staticUnit.label ? { variant: staticUnit.label } : {}
          )
        ),
        errorCode: "item_sold_out",
        errorParams: { item: String(staticUnit.name || item.id) }
      });
    }
    // What is left of a tracked count after the lines before this one:
    // a second line of the same product (another size, say) that finds
    // nothing left is refused like any other sold-out line, so the
    // drawer drops that line and the rest of the order still goes through.
    const qty = allocated.qty;
    if (qty <= 0) {
      const chosenOpt = !isGiftCard && !isBundle ? findVariantOption(entry, item.variant) : null;
      throw new ClientError(
        `Sold out: ${(staticUnit && staticUnit.name) || entry.name || item.id}`,
        400,
        {
          ...unavailableDetails(
            Object.assign(
              { id: String(item.id), reason: "sold_out" },
              chosenOpt ? { variant: chosenOpt.label } : {}
            )
          ),
          errorCode: "item_sold_out",
          errorParams: { item: String(entry.name || item.id) }
        }
      );
    }

    // The variant in the line name comes from the catalog option that was
    // matched server-side, never from item.variant -- otherwise a client
    // could put arbitrary text (or a size it isn't buying) on the Stripe
    // receipt and the packing slip derived from it.
    const variantOption = !isGiftCard && !isBundle ? findVariantOption(entry, item.variant) : null;
    const name =
      entry.name +
      (isGiftCard
        ? ` ($${(unitAmount / 100).toFixed(2)})`
        : variantOption
          ? ` (${variantOption.label})`
          : "");
    const image =
      entry.image && env.SITE_ORIGIN
        ? `${env.SITE_ORIGIN}/${String(entry.image).replace(/^\/+/, "")}`
        : null;

    /* What was actually chosen inside a gift set, in the catalog's own
       words. It goes on the Stripe line item description (so it is on
       the receipt and on anything generated from the session) AND in
       session metadata, because a set is one line and the size/scent
       would otherwise exist nowhere on the order. */
    let description = null;
    if (isBundle && bundleChoices.length) {
      description = bundleChoices
        .map((c) => `${c.productName} — ${c.variantName}: ${c.label}`)
        .join(" · ");
      bundleLineIndex += 1;
      metadata[`gift_set_${bundleLineIndex}`] = truncate(
        `${entry.name}: ${description}`,
        MAX_GIFT_TEXT_LEN
      );
    }

    // Gift-card recipient/sender/message never affect price -- they're
    // pure metadata, attached at the session level (indexed so multiple
    // gift cards in one order don't collide).
    // One metadata GROUP per gift-card line, carrying its quantity --
    // not one group per unit. Stripe caps a session at 50 metadata keys,
    // so the old per-unit expansion meant a 10-card order silently lost
    // the cards past the cap: keys were dropped, the webhook never saw
    // them, and the buyer paid for codes that were never minted. The
    // webhook (routes/stripe-webhook.js) now expands `_qty` itself when it
    // derives codes. A single card still writes exactly the keys it
    // always did, so nothing about the one-card case changes.
    if (isGiftCard) {
      giftLineIndex += 1;
      const prefix = `gift_card_${giftLineIndex}`;
      // amount_cents is what stripe-webhook reads to know how much to put on
      // the code it emails -- set server-side from clamped unitAmount.
      metadata[`${prefix}_amount_cents`] = String(unitAmount);
      if (qty > 1) metadata[`${prefix}_qty`] = String(qty);
      // Validate recipient email when supplied; if omitted (e.g., direct API
      // or self-purchase), stripe-webhook.js falls back to the Stripe buyer's
      // checkout email so a paid card is never silently dropped.
      if (item.giftRecipientEmail !== undefined && String(item.giftRecipientEmail).trim() !== "") {
        metadata[`${prefix}_recipient`] = truncate(
          validateGiftRecipientEmail(item.giftRecipientEmail),
          MAX_GIFT_TEXT_LEN
        );
      }
      if (item.giftSenderName) {
        const sender = stripControlChars(item.giftSenderName);
        if (sender) metadata[`${prefix}_sender`] = truncate(sender, MAX_GIFT_TEXT_LEN);
      }
      if (item.giftMessage) {
        const giftNote = stripControlChars(item.giftMessage);
        if (giftNote) metadata[`${prefix}_message`] = truncate(giftNote, MAX_GIFT_TEXT_LEN);
      }
      const rawDeliverOn =
        item.giftDeliverOn !== undefined ? item.giftDeliverOn : item.gift_deliver_on;
      if (
        rawDeliverOn !== undefined &&
        rawDeliverOn !== null &&
        String(rawDeliverOn).trim() !== ""
      ) {
        const deliverCheck = validateGiftCardDeliverOn(rawDeliverOn);
        if (!deliverCheck || !deliverCheck.valid) {
          throw new ClientError(
            (deliverCheck && deliverCheck.error) || "Invalid gift card send date.",
            400
          );
        }
        // Only write deliver_on metadata when a future date was selected so
        // immediate gift cards do not consume an extra Stripe metadata key.
        if (deliverCheck.isFuture) {
          metadata[`${prefix}_deliver_on`] = deliverCheck.deliverOn;
        }
      }
    }

    // Bundles have no category of their own, but every current bundle is
    // a mix of apothecary goods, so general tangible goods is correct for
    // them too. Only apparel and gift cards need to differ.
    const taxCode = isGiftCard
      ? TAX_CODE_GIFT_CARD
      : isTicket
        ? TAX_CODE_NONTAXABLE
        : entry.category === "apparel"
          ? TAX_CODE_APPAREL
          : TAX_CODE_GOODS;

    // A ticket is not a product to ask "how are you liking it?" about, and
    // has no usage guide: it stays out of the retention signals.
    if (!isTicket) {
      retentionProductIds.push(entry.id);
      if (entry.category) retentionCategories.push(entry.category);
    }

    if (!isGiftCard && !isTicket) {
      if (isBundle) {
        if (bundleChoices.length) {
          const bundlePairs = bundleChoices
            .map((c) => `${encodeURIComponent(c.productId)}=${encodeURIComponent(c.label)}`)
            .join("|");
          recoveryTokens.push(`${entry.id}:${qty}:~${bundlePairs}`);
        } else {
          recoveryTokens.push(`${entry.id}:${qty}`);
        }
      } else if (variantOption && variantOption.label) {
        recoveryTokens.push(`${entry.id}:${qty}:${variantOption.label}`);
      } else {
        recoveryTokens.push(`${entry.id}:${qty}`);
      }
    }

    /* What the order history needs to put this line back in the cart
       (routes/orders.js, assets/js/orders.js): the catalog id, the
       option that was matched server-side, per-member choices for gift
       sets, and what kind of line it is. */
    const kind = isGiftCard
      ? "gift-card"
      : isTicket
        ? "ticket"
        : isBundle
          ? bundleChoices.length
            ? "gift-set"
            : "bundle"
          : "product";
    const bundleVariants =
      isBundle && bundleChoices.length
        ? Object.fromEntries(
            bundleChoices.map((c) => [c.productId, c.label]).sort(([a], [b]) => a.localeCompare(b))
          )
        : null;
    return {
      name,
      image,
      description,
      unitAmount,
      qty,
      isGiftCard,
      isTicket,
      taxCode,
      productId: String(entry.id),
      variant: variantOption ? variantOption.label : "",
      kind,
      ...(bundleVariants ? { bundleVariants } : {})
    };
  });
  return {
    lineItems,
    retentionProductIds,
    retentionCategories,
    recoveryCart: recoveryTokens.join(",")
  };
}

/**
 * Did Stripe refuse the session because of the promotion code attached to
 * it? Stripe names the offending parameter when it can; the message is the
 * fallback for the restriction errors that carry no `param`.
 */
function isPromoRefusal(stripeError) {
  if (!stripeError || typeof stripeError !== "object") return false;
  const param = String(stripeError.param || "");
  if (param.startsWith("discounts")) return true;
  return /promotion[_ ]code|coupon/i.test(String(stripeError.message || ""));
}

/**
 * The priced lines and goods subtotal for a cart, with no session and no
 * side effects -- what the promo-code preview discounts against. Same
 * validation as checkout, so an unsellable cart throws the same ClientError
 * checkout would answer with.
 *
 * @param {object} catalog        products.json, sale-adjusted (loadCatalog)
 * @param {object[]} items        the cart's `{id, qty, variant, ...}` lines
 * @param {Map<string, number>} [availability] live counts (routes/inventory.js);
 *   omitted, the catalog's own `stock` caps each line
 * @returns {{lineItems: object[], subtotalCents: number}}
 */
export function priceCart(catalog, items, availability) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ClientError("Cart is empty or invalid.", 400, { errorCode: "cart_empty" });
  }
  if (items.length > MAX_LINE_ITEMS) {
    throw new ClientError("Too many line items.", 400, { errorCode: "cart_too_many_items" });
  }
  const allocation = allocateStock(
    items,
    catalog,
    availability instanceof Map ? availability : null
  );
  const { lineItems } = buildLineItems(catalog, items, allocation, {}, {}, availability);
  return {
    lineItems,
    subtotalCents: lineItems.reduce((sum, li) => sum + li.unitAmount * li.qty, 0)
  };
}

/**
 * Which route is this? Accepts both the path Netlify's `/api/*` proxy forwards
 * (`/checkout`, because `:splat` drops the prefix) and the full `/api/checkout`
 * a Cloudflare route on the apex domain would deliver -- see the file header.
 * A trailing slash is ignored; anything else is not a route.
 */
export function routeOf(pathname) {
  let path = String(pathname || "").replace(/\/+$/, "");
  if (path === "/api" || path.startsWith("/api/")) path = path.slice(4);
  if (path === "") path = "/checkout"; // the bare proxy target, historically
  return path;
}

const ROUTES = {
  "/express-checkout": (request, env, origin, ctx) =>
    handleExpressCheckout(request, env, ctx, origin),
  "/gift-card-balance": handleGiftCardBalance,
  // "Does this code work, and for how much?" (routes/promo-preview.js). The
  // pricer is handed in rather than imported there, so the route file and
  // this one never import each other.
  "/promo-preview": (request, env, origin, ctx) =>
    handlePromoPreview(request, env, origin, ctx, {
      loadCatalog,
      priceCart,
      availabilityForCheckout,
      resolveGiftWrap
    }),
  "/stripe-webhook": handleStripeWebhook,
  // The market register (routes/square-webhook.js): a Square sale counts the
  // same inventory ledger down, a full refund puts it back. Server-to-server,
  // authenticated by Square's signature like the Stripe route above; answers
  // 404 until SQUARE_WEBHOOK_SIGNATURE_KEY is set.
  "/square-webhook": handleSquareWebhook,
  "/order-status": handleOrderStatus,
  "/order-summary": handleOrderSummary,
  "/restock": handleRestock,
  "/contact": handleContact,
  "/review": handleReview,
  // MoCRA adverse-event intake -- the endpoint behind the /safety URL printed
  // on the packaging (routes/safety-report.js). Needs STATE_DB and answers 503
  // without it: a reaction report received into nowhere is the one outcome
  // that page must never produce.
  "/safety-report": handleSafetyReport,
  "/gift-note": handleGiftNote,
  "/gift-receipt": handleGiftReceipt,
  // Live stock for tracked products (routes/inventory.js). GET, like the
  // gift note; the shop reads it once per page load and falls back to the
  // static catalog when it does not answer.
  "/inventory": handleInventory,
  "/market-alerts": handleMarketAlerts,
  // Retention (workers/routes/retention.js). Every one of these needs STATE_DB
  // and answers 503 without it rather than pretending to have stored anything.
  "/unsubscribe": handleUnsubscribe,
  "/newsletter-signup": handleNewsletterSignup,
  "/kit-webhook": handleKitWebhook,
  "/welcome-code": handleWelcomeCode,
  "/birthday-club": handleBirthdayClub,
  // The link a member's "change my birthday" email carries. GET renders a
  // button (below); the POST it submits applies the new date.
  "/birthday-club/confirm": handleBirthdayConfirm,
  "/loyalty-balance": handleLoyaltyBalance,
  "/loyalty/redeem": handleLoyaltyRedeem,
  "/referral": handleReferralIssue,
  // The passwordless order history (routes/orders.js). Same STATE_DB +
  // MAGIC_LINK_SECRET requirement as the retention routes, same 503 without.
  "/orders/request-link": handleOrdersRequestLink,
  "/orders/request-code": handleOrdersRequestCode,
  "/orders/verify-code": handleOrdersVerifyCode,
  "/orders": handleOrdersList,
  "/orders/email-preferences": handleOrdersEmailPreferences,
  "/orders/claims": handleOrderClaim,
  "/orders/change-request": handleOrderChangeRequest,
  "/orders/gift-card-resend": handleGiftCardResend,
  "/orders/gift-card-update": handleGiftCardUpdate,
  // All fulfilment routes are listed here even though several are GET-only
  // (and /fulfillment/inventory handles both GET and POST) and are dispatched
  // by their own branches below. The router's `known` check is
  // `Object.hasOwn(ROUTES, route)`, so a route missing from this table 404s
  // before any method branch runs -- which is exactly what happened to
  // /unfulfilled-orders between 2026-09-15 and 2026-09-16: the handler
  // existed, the GET branch existed, and the dashboard still got a 404,
  // because the unit tests called the handler directly and never went
  // through the router. scripts/worker-http.test.js now drives fetch().
  "/unfulfilled-orders": handleUnfulfilledOrders,
  "/fulfillment/orders": handleUnfulfilledOrders,
  "/fulfillment/inventory": handleFulfillmentInventorySet,
  "/fulfillment/change-request": handleResolveChangeRequest,
  "/fulfill-order": handleFulfillOrder,
  // Observability & live edge feeds
  "/health": handleHealth,
  "/client-report": handleClientReport,
  "/catalog.json": (request, env, origin, ctx) =>
    handleCatalogJson(request, env, origin, ctx, { loadCatalog }),
  "/merchant-feed.xml": (request, env, origin, ctx) =>
    handleMerchantFeed(request, env, origin, ctx, { loadCatalog })
};

/**
 * Session creation per client per minute. Every other public route already
 * runs through checkRateLimit; this one -- the only route that creates
 * Stripe objects (a Customer, a Coupon, a Session) on every call -- did not
 * (2026-09-09 audit). An honest shopper clicks Checkout a handful of times in
 * a minute at the very most; a loop hitting it costs Stripe API quota and
 * clutters the account for free. Fails OPEN like order-status: a limiter
 * that cannot count must not take checkout offline.
 */
export const CHECKOUT_RATE_LIMIT = { limit: 12, period: 60 };

/** How long an unpaid Checkout Session stays payable. Stripe's minimum is 30 minutes. */
export const SESSION_EXPIRES_SECONDS = 31 * 60;

/* How many earlier sessions one checkout will expire to get a card's money
   back. One is the real case (Back from Stripe, then Checkout again); the
   cap keeps a card with many abandoned tabs from turning one request into a
   long run of Stripe calls. */
const MAX_HOLDS_RECLAIMED = 3;

/**
 * The Checkout Session ids a request says its own browser started earlier
 * (`priorSessions`). Shape-checked and capped; anything else is dropped.
 * @param {*} body
 * @return {!Set<string>}
 */
function priorSessionIds(body) {
  const raw = body && (body.priorSessions || body.prior_sessions);
  const ids = new Set();
  if (!Array.isArray(raw)) return ids;
  for (const id of raw.slice(0, MAX_HOLDS_RECLAIMED)) {
    if (typeof id === "string" && /^(cs|pi)_[A-Za-z0-9_]{6,255}$/.test(id)) ids.add(id);
  }
  return ids;
}

/**
 * Give a gift card back the money its earlier, UNPAID checkouts are holding.
 *
 * The order is what keeps this from being a double spend: the earlier
 * session is expired at Stripe FIRST, and its hold is released only when
 * Stripe confirms the expiry. An expired session cannot be paid, so the money
 * it held is free. A session Stripe refuses to expire -- it has been paid, or
 * Stripe cannot be reached -- keeps its hold, and this checkout gets whatever
 * is left, exactly as before.
 *
 * Holding the code is NOT enough. Only a session this same browser started
 * is touched: the caller has to present that session's id, which Stripe
 * mints and only the browser that was sent to it knows. Without that, anyone
 * who had the code could end another shopper's checkout mid-payment and take
 * the balance from under them. The `checkout.session.expired` webhook that
 * follows finds the hold already released (a no-op) and releases that
 * session's inventory holds as usual.
 *
 * @param {!Set<string>} ownSessionIds session ids the caller proved it knows
 * @returns {Promise<number>} the card's spendable balance afterwards
 */
async function reclaimUnpaidHolds(env, ledger, availableCents, ownSessionIds) {
  if (!ownSessionIds || ownSessionIds.size === 0) return availableCents;
  let holds;
  try {
    holds = (await ledger.activeHolds()).filter((hold) => ownSessionIds.has(hold.sessionId));
  } catch (err) {
    console.error("checkout: could not list a gift card's open holds:", err);
    return availableCents;
  }
  let reclaimed = false;
  for (const hold of holds.slice(0, MAX_HOLDS_RECLAIMED)) {
    let expired = false;
    try {
      expired = hold.sessionId.startsWith("pi_")
        ? await cancelPaymentIntent(env, hold.sessionId)
        : await expireSession(env, hold.sessionId);
    } catch (err) {
      console.error(`checkout: expiring superseded session ${hold.sessionId} threw:`, err);
    }
    if (!expired) continue;
    try {
      const result = await ledger.release({ sessionId: hold.sessionId, reason: "superseded" });
      if (result && result.released) reclaimed = true;
    } catch (err) {
      // The session is expired, so the webhook (or the ledger's own alarm)
      // still lets the money go; this checkout just does not get it.
      console.error(`checkout: releasing superseded hold ${hold.sessionId} threw:`, err);
    }
    if (env && env.STATE_DB) {
      try {
        await releasePromoRedemption(env.STATE_DB, hold.sessionId);
      } catch (err) {
        console.error(`checkout: releasing superseded D1 promo hold ${hold.sessionId} threw:`, err);
      }
    }
  }
  if (!reclaimed) return availableCents;
  const after = await ledger.getBalance();
  return after && after.issued ? after.balanceCents : availableCents;
}

function reclaimSigningSecret(env) {
  if (!env) return "";
  for (const candidate of [
    env.STRIPE_WEBHOOK_SECRET,
    env.MAGIC_LINK_SECRET,
    env.STRIPE_SECRET_KEY
  ]) {
    if (isUsableSecret(candidate)) return candidate;
  }
  return "";
}

async function signReclaimToken(env, sessionId) {
  const secret = reclaimSigningSecret(env);
  if (!secret || typeof sessionId !== "string" || !sessionId) return "";
  try {
    return bytesToHex(await hmacSha256(secret, `yl-reclaim-v1:${sessionId}`));
  } catch {
    return "";
  }
}

async function verifyReclaimToken(env, sessionId, token) {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/i.test(token)) return false;
  const expected = await signReclaimToken(env, sessionId);
  return expected.length === 64 && timingSafeEqualStrings(expected, token.toLowerCase());
}

function extractPresentedGiftCards(body) {
  const codes = new Set();
  if (!body || typeof body !== "object") return codes;
  const candidates = [];
  if (typeof body.gift_card_code === "string") candidates.push(body.gift_card_code);
  if (typeof body.giftCardCode === "string") candidates.push(body.giftCardCode);
  if (Array.isArray(body.gift_card_codes)) candidates.push(...body.gift_card_codes);
  if (Array.isArray(body.giftCardCodes)) candidates.push(...body.giftCardCodes);
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    try {
      codes.add(normalizeCode(raw));
    } catch {
      /* ignore invalid code strings */
    }
  }
  return codes;
}

function priorSessionTokensOf(body) {
  const raw = body && (body.priorSessionTokens || body.prior_session_tokens);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
}

function metadataGiftCardCodes(metadata) {
  const codes = new Set();
  if (!metadata || typeof metadata !== "object") return codes;
  if (typeof metadata.gift_card_redeemed_code === "string") {
    try {
      codes.add(normalizeCode(metadata.gift_card_redeemed_code));
    } catch {
      /* ignore */
    }
  }
  if (typeof metadata.gift_card_redemptions === "string") {
    try {
      const arr = JSON.parse(metadata.gift_card_redemptions);
      if (Array.isArray(arr)) {
        for (const r of arr) {
          if (r && typeof r.c === "string") {
            try {
              codes.add(normalizeCode(r.c));
            } catch {
              /* ignore */
            }
          }
        }
      }
    } catch {
      /* ignore malformed metadata */
    }
  }
  return codes;
}

/**
 * Releases unpaid prior checkout sessions/PaymentIntents started by this same
 * browser BEFORE `availabilityForCheckout` runs so a declined wallet retry
 * never self-locks last-in-stock items or single-use promo codes.
 * Requires either a valid HMAC `reclaimToken` matching the session ID or
 * proof of possession of a gift card held on that unpaid session.
 */
async function reclaimPriorBrowserSessions(
  env,
  ownSessionIds,
  priorSessionTokens = null,
  presentedGiftCards = null
) {
  if (!ownSessionIds || ownSessionIds.size === 0 || !env || !env.STRIPE_SECRET_KEY) return;
  const hasPresentedCards = presentedGiftCards && presentedGiftCards.size > 0;
  for (const id of ownSessionIds) {
    try {
      const tokenAuthorized = Boolean(
        priorSessionTokens && (await verifyReclaimToken(env, id, priorSessionTokens[id]))
      );
      if (!tokenAuthorized && !hasPresentedCards) continue;
      const isPi = id.startsWith("pi_");
      const obj = await stripeGet(
        env,
        isPi
          ? `/payment_intents/${encodeURIComponent(id)}`
          : `/checkout/sessions/${encodeURIComponent(id)}`
      );
      if (!obj || typeof obj !== "object") continue;
      if (!tokenAuthorized) {
        const heldCodes = metadataGiftCardCodes(obj.metadata);
        let sharesCard = false;
        for (const code of heldCodes) {
          if (presentedGiftCards.has(code)) {
            sharesCard = true;
            break;
          }
        }
        if (!sharesCard) continue;
      }
      const canCancel = isPi
        ? obj.metadata &&
          obj.metadata.yl_checkout_flow === "express" &&
          (obj.status === "requires_payment_method" ||
            obj.status === "requires_confirmation" ||
            obj.status === "requires_action")
        : obj.status === "open" && obj.payment_status === "unpaid";
      if (!canCancel) continue;
      const stopped = isPi ? await cancelPaymentIntent(env, id) : await expireSession(env, id);
      if (!stopped) continue;
      if (!isPi && obj.metadata && obj.metadata.gift_card_ephemeral_coupon_id) {
        await deleteCoupon(env, obj.metadata.gift_card_ephemeral_coupon_id).catch(() => {});
      }
      if (env.STATE_DB) {
        await releaseInventoryForSession({ id }, env, "superseded").catch(() => {});
        await releasePromoRedemption(env.STATE_DB, id).catch(() => {});
      }
      if (env.GIFT_CARD_LEDGER && obj.metadata) {
        const codes = metadataGiftCardCodes(obj.metadata);
        for (const code of codes) {
          await giftCardLedger(env, code)
            .release({ sessionId: id, reason: "superseded" })
            .catch(() => {});
        }
      }
    } catch (err) {
      console.warn(`checkout: reclaimPriorBrowserSessions skipped ${id}:`, err && err.message);
    }
  }
}

async function handleCheckout(request, env, ctx, origin) {
  {
    // `failOpen` covers a missing backend; a backend that THROWS (a Durable
    // Object reset mid-request) must fail open too, or the limiter takes
    // checkout down -- the one thing the comment above promises it never does.
    let limit = { success: true, source: "none" };
    try {
      limit = await checkRateLimit(env, `checkout:${clientIp(request)}`, {
        ...CHECKOUT_RATE_LIMIT,
        failOpen: true
      });
    } catch (err) {
      console.error("checkout rate limit unavailable, failing open:", err);
    }
    if (!limit.success) {
      return json(
        {
          error: "Too many checkout attempts. Please wait a minute and try again.",
          errorCode: "checkout_rate_limited"
        },
        429,
        origin,
        env
      );
    }
    let appliedGiftCardCouponId = null;
    let sessionCreated = false;
    try {
      const body = await readJson(request, "Checkout failed. Please try again.");
      const items = body && body.items;
      if (!Array.isArray(items) || items.length === 0) {
        return json(
          { error: "Cart is empty or invalid.", errorCode: "cart_empty" },
          400,
          origin,
          env
        );
      }
      if (items.length > MAX_LINE_ITEMS) {
        return json(
          { error: "Too many line items.", errorCode: "cart_too_many_items" },
          400,
          origin,
          env
        );
      }

      // Optional Stripe Checkout UI mode: default "hosted" (redirect URL) or
      // "embedded" (returns clientSecret for Stripe Embedded Checkout). Reject
      // any unknown uiMode with 400 so typos fail loudly instead of silently
      // falling back.
      const rawUiMode = body && body.uiMode;
      let uiMode = "hosted";
      if (rawUiMode !== undefined && rawUiMode !== null && rawUiMode !== "") {
        if (typeof rawUiMode !== "string") {
          throw new ClientError("Invalid checkout UI mode.", 400, {
            errorCode: "checkout_invalid_mode"
          });
        }
        const normalizedUiMode = rawUiMode.trim().toLowerCase();
        if (normalizedUiMode !== "hosted" && normalizedUiMode !== "embedded") {
          throw new ClientError("Unsupported checkout UI mode.", 400, {
            errorCode: "checkout_invalid_mode"
          });
        }
        uiMode = normalizedUiMode;
      }
      const isEmbedded = uiMode === "embedded";

      const catalog = await loadCatalog(env, ctx);

      const metadata = {
        yl_checkout_source: normalizeCheckoutSource(body && body.checkoutSource)
      }; // Stripe session-level metadata (gift recipient/sender/message)

      // Market pickup, validated on EVERY checkout rather than only when tax
      // is on. Claiming a pickup waives the shipping charge and (below) the
      // shipping-address form, so an unchecked label was a free-shipping
      // switch any client could flip by sending a string; and a made-up
      // market on the packing list is a physical order nobody can hand over.
      // The label is re-derived from events.json exactly as cart.js renders
      // it -- anything that doesn't match a real upcoming market is ignored
      // (ordinary shipped order) and flagged in metadata so a legitimate
      // mismatch, e.g. a market pulled from the calendar mid-session, is
      // visible in the Stripe dashboard instead of silent. A calendar that
      // won't load is treated the same way: it can't be honoured, so it
      // falls back to the shipped flow rather than trusting the client.
      const rawPickup = body && (body.pickupMarket || body.pickup_market);
      let pickupEvent = null;
      if (rawPickup && typeof rawPickup === "string") {
        try {
          pickupEvent = findPickupEvent(await loadEvents(env, ctx), rawPickup);
        } catch (e) {
          pickupEvent = null;
        }
        if (pickupEvent) {
          // Store the calendar's own label, never the client's copy of it.
          metadata.pickup_market = truncate(pickupLabelFor(pickupEvent), 250);
        } else {
          metadata.pickup_market_rejected = "true";
        }
      }
      const isPickup = Boolean(pickupEvent);

      // The language the shopper was reading the shop in, sent by cart.js from
      // the same `yl-lang` preference assets/js/translator.js writes. Without
      // it Stripe renders Checkout from Accept-Language, so someone browsing
      // the site in Japanese could land on an English payment page -- the one
      // step in the funnel where confusion costs an order. Validated against
      // the allow-list here rather than trusted: this value goes straight into
      // an outbound Stripe parameter, and `locale` is an enum Stripe rejects
      // the whole session for if it is unknown. The allow-list is our nine
      // SITE codes; STRIPE_LOCALES then maps the two that Stripe spells
      // differently (es -> es-419, pt -> pt-BR). Anything else is dropped,
      // which leaves Stripe on its default browser-locale behaviour.
      const rawLocale = body && body.locale;
      const siteLocale =
        typeof rawLocale === "string" && CHECKOUT_LOCALES.has(rawLocale.trim().toLowerCase())
          ? rawLocale.trim().toLowerCase()
          : null;
      const checkoutLocale = siteLocale ? STRIPE_LOCALES[siteLocale] || siteLocale : null;
      const rawDiscount =
        body && (body.discount_code !== undefined ? body.discount_code : body.discountCode);
      if (rawDiscount && typeof rawDiscount === "string") {
        const cleanDiscount = rawDiscount
          // eslint-disable-next-line no-control-regex
          .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
          .trim()
          .toUpperCase();
        if (cleanDiscount) {
          metadata.discount_code = truncate(cleanDiscount, 100);
        }
      }
      // What each line can actually ship, allocated across the cart in
      // order -- the ONE count both the volume tiers and the line items use.
      // The count is the inventory ledger's live one where it has it
      // (routes/inventory.js; null when the ledger cannot answer, and then
      // the catalog's own `stock` caps exactly as it did before the ledger).
      await reclaimPriorBrowserSessions(
        env,
        priorSessionIds(body),
        priorSessionTokensOf(body),
        extractPresentedGiftCards(body)
      );
      const availability = await availabilityForCheckout(env, catalog);
      const allocation = allocateStock(items, catalog, availability);
      // Products fall back to their static `stock` when the ledger cannot
      // answer; a workshop ticket does not -- refused before any session
      // exists, with nothing for the drawer to drop (routes/inventory.js).
      if (uncountedTickets(allocation, availability).length) {
        throw new ClientError(TICKETS_UNCOUNTED_MESSAGE, 503, { errorCode: "tickets_uncounted" });
      }

      const { lineItems, retentionProductIds, retentionCategories, recoveryCart } = buildLineItems(
        catalog,
        items,
        allocation,
        env,
        metadata,
        availability
      );
      if (body.exactQuantities === true) assertQuantitiesMet(items, allocation, lineItems);

      // Stripe caps a metadata VALUE at 500 characters, so these are truncated
      // rather than silently rejected. Losing the tail of a very long list only
      // costs the email a product name, never a send.
      const uniqueRetentionIds = Array.from(new Set(retentionProductIds));
      const uniqueRetentionCategories = Array.from(new Set(retentionCategories));
      if (uniqueRetentionIds.length) {
        metadata.retention_product_ids = truncate(uniqueRetentionIds.join(","), 490);
      }
      if (uniqueRetentionCategories.length) {
        metadata.retention_categories = truncate(uniqueRetentionCategories.join(","), 490);
      }
      const workshopIds = Array.from(
        new Set(
          lineItems
            .filter((li) => li.isTicket || String(li.productId || "").startsWith("ticket-"))
            .map((li) =>
              String(li.productId || "")
                .replace(/^ticket-/, "")
                .trim()
            )
            .filter(Boolean)
        )
      );
      if (workshopIds.length) {
        metadata.workshop_ids = truncate(workshopIds.join(","), 490);
      }

      let totalCents = lineItems.reduce((sum, li) => sum + li.unitAmount * li.qty, 0);

      // Flat-rate shipping, matching the site's existing "Free shipping on
      // orders over $X" promise (see the announcement bar in main.js and
      // cart.js's free-shipping progress meter, both driven by
      // products.json's shop.freeShippingThreshold -- which is why the
      // threshold is read from the same catalog here rather than hardcoded;
      // see resolveFreeShippingThresholdCents). $10 is a starting default
      // carried over from what the Etsy listings charge for apparel shipped
      // from Landrum, SC -- that one genuinely is a business constant, not
      // CMS-editable.
      // Gift cards and workshop tickets ship nothing: they never count toward
      // shipping, free shipping or the free-salve milestone, and a cart of
      // nothing else gets no address form and no shipping line.
      const physicalSubtotalCents = lineItems
        .filter((li) => !li.isGiftCard && !li.isTicket)
        .reduce((sum, li) => sum + li.unitAmount * li.qty, 0);
      const hasPhysicalItems = physicalSubtotalCents > 0;
      // A pick-up needs something to hand over. Left on a cart of gift cards
      // or tickets, the market made the order read as "packed and waiting at
      // our table" on the confirmation and status pages.
      if (!hasPhysicalItems) delete metadata.pickup_market;
      const freeShippingThresholdCents = resolveFreeShippingThresholdCents(catalog);
      const flatShippingRateCents = 1000; // $10.00
      // A threshold of 0 means the promise is off entirely, so nothing ever
      // qualifies -- not even a huge order.
      const qualifiesForFreeShipping =
        freeShippingThresholdCents > 0 && physicalSubtotalCents >= freeShippingThresholdCents;
      const shippingCents =
        hasPhysicalItems && !isPickup && !qualifiesForFreeShipping ? flatShippingRateCents : 0;

      // The cart drawer promises a free pocket salve at this milestone, so
      // the order has to actually contain one. A metadata flag alone left the
      // gift invisible on Stripe's receipt, on the packing slip generated
      // from the session, and to anyone picking the order -- a promise the
      // shopper saw and nobody downstream did. A $0 line item makes it part
      // of the order proper. No tax code: a promotional $0 line has no
      // taxable value, and taxing zero is still zero.
      applyFreeGift(body, catalog, physicalSubtotalCents, metadata, lineItems, availability);

      // Applied AFTER physicalSubtotalCents, free-shipping, and free-gift
      // thresholds so add-on gift wrap fees never distort merchandise rewards.
      totalCents += applyGiftOptions(body, hasPhysicalItems, catalog, metadata, lineItems, true);

      const taxEnabled = await isTaxEnabled(env, ctx);

      const params = new URLSearchParams();
      params.append("mode", "payment");
      // No explicit payment_method_types list. Sending one PINS the session
      // to exactly those methods, which quietly overrode the account's own
      // Payment methods settings: turning on Klarna/Affirm/Amazon Pay (or
      // having Stripe enable a new wallet) in the Dashboard did nothing here,
      // and a method that later needs disabling for risk reasons could not be
      // switched off without a redeploy. Omitting it lets Stripe offer
      // whatever the Dashboard has enabled and the buyer's device supports --
      // Apple Pay, Google Pay, Link and Cash App Pay included. 3-D Secure
      // stays "automatic": Stripe steps up only when the issuer or the risk
      // signals call for it.
      params.append("payment_method_options[card][request_three_d_secure]", "automatic");
      if (isEmbedded) {
        params.append("ui_mode", "embedded");
        params.append(
          "return_url",
          `${env.SITE_ORIGIN}/thank-you.html?session_id={CHECKOUT_SESSION_ID}`
        );
      } else {
        // amount/currency on the success URL are ONLY for a best-effort
        // client-side analytics ping on thank-you.html -- never treat this
        // redirect as proof of payment. Real fulfillment must come from a
        // Stripe webhook (checkout.session.completed), which is the only
        // reliable signal a browser redirect can't fake or lose on a dropped
        // connection. See docs/STRIPE-MIGRATION.md step 6.
        params.append(
          "success_url",
          `${env.SITE_ORIGIN}/thank-you.html?session_id={CHECKOUT_SESSION_ID}&amount=${((totalCents + shippingCents) / 100).toFixed(2)}&currency=usd`
        );
        params.append("cancel_url", `${env.SITE_ORIGIN}/shop.html`);
      }

      // ---- Abandoned-checkout recovery -----------------------------------
      // Stripe's hosted recovery link clones line items and metadata onto a
      // brand-new Checkout Session up to 30 days later, bypassing /api/checkout.
      // Only enable it for hosted sessions when the cart has no tracked
      // inventory holds, no workshop tickets, no local market pickup, and no
      // gift card purchase or redemption — otherwise a recovered session could
      // oversell stock, claim expired pickups/workshops, or carry stale
      // gift-card metadata. (Stripe rejects after_expiration.recovery on
      // embedded sessions.)
      const cartHasGiftCardLine = lineItems.some((li) => li.isGiftCard);
      const cartHasTicketLine = lineItems.some((li) => li.isTicket);
      const checkoutHolds = holdsFromAllocation(items, allocation, CUSTOM_BOX_ID);
      const rawGiftCardListPrecheck = (() => {
        if (!body || typeof body !== "object") return [];
        const arr = Array.isArray(body.giftCardCodes)
          ? body.giftCardCodes
          : Array.isArray(body.gift_card_codes)
            ? body.gift_card_codes
            : null;
        if (arr) {
          return arr.filter((c) => typeof c === "string" && c.trim().length > 0);
        }
        const single = body.giftCardCode || body.gift_card_code;
        return typeof single === "string" && single.trim().length > 0 ? [single] : [];
      })();
      const allowHostedRecovery =
        !isEmbedded &&
        !checkoutHolds.length &&
        !cartHasTicketLine &&
        !isPickup &&
        !cartHasGiftCardLine &&
        rawGiftCardListPrecheck.length === 0;
      if (allowHostedRecovery) {
        params.append("after_expiration[recovery][enabled]", "true");
        params.append("after_expiration[recovery][allow_promotion_codes]", "true");
      }

      // Render Checkout in the language the shopper was already reading.
      // Omitted entirely when the client sent nothing recognisable, which
      // leaves Stripe on its default "use the browser's locale" behaviour.
      if (checkoutLocale) {
        params.append("locale", checkoutLocale);
      }

      // ---- Consent -------------------------------------------------------
      // "auto" shows the marketing opt-in checkbox when Stripe has an address
      // to attach it to, and reports the answer as session.consent.promotions.
      // The recovery email is ONLY sent when that reads "opt_in": abandoning a
      // cart is not consent to be marketed at, and this is the field that keeps
      // the difference honest.
      params.append("consent_collection[promotions]", "auto");
      // A ticked terms box is the standard "product as described" evidence in a
      // dispute, and it costs one parameter (audit R5 / research-I M3).
      params.append("consent_collection[terms_of_service]", "required");
      // Stripe renders this next to the checkbox and linkifies bare URLs, so the
      // shopper can actually read what they are agreeing to before they tick it.
      params.append(
        "custom_text[terms_of_service_acceptance][message]",
        `I agree to the Terms of Service (${env.SITE_ORIGIN}/terms.html) and the ` +
          `shipping, returns and refund policies (${env.SITE_ORIGIN}/policies.html).`
      );

      // A pickup order is delivered at the market, so that's where it has to
      // be taxed -- see resolvePickupAddress. Pinning it means handing Stripe
      // a Customer that already carries the market address and NOT collecting
      // a shipping address, since a collected one always wins. Everything
      // here degrades to the normal flow if anything is missing: no ZIP on
      // the market, an unrecognised label, events.json unreachable, or the
      // customer create failing. Only attempted when tax is actually on --
      // with tax off there's no rate to get wrong, so it'd be a pointless
      // extra API call on every pickup checkout.
      let pickupCustomerId = null;
      if (taxEnabled && isPickup && hasPhysicalItems) {
        try {
          const marketLabel = pickupLabelFor(pickupEvent);
          const pickupAddress = resolvePickupAddress({ upcoming: [pickupEvent] }, marketLabel);
          if (pickupAddress) {
            pickupCustomerId = await createPickupCustomer(env, pickupAddress, marketLabel);
          }
        } catch (e) {
          // Non-fatal by design: a market that can't be pinned (no ZIP on the
          // calendar, or the customer create failing) must never block a
          // sale. Falls through to buyer-address rating below. It is still a
          // pickup -- nothing is being shipped -- so the shipping address
          // form stays off either way.
          pickupCustomerId = null;
        }
      }
      const pinnedToMarket = Boolean(pickupCustomerId);

      // With tax on, an address is what Stripe rates the order against, and
      // an all-gift-card order collects no shipping address at all -- so the
      // billing address has to be mandatory or those orders can't be rated.
      params.append("billing_address_collection", taxEnabled ? "required" : "auto");
      if (taxEnabled) {
        params.append("automatic_tax[enabled]", "true");
        if (pinnedToMarket) {
          params.append("customer", pickupCustomerId);
          // Stop Checkout writing the buyer's billing address onto the
          // Customer, which would otherwise displace the market address we
          // just pinned and put us back where we started.
          params.append("customer_update[address]", "never");
        } else {
          // New buyers have no Stripe Customer yet; Checkout needs one
          // created to attach the address it collects. Mutually exclusive
          // with passing `customer` above.
          params.append("customer_creation", "always");
        }
      }

      // ---- Promo code (evaluated against goods FIRST) --------------------
      // The code the drawer previewed (routes/promo-preview.js) is looked up
      // AGAIN here, never trusted from the client. Promo codes apply to goods
      // only (never shipping, never gift-card purchases). When no gift card is
      // applied, Stripe's own `discounts[0][promotion_code]` slot is used. When
      // one or more gift cards are also applied, the promo discount is folded
      // into the single-use ephemeral `amount_off` coupon alongside the gift
      // card goods share, and redemptions for capped/single-use codes are
      // tracked in D1 (`promo_redemptions`).
      let appliedPromotionCodeId = null;
      let promoDiscountCents = 0;
      let promoCodeMeta = null;
      let promoOutcome = null;
      if (metadata.discount_code) {
        const promoCode = metadata.discount_code;
        const promoCodesOn = (await loadSiteSettings(env, ctx)).enablePromoCodes !== false;
        const refuse = (reason, message) => {
          throw new ClientError(message, 400, {
            promo: { code: promoCode, applied: false, reason }
          });
        };
        if (cartHasGiftCardLine) {
          refuse("gift_card_purchase", PROMO_COPY.gift_card_purchase);
        } else if (!promoCodesOn) {
          refuse("disabled", PROMO_COPY.disabled);
        } else {
          const found = await findPromotionCode(env, promoCode);
          if (found === null) {
            throw new ClientError(PROMO_COPY.unavailable, 503, {
              promo: { code: promoCode, applied: false, reason: "unavailable" }
            });
          }
          const verdict = found
            ? evaluatePromotion(found, totalCents)
            : { valid: false, reason: "unknown", error: PROMO_COPY.unknown };
          if (!verdict.valid) {
            throw new ClientError(verdict.error, 400, {
              promo: {
                code: promoCode,
                applied: false,
                reason: verdict.reason,
                ...(verdict.minimumAmountCents
                  ? { minimumAmountCents: verdict.minimumAmountCents }
                  : {})
              }
            });
          }
          if (await isPromoExhaustedInD1(env, found)) {
            refuse("expired", PROMO_COPY.expired);
          }
          if (env && env.STATE_DB && found.id) {
            try {
              const vaultReward = await getRewardByPromoId(env.STATE_DB, found.id);
              if (vaultReward && vaultReward.status !== "active") {
                refuse("expired", PROMO_COPY.expired);
              }
              const refReward = await getReferralAttributionByRewardPromoId(env.STATE_DB, found.id);
              if (refReward && refReward.status !== "rewarded") {
                refuse("expired", PROMO_COPY.expired);
              }
            } catch (err) {
              console.warn("checkout: loyalty_rewards check failed:", err && err.message);
            }
          }
          if (await welcomeCodeOwnerHasOrdered(env, found)) {
            throw new ClientError(PROMO_COPY.first_order_only, 400, {
              promo: { code: promoCode, applied: false, reason: "rejected" }
            });
          }
          appliedPromotionCodeId = String(found.id);
          promoDiscountCents = verdict.estimatedDiscountCents;
          const couponObj = found.coupon && typeof found.coupon === "object" ? found.coupon : null;
          promoCodeMeta = {
            promoId: String(found.id),
            couponId: couponObj && couponObj.id ? String(couponObj.id) : null,
            code: truncate(verdict.code || promoCode, 100),
            maxPromoRedemptions: Number(found.max_redemptions) || null,
            maxCouponRedemptions: couponObj ? Number(couponObj.max_redemptions) || null : null,
            stripePromoTimesRedeemed: Number(found.times_redeemed) || 0,
            stripeCouponTimesRedeemed: couponObj ? Number(couponObj.times_redeemed) || 0 : 0
          };
          metadata.discount_code = promoCodeMeta.code;
          promoOutcome = {
            code: metadata.discount_code,
            applied: true,
            estimatedDiscountCents: verdict.estimatedDiscountCents
          };
        }
      }

      // ---------------------------------------------------------------
      // Gift cards (up to 5), stacked with promos and covering shipping.
      //
      // Balances live in the GiftCardLedger Durable Object -- one object per
      // code. After evaluating any promo code against goods (`totalCents`),
      // gift card balances are allocated across remaining goods first, then
      // `shippingCents`. A single-use ephemeral Stripe `amount_off` coupon
      // covers `promoDiscountCents + gcGoodsAppliedCents`, while
      // `gcShippingAppliedCents` is subtracted directly from the fixed-amount
      // shipping option. Reservations are taken LAST, in deterministic order
      // by normalized card code, and unwound completely on any failure.
      // ---------------------------------------------------------------
      let appliedGiftCardDiscountCents = 0;
      let gcGoodsAppliedCents = 0;
      let gcShippingAppliedCents = 0;
      const activeGiftCardRedemptions = [];
      const cartHasGiftCardProduct = lineItems.some((li) => li.isGiftCard);

      if (rawGiftCardListPrecheck.length > 0) {
        if (cartHasGiftCardProduct) {
          throw new ClientError(
            "Gift cards cannot be used to buy another gift card. Remove the gift card code or check out separately.",
            400,
            { errorCode: "gift_card_purchase_conflict" }
          );
        }
        if (!env.GIFT_CARD_LEDGER) {
          console.error("checkout: GIFT_CARD_LEDGER binding is missing; refusing to apply a card");
          throw new ClientError(
            "Gift cards are temporarily unavailable. Please try again shortly.",
            400,
            { errorCode: "gift_card_unavailable" }
          );
        }

        // Validate, normalize, and deduplicate preserving shopper order.
        const uniqueCodes = [];
        const seenCodes = new Set();
        for (const rawCode of rawGiftCardListPrecheck) {
          if (!isGiftCardCode(rawCode)) {
            throw new ClientError("That gift card code doesn't look right. Please check it.", 400, {
              errorCode: "gift_card_invalid_format"
            });
          }
          const normalized = normalizeCode(rawCode);
          if (!seenCodes.has(normalized)) {
            seenCodes.add(normalized);
            uniqueCodes.push(normalized);
          }
        }
        if (uniqueCodes.length > MAX_GIFT_CARDS_PER_ORDER) {
          throw new ClientError(
            `You can apply up to ${MAX_GIFT_CARDS_PER_ORDER} gift cards per order.`,
            400
          );
        }
        if (Object.keys(metadata).length + 8 > MAX_METADATA_KEYS) {
          throw new ClientError(
            "Please split orders of more than 12 gift cards into separate checkouts.",
            400,
            { errorCode: "too_many_gift_cards" }
          );
        }

        const remainingGoodsCents = Math.max(0, totalCents - promoDiscountCents);
        const maxCoverableCents = remainingGoodsCents + shippingCents;
        const evaluatedCards = [];
        let runningAvailable = 0;
        for (const code of uniqueCodes) {
          const ledger = giftCardLedger(env, code);
          let snapshot;
          try {
            snapshot = await ledger.getBalance();
          } catch (err) {
            if (err instanceof LedgerError) snapshot = null;
            else throw err;
          }
          let availableCents = snapshot && snapshot.issued ? snapshot.balanceCents : 0;
          const stillNeeded = Math.max(0, maxCoverableCents - runningAvailable);
          if (
            snapshot &&
            snapshot.issued &&
            snapshot.pendingCents > 0 &&
            availableCents < stillNeeded
          ) {
            availableCents = await reclaimUnpaidHolds(
              env,
              ledger,
              availableCents,
              priorSessionIds(body)
            );
          }
          if (!(availableCents > 0)) {
            throw new ClientError(
              uniqueCodes.length === 1
                ? "That gift card has no balance left."
                : `Gift card ${ledger.code} has no balance left.`,
              400,
              uniqueCodes.length === 1 ? { errorCode: "gift_card_empty" } : undefined
            );
          }
          evaluatedCards.push({ code: ledger.code, availableCents });
          runningAvailable += availableCents;
        }

        let totalGcAppliedCents = Math.min(maxCoverableCents, runningAvailable);
        // Enforce STRIPE_MIN_CHARGE_CENTS across the combined post-promo goods
        // and shipping remainder so Stripe never rejects a sub-minimum charge.
        const dueAfterCardsCents = maxCoverableCents - totalGcAppliedCents;
        if (dueAfterCardsCents > 0 && dueAfterCardsCents < STRIPE_MIN_CHARGE_CENTS) {
          totalGcAppliedCents = Math.max(0, maxCoverableCents - STRIPE_MIN_CHARGE_CENTS);
        }
        appliedGiftCardDiscountCents = totalGcAppliedCents;
        gcGoodsAppliedCents = Math.min(remainingGoodsCents, totalGcAppliedCents);
        gcShippingAppliedCents = totalGcAppliedCents - gcGoodsAppliedCents;

        let remGoods = gcGoodsAppliedCents;
        let remShip = gcShippingAppliedCents;
        for (const card of evaluatedCards) {
          const takeGoods = Math.min(card.availableCents, remGoods);
          remGoods -= takeGoods;
          const takeShip = Math.min(card.availableCents - takeGoods, remShip);
          remShip -= takeShip;
          const applied = takeGoods + takeShip;
          if (applied > 0) {
            activeGiftCardRedemptions.push({
              code: card.code,
              availableCents: card.availableCents,
              appliedCents: applied,
              goodsCents: takeGoods,
              shippingCents: takeShip
            });
          }
        }

        const combinedGoodsDiscountCents = promoDiscountCents + gcGoodsAppliedCents;
        if (activeGiftCardRedemptions.length > 0 && combinedGoodsDiscountCents > 0) {
          const couponName =
            promoDiscountCents > 0
              ? truncate(`Promo + Gift Card${activeGiftCardRedemptions.length > 1 ? "s" : ""}`, 40)
              : activeGiftCardRedemptions.length === 1
                ? `Gift Card (${activeGiftCardRedemptions[0].code})`
                : `Gift Cards (${activeGiftCardRedemptions.length})`;
          const ephemeralCoupon = await stripePost(env, "/coupons", {
            amount_off: String(combinedGoodsDiscountCents),
            currency: "usd",
            duration: "once",
            max_redemptions: "1",
            name: couponName,
            "metadata[gift_card_code]": activeGiftCardRedemptions[0].code,
            "metadata[applied_cents]": String(combinedGoodsDiscountCents)
          });
          if (!ephemeralCoupon || !ephemeralCoupon.id) {
            throw new Error("Stripe refused the gift-card coupon");
          }
          appliedGiftCardCouponId = ephemeralCoupon.id;
          metadata.gift_card_ephemeral_coupon_id = String(ephemeralCoupon.id);
        }

        if (activeGiftCardRedemptions.length > 0) {
          metadata.gift_card_redemptions = JSON.stringify(
            activeGiftCardRedemptions.map((r) => ({
              c: r.code,
              a: r.appliedCents,
              g: r.goodsCents,
              s: r.shippingCents
            }))
          );
          metadata.gift_card_redeemed_code = activeGiftCardRedemptions[0].code;
          metadata.gift_card_amount_applied_cents = String(appliedGiftCardDiscountCents);
          if (activeGiftCardRedemptions.length === 1) {
            metadata.gift_card_original_balance_cents = String(
              activeGiftCardRedemptions[0].availableCents
            );
          }
          if (gcShippingAppliedCents > 0) {
            metadata.gift_card_shipping_applied_cents = String(gcShippingAppliedCents);
          }
          if (appliedPromotionCodeId && promoCodeMeta) {
            metadata.promo_discount_cents = String(promoDiscountCents);
            metadata.promo_id = promoCodeMeta.promoId;
            if (promoCodeMeta.couponId) {
              metadata.promo_coupon_id = promoCodeMeta.couponId;
            }
          }
        }
      }

      // Only ask for a shipping address (and charge shipping) when there's
      // actually something physical in the order -- an all-gift-card order
      // has nothing to ship. A validated market pickup skips the address form
      // and the shipping line entirely. When gift cards cover part or all of
      // shipping, subtract that share directly from the fixed-amount rate and
      // label it so Stripe Checkout reflects the gift-card coverage.
      if (hasPhysicalItems && !isPickup) {
        const effectiveShippingCents = Math.max(0, shippingCents - gcShippingAppliedCents);
        const shippingDisplayName =
          shippingCents === 0
            ? "Free shipping"
            : gcShippingAppliedCents >= shippingCents
              ? "Standard shipping (covered by gift card)"
              : gcShippingAppliedCents > 0
                ? "Standard shipping (partially covered by gift card)"
                : "Standard shipping";
        params.append("shipping_address_collection[allowed_countries][0]", "US");
        params.append("shipping_options[0][shipping_rate_data][type]", "fixed_amount");
        params.append(
          "shipping_options[0][shipping_rate_data][fixed_amount][amount]",
          String(effectiveShippingCents)
        );
        params.append("shipping_options[0][shipping_rate_data][fixed_amount][currency]", "usd");
        params.append("shipping_options[0][shipping_rate_data][display_name]", shippingDisplayName);
        if (taxEnabled) {
          params.append("shipping_options[0][shipping_rate_data][tax_behavior]", "exclusive");
          params.append("shipping_options[0][shipping_rate_data][tax_code]", TAX_CODE_SHIPPING);
        }
      }

      if (appliedGiftCardCouponId) {
        params.append("discounts[0][coupon]", appliedGiftCardCouponId);
      } else if (appliedPromotionCodeId) {
        const dueAfterPromoCents =
          Math.max(0, totalCents - promoDiscountCents) +
          (hasPhysicalItems && !isPickup ? shippingCents : 0);
        if (dueAfterPromoCents > 0 && dueAfterPromoCents < STRIPE_MIN_CHARGE_CENTS) {
          throw new ClientError(
            "After that code, the remaining balance is under Stripe's $0.50 card minimum. Add another item or remove the code to check out.",
            400,
            { promo: { code: metadata.discount_code, applied: false, reason: "rejected" } }
          );
        }
        // Stripe refuses a session carrying both `discounts` and
        // `allow_promotion_codes`, so the code box on the hosted page is off
        // when a code is already attached.
        params.append("discounts[0][promotion_code]", appliedPromotionCodeId);
      } else if (!cartHasGiftCardLine && activeGiftCardRedemptions.length === 0) {
        params.append("allow_promotion_codes", "true");
      }
      // Storefront cart-link recovery for tracked-stock carts. Stripe hosted
      // recovery stays off whenever checkoutHolds is non-empty so expired
      // sessions never bypass /api/checkout's live stock checks. Instead, carry
      // the compact ?cart= string in metadata so checkout.session.expired can
      // email a /shop.html?cart=...&recovery=1 link. Omitted when the cart has
      // gift cards, workshop tickets, or market pickup, or when it would exceed
      // Stripe's 500-char value cap (490 headroom) or MAX_METADATA_KEYS.
      const allowStorefrontRecovery =
        checkoutHolds.length > 0 &&
        !cartHasGiftCardLine &&
        !cartHasTicketLine &&
        !isPickup &&
        rawGiftCardListPrecheck.length === 0 &&
        activeGiftCardRedemptions.length === 0 &&
        !appliedGiftCardCouponId;
      if (
        allowStorefrontRecovery &&
        recoveryCart &&
        recoveryCart.length <= 490 &&
        Object.keys(metadata).length < MAX_METADATA_KEYS
      ) {
        metadata.recovery_cart = recoveryCart;
      }

      if (appliedPromotionCodeId && promoCodeMeta) {
        metadata.promo_id = promoCodeMeta.promoId;
        if (promoCodeMeta.couponId) {
          metadata.promo_coupon_id = promoCodeMeta.couponId;
        }
        metadata.promo_via =
          activeGiftCardRedemptions.length > 0 ? "ephemeral_coupon" : "promotion_code";
      }

      // Stripe hard-caps a session at 50 metadata keys and silently rejects
      // the request past that. Refuse the order here, with a message the
      // shopper can act on, rather than letting a large multi-card order
      // reach Stripe and either fail opaquely or (worse, pre-H-8) succeed
      // with the trailing gift cards missing from the metadata the webhook
      // reads. 45 leaves headroom for the session-level keys added above.
      if (Object.keys(metadata).length > MAX_METADATA_KEYS) {
        throw new ClientError(
          "Please split orders of more than 12 gift cards into separate checkouts.",
          400,
          { errorCode: "too_many_gift_cards" }
        );
      }
      Object.keys(metadata).forEach((key) => {
        params.append(`metadata[${key}]`, metadata[key]);
      });
      lineItems.forEach((li, i) => {
        params.append(`line_items[${i}][price_data][currency]`, "usd");
        params.append(`line_items[${i}][price_data][product_data][name]`, li.name);
        if (li.description) {
          params.append(
            `line_items[${i}][price_data][product_data][description]`,
            truncate(li.description, 500)
          );
        }
        if (li.image) {
          params.append(`line_items[${i}][price_data][product_data][images][0]`, li.image);
        }
        // Read back by the webhook (expand[]=data.price.product) for the
        // customer's order history; never by the money path.
        if (li.productId) {
          params.append(
            `line_items[${i}][price_data][product_data][metadata][yl_product_id]`,
            truncate(li.productId, 80)
          );
          params.append(`line_items[${i}][price_data][product_data][metadata][yl_kind]`, li.kind);
          if (li.variant) {
            params.append(
              `line_items[${i}][price_data][product_data][metadata][yl_variant]`,
              truncate(li.variant, 80)
            );
          }
          let bundleVariantsFit = true;
          if (li.bundleVariants && typeof li.bundleVariants === "object") {
            const bvJson = JSON.stringify(li.bundleVariants);
            if (bvJson.length <= 500) {
              params.append(
                `line_items[${i}][price_data][product_data][metadata][yl_bundle_variants]`,
                bvJson
              );
            } else {
              bundleVariantsFit = false;
            }
          }
          if (bundleVariantsFit && Array.isArray(li.boxProductIds) && li.boxProductIds.length) {
            const boxIdsJson = JSON.stringify(li.boxProductIds);
            if (boxIdsJson.length <= 500) {
              params.append(
                `line_items[${i}][price_data][product_data][metadata][yl_box_product_ids]`,
                boxIdsJson
              );
            }
          }
        }
        params.append(`line_items[${i}][price_data][unit_amount]`, String(li.unitAmount));
        if (taxEnabled && !li.noTax) {
          // "exclusive" = the price above is pre-tax and Stripe adds tax on
          // top, which is how every price on this site is displayed.
          params.append(`line_items[${i}][price_data][tax_behavior]`, "exclusive");
          params.append(`line_items[${i}][price_data][product_data][tax_code]`, li.taxCode);
        }
        params.append(`line_items[${i}][quantity]`, String(li.qty));
      });

      /* Unpaid sessions expire 31 minutes after creation (Stripe's floor is
         30). The inventory hold and the gift-card hold both wait on
         `checkout.session.expired`; at Stripe's 24-hour default one abandoned
         tab -- or one deliberate POST -- kept a product's whole count off the
         shelf for a day (red team, 2026-09-09). The cart survives client-side,
         so a shopper who comes back later simply starts a fresh session. */
      params.append("expires_at", String(Math.floor(Date.now() / 1000) + SESSION_EXPIRES_SECONDS));

      const createSession = async (body) => {
        const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
            "Content-Type": "application/x-www-form-urlencoded",
            "Stripe-Version": STRIPE_API_VERSION
          },
          body
        });
        return res.json();
      };
      let session = await createSession(params);
      // Stripe refuses `consent_collection.promotions` until the account has
      // agreed to the Checkout terms at dashboard.stripe.com/settings/checkout.
      // That refusal took every live checkout down on 2026-09-02. Consent is
      // only what feeds the abandoned-cart email; a checkout without it is
      // still a sale, so retry once without the consent fields and say why.
      if (
        session.error &&
        /consent_collection/i.test(String(session.error.message || "")) &&
        params.has("consent_collection[promotions]")
      ) {
        console.warn(
          "Stripe has not accepted Checkout terms for consent_collection; retrying without it. " +
            "Agree to the terms at https://dashboard.stripe.com/settings/checkout to enable the " +
            "marketing opt-in (abandoned-cart recovery emails need it)."
        );
        params.delete("consent_collection[promotions]");
        params.delete("consent_collection[terms_of_service]");
        params.delete("custom_text[terms_of_service_acceptance][message]");
        session = await createSession(params);
      }
      if (session.error) {
        // Log the real Stripe error server-side for debugging, but never echo
        // its message to the browser -- it can carry internal detail.
        console.error("Stripe checkout session error:", session.error);
        // A coupon minted for a session that was never created is a live
        // amount_off coupon with no webhook coming to clean it up.
        if (appliedGiftCardCouponId) await deleteCoupon(env, appliedGiftCardCouponId);
        // A refusal aimed at the promo code (a restriction the lookup cannot
        // see, e.g. first-time-customer checks Stripe runs on its side) is
        // the shopper's to fix: the drawer drops the code and says why, and
        // the next click checks out without it. Stripe's text stays here.
        if (appliedPromotionCodeId && isPromoRefusal(session.error)) {
          throw new ClientError(promoCopyFor("rejected"), 400, {
            promo: { code: metadata.discount_code, applied: false, reason: "rejected" }
          });
        }
        throw new Error("Stripe rejected the checkout session");
      }
      sessionCreated = true;

      // Hold the tracked units against the session that now exists, BEFORE
      // the gift-card hold below so a refusal here has only the session and
      // the coupon to unwind. From here on the webhook is what lets the units
      // go again: commit on payment, release on expiry, and the hourly stale-
      // hold sweep as a backstop (routes/inventory.js). A refusal means
      // another checkout took the last units while this one was being built;
      // the drawer drops the named line on this 400 (cart.js, `unavailable`).
      {
        const held = await reserveForCheckout(env, session.id, checkoutHolds);
        if (!held.ok) {
          await unwindRefusedSession(env, session.id, appliedGiftCardCouponId);
          // A ticket the ledger could not hold: not sold out, just not
          // countable this minute -- the line stays in the drawer.
          if (held.uncounted) {
            throw new ClientError(TICKETS_UNCOUNTED_MESSAGE, 503, {
              errorCode: "tickets_uncounted"
            });
          }
          throw new ClientError(`Sold out: ${held.name}`, 400, {
            ...unavailableDetails(held.refusal),
            errorCode: "item_sold_out",
            errorParams: { item: String(held.name) }
          });
        }
      }

      // Reserve promo redemption in D1 before taking gift-card holds.
      // Track capped codes on ALL checkouts (including native Stripe promo
      // sessions) so concurrent Express / stacked-GC checkouts cannot bypass
      // max_redemptions before Stripe marks the session paid.
      let promoReservedInD1 = false;
      if (
        promoCodeMeta &&
        env.STATE_DB &&
        (activeGiftCardRedemptions.length > 0 || hasPromoRedemptionCap(promoCodeMeta))
      ) {
        const promoHasCap = hasPromoRedemptionCap(promoCodeMeta);
        let promoRes = { ok: true };
        let promoErrored = false;
        try {
          promoRes = await reservePromoRedemption(env.STATE_DB, {
            sessionId: session.id,
            promoId: promoCodeMeta.promoId,
            couponId: promoCodeMeta.couponId,
            code: promoCodeMeta.code,
            maxPromoRedemptions: promoCodeMeta.maxPromoRedemptions,
            maxCouponRedemptions: promoCodeMeta.maxCouponRedemptions,
            stripePromoTimesRedeemed: promoCodeMeta.stripePromoTimesRedeemed,
            stripeCouponTimesRedeemed: promoCodeMeta.stripeCouponTimesRedeemed
          });
        } catch (promoErr) {
          promoErrored = true;
          console.error("checkout: D1 promo_redemptions reserve failed:", promoErr);
          if (promoHasCap) {
            promoRes = { ok: false, reason: "unavailable" };
          }
        }
        if (!promoRes.ok) {
          await unwindRefusedSession(env, session.id, appliedGiftCardCouponId);
          try {
            await releaseInventoryForSession({ id: session.id }, env, "promo-unwind");
          } catch (unwindErr) {
            console.error(`Promo unwind: releasing inventory for ${session.id} threw:`, unwindErr);
          }
          if (promoRes.reason === "unavailable") {
            throw new ClientError(PROMO_COPY.unavailable, 503, {
              promo: { code: promoCodeMeta.code, applied: false, reason: "unavailable" }
            });
          }
          throw new ClientError(PROMO_COPY.expired, 400, {
            promo: { code: promoCodeMeta.code, applied: false, reason: "expired" }
          });
        }
        if (!promoErrored) {
          promoReservedInD1 = true;
        }
      }

      // Take the holds LAST, against the session that now exists, in
      // deterministic order by normalized card code to prevent deadlocks
      // across concurrent tabs. If any card fails, unwind ALL prior holds,
      // the D1 promo hold, the ephemeral coupon, the session, and inventory.
      if (activeGiftCardRedemptions.length > 0) {
        const orderedToReserve = activeGiftCardRedemptions
          .slice()
          .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
        const reservedCards = [];
        let appliedGiftCardCode = orderedToReserve[0].code;
        try {
          for (const card of orderedToReserve) {
            appliedGiftCardCode = card.code;
            await giftCardLedger(env, card.code).reserve({
              sessionId: session.id,
              cents: card.appliedCents
            });
            reservedCards.push(card);
          }
        } catch (err) {
          for (const prev of reservedCards) {
            try {
              await giftCardLedger(env, prev.code).release({
                sessionId: session.id,
                reason: "checkout_unwind"
              });
            } catch (unwindErr) {
              console.error(
                `Gift card unwind: releasing ${maskGiftCardCode(prev.code)} for ${session.id} threw:`,
                unwindErr
              );
            }
          }
          if (promoReservedInD1 && env.STATE_DB) {
            try {
              await releasePromoRedemption(env.STATE_DB, session.id);
            } catch (unwindErr) {
              console.error(
                `Gift card unwind: releasing D1 promo hold for ${session.id} threw:`,
                unwindErr
              );
            }
          }
          const couponId = appliedGiftCardCouponId;
          let couponDeleted = !couponId;
          if (couponId) {
            try {
              couponDeleted = await deleteCoupon(env, couponId);
            } catch (unwindErr) {
              console.error(`Gift card unwind: deleting coupon ${couponId} threw:`, unwindErr);
            }
          }
          let expired = false;
          for (let attempt = 1; attempt <= 2 && !expired; attempt++) {
            try {
              expired = await expireSession(env, session.id);
            } catch (unwindErr) {
              console.error(
                `Gift card unwind: expiring session ${session.id} threw (attempt ${attempt}):`,
                unwindErr
              );
            }
          }
          try {
            await releaseInventoryForSession({ id: session.id }, env, "gift-card-unwind");
          } catch (unwindErr) {
            console.error(
              `Gift card unwind: releasing inventory for ${session.id} threw:`,
              unwindErr
            );
          }
          if (!expired || !couponDeleted) {
            console.error(
              `Gift card unwind incomplete for session ${session.id}: ` +
                `coupon ${couponId} ${couponDeleted ? "deleted" : "NOT deleted"}, ` +
                `session ${expired ? "expired" : "NOT expired after 2 attempts"}. ` +
                `Expire the session in the Stripe Dashboard so it cannot be paid.`
            );
            alertOwner(env, ctx, {
              key: `gift-card-unwind:${session.id}`,
              subject: "A gift-card checkout could not be cancelled -- expire it by hand",
              details: {
                "checkout session": session.id,
                "session expired": expired ? "yes" : "NO -- still payable at the discounted total",
                coupon: couponId,
                "coupon deleted": couponDeleted ? "yes" : "NO",
                "gift card": maskGiftCardCode(appliedGiftCardCode),
                "what to do":
                  "Stripe Dashboard -> Payments -> Checkout Sessions -> open the session -> Expire; " +
                  "then Products -> Coupons -> delete the coupon if it is still there"
              }
            });
          }
          if (!(err instanceof LedgerError)) throw err;
          console.warn(
            `Gift card ${maskGiftCardCode(appliedGiftCardCode)} could not be held for ${session.id}: ${err.code}`
          );
          const conflictMsg =
            orderedToReserve.length === 1
              ? "That gift card balance changed; please re-apply it."
              : `Gift card ${appliedGiftCardCode} balance changed; please check and re-apply it.`;
          throw new ClientError(conflictMsg, 409, {
            errorCode: "gift_card_conflict",
            giftCardCode: appliedGiftCardCode
          });
        }
      }

      const sessionReclaimToken = await signReclaimToken(env, session.id);
      if (isEmbedded) {
        return json(
          {
            clientSecret: session.client_secret,
            sessionId: session.id,
            id: session.id,
            uiMode: "embedded",
            ...(sessionReclaimToken ? { reclaimToken: sessionReclaimToken } : {}),
            ...(promoOutcome ? { promo: promoOutcome } : {})
          },
          200,
          origin,
          env
        );
      }

      return json(
        {
          url: session.url,
          sessionId: session.id,
          ...(sessionReclaimToken ? { reclaimToken: sessionReclaimToken } : {}),
          ...(promoOutcome ? { promo: promoOutcome } : {})
        },
        200,
        origin,
        env
      );
    } catch (err) {
      // If an ephemeral gift-card coupon was minted before a downstream throw
      // (and no Stripe session was ever created), delete it so no orphaned
      // amount_off coupon stays live in the Stripe account.
      if (appliedGiftCardCouponId && !sessionCreated) {
        try {
          await deleteCoupon(env, appliedGiftCardCouponId);
        } catch (cleanupErr) {
          console.error("Failed to clean up orphaned gift-card coupon:", cleanupErr);
        }
      }
      // Only ClientError messages are safe to show the shopper. Anything else
      // is an internal failure: log it and return a generic message so raw
      // error strings never leak to the client. `err.status` lets a refusal
      // that is not a validation problem carry its own code -- a gift-card
      // balance that moved under a live checkout is a 409, and the cart tells
      // the two apart.
      if (err instanceof ClientError) {
        return json(clientErrorBody(err), err.status || 400, origin, env);
      }
      console.error("Checkout failed:", err && err.stack ? err.stack : err);
      return json(
        { error: "Checkout failed. Please try again.", errorCode: "checkout_failed" },
        400,
        origin,
        env
      );
    }
  }
}

/**
 * Normalize a client-supplied shipping or billing address from Stripe Express
 * Checkout Element (`shippingaddresschange` / `confirm`).
 */
function normalizeExpressAddress(raw) {
  if (!raw || typeof raw !== "object") return null;
  const country = String(raw.country || "")
    .trim()
    .toUpperCase()
    .slice(0, 2);
  const state = String(raw.state || "")
    .trim()
    .slice(0, 40);
  const postalCode = String(raw.postal_code || raw.postalCode || "")
    .trim()
    .slice(0, 20);
  const city = String(raw.city || "")
    .trim()
    .slice(0, 80);
  const line1 = String(raw.line1 || "")
    .trim()
    .slice(0, 120);
  const line2 = String(raw.line2 || "")
    .trim()
    .slice(0, 120);
  if (!country && !postalCode && !state) return null;
  return { country, state, postal_code: postalCode, city, line1, line2 };
}

function hasTaxableExpressItems(lineItems, chargeShippingCents) {
  return (
    (Array.isArray(lineItems) &&
      lineItems.some((li) => li && !li.noTax && li.unitAmount > 0 && li.qty > 0)) ||
    chargeShippingCents > 0
  );
}

/**
 * Calls Stripe Tax Calculations API when Stripe Tax is active and a destination
 * address is available so Express Checkout Element shows exact destination tax
 * before `stripe.confirmPayment` runs.
 */
async function calculateExpressTax(env, lineItems, discountCents, shippingCents, address, source) {
  if (!address || !address.country) {
    return { ok: true, skipped: true, taxCents: 0, calculationId: null };
  }
  if (!hasTaxableExpressItems(lineItems, shippingCents)) {
    return { ok: true, skipped: true, taxCents: 0, calculationId: null };
  }
  const taxableLines = lineItems.filter((li) => !li.noTax && li.unitAmount > 0 && li.qty > 0);
  const grossTaxable = taxableLines.reduce((sum, li) => sum + li.unitAmount * li.qty, 0);

  const params = new URLSearchParams();
  params.append("currency", "usd");
  params.append("customer_details[address][country]", address.country);
  if (address.state) params.append("customer_details[address][state]", address.state);
  if (address.postal_code) {
    params.append("customer_details[address][postal_code]", address.postal_code);
  }
  if (address.city) params.append("customer_details[address][city]", address.city);
  if (address.line1) params.append("customer_details[address][line1]", address.line1);
  params.append("customer_details[address_source]", source === "billing" ? "billing" : "shipping");

  let remainingDiscount = Math.min(Math.max(0, Math.round(discountCents || 0)), grossTaxable);
  let idx = 0;
  taxableLines.forEach((li, i) => {
    const lineGross = li.unitAmount * li.qty;
    let lineDiscount = 0;
    if (remainingDiscount > 0 && grossTaxable > 0) {
      lineDiscount =
        i === taxableLines.length - 1
          ? remainingDiscount
          : Math.min(remainingDiscount, Math.round((remainingDiscount * lineGross) / grossTaxable));
      remainingDiscount -= lineDiscount;
    }
    const netAmount = Math.max(0, lineGross - lineDiscount);
    params.append(`line_items[${idx}][amount]`, String(netAmount));
    params.append(
      `line_items[${idx}][reference]`,
      truncate(li.productId || li.name || `L${idx}`, 64)
    );
    params.append(`line_items[${idx}][tax_behavior]`, "exclusive");
    if (li.taxCode) params.append(`line_items[${idx}][tax_code]`, li.taxCode);
    idx++;
  });
  if (idx === 0) return { ok: true, skipped: true, taxCents: 0, calculationId: null };

  if (shippingCents > 0) {
    params.append("shipping_cost[amount]", String(shippingCents));
    params.append("shipping_cost[tax_behavior]", "exclusive");
    params.append("shipping_cost[tax_code]", TAX_CODE_SHIPPING);
  }

  const result = await stripePostDetailed(env, "/tax/calculations", params);
  if (!result.ok) {
    return {
      ok: false,
      skipped: false,
      taxCents: 0,
      calculationId: null,
      status: result.status,
      errorCode: result.errorCode
    };
  }
  const calc = result.data;
  if (
    !calc ||
    typeof calc.tax_amount_exclusive !== "number" ||
    !Number.isFinite(calc.tax_amount_exclusive) ||
    typeof calc.id !== "string" ||
    !calc.id.trim()
  ) {
    return {
      ok: false,
      skipped: false,
      taxCents: 0,
      calculationId: null,
      status: 503,
      errorCode: "invalid_tax_response"
    };
  }
  return {
    ok: true,
    skipped: false,
    taxCents: Math.max(0, Math.round(calc.tax_amount_exclusive)),
    calculationId: calc.id.trim()
  };
}

function buildExpressShippingRates(hasPhysicalItems, shippingCents, gcShippingAppliedCents) {
  if (!hasPhysicalItems) return [];
  const gcCoveredShip = Math.max(0, Math.round(Number(gcShippingAppliedCents) || 0));
  if (shippingCents === 0) {
    return [
      {
        id: "free-shipping",
        displayName: gcCoveredShip > 0 ? "Free shipping (gift card applied)" : "Free shipping",
        amount: 0
      }
    ];
  }
  return [
    {
      id: "standard-shipping",
      displayName:
        gcCoveredShip > 0 ? "Standard shipping (gift card applied)" : "Standard shipping",
      amount: shippingCents
    }
  ];
}

function buildExpressDisplayLineItems(
  lineItems,
  discountCents,
  giftCardDiscountCents,
  shippingCents,
  taxCents
) {
  const out = lineItems.map((li) => ({
    name: li.qty > 1 ? `${li.name} x${li.qty}` : li.name,
    amount: li.unitAmount * li.qty
  }));
  if (discountCents > 0) out.push({ name: "Promo discount", amount: -discountCents });
  if (giftCardDiscountCents > 0) out.push({ name: "Gift card", amount: -giftCardDiscountCents });
  if (shippingCents > 0) out.push({ name: "Shipping", amount: shippingCents });
  if (taxCents > 0) out.push({ name: "Sales tax", amount: taxCents });
  return out;
}

/**
 * Compact JSON summary of express line items chunked across up to 5 Stripe
 * metadata keys (`yl_items`, `yl_items_1`..`yl_items_4`, <=490 chars each) so
 * paid variant sizes/blends and gift-card kinds are never stripped or dropped.
 */
function serializeExpressItemsChunks(lineItems) {
  const compact = lineItems.map((li) => {
    const variant = li.variant ? truncate(li.variant, 80) : "";
    let baseName = li.name || "";
    if (li.variant && baseName.endsWith(` (${li.variant})`)) {
      baseName = baseName.slice(0, -(li.variant.length + 3));
    }
    const maxLen = 100;
    const giftSuffix = " (gift)";
    const serializedName =
      baseName.length > maxLen && baseName.endsWith(giftSuffix)
        ? `${truncate(baseName.slice(0, -giftSuffix.length), maxLen - giftSuffix.length)}${giftSuffix}`
        : truncate(baseName, maxLen);
    return {
      id: li.productId || "",
      n: serializedName,
      q: li.qty,
      a: li.unitAmount,
      v: variant,
      k: li.kind || "product"
    };
  });
  const raw = JSON.stringify(compact);
  const chunks = [];
  for (let i = 0; i < raw.length; i += 490) {
    chunks.push(raw.slice(i, i + 490));
  }
  if (chunks.length > 5) return null;
  const out = {};
  chunks.forEach((chunk, idx) => {
    out[idx === 0 ? "yl_items" : `yl_items_${idx}`] = chunk;
  });
  return out;
}

/**
 * POST /api/express-checkout
 *
 * Server-authoritative backend for Stripe Express Checkout Element (deferred-
 * intent payment mode) mounted in the cart drawer and on product pages.
 *
 * Supports two actions:
 *   - `action: "quote"`  recalculates catalog pricing, bundle/volume discounts,
 *     shipping ($10 flat / free at $40 threshold), promo code, gift card, and
 *     destination-based Stripe Tax on `shippingaddresschange` / `shippingratechange`
 *     without reserving stock or creating a PaymentIntent.
 *   - `action: "create"` (default) runs the same server-authoritative pricing,
 *     creates a PaymentIntent (`automatic_payment_methods[enabled]=true`),
 *     reserves inventory via `reserveForCheckout`, and holds any gift card on
 *     the GiftCardLedger Durable Object before returning `client_secret`.
 */
async function handleExpressCheckout(request, env, ctx, origin) {
  let limit = { success: true, source: "none" };
  try {
    limit = await checkRateLimit(env, `checkout:${clientIp(request)}`, {
      ...CHECKOUT_RATE_LIMIT,
      failOpen: true
    });
  } catch (err) {
    console.error("express-checkout rate limit unavailable, failing open:", err);
  }
  if (!limit.success) {
    return json(
      {
        error: "Too many checkout attempts. Please wait a minute and try again.",
        errorCode: "checkout_rate_limited"
      },
      429,
      origin,
      env
    );
  }

  let createdPiId = null;
  try {
    const body = await readJson(request, "Express checkout failed. Please try again.");
    const rawAction =
      body && body.action !== undefined && body.action !== null ? body.action : "create";
    if (typeof rawAction !== "string") {
      throw new ClientError("Unsupported express checkout action.", 400, {
        errorCode: "express_invalid_action"
      });
    }
    const normalizedAction = rawAction.trim().toLowerCase() || "create";
    if (normalizedAction !== "create" && normalizedAction !== "quote") {
      throw new ClientError("Unsupported express checkout action.", 400, {
        errorCode: "express_invalid_action"
      });
    }
    const action = normalizedAction;
    const items = body && body.items;
    if (!Array.isArray(items) || items.length === 0) {
      return json(
        { error: "Cart is empty or invalid.", errorCode: "cart_empty" },
        400,
        origin,
        env
      );
    }
    if (items.length > MAX_LINE_ITEMS) {
      return json(
        { error: "Too many line items.", errorCode: "cart_too_many_items" },
        400,
        origin,
        env
      );
    }

    const rawPickup = body && (body.pickupMarket || body.pickup_market);

    const catalog = await loadCatalog(env, ctx);
    const metadata = {
      yl_checkout_flow: "express",
      yl_checkout_source: normalizeCheckoutSource(body && body.checkoutSource)
    };

    const rawDiscount =
      body && (body.discount_code !== undefined ? body.discount_code : body.discountCode);
    if (rawDiscount && typeof rawDiscount === "string") {
      const cleanDiscount = rawDiscount
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
        .trim()
        .toUpperCase();
      if (cleanDiscount) metadata.discount_code = truncate(cleanDiscount, 100);
    }

    if (action === "create") {
      await reclaimPriorBrowserSessions(
        env,
        priorSessionIds(body),
        priorSessionTokensOf(body),
        extractPresentedGiftCards(body)
      );
    }
    const availability = await availabilityForCheckout(env, catalog);
    const allocation = allocateStock(items, catalog, availability);
    if (uncountedTickets(allocation, availability).length) {
      throw new ClientError(TICKETS_UNCOUNTED_MESSAGE, 503, { errorCode: "tickets_uncounted" });
    }

    const { lineItems, retentionProductIds, retentionCategories } = buildLineItems(
      catalog,
      items,
      allocation,
      env,
      metadata,
      availability
    );
    if (body.exactQuantities === true) assertQuantitiesMet(items, allocation, lineItems);

    const uniqueRetentionIds = Array.from(new Set(retentionProductIds));
    const uniqueRetentionCategories = Array.from(new Set(retentionCategories));
    if (uniqueRetentionIds.length) {
      metadata.retention_product_ids = truncate(uniqueRetentionIds.join(","), 490);
    }
    if (uniqueRetentionCategories.length) {
      metadata.retention_categories = truncate(uniqueRetentionCategories.join(","), 490);
    }
    const workshopIds = Array.from(
      new Set(
        lineItems
          .filter((li) => li.isTicket || String(li.productId || "").startsWith("ticket-"))
          .map((li) =>
            String(li.productId || "")
              .replace(/^ticket-/, "")
              .trim()
          )
          .filter(Boolean)
      )
    );
    if (workshopIds.length) {
      metadata.workshop_ids = truncate(workshopIds.join(","), 490);
    }

    let totalCents = lineItems.reduce((sum, li) => sum + li.unitAmount * li.qty, 0);
    const physicalSubtotalCents = lineItems
      .filter((li) => !li.isGiftCard && !li.isTicket)
      .reduce((sum, li) => sum + li.unitAmount * li.qty, 0);
    const hasPhysicalItems = physicalSubtotalCents > 0;
    metadata.yl_has_physical = hasPhysicalItems ? "true" : "false";

    let pickupEvent = null;
    if (hasPhysicalItems && rawPickup && typeof rawPickup === "string" && rawPickup.trim()) {
      try {
        pickupEvent = findPickupEvent(await loadEvents(env, ctx), rawPickup);
      } catch (e) {
        pickupEvent = null;
      }
      if (pickupEvent) {
        metadata.pickup_market = truncate(pickupLabelFor(pickupEvent), 250);
      } else {
        metadata.pickup_market_rejected = "true";
      }
    }
    const isPickup = Boolean(pickupEvent && hasPhysicalItems);
    const needsShipping = hasPhysicalItems && !isPickup;

    const shippingAddress = normalizeExpressAddress(
      body && (body.shippingAddress || body.shipping_address)
    );
    const billingAddress = normalizeExpressAddress(
      body && (body.billingAddress || body.billing_address)
    );

    if (
      needsShipping &&
      shippingAddress &&
      shippingAddress.country &&
      shippingAddress.country !== "US"
    ) {
      throw new ClientError(
        "We currently ship physical orders within the United States only.",
        400,
        {
          errorCode: "express_us_shipping_only"
        }
      );
    }
    if (
      action === "create" &&
      needsShipping &&
      (!shippingAddress ||
        shippingAddress.country !== "US" ||
        !US_STATE_CODES.has(String(shippingAddress.state || "").toUpperCase()) ||
        !/^\d{5}(?:-\d{4})?$/.test(String(shippingAddress.postal_code || "")) ||
        String(shippingAddress.postal_code).slice(0, 5) === "00000")
    ) {
      throw new ClientError(
        "A complete US shipping address (2-letter state and valid ZIP code) is required for express checkout.",
        400,
        { errorCode: "express_shipping_address_required" }
      );
    }

    const freeShippingThresholdCents = resolveFreeShippingThresholdCents(catalog);
    const flatShippingRateCents = 1000;
    const qualifiesForFreeShipping =
      freeShippingThresholdCents > 0 && physicalSubtotalCents >= freeShippingThresholdCents;
    const shippingCents = needsShipping && !qualifiesForFreeShipping ? flatShippingRateCents : 0;

    applyFreeGift(body, catalog, physicalSubtotalCents, metadata, lineItems, availability);

    // Applied AFTER physicalSubtotalCents, free-shipping, and free-gift
    // thresholds so add-on gift wrap fees never distort merchandise rewards.
    totalCents += applyGiftOptions(body, hasPhysicalItems, catalog, metadata, lineItems, true);

    const cartHasGiftCardProduct = lineItems.some((li) => li.isGiftCard);

    // ---- Promo code (evaluated against goods FIRST) --------------------
    let promoDiscountCents = 0;
    let promoCodeMeta = null;
    let promoOutcome = null;
    if (metadata.discount_code) {
      const promoCode = metadata.discount_code;
      const promoCodesOn = (await loadSiteSettings(env, ctx)).enablePromoCodes !== false;
      const refuse = (reason, message) => {
        throw new ClientError(message, 400, {
          promo: { code: promoCode, applied: false, reason }
        });
      };
      if (cartHasGiftCardProduct) {
        refuse("gift_card_purchase", PROMO_COPY.gift_card_purchase);
      } else if (!promoCodesOn) {
        refuse("disabled", PROMO_COPY.disabled);
      } else {
        const found = await findPromotionCode(env, promoCode);
        if (found === null) {
          throw new ClientError(PROMO_COPY.unavailable, 503, {
            promo: { code: promoCode, applied: false, reason: "unavailable" }
          });
        }
        const verdict = found
          ? evaluatePromotion(found, totalCents)
          : { valid: false, reason: "unknown", error: PROMO_COPY.unknown };
        if (!verdict.valid) {
          throw new ClientError(verdict.error, 400, {
            promo: {
              code: promoCode,
              applied: false,
              reason: verdict.reason,
              ...(verdict.minimumAmountCents
                ? { minimumAmountCents: verdict.minimumAmountCents }
                : {})
            }
          });
        }
        if (await isPromoExhaustedInD1(env, found)) {
          refuse("expired", PROMO_COPY.expired);
        }
        if (env && env.STATE_DB && found.id) {
          try {
            const vaultReward = await getRewardByPromoId(env.STATE_DB, found.id);
            if (vaultReward && vaultReward.status !== "active") {
              refuse("expired", PROMO_COPY.expired);
            }
            const refReward = await getReferralAttributionByRewardPromoId(env.STATE_DB, found.id);
            if (refReward && refReward.status !== "rewarded") {
              refuse("expired", PROMO_COPY.expired);
            }
          } catch (err) {
            console.warn("express-checkout: loyalty_rewards check failed:", err && err.message);
          }
        }
        if (await welcomeCodeOwnerHasOrdered(env, found)) {
          throw new ClientError(PROMO_COPY.first_order_only, 400, {
            promo: { code: promoCode, applied: false, reason: "rejected" }
          });
        }
        if (
          found.metadata &&
          found.metadata.purpose === "referral_friend" &&
          body &&
          typeof body.email === "string" &&
          body.email.trim()
        ) {
          let expressNorm = "";
          try {
            expressNorm = normalizeEmail(body.email);
          } catch {
            expressNorm = "";
          }
          if (expressNorm) {
            const expressCanon = canonicalEmailForDedupe(expressNorm);
            const expressCanonHash = await hashEmail(expressCanon);
            if (
              found.metadata.referrer_email_hash &&
              expressCanonHash === String(found.metadata.referrer_email_hash)
            ) {
              throw new ClientError(PROMO_COPY.first_order_only, 400, {
                promo: { code: promoCode, applied: false, reason: "rejected" }
              });
            }
            if (env && env.STATE_DB) {
              const expressHash = await hashEmail(expressNorm);
              if (
                (await hasReferredCanonical(env.STATE_DB, expressCanonHash)) ||
                (await hasPriorBuyerOrder(env.STATE_DB, {
                  emailHash: expressHash,
                  canonicalEmail: expressCanon
                }))
              ) {
                throw new ClientError(PROMO_COPY.first_order_only, 400, {
                  promo: { code: promoCode, applied: false, reason: "rejected" }
                });
              }
            }
          }
        }
        promoDiscountCents = Math.min(
          totalCents,
          Math.max(0, Number(verdict.estimatedDiscountCents) || 0)
        );
        const couponObj = found.coupon && typeof found.coupon === "object" ? found.coupon : null;
        promoCodeMeta = {
          promoId: String(found.id),
          couponId: couponObj && couponObj.id ? String(couponObj.id) : null,
          code: truncate(verdict.code || promoCode, 100),
          maxPromoRedemptions: Number(found.max_redemptions) || null,
          maxCouponRedemptions: couponObj ? Number(couponObj.max_redemptions) || null : null,
          stripePromoTimesRedeemed: Number(found.times_redeemed) || 0,
          stripeCouponTimesRedeemed: couponObj ? Number(couponObj.times_redeemed) || 0 : 0
        };
        metadata.discount_code = promoCodeMeta.code;
        promoOutcome = {
          code: metadata.discount_code,
          applied: true,
          estimatedDiscountCents: promoDiscountCents
        };
      }
    }

    // ---- Gift cards (up to 5), stacked with promo & covering shipping ---
    const rawGiftCardList = (() => {
      if (!body || typeof body !== "object") return [];
      const arr = body.giftCardCodes || body.gift_card_codes;
      if (Array.isArray(arr)) {
        return arr.filter((v) => typeof v === "string" && v.trim().length > 0);
      }
      const single = body.giftCardCode || body.gift_card_code;
      return typeof single === "string" && single.trim().length > 0 ? [single] : [];
    })();
    let appliedGiftCardDiscountCents = 0;
    let gcGoodsAppliedCents = 0;
    let gcShippingAppliedCents = 0;
    const activeGiftCardRedemptions = [];

    if (rawGiftCardList.length > 0) {
      if (cartHasGiftCardProduct) {
        throw new ClientError(
          "Gift cards cannot be used to buy another gift card. Remove the gift card code or check out separately.",
          400,
          { errorCode: "gift_card_purchase_conflict" }
        );
      }
      if (!env.GIFT_CARD_LEDGER) {
        throw new ClientError(
          "Gift cards are temporarily unavailable. Please try again shortly.",
          400,
          { errorCode: "gift_card_unavailable" }
        );
      }
      const uniqueCodes = [];
      const seenCodes = new Set();
      for (const rawCode of rawGiftCardList) {
        if (!isGiftCardCode(rawCode)) {
          throw new ClientError("That gift card code doesn't look right. Please check it.", 400, {
            errorCode: "gift_card_invalid_format"
          });
        }
        const normalized = normalizeCode(rawCode);
        if (!seenCodes.has(normalized)) {
          seenCodes.add(normalized);
          uniqueCodes.push(normalized);
        }
      }
      if (uniqueCodes.length > MAX_GIFT_CARDS_PER_ORDER) {
        throw new ClientError(
          `You can apply up to ${MAX_GIFT_CARDS_PER_ORDER} gift cards per order.`,
          400
        );
      }
      if (Object.keys(metadata).length + 8 > MAX_METADATA_KEYS) {
        throw new ClientError(
          "Please split orders of more than 12 gift cards into separate checkouts.",
          400,
          { errorCode: "too_many_gift_cards" }
        );
      }

      const remainingGoodsCents = Math.max(0, totalCents - promoDiscountCents);
      const maxCoverableCents = remainingGoodsCents + shippingCents;
      const evaluatedCards = [];
      let runningAvailable = 0;
      for (const code of uniqueCodes) {
        const ledger = giftCardLedger(env, code);
        let snapshot;
        try {
          snapshot = await ledger.getBalance();
        } catch (err) {
          if (err instanceof LedgerError) snapshot = null;
          else throw err;
        }
        let availableCents = snapshot && snapshot.issued ? snapshot.balanceCents : 0;
        const stillNeeded = Math.max(0, maxCoverableCents - runningAvailable);
        if (
          action === "create" &&
          snapshot &&
          snapshot.issued &&
          snapshot.pendingCents > 0 &&
          availableCents < stillNeeded
        ) {
          availableCents = await reclaimUnpaidHolds(
            env,
            ledger,
            availableCents,
            priorSessionIds(body)
          );
        }
        if (!(availableCents > 0)) {
          throw new ClientError(
            uniqueCodes.length === 1
              ? "That gift card has no balance left."
              : `Gift card ${ledger.code} has no balance left.`,
            400,
            uniqueCodes.length === 1 ? { errorCode: "gift_card_empty" } : undefined
          );
        }
        evaluatedCards.push({ code: ledger.code, availableCents });
        runningAvailable += availableCents;
      }

      let totalGcAppliedCents = Math.min(maxCoverableCents, runningAvailable);
      const dueAfterCardsCents = maxCoverableCents - totalGcAppliedCents;
      if (dueAfterCardsCents > 0 && dueAfterCardsCents < STRIPE_MIN_CHARGE_CENTS) {
        totalGcAppliedCents = Math.max(0, maxCoverableCents - STRIPE_MIN_CHARGE_CENTS);
      }
      appliedGiftCardDiscountCents = totalGcAppliedCents;
      gcGoodsAppliedCents = Math.min(remainingGoodsCents, totalGcAppliedCents);
      gcShippingAppliedCents = totalGcAppliedCents - gcGoodsAppliedCents;

      let remGoods = gcGoodsAppliedCents;
      let remShip = gcShippingAppliedCents;
      for (const card of evaluatedCards) {
        const takeGoods = Math.min(card.availableCents, remGoods);
        remGoods -= takeGoods;
        const takeShip = Math.min(card.availableCents - takeGoods, remShip);
        remShip -= takeShip;
        const applied = takeGoods + takeShip;
        if (applied > 0) {
          activeGiftCardRedemptions.push({
            code: card.code,
            availableCents: card.availableCents,
            appliedCents: applied,
            goodsCents: takeGoods,
            shippingCents: takeShip
          });
        }
      }

      if (activeGiftCardRedemptions.length > 0) {
        metadata.gift_card_redemptions = JSON.stringify(
          activeGiftCardRedemptions.map((r) => ({
            c: r.code,
            a: r.appliedCents,
            g: r.goodsCents,
            s: r.shippingCents
          }))
        );
        metadata.gift_card_redeemed_code = activeGiftCardRedemptions[0].code;
        metadata.gift_card_amount_applied_cents = String(appliedGiftCardDiscountCents);
        if (activeGiftCardRedemptions.length === 1) {
          metadata.gift_card_original_balance_cents = String(
            activeGiftCardRedemptions[0].availableCents
          );
        }
        if (gcShippingAppliedCents > 0) {
          metadata.gift_card_shipping_applied_cents = String(gcShippingAppliedCents);
        }
      }
    }

    const totalGoodsDiscountCents = promoDiscountCents + gcGoodsAppliedCents;
    const chargeShippingCents = Math.max(0, shippingCents - gcShippingAppliedCents);
    const taxEnabled = await isTaxEnabled(env, ctx);
    let taxCents = 0;
    let taxCalculationId = null;
    const pickupTaxAddress =
      isPickup && pickupEvent
        ? resolvePickupAddress({ upcoming: [pickupEvent] }, pickupLabelFor(pickupEvent))
        : null;
    const taxAddress = isPickup
      ? pickupTaxAddress || billingAddress
      : hasPhysicalItems
        ? shippingAddress
        : billingAddress || shippingAddress;
    const taxAddressSource = isPickup
      ? pickupTaxAddress
        ? "shipping"
        : "billing"
      : hasPhysicalItems
        ? "shipping"
        : "billing";
    if (taxEnabled) {
      const hasTaxableItems = hasTaxableExpressItems(lineItems, chargeShippingCents);
      const hasRequiredTaxAddress = Boolean(
        taxAddress && taxAddress.country && (taxAddress.country !== "US" || taxAddress.postal_code)
      );
      if (action === "create" && hasTaxableItems && !hasRequiredTaxAddress) {
        throw new ClientError(
          needsShipping
            ? "A valid US shipping address with ZIP code is required to calculate sales tax."
            : "A valid billing address is required to calculate sales tax.",
          400,
          {
            errorCode: needsShipping
              ? "express_shipping_tax_address_required"
              : "express_billing_tax_address_required"
          }
        );
      }
      if (hasTaxableItems && taxAddress && taxAddress.country) {
        const taxCalc = await calculateExpressTax(
          env,
          lineItems,
          totalGoodsDiscountCents,
          chargeShippingCents,
          taxAddress,
          taxAddressSource
        );
        if (!taxCalc.ok || (!taxCalc.skipped && !taxCalc.calculationId)) {
          if (taxCalc.status === 400 || taxCalc.status === 422) {
            throw new ClientError(
              needsShipping
                ? "We couldn't calculate sales tax for that shipping address. Please check your street, state, and ZIP code and try again."
                : "We couldn't calculate sales tax for that billing address. Please check your address and try again.",
              400,
              {
                taxError: true,
                errorCode: taxCalc.errorCode || "tax_address_invalid"
              }
            );
          }
          throw new ClientError(
            "Sales tax calculation is temporarily unavailable. Please try again in a moment.",
            503,
            {
              taxError: true,
              errorCode: taxCalc.errorCode || "tax_unavailable"
            }
          );
        }
        taxCents = taxCalc.taxCents;
        taxCalculationId = taxCalc.calculationId;
      }
    }

    const amountCents =
      Math.max(0, totalCents - totalGoodsDiscountCents) + chargeShippingCents + taxCents;
    const shippingRates = buildExpressShippingRates(
      needsShipping,
      chargeShippingCents,
      gcShippingAppliedCents
    );
    const displayLineItems = buildExpressDisplayLineItems(
      lineItems,
      promoDiscountCents,
      appliedGiftCardDiscountCents,
      shippingCents,
      taxCents
    );

    if (action === "quote") {
      return json(
        {
          ok: true,
          amountCents,
          subtotalCents: totalCents,
          discountCents: promoDiscountCents,
          giftCardDiscountCents: appliedGiftCardDiscountCents,
          giftCardShippingAppliedCents: gcShippingAppliedCents,
          shippingCents: chargeShippingCents,
          grossShippingCents: shippingCents,
          taxCents,
          taxCalculationId,
          currency: "usd",
          hasPhysicalItems,
          shippingRates,
          lineItems: displayLineItems,
          ...(promoOutcome ? { promo: promoOutcome } : {})
        },
        200,
        origin,
        env
      );
    }

    if (amountCents < STRIPE_MIN_CHARGE_CENTS) {
      throw new ClientError(
        "Use standard Checkout to complete orders covered in full by a gift card or discount.",
        400,
        { errorCode: "express_below_minimum" }
      );
    }

    metadata.yl_subtotal_cents = String(totalCents);
    metadata.yl_shipping_cents = String(chargeShippingCents);
    metadata.yl_tax_cents = String(taxCents);
    if (promoDiscountCents > 0) {
      metadata.yl_discount_cents = String(promoDiscountCents);
      metadata.promo_discount_cents = String(promoDiscountCents);
    }
    if (promoCodeMeta) {
      metadata.promo_id = promoCodeMeta.promoId;
      if (promoCodeMeta.couponId) metadata.promo_coupon_id = promoCodeMeta.couponId;
      metadata.promo_via = "express_pi";
    }
    if (needsShipping && shippingAddress && shippingAddress.country === "US") {
      metadata.yl_ship_country = shippingAddress.country;
      if (shippingAddress.state) {
        metadata.yl_ship_state = String(shippingAddress.state).toUpperCase();
      }
      if (shippingAddress.postal_code) {
        metadata.yl_ship_zip5 = String(shippingAddress.postal_code).slice(0, 5);
      }
    }
    if (taxCalculationId) metadata.yl_tax_calculation_id = truncate(taxCalculationId, 120);
    const serializedItemChunks = serializeExpressItemsChunks(lineItems);
    if (!serializedItemChunks) {
      throw new ClientError(
        "This cart has too many items for Express Checkout. Please use standard Checkout.",
        400
      );
    }
    Object.assign(metadata, serializedItemChunks);

    if (Object.keys(metadata).length > MAX_METADATA_KEYS) {
      throw new ClientError(
        "Please split orders of more than 12 gift cards into separate checkouts.",
        400,
        { errorCode: "too_many_gift_cards" }
      );
    }

    const params = new URLSearchParams();
    params.append("amount", String(amountCents));
    params.append("currency", "usd");
    params.append("automatic_payment_methods[enabled]", "true");

    const rawEmail = body && (body.email || body.receiptEmail || body.receipt_email);
    if (typeof rawEmail === "string" && rawEmail.trim() && rawEmail.includes("@")) {
      params.append("receipt_email", truncate(stripControlChars(rawEmail).trim(), 250));
    }
    if (needsShipping && shippingAddress && shippingAddress.country) {
      const shipName =
        (body && typeof body.shippingName === "string" && body.shippingName.trim()) ||
        (body && typeof body.name === "string" && body.name.trim()) ||
        "Express Checkout Customer";
      params.append("shipping[name]", truncate(stripControlChars(shipName), 200));
      params.append("shipping[address][country]", shippingAddress.country);
      if (shippingAddress.state) params.append("shipping[address][state]", shippingAddress.state);
      if (shippingAddress.postal_code) {
        params.append("shipping[address][postal_code]", shippingAddress.postal_code);
      }
      if (shippingAddress.city) params.append("shipping[address][city]", shippingAddress.city);
      if (shippingAddress.line1) params.append("shipping[address][line1]", shippingAddress.line1);
      if (shippingAddress.line2) params.append("shipping[address][line2]", shippingAddress.line2);
    }
    Object.keys(metadata).forEach((key) => {
      params.append(`metadata[${key}]`, metadata[key]);
    });

    const pi = await stripePost(env, "/payment_intents", params);
    if (!pi || !pi.id || !pi.client_secret) {
      throw new Error("Stripe rejected the express PaymentIntent");
    }
    createdPiId = pi.id;

    const checkoutHolds = holdsFromAllocation(items, allocation, CUSTOM_BOX_ID);
    const held = await reserveForCheckout(env, pi.id, checkoutHolds);
    if (!held.ok) {
      await cancelPaymentIntent(env, pi.id).catch(() => {});
      if (held.uncounted) throw new ClientError(TICKETS_UNCOUNTED_MESSAGE, 503);
      throw new ClientError(`Sold out: ${held.name}`, 400, unavailableDetails(held.refusal));
    }

    let promoReservedInD1 = false;
    if (promoCodeMeta && env && env.STATE_DB) {
      const promoHasCap = hasPromoRedemptionCap(promoCodeMeta);
      let promoRes = { ok: true };
      let promoErrored = false;
      try {
        promoRes = await reservePromoRedemption(env.STATE_DB, {
          sessionId: pi.id,
          promoId: promoCodeMeta.promoId,
          couponId: promoCodeMeta.couponId,
          code: promoCodeMeta.code,
          maxPromoRedemptions: promoCodeMeta.maxPromoRedemptions,
          maxCouponRedemptions: promoCodeMeta.maxCouponRedemptions,
          stripePromoTimesRedeemed: promoCodeMeta.stripePromoTimesRedeemed,
          stripeCouponTimesRedeemed: promoCodeMeta.stripeCouponTimesRedeemed
        });
      } catch (promoErr) {
        promoErrored = true;
        console.error("express-checkout: D1 promo_redemptions reserve failed:", promoErr);
        if (promoHasCap) {
          promoRes = { ok: false, reason: "unavailable" };
        }
      }
      if (!promoRes.ok) {
        await cancelPaymentIntent(env, pi.id).catch(() => {});
        await releaseInventoryForSession({ id: pi.id }, env, "promo-unwind").catch(() => {});
        if (promoRes.reason === "unavailable") {
          throw new ClientError(PROMO_COPY.unavailable, 503, {
            promo: { code: promoCodeMeta.code, applied: false, reason: "unavailable" }
          });
        }
        throw new ClientError(PROMO_COPY.expired, 400, {
          promo: { code: promoCodeMeta.code, applied: false, reason: "expired" }
        });
      }
      if (!promoErrored) {
        promoReservedInD1 = true;
      }
    }

    if (activeGiftCardRedemptions.length > 0) {
      const orderedToReserve = activeGiftCardRedemptions
        .slice()
        .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
      const reservedCards = [];
      let failedGiftCardCode = orderedToReserve[0].code;
      try {
        for (const card of orderedToReserve) {
          failedGiftCardCode = card.code;
          await giftCardLedger(env, card.code).reserve({
            sessionId: pi.id,
            cents: card.appliedCents
          });
          reservedCards.push(card);
        }
      } catch (err) {
        for (const prev of reservedCards) {
          await giftCardLedger(env, prev.code)
            .release({ sessionId: pi.id, reason: "checkout_unwind" })
            .catch(() => {});
        }
        if (promoReservedInD1 && env.STATE_DB) {
          await releasePromoRedemption(env.STATE_DB, pi.id).catch(() => {});
        }
        await cancelPaymentIntent(env, pi.id).catch(() => {});
        await releaseInventoryForSession({ id: pi.id }, env, "gift-card-unwind").catch(() => {});
        if (!(err instanceof LedgerError)) throw err;
        const conflictMsg =
          orderedToReserve.length === 1
            ? "That gift card balance changed; please re-apply it."
            : `Gift card ${failedGiftCardCode} balance changed; please check and re-apply it.`;
        throw new ClientError(conflictMsg, 409, {
          errorCode: "gift_card_conflict",
          giftCardCode: failedGiftCardCode
        });
      }
    }

    const piReclaimToken = await signReclaimToken(env, pi.id);
    return json(
      {
        clientSecret: pi.client_secret,
        client_secret: pi.client_secret,
        paymentIntentId: pi.id,
        ...(piReclaimToken ? { reclaimToken: piReclaimToken } : {}),
        amountCents,
        subtotalCents: totalCents,
        discountCents: promoDiscountCents,
        giftCardDiscountCents: appliedGiftCardDiscountCents,
        giftCardShippingAppliedCents: gcShippingAppliedCents,
        shippingCents: chargeShippingCents,
        grossShippingCents: shippingCents,
        taxCents,
        taxCalculationId,
        currency: "usd",
        hasPhysicalItems,
        shippingRates,
        lineItems: displayLineItems,
        ...(promoOutcome ? { promo: promoOutcome } : {})
      },
      200,
      origin,
      env
    );
  } catch (err) {
    if (createdPiId && !(err instanceof ClientError)) {
      await cancelPaymentIntent(env, createdPiId).catch(() => {});
    }
    if (err instanceof ClientError) {
      return json(clientErrorBody(err), err.status || 400, origin, env);
    }
    console.error("Express checkout failed:", err && err.stack ? err.stack : err);
    return json(
      { error: "Express checkout failed. Please try again.", errorCode: "express_checkout_failed" },
      400,
      origin,
      env
    );
  }
}

/**
 * The Worker entrypoint: one router in front of every endpoint on the money
 * path. JSON API routes share the CORS allowlist and `Cache-Control: no-store`
 * envelope (routes/http.js); public feeds (/catalog.json, /merchant-feed.xml)
 * send public cache headers and HTML routes (/gift-note, /unsubscribe,
 * /birthday-club/confirm) return rendered HTML.
 */
export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const route = routeOf(new URL(request.url).pathname);
    const known = route === "/checkout" || Object.hasOwn(ROUTES, route);

    if (request.method === "OPTIONS") {
      // Preflight for a route that does not exist still gets a CORS answer;
      // the POST behind it is what 404s. Answering differently here would let
      // an unauthenticated caller map the Worker's surface with OPTIONS alone.
      return preflight(origin, env);
    }
    if (!known) {
      return json({ error: "Not Found" }, 404, origin, env);
    }
    // GET /gift-note: the owner's printable gift note, opened from a signed link
    // in the order email (routes/gift-note.js). Carries its own token check.
    if (route === "/gift-note" && request.method === "GET") {
      try {
        return await handleGiftNote(request, env);
      } catch (err) {
        console.error("gift-note failed:", err && err.stack ? err.stack : err);
        return json({ error: "Something went wrong." }, 500, origin, env);
      }
    }
    // GET /gift-receipt: price-free gift receipt summary for a recipient
    // holding a signed gift_receipt HMAC token (routes/gift-receipt.js).
    if (route === "/gift-receipt" && request.method === "GET") {
      try {
        return await handleGiftReceipt(request, env, origin, ctx);
      } catch (err) {
        console.error("gift-receipt failed:", err && err.stack ? err.stack : err);
        return json({ error: "Something went wrong. Please try again." }, 500, origin, env);
      }
    }
    // GET /inventory: live stock counts (routes/inventory.js). Public and
    // read-only, so the origin check below is not needed for it either.
    if (route === "/inventory" && request.method === "GET") {
      try {
        return await handleInventory(request, env, origin, ctx);
      } catch (err) {
        console.error("inventory failed:", err && err.stack ? err.stack : err);
        return json({ error: "Live stock is unavailable." }, 503, origin, env);
      }
    }
    // GET /orders: the order history behind a one-time link
    // (routes/orders.js). The token is the credential; the origin check
    // below is for POSTs from a browser, which this is not.
    if (route === "/orders" && request.method === "GET") {
      try {
        return await handleOrdersList(request, env, origin, ctx);
      } catch (err) {
        console.error("orders failed:", err && err.stack ? err.stack : err);
        return json({ error: "Something went wrong. Please try again." }, 500, origin, env);
      }
    }
    // GET /unfulfilled-orders and /fulfillment/orders: listing orders for admin
    // fulfillment (routes/fulfillment.js), supporting ?scope=...
    // Enforce the Origin allowlist here too so untrusted sites cannot burn the
    // global admin-auth rate-limit bucket or trigger GitHub API round trips.
    if (
      (route === "/unfulfilled-orders" || route === "/fulfillment/orders") &&
      request.method === "GET"
    ) {
      if (origin && !isAllowedOrigin(origin, env)) {
        return json({ error: "Forbidden origin" }, 403, origin, env);
      }
      try {
        return await handleUnfulfilledOrders(request, env, origin);
      } catch (err) {
        console.error("fulfillment orders failed:", err && err.stack ? err.stack : err);
        return json({ error: "Failed to load unfulfilled orders." }, 500, origin, env);
      }
    }
    // Admin inventory listing (routes/fulfillment.js): same GitHub auth and
    // Origin allowlist as /fulfillment/orders. POST updates live on-hand stock.
    if (route === "/fulfillment/inventory" && request.method === "GET") {
      if (origin && !isAllowedOrigin(origin, env)) {
        return json({ error: "Forbidden origin" }, 403, origin, env);
      }
      try {
        return await handleFulfillmentInventoryGet(request, env, origin, ctx);
      } catch (err) {
        console.error("fulfillment inventory GET failed:", err && err.stack ? err.stack : err);
        return json({ error: "Failed to load inventory." }, 500, origin, env);
      }
    }
    // Lightweight readiness check (routes/health.js): public GET/HEAD, no-store.
    if (route === "/health" && (request.method === "GET" || request.method === "HEAD")) {
      try {
        const res = await handleHealth(request, env, origin);
        return request.method === "HEAD"
          ? new Response(null, { status: res.status, headers: res.headers })
          : res;
      } catch (err) {
        console.error("health failed:", err && err.stack ? err.stack : err);
        const failRes = json({ ok: false, service: "yallternative-checkout" }, 503, origin, env);
        return request.method === "HEAD"
          ? new Response(null, { status: failRes.status, headers: failRes.headers })
          : failRes;
      }
    }
    // Live edge catalog JSON & Google Merchant Center RSS feed (routes/live-feeds.js).
    if (route === "/catalog.json" && request.method === "GET") {
      try {
        return await handleCatalogJson(request, env, origin, ctx, { loadCatalog });
      } catch (err) {
        console.error("catalog.json failed:", err && err.stack ? err.stack : err);
        return json({ error: "Catalog is temporarily unavailable." }, 503, origin, env);
      }
    }
    if (route === "/merchant-feed.xml" && request.method === "GET") {
      try {
        return await handleMerchantFeed(request, env, origin, ctx, { loadCatalog });
      } catch (err) {
        console.error("merchant-feed.xml failed:", err && err.stack ? err.stack : err);
        return new Response("Merchant feed is temporarily unavailable.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
        });
      }
    }
    // Human-clickable unsubscribe confirmation page (GET renders a form that
    // POSTs back here, so email link prefetchers never opt anyone out while
    // human clicks in any mail client work cleanly).
    if (route === "/unsubscribe" && request.method === "GET") {
      try {
        return await handleUnsubscribeGet(request, env, origin);
      } catch (err) {
        console.error("unsubscribe GET failed:", err && err.stack ? err.stack : err);
        return renderUnsubscribeErrorResponse(request, env, 500);
      }
    }
    // Same shape for the birthday-change link (routes/retention.js): the GET
    // a mail scanner makes changes nothing; the button's POST does.
    if (route === "/birthday-club/confirm" && request.method === "GET") {
      try {
        return await handleBirthdayConfirmGet(request, env, origin);
      } catch (err) {
        console.error("birthday confirm GET failed:", err && err.stack ? err.stack : err);
        return json({ error: "That link is temporarily unavailable." }, 500, origin, env);
      }
    }
    // GET-only routes must reject POST with 405 rather than falling through.
    // Note: /inventory intentionally allows POST via ROUTES (see
    // worker-inventory.test.js) and /gift-note stays unchanged.
    const GET_ONLY_ROUTES = new Set([
      "/orders",
      "/gift-receipt",
      "/unfulfilled-orders",
      "/fulfillment/orders",
      "/health",
      "/catalog.json",
      "/merchant-feed.xml"
    ]);
    if (request.method !== "POST" || GET_ONLY_ROUTES.has(route)) {
      return json({ error: "Method Not Allowed" }, 405, origin, env);
    }
    // Reject cross-site callers outright. A request with NO Origin header is
    // allowed through (server-to-server traffic such as Stripe's webhook), and
    // stateless HMAC-token-authenticated email actions (/unsubscribe,
    // /birthday-club/confirm) are exempted so webmail / Origin: null form posts
    // are still honored.
    const TOKEN_AUTH_POST_ROUTES = new Set(["/unsubscribe", "/birthday-club/confirm"]);
    if (origin && !TOKEN_AUTH_POST_ROUTES.has(route) && !isAllowedOrigin(origin, env)) {
      return json({ error: "Forbidden origin" }, 403, origin, env);
    }

    if (route === "/checkout") return handleCheckout(request, env, ctx, origin);

    try {
      return await ROUTES[route](request, env, origin, ctx);
    } catch (err) {
      if (err instanceof ClientError) {
        if (route === "/unsubscribe" && wantsUnsubscribeHtml(request)) {
          return renderUnsubscribeErrorResponse(request, env, err.status || 400);
        }
        return json(clientErrorBody(err), err.status || 400, origin, env);
      }
      console.error(`Route ${route} failed:`, err && err.stack ? err.stack : err);
      if (route === "/unsubscribe" && wantsUnsubscribeHtml(request)) {
        return renderUnsubscribeErrorResponse(request, env, 500);
      }
      return json({ error: "Something went wrong. Please try again." }, 500, origin, env);
    }
  },

  /**
   * Cron (wrangler.toml `[triggers]`, hourly). Runs each maintenance, sync,
   * notification, and queue-drain step in order (see `steps` below):
   *
   *   - Retention sweeps for webhook events, burned magic-link tokens,
   *     analytics sends, known admin tokens, order emails, email queue,
   *     stale inventory holds, and Square sales.
   *   - Square POS reconciliation and ship-notice metadata sweep.
   *   - Scheduled customer/owner jobs: birthday club (9am ET, idempotent per
   *     member per year), restock alerts, low-stock check, order digest,
   *     market reminders, and reaction export.
   *   - Email queue drain for everything whose `send_after` has passed.
   *
   * Everything here is idempotent, so a missed tick costs a delay and nothing
   * else, and a doubled tick sends nothing twice. Failures are logged and do
   * not stop the later steps -- a birthday that cannot be minted must not also
   * stop the queued emails from going out.
   */
  async scheduled(event, env, ctx) {
    if (!env.STATE_DB) return;
    ctx.waitUntil(
      (async () => {
        const [
          { sweepOldEvents },
          { sweepBurnedTokens },
          { ensureSchema },
          { d1ErrorMessage, getJobState, isTransientD1Error, nyClock, setJobState, withD1Retry },
          retention,
          jobs
        ] = await Promise.all([
          import("./state/webhook-events.js"),
          import("./state/magic-link.js"),
          import("./state/migrations.js"),
          import("./state/job-state.js"),
          import("./state/retention.js"),
          import("./routes/retention-emails.js")
        ]);
        const now =
          event && Number.isFinite(event.scheduledTime) ? event.scheduledTime : Date.now();
        try {
          await withD1Retry(() => ensureSchema(env.STATE_DB), { label: "cron:ensureSchema" });
        } catch (err) {
          const errorText = d1ErrorMessage(err);
          console.error("cron: ensureSchema failed:", (err && err.stack) || errorText);
          alertOwner(env, ctx, {
            key: "cron:ensure-schema",
            subject: "The hourly cron could not initialize the database schema",
            now,
            windowMs: ALERT_WINDOW_MS,
            details: {
              job: "ensureSchema",
              error: errorText,
              "what happens": "all hourly steps were skipped; retried next hour"
            }
          });
          return;
        }

        // Daily/monthly jobs self-retry on the next hourly tick, so a single
        // transient D1 blip is logged instead of paging immediately, and a
        // persistent failure emails at most once every 24 hours. The 7 90-day
        // maintenance DELETE sweeps also debounce transient D1 errors so a
        // brief D1 reset cannot fire up to seven emails in one tick; non-
        // transient errors on hourly sweeps still alert immediately.
        const cronCadence = {
          "birthday club": "daily",
          "low-stock check": "daily",
          "order digest": "daily",
          "market reminders": "daily",
          "workshop reminders": "daily",
          "reaction export": "monthly"
        };
        const maintenanceSweeps = new Set([
          "webhook-events sweep",
          "burned-token sweep",
          "order-auth-codes sweep",
          "analytics-send sweep",
          "known-token sweep",
          "order-email sweep",
          "email-queue sweep",
          "square-sales sweep"
        ]);
        const retrySweep = (label, fn) => () => withD1Retry(fn, { label: `cron:${label}` });

        // Run the 7 90-day retention DELETE sweeps once per NY calendar day
        // instead of every hour (~160 fewer D1 range scans/day). The marker is
        // written only after all 7 succeed so a failure retries next hour.
        // `inventory hold sweep` (35-minute hold TTL) ALWAYS runs hourly.
        const RETENTION_SWEEPS_JOB = "retention-sweeps";
        const todayNy = nyClock(now).day;
        let runRetentionSweeps;
        let retentionGateFailed = false;
        try {
          runRetentionSweeps = (await getJobState(env.STATE_DB, RETENTION_SWEEPS_JOB)) !== todayNy;
        } catch (err) {
          retentionGateFailed = true;
          runRetentionSweeps = false;
          console.warn(
            "cron: retention-sweeps gate read failed; skipping 90-day sweeps this hour:",
            d1ErrorMessage(err)
          );
        }
        const retentionSweepLabels = [];
        const failedSteps = new Set();

        const steps = [
          ...(runRetentionSweeps
            ? [
                [
                  "webhook-events sweep",
                  retrySweep("webhook-events sweep", () => sweepOldEvents(env.STATE_DB))
                ],
                [
                  "burned-token sweep",
                  retrySweep("burned-token sweep", () => sweepBurnedTokens(env.STATE_DB))
                ],
                /* Expired 6-digit cart sign-in challenges (`order_auth_codes`). */
                [
                  "order-auth-codes sweep",
                  retrySweep("order-auth-codes sweep", async () =>
                    (await import("./state/orders.js")).sweepExpiredOrderAuthCodes(env.STATE_DB)
                  )
                ],
                /* One row per paid order, kept 90 days so a very late Stripe
                   redelivery still cannot double-book revenue in Umami. Without a
                   sweeper this table would be the only one in the schema that grows
                   forever. */
                [
                  "analytics-send sweep",
                  retrySweep("analytics-send sweep", async () =>
                    (await import("./state/analytics-sends.js")).sweepAnalyticsSends(env.STATE_DB)
                  )
                ],
                /* The fulfilment dashboard's remembered GitHub sign-ins, by digest
                   (routes/fulfillment.js): a row older than 90 days grants nothing,
                   and without this sweep every token ever used stayed forever. */
                [
                  "known-token sweep",
                  retrySweep("known-token sweep", async () =>
                    (await import("./routes/fulfillment.js")).sweepKnownTokens(env.STATE_DB)
                  )
                ],
                /* One row per order that has been told it shipped, kept 90 days so a
                   late edit to the fulfilment metadata cannot send the notice twice.
                   Same reason as the row above: without a sweeper it grows forever. */
                [
                  "order-email sweep",
                  retrySweep("order-email sweep", async () =>
                    (await import("./state/order-emails.js")).sweepOrderEmails(env.STATE_DB)
                  )
                ],
                [
                  "email-queue sweep",
                  retrySweep("email-queue sweep", () => retention.sweepEmailQueue(env.STATE_DB))
                ],
                /* One row per Square order counted off the shelf, kept 90 days so a
                   late full refund can put back what was taken. Swept for the same
                   reason as the rows above: without it the table grows forever. */
                [
                  "square-sales sweep",
                  retrySweep("square-sales sweep", async () =>
                    (await import("./state/square-sync.js")).sweepSquareSales(env.STATE_DB)
                  )
                ]
              ]
            : []),
          /* Inventory holds whose Stripe session died without the expiry
             webhook arriving: released 35 minutes after they were taken (14
             days for a delayed payment still clearing) so a lost event
             cannot keep the last unit off the shelf
             (workers/state/inventory.js). */
          [
            "inventory hold sweep",
            retrySweep("inventory hold sweep", async () => {
              const beforeRelease = async (sessionId) => {
                if (typeof sessionId === "string" && sessionId.startsWith("pi_")) {
                  const canceled = await cancelPaymentIntent(env, sessionId);
                  if (!canceled) {
                    console.warn(
                      `inventory hold sweep: could not cancel stale PaymentIntent ${sessionId}; leaving hold active`
                    );
                    return false;
                  }
                }
                if (env.STATE_DB) {
                  await releasePromoRedemption(env.STATE_DB, sessionId).catch(() => {});
                }
                return true;
              };
              const inv = await (
                await import("./state/inventory.js")
              ).sweepStaleHolds(env.STATE_DB, undefined, undefined, { beforeRelease });
              const promo = await sweepStalePromoHolds(env.STATE_DB, undefined, undefined, {
                beforeRelease
              });
              return { ...inv, promoReleased: promo.released, promoSkipped: promo.skipped };
            })
          ],
          /* The market register (routes/square-webhook.js): re-read Square's
             item list so a SKU fixed in the Square Dashboard maps within the
             hour, then write the live count of every mapped product back to
             the register. A no-op until SQUARE_ACCESS_TOKEN is set. */
          [
            "square sync",
            async () => (await import("./routes/square-webhook.js")).runSquareReconcile(env, ctx)
          ],
          /* The ship notice's real trigger: Stripe fires no event for a
             metadata edit on a PaymentIntent, so the hourly tick looks for
             orders marked shipped instead (routes/ship-notice.js). */
          [
            "ship-notice sweep",
            async () => (await import("./routes/ship-notice.js")).runShipNoticeSweep(env, ctx)
          ],
          ["birthday club", () => jobs.runBirthdayClub(env, ctx)],
          [
            "restock alerts",
            async () => (await import("./routes/restock.js")).runRestockAlerts(env, ctx)
          ],
          [
            "low-stock check",
            async () => (await import("./routes/restock.js")).runLowStockCheck(env, ctx, now)
          ],
          [
            "order digest",
            async () => (await import("./routes/order-digest.js")).runOrderDigest(env, ctx)
          ],
          [
            "market reminders",
            async () => (await import("./routes/market-alerts.js")).runMarketReminders(env, ctx)
          ],
          [
            "workshop reminders",
            async () =>
              (await import("./routes/workshop-reminders.js")).runWorkshopReminders(env, ctx, now)
          ],
          [
            "reaction export",
            async () => (await import("./routes/reaction-export.js")).runReactionExport(env, ctx)
          ],
          [
            "scheduled gift cards",
            async () =>
              (await import("./routes/gift-card-deliveries.js")).runScheduledGiftCardDeliveries(
                env,
                ctx,
                now
              )
          ],
          ["email queue drain", () => jobs.drainEmailQueue(env, ctx)]
        ];
        const transientD1Failures = [];
        for (const [label, run] of steps) {
          const cadence = cronCadence[label] || "hourly";
          const debounceTransient = cadence !== "hourly" || maintenanceSweeps.has(label);
          if (maintenanceSweeps.has(label)) retentionSweepLabels.push(label);
          const alertKey = `cron:${label}`.replace(/\s+/g, "-");
          try {
            await run();
            if (debounceTransient) await clearTransientFailure(alertKey);
          } catch (err) {
            failedSteps.add(label);
            const errorText = d1ErrorMessage(err);
            console.error(`cron: ${label} failed:`, (err && err.stack) || errorText);
            if (isTransientD1Error(err)) {
              transientD1Failures.push({
                label,
                alertKey,
                cadence,
                debounced: debounceTransient,
                errorText
              });
              continue;
            }
            alertOwner(env, ctx, {
              key: alertKey,
              subject: `The ${cadence} "${label}" job failed`,
              now,
              windowMs: cadence !== "hourly" ? DAILY_ALERT_WINDOW_MS : ALERT_WINDOW_MS,
              details: {
                job: label,
                error: errorText,
                "what happens": "the other hourly jobs still ran; this one is retried next hour"
              }
            });
          }
        }
        if (
          runRetentionSweeps &&
          !retentionGateFailed &&
          retentionSweepLabels.length > 0 &&
          retentionSweepLabels.every((label) => !failedSteps.has(label))
        ) {
          try {
            await setJobState(env.STATE_DB, RETENTION_SWEEPS_JOB, todayNy, now);
          } catch (err) {
            console.warn("cron: could not record retention-sweeps marker:", d1ErrorMessage(err));
          }
        }
        if (transientD1Failures.length === 0) {
          await clearTransientFailure("cron:d1-outage");
        } else if (transientD1Failures.length === 1) {
          const failure = transientD1Failures[0];
          let shouldAlert = true;
          if (failure.debounced) {
            const streak = await recordTransientFailure(failure.alertKey, { now });
            if (!streak.shouldAlert) {
              console.warn(
                `cron: ${failure.label} hit transient D1 error (${streak.count}/${TRANSIENT_ALERT_MIN_FAILURES}); holding alert until next consecutive failure`
              );
              shouldAlert = false;
            }
          }
          if (shouldAlert) {
            alertOwner(env, ctx, {
              key: failure.alertKey,
              subject: `The ${failure.cadence} "${failure.label}" job failed`,
              now,
              windowMs: failure.debounced ? DAILY_ALERT_WINDOW_MS : ALERT_WINDOW_MS,
              details: {
                job: failure.label,
                error: failure.errorText,
                "what happens": "the other hourly jobs still ran; this one is retried next hour"
              }
            });
          }
        } else {
          // Collapse multi-step transient D1 failures into a single outage alert
          // instead of sending one email per cron step.
          const allDebounced = transientD1Failures.every((f) => f.debounced);
          let shouldAlert = true;
          if (allDebounced) {
            const streak = await recordTransientFailure("cron:d1-outage", { now });
            if (!streak.shouldAlert) {
              console.warn(
                `cron: D1 outage hit ${transientD1Failures.length} jobs (${streak.count}/${TRANSIENT_ALERT_MIN_FAILURES}); holding alert until next consecutive failure`
              );
              shouldAlert = false;
            }
          }
          if (shouldAlert) {
            alertOwner(env, ctx, {
              key: "cron:d1-outage",
              subject: `D1 outage affected ${transientD1Failures.length} scheduled jobs`,
              now,
              windowMs: allDebounced ? DAILY_ALERT_WINDOW_MS : ALERT_WINDOW_MS,
              details: {
                jobs: transientD1Failures.map((f) => f.label).join(", "),
                count: transientD1Failures.length,
                error: transientD1Failures[0].errorText,
                "what happens": "non-D1 jobs still ran; failing jobs retry next hour"
              }
            });
          }
        }
      })()
    );
  }
};

/**
 * A `[[durable_objects.bindings]]` entry is only valid when the Worker's `main`
 * module exports the binding's `class_name`. These two lines are what make
 * GIFT_CARD_LEDGER and RATE_LIMIT_COUNTER in wrangler.toml legal -- remove
 * either one and `wrangler deploy` fails outright.
 */
export { GiftCardLedger } from "./state/gift-card-ledger.js";
export { RateLimitCounter } from "./state/rate-limit.js";

export {
  isTaxEnabled,
  loadCatalog,
  loadEvents,
  findEntry,
  pickupLabelFor,
  findPickupEvent,
  resolvePickupAddress,
  normalizeVariantLabel,
  findVariantOption,
  hasVariantOptions,
  validateGiftRecipientEmail,
  resolveFreeGift,
  resolveFreeGiftThresholdCents,
  applyFreeGift,
  resolveGiftWrap,
  FREE_GIFT_LINE_NAME,
  resolveBundlePriceDollars,
  resolveUnitAmountCents,
  resolveGiftCardAmountCents,
  resolveCustomBoxCents,
  resolveFreeShippingThresholdCents,
  isQualifying2ozSalve,
  itemMatchesVolumeRule,
  getVolumePricingRules,
  hasTaxableExpressItems
};
