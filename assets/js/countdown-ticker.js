/* global module */
/**
 * @fileoverview Market countdown ticker and events-page countdown banner.
 * Loaded only by index.html, shop.html, and events.html as a plain deferred
 * <script> BEFORE main.js.
 *
 * Publishes window.YL_COUNTDOWN_TICKER (called once by main.js). In Node (the
 * unit tests) main.js imports it with require("./countdown-ticker.js").
 */
((root) => {
  "use strict";

  var makeCountdownTicker = (S) => {
    S = S || {};
    var {
      _S,
      attrEsc,
      byId,
      eventEndMs,
      eventStartMs,
      rootAbsLink,
      todayInEastern,
      updateAnnouncementCrowding
    } = S;

    function pickNextEvent(list, todayStr, nowMs) {
      var now = typeof nowMs === "number" ? nowMs : Date.now();
      var best = null;
      (list || []).forEach((evt) => {
        if (!evt || !evt.date) return;
        /* Same cutoff the events.html list uses (see the auto-promote block):
           a multi-day market stays the "next" pop-up through its final day,
           so day two reads as happening now instead of skipping ahead to the
           following event while the list right below it still shows the market
           that's open today. */
        if (String(evt.endDate || evt.date).slice(0, 10) < todayStr) return;
        /* ...but not past its closing time on that last day: the hero said
           "HAPPENING NOW" all evening after a 4pm close (2026-12 audit). */
        var endMs = eventEndMs(evt);
        if (endMs !== null && !isNaN(endMs) && endMs <= now) return;
        var t = eventStartMs(evt);
        if (isNaN(t)) return;
        /* Take the SOONEST event, not merely the first one in the array.
           events.json is hand-ordered through the CMS, so an event Savanna
           adds out of sequence would otherwise have the hero counting down to
           a date weeks away while events.html -- which sorts -- names a
           different pop-up as the next one. */
        if (!best || t < best.startTime) best = { event: evt, startTime: t };
      });
      return best;
    }

    /* The countdown's wording, shared by the hero ticker and the events-page
       banner. They used to format separately and drifted: the banner said
       "1 Day, 01 Hour" while the hero said "1 Days, 01 Hours", and under a
       minute both said "00 Mins". One rule now: the leading unit is unpadded,
       the second is zero-padded ("3 Days, 03 Hours"), a value of 1 takes the
       singular, and under a minute there are no units at all -- the callers
       say "Less than a minute" instead.

       The unit words are literals here on purpose: the hero's text nodes
       ("Day,", "Hours until", ...) are matched against en.json by
       translator.js, and assets/data/i18n-runtime-strings.json verifies each
       of them against this file. */
    function countdownParts(remMs) {
      var totalMin = Math.floor(Math.max(0, Number(remMs) || 0) / 60000);
      if (totalMin < 1) return [];
      var d = Math.floor(totalMin / 1440);
      var h = Math.floor((totalMin % 1440) / 60);
      var m = totalMin % 60;
      var DAY = ["days", "Day", "Days"];
      var HOUR = ["hours", "Hour", "Hours"];
      var MIN = ["minutes", "Min", "Mins"];
      var units =
        d >= 1
          ? [
              [DAY, d],
              [HOUR, h]
            ]
          : h > 0
            ? [
                [HOUR, h],
                [MIN, m]
              ]
            : [[MIN, m]];
      return units.map((u, i) => {
        var n = u[1];
        return {
          unit: u[0][0],
          value: i === 0 || n >= 10 ? String(n) : "0" + n,
          word: n === 1 ? u[0][1] : u[0][2]
        };
      });
    }

    /* The hero ticker's inner HTML: one span per unit, so the digits keep
       their ids (#yl-countdown-days / -hours / -minutes). */
    /* `place` is optional and gets its own span so a phone can drop it: the
       name, the countdown and "(Greenville, SC)" wrapped the sticky bar to
       three lines (61px, 15% of a 375px-wide screen) in the 2026-12 audit. */
    /* The events-page banner names the next event; this makes that name a
       link to the event's own card further down the page, which is where the
       tickets, directions and calendar buttons are. The banner used to be a
       dead end: on a workshop night it counted down to an event whose card
       sat three phone screens below it, under two markets a week away
       (rendered-page audit, 2026-12-11). Cards carry id="<event id>". */
    function countdownCardName(evt) {
      var name = attrEsc((evt && evt.name) || "");
      var id = evt && typeof evt.id === "string" ? evt.id : "";
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) return name;
      return '<a class="countdown-card-link" href="#' + attrEsc(id) + '">' + name + "</a>";
    }

    function countdownHeroHtml(parts, detailsText, place) {
      var details =
        '<span id="heroEventDetails">' +
        attrEsc(detailsText) +
        (place ? '<span class="hero-event-place"> (' + attrEsc(place) + ")</span>" : "") +
        "</span>";
      if (!parts.length) return "Less than a minute until " + details;
      return (
        parts
          .map((p, i) => {
            return (
              '<span id="yl-countdown-' +
              p.unit +
              '">' +
              p.value +
              "</span> " +
              p.word +
              (i < parts.length - 1 ? ", " : " until ")
            );
          })
          .join("") + details
      );
    }

    /* The events banner's "3 Days, 03 Hours" (it adds " until pop-up"). */
    function countdownBannerTime(parts) {
      if (!parts.length) return "Less than a minute";
      return parts
        .map((p) => {
          return p.value + " " + p.word;
        })
        .join(", ");
    }

    function initCountdownTicker() {
      var tickerContainer = byId("yl-countdown-ticker");
      var bannerContainer = byId("eventsCountdownBanner");
      if (!tickerContainer && !bannerContainer) return;

      var upcomingList =
        window.YL_EVENTS && window.YL_EVENTS.upcoming ? window.YL_EVENTS.upcoming : [];
      var picked = pickNextEvent(upcomingList, todayInEastern());
      var nextEvt = picked ? picked.event : null;
      /* A workshop is a ticketed night, not a pop-up: the countdown names it
         as what it is. */
      var nextKindWord = nextEvt && nextEvt.kind === "workshop" ? "workshop" : "pop-up";
      var targetTime = picked ? picked.startTime : 0;
      var countdownIntervalId = null;

      function renderFallback() {
        if (countdownIntervalId !== null) {
          clearInterval(countdownIntervalId);
          countdownIntervalId = null;
        }
        if (tickerContainer) {
          var timerEl = byId("heroCountdownTimer");
          if (timerEl) {
            timerEl.textContent =
              "Stay tuned for new confirmed market dates! | Handcrafted in Landrum, SC";
          }
          if (typeof tickerContainer.querySelector === "function") {
            var badgeEl = tickerContainer.querySelector(".ticker-badge");
            if (badgeEl) {
              badgeEl.innerHTML = '<span data-i18n="home.nextPopUp">NEXT POP-UP:</span>';
            }
          }
          if (
            tickerContainer.classList &&
            typeof tickerContainer.querySelector === "function" &&
            tickerContainer.querySelector(".announcement-segment")
          ) {
            tickerContainer.classList.add("is-fallback-countdown");
          }
        }
        if (bannerContainer) {
          bannerContainer.hidden = true;
          bannerContainer.innerHTML = "";
        }
        updateAnnouncementCrowding();
      }

      if (!nextEvt) {
        renderFallback();
        return;
      }
      if (bannerContainer) {
        bannerContainer.hidden = false;
      }
      if (tickerContainer && tickerContainer.classList) {
        tickerContainer.classList.remove("is-fallback-countdown");
      }

      /* .countdown-card has no rule in styles.css -- the card is drawn entirely
         by these inline styles. The "in progress today" branch below used to
         emit the bare class with nothing on it, so from 9am on a market day the
         banner dropped its panel, border and rendered as raw text. Shared here
         so both states of the same card stay identical.

         Left-aligned, not centred: the card sits directly under the
         left-aligned "Upcoming Pop-Ups" heading and above left-aligned event
         cards, and every page title and section heading on the site shares
         that left edge. A centred block there put two alignment axes on one
         screen (2026-09-03). */
      var countdownCardStyle =
        "background: var(--ink-3); color: var(--paper); border: 1px solid var(--hide); border-radius: var(--radius-md); padding: 1.25rem; margin-bottom: 1.5rem; text-align: left;";

      function update() {
        var now = Date.now();
        var todayStr = todayInEastern();
        var endMs = nextEvt ? eventEndMs(nextEvt) : null;
        var isPastEnd =
          !nextEvt ||
          String(nextEvt.endDate || nextEvt.date || "").slice(0, 10) < todayStr ||
          (endMs !== null && !isNaN(endMs) && endMs <= now);
        if (isPastEnd) {
          var repicked = pickNextEvent(upcomingList, todayStr, now);
          nextEvt = repicked ? repicked.event : null;
          nextKindWord = nextEvt && nextEvt.kind === "workshop" ? "workshop" : "pop-up";
          targetTime = repicked ? repicked.startTime : 0;
          if (!nextEvt) {
            renderFallback();
            return;
          }
        }
        var rem = targetTime - now;
        var timerEl = tickerContainer ? byId("heroCountdownTimer") : null;
        var iconHtml = nextEvt.emoji
          ? '<span class="ticker-emoji" aria-hidden="true" style="margin-right: 4px;">' +
            attrEsc(nextEvt.emoji) +
            "</span>"
          : '<svg class="yl-icon" width="13" height="13" ' + _S.a + ">" + _S.bolt + "</svg> ";

        if (rem <= 0) {
          if (tickerContainer) {
            if (timerEl) {
              var livePlace = nextEvt.venue || nextEvt.location || "";
              var liveText = livePlace ? nextEvt.name + " \u00b7 " + livePlace : nextEvt.name;
              timerEl.innerHTML =
                '<a href="/events.html" style="color: inherit; text-decoration: underline;">' +
                attrEsc(liveText) +
                "</a>";
            }
            /* The badge next to it is baked into the HTML as "NEXT POP-UP:",
               which reads wrong once the pop-up is the one happening right now.
               Match the events-page banner, which already says "Happening Now". */
            var badgeEl = tickerContainer.querySelector(".ticker-badge");
            if (badgeEl) {
              badgeEl.innerHTML =
                iconHtml + '<span data-i18n="home.happeningNow">HAPPENING NOW:</span>';
            }
          }
          if (bannerContainer) {
            var placePart = [nextEvt.venue, nextEvt.location].filter(Boolean).join(", ");
            var liveSub =
              [placePart, nextEvt.dateLabel].filter(Boolean).join(" \u00b7 ") ||
              "Come find our table today.";
            bannerContainer.innerHTML =
              '<div class="countdown-card" style="' +
              countdownCardStyle +
              '"><span class="card-cat" style="color: var(--whiskey); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.1em; font-weight: 700;">Happening Now</span>' +
              '<p class="countdown-card-title" style="margin: 0.4rem 0 0.6rem; font-family: var(--font-heading);">' +
              countdownCardName(nextEvt) +
              "</p>" +
              '<p style="margin: 0;">' +
              attrEsc(liveSub) +
              "</p></div>";
          }
          updateAnnouncementCrowding();
          return;
        }

        if (tickerContainer) {
          var tickerBadgeEl = tickerContainer.querySelector(".ticker-badge");
          if (tickerBadgeEl) {
            tickerBadgeEl.innerHTML =
              iconHtml +
              (nextKindWord === "workshop"
                ? '<span data-i18n="home.nextWorkshop">NEXT WORKSHOP:</span>'
                : '<span data-i18n="home.nextPopUp">NEXT POP-UP:</span>');
          }
        }

        /* Adaptive precision: when an event is >=24 hours away, minutes are omitted
           to reduce mobile banner crowding and eliminate artificial tick urgency.
           When <24 hours away, hours and minutes provide relevant countdown
           precision, dropping to minutes only under 1 hour. */
        var parts = countdownParts(rem);

        if (tickerContainer && timerEl) {
          /* One link, the whole countdown: the bar shipped as a link to the
             events page and stopped being one the moment this line replaced
             its contents. */
          timerEl.innerHTML =
            '<a class="ticker-link" href="' +
            attrEsc(rootAbsLink("events.html")) +
            '">' +
            countdownHeroHtml(parts, nextEvt.name, nextEvt.location || "") +
            "</a>";
        }

        if (bannerContainer) {
          var timeStr = countdownBannerTime(parts);
          var nextAppCatHtml = nextEvt.emoji
            ? '<span aria-hidden="true" style="margin-right: 4px;">' +
              attrEsc(nextEvt.emoji) +
              "</span>Next Live Appearance"
            : "Next Live Appearance";
          bannerContainer.innerHTML =
            '<div class="countdown-card" style="' +
            countdownCardStyle +
            '">' +
            '  <span class="card-cat" style="color: var(--whiskey); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.1em; font-weight: 700;">' +
            nextAppCatHtml +
            "</span>" +
            /* Not an <h3>: the "Next Live Appearance" hero repeats the very
               next event, which the list below renders as its own card with
               its own heading, so the page outline carried the same heading
               text twice (audit C, nit N5). It is a restatement, not a new
               section, so it is styled text now -- .countdown-card-title in
               styles.css matches the h3 typography exactly. */
            '  <p class="countdown-card-title">' +
            countdownCardName(nextEvt) +
            "</p>" +
            '  <p class="event-timer-clock" style="font-size: 1.1rem; margin: 0.2rem 0 0.4rem;"><svg class="yl-icon" width="16" height="16" ' +
            _S.a +
            '><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 14 14"></polyline></svg> <strong>' +
            timeStr +
            "</strong> until " +
            nextKindWord +
            "</p>" +
            '  <p class="event-location" style="font-size: 0.85rem; color: var(--paper-dim); margin: 0;"><svg class="yl-icon" width="14" height="14" ' +
            _S.a +
            ">" +
            _S.pin +
            "</svg> " +
            attrEsc([nextEvt.venue, nextEvt.location].filter(Boolean).join(", ") || "Upstate, SC") +
            "</p>" +
            /* The day and hours, as the card below words them. The banner
               said "3 Hours, 11 Mins until workshop" and never said when. */
            (nextEvt.dateLabel
              ? '  <p class="event-when" style="font-size: 0.85rem; color: var(--paper-dim); margin: 0.3rem 0 0;">' +
                attrEsc(nextEvt.dateLabel) +
                "</p>"
              : "") +
            "</div>";
        }
        updateAnnouncementCrowding();
      }

      update();
      if (!nextEvt) return;
      /* Minutes are the finest unit shown, so a 30s tick is plenty. This used
         to be a bare 1Hz setInterval, so a timer kept running against
         detached nodes for the life of the tab once the events page re-rendered
         its banner or a soft navigation replaced the hero ticker. Stop as soon
         as neither element is the one still mounted under its id. */
      countdownIntervalId = setInterval(function () {
        var tickerMounted = !!tickerContainer && byId("yl-countdown-ticker") === tickerContainer;
        var bannerMounted = !!bannerContainer && byId("eventsCountdownBanner") === bannerContainer;
        if (!tickerMounted && !bannerMounted) {
          clearInterval(countdownIntervalId);
          return;
        }
        /* update() rewrites both regions, which destroyed the link someone
           had tabbed to and dropped their focus to <body> every 30 seconds. */
        var holder = [tickerContainer, bannerContainer].filter((region) => {
          return (
            region &&
            document.activeElement &&
            document.activeElement !== region &&
            region.contains(document.activeElement)
          );
        })[0];
        update();
        if (holder && !holder.contains(document.activeElement)) {
          var again = holder.querySelector("a[href]");
          if (again) {
            try {
              again.focus({ preventScroll: true });
            } catch (e) {
              void e;
              again.focus();
            }
          }
        }
      }, 30000);
    }

    return {
      pickNextEvent: pickNextEvent,
      countdownParts: countdownParts,
      countdownHeroHtml: countdownHeroHtml,
      countdownBannerTime: countdownBannerTime,
      initCountdownTicker: initCountdownTicker
    };
  };

  root.YL_COUNTDOWN_TICKER = makeCountdownTicker;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeCountdownTicker;
  }
})(typeof window !== "undefined" ? window : globalThis);
