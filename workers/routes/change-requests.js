/**
 * @fileoverview POST /api/orders/change-request -- authenticated pre-fulfillment
 * cancel and shipping-address edit requests from /orders.html.
 *
 * Verified buyers arrive from /orders.html holding the signed 60-minute
 * `order_claim` bearer token minted by GET /api/orders (sealed `email_hash`).
 *
 * DESIGN & GUARDRAILS
 *   - D1-first: the non-PII change request record (`order_change_requests`) is
 *     written with a generated `YL-CR-XXXX-XXXX` reference BEFORE any Resend
 *     email goes out. If D1 fails, the caller gets 503 rather than a false
 *     confirmation.
 *   - Zero PII in D1 or logs: customer street addresses, recipient names, raw
 *     email addresses, and free-text notes are NEVER stored in D1 or logged to
 *     Worker console output. Replacement shipping address fields are delivered
 *     ONLY in the urgent Resend email to ORDER_NOTIFY_EMAIL.
 *   - Post-purchase email suppression: on `cancel_order`, pending retention /
 *     review emails for that order are marked `skipped` via
 *     `cancelPendingOrderEmails`.
 *   - Rate limits: IP (5 / 10 min) and per-`email_hash` (5 / hour), matching
 *     workers/routes/claims.js to prevent email flooding.
 */

import { ClientError, cleanText, escapeHtml, readJson } from "./http.js";
import { shortOrderRef } from "../state/orders.js";
import { normalizeEmail } from "../state/retention.js";
import { loadEvents } from "../state/site-data.js";
import { lookupPickupEvent } from "../checkout-internals.js";
import { pickupLabelFor } from "./stripe-webhook.js";
import {
  CHANGE_REQUEST_TYPES,
  findActiveChangeRequest,
  findOrderForChangeRequest,
  getAllowedChangeActions,
  hasSentGiftCardDelivery,
  recordChangeRequest
} from "../state/change-requests.js";
import { generateReferenceCode } from "./gift-cards.js";
import {
  CANONICAL_ORDERS_EMAIL,
  emailP,
  renderEmailShell,
  renderKeyValueTable,
  renderQuoteWell
} from "./email-shell.js";
import { runOrderSelfService } from "./order-self-service.js";

export const CHANGE_REQUEST_IP_RATE_LIMIT = { limit: 5, period: 600 };
export const CHANGE_REQUEST_EMAIL_RATE_LIMIT = { limit: 5, period: 3600 };

const MAX_NOTES_LENGTH = 1000;
const MAX_FIELD_LENGTH = 160;

/** 50 US states + DC + US territories accepted for domestic shipping. */
export const US_STATE_CODES = new Set([
  "AL",
  "AK",
  "AZ",
  "AR",
  "CA",
  "CO",
  "CT",
  "DE",
  "DC",
  "FL",
  "GA",
  "HI",
  "ID",
  "IL",
  "IN",
  "IA",
  "KS",
  "KY",
  "LA",
  "ME",
  "MD",
  "MA",
  "MI",
  "MN",
  "MS",
  "MO",
  "MT",
  "NE",
  "NV",
  "NH",
  "NJ",
  "NM",
  "NY",
  "NC",
  "ND",
  "OH",
  "OK",
  "OR",
  "PA",
  "PR",
  "RI",
  "SC",
  "SD",
  "TN",
  "TX",
  "UT",
  "VT",
  "VA",
  "WA",
  "WV",
  "WI",
  "WY",
  "VI",
  "GU",
  "AS",
  "MP"
]);

const REQUEST_TYPE_LABELS = {
  cancel_order: "Cancel order",
  edit_address: "Update shipping address",
  transfer_seat: "Transfer workshop seat",
  reschedule_pickup: "Move pickup to another market",
  convert_to_shipping: "Switch to US shipping"
};

const BAD_SESSION_MESSAGE =
  "Your order session has expired or is invalid. Request a fresh link on Your Orders to submit a change request.";

function money(cents, currency) {
  const value = Number(cents);
  if (!Number.isFinite(value)) return "";
  const code = String(currency || "usd").toUpperCase();
  const whole = Math.round(value);
  if (code === "USD") {
    return whole % 100 === 0 ? `$${whole / 100}` : `$${(whole / 100).toFixed(2)}`;
  }
  return `${code} ${(whole / 100).toFixed(2)}`;
}

