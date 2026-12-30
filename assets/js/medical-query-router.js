/* global module */
/**
 * @fileoverview On-demand Medical-Query Compliance Router.
 * Extracted from assets/js/main.js so initial page loads skip downloading the
 * router until a shopper searches on shop.html or opens global search.
 */
(function (root) {
  "use strict";

  /* ==================== MEDICAL-QUERY ROUTER ====================
     Somebody types "psoriasis" into a shop that sells body butter. Three things
     could happen, and the legal brief of 2026-09-04 (section 7(c)) picks the
     third:

       1. zero results -- loses the shopper and teaches her nothing;
       2. silent routing to products -- which is the disease-to-product mapping
          the EU treats as advertising (Case C-657/11, where the court held that
          it is "irrelevant" that the words are invisible to the user);
       3. recognise the word, match on NOTHING, and answer with a fixed note
          that says we make comfort products and not medicines, above a link to
          a cosmetically-named shelf.

     The note is not a disclaimer curing a claim -- that would fail FTC's
     net-impression test. It works only because there is no claim to cure: no
     product, tile, filter label, URL or published keyword anywhere on this site
     says a disease word. Keep it that way and the note reads as what it is, an
     affirmative denial of intended use under 21 CFR 201.128.

     Three implementation rules, all of them load-bearing:

       - the note renders INLINE, above the results, never behind a link, a
         tooltip or an accordion. FTC's Health Products Compliance Guidance says
         hyperlinked disclosures are avoidable, and 16 CFR 465.1(c)(4) says a
         disclosure is not clear and conspicuous if the reader must click or
         hover to see it;
       - the words are RECOGNISED, never PRESENTED. The list comes from
         window.YL_SEARCH_INDEX.medicalQueryTerms (built from
         scripts/lib/search-enrichment-rules.js) and is rendered nowhere: no
         chips, no suggestions, no "did you mean". Presenting them is MHRA
         Appendix 9's "lists of adverse medical conditions which take a consumer
         to a page displaying a product", which is the one thing this must never
         become;
       - the shopper's own words still work. Only the medical tokens are taken
         out of the matching query, so "wound salve" still finds the salves on
         "salve" and "cure for itchy skin" still finds everything "itchy skin"
         finds. A query that was ONLY medical words matches nothing at all --
         see the guard in render(), because an empty query otherwise means
         "match everything".

     Nothing here echoes what was typed back into the page. The word stays in
     the input, where the shopper put it, and reaches no rendered label. */
  var MEDICAL_NOTE_LEDE =
    "We make comfort products, not medicines \u2014 nothing here is meant to diagnose, treat, cure or prevent anything.";

  /* Which cosmetically-named shelf a recognised word points at. The shelf names
     and hrefs are the shop's own concern vocabulary (assets/data/products.json
     -> concerns), never a condition name, and the link text is always the same
     three words. A term that is on the router's list but in none of these
     groups still gets the note; it just lands on the shop's concern row, which
     is why an addition to the word list can never silently lose its note. */
  var MEDICAL_QUERY_SHELVES = [
    {
      concern: "dry-skin",
      invitation: "If you're looking for something kind to dry, rough skin, ",
      i18nKey: "search.medicalInviteDrySkin",
      terms: [
        "eczema",
        "psoriasis",
        "dermatitis",
        "rosacea",
        "acne",
        "wound",
        "infection",
        "antibacterial",
        "antiseptic",
        "antifungal"
      ]
    },
    {
      concern: "sleep-relaxation",
      invitation: "If you're looking for something kind to a wind-down evening, ",
      i18nKey: "search.medicalInviteSleep",
      terms: ["insomnia", "anxiety"]
    },
    {
      concern: "sore-muscles",
      invitation: "If you're looking for something kind to a body that worked hard today, ",
      i18nKey: "search.medicalInviteSoreMuscles",
      terms: ["pain", "inflammation", "anti-inflammatory", "arthritis", "migraine"]
    },
    {
      concern: "outdoor-defense",
      invitation: "If you're looking for something kind to porch nights and trail days, ",
      i18nKey: "search.medicalInviteOutdoor",
      /* The pests joined repel/repellent on 2026-09-04. The invitation is
         unchanged and stays unchanged on purpose: it is product-independent by
         design, it names a porch and a trail rather than anything that repels
         anything, and a shelf whose wording moves with its word list is a
         shelf that can drift into a claim. */
      terms: [
        "repel",
        "repellent",
        "mosquito",
        "mosquitos",
        "mosquitoes",
        "tick",
        "ticks",
        "bite",
        "bites"
      ]
    }
  ];

  /* The fallback: the verbatim wording from the brief, pointing at the shop's
     concern row rather than at any one shelf. */
  var MEDICAL_QUERY_DEFAULT_SHELF = {
    concern: null,
    invitation: "If you're looking for something kind to dry, rough skin, ",
    i18nKey: "search.medicalInviteDrySkin",
    href: "shop.html#shop-catalog"
  };

  function makeMedicalQueryRouter(deps) {
    var byId = deps.byId;
    var rootAbsLink = deps.rootAbsLink;

    function medicalQueryTerms() {
      var index = (typeof window !== "undefined" && window.YL_SEARCH_INDEX) || null;
      return index && Array.isArray(index.medicalQueryTerms) ? index.medicalQueryTerms : [];
    }

    /* The same normal form both search surfaces tokenize with: lower case,
       everything that is not a letter or a digit becomes a gap. "Anti-Inflammatory"
       and "anti inflammatory" therefore land on the same two tokens, which is how
       a multi-word entry in the list matches a phrase a shopper typed. */
    function medicalTokens(raw) {
      return String(raw === undefined || raw === null ? "" : raw)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(" ")
        .filter(Boolean);
    }

    /**
     * Recognise a medical query, and say what to do about it.
     *
     * @param {string} rawQuery what the shopper typed, untouched.
     * @return {?{terms: !Array<string>, strippedQuery: string, href: string,
     *            invitation: string, concern: ?string}} null when the query is an
     *     ordinary one -- the overwhelmingly common case, and the one that must
     *     cost nothing.
     */
    function medicalQueryRoute(rawQuery) {
      var list = medicalQueryTerms();
      if (!list.length) return null;
      var tokens = medicalTokens(rawQuery);
      if (!tokens.length) return null;
      /* Two or more words of a product's own name ("Y'all Heal Now") ask for
         that product, not for a treatment. One word alone still routes. */
      var asName = " " + tokens.join(" ") + " ";
      if (
        tokens.length > 1 &&
        ((window.YL_PRODUCTS && window.YL_PRODUCTS.products) || []).some(function (p) {
          return p && (" " + medicalTokens(p.name).join(" ") + " ").includes(asName);
        })
      ) {
        return null;
      }

      var covered = new Array(tokens.length);
      var found = [];
      list.forEach(function (term) {
        var needle = medicalTokens(term);
        if (!needle.length || needle.length > tokens.length) return;
        for (var i = 0; i + needle.length <= tokens.length; i++) {
          var hit = true;
          for (var j = 0; j < needle.length; j++) {
            if (tokens[i + j] !== needle[j]) {
              hit = false;
              break;
            }
          }
          if (!hit) continue;
          if (!found.includes(term)) found.push(term);
          for (var k = 0; k < needle.length; k++) covered[i + k] = true;
        }
      });
      if (!found.length) return null;

      var remaining = tokens.filter(function (_t, i) {
        return !covered[i];
      });

      var shelf = null;
      MEDICAL_QUERY_SHELVES.forEach(function (candidate) {
        if (shelf) return;
        var match = candidate.terms.some(function (term) {
          return found.includes(term);
        });
        if (match) shelf = candidate;
      });

      return {
        terms: found,
        strippedQuery: remaining.join(" "),
        concern: shelf ? shelf.concern : MEDICAL_QUERY_DEFAULT_SHELF.concern,
        invitation: shelf ? shelf.invitation : MEDICAL_QUERY_DEFAULT_SHELF.invitation,
        i18nKey: shelf ? shelf.i18nKey : MEDICAL_QUERY_DEFAULT_SHELF.i18nKey,
        href: shelf ? "shop.html?concern=" + shelf.concern : MEDICAL_QUERY_DEFAULT_SHELF.href
      };
    }

    /* The note's markup. One <p>, plain text, one link whose text is never a
       condition name and whose href never carries one either. */
    function medicalNoteHtml(route) {
      var inviteText = String((route && route.invitation) || "").trim();
      var inviteKey = (route && route.i18nKey) || MEDICAL_QUERY_DEFAULT_SHELF.i18nKey;
      return (
        '<p class="yl-medical-note-text">' +
        '<span data-i18n="search.medicalNoteLede">' +
        MEDICAL_NOTE_LEDE +
        "</span> " +
        '<span data-i18n="' +
        inviteKey +
        '">' +
        inviteText +
        '</span> <a class="yl-medical-note-link" data-i18n="search.medicalStartHere" href="' +
        rootAbsLink(route.href) +
        '">start here</a>.</p>'
      );
    }

    /**
     * Put the note above `anchorEl`, or take it away again. The host element is
     * created once and then emptied -- never hidden behind anything, never
     * collapsed, and never a sibling the reader has to open.
     */
    function renderMedicalNote(anchorEl, route, id) {
      if (!anchorEl || !anchorEl.parentNode) return null;
      var host = byId(id);
      if (!host) {
        if (!route) return null;
        host = document.createElement("div");
        host.id = id;
        host.className = "yl-medical-note";
        host.setAttribute("role", "status");
        anchorEl.parentNode.insertBefore(host, anchorEl);
      }
      host.innerHTML = route ? medicalNoteHtml(route) : "";
      host.hidden = !route;
      return host;
    }

    /* A results view that answers a medical query must not be indexable: the
       query stays in ?q= / the input and never becomes a route, and this keeps a
       crawler that renders JS from filing the rendered page under the word. Two
       independent callers (the shop grid and the search modal) can each ask for
       it, so the meta goes away only when neither wants it. */
    var medicalNoindexWanted = { shop: false, search: false };

    function setMedicalNoindex(source, wanted) {
      if (typeof document === "undefined" || !document.head) return;
      medicalNoindexWanted[source] = !!wanted;
      var any = medicalNoindexWanted.shop || medicalNoindexWanted.search;
      var tag = document.head.querySelector("meta[data-yl-medical-noindex]");
      if (any && !tag) {
        tag = document.createElement("meta");
        tag.setAttribute("name", "robots");
        tag.setAttribute("content", "noindex");
        tag.setAttribute("data-yl-medical-noindex", "");
        document.head.appendChild(tag);
      } else if (!any && tag) {
        tag.parentNode.removeChild(tag);
      }
    }

    return {
      MEDICAL_NOTE_LEDE: MEDICAL_NOTE_LEDE,
      medicalQueryTerms: medicalQueryTerms,
      medicalQueryRoute: medicalQueryRoute,
      medicalNoteHtml: medicalNoteHtml,
      renderMedicalNote: renderMedicalNote,
      setMedicalNoindex: setMedicalNoindex
    };
  }

  if (root) root.YL_MEDICAL_QUERY_ROUTER = makeMedicalQueryRouter;
  if (typeof module !== "undefined" && module.exports) module.exports = makeMedicalQueryRouter;
})(typeof window !== "undefined" ? window : null);
