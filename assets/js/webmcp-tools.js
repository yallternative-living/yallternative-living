/**
 * @fileoverview WebMCP storefront tool registry for Y'allternative Living.
 *
 * Feature-detects `(document.modelContext || navigator.modelContext)` with
 * `.registerTool` and registers 5 bounded, validated, non-PII storefront tools
 * (`search_catalog`, `get_product_details`, `get_cart`, `add_to_cart`,
 * `ask_store_policies`). Completely inert no-op in browsers without WebMCP.
 * Uses an AbortController so tools unregister cleanly on `pagehide` and can be
 * re-registered without duplicates.
 */
/* global module, require */
(function (root) {
  "use strict";

  function getUtils(win) {
    return (
      (win && win.YL_UTILS) ||
      (root && root.YL_UTILS) ||
      (typeof module !== "undefined" && module.exports && typeof require === "function"
        ? require("./storefront-utils.js")
        : {})
    );
  }

  var MAX_SEARCH_RESULTS = 10;
  var MAX_ADD_QTY = 10;
  var GIFT_CARD_ID = getUtils().GIFT_CARD_ID || "yallternative-gift-card";
  var TICKET_ID_PREFIX = getUtils().TICKET_ID_PREFIX || "ticket-";
  var POLICY_TOPICS = ["shipping", "returns", "pickup", "ingredients", "loyalty", "contact"];
  var MEDICAL_DISCLAIMER =
    "We make comfort products, not medicines — nothing here is meant to diagnose, treat, cure or prevent anything.";

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function toProductUrl(p) {
    if (!p) return "/shop.html";
    if (typeof p.url === "string" && p.url.trim()) {
      var u = p.url.trim();
      return u.charAt(0) === "/" || /^https?:\/\//i.test(u) ? u : "/" + u;
    }
    return "/products/" + String(p.id || "") + ".html";
  }

  function isOptionSoldOut(p, o) {
    if (!o || o.soldOut) return true;
    return !!(
      p &&
      p.stockByOption === true &&
      typeof o.stock === "number" &&
      Number.isFinite(o.stock) &&
      o.stock <= 0
    );
  }

  function isProductInStock(p) {
    if (!p) return false;
    if (
      p.comingSoon ||
      p.outOfStock === true ||
      p.inStock === false ||
      (typeof p.stock === "number" && Number.isFinite(p.stock) && p.stock <= 0)
    ) {
      return false;
    }
    if (p.variants && Array.isArray(p.variants.options) && p.variants.options.length > 0) {
      return p.variants.options.some(function (o) {
        return !isOptionSoldOut(p, o);
      });
    }
    return true;
  }

  function getCatalogProducts(win) {
    var w = win || root;
    if (w && w.YL_PRODUCTS && Array.isArray(w.YL_PRODUCTS.products)) {
      return w.YL_PRODUCTS.products;
    }
    if (w && w.YL_SEARCH_INDEX && Array.isArray(w.YL_SEARCH_INDEX.products)) {
      return w.YL_SEARCH_INDEX.products;
    }
    return [];
  }

  function findProductById(win, productId) {
    var id = String(productId || "").trim();
    if (!id) return null;
    var list = getCatalogProducts(win);
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) return list[i];
    }
    return null;
  }

  function getFreeShippingThreshold(win) {
    var w = win || root;
    var u = getUtils(w);
    if (typeof u.freeShipThreshold === "function") {
      return u.freeShipThreshold((w && w.YL_PRODUCTS && w.YL_PRODUCTS.shop) || {});
    }
    var raw =
      w && w.YL_PRODUCTS && w.YL_PRODUCTS.shop
        ? w.YL_PRODUCTS.shop.freeShippingThreshold
        : undefined;
    if (raw === 0 || raw === "0") return 0;
    var n = Number(raw);
    return isFinite(n) && n > 0 ? n : 40;
  }

  function fallbackMedicalRoute(win, rawQuery) {
    var w = win || root;
    var terms =
      w && w.YL_SEARCH_INDEX && Array.isArray(w.YL_SEARCH_INDEX.medicalQueryTerms)
        ? w.YL_SEARCH_INDEX.medicalQueryTerms
        : [];
    if (!terms.length) return null;
    var tokens = String(rawQuery || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(" ")
      .filter(Boolean);
    if (!tokens.length) return null;
    var covered = new Array(tokens.length);
    var found = [];
    for (var t = 0; t < terms.length; t++) {
      var needle = String(terms[t] || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(" ")
        .filter(Boolean);
      if (!needle.length || needle.length > tokens.length) continue;
      for (var i = 0; i + needle.length <= tokens.length; i++) {
        var hit = true;
        for (var j = 0; j < needle.length; j++) {
          if (tokens[i + j] !== needle[j]) {
            hit = false;
            break;
          }
        }
        if (hit) {
          if (found.indexOf(terms[t]) === -1) found.push(terms[t]);
          for (var k = 0; k < needle.length; k++) covered[i + k] = true;
        }
      }
    }
    if (!found.length) return null;
    var remaining = tokens.filter(function (_tok, idx) {
      return !covered[idx];
    });
    return {
      terms: found,
      strippedQuery: remaining.join(" "),
      invitation: "If you're looking for something kind to dry, rough skin, browse /shop.html."
    };
  }

  function buildBoundedCartSummary(win) {
    var w = win || root;
    var cart = w && w.YLCart;
    var rawItems = cart && typeof cart.items === "function" ? cart.items() : [];
    var items = [];
    var itemCount = 0;
    var subtotal = 0;
    var physicalSubtotal = 0;

    for (var i = 0; i < rawItems.length; i++) {
      var it = rawItems[i];
      if (!it || !it.id) continue;
      var qty = Math.max(1, parseInt(it.qty, 10) || 1);
      var unitPrice = round2(Math.max(0, (Number(it.price) || 0) + (Number(it.variantDelta) || 0)));
      var lineTotal = round2(unitPrice * qty);
      itemCount += qty;
      subtotal = round2(subtotal + lineTotal);
      var idStr = String(it.id);
      var u = getUtils(w);
      var isDigital =
        typeof u.shipsNothing === "function"
          ? u.shipsNothing(it)
          : idStr === (u.GIFT_CARD_ID || GIFT_CARD_ID) ||
            idStr.indexOf(u.TICKET_ID_PREFIX || TICKET_ID_PREFIX) === 0;
      if (!isDigital) {
        physicalSubtotal = round2(physicalSubtotal + lineTotal);
      }
      items.push({
        id: idStr,
        name: String(it.name || it.id),
        variant: it.variantLabel || null,
        qty: qty,
        unitPrice: unitPrice,
        lineTotal: lineTotal
      });
    }

    var threshold = getFreeShippingThreshold(w);
    var freeShippingRemaining =
      threshold > 0 && physicalSubtotal > 0 ? round2(Math.max(0, threshold - physicalSubtotal)) : 0;

    return {
      items: items,
      itemCount: itemCount,
      subtotal: subtotal,
      freeShippingThreshold: threshold,
      freeShippingRemaining: freeShippingRemaining
    };
  }

  /**
   * Builds the 5 bounded, validated storefront tool definitions.
   * @param {Object=} env Optional window/context override for testing.
   * @return {!Array<!Object>}
   */
  function createWebMcpTools(env) {
    var win = (env && env.window) || root;
    var writeChain = Promise.resolve();

    function serializeWrite(fn) {
      var next = writeChain.then(fn, fn);
      writeChain = next.then(
        function () {},
        function () {}
      );
      return next;
    }

    return [
      {
        name: "search_catalog",
        description:
          "Search Y'allternative Living's handmade self-care, salves, soaks, body care, and apparel catalog by keyword and optional category.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Search keywords (product name, scent, botanical, or use)."
            },
            category: {
              type: "string",
              description:
                "Optional category filter (apparel, salves, body, soaks, potions, ritual, gift-cards)."
            },
            maxResults: {
              type: "integer",
              minimum: 1,
              maximum: MAX_SEARCH_RESULTS,
              description: "Maximum number of products to return (1-10)."
            }
          },
          required: ["query"]
        },
        execute: function (args) {
          var params = args && typeof args === "object" ? args : {};
          var rawQuery = typeof params.query === "string" ? params.query.trim().slice(0, 120) : "";
          var category =
            typeof params.category === "string" ? params.category.trim().toLowerCase() : "";
          var requestedMax = parseInt(params.maxResults, 10);
          var maxResults =
            !isNaN(requestedMax) && requestedMax >= 1
              ? Math.min(requestedMax, MAX_SEARCH_RESULTS)
              : MAX_SEARCH_RESULTS;

          if (!rawQuery && !category) {
            return {
              query: "",
              total: 0,
              items: [],
              error: "Provide a search query or category."
            };
          }

          var products;
          var medicalNote = "";

          if (
            rawQuery &&
            win &&
            win.YL_SEARCH &&
            typeof win.YL_SEARCH.searchGlobal === "function"
          ) {
            var res = win.YL_SEARCH.searchGlobal(rawQuery);
            if (res && res.medical) {
              medicalNote =
                MEDICAL_DISCLAIMER +
                (res.medical.invitation ? " " + res.medical.invitation.trim() : "");
            }
            products = res && Array.isArray(res.products) ? res.products.slice() : [];
          } else {
            var medical = rawQuery ? fallbackMedicalRoute(win, rawQuery) : null;
            if (medical) {
              medicalNote = MEDICAL_DISCLAIMER;
            }
            var effectiveQuery = medical ? medical.strippedQuery : rawQuery;
            var all = getCatalogProducts(win);
            if (medical && !effectiveQuery) {
              products = [];
            } else if (!effectiveQuery && category) {
              products = all.slice();
            } else {
              var qLower = effectiveQuery.toLowerCase();
              var tokens = qLower.split(/\s+/).filter(Boolean);
              var searchIdx = (win || root).YL_SEARCH_INDEX;
              var overlays = searchIdx && searchIdx.productOverlays;
              var indexedKwById = null;
              if (!overlays && searchIdx && Array.isArray(searchIdx.products)) {
                indexedKwById = {};
                searchIdx.products.forEach(function (ip) {
                  if (ip && ip.id && Array.isArray(ip.keywords)) {
                    indexedKwById[ip.id] = ip.keywords;
                  }
                });
              }
              products = all.filter(function (p) {
                if (!p) return false;
                var kw =
                  overlays &&
                  Object.prototype.hasOwnProperty.call(overlays, p.id) &&
                  Array.isArray(overlays[p.id].keywords)
                    ? overlays[p.id].keywords
                    : indexedKwById && Object.prototype.hasOwnProperty.call(indexedKwById, p.id)
                      ? indexedKwById[p.id]
                      : Array.isArray(p.keywords)
                        ? p.keywords
                        : [];
                var hay = [
                  p.name,
                  p.category,
                  p.scent,
                  p.blurb,
                  kw.join(" "),
                  Array.isArray(p.ingredients) ? p.ingredients.join(" ") : ""
                ]
                  .filter(Boolean)
                  .join(" ")
                  .toLowerCase();
                if (hay.indexOf(qLower) !== -1) return true;
                return tokens.some(function (t) {
                  return t.length >= 2 && hay.indexOf(t) !== -1;
                });
              });
            }
          }

          if (category) {
            products = products.filter(function (p) {
              return p && String(p.category || "").toLowerCase() === category;
            });
          }

          var bounded = products.slice(0, maxResults).map(function (p) {
            return {
              id: String(p.id || ""),
              name: String(p.name || ""),
              price: round2(p.price),
              category: String(p.category || ""),
              inStock: isProductInStock(p),
              url: toProductUrl(p)
            };
          });

          var out = {
            query: rawQuery,
            total: bounded.length,
            items: bounded
          };
          if (medicalNote) out.notice = medicalNote;
          return out;
        }
      },
      {
        name: "get_product_details",
        description:
          "Retrieve non-PII details for a single Y'allternative Living product by productId (price, variants, scent, ingredients, storage, stock, URL).",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {
            productId: {
              type: "string",
              description: "Product ID slug (e.g. 'frankincense-salve', 'sleep-salve')."
            }
          },
          required: ["productId"]
        },
        execute: function (args) {
          var params = args && typeof args === "object" ? args : {};
          var productId =
            typeof params.productId === "string" ? params.productId.trim().slice(0, 80) : "";
          if (!productId) {
            return { error: "productId is required." };
          }
          var p = findProductById(win, productId);
          if (!p) {
            return { error: "Product not found.", productId: productId };
          }
          var variants = null;
          if (p.variants && Array.isArray(p.variants.options) && p.variants.options.length > 0) {
            variants = {
              name: String(p.variants.name || "Option"),
              options: p.variants.options.map(function (o) {
                var delta = Number(o.priceDelta) || 0;
                return {
                  label: String(o.label || ""),
                  price: round2((Number(p.price) || 0) + delta),
                  soldOut: isOptionSoldOut(p, o)
                };
              })
            };
          }
          return {
            id: String(p.id),
            name: String(p.name || ""),
            price: round2(p.price),
            variants: variants,
            scent: String(p.scent || ""),
            ingredients: Array.isArray(p.ingredients) ? p.ingredients.slice(0, 30) : [],
            storage:
              p.usageGuide && typeof p.usageGuide.storage === "string"
                ? p.usageGuide.storage
                : (win || root) &&
                    (win || root).YL_PRODUCT_DETAILS &&
                    (win || root).YL_PRODUCT_DETAILS[p.id] &&
                    typeof (win || root).YL_PRODUCT_DETAILS[p.id].storage === "string"
                  ? (win || root).YL_PRODUCT_DETAILS[p.id].storage
                  : "",
            inStock: isProductInStock(p),
            comingSoon: !!p.comingSoon,
            url: toProductUrl(p)
          };
        }
      },
      {
        name: "get_cart",
        description:
          "Read the shopper's current shopping cart lines, total item count, subtotal, and remaining spend for free tracked shipping.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {}
        },
        execute: function () {
          return buildBoundedCartSummary(win);
        }
      },
      {
        name: "add_to_cart",
        description:
          "Add an in-stock product to the shopper's cart. Products with options require a valid non-sold-out variant label.",
        annotations: { readOnlyHint: false, idempotentHint: false },
        inputSchema: {
          type: "object",
          properties: {
            productId: {
              type: "string",
              description: "Product ID slug to add."
            },
            variant: {
              type: "string",
              description:
                "Exact variant option label when the product has variants (e.g. '2 oz', 'L')."
            },
            qty: {
              type: "integer",
              minimum: 1,
              maximum: MAX_ADD_QTY,
              description: "Quantity to add (1-10, default 1)."
            }
          },
          required: ["productId"]
        },
        execute: function (args) {
          return serializeWrite(function () {
            var params = args && typeof args === "object" ? args : {};
            var productId =
              typeof params.productId === "string" ? params.productId.trim().slice(0, 80) : "";
            if (!productId) {
              return { ok: false, error: "productId is required." };
            }
            if (productId === GIFT_CARD_ID) {
              return {
                ok: false,
                error:
                  "Digital gift cards require recipient details. Configure one at /shop.html#gift-cards."
              };
            }
            var cart = win && win.YLCart;
            var addFn =
              cart && typeof cart.add === "function"
                ? cart.add
                : cart && typeof cart.addItem === "function"
                  ? cart.addItem
                  : null;
            if (!addFn) {
              return { ok: false, error: "Cart is not available on this page." };
            }

            var p = findProductById(win, productId);
            if (!p) {
              return { ok: false, error: "Product not found: " + productId };
            }
            if (p.comingSoon) {
              return { ok: false, error: p.name + " is coming soon and cannot be added yet." };
            }
            if (!isProductInStock(p)) {
              return { ok: false, error: p.name + " is currently sold out." };
            }

            var qty = 1;
            if (params.qty !== undefined && params.qty !== null && params.qty !== "") {
              var parsedQty = Number(params.qty);
              if (!isFinite(parsedQty) || Math.floor(parsedQty) !== parsedQty || parsedQty < 1) {
                return { ok: false, error: "qty must be a positive integer between 1 and 10." };
              }
              qty = Math.min(parsedQty, MAX_ADD_QTY);
            }

            var variantName = "";
            var variantLabel = "";
            var variantDelta = 0;
            var matchedOpt = null;

            if (p.variants && Array.isArray(p.variants.options) && p.variants.options.length > 0) {
              var available = p.variants.options.filter(function (o) {
                return !isOptionSoldOut(p, o);
              });
              var validLabels = available.map(function (o) {
                return o.label;
              });
              if (!available.length) {
                return { ok: false, error: p.name + " is currently sold out." };
              }
              var requestedVariant =
                typeof params.variant === "string" ? params.variant.trim() : "";
              if (!requestedVariant) {
                return {
                  ok: false,
                  error:
                    "Variant (" +
                    (p.variants.name || "Option") +
                    ") is required for " +
                    p.name +
                    ". Valid options: " +
                    validLabels.join(", "),
                  validOptions: validLabels
                };
              }
              var reqNorm = requestedVariant.toLowerCase();
              for (var i = 0; i < p.variants.options.length; i++) {
                var opt = p.variants.options[i];
                if (
                  opt &&
                  String(opt.label || "")
                    .trim()
                    .toLowerCase() === reqNorm
                ) {
                  matchedOpt = opt;
                  break;
                }
              }
              if (!matchedOpt) {
                return {
                  ok: false,
                  error:
                    'Invalid variant "' +
                    requestedVariant +
                    '" for ' +
                    p.name +
                    ". Valid options: " +
                    validLabels.join(", "),
                  validOptions: validLabels
                };
              }
              if (isOptionSoldOut(p, matchedOpt)) {
                return {
                  ok: false,
                  error:
                    'Variant "' +
                    matchedOpt.label +
                    '" is sold out for ' +
                    p.name +
                    ". Valid options: " +
                    validLabels.join(", "),
                  validOptions: validLabels
                };
              }
              variantName = p.variants.name || "Option";
              variantLabel = matchedOpt.label;
              variantDelta = Number(matchedOpt.priceDelta) || 0;
            }

            var rawStockLimit =
              p.stockByOption === true &&
              matchedOpt &&
              typeof matchedOpt.stock === "number" &&
              Number.isFinite(matchedOpt.stock)
                ? matchedOpt.stock
                : typeof p.stock === "number" && Number.isFinite(p.stock)
                  ? p.stock
                  : null;
            var stockLimit =
              rawStockLimit !== null && rawStockLimit > 0 ? Math.floor(rawStockLimit) : null;

            if (stockLimit !== null) {
              var currentItems = typeof cart.items === "function" ? cart.items() : [];
              var existingQty = 0;
              var wantVariant = String(variantLabel || "");
              for (var ci = 0; ci < currentItems.length; ci++) {
                var item = currentItems[ci];
                if (!item || item.id !== p.id) continue;
                var itemVariant = String(item.variantLabel || item.variant || "");
                if (itemVariant === wantVariant) {
                  existingQty += Math.max(0, parseInt(item.qty, 10) || 0);
                }
              }
              var remainingStock = Math.max(0, stockLimit - existingQty);
              if (remainingStock <= 0) {
                return {
                  ok: false,
                  error:
                    "Cart already holds the maximum available stock (" +
                    stockLimit +
                    ") for " +
                    p.name +
                    (variantLabel ? " (" + variantLabel + ")" : "") +
                    ".",
                  maxQty: stockLimit,
                  cart: buildBoundedCartSummary(win)
                };
              }
              if (qty > remainingStock) {
                qty = remainingStock;
              }
            }

            addFn.call(cart, {
              id: p.id,
              name: p.name,
              price: Number(p.price) || 0,
              image: p.image || "",
              category: p.category || "",
              variantName: variantName,
              variantLabel: variantLabel,
              variantDelta: variantDelta,
              maxQty: stockLimit,
              qty: qty
            });

            return {
              ok: true,
              added: {
                id: p.id,
                name: p.name,
                variant: variantLabel || null,
                qty: qty
              },
              cart: buildBoundedCartSummary(win)
            };
          });
        }
      },
      {
        name: "ask_store_policies",
        description:
          "Return plain-text Y'allternative Living store policies for shipping, returns, local pickup, ingredients, loyalty, or contact info.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {
            topic: {
              type: "string",
              enum: POLICY_TOPICS,
              description:
                "Policy topic: shipping, returns, pickup, ingredients, loyalty, or contact."
            }
          },
          required: ["topic"]
        },
        execute: function (args) {
          var params = args && typeof args === "object" ? args : {};
          var topic = typeof params.topic === "string" ? params.topic.trim().toLowerCase() : "";
          if (POLICY_TOPICS.indexOf(topic) === -1) {
            return {
              error: "Unknown policy topic.",
              validTopics: POLICY_TOPICS.slice()
            };
          }

          var content = (win && win.YL_CONTENT) || {};
          var site = content.site || {};
          var contact = content.contact || {};
          var safety = (content.shop && content.shop.safetyNotes) || {};
          var threshold = getFreeShippingThreshold(win);

          if (topic === "shipping") {
            var shipCopy =
              threshold > 0
                ? "Free tracked US shipping on orders of $" +
                  threshold +
                  " or more; flat $10 shipping below $" +
                  threshold +
                  ". Orders ship from Landrum, SC in 1-3 business days."
                : "Flat $10 tracked US shipping on physical orders. Orders ship from Landrum, SC in 1-3 business days.";
            return { topic: "shipping", summary: shipCopy, url: "/policies.html" };
          }

          if (topic === "returns") {
            return {
              topic: "returns",
              summary:
                "Sealed items and unworn apparel can be exchanged or returned within 14 days (return shipping is customer responsibility). Opened apothecary/body-care items are final sale for hygiene. If an order arrives damaged or incorrect, email us within 7 days and we will make it right.",
              url: "/policies.html"
            };
          }

          if (topic === "pickup") {
            var pickupEnabled = site.enableLocalPickup !== false;
            return {
              topic: "pickup",
              summary: pickupEnabled
                ? "Free local market pick-up ($0 shipping) is available at upcoming Landrum, SC and Upstate SC pop-up markets. Select your market in the cart drawer before checkout."
                : "Local market pick-up is currently paused; all orders ship via tracked US mail.",
              url: "/events.html"
            };
          }

          if (topic === "ingredients") {
            var parts = [
              "Every salve, soak, scrub, and body product is handmade in small batches in Landrum, SC, with full ingredients listed in descending order of predominance on each product page.",
              MEDICAL_DISCLAIMER
            ];
            if (safety.patchTest) parts.push(safety.patchTest);
            if (safety.nutAllergy) parts.push(safety.nutAllergy);
            return {
              topic: "ingredients",
              summary: parts.join(" "),
              url: "/faq.html"
            };
          }

          if (topic === "loyalty") {
            var loyaltyName = site.loyaltyPointsName || "Alt-Points";
            var rate =
              Number(site.loyaltyPointsPerDollar) > 0 ? Number(site.loyaltyPointsPerDollar) : 1;
            var enabled = site.enableLoyaltyPoints === true;
            return {
              topic: "loyalty",
              summary: enabled
                ? loyaltyName + " rewards are active: earn " + rate + " point per dollar spent."
                : loyaltyName + " loyalty rewards are currently paused.",
              url: "/faq.html"
            };
          }

          var email = contact.email || "hello@yallternativeliving.com";
          return {
            topic: "contact",
            summary:
              "Email " +
              email +
              " or use the contact form at /contact.html. Based in Landrum, SC; we typically respond within 2 business days.",
            url: "/contact.html"
          };
        }
      }
    ];
  }

  var activeController = null;

  function getModelContext(env) {
    var doc = (env && env.document) || (typeof document !== "undefined" ? document : null);
    var nav = (env && env.navigator) || (typeof navigator !== "undefined" ? navigator : null);
    var mc = (doc && doc.modelContext) || (nav && nav.modelContext) || null;
    return mc && typeof mc.registerTool === "function" ? mc : null;
  }

  function unregisterWebMcpTools() {
    if (activeController) {
      try {
        activeController.abort();
      } catch {
        /* ignore */
      }
      activeController = null;
    }
  }

  /**
   * Registers all 5 storefront tools when WebMCP modelContext is supported.
   * Re-calling cleanly aborts prior registrations to prevent duplicates.
   * @param {Object=} env Optional environment overrides for testing.
   * @return {{registered: boolean, count: number, controller: ?AbortController, tools: !Array<!Object>}}
   */
  function registerWebMcpTools(env) {
    var mc = getModelContext(env);
    if (!mc) {
      return { registered: false, count: 0, controller: null, tools: [] };
    }
    unregisterWebMcpTools();
    var controller = new AbortController();
    activeController = controller;
    var tools = createWebMcpTools(env);
    var count = 0;

    for (var i = 0; i < tools.length; i++) {
      try {
        mc.registerTool(tools[i], { signal: controller.signal });
        count += 1;
      } catch {
        /* continue registering remaining tools */
      }
    }

    var win = (env && env.window) || root;
    if (win && typeof win.addEventListener === "function") {
      var cleanupOpts = { once: true, signal: controller.signal };
      try {
        win.addEventListener("pagehide", unregisterWebMcpTools, cleanupOpts);
      } catch {
        win.addEventListener("pagehide", unregisterWebMcpTools, { once: true });
      }
    }

    return {
      registered: count > 0,
      count: count,
      controller: controller,
      tools: tools
    };
  }

  var api = {
    POLICY_TOPICS: POLICY_TOPICS,
    createWebMcpTools: createWebMcpTools,
    registerWebMcpTools: registerWebMcpTools,
    unregisterWebMcpTools: unregisterWebMcpTools,
    getModelContext: getModelContext
  };

  if (root && typeof root === "object") {
    root.YL_WEBMCP = api;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  if (
    typeof document !== "undefined" &&
    root &&
    root === (typeof window !== "undefined" ? window : null)
  ) {
    try {
      registerWebMcpTools();
    } catch {
      /* never disrupt the storefront */
    }
  }
})(typeof window !== "undefined" ? window : this);