/**
 * Generates a Crockford base32 change-request reference (`YL-CR-XXXX-XXXX`),
 * matching `claimReference` (`YL-RC-...`) and `safetyReference` (`YL-AE-...`).
 */
export function changeRequestReference(getRandomValues) {
  return generateReferenceCode("CR", getRandomValues);
}

/**
 * Validates US shipping address fields for `edit_address` requests.
 * Throws ClientError (400) if required fields are missing or invalid.
 *
 * @param {object} raw
 * @returns {{name: string, line1: string, line2: string, city: string, state: string, postalCode: string}}
 */
export function validateUsShippingAddress(raw) {
  const addr = raw && typeof raw === "object" ? raw : {};
  const name = cleanText(addr.name || addr.recipient_name || addr.recipientName, MAX_FIELD_LENGTH);
  const line1 = cleanText(addr.line1 || addr.street || addr.address1, MAX_FIELD_LENGTH);
  const line2 = cleanText(addr.line2 || addr.apt || addr.address2, MAX_FIELD_LENGTH);
  const city = cleanText(addr.city, 100);
  const state = cleanText(addr.state, 16).toUpperCase();
  const postalCode = cleanText(addr.postal_code || addr.postalCode || addr.zip || addr.zipCode, 20);

  if (!line1) {
    throw new ClientError("Street address is required to update your shipping address.", 400);
  }
  if (!city) {
    throw new ClientError("City is required to update your shipping address.", 400);
  }
  if (!state || !US_STATE_CODES.has(state)) {
    throw new ClientError(
      "Please enter a valid 2-letter US state code (for example, SC or NC).",
      400
    );
  }
  if (!/^\d{5}(-\d{4})?$/.test(postalCode)) {
    throw new ClientError("Please enter a valid 5-digit US ZIP code (or ZIP+4).", 400);
  }

  return { name, line1, line2, city, state, postalCode };
}

/**
 * Validates new attendee details for workshop `transfer_seat` requests.
 * Throws ClientError (400) if required fields are missing or invalid.
 *
 * @param {object} raw
 * @returns {{name: string, email: string}}
 */
export function validateTransferAttendee(raw) {
  const fields = raw && typeof raw === "object" ? raw : {};
  const nested =
    (fields.attendee && typeof fields.attendee === "object" && fields.attendee) ||
    (fields.transferee && typeof fields.transferee === "object" && fields.transferee) ||
    {};
  const name = cleanText(
    fields.attendee_name || fields.attendeeName || nested.name,
    MAX_FIELD_LENGTH
  );
  const rawEmail = cleanText(
    fields.attendee_email || fields.attendeeEmail || nested.email,
    MAX_FIELD_LENGTH
  );

  if (!name) {
    throw new ClientError("New attendee name is required to transfer a workshop seat.", 400);
  }
  if (!rawEmail) {
    throw new ClientError("New attendee email is required to transfer a workshop seat.", 400);
  }
  let email;
  try {
    email = normalizeEmail(rawEmail);
  } catch {
    throw new ClientError("Please enter a valid email address for the new attendee.", 400);
  }

  return { name, email };
}

/* ------------------------------------------------------------------- emails */

