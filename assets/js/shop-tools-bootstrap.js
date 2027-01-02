/* global module */
/** @fileoverview Shop-only Custom Box Builder lazy bootstrap (shop.html). */
((root) => {
  "use strict";

  var ID = "custom-box-section",
    HASH = "#" + ID,
    EDIT_EV = "yl-edit-custom-box";

  var make = (S) => {
    var { byId, cjsReq, getShopToolsDeps, loadLazyModule, notifyLazyLoadError } = S || {},
      initFn = root?.YL_SHOP_TOOLS || cjsReq?.("./shop-tools.js"),
      mod = typeof initFn == "function" ? initFn(getShopToolsDeps()) : null;

    var initCustomBoxLazy = () => {
      var section = byId(ID);
      if (!section || !byId("customBoxCard")) return;
      if (mod) return mod.initCustomBox();
      if (
        root?.YL_CONTENT?.site?.enableCustomBoxBuilder === false ||
        !root?.YL_PRODUCTS?.shop?.customBox
      )
        return void (section.hidden = true);
      section.hidden = false;

      var loc = root.location,
        st = 0,
        pending = "",
        io = null,
        on = (el, ev, fn) => el?.addEventListener?.(ev, fn),
        isHash = () => (loc?.hash || "").toLowerCase() === HASH;

      var activate = (key) => {
        if (key) pending = key;
        if (st) return;
        st = 1;
        loadLazyModule("shop-tools", "YL_SHOP_TOOLS")
          .then((fn) => {
            if (!mod && typeof fn == "function") mod = fn(getShopToolsDeps());
            if (!mod) return void (st = 0);
            st = 2;
            io?.disconnect();
            mod.initCustomBox();
            var k = pending;
            pending = "";
            if (k) root.dispatchEvent?.(new CustomEvent(EDIT_EV, { detail: { key: k } }));
          })
          .catch(() => {
            st = 0;
            pending = "";
            notifyLazyLoadError?.("Couldn't load the custom box builder.");
          });
      };

      on(section, "pointerdown", () => activate());
      on(section, "focusin", () => activate());
      on(root, "hashchange", () => isHash() && activate());
      on(root, EDIT_EV, (e) => st < 2 && activate(e?.detail?.key || ""));

      var saved = false;
      try {
        saved = !!(
          root.sessionStorage?.getItem("yl-edit-box-key") ||
          root.localStorage?.getItem("yl_custom_box_draft")
        );
      } catch {
        /* ignore */
      }
      if (/(?:^|[?&])(?:box|editBox)=/.test(loc?.search || "") || isHash() || saved) activate();
      else
        io = root.YL_UTILS?.observeNear
          ? root.YL_UTILS.observeNear(section, activate, "300px")
          : activate();
    };

    return { initCustomBoxLazy };
  };

  if (typeof module !== "undefined" && module.exports) module.exports = make;
  if (root) root.YL_SHOP_TOOLS_BOOTSTRAP = make;
})(typeof window !== "undefined" ? window : null);
