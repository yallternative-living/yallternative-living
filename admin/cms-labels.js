/* eslint-env browser, es6, node */
/**
 * @fileoverview Friendlier section names and UI labels inside Sveltia CMS.
 *
 * Every section except the Journal is a Sveltia "singleton" (see the note at
 * the top of config.yml). Sveltia has no config option for how it names that
 * group: the sidebar heading and the editor header both say "Files", so the
 * owner opens "3. Customer Reviews" and lands on a page titled
 * "Editing Files". Decap's registerLocale() override is on Sveltia's
 * unsupported list, so this script renames those two spots from the outside:
 *   - the sidebar group heading "Files" becomes "Sections";
 *   - the editor header "Editing Files" / "Creating Files" uses the section's
 *     own label from config.yml, found via the #/collections/_singletons/...
 *     route the CMS is on;
 *   - the same rename applies to the "Files › ..." editor breadcrumb.
 * It only ever rewrites text that reads exactly "Files" (or "Files › ...")
 * in those spots, so if a future Sveltia release changes its markup or
 * wording this does nothing and the stock UI shows through unchanged.
 *
 * While site.enableJournal is off, this also hides the Journal row from the
 * sidebar (nothing is deleted -- flipping the switch back on brings the row
 * back on the next load).
 *
 * No forced redirect away from Journal (2026-09-04). An earlier version
 * navigated every login to Shop & Products when the Journal was switched
 * off. That dropped the owner straight into an ENTRY EDITOR, and Sveltia
 * hides the whole sidebar while an editor is open -- so "I don't see a Site
 * Settings category". The row was never missing; it was off screen.
 *
 * A related Sveltia defect, for anyone tempted to reinstate a redirect:
 * changing the route directly from one entry to another (location.hash, or
 * a scripted click on the inert sidebar) renders the second editor with no
 * fields -- reproduced on 0.172.4 and 0.205.3, no upstream issue yet. A
 * person cannot trigger it: the sidebar is inert inside an editor, and the
 * human path (back arrow to the list, then another section) renders 12/12.
 * Do not add hash redirects or scripted navigation here.
 */
