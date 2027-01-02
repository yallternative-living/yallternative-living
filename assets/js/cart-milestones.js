/**
 * @fileoverview Lazy-loaded shipping milestone and free-gift evaluation helpers.
 * Loaded on demand alongside assets/js/cart-drawer.js when the cart drawer opens.
 */
/* global module, require */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";
  var isStr = (v) => typeof v === "string";
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var env = () => (typeof window !== "undefined" ? window : root);
  var getUtils = () => env().YL_UTILS || root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var tr = (...a) => getUtils().tr(...a);
  var money = (v) => getUtils().money(v);
  var getCartProductMap = (cat) => getUtils().getProductMap(cat);

  var DEFAULT_FREE_GIFT_THRESHOLD = 60;
  var DEFAULT_FREE_GIFT_NAME = "Free Handcrafted Pocket Salve";

  var catalogObj = () => env().YL_PRODUCTS || root.YL_PRODUCTS || {};
  var shopConfig = () => catalogObj().shop || {};
  var freeShipThreshold = () => getUtils().freeShipThreshold(shopConfig());

  var getShippingMilestones = () => {
    var raw = shopConfig().shippingMilestones;
    if (isArr(raw) && raw.length) {
      var valid = raw
        .filter(
          (m) =>
            m && typeof m === "object" && isFinite(Number(m.threshold)) && Number(m.threshold) > 0
        )
        .map((m) => ({
          threshold: Number(m.threshold),
          reward: String(m.reward || "Reward").trim(),
          icon: String(m.icon || "truck").trim()
        }))
        .sort((a, b) => a.threshold - b.threshold);
      if (valid.length) return valid;
    }
    return [{ threshold: freeShipThreshold(), reward: "Free Tracked Shipping", icon: "truck" }];
  };

  var normGiftName = (s) => {
    var t = String(s || "").trim();
    return !t ? DEFAULT_FREE_GIFT_NAME : /^free /i.test(t) ? t : "Free " + t;
  };

  var freeGiftFor = (physSub) => {
    var shop = shopConfig();
    var fg = shop.freeGift;
    var threshold = DEFAULT_FREE_GIFT_THRESHOLD;
    var name = DEFAULT_FREE_GIFT_NAME;
    if (fg === false) return null;
    if (fg && typeof fg === "object") {
      if (fg.enabled === false) return null;
      var rawT = fg.threshold;
      var n = rawT == null || rawT === "" ? NaN : Number(rawT);
      threshold = isFinite(n) ? (n > 0 ? n : 0) : DEFAULT_FREE_GIFT_THRESHOLD;
      if (threshold <= 0) return null;
      name = normGiftName(fg.name);
    } else {
      for (var m of isArr(shop.shippingMilestones) ? shop.shippingMilestones : []) {
        if (!m) continue;
        var reward = String(m.reward || "").trim();
        var dollars = Number(m.threshold);
        if ((m.icon === "gift" || /salve|gift/i.test(reward)) && isFinite(dollars) && dollars > 0) {
          threshold = dollars;
          if (reward) name = normGiftName(reward);
          break;
        }
      }
    }
    var subCents = Math.round((Number(physSub) || 0) * 100);
    if (subCents < Math.round(threshold * 100)) return null;
    var byId = getCartProductMap(catalogObj());
    var rawOpts =
      fg && isArr(fg.options)
        ? fg.options.map((id) => (isStr(id) ? id.trim() : "")).filter(Boolean)
        : [];
    var options = rawOpts.reduce((acc, rawId) => {
      var p = byId.get(rawId);
      if (p && !p.comingSoon && p.inStock !== false && p.stock !== 0)
        acc.push({
          id: p.id,
          name: p.name || p.id,
          ingredients: isArr(p.ingredients)
            ? p.ingredients.map((x) => (isStr(x) ? x : x?.name || "")).filter(Boolean)
            : [],
          allergens: isArr(p.allergens) ? p.allergens.slice() : [],
          ingredientsNote: isStr(p.ingredientsNote) ? p.ingredientsNote.trim() : ""
        });
      return acc;
    }, []);
    if (rawOpts.length && !options.length) return null;
    return { name: name, threshold: threshold, options: options };
  };

  var selectedFreeGiftOption = (fg, freeGiftId) => {
    var opts = fg?.options;
    if (!opts?.length) return null;
    if (freeGiftId) return opts.find((o) => o.id === freeGiftId) || opts[0];
    var ex = root?.YL_ALLERGEN_PROFILE?.get?.() || [];
    return ex.length
      ? opts.find((o) => !(o.allergens || []).some((a) => ex.includes(a))) || null
      : opts[0];
  };

  var calculateMilestoneStatus = (physSub, milestones, isPickup) => {
    var list = isArr(milestones) && milestones.length > 0 ? milestones : getShippingMilestones();
    var maxThreshold = list.length > 0 ? list[list.length - 1].threshold : 0;
    var mk = (message, progressPercent, nextMilestone, remaining, isAllUnlocked, max) => ({
      message,
      progressPercent,
      nextMilestone,
      remaining,
      isAllUnlocked,
      milestones: list,
      maxThreshold: max === undefined ? maxThreshold : max
    });

    if (isPickup) {
      return mk(
        tr("cart.pickupSelected", "Local Market Pick-up Selected ($0 Shipping)"),
        100,
        null,
        0,
        true
      );
    }
    if (maxThreshold <= 0) return mk("", 0, null, 0, false, 0);

    var currentSub = Math.max(0, Number(physSub) || 0);
    var nextIndex = list.findIndex((m) => currentSub < m.threshold);
    var nextMilestone = nextIndex !== -1 ? list[nextIndex] : null;
    var pct = Math.min(100, Math.round((currentSub / maxThreshold) * 100));

    if (!nextMilestone) {
      var extras = list
        .slice(1)
        .map((m) => {
          var label = String(m.reward || "").trim();
          return !label ? "" : /^free /i.test(label) ? label : "Free " + label;
        })
        .filter(Boolean)
        .join(" + ");
      var r0 = list[0].reward;
      var singleReward = /^free/i.test(r0) ? r0.toLowerCase() : r0;
      var allMsg =
        list.length > 1 && extras
          ? tr(
              "tpl.milestoneAllUnlocked",
              { rewards: extras },
              "🎉 All perks unlocked! Free Shipping + " + extras + "!"
            )
          : list.length > 1
            ? tr("cart.milestoneAllUnlockedShipping", "🎉 All perks unlocked! Free Shipping!")
            : tr(
                "tpl.milestoneSingleUnlocked",
                { reward: singleReward },
                "🎉 You've unlocked " + singleReward + "!"
              );
      return mk(allMsg, 100, null, 0, true);
    }

    var remaining = Math.round((nextMilestone.threshold - currentSub) * 100) / 100;
    var rewardLabel = nextMilestone.reward;
    if (nextIndex !== 0 && !/^free /i.test(rewardLabel)) rewardLabel = "Free " + rewardLabel;
    var msg =
      nextIndex === 0
        ? tr(
            "tpl.milestoneFirst",
            { amount: money(remaining), reward: rewardLabel },
            "Add " + money(remaining) + " for " + rewardLabel + "!"
          )
        : tr(
            "tpl.milestoneNext",
            { amount: money(remaining), reward: rewardLabel },
            "Add " + money(remaining) + " more to unlock a " + rewardLabel + "!"
          );

    return mk(msg, pct, nextMilestone, remaining, false);
  };

  var generateShareCartUrl = (items, norm) => {
    if (!items || !items.length) return "";
    var compact = items
      .map((it) => {
        var parts = [it.id, it.qty];
        var bundleChoices = norm ? norm(it.bundleVariants) : it.bundleVariants || null;
        if (bundleChoices || it.boxProductIds) {
          parts.push(
            "~" +
              (it.boxProductIds || Object.keys(bundleChoices))
                .map((pid) => {
                  var label = (bundleChoices && bundleChoices[pid]) || "";
                  return encodeURIComponent(pid) + "=" + encodeURIComponent(label);
                })
                .join("|")
          );
        } else if (it.variantLabel) {
          parts.push(it.variantLabel);
        }
        return parts.join(":");
      })
      .join(",");
    var origin = env().location?.origin || "";
    return origin + "/shop.html?cart=" + encodeURIComponent(compact);
  };

  var renderGiftOptionRow = (id, name, chk, title, desc, price) =>
    `<label class="yl-gift-opt" for="${id}"><input type="checkbox" id="${id}" name="${name}"${chk ? " checked" : ""}><span>${price ? `<span><b>${title}</b><em>${price}</em></span>` : `<b>${title}</b>`}${desc ? `<small>${desc}</small>` : ""}</span></label>`;

  root.YL_CART_MILESTONES = {
    getShippingMilestones,
    freeGiftFor,
    selectedFreeGiftOption,
    calculateMilestoneStatus,
    generateShareCartUrl,
    renderGiftOptionRow
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.YL_CART_MILESTONES;
  }
})(typeof window !== "undefined" ? window : globalThis);
