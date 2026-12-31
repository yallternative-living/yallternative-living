/* global module */
/**
 * @fileoverview On-demand product and review photo lightbox modal.
 * Extracted from assets/js/main.js so initial page loads skip downloading the
 * dialog UI until a shopper triggers window.openLightbox.
 *
 * Publishes window.YL_LIGHTBOX (called once by main.js on first open). In Node
 * unit tests it can also be required directly.
 */
(function (root) {
  "use strict";

  function makeLightbox(deps) {
    deps = deps || {};
    var _S = deps._S;
    var attachSwipe = deps.attachSwipe;
    var byId = deps.byId;
    var getProductMap = deps.getProductMap;
    var imgItemAlt = deps.imgItemAlt;
    var pictureHTML = deps.pictureHTML;
    var tr = deps.tr;

    var DEFAULT_LIGHTBOX_LABEL = "Product photo viewer";
    var dialog = document.createElement("dialog");
    dialog.id = "imageLightboxModal";
    dialog.className = "lightbox-modal";
    /* Without a name a screen reader announces this as just "dialog" -- the
       other two dialogs on the page both carry aria-labelledby, this one was
       missed. */
    dialog.setAttribute("aria-label", DEFAULT_LIGHTBOX_LABEL);
    dialog.setAttribute("closedby", "any");
    dialog.innerHTML =
      '<div class="lightbox-toolbar">' +
      '  <button type="button" class="pdp-zoom-btn" id="lightboxZoomBtn" aria-pressed="false" aria-label="Zoom image">' +
      '    <svg class="yl-icon" width="18" height="18" ' +
      _S.a +
      '><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line class="pdp-zoom-plus" x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>' +
      '    <span class="pdp-zoom-label">Zoom</span>' +
      "  </button>" +
      '  <button type="button" class="lightbox-close" aria-label="Close lightbox">&times;</button>' +
      "</div>" +
      '<div class="lightbox-content">' +
      '  <button type="button" class="lightbox-prev" aria-label="Previous image">&#10094;</button>' +
      '  <div class="lightbox-stage" id="lightboxStage"><img id="lightboxImage" alt="Enlarged product image"></div>' +
      '  <button type="button" class="lightbox-next" aria-label="Next image">&#10095;</button>' +
      "</div>" +
      '<div class="lightbox-dots" id="lightboxDots"></div>' +
      '<div class="sr-only" id="lightboxStatus" aria-live="polite" aria-atomic="true"></div>';

    var currentImages = [];
    var currentAlts = [];
    var currentIndex = 0;
    var currentProduct = null;
    var isZoomed = false;
    var lastTapTime = 0;
    var stageEl = dialog.querySelector("#lightboxStage");
    var statusEl = dialog.querySelector("#lightboxStatus");
    var imgEl = dialog.querySelector("#lightboxImage");
    var zoomBtn = dialog.querySelector("#lightboxZoomBtn");
    var dotsContainer = dialog.querySelector("#lightboxDots");

    function updateZoomOrigin(clientX, clientY) {
      if (!isZoomed || !stageEl || !imgEl) return;
      if (typeof stageEl.getBoundingClientRect !== "function") return;
      var rect = stageEl.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) return;
      var px = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
      var py = Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100));
      imgEl.style.transformOrigin = px.toFixed(1) + "% " + py.toFixed(1) + "%";
    }

    function setZoom(nextZoomed, originX, originY) {
      isZoomed = !!nextZoomed;
      dialog.classList.toggle("is-zoomed", isZoomed);
      if (stageEl) {
        stageEl.classList.toggle("is-zoomed", isZoomed);
      }
      if (imgEl) {
        imgEl.classList.toggle("is-zoomed", isZoomed);
        if (isZoomed) {
          if (typeof originX === "number" && typeof originY === "number") {
            updateZoomOrigin(originX, originY);
          } else {
            imgEl.style.transformOrigin = "50% 50%";
          }
          imgEl.style.transform = "scale(2)";
        } else {
          imgEl.style.transform = "";
          imgEl.style.transformOrigin = "";
        }
      }
      if (zoomBtn) {
        zoomBtn.setAttribute("aria-pressed", isZoomed ? "true" : "false");
        zoomBtn.setAttribute(
          "aria-label",
          isZoomed
            ? tr("lightbox.resetZoom", null, "Reset image zoom")
            : tr("auto.zoomImage.30144a", null, "Zoom image")
        );
        zoomBtn.classList.toggle("is-active", isZoomed);
        var zoomLabel = zoomBtn.querySelector(".pdp-zoom-label");
        if (zoomLabel) {
          zoomLabel.textContent = isZoomed
            ? tr("lightbox.zoomOut", null, "Zoom Out")
            : tr("auto.zoom.9b3cbe", null, "Zoom");
        }
        var plusLine = zoomBtn.querySelector(".pdp-zoom-plus");
        if (plusLine) plusLine.style.display = isZoomed ? "none" : "";
      }
    }

    function showImage(idx) {
      /* With no images the index maths below lands on currentImages[0] ===
         undefined, and `img.src = undefined` stringifies to "undefined" --
         a real request for /undefined (404) behind a broken-image icon. */
      if (!currentImages.length) return;
      setZoom(false);
      if (idx < 0) idx = currentImages.length - 1;
      if (idx >= currentImages.length) idx = 0;
      currentIndex = idx;
      var total = currentImages.length;
      var photoLabel = total > 1 ? "Photo " + (currentIndex + 1) + " of " + total : "Photo";
      var customAlt =
        (currentProduct &&
          (currentIndex === 0
            ? currentProduct.imageAlt && String(currentProduct.imageAlt).trim()
            : Array.isArray(currentProduct.images) &&
              imgItemAlt(currentProduct.images[currentIndex - 1]))) ||
        (Array.isArray(currentAlts) && currentAlts[currentIndex]
          ? String(currentAlts[currentIndex]).trim()
          : "");
      var alt =
        customAlt ||
        (currentProduct
          ? currentProduct.name +
            (total > 1 ? ", photo " + (currentIndex + 1) + " of " + total : "")
          : "Enlarged product image");
      /* The image list is the JPEG originals (data-images / p.images), but
         every one of them has AVIF and WebP renditions in the manifest;
         loading the JPEG here was ~2x the bytes on the most-used
         interaction on the page. Same <picture> the cards and PDP use. */
      var manifest =
        window.YL_IMAGES &&
        window.YL_IMAGES[String(currentImages[currentIndex]).replace(/^\/+/, "")];
      if (stageEl && manifest && typeof pictureHTML === "function") {
        stageEl.innerHTML = pictureHTML(currentProduct || { name: alt }, {
          imagePath: currentImages[currentIndex],
          width: manifest.width || 900,
          height: manifest.height || 900,
          loading: "eager",
          decoding: "async",
          sizes: "(max-width: 900px) 100vw, 900px",
          alt: alt
        });
        imgEl = stageEl.querySelector("img") || imgEl;
        imgEl.id = "lightboxImage";
      } else {
        /* No manifest entry for this photo: a bare <img>, and a FRESH one --
           setting src on the <img> inside the previous <picture> left its
           AVIF/WebP <source>s in charge, so the old photo kept showing under
           the new alt text. */
        if (stageEl) {
          stageEl.innerHTML = '<img id="lightboxImage" alt="">';
          imgEl = stageEl.querySelector("img");
        }
        imgEl.src = currentImages[currentIndex];
        imgEl.alt = alt;
      }
      if (statusEl) {
        statusEl.textContent = photoLabel;
        statusEl.setAttribute("data-i18n-tpl", total > 1 ? "tpl.photoNofM" : "tpl.photo");
        statusEl.setAttribute(
          "data-i18n-vars",
          JSON.stringify({ n: currentIndex + 1, total: total })
        );
      }

      // Update dots
      var dots = dotsContainer.querySelectorAll(".lightbox-dot");
      dots.forEach((dot, i) => {
        var isActive = i === currentIndex;
        dot.classList.toggle("active", isActive);
        if (isActive) {
          dot.setAttribute("aria-current", "true");
        } else {
          dot.removeAttribute("aria-current");
        }
      });
    }

    if (zoomBtn) {
      zoomBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        setZoom(!isZoomed);
      });
    }

    if (stageEl) {
      stageEl.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        setZoom(!isZoomed, e.clientX, e.clientY);
      });
      stageEl.addEventListener("pointermove", (e) => {
        if (!isZoomed) return;
        updateZoomOrigin(e.clientX, e.clientY);
      });
      stageEl.addEventListener(
        "touchend",
        (e) => {
          var now = Date.now();
          if (now - lastTapTime > 0 && now - lastTapTime < 320) {
            var touch = e.changedTouches && e.changedTouches[0];
            setZoom(
              !isZoomed,
              touch ? touch.clientX : undefined,
              touch ? touch.clientY : undefined
            );
            lastTapTime = 0;
          } else {
            lastTapTime = now;
          }
        },
        { passive: true }
      );
    }

    dialog.addEventListener("close", function () {
      if (typeof deps.onClose === "function") deps.onClose();
      setZoom(false);
      var op = dialog._ylOpener;
      dialog._ylOpener = null;
      if (dialog._ylCartHandoff) {
        dialog._ylCartHandoff = false;
        return;
      }
      if (op && typeof op.focus === "function" && document.contains(op)) {
        if (window.YL_A11y && window.YL_A11y.restoreOpener) window.YL_A11y.restoreOpener(op);
        else op.focus();
      }
    });

    dialog.querySelector(".lightbox-close").addEventListener("click", () => {
      setZoom(false);
      dialog.close();
    });

    dialog.querySelector(".lightbox-prev").addEventListener("click", (e) => {
      e.stopPropagation();
      showImage(currentIndex - 1);
    });

    dialog.querySelector(".lightbox-next").addEventListener("click", (e) => {
      e.stopPropagation();
      showImage(currentIndex + 1);
    });

    // Close when clicking the backdrop
    dialog.addEventListener("click", (e) => {
      var rect = dialog.getBoundingClientRect();
      var isInDialog =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!isInDialog) {
        dialog.close();
      }
    });

    // Keyboard navigation (Arrow keys)
    dialog.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        showImage(currentIndex - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        showImage(currentIndex + 1);
      }
    });

    // Mobile touch swipe gestures
    attachSwipe(
      dialog,
      function () {
        showImage(currentIndex + 1);
      },
      function () {
        showImage(currentIndex - 1);
      }
    );

    function open(images, startSrc, productId, alts, dialogLabel, capturedOpener) {
      currentImages = images || [];
      currentAlts = Array.isArray(alts) ? alts : [];
      currentProduct = null;
      if (productId) {
        var lbMap = getProductMap();
        currentProduct = (lbMap && lbMap.get(productId)) || null;
        if (
          !currentProduct &&
          window.YL_SEARCH_INDEX &&
          Array.isArray(window.YL_SEARCH_INDEX.products)
        ) {
          currentProduct =
            window.YL_SEARCH_INDEX.products.find((p) => {
              return p && p.id === productId;
            }) || null;
        }
      }
      // Nothing to enlarge: opening an empty viewer shows the reader a blank
      // modal they then have to dismiss.
      if (!currentImages.length) return;
      if (!dialog.parentNode) document.body.appendChild(dialog);
      var resolvedLabel =
        typeof dialogLabel === "string" && dialogLabel.trim()
          ? dialogLabel.trim()
          : DEFAULT_LIGHTBOX_LABEL;
      dialog.setAttribute("aria-label", resolvedLabel);
      var startIdx = currentImages.indexOf(startSrc);
      if (startIdx === -1) startIdx = 0;

      // Build dots
      dotsContainer.innerHTML = "";
      if (currentImages.length > 1) {
        currentImages.forEach(function (_, i) {
          var dot = document.createElement("button");
          dot.type = "button";
          dot.className = "lightbox-dot";
          dot.setAttribute("aria-label", "Go to image " + (i + 1));
          dot.addEventListener("click", (e) => {
            e.stopPropagation();
            showImage(i);
          });
          dotsContainer.appendChild(dot);
        });
        dialog.querySelector(".lightbox-prev").style.display = "flex";
        dialog.querySelector(".lightbox-next").style.display = "flex";
      } else {
        dialog.querySelector(".lightbox-prev").style.display = "none";
        dialog.querySelector(".lightbox-next").style.display = "none";
      }

      if (!dialog.open) {
        var isValidOpener = function (el) {
          return (
            el && el !== document.body && el !== document.documentElement && !dialog.contains(el)
          );
        };
        var ae = document.activeElement;
        dialog._ylOpener = isValidOpener(capturedOpener)
          ? capturedOpener
          : isValidOpener(ae)
            ? ae
            : byId("pdpGalleryOpen") || null;
        dialog._ylCartHandoff = false;
      }
      showImage(startIdx);
      dialog.showModal();
    }

    return { open: open };
  }

  if (root) root.YL_LIGHTBOX = makeLightbox;
  if (typeof module !== "undefined" && module.exports) module.exports = makeLightbox;
})(typeof window !== "undefined" ? window : globalThis);
