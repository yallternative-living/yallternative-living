/* global module */
/**
 * @fileoverview On-demand order claim dialog and photo upload drawer for
 * orders.html (both order history and single-order lookup).
 * Loaded lazily by assets/js/orders.js on claim button click.
 *
 * SECURITY INVARIANT: Never uses innerHTML; all strings are written via
 * textContent and DOM nodes are constructed via el()/createElement().
 */
(function (root) {
  "use strict";

  var CLAIMS_ENDPOINT = "/api/orders/claims";
  var MAX_CLAIM_PHOTOS = 3;
  var MAX_PHOTO_BYTES = 4 * 1024 * 1024;
  var MAX_TOTAL_PHOTO_BYTES = 10 * 1024 * 1024;
  var ALLOWED_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

  function create(ctx) {
    var el = ctx.el;
    var tr = ctx.tr;
    var request = ctx.request;
    var getClaimSessionToken = ctx.token;
    var shortOrderRef = ctx.api.shortOrderRef;
    var placedOn = ctx.placedOn;
    var paintClaimBadges = ctx.api.paintClaimBadges;
    var showClaimError = ctx.showErr;
    var clearClaimError = ctx.clearErr;
    var clearFieldErrorState = ctx.clearFieldErr;
    var getA11y = ctx.a11y;
    var getA11yForms =
      ctx.a11yForms ||
      function () {
        return (typeof window !== "undefined" && window.YL_A11yForms) || null;
      };
    var focusControl = ctx.focus;

    function formatFileSize(bytes) {
      var n = Number(bytes) || 0;
      if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
      return Math.max(1, Math.round(n / 1024)) + " KB";
    }

    function validateClaimPhotos(files, claimType) {
      var list = Array.isArray(files) ? files : [];
      if ((claimType === "damaged" || claimType === "wrong_item") && list.length === 0) {
        return tr(
          "orders.claimPhotoRequired",
          null,
          "Please attach at least one photo of the item and packaging for damaged or wrong-item claims."
        );
      }
      if (list.length > MAX_CLAIM_PHOTOS) {
        return tr(
          "orders.claimPhotoMaxCount",
          { max: MAX_CLAIM_PHOTOS },
          "You can attach up to " + MAX_CLAIM_PHOTOS + " photos per claim."
        );
      }
      var total = 0;
      for (var i = 0; i < list.length; i++) {
        var f = list[i];
        var mime = String((f && f.type) || "")
          .trim()
          .toLowerCase();
        if (ALLOWED_PHOTO_TYPES.indexOf(mime) === -1) {
          return tr("orders.claimPhotoBadType", null, "Photos must be JPEG, PNG, or WebP images.");
        }
        var size = Number(f && f.size) || 0;
        if (size <= 0) {
          return tr("orders.claimPhotoEmpty", null, "One of the selected photos is empty.");
        }
        if (size > MAX_PHOTO_BYTES) {
          return tr("orders.claimPhotoTooLarge", null, "Each photo must be 4 MB or smaller.");
        }
        total += size;
        if (total > MAX_TOTAL_PHOTO_BYTES) {
          return tr(
            "orders.claimPhotoTotalTooLarge",
            null,
            "Total photo size must be 10 MB or smaller."
          );
        }
      }
      return "";
    }

    function ensureClaimPhotoStatusRegion(parentEl) {
      var existing = document.getElementById("ordersClaimPhotoStatus");
      if (existing) return existing;
      var photosEl = document.getElementById("ordersClaimPhotos");
      var parent =
        parentEl ||
        (photosEl && photosEl.parentNode) ||
        document.getElementById("ordersClaimDialog") ||
        document.body;
      var a11y = getA11y();
      if (a11y && a11y.ensureLiveRegion) {
        return a11y.ensureLiveRegion({
          id: "ordersClaimPhotoStatus",
          className: "sr-only",
          role: "status",
          live: "polite",
          atomic: true,
          parent: parent
        });
      }
      var region = el("span", "sr-only");
      region.id = "ordersClaimPhotoStatus";
      region.setAttribute("role", "status");
      region.setAttribute("aria-live", "polite");
      region.setAttribute("aria-atomic", "true");
      if (parent && parent.appendChild) parent.appendChild(region);
      return region;
    }

    function clearClaimFieldErrors(itemsList, photoInput) {
      if (itemsList && itemsList.querySelectorAll) {
        clearFieldErrorState(
          itemsList.querySelectorAll('input[type="checkbox"]'),
          "ordersClaimError"
        );
      }
      if (photoInput) clearFieldErrorState(photoInput, "ordersClaimError");
    }

    function updatePhotoLabel(labelEl, claimType) {
      if (!labelEl) return;
      labelEl.textContent =
        claimType === "damaged" || claimType === "wrong_item"
          ? tr(
              "orders.claimPhotosRequiredLabel",
              null,
              "Photos of the item & packaging (required, up to 3)"
            )
          : tr("orders.claimPhotosOptionalLabel", null, "Photos (optional, up to 3)");
    }

    function renderSelectedPhotos(listEl, state) {
      if (!listEl) return;
      while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
      listEl.hidden = !state.files.length;
      if (!state.files.length) return;
      var removeText = tr("orders.claimRemovePhoto", null, "Remove");
      state.files.forEach(function (f, idx) {
        var fileName = f.name || "Photo " + (idx + 1);
        var li = el("li", "orders-claim-photo-item");
        li.appendChild(el("span", "", fileName + " (" + formatFileSize(f.size) + ")"));
        var removeBtn = el("button", "orders-claim-photo-remove", removeText);
        removeBtn.type = "button";
        removeBtn.setAttribute("aria-label", removeText + " " + fileName);
        removeBtn.addEventListener("click", function () {
          state.files.splice(idx, 1);
          renderSelectedPhotos(listEl, state);
          var photoInput = document.getElementById("ordersClaimPhotos");
          var statusRegion = ensureClaimPhotoStatusRegion();
          var msg = "Removed " + fileName;
          var forms = getA11yForms();
          if (forms && forms.handleListRemoval) {
            forms.handleListRemoval({
              listRoot: listEl,
              itemSelector: ".orders-claim-photo-remove",
              removedIndex: idx,
              fallback: photoInput,
              liveRegion: statusRegion,
              message: msg
            });
          } else {
            var rem = listEl.querySelectorAll(".orders-claim-photo-remove");
            focusControl(rem[idx] || rem[idx - 1] || photoInput);
            if (statusRegion) statusRegion.textContent = msg;
          }
        });
        li.appendChild(removeBtn);
        listEl.appendChild(li);
      });
    }

    function collectSelectedClaimItems(itemsList) {
      var out = [];
      if (!itemsList) return out;
      itemsList.querySelectorAll(".orders-claim-item-row").forEach(function (row) {
        var cb = row.querySelector('input[type="checkbox"]');
        if (!cb || !cb.checked) return;
        var qtySel = row.querySelector("select");
        out.push({
          index: Number(row.getAttribute("data-item-index")),
          productId: row.getAttribute("data-product-id") || "",
          variant: row.getAttribute("data-variant") || "",
          name: row.getAttribute("data-item-name") || "",
          quantity: qtySel ? Number(qtySel.value) || 1 : 1
        });
      });
      return out;
    }

    function submitClaimRequest(formData) {
      var headers = { Accept: "application/json" };
      if (getClaimSessionToken()) headers.Authorization = "Bearer " + getClaimSessionToken();
      return request(CLAIMS_ENDPOINT, {
        method: "POST",
        headers: headers,
        body: formData
      });
    }

    var claimDialog = null;
    var activeClaimState = null;
    var inFlightSessions = Object.create(null);

    function isClaimDialogOpen() {
      return !!(
        claimDialog &&
        (claimDialog.open ||
          (typeof claimDialog.hasAttribute === "function" && claimDialog.hasAttribute("open")))
      );
    }

    function ensureClaimDialog() {
      if (claimDialog) return claimDialog;
      var dlg = document.createElement("dialog");
      dlg.id = "ordersClaimDialog";
      dlg.className = "orders-claim-dialog";
      dlg.setAttribute("aria-labelledby", "ordersClaimTitle");
      dlg.setAttribute("aria-modal", "true");

      var header = el("div", "orders-claim-header");
      var titleWrap = el("div", "");
      var title = el(
        "h2",
        "",
        tr("orders.claimDialogTitle", null, "Request exchange or report damage")
      );
      title.id = "ordersClaimTitle";
      var subtitle = el("p", "orders-claim-subtitle", "");
      subtitle.id = "ordersClaimSubtitle";
      titleWrap.appendChild(title);
      titleWrap.appendChild(subtitle);

      var closeBtn = el("button", "orders-claim-close", "×");
      closeBtn.type = "button";
      closeBtn.id = "ordersClaimCloseBtn";
      closeBtn.setAttribute("aria-label", tr("orders.claimClose", null, "Close claim dialog"));
      closeBtn.addEventListener("click", function () {
        closeClaimDrawer();
      });
      header.appendChild(titleWrap);
      header.appendChild(closeBtn);
      dlg.appendChild(header);

      var body = el("div", "orders-claim-body");
      var form = el("form", "orders-claim-form");
      form.id = "ordersClaimForm";
      form.setAttribute("novalidate", "");

      /* Claim type */
      var typeField = el("div", "orders-claim-field");
      var typeLabel = el("label", "", tr("orders.claimTypeLabel", null, "What happened?"));
      typeLabel.setAttribute("for", "ordersClaimType");
      var typeSelect = el("select", "");
      typeSelect.id = "ordersClaimType";
      typeSelect.name = "claim_type";
      [
        [
          "damaged",
          tr("orders.claimOptDamaged", null, "Item arrived broken or damaged (7-day guarantee)")
        ],
        ["wrong_item", tr("orders.claimOptWrong", null, "Wrong item received (7-day guarantee)")],
        [
          "exchange",
          tr("orders.claimOptExchange", null, "Exchange unworn apparel or sealed item (14 days)")
        ]
      ].forEach(function (pair) {
        var opt = el("option", "", pair[1]);
        opt.value = pair[0];
        typeSelect.appendChild(opt);
      });
      typeField.appendChild(typeLabel);
      typeField.appendChild(typeSelect);
      form.appendChild(typeField);

      /* Dynamic policy notice */
      var policyBox = el("div", "orders-claim-policy");
      policyBox.id = "ordersClaimPolicyNote";
      policyBox.setAttribute("role", "note");
      form.appendChild(policyBox);

      /* Line-item picker */
      var itemsFieldset = el("fieldset", "orders-claim-fieldset");
      var itemsLegend = el(
        "legend",
        "",
        tr("orders.claimItemsLabel", null, "Select items from this order")
      );
      var itemsList = el("div", "");
      itemsList.id = "ordersClaimItems";
      itemsFieldset.appendChild(itemsLegend);
      itemsFieldset.appendChild(itemsList);
      form.appendChild(itemsFieldset);

      /* Preferred resolution */
      var resField = el("div", "orders-claim-field");
      var resLabel = el(
        "label",
        "",
        tr("orders.claimResolutionLabel", null, "Preferred resolution")
      );
      resLabel.setAttribute("for", "ordersClaimResolution");
      var resSelect = el("select", "");
      resSelect.id = "ordersClaimResolution";
      resSelect.name = "resolution";
      [
        ["replacement", tr("orders.claimResReplacement", null, "Replacement")],
        ["refund", tr("orders.claimResRefund", null, "Refund")],
        ["exchange", tr("orders.claimResExchange", null, "Exchange")]
      ].forEach(function (pair) {
        var opt = el("option", "", pair[1]);
        opt.value = pair[0];
        resSelect.appendChild(opt);
      });
      resField.appendChild(resLabel);
      resField.appendChild(resSelect);
      form.appendChild(resField);

      /* Photos */
      var photoField = el("div", "orders-claim-field");
      var photoLabel = el("label", "", tr("orders.claimPhotosLabel", null, "Photos (up to 3)"));
      photoLabel.id = "ordersClaimPhotosLabel";
      photoLabel.setAttribute("for", "ordersClaimPhotos");
      var photoInput = el("input", "");
      photoInput.type = "file";
      photoInput.id = "ordersClaimPhotos";
      photoInput.name = "photos";
      photoInput.setAttribute("accept", "image/jpeg,image/png,image/webp");
      photoInput.multiple = true;
      photoInput.setAttribute("aria-describedby", "ordersClaimPhotosHint");
      var photoHint = el(
        "p",
        "orders-claim-hint",
        tr(
          "orders.claimPhotosHint",
          null,
          "JPEG, PNG, or WebP. Up to 3 photos, max 4 MB each (10 MB total). Required for broken or wrong items."
        )
      );
      photoHint.id = "ordersClaimPhotosHint";
      var photoList = el("ul", "orders-claim-photo-list");
      photoList.id = "ordersClaimPhotoList";
      photoList.hidden = true;
      photoField.appendChild(photoLabel);
      photoField.appendChild(photoInput);
      photoField.appendChild(photoHint);
      photoField.appendChild(photoList);
      ensureClaimPhotoStatusRegion(photoField);
      form.appendChild(photoField);

      /* Notes */
      var notesField = el("div", "orders-claim-field");
      var notesLabel = el("label", "", tr("orders.claimNotesLabel", null, "Details (optional)"));
      notesLabel.setAttribute("for", "ordersClaimNotes");
      var notesInput = el("textarea", "");
      notesInput.id = "ordersClaimNotes";
      notesInput.name = "notes";
      notesInput.maxLength = 2000;
      notesInput.placeholder = tr(
        "orders.claimNotesPlaceholder",
        null,
        "Tell us what arrived damaged, which size you need for an exchange, or anything else helpful."
      );
      notesField.appendChild(notesLabel);
      notesField.appendChild(notesInput);
      form.appendChild(notesField);

      /* Inline error */
      var errorBox = el("div", "field-error", "");
      errorBox.id = "ordersClaimError";
      errorBox.setAttribute("role", "alert");
      errorBox.hidden = true;
      form.appendChild(errorBox);

      /* Actions */
      var formActions = el("div", "orders-claim-actions");
      var submitBtn = el(
        "button",
        "btn btn-primary",
        tr("orders.claimSubmit", null, "Submit claim")
      );
      submitBtn.type = "submit";
      submitBtn.id = "ordersClaimSubmitBtn";
      var cancelBtn = el("button", "btn btn-outline", tr("orders.claimCancel", null, "Cancel"));
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", function () {
        closeClaimDrawer();
      });
      formActions.appendChild(submitBtn);
      formActions.appendChild(cancelBtn);
      form.appendChild(formActions);
      body.appendChild(form);

      /* Success confirmation panel */
      var successBox = el("div", "orders-claim-success");
      successBox.id = "ordersClaimSuccess";
      successBox.setAttribute("role", "status");
      successBox.hidden = true;
      body.appendChild(successBox);

      dlg.appendChild(body);
      document.body.appendChild(dlg);

      dlg.addEventListener("cancel", function () {
        if (
          activeClaimState &&
          activeClaimState.triggerBtn &&
          typeof activeClaimState.triggerBtn.focus === "function"
        ) {
          activeClaimState.triggerBtn.focus();
        }
        activeClaimState = null;
      });

      typeSelect.addEventListener("change", function () {
        if (!activeClaimState) return;
        if (typeSelect.value === "exchange") {
          resSelect.value = "exchange";
        } else if (resSelect.value === "exchange") {
          resSelect.value = "replacement";
        }
        renderClaimPolicyNote(policyBox, activeClaimState.order, typeSelect.value);
        updatePhotoLabel(photoLabel, typeSelect.value);
        clearClaimError(errorBox);
        clearClaimFieldErrors(itemsList, photoInput);
      });

      itemsList.addEventListener("change", function (ev) {
        if (!ev || !ev.target || ev.target.type !== "checkbox") return;
        var checkboxes = itemsList.querySelectorAll('input[type="checkbox"]');
        var hadItemError = Array.from(checkboxes).some(function (cb) {
          return cb.getAttribute("aria-invalid") === "true";
        });
        clearFieldErrorState(checkboxes, "ordersClaimError");
        if (hadItemError) {
          clearClaimError(errorBox);
        }
      });

      photoInput.addEventListener("change", function () {
        if (!activeClaimState) return;
        clearClaimError(errorBox, photoInput);
        var incoming = photoInput.files ? Array.from(photoInput.files) : [];
        var combined = activeClaimState.files.concat(incoming);
        var checkErr = validateClaimPhotos(combined, "exchange");
        if (checkErr) {
          showClaimError(errorBox, checkErr, { invalidTargets: photoInput });
          photoInput.value = "";
          return;
        }
        activeClaimState.files = combined;
        photoInput.value = "";
        renderSelectedPhotos(photoList, activeClaimState);
      });

      form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (!activeClaimState || submitBtn.disabled) return;
        var sessionKey = String((activeClaimState.order && activeClaimState.order.sessionId) || "");
        if (sessionKey && inFlightSessions[sessionKey]) return;
        clearClaimError(errorBox);
        clearClaimFieldErrors(itemsList, photoInput);

        var state = activeClaimState;
        var order = state.order;
        var badgesWrap = state.badgesWrap;
        var files = state.files;
        var photoCount = files.length;
        var claimType = typeSelect.value;
        var resolution = resSelect.value;
        var selectedItems = collectSelectedClaimItems(itemsList);
        if (!selectedItems.length) {
          showClaimError(
            errorBox,
            tr("orders.claimSelectItem", null, "Please select at least one item from this order."),
            { invalidTargets: itemsList.querySelectorAll('input[type="checkbox"]') }
          );
          return;
        }

        var photoErr = validateClaimPhotos(files, claimType);
        if (photoErr) {
          showClaimError(errorBox, photoErr, { invalidTargets: photoInput });
          return;
        }

        if (!getClaimSessionToken()) {
          showClaimError(
            errorBox,
            tr(
              "orders.claimNoSession",
              null,
              "Your order session has expired. Request a fresh link on this page or email orders@yallternativeliving.com."
            )
          );
          return;
        }

        var fd = new FormData();
        fd.append("session_id", String(order.sessionId || ""));
        fd.append("claim_type", claimType);
        fd.append("resolution", resolution);
        fd.append("items", JSON.stringify(selectedItems));
        fd.append("notes", String(notesInput.value || "").trim());
        for (var i = 0; i < files.length; i++) {
          fd.append("photos", files[i]);
        }

        if (sessionKey) inFlightSessions[sessionKey] = true;
        submitBtn.disabled = true;
        submitBtn.textContent = tr("orders.claimSubmitting", null, "Submitting claim…");

        submitClaimRequest(fd).then(
          function (res) {
            if (sessionKey) delete inFlightSessions[sessionKey];
            var isCurrent =
              isClaimDialogOpen() &&
              !!activeClaimState &&
              (activeClaimState === state ||
                (sessionKey &&
                  String((activeClaimState.order && activeClaimState.order.sessionId) || "") ===
                    sessionKey));
            if (isCurrent) {
              submitBtn.disabled = !(
                activeClaimState.order &&
                Array.isArray(activeClaimState.order.items) &&
                activeClaimState.order.items.length
              );
              submitBtn.textContent = tr("orders.claimSubmit", null, "Submit claim");
            }
            if (res.status === 200 && res.data && res.data.ok && res.data.reference) {
              var newClaim = res.data.claim || {
                id: res.data.reference,
                sessionId: order.sessionId,
                claimType: claimType,
                resolution: resolution,
                items: selectedItems,
                photoCount: photoCount,
                status: "submitted"
              };
              if (!Array.isArray(order.claims)) order.claims = [];
              order.claims.unshift(newClaim);
              paintClaimBadges(badgesWrap, order.claims, order.changeRequests);
              if (isCurrent) {
                renderClaimSuccess(successBox, form, res.data.reference, Boolean(res.data.emailed));
              }
              return;
            }
            if (isCurrent) {
              var msg =
                (res.data && res.data.error) ||
                tr(
                  "orders.claimFailed",
                  null,
                  "We couldn't submit your claim right now. Please try again or email orders@yallternativeliving.com."
                );
              showClaimError(errorBox, String(msg));
            }
          },
          function () {
            if (sessionKey) delete inFlightSessions[sessionKey];
            var isCurrent =
              isClaimDialogOpen() &&
              !!activeClaimState &&
              (activeClaimState === state ||
                (sessionKey &&
                  String((activeClaimState.order && activeClaimState.order.sessionId) || "") ===
                    sessionKey));
            if (isCurrent) {
              submitBtn.disabled = !(
                activeClaimState.order &&
                Array.isArray(activeClaimState.order.items) &&
                activeClaimState.order.items.length
              );
              submitBtn.textContent = tr("orders.claimSubmit", null, "Submit claim");
              showClaimError(
                errorBox,
                tr(
                  "orders.claimFailed",
                  null,
                  "We couldn't submit your claim right now. Please try again or email orders@yallternativeliving.com."
                )
              );
            }
          }
        );
      });

      claimDialog = dlg;
      return dlg;
    }

    function renderClaimPolicyNote(box, order, claimType) {
      if (!box) return;
      while (box.firstChild) box.removeChild(box.firstChild);
      var ref = shortOrderRef(order && order.sessionId);
      var helpHref = ref ? "/contact.html?order=" + encodeURIComponent(ref) : "/contact.html";
      var ageDays =
        order && order.placedAt
          ? Math.floor((Date.now() / 1000 - Number(order.placedAt)) / 86400)
          : null;

      if (claimType === "exchange") {
        box.appendChild(
          el(
            "p",
            "",
            tr(
              "orders.claimExchangeRule",
              null,
              "Unworn apparel and sealed, unopened products can be exchanged within 14 days of delivery. Unless we made a mistake with your order, exchange return shipping is paid by the customer."
            )
          )
        );
        var hygiene = el(
          "p",
          "",
          tr(
            "orders.claimHygieneRule",
            null,
            "Opened or used salves, scrubs, balms, and soaks are final sale for hygiene reasons and cannot be returned. Special question? "
          )
        );
        var helpA = el("a", "", tr("orders.needHelp", null, "Need help?"));
        helpA.setAttribute("href", helpHref);
        hygiene.appendChild(helpA);
        box.appendChild(hygiene);
        if (ageDays !== null && ageDays > 14) {
          box.appendChild(
            el(
              "p",
              "muted",
              tr(
                "orders.claimOver14Days",
                { days: ageDays },
                "Heads up: this order was placed " +
                  ageDays +
                  " days ago, which may be past the 14-day delivery window."
              )
            )
          );
        }
      } else {
        box.appendChild(
          el(
            "p",
            "",
            tr(
              "orders.claimDamageRule",
              null,
              "Broken, damaged, or wrong items are on us within 7 days of delivery. Attach 1–3 clear photos of the item and packaging and we'll make it right with a replacement or refund."
            )
          )
        );
        if (ageDays !== null && ageDays > 7) {
          box.appendChild(
            el(
              "p",
              "muted",
              tr(
                "orders.claimOver7Days",
                { days: ageDays },
                "Heads up: this order was placed " +
                  ageDays +
                  ' days ago. If it arrived more than 7 days ago, include delivery details in your notes or use "Need help?".'
              )
            )
          );
        }
      }
    }

    function renderClaimSuccess(successBox, form, reference, emailed) {
      form.hidden = true;
      while (successBox.firstChild) successBox.removeChild(successBox.firstChild);
      successBox.appendChild(
        el("p", "", tr("orders.claimSavedLead", null, "Your claim is on file."))
      );
      successBox.appendChild(el("p", "orders-claim-success-ref", String(reference)));
      successBox.appendChild(
        el(
          "p",
          "muted",
          emailed
            ? tr(
                "orders.claimSavedEmailed",
                null,
                "We've emailed this reference to the address on your order. A real person will review it and follow up within 1–2 business days."
              )
            : tr(
                "orders.claimSavedNoEmail",
                null,
                "Keep this reference handy. A real person will review your claim and follow up within 1–2 business days."
              )
        )
      );
      var actions = el("div", "orders-claim-actions");
      var doneBtn = el("button", "btn btn-primary", tr("orders.claimDone", null, "Done"));
      doneBtn.type = "button";
      doneBtn.addEventListener("click", function () {
        closeClaimDrawer();
      });
      actions.appendChild(doneBtn);
      successBox.appendChild(actions);
      successBox.hidden = false;
      successBox.setAttribute("tabindex", "-1");
      if (typeof successBox.focus === "function") successBox.focus();
    }

    function openClaimDrawer(order, badgesWrap, triggerBtn) {
      var dlg = ensureClaimDialog();
      activeClaimState = {
        order: order,
        badgesWrap: badgesWrap,
        triggerBtn: triggerBtn,
        files: []
      };

      var ref = shortOrderRef(order.sessionId);
      var when = placedOn(order.placedAt);
      var subtitle = document.getElementById("ordersClaimSubtitle");
      if (subtitle) {
        var orderPart = ref ? tr("orders.orderNumber", { ref: ref }, "Order #" + ref) : "Order";
        var datePart = when ? " · " + tr("orders.placedOn", { date: when }, "Placed " + when) : "";
        subtitle.textContent = orderPart + datePart;
      }

      var form = document.getElementById("ordersClaimForm");
      var successBox = document.getElementById("ordersClaimSuccess");
      var typeSelect = document.getElementById("ordersClaimType");
      var resSelect = document.getElementById("ordersClaimResolution");
      var policyBox = document.getElementById("ordersClaimPolicyNote");
      var photoLabel = document.getElementById("ordersClaimPhotosLabel");
      var photoInput = document.getElementById("ordersClaimPhotos");
      var photoList = document.getElementById("ordersClaimPhotoList");
      var notesInput = document.getElementById("ordersClaimNotes");
      var errorBox = document.getElementById("ordersClaimError");
      var itemsList = document.getElementById("ordersClaimItems");
      var submitBtn = document.getElementById("ordersClaimSubmitBtn");

      form.hidden = false;
      successBox.hidden = true;
      typeSelect.value = "damaged";
      resSelect.value = "replacement";
      notesInput.value = "";
      photoInput.value = "";
      clearClaimError(errorBox);
      clearClaimFieldErrors(itemsList, photoInput);
      var photoStatus = ensureClaimPhotoStatusRegion();
      var a11y = getA11y();
      if (a11y && typeof a11y.updateLiveRegion === "function") {
        a11y.updateLiveRegion(photoStatus, "");
      } else if (photoStatus) {
        photoStatus.textContent = "";
      }
      renderSelectedPhotos(photoList, activeClaimState);
      renderClaimPolicyNote(policyBox, order, typeSelect.value);
      updatePhotoLabel(photoLabel, typeSelect.value);

      var sessionKey = String(order.sessionId || "");
      var isPending = !!(sessionKey && inFlightSessions[sessionKey]);
      if (submitBtn) {
        submitBtn.textContent = isPending
          ? tr("orders.claimSubmitting", null, "Submitting claim…")
          : tr("orders.claimSubmit", null, "Submit claim");
      }
      while (itemsList.firstChild) itemsList.removeChild(itemsList.firstChild);
      var lines = Array.isArray(order.items) ? order.items : [];
      if (!lines.length) {
        var noItems = el(
          "p",
          "muted",
          tr(
            "orders.claimNoItems",
            null,
            "Line items aren't available for this order. Please email orders@yallternativeliving.com with your order number."
          )
        );
        itemsList.appendChild(noItems);
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = tr("orders.claimSubmit", null, "Submit claim");
        }
      } else {
        if (submitBtn) submitBtn.disabled = isPending;
        for (var i = 0; i < lines.length; i++) {
          var line = lines[i] || {};
          var maxQty = Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1;
          var row = el("div", "orders-claim-item-row");
          row.setAttribute("data-item-index", String(i));
          row.setAttribute("data-product-id", String(line.productId || ""));
          row.setAttribute("data-variant", String(line.variant || ""));
          row.setAttribute("data-item-name", String(line.name || "Item"));

          var checkLabel = el("label", "orders-claim-item-check");
          var cb = el("input", "");
          cb.type = "checkbox";
          cb.checked = lines.length === 1;
          checkLabel.appendChild(cb);
          checkLabel.appendChild(el("span", "", String(line.name == null ? "Item" : line.name)));
          row.appendChild(checkLabel);

          var qtyWrap = el("label", "orders-claim-item-qty");
          qtyWrap.appendChild(document.createTextNode(tr("orders.claimQty", null, "Qty:")));
          var qtySelect = el("select", "");
          qtySelect.setAttribute(
            "aria-label",
            tr(
              "orders.claimQtyAria",
              { name: String(line.name || "Item") },
              "Quantity for " + String(line.name || "Item")
            )
          );
          for (var q = 1; q <= maxQty; q++) {
            var qOpt = el("option", "", String(q));
            qOpt.value = String(q);
            qtySelect.appendChild(qOpt);
          }
          qtySelect.value = String(maxQty);
          qtyWrap.appendChild(qtySelect);
          row.appendChild(qtyWrap);

          itemsList.appendChild(row);
        }
      }

      if (!dlg.open) {
        if (typeof dlg.showModal === "function") {
          dlg.showModal();
        } else {
          dlg.setAttribute("open", "");
        }
      }
      typeSelect.focus();
    }

    function closeClaimDrawer() {
      if (!claimDialog) return;
      if (typeof claimDialog.close === "function" && claimDialog.open) {
        claimDialog.close();
      } else {
        claimDialog.removeAttribute("open");
      }
      if (
        activeClaimState &&
        activeClaimState.triggerBtn &&
        typeof activeClaimState.triggerBtn.focus === "function"
      ) {
        activeClaimState.triggerBtn.focus();
      }
      activeClaimState = null;
    }

    return {
      openClaimDrawer: openClaimDrawer,
      closeClaimDrawer: closeClaimDrawer,
      formatFileSize: formatFileSize,
      validateClaimPhotos: validateClaimPhotos,
      ensureClaimPhotoStatusRegion: ensureClaimPhotoStatusRegion,
      clearClaimFieldErrors: clearClaimFieldErrors,
      updatePhotoLabel: updatePhotoLabel,
      renderSelectedPhotos: renderSelectedPhotos,
      collectSelectedClaimItems: collectSelectedClaimItems
    };
  }

  var api = { create: create };
  if (root) root.YL_ORDERS_CLAIM_DRAWER = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
