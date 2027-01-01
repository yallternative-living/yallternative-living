/* global module, require */
/**
 * @fileoverview Events & workshops rendering, past-events carousel, ICS export,
 * Event JSON-LD, and market alerts. Loaded only by events.html
 * (and on demand by thank-you.js for pickup/workshop orders) as a plain deferred
 * <script> BEFORE main.js.
 */
((root) => {
  "use strict";

  var isCjs = typeof module !== "undefined" && module.exports && typeof require === "function";
  var eventTimeUtils =
    (root && root.YL_EVENT_TIME_UTILS) || (isCjs ? require("./event-time-utils.js") : {});
  var eventHelpersMod =
    (root && root.YL_EVENT_HELPERS) || (isCjs ? require("./event-helpers.js") : null);

  var makeEventsEngine = (S) => {
    S = S || {};
    var {
      LIVE_INVENTORY_URL,
      LOW_STOCK_THRESHOLD,
      _S,
      attrEsc,
      byId,
      classifyWorkshopTicket,
      escapeRegExp,
      eventDateLabelWithTime,
      eventIsOver,
      getEasternOffsetForDate,
      i18nVarsAttr,
      liveStockEnabled,
      markReveal,
      safeUrl,
      siteFlagEnabled,
      todayInEastern
    } = S;
    eventDateLabelWithTime = eventDateLabelWithTime || eventTimeUtils.eventDateLabelWithTime;

    var hMod = root?.YL_EVENT_HELPERS || eventHelpersMod;
    var helpers = hMod?.create?.(S) || hMod || {};
    if (typeof window !== "undefined" && helpers.generateGoogleCalendarUrl) {
      window.YL_EVENT_HELPERS = helpers;
    }

    var sub = {};
    var getSub = (name, g, arg) => {
      if (sub[name]) return sub[name];
      var fn = root?.[g] || (isCjs ? require("./" + name + ".js") : 0);
      return typeof fn === "function" ? (sub[name] = fn(arg)) : 0;
    };

    var inSpanish = () => {
      var lang = root?.YL_TRANSLATOR?.getCurrentLanguage?.();
      return typeof lang === "string" && lang.toLowerCase().startsWith("es");
    };

    function showEventsRetryNotice(host, msgEn, msgEs, onRetry) {
      if (!host || typeof document === "undefined") return;
      var prev = host.querySelector?.(".events-module-error");
      if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
      var box = document.createElement("div");
      box.className = "events-module-error";
      box.setAttribute("role", "alert");
      var msg = document.createElement("span");
      msg.className = "events-module-error-msg";
      msg.textContent = inSpanish() ? msgEs : msgEn;
      box.appendChild(msg);
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-outline btn-sm events-module-retry-btn";
      btn.textContent = inSpanish() ? "Intentar de nuevo" : "Try again";
      btn.addEventListener("click", () => {
        if (box.parentNode) box.parentNode.removeChild(box);
        onRetry();
      });
      box.appendChild(btn);
      host.appendChild(box);
    }

    function loadSub(name, g, arg, el, cb, onErr) {
      var run = (m) => {
        if (!m) {
          if (onErr) onErr();
          return;
        }
        cb(m);
        var tx = root?.YL_TRANSLATOR;
        var lang = tx?.getCurrentLanguage?.();
        if (el && lang && lang !== "en") tx.translateTree?.(el, lang);
      };
      var m = getSub(name, g, arg);
      if (m) return run(m);
      var p = root?.YL_UTILS?.loadModule?.(name, g, { v: "2.0" });
      if (p && typeof p.then === "function") {
        p.then(() => run(getSub(name, g, arg))).catch((err) => {
          if (onErr) onErr(err);
        });
      }
    }

    var mountMarketAlerts = (el) =>
      el &&
      loadSub(
        "events-market-alerts",
        "YL_EVENTS_MARKET_ALERTS",
        S,
        el,
        (m) => {
          el.innerHTML = m.eventEmailCaptureHTML();
          m.initMarketAlertForm(el);
        },
        () => {
          showEventsRetryNotice(
            el,
            "Couldn\u2019t load market alerts right now.",
            "No se pudieron cargar las alertas de mercados en este momento.",
            () => mountMarketAlerts(el)
          );
        }
      );

    var mountPastCarousel = (el, list) =>
      el &&
      loadSub(
        "events-carousel",
        "YL_EVENTS_CAROUSEL",
        { ...S, eventCardHTML },
        el,
        (m) => {
          el.classList?.remove("events-carousel-fallback");
          var prev = el.querySelector?.(".events-module-error");
          if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
          m.renderPastEventsCarousel(el, list);
        },
        () => {
          el.classList?.add("events-carousel-fallback");
          showEventsRetryNotice(
            el,
            "Couldn\u2019t load carousel controls right now.",
            "No se pudieron cargar los controles del carrusel en este momento.",
            () => {
              el.classList?.remove("events-carousel-fallback");
              mountPastCarousel(el, list);
            }
          );
        }
      );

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

        past.push(...rawPast);

        var sortByDate = (list, desc) =>
          list
            .map((ev) => ({ ev, t: +new Date(ev.date || "1970-01-01") }))
            .sort((a, b) => (desc ? b.t - a.t : a.t - b.t))
            .map((x) => x.ev);

        if (upcomingEl) {
          var sortedUpcoming = sortByDate(upcoming, false);
          /* Workshops & classes get their own section (#upcomingWorkshops) when
         the page has one; markets stay in this grid. A calendar holding only
         workshops leaves this grid empty rather than saying no dates are
         booked right above one. */
          var workshopsEl = byId("upcomingWorkshops");
          var workshopList = workshopsEl
            ? sortedUpcoming.filter((ev) => ev && ev.kind === "workshop")
            : [];
          var marketList = workshopsEl
            ? sortedUpcoming.filter((ev) => !(ev && ev.kind === "workshop"))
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
              .map((ev) => eventCardHTML(ev, { noReveal: true }))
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
              (alertPanelEl ? "" : '<div class="events-market-alert-slot"></div>') +
              '<div class="event-empty-links">' +
              '<a class="event-empty-shop-link" href="shop.html" data-i18n="events.shopFullCollection">' +
              "Shop the full collection online</a>" +
              eventInviteOrganizerHTML() +
              "</div>" +
              "</div>";
            if (!alertPanelEl) {
              var slot =
                upcomingEl.querySelector && upcomingEl.querySelector(".events-market-alert-slot");
              mountMarketAlerts(slot || upcomingEl);
            }
          }
          if (alertPanelEl) {
            mountMarketAlerts(alertPanelEl);
          }
          markReveal(upcomingEl);

          injectEventJsonLd(sortedUpcoming);
          scrollToLinkedEvent();
        }

        if (pastEl) {
          mountPastCarousel(pastEl, sortByDate(past, true));
        }
      }
    }

    /* Past-events carousel lives in assets/js/events-carousel.js (lazy-loaded).
       Calendar, .ics, street-address, and map helpers live in assets/js/event-helpers.js. */
    var getEventStreetAddress = (ev) => helpers.getEventStreetAddress?.(ev) || "";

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
      var SITE = "https://yallternativeliving.com";
      var rawImg = typeof ev.image === "string" ? ev.image.trim() : "";
      ld.image = /^https:\/\//i.test(rawImg)
        ? rawImg
        : rawImg
          ? SITE + "/" + rawImg.replace(/^\/+/, "")
          : SITE + "/assets/img/og-image.jpg";
      ld.performer = {
        "@type": "PerformingGroup",
        name: "Y'allternative Living",
        url: SITE
      };
      /* A workshop is the shop's OWN ticketed night, not a market it vends at,
       so the two omissions above do not apply to it: it has an organizer
       (this shop), and an offer when tickets are on sale -- here on the site
       or through an outside https link. */
      if (isWorkshop) {
        ld.organizer = {
          "@type": "Organization",
          name: "Y'allternative Living",
          url: SITE
        };
        var price = Number(ev.price);
        var outside = typeof ev.ticketUrl === "string" ? ev.ticketUrl.trim() : "";
        var ticketHref = /^https:\/\//i.test(outside)
          ? outside
          : ev.ticketId && ev.id
            ? SITE + "/events.html#" + encodeURIComponent(ev.id)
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
      return (Array.isArray(events) ? events : []).map(buildEventJsonLd).filter(Boolean);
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

    /* Market-alert form markup and submission handler live in
       assets/js/events-market-alerts.js (lazy-loaded). */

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
          var remaining = chunks.filter((c) => {
            var cLower = c.toLowerCase();
            return !(
              (zipStr && c === zipStr) ||
              /^[A-Z]{2}\s+\d{5}$/i.test(c) ||
              (locStr && (locStr.includes(cLower) || cLower.includes(locStr))) ||
              (/^(?:NC|SC|GA|TN|VA)\b/i.test(c) && /\d{5}/.test(c))
            );
          });
          if (!venue && !street) {
            if (remaining.length >= 2) {
              venue = remaining[0];
              street = remaining.slice(1).join(", ");
            } else if (remaining.length === 1) {
              if (/\d/.test(remaining[0])) street = remaining[0];
              else venue = remaining[0];
            }
          } else if (!street && remaining.length) {
            street = remaining.join(", ");
          }
          note = rest;
        }
      }

      if (street && ev && ev.location) {
        ev.location.split(/\s*,\s*/).forEach((raw) => {
          var lp = raw.trim();
          if (lp && street.includes(lp)) {
            /* `(?!\w)`, not `\b`: after a piece ending in punctuation --
             "Asheville (NC)" -- `\b` needs a word character next, so at the
             end of the street it never matched and the city showed twice.
             Same rule as build-site-data.js's locationPartPattern(). */
            street = street
              .replace(new RegExp(",?\\s*" + escapeRegExp(lp) + "(?!\\w)", "gi"), "")
              .trim();
          }
        });
      }

      return { venue, street, note };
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
      function copyFallback() {
        prompt("Copy this link to share:", url);
      }
      function copyLink() {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          navigator.clipboard.writeText(url).then(copied, copyFallback);
          return;
        }
        copyFallback();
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
        container.innerHTML = list.map((ev) => eventCardHTML(ev, { noReveal: true })).join("");
      }
      draw();
      if (section) section.hidden = !list.length;
      wireEventShare(container, list);
      var selling = list.filter((ev) => ev && ev.ticketId);
      if (!selling.length || !liveStockEnabled()) return;
      fetch(LIVE_INVENTORY_URL, { headers: { Accept: "application/json" }, cache: "no-store" })
        .then((res) => (res && res.ok ? res.json() : null))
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
        ? ev.includes.map((it) => (typeof it === "string" ? it.trim() : "")).filter(Boolean)
        : [];
      var html = items.length
        ? '<p class="event-includes-label">What\'s included</p><ul class="event-includes">' +
          items.map((it) => "<li>" + attrEsc(it) + "</li>").join("") +
          "</ul>"
        : "";
      var good = typeof ev.goodToKnow === "string" ? ev.goodToKnow.trim() : "";
      if (good) html += '<p class="event-goodtoknow">' + attrEsc(good) + "</p>";
      return html;
    }

    function eventCardHTML(ev, opts) {
      var isPast = Boolean(opts && opts.past);
      var gCalUrl = helpers.generateGoogleCalendarUrl?.(ev) || "";
      var icsUri = helpers.generateIcsDataUri?.(ev) || "";
      var icsFilename = helpers.getEventIcsFilename?.(ev) || "";
      var gMapsUrl = helpers.generateGoogleMapsDirUrl?.(ev) || "";
      var appleMapsUrl = helpers.generateAppleMapsDirUrl?.(ev) || "";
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

      var venueParts = [
        venue && '<span class="event-place">' + attrEsc(venue) + "</span>",
        street && '<span class="event-street">' + attrEsc(street) + "</span>"
      ].filter(Boolean);
      var venueAddressHtml = venueParts.length
        ? '<p class="event-venue-address">' +
          venueParts.join(' <span class="event-addr-divider" aria-hidden="true">·</span> ') +
          "</p>"
        : "";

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
      var svgIcon = (sz, body) =>
        '<svg class="yl-icon" width="' +
        sz +
        '" height="' +
        sz +
        '" ' +
        _S.a +
        ">" +
        body +
        "</svg>";
      var calBody =
        '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line>';
      var pickupCtaHtml = pickupClosed
        ? ""
        : '<a class="btn ' +
          (ticket.cta ? "btn-outline" : "btn-primary") +
          ' btn-sm btn-block" href="shop.html?pickup_market=' +
          pickupParam +
          '#shop-catalog">' +
          svgIcon(12, _S.cart) +
          " " +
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
          svgIcon(12, calBody) +
          ' <span class="cal-btn-visible" aria-hidden="true">Google Calendar</span>' +
          '<span class="sr-only">Add to Google Calendar<span class="sr-only"> (opens in new tab)</span></span>' +
          "</a>" +
          '<a class="event-cal-btn" href="' +
          attrEsc(icsUri) +
          '" download="' +
          attrEsc(icsFilename) +
          '" title="iCal / Apple Calendar (.ics)">' +
          svgIcon(
            12,
            '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line>'
          ) +
          ' <span class="cal-btn-visible" aria-hidden="true">Apple / iCal</span>' +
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
            svgIcon(
              16,
              '<circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>'
            ) +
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
        svgIcon(13, calBody) +
        " " +
        attrEsc(eventDateLabelWithTime(ev)) +
        "</time></p>" +
        (ev.location
          ? '<p class="event-location"><span class="event-venue-name">' +
            svgIcon(13, _S.pin) +
            " " +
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

    var api = {
      initEventsPage,
      extractEventState,
      renderEventsFilterBar,
      getEventStreetAddress,
      buildEventDateTimeISO,
      buildEventJsonLdLocation,
      buildEventJsonLd,
      workshopOfferAvailability,
      buildEventsJsonLd,
      injectEventJsonLd,
      eventInviteOrganizerHTML,
      eventCardHTML,
      shareEvent,
      _resetState: () => sub["events-carousel"]?._resetState?.()
    };
    if (isCjs) {
      Object.assign(
        api,
        helpers,
        getSub("events-carousel", "YL_EVENTS_CAROUSEL", { ...S, eventCardHTML }),
        getSub("events-market-alerts", "YL_EVENTS_MARKET_ALERTS", S)
      );
    }
    return api;
  };

  root.YL_EVENTS_ENGINE = makeEventsEngine;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeEventsEngine;
  }
})(typeof window !== "undefined" ? window : globalThis);