function ownerChangeRequestEmailBody({
  reference,
  order,
  requestType,
  address,
  attendee,
  targetPickupMarket,
  notes,
  buyerEmail,
  createdAt
}) {
  const orderRef = shortOrderRef(order.sessionId);
  const typeLabel = REQUEST_TYPE_LABELS[requestType] || requestType;
  const isTransfer = requestType === "transfer_seat";
  const isReschedule = requestType === "reschedule_pickup";
  const isConvertShip = requestType === "convert_to_shipping";
  const submitted = new Date(createdAt).toISOString().replace("T", " ").slice(0, 19) + " UTC";
  const orderTotal = money(order.amountTotalCents, order.currency);

  const itemsLines = (order.items || []).map((item) => {
    const qty = Number(item.quantity) > 0 ? Math.round(Number(item.quantity)) : 1;
    return `• ${item.name || "Item"} × ${qty}`;
  });
  const itemsHtml = itemsLines.length
    ? `<ul style="margin:6px 0 0 18px;padding:0;">${itemsLines
        .map((line) => `<li style="margin:0 0 4px;">${escapeHtml(line.slice(2))}</li>`)
        .join("")}</ul>`
    : "<p style='margin:6px 0 0;'>No line items stored.</p>";

  const addressTextLines = [];
  if ((requestType === "edit_address" || isConvertShip) && address) {
    if (address.name) addressTextLines.push(address.name);
    addressTextLines.push(address.line1);
    if (address.line2) addressTextLines.push(address.line2);
    addressTextLines.push(`${address.city}, ${address.state} ${address.postalCode}`);
    addressTextLines.push("US");
  }

  const emailOnlyBox = (title, lines) =>
    lines.length > 0
      ? `<div style="margin:14px 0;padding:12px 14px;border:1px solid #d4b895;border-radius:6px;background:#faf5ef;">` +
        `<p style="margin:0 0 6px;font-weight:700;color:#2b1e16;">${title}</p>` +
        `<p style="margin:0;white-space:pre-line;color:#2b1e16;">${escapeHtml(lines.join("\n"))}</p>` +
        `</div>`
      : "";

  const addressBoxTitle = isConvertShip
    ? "Requested US shipping address (email-only, not stored in D1):"
    : "Requested replacement US shipping address (email-only, not stored in D1):";
  const addressHtml = emailOnlyBox(addressBoxTitle, addressTextLines);

  const pickupTextLines = [];
  if (isReschedule && targetPickupMarket) {
    if (order.pickupMarket) pickupTextLines.push(`Current market: ${order.pickupMarket}`);
    pickupTextLines.push(`Requested market: ${targetPickupMarket}`);
  }
  const pickupHtml = emailOnlyBox(
    "Requested pickup market move (email-only, not stored in D1):",
    pickupTextLines
  );

  const attendeeTextLines = [];
  if (isTransfer && attendee) {
    attendeeTextLines.push(`Name: ${attendee.name}`);
    attendeeTextLines.push(`Email: ${attendee.email}`);
  }

  const attendeeHtml = emailOnlyBox(
    "Requested new workshop attendee (email-only, not stored in D1):",
    attendeeTextLines
  );

  const notesHtml = notes
    ? `<p style="margin:14px 0 0;"><strong>Buyer notes:</strong><br>${escapeHtml(notes).replace(/\n/g, "<br>")}</p>`
    : "";

  const actionReminder =
    requestType === "cancel_order"
      ? "Action needed: Do NOT print a shipping label. Review this order in Stripe and the fulfillment queue to issue any refund (and restore any partial gift-card balance if applicable), then reply to the buyer."
      : isTransfer
        ? "Action needed: Update the workshop attendee roster to the new attendee listed above, then reply to the buyer to confirm the seat transfer."
        : isReschedule
          ? "Action needed: Hold packing for the original market, move this order to the requested upcoming market above, and reply to the buyer to confirm."
          : isConvertShip
            ? "Action needed: Hold this order from market packing, send a shipping invoice for the US address above if shipping is due, and reply to the buyer to confirm."
            : "Action needed: Hold packing until you update the shipping label to the corrected address above, then reply to the buyer to confirm.";

  const leadBanner = isTransfer
    ? `<strong>WORKSHOP SEAT TRANSFER:</strong> A buyer submitted a <strong>${escapeHtml(typeLabel.toLowerCase())}</strong> request for <strong>Order #${escapeHtml(orderRef || order.sessionId)}</strong>.`
    : `<strong>HOLD SHIPMENT:</strong> A buyer submitted a pre-fulfillment <strong>${escapeHtml(typeLabel.toLowerCase())}</strong> request for <strong>Order #${escapeHtml(orderRef || order.sessionId)}</strong>. This order is now flagged on hold in the fulfillment queue.`;

  const summaryRows = [
    ["Reference", reference],
    ["Request type", typeLabel],
    ["Order", `#${orderRef} (${order.sessionId})`],
    ...(order.pickupMarket ? [["Current market", order.pickupMarket]] : []),
    ["Order total", orderTotal || "—"],
    ["Buyer email", buyerEmail || "(not on file in order_signals)"],
    ["Submitted", submitted]
  ];

  const bodyHtml =
    emailP(leadBanner) +
    renderKeyValueTable(summaryRows, { width: 160, margin: "12px 0" }) +
    pickupHtml +
    addressHtml +
    attendeeHtml +
    `<div style="margin:12px 0;"><strong>Order items:</strong>${itemsHtml}</div>` +
    notesHtml +
    emailP(actionReminder);

  const urgentTag = isTransfer ? "WORKSHOP TRANSFER" : "HOLD SHIPMENT";
  const html = renderEmailShell({
    preheader: `${urgentTag} — ${typeLabel} for Order #${orderRef} (${reference})`,
    heading: `[URGENT] ${typeLabel} — Order #${orderRef}`,
    bodyHtml
  });

  const textParts = [
    `${urgentTag} — ${typeLabel.toUpperCase()} REQUEST`,
    ...summaryRows.map(([label, value]) => `${label}: ${value}`),
    ""
  ];
  if (pickupTextLines.length > 0) {
    textParts.push(
      "Requested pickup market move (email-only, not stored in D1):",
      ...pickupTextLines,
      ""
    );
  }
  if (addressTextLines.length > 0) {
    textParts.push(addressBoxTitle, ...addressTextLines, "");
  }
  if (attendeeTextLines.length > 0) {
    textParts.push(
      "Requested new workshop attendee (email-only, not stored in D1):",
      ...attendeeTextLines,
      ""
    );
  }
  if (itemsLines.length > 0) {
    textParts.push("Order items:", ...itemsLines, "");
  }
  if (notes) {
    textParts.push("Buyer notes:", notes, "");
  }
  textParts.push(actionReminder, "");

  return {
    subject: `[URGENT — ${urgentTag}] ${typeLabel} — Order #${orderRef} (${reference})`,
    html,
    text: textParts.join("\n")
  };
}

