/* global module */
/** @fileoverview Lazy-loaded compare modal enhancements: diff toggle, scent intensity, allergen conflict flags. */
(function (root) {
  "use strict";

  var OVERRIDES = { "tree-nuts": "Almond Oil / Tree Nuts", sls: "Sodium Lauryl Sulfate (SLS)" },
    INTENSITY_KEYS = {
      strong: "compare.intensityStrong",
      medium: "compare.intensityMedium",
      subtle: "compare.intensitySubtle"
    },
    ALLERGEN_KEYS = {
      "tree-nuts": "compare.allergenTreeNuts",
      beeswax: "compare.allergenBeeswax",
      "baking-soda": "compare.allergenBakingSoda",
      "essential-oils": "compare.allergenEssentialOils",
      lanolin: "compare.allergenLanolin",
      soy: "compare.allergenSoy",
      fragrance: "compare.allergenFragrance",
      sls: "compare.allergenSls"
    },
    WARN_SVG =
      '<svg class="yl-compare-warn-ico" width="12" height="12" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">' +
      '<path fill-rule="evenodd" clip-rule="evenodd" d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"/>' +
      "</svg>",
    norm = (s) =>
      String(s || "")
        .trim()
        .toLowerCase(),
    slugLabel = (s) => {
      var k = norm(s);
      return (
        OVERRIDES[k] || k.replace(/(^|-)([a-z])/g, (_, d, c) => (d ? " " : "") + c.toUpperCase())
      );
    },
    normText = (s) =>
      norm(
        String(s || "")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
      ),
    allSame = (vals) => vals.length > 1 && vals.every((v) => v === vals[0]);

  function getAvoidSet(overrideList) {
    var list = Array.isArray(overrideList)
      ? overrideList
      : root?.YL_ALLERGEN_PROFILE?.get?.() || [];
    return new Set(list.map(norm).filter(Boolean));
  }

  function renderScent(p, sp, esc, tr) {
    var iv = norm(sp?.intensity);
    if (!iv || iv === "unscented") return esc(p.scent || "Unscented / N/A");
    var notes = [sp.top, sp.heart, sp.base].filter((n) => n && n !== "None").join(" · "),
      ik = INTENSITY_KEYS[iv],
      iLbl = esc(ik ? tr(ik, 0, sp.intensity) : sp.intensity);
    return (
      '<div class="yl-compare-scent-head">' +
      (p.scent ? "<strong>" + esc(p.scent) + "</strong>" : "") +
      '<span class="yl-compare-intensity" data-intensity="' +
      esc(iv) +
      '"' +
      (ik ? ' data-i18n="' + ik + '"' : "") +
      ">" +
      iLbl +
      "</span></div>" +
      (notes ? '<div class="yl-compare-notes">' + esc(notes) + "</div>" : "")
    );
  }

  function renderAllergens(p, esc, tr, none, overrideList) {
    var xs = Array.isArray(p.allergens) ? p.allergens.filter(Boolean) : [];
    if (!xs.length) return none("None declared");
    var avoid = getAvoidSet(overrideList),
      hitAny = false;
    var badgesHtml =
      '<div class="yl-compare-badges">' +
      xs
        .map((x) => {
          var nk = norm(x),
            k = ALLERGEN_KEYS[nk],
            lbl = esc(k ? tr(k, 0, slugLabel(x)) : slugLabel(x)),
            i18nAttr = k ? ' data-i18n="' + k + '"' : "",
            hit = avoid.has(nk);
          if (hit) hitAny = true;
          return (
            '<span class="yl-compare-allergen-badge' +
            (hit ? " yl-compare-allergen-conflict" : "") +
            '"' +
            (hit
              ? ">" + WARN_SVG + "<span" + i18nAttr + ">" + lbl + "</span>"
              : i18nAttr + ">" + lbl) +
            "</span>"
          );
        })
        .join("") +
      "</div>";
    return (
      badgesHtml +
      (hitAny
        ? '<div class="yl-compare-conflict-note" data-i18n="compare.allergenConflict">' +
          esc(tr("compare.allergenConflict", 0, "Avoid: matches your allergen profile")) +
          "</div>"
        : "")
    );
  }

  function isRowSame(cells, key) {
    if (key === "action") return false;
    return allSame(cells.map((c) => (key === "variants" ? norm(c.ch) + "|" : "") + normText(c.h)));
  }

  function mountToolbar(modal, ctx) {
    var { tr, esc, onRefresh, loadCss } = ctx,
      doc = modal.ownerDocument,
      head = modal.querySelector(".yl-compare-modal-head"),
      bodyEl = modal.querySelector("#ylCompareModalBody"),
      diffOnly = false;
    loadCss?.("compare-modal.css", "ylCompareModalStyles");

    var bar = doc.createElement("div");
    bar.className = "yl-compare-toolbar";
    bar.id = "ylCompareToolbar";
    bar.innerHTML =
      '<button type="button" class="yl-compare-diff-toggle" id="ylCompareDiffToggle" aria-pressed="false">' +
      '<span class="yl-compare-switch" aria-hidden="true"></span>' +
      '<span data-i18n="compare.diffOnly">' +
      esc(tr("compare.diffOnly", 0, "Differences only")) +
      "</span></button>" +
      '<span class="yl-compare-diff-status" id="ylCompareDiffStatus" role="status" aria-live="polite" aria-atomic="true"></span>';

    if (head && head.parentNode === modal) head.insertAdjacentElement("afterend", bar);
    else modal.insertBefore(bar, modal.firstChild);

    var diffBtn = bar.querySelector("#ylCompareDiffToggle"),
      diffStat = bar.querySelector("#ylCompareDiffStatus");

    function syncDiff() {
      if (!bodyEl) return;
      var sameCnt = 0,
        diffCnt = 0;
      bodyEl.querySelectorAll(".yl-compare-table tbody tr").forEach((r) => {
        if (r.getAttribute("data-compare-row") === "action") {
          r.hidden = false;
          return;
        }
        var vals = Array.from(r.querySelectorAll("td")).map((td) => {
          var sel = td.querySelector(".yl-compare-variant-select");
          return (sel ? norm(sel.value) + "|" : "") + normText(td.textContent);
        });
        var same = allSame(vals);
        if (same) {
          sameCnt++;
          r.setAttribute("data-compare-same", "1");
        } else {
          diffCnt++;
          r.removeAttribute("data-compare-same");
        }
        r.hidden = !!(diffOnly && same);
      });
      if (diffBtn) diffBtn.setAttribute("aria-pressed", String(diffOnly));
      if (diffStat) {
        diffStat.textContent = diffOnly
          ? sameCnt
            ? tr(
                sameCnt === 1 ? "tpl.cmpHid1" : "tpl.cmpHidN",
                { shown: diffCnt, hidden: sameCnt },
                "Showing " +
                  diffCnt +
                  " differing · " +
                  sameCnt +
                  (sameCnt === 1 ? " identical row hidden" : " identical rows hidden")
              )
            : tr("compare.diffAll", 0, "All rows differ")
          : sameCnt
            ? tr(
                sameCnt === 1 ? "tpl.cmpSame1" : "tpl.cmpSameN",
                { count: sameCnt },
                sameCnt + (sameCnt === 1 ? " identical row" : " identical rows")
              )
            : "";
      }
    }

    diffBtn.addEventListener("click", () => {
      diffOnly = !diffOnly;
      syncDiff();
    });

    root?.YL_ALLERGEN_PROFILE?.subscribe?.(() => {
      if (modal.open) onRefresh?.();
    });

    return {
      syncDiff,
      isDiffOnly: () => diffOnly
    };
  }

  var api = {
    renderScent,
    renderAllergens,
    isRowSame,
    mountToolbar
  };

  if (root) root.YL_PRODUCT_COMPARE_MODAL = api;
  if (typeof module != "undefined") module.exports = api;
})(globalThis.window || globalThis);
