/* global module */
/**
 * @fileoverview On-demand Back-in-stock & workshop waitlists card for orders.html.
 * Loaded lazily by assets/js/orders.js only when `restockSignups` is non-empty.
 *
 * SECURITY INVARIANT: Never uses innerHTML; all strings are written via
 * textContent and all links are validated through safeLinkUrl().
 */
(function (root) {
  "use strict";

  var RESTOCK_CANCEL_ENDPOINT = "/api/orders/restock-cancel";

  function formatWaitlistPrice(price) {
    var n = Number(price);
    if (!Number.isFinite(n) || n <= 0) return "";
    return Number.isInteger(n) ? "$" + n : "$" + n.toFixed(2);
  }

  function formatJoinedDate(ms, isEs) {
    var n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return "";
    try {
      return new Date(n).toLocaleDateString(isEs ? "es" : undefined, {
        month: "short",
        day: "numeric"
      });
    } catch {
      return "";
    }
  }

  function create(ctx) {
    var el = ctx.el;
    var tr = ctx.tr;
    var inSpanish = ctx.inSpanish;
    var request = ctx.request;
    var safeLinkUrl = ctx.api && ctx.api.safeLinkUrl ? ctx.api.safeLinkUrl : () => "";
    var readSession = ctx.readSession;

    function mkBtn(cls, text, onClick) {
      var b = el("button", cls, text);
      b.type = "button";
      if (onClick) b.addEventListener("click", onClick);
      return b;
    }

    function catalogProduct(id) {
      var raw = typeof window !== "undefined" ? window.YL_PRODUCTS : null;
      var list = Array.isArray(raw && raw.products) ? raw.products : Array.isArray(raw) ? raw : [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === id) return list[i];
      }
      return null;
    }

    function buildCartLine(item) {
      var entry = catalogProduct(item.productId);
      var line = {
        id: (entry && entry.id) || item.productId,
        name: (entry && entry.name) || item.name || item.productId,
        price:
          entry && Number.isFinite(Number(entry.price))
            ? Number(entry.price)
            : Number(item.price) || 0,
        image: (entry && entry.image) || "",
        category: (entry && entry.category) || "",
        qty: 1
      };
      if (entry && typeof entry.stock === "number" && entry.stock > 0) {
        line.maxQty = entry.stock;
      }
      var wanted = String(item.variant || "").trim();
      if (wanted) {
        var options =
          entry && entry.variants && Array.isArray(entry.variants.options)
            ? entry.variants.options
            : [];
        var match = null;
        for (var i = 0; i < options.length; i++) {
          if (
            options[i] &&
            String(options[i].label || "")
              .trim()
              .toLowerCase() === wanted.toLowerCase()
          ) {
            match = options[i];
            break;
          }
        }
        line.variantName =
          (entry && entry.variants && (entry.variants.name || entry.variants.label)) || "Option";
        line.variantLabel = (match && match.label) || wanted;
        line.variantDelta = (match && Number(match.priceDelta)) || 0;
      }
      return line;
    }

    function renderRestockWaitlists(signups, ordersData) {
      var items = Array.isArray(signups) ? signups.slice() : [];
      var box = el("section", "orders-waitlists");
      box.setAttribute(
        "aria-label",
        tr("orders.waitlistsAria", "Back-in-stock & workshop waitlists")
      );

      box.appendChild(
        el("span", "orders-waitlists-eyebrow", tr("orders.waitlistsEyebrow", "Waitlists"))
      );
      box.appendChild(
        el(
          "h3",
          "orders-waitlists-title",
          tr("orders.waitlistsHeading", "Back-in-stock & workshop waitlists")
        )
      );
      box.appendChild(
        el(
          "p",
          "orders-waitlists-intro",
          tr(
            "orders.waitlistsIntro",
            "We will email you once when a sold-out batch or workshop seat opens up. Remove any item anytime."
          )
        )
      );

      var list = el("div", "orders-waitlists-list");
      var statusEl = el("p", "orders-waitlists-status", "");
      statusEl.setAttribute("role", "status");
      statusEl.setAttribute("aria-live", "polite");

      function announce(msg, isError) {
        statusEl.classList.toggle("is-error", Boolean(isError));
        statusEl.textContent = msg;
      }

      function renderRow(item) {
        if (!item || typeof item !== "object" || !item.id) return null;
        var isWorkshop = item.kind === "workshop";
        var inStock = Boolean(item.inStock);
        var row = el("div", "orders-waitlist-row");
        row.setAttribute("data-waitlist-id", String(item.id));

        var info = el("div", "orders-waitlist-info");
        var head = el("div", "orders-waitlist-head");
        var titleText = String(item.name || item.productId || "Item");
        if (item.variant) titleText += " — " + String(item.variant);
        head.appendChild(el("h4", "orders-waitlist-name", titleText));

        var badgeText = inStock
          ? isWorkshop
            ? tr("orders.waitlistSeatsOpen", "Seats open")
            : tr("orders.waitlistBackInStock", "Back in stock")
          : tr("orders.waitlistWaiting", "Waiting");
        head.appendChild(
          el("span", "orders-waitlist-badge" + (inStock ? " is-available" : ""), badgeText)
        );
        info.appendChild(head);

        var metaParts = [
          isWorkshop
            ? tr("orders.waitlistKindWorkshop", "Workshop")
            : tr("orders.waitlistKindProduct", "Product")
        ];
        var priceText = formatWaitlistPrice(item.price);
        if (priceText) metaParts.push(priceText);
        var joinedDate = item.createdAt
          ? formatJoinedDate(item.createdAt, typeof inSpanish === "function" && inSpanish())
          : "";
        if (joinedDate) {
          metaParts.push(tr("orders.waitlistJoined", { date: joinedDate }, "Joined " + joinedDate));
        }
        info.appendChild(el("p", "orders-waitlist-meta", metaParts.join(" · ")));
        row.appendChild(info);

        var actions = el("div", "orders-waitlist-actions");

        if (!isWorkshop && inStock) {
          var addBtn = mkBtn(
            "btn btn-primary btn-sm orders-waitlist-add-btn",
            tr("orders.waitlistAddToCart", "Add to cart"),
            () => {
              var cart = typeof window !== "undefined" ? window.YLCart : null;
              var cartLine = buildCartLine(item);
              if (cart && typeof cart.addItem === "function") {
                cart.addItem(cartLine);
              } else if (cart && typeof cart.addItems === "function") {
                cart.addItems([cartLine]);
              }
              addBtn.textContent = tr("orders.waitlistAddedToCart", "Added to cart");
              announce(
                tr(
                  "orders.waitlistAddedStatus",
                  { name: titleText },
                  titleText + " added to your cart."
                ),
                false
              );
            }
          );
          actions.appendChild(addBtn);
        } else if (isWorkshop && inStock) {
          var safeUrl = safeLinkUrl(String(item.url || ""));
          if (safeUrl) {
            var viewLink = el(
              "a",
              "btn btn-primary btn-sm orders-waitlist-view-link",
              tr("orders.waitlistViewWorkshop", "View workshop")
            );
            viewLink.setAttribute("href", safeUrl);
            actions.appendChild(viewLink);
          }
        }

        var removeBtn = mkBtn(
          "btn btn-outline btn-sm orders-waitlist-remove-btn",
          tr("orders.waitlistRemoveBtn", "Remove alert"),
          () => {
            var sessionToken = typeof readSession === "function" ? readSession() : "";
            if (!sessionToken) {
              announce(
                tr(
                  "orders.waitlistSessionExpired",
                  "Your orders session expired. Request a fresh link to update your waitlists."
                ),
                true
              );
              return;
            }
            removeBtn.disabled = true;
            announce(tr("orders.waitlistRemoving", "Removing alert…"), false);
            request(RESTOCK_CANCEL_ENDPOINT, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
                Authorization: "Bearer " + sessionToken
              },
              cache: "no-store",
              body: JSON.stringify({ id: item.id })
            })
              .then((res) => {
                if (!res || res.status !== 200 || !res.data || res.data.ok !== true) {
                  throw new Error(
                    (res && res.data && res.data.error) ||
                      tr("orders.waitlistRemoveError", "Could not remove this alert right now.")
                  );
                }
                if (row.parentNode) row.parentNode.removeChild(row);
                var nextList = Array.isArray(res.data.restockSignups)
                  ? res.data.restockSignups
                  : items.filter((s) => s && s.id !== item.id);
                items = nextList;
                if (ordersData && typeof ordersData === "object") {
                  ordersData.restockSignups = nextList;
                }
                if (!list.children || list.children.length === 0) {
                  list.hidden = true;
                }
                announce(
                  tr(
                    "orders.waitlistRemovedStatus",
                    { name: titleText },
                    "Removed alert for " + titleText + "."
                  ),
                  false
                );
              })
              .catch((err) => {
                removeBtn.disabled = false;
                announce(
                  (err && err.message) ||
                    tr("orders.waitlistRemoveError", "Could not remove this alert right now."),
                  true
                );
              });
          }
        );
        actions.appendChild(removeBtn);

        row.appendChild(actions);
        return row;
      }

      for (var i = 0; i < items.length; i++) {
        var rowEl = renderRow(items[i]);
        if (rowEl) list.appendChild(rowEl);
      }

      box.appendChild(list);
      box.appendChild(statusEl);
      return box;
    }

    return { renderRestockWaitlists: renderRestockWaitlists };
  }

  var api = { create: create };
  if (root) root.YL_ORDERS_WAITLISTS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