function buyerChangeRequestConfirmationEmail(
  reference,
  orderRef,
  requestType,
  shippingAddress,
  attendee,
  targetPickupMarket
) {
  const isCancel = requestType === "cancel_order";
  const isTransfer = requestType === "transfer_seat";
  const isReschedule = requestType === "reschedule_pickup";
  const isConvertShip = requestType === "convert_to_shipping";
  const noun = isCancel
    ? "cancellation request"
    : isTransfer
      ? "seat transfer request"
      : isReschedule
        ? "pickup reschedule request"
        : isConvertShip
          ? "shipping switch request"
          : "shipping address update request";
  const orderLine = orderRef ? ` for Order #${orderRef}` : "";
  const formattedAddress =
    (requestType === "edit_address" || isConvertShip) && shippingAddress
      ? [
          shippingAddress.name,
          shippingAddress.line1,
          shippingAddress.line2,
          `${shippingAddress.city}, ${shippingAddress.state} ${shippingAddress.postalCode}`
        ].filter(Boolean)
      : [];
  const formattedAttendee =
    isTransfer && attendee ? [`New attendee: ${attendee.name}`, `Email: ${attendee.email}`] : [];
  const formattedPickup =
    isReschedule && targetPickupMarket ? [`Requested market: ${targetPickupMarket}`] : [];
  const nextSteps = isCancel
    ? "We have placed a hold flag on your order so it does not ship while we review your cancellation. A real person will follow up once your cancellation and any refund are processed."
    : isTransfer
      ? "Our team will update the workshop attendee roster and reply to confirm your seat transfer."
      : isReschedule
        ? "We have placed a hold flag on your order and alerted our packing desk right away. We will confirm your updated pickup market by email."
        : isConvertShip
          ? "We have placed a hold flag on your order and sent your US shipping address to our packing desk. We will follow up by email with any shipping invoice needed and confirm once your order is queued for US mail."
          : "We have placed a hold flag on your order and sent your updated shipping address to our packing desk. A real person will update your label before it ships and reply to confirm.";
  const securityNote = isTransfer
    ? "If you did not request this seat transfer, reply to this email right away so we keep your original reservation."
    : isReschedule
      ? "If you did not request this pickup move, reply to this email right away so we keep your original pickup market."
      : "If you did not request this address update, reply to this email right away so we keep your original delivery details.";

  const detailLines = formattedAttendee.length
    ? formattedAttendee
    : formattedPickup.length
      ? formattedPickup
      : formattedAddress;
  const detailHeading = isTransfer
    ? "Requested seat transfer"
    : isReschedule
      ? "Requested pickup market"
      : "Requested shipping address";
  const detailHtml = detailLines.length
    ? renderQuoteWell(detailLines.join("\n")) +
      emailP(`<strong>Not you?</strong> ${escapeHtml(securityNote)}`)
    : "";
  const bodyHtml =
    emailP(`We received your ${escapeHtml(noun)}${escapeHtml(orderLine)}.`) +
    detailHtml +
    emailP(
      `Your reference number is <strong>${escapeHtml(reference)}</strong>. Keep it handy — you can reply to this email or write to ${escapeHtml(CANONICAL_ORDERS_EMAIL)} with that reference if you need to add anything.`
    ) +
    emailP(nextSteps);

  const heading = isCancel
    ? "We got your cancellation request"
    : isTransfer
      ? "We got your seat transfer request"
      : isReschedule
        ? "We got your pickup reschedule request"
        : isConvertShip
          ? "We got your shipping switch request"
          : "We got your address update request";

  const html = renderEmailShell({
    preheader: `Request received: ${reference}`,
    heading,
    bodyHtml
  });

  const detailText = detailLines.length
    ? `${detailHeading}:\n${detailLines.join("\n")}\n\n${securityNote}\n\n`
    : "";
  const text =
    `We received your ${noun}${orderLine}.\n\n` +
    detailText +
    `Your reference number is ${reference}. Keep it handy — you can reply to this email ` +
    `or write to ${CANONICAL_ORDERS_EMAIL} with that reference if you need to add anything.\n\n` +
    `${nextSteps}\n\n` +
    "— Y'allternative Living, Landrum, SC\n";

  return {
    subject: `We got your ${noun} (${reference})`,
    html,
    text
  };
}

