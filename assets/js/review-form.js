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

  const FALLBACK_EMAIL = "shop@yallternativeliving.com";
  const MB = 1024 * 1024;
  const MAX_REVIEW_PHOTO_BYTES = 4 * MB;
  const MAX_REVIEW_TOTAL_PHOTO_BYTES = 10 * MB;
  const ALLOWED_REVIEW_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
  const ADD_ICON_SVG =
    '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>';

  const toFileList = (files) => (typeof files?.length === "number" ? Array.from(files) : []);
  const fileSize = (f) => Number(f?.size) || 0;
  const lc = (v) =>
    String(v || "")
      .trim()
      .toLowerCase();
  const q = (el, s) => el?.querySelector(s);
  const qsa = (el, s) => [...(el?.querySelectorAll?.(s) || [])];
  const ga = (el, k) => el?.getAttribute?.(k);
  const photoSpec = (key, fallback, vars = null) => ({ key, vars, fallback });

  const toggleAttr = (el, name, val) => {
    if (val) el.setAttribute(name, val);
    else el.removeAttribute?.(name);
  };

  const mk = (tag, cls, props, children) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null) continue;
        if (k.includes("-")) node.setAttribute(k, v);
        else node[k] = v;
      }
    }
    if (children) {
      for (const c of children) if (c) node.appendChild(c);
    }
    return node;
  };

  const markLocalized = (el) => {
    if (!el?.setAttribute) return;
    const lang = root.YL_TRANSLATOR?.getCurrentLanguage?.();
    toggleAttr(el, "data-yl-localized", lang && lang !== "en" ? lang : "");
  };

  const formatReviewPhotoSize = (bytes) => {
    const n = Number(bytes) || 0;
    if (n <= 0) return "0 MB";
    if (n >= MB) return `${(n / MB).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(n / 1024))} KB`;
  };

  const buildReviewFormData = (form, managedFiles) => {
    const fd = new FormData(form);
    fd.delete?.("photos");
    for (const f of Array.isArray(managedFiles) ? managedFiles : []) {
      fd.append("photos", f);
    }
    return fd;
  };

  const revokeReviewPhotoUrl = (entry) => {
    if (entry?.url && root.URL?.revokeObjectURL) {
      root.URL.revokeObjectURL(entry.url);
      entry.url = "";
    }
  };

  const setReviewPhotoError = (form, photoInput, msg) => {
    const errEl = q(form, ".review-photo-error");
    if (errEl) {
      errEl.textContent = msg || "";
      errEl.hidden = !msg;
      markLocalized(errEl);
    }
    if (!photoInput) return;
    toggleAttr(photoInput, "aria-invalid", msg ? "true" : "");
    const errId = errEl?.id ? String(errEl.id).trim() : "";
    if (!errId) return;
    const ids = String(ga(photoInput, "aria-describedby") || "")
      .trim()
      .split(/\s+/)
      .filter((id) => id && id !== errId);
    if (msg) ids.push(errId);
    toggleAttr(photoInput, "aria-describedby", ids.join(" "));
  };

  function makeReviewForm(shared) {
    const { tr } = shared;
    const MAX_REVIEW_PHOTOS = shared.MAX_REVIEW_PHOTOS || 3;

    const PHOTO_ERRORS = {
      type: photoSpec("reviews.photoInvalidType", "Photos must be JPEG, PNG, or WebP images."),
      empty: photoSpec("reviews.photoEmpty", "One of the selected photos is empty."),
      size: photoSpec("reviews.photoTooLarge", "Each photo must be 4 MB or smaller."),
      max: photoSpec(
        "tpl.reviewPhotoMaxCount",
        `You can attach up to ${MAX_REVIEW_PHOTOS} photos per review.`,
        { max: MAX_REVIEW_PHOTOS }
      ),
      total: photoSpec("reviews.photoTotalTooLarge", "Total photo size must be 10 MB or smaller.")
    };

    const formatPhotoError = (spec) => (spec ? tr(spec.key, spec.vars, spec.fallback) : "");

    const checkPhoto = (f, count, total) => {
      const mime = lc(f?.type);
      if (!ALLOWED_REVIEW_PHOTO_TYPES.includes(mime)) return PHOTO_ERRORS.type;
      const size = fileSize(f);
      if (size <= 0) return PHOTO_ERRORS.empty;
      if (size > MAX_REVIEW_PHOTO_BYTES) return PHOTO_ERRORS.size;
      if (count >= MAX_REVIEW_PHOTOS) return PHOTO_ERRORS.max;
      if (total + size > MAX_REVIEW_TOTAL_PHOTO_BYTES) return PHOTO_ERRORS.total;
      return null;
    };

    const validateReviewPhotosSpec = (files) => {
      const list = toFileList(files);
      if (!list.length) return null;
      if (list.length > MAX_REVIEW_PHOTOS) return PHOTO_ERRORS.max;
      let total = 0;
      for (const f of list) {
        const err = checkPhoto(f, 0, total);
        if (err) return err;
        total += fileSize(f);
      }
      return null;
    };

    const validateReviewPhotos = (files) => formatPhotoError(validateReviewPhotosSpec(files));

    const mergeReviewPhotos = (existingFiles, incomingFiles) => {
      const existing = Array.isArray(existingFiles) ? existingFiles.slice() : [];
      let total = existing.reduce((sum, f) => sum + fileSize(f), 0);
      const added = [];
      let firstErrorSpec = null;
      for (const f of toFileList(incomingFiles)) {
        const errSpec = checkPhoto(f, existing.length, total);
        if (errSpec) {
          if (!firstErrorSpec) firstErrorSpec = errSpec;
          continue;
        }
        existing.push(f);
        added.push(f);
        total += fileSize(f);
      }
      return {
        files: existing,
        added,
        error: formatPhotoError(firstErrorSpec),
        errorSpec: firstErrorSpec
      };
    };

    function prefillFromQuery(form) {
      try {
        const sp = new URLSearchParams(window.location.search);
        for (const n of ["product", "variant"]) {
          const w = lc(sp.get(n)),
            sel = w && q(form, `select[name="${n}"]`),
            o =
              sel &&
              [...(sel.options || [])].find((x) => lc(x.value) === w || lc(x.textContent) === w);
          if (o) sel.value = o.value;
        }
        const m = /^#?([A-Za-z0-9]{8})$/.exec((sp.get("order") || "").trim());
        if (m)
          (
            q(form, 'input[name="orderRef"]') ||
            form.appendChild(mk("input", "", { type: "hidden", name: "orderRef" }))
          ).value = m[1].toUpperCase();
      } catch {
        /* ignore */
      }
    }

    function initReviewForms() {
      const reviewForms = shared.qsa(".review-form");
      if (!reviewForms.length) return;
      if (window.location.search.includes("review-sent=1")) {
        reviewForms.forEach((form) => {
          form.closest(".review-form-wrap")?.classList.add("is-submitted");
        });
        window.history?.replaceState?.({}, "", window.location.pathname + window.location.hash);
      }

      const activeReviewPhotoPools = [];
      root.addEventListener?.("pagehide", () => {
        for (const pool of activeReviewPhotoPools) {
          for (const entry of pool) revokeReviewPhotoUrl(entry);
        }
      });

      reviewForms.forEach((form) => {
        prefillFromQuery(form);
        const textarea = q(form, 'textarea[name="review"]');
        let charCounter = null;
        const maxLen = textarea ? Number(ga(textarea, "maxlength")) || 0 : 0;
        const updateCharCount = () => {
          if (charCounter && textarea && maxLen > 0) {
            charCounter.textContent = `${textarea.value.length} / ${maxLen}`;
          }
        };
        if (textarea && maxLen > 0 && textarea.parentNode) {
          charCounter = mk("div", "review-char-count", { "aria-live": "off" });
          textarea.parentNode.appendChild(charCounter);
          updateCharCount();
          textarea.addEventListener("input", updateCharCount);
        }

        const photoInput = q(form, 'input[type="file"][name="photos"]');
        const selectedPhotos = [];
        let activePhotoError = null;
        activeReviewPhotoPools.push(selectedPhotos);
        let statusCountEl = null;
        let statusSizeEl = null;
        let trayEl = null;
        const hintId = ga(photoInput, "aria-describedby") || "";

        const setPhotoError = (spec) => {
          activePhotoError = spec || null;
          setReviewPhotoError(form, photoInput, formatPhotoError(activePhotoError));
        };

        const clearSelectedPhotos = () => {
          for (const entry of selectedPhotos) revokeReviewPhotoUrl(entry);
          selectedPhotos.length = 0;
          if (photoInput) photoInput.value = "";
          renderPhotoTray();
        };

        function renderPhotoTray() {
          if (!trayEl) return;
          const totalBytes = selectedPhotos.reduce((sum, entry) => sum + fileSize(entry.file), 0);
          if (statusCountEl) {
            statusCountEl.textContent = tr(
              "tpl.reviewPhotoCount",
              { count: selectedPhotos.length, max: MAX_REVIEW_PHOTOS },
              `${selectedPhotos.length} of ${MAX_REVIEW_PHOTOS} photos`
            );
            markLocalized(statusCountEl);
          }
          if (statusSizeEl) {
            statusSizeEl.textContent = `${formatReviewPhotoSize(totalBytes)} / 10 MB`;
          }
          while (trayEl.firstChild) trayEl.removeChild(trayEl.firstChild);

          selectedPhotos.forEach((entry, idx) => {
            const { file } = entry;
            const fileName =
              file?.name ||
              tr("tpl.reviewPhotoFallbackName", { index: idx + 1 }, `Photo ${idx + 1}`);
            const sizeLabel = formatReviewPhotoSize(file?.size);

            const removeBtn = mk(
              "button",
              "review-photo-remove",
              {
                type: "button",
                "aria-label": tr(
                  "tpl.reviewPhotoRemoveAria",
                  { name: fileName },
                  `Remove ${fileName}`
                )
              },
              [
                mk("span", "review-photo-remove-glyph", {
                  "aria-hidden": "true",
                  textContent: "\u00d7"
                })
              ]
            );
            removeBtn.addEventListener("click", () => {
              revokeReviewPhotoUrl(selectedPhotos.splice(idx, 1)[0]);
              setPhotoError(null);
              renderPhotoTray();
              const btns = qsa(trayEl, ".review-photo-remove");
              (btns[idx] || btns[idx - 1] || q(trayEl, ".review-photo-add"))?.focus?.();
            });

            trayEl.appendChild(
              mk("div", "review-photo-slot", null, [
                mk("div", "review-photo-thumb", null, [
                  mk("img", "review-photo-img", {
                    alt: fileName,
                    src: entry.url || null
                  }),
                  removeBtn
                ]),
                mk("span", "review-photo-meta", { title: `${fileName} \u00b7 ${sizeLabel}` }, [
                  mk("span", "review-photo-name", { textContent: fileName }),
                  mk("span", "review-photo-size", { textContent: `\u00b7 ${sizeLabel}` })
                ])
              ])
            );
          });

          if (selectedPhotos.length < MAX_REVIEW_PHOTOS) {
            const addBtn = mk(
              "button",
              "review-photo-add",
              {
                type: "button",
                "aria-describedby": hintId || null,
                innerHTML: ADD_ICON_SVG
              },
              [mk("span", "", { textContent: tr("reviews.addPhoto", null, "Add photo") })]
            );
            addBtn.addEventListener("click", () => photoInput?.click?.());
            trayEl.appendChild(mk("div", "review-photo-slot", null, [addBtn]));
          }
          markLocalized(trayEl);
        }

        if (photoInput?.parentNode) {
          photoInput.classList.add("review-photo-native-input");
          photoInput.setAttribute("tabindex", "-1");

          statusCountEl = mk("span");
          statusSizeEl = mk("span");
          const statusRow = mk("div", "review-photo-status", { "aria-live": "polite" }, [
            statusCountEl,
            statusSizeEl
          ]);
          trayEl = mk("div", "review-photo-tray");

          photoInput.parentNode.insertBefore(statusRow, photoInput.nextSibling);
          photoInput.parentNode.insertBefore(trayEl, statusRow.nextSibling);
          renderPhotoTray();

          photoInput.addEventListener("change", () => {
            const merged = mergeReviewPhotos(
              selectedPhotos.map((entry) => entry.file),
              photoInput.files
            );
            for (const f of merged.added) {
              selectedPhotos.push({ file: f, url: root.URL?.createObjectURL?.(f) || "" });
            }
            photoInput.value = "";
            setPhotoError(merged.errorSpec);
            renderPhotoTray();
          });

          if (typeof document !== "undefined") {
            document.addEventListener?.("yl-language-changed", () => {
              renderPhotoTray();
              if (activePhotoError) {
                setReviewPhotoError(form, photoInput, formatPhotoError(activePhotoError));
              }
            });
          }
        }

        const pills = qsa(form, ".review-attr-pill");
        const setPills = (id, val) =>
          pills.forEach((p) => {
            const pid = ga(p, "data-attr-input");
            if (id && pid !== id) return;
            const next = id ? val : "",
              h = q(form, `#${pid}`),
              a = !!next && ga(p, "data-attr-value") === next;
            if (h) h.value = next;
            p.classList.toggle("active", a);
            p.setAttribute("aria-pressed", `${a}`);
          });
        pills.forEach((p) =>
          p.addEventListener("click", () => {
            const id = ga(p, "data-attr-input"),
              v = ga(p, "data-attr-value") || "";
            setPills(id, q(form, `#${id}`)?.value === v ? "" : v);
          })
        );

        form.addEventListener("reset", () => {
          clearSelectedPhotos();
          setPills("", "");
          setPhotoError(null);
          if (charCounter && maxLen > 0) charCounter.textContent = `0 / ${maxLen}`;
        });

        let isSubmitting = false;

        form.addEventListener("submit", (e) => {
          const showFallback = (msg) => shared.showFormFallback(form, msg, FALLBACK_EMAIL);

          if (form.action.includes("YOUR_FORMSPREE_FORM_ID")) {
            e.preventDefault();
            showFallback(
              `${tr(
                "reviews.unconnectedFallback",
                null,
                "Review submissions aren't connected yet, so this wasn't sent. Please email your review to"
              )} `
            );
            return;
          }

          if (isSubmitting) {
            e.preventDefault();
            return;
          }

          const managedFiles = selectedPhotos.map((entry) => entry.file);
          if (photoInput) {
            const photoErrSpec = validateReviewPhotosSpec(managedFiles);
            setPhotoError(photoErrSpec);
            if (photoErrSpec) {
              e.preventDefault();
              (
                q(trayEl, ".review-photo-add") ||
                q(trayEl, ".review-photo-remove") ||
                photoInput
              )?.focus?.();
              return;
            }
          }

          if (!window.fetch) return; // let the native POST proceed with JS off/unsupported
          e.preventDefault();
          isSubmitting = true;
          const wrap = form.closest(".review-form-wrap");
          const submitBtn = q(form, 'button[type="submit"]');
          const submitLabel = submitBtn ? submitBtn.textContent : "";
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = "Sending…";
          }
          const finish = () => {
            isSubmitting = false;
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = submitLabel;
            }
            try {
              shared.resetFormTurnstile(form);
            } catch {
              /* ignore */
            }
          };
          const failSubmit = (msg) => {
            finish();
            showFallback(
              msg ||
                `${tr("reviews.sendErrorFallback", null, "Could not send your review right now. Please email it directly to")} `
            );
          };

          let ts;
          try {
            ts = Promise.resolve(shared.waitForFormTurnstile(form));
          } catch (err) {
            ts = Promise.reject(err);
          }
          ts.then(() =>
            shared.callFetchWithTimeoutJson(form.action, {
              method: "POST",
              body: buildReviewFormData(form, managedFiles),
              headers: { Accept: "application/json" }
            })
          )
            .then((r) => {
              const body = r.isJson ? r.data : null;
              if (r.ok && body?.sent === true) {
                q(form, ".form-fallback-note")?.remove();
                setPhotoError(null);
                if (wrap) {
                  wrap.classList.add("is-submitted");
                  wrap.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
                  shared.focusConfirmation(q(wrap, ".review-form-confirm"));
                }
                clearSelectedPhotos();
                form.reset();
                finish();
              } else failSubmit(body?.error);
            })
            .catch(() => failSubmit());
        });
      });
    }

    return {
      validateReviewPhotos,
      formatReviewPhotoSize,
      mergeReviewPhotos,
      buildReviewFormData,
      initReviewForms
    };
  }

  root.YL_REVIEW_FORM = makeReviewForm;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeReviewForm;
  }
})(typeof window !== "undefined" ? window : globalThis);