(function () {
  "use strict";

  var GROUP_LABEL = "Sections";
  var ISOLATE = /[⁨⁩]/g; // Sveltia wraps interpolated names in FSI/PDI marks
  var REVIEW_PROMPT_TEXT =
    "Your changes have been saved as a draft. Send the entry for review so someone can look at it and publish it?";
  var REVIEW_PROMPT_REPLACEMENT =
    "Saved! Your changes will publish to the live site automatically within ~10 minutes.";
  var labels = {};
  /* site.enableJournal from content.json. While the Journal is switched off
     (section 6 -> Switches & branding), its sidebar entry is hidden so
     the list shows only what is live; nothing is deleted -- turning the
     switch back on brings the entry back on the next load. `null` until the
     file has been read, which leaves the entry visible. */
  var journalEnabled = null;

  function replaceJargonInText(rawText, options) {
    if (!rawText || typeof rawText !== "string") return rawText;
    var clean = rawText.replace(ISOLATE, "").trim();
    if (!clean) return rawText;
    var allowNav = !options || options.allowNav !== false;

    if (clean === "Edit Slug") {
      return rawText.replace("Edit Slug", "Edit Web Address");
    }
    if (clean === "Edit slug") {
      return rawText.replace("Edit slug", "Edit web address");
    }
    if (clean === "Slug") {
      return rawText.replace("Slug", "Web Address");
    }
    if (clean === "The slug cannot be empty.") {
      return rawText.replace("The slug cannot be empty.", "The web address cannot be empty.");
    }
    if (clean === "The slug cannot contain special characters, including slashes and spaces.") {
      return rawText.replace(
        "The slug cannot contain special characters, including slashes and spaces.",
        "The web address cannot contain special characters, including slashes and spaces."
      );
    }
    if (clean === "This slug is used for another entry.") {
      return rawText.replace(
        "This slug is used for another entry.",
        "This web address is already used for another entry."
      );
    }
    if (clean === "Revert All Changes") {
      return rawText.replace("Revert All Changes", "Discard All Changes");
    }
    if (clean === "Revert Changes") {
      return rawText.replace("Revert Changes", "Discard Changes");
    }
    if (clean === "View in Repository") {
      return rawText.replace("View in Repository", "View on GitHub");
    }
    if (clean === "Show Second Pane") {
      return rawText.replace("Show Second Pane", "Show Side-by-Side Preview");
    }
    if (clean === "Swap Panes") {
      return rawText.replace("Swap Panes", "Swap Preview Sides");
    }
    if (clean === "Editorial Workflow") {
      return rawText.replace("Editorial Workflow", "Pending Publishes");
    }
    if (clean === "Unpublished Entries") {
      return rawText.replace("Unpublished Entries", "Waiting to Go Live");
    }
    if (clean === "Send for Review") {
      return rawText.replace("Send for Review", "Ready to Publish");
    }
    if (clean === REVIEW_PROMPT_TEXT) {
      return rawText.replace(REVIEW_PROMPT_TEXT, REVIEW_PROMPT_REPLACEMENT);
    }
    if (allowNav && clean === "Assets") {
      return rawText.replace("Assets", "Photos & Media");
    }
    if (allowNav && clean === "Contents") {
      return rawText.replace("Contents", "Shop & Pages");
    }
    return rawText;
  }

  /**
   * Auto-dismiss Sveltia's editorial-workflow "Send for Review" confirmation
   * dialog after Save. `.github/workflows/cms-publish.yml` automatically
   * batches and publishes every `cms/*` branch on its own -- nobody else is
   * reviewing Savanna's edits -- so clicking Sveltia's "Later" button closes
   * the prompt with zero extra GitHub API calls and lets the editor finish
   * cleanly while keeping 1-build batching intact.
   *
   * Matches only an open dialog carrying Sveltia's exact post-save review
   * prompt text, so Delete Entry, Discard Changes, and Error dialogs are
   * never touched.
   */
  function dismissSendForReviewDialog(root) {
    var scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return false;
    var dialogs = scope.querySelectorAll('dialog, [role="alertdialog"], [role="dialog"]');
    var dismissed = false;
    for (var i = 0; i < dialogs.length; i++) {
      var dlg = dialogs[i];
      var isNativeDialog = dlg.tagName && dlg.tagName.toUpperCase() === "DIALOG";
      var isOpen = isNativeDialog
        ? Boolean(dlg.open || dlg.hasAttribute("open"))
        : dlg.getAttribute("aria-hidden") !== "true" && dlg.hidden !== true;
      if (!isOpen) {
        if (dlg.dataset && dlg.dataset.ylReviewDismissed) {
          delete dlg.dataset.ylReviewDismissed;
        }
        if (dlg.style && dlg.style.visibility === "hidden") {
          dlg.style.visibility = "";
        }
        continue;
      }
      var text = (dlg.textContent || "").replace(ISOLATE, "").replace(/\s+/g, " ").trim();
      if (
        text.indexOf(REVIEW_PROMPT_TEXT) === -1 &&
        text.indexOf(REVIEW_PROMPT_REPLACEMENT) === -1
      ) {
        continue;
      }
      if (dlg.dataset && dlg.dataset.ylReviewDismissed === "1") continue;
      var buttons = dlg.querySelectorAll("button");
      var cancelBtn = null;
      for (var b = 0; b < buttons.length; b++) {
        var btnText = (buttons[b].textContent || "").replace(ISOLATE, "").trim();
        if (btnText === "Later") {
          cancelBtn = buttons[b];
          break;
        }
      }
      if (!cancelBtn) continue;
      if (dlg.dataset) dlg.dataset.ylReviewDismissed = "1";
      if (dlg.style) dlg.style.visibility = "hidden";
      cancelBtn.click();
      dismissed = true;
    }
    return dismissed;
  }

  function renameJargon() {
    if (typeof document === "undefined") return;
    var targets = document.querySelectorAll(
      'button, [role="menuitem"], [role="button"], dialog, label, header, h1, h2, h3, [id$="-error"], [role="alert"], span.label, span.truncated-text'
    );
    for (var i = 0; i < targets.length; i++) {
      var el = targets[i];
      var isNavChrome = Boolean(el.closest && el.closest('nav, [role="toolbar"], header, h1, h2'));
      var opts = { allowNav: isNavChrome };
      for (var n = el.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3 && n.textContent) {
          var updated = replaceJargonInText(n.textContent, opts);
          if (updated !== n.textContent) n.textContent = updated;
        }
      }
      var aria = el.getAttribute("aria-label");
      if (aria) {
        var updatedAria = replaceJargonInText(aria, opts);
        if (updatedAria !== aria) el.setAttribute("aria-label", updatedAria);
      }
      var title = el.getAttribute("title");
      if (title) {
        var updatedTitle = replaceJargonInText(title, opts);
        if (updatedTitle !== title) el.setAttribute("title", updatedTitle);
      }
    }
  }

  /* Top-level section labels (2-space "- name:" items under singletons: /
     collections:). Deeper fields are indented further, so they never match. */
  function loadLabels() {
    var link = document.querySelector('link[rel="cms-config-url"]');
    var url = (link && link.getAttribute("href")) || "config.yml";
    return fetch(url, { cache: "no-store" })
      .then(function (r) {
        return r.ok ? r.text() : "";
      })
      .then(function (text) {
        var re = /\n {2}- name: ([\w-]+)\n(?: {4}[^\n]*\n)*? {4}label: "?([^"\n]*?)"?\n/g;
        var m;
        while ((m = re.exec(text))) labels[m[1]] = m[2];
      })
      .catch(function () {
        /* no labels: the header keeps Sveltia's wording */
      });
  }

  function loadJournalSwitch() {
    /* content.json sits beside the site, not beside the config, so resolve
       from the page origin -- /admin/ and the preview harness both work. */
    var url = new URL("/assets/data/content.json", location.href).toString();
    return fetch(url, { cache: "no-store" })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (data) {
        var site = data && data.site;
        journalEnabled =
          site && typeof site.enableJournal === "boolean" ? site.enableJournal : null;
      })
      .catch(function () {
        journalEnabled = null;
      });
  }

  /* The sidebar is a listbox: each collection is a button[role="option"]
     carrying its label in data-label (Sveltia 0.172). Hide the Journal row
     while its switch is off. This is deliberately CSS-only (no navigation):
     see the file-level comment above for why a forced redirect away from
     Journal is not safe to do here. No-op if a future Sveltia changes its
     markup. */
  function hideJournalWhenOff() {
    if (journalEnabled !== false) return;
    var label = labels.journal || "Journal";
    var options = document.querySelectorAll('button[role="option"][data-label]');
    for (var i = 0; i < options.length; i++) {
      var opt = options[i];
      if (opt.getAttribute("data-label").replace(ISOLATE, "").trim() !== label) continue;
      var item = opt.closest(".option") || opt;
      if (item.style.display !== "none") item.style.display = "none";
    }
  }

  function currentSingletonLabel() {
    var m = /#\/collections\/_singletons\/entries\/([\w-]+)/.exec(location.hash);
    return m && labels[m[1]] ? labels[m[1]] : null;
  }

  /**
   * Classify the active Sveltia CMS hash route so `admin.css` can keep the
   * floating `.fulfillment-link` visible on the login screen and top-level
   * sections list while hiding it inside entry editors and mobile item lists.
   *
   * - `"home"`: login screen or top-level Contents/Sections view (`""`, `"#"`,
   *   `"#/"`, `"#/collections"`). Safe on both desktop and mobile.
   * - `"collection-list"`: a folder collection's item list
   *   (`"#/collections/products"`, `"#/collections/journal"`). On desktop the
   *   left sidebar stays open with empty space at the bottom-left; on mobile
   *   the item list fills the viewport so CSS hides the pill.
   * - `"editor"`: any entry editor (`#/collections/.../entries/...`,
   *   `#/collections/.../new`) or secondary full-screen page (`#/assets`,
   *   `#/workflow`, `#/search`, etc.). Hidden on both desktop and mobile so it
   *   never covers form fields or list rows.
   */
  function resolveCmsViewState(hash) {
    var h = typeof hash === "string" ? hash.trim() : "";
    if (!h || h === "#" || h === "#/" || h === "#fulfillment" || /^#\/collections\/?$/.test(h)) {
      return "home";
    }
    if (/^#\/collections\/[\w-]+\/?$/.test(h)) {
      return "collection-list";
    }
    return "editor";
  }

  function syncFulfillmentLink() {
    if (typeof document === "undefined" || typeof location === "undefined") return;
    var link = document.querySelector(".fulfillment-link");
    if (!link) return;
    var state = resolveCmsViewState(location.hash);
    if (link.getAttribute("data-cms-view") !== state) {
      link.setAttribute("data-cms-view", state);
    }
  }

  function rename() {
    dismissSendForReviewDialog();
    syncFulfillmentLink();
    hideJournalWhenOff();
    renameJargon();
    if (typeof document === "undefined") return;
    var spans = document.querySelectorAll("span.truncated-text");
    for (var i = 0; i < spans.length; i++) {
      var span = spans[i];
      var text = span.textContent.replace(ISOLATE, "").trim();
      if (
        text === "Files" &&
        span.parentElement &&
        span.parentElement.classList.contains("label")
      ) {
        setText(span, GROUP_LABEL);
      } else if (/^(Creating|Editing) Files$/.test(text) && span.closest("h2")) {
        var label = currentSingletonLabel();
        if (label) setText(span, text.replace("Files", label));
      } else if (/^Files › /.test(text) && span.closest("h2")) {
        /* The editor breadcrumb is one string, "Files › 6. ⚙️ Site Settings"
           (with Sveltia's isolate marks around each part): same group name
           as the sidebar heading, so the same rename, leading word only. */
        for (var n = span.firstChild; n; n = n.nextSibling) {
          if (n.nodeType === 3 && /Files/.test(n.textContent)) {
            var next = n.textContent.replace(/^(⁨?)Files(⁩?)/, "$1" + GROUP_LABEL + "$2");
            if (next !== n.textContent) n.textContent = next;
            break;
          }
        }
      }
    }
  }

  function setText(span, value) {
    /* Write into the existing text node so Svelte's own reference stays valid. */
    for (var n = span.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && n.textContent.trim()) {
        if (n.textContent !== value) n.textContent = value;
        return;
      }
    }
  }

  var scheduled = false;
  function schedule() {
    /* Dismiss synchronously before the next paint so the review prompt never
       flashes when Sveltia opens it after Save. */
    dismissSendForReviewDialog();
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(function () {
      scheduled = false;
      rename();
    });
  }

  if (typeof document !== "undefined") {
    syncFulfillmentLink();
    window.addEventListener("hashchange", syncFulfillmentLink);
    Promise.all([loadLabels(), loadJournalSwitch()]).then(function () {
      rename();
      new MutationObserver(schedule).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["open"]
      });
      window.addEventListener("hashchange", schedule);
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      replaceJargonInText: replaceJargonInText,
      renameJargon: renameJargon,
      dismissSendForReviewDialog: dismissSendForReviewDialog,
      resolveCmsViewState: resolveCmsViewState,
      GROUP_LABEL: GROUP_LABEL,
      REVIEW_PROMPT_TEXT: REVIEW_PROMPT_TEXT,
      REVIEW_PROMPT_REPLACEMENT: REVIEW_PROMPT_REPLACEMENT
    };
  }
})();
