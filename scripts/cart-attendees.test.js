/**
 * @fileoverview Unit tests for assets/js/cart-attendees.js and cart-checkout.js
 * attendee roster payload serialization.
 *
 * Run: node scripts/cart-attendees.test.js
 */

"use strict";

const assert = require("assert");
const attendees = require("../assets/js/cart-attendees.js");
const cartCheckout = require("../assets/js/cart-checkout.js");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err.message}`);
  }
}

const escapeHtml = (s) =>
  String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const lineKey = (it) => String(it.id);

console.log("Cart Attendee Roster Unit Tests\n");

test("normalizeAttendees defaults Seat 1 to useBuyer=true and Seat 2+ to useBuyer=false", () => {
  const seats = attendees.normalizeAttendees(null, 3);
  assert.strictEqual(seats.length, 3);
  assert.strictEqual(seats[0].useBuyer, true);
  assert.strictEqual(seats[1].useBuyer, false);
  assert.strictEqual(seats[2].useBuyer, false);
});

test("normalizeAttendees preserves draft entries across quantity decrease and re-increase", () => {
  const initial = attendees.normalizeAttendees(
    [
      { useBuyer: true, name: "", email: "", allergies: "Mint" },
      {
        useBuyer: false,
        name: "Jordan Avery",
        email: "jordan@example.com",
        allergies: "Eucalyptus"
      },
      { useBuyer: false, name: "Sam Lee", email: "sam@example.com", allergies: "Tree nuts" }
    ],
    3
  );
  const reduced = attendees.normalizeAttendees(initial, 1);
  assert.strictEqual(reduced.length, 3, "drafts for Seat 2 & 3 stay preserved in item state");
  assert.strictEqual(reduced[1].name, "Jordan Avery");
  assert.strictEqual(reduced[2].allergies, "Tree nuts");

  const regrown = attendees.normalizeAttendees(reduced, 3);
  assert.strictEqual(regrown[1].email, "jordan@example.com");
  assert.strictEqual(regrown[2].name, "Sam Lee");
});

test("setAttendeeFieldInList updates buyer toggle, name, email, and allergies cleanly", () => {
  const items = [{ id: "ticket-salve-101", name: "Salve Class", price: 65, qty: 2 }];
  let res = attendees.setAttendeeFieldInList(
    items,
    "ticket-salve-101",
    0,
    "allergies",
    "Lavender",
    lineKey
  );
  assert.strictEqual(res.changed, true);
  assert.strictEqual(res.items[0].attendees[0].allergies, "Lavender");

  res = attendees.setAttendeeFieldInList(
    res.items,
    "ticket-salve-101",
    1,
    "name",
    "Jordan Avery",
    lineKey
  );
  assert.strictEqual(res.items[0].attendees[1].name, "Jordan Avery");
  assert.strictEqual(res.items[0].attendees[1].nameTouched, true);

  res = attendees.setAttendeeFieldInList(
    res.items,
    "ticket-salve-101",
    1,
    "email",
    "jordan@example.com",
    lineKey
  );
  assert.strictEqual(res.items[0].attendees[1].email, "jordan@example.com");

  res = attendees.setAttendeeFieldInList(res.items, "ticket-salve-101", 0, "buyer", false, lineKey);
  assert.strictEqual(res.items[0].attendees[0].useBuyer, false);
});

test("invalidTicketAttendee accepts Seat 1 default buyer with empty name/email", () => {
  const items = [{ id: "ticket-salve-101", qty: 1 }];
  assert.strictEqual(attendees.invalidTicketAttendee(items, lineKey), null);
});

test("invalidTicketAttendee rejects missing name on Seat 2 and unchecked Seat 1", () => {
  const twoSeats = [{ id: "ticket-salve-101", qty: 2 }];
  const bad2 = attendees.invalidTicketAttendee(twoSeats, lineKey);
  assert.ok(bad2);
  assert.strictEqual(bad2.seatIdx, 1);
  assert.strictEqual(bad2.action, "attendee-name");

  const uncheckedSeat1 = [
    {
      id: "ticket-salve-101",
      qty: 1,
      attendees: [{ useBuyer: false, name: "   ", email: "", allergies: "" }]
    }
  ];
  const bad1 = attendees.invalidTicketAttendee(uncheckedSeat1, lineKey);
  assert.ok(bad1);
  assert.strictEqual(bad1.seatIdx, 0);
  assert.strictEqual(bad1.action, "attendee-name");
});

test("invalidTicketAttendee rejects malformed guest email and accepts blank or valid email", () => {
  const badEmailItems = [
    {
      id: "ticket-salve-101",
      qty: 2,
      attendees: [
        { useBuyer: true, name: "", email: "", allergies: "" },
        { useBuyer: false, name: "Jordan Avery", email: "not-an-email", allergies: "" }
      ]
    }
  ];
  const bad = attendees.invalidTicketAttendee(badEmailItems, lineKey);
  assert.ok(bad);
  assert.strictEqual(bad.seatIdx, 1);
  assert.strictEqual(bad.action, "attendee-email");

  const blankEmailItems = [
    {
      id: "ticket-salve-101",
      qty: 2,
      attendees: [
        { useBuyer: true, name: "", email: "", allergies: "" },
        { useBuyer: false, name: "Jordan Avery", email: "", allergies: "Sensitive to eucalyptus" }
      ]
    }
  ];
  assert.strictEqual(attendees.invalidTicketAttendee(blankEmailItems, lineKey), null);
});

test("renderRosterHtml hides Seat 1 name/email when useBuyer=true and renders allergies", () => {
  const html = attendees.renderRosterHtml(
    { id: "ticket-salve-101", qty: 1 },
    "ticket-salve-101",
    0,
    escapeHtml,
    false
  );
  assert.ok(html.includes("Attendee Roster (1 seat)"));
  assert.ok(html.includes('data-cart-action="attendee-buyer"'));
  assert.ok(html.includes("checked"));
  assert.ok(!html.includes('data-cart-action="attendee-name"'));
  assert.ok(!html.includes('data-cart-action="attendee-email"'));
  assert.ok(html.includes('data-cart-action="attendee-allergies"'));
});

test("renderRosterHtml collapses Seats 3+ into <details> and opens on validation error", () => {
  const item = {
    id: "ticket-salve-101",
    qty: 4,
    attendees: [
      { useBuyer: true, name: "", email: "", allergies: "" },
      { useBuyer: false, name: "Jordan Avery", email: "", allergies: "" },
      { useBuyer: false, name: "", email: "", allergies: "" },
      { useBuyer: false, name: "Casey", email: "", allergies: "" }
    ]
  };
  const collapsed = attendees.renderRosterHtml(item, "ticket-salve-101", 0, escapeHtml, false);
  assert.ok(collapsed.includes("Attendee Roster (4 seats)"));
  assert.ok(collapsed.includes("More attendees (Seats 3\u20134)"));
  assert.ok(collapsed.includes('<details class="yl-cart-roster-more">'));

  const validated = attendees.renderRosterHtml(item, "ticket-salve-101", 0, escapeHtml, true);
  assert.ok(validated.includes('<details class="yl-cart-roster-more" open>'));
  assert.ok(validated.includes("Please enter an attendee name for Seat 3."));
});

test("renderRosterHtml escapes HTML in attendee name, email, and allergy values", () => {
  const item = {
    id: "ticket-salve-101",
    qty: 2,
    attendees: [
      { useBuyer: true, name: "", email: "", allergies: '<script>alert("x")</script>' },
      {
        useBuyer: false,
        name: '<b>Alex</b> "O\'Neil"',
        email: "a@b.co",
        allergies: "Nuts & <pollen>"
      }
    ]
  };
  const html = attendees.renderRosterHtml(item, "ticket-salve-101", 0, escapeHtml, false);
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
  assert.ok(html.includes("&lt;b&gt;Alex&lt;/b&gt;"));
});

test("toCheckoutPayload forwards sanitized attendees for ticket items and omits for products", () => {
  const payload = cartCheckout.toCheckoutPayload([
    { id: "herb-salve", qty: 1 },
    {
      id: "ticket-salve-101",
      qty: 2,
      attendees: [
        {
          useBuyer: true,
          name: "Ignored Buyer Name",
          email: "ignored@example.com",
          allergies: "  Mint  "
        },
        {
          useBuyer: false,
          name: "  Jordan Avery  ",
          email: "  jordan@example.com ",
          allergies: " Eucalyptus "
        },
        { useBuyer: false, name: "Trimmed Extra Seat", email: "extra@example.com", allergies: "" }
      ]
    }
  ]);

  assert.strictEqual(payload.items[0].attendees, undefined);
  assert.strictEqual(payload.items[1].attendees.length, 2, "only active qty seats are sent");
  assert.deepStrictEqual(payload.items[1].attendees[0], {
    seatIndex: 0,
    useBuyer: true,
    name: "",
    email: "",
    allergies: "Mint"
  });
  assert.deepStrictEqual(payload.items[1].attendees[1], {
    seatIndex: 1,
    useBuyer: false,
    name: "Jordan Avery",
    email: "jordan@example.com",
    allergies: "Eucalyptus"
  });
});

test("M13: stripStoredAttendees clears sessionStorage draft and legacy localStorage attendees", () => {
  const mem = { ss: new Map(), ls: new Map() };
  const makeStore = (m) => ({
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k)
  });
  const origSs = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const origLs = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: makeStore(mem.ss)
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: makeStore(mem.ls)
  });
  try {
    mem.ss.set("yl-cart-attendees-v1", '{"ticket-ws-1":[{"allergies":"Tree nuts"}]}');
    const items = [
      { id: "ticket-ws-1", qty: 1, attendees: [{ useBuyer: true, allergies: "Tree nuts" }] },
      { id: "herb-salve", qty: 1 }
    ];
    attendees.stripStoredAttendees(items, "yl-cart-v1", 2);
    assert.strictEqual(mem.ss.has("yl-cart-attendees-v1"), false, "sessionStorage draft cleared");
    const saved = JSON.parse(mem.ls.get("yl-cart-v1"));
    assert.strictEqual(
      saved.items[0].attendees,
      undefined,
      "legacy localStorage attendees removed"
    );
  } finally {
    if (origSs) Object.defineProperty(globalThis, "sessionStorage", origSs);
    else delete globalThis.sessionStorage;
    if (origLs) Object.defineProperty(globalThis, "localStorage", origLs);
    else delete globalThis.localStorage;
  }
});

console.log(`\ncart-attendees.test.js: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
