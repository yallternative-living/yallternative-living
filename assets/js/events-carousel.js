/* global module */
/**
 * @fileoverview Lazy-loaded past-events carousel renderer and rotation controller.
 * Extracted from assets/js/events-engine.js so initial events page loads skip
 * carousel interaction code until the past-events section initializes.
 */
((root) => {
  "use strict";

  var makeEventsCarousel = (deps) => {
    deps = deps || {};
    var { attachSwipe, eventCardHTML, i18nVarsAttr, markReveal, wireReveal } = deps;

    /* setupPastEventsRotation runs again on every past-events re-render, and
     each run used to add another matchMedia("change") listener that kept a
     closure over the previous, now-detached cards alive. Bound once. */
    var pastEventsMqlBound = false;
    var pastEventsMqlHandler = null;
    var pastEventsActiveAutoplay = null;

    function getWrappedIndex(index, length) {
      return ((index % length) + length) % length;
    }

    function setupCarouselInteraction(container, onPause, onResume) {
      container.addEventListener("mouseenter", onPause);
      container.addEventListener("mouseleave", onResume);
      container.addEventListener("focusin", onPause);
      container.addEventListener("focusout", onResume);
    }

    function setupCarouselNavigation(container, dots, inner, onRelativeNav, onAbsoluteNav) {
      var prev = container.querySelector(".carousel-prev");
      var next = container.querySelector(".carousel-next");
      if (prev) {
        prev.addEventListener("click", () => {
          onRelativeNav(-1);
        });
      }
      if (next) {
        next.addEventListener("click", () => {
          onRelativeNav(1);
        });
      }

      dots.forEach(function (dot) {
        dot.addEventListener("click", function () {
          onAbsoluteNav(parseInt(this.getAttribute("data-index"), 10));
        });
      });

      attachSwipe(
        inner,
        function () {
          onRelativeNav(1); // swipe left (next)
        },
        function () {
          onRelativeNav(-1); // swipe right (prev)
        }
      );
    }

    function createAutoplayManager(onTick, interval) {
      var intervalId;
      return {
        start: function () {
          this.stop();
          intervalId = setInterval(onTick, interval);
        },
        stop: function () {
          if (intervalId) {
            clearInterval(intervalId);
            intervalId = null;
          }
        }
      };
    }

    function setupPastEventsRotation(container) {
      var inner = container.querySelector(".events-carousel-inner");
      var cards = container.querySelectorAll(".event-card");
      var dots = container.querySelectorAll(".carousel-dot");
      var pauseBtn = container.querySelector(".carousel-pause");
      var statusEl = container.querySelector(".carousel-status");
      if (!inner || cards.length <= 1) return;

      if (pastEventsActiveAutoplay) {
        pastEventsActiveAutoplay.stop();
      }

      var currentIndex = 0;
      var reducedMotion = !!(
        window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
      );
      var userPaused = reducedMotion;
      var interactionPaused = false;

      var autoplay = createAutoplayManager(function () {
        if (!container.querySelector(".events-carousel-inner")) {
          autoplay.stop();
          return;
        }
        if (!userPaused && !interactionPaused) goToIndex(currentIndex + 1);
      }, 4000);
      pastEventsActiveAutoplay = autoplay;

      function syncPauseButton() {
        if (!pauseBtn) return;
        pauseBtn.setAttribute("aria-pressed", userPaused ? "true" : "false");
        pauseBtn.setAttribute(
          "aria-label",
          userPaused ? "Resume slide rotation" : "Pause slide rotation"
        );
        pauseBtn.textContent = userPaused ? "\u25B6" : "\u275A\u275A";
      }

      function syncSlideState() {
        for (var i = 0; i < cards.length; i++) {
          var isActive = i === currentIndex;
          cards[i].classList.toggle("active", isActive);
          if (isActive) {
            cards[i].removeAttribute("inert");
            cards[i].removeAttribute("aria-hidden");
          } else {
            cards[i].setAttribute("inert", "");
            cards[i].setAttribute("aria-hidden", "true");
          }
        }
        for (var j = 0; j < dots.length; j++) {
          var isDotActive = j === currentIndex;
          dots[j].classList.toggle("active", isDotActive);
          if (isDotActive) {
            dots[j].setAttribute("aria-current", "true");
          } else {
            dots[j].removeAttribute("aria-current");
          }
        }
      }

      function goToIndex(index, announce) {
        if (!container.querySelector(".events-carousel-inner")) return;
        currentIndex = getWrappedIndex(index, cards.length);
        syncSlideState();
        inner.style.transform = "translateX(-" + currentIndex * 100 + "%)";
        if (announce && statusEl) {
          var activeCard = cards[currentIndex];
          var headingEl =
            activeCard && activeCard.querySelector ? activeCard.querySelector("h3") : null;
          var title = headingEl && headingEl.textContent ? headingEl.textContent.trim() : "";
          statusEl.textContent =
            "Slide " + (currentIndex + 1) + " of " + cards.length + (title ? ": " + title : "");
        }
      }

      function enterCarouselMode() {
        currentIndex = 0;
        container.setAttribute("aria-roledescription", "carousel");
        for (var i = 0; i < cards.length; i++) {
          cards[i].setAttribute("role", "group");
          cards[i].setAttribute("aria-roledescription", "slide");
          cards[i].setAttribute("aria-label", i + 1 + " of " + cards.length);
        }
        inner.style.transform = "translateX(0)";
        syncSlideState();
        if (!userPaused) {
          autoplay.start();
        } else {
          autoplay.stop();
        }
      }

      function exitCarouselMode() {
        autoplay.stop();
        container.removeAttribute("aria-roledescription");
        inner.style.transform = "";
        for (var i = 0; i < cards.length; i++) {
          cards[i].classList.remove("active");
          cards[i].removeAttribute("inert");
          cards[i].removeAttribute("aria-hidden");
          cards[i].removeAttribute("role");
          cards[i].removeAttribute("aria-roledescription");
          cards[i].removeAttribute("aria-label");
        }
        if (statusEl) {
          statusEl.textContent = "";
        }
      }

      var mql = window.matchMedia("(max-width: 768px)");
      pastEventsMqlHandler = function () {
        if (!container.querySelector(".events-carousel-inner")) return;
        if (mql.matches) {
          enterCarouselMode();
        } else {
          exitCarouselMode();
        }
      };
      if (!pastEventsMqlBound) {
        pastEventsMqlBound = true;
        mql.addEventListener("change", () => {
          if (pastEventsMqlHandler) pastEventsMqlHandler();
        });
      }

      if (pauseBtn) {
        syncPauseButton();
        pauseBtn.addEventListener("click", () => {
          userPaused = !userPaused;
          syncPauseButton();
          if (userPaused) {
            autoplay.stop();
          } else if (mql.matches) {
            autoplay.start();
          }
        });
      }

      setupCarouselInteraction(
        container,
        function () {
          interactionPaused = true;
        },
        function () {
          interactionPaused = false;
        }
      );

      setupCarouselNavigation(
        container,
        dots,
        inner,
        function (delta) {
          goToIndex(currentIndex + delta, true);
          if (!userPaused) autoplay.start();
        },
        function (index) {
          goToIndex(index, true);
          if (!userPaused) autoplay.start();
        }
      );

      if (mql.matches) {
        enterCarouselMode();
      } else {
        exitCarouselMode();
      }
    }

    function renderPastEventsCarousel(pastEl, sortedPast, opts) {
      pastEl.classList.add("events-carousel");
      // Slice to top 3 most recent appearances
      var displayPast = sortedPast.slice(0, 3);

      if (displayPast.length) {
        pastEl.innerHTML =
          '<div class="events-carousel-inner">' +
          displayPast
            .map((ev, index) => {
              var cardHtml = eventCardHTML(ev, { past: true })
                .replace(/^<article\b/, "<div")
                .replace(/<\/article>$/, "</div>");
              var slideAttrs =
                ' role="group" aria-roledescription="slide" aria-label="' +
                (index + 1) +
                " of " +
                displayPast.length +
                '"';
              if (index === 0) {
                return cardHtml.replace(
                  'class="card event-card reveal"',
                  'class="card event-card active"' + slideAttrs
                );
              } else {
                return cardHtml.replace(
                  'class="card event-card reveal"',
                  'class="card event-card"' + slideAttrs
                );
              }
            })
            .join("") +
          "</div>" +
          '<div class="carousel-status sr-only" aria-live="polite" aria-atomic="true"></div>' +
          '<button type="button" class="carousel-arrow carousel-prev" aria-label="Previous appearance">&#8249;</button>' +
          '<button type="button" class="carousel-arrow carousel-next" aria-label="Next appearance">&#8250;</button>' +
          '<div class="carousel-dots">' +
          displayPast
            .map((_, i) => {
              return (
                '<button type="button" class="carousel-dot' +
                (i === 0 ? " active" : "") +
                '"' +
                (i === 0 ? ' aria-current="true"' : "") +
                ' aria-label="Go to slide ' +
                (i + 1) +
                '" data-i18n-tpl-aria-label="tpl.goToSlide" data-i18n-vars="' +
                i18nVarsAttr({ n: i + 1 }) +
                '" data-index="' +
                i +
                '"></button>'
              );
            })
            .join("") +
          '<button type="button" class="carousel-pause" aria-pressed="false" aria-label="Pause slide rotation">&#10074;&#10074;</button>' +
          "</div>";

        var toggleBtn = null;
        if (sortedPast.length > 3) {
          var btnContainer = document.createElement("div");
          btnContainer.className = "past-events-footer";
          btnContainer.style.textAlign = "center";
          btnContainer.style.marginTop = "32px";
          btnContainer.innerHTML =
            '<button type="button" class="btn btn-outline btn-sm" id="toggleAllPastEvents" data-i18n-tpl="tpl.allPastPopups" data-i18n-vars="' +
            i18nVarsAttr({ count: sortedPast.length }) +
            '">See All Past Pop-ups (' +
            sortedPast.length +
            ")</button>";
          pastEl.appendChild(btnContainer);

          toggleBtn = btnContainer.querySelector("#toggleAllPastEvents");
          toggleBtn.addEventListener("click", function () {
            if (pastEventsActiveAutoplay) {
              pastEventsActiveAutoplay.stop();
              pastEventsActiveAutoplay = null;
            }
            pastEl.classList.remove("events-carousel");
            pastEl.removeAttribute("aria-roledescription");

            // Destroy carousel layout and replace with full grid
            pastEl.innerHTML =
              '<div class="grid grid-3" tabindex="-1">' +
              sortedPast
                .map((ev) => {
                  return eventCardHTML(ev, { past: true, noReveal: true });
                })
                .join("") +
              "</div>" +
              '<div class="past-events-footer" style="text-align:center; margin-top:32px;">' +
              '<button type="button" class="btn btn-outline btn-sm" id="toggleAllPastEvents">Show Carousel</button>' +
              "</div>";

            // Bind event to go back to carousel and restore focus to the replacement toggle
            var showCarouselBtn = pastEl.querySelector("#toggleAllPastEvents");
            if (showCarouselBtn) {
              showCarouselBtn.addEventListener("click", () => {
                renderPastEventsCarousel(pastEl, sortedPast, { restoreFocus: true });
              });
            }

            var gridEl = pastEl.querySelector(".grid.grid-3");
            if (gridEl && typeof gridEl.focus === "function") {
              gridEl.focus({ preventScroll: true });
            }

            // Wire up scroll reveal for the new grid cards
            wireReveal(pastEl);
          });
        }

        setupPastEventsRotation(pastEl);
        if (opts && opts.restoreFocus && toggleBtn && typeof toggleBtn.focus === "function") {
          toggleBtn.focus();
        }
      } else {
        pastEl.innerHTML =
          '<p class="muted center">No past pop-ups logged yet. Check back soon.</p>';
      }
      markReveal(pastEl);
    }

    return {
      renderPastEventsCarousel: renderPastEventsCarousel,
      setupPastEventsRotation: setupPastEventsRotation,
      _resetState: function () {
        if (pastEventsActiveAutoplay) {
          pastEventsActiveAutoplay.stop();
          pastEventsActiveAutoplay = null;
        }
        pastEventsMqlBound = false;
        pastEventsMqlHandler = null;
      }
    };
  };

  root.YL_EVENTS_CAROUSEL = makeEventsCarousel;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeEventsCarousel;
  }
})(typeof window !== "undefined" ? window : globalThis);
