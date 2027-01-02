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

  const ALLOWED_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
  const ERR_ID = "ordersClaimError";
  const V_BTN = ".orders-claim-variant-btn";
  const V_OPTS = ".orders-claim-variant-options";
  const CB_SEL = 'input[type="checkbox"]';
  const needsPhoto = (c) => c === "damaged" || c === "wrong_item";

  function create(ctx) {
    var {
      el,
      tr,
      token: getClaimSessionToken,
      showErr: showClaimError,
      clearErr: clearClaimError,
      clearFieldErr: clearFieldErrorState,
      a11y: getA11y,
      focus: focusControl,
      drawer
    } = ctx;
    var { shortOrderRef, paintClaimBadges, claimPolicyCopy } = ctx.api;
    var cp = (t) => claimPolicyCopy?.(t);
    var getA11yForms = ctx.a11yForms || (() => root?.YL_A11yForms || null);
    var sa = (n, k, v) => n.setAttribute(k, v);
    var ga = (n, k) => n.getAttribute(k);
    var qa = (n, s) => n.querySelectorAll(s);
    var byId = (id) => document.getElementById(id);

    function formatFileSize(bytes) {
      var n = Number(bytes) || 0;
      return n >= 1048576
        ? (n / 1048576).toFixed(1) + " MB"
        : Math.max(1, Math.round(n / 1024)) + " KB";
    }

    function validateClaimPhotos(files, claimType) {
      var list = Array.isArray(files) ? files : [];
      if (needsPhoto(claimType) && !list.length) {
        return tr(
          "orders.claimPhotoRequired",
          null,
          "Please attach at least one photo of the item and packaging for damaged or wrong-item claims."
        );
      }
      if (list.length > 3) {
        return tr("orders.claimPhotoMaxCount", { max: 3 }, "Up to 3 photos.");
      }
      var total = 0;
      for (var f of list) {
        var mime = String(f?.type || "")
          .trim()
          .toLowerCase();
        if (!ALLOWED_PHOTO_TYPES.includes(mime)) {
          return tr("orders.claimPhotoBadType", null, "Photos must be JPEG, PNG, or WebP images.");
        }
        var size = Number(f?.size) || 0;
        if (size <= 0)
          return tr("orders.claimPhotoEmpty", null, "One of the selected photos is empty.");
        if (size > 4194304) {
          return tr("orders.claimPhotoTooLarge", null, "Each photo must be 4 MB or smaller.");
        }
        if ((total += size) > 10485760) {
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
      var id = "ordersClaimPhotoStatus",
        existing = byId(id);
      if (existing) return existing;
      var parent =
          parentEl ||
          byId("ordersClaimPhotos")?.parentNode ||
          byId("ordersClaimDialog") ||
          document.body,
        a11y = getA11y();
      if (a11y?.ensureLiveRegion) {
        return a11y.ensureLiveRegion({
          id,
          className: "sr-only",
          role: "status",
          live: "polite",
          atomic: true,
          parent
        });
      }
      var r = el("span", "sr-only");
      r.id = id;
      sa(r, "role", "status");
      sa(r, "aria-live", "polite");
      sa(r, "aria-atomic", "true");
      parent?.appendChild?.(r);
      return r;
    }

    function clearClaimFieldErrors(itemsList, photoInput) {
      if (itemsList?.querySelectorAll) {
        clearFieldErrorState(qa(itemsList, "input, " + V_BTN + ", " + V_OPTS), ERR_ID);
      }
      if (photoInput) clearFieldErrorState(photoInput, ERR_ID);
    }

    var normVar = (v) =>
      String(v ?? "")
        .toLowerCase()
        .replace(/\s+/g, "");

    function paintVariantGroup(v, live) {
      var [row, , , , btns, p, opts, ordered] = v;
      var r = live?.[p.id];
      opts.forEach((o, i) => {
        var btn = btns[i],
          isCur = Boolean(ordered && normVar(o.label) === ordered),
          n = r?.tracked ? r.options?.[o.label] : null,
          avail = r?.tracked ? (n ?? r.available) : (o.stock ?? p.stock),
          out =
            !isCur &&
            (p.inStock === false || o.soldOut || (typeof avail === "number" && avail <= 0));
        btn.disabled = isCur || out;
        btn.textContent = o.label + " · " + (isCur ? "Current" : out ? "Sold out" : "In stock");
        if (btn.disabled) {
          btn.removeAttribute("aria-pressed");
          if (out && row._rv === o.label) row._rv = "";
        } else {
          sa(btn, "aria-pressed", row._rv === o.label ? "true" : "false");
        }
      });
    }

    var syncVariantPickers = (t) =>
      activeClaimState?.variants.forEach((v) => {
        v[2].hidden = !(t === "exchange" && v[1].checked);
      });

    function setNotesPlaceholder(elNode, t) {
      if (!elNode) return;
      elNode.placeholder =
        cp(t)?.placeholder ||
        tr(
          "orders.claimNotesPlaceholder",
          null,
          "Tell us what arrived damaged, which size you need for an exchange, or anything else helpful."
        );
    }

    function fetchLiveStock(state) {
      if (!root?.fetch || root.location?.protocol === "file:") return;
      try {
        Promise.resolve(root.fetch("/api/inventory"))
          .then((r) => (r?.ok ? r.json() : null))
          .then((d) => {
            if (activeClaimState === state && d?.products) {
              state.variants.forEach((v) => paintVariantGroup(v, d.products));
            }
          })
          .catch(() => {});
      } catch {
        /* fail open */
      }
    }

    function updatePhotoLabel(labelEl, claimType) {
      if (!labelEl) return;
      labelEl.textContent = needsPhoto(claimType)
        ? tr(
            "orders.claimPhotosRequiredLabel",
            null,
            "Photos of the item & packaging (required, up to 3)"
          )
        : tr("orders.claimPhotosOptionalLabel", null, "Photos (optional, up to 3)");
    }

    function renderSelectedPhotos(listEl, state) {
      if (!listEl) return;
      listEl.textContent = "";
      listEl.hidden = !state.files.length;
      if (!state.files.length) return;
      var removeText = tr("orders.claimRemovePhoto", null, "Remove");
      state.files.forEach((f, idx) => {
        var fileName = f.name || "Photo " + (idx + 1);
        var li = el("li", "orders-claim-photo-item");
        var removeBtn = el("button", "orders-claim-photo-remove", removeText);
        removeBtn.type = "button";
        sa(removeBtn, "aria-label", removeText + " " + fileName);
        removeBtn.addEventListener("click", () => {
          state.files.splice(idx, 1);
          renderSelectedPhotos(listEl, state);
          var photoEl = byId("ordersClaimPhotos");
          var statusRegion = ensureClaimPhotoStatusRegion();
          var msg = "Removed " + fileName;
          var forms = getA11yForms();
          if (forms?.handleListRemoval) {
            forms.handleListRemoval({
              listRoot: listEl,
              itemSelector: ".orders-claim-photo-remove",
              removedIndex: idx,
              fallback: photoEl,
              liveRegion: statusRegion,
              message: msg
            });
          } else {
            var rem = qa(listEl, ".orders-claim-photo-remove");
            focusControl(rem[idx] || rem[idx - 1] || photoEl);
            if (statusRegion) statusRegion.textContent = msg;
          }
        });
        li.append(el("span", "", fileName + " (" + formatFileSize(f.size) + ")"), removeBtn);
        listEl.appendChild(li);
      });
    }

    function collectSelectedClaimItems(itemsList) {
      var out = [];
      if (!itemsList) return out;
      qa(itemsList, ".orders-claim-item-row").forEach((row) => {
        var cb = row.querySelector(CB_SEL);
        if (!cb?.checked) return;
        var qtySel = row.querySelector("select");
        var picker = row.querySelector(".orders-claim-variant-group");
        var item = {
          index: Number(ga(row, "data-item-index")),
          productId: ga(row, "data-product-id") || "",
          variant: ga(row, "data-variant") || "",
          name: ga(row, "data-item-name") || "",
          quantity: qtySel ? Number(qtySel.value) || 1 : 1
        };
        if (picker && !picker.hidden && row._rv) item.requestedVariant = row._rv;
        out.push(item);
      });
      return out;
    }

    var claimDialog = null;
    var activeClaimState = null;
    var form,
      successBox,
      typeSelect,
      resSelect,
      policyBox,
      photoLabel,
      photoInput,
      photoList,
      notesInput,
      errorBox,
      itemsList,
      submitBtn;
    var flight = drawer.flight();

    function addOpt(sel, v, txt) {
      var o = el("option", "", txt);
      o.value = v;
      sel.appendChild(o);
    }

    function makeField(id, labelText, kids, labelId) {
      var wrap = el("div", "orders-claim-field"),
        lbl = el("label", "", labelText);
      if (labelId) lbl.id = labelId;
      sa(lbl, "for", id);
      wrap.append(lbl, ...kids);
      return [wrap, lbl];
    }

    function makeSelect(id, name, label, opts) {
      var sel = el("select", "");
      sel.id = id;
      sel.name = name;
      opts.forEach(([v, txt]) => addOpt(sel, v, txt));
      return [makeField(id, label, [sel])[0], sel];
    }

    function syncTypeUi(order, t) {
      renderClaimPolicyNote(policyBox, order, t);
      updatePhotoLabel(photoLabel, t);
      setNotesPlaceholder(notesInput, t);
      clearClaimError(errorBox);
      clearClaimFieldErrors(itemsList, photoInput);
    }

    function ensureClaimDialog() {
      if (claimDialog) return claimDialog;
      var shell = drawer.shell(
        "ordersClaim",
        tr("orders.claimDialogTitle", null, "Report an issue or exchange"),
        tr("orders.claimClose", null, "Close claim dialog"),
        tr("orders.claimSubmit", null, "Submit claim"),
        closeClaimDrawer,
        function () {
          drawer.restoreFocus(activeClaimState);
          activeClaimState = null;
        }
      );
      var dlg = shell.dlg;
      form = shell.form;
      errorBox = shell.errorBox;
      submitBtn = shell.submitBtn;
      successBox = shell.successBox;

      var typePair = makeSelect(
        "ordersClaimType",
        "claim_type",
        tr("orders.claimTypeLabel", null, "What happened?"),
        [
          [
            "damaged",
            tr("orders.claimOptDamaged", null, "Item arrived broken or damaged (7-day guarantee)")
          ],
          ["wrong_item", tr("orders.claimOptWrong", null, "Wrong item received (7-day guarantee)")],
          ["missing_item", cp("missing_item")?.opt || "Missing item"],
          ["lost_in_transit", cp("lost_in_transit")?.opt || "Lost in transit"],
          [
            "exchange",
            tr("orders.claimOptExchange", null, "Exchange unworn apparel or sealed item (14 days)")
          ]
        ]
      );
      typeSelect = typePair[1];
      form.appendChild(typePair[0]);

      policyBox = el("div", "orders-claim-policy");
      policyBox.id = "ordersClaimPolicyNote";
      sa(policyBox, "role", "note");
      form.appendChild(policyBox);

      var itemsFieldset = el("fieldset", "orders-claim-fieldset");
      itemsList = el("div", "");
      itemsList.id = "ordersClaimItems";
      itemsFieldset.append(
        el("legend", "", tr("orders.claimItemsLabel", null, "Select items from this order")),
        itemsList
      );
      form.appendChild(itemsFieldset);

      var resPair = makeSelect(
        "ordersClaimResolution",
        "resolution",
        tr("orders.claimResolutionLabel", null, "Preferred resolution"),
        [
          ["replacement", tr("orders.claimResReplacement", null, "Replacement")],
          ["refund", tr("orders.claimResRefund", null, "Refund")],
          ["exchange", tr("orders.claimResExchange", null, "Exchange")]
        ]
      );
      resSelect = resPair[1];
      form.appendChild(resPair[0]);

      photoInput = el("input", "");
      photoInput.type = "file";
      photoInput.id = "ordersClaimPhotos";
      photoInput.name = "photos";
      sa(photoInput, "accept", ALLOWED_PHOTO_TYPES.join(","));
      photoInput.multiple = true;
      sa(photoInput, "aria-describedby", "ordersClaimPhotosHint");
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
      photoList = el("ul", "orders-claim-photo-list");
      photoList.id = "ordersClaimPhotoList";
      photoList.hidden = true;
      var photoPair = makeField(
        "ordersClaimPhotos",
        tr("orders.claimPhotosLabel", null, "Photos (up to 3)"),
        [photoInput, photoHint, photoList],
        "ordersClaimPhotosLabel"
      );
      photoLabel = photoPair[1];
      ensureClaimPhotoStatusRegion(photoPair[0]);
      form.appendChild(photoPair[0]);

      notesInput = el("textarea", "");
      notesInput.id = "ordersClaimNotes";
      notesInput.name = "notes";
      notesInput.maxLength = 2000;
      setNotesPlaceholder(notesInput, "damaged");
      form.appendChild(
        makeField("ordersClaimNotes", tr("orders.claimNotesLabel", null, "Details (optional)"), [
          notesInput
        ])[0]
      );

      shell.mount();

      typeSelect.addEventListener("change", () => {
        if (!activeClaimState) return;
        var t = typeSelect.value;
        if (t === "exchange") resSelect.value = "exchange";
        else if (resSelect.value === "exchange") resSelect.value = "replacement";
        if (t === "lost_in_transit") {
          qa(itemsList, CB_SEL).forEach((cb) => {
            cb.checked = true;
          });
        }
        syncVariantPickers(t);
        syncTypeUi(activeClaimState.order, t);
      });

      var clearIfInvalid = (nodes) => {
        if (Array.from(nodes).some((n) => ga(n, "aria-invalid") === "true"))
          clearClaimError(errorBox);
        clearFieldErrorState(nodes, ERR_ID);
      };

      itemsList.addEventListener("change", (ev) => {
        if (ev?.target?.type !== "checkbox") return;
        syncVariantPickers(typeSelect.value);
        clearIfInvalid(qa(itemsList, CB_SEL));
      });

      itemsList.addEventListener("click", (ev) => {
        var btn = ev?.target?.closest?.(V_BTN);
        if (!btn || btn.disabled) return;
        var row = btn.closest(".orders-claim-item-row");
        if (!row) return;
        row._rv = btn.value;
        qa(row, V_BTN).forEach((b) => {
          if (!b.disabled) sa(b, "aria-pressed", b === btn ? "true" : "false");
        });
        clearIfInvalid(qa(row, V_BTN + ", " + V_OPTS));
      });

      photoInput.addEventListener("change", () => {
        if (!activeClaimState) return;
        clearClaimError(errorBox, photoInput);
        var combined = activeClaimState.files.concat(
          photoInput.files ? Array.from(photoInput.files) : []
        );
        var checkErr = validateClaimPhotos(combined, "exchange");
        photoInput.value = "";
        if (checkErr) {
          showClaimError(errorBox, checkErr, { invalidTargets: photoInput });
          return;
        }
        activeClaimState.files = combined;
        renderSelectedPhotos(photoList, activeClaimState);
      });

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        if (!activeClaimState || submitBtn.disabled) return;
        var state = activeClaimState;
        var { order, badgesWrap, files } = state;
        var sessionKey = String(order?.sessionId || "");
        if (flight.pending(sessionKey)) return;
        clearClaimError(errorBox);
        clearClaimFieldErrors(itemsList, photoInput);

        var claimType = typeSelect.value;
        var resolution = resSelect.value;
        var selectedItems = collectSelectedClaimItems(itemsList);
        if (!selectedItems.length) {
          showClaimError(
            errorBox,
            tr("orders.claimSelectItem", null, "Please select at least one item from this order."),
            { invalidTargets: qa(itemsList, CB_SEL) }
          );
          return;
        }

        if (claimType === "exchange") {
          for (var [vRow, vCb, , vOptsEl, vBtns] of state.variants) {
            if (!vCb.checked || vRow._rv) continue;
            var itemName = ga(vRow, "data-item-name") || "this item";
            var enabled = vBtns.filter((b) => !b.disabled);
            showClaimError(
              errorBox,
              enabled.length
                ? "Choose a replacement option for " + itemName + "."
                : "No stock for " +
                    itemName +
                    ". Uncheck it or email orders@yallternativeliving.com.",
              { invalidTargets: enabled.length ? enabled : vOptsEl }
            );
            return;
          }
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
        fd.append("session_id", sessionKey);
        fd.append("claim_type", claimType);
        fd.append("resolution", resolution);
        fd.append("items", JSON.stringify(selectedItems));
        fd.append("notes", String(notesInput.value || "").trim());
        files.forEach((f) => fd.append("photos", f));

        flight.start(sessionKey);
        submitBtn.disabled = true;
        submitBtn.textContent = tr("orders.claimSubmitting", null, "Submitting claim…");
        var failMsg = tr(
          "orders.claimFailed",
          null,
          "We couldn't submit your claim right now. Please try again or email orders@yallternativeliving.com."
        );
        var resetBtn = () => {
          submitBtn.disabled = !activeClaimState.order?.items?.length;
          submitBtn.textContent = tr("orders.claimSubmit", null, "Submit claim");
        };

        drawer.post("/api/orders/claims", fd).then(
          (res) => {
            var isCurrent = flight.finish(sessionKey, claimDialog, activeClaimState, state);
            if (isCurrent) resetBtn();
            if (res.status === 200 && res.data?.ok && res.data.reference) {
              (order.claims ||= []).unshift(
                res.data.claim || {
                  id: res.data.reference,
                  sessionId: order.sessionId,
                  claimType,
                  resolution,
                  items: selectedItems,
                  photoCount: files.length,
                  status: "submitted"
                }
              );
              paintClaimBadges(badgesWrap, order.claims, order.changeRequests);
              if (isCurrent) {
                drawer.renderSuccess(
                  successBox,
                  form,
                  tr("orders.claimSavedLead", null, "Your claim is on file."),
                  res.data.reference,
                  res.data.emailed
                    ? tr(
                        "orders.claimSavedEmailed",
                        null,
                        "We've emailed this reference to the address on your order. A real person will review it and follow up within 1–2 business days."
                      )
                    : tr(
                        "orders.claimSavedNoEmail",
                        null,
                        "Keep this reference handy. A real person will review your claim and follow up within 1–2 business days."
                      ),
                  closeClaimDrawer
                );
              }
              return;
            }
            if (isCurrent) showClaimError(errorBox, String(res.data?.error || failMsg));
          },
          () => {
            if (flight.finish(sessionKey, claimDialog, activeClaimState, state)) {
              resetBtn();
              showClaimError(errorBox, failMsg);
            }
          }
        );
      });

      claimDialog = dlg;
      return dlg;
    }

    function renderClaimPolicyNote(box, order, claimType) {
      if (!box) return;
      box.textContent = "";
      var addP = (t, c) => box.appendChild(el("p", c || "", t));
      var ref = shortOrderRef(order?.sessionId);
      var helpHref = "/contact.html" + (ref ? "?order=" + encodeURIComponent(ref) : "");
      var ageDays = order?.placedAt
        ? Math.floor((Date.now() / 1000 - Number(order.placedAt)) / 86400)
        : null;

      var copy = cp(claimType);
      if (claimType === "exchange") {
        addP(
          tr(
            "orders.claimExchangeRule",
            null,
            "Unworn apparel and sealed, unopened products can be exchanged within 14 days of delivery. Unless we made a mistake with your order, exchange return shipping is paid by the customer."
          )
        );
        var hygiene = addP(
          tr(
            "orders.claimHygieneRule",
            null,
            "Opened or used salves, scrubs, balms, and soaks are final sale for hygiene reasons and cannot be returned. Special question? "
          )
        );
        var helpA = el("a", "", tr("orders.needHelp", null, "Need help?"));
        helpA.href = helpHref;
        hygiene.appendChild(helpA);
        if (ageDays > 14) {
          addP(
            tr(
              "orders.claimOver14Days",
              { days: ageDays },
              "Placed " + ageDays + " days ago (>14d)."
            ),
            "muted"
          );
        }
      } else if (claimType === "lost_in_transit") {
        addP(copy?.rule || claimType);
      } else {
        addP(
          claimType === "missing_item"
            ? copy?.rule || claimType
            : tr(
                "orders.claimDamageRule",
                null,
                "Broken, damaged, or wrong items are on us within 7 days of delivery. Attach 1–3 clear photos of the item and packaging and we'll make it right with a replacement or refund."
              )
        );
        if (ageDays > 7) {
          addP(
            tr(
              "orders.claimOver7Days",
              { days: ageDays },
              "Placed " + ageDays + " days ago (>7d)."
            ),
            "muted"
          );
        }
      }
    }

    function openClaimDrawer(order, badgesWrap, triggerBtn) {
      var dlg = ensureClaimDialog();
      activeClaimState = { order, badgesWrap, triggerBtn, files: [], variants: [] };

      var subtitle = byId("ordersClaimSubtitle");
      if (subtitle) subtitle.textContent = drawer.subtitle(order);

      form.hidden = false;
      successBox.hidden = true;
      typeSelect.value = "damaged";
      resSelect.value = "replacement";
      notesInput.value = "";
      photoInput.value = "";
      var photoStatus = ensureClaimPhotoStatusRegion();
      var a11y = getA11y();
      if (a11y?.updateLiveRegion) a11y.updateLiveRegion(photoStatus, "");
      else if (photoStatus) photoStatus.textContent = "";
      renderSelectedPhotos(photoList, activeClaimState);
      syncTypeUi(order, "damaged");

      var submitLbl = tr("orders.claimSubmit", null, "Submit claim");
      var isPending = flight.pending(order.sessionId);
      submitBtn.textContent = isPending
        ? tr("orders.claimSubmitting", null, "Submitting claim…")
        : submitLbl;
      itemsList.textContent = "";
      var lines = Array.isArray(order.items) ? order.items : [];
      if (!lines.length) {
        itemsList.appendChild(
          el(
            "p",
            "muted",
            tr(
              "orders.claimNoItems",
              null,
              "Line items aren't available for this order. Please email orders@yallternativeliving.com with your order number."
            )
          )
        );
        submitBtn.disabled = true;
        submitBtn.textContent = submitLbl;
      } else {
        submitBtn.disabled = isPending;
        var catalog = Array.isArray(root?.YL_PRODUCTS?.products) ? root.YL_PRODUCTS.products : [];
        lines.forEach((raw, i) => {
          var line = raw || {};
          var name = String(line.name ?? "Item");
          var maxQty = Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1;
          var product = line.productId ? catalog.find((p) => p?.id === line.productId) : null;
          var pv = product?.variants;
          var vn = pv?.name;
          var vOpts = (pv?.options || []).filter((o) => o?.label?.trim?.());
          var row = el("div", "orders-claim-item-row");
          sa(row, "data-item-index", String(i));
          sa(row, "data-product-id", String(line.productId || ""));
          sa(row, "data-variant", String(line.variant || ""));
          sa(row, "data-item-name", name);

          var checkLabel = el("label", "orders-claim-item-check");
          var cb = el("input", "");
          cb.type = "checkbox";
          cb.checked = lines.length === 1;
          var textWrap = el("span", "orders-claim-item-text");
          textWrap.appendChild(el("span", "", name));
          if (line.variant) {
            textWrap.appendChild(
              el(
                "span",
                "orders-claim-item-meta",
                "Ordered: " + (vn ? vn + " " : "") + line.variant
              )
            );
          }
          checkLabel.append(cb, textWrap);

          var qtyWrap = el("label", "orders-claim-item-qty");
          var qtySelect = el("select", "");
          sa(qtySelect, "aria-label", tr("orders.claimQtyAria", { name }, "Qty " + name));
          for (var q = 1; q <= maxQty; q++) addOpt(qtySelect, String(q), String(q));
          qtySelect.value = String(maxQty);
          qtyWrap.append(tr("orders.claimQty", null, "Qty:"), qtySelect);
          row.append(checkLabel, qtyWrap);

          if (vOpts.length > 1) {
            var group = el("div", "orders-claim-variant-group");
            group.hidden = true;
            var labelId = "ordersClaimVar" + i;
            var vLabel = el(
              "span",
              "orders-claim-variant-label",
              "Replacement " + (vn || "option").toLowerCase()
            );
            vLabel.id = labelId;
            var options = el("div", "orders-claim-variant-options");
            sa(options, "role", "group");
            sa(options, "aria-labelledby", labelId);
            var btns = vOpts.map((o) => {
              var b = el("button", "orders-claim-variant-btn", "");
              b.type = "button";
              b.value = o.label;
              options.appendChild(b);
              return b;
            });
            group.append(vLabel, options);
            row.appendChild(group);
            var entry = [row, cb, group, options, btns, product, vOpts, normVar(line.variant)];
            activeClaimState.variants.push(entry);
            paintVariantGroup(entry, null);
          }

          itemsList.appendChild(row);
        });
        if (activeClaimState.variants.length) fetchLiveStock(activeClaimState);
      }

      drawer.open(dlg);
      typeSelect.focus();
    }

    function closeClaimDrawer() {
      if (!claimDialog) return;
      drawer.close(claimDialog);
      drawer.restoreFocus(activeClaimState);
      activeClaimState = null;
    }

    return {
      openClaimDrawer,
      closeClaimDrawer,
      formatFileSize,
      validateClaimPhotos,
      ensureClaimPhotoStatusRegion,
      clearClaimFieldErrors,
      updatePhotoLabel,
      renderSelectedPhotos,
      collectSelectedClaimItems
    };
  }

  var api = { create: create };
  if (root) root.YL_ORDERS_CLAIM_DRAWER = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
