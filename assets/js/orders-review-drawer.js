/* global module */
/**
 * @fileoverview Lazy-loaded multi-item review drawer for delivered and
 * picked-up orders on orders.html.
 *
 * Loaded on demand by assets/js/orders.js via loadOrderModule() when a buyer
 * clicks "Review items" or an item's "Leave a review" action.
 *
 * SECURITY INVARIANT: Uses DOM APIs + textContent exclusively (zero innerHTML)
 * and never writes tokens, emails, or PII into URLs.
 */
(function (root) {
  "use strict";

  var REVIEW_ENDPOINT = "/api/review";
  var SKIN_TYPES = ["Dry", "Normal", "Sensitive", "Oily/Combo"];
  var SCENT_STRENGTHS = ["Subtle", "Balanced", "Bold"];
  var ALLOWED_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
  var MAX_PHOTOS = 3;
  var MAX_PHOTO_BYTES = 4 * 1024 * 1024;
  var MAX_TOTAL_PHOTO_BYTES = 10 * 1024 * 1024;
  var SVG_NS = "http://www.w3.org/2000/svg";

  function svgIcon(paths, cls, size, fill) {
    var s = document.createElementNS(SVG_NS, "svg");
    if (cls) s.setAttribute("class", cls);
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("width", String(size || 16));
    s.setAttribute("height", String(size || 16));
    s.setAttribute("fill", fill || "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "1.9");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true");
    paths.forEach((p) => {
      var node = document.createElementNS(SVG_NS, p.tag || "path");
      Object.keys(p).forEach((k) => {
        if (k !== "tag") node.setAttribute(k, String(p[k]));
      });
      s.appendChild(node);
    });
    return s;
  }

  function validateReviewPhotos(files) {
    var list = Array.isArray(files) ? files : [];
    if (list.length > MAX_PHOTOS) return "You can attach up to 3 photos per review.";
    var total = 0;
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      var mime = String(f?.type || "")
        .trim()
        .toLowerCase();
      if (!ALLOWED_PHOTO_TYPES.includes(mime)) {
        return "Photos must be JPEG, PNG, or WebP images.";
      }
      var size = Number(f?.size) || 0;
      if (size <= 0) return "One of the selected photos is empty.";
      if (size > MAX_PHOTO_BYTES) return "Each photo must be 4 MB or smaller.";
      total += size;
      if (total > MAX_TOTAL_PHOTO_BYTES) return "Total photo size must be 10 MB or smaller.";
    }
    return "";
  }

  function create(ctx) {
    var { el, mkBtn, tr, readSession, request, showErr, clearErr, drawer } = ctx;
    var shortOrderRef = ctx.api?.shortOrderRef || (() => "");
    var rememberedName = "";
    var reviewDialog = null;
    var activeState = null;
    var cssLoaded = false;
    var ui = null;

    function loadDrawerCss() {
      if (cssLoaded) return;
      cssLoaded = true;
      var cssFn = root?.YL_LOAD_LAZY_STYLESHEET;
      if (typeof cssFn === "function") cssFn("/assets/css/orders-review-drawer.css");
    }

    function revokeDraftPhotos(draft) {
      if (!draft || !Array.isArray(draft.photos)) return;
      draft.photos.forEach((p) => {
        if (p.url && root?.URL?.revokeObjectURL) {
          root.URL.revokeObjectURL(p.url);
          p.url = "";
        }
      });
    }

    function revokeAllDraftPhotos(state) {
      if (!state || !state.drafts) return;
      Object.keys(state.drafts).forEach((k) => revokeDraftPhotos(state.drafts[k]));
    }

    if (root?.addEventListener) {
      root.addEventListener("pagehide", () => revokeAllDraftPhotos(activeState));
    }

    function getDraft(state, productId) {
      if (!state.drafts[productId]) {
        state.drafts[productId] = {
          rating: 0,
          review: "",
          skinType: "",
          scentFeel: "",
          photos: []
        };
      }
      return state.drafts[productId];
    }

    function isReviewed(state, productId) {
      return state.reviewed.has(String(productId || "").toLowerCase());
    }

    function findNextUnreviewedIndex(state, afterIdx) {
      var len = state.targets.length;
      for (var step = 1; step <= len; step++) {
        var idx = (afterIdx + step) % len;
        if (!isReviewed(state, state.targets[idx].id)) return idx;
      }
      return -1;
    }

    function countUnreviewed(state) {
      var count = 0;
      for (var i = 0; i < state.targets.length; i++) {
        if (!isReviewed(state, state.targets[i].id)) count++;
      }
      return count;
    }

    function markItemReviewedInCard(card, productId, itemName) {
      if (!card || !card.querySelectorAll || !productId) return;
      var links = card.querySelectorAll(".orders-item-review-link");
      for (var i = 0; i < links.length; i++) {
        var link = links[i];
        var pid = String(link.getAttribute("data-review-product-id") || "").toLowerCase();
        if (pid !== String(productId).toLowerCase()) continue;
        var badge = el("span", "orders-item-reviewed-badge", "Reviewed");
        badge.setAttribute("data-review-product-id", productId);
        badge.setAttribute("aria-label", (itemName || productId) + " reviewed");
        if (link.parentNode) link.parentNode.replaceChild(badge, link);
      }
    }

    function syncOrderReviewedList(order, productId) {
      if (!order || !productId) return;
      if (!Array.isArray(order.reviewedProductIds)) order.reviewedProductIds = [];
      var lower = String(productId).toLowerCase();
      if (!order.reviewedProductIds.some((x) => String(x || "").toLowerCase() === lower)) {
        order.reviewedProductIds.push(lower);
      }
    }

    function ensureDialog() {
      if (reviewDialog) return reviewDialog;
      var dlg = el("dialog", "orders-review-dialog");
      dlg.id = "ordersReviewDialog";
      dlg.setAttribute("aria-modal", "true");
      dlg.setAttribute("aria-labelledby", "ordersReviewTitle");

      var header = el("div", "orders-review-header");
      var titleRow = el("div", "orders-review-title-row");
      var titleEl = el("h2", "", "Review Order");
      titleEl.id = "ordersReviewTitle";
      var verifiedPill = el("span", "orders-review-verified-pill", "Verified Buyer");
      titleRow.append(titleEl, verifiedPill);
      var closeBtn = mkBtn("orders-claim-close", "×", () => closeReviewDrawer());
      closeBtn.id = "ordersReviewCloseBtn";
      closeBtn.setAttribute("aria-label", tr("orders.reviewClose", "Close review drawer"));
      header.append(titleRow, closeBtn);

      var form = el("form", "orders-review-form");
      form.id = "ordersReviewForm";
      form.setAttribute("novalidate", "");
      form.style.display = "contents";

      var body = el("div", "orders-review-body");

      var checklist = el("div", "orders-review-checklist");
      checklist.setAttribute("role", "tablist");
      checklist.setAttribute("aria-label", "Order items to review");

      var nameWrap = el("div", "orders-claim-field orders-review-name-field");
      var nameLabel = el("label", "", "Display name");
      nameLabel.setAttribute("for", "ordersReviewDisplayName");
      var nameInput = el("input", "");
      nameInput.type = "text";
      nameInput.id = "ordersReviewDisplayName";
      nameInput.name = "name";
      nameInput.setAttribute("autocomplete", "name");
      nameInput.setAttribute("maxlength", "100");
      nameInput.placeholder = "Your name (e.g. Morgan R.)";
      nameInput.required = true;
      var nameHelper = el(
        "p",
        "orders-review-helper",
        "Verified from your order session. No email needed."
      );
      nameInput.addEventListener("input", () => {
        rememberedName = String(nameInput.value || "");
      });
      nameWrap.append(nameLabel, nameInput, nameHelper);

      var statusEl = el("p", "orders-review-status", "");
      statusEl.id = "ordersReviewStatus";
      statusEl.setAttribute("role", "status");
      statusEl.setAttribute("aria-live", "polite");

      var errorBox = el("div", "field-error", "");
      errorBox.id = "ordersReviewError";
      errorBox.setAttribute("role", "alert");
      errorBox.hidden = true;

      var composerHost = el("div", "orders-review-composer-host");

      body.append(checklist, nameWrap, statusEl, errorBox, composerHost);

      var footer = el("div", "orders-review-footer");
      var footerActions = el("div", "orders-review-footer-actions");
      var submitBtn = mkBtn(
        "btn btn-primary orders-review-submit-btn",
        "Submit & next item",
        null,
        "submit"
      );
      submitBtn.id = "ordersReviewSubmitBtn";
      var skipBtn = mkBtn("btn btn-outline orders-review-skip-btn", "Skip item", () => {
        if (!activeState || activeState.submitting) return;
        var nextIdx = findNextUnreviewedIndex(activeState, activeState.activeIndex);
        if (nextIdx >= 0 && nextIdx !== activeState.activeIndex) {
          clearErr(errorBox);
          activeState.activeIndex = nextIdx;
          renderDrawer();
          focusComposer();
        }
      });
      skipBtn.id = "ordersReviewSkipBtn";
      footerActions.append(submitBtn, skipBtn);
      var ftcNote = el(
        "p",
        "orders-review-ftc-note",
        "Honest reviews only. No discount codes or rewards."
      );
      footer.append(footerActions, ftcNote);

      form.append(body, footer);
      dlg.append(header, form);
      document.body.appendChild(dlg);

      dlg.addEventListener("cancel", (e) => {
        e.preventDefault();
        closeReviewDrawer();
      });

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        handleSubmit();
      });

      reviewDialog = dlg;
      ui = {
        dlg,
        titleEl,
        checklist,
        nameInput,
        statusEl,
        errorBox,
        composerHost,
        footer,
        submitBtn,
        skipBtn
      };
      return dlg;
    }

    function focusComposer() {
      var target =
        ui?.composerHost?.querySelector("h3") ||
        ui?.composerHost?.querySelector("button, textarea");
      if (target && typeof target.focus === "function") {
        if (!target.hasAttribute("tabindex") && target.tagName === "H3") {
          target.setAttribute("tabindex", "-1");
        }
        target.focus();
      }
    }

    function renderChecklist() {
      var state = activeState;
      ui.checklist.textContent = "";
      state.targets.forEach((item, idx) => {
        var reviewed = isReviewed(state, item.id);
        var active = idx === state.activeIndex;
        var cls =
          "orders-review-tab" + (reviewed ? " is-reviewed" : "") + (active ? " is-active" : "");
        var btn = el("button", cls);
        btn.type = "button";
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", active ? "true" : "false");
        btn.setAttribute("data-review-tab-id", item.id);

        var main = el("span", "orders-review-tab-main");
        var icon = reviewed
          ? svgIcon(
              [{ tag: "circle", cx: 12, cy: 12, r: 9 }, { d: "M8.5 12.5l2.5 2.5 4.5-5" }],
              "orders-review-tab-icon",
              16
            )
          : active
            ? svgIcon(
                [{ d: "M12 20h9" }, { d: "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" }],
                "orders-review-tab-icon",
                16
              )
            : svgIcon([{ tag: "circle", cx: 12, cy: 12, r: 9 }], "orders-review-tab-icon", 16);
        main.append(icon, el("span", "orders-review-tab-name", item.name));
        btn.appendChild(main);
        if (reviewed) {
          btn.appendChild(el("span", "orders-review-tab-tag", "Reviewed"));
        }
        btn.addEventListener("click", () => {
          if (state.submitting) return;
          clearErr(ui.errorBox);
          state.activeIndex = idx;
          renderDrawer();
        });
        ui.checklist.appendChild(btn);
      });
    }

    function renderComposer() {
      var state = activeState;
      var item = state.targets[state.activeIndex];
      ui.composerHost.textContent = "";
      if (!item) return;

      var remaining = countUnreviewed(state);
      if (isReviewed(state, item.id)) {
        var doneCard = el("div", "orders-review-already-done");
        var doneHead = el(
          "h3",
          "",
          remaining === 0 ? "All items reviewed" : item.name + " — Reviewed"
        );
        var doneCopy = el(
          "p",
          "muted",
          remaining === 0
            ? "Thanks for sharing your honest take. Y'allternative Living reads every review before posting it to the site."
            : "Your review for this item has been sent. Pick another item above or close this drawer when you're ready."
        );
        doneCard.append(doneHead, doneCopy);
        if (remaining > 0) {
          var nextIdx = findNextUnreviewedIndex(state, state.activeIndex);
          if (nextIdx >= 0) {
            doneCard.appendChild(
              mkBtn("btn btn-primary btn-sm", "Review next item", () => {
                clearErr(ui.errorBox);
                state.activeIndex = nextIdx;
                renderDrawer();
                focusComposer();
              })
            );
          }
        } else {
          doneCard.appendChild(mkBtn("btn btn-primary btn-sm", "Done", () => closeReviewDrawer()));
        }
        ui.composerHost.appendChild(doneCard);
        ui.footer.hidden = true;
        return;
      }

      ui.footer.hidden = false;
      var draft = getDraft(state, item.id);
      var card = el("div", "orders-review-composer");

      var head = el("div", "orders-review-composer-head");
      var itemTitle = el("h3", "", item.name);
      var counter = el(
        "span",
        "orders-review-counter",
        "Item " + (state.activeIndex + 1) + " of " + state.targets.length
      );
      head.append(itemTitle, counter);
      card.appendChild(head);
      if (item.variant) {
        card.appendChild(el("p", "orders-review-variant-note", item.variant));
      }

      // 1-5 Star Rating
      var ratingWrap = el("div", "");
      ratingWrap.appendChild(el("span", "orders-review-label", "Rating"));
      var starsGroup = el("div", "orders-review-stars");
      starsGroup.setAttribute("role", "radiogroup");
      starsGroup.setAttribute("aria-label", "Star rating for " + item.name);
      var starBtns = [];
      var paintStars = (val) => {
        starBtns.forEach((b, idx) => {
          var num = idx + 1;
          var filled = num <= val;
          b.classList.toggle("is-filled", filled);
          b.setAttribute("aria-checked", num === val ? "true" : "false");
          var svg = b.querySelector("svg");
          if (svg) svg.setAttribute("fill", filled ? "currentColor" : "none");
        });
      };
      for (var s = 1; s <= 5; s++) {
        ((starVal) => {
          var sb = el("button", "orders-review-star");
          sb.type = "button";
          sb.setAttribute("role", "radio");
          sb.setAttribute("aria-label", starVal + (starVal === 1 ? " star" : " stars"));
          sb.setAttribute("aria-checked", draft.rating === starVal ? "true" : "false");
          sb.setAttribute("data-star", String(starVal));
          sb.appendChild(
            svgIcon(
              [
                {
                  d: "M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"
                }
              ],
              "",
              24,
              starVal <= draft.rating ? "currentColor" : "none"
            )
          );
          sb.addEventListener("click", () => {
            draft.rating = starVal;
            paintStars(starVal);
          });
          sb.addEventListener("keydown", (e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowUp") {
              e.preventDefault();
              var next = Math.min(5, starVal + 1);
              draft.rating = next;
              paintStars(next);
              starBtns[next - 1].focus();
            } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
              e.preventDefault();
              var prev = Math.max(1, starVal - 1);
              draft.rating = prev;
              paintStars(prev);
              starBtns[prev - 1].focus();
            }
          });
          starBtns.push(sb);
          starsGroup.appendChild(sb);
        })(s);
      }
      paintStars(draft.rating);
      ratingWrap.appendChild(starsGroup);
      card.appendChild(ratingWrap);

      // Review textarea
      var textWrap = el("div", "orders-claim-field");
      textWrap.style.marginBottom = "0";
      var textLabel = el("label", "orders-review-label", "Your review");
      textLabel.setAttribute("for", "ordersReviewTextarea");
      var textarea = el("textarea", "");
      textarea.id = "ordersReviewTextarea";
      textarea.name = "review";
      textarea.rows = 3;
      textarea.setAttribute("maxlength", "2000");
      textarea.placeholder = "How did it feel, smell, or hold up? Honest takes help everyone.";
      textarea.value = draft.review;
      textarea.addEventListener("input", () => {
        draft.review = textarea.value;
      });
      textWrap.append(textLabel, textarea);
      card.appendChild(textWrap);

      // Optional Skin Type pills
      var skinWrap = el("div", "");
      skinWrap.appendChild(el("span", "orders-review-label", "Skin type (optional)"));
      var skinGroup = el("div", "orders-review-pills");
      skinGroup.setAttribute("role", "group");
      skinGroup.setAttribute("aria-label", "Skin type");
      var skinBtns = [];
      SKIN_TYPES.forEach((opt) => {
        var b = el("button", "orders-review-pill", opt);
        b.type = "button";
        b.setAttribute("aria-pressed", draft.skinType === opt ? "true" : "false");
        b.setAttribute("data-skin-type", opt);
        b.addEventListener("click", () => {
          draft.skinType = draft.skinType === opt ? "" : opt;
          skinBtns.forEach((x) =>
            x.setAttribute(
              "aria-pressed",
              x.getAttribute("data-skin-type") === draft.skinType ? "true" : "false"
            )
          );
        });
        skinBtns.push(b);
        skinGroup.appendChild(b);
      });
      skinWrap.appendChild(skinGroup);
      card.appendChild(skinWrap);

      // Optional Scent Strength pills
      var scentWrap = el("div", "");
      scentWrap.appendChild(el("span", "orders-review-label", "Scent strength (optional)"));
      var scentGroup = el("div", "orders-review-pills");
      scentGroup.setAttribute("role", "group");
      scentGroup.setAttribute("aria-label", "Scent strength");
      var scentBtns = [];
      SCENT_STRENGTHS.forEach((opt) => {
        var b = el("button", "orders-review-pill", opt);
        b.type = "button";
        b.setAttribute("aria-pressed", draft.scentFeel === opt ? "true" : "false");
        b.setAttribute("data-scent-feel", opt);
        b.addEventListener("click", () => {
          draft.scentFeel = draft.scentFeel === opt ? "" : opt;
          scentBtns.forEach((x) =>
            x.setAttribute(
              "aria-pressed",
              x.getAttribute("data-scent-feel") === draft.scentFeel ? "true" : "false"
            )
          );
        });
        scentBtns.push(b);
        scentGroup.appendChild(b);
      });
      scentWrap.appendChild(scentGroup);
      card.appendChild(scentWrap);

      // Compact photo upload tray (up to 3 photos)
      var photoWrap = el("div", "");
      photoWrap.appendChild(el("span", "orders-review-label", "Add up to 3 photos (optional)"));
      var fileInput = el("input", "sr-only");
      fileInput.type = "file";
      fileInput.id = "ordersReviewPhotos";
      fileInput.name = "photos";
      fileInput.accept = "image/jpeg,image/png,image/webp";
      fileInput.multiple = true;
      fileInput.setAttribute("aria-label", "Add review photos");

      var tray = el("div", "orders-review-photo-tray");
      var renderTray = () => {
        tray.textContent = "";
        draft.photos.forEach((entry, pIdx) => {
          var tile = el("div", "orders-review-photo-thumb");
          var img = el("img", "");
          img.alt = entry.file?.name || "Review photo " + (pIdx + 1);
          if (!entry.url && root?.URL?.createObjectURL && entry.file) {
            entry.url = root.URL.createObjectURL(entry.file);
          }
          if (entry.url) img.src = entry.url;
          var rm = el("button", "orders-review-photo-remove");
          rm.type = "button";
          rm.setAttribute("aria-label", "Remove photo " + (entry.file?.name || pIdx + 1));
          var glyph = el("span", "orders-review-photo-remove-glyph", "\u00d7");
          glyph.setAttribute("aria-hidden", "true");
          rm.appendChild(glyph);
          rm.addEventListener("click", () => {
            if (entry.url && root?.URL?.revokeObjectURL) root.URL.revokeObjectURL(entry.url);
            draft.photos.splice(pIdx, 1);
            renderTray();
            var btns = tray.querySelectorAll(".orders-review-photo-remove");
            (
              btns[pIdx] ||
              btns[pIdx - 1] ||
              tray.querySelector(".orders-review-photo-add")
            )?.focus?.();
          });
          tile.append(img, rm);
          tray.appendChild(tile);
        });
        if (draft.photos.length < MAX_PHOTOS) {
          var addBtn = el("button", "orders-review-photo-add");
          addBtn.type = "button";
          addBtn.setAttribute("aria-label", "Add photos");
          addBtn.appendChild(
            svgIcon(
              [
                {
                  d: "M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"
                },
                { tag: "circle", cx: 12, cy: 13, r: 4 }
              ],
              "",
              20
            )
          );
          addBtn.addEventListener("click", () => fileInput.click());
          tray.appendChild(addBtn);
        }
        tray.appendChild(
          el(
            "span",
            "orders-review-photo-count",
            draft.photos.length + " of " + MAX_PHOTOS + " uploaded"
          )
        );
      };
      fileInput.addEventListener("change", () => {
        var picked = Array.from(fileInput.files || []);
        fileInput.value = "";
        if (!picked.length) return;
        var combined = draft.photos.map((p) => p.file).concat(picked);
        var errMsg = validateReviewPhotos(combined);
        if (errMsg) {
          showErr(ui.errorBox, errMsg);
          return;
        }
        clearErr(ui.errorBox);
        picked.forEach((f) => draft.photos.push({ file: f, url: "" }));
        renderTray();
      });
      renderTray();
      photoWrap.append(fileInput, tray);
      card.appendChild(photoWrap);

      ui.composerHost.appendChild(card);

      ui.submitBtn.textContent = remaining > 1 ? "Submit & next item" : "Submit review";
      ui.submitBtn.disabled = state.submitting;
      ui.skipBtn.hidden = remaining <= 1;
    }

    function renderDrawer() {
      if (!activeState || !ui) return;
      renderChecklist();
      renderComposer();
    }

    function handleSubmit() {
      var state = activeState;
      if (!state || state.submitting) return;
      var item = state.targets[state.activeIndex];
      if (!item || isReviewed(state, item.id)) return;

      clearErr(ui.errorBox);
      var displayName = String(ui.nameInput.value || "").trim();
      var draft = getDraft(state, item.id);
      var reviewText = String(draft.review || "").trim();
      if (!displayName) {
        showErr(ui.errorBox, "Please enter a display name for your review.");
        ui.nameInput.focus();
        return;
      }
      if (!draft.rating || draft.rating < 1 || draft.rating > 5) {
        showErr(ui.errorBox, "Please choose a rating between 1 and 5 stars.");
        return;
      }
      if (!reviewText) {
        showErr(ui.errorBox, "Please write a few words about this item before submitting.");
        var ta = ui.composerHost.querySelector("textarea");
        if (ta) ta.focus();
        return;
      }
      var photoFiles = draft.photos.map((p) => p.file);
      var photoErr = validateReviewPhotos(photoFiles);
      if (photoErr) {
        showErr(ui.errorBox, photoErr);
        return;
      }

      var sessionToken = typeof readSession === "function" ? readSession() : "";
      if (!sessionToken) {
        showErr(
          ui.errorBox,
          "Your order session has expired. Request a fresh sign-in link on Your Orders to submit this review — your text is still here."
        );
        return;
      }

      rememberedName = displayName;
      state.submitting = true;
      ui.submitBtn.disabled = true;
      ui.submitBtn.textContent = "Submitting…";

      var fd = new FormData();
      fd.append("name", displayName);
      fd.append("product", item.name);
      fd.append("productId", item.id);
      if (item.variant) fd.append("variant", item.variant);
      if (state.orderRef) fd.append("orderRef", state.orderRef);
      fd.append("rating", String(draft.rating));
      fd.append("review", reviewText);
      if (draft.skinType) fd.append("skinType", draft.skinType);
      if (draft.scentFeel) fd.append("scentFeel", draft.scentFeel);
      photoFiles.forEach((f) => fd.append("photos", f));

      request(REVIEW_ENDPOINT, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: "Bearer " + sessionToken
        },
        body: fd
      }).then(
        (res) => {
          if (activeState !== state) return;
          state.submitting = false;
          if (res.status === 200 && res.data && res.data.ok && res.data.sent) {
            revokeDraftPhotos(draft);
            delete state.drafts[item.id];
            state.reviewed.add(String(item.id).toLowerCase());
            syncOrderReviewedList(state.order, item.id);
            markItemReviewedInCard(state.card, item.id, item.name);
            ui.statusEl.textContent = "Review submitted for " + item.name + ".";
            var nextIdx = findNextUnreviewedIndex(state, state.activeIndex);
            if (nextIdx >= 0) state.activeIndex = nextIdx;
            renderDrawer();
            focusComposer();
            return;
          }
          if (res.status === 401) {
            showErr(
              ui.errorBox,
              "Your order session has expired. Request a fresh sign-in link on Your Orders to submit this review — your text is still here."
            );
          } else {
            showErr(
              ui.errorBox,
              (res.data && res.data.error) ||
                "We couldn't submit your review right now. Please try again in a moment."
            );
          }
          renderDrawer();
        },
        () => {
          if (activeState !== state) return;
          state.submitting = false;
          showErr(
            ui.errorBox,
            "We couldn't reach the shop right now. Your text is still here — please try again."
          );
          renderDrawer();
        }
      );
    }

    function openReviewDrawer(order, initialProductId, triggerBtn, card) {
      loadDrawerCss();
      var dlg = ensureDialog();
      var filters = root?.YL_ORDERS_FILTERS;
      var targets = filters?.reviewTargetsForOrder ? filters.reviewTargetsForOrder(order, ctx) : [];
      if (!targets.length) return;

      var orderRef = shortOrderRef(order?.sessionId);
      var reviewed = new Set();
      if (Array.isArray(order?.reviewedProductIds)) {
        order.reviewedProductIds.forEach((id) => {
          var clean = String(id || "")
            .trim()
            .toLowerCase();
          if (clean) reviewed.add(clean);
        });
      }

      var initialIdx = -1;
      if (initialProductId) {
        var want = String(initialProductId).trim().toLowerCase();
        initialIdx = targets.findIndex((t) => String(t.id).toLowerCase() === want);
      }
      if (initialIdx < 0) {
        initialIdx = targets.findIndex((t) => !reviewed.has(String(t.id).toLowerCase()));
      }
      if (initialIdx < 0) initialIdx = 0;

      if (activeState) revokeAllDraftPhotos(activeState);
      activeState = {
        order,
        orderRef,
        card: card || triggerBtn?.closest?.(".orders-card") || null,
        triggerBtn,
        targets,
        reviewed,
        activeIndex: initialIdx,
        drafts: Object.create(null),
        submitting: false
      };

      ui.titleEl.textContent = orderRef ? "Review Order #" + orderRef : "Review Order";
      ui.nameInput.value = rememberedName;
      ui.statusEl.textContent = "";
      clearErr(ui.errorBox);
      renderDrawer();
      drawer.open(dlg);
      if (!rememberedName) ui.nameInput.focus();
      else focusComposer();
    }

    function closeReviewDrawer() {
      if (!reviewDialog) return;
      var prev = activeState;
      drawer.close(reviewDialog);
      revokeAllDraftPhotos(prev);
      activeState = null;
      drawer.restoreFocus(prev);
    }

    return {
      openReviewDrawer,
      closeReviewDrawer,
      validateReviewPhotos
    };
  }

  var api = { create };
  if (root) root.YL_ORDERS_REVIEW_DRAWER = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
