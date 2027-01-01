/**
 * @fileoverview Pure pickup-market and workshop calendar helpers shared by
 * `workers/checkout.js`, `workers/checkout-internals.js`,
 * `workers/routes/workshop-reminders.js`, and `workers/routes/stripe-webhook.js`.
 *
 * Kept separate from `workers/routes/stripe-webhook.js` so `yallternative-checkout`
 * can bundle pickup labels and workshop reminders without pulling in the Stripe
 * webhook fulfillment handler or analytics module.
 */

import { oneLine } from "./http.js";

export function pickupLabelFor(evt) {
  if (!evt) return "";
  return `${evt.name || "Pop-up Market"} — ${evt.dateLabel || ""} (${evt.location || "Landrum, SC"})`;
}

export function pickupEventLocation(evt) {
  if (!evt) return "";
  const venue = oneLine(evt.venue);
  const address = oneLine(evt.address);
  const city = oneLine(evt.location);
  const zip = oneLine(evt.zip);
  if (!venue && !address) {
    if (!city) return "";
    return zip && !city.includes(zip) ? `${city} ${zip}` : city;
  }
  const where = [venue, address, city].filter(Boolean).join(", ");
  return zip && !where.includes(zip) ? `${where} ${zip}` : where;
}

export function pickupGoogleMapsUrl(evt) {
  const dest = pickupEventLocation(evt) || oneLine(evt && evt.name);
  if (!dest) return "";
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
}

function nextDayStamp(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}${mo}${day}`;
}

export function buildGoogleCalendarUrl(
  evt,
  { datePattern, defaultName, formatTitle, defaultNote }
) {
  if (!evt) return "";
  const startMatch = datePattern.exec(String(evt.date || "").trim());
  if (!startMatch) return "";
  const startRaw = startMatch[1];
  const endMatch = datePattern.exec(String(evt.endDate || "").trim());
  const endRaw = endMatch ? endMatch[1] : startRaw;
  const startStamp = startRaw.replace(/-/g, "");
  const endStamp = nextDayStamp(endRaw);
  if (!endStamp) return "";
  const name = oneLine(evt.name) || defaultName;
  const title = name.includes("Y'allternative") ? name : formatTitle(name);
  const dateLabel = oneLine(evt.dateLabel);
  const note = oneLine(evt.note) || defaultNote;
  const details = (dateLabel ? `When: ${dateLabel}\n\n` : "") + note;
  const location = pickupEventLocation(evt) || "Landrum, SC";
  return (
    "https://calendar.google.com/calendar/render?action=TEMPLATE" +
    `&text=${encodeURIComponent(title)}` +
    `&dates=${encodeURIComponent(`${startStamp}/${endStamp}`)}` +
    `&details=${encodeURIComponent(details)}` +
    `&location=${encodeURIComponent(location)}`
  );
}

export function workshopGoogleCalendarUrl(evt) {
  return buildGoogleCalendarUrl(evt, {
    datePattern: /^(\d{4}-\d{2}-\d{2})/,
    defaultName: "Y'allternative Living Workshop",
    formatTitle: (name) => `${name} — Y'allternative Living`,
    defaultNote: "Your reserved workshop seat with Y'allternative Living."
  });
}
