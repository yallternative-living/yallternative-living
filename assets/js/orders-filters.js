/**
 * @fileoverview Delivered-order per-item review links plus server-backed
 * search, status filter pills, and Load more pagination for orders.html.
 * Loaded eagerly right before assets/js/orders.js so normal order-history
 * loads never pull in secondary orders-panels.css.
 *
 * SECURITY INVARIANT: Uses DOM APIs + textContent exclusively (zero innerHTML)
 * and never logs or writes magic-link tokens or filter state to history/URLs.
 */
/* global module */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";

  var SKIP_IDS = { "gift-card": 1, "yallternative-gift-card": 1 };
  var STATUS_FILTERS = [
    ["all", "All"],
    ["processing", "Processing"],
    ["shipped", "Shipped"],
    ["delivered", "Delivered"],
    ["cancelled", "Cancelled / Refunded"]
  ];

  function isReviewableOrder(order) {
    if (!order || typeof order !== "object") return false;
    var s = String(order.status || "")
      .trim()
      .toLowerCase();
    var d = String(order.delivery || "")
      .trim()
      .toLowerCase();
    if (d === "workshop" || d === "digital") return false;
    if (s === "delivered") return true;
    return (s === "shipped" || s === "fulfilled") && d === "pickup";
  }

  function reviewTargetsForLine(line, helpers) {
    if (!line || typeof line !== "object") return [];
    var kind = String(line.kind || "")
      .trim()
      .toLowerCase();
    if (kind === "gift-card" || kind === "workshop") return [];
    var pid = String(line.productId || "").trim();
    if (!pid || SKIP_IDS[pid]) return [];
    var catalogProduct =
      helpers?.catalogProduct ||
      ((id) => (root.YL_PRODUCTS?.products || []).find((p) => p?.id === id) || null);
    var catalogBundle =
      helpers?.catalogBundle ||
      ((id) => {
        var b = String(id || "").replace(/^bundle-/, "");
        return (b && (root.YL_PRODUCTS?.bundles || []).find((x) => x?.id === b)) || null;
      });
    var out = [];
    var bv =
      line.bundleVariants && typeof line.bundleVariants === "object" ? line.bundleVariants : {};
    var pushProd = (id, variant) => {
      var cleanId = String(id || "").trim();
      if (!cleanId || SKIP_IDS[cleanId] || !catalogProduct) return;
      var p = catalogProduct(cleanId);
      if (!p || p.category === "gift-cards" || p.category === "workshops") return;
      out.push({
        id: p.id,
        name: p.name || cleanId,
        variant: String(variant || bv[cleanId] || "").trim()
      });
    };
    if (isArr(line.boxProductIds) && line.boxProductIds.length) {
      line.boxProductIds.forEach((id) => pushProd(id, ""));
      return out;
    }
    var bundle = catalogBundle ? catalogBundle(pid) : null;
    if (bundle && isArr(bundle.productIds) && bundle.productIds.length) {
      bundle.productIds.forEach((id) => pushProd(id, ""));
      return out;
    }
    pushProd(pid, line.variant);
    return out;
  }

  function reviewedSetForOrder(order) {
    var set = typeof Set === "function" ? new Set() : null;
    if (!set || !order || !isArr(order.reviewedProductIds)) return set;
    order.reviewedProductIds.forEach((id) => {
      var clean = String(id || "")
        .trim()
        .toLowerCase();
      if (clean) set.add(clean);
    });
    return set;
  }

  function reviewTargetsForOrder(order, helpers) {
    if (!isReviewableOrder(order) || !isArr(order.items)) return [];
    var seen = typeof Set === "function" ? new Set() : null;
    var out = [];
    for (var i = 0; i < order.items.length; i++) {
      var targets = reviewTargetsForLine(order.items[i], helpers);
      for (var j = 0; j < targets.length; j++) {
        var t = targets[j];
        if (seen && seen.has(t.id)) continue;
        if (seen) seen.add(t.id);
        out.push(t);
      }
    }
    return out;
  }

  function buildReviewHref(target, orderRef) {
    var params = [];
    if (target.variant) params.push("variant=" + encodeURIComponent(target.variant));
    if (orderRef) params.push("order=" + encodeURIComponent(orderRef));
    return (
      "/products/" +
      encodeURIComponent(target.id) +
      ".html" +
      (params.length ? "?" + params.join("&") : "") +
      "#pdpReviews"
    );
  }

  function appendItemReviewLinks(li, order, line, seenIds, helpers) {
    if (!li || !isReviewableOrder(order)) return 0;
    var targets = reviewTargetsForLine(line, helpers);
    if (!targets.length) return 0;
    var el = helpers.el;
    var ref = isFn(helpers.shortOrderRef) ? helpers.shortOrderRef(order.sessionId) : "";
    var reviewedSet = reviewedSetForOrder(order);
    var unique = targets.filter((t) => {
      if (seenIds && seenIds.has(t.id)) return false;
      if (seenIds) seenIds.add(t.id);
      return true;
    });
    if (!unique.length) return 0;
    var wrap = el("span", "orders-item-review-wrap");
    unique.forEach((t) => {
      var cleanId = String(t.id || "").toLowerCase();
      if (reviewedSet && reviewedSet.has(cleanId)) {
        var badge = el("span", "orders-item-reviewed-badge", "Reviewed");
        badge.setAttribute("data-review-product-id", t.id);
        badge.setAttribute("aria-label", t.name + " reviewed");
        wrap.appendChild(badge);
        return;
      }
      var label = unique.length > 1 ? "Review " + t.name : "Leave a review";
      var a = el("a", "orders-item-review-link", label);
      a.setAttribute("href", buildReviewHref(t, ref));
      a.setAttribute("aria-label", "Leave a review for " + t.name);
      a.setAttribute("data-review-product-id", t.id);
      if (isFn(helpers.onReviewItem)) {
        a.addEventListener("click", (e) => {
          if (isFn(helpers.hasReviewSession) && !helpers.hasReviewSession()) return;
          e.preventDefault();
          helpers.onReviewItem(order, t, a);
        });
      }
      wrap.appendChild(a);
    });
    li.appendChild(wrap);
    return unique.length;
  }

  function renderOrderItems(order, helpers) {
    var el = helpers.el;
    var tr = helpers.tr;
    var money = helpers.money;
    var items = isArr(order && order.items) ? order.items : [];
    if (!items.length) {
      return el(
        "p",
        "muted",
        tr("orders.noLines", "The line items for this order are on its status page.")
      );
    }
    var rowStates = [];
    if (isFn(helpers.cartLinesFor)) helpers.cartLinesFor(order, rowStates);
    var list = el("ul", "orders-items");
    var seenR = typeof Set === "function" ? new Set() : null;
    for (var i = 0; i < items.length; i++) {
      var line = items[i] || {};
      var itemName = String(line.name == null ? "Item" : line.name);
      var qty = Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1;
      var res = rowStates[i] || {};
      var li = el("li", "orders-item");
      var main = el("div", "orders-item-main");
      var titleRow = el("div", "orders-item-title-row");
      var prodHref =
        line.reorderable && res.entry && isFn(helpers.safeProductHref)
          ? helpers.safeProductHref(res.entry.id)
          : "";
      if (prodHref) {
        var nameLink = el("a", "orders-item-name orders-item-link", itemName);
        nameLink.setAttribute("href", prodHref);
        titleRow.appendChild(nameLink);
      } else {
        titleRow.appendChild(el("span", "orders-item-name", itemName));
      }
      if (!res.ok && res.detail && res.detail.canNotify) {
        titleRow.appendChild(
          el(
            "span",
            "orders-item-stock-badge",
            res.detail.reason === "coming_soon"
              ? tr("orders.comingSoon", "Coming soon")
              : tr("orders.soldOut", "Sold out")
          )
        );
      }
      main.appendChild(titleRow);
      var unit = money(line.unitCents, order.currency);
      var qtySpan = el("span", "orders-item-qty");
      qtySpan.appendChild(el("span", "orders-item-qty-count", "× " + qty));
      if (unit) qtySpan.appendChild(el("span", "orders-item-unit-price", " · " + unit + " each"));
      main.appendChild(qtySpan);
      li.appendChild(main);
      if (res.ok && res.cartLine && isFn(helpers.mkBtn)) {
        var buyBtn = helpers.mkBtn(
          "btn btn-outline btn-sm orders-buy-again-btn",
          tr("orders.buyAgain", "Buy again"),
          ((cl) => () => {
            if (root.YLCart && isFn(root.YLCart.addItem)) root.YLCart.addItem(cl);
          })(res.cartLine)
        );
        if (isFn(helpers.label)) {
          helpers.label(
            buyBtn,
            tr("orders.buyAgainAria", { item: itemName }, "Buy again: " + itemName)
          );
        }
        li.appendChild(buyBtn);
      } else if (
        res.detail &&
        res.detail.canNotify &&
        res.detail.productId &&
        isFn(helpers.makeNotifyBtn)
      ) {
        li.appendChild(helpers.makeNotifyBtn(res.detail, itemName));
      }
      appendItemReviewLinks(li, order, line, seenR, helpers);
      list.appendChild(li);
    }
    return list;
  }

  function buildQueryString(query) {
    if (!query || typeof query !== "object") return "";
    var parts = [];
    var status = String(query.status || "all")
      .trim()
      .toLowerCase();
    var q = String(query.q || "").trim();
    var offset = Number(query.offset) || 0;
    var limit = Number(query.limit) || 0;
    if (status && status !== "all") parts.push("status=" + encodeURIComponent(status));
    if (q) parts.push("q=" + encodeURIComponent(q));
    if (offset > 0) parts.push("offset=" + encodeURIComponent(String(Math.floor(offset))));
    if (limit > 0) parts.push("limit=" + encodeURIComponent(String(Math.floor(limit))));
    if (query.ordersOnly) parts.push("ordersOnly=1");
    return parts.join("&");
  }

  function mountOrderBrowser(container, data, deps) {
    var el = deps.el;
    var renderOrder = deps.renderOrder;
    var fetchPage = deps.fetchPage;
    var tr = deps.tr || ((_k, _v, f) => (typeof f === "string" ? f : _v));
    var orders = data && isArr(data.orders) ? data.orders.slice() : [];
    var state = {
      status: "all",
      q: "",
      orders,
      totalCount: typeof data?.totalCount === "number" ? data.totalCount : orders.length,
      totalAllCount:
        typeof data?.totalAllCount === "number"
          ? data.totalAllCount
          : typeof data?.totalCount === "number"
            ? data.totalCount
            : orders.length,
      hasMore: Boolean(data?.hasMore),
      nextOffset: typeof data?.nextOffset === "number" ? data.nextOffset : null,
      statusCounts: (data && data.statusCounts) || null,
      loading: false,
      timer: null,
      reqSeq: 0
    };

    var toolbar = el("div", "orders-toolbar");
    var searchForm = el("form", "orders-search-form");
    searchForm.setAttribute("role", "search");
    var searchLbl = el("label", "sr-only", "Search orders");
    searchLbl.setAttribute("for", "ordersSearchInput");
    var searchInput = el("input", "orders-search-input");
    searchInput.type = "search";
    searchInput.id = "ordersSearchInput";
    searchInput.placeholder = "Search product name or #order number";
    searchInput.setAttribute("autocomplete", "off");
    var clearBtn = el("button", "btn btn-outline btn-sm orders-search-clear", "Clear");
    clearBtn.type = "button";
    clearBtn.hidden = true;
    searchForm.appendChild(searchLbl);
    searchForm.appendChild(searchInput);
    searchForm.appendChild(clearBtn);

    var pillsWrap = el("div", "orders-status-pills");
    pillsWrap.setAttribute("role", "group");
    pillsWrap.setAttribute("aria-label", "Filter orders by status");
    var pillEls = {};
    STATUS_FILTERS.forEach(([key, label]) => {
      var b = el(
        "button",
        "filter-pill orders-status-pill" + (key === "all" ? " active" : ""),
        label
      );
      b.type = "button";
      b.setAttribute("data-status-filter", key);
      b.setAttribute("aria-pressed", key === "all" ? "true" : "false");
      pillEls[key] = b;
      pillsWrap.appendChild(b);
    });

    var summary = el("p", "orders-result-summary muted");
    summary.setAttribute("role", "status");
    summary.setAttribute("aria-live", "polite");

    toolbar.appendChild(searchForm);
    toolbar.appendChild(pillsWrap);
    toolbar.appendChild(summary);

    var listEl = el("div", "orders-list");
    var emptyEl = el("div", "orders-filter-empty");
    emptyEl.hidden = true;
    var pagerEl = el("div", "orders-pagination");
    pagerEl.hidden = true;

    container.appendChild(toolbar);
    container.appendChild(listEl);
    container.appendChild(emptyEl);
    container.appendChild(pagerEl);

    var decorateOrder = (ord) => {
      var topClaims = data && isArr(data.claims) ? data.claims : [];
      var topChanges = data && isArr(data.changeRequests) ? data.changeRequests : [];
      var copy = ord || {};
      if (!isArr(copy.claims) && topClaims.length && copy.sessionId) {
        copy.claims = topClaims.filter((c) => c && c.sessionId === copy.sessionId);
      }
      if (!isArr(copy.changeRequests) && topChanges.length && copy.sessionId) {
        copy.changeRequests = topChanges.filter((r) => r && r.sessionId === copy.sessionId);
      }
      return renderOrder(copy);
    };

    var syncToolbar = () => {
      clearBtn.hidden = !searchInput.value.trim();
      STATUS_FILTERS.forEach(([key, label]) => {
        var b = pillEls[key];
        var active = state.status === key;
        b.classList?.toggle("active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
        var cnt =
          state.statusCounts && typeof state.statusCounts[key] === "number"
            ? state.statusCounts[key]
            : null;
        b.textContent = cnt === null ? label : label + " (" + cnt + ")";
      });
      if (state.loading) {
        summary.textContent = "Updating orders…";
      } else if (state.totalCount === 0 && (state.q || state.status !== "all")) {
        summary.textContent = "No matching orders found.";
      } else {
        summary.textContent =
          "Showing " +
          state.orders.length +
          " of " +
          state.totalCount +
          (state.totalCount === 1 ? " order" : " orders");
      }
    };

    var renderPager = () => {
      pagerEl.textContent = "";
      if (!state.hasMore || state.nextOffset === null) {
        pagerEl.hidden = true;
        return;
      }
      pagerEl.hidden = false;
      var moreBtn = el("button", "btn btn-outline orders-load-more-btn", "Load more orders");
      moreBtn.type = "button";
      moreBtn.disabled = state.loading;
      moreBtn.addEventListener("click", () => runQuery({ append: true }));
      pagerEl.appendChild(moreBtn);
    };

    var renderEmpty = () => {
      emptyEl.textContent = "";
      if (state.orders.length > 0 || state.totalAllCount === 0) {
        emptyEl.hidden = true;
        return;
      }
      emptyEl.hidden = false;
      emptyEl.appendChild(el("p", "muted", "No orders match your current search or filter."));
      var resetBtn = el(
        "button",
        "btn btn-outline btn-sm orders-reset-filters-btn",
        "Reset filters"
      );
      resetBtn.type = "button";
      resetBtn.addEventListener("click", () => {
        state.status = "all";
        state.q = "";
        searchInput.value = "";
        runQuery({ append: false, focusSearch: true });
      });
      emptyEl.appendChild(resetBtn);
    };

    var runQuery = (opts) => {
      if (!isFn(fetchPage)) return;
      var append = Boolean(opts && opts.append);
      var mySeq = ++state.reqSeq;
      state.loading = true;
      syncToolbar();
      renderPager();
      var query = {
        status: state.status,
        q: state.q,
        offset: append ? state.nextOffset || state.orders.length : 0,
        ordersOnly: true
      };
      Promise.resolve(fetchPage(query)).then(
        (res) => {
          if (mySeq !== state.reqSeq) return;
          state.loading = false;
          if (!res || res.status !== 200 || !res.data || !isArr(res.data.orders)) {
            summary.textContent = tr(
              "orders.filterFailed",
              "We couldn't update your orders just now. Please try again."
            );
            renderPager();
            return;
          }
          var nextRows = res.data.orders;
          if (append) {
            state.orders = state.orders.concat(nextRows);
            nextRows.forEach((o) => listEl.appendChild(decorateOrder(o)));
          } else {
            state.orders = nextRows.slice();
            listEl.textContent = "";
            state.orders.forEach((o) => listEl.appendChild(decorateOrder(o)));
          }
          state.totalCount =
            typeof res.data.totalCount === "number" ? res.data.totalCount : state.orders.length;
          if (typeof res.data.totalAllCount === "number") {
            state.totalAllCount = res.data.totalAllCount;
          }
          if (res.data.statusCounts) state.statusCounts = res.data.statusCounts;
          state.hasMore = Boolean(res.data.hasMore);
          state.nextOffset = typeof res.data.nextOffset === "number" ? res.data.nextOffset : null;
          syncToolbar();
          renderEmpty();
          renderPager();
          if (opts && opts.focusSearch && isFn(searchInput.focus)) searchInput.focus();
        },
        () => {
          if (mySeq !== state.reqSeq) return;
          state.loading = false;
          summary.textContent = "We couldn't update your orders just now. Please try again.";
          renderPager();
        }
      );
    };

    // Hide toolbar only if there is a single page with no filters/search needed?
    // Keep search/pills accessible whenever orders exist (or server reported totalAllCount > 0).
    toolbar.hidden = state.totalAllCount <= 0;

    state.orders.forEach((o) => listEl.appendChild(decorateOrder(o)));
    syncToolbar();
    renderEmpty();
    renderPager();

    searchInput.addEventListener("input", () => {
      clearBtn.hidden = !searchInput.value.trim();
      clearTimeout(state.timer);
      state.timer = setTimeout(() => {
        var nextQ = String(searchInput.value || "").trim();
        if (nextQ === state.q) return;
        state.q = nextQ;
        runQuery({ append: false });
      }, 250);
    });
    searchForm.addEventListener("submit", (e) => {
      e.preventDefault();
      clearTimeout(state.timer);
      state.q = String(searchInput.value || "").trim();
      runQuery({ append: false });
    });
    clearBtn.addEventListener("click", () => {
      clearTimeout(state.timer);
      searchInput.value = "";
      state.q = "";
      runQuery({ append: false, focusSearch: true });
    });
    pillsWrap.addEventListener("click", (e) => {
      var btn = e.target && e.target.closest ? e.target.closest("[data-status-filter]") : null;
      if (!btn) return;
      var nextStatus = btn.getAttribute("data-status-filter") || "all";
      if (nextStatus === state.status) return;
      state.status = nextStatus;
      runQuery({ append: false });
    });
  }

  root.YL_ORDERS_FILTERS = {
    STATUS_FILTERS,
    isReviewableOrder,
    reviewTargetsForLine,
    reviewTargetsForOrder,
    appendItemReviewLinks,
    renderOrderItems,
    buildQueryString,
    mountOrderBrowser
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_ORDERS_FILTERS;
})(typeof window !== "undefined" ? window : this);
