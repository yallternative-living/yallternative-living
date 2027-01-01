/* global module, require */
/**
 * @fileoverview Events & workshops rendering, past-events carousel, ICS export,
 * Event JSON-LD, and market alerts. Loaded only by events.html
 * (and on demand by thank-you.js for pickup/workshop orders) as a plain deferred
 * <script> BEFORE main.js.
 */
((root) => {
  "use strict";

  var eventTimeUtils =
    (root && root.YL_EVENT_TIME_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./event-time-utils.js")
      : {});

  var makeEventsEngine = (S) => {
    S = S || {};
    var {
      LIVE_INVENTORY_URL,
      LOW_STOCK_THRESHOLD,
      _S,
      attachSwipe,
      attrEsc,
      byId,
      callFetchWithTimeoutJson,
      classifyWorkshopTicket,
      escapeRegExp,
      eventDateLabelWithTime,
      eventEndMs,
      eventIsOver,
      eventStartMs,
      getEasternOffsetForDate,
      i18nVarsAttr,
      labelEndClock,
      labelStartClock,
      liveStockEnabled,
      markReveal,
      resetFormTurnstile,
      safeUrl,
      siteFlagEnabled,
      todayInEastern,
      tr,
      waitForFormTurnstile,
      wireReveal
    } = S;
    eventDateLabelWithTime = eventDateLabelWithTime || eventTimeUtils.eventDateLabelWithTime;
    var publishHelpers = function () {
      if (typeof window !== "undefined") {
        window.YL_EVENT_HELPERS = {
          calendarLocation: calendarLocation,
          generateGoogleCalendarUrl: generateGoogleCalendarUrl,
          generateIcsDataUri: generateIcsDataUri,
          getEventIcsFilename: getEventIcsFilename,
          generateGoogleMapsDirUrl: generateGoogleMapsDirUrl,
          generateAppleMapsDirUrl: generateAppleMapsDirUrl
        };
      }
    };

    /* The sentence shown under the input, and the promise the shop is making.
     workers/routes/market-alerts.js stores this EXACT string on every row as
     `consent_text`, so a subscriber's record always says what they were told
     -- CONSENT_TEXT there and this constant are asserted equal by
     scripts/worker-market-alerts.test.js. Change one, change the other. */
    var MARKET_ALERT_CONSENT = "One email the day before each market. Unsubscribe any time.";

    function extractEventState(ev) {
      var loc = String((ev && ev.location) || "").trim();
      if (!loc) return "";
      var m = loc.match(/,\s*([A-Za-z]{2})\b/);
      return m ? m[1].toUpperCase() : loc;
    }

    function renderEventsFilterBar(barEl, upcomingEl, marketList) {
      if (!barEl || !upcomingEl || !Array.isArray(marketList)) return;
      var stateSet = new Set();
      var typeSet = new Set();
      marketList.forEach((ev) => {
        var st = extractEventState(ev);
        if (st) stateSet.add(st);
        var tp = String((ev && ev.type) || "").trim();
        if (tp) typeSet.add(tp);
      });
      var states = Array.from(stateSet).sort();
      var types = Array.from(typeSet).sort();
      if (states.length < 2 && types.length < 2) {
        barEl.hidden = true;
        barEl.innerHTML = "";
        return;
      }
      var selState = "";
      var selType = "";
      var pill = (group, val, label, active) =>
        '<button type="button" class="filter-pill' +
        (active ? " active" : "") +
        '" data-event-filter="' +
        group +
        '" data-value="' +
        attrEsc(val) +
        '" aria-pressed="' +
        (active ? "true" : "false") +
        '">' +
        attrEsc(label) +
        "</button>";
      var groupHtml = (group, label, vals, allLabel) =>
        vals.length < 2
          ? ""
          : '<div class="events-filter-group" role="group" aria-label="' +
            attrEsc(label) +
            '"><span class="events-filter-label">' +
            attrEsc(label) +
            '</span><div class="events-filter-pills">' +
            pill(group, "", allLabel, true) +
            vals.map((v) => pill(group, v, v, false)).join("") +
            "</div></div>";
      barEl.innerHTML =
        groupHtml("state", "State", states, "All states") +
        groupHtml("type", "Type", types, "All types") +
        '<p class="events-filter-status muted" aria-live="polite"></p>';
      barEl.hidden = false;

      var statusEl = barEl.querySelector ? barEl.querySelector(".events-filter-status") : null;
      var apply = () => {
        var filtered = marketList.filter(
          (ev) =>
            (!selState || extractEventState(ev) === selState) &&
            (!selType || String((ev && ev.type) || "").trim() === selType)
        );
        if (barEl.querySelectorAll) {
          barEl.querySelectorAll("[data-event-filter]").forEach((btn) => {
            var grp = btn.getAttribute("data-event-filter");
            var val = btn.getAttribute("data-value") || "";
            var active = grp === "state" ? val === selState : val === selType;
            btn.classList?.toggle("active", active);
            btn.setAttribute("aria-pressed", active ? "true" : "false");
          });
        }
        if (statusEl) {
          statusEl.textContent =
            "Showing " +
            filtered.length +
            " of " +
            marketList.length +
            " upcoming " +
            (marketList.length === 1 ? "market" : "markets");
        }
        if (filtered.length) {
          upcomingEl.innerHTML = filtered
            .map((ev) => eventCardHTML(ev, { noReveal: true }))
            .join("");
          wireEventShare(upcomingEl, filtered);
        } else {
          upcomingEl.innerHTML =
            '<div class="events-filter-empty">' +
            "<p>No upcoming markets match those filters.</p>" +
            '<button type="button" class="btn btn-outline btn-sm events-filter-reset">Reset filters</button>' +
            "</div>";
          var resetBtn = upcomingEl.querySelector
            ? upcomingEl.querySelector(".events-filter-reset")
            : null;
          if (resetBtn && resetBtn.addEventListener) {
            resetBtn.addEventListener("click", () => {
              selState = "";
              selType = "";
              apply();
              var first = barEl.querySelector ? barEl.querySelector("[data-event-filter]") : null;
              if (first && first.focus) first.focus();
            });
          }
        }
        markReveal(upcomingEl);
      };

      if (barEl.addEventListener) {
        barEl.addEventListener("click", (e) => {
          var btn = e.target && e.target.closest ? e.target.closest("[data-event-filter]") : null;
          if (!btn) return;
          var grp = btn.getAttribute("data-event-filter");
          var val = btn.getAttribute("data-value") || "";
          if (grp === "state") selState = val;
          else if (grp === "type") selType = val;
          apply();
        });
      }
      apply();
    }

    function initEventsPage() {
      var upcomingEl = byId("upcomingEvents");
      var pastEl = byId("pastEvents");

      if (upcomingEl || pastEl) {
        var events = window.YL_EVENTS || { upcoming: [], past: [] };
        var rawUpcoming = events.upcoming || [];
        var rawPast = events.past || [];
        var todayStr = todayInEastern();

        var upcoming = [];
        var past = [];

        // Auto-promote upcoming events in the past to the past array
        rawUpcoming.forEach((ev) => {
          // Multi-day events stay listed through their final day (endDate); the
          // countdown still targets the start date so it counts down to opening.
          var evCutoff = ev.endDate || ev.date;
          if ((evCutoff && evCutoff < todayStr) || eventIsOver(ev)) {
            past.push(ev);
          } else {
            upcoming.push(ev);
          }
        });

        rawPast.forEach((ev) => {
          past.push(ev);
        });

        if (upcomingEl) {
          // Decorate-sort-undecorate: parse each date once (O(n)) instead of
          // allocating two Date objects on every comparison (O(n log n)).
          var sortedUpcoming = upcoming
            .map((ev) => {
              return { ev: ev, t: new Date(ev.date).getTime() };
            })
            .sort(function (a, b) {
              return a.t - b.t;
            })
            .map((x) => {
              return x.ev;
            });
          /* Workshops & classes get their own section (#upcomingWorkshops) when
         the page has one; markets stay in this grid. A calendar holding only
         workshops leaves this grid empty rather than saying no dates are
         booked right above one. */
          var workshopsEl = byId("upcomingWorkshops");
          var workshopList = workshopsEl
            ? sortedUpcoming.filter((ev) => {
                return ev && ev.kind === "workshop";
              })
            : [];
          var marketList = workshopsEl
            ? sortedUpcoming.filter((ev) => {
                return !(ev && ev.kind === "workshop");
              })
            : sortedUpcoming;
          if (workshopsEl) renderWorkshops(workshopsEl, workshopList);
          var filterBarEl = byId("eventsFilterBar");
          var alertPanelEl = byId("eventsMarketAlertPanel");
          if (marketList.length) {
            upcomingEl.hidden = false;
            /* No `reveal` on above-the-fold upcoming market cards: #upcomingEvents
           already shows a loading skeleton until main.js runs, so arming a fade
           from opacity 0 here blinks the newly-rendered cards out on arrival
           (same rule as renderWorkshops and .event-empty below; caught by
           scripts/reveal-check.js). */
            upcomingEl.innerHTML = marketList
              .map((ev) => {
                return eventCardHTML(ev, { noReveal: true });
              })
              .join("");
            wireEventShare(upcomingEl, marketList);
            renderEventsFilterBar(filterBarEl, upcomingEl, marketList);
          } else if (workshopList.length) {
            if (filterBarEl) filterBarEl.hidden = true;
            upcomingEl.hidden = true;
            upcomingEl.innerHTML = "";
          } else {
            if (filterBarEl) filterBarEl.hidden = true;
            upcomingEl.hidden = false;
            /* No `reveal` here: this block only exists once main.js has run,
           and it lands on screen, so a fade-in from opacity 0 read as blank
           space for as long as the script took (scripts/reveal-check.js,
           events.html with an empty calendar). It appears as soon as it is
           inserted. */
            upcomingEl.innerHTML =
              '<div class="event-empty">' +
              '<h3 data-i18n="events.emptyTitle">Between Market Seasons</h3>' +
              '<p class="event-empty-copy" data-i18n="events.emptyBody">' +
              "No upcoming pop-ups are on the calendar yet. Every confirmed date lands on this page " +
              "first, and we can send you a quick note before the next one.</p>" +
              (alertPanelEl ? "" : eventEmailCaptureHTML()) +
              '<div class="event-empty-links">' +
              '<a class="event-empty-shop-link" href="shop.html" data-i18n="events.shopFullCollection">' +
              "Shop the full collection online</a>" +
              eventInviteOrganizerHTML() +
              "</div>" +
              "</div>";
            if (!alertPanelEl) initMarketAlertForm(upcomingEl);
          }
          if (alertPanelEl) {
            alertPanelEl.innerHTML = eventEmailCaptureHTML();
            initMarketAlertForm(alertPanelEl);
          }
          markReveal(upcomingEl);

          injectEventJsonLd(sortedUpcoming);
          scrollToLinkedEvent();
        }

        if (pastEl) {
          // Sort past events: most recent first
          // Decorate-sort-undecorate: parse each date once (O(n)) instead of
          // allocating two Date objects on every comparison (O(n log n)).
          var sortedPast = past
            .map((ev) => {
              return { ev: ev, t: new Date(ev.date || "1970-01-01").getTime() };
            })
            .sort(function (a, b) {
              return b.t - a.t;
            })
            .map((x) => {
              return x.ev;
            });

          renderPastEventsCarousel(pastEl, sortedPast);
        }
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

    /* setupPastEventsRotation runs again on every past-events re-render, and
     each run used to add another matchMedia("change") listener that kept a
     closure over the previous, now-detached cards alive. Bound once. */
    var pastEventsMqlBound = false;
    var pastEventsMqlHandler = null;
    var pastEventsActiveAutoplay = null;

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

    /* ---------- Calendar & Event Utility Functions (Milestone 2) ---------- */
    function getEventDateParts(dateStr) {
      if (!dateStr) return null;
      var dateOnly = String(dateStr).slice(0, 10);
      var parts = dateOnly.split("-").map(Number);
      if (parts.length !== 3 || isNaN(parts[0]) || isNaN(parts[1]) || isNaN(parts[2])) {
        return null;
      }
      var y = String(parts[0]);
      var m = String(parts[1]).padStart(2, "0");
      var d = String(parts[2]).padStart(2, "0");
      return {
        year: parts[0],
        month: parts[1],
        day: parts[2],
        str: y + m + d
      };
    }

    function getNextDayStr(dateStr) {
      var p = getEventDateParts(dateStr);
      if (!p) return "";
      var d = new Date(Date.UTC(p.year, p.month - 1, p.day));
      d.setUTCDate(d.getUTCDate() + 1);
      var y = d.getUTCFullYear();
      var m = String(d.getUTCMonth() + 1).padStart(2, "0");
      var day = String(d.getUTCDate()).padStart(2, "0");
      return "" + y + m + day;
    }

    function getCalendarDates(ev) {
      var startP = getEventDateParts(ev && ev.date);
      var startStr = startP ? startP.str : "";
      var lastDayStr =
        ev && (ev.endDate || ev.date) ? String(ev.endDate || ev.date).slice(0, 10) : "";
      var endStr = lastDayStr ? getNextDayStr(lastDayStr) : startStr;
      return { start: startStr, end: endStr };
    }

    /* Where a calendar entry says the event is: the venue and its street
     address from events.json, so a phone's map can find it. Both exports
     used to send the event name plus the city ("Sip, Sparkle & Create,
     Greenville, SC"), which no map resolves (2026-12 audit). */
    function calendarLocation(ev) {
      if (!ev) return "Landrum, SC";
      var clean = function (p) {
        return typeof p === "string" ? p.trim() : "";
      };
      var venue = clean(ev.venue);
      var address = clean(ev.address);
      var city = clean(ev.location);
      if (!venue && !address) {
        // No venue on file: the event's own name is the best place name there is.
        if (!city) return "Landrum, SC";
        return ev.name ? ev.name + ", " + city : city;
      }
      var where = [venue, address, city].filter(Boolean).join(", ");
      var zip = clean(ev.zip);
      return zip ? where + " " + zip : where;
    }

    /* The start and end of a one-day event as UTC calendar stamps
     ("20261211T233000Z"), or null when the entry has to stay all-day.

     Both exports used to be all-day for every event, on the grounds that the
     hours live only in the free-text dateLabel. But eventStartMs/eventEndMs
     already read that label, to the minute and in Eastern time, for the
     countdown: so a ticketed 6:30pm workshop was counted down to the minute
     in the header and then saved to the shopper's calendar as "all day",
     with no reminder at a useful time (rendered-page audit, 2026-12-11).

     Timed only when the label gives BOTH ends of ONE day. A multi-day market
     ("Sat & Sun, 10am-4pm") stays all-day across its days: one timed block
     from Saturday 10am to Sunday 4pm would be wrong, and a start with no end
     would mean inventing a duration. UTC stamps rather than TZID, which
     needs a VTIMEZONE block that not every client forgives the absence of. */
    function getCalendarTimes(ev) {
      if (!ev || !/^\d{4}-\d{2}-\d{2}$/.test(String(ev.date || ""))) return null;
      if (ev.endDate && String(ev.endDate).slice(0, 10) !== String(ev.date)) return null;
      /* An aside is not the event's hours: "11am-3pm (rain date Dec 12, 1pm)"
       used to export an entry ending at 1pm, the last clock in the label. */
      var plain = {};
      Object.keys(ev).forEach((k) => {
        plain[k] = ev[k];
      });
      plain.dateLabel = String(ev.dateLabel || "").replace(/\([^)]*\)/g, " ");
      if (!labelStartClock(plain.dateLabel) || !labelEndClock(plain.dateLabel)) return null;
      var startMs = eventStartMs(plain);
      var endMs = eventEndMs(plain);
      if (endMs === null || isNaN(startMs) || isNaN(endMs) || endMs <= startMs) return null;
      var stamp = function (ms) {
        return (
          new Date(ms).toISOString().slice(0, 19).split("-").join("").split(":").join("") + "Z"
        );
      };
      return { start: stamp(startMs), end: stamp(endMs) };
    }

    /* The hours as the organiser wrote them, for the description: a timed
     entry shows them in the reader's own zone, and this line keeps the
     local wording beside it (and is all an all-day entry has). */
    function calendarHoursLine(ev) {
      return ev && typeof ev.dateLabel === "string" && ev.dateLabel.trim()
        ? "When: " + ev.dateLabel.trim() + "\n\n"
        : "";
    }

    function generateGoogleCalendarUrl(ev) {
      if (!ev) return "";
      var dates = getCalendarDates(ev);
      var times = getCalendarTimes(ev);
      var title =
        ev.name && ev.name.includes("Y'allternative")
          ? ev.name
          : "Y'allternative Living at " + (ev.name || "Pop-Up Market");
      var details =
        calendarHoursLine(ev) + (ev.note || "Handmade small-batch apothecary goods & apparel.");
      if (ev.url) {
        details += "\n\nMore info: " + ev.url;
      }
      var location = calendarLocation(ev);

      return (
        "https://calendar.google.com/calendar/render?action=TEMPLATE" +
        "&text=" +
        encodeURIComponent(title) +
        "&dates=" +
        encodeURIComponent(times ? times.start + "/" + times.end : dates.start + "/" + dates.end) +
        "&details=" +
        encodeURIComponent(details) +
        "&location=" +
        encodeURIComponent(location)
      );
    }

    function escapeIcsText(str) {
      if (!str) return "";
      return String(str)
        .replace(/\\/g, "\\\\")
        .replace(/;/g, "\\;")
        .replace(/,/g, "\\,")
        .replace(/\r?\n/g, "\\n");
    }

    /* RFC 5545 3.1: no content line may exceed 75 octets, and a long one is
     folded by inserting CRLF followed by a single space. Counted in octets,
     not characters -- an accented place name or an em dash is 2-3 bytes -- and
     never split inside a multi-byte character, which would corrupt it. */
    function utf8OctetLength(ch) {
      var code = ch.codePointAt(0);
      if (code < 0x80) return 1;
      if (code < 0x800) return 2;
      if (code < 0x10000) return 3;
      return 4;
    }

    function foldIcsLine(line) {
      var str = String(line == null ? "" : line);
      var out = "";
      var used = 0;
      var isContinuation = false;
      for (var i = 0; i < str.length; i++) {
        var ch = str.charAt(i);
        var code = str.charCodeAt(i);
        // Keep a surrogate pair together.
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
          ch += str.charAt(i + 1);
          i++;
        }
        var octets = utf8OctetLength(ch);
        // A folded line's leading space counts toward its own 75.
        var limit = isContinuation ? 74 : 75;
        if (used + octets > limit) {
          out += "\r\n ";
          used = 1;
          isContinuation = true;
        }
        out += ch;
        used += octets;
      }
      return out;
    }

    function generateIcsContent(ev) {
      if (!ev) return "";
      var dates = getCalendarDates(ev);
      var title =
        ev.name && ev.name.includes("Y'allternative")
          ? ev.name
          : "Y'allternative Living at " + (ev.name || "Pop-Up Market");
      var slug = (ev.id || ev.name || "event")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      var uid = "yl-event-" + (slug || "market") + "-" + dates.start + "@yallternativeliving.com";
      /* Was hardcoded to the day this feature shipped, which made every export
       claim to have been written on 2026-09-01. Derived from the event's own
       date instead: still deterministic (the same event always produces a
       byte-identical file, so re-importing updates rather than duplicates),
       but no longer a lie about when it was produced. */
      var dtstamp = (dates.start || "19700101") + "T000000Z";
      var description =
        calendarHoursLine(ev) +
        (ev.note || "Handmade small-batch apothecary goods & apparel in Landrum, SC.");
      /* events.json is CMS-editable, and this URL is handed to whatever calendar
       client imports the file. Same gate the event card's link uses. */
      var eventUrl = safeUrl(ev.url);
      if (eventUrl) {
        description += " More info: " + eventUrl;
      }
      var location = calendarLocation(ev);
      var icsTimes = getCalendarTimes(ev);

      var lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Y'allternative Living//Pop-Up Calendar//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        "UID:" + uid,
        "DTSTAMP:" + dtstamp,
        icsTimes ? "DTSTART:" + icsTimes.start : "DTSTART;VALUE=DATE:" + dates.start,
        icsTimes ? "DTEND:" + icsTimes.end : "DTEND;VALUE=DATE:" + dates.end,
        "SUMMARY:" + escapeIcsText(title),
        "DESCRIPTION:" + escapeIcsText(description),
        "LOCATION:" + escapeIcsText(location),
        "STATUS:CONFIRMED",
        "END:VEVENT",
        "END:VCALENDAR"
      ];
      return lines.map(foldIcsLine).join("\r\n");
    }

    function generateIcsDataUri(ev) {
      var content = generateIcsContent(ev);
      if (!content) return "";
      return "data:text/calendar;charset=utf-8," + encodeURIComponent(content);
    }

    function getEventIcsFilename(ev) {
      var slug = ((ev && (ev.id || ev.name)) || "event")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      return (slug || "event") + ".ics";
    }

    function formatEventMapDestination(ev) {
      if (!ev) return "Landrum, SC";
      if (ev.coordinates) {
        if (typeof ev.coordinates === "string" && ev.coordinates.trim()) {
          return ev.coordinates.trim();
        }
        if (typeof ev.coordinates === "object" && ev.coordinates !== null) {
          var lat = ev.coordinates.lat != null ? ev.coordinates.lat : ev.coordinates.latitude;
          var lng =
            ev.coordinates.lng != null
              ? ev.coordinates.lng
              : ev.coordinates.lon != null
                ? ev.coordinates.lon
                : ev.coordinates.longitude;
          if (lat != null && lng != null) {
            return lat + "," + lng;
          }
        }
      }
      if (ev.address) {
        var addr = String(ev.address).trim();
        var addrParts = [];
        if (ev.venue && !addr.includes(ev.venue)) {
          addrParts.push(String(ev.venue).trim());
        }
        addrParts.push(addr);
        if (ev.location && !addr.includes(ev.location)) {
          addrParts.push(ev.location);
        }
        if (ev.zip && !addr.includes(ev.zip) && (!ev.location || !ev.location.includes(ev.zip))) {
          addrParts.push(ev.zip);
        }
        return addrParts.join(", ");
      }
      if (ev.note && ev.zip && ev.note.includes(ev.zip)) {
        var match = ev.note.match(/^([^.]+?\b\d{5}\b)/);
        if (match) return match[1].trim();
      }
      var parts = [];
      if (ev.venue) {
        parts.push(ev.venue);
      } else if (ev.name) {
        parts.push(ev.name);
      }
      if (ev.location) parts.push(ev.location);
      if (ev.zip && (!ev.location || !ev.location.includes(ev.zip))) parts.push(ev.zip);
      return parts.length ? parts.join(", ") : "Landrum, SC";
    }

    function generateGoogleMapsDirUrl(ev) {
      var dest = formatEventMapDestination(ev);
      return "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(dest);
    }

    function generateAppleMapsDirUrl(ev) {
      var dest = formatEventMapDestination(ev);
      return "https://maps.apple.com/?daddr=" + encodeURIComponent(dest);
    }

    /* Extracts just the street-address portion (before the first comma) from
     an event note that actually starts with one -- e.g. "575 Fairgrounds
     Rd, Spartanburg, SC 29303. Two-day punk flea market" -> "575
     Fairgrounds Rd". Same "note starts with a street address that contains
     the event's own zip" signal formatEventMapDestination already uses, so
     a venue-name-first note ("NoDa Brewing Company, 150 W 32nd St...")
     correctly yields no street rather than a wrong one. Returns "" when
     the note doesn't start with a street address, so JSON-LD (below) omits
     streetAddress entirely instead of guessing. */
    function getEventStreetAddress(ev) {
      if (ev && ev.address) return String(ev.address).trim();
      if (!ev || !ev.note || !ev.zip) return "";
      var note = String(ev.note);
      if (!/^\d/.test(note.trim())) return "";
      if (!note.includes(ev.zip)) return "";
      var match = note.match(/^([^.]+?\b\d{5}\b)/);
      if (!match) return "";
      var full = match[1].trim();
      var commaIdx = full.indexOf(",");
      return commaIdx > 0 ? full.slice(0, commaIdx).trim() : full;
    }

    /* Builds an ISO-8601 value for one of events.json's date fields, used by
     buildEventJsonLd below. The CMS's date widget collects date only (no
     time), so most events have no real start time to report -- those are
     returned as a bare "YYYY-MM-DD" (a valid, if less precise, ISO-8601
     date -- Google's own Event docs accept a date-only value; this never
     fabricates a clock time the shop owner didn't enter). When a date
     string does carry a time (as the seed data does, e.g.
     "2026-10-17T09:00:00-04:00"), the real Eastern offset for that
     specific calendar date is derived fresh via getEasternOffsetForDate
     rather than trusting whatever offset (if any) the source string
     already had -- every event here is a Landrum, SC / local market time
     regardless of what wrote the JSON. */
    function buildEventDateTimeISO(dateStr) {
      if (!dateStr) return null;
      var str = String(dateStr);
      var datePart = str.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return null;
      var timeMatch = /T(\d{2}:\d{2}:\d{2})/.exec(str);
      if (!timeMatch) return { iso: datePart, hasTime: false };

      var p = datePart.split("-").map(Number);
      var noonUtc = new Date(Date.UTC(p[0], p[1] - 1, p[2], 12));
      var offset = getEasternOffsetForDate(noonUtc);
      return {
        iso: datePart + "T" + timeMatch[1] + (offset || ""),
        hasTime: true
      };
    }

    /* location as a schema.org Place/PostalAddress -- never an `organizer`
     (Y'allternative Living is a vendor/exhibitor at these markets, not the
     host: see docs/archive/2026-09-01/research/research-E-local-discovery.md §3 on
     why marking this shop as `organizer` of a market it doesn't run is
     against Google's own content policy) and never an `offers` block
     (there is no ticket to buy) -- for a MARKET. A workshop is the shop's own
     ticketed night and gets both; see buildEventJsonLd. */
    function buildEventJsonLdLocation(ev) {
      var address = { "@type": "PostalAddress", addressCountry: "US" };
      var loc = ev && ev.location ? String(ev.location) : "";
      var locParts = loc.split(",");
      var city = locParts[0] ? locParts[0].trim() : "";
      var region = locParts[1] ? locParts[1].trim() : "";
      if (city) address.addressLocality = city;
      if (region) address.addressRegion = region;
      if (ev && ev.zip) address.postalCode = ev.zip;
      var street = getEventStreetAddress(ev);
      if (street) address.streetAddress = street;
      var place = { "@type": "Place" };
      if (ev && typeof ev.venue === "string" && ev.venue.trim()) {
        place.name = ev.venue.trim();
      }
      place.address = address;
      return place;
    }

    /* One Event JSON-LD object for one upcoming market -- see
     docs/archive/2026-09-01/research/research-E-local-discovery.md §3/§6 for the
     eligibility fields and the organizer/offers omissions. endDate is only
     included for a genuine multi-day event (ev.endDate set, same rule the
     CMS field itself documents: "only for multi-day events") -- a
     single-day market with no known closing time gets a startDate alone
     rather than a fabricated zero-duration endDate equal to its start. */
    function buildEventJsonLd(ev) {
      if (!ev || !ev.name) return null;
      var start = buildEventDateTimeISO(ev.date);
      if (!start) return null;
      var isWorkshop = ev.kind === "workshop";

      var ld = {
        "@context": "https://schema.org",
        "@type": "Event",
        name: isWorkshop ? String(ev.name) : "Y'allternative Living at " + ev.name,
        startDate: start.iso,
        eventStatus: "https://schema.org/EventScheduled",
        eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
        location: buildEventJsonLdLocation(ev)
      };
      if (ev.endDate) {
        var end = buildEventDateTimeISO(ev.endDate);
        if (end) ld.endDate = end.iso;
      }
      if (typeof ev.note === "string" && ev.note.trim()) {
        ld.description = ev.note.trim();
      }
      var rawImg = typeof ev.image === "string" ? ev.image.trim() : "";
      ld.image = /^https:\/\//i.test(rawImg)
        ? rawImg
        : rawImg
          ? "https://yallternativeliving.com/" + rawImg.replace(/^\/+/, "")
          : "https://yallternativeliving.com/assets/img/og-image.jpg";
      ld.performer = {
        "@type": "PerformingGroup",
        name: "Y'allternative Living",
        url: "https://yallternativeliving.com"
      };
      /* A workshop is the shop's OWN ticketed night, not a market it vends at,
       so the two omissions above do not apply to it: it has an organizer
       (this shop), and an offer when tickets are on sale -- here on the site
       or through an outside https link. */
      if (isWorkshop) {
        ld.organizer = {
          "@type": "Organization",
          name: "Y'allternative Living",
          url: "https://yallternativeliving.com"
        };
        var price = Number(ev.price);
        var outside = typeof ev.ticketUrl === "string" ? ev.ticketUrl.trim() : "";
        var ticketHref = /^https:\/\//i.test(outside)
          ? outside
          : ev.ticketId && ev.id
            ? "https://yallternativeliving.com/events.html#" + encodeURIComponent(ev.id)
            : "";
        if (price > 0 && ticketHref) {
          ld.offers = {
            "@type": "Offer",
            price: price.toFixed(2),
            priceCurrency: "USD",
            url: ticketHref
          };
          var availability = workshopOfferAvailability(ev);
          if (availability) ld.offers.availability = availability;
        }
      }
      return ld;
    }

    /* schema.org availability for a workshop's ticket Offer, read the way the
     ticket card reads it (workshopTicketHTML): a live count from
     /api/inventory when there is one, otherwise the CMS's "Tickets
     available", where 0 means sold out. A blank count makes no claim --
     tickets not on sale yet, or sold somewhere this site cannot see. Twin of
     workshopOfferAvailability() in scripts/build-site-data.js, which writes
     the static block; there is no on-sale date in the CMS, so no validFrom
     (red team, 2026-10-09). */
    function workshopOfferAvailability(ev) {
      if (!ev) return null;
      var SOLD_OUT = "https://schema.org/SoldOut";
      var IN_STOCK = "https://schema.org/InStock";
      if (typeof ev.liveSpots === "number" && isFinite(ev.liveSpots)) {
        return ev.liveSpots <= 0 ? SOLD_OUT : IN_STOCK;
      }
      var raw = ev.spots;
      if (raw === undefined || raw === null) return null;
      if (typeof raw === "string" && !raw.trim()) return null;
      var spots = Number(raw);
      if (!Number.isInteger(spots) || spots < 0) return null;
      return spots === 0 ? SOLD_OUT : IN_STOCK;
    }

    /* All upcoming events, JSON-LD-ready. Filters out anything buildEventJsonLd
     can't build a valid startDate for (no name, no parseable date) rather
     than emitting broken structured data for it. */
    function buildEventsJsonLd(events) {
      return (Array.isArray(events) ? events : []).map(buildEventJsonLd).filter((ld) => {
        return !!ld;
      });
    }

    /* Appends (or updates, on a re-run) a single <script type="application/
     ld+json"> in <head> carrying every upcoming event. Gated on
     site.enableEventJsonLd (admin/config.yml, default true) the same way
     every other content flag in this file is read -- see siteFlagEnabled.
     A page with no upcoming events, or the flag switched off, appends
     nothing rather than an empty/misleading script tag. */
    function injectEventJsonLd(events) {
      if (typeof document === "undefined" || !document.head) return;
      if (!siteFlagEnabled("enableEventJsonLd")) return;
      var ldObjects = buildEventsJsonLd(events);
      var script = byId("yl-event-jsonld");
      if (!ldObjects.length) {
        // The build writes a static block of the events upcoming at build
        // time, and a build only runs on a commit. Once every one of them has
        // ended, leaving that block would tell crawlers past events are still
        // scheduled (2026-12 audit), so it goes.
        if (script && script.parentNode) script.parentNode.removeChild(script);
        return;
      }
      if (!script) {
        script = document.createElement("script");
        script.id = "yl-event-jsonld";
        script.type = "application/ld+json";
        document.head.appendChild(script);
      }
      script.textContent = JSON.stringify(ldObjects.length === 1 ? ldObjects[0] : ldObjects);
    }

    /* "Invite us to your market" -- a plain mailto line under the upcoming
     events list, for market/Pride organizers browsing the page (a
     different audience than shoppers). See
     docs/archive/2026-09-01/research/research-E-local-discovery.md §6 checklist
     item 8. */
    function eventInviteOrganizerHTML() {
      return (
        '<p class="events-invite-organizer"><span data-i18n="events.hostEventCta">' +
        "Run a market, fair, or Pride event and want me at your table?</span> " +
        '<a href="mailto:events@yallternativeliving.com?subject=' +
        encodeURIComponent("Invite Y'allternative Living to your market") +
        '" data-i18n="events.inviteUs">Invite me</a>.</p>'
      );
    }

    /* Event-specific "email me the next market date" capture, distinct from the
     generic footer newsletter form.

     It used to post straight to Kit with fields[interest]=events, which meant
     the thing it promises -- the next market date, in your inbox -- depended on
     somebody remembering to write a Kit broadcast the night before every
     market. It now posts to this site's own Worker (POST /api/market-alerts),
     which stores the address and sends the day-before reminder itself from the
     same events.json this page renders from.

     Still a plain HTML POST, so it works with JavaScript off: the Worker
     answers a form post with a 303 back to ?market-alerts=saved.
     initMarketAlertForm() below upgrades it to a fetch and reads that query
     parameter, so both paths end up telling the visitor the same thing. */
    function eventEmailCaptureHTML() {
      return (
        '<form class="events-market-alert-form" id="eventsMarketAlertForm" action="/api/market-alerts" method="post">' +
        '<p class="events-market-alert-title" id="eventsMarketAlertTitle" data-i18n="events.wantNextMarketDate">Want the next market date in your inbox?</p>' +
        '<label for="events_alert_email" class="sr-only" data-i18n="events.emailForMarketDates">Email address for market dates</label>' +
        '<input type="email" id="events_alert_email" name="email" placeholder="you@email.com" required autocomplete="email" aria-describedby="eventsMarketAlertTitle eventsMarketAlertConsent">' +
        '<button class="btn btn-primary btn-sm" type="submit" data-i18n="events.emailMeNextMarketDate">Email Me the Next Market Date</button>' +
        '<p class="muted events-market-alert-consent" id="eventsMarketAlertConsent" data-i18n="events.marketAlertConsent">' +
        attrEsc(MARKET_ALERT_CONSENT) +
        "</p>" +
        '<p class="muted" id="eventsMarketAlertStatus" role="status" aria-live="polite" hidden></p>' +
        '<div class="form-hp" aria-hidden="true" inert>' +
        '<label for="events_alert_website">Leave this field blank</label>' +
        '<input type="text" id="events_alert_website" name="website_hp" tabindex="-1" autocomplete="section-hp off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" aria-hidden="true">' +
        "</div>" +
        "</form>"
      );
    }

    /* Wires the market-alert form up to fetch, and shows the no-JS round trip's
     result. Deliberately mirrors the birthday-club block in thank-you.js:
     never claim success on a response that did not say so -- the footer
     newsletter form used to show its confirmation for every outcome,
     refusals included, which is how someone ends up believing they signed up
     for something they did not. */
    function initMarketAlertForm(root) {
      var scope = root || document;
      var form = scope.querySelector ? scope.querySelector("#eventsMarketAlertForm") : null;
      var status = scope.querySelector ? scope.querySelector("#eventsMarketAlertStatus") : null;
      if (!status) return;

      function say(message, isError, i18nKey) {
        if (i18nKey && status.setAttribute) {
          status.setAttribute("data-i18n", i18nKey);
        } else if (status.removeAttribute) {
          status.removeAttribute("data-i18n");
        }
        status.textContent = message;
        status.hidden = false;
        /* A failure has to be announced as one: role="status" is polite and
         does not imply severity. */
        status.setAttribute("role", isError ? "alert" : "status");
      }

      try {
        var landed = new URLSearchParams(window.location.search).get("market-alerts");
        if (landed === "saved") {
          say(
            tr("market.saved", "You're on the list. We'll write the day before each market."),
            false,
            "market.saved"
          );
        } else if (landed === "error") {
          say(
            tr("market.check", "That didn't save. Check the email address and try again."),
            true,
            "market.check"
          );
        }
      } catch {
        /* A URL we cannot parse is not worth breaking the page over. */
      }

      if (!form || !form.addEventListener) return;
      if (form.dataset && form.dataset.ylAlertBound === "1") return;
      if (form.dataset) form.dataset.ylAlertBound = "1";

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        var emailInput = form.querySelector('input[name="email"]');
        var honeypot = form.querySelector('input[name="website_hp"]');
        if (honeypot && honeypot.value) return; /* silent, same as every other form here */

        var email = emailInput ? String(emailInput.value || "").trim() : "";
        if (!email) {
          say(
            tr("market.need", "We need an email address to send the reminder to."),
            true,
            "market.need"
          );
          return;
        }

        var button = form.querySelector('button[type="submit"]');
        var label = button ? button.textContent : "";
        if (button) {
          button.disabled = true;
          button.textContent = tr("market.saving", "Saving...");
        }

        var marketPayload = { email: email };
        waitForFormTurnstile(form)
          .then((marketTs) => {
            if (marketTs) marketPayload["cf-turnstile-response"] = marketTs;
            return callFetchWithTimeoutJson(form.action, {
              method: "POST",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify(marketPayload)
            });
          })
          .then((result) => {
            var body =
              result.isJson && result.data && typeof result.data === "object" ? result.data : {};
            resetFormTurnstile(form);
            if (button) {
              button.disabled = false;
              button.textContent = label;
            }
            if (result.ok && body.ok) {
              say(
                body.message ||
                  tr("market.saved", "You're on the list. We'll write the day before each market."),
                false,
                body.message ? null : "market.saved"
              );
              if (emailInput) emailInput.value = "";
              /* Confirmed saves only -- never the honeypot branch, never a
               refusal. No properties: the only thing anyone could attach here
               is the address that was just typed in. */
              if (window.plausible) {
                window.plausible("Market Alert Signup");
              }
            } else {
              say(
                body.error || tr("market.error", "That didn't save. Please try again in a moment."),
                true,
                body.error ? null : "market.error"
              );
            }
          })
          .catch(() => {
            resetFormTurnstile(form);
            if (button) {
              button.disabled = false;
              button.textContent = label;
            }
            say(
              tr("market.conn", "That didn't save. Please check your connection and try again."),
              true,
              "market.conn"
            );
          });
      });
    }

    /* eventStartTimeLabel and eventDateLabelWithTime live in
       assets/js/event-time-utils.js (passed via S or window.YL_EVENT_TIME_UTILS). */

    function resolveEventDetails(ev) {
      var venue = ev && ev.venue ? String(ev.venue).trim() : "";
      var street = ev && ev.address ? String(ev.address).trim() : "";
      var rawNote = ev && ev.note ? String(ev.note).trim() : "";
      var note = rawNote;

      if ((!venue || !street) && rawNote) {
        var m = rawNote.match(/^([^.]+?\b(?:[A-Z]{2}\s+\d{5}|\d{5})\b)\.?\s*(.*)$/);
        if (m) {
          var addrPart = m[1].trim();
          var rest = m[2] ? m[2].trim() : "";
          var chunks = addrPart.split(/\s*,\s*/);
          var locStr = ev && ev.location ? ev.location.toLowerCase() : "";
          var zipStr = ev && ev.zip ? String(ev.zip).trim() : "";
          var remaining = [];
          for (var i = 0; i < chunks.length; i++) {
            var c = chunks[i].trim();
            var cLower = c.toLowerCase();
            if (zipStr && c === zipStr) continue;
            if (/^[A-Z]{2}\s+\d{5}$/i.test(c)) continue;
            if (locStr && (locStr.includes(cLower) || cLower.includes(locStr))) continue;
            if (/^(?:NC|SC|GA|TN|VA)\b/i.test(c) && /\d{5}/.test(c)) continue;
            remaining.push(c);
          }
          if (!venue && !street) {
            if (remaining.length >= 2) {
              venue = remaining[0];
              street = remaining.slice(1).join(", ");
            } else if (remaining.length === 1) {
              if (/\d/.test(remaining[0])) {
                street = remaining[0];
              } else {
                venue = remaining[0];
              }
            }
          } else if (!street && remaining.length) {
            street = remaining.join(", ");
          }
          note = rest;
        }
      }

      if (street && ev && ev.location) {
        var locParts = ev.location.split(/\s*,\s*/);
        for (var j = 0; j < locParts.length; j++) {
          var lp = locParts[j].trim();
          if (lp && street.includes(lp)) {
            /* `(?!\w)`, not `\b`: after a piece ending in punctuation --
             "Asheville (NC)" -- `\b` needs a word character next, so at the
             end of the street it never matched and the city showed twice.
             Same rule as build-site-data.js's locationPartPattern(). */
            street = street
              .replace(new RegExp(",?\\s*" + escapeRegExp(lp) + "(?!\\w)", "gi"), "")
              .trim();
          }
        }
      }

      return {
        venue: venue,
        street: street,
        note: note
      };
    }

    function formatTicketPrice(price) {
      return (
        "$" + (Math.round(price * 100) % 100 === 0 ? String(Math.round(price)) : price.toFixed(2))
      );
    }

    /* The ticket half of a workshop card -- a workshop from the CMS's
     "Workshops & classes" list, folded into the upcoming calendar by the
     build with kind "workshop" (scripts/build-site-data.js
     mergeWorkshopsIntoUpcoming). Three cases:
       - tickets sold here (`ticketId`): a cart button for that line, which
         workers/checkout.js prices from the same CMS entry
         (workers/state/tickets.js) -- the price on the button is display only;
       - tickets sold elsewhere (`ticketUrl`, e.g. Square): a link out;
       - no price yet: "Tickets coming soon".
     `ev.liveSpots` is the live count from /api/inventory once it has
     answered. The CMS number is where the count STARTED, so it is never shown
     as what is left -- only a live count says "Only 3 spots left" or sells
     out the button (a CMS count of 0 is the one static exception: nothing was
     ever on sale). Returns `{ info, cta }`. */
    function workshopTicketHTML(ev) {
      /* The image a ticket line shows in the cart/waitlist modal when the workshop has none. */
      var TICKET_IMAGE = "assets/img/logo.png";
      var ticket = classifyWorkshopTicket(ev, {
        requireId: true,
        lowStock: LOW_STOCK_THRESHOLD,
        safeUrl: safeUrl
      });
      var priceText = ticket.priceText;
      var info = priceText
        ? '<p class="event-price"><strong>' + priceText + "</strong> per person</p>"
        : "";
      if (ticket.state === "sold-out") {
        return {
          info: info + '<p class="event-spots sold-out">Sold out</p>',
          cta: siteFlagEnabled("enableRestockAlerts")
            ? '<button type="button" class="btn btn-outline btn-sm btn-block yl-notify-toggle"' +
              ' data-notify-for="' +
              attrEsc(ev.ticketId) +
              '" data-notify-name="' +
              attrEsc(ev.name) +
              '" data-notify-image="' +
              attrEsc(ev.image || TICKET_IMAGE) +
              '">Join Waitlist</button>'
            : '<button type="button" class="btn btn-outline btn-sm btn-block" disabled>Sold Out</button>'
        };
      }
      if (ticket.state === "low-stock" || ticket.state === "available") {
        if (ticket.state === "low-stock") {
          info +=
            '<p class="event-spots low-stock">Only ' +
            ticket.left +
            (ticket.left === 1 ? " spot" : " spots") +
            " left</p>";
        }
        return {
          info: info,
          cta:
            '<button type="button" class="btn btn-primary btn-sm btn-block yl-add-item event-ticket-btn"' +
            ' data-item-id="' +
            attrEsc(ev.ticketId) +
            '" data-item-name="' +
            attrEsc("Ticket: " + ev.name) +
            '" data-item-price="' +
            attrEsc(String(ticket.price)) +
            '" data-item-image="' +
            attrEsc(ev.image || TICKET_IMAGE) +
            '" data-item-categories="workshops"' +
            (ticket.maxQty !== null ? ' data-item-max-quantity="' + ticket.maxQty + '"' : "") +
            (priceText
              ? ' data-i18n-tpl="tpl.buyTickets" data-i18n-vars="' +
                i18nVarsAttr({ price: priceText }) +
                '"'
              : "") +
            ">Buy Tickets — " +
            priceText +
            "</button>"
        };
      }
      if (ticket.state === "external") {
        return {
          info: info,
          cta:
            '<a class="btn btn-primary btn-sm btn-block" href="' +
            attrEsc(ticket.ticketUrl) +
            '" target="_blank" rel="noopener noreferrer">' +
            (priceText
              ? '<span data-i18n-tpl="tpl.getTickets" data-i18n-vars="' +
                i18nVarsAttr({ price: priceText }) +
                '">Get Tickets — ' +
                priceText +
                "</span>"
              : "Get Tickets") +
            '<span class="sr-only"> (opens in new tab)</span></a>'
        };
      }
      return { info: info + '<p class="event-spots">Tickets coming soon</p>', cta: "" };
    }

    /* Fills the Workshops & Classes grid and shows its section only while
     there is one to show, then asks /api/inventory how many spots are left
     for the ones selling tickets here and redraws with the live counts. No
     `reveal` on these cards: the section is un-hidden by script, and a fade
     from opacity 0 there reads as blank space (scripts/reveal-check.js). */
    /* The link a workshop's Share button hands out: its own card on the events
     page. The card carries the id (eventCardHTML), and scrollToLinkedEvent()
     brings it into view once the script has drawn it. */
    function eventShareUrl(ev) {
      var origin =
        window.location && window.location.origin && /^https?:/.test(window.location.origin)
          ? window.location.origin
          : "https://yallternativeliving.com";
      return origin + "/events.html#" + encodeURIComponent(ev.id || "");
    }

    function eventShareText(ev) {
      var bits = [ev.dateLabel || ev.date, ev.venue || ev.location].filter(Boolean);
      var price = Number(ev.price);
      if (ev.kind === "workshop" && isFinite(price) && price > 0) {
        bits.push("tickets " + formatTicketPrice(price));
      }
      return ev.name + (bits.length ? " — " + bits.join(" · ") : "");
    }

    /* Share (every upcoming card): the phone's own share sheet where there is one (Messages,
     Instagram, Facebook...), otherwise the link is copied and the button
     says so; a browser that allows neither shows it to copy by hand. One
     listener for the page, since the cards are redrawn with live counts. */
    function shareEvent(ev, btn) {
      var url = eventShareUrl(ev);
      var text = eventShareText(ev);
      if (window.plausible) {
        window.plausible("Event Shared", { props: { event: ev.id || "" } });
      }
      function copied() {
        if (!btn) return;
        var label = btn.querySelector(".event-share-label");
        var was = label ? label.textContent : "";
        btn.classList.add("is-copied");
        if (label) label.textContent = "Link copied";
        setTimeout(function () {
          btn.classList.remove("is-copied");
          if (label) label.textContent = was;
        }, 2500);
      }
      function copyLink() {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          navigator.clipboard.writeText(url).then(copied, function () {
            prompt("Copy this link to share:", url);
          });
          return;
        }
        prompt("Copy this link to share:", url);
      }
      if (navigator.share) {
        navigator
          .share({ title: ev.name + " · Y'allternative Living", text: text, url: url })
          .catch((err) => {
            /* Dismissed (AbortError): nothing to do. Anything else -- a
             NotAllowedError in an in-app browser or an iframe, say -- means
             the share sheet never opened, so copy the link instead of
             leaving the button dead (red team, 2026-10-08). */
            if (err && err.name === "AbortError") return;
            copyLink();
          });
        return;
      }
      copyLink();
    }

    function wireEventShare(container, list) {
      if (!container || container.getAttribute("data-share-wired") === "1") return;
      container.setAttribute("data-share-wired", "1");
      container.addEventListener("click", (e) => {
        var btn = e.target?.closest?.(".event-share-btn");
        if (!btn) return;
        var id = btn.getAttribute("data-share-event");
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].id === id) {
            shareEvent(list[i], btn);
            return;
          }
        }
      });
    }

    /* events.html#<id> -- a shared workshop link, or a search result. The
     browser looks for the anchor before main.js has drawn the cards, so it
     lands at the top; scroll to the card once it exists. */
    function scrollToLinkedEvent() {
      var hash = window.location && window.location.hash ? window.location.hash.slice(1) : "";
      if (!hash) return;
      var id;
      try {
        id = decodeURIComponent(hash);
      } catch {
        return;
      }
      var card = byId(id);
      if (card && card.classList && card.classList.contains("event-card") && card.scrollIntoView) {
        card.scrollIntoView({ block: "start" });
      }
    }

    function renderWorkshops(container, list) {
      var section = byId("workshopsSection");
      function draw() {
        container.innerHTML = list
          .map((ev) => {
            return eventCardHTML(ev, { noReveal: true });
          })
          .join("");
      }
      draw();
      if (section) section.hidden = !list.length;
      wireEventShare(container, list);
      var selling = list.filter((ev) => {
        return ev && ev.ticketId;
      });
      if (!selling.length || !liveStockEnabled()) return;
      fetch(LIVE_INVENTORY_URL, { headers: { Accept: "application/json" }, cache: "no-store" })
        .then((res) => {
          return res && res.ok ? res.json() : null;
        })
        .then(function (payload) {
          var live = payload && payload.products;
          if (!live || typeof live !== "object") return;
          var moved = false;
          selling.forEach((ev) => {
            var row = live[ev.ticketId];
            /* Only a number is a count -- the same rule applyLiveInventory
             keeps for products: a broken answer never sells out a night. */
            if (!row || row.tracked !== true || typeof row.available !== "number") return;
            if (!isFinite(row.available) || row.available < 0) return;
            ev.liveSpots = Math.floor(row.available);
            moved = true;
          });
          if (moved) draw();
        })
        .catch(() => {
          /* The cards stand as drawn. */
        });
    }

    /* A workshop's "What's included" list and "Good to know" line, from the
     CMS fields of the same names. Both optional; blank items are skipped. */
    function workshopDetailsHTML(ev) {
      var items = Array.isArray(ev.includes)
        ? ev.includes
            .map((it) => {
              return typeof it === "string" ? it.trim() : "";
            })
            .filter(Boolean)
        : [];
      var html = "";
      if (items.length) {
        html +=
          '<p class="event-includes-label">What\'s included</p>' +
          '<ul class="event-includes">' +
          items
            .map((it) => {
              return "<li>" + attrEsc(it) + "</li>";
            })
            .join("") +
          "</ul>";
      }
      var good = typeof ev.goodToKnow === "string" ? ev.goodToKnow.trim() : "";
      if (good) html += '<p class="event-goodtoknow">' + attrEsc(good) + "</p>";
      return html;
    }

    function eventCardHTML(ev, opts) {
      var isPast = Boolean(opts && opts.past);
      var gCalUrl = generateGoogleCalendarUrl(ev);
      var icsUri = generateIcsDataUri(ev);
      var icsFilename = getEventIcsFilename(ev);
      var gMapsUrl = generateGoogleMapsDirUrl(ev);
      var appleMapsUrl = generateAppleMapsDirUrl(ev);
      var pickupParam = encodeURIComponent(ev.id || ev.name || "Pop-up Market");

      /* Search results deep-link to events.html#<id>, so the card carries it. */
      var idAttr = ev.id ? ' id="' + attrEsc(ev.id) + '"' : "";

      var isWorkshop = ev.kind === "workshop";
      var ticket = isWorkshop && !isPast ? workshopTicketHTML(ev) : { info: "", cta: "" };

      var details = resolveEventDetails(ev);
      var venue = details.venue;
      var street = details.street;
      /* A past card no longer invites anyone to "come find our table"
       (2026-12 audit); build-site-data.js trims the static cards the same way. */
      var note = isPast
        ? String(details.note || "")
            .replace(/\s*Come find our table\.?\s*$/i, "")
            .trim()
        : details.note;

      var venueAddressHtml = "";
      if (venue && street) {
        venueAddressHtml =
          '<p class="event-venue-address">' +
          '<span class="event-place">' +
          attrEsc(venue) +
          '</span> <span class="event-addr-divider" aria-hidden="true">·</span> <span class="event-street">' +
          attrEsc(street) +
          "</span>" +
          "</p>";
      } else if (venue) {
        venueAddressHtml =
          '<p class="event-venue-address"><span class="event-place">' +
          attrEsc(venue) +
          "</span></p>";
      } else if (street) {
        venueAddressHtml =
          '<p class="event-venue-address"><span class="event-street">' +
          attrEsc(street) +
          "</span></p>";
      }

      /* A past market is a record of where the table has been. It gets no
       "Reserve / Pick Up", calendar or RSVP buttons and no directions --
       every one of those used to be rendered for past dates too, offering
       pickup at a booth that had already been packed up. */
      var nowMs = opts && typeof opts.nowMs === "number" ? opts.nowMs : undefined;
      var pickupClosed =
        !isPast &&
        typeof eventTimeUtils.isPickupCutoffPassed === "function" &&
        eventTimeUtils.isPickupCutoffPassed(ev, nowMs);
      var lang =
        (typeof window !== "undefined" && window.YL_TRANSLATOR?.getCurrentLanguage?.()) || "en";
      var cutoffLabel =
        !isPast && typeof eventTimeUtils.formatPickupCutoff === "function"
          ? eventTimeUtils.formatPickupCutoff(ev, lang)
          : "";
      var pickupCutoffHtml = isPast
        ? ""
        : pickupClosed
          ? '<p class="event-goodtoknow event-pickup-cutoff">' +
            (ev.kind === "workshop"
              ? "Pre-order pickup for this event has closed."
              : "Pre-order pickup for this market has closed — shop in person at the booth!") +
            "</p>"
          : cutoffLabel
            ? '<p class="event-goodtoknow event-pickup-cutoff"><span>Pre-order pickup closes</span> ' +
              attrEsc(cutoffLabel) +
              "</p>"
            : "";
      var pickupCtaHtml = pickupClosed
        ? ""
        : '<a class="btn ' +
          (ticket.cta ? "btn-outline" : "btn-primary") +
          ' btn-sm btn-block" href="shop.html?pickup_market=' +
          pickupParam +
          '#shop-catalog">' +
          '<svg class="yl-icon" width="12" height="12" ' +
          _S.a +
          ">" +
          _S.cart +
          "</svg> " +
          // A workshop has no booth: the order is picked up at the night itself.
          (ev.kind === "workshop"
            ? "Order Ahead / Pick Up Here"
            : "Reserve / Pick Up at This Booth") +
          "</a>";
      var actionsHtml = isPast
        ? ""
        : '<div class="event-actions-row">' +
          '<div class="event-cta-main">' +
          ticket.cta +
          pickupCtaHtml +
          (safeUrl(ev.url)
            ? '<a class="btn btn-outline btn-sm btn-block" href="' +
              attrEsc(safeUrl(ev.url)) +
              '" target="_blank" rel="noopener noreferrer">More Info / RSVP<span class="sr-only"> (opens in new tab)</span></a>'
            : "") +
          "</div>" +
          '<div class="event-calendar-row">' +
          '<div class="event-calendar-pills">' +
          '<a class="event-cal-btn" href="' +
          attrEsc(gCalUrl) +
          '" target="_blank" rel="noopener noreferrer" title="Add to Google Calendar">' +
          '<svg class="yl-icon" width="12" height="12" ' +
          _S.a +
          '><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg> ' +
          '<span class="cal-btn-visible" aria-hidden="true">Google Calendar</span>' +
          '<span class="sr-only">Add to Google Calendar<span class="sr-only"> (opens in new tab)</span></span>' +
          "</a>" +
          '<a class="event-cal-btn" href="' +
          attrEsc(icsUri) +
          '" download="' +
          attrEsc(icsFilename) +
          '" title="iCal / Apple Calendar (.ics)">' +
          '<svg class="yl-icon" width="12" height="12" ' +
          _S.a +
          '><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> ' +
          '<span class="cal-btn-visible" aria-hidden="true">Apple / iCal</span>' +
          '<span class="sr-only">iCal / Apple Calendar (.ics)</span>' +
          "</a>" +
          "</div>" +
          "</div>" +
          "</div>";

      return (
        '<article class="card event-card' +
        (opts && opts.noReveal ? "" : " reveal") +
        '"' +
        idAttr +
        ">" +
        (isPast
          ? ""
          : '<button type="button" class="event-share-btn" data-share-event="' +
            attrEsc(ev.id || "") +
            '" title="Share">' +
            '<svg class="yl-icon" width="16" height="16" ' +
            _S.a +
            '><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>' +
            '<span class="sr-only event-share-label">Share ' +
            attrEsc(ev.name || "this event") +
            "</span>" +
            "</button>") +
        '<div class="card-body">' +
        '<span class="card-cat">' +
        attrEsc(ev.type || (isWorkshop ? "Workshop" : "Pop-Up Market")) +
        "</span>" +
        "<h3>" +
        attrEsc(ev.name) +
        "</h3>" +
        '<p class="event-date"><time datetime="' +
        (attrEsc(ev.date) || "") +
        '">' +
        '<svg class="yl-icon" width="13" height="13" ' +
        _S.a +
        '><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg> ' +
        attrEsc(eventDateLabelWithTime(ev)) +
        "</time></p>" +
        (ev.location
          ? '<p class="event-location"><span class="event-venue-name"><svg class="yl-icon" width="13" height="13" ' +
            _S.a +
            ">" +
            _S.pin +
            "</svg> " +
            attrEsc(ev.location) +
            "</span></p>"
          : "") +
        venueAddressHtml +
        (isPast || !ev.location
          ? ""
          : '<p class="event-directions-links"><a class="event-map-link" href="' +
            attrEsc(gMapsUrl) +
            '" target="_blank" rel="noopener noreferrer" aria-label="Get directions to ' +
            attrEsc(ev.name) +
            ' on Google Maps" data-i18n-tpl-aria-label="tpl.directionsGoogle" data-i18n-vars="' +
            i18nVarsAttr({ event: ev.name }) +
            '">Google Maps<span class="sr-only"> directions (opens in new tab)</span></a> · <a class="event-map-link" href="' +
            attrEsc(appleMapsUrl) +
            '" target="_blank" rel="noopener noreferrer" aria-label="Get directions to ' +
            attrEsc(ev.name) +
            ' on Apple Maps" data-i18n-tpl-aria-label="tpl.directionsApple" data-i18n-vars="' +
            i18nVarsAttr({ event: ev.name }) +
            '">Apple Maps<span class="sr-only"> directions (opens in new tab)</span></a></p>') +
        (note ? '<p class="event-desc">' + attrEsc(note) + "</p>" : "") +
        (isWorkshop && !isPast ? workshopDetailsHTML(ev) : "") +
        ticket.info +
        pickupCutoffHtml +
        actionsHtml +
        "</div>" +
        "</article>"
      );
    }

    publishHelpers();

    return {
      MARKET_ALERT_CONSENT: MARKET_ALERT_CONSENT,
      initEventsPage: initEventsPage,
      extractEventState: extractEventState,
      renderEventsFilterBar: renderEventsFilterBar,
      renderPastEventsCarousel: renderPastEventsCarousel,
      setupPastEventsRotation: setupPastEventsRotation,
      getEventDateParts: getEventDateParts,
      getNextDayStr: getNextDayStr,
      getCalendarDates: getCalendarDates,
      calendarLocation: calendarLocation,
      getCalendarTimes: getCalendarTimes,
      generateGoogleCalendarUrl: generateGoogleCalendarUrl,
      escapeIcsText: escapeIcsText,
      foldIcsLine: foldIcsLine,
      generateIcsContent: generateIcsContent,
      generateIcsDataUri: generateIcsDataUri,
      getEventIcsFilename: getEventIcsFilename,
      formatEventMapDestination: formatEventMapDestination,
      generateGoogleMapsDirUrl: generateGoogleMapsDirUrl,
      generateAppleMapsDirUrl: generateAppleMapsDirUrl,
      getEventStreetAddress: getEventStreetAddress,
      buildEventDateTimeISO: buildEventDateTimeISO,
      buildEventJsonLdLocation: buildEventJsonLdLocation,
      buildEventJsonLd: buildEventJsonLd,
      workshopOfferAvailability: workshopOfferAvailability,
      buildEventsJsonLd: buildEventsJsonLd,
      injectEventJsonLd: injectEventJsonLd,
      eventInviteOrganizerHTML: eventInviteOrganizerHTML,
      eventEmailCaptureHTML: eventEmailCaptureHTML,
      initMarketAlertForm: initMarketAlertForm,
      eventCardHTML: eventCardHTML,
      shareEvent: shareEvent,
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

  root.YL_EVENTS_ENGINE = makeEventsEngine;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeEventsEngine;
  }
})(typeof window !== "undefined" ? window : globalThis);
