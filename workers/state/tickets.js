/**
 * @fileoverview Workshop tickets, as catalogue entries.
 *
 * A workshop or class is a CMS entry in `assets/data/events.json`'s
 * `workshops` list (admin/config.yml, "Workshops & classes"). When it has a
 * price and a number of spots, and no outside ticket link, tickets are sold on
 * the site: the events page renders a Buy Tickets button whose cart line id is
 * `ticket-<workshop id>`, and this module turns the same entry into a catalogue
 * entry the Worker treats like any other tracked product -- priced server-side
 * from the CMS, capped by the inventory ledger (spots = `stock`), held while a
 * Stripe session is open and committed when it is paid.
 *
 * Every reader of the ledger MUST see the same tickets:
 *   - workers/checkout.js loadCatalog() (the money path), and
 *   - workers/state/site-data.js loadProductIndex() (/api/inventory, and the
 *     Square register in routes/square-webhook.js).
 * syncInventory() marks any PRODUCT row the tracked list it is given does not
 * name as untracked, and an untracked row reseeds FROM SCRATCH the next time
 * it is tracked. Hence one helper here for the list, and one sync for every
 * reader -- workers/state/inventory.js syncFromCatalog(), which refuses to
 * sync at all when the calendar could not be read. A ticket row is never
 * marked untracked in the first place (a stale events.json copy, or the day
 * after the workshop, drops it from the list without touching its seats), so
 * a workshop postponed under its stamped id resumes its count.
 *
 * The workshop id is the CMS `id` when set, else the same slug of
 * "<name> <date>" scripts/build-site-data.js ensureEventId() assigns, so the
 * id on the page and the id the Worker prices are one and the same without
 * the CMS having to store it. scripts/worker-tickets.test.js pins the two
 * slug functions together against the real events.json.
 */

export const TICKET_ID_PREFIX = "ticket-";
/** How every ticket's Stripe line name starts (ticketName). The order digest
    reads it to tell a ticket from something to pack. */
export const TICKET_NAME_PREFIX = "Ticket: ";
export const TICKET_CATEGORY = "workshops";

/** Mirror of scripts/build-site-data.js slugify(). Keep them identical. */
export function slugify(text) {
  if (!text) return "";
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The id a workshop is known by on the page and in the ledger. */
export function workshopIdOf(workshop) {
  if (!workshop || typeof workshop !== "object") return "";
  if (typeof workshop.id === "string" && workshop.id.trim()) return workshop.id.trim();
  return slugify([workshop.name, workshop.date].filter(Boolean).join(" "));
}

/** Today's calendar date in America/New_York, YYYY-MM-DD. */
export function easternToday(now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(now));
}

/**
 * True when "Tickets available" was actually filled in: a number, or a
 * string with a digit in it. Mirror of scripts/build-site-data.js
 * workshopSpotsGiven(). A blank CMS number field is saved as null or "",
 * and Number(null) and Number("") are both 0 -- so a workshop whose spots
 * were simply not typed yet used to sell out on the card and in checkout
 * while the build said "Tickets coming soon" (red team, 2026-10-09).
 */
export function spotsGiven(value) {
  if (typeof value === "number") return true;
  return typeof value === "string" && value.trim() !== "";
}

/**
 * True when this workshop sells its tickets on the site: a positive price,
 * a whole number of spots that was actually given (spotsGiven), and no
 * outside ticket link (a workshop sold on Square or Eventbrite links out
 * instead and is not sold here).
 */
export function sellsTicketsOnSite(workshop) {
  if (!workshop || typeof workshop !== "object") return false;
  if (typeof workshop.ticketUrl === "string" && workshop.ticketUrl.trim()) return false;
  if (!spotsGiven(workshop.spots)) return false;
  const price = Number(workshop.price);
  const spots = Number(workshop.spots);
  return Number.isFinite(price) && price > 0 && Number.isInteger(spots) && spots >= 0;
}

/**
 * The ticket image as a path on this site, or null. checkout.js prefixes it
 * with SITE_ORIGIN, so an outside URL typed into the CMS would come out as
 * `https://site/https://...` -- a broken image on the Stripe page. The CMS
 * field no longer takes URLs (admin/config.yml `choose_url: false`); a
 * hand-edited one falls back to the logo here.
 */
function siteImagePath(image) {
  if (typeof image !== "string" || !image.trim()) return null;
  const value = image.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//")) return null;
  return value;
}

function ticketName(workshop) {
  const when = workshop.dateLabel || workshop.date || "";
  const where = [workshop.venue, workshop.location].filter(Boolean).join(", ");
  const detail = [when, where].filter(Boolean).join(" · ");
  return `${TICKET_NAME_PREFIX}${workshop.name}${detail ? ` (${detail})` : ""}`;
}

/**
 * Catalogue entries for every workshop selling tickets on the site whose last
 * day has not passed (Eastern time -- the day after, it is gone from the
 * calendar and from here, and nobody can buy a ticket to it).
 *
 * @param {object} events events.json as published
 * @param {string} todayStr YYYY-MM-DD, Eastern
 * @returns {object[]} `{id, name, category, price, stock, image, isTicket, workshopId}`
 */
export function ticketEntriesOf(events, todayStr) {
  const list = events && Array.isArray(events.workshops) ? events.workshops : [];
  const out = [];
  const seen = new Set();
  for (const workshop of list) {
    if (!sellsTicketsOnSite(workshop) || !workshop.name) continue;
    const lastDay = String(workshop.endDate || workshop.date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDay) || lastDay < todayStr) continue;
    const workshopId = workshopIdOf(workshop);
    if (!workshopId || seen.has(workshopId)) continue;
    seen.add(workshopId);
    out.push({
      id: TICKET_ID_PREFIX + workshopId,
      name: ticketName(workshop),
      category: TICKET_CATEGORY,
      price: Math.round(Number(workshop.price) * 100) / 100,
      stock: Number(workshop.spots),
      image: siteImagePath(workshop.image),
      isTicket: true,
      workshopId,
      workshopDate: lastDay
    });
  }
  return out;
}