/* ------------------------------------------- POST /api/orders/change-request */

export async function handleOrderChangeRequest(request, env, origin, ctx) {
  return runOrderSelfService(request, env, origin, ctx, {
    unavailableMessage:
      "Order change requests are temporarily unavailable. Please email orders@yallternativeliving.com so we can help right away.",
    rateLimitPrefix: "order-change",
    logPrefix: "order-change",
    emailIdempotencyPrefix: "order-change",
    ipRateLimit: CHANGE_REQUEST_IP_RATE_LIMIT,
    ipRateLimitMessage: "Too many change requests from this connection. Please wait ten minutes.",
    emailRateLimit: CHANGE_REQUEST_EMAIL_RATE_LIMIT,
    emailRateLimitMessage:
      "Too many change requests for this email address. Please wait an hour or email orders@yallternativeliving.com.",
    badSessionMessage: BAD_SESSION_MESSAGE,
    writeFailureMessage:
      "We could not save your change request right now. Please email orders@yallternativeliving.com so we can take care of it.",
    responseKey: "changeRequest",
    successStatus: 201,
    async parsePayload(req) {
      const body = await readJson(req);
      return { fields: body && typeof body === "object" ? body : {} };
    },
    validateFields(fields) {
      const sessionId = cleanText(fields.session_id || fields.sessionId, 255);
      if (!sessionId) {
        throw new ClientError("Order session_id is required.", 400);
      }

      const requestType = cleanText(fields.request_type || fields.requestType, 32).toLowerCase();
      if (!CHANGE_REQUEST_TYPES.includes(requestType)) {
        throw new ClientError(
          "Please choose a valid request type (cancel_order, edit_address, transfer_seat, reschedule_pickup, or convert_to_shipping).",
          400
        );
      }

      const notes = cleanText(fields.notes, MAX_NOTES_LENGTH);
      let shippingAddress = null;
      let attendee = null;
      let targetPickupMarket = null;
      if (requestType === "edit_address" || requestType === "convert_to_shipping") {
        const rawAddress =
          fields.shipping_address || fields.shippingAddress || fields.address || fields;
        shippingAddress = validateUsShippingAddress(rawAddress);
      } else if (requestType === "transfer_seat") {
        attendee = validateTransferAttendee(fields);
      } else if (requestType === "reschedule_pickup") {
        targetPickupMarket = cleanText(
          fields.target_pickup_market ||
            fields.targetPickupMarket ||
            fields.pickup_market ||
            fields.pickupMarket,
          MAX_FIELD_LENGTH
        );
        if (!targetPickupMarket) {
          throw new ClientError("Please choose an upcoming market for your pickup move.", 400);
        }
      }

      return {
        sessionId,
        actionType: requestType,
        requestType,
        notes,
        shippingAddress,
        attendee,
        targetPickupMarket
      };
    },
    findOrder: findOrderForChangeRequest,
    async prepareRecord(db, { order, validated }) {
      const [existing, hasSentGiftCard] = await Promise.all([
        findActiveChangeRequest(db, validated.sessionId),
        hasSentGiftCardDelivery(db, validated.sessionId)
      ]);
      const allowedActions = getAllowedChangeActions(order, {
        activeChangeRequest: existing,
        hasSentGiftCard
      });

      if (!allowedActions.includes(validated.requestType)) {
        if (validated.requestType === "transfer_seat" && order.delivery !== "workshop") {
          return {
            conflict: {
              status: 409,
              body: {
                error: "Seat transfers are only available for workshop orders."
              }
            }
          };
        }
        if (
          (validated.requestType === "reschedule_pickup" ||
            validated.requestType === "convert_to_shipping") &&
          order.delivery !== "pickup"
        ) {
          return {
            conflict: {
              status: 409,
              body: {
                error: "Pickup changes are only available for local market pickup orders."
              }
            }
          };
        }
        if (
          validated.requestType === "edit_address" &&
          (order.delivery === "pickup" ||
            order.delivery === "digital" ||
            order.delivery === "workshop")
        ) {
          return {
            conflict: {
              status: 409,
              body: {
                error:
                  "Shipping address updates are not available for pickup, workshop, or digital orders."
              }
            }
          };
        }
        if (validated.requestType === "cancel_order" && hasSentGiftCard) {
          return {
            conflict: {
              status: 409,
              body: {
                error:
                  "This digital gift card has already been sent and can no longer be cancelled online."
              }
            }
          };
        }
        if (order.status !== "processing" || Boolean(order.trackingUrl)) {
          return {
            conflict: {
              status: 409,
              body: {
                error:
                  "This order has already shipped or is no longer eligible for pre-fulfillment changes."
              }
            }
          };
        }
        if (existing) {
          return {
            conflict: {
              status: 409,
              body: {
                error: `A pre-fulfillment change request is already open for this order (${existing.id}).`,
                reference: existing.id
              }
            }
          };
        }
        return {
          conflict: {
            status: 409,
            body: {
              error:
                "This order has already shipped or is no longer eligible for pre-fulfillment changes."
            }
          }
        };
      }

      let resolvedPickupMarket = validated.targetPickupMarket;
      if (validated.requestType === "reschedule_pickup") {
        const events = await loadEvents(env, ctx);
        const lookup = lookupPickupEvent(events, validated.targetPickupMarket);
        if (!lookup.ok) {
          return {
            conflict: {
              status: 400,
              body: {
                error:
                  lookup.reason === "cutoff_passed"
                    ? "Pickup cutoff has passed for that market. Please choose another upcoming market."
                    : "Please choose an active upcoming market from the schedule."
              }
            }
          };
        }
        resolvedPickupMarket = pickupLabelFor(lookup.event) || validated.targetPickupMarket;
        if (
          order.pickupMarket &&
          order.pickupMarket.trim().toLowerCase() === resolvedPickupMarket.trim().toLowerCase()
        ) {
          return {
            conflict: {
              status: 400,
              body: {
                error:
                  "Your order is already scheduled for that market. Please choose a different upcoming market."
              }
            }
          };
        }
      }

      return { targetPickupMarket: resolvedPickupMarket };
    },
    generateReference: changeRequestReference,
    writeRecord(db, { reference, sessionId, emailHash, validated, now }) {
      return recordChangeRequest(
        db,
        {
          id: reference,
          sessionId,
          emailHash,
          requestType: validated.requestType,
          status: "pending"
        },
        now
      );
    },
    shouldSuppressEmails(validated) {
      return validated.requestType === "cancel_order";
    },
    buildOwnerEmail({ reference, order, validated, prepared, buyerEmail, createdAt }) {
      return ownerChangeRequestEmailBody({
        reference,
        order,
        requestType: validated.requestType,
        address: validated.shippingAddress,
        attendee: validated.attendee,
        targetPickupMarket:
          (prepared && prepared.targetPickupMarket) || validated.targetPickupMarket,
        notes: validated.notes,
        buyerEmail,
        createdAt
      });
    },
    buildBuyerEmail({ reference, orderRef, validated, prepared }) {
      return buyerChangeRequestConfirmationEmail(
        reference,
        orderRef,
        validated.requestType,
        validated.shippingAddress,
        validated.attendee,
        (prepared && prepared.targetPickupMarket) || validated.targetPickupMarket
      );
    }
  });
}
