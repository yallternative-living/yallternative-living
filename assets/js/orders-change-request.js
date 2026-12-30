/* global module */
/**
 * @fileoverview On-demand pre-fulfillment change request dialog for
 * orders.html (cancellation, US shipping address edit, and workshop transfer).
 * Loaded lazily by assets/js/orders.js on change-request button click.
 *
 * SECURITY INVARIANT: Never uses innerHTML; all strings are written via
 * textContent and DOM nodes are constructed via el()/createElement().
 */
(function (root) {
  "use strict";

  var CHANGE_REQUEST_ENDPOINT = "/api/orders/change-request";
  var US_STATES = [
    ["AL", "Alabama"],
    ["AK", "Alaska"],
    ["AZ", "Arizona"],
    ["AR", "Arkansas"],
    ["CA", "California"],
    ["CO", "Colorado"],
    ["CT", "Connecticut"],
    ["DE", "Delaware"],
    ["DC", "District of Columbia"],
    ["FL", "Florida"],
    ["GA", "Georgia"],
    ["HI", "Hawaii"],
    ["ID", "Idaho"],
    ["IL", "Illinois"],
    ["IN", "Indiana"],
    ["IA", "Iowa"],
    ["KS", "Kansas"],
    ["KY", "Kentucky"],
    ["LA", "Louisiana"],
    ["ME", "Maine"],
    ["MD", "Maryland"],
    ["MA", "Massachusetts"],
    ["MI", "Michigan"],
    ["MN", "Minnesota"],
    ["MS", "Mississippi"],
    ["MO", "Missouri"],
    ["MT", "Montana"],
    ["NE", "Nebraska"],
    ["NV", "Nevada"],
    ["NH", "New Hampshire"],
    ["NJ", "New Jersey"],
    ["NM", "New Mexico"],
    ["NY", "New York"],
    ["NC", "North Carolina"],
    ["ND", "North Dakota"],
    ["OH", "Ohio"],
    ["OK", "Oklahoma"],
    ["OR", "Oregon"],
    ["PA", "Pennsylvania"],
    ["PR", "Puerto Rico"],
    ["RI", "Rhode Island"],
    ["SC", "South Carolina"],
    ["SD", "South Dakota"],
    ["TN", "Tennessee"],
    ["TX", "Texas"],
    ["UT", "Utah"],
    ["VT", "Vermont"],
    ["VA", "Virginia"],
    ["WA", "Washington"],
    ["WV", "West Virginia"],
    ["WI", "Wisconsin"],
    ["WY", "Wyoming"]
  ];

  function create(ctx) {
    var el = ctx.el;
    var tr = ctx.tr;
    var request = ctx.request;
    var getClaimSessionToken = ctx.token;
    var shortOrderRef = ctx.api.shortOrderRef;
    var placedOn = ctx.placedOn;
    var paintClaimBadges = ctx.api.paintClaimBadges;
    var refreshGiftCardDeliveriesInCard = ctx.refreshGC;
    var markChangeBtnActiveHold = ctx.markHold;
    var getChangeActionMeta = ctx.api.getChangeActionMeta;
    var showClaimError = ctx.showErr;
    var clearClaimError = ctx.clearErr;
    var clearFieldErrorState = ctx.clearFieldErr;

    function validateUsShippingAddressDetailed(addr) {
      var a = addr && typeof addr === "object" ? addr : {};
      if (!String(a.line1 || "").trim()) {
        return {
          field: "line1",
          message: tr(
            "orders.changeErrStreet",
            null,
            "Please enter a street address for your updated shipping address."
          )
        };
      }
      if (!String(a.city || "").trim()) {
        return {
          field: "city",
          message: tr(
            "orders.changeErrCity",
            null,
            "Please enter a city for your updated shipping address."
          )
        };
      }
      if (
        !/^[A-Z]{2}$/.test(
          String(a.state || "")
            .trim()
            .toUpperCase()
        )
      ) {
        return {
          field: "state",
          message: tr("orders.changeErrState", null, "Please select a US state.")
        };
      }
      if (!/^\d{5}(-\d{4})?$/.test(String(a.postal_code || a.postalCode || "").trim())) {
        return {
          field: "postal_code",
          message: tr(
            "orders.changeErrZip",
            null,
            "Please enter a valid 5-digit US ZIP code (or ZIP+4)."
          )
        };
      }
      return null;
    }

    function validateUsShippingAddress(addr) {
      var err = validateUsShippingAddressDetailed(addr);
      return err ? err.message : "";
    }

    var CHANGE_ADDRESS_FIELD_IDS = {
      line1: "ordersChangeAddrLine1",
      city: "ordersChangeAddrCity",
      state: "ordersChangeAddrState",
      postal_code: "ordersChangeAddrZip"
    };

    var CHANGE_TRANSFER_FIELD_IDS = {
      attendee_name: "ordersChangeAttendeeName",
      attendee_email: "ordersChangeAttendeeEmail"
    };

    function clearChangeFieldInvalid(input) {
      clearFieldErrorState(input, "ordersChangeError");
    }

    function clearAllChangeAddressInvalid() {
      var inputs = Object.keys(CHANGE_ADDRESS_FIELD_IDS)
        .map(function (key) {
          return document.getElementById(CHANGE_ADDRESS_FIELD_IDS[key]);
        })
        .concat(
          Object.keys(CHANGE_TRANSFER_FIELD_IDS).map(function (key) {
            return document.getElementById(CHANGE_TRANSFER_FIELD_IDS[key]);
          })
        )
        .filter(Boolean);
      clearFieldErrorState(inputs, "ordersChangeError");
    }

    function validateTransferAttendeeDetailed(attendee) {
      var a = attendee && typeof attendee === "object" ? attendee : {};
      var name = String(a.attendee_name || "").trim();
      var email = String(a.attendee_email || "").trim();
      if (!name) {
        return {
          field: "attendee_name",
          message: tr("orders.changeErrAttendeeName", null, "Please enter the new attendee's name.")
        };
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return {
          field: "attendee_email",
          message: tr(
            "orders.changeErrAttendeeEmail",
            null,
            "Please enter a valid email address for the new attendee."
          )
        };
      }
      return null;
    }

    function submitChangeRequest(payload) {
      var headers = {
        "Content-Type": "application/json",
        Accept: "application/json"
      };
      if (getClaimSessionToken()) headers.Authorization = "Bearer " + getClaimSessionToken();
      return request(CHANGE_REQUEST_ENDPOINT, {
        method: "POST",
        headers: headers,
        body: JSON.stringify(payload)
      });
    }

    var changeDialog = null;
    var activeChangeState = null;
    var inFlightSessions = Object.create(null);

    function isChangeDialogOpen() {
      return !!(
        changeDialog &&
        (changeDialog.open ||
          (typeof changeDialog.hasAttribute === "function" && changeDialog.hasAttribute("open")))
      );
    }

    function ensureChangeDialog() {
      if (changeDialog) return changeDialog;
      var dlg = document.createElement("dialog");
      dlg.id = "ordersChangeDialog";
      dlg.className = "orders-claim-dialog";
      dlg.setAttribute("aria-labelledby", "ordersChangeTitle");
      dlg.setAttribute("aria-modal", "true");

      var header = el("div", "orders-claim-header");
      var titleWrap = el("div", "");
      var title = el(
        "h2",
        "",
        tr("orders.changeDialogTitle", null, "Cancel order or update shipping address")
      );
      title.id = "ordersChangeTitle";
      var subtitle = el("p", "orders-claim-subtitle", "");
      subtitle.id = "ordersChangeSubtitle";
      titleWrap.appendChild(title);
      titleWrap.appendChild(subtitle);

      var closeBtn = el("button", "orders-claim-close", "×");
      closeBtn.type = "button";
      closeBtn.id = "ordersChangeCloseBtn";
      closeBtn.setAttribute(
        "aria-label",
        tr("orders.changeClose", null, "Close pre-fulfillment request dialog")
      );
      closeBtn.addEventListener("click", function () {
        closeChangeRequestDrawer();
      });
      header.appendChild(titleWrap);
      header.appendChild(closeBtn);
      dlg.appendChild(header);

      var body = el("div", "orders-claim-body");
      var form = el("form", "orders-claim-form");
      form.id = "ordersChangeForm";
      form.setAttribute("novalidate", "");

      /* Request type */
      var typeField = el("div", "orders-claim-field");
      typeField.id = "ordersChangeTypeField";
      var typeLabel = el(
        "label",
        "",
        tr("orders.changeTypeLabel", null, "What do you need before your order ships?")
      );
      typeLabel.id = "ordersChangeTypeLabel";
      typeLabel.setAttribute("for", "ordersChangeType");
      var typeSelect = el("select", "");
      typeSelect.id = "ordersChangeType";
      typeSelect.name = "request_type";
      [
        ["transfer_seat", tr("orders.changeOptTransfer", null, "Transfer seat to someone else")],
        ["cancel_order", tr("orders.changeOptCancel", null, "Cancel order")],
        ["edit_address", tr("orders.changeOptAddress", null, "Update shipping address")]
      ].forEach(function (pair) {
        var opt = el("option", "", pair[1]);
        opt.value = pair[0];
        typeSelect.appendChild(opt);
      });
      typeField.appendChild(typeLabel);
      typeField.appendChild(typeSelect);
      form.appendChild(typeField);

      /* Policy note */
      var policyBox = el("div", "orders-claim-policy");
      policyBox.id = "ordersChangePolicyNote";
      policyBox.setAttribute("role", "note");
      policyBox.appendChild(
        el(
          "p",
          "",
          tr(
            "orders.changePolicyNote",
            null,
            "Submitting this request places a hold flag on your unshipped order and alerts our packing desk right away. A real person handles refunds, gift-card balance restoration, and label updates before anything leaves Landrum."
          )
        )
      );
      form.appendChild(policyBox);

      /* New attendee details (only for workshop transfer_seat) */
      var transferFieldset = el("fieldset", "orders-claim-fieldset orders-change-transfer-fields");
      transferFieldset.id = "ordersChangeTransferFields";
      transferFieldset.hidden = true;
      transferFieldset.appendChild(
        el("legend", "", tr("orders.changeTransferLegend", null, "New attendee details"))
      );

      function makeTextField(id, name, labelText, opts) {
        var wrap = el("div", "orders-claim-field");
        var lbl = el("label", "", labelText);
        lbl.setAttribute("for", id);
        var input = el("input", "");
        input.type = (opts && opts.type) || "text";
        input.id = id;
        input.name = name;
        if (opts && opts.autocomplete) input.setAttribute("autocomplete", opts.autocomplete);
        if (opts && opts.maxLength) input.maxLength = opts.maxLength;
        if (opts && opts.placeholder) input.placeholder = opts.placeholder;
        if (opts && opts.required) input.required = true;
        wrap.appendChild(lbl);
        wrap.appendChild(input);
        return { wrap: wrap, input: input };
      }

      var attendeeNameF = makeTextField(
        "ordersChangeAttendeeName",
        "attendee_name",
        tr("orders.changeAttendeeName", null, "New attendee name"),
        { autocomplete: "name", maxLength: 160, placeholder: "Jordan Avery", required: true }
      );
      var attendeeEmailF = makeTextField(
        "ordersChangeAttendeeEmail",
        "attendee_email",
        tr("orders.changeAttendeeEmail", null, "New attendee email"),
        {
          type: "email",
          autocomplete: "email",
          maxLength: 160,
          placeholder: "jordan@example.com",
          required: true
        }
      );
      transferFieldset.appendChild(attendeeNameF.wrap);
      transferFieldset.appendChild(attendeeEmailF.wrap);
      form.appendChild(transferFieldset);

      /* US shipping address fields (only for edit_address) */
      var addrFieldset = el("fieldset", "orders-claim-fieldset orders-change-address-fields");
      addrFieldset.id = "ordersChangeAddressFields";
      addrFieldset.hidden = true;
      addrFieldset.appendChild(
        el("legend", "", tr("orders.changeAddressLegend", null, "Replacement US shipping address"))
      );

      var nameF = makeTextField(
        "ordersChangeAddrName",
        "recipient_name",
        tr("orders.changeAddrName", null, "Recipient name (optional)"),
        { autocomplete: "name", maxLength: 160 }
      );
      var line1F = makeTextField(
        "ordersChangeAddrLine1",
        "line1",
        tr("orders.changeAddrLine1", null, "Street address (required)"),
        { autocomplete: "address-line1", maxLength: 160, required: true }
      );
      var line2F = makeTextField(
        "ordersChangeAddrLine2",
        "line2",
        tr("orders.changeAddrLine2", null, "Apt, suite, or unit (optional)"),
        { autocomplete: "address-line2", maxLength: 160 }
      );
      var cityF = makeTextField(
        "ordersChangeAddrCity",
        "city",
        tr("orders.changeAddrCity", null, "City (required)"),
        { autocomplete: "address-level2", maxLength: 100, required: true }
      );

      var stateWrap = el("div", "orders-claim-field");
      var stateLabel = el("label", "", tr("orders.changeAddrState", null, "State (required)"));
      stateLabel.setAttribute("for", "ordersChangeAddrState");
      var stateSelect = el("select", "");
      stateSelect.id = "ordersChangeAddrState";
      stateSelect.name = "state";
      stateSelect.setAttribute("autocomplete", "address-level1");
      stateSelect.required = true;
      var emptyStateOpt = el(
        "option",
        "",
        tr("orders.changeAddrStateSelect", null, "Select state")
      );
      emptyStateOpt.value = "";
      stateSelect.appendChild(emptyStateOpt);
      US_STATES.forEach(function (pair) {
        var opt = el("option", "", pair[0] + " — " + pair[1]);
        opt.value = pair[0];
        stateSelect.appendChild(opt);
      });
      stateWrap.appendChild(stateLabel);
      stateWrap.appendChild(stateSelect);

      var zipF = makeTextField(
        "ordersChangeAddrZip",
        "postal_code",
        tr("orders.changeAddrZip", null, "ZIP code (required)"),
        { autocomplete: "postal-code", maxLength: 10, placeholder: "29356", required: true }
      );

      addrFieldset.appendChild(nameF.wrap);
      addrFieldset.appendChild(line1F.wrap);
      addrFieldset.appendChild(line2F.wrap);
      var rowGrid = el("div", "orders-change-address-grid");
      rowGrid.appendChild(cityF.wrap);
      rowGrid.appendChild(stateWrap);
      rowGrid.appendChild(zipF.wrap);
      addrFieldset.appendChild(rowGrid);
      form.appendChild(addrFieldset);

      /* Optional notes */
      var notesField = el("div", "orders-claim-field");
      var notesLabel = el("label", "", tr("orders.changeNotesLabel", null, "Notes (optional)"));
      notesLabel.setAttribute("for", "ordersChangeNotes");
      var notesInput = el("textarea", "");
      notesInput.id = "ordersChangeNotes";
      notesInput.name = "notes";
      notesInput.maxLength = 1000;
      notesInput.placeholder = tr(
        "orders.changeNotesPlaceholder",
        null,
        "Anything helpful for our packing desk (for example, wrong scent or missing apartment number)."
      );
      notesField.appendChild(notesLabel);
      notesField.appendChild(notesInput);
      var workshopHelper = el(
        "p",
        "orders-change-workshop-helper",
        tr(
          "orders.changeWorkshopHelper",
          null,
          "Our team will update the workshop roster and email your confirmation reference."
        )
      );
      workshopHelper.id = "ordersChangeWorkshopHelper";
      workshopHelper.hidden = true;
      notesField.appendChild(workshopHelper);
      form.appendChild(notesField);

      /* Quiet inline 24h workshop reminder notice */
      var workshopReminderNote = el("div", "orders-change-workshop-note");
      workshopReminderNote.id = "ordersChangeWorkshopReminderNote";
      workshopReminderNote.hidden = true;
      var svgNs = "http://www.w3.org/2000/svg";
      if (typeof document.createElementNS === "function") {
        var clockSvg = document.createElementNS(svgNs, "svg");
        clockSvg.setAttribute("class", "orders-change-workshop-note-icon");
        clockSvg.setAttribute("viewBox", "0 0 24 24");
        clockSvg.setAttribute("width", "18");
        clockSvg.setAttribute("height", "18");
        clockSvg.setAttribute("fill", "none");
        clockSvg.setAttribute("stroke", "currentColor");
        clockSvg.setAttribute("stroke-width", "1.8");
        clockSvg.setAttribute("stroke-linecap", "round");
        clockSvg.setAttribute("stroke-linejoin", "round");
        clockSvg.setAttribute("aria-hidden", "true");
        var circle = document.createElementNS(svgNs, "circle");
        circle.setAttribute("cx", "12");
        circle.setAttribute("cy", "12");
        circle.setAttribute("r", "9");
        var hands = document.createElementNS(svgNs, "polyline");
        hands.setAttribute("points", "12 7 12 12 15.5 14");
        clockSvg.appendChild(circle);
        clockSvg.appendChild(hands);
        workshopReminderNote.appendChild(clockSvg);
      }
      workshopReminderNote.appendChild(
        el(
          "p",
          "",
          tr(
            "orders.changeWorkshopReminderNote",
            null,
            "A 24-hour reminder email with venue directions is scheduled automatically."
          )
        )
      );
      form.appendChild(workshopReminderNote);

      /* Inline error */
      var errorBox = el("div", "field-error", "");
      errorBox.id = "ordersChangeError";
      errorBox.setAttribute("role", "alert");
      errorBox.hidden = true;
      form.appendChild(errorBox);

      /* Actions */
      var formActions = el("div", "orders-claim-actions");
      var submitBtn = el(
        "button",
        "btn btn-primary",
        tr("orders.changeSubmit", null, "Submit request")
      );
      submitBtn.type = "submit";
      submitBtn.id = "ordersChangeSubmitBtn";
      var cancelBtn = el("button", "btn btn-outline", tr("orders.claimCancel", null, "Cancel"));
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", function () {
        closeChangeRequestDrawer();
      });
      formActions.appendChild(submitBtn);
      formActions.appendChild(cancelBtn);
      form.appendChild(formActions);
      body.appendChild(form);

      /* Success confirmation panel */
      var successBox = el("div", "orders-claim-success");
      successBox.id = "ordersChangeSuccess";
      successBox.setAttribute("role", "status");
      successBox.hidden = true;
      body.appendChild(successBox);

      dlg.appendChild(body);
      document.body.appendChild(dlg);

      dlg.addEventListener("cancel", function () {
        restoreChangeDrawerFocus();
        activeChangeState = null;
      });

      var addressInputs = {
        line1: line1F.input,
        city: cityF.input,
        state: stateSelect,
        postal_code: zipF.input
      };
      var transferInputs = {
        attendee_name: attendeeNameF.input,
        attendee_email: attendeeEmailF.input
      };

      [line1F.input, cityF.input, zipF.input, attendeeNameF.input, attendeeEmailF.input].forEach(
        function (inp) {
          inp.addEventListener("input", function () {
            clearChangeFieldInvalid(inp);
          });
        }
      );
      stateSelect.addEventListener("change", function () {
        clearChangeFieldInvalid(stateSelect);
      });

      function syncAddressVisibility() {
        addrFieldset.hidden = typeSelect.value !== "edit_address";
        transferFieldset.hidden = typeSelect.value !== "transfer_seat";
        clearClaimError(errorBox);
        clearAllChangeAddressInvalid();
      }

      typeSelect.addEventListener("change", syncAddressVisibility);

      form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (!activeChangeState || submitBtn.disabled) return;
        var sessionKey = String(
          (activeChangeState.order && activeChangeState.order.sessionId) || ""
        );
        if (sessionKey && inFlightSessions[sessionKey]) return;
        clearClaimError(errorBox);
        clearAllChangeAddressInvalid();

        var state = activeChangeState;
        var order = state.order;
        var badgesWrap = state.badgesWrap;
        var card = state.card;
        var triggerBtn = state.triggerBtn;
        var requestType = typeSelect.value;

        if (!getClaimSessionToken()) {
          showClaimError(
            errorBox,
            tr(
              "orders.changeNoSession",
              null,
              "Your order session has expired. Request a fresh link on this page or email orders@yallternativeliving.com."
            )
          );
          return;
        }

        var payload = {
          session_id: String(order.sessionId || ""),
          request_type: requestType,
          notes: String(notesInput.value || "").trim()
        };

        if (requestType === "edit_address") {
          var addr = {
            name: String(nameF.input.value || "").trim(),
            line1: String(line1F.input.value || "").trim(),
            line2: String(line2F.input.value || "").trim(),
            city: String(cityF.input.value || "").trim(),
            state: String(stateSelect.value || "").trim(),
            postal_code: String(zipF.input.value || "").trim()
          };
          var addrErr = validateUsShippingAddressDetailed(addr);
          if (addrErr) {
            var invalidInput = addressInputs[addrErr.field];
            showClaimError(errorBox, addrErr.message, { invalidTargets: invalidInput });
            return;
          }
          payload.shipping_address = addr;
        } else if (requestType === "transfer_seat") {
          var transfer = {
            attendee_name: String(attendeeNameF.input.value || "").trim(),
            attendee_email: String(attendeeEmailF.input.value || "").trim()
          };
          var transferErr = validateTransferAttendeeDetailed(transfer);
          if (transferErr) {
            var invalidTransferInput = transferInputs[transferErr.field];
            showClaimError(errorBox, transferErr.message, {
              invalidTargets: invalidTransferInput
            });
            return;
          }
          payload.attendee_name = transfer.attendee_name;
          payload.attendee_email = transfer.attendee_email;
        }

        if (sessionKey) inFlightSessions[sessionKey] = true;
        submitBtn.disabled = true;
        submitBtn.textContent = tr("orders.changeSubmitting", null, "Submitting request…");

        submitChangeRequest(payload).then(
          function (res) {
            if (sessionKey) delete inFlightSessions[sessionKey];
            var isCurrent =
              isChangeDialogOpen() &&
              !!activeChangeState &&
              (activeChangeState === state ||
                (sessionKey &&
                  String((activeChangeState.order && activeChangeState.order.sessionId) || "") ===
                    sessionKey));
            if (isCurrent) {
              submitBtn.disabled = false;
              submitBtn.textContent = tr("orders.changeSubmit", null, "Submit request");
            }
            if (res.status === 201 && res.data && res.data.ok && res.data.reference) {
              var newReq = res.data.changeRequest || {
                id: res.data.reference,
                sessionId: order.sessionId,
                requestType: requestType,
                status: "pending"
              };
              if (!Array.isArray(order.changeRequests)) order.changeRequests = [];
              order.changeRequests.unshift(newReq);
              paintClaimBadges(badgesWrap, order.claims, order.changeRequests);
              refreshGiftCardDeliveriesInCard(card, order);
              markChangeBtnActiveHold(
                triggerBtn,
                res.data.reference,
                shortOrderRef(order.sessionId)
              );
              if (isCurrent) {
                renderChangeSuccess(
                  successBox,
                  form,
                  res.data.reference,
                  requestType,
                  Boolean(res.data.emailed)
                );
              }
              return;
            }
            if (res.status === 409 && res.data && res.data.reference) {
              if (!Array.isArray(order.changeRequests)) order.changeRequests = [];
              var existingRef = String(res.data.reference);
              var alreadyListed = order.changeRequests.some(function (r) {
                return r && String(r.id) === existingRef;
              });
              if (!alreadyListed) {
                order.changeRequests.unshift({
                  id: existingRef,
                  sessionId: order.sessionId,
                  requestType: requestType,
                  status: "pending"
                });
              }
              paintClaimBadges(badgesWrap, order.claims, order.changeRequests);
              refreshGiftCardDeliveriesInCard(card, order);
              markChangeBtnActiveHold(triggerBtn, existingRef, shortOrderRef(order.sessionId));
            }
            if (isCurrent) {
              var msg =
                (res.data && res.data.error) ||
                tr(
                  "orders.changeFailed",
                  null,
                  "We couldn't submit your request right now. Please try again or email orders@yallternativeliving.com."
                );
              showClaimError(errorBox, String(msg));
            }
          },
          function () {
            if (sessionKey) delete inFlightSessions[sessionKey];
            var isCurrent =
              isChangeDialogOpen() &&
              !!activeChangeState &&
              (activeChangeState === state ||
                (sessionKey &&
                  String((activeChangeState.order && activeChangeState.order.sessionId) || "") ===
                    sessionKey));
            if (isCurrent) {
              submitBtn.disabled = false;
              submitBtn.textContent = tr("orders.changeSubmit", null, "Submit request");
              showClaimError(
                errorBox,
                tr(
                  "orders.changeFailed",
                  null,
                  "We couldn't submit your request right now. Please try again or email orders@yallternativeliving.com."
                )
              );
            }
          }
        );
      });

      changeDialog = dlg;
      return dlg;
    }

    function renderChangeSuccess(successBox, form, reference, requestType, emailed) {
      form.hidden = true;
      while (successBox.firstChild) successBox.removeChild(successBox.firstChild);
      var savedHeadline =
        requestType === "cancel_order"
          ? tr("orders.changeSavedCancel", null, "Your cancellation request is on file.")
          : requestType === "transfer_seat"
            ? tr("orders.changeSavedTransfer", null, "Your seat transfer request is on file.")
            : tr("orders.changeSavedAddress", null, "Your address update request is on file.");
      successBox.appendChild(el("p", "", savedHeadline));
      successBox.appendChild(el("p", "orders-claim-success-ref", String(reference)));
      var savedDetail =
        requestType === "transfer_seat"
          ? emailed
            ? tr(
                "orders.changeSavedTransferEmailed",
                null,
                "Our team will update the workshop roster and we emailed this reference to the address on your order."
              )
            : tr(
                "orders.changeSavedTransferNoEmail",
                null,
                "Our team will update the workshop roster. Keep this reference handy while we confirm your transfer."
              )
          : emailed
            ? tr(
                "orders.changeSavedEmailed",
                null,
                "We've placed a hold flag on your order and emailed this reference to the address on your order."
              )
            : tr(
                "orders.changeSavedNoEmail",
                null,
                "We've placed a hold flag on your order. Keep this reference handy while our packing desk reviews it."
              );
      successBox.appendChild(el("p", "muted", savedDetail));
      var actions = el("div", "orders-claim-actions");
      var doneBtn = el("button", "btn btn-primary", tr("orders.claimDone", null, "Done"));
      doneBtn.type = "button";
      doneBtn.addEventListener("click", function () {
        closeChangeRequestDrawer();
      });
      actions.appendChild(doneBtn);
      successBox.appendChild(actions);
      successBox.hidden = false;
      successBox.setAttribute("tabindex", "-1");
      if (typeof successBox.focus === "function") successBox.focus();
    }

    function openChangeRequestDrawer(order, badgesWrap, triggerBtn, card) {
      var dlg = ensureChangeDialog();
      activeChangeState = {
        order: order,
        badgesWrap: badgesWrap,
        triggerBtn: triggerBtn,
        card:
          card ||
          (triggerBtn && triggerBtn.closest
            ? triggerBtn.closest(".orders-card, .order-status-result")
            : null)
      };

      var ref = shortOrderRef(order.sessionId);
      var when = placedOn(order.placedAt);
      var subtitle = document.getElementById("ordersChangeSubtitle");
      if (subtitle) {
        var changeOrderPart = ref
          ? tr("orders.orderNumber", { ref: ref }, "Order #" + ref)
          : "Order";
        var changeDatePart = when
          ? " · " + tr("orders.placedOn", { date: when }, "Placed " + when)
          : "";
        subtitle.textContent = changeOrderPart + changeDatePart;
      }

      var titleEl = document.getElementById("ordersChangeTitle");
      var form = document.getElementById("ordersChangeForm");
      var successBox = document.getElementById("ordersChangeSuccess");
      var typeField = document.getElementById("ordersChangeTypeField");
      var typeLabelEl = document.getElementById("ordersChangeTypeLabel");
      var typeSelect = document.getElementById("ordersChangeType");
      var policyBox = document.getElementById("ordersChangePolicyNote");
      var transferFieldset = document.getElementById("ordersChangeTransferFields");
      var attendeeNameInput = document.getElementById("ordersChangeAttendeeName");
      var attendeeEmailInput = document.getElementById("ordersChangeAttendeeEmail");
      var addrFieldset = document.getElementById("ordersChangeAddressFields");
      var nameInput = document.getElementById("ordersChangeAddrName");
      var line1Input = document.getElementById("ordersChangeAddrLine1");
      var line2Input = document.getElementById("ordersChangeAddrLine2");
      var cityInput = document.getElementById("ordersChangeAddrCity");
      var stateSelect = document.getElementById("ordersChangeAddrState");
      var zipInput = document.getElementById("ordersChangeAddrZip");
      var notesInput = document.getElementById("ordersChangeNotes");
      var workshopHelper = document.getElementById("ordersChangeWorkshopHelper");
      var workshopReminderNote = document.getElementById("ordersChangeWorkshopReminderNote");
      var errorBox = document.getElementById("ordersChangeError");
      var submitBtn = document.getElementById("ordersChangeSubmitBtn");

      var sessionKey = String(order.sessionId || "");
      var isPending = !!(sessionKey && inFlightSessions[sessionKey]);
      if (submitBtn) {
        submitBtn.disabled = isPending;
        submitBtn.textContent = isPending
          ? tr("orders.changeSubmitting", null, "Submitting request…")
          : tr("orders.changeSubmit", null, "Submit request");
      }

      var changeMeta = getChangeActionMeta(order, ref);
      var isWorkshop = !!changeMeta.isWorkshop;
      var hasTransfer = !!changeMeta.hasTransfer;
      var transferOnly = !!changeMeta.transferOnly;
      var cancelOnly = !!changeMeta.cancelOnly;
      var editAddressOnly = !!changeMeta.editAddressOnly;
      if (titleEl) titleEl.textContent = changeMeta.dialogTitle;
      if (typeLabelEl) {
        typeLabelEl.textContent = isWorkshop
          ? tr("orders.changeTypeLabelWorkshop", null, "What would you like to do?")
          : tr("orders.changeTypeLabel", null, "What do you need before your order ships?");
      }
      if (typeField) typeField.hidden = cancelOnly || editAddressOnly || transferOnly;

      form.hidden = false;
      successBox.hidden = true;
      var transferOpt = typeSelect.querySelector('option[value="transfer_seat"]');
      var cancelOpt = typeSelect.querySelector('option[value="cancel_order"]');
      var editAddrOpt = typeSelect.querySelector('option[value="edit_address"]');
      var allowCancel = changeMeta.actions.indexOf("cancel_order") !== -1;
      var allowEditAddr = changeMeta.actions.indexOf("edit_address") !== -1;
      if (transferOpt) {
        transferOpt.hidden = !hasTransfer;
        transferOpt.disabled = !hasTransfer;
      }
      if (cancelOpt) {
        cancelOpt.hidden = !allowCancel;
        cancelOpt.disabled = !allowCancel;
      }
      if (editAddrOpt) {
        editAddrOpt.hidden = !allowEditAddr;
        editAddrOpt.disabled = !allowEditAddr;
      }
      if (policyBox) policyBox.hidden = isWorkshop;
      if (workshopHelper) workshopHelper.hidden = !isWorkshop;
      if (workshopReminderNote) workshopReminderNote.hidden = !isWorkshop;

      typeSelect.value = hasTransfer
        ? "transfer_seat"
        : editAddressOnly
          ? "edit_address"
          : "cancel_order";
      if (transferFieldset) transferFieldset.hidden = !hasTransfer;
      addrFieldset.hidden = !editAddressOnly;
      if (attendeeNameInput) attendeeNameInput.value = "";
      if (attendeeEmailInput) attendeeEmailInput.value = "";
      nameInput.value = "";
      line1Input.value = "";
      line2Input.value = "";
      cityInput.value = "";
      stateSelect.value = "";
      zipInput.value = "";
      notesInput.value = "";
      notesInput.placeholder = isWorkshop
        ? ""
        : tr(
            "orders.changeNotesPlaceholder",
            null,
            "Anything helpful for our packing desk (for example, wrong scent or missing apartment number)."
          );
      clearClaimError(errorBox);
      clearAllChangeAddressInvalid();

      if (!dlg.open) {
        if (typeof dlg.showModal === "function") {
          dlg.showModal();
        } else {
          dlg.setAttribute("open", "");
        }
      }
      if (transferOnly && attendeeNameInput) {
        attendeeNameInput.focus();
      } else if (cancelOnly) {
        notesInput.focus();
      } else if (editAddressOnly) {
        nameInput.focus();
      } else {
        typeSelect.focus();
      }
    }

    function restoreChangeDrawerFocus() {
      if (!activeChangeState) return;
      var trigger = activeChangeState.triggerBtn;
      if (trigger && !trigger.disabled && typeof trigger.focus === "function") {
        trigger.focus();
        return;
      }
      var fallback = activeChangeState.badgesWrap;
      if (!fallback || fallback.hidden) {
        fallback =
          activeChangeState.card ||
          (trigger && trigger.closest
            ? trigger.closest(".orders-card, .order-status-result")
            : null);
      }
      if (fallback && typeof fallback.focus === "function") {
        if (!fallback.hasAttribute("tabindex")) fallback.setAttribute("tabindex", "-1");
        fallback.focus();
      }
    }

    function closeChangeRequestDrawer() {
      if (!changeDialog) return;
      if (typeof changeDialog.close === "function" && changeDialog.open) {
        changeDialog.close();
      } else {
        changeDialog.removeAttribute("open");
      }
      restoreChangeDrawerFocus();
      activeChangeState = null;
    }

    return {
      openChangeRequestDrawer: openChangeRequestDrawer,
      closeChangeRequestDrawer: closeChangeRequestDrawer,
      validateUsShippingAddressDetailed: validateUsShippingAddressDetailed,
      validateUsShippingAddress: validateUsShippingAddress
    };
  }

  var api = { create: create };
  if (root) root.YL_ORDERS_CHANGE_REQUEST = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
