/* global module */
/**
 * @fileoverview Shop-only Apothecary Quiz lazy bootstrap.
 *
 * Loaded only on shop.html (where #apothecary-quiz-section exists) as a plain
 * deferred <script> BEFORE main.js. Keeps the quiz trigger listeners and lazy
 * loader out of the universal main.js core downloaded on all 39 pages.
 *
 * Publishes window.YL_SHOP_QUIZ_BOOTSTRAP (called once by main.js). In Node
 * (unit tests) main.js imports it with require("./shop-quiz-bootstrap.js").
 */
(function (root) {
  "use strict";

  /**
   * The radio-group name of one quiz question. MUST stay the same rule as
   * quizParamName() in scripts/build-site-data.js.
   * @param {?Object} q A question from quiz.json.
   * @param {number} idx Its position in quiz.questions (0-based).
   * @return {string}
   */
  function quizParamName(q, idx) {
    return (q && q.name) || "quiz-" + ((q && q.id) || "step" + (idx + 1));
  }

  function makeShopQuizBootstrap(S) {
    S = S || {};
    var byId = S.byId;
    var cjsReq = S.cjsReq;
    var getShopToolsDeps = S.getShopToolsDeps;
    var loadLazyModule = S.loadLazyModule;
    var loadLazyStylesheet = S.loadLazyStylesheet;
    var notifyLazyLoadError = S.notifyLazyLoadError;
    var siteFlagEnabled = S.siteFlagEnabled;

    var apothecaryQuiz = null;
    var apothecaryQuizApi = null;

    function ensureApothecaryQuiz(fn) {
      if (!apothecaryQuiz && typeof fn === "function") {
        apothecaryQuiz = fn(getShopToolsDeps());
      }
      return apothecaryQuiz;
    }

    if (typeof window !== "undefined" && window.YL_APOTHECARY_QUIZ) {
      ensureApothecaryQuiz(window.YL_APOTHECARY_QUIZ);
    } else if (cjsReq) {
      ensureApothecaryQuiz(cjsReq("./apothecary-quiz.js"));
    }

    function loadApothecaryQuiz() {
      var modPromise = apothecaryQuiz
        ? Promise.resolve(apothecaryQuiz)
        : loadLazyModule("apothecary-quiz", "YL_APOTHECARY_QUIZ").then(function (fn) {
            return ensureApothecaryQuiz(fn);
          });
      return Promise.all([
        modPromise,
        loadLazyStylesheet("/assets/css/quiz.css"),
        loadLazyStylesheet("lightbox").catch(function () {})
      ]).then(function (results) {
        return results[0];
      });
    }

    function initApothecaryQuizLazy() {
      if (!siteFlagEnabled("enableApothecaryQuiz")) return;
      if (!byId("apothecary-quiz-section")) return;
      if (apothecaryQuiz) {
        apothecaryQuizApi = apothecaryQuiz.initApothecaryQuiz() || {};
        return;
      }
      var pendingOpen = null;
      var openBtn = byId("open-apothecary-quiz-btn");
      var entryLink = byId("shop-quiz-entry-link");

      var activateQuiz = function (openOpts) {
        if (openOpts) pendingOpen = openOpts;
        loadApothecaryQuiz()
          .then(function (mod) {
            if (!mod) return;
            if (!apothecaryQuizApi) {
              apothecaryQuizApi = mod.initApothecaryQuiz() || {};
            }
            var req = pendingOpen;
            pendingOpen = null;
            if (req) {
              if (typeof apothecaryQuizApi.openQuizModal === "function") {
                apothecaryQuizApi.openQuizModal(req.opener);
              }
              if (req.closeFilterSheet) {
                var fs = byId("shopFilterSheet");
                if (fs && fs.open && typeof fs.close === "function") fs.close();
              }
            }
          })
          .catch(function () {
            var failedReq = pendingOpen;
            pendingOpen = null;
            notifyLazyLoadError(
              "Couldn't load the Apothecary Quiz right now. Please check your connection and try again."
            );
            if (failedReq && failedReq.scrollOnFail) {
              var fsFail = byId("shopFilterSheet");
              if (fsFail && fsFail.open && typeof fsFail.close === "function") fsFail.close();
              var quizSec = byId("apothecary-quiz-section");
              if (quizSec && typeof quizSec.scrollIntoView === "function") {
                quizSec.scrollIntoView({ behavior: "smooth", block: "start" });
              }
            }
          });
      };

      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("keydown", function (e) {
          if (e.key === "Escape" && pendingOpen) pendingOpen = null;
        });
      }

      if (openBtn) {
        openBtn.addEventListener("click", function () {
          if (apothecaryQuizApi) return;
          activateQuiz({ opener: document.activeElement || openBtn });
        });
      }
      if (entryLink) {
        entryLink.addEventListener("click", function (e) {
          if (apothecaryQuizApi) return;
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          var fs = byId("shopFilterSheet");
          var opener = (fs && fs._ylOpener) || byId("shopFilterOpenBtn");
          activateQuiz({ opener: opener, closeFilterSheet: true, scrollOnFail: true });
        });
      }

      var isQuizHash = function () {
        var h = String(
          (typeof window !== "undefined" && window.location && window.location.hash) || ""
        ).toLowerCase();
        return h === "#quiz";
      };
      var hasQuizQuery = /(?:^|[?&])quiz=/.test(
        String((typeof window !== "undefined" && window.location && window.location.search) || "")
      );
      if (hasQuizQuery) {
        activateQuiz(null);
      } else if (isQuizHash()) {
        activateQuiz({ opener: openBtn || null });
      }
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("hashchange", function () {
          if (!isQuizHash()) return;
          if (apothecaryQuizApi) {
            if (typeof apothecaryQuizApi.openQuizModal === "function") {
              apothecaryQuizApi.openQuizModal(openBtn || null);
            }
          } else {
            activateQuiz({ opener: openBtn || null });
          }
        });
      }
    }

    return {
      quizParamName: quizParamName,
      initApothecaryQuizLazy: initApothecaryQuizLazy,
      rankQuizItems: apothecaryQuiz ? apothecaryQuiz.rankQuizItems : null,
      initApothecaryQuiz: apothecaryQuiz ? apothecaryQuiz.initApothecaryQuiz : null
    };
  }

  makeShopQuizBootstrap.quizParamName = quizParamName;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeShopQuizBootstrap;
  }
  if (root) {
    root.YL_SHOP_QUIZ_BOOTSTRAP = makeShopQuizBootstrap;
  }
})(typeof window !== "undefined" ? window : null);
