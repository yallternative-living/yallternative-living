#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for htmlToEmailText and renderEmail in
 * workers/routes/email-shell.js.
 */

const assert = require("assert");

async function main() {
  const {
    EMAIL_FOOTER_SLOT,
    emailLink,
    emailP,
    htmlToEmailText,
    injectEmailFooter,
    renderCodeWell,
    renderEmail,
    renderEmailButton,
    renderEmailList,
    renderEmailShell,
    renderKeyValueTable,
    renderQuoteWell
  } = await import("../workers/routes/email-shell.js");

  console.log("1. Empty and non-string inputs");
  assert.strictEqual(htmlToEmailText(""), "");
  assert.strictEqual(htmlToEmailText(null), "");
  assert.strictEqual(htmlToEmailText(undefined), "");

  console.log("2. Strips head, style, hidden preheader, comments, and images");
  {
    const html = renderEmailShell({
      preheader: "SECRET_PREHEADER_TEXT_ONLY",
      heading: "Order confirmed",
      bodyHtml: emailP("Your salve is on the bench.")
    });
    const text = htmlToEmailText(html);
    assert.ok(!text.includes("SECRET_PREHEADER_TEXT_ONLY"), "strips hidden display:none preheader");
    assert.ok(!text.includes("prefers-color-scheme"), "strips <style> CSS rules");
    assert.ok(!text.includes("color-scheme"), "strips <head> meta tags");
    assert.ok(!text.includes(EMAIL_FOOTER_SLOT), "strips EMAIL_FOOTER_SLOT comment");
    assert.ok(!text.includes("logo.png"), "strips <img> tags");
    assert.ok(
      text.includes("Y'allternative Living\n") && !text.includes(": Y'allternative Living"),
      "stationery logo row emits brand name without leading colon"
    );
    assert.ok(text.includes("Order confirmed"), "keeps heading text");
    assert.ok(text.includes("Your salve is on the bench."), "keeps body paragraph");
  }

  console.log("3. Formats anchor links cleanly");
  {
    const bodyHtml =
      emailP(`Check ${emailLink("https://yallternativeliving.com/orders.html", "Your Orders")}.`) +
      emailP(
        emailLink(
          "https://yallternativeliving.com/shop.html",
          "https://yallternativeliving.com/shop.html"
        )
      ) +
      emailP(
        `Write to <a href="mailto:hello%40yallternativeliving.com">hello@yallternativeliving.com</a>.`
      ) +
      emailP(
        `Or <a href="mailto:hello@yallternativeliving.com?subject=unsubscribe">hello@yallternativeliving.com</a>.`
      ) +
      emailP(`<a href="mailto:orders@yallternativeliving.com">Email orders</a>`) +
      renderEmailButton(
        "https://www.google.com/maps/dir/?api=1&destination=Landrum%2C+SC",
        "Get directions"
      );
    const text = htmlToEmailText(bodyHtml);
    assert.ok(
      text.includes("Your Orders: https://yallternativeliving.com/orders.html"),
      "formats label: url"
    );
    assert.ok(
      text.includes("https://yallternativeliving.com/shop.html") &&
        !text.includes(
          "https://yallternativeliving.com/shop.html: https://yallternativeliving.com/shop.html"
        ),
      "omits duplicate url: url"
    );
    assert.ok(
      text.includes("Write to hello@yallternativeliving.com.") && !text.includes("mailto:"),
      "omits mailto: when label already shows the address"
    );
    assert.ok(
      text.includes("Or hello@yallternativeliving.com."),
      "omits mailto: with query string when label shows address"
    );
    assert.ok(
      text.includes("Email orders: orders@yallternativeliving.com"),
      "strips mailto: prefix when label differs from address"
    );
    assert.ok(
      text.includes(
        "Get directions: https://www.google.com/maps/dir/?api=1&destination=Landrum%2C+SC"
      ),
      "decodes &amp; in href attributes"
    );
  }

  console.log("4. Formats two-cell key-value tables and skips empty cells");
  {
    const tableHtml =
      renderKeyValueTable([
        ["Item", "Sleep Salve (2 oz)"],
        ["Subtotal:", "$18.00"],
        ["", "Standalone value"]
      ]) + "<table><tr><th>Plan</th><td>Every 30 days</td></tr></table>";
    const text = htmlToEmailText(tableHtml);
    assert.ok(text.includes("Item: Sleep Salve (2 oz)\n"), "converts td/td row to Key: Value");
    assert.ok(
      text.includes("Subtotal: $18.00\n") && !text.includes("Subtotal::"),
      "does not double colon when key already ends with colon"
    );
    assert.ok(
      text.includes("Standalone value\n") && !text.includes(": Standalone value"),
      "does not emit leading colon when first cell is empty"
    );
    assert.ok(text.includes("Plan: Every 30 days\n"), "converts th/td row to Key: Value");
  }

  console.log("5. Preserves list bullets, line breaks, and decodes HTML entities");
  {
    const html =
      renderEmailList("<li>First item &amp; more</li><li>Size (M) &rarr; L &times; 2</li>") +
      renderCodeWell({ label: "GIFT CODE", value: "YL-1234", subline: "Good forever" }) +
      renderQuoteWell('Stay cozy & "warm" <3') +
      emailP(
        "Line 1<br>Line 2 &mdash; &ndash; &middot; &nbsp; &ldquo;hi&rdquo; &#39;ok&#39; &zwnj; &hellip;"
      );
    const text = htmlToEmailText(html);
    assert.ok(text.includes("- First item & more\n"), "renders list bullets and decodes &amp;");
    assert.ok(text.includes("- Size (M) -> L x 2\n"), "decodes &rarr; to -> and &times; to x");
    assert.ok(text.includes("GIFT CODE\nYL-1234\nGood forever"), "preserves code well lines");
    assert.ok(
      text.includes('\u201cStay cozy & "warm" <3\u201d'),
      "preserves escaped angle brackets and quotes in user text without stripping them"
    );
    assert.ok(
      text.includes("Line 1\nLine 2 \u2014 \u2013 \u00b7 \u201chi\u201d 'ok' ..."),
      "decodes typography entities and strips &zwnj;"
    );
  }

  console.log("6. renderEmail returns matching html and derived text");
  {
    const opts = {
      preheader: "Hidden preview",
      heading: "Welcome y'all",
      bodyHtml: emailP("Glad you are here.")
    };
    const { html, text } = renderEmail(opts);
    assert.strictEqual(html, renderEmailShell(opts), "renderEmail html matches renderEmailShell");
    assert.strictEqual(text, htmlToEmailText(html), "renderEmail text matches htmlToEmailText");
    const withFooter = injectEmailFooter(html, emailP("Unsubscribe here."));
    assert.ok(
      htmlToEmailText(withFooter).includes("Unsubscribe here."),
      "derived text includes injected footer"
    );
  }

  console.log("All email-shell unit tests passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
