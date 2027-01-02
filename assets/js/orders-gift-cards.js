/* global module */
/**
 * @fileoverview On-demand gift-card delivery management UI for orders.html.
 * Loaded lazily by assets/js/orders.js only when an order includes
 * giftCardDeliveries.
 *
 * SECURITY INVARIANT: Never uses innerHTML; all strings are written via
 * textContent and DOM nodes are constructed via el()/createElement().
 */
(function (root) {
  "use strict";

  var GIFT_CARD_RESEND_ENDPOINT = "/api/orders/gift-card-resend";
  var GIFT_CARD_UPDATE_ENDPOINT = "/api/orders/gift-card-update";

  function create(ctx) {
    var el = ctx.el;
    var label = ctx.label;
    var tr = ctx.tr;
    var inSpanish = ctx.inSpanish;
    var request = ctx.request;
    var utils = ctx.utils;
    var money = ctx.api.money;
    var placedOn = ctx.placedOn;
    var getClaimSessionToken = ctx.token;
    var getA11y = ctx.a11y;
    var focusControl = ctx.focus;
    var gcUi = ctx.gcUi || null;

    function formatDeliverOnDate(iso) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "").trim());
      if (!m) return String(iso || "");
      try {
        var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
        return d.toLocaleDateString(inSpanish() ? "es" : undefined, {
          timeZone: "UTC",
          month: "short",
          day: "numeric",
          year: "numeric"
        });
      } catch {
        return String(iso || "");
      }
    }

    function submitGiftCardResend(sessionId, unitKey, opts) {
      var headers = { Accept: "application/json", "Content-Type": "application/json" };
      if (getClaimSessionToken()) headers.Authorization = "Bearer " + getClaimSessionToken();
      var payload = { session_id: sessionId, unit_key: unitKey };
      if (opts && opts.confirmEarlySend) payload.confirm_early_send = true;
      return request(GIFT_CARD_RESEND_ENDPOINT, {
        method: "POST",
        headers: headers,
        body: JSON.stringify(payload)
      });
    }

    function submitGiftCardUpdate(sessionId, unitKey, fields) {
      var headers = { Accept: "application/json", "Content-Type": "application/json" };
      if (getClaimSessionToken()) headers.Authorization = "Bearer " + getClaimSessionToken();
      var payload = {
        session_id: sessionId,
        unit_key: unitKey,
        recipient_email: fields.recipientEmail,
        deliver_on: fields.deliverOn,
        personal_message: fields.personalMessage
      };
      return request(GIFT_CARD_UPDATE_ENDPOINT, {
        method: "POST",
        headers: headers,
        body: JSON.stringify(payload)
      });
    }

    function giftCardDateBounds() {
      var min =
        typeof utils.todayInEastern === "function"
          ? utils.todayInEastern()
          : new Date().toISOString().slice(0, 10);
      var disp = typeof window !== "undefined" ? window.YL_DISPATCH : null;
      if (disp && typeof disp.giftDeliverBounds === "function") {
        return disp.giftDeliverBounds(min);
      }
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(min);
      var max = min;
      if (m) {
        var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 365));
        max = d.toISOString().slice(0, 10);
      }
      return { min: min, max: max };
    }

    function validateGiftCardEditFields(recipientEmail, deliverOn, personalMessage, bounds) {
      var email = String(recipientEmail || "").trim();
      if (
        !email ||
        email.length > 254 ||
        !/^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/.test(email)
      ) {
        return {
          field: "email",
          error: tr(
            "orders.giftEditBadEmail",
            null,
            "Please enter a valid email address for your gift card recipient."
          )
        };
      }
      var date = String(deliverOn || "").trim();
      if (date) {
        var dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
        var parsedCal = dm
          ? new Date(Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3])))
          : null;
        if (
          !dm ||
          !parsedCal ||
          parsedCal.getUTCFullYear() !== Number(dm[1]) ||
          parsedCal.getUTCMonth() + 1 !== Number(dm[2]) ||
          parsedCal.getUTCDate() !== Number(dm[3])
        ) {
          return {
            field: "date",
            error: tr(
              "orders.giftEditBadDate",
              null,
              "Please enter a valid send date (YYYY-MM-DD)."
            )
          };
        }
        if (bounds && bounds.min && date < bounds.min) {
          return {
            field: "date",
            error: tr("orders.giftEditPastDate", null, "Send date cannot be in the past.")
          };
        }
        if (bounds && bounds.max && date > bounds.max) {
          return {
            field: "date",
            error: tr(
              "orders.giftEditMaxDate",
              null,
              "Gift cards can be scheduled up to 365 days in advance."
            )
          };
        }
      }
      var msg = String(personalMessage || "").trim();
      if (msg.length > 500) {
        return {
          field: "message",
          error: tr(
            "orders.giftEditLongMsg",
            null,
            "Personal message must be 500 characters or fewer."
          )
        };
      }
      return null;
    }

    function hasPendingCancelChangeRequest(order) {
      var list = order && Array.isArray(order.changeRequests) ? order.changeRequests : [];
      for (var i = 0; i < list.length; i++) {
        var r = list[i];
        if (!r) continue;
        if (
          String(r.requestType || r.request_type || "").toLowerCase() === "cancel_order" &&
          String(r.status || "").toLowerCase() === "pending"
        ) {
          return true;
        }
      }
      return false;
    }

    function resolveGiftCardEligibility(order, state) {
      var s = state || {};
      var status = String(s.status || "scheduled").toLowerCase();
      var orderStatus = String((order && order.status) || "").toLowerCase();
      var resendCount = Number(s.resendCount) || 0;
      var maxResends = Number(s.maxResends) || 5;

      if (status === "cancelled" || orderStatus === "cancelled" || orderStatus === "canceled") {
        return { canAct: false, blockedReason: "cancelled", requiresConfirmation: false };
      }
      if (orderStatus === "refunded") {
        return { canAct: false, blockedReason: "order_refunded", requiresConfirmation: false };
      }
      if (orderStatus === "disputed" || orderStatus === "disputed_lost") {
        return { canAct: false, blockedReason: "order_disputed", requiresConfirmation: false };
      }
      if (hasPendingCancelChangeRequest(order)) {
        return { canAct: false, blockedReason: "pending_cancel", requiresConfirmation: false };
      }
      if (s.canAct === false) {
        return {
          canAct: false,
          blockedReason: String(s.blockedReason || "blocked"),
          requiresConfirmation: false
        };
      }
      if (status === "sent" && resendCount >= maxResends) {
        return {
          canAct: false,
          blockedReason: "resend_limit_reached",
          requiresConfirmation: false
        };
      }
      if (s.requiresConfirmation === true || status === "scheduled") {
        return { canAct: true, blockedReason: null, requiresConfirmation: true };
      }
      return { canAct: true, blockedReason: null, requiresConfirmation: false };
    }

    function giftCardBlockExplanation(blockedReason) {
      if (blockedReason === "cancelled") {
        return tr(
          "orders.giftCancelledNote",
          null,
          "This gift card delivery was cancelled and cannot be resent."
        );
      }
      if (blockedReason === "order_refunded") {
        return tr(
          "orders.giftBlockedRefunded",
          null,
          "Gift cards on a refunded order cannot be sent or resent."
        );
      }
      if (blockedReason === "order_disputed") {
        return tr(
          "orders.giftBlockedDisputed",
          null,
          "Gift cards on an order under review cannot be sent or resent."
        );
      }
      if (blockedReason === "pending_cancel") {
        return tr(
          "orders.giftBlockedPendingCancel",
          null,
          "Sending is paused while your cancellation request is pending."
        );
      }
      return "";
    }

    function renderGiftCardDeliveries(order) {
      var wrap = el("div", "orders-gift-cards");
      wrap.appendChild(
        el(
          "h3",
          "orders-gift-cards-heading",
          tr("orders.giftCardsHeading", null, "Gift card delivery")
        )
      );

      var rowRefreshers = [];

      for (var i = 0; i < order.giftCardDeliveries.length; i++) {
        (function (initialCard, cardIndex) {
          var cardData = initialCard || {};
          var confirmOpen = false;
          var editOpen = false;
          var editSaving = false;
          var sending = false;
          var row = el("div", "orders-gift-card-row");
          row.setAttribute("data-unit-key", String(cardData.unitKey || ""));

          var info = el("div", "orders-gift-card-info");
          var amt = money(cardData.amountCents, order.currency);
          var titleEl = el("p", "orders-gift-card-title", "");
          info.appendChild(titleEl);

          var actionsWrap = el("div", "orders-gift-card-actions");
          var gcRowUi =
            gcUi && gcUi.initRow
              ? gcUi.initRow(info, actionsWrap, order, cardData, cardIndex)
              : null;

          var statusRow = el("div", "orders-gift-card-meta");
          var badge = el("span", "orders-gift-status", "");
          var resendMeta = el("span", "orders-gift-resend-meta", "");
          statusRow.appendChild(badge);
          statusRow.appendChild(resendMeta);
          info.appendChild(statusRow);

          var blockNote = el("p", "orders-gift-block-note", "");
          blockNote.hidden = true;
          info.appendChild(blockNote);

          var feedback = el("p", "orders-gift-feedback", "");
          feedback.setAttribute("role", "status");
          feedback.setAttribute("tabindex", "-1");
          feedback.hidden = true;
          info.appendChild(feedback);

          var editBtn = el(
            "button",
            "btn btn-outline btn-sm orders-gift-edit-btn",
            tr("orders.giftEditDetails", null, "Edit details")
          );
          editBtn.type = "button";
          editBtn.setAttribute("data-session-id", String(order.sessionId || ""));
          editBtn.setAttribute("data-unit-key", String(cardData.unitKey || ""));
          editBtn.setAttribute("aria-expanded", "false");

          var actionBtn = el("button", "btn btn-outline btn-sm orders-gift-resend-btn", "");
          actionBtn.type = "button";
          actionBtn.setAttribute("data-session-id", String(order.sessionId || ""));
          actionBtn.setAttribute("data-unit-key", String(cardData.unitKey || ""));
          actionsWrap.appendChild(editBtn);
          actionsWrap.appendChild(actionBtn);

          var fieldPrefix =
            "gc-edit-" +
            String(order.sessionId || "o").replace(/[^A-Za-z0-9_-]/g, "") +
            "-" +
            String(cardData.unitKey || cardIndex).replace(/[^A-Za-z0-9_-]/g, "");

          var editForm = el("form", "orders-gift-edit-form");
          editForm.setAttribute("novalidate", "");
          editForm.hidden = true;

          var editGrid = el("div", "orders-gift-edit-grid");

          var emailField = el("div", "orders-gift-edit-field");
          var emailLabel = el(
            "label",
            "orders-gift-edit-label",
            tr("orders.giftEditEmailLabel", null, "Recipient email")
          );
          emailLabel.setAttribute("for", fieldPrefix + "-email");
          var emailInput = el("input", "orders-gift-edit-input");
          emailInput.type = "email";
          emailInput.id = fieldPrefix + "-email";
          emailInput.name = "recipient_email";
          emailInput.required = true;
          emailInput.autocomplete = "email";
          emailField.appendChild(emailLabel);
          emailField.appendChild(emailInput);

          var dateField = el("div", "orders-gift-edit-field");
          var dateLabel = el(
            "label",
            "orders-gift-edit-label",
            tr("orders.giftEditDateLabel", null, "Delivery date")
          );
          dateLabel.setAttribute("for", fieldPrefix + "-date");
          var dateInput = el("input", "orders-gift-edit-input");
          dateInput.type = "date";
          dateInput.id = fieldPrefix + "-date";
          dateInput.name = "deliver_on";
          dateField.appendChild(dateLabel);
          dateField.appendChild(dateInput);

          editGrid.appendChild(emailField);
          editGrid.appendChild(dateField);

          var msgField = el("div", "orders-gift-edit-field");
          var msgLabel = el(
            "label",
            "orders-gift-edit-label",
            tr("orders.giftEditMessageLabel", null, "Personal message")
          );
          msgLabel.setAttribute("for", fieldPrefix + "-msg");
          var msgInput = el("textarea", "orders-gift-edit-textarea");
          msgInput.id = fieldPrefix + "-msg";
          msgInput.name = "personal_message";
          msgInput.rows = 2;
          msgInput.maxLength = 500;
          msgField.appendChild(msgLabel);
          msgField.appendChild(msgInput);

          var editError = el("p", "orders-gift-edit-error", "");
          editError.setAttribute("role", "alert");
          editError.hidden = true;

          var editActions = el("div", "orders-gift-edit-actions");
          var saveEditBtn = el(
            "button",
            "btn btn-primary btn-sm orders-gift-edit-save",
            tr("orders.giftEditSave", null, "Save changes")
          );
          saveEditBtn.type = "submit";
          var cancelEditBtn = el(
            "button",
            "btn btn-outline btn-sm orders-gift-edit-cancel",
            tr("orders.giftEditCancel", null, "Cancel")
          );
          cancelEditBtn.type = "button";
          editActions.appendChild(saveEditBtn);
          editActions.appendChild(cancelEditBtn);

          editForm.appendChild(editGrid);
          editForm.appendChild(msgField);
          editForm.appendChild(editError);
          editForm.appendChild(editActions);

          var confirmStrip = el("div", "orders-gift-confirm");
          confirmStrip.setAttribute("role", "region");
          label(
            confirmStrip,
            tr("orders.giftConfirmRegionAria", null, "Confirm early gift card delivery")
          );
          confirmStrip.hidden = true;

          var confirmText = el("p", "orders-gift-confirm-text", "");
          var confirmActions = el("div", "orders-gift-confirm-actions");
          var confirmSendBtn = el(
            "button",
            "btn btn-primary btn-sm orders-gift-confirm-send",
            tr("orders.giftConfirmSendNow", null, "Confirm send now")
          );
          confirmSendBtn.type = "button";
          var keepScheduledBtn = el(
            "button",
            "btn btn-outline btn-sm orders-gift-confirm-keep",
            tr("orders.giftKeepScheduled", null, "Keep scheduled")
          );
          keepScheduledBtn.type = "button";
          confirmActions.appendChild(confirmSendBtn);
          confirmActions.appendChild(keepScheduledBtn);
          confirmStrip.appendChild(confirmText);
          confirmStrip.appendChild(confirmActions);

          function clearEditInvalid() {
            emailInput.removeAttribute("aria-invalid");
            dateInput.removeAttribute("aria-invalid");
            msgInput.removeAttribute("aria-invalid");
          }

          function closeEdit(restoreFocus) {
            if (editSaving) return;
            editOpen = false;
            editForm.hidden = true;
            editError.hidden = true;
            editError.textContent = "";
            clearEditInvalid();
            editBtn.classList.remove("is-active");
            editBtn.setAttribute("aria-expanded", "false");
            saveEditBtn.disabled = false;
            cancelEditBtn.disabled = false;
            saveEditBtn.textContent = tr("orders.giftEditSave", null, "Save changes");
            if (restoreFocus && !editBtn.hidden && !editBtn.disabled) {
              focusControl(editBtn);
            }
          }

          function openEdit(state) {
            if (sending || editSaving) return;
            if (confirmOpen) closeConfirm(false);
            var bounds = giftCardDateBounds();
            emailInput.value = String(state.recipientEmail || "");
            dateInput.min = bounds.min;
            dateInput.max = bounds.max;
            var prefillDate = String(state.deliverOn || "").trim();
            dateInput.value = prefillDate && prefillDate >= bounds.min ? prefillDate : "";
            msgInput.value = String(state.personalMessage || "");
            editError.hidden = true;
            editError.textContent = "";
            feedback.hidden = true;
            feedback.className = "orders-gift-feedback";
            editOpen = true;
            editBtn.classList.add("is-active");
            editBtn.setAttribute("aria-expanded", "true");
            saveEditBtn.disabled = false;
            cancelEditBtn.disabled = false;
            saveEditBtn.textContent = tr("orders.giftEditSave", null, "Save changes");
            editForm.hidden = false;
            focusControl(emailInput);
          }

          function closeConfirm(restoreFocus) {
            confirmOpen = false;
            confirmStrip.hidden = true;
            confirmSendBtn.disabled = false;
            keepScheduledBtn.disabled = false;
            confirmSendBtn.textContent = tr("orders.giftConfirmSendNow", null, "Confirm send now");
            actionBtn.removeAttribute("aria-expanded");
            if (!actionBtn.disabled) {
              actionBtn.hidden = false;
            }
            if (restoreFocus && !actionBtn.hidden && !actionBtn.disabled) {
              focusControl(actionBtn);
            }
          }

          function openConfirm(state) {
            if (sending || editSaving) return;
            if (editOpen) closeEdit(false);
            var email = String(state.recipientEmail || "");
            var schedLabel = state.deliverOn
              ? formatDeliverOnDate(state.deliverOn)
              : placedOn(state.deliverAt);
            confirmText.textContent = schedLabel
              ? tr(
                  "orders.giftConfirmEarlyPromptDate",
                  { email: email, date: schedLabel },
                  "Send now to " + email + " instead of " + schedLabel + "?"
                )
              : tr(
                  "orders.giftConfirmEarlyPrompt",
                  { email: email },
                  "Send this scheduled gift card now to " + email + "?"
                );
            confirmOpen = true;
            feedback.hidden = true;
            feedback.className = "orders-gift-feedback";
            actionBtn.hidden = true;
            actionBtn.setAttribute("aria-expanded", "true");
            confirmSendBtn.disabled = false;
            keepScheduledBtn.disabled = false;
            confirmSendBtn.textContent = tr("orders.giftConfirmSendNow", null, "Confirm send now");
            confirmStrip.hidden = false;
            focusControl(keepScheduledBtn);
          }

          function paintState(state) {
            var status = String(state.status || "scheduled").toLowerCase();
            var maxResends = Number(state.maxResends) || 5;
            var resendCount = Number(state.resendCount) || 0;
            var eligibility = resolveGiftCardEligibility(order, state);
            var canEdit = eligibility.canAct && (status === "scheduled" || status === "failed");
            var isOrderBlock =
              eligibility.blockedReason === "order_refunded" ||
              eligibility.blockedReason === "order_disputed" ||
              eligibility.blockedReason === "pending_cancel";

            titleEl.textContent = amt
              ? tr(
                  "orders.giftCardRecipient",
                  { amount: amt, email: state.recipientEmail || "" },
                  amt + " gift card · " + (state.recipientEmail || "")
                )
              : String(state.recipientEmail || "");

            if (gcRowUi) gcRowUi.paint(state, status);

            var busy = sending || editSaving;
            if (!canEdit) {
              if (editOpen && !editSaving) closeEdit(false);
              editBtn.hidden = true;
              editBtn.disabled = true;
            } else {
              editBtn.hidden = false;
              editBtn.disabled = busy;
              label(
                editBtn,
                tr(
                  "orders.giftEditDetailsAria",
                  { email: state.recipientEmail || "" },
                  "Edit details for gift card to " + (state.recipientEmail || "")
                )
              );
            }

            if (status === "cancelled") {
              badge.className = "orders-gift-status is-cancelled";
              badge.textContent = tr("orders.giftCancelled", null, "Cancelled");
            } else if (isOrderBlock) {
              badge.className = "orders-gift-status is-paused";
              badge.textContent = tr("orders.giftPaused", null, "Delivery paused");
            } else if (status === "scheduled") {
              badge.className = "orders-gift-status is-scheduled";
              var schedLabel = state.deliverOn
                ? formatDeliverOnDate(state.deliverOn)
                : placedOn(state.deliverAt);
              badge.textContent = schedLabel
                ? tr("orders.giftScheduledFor", { date: schedLabel }, "Scheduled for " + schedLabel)
                : tr("orders.giftScheduled", null, "Scheduled");
            } else if (status === "failed") {
              badge.className = "orders-gift-status is-failed";
              badge.textContent = tr("orders.giftFailed", null, "Delivery issue");
            } else {
              badge.className = "orders-gift-status is-sent";
              var sentLabel = state.sentAt ? placedOn(state.sentAt) : "";
              badge.textContent = sentLabel
                ? tr("orders.giftSentOn", { date: sentLabel }, "Sent " + sentLabel)
                : tr("orders.giftSent", null, "Sent");
            }

            var explanation = giftCardBlockExplanation(eligibility.blockedReason);
            if (explanation) {
              blockNote.textContent = explanation;
              blockNote.hidden = false;
            } else {
              blockNote.textContent = "";
              blockNote.hidden = true;
            }

            if (!eligibility.canAct) {
              if (confirmOpen) closeConfirm(false);
              if (eligibility.blockedReason === "resend_limit_reached") {
                actionBtn.hidden = false;
                actionBtn.disabled = true;
                actionBtn.textContent = tr("orders.giftResendLimit", null, "Resend limit reached");
                label(
                  actionBtn,
                  tr(
                    "orders.giftResendLimitAria",
                    { email: state.recipientEmail || "" },
                    "Resend limit reached for " + (state.recipientEmail || "")
                  )
                );
              } else {
                actionBtn.hidden = true;
                actionBtn.disabled = true;
              }
            } else if (status === "scheduled") {
              actionBtn.disabled = busy;
              actionBtn.hidden = confirmOpen;
              actionBtn.textContent = tr("orders.giftSendNow", null, "Send now");
              label(
                actionBtn,
                tr(
                  "orders.giftSendNowAria",
                  { email: state.recipientEmail || "" },
                  "Send now: gift card to " + (state.recipientEmail || "")
                )
              );
            } else {
              if (confirmOpen) closeConfirm(false);
              actionBtn.hidden = false;
              actionBtn.disabled = busy;
              actionBtn.textContent = tr("orders.giftResend", null, "Resend gift card");
              label(
                actionBtn,
                tr(
                  "orders.giftResendAria",
                  { email: state.recipientEmail || "" },
                  "Resend gift card to " + (state.recipientEmail || "")
                )
              );
            }

            if (resendCount > 0) {
              var lastLabel = state.lastResentAt ? placedOn(state.lastResentAt) : "";
              resendMeta.textContent = lastLabel
                ? tr(
                    "orders.giftResentCountDate",
                    { count: resendCount, max: maxResends, date: lastLabel },
                    "Resent " + resendCount + "/" + maxResends + " · last " + lastLabel
                  )
                : tr(
                    "orders.giftResentCount",
                    { count: resendCount, max: maxResends },
                    "Resent " + resendCount + "/" + maxResends
                  );
              resendMeta.hidden = false;
            } else {
              resendMeta.textContent = "";
              resendMeta.hidden = true;
            }
          }

          function focusAfterSend() {
            var candidates =
              !actionBtn.hidden && !actionBtn.disabled ? [actionBtn, feedback] : [feedback];
            var a11y = getA11y();
            if (a11y && typeof a11y.focusFallback === "function") {
              return a11y.focusFallback(candidates, { allowProgrammatic: true });
            }
            if (!actionBtn.hidden && !actionBtn.disabled) {
              return focusControl(actionBtn);
            }
            if (!feedback.hidden) {
              return focusControl(feedback);
            }
            return false;
          }

          function performSend(confirmEarlySend) {
            if (sending || editSaving) return;
            sending = true;
            editBtn.disabled = true;
            actionBtn.disabled = true;
            if (confirmEarlySend) {
              confirmSendBtn.disabled = true;
              keepScheduledBtn.disabled = true;
              confirmSendBtn.textContent = tr("orders.giftSending", null, "Sending...");
            } else {
              actionBtn.textContent = tr("orders.giftSending", null, "Sending...");
            }
            feedback.hidden = true;
            feedback.className = "orders-gift-feedback";

            submitGiftCardResend(order.sessionId, cardData.unitKey, {
              confirmEarlySend: Boolean(confirmEarlySend)
            })
              .then(function (res) {
                sending = false;
                var okStatus = res && res.status >= 200 && res.status < 300;
                if (okStatus && res.data && res.data.ok) {
                  if (res.data.delivery) {
                    cardData = Object.assign({}, cardData, res.data.delivery);
                    order.giftCardDeliveries[cardIndex] = cardData;
                  }
                  closeConfirm(false);
                  paintState(cardData);
                  feedback.textContent =
                    res.data.action === "sent_now"
                      ? tr(
                          "orders.giftSentNowConfirm",
                          { email: cardData.recipientEmail || "" },
                          "Gift card sent to " + (cardData.recipientEmail || "") + "."
                        )
                      : tr(
                          "orders.giftResentConfirm",
                          { email: cardData.recipientEmail || "" },
                          "Gift card resent to " + (cardData.recipientEmail || "") + "."
                        );
                  feedback.className = "orders-gift-feedback is-ok";
                  feedback.hidden = false;
                  focusAfterSend();
                  return;
                }
                if (res && res.data && res.data.delivery) {
                  cardData = res.data.delivery;
                  order.giftCardDeliveries[cardIndex] = cardData;
                }
                closeConfirm(false);
                paintState(cardData);
                var errMsg =
                  (res && res.data && res.data.error) ||
                  tr(
                    "orders.giftResendFailed",
                    null,
                    "We couldn't resend that gift card right now. Please try again in a moment."
                  );
                feedback.textContent = errMsg;
                feedback.className = "orders-gift-feedback is-error";
                feedback.hidden = false;
                focusAfterSend();
              })
              .catch(function () {
                sending = false;
                closeConfirm(false);
                paintState(cardData);
                feedback.textContent = tr(
                  "orders.giftResendFailed",
                  null,
                  "We couldn't resend that gift card right now. Please try again in a moment."
                );
                feedback.className = "orders-gift-feedback is-error";
                feedback.hidden = false;
                focusAfterSend();
              });
          }

          paintState(cardData);

          editBtn.addEventListener("click", function () {
            if (editBtn.disabled || sending || editSaving) return;
            if (editOpen) {
              closeEdit(true);
            } else {
              openEdit(cardData);
            }
          });

          cancelEditBtn.addEventListener("click", function () {
            if (editSaving) return;
            closeEdit(true);
          });

          editForm.addEventListener("keydown", function (ev) {
            if (ev.key === "Escape" && !editSaving) {
              ev.preventDefault();
              closeEdit(true);
            }
          });

          editForm.addEventListener("submit", function (ev) {
            ev.preventDefault();
            if (editSaving || sending) return;
            var nextEmail = String(emailInput.value || "").trim();
            var nextDate = String(dateInput.value || "").trim();
            var nextMsg = String(msgInput.value || "").trim();
            var bounds = giftCardDateBounds();
            clearEditInvalid();
            var validation = validateGiftCardEditFields(nextEmail, nextDate, nextMsg, bounds);
            if (validation) {
              editError.textContent = validation.error;
              editError.hidden = false;
              var badField =
                validation.field === "email"
                  ? emailInput
                  : validation.field === "date"
                    ? dateInput
                    : msgInput;
              badField.setAttribute("aria-invalid", "true");
              focusControl(badField);
              return;
            }

            editSaving = true;
            editError.hidden = true;
            editError.textContent = "";
            editBtn.disabled = true;
            actionBtn.disabled = true;
            saveEditBtn.disabled = true;
            cancelEditBtn.disabled = true;
            saveEditBtn.textContent = tr("orders.giftEditSaving", null, "Saving...");

            submitGiftCardUpdate(order.sessionId, cardData.unitKey, {
              recipientEmail: nextEmail,
              deliverOn: nextDate,
              personalMessage: nextMsg
            })
              .then(function (res) {
                editSaving = false;
                var okStatus = res && res.status >= 200 && res.status < 300;
                if (okStatus && res.data && res.data.ok) {
                  if (res.data.delivery) {
                    cardData = Object.assign({}, cardData, res.data.delivery);
                    order.giftCardDeliveries[cardIndex] = cardData;
                  }
                  closeEdit(false);
                  paintState(cardData);
                  feedback.textContent = tr(
                    "orders.giftEditSaved",
                    { email: cardData.recipientEmail || nextEmail },
                    "Gift card details updated for " + (cardData.recipientEmail || nextEmail) + "."
                  );
                  feedback.className = "orders-gift-feedback is-ok";
                  feedback.hidden = false;
                  focusControl(!editBtn.hidden && !editBtn.disabled ? editBtn : feedback);
                  return;
                }
                if (res && res.data && res.data.delivery) {
                  cardData = res.data.delivery;
                  order.giftCardDeliveries[cardIndex] = cardData;
                }
                saveEditBtn.disabled = false;
                cancelEditBtn.disabled = false;
                saveEditBtn.textContent = tr("orders.giftEditSave", null, "Save changes");
                var errMsg =
                  (res && res.data && res.data.error) ||
                  tr(
                    "orders.giftEditFailed",
                    null,
                    "We couldn't save those gift card changes right now. Please try again."
                  );
                if (res && res.status === 409) {
                  closeEdit(false);
                  paintState(cardData);
                  feedback.textContent = errMsg;
                  feedback.className = "orders-gift-feedback is-error";
                  feedback.hidden = false;
                  focusControl(feedback);
                } else {
                  paintState(cardData);
                  editError.textContent = errMsg;
                  editError.hidden = false;
                  focusControl(emailInput);
                }
              })
              .catch(function () {
                editSaving = false;
                saveEditBtn.disabled = false;
                cancelEditBtn.disabled = false;
                saveEditBtn.textContent = tr("orders.giftEditSave", null, "Save changes");
                paintState(cardData);
                editError.textContent = tr(
                  "orders.giftEditFailed",
                  null,
                  "We couldn't save those gift card changes right now. Please try again."
                );
                editError.hidden = false;
                focusControl(saveEditBtn);
              });
          });

          actionBtn.addEventListener("click", function () {
            if (actionBtn.disabled || sending || editSaving) return;
            var eligibility = resolveGiftCardEligibility(order, cardData);
            if (!eligibility.canAct) {
              paintState(cardData);
              return;
            }
            if (eligibility.requiresConfirmation) {
              openConfirm(cardData);
              return;
            }
            performSend(false);
          });

          keepScheduledBtn.addEventListener("click", function () {
            if (sending) return;
            closeConfirm(true);
          });

          confirmSendBtn.addEventListener("click", function () {
            if (confirmSendBtn.disabled || sending || editSaving) return;
            performSend(true);
          });

          confirmStrip.addEventListener("keydown", function (ev) {
            if (ev.key === "Escape" && !sending) {
              ev.preventDefault();
              closeConfirm(true);
            }
          });

          rowRefreshers.push(function () {
            if (hasPendingCancelChangeRequest(order) && cardData.status !== "cancelled") {
              cardData = Object.assign({}, cardData, {
                canAct: false,
                blockedReason: "pending_cancel",
                requiresConfirmation: false
              });
              order.giftCardDeliveries[cardIndex] = cardData;
            }
            paintState(cardData);
          });

          row.appendChild(info);
          row.appendChild(actionsWrap);
          if (gcRowUi && gcRowUi.histList) row.appendChild(gcRowUi.histList);
          row.appendChild(editForm);
          row.appendChild(confirmStrip);
          wrap.appendChild(row);
        })(order.giftCardDeliveries[i], i);
      }

      wrap._refreshGiftCards = function () {
        for (var r = 0; r < rowRefreshers.length; r++) {
          rowRefreshers[r]();
        }
      };

      return wrap;
    }

    return {
      renderGiftCardDeliveries: renderGiftCardDeliveries
    };
  }

  var api = { create: create };
  if (root) root.YL_ORDERS_GIFT_CARDS = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
