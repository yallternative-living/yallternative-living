/* global module */
/**
 * @fileoverview Customer review submission form controller and photo upload tray.
 * Only reviews.html and product detail pages host .review-form, so this lives
 * outside main.js to stay within the core bundle budget (scripts/perf-budget-check.js),
 * matching reviews-engine.js, journal-engine.js, and product-compare.js.
 *
 * reviews.html and PDPs load this as a plain deferred <script> BEFORE main.js.
 * It publishes window.YL_REVIEW_FORM (called once by main.js). In Node (the
 * unit tests) main.js imports it with require("./review-form.js").
 */
(function (root) {
  "use strict";

  function makeReviewForm(shared) {
    var qsa = shared.qsa;
    var tr = shared.tr;
    var focusConfirmation = shared.focusConfirmation;
    var waitForFormTurnstile = shared.waitForFormTurnstile;
    var resetFormTurnstile = shared.resetFormTurnstile;
    var callFetchWithTimeoutJson = shared.callFetchWithTimeoutJson;
    var showFormFallback = shared.showFormFallback;
    var MAX_REVIEW_PHOTOS = shared.MAX_REVIEW_PHOTOS || 3;
    var MAX_REVIEW_PHOTO_BYTES = 4 * 1024 * 1024;
    var MAX_REVIEW_TOTAL_PHOTO_BYTES = 10 * 1024 * 1024;
    var ALLOWED_REVIEW_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

    var PHOTO_ERRORS = {
      type: {
        key: "reviews.photoInvalidType",
        vars: null,
        fallback: "Photos must be JPEG, PNG, or WebP images."
      },
      empty: {
        key: "reviews.photoEmpty",
        vars: null,
        fallback: "One of the selected photos is empty."
      },
      size: {
        key: "reviews.photoTooLarge",
        vars: null,
        fallback: "Each photo must be 4 MB or smaller."
      },
      max: {
        key: "tpl.reviewPhotoMaxCount",
        vars: { max: MAX_REVIEW_PHOTOS },
        fallback: "You can attach up to " + MAX_REVIEW_PHOTOS + " photos per review."
      },
      total: {
        key: "reviews.photoTotalTooLarge",
        vars: null,
        fallback: "Total photo size must be 10 MB or smaller."
      }
    };

    function formatPhotoError(spec) {
      return spec ? tr(spec.key, spec.vars, spec.fallback) : "";
    }

    function getLang() {
      return typeof window !== "undefined" &&
        window.YL_TRANSLATOR &&
        typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
        ? window.YL_TRANSLATOR.getCurrentLanguage() || "en"
        : "en";
    }

    function markLocalized(el) {
      if (!el || typeof el.setAttribute !== "function") return;
      var lang = getLang();
      if (lang && lang !== "en") el.setAttribute("data-yl-localized", lang);
      else if (typeof el.removeAttribute === "function") el.removeAttribute("data-yl-localized");
    }

    function validateReviewPhotosSpec(files) {
      var list = files && typeof files.length === "number" ? Array.from(files) : [];
      if (list.length === 0) return null;
      if (list.length > MAX_REVIEW_PHOTOS) return PHOTO_ERRORS.max;
      var total = 0;
      for (var i = 0; i < list.length; i++) {
        var f = list[i];
        var mime = String((f && f.type) || "")
          .trim()
          .toLowerCase();
        if (ALLOWED_REVIEW_PHOTO_TYPES.indexOf(mime) === -1) return PHOTO_ERRORS.type;
        var size = Number(f && f.size) || 0;
        if (size <= 0) return PHOTO_ERRORS.empty;
        if (size > MAX_REVIEW_PHOTO_BYTES) return PHOTO_ERRORS.size;
        total += size;
        if (total > MAX_REVIEW_TOTAL_PHOTO_BYTES) return PHOTO_ERRORS.total;
      }
      return null;
    }

    function validateReviewPhotos(files) {
      return formatPhotoError(validateReviewPhotosSpec(files));
    }

    function formatReviewPhotoSize(bytes) {
      var n = Number(bytes) || 0;
      if (n <= 0) return "0 MB";
      if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
      return Math.max(1, Math.round(n / 1024)) + " KB";
    }

    function mergeReviewPhotos(existingFiles, incomingFiles) {
      var existing = Array.isArray(existingFiles) ? existingFiles.slice() : [];
      var incoming =
        incomingFiles && typeof incomingFiles.length === "number" ? Array.from(incomingFiles) : [];
      var total = 0;
      for (var k = 0; k < existing.length; k++) {
        total += Number(existing[k] && existing[k].size) || 0;
      }
      var added = [];
      var firstErrorSpec = null;
      for (var i = 0; i < incoming.length; i++) {
        var f = incoming[i];
        var mime = String((f && f.type) || "")
          .trim()
          .toLowerCase();
        var size = Number(f && f.size) || 0;
        var errSpec = null;
        if (ALLOWED_REVIEW_PHOTO_TYPES.indexOf(mime) === -1) {
          errSpec = PHOTO_ERRORS.type;
        } else if (size <= 0) {
          errSpec = PHOTO_ERRORS.empty;
        } else if (size > MAX_REVIEW_PHOTO_BYTES) {
          errSpec = PHOTO_ERRORS.size;
        } else if (existing.length >= MAX_REVIEW_PHOTOS) {
          errSpec = PHOTO_ERRORS.max;
        } else if (total + size > MAX_REVIEW_TOTAL_PHOTO_BYTES) {
          errSpec = PHOTO_ERRORS.total;
        }
        if (errSpec) {
          if (!firstErrorSpec) firstErrorSpec = errSpec;
          continue;
        }
        existing.push(f);
        added.push(f);
        total += size;
      }
      return {
        files: existing,
        added: added,
        error: formatPhotoError(firstErrorSpec),
        errorSpec: firstErrorSpec
      };
    }

    function buildReviewFormData(form, managedFiles) {
      var fd = new FormData(form);
      if (typeof fd.delete === "function") fd.delete("photos");
      var list = Array.isArray(managedFiles) ? managedFiles : [];
      for (var i = 0; i < list.length; i++) {
        fd.append("photos", list[i]);
      }
      return fd;
    }

    function revokeReviewPhotoUrl(entry) {
      if (
        entry &&
        entry.url &&
        typeof URL !== "undefined" &&
        typeof URL.revokeObjectURL === "function"
      ) {
        URL.revokeObjectURL(entry.url);
        entry.url = "";
      }
    }

    function setReviewPhotoError(form, photoInput, msg) {
      var errEl = form.querySelector(".review-photo-error");
      if (errEl) {
        errEl.textContent = msg || "";
        errEl.hidden = !msg;
        markLocalized(errEl);
      }
      if (photoInput) {
        if (msg) photoInput.setAttribute("aria-invalid", "true");
        else photoInput.removeAttribute("aria-invalid");
        var errId = errEl && errEl.id ? String(errEl.id).trim() : "";
        if (errId) {
          var describedBy = String(photoInput.getAttribute("aria-describedby") || "")
            .trim()
            .split(/\s+/)
            .filter(Boolean);
          if (msg) {
            if (describedBy.indexOf(errId) === -1) describedBy.push(errId);
          } else {
            describedBy = describedBy.filter(function (id) {
              return id !== errId;
            });
          }
          if (describedBy.length) {
            photoInput.setAttribute("aria-describedby", describedBy.join(" "));
          } else {
            photoInput.removeAttribute("aria-describedby");
          }
        }
      }
    }

    function initReviewForms() {
      var reviewForms = qsa(".review-form");
      if (!reviewForms.length) return;
      if (window.location.search.indexOf("review-sent=1") !== -1) {
        reviewForms.forEach(function (form) {
          var wrap = form.closest(".review-form-wrap");
          if (wrap) wrap.classList.add("is-submitted");
        });
        if (window.history && window.history.replaceState) {
          window.history.replaceState({}, "", window.location.pathname + window.location.hash);
        }
      }

      var activeReviewPhotoPools = [];
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("pagehide", function () {
          for (var p = 0; p < activeReviewPhotoPools.length; p++) {
            var pool = activeReviewPhotoPools[p];
            for (var q = 0; q < pool.length; q++) {
              revokeReviewPhotoUrl(pool[q]);
            }
          }
        });
      }

      reviewForms.forEach(function (form) {
        var textarea = form.querySelector('textarea[name="review"]');
        var charCounter = null;
        var maxLen = textarea ? Number(textarea.getAttribute("maxlength")) || 0 : 0;
        function updateCharCount() {
          if (charCounter && textarea && maxLen > 0) {
            charCounter.textContent = textarea.value.length + " / " + maxLen;
          }
        }
        if (textarea && maxLen > 0 && textarea.parentNode) {
          charCounter = document.createElement("div");
          charCounter.className = "review-char-count";
          charCounter.setAttribute("aria-live", "off");
          textarea.parentNode.appendChild(charCounter);
          updateCharCount();
          textarea.addEventListener("input", updateCharCount);
        }

        var photoInput = form.querySelector('input[type="file"][name="photos"]');
        var selectedPhotos = [];
        var activePhotoError = null;
        activeReviewPhotoPools.push(selectedPhotos);
        var statusCountEl = null;
        var statusSizeEl = null;
        var trayEl = null;
        var hintId = photoInput ? photoInput.getAttribute("aria-describedby") || "" : "";

        function setPhotoError(spec) {
          activePhotoError = spec || null;
          setReviewPhotoError(form, photoInput, formatPhotoError(activePhotoError));
        }

        function clearSelectedPhotos() {
          for (var i = 0; i < selectedPhotos.length; i++) {
            revokeReviewPhotoUrl(selectedPhotos[i]);
          }
          selectedPhotos.length = 0;
          if (photoInput) photoInput.value = "";
          renderPhotoTray();
        }

        function renderPhotoTray() {
          if (!trayEl) return;
          var totalBytes = 0;
          for (var i = 0; i < selectedPhotos.length; i++) {
            totalBytes += Number(selectedPhotos[i].file && selectedPhotos[i].file.size) || 0;
          }
          if (statusCountEl) {
            statusCountEl.textContent = tr(
              "tpl.reviewPhotoCount",
              { count: selectedPhotos.length, max: MAX_REVIEW_PHOTOS },
              selectedPhotos.length + " of " + MAX_REVIEW_PHOTOS + " photos"
            );
            markLocalized(statusCountEl);
          }
          if (statusSizeEl) {
            statusSizeEl.textContent = formatReviewPhotoSize(totalBytes) + " / 10 MB";
          }
          while (trayEl.firstChild) trayEl.removeChild(trayEl.firstChild);

          selectedPhotos.forEach(function (entry, idx) {
            var file = entry.file;
            var fileName =
              (file && file.name) ||
              tr("tpl.reviewPhotoFallbackName", { index: idx + 1 }, "Photo " + (idx + 1));
            var sizeLabel = formatReviewPhotoSize(file && file.size);

            var slot = document.createElement("div");
            slot.className = "review-photo-slot";

            var thumb = document.createElement("div");
            thumb.className = "review-photo-thumb";

            var img = document.createElement("img");
            img.className = "review-photo-img";
            img.alt = fileName;
            if (entry.url) img.src = entry.url;
            thumb.appendChild(img);

            var removeBtn = document.createElement("button");
            removeBtn.type = "button";
            removeBtn.className = "review-photo-remove";
            removeBtn.setAttribute(
              "aria-label",
              tr("tpl.reviewPhotoRemoveAria", { name: fileName }, "Remove " + fileName)
            );
            var glyph = document.createElement("span");
            glyph.className = "review-photo-remove-glyph";
            glyph.setAttribute("aria-hidden", "true");
            glyph.textContent = "\u00d7";
            removeBtn.appendChild(glyph);
            removeBtn.addEventListener("click", function () {
              var removed = selectedPhotos.splice(idx, 1)[0];
              revokeReviewPhotoUrl(removed);
              setPhotoError(null);
              renderPhotoTray();
              var focusTarget =
                trayEl.querySelectorAll(".review-photo-remove")[idx] ||
                trayEl.querySelectorAll(".review-photo-remove")[idx - 1] ||
                trayEl.querySelector(".review-photo-add");
              if (focusTarget && typeof focusTarget.focus === "function") focusTarget.focus();
            });
            thumb.appendChild(removeBtn);
            slot.appendChild(thumb);

            var meta = document.createElement("span");
            meta.className = "review-photo-meta";
            meta.title = fileName + " \u00b7 " + sizeLabel;
            var nameSpan = document.createElement("span");
            nameSpan.className = "review-photo-name";
            nameSpan.textContent = fileName;
            var sizeSpan = document.createElement("span");
            sizeSpan.className = "review-photo-size";
            sizeSpan.textContent = "\u00b7 " + sizeLabel;
            meta.appendChild(nameSpan);
            meta.appendChild(sizeSpan);
            slot.appendChild(meta);

            trayEl.appendChild(slot);
          });

          if (selectedPhotos.length < MAX_REVIEW_PHOTOS) {
            var addSlot = document.createElement("div");
            addSlot.className = "review-photo-slot";
            var addBtn = document.createElement("button");
            addBtn.type = "button";
            addBtn.className = "review-photo-add";
            if (hintId) addBtn.setAttribute("aria-describedby", hintId);
            addBtn.innerHTML =
              '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>';
            var addLabelSpan = document.createElement("span");
            addLabelSpan.textContent = tr("reviews.addPhoto", null, "Add photo");
            addBtn.appendChild(addLabelSpan);
            addBtn.addEventListener("click", function () {
              if (photoInput && typeof photoInput.click === "function") photoInput.click();
            });
            addSlot.appendChild(addBtn);
            trayEl.appendChild(addSlot);
          }
          markLocalized(trayEl);
        }

        if (photoInput && photoInput.parentNode) {
          photoInput.classList.add("review-photo-native-input");
          photoInput.setAttribute("tabindex", "-1");

          var statusRow = document.createElement("div");
          statusRow.className = "review-photo-status";
          statusRow.setAttribute("aria-live", "polite");
          statusCountEl = document.createElement("span");
          statusSizeEl = document.createElement("span");
          statusRow.appendChild(statusCountEl);
          statusRow.appendChild(statusSizeEl);

          trayEl = document.createElement("div");
          trayEl.className = "review-photo-tray";

          photoInput.parentNode.insertBefore(statusRow, photoInput.nextSibling);
          photoInput.parentNode.insertBefore(trayEl, statusRow.nextSibling);
          renderPhotoTray();

          photoInput.addEventListener("change", function () {
            var existingFiles = selectedPhotos.map(function (entry) {
              return entry.file;
            });
            var merged = mergeReviewPhotos(existingFiles, photoInput.files);
            for (var i = 0; i < merged.added.length; i++) {
              var f = merged.added[i];
              var url =
                typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
                  ? URL.createObjectURL(f)
                  : "";
              selectedPhotos.push({ file: f, url: url });
            }
            photoInput.value = "";
            setPhotoError(merged.errorSpec);
            renderPhotoTray();
          });

          if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
            document.addEventListener("yl-language-changed", function () {
              renderPhotoTray();
              if (activePhotoError) {
                setReviewPhotoError(form, photoInput, formatPhotoError(activePhotoError));
              }
            });
          }
        }

        form.addEventListener("reset", function () {
          clearSelectedPhotos();
          setPhotoError(null);
          if (charCounter && maxLen > 0) {
            charCounter.textContent = "0 / " + maxLen;
          }
        });

        var isSubmitting = false;

        form.addEventListener("submit", function (e) {
          if (form.action.indexOf("YOUR_FORMSPREE_FORM_ID") !== -1) {
            e.preventDefault();
            showFormFallback(
              form,
              tr(
                "reviews.unconnectedFallback",
                null,
                "Review submissions aren't connected yet, so this wasn't sent. Please email your review to"
              ) + " ",
              "shop@yallternativeliving.com"
            );
            return;
          }

          if (isSubmitting) {
            e.preventDefault();
            return;
          }

          var managedFiles = selectedPhotos.map(function (entry) {
            return entry.file;
          });
          if (photoInput) {
            var photoErrSpec = validateReviewPhotosSpec(managedFiles);
            setPhotoError(photoErrSpec);
            if (photoErrSpec) {
              e.preventDefault();
              var focusEl =
                (trayEl && trayEl.querySelector(".review-photo-add")) ||
                (trayEl && trayEl.querySelector(".review-photo-remove")) ||
                photoInput;
              if (focusEl && typeof focusEl.focus === "function") focusEl.focus();
              return;
            }
          }

          if (!window.fetch) return; // let the native POST proceed with JS off/unsupported
          e.preventDefault();
          isSubmitting = true;
          var wrap = form.closest(".review-form-wrap");
          var submitBtn = form.querySelector('button[type="submit"]');
          var submitLabel = submitBtn ? submitBtn.textContent : "";
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = "Sending…";
          }
          var restoreBtn = function () {
            isSubmitting = false;
            if (!submitBtn) return;
            submitBtn.disabled = false;
            submitBtn.textContent = submitLabel;
          };
          var sendErrMsg = function () {
            return (
              tr(
                "reviews.sendErrorFallback",
                null,
                "Could not send your review right now. Please email it directly to"
              ) + " "
            );
          };
          var resetTs = function () {
            try {
              resetFormTurnstile(form);
            } catch {
              /* ignore */
            }
          };
          var ts;
          try {
            ts = Promise.resolve(waitForFormTurnstile(form));
          } catch (err) {
            ts = Promise.reject(err);
          }
          ts.then(function () {
            return callFetchWithTimeoutJson(form.action, {
              method: "POST",
              body: buildReviewFormData(form, managedFiles),
              headers: { Accept: "application/json" }
            });
          })
            .then(function (result) {
              var body = result.isJson ? result.data : null;
              if (result.ok && body && body.sent === true) {
                var oldFallback = form.querySelector(".form-fallback-note");
                if (oldFallback) oldFallback.remove();
                setPhotoError(null);
                if (wrap) {
                  wrap.classList.add("is-submitted");
                  if (typeof wrap.scrollIntoView === "function") {
                    wrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
                  }
                  focusConfirmation(wrap.querySelector(".review-form-confirm"));
                }
                clearSelectedPhotos();
                form.reset();
                restoreBtn();
                resetTs();
              } else {
                restoreBtn();
                resetTs();
                showFormFallback(
                  form,
                  (body && body.error) || sendErrMsg(),
                  "shop@yallternativeliving.com"
                );
              }
            })
            .catch(function () {
              restoreBtn();
              resetTs();
              showFormFallback(form, sendErrMsg(), "shop@yallternativeliving.com");
            });
        });
      });
    }

    return {
      validateReviewPhotos: validateReviewPhotos,
      formatReviewPhotoSize: formatReviewPhotoSize,
      mergeReviewPhotos: mergeReviewPhotos,
      buildReviewFormData: buildReviewFormData,
      initReviewForms: initReviewForms
    };
  }

  root.YL_REVIEW_FORM = makeReviewForm;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeReviewForm;
  }
})(typeof window !== "undefined" ? window : globalThis);
