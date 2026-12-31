/* global module */
/* =========================================================================
   Y'allternative Living -- Shared itemized order totals renderer
   Used by /orders.html (assets/js/orders.js) and single-order status lookup
   (assets/js/order-status.js) so both views render identical tabular totals
   and degrade cleanly on legacy D1 rows lacking stored breakdown columns.
   ========================================================================= */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.YL_ORDER_TOTALS = api;
})(
  typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : this,
  function () {
    "use strict";

    function formatMoney(cents, currency) {
      var n = Number(cents);
      if (!Number.isFinite(n)) return "";
      var cur = String(currency || "usd").toUpperCase();
      try {
        return new Intl.NumberFormat("en-US", { style: "currency", currency: cur }).format(n / 100);
      } catch {
        return "$" + (n / 100).toFixed(2);
      }
    }

    function hasBreakdown(order) {
      return (
        Boolean(order) &&
        order.amountSubtotalCents !== null &&
        order.amountSubtotalCents !== undefined &&
        order.amountSubtotalCents !== "" &&
        typeof order.amountSubtotalCents !== "boolean" &&
        Number.isFinite(Number(order.amountSubtotalCents))
      );
    }

    function nonNegInt(v) {
      var n = Number(v);
      return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
    }

    function makeEl(doc, tag, cls, text) {
      var node = doc.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    /**
     * Builds the itemized totals `<dl class="orders-totals">` block when breakdown
     * data is present, or degrades cleanly to the legacy single total paragraph
     * (with an optional one-click backfill button on `/orders.html`).
     *
     * @param {!Document} doc
     * @param {object} order
     * @param {{
     *   totalClass?: string,
     *   tr?: function(string, ...*): string,
     *   setTpl?: function(!Element, string, string, object=): void,
     *   canLoadBreakdown?: boolean,
     *   onLoadBreakdown?: function(!HTMLElement, !HTMLButtonElement): void
     * }=} opts
     * @return {?HTMLElement}
     */
    function renderTotals(doc, order, opts) {
      if (!doc || !order) return null;
      var o = opts || {};
      var cur = order.currency || "usd";
      var totalClass = o.totalClass || "orders-total";
      var rawTotal =
        order.amountTotalCents !== undefined && order.amountTotalCents !== null
          ? order.amountTotalCents
          : order.amountTotal;
      var totalCents = Number.isFinite(Number(rawTotal))
        ? Math.max(0, Math.round(Number(rawTotal)))
        : null;
      var tr = typeof o.tr === "function" ? o.tr : null;
      var setTpl = typeof o.setTpl === "function" ? o.setTpl : null;

      if (!hasBreakdown(order)) {
        var fallbackTotal = totalCents !== null ? formatMoney(totalCents, cur) : "";
        if (!fallbackTotal) return null;
        var p = makeEl(doc, "p", totalClass);
        if (setTpl) {
          setTpl(p, "Order total: " + fallbackTotal, "tpl.orderTotal", { total: fallbackTotal });
        } else {
          p.textContent = tr
            ? tr("orders.total", { total: fallbackTotal }, "Total: " + fallbackTotal)
            : "Total: " + fallbackTotal;
        }
        if (o.canLoadBreakdown && typeof o.onLoadBreakdown === "function") {
          var wrap = makeEl(doc, "div", "orders-totals-legacy");
          wrap.appendChild(p);
          var btn = makeEl(
            doc,
            "button",
            "orders-totals-load-btn no-print",
            tr ? tr("orders.loadBreakdown", "Show itemized breakdown") : "Show itemized breakdown"
          );
          btn.type = "button";
          btn.addEventListener("click", function () {
            o.onLoadBreakdown(wrap, btn);
          });
          wrap.appendChild(btn);
          return wrap;
        }
        return p;
      }

      var dl = makeEl(doc, "dl", "orders-totals");
      var addRow = function (labelText, valueText, rowCls, labelTplKey, labelTplParams) {
        var row = makeEl(doc, "div", "orders-totals-row" + (rowCls ? " " + rowCls : ""));
        var dt = makeEl(doc, "dt", "orders-totals-label", labelText);
        if (labelTplKey && setTpl) {
          setTpl(dt, labelText, labelTplKey, labelTplParams);
        }
        row.appendChild(dt);
        row.appendChild(makeEl(doc, "dd", "orders-totals-value", valueText));
        dl.appendChild(row);
      };

      var subtotalCents = Math.max(0, Math.round(Number(order.amountSubtotalCents)));
      var discountCents = nonNegInt(order.amountDiscountCents);
      var giftCardCents = nonNegInt(order.giftCardAppliedCents);
      var shippingCents = nonNegInt(order.amountShippingCents);
      var taxCents = nonNegInt(order.amountTaxCents);
      var discountCode = typeof order.discountCode === "string" ? order.discountCode.trim() : "";
      var delivery = String(order.delivery || "").toLowerCase();
      var nonShipped = delivery === "pickup" || delivery === "digital" || delivery === "workshop";

      addRow(tr ? tr("orders.subtotal", "Subtotal") : "Subtotal", formatMoney(subtotalCents, cur));

      if (discountCents > 0) {
        var discountLabel = discountCode
          ? tr
            ? tr("orders.discountCode", { code: discountCode }, "Discount (" + discountCode + ")")
            : "Discount (" + discountCode + ")"
          : tr
            ? tr("orders.discount", "Discount")
            : "Discount";
        addRow(
          discountLabel,
          "-" + formatMoney(discountCents, cur),
          "orders-totals-row-discount",
          discountCode ? "orders.discountCode" : "",
          discountCode ? { code: discountCode } : undefined
        );
      }

      if (giftCardCents > 0) {
        addRow(
          tr ? tr("orders.giftCard", "Gift card") : "Gift card",
          "-" + formatMoney(giftCardCents, cur),
          "orders-totals-row-discount"
        );
      }

      if (shippingCents > 0 || !nonShipped) {
        addRow(
          tr ? tr("orders.shipping", "Shipping") : "Shipping",
          shippingCents > 0
            ? formatMoney(shippingCents, cur)
            : tr
              ? tr("orders.free", "Free")
              : "Free"
        );
      }

      if (taxCents > 0) {
        addRow(tr ? tr("orders.tax", "Tax") : "Tax", formatMoney(taxCents, cur));
      }

      if (totalCents !== null) {
        var totalValue =
          totalCents === 0 && giftCardCents > 0
            ? formatMoney(0, cur) +
              " " +
              (tr
                ? tr("orders.coveredByGiftCard", "(covered by gift card)")
                : "(covered by gift card)")
            : formatMoney(totalCents, cur);
        addRow(
          tr ? tr("orders.totalPaid", "Total paid") : "Total paid",
          totalValue,
          "orders-totals-row-total " + totalClass
        );
      }

      return dl;
    }

    function fetchLegacyTotals(order, requestFn, getSessionToken, endpoint) {
      if (!order || !order.sessionId || typeof requestFn !== "function") {
        return Promise.resolve(false);
      }
      var token = typeof getSessionToken === "function" ? getSessionToken() : "";
      if (!token) return Promise.resolve(false);
      order._totalsAttempted = true;
      return requestFn(endpoint || "/api/orders/receipt-totals", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: "Bearer " + token
        },
        cache: "no-store",
        body: JSON.stringify({ sessionId: order.sessionId })
      })
        .then(function (res) {
          var d = res && res.status === 200 && res.data;
          if (!d || d.amountSubtotalCents === null || d.amountSubtotalCents === undefined) {
            return false;
          }
          order.amountSubtotalCents = d.amountSubtotalCents;
          order.amountDiscountCents = d.amountDiscountCents;
          order.discountCode = d.discountCode || null;
          order.giftCardAppliedCents = d.giftCardAppliedCents;
          order.amountShippingCents = d.amountShippingCents;
          order.amountTaxCents = d.amountTaxCents;
          return true;
        })
        .catch(function () {
          order._totalsAttempted = false;
          return false;
        });
    }

    function mountOrderTotals(doc, card, order, opts) {
      var o = opts || {};
      var node = null;
      var tr = typeof o.tr === "function" ? o.tr : null;
      var getToken = o.getSessionToken;
      var canLoad = function () {
        return Boolean(typeof getToken === "function" && getToken() && order && order.sessionId);
      };
      var repaint = function () {
        var next = renderTotals(doc, order, {
          tr: tr,
          totalClass: o.totalClass || "orders-total",
          canLoadBreakdown: canLoad(),
          onLoadBreakdown: function (_wrap, btn) {
            btn.disabled = true;
            btn.textContent = tr ? tr("orders.loadingBreakdown", "Loading…") : "Loading…";
            fetchLegacyTotals(order, o.request, getToken, o.endpoint).then(function (ok) {
              if (ok) {
                repaint();
              } else {
                btn.disabled = false;
                btn.textContent = tr
                  ? tr("orders.loadBreakdown", "Show itemized breakdown")
                  : "Show itemized breakdown";
              }
            });
          }
        });
        if (node && node.parentNode) {
          if (next) node.parentNode.replaceChild(next, node);
          else node.parentNode.removeChild(node);
        } else if (next) {
          card.appendChild(next);
        }
        node = next;
      };
      repaint();
      return {
        ensureBeforePrint: function (btn, printFn) {
          if (!hasBreakdown(order) && !order._totalsAttempted && canLoad()) {
            if (btn) btn.disabled = true;
            fetchLegacyTotals(order, o.request, getToken, o.endpoint).then(function (ok) {
              if (ok) repaint();
              if (btn) btn.disabled = false;
              printFn();
            });
            return;
          }
          printFn();
        }
      };
    }

    return {
      formatMoney: formatMoney,
      hasBreakdown: hasBreakdown,
      renderTotals: renderTotals,
      mountOrderTotals: mountOrderTotals
    };
  }
);
