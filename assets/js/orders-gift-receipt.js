/* global module */
/**
 * @fileoverview On-demand price-free gift receipt viewer and recipient
 * exchange/damage claim flow for orders.html?gift_receipt=<token>.
 * Loaded lazily by assets/js/orders.js only when ?gift_receipt= is present.
 *
 * SECURITY INVARIANT: Never uses innerHTML; all strings are written via
 * textContent and DOM nodes are constructed via el()/createElement().
 */
(function (root) {
  "use strict";

  var GIFT_RECEIPT_ENDPOINT = "/api/gift-receipt";
  var CLAIMS_ENDPOINT = "/api/orders/claims";

  function create(ctx) {
    var el = ctx.el;
    var request = ctx.request;
    var shortOrderRef = ctx.api.shortOrderRef;
    var placedOn = ctx.placedOn;
    var statusWords = ctx.api.statusWords;
    var safeLinkUrl = ctx.api.safeLinkUrl;
    var paintClaimBadges = ctx.api.paintClaimBadges;
    var printOrderCard = ctx.api.printOrderCard;
    var copyGiftReceiptLink = ctx.copyGiftLink;
    var showClaimError = ctx.showErr;
    var clearClaimError = ctx.clearErr;
    var clearFieldErrorState = ctx.clearFieldErr;
    var getClaimMod = ctx.getClaimMod;

    function loadGiftReceipt(token) {
      return request(GIFT_RECEIPT_ENDPOINT + "?token=" + encodeURIComponent(token), {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store"
      });
    }

    function submitGiftClaimRequest(formData, giftToken) {
      return request(CLAIMS_ENDPOINT, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: "Bearer " + giftToken
        },
        cache: "no-store",
        body: formData
      });
    }

    function renderGiftReceiptView(container, order, giftToken, shareUrl) {
      while (container.firstChild) container.removeChild(container.firstChild);
      var ref = order.orderNumber || shortOrderRef(order.sessionId);
      var when = placedOn(order.placedAt);
      var statusText = statusWords(order.status, order.delivery);

      var layout = el("div", "gift-receipt-layout");

      /* Left column: price-free gift receipt card */
      var receiptCard = el("section", "orders-card gift-receipt-card");
      receiptCard.setAttribute("aria-labelledby", "giftReceiptHeading");

      var head = el("div", "orders-card-head");
      var heading = el("h2", "orders-card-title", when ? "Placed " + when : "Gift Order");
      heading.id = "giftReceiptHeading";
      head.appendChild(heading);

      var statusPill = el("span", "orders-status");
      statusPill.appendChild(el("span", "gift-status-dot", ""));
      statusPill.appendChild(document.createTextNode(statusText + " · Gift Order"));
      head.appendChild(statusPill);
      receiptCard.appendChild(head);

      receiptCard.appendChild(
        el("p", "orders-card-ref", (ref ? "Order #" + ref + " · " : "") + "Prices hidden")
      );

      var trackUrl = safeLinkUrl(order.trackingUrl);
      if (trackUrl || order.status === "shipped" || order.status === "delivered") {
        var trackStrip = el("div", "gift-receipt-track-strip");
        trackStrip.appendChild(el("span", "", statusText));
        if (trackUrl) {
          var trackA = el("a", "", "Track shipment ↗");
          trackA.setAttribute("href", trackUrl);
          trackA.setAttribute("target", "_blank");
          trackA.setAttribute("rel", "noopener noreferrer");
          trackStrip.appendChild(trackA);
        }
        receiptCard.appendChild(trackStrip);
      }

      var badgesWrap = el("div", "orders-claim-badges");
      badgesWrap.hidden = true;
      receiptCard.appendChild(badgesWrap);
      paintClaimBadges(badgesWrap, order.claims, []);

      receiptCard.appendChild(el("h3", "gift-receipt-section-label", "What's in it"));
      var items = Array.isArray(order.items) ? order.items : [];
      if (items.length) {
        var list = el("ul", "orders-items gift-receipt-items");
        for (var i = 0; i < items.length; i++) {
          var line = items[i] || {};
          var qty = Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1;
          var itemName = String(line.name == null ? "Item" : line.name);
          if (line.variant && itemName.indexOf(line.variant) === -1) {
            itemName += " (" + line.variant + ")";
          }
          var li = el("li", "orders-item");
          li.appendChild(el("span", "orders-item-name", itemName));
          li.appendChild(el("span", "orders-item-qty", "× " + qty));
          list.appendChild(li);
        }
        receiptCard.appendChild(list);
      } else {
        receiptCard.appendChild(
          el(
            "p",
            "muted",
            "Item details are unavailable. Email orders@yallternativeliving.com for help."
          )
        );
      }

      var actions = el("div", "orders-actions no-print");
      var printBtn = el(
        "button",
        "btn btn-outline btn-sm orders-print-gift-btn",
        "Print Gift Receipt"
      );
      printBtn.type = "button";
      printBtn.addEventListener("click", function () {
        printOrderCard(receiptCard, { hidePrices: true });
      });
      actions.appendChild(printBtn);

      var copyLinkBtn = el(
        "button",
        "btn btn-outline btn-sm orders-copy-gift-btn",
        "Copy Gift Receipt Link"
      );
      copyLinkBtn.type = "button";
      copyLinkBtn.addEventListener("click", function () {
        copyGiftReceiptLink(shareUrl || window.location.href, copyLinkBtn);
      });
      actions.appendChild(copyLinkBtn);

      var orderStatusNorm = String(order.status || "").toLowerCase();
      var claimClosedForStatus =
        orderStatusNorm === "refunded" ||
        orderStatusNorm === "disputed" ||
        orderStatusNorm === "disputed_lost" ||
        orderStatusNorm === "cancelled" ||
        orderStatusNorm === "canceled";

      if (!claimClosedForStatus) {
        var jumpBtn = el(
          "button",
          "btn btn-outline btn-sm orders-claim-btn",
          "Report an issue or exchange"
        );
        jumpBtn.type = "button";
        jumpBtn.addEventListener("click", function () {
          var typeEl = document.getElementById("giftClaimType");
          if (typeEl && typeof typeEl.focus === "function") typeEl.focus();
          var panel = document.getElementById("giftClaimPanel");
          if (panel && typeof panel.scrollIntoView === "function") {
            panel.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        });
        actions.appendChild(jumpBtn);
      }
      receiptCard.appendChild(actions);
      layout.appendChild(receiptCard);

      /* Right column: recipient exchange & damage claim panel */
      var claimPanel = el("section", "orders-card gift-receipt-claim-panel no-print");
      claimPanel.id = "giftClaimPanel";
      claimPanel.setAttribute("aria-labelledby", "giftClaimHeading");

      var claimHeading = el("h2", "gift-claim-heading", "Need an exchange or replacement?");
      claimHeading.id = "giftClaimHeading";
      claimPanel.appendChild(claimHeading);

      if (claimClosedForStatus) {
        claimPanel.appendChild(
          el(
            "p",
            "gift-claim-subtitle",
            "Online exchanges and damage claims are closed because this order is marked " +
              statusText.toLowerCase() +
              ". Please email orders@yallternativeliving.com with your order number if you need help."
          )
        );
        layout.appendChild(claimPanel);
        container.appendChild(layout);
        return;
      }

      claimPanel.appendChild(
        el(
          "p",
          "gift-claim-subtitle",
          "Your gift giver will not be notified, and prices stay hidden."
        )
      );

      var form = el("form", "gift-claim-form");
      form.id = "giftClaimForm";
      form.setAttribute("novalidate", "");

      /* What happened? */
      var typeField = el("div", "orders-claim-field");
      var typeLabel = el("label", "", "What happened?");
      typeLabel.setAttribute("for", "giftClaimType");
      var typeSelect = el("select", "");
      typeSelect.id = "giftClaimType";
      typeSelect.name = "claim_type";
      [
        ["exchange", "Exchange request"],
        ["damaged", "Item arrived damaged"],
        ["wrong_item", "Wrong item received"],
        ["missing_item", "Missing item from package"],
        ["lost_in_transit", "Package lost in transit"]
      ].forEach(function (pair) {
        var opt = el("option", "", pair[1]);
        opt.value = pair[0];
        typeSelect.appendChild(opt);
      });
      typeField.appendChild(typeLabel);
      typeField.appendChild(typeSelect);
      form.appendChild(typeField);

      /* Preferred resolution (exchange, replacement, or store credit — never cash refund) */
      var resFieldset = el("fieldset", "gift-resolution-fieldset");
      resFieldset.appendChild(el("legend", "", "Preferred resolution"));
      var resGrid = el("div", "gift-resolution-grid");
      [
        ["exchange", "Exchange for another scent/size", true],
        ["replacement", "Send a replacement", false],
        ["store_credit", "Store credit (digital gift card)", false]
      ].forEach(function (opt) {
        var cardLbl = el("label", "gift-resolution-card");
        var radio = el("input", "");
        radio.type = "radio";
        radio.name = "resolution";
        radio.value = opt[0];
        radio.checked = opt[2];
        cardLbl.appendChild(radio);
        cardLbl.appendChild(el("span", "", opt[1]));
        resGrid.appendChild(cardLbl);
      });
      resFieldset.appendChild(resGrid);
      var giftCreditNote = el(
        "div",
        "orders-claim-policy orders-claim-credit-note",
        "Y'allternative Living emails a digital gift card to your address once the shop approves your request. Prices stay hidden and your gift giver is not notified."
      );
      giftCreditNote.id = "giftClaimCreditNote";
      giftCreditNote.setAttribute("role", "note");
      giftCreditNote.hidden = true;
      resFieldset.appendChild(giftCreditNote);
      form.appendChild(resFieldset);

      /* Select items */
      var itemsFieldset = el("fieldset", "orders-claim-fieldset");
      itemsFieldset.appendChild(el("legend", "", "Select items"));
      var itemsBox = el("div", "");
      itemsBox.id = "giftClaimItems";
      for (var j = 0; j < items.length; j++) {
        var it = items[j] || {};
        var maxQ = Number(it.quantity) > 0 ? Math.round(Number(it.quantity)) : 1;
        var row = el("div", "orders-claim-item-row");
        row.setAttribute("data-item-index", String(j));
        row.setAttribute("data-product-id", String(it.productId || ""));
        row.setAttribute("data-variant", String(it.variant || ""));
        row.setAttribute("data-item-name", String(it.name || "Item"));

        var cbLbl = el("label", "orders-claim-item-check");
        var cb = el("input", "");
        cb.type = "checkbox";
        cb.name = "items";
        cb.checked = j === 0;
        cbLbl.appendChild(cb);
        cbLbl.appendChild(el("span", "", String(it.name || "Item")));
        row.appendChild(cbLbl);

        var qtyLbl = el("label", "orders-claim-item-qty");
        qtyLbl.appendChild(document.createTextNode("Qty:"));
        var qSel = el("select", "");
        qSel.name = "qty_" + j;
        qSel.setAttribute("aria-label", "Quantity for " + String(it.name || "Item"));
        for (var q = 1; q <= maxQ; q++) {
          var qOpt = el("option", "", String(q));
          qOpt.value = String(q);
          qSel.appendChild(qOpt);
        }
        qSel.value = String(maxQ);
        qtyLbl.appendChild(qSel);
        row.appendChild(qtyLbl);
        itemsBox.appendChild(row);
      }
      itemsFieldset.appendChild(itemsBox);
      form.appendChild(itemsFieldset);

      /* Photo upload (required for damaged/wrong_item, optional for exchange) */
      var photoField = el("div", "orders-claim-field");
      var photoLabel = el("label", "", "Photos (optional, up to 3)");
      photoLabel.setAttribute("for", "giftClaimPhotos");
      var photoInput = el("input", "");
      photoInput.id = "giftClaimPhotos";
      photoInput.name = "photos";
      photoInput.type = "file";
      photoInput.accept = "image/jpeg,image/png,image/webp";
      photoInput.multiple = true;
      var photoHint = el(
        "p",
        "orders-claim-hint",
        "JPEG, PNG, or WebP. Required for damaged or wrong-item claims (up to 3 photos)."
      );
      var photoList = el("ul", "orders-claim-photo-list");
      photoList.hidden = true;
      photoField.appendChild(photoLabel);
      photoField.appendChild(photoInput);
      photoField.appendChild(photoHint);
      photoField.appendChild(photoList);
      form.appendChild(photoField);

      /* Notes */
      var notesField = el("div", "orders-claim-field");
      var notesLabel = el("label", "", "Details (optional)");
      notesLabel.setAttribute("for", "giftClaimNotes");
      var notesInput = el("textarea", "");
      notesInput.id = "giftClaimNotes";
      notesInput.name = "notes";
      notesInput.maxLength = 2000;
      notesInput.placeholder =
        "Share which scent/size you'd like, what arrived damaged or missing, or carrier details.";
      notesField.appendChild(notesLabel);
      notesField.appendChild(notesInput);
      form.appendChild(notesField);

      /* Recipient email */
      var emailField = el("div", "orders-claim-field");
      var emailLabel = el("label", "", "Your email for updates");
      emailLabel.setAttribute("for", "giftRecipientEmail");
      var emailInput = el("input", "");
      emailInput.id = "giftRecipientEmail";
      emailInput.name = "recipient_email";
      emailInput.type = "email";
      emailInput.autocomplete = "email";
      emailInput.required = true;
      emailInput.placeholder = "recipient@example.com";
      emailField.appendChild(emailLabel);
      emailField.appendChild(emailInput);
      form.appendChild(emailField);

      var errorBox = el("div", "field-error", "");
      errorBox.id = "giftClaimError";
      errorBox.setAttribute("role", "alert");
      errorBox.hidden = true;
      form.appendChild(errorBox);

      var submitBtn = el("button", "btn btn-primary gift-claim-submit-btn", "Submit gift request");
      submitBtn.type = "submit";
      submitBtn.id = "giftClaimSubmitBtn";
      form.appendChild(submitBtn);

      var confirmBox = el("div", "gift-claim-confirmation");
      confirmBox.id = "giftClaimConfirmation";
      confirmBox.setAttribute("role", "status");
      confirmBox.hidden = true;

      var giftFilesState = { files: [] };
      var claimSubmitted = false;

      function syncGiftCreditNote() {
        var checked = form.querySelector('input[name="resolution"]:checked');
        giftCreditNote.hidden = !(checked && checked.value === "store_credit");
      }

      resGrid.addEventListener("change", syncGiftCreditNote);

      typeSelect.addEventListener("change", function () {
        var ch = getClaimMod();
        var t = typeSelect.value;
        if (ch) ch.updatePhotoLabel(photoLabel, t);
        if (t === "lost_in_transit") {
          itemsBox.querySelectorAll('input[type="checkbox"]').forEach(function (itemCb) {
            itemCb.checked = true;
          });
        }
        var currentChecked = form.querySelector('input[name="resolution"]:checked');
        if (!currentChecked || currentChecked.value !== "store_credit") {
          var targetRes = t === "exchange" ? "exchange" : "replacement";
          var radioMatch = form.querySelector(
            'input[name="resolution"][value="' + targetRes + '"]'
          );
          if (radioMatch) radioMatch.checked = true;
        }
        syncGiftCreditNote();
        clearClaimError(errorBox);
      });

      photoInput.addEventListener("change", function () {
        clearClaimError(errorBox, photoInput);
        var ch = getClaimMod();
        var incoming = photoInput.files ? Array.from(photoInput.files) : [];
        var combined = giftFilesState.files.concat(incoming);
        var checkErr = ch ? ch.validateClaimPhotos(combined, "exchange") : "";
        if (checkErr) {
          showClaimError(errorBox, checkErr, { invalidTargets: photoInput });
          photoInput.value = "";
          return;
        }
        giftFilesState.files = combined;
        photoInput.value = "";
        if (ch) ch.renderSelectedPhotos(photoList, giftFilesState);
      });

      form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (claimSubmitted || submitBtn.disabled) return;
        var ch = getClaimMod();
        clearClaimError(errorBox);
        if (ch) ch.clearClaimFieldErrors(itemsBox, photoInput);
        clearFieldErrorState(emailInput, "giftClaimError");

        var claimType = typeSelect.value;
        var checkedRes = form.querySelector('input[name="resolution"]:checked');
        var resolution = checkedRes ? checkedRes.value : "exchange";
        var selectedItems = ch ? ch.collectSelectedClaimItems(itemsBox) : [];
        if (!selectedItems.length) {
          showClaimError(errorBox, "Please select at least one item from this order.", {
            invalidTargets: itemsBox.querySelectorAll('input[type="checkbox"]')
          });
          return;
        }

        var photoErr = ch ? ch.validateClaimPhotos(giftFilesState.files, claimType) : "";
        if (photoErr) {
          showClaimError(errorBox, photoErr, { invalidTargets: photoInput });
          return;
        }

        var recipientEmail = String(emailInput.value || "").trim();
        if (
          !recipientEmail ||
          recipientEmail.indexOf("@") === -1 ||
          !/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(recipientEmail)
        ) {
          showClaimError(
            errorBox,
            "Please enter a valid email address so we can send your claim updates.",
            { invalidTargets: emailInput }
          );
          return;
        }

        var fd = new FormData();
        fd.append("gift_receipt_token", giftToken);
        fd.append("claim_type", claimType);
        fd.append("resolution", resolution);
        fd.append("items", JSON.stringify(selectedItems));
        fd.append("notes", String(notesInput.value || "").trim());
        fd.append("recipient_email", recipientEmail);
        for (var fIdx = 0; fIdx < giftFilesState.files.length; fIdx++) {
          fd.append("photos", giftFilesState.files[fIdx]);
        }

        submitBtn.disabled = true;
        submitBtn.textContent = "Submitting request…";

        submitGiftClaimRequest(fd, giftToken).then(
          function (res) {
            if (res.status === 200 && res.data && res.data.ok && res.data.reference) {
              claimSubmitted = true;
              submitBtn.disabled = true;
              submitBtn.textContent = "Submit gift request";
              var newClaim = res.data.claim || {
                id: res.data.reference,
                claimType: claimType,
                resolution: resolution,
                items: selectedItems,
                photoCount: giftFilesState.files.length,
                status: "submitted"
              };
              if (!Array.isArray(order.claims)) order.claims = [];
              order.claims.unshift(newClaim);
              paintClaimBadges(badgesWrap, order.claims, []);
              giftFilesState.files = [];
              if (ch) ch.renderSelectedPhotos(photoList, giftFilesState);
              if (typeof form.reset === "function") form.reset();
              form.hidden = true;
              var emailed = Boolean(res.data.emailed);
              while (confirmBox.firstChild) confirmBox.removeChild(confirmBox.firstChild);
              confirmBox.appendChild(
                el(
                  "p",
                  "",
                  "Request received" +
                    (ref ? " for Order #" + ref : "") +
                    " (" +
                    res.data.reference +
                    ")"
                )
              );
              confirmBox.appendChild(
                el(
                  "p",
                  "muted",
                  emailed
                    ? "We've sent a private confirmation to your email. Your gift giver will not be notified."
                    : "Keep this reference handy. A real person will review your request and follow up within 1–2 business days. Your gift giver will not be notified."
                )
              );
              confirmBox.hidden = false;
              confirmBox.setAttribute("tabindex", "-1");
              if (typeof confirmBox.focus === "function") confirmBox.focus();
              return;
            }
            submitBtn.disabled = false;
            submitBtn.textContent = "Submit gift request";
            showClaimError(
              errorBox,
              String(
                (res.data && res.data.error) ||
                  "We couldn't submit your request right now. Please try again or email orders@yallternativeliving.com."
              )
            );
          },
          function () {
            submitBtn.disabled = false;
            submitBtn.textContent = "Submit gift request";
            showClaimError(
              errorBox,
              "We couldn't submit your request right now. Please try again or email orders@yallternativeliving.com."
            );
          }
        );
      });

      claimPanel.appendChild(form);
      claimPanel.appendChild(confirmBox);
      layout.appendChild(claimPanel);
      container.appendChild(layout);
    }

    return {
      loadGiftReceipt: loadGiftReceipt,
      submitGiftClaimRequest: submitGiftClaimRequest,
      renderGiftReceiptView: renderGiftReceiptView
    };
  }

  var api = { create: create };
  if (root) root.YL_ORDERS_GIFT_RECEIPT = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
