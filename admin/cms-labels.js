/**
 * @fileoverview Friendlier section names and UI labels inside Sveltia CMS.
 *
 * Every section except the Journal is a Sveltia "singleton" (see the note at
 * the top of config.yml). Sveltia has no config option for how it names that
 * group: the sidebar heading and the editor header both say "Files", so the
 * owner opens "3. Customer Reviews" and lands on a page titled
 * "Editing Files". Decap's registerLocale() override is on Sveltia's
 * unsupported list, so this script renames those three spots from the outside:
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
    "Saved! Changes wait 1 min to batch together (~3–5 min total to go live) — or tap 'Publish Now' to skip the wait (~2–4 min).";
  var PRE_SAVE_BLOCKED_PREFIX = "Save blocked — ";
  var adminSession = (function () {
    if (typeof window !== "undefined" && window && window.YL_ADMIN_SESSION) {
      return window.YL_ADMIN_SESSION;
    }
    if (typeof require === "function") {
      try {
        return require("./admin-session.js");
      } catch (e) {
        return null;
      }
    }
    return null;
  })();
  var AUTO_DISPATCH_FP_KEY = "yl.cms.lastAutoDispatchFp";
  var DEFAULT_REPO = "yallternative-living/yallternative-living";
  var DEFAULT_BRANCH = "main";
  var PUBLISH_WORKFLOW_FILE = "cms-publish.yml";
  var PUBLISH_NOW_EVENT = "cms-publish-now";
  var EDIT_SAVED_EVENT = "cms-edit-saved";
  var GITHUB_API_DEFAULT = "https://api.github.com";
  var PRODUCTION_HOSTS = ["yallternativeliving.com", "www.yallternativeliving.com"];
  var IDLE_POLL_MS = 45000;
  var ACTIVE_POLL_MS = 15000;
  var SUCCESS_BANNER_MS = 15000;
  var AUTO_DISPATCH_DELAY_MS = 10000;
  var DISPATCH_TIMEOUT_MS = 6 * 60 * 1000;
  var FAILED_RUN_WINDOW_MS = 24 * 60 * 60 * 1000;
  var WAITING_STATUS_MESSAGE =
    "Waiting 1 min to batch saved edits (~3–5 min total) — tap Publish Now to skip the wait (~2–4 min).";
  var DEFAULT_FAILED_PUBLISH_MESSAGE =
    "Automated site check stopped this publish. Open View details to see the log, then fix and save again.";
  var EXPIRED_SESSION_MESSAGE =
    "Your GitHub sign-in expired. Click Session expired to sign in again.";

  var SHOP_AND_PAGES_TOOLTIP_WITH_JOURNAL =
    "Edit products, journal posts, markets, reviews, and site settings.";
  var SHOP_AND_PAGES_TOOLTIP_WITHOUT_JOURNAL =
    "Edit products, markets, reviews, and site settings.";

  var TOOLTIP_BY_LABEL = {
    Save: "Saves your edit. Waits 1 min to batch together (~3–5 min total to go live) — or tap 'Publish Now' to skip the wait (~2–4 min).",
    "Shop & Pages": SHOP_AND_PAGES_TOOLTIP_WITHOUT_JOURNAL,
    "Photos & Media": "Upload, browse, or remove product and page photos.",
    "Pending Publishes":
      "Saved edits waiting to go live (~3–5 min total). Tap 'Publish Now' to skip the 1-min wait (~2–4 min).",
    "Discard Changes": "Undo unsaved edits and go back to the last saved version.",
    "Discard All Changes": "Undo all unsaved edits on this screen.",
    "Show Side-by-Side Preview": "Preview how this entry looks on the shop.",
    "Swap Preview Sides": "Swap the editor and preview panes left-to-right.",
    "View on Live Site": "Open this page on yallternativeliving.com in a new tab.",
    "View on GitHub": "View the raw file on GitHub.",
    "New Product": "Create a new product page.",
    "New Post": "Write a new Journal post.",
    Duplicate: "Make a copy of this entry — great for launching a new scent or similar product.",
    "Sign In with GitHub":
      "Sign in to the shop editor with your GitHub account (recommended for everyday use).",
    "Sign In Using Access Token":
      "Backup sign-in using a saved access key if Sign In with GitHub is unavailable.",
    "Cancel Editing": "Go back to the list (asks first if you have unsaved changes).",
    Administration: "Rarely touched settings like Social Feed Backup."
  };

  var labels = {};
  var repoSlug = DEFAULT_REPO;
  /* site.enableJournal from content.json. While the Journal is switched off
     (section 6 -> Switches & branding), its sidebar entry is hidden so
     the list shows only what is live; nothing is deleted -- turning the
     switch back on brings the entry back on the next load. `null` until the
     file has been read, which leaves the entry visible. */
  var journalEnabled = null;

  var JARGON_REPLACEMENTS = {
    "Edit Slug": "Edit Web Address",
    "Edit slug": "Edit web address",
    Slug: "Web Address",
    "The slug cannot be empty.": "The web address cannot be empty.",
    "The slug cannot contain special characters, including slashes and spaces.":
      "The web address cannot contain special characters, including slashes and spaces.",
    "This slug is used for another entry.": "This web address is already used for another entry.",
    "Revert All Changes": "Discard All Changes",
    "Revert Changes": "Discard Changes",
    "View in Repository": "View on GitHub",
    "Show Second Pane": "Show Side-by-Side Preview",
    "Swap Panes": "Swap Preview Sides",
    "Editorial Workflow": "Pending Publishes",
    "Unpublished Entries": "Waiting to Go Live",
    "Send for Review": "Ready to Publish",
    [REVIEW_PROMPT_TEXT]: REVIEW_PROMPT_REPLACEMENT,
    "Enter your token below. It must have read/write access to the repository content. Since Editorial Workflow is enabled, it must also have read/write access to pull requests.":
      "Paste your backup access key below to sign in to the shop editor. Only use this backup option if Sign In with GitHub is unavailable.",
    "Enter your token below. It must have read/write access to the repository content.":
      "Paste your backup access key below to sign in to the shop editor.",
    "Since Editorial Workflow is enabled, it must also have read/write access to pull requests.":
      "Only use this backup option if Sign In with GitHub is unavailable.",
    "You can generate a token on the": "Need a backup key? Create one on your",
    "All Assets": "All Photos & Media",
    "Global Assets": "Global Photos & Media",
    "Upload New Assets": "Upload New Photos & Media",
    "Delete Selected Assets": "Delete Selected Photos & Media",
    "Create Entry or Assets": "Create Entry or Photos & Media",
    "Show Assets": "Show Photos & Media",
    "All Assets Asset Folder": "All Photos & Media Folder",
    "Global Assets Asset Folder": "Global Photos & Media Folder"
  };

  var NAV_JARGON_REPLACEMENTS = {
    Assets: "Photos & Media",
    Contents: "Shop & Pages"
  };

  function replaceJargonInText(rawText, options) {
    if (!rawText || typeof rawText !== "string") return rawText;
    var clean = rawText.replace(ISOLATE, "").trim();
    var map = Object.hasOwn(JARGON_REPLACEMENTS, clean)
      ? JARGON_REPLACEMENTS
      : (!options || options.allowNav !== false) && Object.hasOwn(NAV_JARGON_REPLACEMENTS, clean)
        ? NAV_JARGON_REPLACEMENTS
        : null;
    if (!map) return rawText;
    var replaced = rawText.replace(clean, map[clean]);
    return replaced !== rawText
      ? replaced
      : rawText.replace(ISOLATE, "").replace(clean, map[clean]);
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
    if (dismissed && typeof schedulePostSaveRefresh === "function") {
      publishState.saveTriggered = true;
      schedulePostSaveRefresh();
    }
    return dismissed;
  }

  function focusValidationBanner(banner) {
    if (!banner || banner.hidden) return false;
    if (
      typeof banner.setAttribute === "function" &&
      (typeof banner.hasAttribute !== "function" || !banner.hasAttribute("tabindex"))
    ) {
      banner.setAttribute("tabindex", "-1");
    }
    if (typeof banner.scrollIntoView === "function") {
      try {
        banner.scrollIntoView({ block: "nearest", behavior: "auto" });
      } catch {
        try {
          banner.scrollIntoView();
        } catch {
          // Ignore scroll failures in constrained environments.
        }
      }
    }
    if (typeof banner.focus === "function") {
      try {
        banner.focus({ preventScroll: true });
      } catch {
        try {
          banner.focus();
        } catch {
          // Ignore focus failures in constrained environments.
        }
      }
      return true;
    }
    return false;
  }

  function isElementInsideOpenDialog(el) {
    if (!el || typeof el.closest !== "function") return false;
    var dlg = el.closest('dialog, [role="alertdialog"], [role="dialog"]');
    if (!dlg) return false;
    var isNativeDialog = dlg.tagName && String(dlg.tagName).toUpperCase() === "DIALOG";
    if (isNativeDialog) {
      return Boolean(
        dlg.open || (typeof dlg.hasAttribute === "function" && dlg.hasAttribute("open"))
      );
    }
    var ariaHidden =
      typeof dlg.getAttribute === "function" ? dlg.getAttribute("aria-hidden") : null;
    return ariaHidden !== "true" && dlg.hidden !== true;
  }

  function isRestorableFocusTarget(el, banner, doc) {
    if (!el || typeof el.focus !== "function") return false;
    if (doc && (el === doc.body || el === doc.documentElement)) return false;
    if (el.isConnected === false) return false;
    if (
      banner &&
      (el === banner || (typeof banner.contains === "function" && banner.contains(el)))
    ) {
      return false;
    }
    if (
      el.tagName &&
      String(el.tagName).toUpperCase() === "INPUT" &&
      String(el.type || "").toLowerCase() === "hidden"
    ) {
      return false;
    }
    if (isElementHidden(el)) return false;
    if (el.inert || (typeof el.closest === "function" && el.closest("[inert]"))) return false;
    if (el.disabled) return false;
    if (typeof el.getAttribute === "function" && el.getAttribute("aria-disabled") === "true") {
      return false;
    }
    if (isElementInsideOpenDialog(el)) return false;
    return true;
  }

  function resolveBannerDocument(banner, docFallback) {
    if (banner && banner.ownerDocument) return banner.ownerDocument;
    if (docFallback && docFallback.ownerDocument) return docFallback.ownerDocument;
    if (docFallback) return docFallback;
    return typeof document !== "undefined" ? document : null;
  }

  function captureBannerReturnFocus(banner, state, docFallback) {
    if (!state) return null;
    var doc = resolveBannerDocument(banner, docFallback);
    var activeEl = doc ? doc.activeElement : null;
    if (isRestorableFocusTarget(activeEl, banner, doc)) {
      state.returnFocusEl = activeEl;
      return activeEl;
    }
    if (isRestorableFocusTarget(state.returnFocusEl, banner, doc)) {
      return state.returnFocusEl;
    }
    state.returnFocusEl = null;
    return null;
  }

  function captureValidationBannerReturnFocus(banner, docFallback) {
    return captureBannerReturnFocus(banner, preSaveBannerState, docFallback);
  }

  function tryFocusElement(el, doc) {
    if (!el || typeof el.focus !== "function") return false;
    var isRealDomNode = typeof Node !== "undefined" && el instanceof Node;
    try {
      el.focus({ preventScroll: true });
      if (
        isRealDomNode &&
        doc &&
        doc.activeElement !== el &&
        !(typeof el.contains === "function" && el.contains(doc.activeElement))
      ) {
        return false;
      }
      return true;
    } catch {
      try {
        el.focus();
        if (
          isRealDomNode &&
          doc &&
          doc.activeElement !== el &&
          !(typeof el.contains === "function" && el.contains(doc.activeElement))
        ) {
          return false;
        }
        return true;
      } catch {
        // Ignore focus failures in constrained environments.
      }
    }
    return false;
  }

  function isFallbackExcludedContainer(el) {
    if (!el || typeof el.closest !== "function") return false;
    return Boolean(el.closest("#cms-overlay-dock, #unsaved-guard-dialog, #fulfillment-workspace"));
  }

  function restoreValidationBannerFocus(banner, candidateEl, docFallback) {
    var doc = resolveBannerDocument(banner, docFallback);
    if (isRestorableFocusTarget(candidateEl, banner, doc)) {
      if (tryFocusElement(candidateEl, doc)) return candidateEl;
    }
    if (!doc) return null;

    var saveBtn = findEditorSaveButton(doc);
    if (isRestorableFocusTarget(saveBtn, banner, doc)) {
      if (tryFocusElement(saveBtn, doc)) return saveBtn;
    }

    var publishBtn =
      (typeof doc.getElementById === "function" ? doc.getElementById("publish-now-btn") : null) ||
      (typeof doc.querySelector === "function" ? doc.querySelector("#publish-now-btn") : null);
    if (isRestorableFocusTarget(publishBtn, banner, doc)) {
      if (tryFocusElement(publishBtn, doc)) return publishBtn;
    }

    if (typeof doc.querySelectorAll === "function") {
      var fields = doc.querySelectorAll(
        'input:not([type="hidden"]), textarea, select, [contenteditable="true"]'
      );
      for (var i = 0; i < fields.length; i++) {
        var field = fields[i];
        if (isFallbackExcludedContainer(field)) continue;
        if (isRestorableFocusTarget(field, banner, doc)) {
          if (tryFocusElement(field, doc)) return field;
        }
      }

      var headings = doc.querySelectorAll("h1, h2");
      for (var h = 0; h < headings.length; h++) {
        var heading = headings[h];
        if (isFallbackExcludedContainer(heading)) continue;
        if (!isRestorableFocusTarget(heading, banner, doc)) continue;
        if (
          typeof heading.setAttribute === "function" &&
          (typeof heading.hasAttribute !== "function" || !heading.hasAttribute("tabindex"))
        ) {
          heading.setAttribute("tabindex", "-1");
        }
        if (tryFocusElement(heading, doc)) return heading;
      }
    }

    return null;
  }

  var postDismissFocusGuardCleanup = null;

  function armPostDismissBannerFocusGuard(banner) {
    if (typeof postDismissFocusGuardCleanup === "function") {
      postDismissFocusGuardCleanup();
      postDismissFocusGuardCleanup = null;
    }
    if (
      !banner ||
      typeof document === "undefined" ||
      typeof document.addEventListener !== "function"
    ) {
      return;
    }
    var timer = null;
    function disarm() {
      if (timer !== null && typeof clearTimeout === "function") {
        clearTimeout(timer);
        timer = null;
      }
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("pointerdown", disarm, true);
      document.removeEventListener("keydown", disarm, true);
      if (postDismissFocusGuardCleanup === disarm) {
        postDismissFocusGuardCleanup = null;
      }
    }
    function onFocusIn(event) {
      var target = event && event.target;
      if (!preSaveBannerState.active || banner.hidden) {
        disarm();
        return;
      }
      if (
        target === banner ||
        (typeof banner.contains === "function" && target && banner.contains(target))
      ) {
        return;
      }
      disarm();
      focusValidationBanner(banner);
    }
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("pointerdown", disarm, true);
    document.addEventListener("keydown", disarm, true);
    if (typeof setTimeout === "function") {
      timer = setTimeout(disarm, 1000);
    }
    postDismissFocusGuardCleanup = disarm;
  }

  /**
   * Auto-dismiss Sveltia's generic save-failure modal when our own preSave
   * validator intentionally threw to abort the save and already rendered
   * #cms-validation-banner.
   *
   * Double-gated on both `preSaveBannerState.suppressErrorDialog === true` and
   * the deterministic `PRE_SAVE_BLOCKED_PREFIX` sentinel inside the open
   * dialog so Delete Entry, Discard Changes, and genuine backend/network/auth
   * save errors are never suppressed.
   */
  function dismissPreSaveErrorDialog(root) {
    var scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return false;
    var dialogs = scope.querySelectorAll('dialog, [role="alertdialog"], [role="dialog"]');
    var dismissed = false;
    var hasOpenDialog = false;
    for (var i = 0; i < dialogs.length; i++) {
      var dlg = dialogs[i];
      var isNativeDialog = dlg.tagName && dlg.tagName.toUpperCase() === "DIALOG";
      var isOpen = isNativeDialog
        ? Boolean(dlg.open || dlg.hasAttribute("open"))
        : dlg.getAttribute("aria-hidden") !== "true" && dlg.hidden !== true;
      if (!isOpen) {
        if (dlg.dataset && dlg.dataset.ylPreSaveErrorDismissed) {
          delete dlg.dataset.ylPreSaveErrorDismissed;
        }
        if (dlg.style && dlg.style.visibility === "hidden") {
          dlg.style.visibility = "";
        }
        continue;
      }
      hasOpenDialog = true;
      if (!preSaveBannerState.suppressErrorDialog) continue;
      if (dlg.id === "unsaved-guard-dialog") continue;
      var text = (dlg.textContent || "").replace(ISOLATE, "").replace(/\s+/g, " ").trim();
      if (text.indexOf(PRE_SAVE_BLOCKED_PREFIX) === -1) continue;
      if (dlg.dataset && dlg.dataset.ylPreSaveErrorDismissed === "1") continue;
      var buttons = dlg.querySelectorAll("button");
      var okBtn = null;
      for (var b = 0; b < buttons.length; b++) {
        var btnText = (buttons[b].textContent || "")
          .replace(ISOLATE, "")
          .replace(/\s+/g, " ")
          .trim();
        if (btnText === "OK") {
          okBtn = buttons[b];
          break;
        }
      }
      if (!okBtn) continue;
      if (dlg.dataset) dlg.dataset.ylPreSaveErrorDismissed = "1";
      if (dlg.style) dlg.style.visibility = "hidden";
      preSaveBannerState.suppressErrorDialog = false;
      preSaveBannerState.pendingBannerFocus = true;
      okBtn.click();
      dismissed = true;
      var stillOpenAfterClick = isNativeDialog
        ? Boolean(dlg.open || dlg.hasAttribute("open"))
        : dlg.getAttribute("aria-hidden") !== "true" && dlg.hidden !== true;
      if (!stillOpenAfterClick) {
        hasOpenDialog = false;
      }
    }
    if (dismissed || (preSaveBannerState.pendingBannerFocus && !hasOpenDialog)) {
      var banner =
        (typeof scope.getElementById === "function"
          ? scope.getElementById("cms-validation-banner")
          : null) ||
        (typeof scope.querySelector === "function"
          ? scope.querySelector("#cms-validation-banner")
          : null) ||
        (typeof document !== "undefined" ? document.getElementById("cms-validation-banner") : null);
      if (!hasOpenDialog) {
        preSaveBannerState.pendingBannerFocus = false;
      }
      if (banner && preSaveBannerState.active && !banner.hidden) {
        focusValidationBanner(banner);
        if (dismissed) {
          armPostDismissBannerFocusGuard(banner);
        }
        if (!hasOpenDialog && typeof requestAnimationFrame === "function") {
          requestAnimationFrame(function () {
            if (preSaveBannerState.active && !banner.hidden) {
              focusValidationBanner(banner);
            }
          });
        }
      }
    }
    return dismissed;
  }

  function isDecorativeIconElement(node) {
    if (!node || node.nodeType !== 1) return false;
    if (typeof node.getAttribute === "function" && node.getAttribute("aria-hidden") === "true") {
      return true;
    }
    if (
      node.classList &&
      typeof node.classList.contains === "function" &&
      node.classList.contains("material-symbols-outlined")
    ) {
      return true;
    }
    if (
      typeof node.className === "string" &&
      /\bmaterial-symbols-outlined\b/.test(node.className)
    ) {
      return true;
    }
    return false;
  }

  function collectVisibleControlText(node, parts) {
    if (!node) return;
    if (node.firstChild) {
      for (var child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
          if (child.textContent) parts.push(child.textContent);
        } else if (child.nodeType === 1 && !isDecorativeIconElement(child)) {
          collectVisibleControlText(child, parts);
        }
      }
      return;
    }
    if (node.childNodes && node.childNodes.length) {
      for (var i = 0; i < node.childNodes.length; i++) {
        var c = node.childNodes[i];
        if (c.nodeType === 3) {
          if (c.textContent) parts.push(c.textContent);
        } else if (c.nodeType === 1 && !isDecorativeIconElement(c)) {
          collectVisibleControlText(c, parts);
        }
      }
      return;
    }
    if (node.textContent) parts.push(node.textContent);
  }

  function extractVisibleControlText(el) {
    if (!el) return "";
    if (!el.firstChild && !(el.childNodes && el.childNodes.length)) {
      return (el.textContent || "").replace(ISOLATE, "").replace(/\s+/g, " ").trim();
    }
    var parts = [];
    collectVisibleControlText(el, parts);
    return parts.join(" ").replace(ISOLATE, "").replace(/\s+/g, " ").trim();
  }

  function resolveCreateNewEntryLabel(hash) {
    var h =
      typeof hash === "string"
        ? hash
        : typeof location !== "undefined" && location && typeof location.hash === "string"
          ? location.hash
          : "";
    if (/^#\/collections\/products(?:\/|$)/.test(h)) return "New Product";
    if (/^#\/collections\/journal(?:\/|$)/.test(h)) return "New Post";
    return null;
  }

  function resolveTooltipForLabel(rawLabel, enabled) {
    if (rawLabel === "Shop & Pages") {
      return enabled === true
        ? SHOP_AND_PAGES_TOOLTIP_WITH_JOURNAL
        : SHOP_AND_PAGES_TOOLTIP_WITHOUT_JOURNAL;
    }
    return TOOLTIP_BY_LABEL[rawLabel];
  }

  function applyHelpfulTooltips(root, options) {
    var scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return 0;
    var enabled =
      options && typeof options.journalEnabled === "boolean"
        ? options.journalEnabled
        : journalEnabled;
    var activeHash =
      options && typeof options.hash === "string"
        ? options.hash
        : typeof location !== "undefined" && location && typeof location.hash === "string"
          ? location.hash
          : "";
    var controls = scope.querySelectorAll(
      'button, a[role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="button"], [role="tab"]'
    );
    var applied = 0;
    for (var i = 0; i < controls.length; i++) {
      var el = controls[i];
      if (el.id === "fulfillment-toggle" || el.id === "publish-now-btn") continue;
      var ariaLabel = (
        typeof el.getAttribute === "function" ? el.getAttribute("aria-label") || "" : ""
      )
        .replace(ISOLATE, "")
        .replace(/\s+/g, " ")
        .trim();
      var visibleLabel = extractVisibleControlText(el);
      var rawLabel = "";
      if (ariaLabel === "Create New Entry") {
        var resolvedNewLabel = resolveCreateNewEntryLabel(activeHash);
        if (resolvedNewLabel && Object.hasOwn(TOOLTIP_BY_LABEL, resolvedNewLabel)) {
          rawLabel = resolvedNewLabel;
        }
      } else if (ariaLabel && Object.hasOwn(TOOLTIP_BY_LABEL, ariaLabel)) {
        rawLabel = ariaLabel;
      }
      if (!rawLabel && visibleLabel && Object.hasOwn(TOOLTIP_BY_LABEL, visibleLabel)) {
        rawLabel = visibleLabel;
      }
      if (!rawLabel) continue;
      var tip = resolveTooltipForLabel(rawLabel, enabled);
      var existing = typeof el.getAttribute === "function" ? el.getAttribute("title") : null;
      var existingClean = existing ? existing.replace(ISOLATE, "").trim() : "";
      var isManagedShopAndPagesTip =
        rawLabel === "Shop & Pages" &&
        (existing === SHOP_AND_PAGES_TOOLTIP_WITH_JOURNAL ||
          existing === SHOP_AND_PAGES_TOOLTIP_WITHOUT_JOURNAL);
      var isManagedCreateNewEntryTip =
        ariaLabel === "Create New Entry" &&
        (existing === TOOLTIP_BY_LABEL["New Product"] || existing === TOOLTIP_BY_LABEL["New Post"]);
      if (
        !existing ||
        existingClean === rawLabel ||
        (ariaLabel && existingClean === ariaLabel) ||
        (visibleLabel && existingClean === visibleLabel) ||
        isManagedShopAndPagesTip ||
        isManagedCreateNewEntryTip
      ) {
        if (existing !== tip) {
          el.setAttribute("title", tip);
          applied += 1;
        }
      }
    }
    return applied;
  }

  function parseRepoConfig(text) {
    var result = { repo: DEFAULT_REPO, branch: DEFAULT_BRANCH };
    if (typeof text !== "string" || !text) return result;
    var repoMatch = text.match(/^\s{2}repo:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\s*$/m);
    if (repoMatch && repoMatch[1] && repoMatch[1].indexOf("..") === -1) {
      result.repo = repoMatch[1];
    }
    var branchMatch = text.match(/^\s{2}branch:\s*([A-Za-z0-9_./-]+)\s*$/m);
    if (branchMatch && branchMatch[1] && branchMatch[1].indexOf("..") === -1) {
      result.branch = branchMatch[1];
    }
    return result;
  }

  function isProductionHost(win) {
    var w = win || (typeof window !== "undefined" ? window : null);
    var host =
      w && w.location && typeof w.location.hostname === "string" ? w.location.hostname : "";
    return PRODUCTION_HOSTS.indexOf(host) !== -1;
  }

  function isLocalhost(win) {
    var w = win || (typeof window !== "undefined" ? window : null);
    var host =
      w && w.location && typeof w.location.hostname === "string" ? w.location.hostname : "";
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  }

  function canUseGitHubApi(win) {
    var w = win || (typeof window !== "undefined" ? window : null);
    if (!w) return false;
    if (
      isLocalhost(w) &&
      typeof w.__YL_GITHUB_API_BASE__ === "string" &&
      w.__YL_GITHUB_API_BASE__.trim()
    ) {
      return true;
    }
    var isAutomated = Boolean(w.navigator && w.navigator.webdriver === true);
    return isProductionHost(w) && !isAutomated;
  }

  function resolveGitHubApiBase(win) {
    var w = win || (typeof window !== "undefined" ? window : null);
    /* Red-team: never allow a global override to redirect GitHub Bearer tokens
       off api.github.com on production hosts -- only allow loopback test mocks
       on localhost. */
    if (w && isLocalhost(w) && typeof w.__YL_GITHUB_API_BASE__ === "string") {
      var override = w.__YL_GITHUB_API_BASE__.trim();
      if (/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/.test(override)) {
        return override.replace(/\/+$/, "");
      }
    }
    return GITHUB_API_DEFAULT;
  }

  function readSveltiaToken(storage) {
    return adminSession ? adminSession.readSveltiaToken(storage) : null;
  }

  function summarizePendingRefs(refs) {
    if (!Array.isArray(refs)) return { count: 0, branches: [] };
    var branches = [];
    for (var i = 0; i < refs.length; i++) {
      var refName = refs[i] && typeof refs[i].ref === "string" ? refs[i].ref : "";
      if (refName.indexOf("refs/heads/cms/") === 0) {
        branches.push(refName.slice("refs/heads/".length));
      }
    }
    return { count: branches.length, branches: branches };
  }

  function fingerprintPendingRefs(refs) {
    if (!Array.isArray(refs)) return "";
    var entries = [];
    for (var i = 0; i < refs.length; i++) {
      var refName = refs[i] && typeof refs[i].ref === "string" ? refs[i].ref : "";
      if (refName.indexOf("refs/heads/cms/") !== 0) continue;
      var sha =
        refs[i].object && typeof refs[i].object.sha === "string" ? refs[i].object.sha.trim() : "";
      entries.push(refName.slice("refs/heads/".length) + "@" + sha);
    }
    if (!entries.length) return "";
    entries.sort();
    return entries.join("|");
  }

  function shouldAutoDispatchSave(opts) {
    if (!opts || !opts.saveTriggered) return false;
    if (!opts.count || opts.count <= 0) return false;
    if (typeof opts.fingerprint !== "string" || !opts.fingerprint) return false;
    if (opts.fingerprint === opts.lastDispatchedFp) return false;
    if (opts.activeRun) return false;
    if (
      opts.mode === "dispatching" ||
      opts.mode === "publishing" ||
      opts.mode === "waiting" ||
      opts.mode === "expired"
    ) {
      return false;
    }
    return true;
  }

  function isImmediatePublishRun(run) {
    if (!run || typeof run !== "object") return false;
    var label = String(run.display_title || "") + " " + String(run.name || "");
    return /\bimmediate\b|cms-publish-now/i.test(label);
  }

  function classifyActiveRunMode(jobs, fallbackMode, activeRun) {
    if (
      isImmediatePublishRun(activeRun) ||
      fallbackMode === "publishing" ||
      fallbackMode === "dispatching"
    ) {
      return "publishing";
    }
    if (Array.isArray(jobs) && jobs.length > 0) {
      var debounceActive = false;
      for (var i = 0; i < jobs.length; i++) {
        var job = jobs[i];
        if (!job) continue;
        var name = String(job.name || "");
        var status = String(job.status || "");
        var isDebounce = /debounce/i.test(name);
        var isPublish = !isDebounce && /batch|publish/i.test(name);
        if (isPublish && (status === "in_progress" || status === "completed")) {
          return "publishing";
        }
        if (isDebounce && isActiveRunStatus(status)) {
          debounceActive = true;
        }
      }
      if (debounceActive) return "waiting";
    }
    return fallbackMode === "waiting" ? "waiting" : "publishing";
  }

  function formatCmsBranchLabel(rawBranch) {
    var clean = String(rawBranch || "")
      .trim()
      .replace(/^origin\//, "")
      .replace(/^cms\//, "");
    if (!clean) return "";
    var parts = clean.split("/");
    return parts[parts.length - 1] || clean;
  }

  function truncateText(text, maxLen) {
    var s = String(text || "")
      .replace(/\s+/g, " ")
      .trim();
    if (s.length <= maxLen) return s;
    return s.slice(0, maxLen - 1).trimEnd() + "…";
  }

  function parsePublishAnnotations(annotations) {
    if (!Array.isArray(annotations) || !annotations.length) return "";
    var failures = [];
    for (var i = 0; i < annotations.length; i++) {
      var ann = annotations[i];
      if (!ann || typeof ann.message !== "string" || !ann.message.trim()) continue;
      if (ann.annotation_level === "failure") failures.push(ann);
    }
    if (!failures.length) {
      for (var j = 0; j < annotations.length; j++) {
        var anyAnn = annotations[j];
        if (anyAnn && typeof anyAnn.message === "string" && anyAnn.message.trim()) {
          failures.push(anyAnn);
        }
      }
    }
    if (!failures.length) return "";

    var specific = [];
    var batchFailures = [];
    var summaryAnn = null;
    var other = [];
    for (var k = 0; k < failures.length; k++) {
      var item = failures[k];
      var title = String(item.title || "").trim();
      var msg = String(item.message || "")
        .replace(/\s+/g, " ")
        .trim();
      if (/^Process completed with exit code \d+\.?$/i.test(msg)) continue;
      if (title === "CMS branch(es) rejected") {
        summaryAnn = item;
      } else if (/^CMS branch /i.test(title)) {
        specific.push(item);
      } else if (/^CMS batch failed /i.test(title)) {
        batchFailures.push(item);
      } else {
        other.push(item);
      }
    }

    var POST_MERGE_GATE_GUIDANCE = {
      "text-layout gate": {
        label: "text layout check",
        fix: "Shorten or adjust the wording and save again."
      },
      "accessibility gate": {
        label: "accessibility check",
        fix: "Fix the contrast, alt text, or heading issue and save again."
      },
      "smoke test gate": {
        label: "site smoke check",
        fix: "Review this entry and save again."
      },
      "unit & qa gate": {
        label: "automated QA check",
        fix: "Fix this entry and save again."
      }
    };

    function cleanGateReason(rawReason) {
      return String(rawReason || "")
        .replace(/^(?:[✗✘×]|FAIL:?|Error:?|\[build\])\s*/i, "")
        .replace(/\s+/g, " ")
        .trim();
    }

    function formatSpecificBranchAnnotation(ann) {
      var title = String(ann.title || "").trim();
      var msg = String(ann.message || "")
        .replace(/\s+/g, " ")
        .trim();
      var branchMatch = msg.match(/^(\S+)\s+was NOT merged\b/i);
      var entry = branchMatch ? formatCmsBranchLabel(branchMatch[1]) : "";
      var subject = entry ? 'Publish stopped for "' + entry + '"' : "Publish stopped";

      if (title === "CMS branch failed content QA") {
        var qaMatch = msg.match(/content QA failed \((.+?)\)\.\s*Other valid CMS branches/i);
        var reason = qaMatch ? qaMatch[1] : msg.replace(/^\S+\s+was NOT merged:\s*/i, "");
        return (
          subject + ": " + truncateText(cleanGateReason(reason), 200) + ". Fix it and save again."
        );
      }
      var postMergeMatch = title.match(/^CMS branch failed (.+)$/i);
      if (postMergeMatch) {
        var gateKey = postMergeMatch[1].trim().toLowerCase();
        var gateInfo = POST_MERGE_GATE_GUIDANCE[gateKey];
        if (gateInfo) {
          var detailMatch = msg.match(/failed \((.+?)\)\.\s*Other valid CMS branches/i);
          var gateReason = detailMatch
            ? detailMatch[1]
            : msg.replace(/^\S+\s+was NOT merged:\s*/i, "");
          return (
            subject +
            ": " +
            gateInfo.label +
            " failed (" +
            truncateText(cleanGateReason(gateReason), 200) +
            "). " +
            gateInfo.fix
          );
        }
      }
      if (title === "CMS branch conflicts with main") {
        return (
          subject +
          ": it conflicts with a newer change on the live site. Save your edit again or discard the old draft."
        );
      }
      if (title === "CMS branch touches non-content files") {
        return subject + ": this draft includes non-content files that can't be auto-published.";
      }
      if (title === "CMS branch carries a skip token") {
        return subject + ": a commit message contains a CI or deploy skip tag.";
      }
      if (title === "CMS branch shares no history with main") {
        return subject + ": this draft is out of sync with the live site.";
      }
      return subject + ": " + truncateText(msg, 200);
    }

    function formatBatchFailureAnnotation(ann) {
      var title = String(ann.title || "").trim();
      var msg = String(ann.message || "")
        .replace(/\s+/g, " ")
        .trim();
      var gateMatch = title.match(/^CMS batch failed (.+)$/i);
      var gateKey = gateMatch ? gateMatch[1].trim().toLowerCase() : "";
      var gateInfo = POST_MERGE_GATE_GUIDANCE[gateKey] || {
        label: gateKey || "automated site check",
        fix: "Fix the affected drafts and save again."
      };
      var detailMatch = msg.match(/failed \((.+?)\)\./i);
      var reason = detailMatch ? cleanGateReason(detailMatch[1]) : cleanGateReason(msg);
      var branchesMatch = msg.match(/\bBranches:\s*([^.]+)\.?$/i);
      var names = branchesMatch
        ? branchesMatch[1].trim().split(/\s+/).map(formatCmsBranchLabel).filter(Boolean)
        : [];
      var subject = names.length
        ? 'Publish stopped for "' + names.join('", "') + '"'
        : "Publish stopped";
      return (
        subject +
        ": " +
        gateInfo.label +
        " failed (" +
        truncateText(reason, 180) +
        "). Multiple drafts could not be isolated automatically; review them and save again."
      );
    }

    function formatDirectGateAnnotation(ann) {
      var title = String(ann.title || "").trim();
      var msg = cleanGateReason(ann.message);
      var directMatch = title.match(/^(.+?)\s+failed$/i);
      if (directMatch) {
        var gateKey = directMatch[1].trim().toLowerCase();
        var gateInfo = POST_MERGE_GATE_GUIDANCE[gateKey];
        if (gateInfo) {
          return (
            "Publish stopped: " +
            gateInfo.label +
            " failed (" +
            truncateText(msg, 200) +
            "). " +
            gateInfo.fix
          );
        }
      }
      var otherMsg = truncateText(msg, 200);
      return title ? title + ": " + otherMsg : otherMsg;
    }

    if (specific.length > 0) {
      var primary = formatSpecificBranchAnnotation(specific[0]);
      if (specific.length > 1) {
        return primary + " (+ " + (specific.length - 1) + " more)";
      }
      return primary;
    }

    if (batchFailures.length > 0) {
      return formatBatchFailureAnnotation(batchFailures[0]);
    }

    if (other.length > 0) {
      return formatDirectGateAnnotation(other[0]);
    }

    if (summaryAnn) {
      var sumMsg = String(summaryAnn.message || "")
        .replace(/\s+/g, " ")
        .trim();
      var listMatch = sumMsg.match(/^Not merged:\s*([^.]+)\./i);
      if (listMatch && listMatch[1]) {
        var names = listMatch[1].trim().split(/\s+/).map(formatCmsBranchLabel).filter(Boolean);
        if (names.length) {
          return (
            'Publish stopped for "' +
            names.join('", "') +
            '": an automated site check rejected this save.'
          );
        }
      }
      return truncateText(sumMsg, 200);
    }

    return "";
  }

  function isBlockingFailedRun(run, nowMs) {
    if (!run || run.status !== "completed") return false;
    var conclusion = typeof run.conclusion === "string" ? run.conclusion : "";
    if (
      !conclusion ||
      conclusion === "success" ||
      conclusion === "cancelled" ||
      conclusion === "skipped"
    ) {
      return false;
    }
    var ts = Date.parse(run.updated_at || run.created_at || "");
    if (!Number.isFinite(ts)) return false;
    var now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
    return now - ts <= FAILED_RUN_WINDOW_MS;
  }

  function isSafeGitHubRunUrl(url, repo) {
    if (typeof url !== "string") return false;
    var cleanRepo = repo || DEFAULT_REPO;
    var prefix = "https://github.com/" + cleanRepo + "/actions/runs/";
    if (url.indexOf(prefix) !== 0) return false;
    return /^\d+$/.test(url.slice(prefix.length));
  }

  /**
   * Builds a `repository_dispatch` request (`POST /repos/{owner}/{repo}/dispatches`).
   * Unlike `workflow_dispatch` (which requires `repo` / `Actions: write`),
   * `repository_dispatch` works with the `public_repo` OAuth scope issued by
   * `cms-auth/sveltia-auth.js` and with fine-grained PATs having `Contents: write`,
   * while always running `.github/workflows/cms-publish.yml` from `main`.
   */
  function buildDispatchRequest(apiBase, repo, token, eventType) {
    var base = String(apiBase || GITHUB_API_DEFAULT).replace(/\/+$/, "");
    var cleanRepo = repo || DEFAULT_REPO;
    var cleanEvent = eventType === EDIT_SAVED_EVENT ? EDIT_SAVED_EVENT : PUBLISH_NOW_EVENT;
    return {
      url: base + "/repos/" + cleanRepo + "/dispatches",
      init: {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + (token || ""),
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          event_type: cleanEvent
        })
      }
    };
  }

  function classifyPublishError(status) {
    if (status === 401) {
      return "Your GitHub sign-in expired. Sign in again, then tap Publish Now.";
    }
    if (status === 403) {
      return "This GitHub account does not have permission to publish changes to this shop. Sign in with the GitHub account that owns the shop, then try again.";
    }
    if (status === 404) {
      return "Could not reach the publish trigger on GitHub. Your edits will still be picked up by the backup schedule.";
    }
    if (status === 422) {
      return "GitHub could not start the publish right now. Try again in a moment.";
    }
    if (status === 429) {
      return "Too many publish requests at once. Wait a minute and try again.";
    }
    return "Couldn't reach GitHub right now. Try again in a moment.";
  }

  function resolvePublishNowViewState(hash) {
    var h = typeof hash === "string" ? hash.trim() : "";
    if (/^#\/workflow(?:\/|$)/.test(h)) return "workflow";
    return resolveCmsViewState(h);
  }

  function isActiveRunStatus(status) {
    return (
      status === "queued" ||
      status === "in_progress" ||
      status === "waiting" ||
      status === "pending" ||
      status === "requested"
    );
  }

  function renameJargon() {
    if (typeof document === "undefined") return;
    var targets = document.querySelectorAll(
      'button, [role="menu"], [role="menuitem"], [role="menuitem"] .label, [role="button"], dialog, [role="alertdialog"], [role="dialog"], dialog p, dialog div, [role="alertdialog"] p, [role="alertdialog"] div, [role="alertdialog"] a, [role="dialog"] p, [role="dialog"] div, label, nav, header, h1, h2, h3, h1 bdi, h2 bdi, h3 bdi, section p > bdi, main[aria-label], [role="grid"][aria-label], [id$="-error"], [role="alert"], span.label, span.truncated-text'
    );
    for (var i = 0; i < targets.length; i++) {
      var el = targets[i];
      if (el.closest && el.closest('input, textarea, [contenteditable="true"], [role="textbox"]')) {
        continue;
      }
      var tag = el.tagName ? el.tagName.toUpperCase() : "";
      var role = typeof el.getAttribute === "function" ? el.getAttribute("role") : null;
      var isAriaOnlyContainer = tag === "MAIN" || role === "grid";
      var isNavChrome = Boolean(
        el.closest &&
        el.closest('nav, [role="toolbar"], [role="menu"], [role="menuitem"], header, h1, h2')
      );
      var opts = { allowNav: isNavChrome };
      if (!isAriaOnlyContainer) {
        for (var n = el.firstChild; n; n = n.nextSibling) {
          if (n.nodeType === 3 && n.textContent) {
            var updated = replaceJargonInText(n.textContent, opts);
            if (updated !== n.textContent) n.textContent = updated;
          }
        }
      }
      var aria = el.getAttribute("aria-label");
      if (aria) {
        var ariaOpts = role === "grid" ? { allowNav: true } : opts;
        var updatedAria = replaceJargonInText(aria, ariaOpts);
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
        var parsedRepo = parseRepoConfig(text);
        repoSlug = parsedRepo.repo;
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

  /* In Sveltia 5.26.2 the sidebar is a tree where each collection is a
     div[role="treeitem"] carrying its label in data-label (legacy Sveltia
     0.172 used button[role="option"][data-label]). Hide the Journal row while
     its switch is off and restore it when enabled. This is deliberately
     CSS-only (no navigation): see the file-level comment above for why a
     forced redirect away from Journal is not safe to do here. No-op if a
     future Sveltia changes its markup. */
  function hideJournalWhenOff(root, enabledOverride) {
    var scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return 0;
    var enabled = typeof enabledOverride === "boolean" ? enabledOverride : journalEnabled;
    var label = labels.journal || "Journal";
    var options = scope.querySelectorAll(
      'div[role="treeitem"][data-label], button[role="option"][data-label]'
    );
    var matched = 0;
    for (var i = 0; i < options.length; i++) {
      var opt = options[i];
      var raw = opt.getAttribute("data-label");
      if (!raw || raw.replace(ISOLATE, "").trim() !== label) continue;
      var item = (typeof opt.closest === "function" && opt.closest(".option")) || opt;
      if (!item || !item.style) continue;
      matched += 1;
      if (enabled === false) {
        if (item.style.display !== "none") item.style.display = "none";
      } else if (item.style.display === "none") {
        item.style.display = "";
      }
    }
    return matched;
  }

  function currentSingletonLabel() {
    var m = /#\/collections\/_singletons\/entries\/([\w-]+)/.exec(location.hash);
    return m && labels[m[1]] ? labels[m[1]] : null;
  }

  /**
   * Classify the active Sveltia CMS hash route so `admin.css` can keep the
   * floating `.fulfillment-link` visible on the login screen and top-level
   * sections list while hiding it inside entry editors, secondary tab-bar
   * screens, and mobile item lists.
   *
   * - `"home"`: login screen or top-level Contents/Sections view (`""`, `"#"`,
   *   `"#/"`, `"#/collections"`). Safe on both desktop and mobile.
   * - `"collection-list"`: a folder collection's item list
   *   (`"#/collections/products"`, `"#/collections/journal"`). On desktop the
   *   left sidebar stays open with empty space at the bottom-left; on mobile
   *   the item list fills the viewport so CSS hides the pill.
   * - `"editor"`: any entry editor (`#/collections/.../entries/...`,
   *   `#/collections/.../new`). Sveltia hides the mobile bottom navigation bar
   *   here, so Help and Publish Now dock to compact bottom-edge controls and
   *   `.fulfillment-link` stays hidden on both desktop and mobile.
   * - `"tab-bar"`: secondary top-level Sveltia CMS routes (`#/assets`,
   *   `#/assets/...`, `#/menu`, `#/search`, `#/settings`, `#/workflow`, and
   *   non-editor fallback hashes) where the 56px mobile bottom navigation bar
   *   remains visible. `.fulfillment-link` stays hidden while Help, Publish
   *   Now, and banner stacks clear the bottom tab bar on mobile.
   */
  function resolveCmsViewState(hash) {
    var h = typeof hash === "string" ? hash.trim() : "";
    if (!h || h === "#" || h === "#/" || h === "#fulfillment" || /^#\/collections\/?$/.test(h)) {
      return "home";
    }
    if (/^#\/collections\/[\w-]+\/?$/.test(h)) {
      return "collection-list";
    }
    if (isEntryEditorRoute(h)) {
      return "editor";
    }
    return "tab-bar";
  }

  function syncFulfillmentLink() {
    if (typeof document === "undefined" || typeof location === "undefined") return;
    [".fulfillment-link", ".admin-help-link"].forEach(function (selector) {
      var link = document.querySelector(selector);
      if (!link) return;
      var state = resolveCmsViewState(location.hash);
      if (link.getAttribute("data-cms-view") !== state) {
        link.setAttribute("data-cms-view", state);
      }
    });
    var publishView = resolvePublishNowViewState(location.hash);
    var overlayDock = document.querySelector(".cms-overlay-dock");
    if (overlayDock && overlayDock.getAttribute("data-cms-view") !== publishView) {
      overlayDock.setAttribute("data-cms-view", publishView);
    }
    var publishControl = document.getElementById("publish-now-control");
    if (publishControl && publishControl.getAttribute("data-cms-view") !== publishView) {
      publishControl.setAttribute("data-cms-view", publishView);
    }
    var bannerStack = document.querySelector(".cms-banner-stack");
    if (bannerStack && bannerStack.getAttribute("data-cms-view") !== publishView) {
      bannerStack.setAttribute("data-cms-view", publishView);
    }
  }

  function computeKeyboardOffset(win) {
    var targetWin = win || (typeof window !== "undefined" ? window : null);
    if (!targetWin || !targetWin.visualViewport) return 0;
    var vv = targetWin.visualViewport;
    var scale = Number(vv.scale);
    if (Number.isFinite(scale) && scale > 1.05) return 0;
    var layoutHeight = Number(targetWin.innerHeight);
    var viewportHeight = Number(vv.height);
    var offsetTop = Number(vv.offsetTop) || 0;
    if (!Number.isFinite(layoutHeight) || !Number.isFinite(viewportHeight)) return 0;
    var inset = Math.round(layoutHeight - viewportHeight - offsetTop);
    return inset > 0 ? inset : 0;
  }

  function syncKeyboardOffset(win, doc) {
    var targetWin = win || (typeof window !== "undefined" ? window : null);
    var targetDoc = doc || (typeof document !== "undefined" ? document : null);
    var offset = computeKeyboardOffset(targetWin);
    if (
      targetDoc &&
      targetDoc.documentElement &&
      targetDoc.documentElement.style &&
      typeof targetDoc.documentElement.style.setProperty === "function"
    ) {
      targetDoc.documentElement.style.setProperty("--cms-keyboard-offset", offset + "px");
    }
    return offset;
  }

  function initKeyboardOffsetListener(win, doc) {
    var targetWin = win || (typeof window !== "undefined" ? window : null);
    var targetDoc = doc || (typeof document !== "undefined" ? document : null);
    syncKeyboardOffset(targetWin, targetDoc);
    if (
      !targetWin ||
      !targetWin.visualViewport ||
      typeof targetWin.visualViewport.addEventListener !== "function"
    ) {
      return null;
    }
    var vv = targetWin.visualViewport;
    var onViewportChange = function () {
      syncKeyboardOffset(targetWin, targetDoc);
    };
    vv.addEventListener("resize", onViewportChange);
    vv.addEventListener("scroll", onViewportChange);
    return function cleanup() {
      if (typeof vv.removeEventListener === "function") {
        vv.removeEventListener("resize", onViewportChange);
        vv.removeEventListener("scroll", onViewportChange);
      }
    };
  }

  /* ========================================================================
     Immediate Publish ("Publish Now") & Auto-Batch Dispatch controller
     ======================================================================== */
  var publishState = {
    mode: "idle", // "idle" | "ready" | "waiting" | "dispatching" | "publishing" | "success" | "error" | "expired"
    pendingCount: 0,
    pendingFingerprint: "",
    expiredToken: "",
    saveTriggered: false,
    dispatchedAt: 0,
    dispatchedCount: 0,
    statusMessage: "",
    statusTone: "",
    failedRunUrl: "",
    failedRunId: 0,
    failedAnnotationMessage: "",
    pollTimer: null,
    successTimer: null,
    autoDispatchTimer: null,
    postSaveTimers: [],
    inFlight: false,
    pollSeq: 0
  };

  function readLastAutoDispatchedFp(storage) {
    var store = storage;
    if (!store) {
      try {
        store = typeof window !== "undefined" ? window.localStorage : null;
      } catch (e) {
        return "";
      }
    }
    if (!store || typeof store.getItem !== "function") return "";
    try {
      return store.getItem(AUTO_DISPATCH_FP_KEY) || "";
    } catch (e) {
      return "";
    }
  }

  function writeLastAutoDispatchedFp(fp, storage) {
    var store = storage;
    if (!store) {
      try {
        store = typeof window !== "undefined" ? window.localStorage : null;
      } catch (e) {
        return;
      }
    }
    if (!store) return;
    try {
      if (fp && typeof store.setItem === "function") {
        store.setItem(AUTO_DISPATCH_FP_KEY, fp);
      } else if (!fp && typeof store.removeItem === "function") {
        store.removeItem(AUTO_DISPATCH_FP_KEY);
      }
    } catch (e) {
      /* Storage full or unavailable: auto-dispatch still guards in memory */
    }
  }

  function clearAutoDispatchTimer() {
    if (publishState.autoDispatchTimer) {
      clearTimeout(publishState.autoDispatchTimer);
      publishState.autoDispatchTimer = null;
    }
  }

  function clearPublishTimers() {
    if (publishState.pollTimer) {
      clearTimeout(publishState.pollTimer);
      publishState.pollTimer = null;
    }
    if (publishState.successTimer) {
      clearTimeout(publishState.successTimer);
      publishState.successTimer = null;
    }
    clearAutoDispatchTimer();
    for (var i = 0; i < publishState.postSaveTimers.length; i++) {
      clearTimeout(publishState.postSaveTimers[i]);
    }
    publishState.postSaveTimers = [];
  }

  function clearStaleSveltiaSession(storage) {
    return adminSession ? adminSession.clearStaleSveltiaSession(storage) : false;
  }

  function enterExpiredSessionMode(token, options) {
    var opts = options || {};
    clearPublishTimers();
    publishState.mode = "expired";
    publishState.expiredToken = token || "";
    publishState.failedRunUrl = "";
    publishState.statusMessage = EXPIRED_SESSION_MESSAGE;
    publishState.statusTone = "error";
    renderPublishControl();
    if (!opts.fromEvent && adminSession) {
      adminSession.notifySessionExpired({
        source: "cms-labels",
        status: 401,
        token: token || ""
      });
    }
  }

  function handleExpiredSessionSignIn() {
    if (adminSession) {
      adminSession.resetSessionAndReload({ beforeReload: clearPublishTimers });
      return;
    }
    clearPublishTimers();
  }

  function renderPublishControl() {
    if (typeof document === "undefined") return;
    var wrap = document.getElementById("publish-now-control");
    var btn = document.getElementById("publish-now-btn");
    var labelEl = document.getElementById("publish-now-label");
    var badgeEl = document.getElementById("publish-now-badge");
    var statusEl = document.getElementById("publish-now-status");
    if (!wrap || !btn || !labelEl || !badgeEl || !statusEl) return;

    var token = readSveltiaToken();
    if ((!token && publishState.mode !== "expired") || publishState.mode === "idle") {
      wrap.hidden = true;
      statusEl.hidden = true;
      statusEl.textContent = "";
      return;
    }

    wrap.hidden = false;
    btn.setAttribute("data-state", publishState.mode);

    var count = publishState.pendingCount;
    var editWord = count === 1 ? "saved edit" : "saved edits";

    if (publishState.mode === "dispatching") {
      btn.disabled = true;
      labelEl.textContent = "Starting publish…";
      badgeEl.hidden = count <= 0;
      badgeEl.textContent = String(count);
      btn.setAttribute("title", "Starting immediate batch publish on GitHub Actions…");
    } else if (publishState.mode === "waiting") {
      btn.disabled = false;
      labelEl.textContent = "Publish Now";
      badgeEl.hidden = count <= 0;
      badgeEl.textContent = String(count);
      btn.setAttribute(
        "title",
        "Waiting 1 min to batch saved edits (~3–5 min total) — tap Publish Now to skip the wait (~2–4 min)."
      );
    } else if (publishState.mode === "publishing") {
      btn.disabled = true;
      var activeCount = count > 0 ? count : publishState.dispatchedCount;
      var activeWord = activeCount === 1 ? "edit" : "edits";
      labelEl.textContent =
        activeCount > 0 ? "Publishing " + activeCount + " " + activeWord + "…" : "Publishing…";
      badgeEl.hidden = true;
      btn.setAttribute(
        "title",
        "Merging saved edits, running automated site checks, and deploying to yallternativeliving.com."
      );
    } else if (publishState.mode === "success") {
      btn.disabled = true;
      labelEl.textContent = "Published! Live in ~1 min";
      badgeEl.hidden = true;
      btn.setAttribute(
        "title",
        "Your changes are live or finishing deploy on Cloudflare (~1 min)."
      );
    } else if (publishState.mode === "expired") {
      btn.disabled = false;
      labelEl.textContent = "Session expired";
      badgeEl.hidden = count <= 0;
      badgeEl.textContent = String(count);
      btn.setAttribute("title", "Your GitHub sign-in expired. Click to sign in again at /admin/.");
    } else if (publishState.mode === "error") {
      btn.disabled = false;
      labelEl.textContent = count > 0 ? "Retry Publish" : "Publish Now";
      badgeEl.hidden = count <= 0;
      badgeEl.textContent = String(count);
      btn.setAttribute("title", publishState.statusMessage || "Tap to retry publishing now.");
    } else {
      btn.disabled = false;
      labelEl.textContent = "Publish Now";
      badgeEl.hidden = count <= 0;
      badgeEl.textContent = String(count);
      btn.setAttribute(
        "title",
        count +
          " " +
          editWord +
          " waiting — tap Publish Now to skip the 1-min batch wait and publish to yallternativeliving.com (~2–4 min)."
      );
    }

    if (publishState.statusMessage) {
      statusEl.textContent = "";
      statusEl.appendChild(document.createTextNode(publishState.statusMessage));
      if (
        publishState.statusTone === "error" &&
        publishState.failedRunUrl &&
        isSafeGitHubRunUrl(publishState.failedRunUrl, repoSlug)
      ) {
        var link = document.createElement("a");
        link.className = "publish-now-status__link";
        link.href = publishState.failedRunUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "View details ↗";
        statusEl.appendChild(link);
      }
      if (publishState.statusTone) {
        statusEl.setAttribute("data-tone", publishState.statusTone);
      } else {
        statusEl.removeAttribute("data-tone");
      }
      statusEl.hidden = false;
    } else {
      statusEl.textContent = "";
      statusEl.removeAttribute("data-tone");
      statusEl.hidden = true;
    }
  }

  function scheduleNextPublishPoll() {
    if (typeof window === "undefined") return;
    if (publishState.pollTimer) {
      clearTimeout(publishState.pollTimer);
      publishState.pollTimer = null;
    }
    if (!canUseGitHubApi(window) || !readSveltiaToken() || publishState.mode === "expired") return;
    var delay =
      publishState.mode === "publishing" ||
      publishState.mode === "dispatching" ||
      publishState.mode === "waiting"
        ? ACTIVE_POLL_MS
        : IDLE_POLL_MS;
    publishState.pollTimer = setTimeout(function () {
      publishState.pollTimer = null;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        scheduleNextPublishPoll();
        return;
      }
      refreshPublishStatus();
    }, delay);
  }

  function schedulePostSaveRefresh() {
    if (typeof window === "undefined" || !canUseGitHubApi(window)) return;
    /* Reset any pending 10s grace timer so rapid consecutive saves measure
       their grace window from the LAST save rather than firing mid-commit. */
    clearAutoDispatchTimer();
    var delays = [1200, 3500, 7500];
    for (var i = 0; i < delays.length; i++) {
      var id = setTimeout(function () {
        refreshPublishStatus();
      }, delays[i]);
      publishState.postSaveTimers.push(id);
    }
  }

  function triggerAutoBatchDispatch(keepalive) {
    clearAutoDispatchTimer();
    if (typeof window === "undefined" || !canUseGitHubApi(window)) return Promise.resolve(false);
    var token = readSveltiaToken();
    if (!token) return Promise.resolve(false);
    var fp = publishState.pendingFingerprint;
    if (
      !shouldAutoDispatchSave({
        saveTriggered: publishState.saveTriggered,
        count: publishState.pendingCount,
        fingerprint: fp,
        lastDispatchedFp: readLastAutoDispatchedFp(),
        activeRun: false,
        mode: publishState.mode
      })
    ) {
      return Promise.resolve(false);
    }
    writeLastAutoDispatchedFp(fp);
    publishState.saveTriggered = false;
    var req = buildDispatchRequest(resolveGitHubApiBase(window), repoSlug, token, EDIT_SAVED_EVENT);
    if (keepalive) {
      req.init.keepalive = true;
    }
    return fetch(req.url, req.init)
      .then(function (res) {
        if (res.ok || res.status === 204) {
          publishState.mode = "waiting";
          publishState.dispatchedAt = Date.now();
          publishState.dispatchedCount = publishState.pendingCount;
          publishState.statusMessage = WAITING_STATUS_MESSAGE;
          publishState.statusTone = "";
          renderPublishControl();
          scheduleNextPublishPoll();
          return true;
        }
        writeLastAutoDispatchedFp("");
        if (res.status === 401) {
          enterExpiredSessionMode(token);
          return false;
        }
        if (publishState.pendingCount > 0) {
          publishState.saveTriggered = true;
        }
        return false;
      })
      .catch(function () {
        /* Network blip: allow a future save/poll to try again */
        writeLastAutoDispatchedFp("");
        if (publishState.pendingCount > 0) {
          publishState.saveTriggered = true;
        }
        return false;
      });
  }

  function scheduleAutoBatchDispatch() {
    if (publishState.autoDispatchTimer) return;
    publishState.autoDispatchTimer = setTimeout(function () {
      publishState.autoDispatchTimer = null;
      triggerAutoBatchDispatch(false);
    }, AUTO_DISPATCH_DELAY_MS);
  }

  function githubGetJson(url, token) {
    return fetch(url, {
      method: "GET",
      cache: "no-store",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28"
      }
    }).then(function (res) {
      if (!res.ok) return { ok: false, status: res.status, data: null };
      return res
        .json()
        .then(function (data) {
          return { ok: true, status: res.status, data: data };
        })
        .catch(function () {
          return { ok: false, status: res.status, data: null };
        });
    });
  }

  function fetchRunJobs(apiBase, repo, runId, token) {
    if (!runId) return Promise.resolve([]);
    var jobsUrl =
      apiBase + "/repos/" + repo + "/actions/runs/" + encodeURIComponent(String(runId)) + "/jobs";
    return githubGetJson(jobsUrl, token)
      .then(function (res) {
        return res.ok && res.data && Array.isArray(res.data.jobs) ? res.data.jobs : [];
      })
      .catch(function () {
        return [];
      });
  }

  function fetchRunFailureMessage(apiBase, repo, runId, token) {
    if (!runId) return Promise.resolve("");
    if (publishState.failedRunId === runId && publishState.failedAnnotationMessage) {
      return Promise.resolve(publishState.failedAnnotationMessage);
    }
    return fetchRunJobs(apiBase, repo, runId, token)
      .then(function (jobs) {
        if (!jobs.length) return "";
        var targetJobs = jobs.filter(function (j) {
          return j && j.conclusion === "failure";
        });
        if (!targetJobs.length) targetJobs = jobs;
        var requests = targetJobs.slice(0, 3).map(function (job) {
          var annUrl =
            apiBase +
            "/repos/" +
            repo +
            "/check-runs/" +
            encodeURIComponent(String(job.id)) +
            "/annotations";
          return githubGetJson(annUrl, token)
            .then(function (res) {
              return res.ok && Array.isArray(res.data) ? res.data : [];
            })
            .catch(function () {
              return [];
            });
        });
        return Promise.all(requests).then(function (lists) {
          var combined = [];
          for (var i = 0; i < lists.length; i++) {
            combined = combined.concat(lists[i]);
          }
          var parsed = parsePublishAnnotations(combined);
          if (parsed) {
            publishState.failedRunId = runId;
            publishState.failedAnnotationMessage = parsed;
          }
          return parsed;
        });
      })
      .catch(function () {
        return "";
      });
  }

  function refreshPublishStatus() {
    if (typeof window === "undefined" || !canUseGitHubApi(window)) return Promise.resolve();
    var token = readSveltiaToken();
    if (!token) {
      clearPublishTimers();
      publishState.mode = "idle";
      publishState.expiredToken = "";
      publishState.pendingCount = 0;
      publishState.pendingFingerprint = "";
      publishState.saveTriggered = false;
      publishState.statusMessage = "";
      publishState.statusTone = "";
      renderPublishControl();
      return Promise.resolve();
    }
    if (publishState.mode === "expired") {
      if (token === publishState.expiredToken) {
        renderPublishControl();
        return Promise.resolve();
      }
      publishState.expiredToken = "";
    }
    if (publishState.inFlight) return Promise.resolve();

    publishState.inFlight = true;
    var seq = ++publishState.pollSeq;
    var apiBase = resolveGitHubApiBase(window);
    var refsUrl = apiBase + "/repos/" + repoSlug + "/git/matching-refs/heads/cms/";
    var runsUrl =
      apiBase +
      "/repos/" +
      repoSlug +
      "/actions/workflows/" +
      encodeURIComponent(PUBLISH_WORKFLOW_FILE) +
      "/runs?per_page=3";

    return Promise.all([githubGetJson(refsUrl, token), githubGetJson(runsUrl, token)])
      .then(function (results) {
        if (seq !== publishState.pollSeq) return;
        var refsRes = results[0];
        var runsRes = results[1];
        if (!refsRes.ok || runsRes.status === 401) {
          if (refsRes.status === 401 || runsRes.status === 401) {
            enterExpiredSessionMode(token);
          }
          return;
        }
        var summary = summarizePendingRefs(refsRes.data);
        var fp = fingerprintPendingRefs(refsRes.data);
        publishState.pendingCount = summary.count;
        publishState.pendingFingerprint = fp;

        if (summary.count === 0) {
          clearAutoDispatchTimer();
          publishState.saveTriggered = false;
          writeLastAutoDispatchedFp("");
          latestPendingRefs = null;
          latestPendingRefsAt = 0;
          if (
            pendingBranchFingerprint ||
            pendingBranchSyncIncomplete ||
            Object.keys(pendingBranchPayloadCache).length > 0
          ) {
            pendingBranchFingerprint = "";
            pendingBranchSyncIncomplete = false;
            pendingBranchOverlay = createEmptyValidationOverlay();
            pendingBranchPayloadCache = {};
            rebuildCachedValidationContext();
          }
        } else {
          latestPendingRefs = Array.isArray(refsRes.data) ? refsRes.data : null;
          latestPendingRefsAt = latestPendingRefs ? Date.now() : 0;
          if (fp && fp !== pendingBranchFingerprint) {
            // Defer /contents/ fetches until pre-save validation actually runs so
            // background publish-status polling never fires extra GitHub API calls.
            cachedValidationContext = null;
            validationContextPromise = null;
          }
        }

        var runs =
          runsRes.ok && runsRes.data && Array.isArray(runsRes.data.workflow_runs)
            ? runsRes.data.workflow_runs
            : [];
        var activeRun = null;
        var recentFinishedRun = null;
        var latestCompletedRun = null;
        for (var i = 0; i < runs.length; i++) {
          var run = runs[i];
          if (!run) continue;
          if (!activeRun && isActiveRunStatus(run.status)) {
            activeRun = run;
          }
          if (!latestCompletedRun && run.status === "completed") {
            latestCompletedRun = run;
          }
          if (
            !recentFinishedRun &&
            run.status === "completed" &&
            publishState.dispatchedAt > 0 &&
            Date.parse(run.created_at || "") >= publishState.dispatchedAt - 60000
          ) {
            recentFinishedRun = run;
          }
        }

        if (
          activeRun &&
          (summary.count > 0 ||
            publishState.mode === "publishing" ||
            publishState.mode === "waiting")
        ) {
          clearAutoDispatchTimer();
          return fetchRunJobs(apiBase, repoSlug, activeRun.id, token).then(function (jobs) {
            if (seq !== publishState.pollSeq) return;
            var activeMode = classifyActiveRunMode(jobs, publishState.mode, activeRun);
            publishState.mode = activeMode;
            publishState.failedRunUrl = "";
            publishState.statusMessage =
              activeMode === "waiting"
                ? WAITING_STATUS_MESSAGE
                : "Running site checks and publishing all pending edits in one batch…";
            publishState.statusTone = "";
            renderPublishControl();
          });
        } else if (publishState.mode === "publishing" || publishState.mode === "waiting") {
          if (summary.count === 0) {
            invalidateValidationContext();
            latestPendingRefs = [];
            latestPendingRefsAt = Date.now();
            loadValidationContext().catch(function () {});
            publishState.mode = "success";
            publishState.dispatchedAt = 0;
            publishState.dispatchedCount = 0;
            publishState.failedRunUrl = "";
            publishState.failedRunId = 0;
            publishState.failedAnnotationMessage = "";
            publishState.statusMessage =
              "Your edits were merged and are deploying to yallternativeliving.com (~1 min).";
            publishState.statusTone = "success";
            if (publishState.successTimer) clearTimeout(publishState.successTimer);
            publishState.successTimer = setTimeout(function () {
              publishState.successTimer = null;
              if (publishState.mode === "success") {
                publishState.mode = publishState.pendingCount > 0 ? "ready" : "idle";
                publishState.statusMessage = "";
                publishState.statusTone = "";
                renderPublishControl();
              }
            }, SUCCESS_BANNER_MS);
          } else if (
            recentFinishedRun &&
            recentFinishedRun.conclusion &&
            recentFinishedRun.conclusion !== "success" &&
            recentFinishedRun.conclusion !== "cancelled" &&
            recentFinishedRun.conclusion !== "skipped"
          ) {
            return fetchRunFailureMessage(apiBase, repoSlug, recentFinishedRun.id, token).then(
              function (annotationMsg) {
                if (seq !== publishState.pollSeq) return;
                publishState.mode = "error";
                publishState.dispatchedAt = 0;
                publishState.failedRunUrl = isSafeGitHubRunUrl(recentFinishedRun.html_url, repoSlug)
                  ? recentFinishedRun.html_url
                  : "";
                publishState.statusMessage = annotationMsg || DEFAULT_FAILED_PUBLISH_MESSAGE;
                publishState.statusTone = "error";
                renderPublishControl();
              }
            );
          } else if (
            (recentFinishedRun && recentFinishedRun.conclusion === "success") ||
            (publishState.dispatchedAt === 0 &&
              latestCompletedRun &&
              latestCompletedRun.conclusion === "success")
          ) {
            invalidateValidationContext();
            publishState.mode = "ready";
            publishState.dispatchedAt = 0;
            publishState.dispatchedCount = 0;
            publishState.failedRunUrl = "";
            publishState.statusMessage = "";
            publishState.statusTone = "";
          } else if (
            publishState.dispatchedAt > 0 &&
            Date.now() - publishState.dispatchedAt > DISPATCH_TIMEOUT_MS
          ) {
            publishState.mode = "ready";
            publishState.dispatchedAt = 0;
            publishState.dispatchedCount = 0;
            publishState.failedRunUrl = "";
            publishState.statusMessage = "";
            publishState.statusTone = "";
          }
        } else if (summary.count > 0) {
          var isFreshSave = Boolean(
            publishState.saveTriggered && fp && fp !== readLastAutoDispatchedFp()
          );
          if (!publishState.saveTriggered && isBlockingFailedRun(latestCompletedRun)) {
            return fetchRunFailureMessage(apiBase, repoSlug, latestCompletedRun.id, token).then(
              function (annotationMsg) {
                if (seq !== publishState.pollSeq) return;
                publishState.mode = "error";
                publishState.failedRunUrl = isSafeGitHubRunUrl(
                  latestCompletedRun.html_url,
                  repoSlug
                )
                  ? latestCompletedRun.html_url
                  : "";
                publishState.statusMessage = annotationMsg || DEFAULT_FAILED_PUBLISH_MESSAGE;
                publishState.statusTone = "error";
                renderPublishControl();
              }
            );
          } else if (publishState.mode !== "error" || isFreshSave) {
            publishState.mode = "ready";
            publishState.failedRunUrl = "";
            publishState.statusMessage = "";
            publishState.statusTone = "";
          }
        } else if (publishState.mode !== "success") {
          publishState.mode = "idle";
          publishState.failedRunUrl = "";
          publishState.statusMessage = "";
          publishState.statusTone = "";
        }
        if (
          summary.count > 0 &&
          shouldAutoDispatchSave({
            saveTriggered: publishState.saveTriggered,
            count: summary.count,
            fingerprint: fp,
            lastDispatchedFp: readLastAutoDispatchedFp(),
            activeRun: Boolean(activeRun),
            mode: publishState.mode
          })
        ) {
          scheduleAutoBatchDispatch();
        }
        renderPublishControl();
      })
      .catch(function () {
        /* Network blip: leave existing UI intact and retry on next poll */
      })
      .then(function () {
        publishState.inFlight = false;
        scheduleNextPublishPoll();
      });
  }

  function triggerImmediatePublish() {
    if (publishState.mode === "expired") {
      handleExpiredSessionSignIn();
      return Promise.resolve(false);
    }
    if (typeof window === "undefined" || !canUseGitHubApi(window)) return Promise.resolve(false);
    if (publishState.mode === "dispatching" || publishState.mode === "publishing") {
      return Promise.resolve(false);
    }
    var token = readSveltiaToken();
    if (!token) {
      enterExpiredSessionMode("");
      return Promise.resolve(false);
    }

    clearAutoDispatchTimer();
    publishState.saveTriggered = false;
    if (publishState.pendingFingerprint) {
      writeLastAutoDispatchedFp(publishState.pendingFingerprint);
    }

    publishState.mode = "dispatching";
    publishState.failedRunUrl = "";
    publishState.dispatchedCount = publishState.pendingCount;
    publishState.statusMessage = "Triggering immediate publish…";
    publishState.statusTone = "";
    renderPublishControl();

    var req = buildDispatchRequest(
      resolveGitHubApiBase(window),
      repoSlug,
      token,
      PUBLISH_NOW_EVENT
    );
    return fetch(req.url, req.init)
      .then(function (res) {
        if (res.ok || res.status === 204) {
          publishState.mode = "publishing";
          publishState.dispatchedAt = Date.now();
          publishState.statusMessage =
            "Skipping the wait — running site checks and publishing now (~2–4 min).";
          publishState.statusTone = "";
          renderPublishControl();
          scheduleNextPublishPoll();
          return true;
        }
        if (res.status === 401) {
          enterExpiredSessionMode(token);
          return false;
        }
        publishState.mode = "error";
        publishState.statusMessage = classifyPublishError(res.status);
        publishState.statusTone = "error";
        renderPublishControl();
        return false;
      })
      .catch(function () {
        publishState.mode = "error";
        publishState.statusMessage = classifyPublishError(0);
        publishState.statusTone = "error";
        renderPublishControl();
        return false;
      });
  }

  function isEditorSaveAction(target) {
    if (!target || typeof target.closest !== "function") return false;
    var clicked = target.closest('button, [role="menuitem"]');
    if (!clicked || clicked.disabled) return false;
    if (
      typeof clicked.getAttribute === "function" &&
      clicked.getAttribute("aria-disabled") === "true"
    ) {
      return false;
    }
    if (clicked.id === "unsaved-guard-save") return true;
    if (clicked.id === "publish-now-btn") return false;
    if (clicked.closest && clicked.closest("#unsaved-guard-dialog, #fulfillment-workspace")) {
      return false;
    }
    if (!isEntryEditorRoute()) return false;
    var text = (clicked.textContent || "").replace(ISOLATE, "").replace(/\s+/g, " ").trim();
    var role = typeof clicked.getAttribute === "function" ? clicked.getAttribute("role") : "";
    var isMenuItem =
      role === "menuitem" || Boolean(clicked.closest && clicked.closest('[role="menuitem"]'));
    if (isMenuItem) {
      return /^Save(?:\s|$)/i.test(text);
    }
    return text === "Save";
  }

  function initPublishNow() {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    var btn = document.getElementById("publish-now-btn");
    if (!btn) return;
    btn.addEventListener("click", function () {
      triggerImmediatePublish();
    });
    document.addEventListener("click", function (ev) {
      if (isEditorSaveAction(ev && ev.target)) {
        publishState.saveTriggered = true;
        schedulePostSaveRefresh();
      }
    });
    document.addEventListener("keydown", function (ev) {
      if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && String(ev.key || "").toLowerCase() === "s") {
        if (isEntryEditorRoute()) {
          publishState.saveTriggered = true;
          schedulePostSaveRefresh();
        }
      }
    });
    window.addEventListener("storage", function (ev) {
      var userStorageKey = adminSession && adminSession.USER_STORAGE_KEY;
      if (!ev || ev.key === null || (userStorageKey && ev.key === userStorageKey)) {
        refreshPublishStatus();
      }
    });
    if (adminSession) {
      adminSession.onSessionExpired(
        function (ev) {
          var detail = ev && ev.detail ? ev.detail : {};
          enterExpiredSessionMode(detail.token || readSveltiaToken() || "", { fromEvent: true });
        },
        null,
        "cms-labels"
      );
    }
    window.addEventListener("hashchange", function () {
      var view = resolvePublishNowViewState(location.hash);
      if (view !== "editor") {
        refreshPublishStatus();
      }
    });
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") {
        if (publishState.autoDispatchTimer) {
          triggerAutoBatchDispatch(true);
        }
      } else if (document.visibilityState === "visible") {
        refreshPublishStatus();
      }
    });
    window.addEventListener("pagehide", function () {
      if (publishState.autoDispatchTimer) {
        triggerAutoBatchDispatch(true);
      }
    });
    refreshPublishStatus();
  }

  /* ========================================================================
     Unsaved-changes navigation guard (Back arrow, Escape, browser Back/Forward,
     and tab reload/close)
     ======================================================================== */
  var SAVE_AND_LEAVE_TIMEOUT_MS = 15000;
  var bypassUnsavedGuard = false;
  var bypassHashNavActive = false;
  var bypassHashNavTimer = null;
  var suppressNextHashChange = false;
  var suppressHashChangeTimer = null;
  var postSaveListenerRegistered = false;
  var pendingExit = null;
  var pendingSaveAndLeave = null;
  var trackedEditorHash = "";
  var trackedEditorDirty = false;
  var newEntryUserEdited = false;
  var unsavedGuardTriggerEl = null;

  function getCurrentRouteHash() {
    return typeof location !== "undefined" && typeof location.hash === "string"
      ? location.hash.trim()
      : "";
  }

  function isEntryEditorRoute(hash) {
    var h = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
    return /^#\/collections\/.+\/(?:entries\/.+|new)(?:$|\?)/.test(h);
  }

  function isNewEntryEditorRoute(hash) {
    var h = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
    return /^#\/collections\/[^/?#]+\/new(?:$|\?)/.test(h);
  }

  function recordNewEntryUserEdit(hash) {
    var routeHash = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
    if (!isNewEntryEditorRoute(routeHash)) return false;
    if (trackedEditorHash && trackedEditorHash !== routeHash) {
      trackedEditorHash = routeHash;
    }
    newEntryUserEdited = true;
    return true;
  }

  function resolveElementTarget(target) {
    if (!target) return null;
    if (target.nodeType === 3) return target.parentElement || null;
    return target;
  }

  function isIgnoredGuardChrome(el) {
    if (!el || typeof el.closest !== "function") return false;
    return Boolean(
      el.closest(
        "#unsaved-guard-dialog, #fulfillment-workspace, .admin-shortcuts, #publish-now-bar"
      )
    );
  }

  function isNewEntryEditClickTarget(target) {
    var el = resolveElementTarget(target);
    if (!el || typeof el.closest !== "function") return false;
    if (isIgnoredGuardChrome(el)) return false;

    var interactiveControl = el.closest(
      '[role="switch"], [role="checkbox"], [role="radio"], [role="option"]'
    );
    if (interactiveControl) {
      var controlToolbar =
        typeof interactiveControl.closest === "function"
          ? interactiveControl.closest('[role="toolbar"]')
          : null;
      if (
        controlToolbar &&
        typeof controlToolbar.querySelector === "function" &&
        controlToolbar.querySelector('button[aria-label="Cancel Editing"]')
      ) {
        return false;
      }
      return true;
    }

    var btn = el.closest("button");
    if (!btn) return false;
    if (btn.id === "unsaved-guard-save" || btn.id === "publish-now-btn") return false;
    var ariaLabel =
      typeof btn.getAttribute === "function"
        ? String(btn.getAttribute("aria-label") || "").trim()
        : "";
    if (
      ariaLabel === "Cancel Editing" ||
      ariaLabel === "Preview" ||
      ariaLabel === "Show Editor Options" ||
      ariaLabel === "Show Content Options" ||
      ariaLabel === "Expand" ||
      ariaLabel === "Collapse"
    ) {
      return false;
    }
    var btnText = (btn.textContent || "").replace(ISOLATE, "").trim();
    if (btnText === "Save") return false;
    if (
      typeof btn.closest === "function" &&
      btn.closest('[role="toolbar"][aria-label="Global"], [role="toolbar"][aria-label="Secondary"]')
    ) {
      return false;
    }
    var toolbar = typeof btn.closest === "function" ? btn.closest('[role="toolbar"]') : null;
    if (
      toolbar &&
      typeof toolbar.querySelector === "function" &&
      toolbar.querySelector('button[aria-label="Cancel Editing"]')
    ) {
      return false;
    }
    if (
      typeof btn.closest === "function" &&
      btn.closest(
        '[data-key-path], .field, section.field, .field-wrapper, .list-wrapper, [role="group"]'
      )
    ) {
      return true;
    }
    return /^(?:Increase|Decrease|Add|Remove|Delete|Clear|Choose|Select|Upload|Replace|Move Up|Move Down|Duplicate)\b/i.test(
      ariaLabel
    );
  }

  function findEditorSaveButton(root) {
    var scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return null;
    var buttons = scope.querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      if (btn.id === "unsaved-guard-save" || btn.id === "publish-now-btn") continue;
      if (btn.closest && btn.closest("#unsaved-guard-dialog, #fulfillment-workspace")) continue;
      var text = (btn.textContent || "").replace(ISOLATE, "").trim();
      if (text !== "Save") continue;
      return btn;
    }
    return null;
  }

  function findEditorBackButton(root) {
    var scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelector !== "function") return null;
    return scope.querySelector('button[aria-label="Cancel Editing"]');
  }

  function isSaveButtonDirty(saveBtn) {
    if (!saveBtn) return false;
    if (saveBtn.disabled) return false;
    if (saveBtn.getAttribute && saveBtn.getAttribute("aria-disabled") === "true") return false;
    return true;
  }

  function hasUnsavedEditorChanges(root, hash) {
    var routeHash = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
    if (!isEntryEditorRoute(routeHash)) return false;
    if (isNewEntryEditorRoute(routeHash) && !newEntryUserEdited) return false;
    return isSaveButtonDirty(findEditorSaveButton(root));
  }

  function normalizePendingExit(target, root) {
    if (target && typeof target === "object" && target.type === "hash") {
      return {
        type: "hash",
        hash: typeof target.hash === "string" ? target.hash.trim() : ""
      };
    }
    if (target && typeof target === "object" && target.type === "back") {
      return {
        type: "back",
        button: target.button || findEditorBackButton(root)
      };
    }
    if (typeof target === "string") {
      return {
        type: "hash",
        hash: target.trim()
      };
    }
    return {
      type: "back",
      button: target || findEditorBackButton(root)
    };
  }

  function clearPendingSaveAndLeave() {
    if (!pendingSaveAndLeave) return;
    if (pendingSaveAndLeave.timerId !== null && typeof clearTimeout === "function") {
      clearTimeout(pendingSaveAndLeave.timerId);
    }
    if (
      pendingSaveAndLeave.observer &&
      typeof pendingSaveAndLeave.observer.disconnect === "function"
    ) {
      pendingSaveAndLeave.observer.disconnect();
    }
    pendingSaveAndLeave = null;
  }

  function clearHashNavBypass() {
    if (bypassHashNavTimer !== null && typeof clearTimeout === "function") {
      clearTimeout(bypassHashNavTimer);
      bypassHashNavTimer = null;
    }
    bypassHashNavActive = false;
    bypassUnsavedGuard = false;
  }

  function armHashNavBypass(holdUnsavedGuard) {
    bypassHashNavActive = true;
    if (holdUnsavedGuard) {
      bypassUnsavedGuard = true;
    }
    if (bypassHashNavTimer !== null && typeof clearTimeout === "function") {
      clearTimeout(bypassHashNavTimer);
    }
    if (typeof setTimeout === "function") {
      bypassHashNavTimer = setTimeout(function () {
        bypassHashNavTimer = null;
        bypassHashNavActive = false;
        if (holdUnsavedGuard) {
          bypassUnsavedGuard = false;
        }
      }, 50);
    }
  }

  function syncTrackedEditorState(hash, root) {
    var currentHash = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
    if (isEntryEditorRoute(currentHash)) {
      if (trackedEditorHash && trackedEditorHash !== currentHash) {
        newEntryUserEdited = false;
      }
      trackedEditorHash = currentHash;
      var saveBtn = findEditorSaveButton(root);
      if (saveBtn) {
        trackedEditorDirty =
          (!isNewEntryEditorRoute(currentHash) || newEntryUserEdited) && isSaveButtonDirty(saveBtn);
      } else {
        trackedEditorDirty = false;
      }
    } else {
      trackedEditorHash = "";
      trackedEditorDirty = false;
      newEntryUserEdited = false;
    }
    return {
      editorHash: trackedEditorHash,
      dirty: trackedEditorDirty
    };
  }

  function shouldInterceptHashNavigation(nextHash, root) {
    if (bypassUnsavedGuard || bypassHashNavActive) return false;
    var destination = typeof nextHash === "string" ? nextHash.trim() : getCurrentRouteHash();
    if (!trackedEditorHash || !isEntryEditorRoute(trackedEditorHash)) return false;
    if (destination === trackedEditorHash) return false;
    if (isNewEntryEditorRoute(trackedEditorHash) && !newEntryUserEdited) return false;
    var saveBtn = findEditorSaveButton(root);
    if (saveBtn) {
      return isSaveButtonDirty(saveBtn);
    }
    return trackedEditorDirty;
  }

  function executePendingExit(target, options) {
    var opts = options || {};
    var normalized = normalizePendingExit(target, opts.root);
    clearPendingSaveAndLeave();
    pendingExit = null;

    if (normalized.type === "hash") {
      armHashNavBypass(true);
      trackedEditorHash = isEntryEditorRoute(normalized.hash) ? normalized.hash : "";
      trackedEditorDirty = false;
      newEntryUserEdited = false;
      if (typeof opts.navigateHash === "function") {
        opts.navigateHash(normalized.hash);
      } else if (typeof window !== "undefined" && window.location) {
        window.location.hash = normalized.hash;
      }
      return true;
    }

    var targetBack = normalized.button || findEditorBackButton(opts.root);
    if (!targetBack || typeof targetBack.click !== "function") return false;
    trackedEditorDirty = false;
    newEntryUserEdited = false;
    armHashNavBypass(false);
    bypassUnsavedGuard = true;
    try {
      targetBack.click();
    } finally {
      bypassUnsavedGuard = false;
    }
    return true;
  }

  function completePendingSaveAndLeave(options) {
    if (!pendingSaveAndLeave) return false;
    var opts = options || {};
    var state = pendingSaveAndLeave;
    var activeHash =
      typeof opts.currentHash === "string" ? opts.currentHash.trim() : getCurrentRouteHash();
    if (state.editorHash && activeHash && activeHash !== state.editorHash) {
      clearPendingSaveAndLeave();
      pendingExit = null;
      return false;
    }
    return executePendingExit(state.exit, opts);
  }

  function armPendingSaveAndLeave(exitTarget, editorHash, editorSave, options) {
    var opts = options || {};
    clearPendingSaveAndLeave();
    var normalizedExit = normalizePendingExit(exitTarget, opts.root);
    var routeHash = typeof editorHash === "string" ? editorHash.trim() : getCurrentRouteHash();
    var state = {
      exit: normalizedExit,
      editorHash: routeHash,
      timerId: null,
      observer: null
    };
    pendingSaveAndLeave = state;

    var timeoutMs =
      typeof opts.timeoutMs === "number" && opts.timeoutMs > 0
        ? opts.timeoutMs
        : SAVE_AND_LEAVE_TIMEOUT_MS;
    if (typeof setTimeout === "function") {
      state.timerId = setTimeout(function () {
        if (pendingSaveAndLeave === state) {
          clearPendingSaveAndLeave();
        }
      }, timeoutMs);
    }

    var useCmsPostSave =
      typeof opts.hasCmsPostSave === "boolean" ? opts.hasCmsPostSave : postSaveListenerRegistered;
    var ObserverCtor =
      opts.MutationObserver || (typeof MutationObserver !== "undefined" ? MutationObserver : null);
    if (!useCmsPostSave && editorSave && ObserverCtor) {
      var observer = new ObserverCtor(function () {
        if (pendingSaveAndLeave !== state) return;
        if (!isSaveButtonDirty(editorSave)) {
          completePendingSaveAndLeave(opts);
        }
      });
      if (typeof observer.observe === "function") {
        observer.observe(editorSave, {
          attributes: true,
          attributeFilter: ["disabled", "aria-disabled"]
        });
        state.observer = observer;
      }
    }

    return state;
  }

  function handlePostSaveLeave() {
    return completePendingSaveAndLeave();
  }

  function getUnsavedGuardState() {
    return {
      bypassUnsavedGuard: bypassUnsavedGuard,
      bypassHashNavActive: bypassHashNavActive,
      postSaveListenerRegistered: postSaveListenerRegistered,
      pendingExit: pendingExit,
      pendingSaveAndLeave: pendingSaveAndLeave,
      trackedEditorHash: trackedEditorHash,
      trackedEditorDirty: trackedEditorDirty,
      newEntryUserEdited: newEntryUserEdited,
      unsavedGuardTriggerEl: unsavedGuardTriggerEl
    };
  }

  function resetUnsavedGuardState() {
    clearPendingSaveAndLeave();
    if (bypassHashNavTimer !== null && typeof clearTimeout === "function") {
      clearTimeout(bypassHashNavTimer);
      bypassHashNavTimer = null;
    }
    if (suppressHashChangeTimer !== null && typeof clearTimeout === "function") {
      clearTimeout(suppressHashChangeTimer);
      suppressHashChangeTimer = null;
    }
    bypassUnsavedGuard = false;
    bypassHashNavActive = false;
    suppressNextHashChange = false;
    postSaveListenerRegistered = false;
    pendingExit = null;
    trackedEditorHash = "";
    trackedEditorDirty = false;
    newEntryUserEdited = false;
    unsavedGuardTriggerEl = null;
  }

  function isRestorableUnsavedGuardTarget(el) {
    if (!el || typeof el.focus !== "function") return false;
    if (typeof document !== "undefined") {
      if (el === document.body || el === document.documentElement) return false;
      if (typeof el.isConnected === "boolean" && !el.isConnected) return false;
      if (
        typeof document.contains === "function" &&
        typeof el.nodeType === "number" &&
        !document.contains(el)
      ) {
        return false;
      }
    }
    if (el.disabled || el.hidden) return false;
    if (typeof el.getAttribute === "function" && el.getAttribute("aria-hidden") === "true") {
      return false;
    }
    if (typeof el.closest === "function" && el.closest("[hidden], [inert]")) {
      return false;
    }
    if (typeof el.getBoundingClientRect === "function") {
      var rect = el.getBoundingClientRect();
      if (rect && rect.width === 0 && rect.height === 0) return false;
    }
    return true;
  }

  function restoreUnsavedGuardFocus() {
    var target = unsavedGuardTriggerEl;
    unsavedGuardTriggerEl = null;
    if (!isRestorableUnsavedGuardTarget(target)) return false;
    try {
      target.focus();
      return true;
    } catch {
      return false;
    }
  }

  function closeUnsavedGuardDialog(options) {
    var shouldRestore = !(options && options.restoreFocus === false);
    if (!shouldRestore) {
      unsavedGuardTriggerEl = null;
    }
    if (typeof document === "undefined") return;
    var dlg = document.getElementById("unsaved-guard-dialog");
    if (!dlg) {
      if (shouldRestore) restoreUnsavedGuardFocus();
      return;
    }
    if (typeof dlg.close === "function" && dlg.open) {
      dlg.close();
    } else {
      dlg.removeAttribute("open");
    }
    if (shouldRestore) {
      restoreUnsavedGuardFocus();
    }
  }

  function openUnsavedGuardDialog(target) {
    if (typeof document === "undefined") return false;
    var dlg = document.getElementById("unsaved-guard-dialog");
    if (!dlg) return false;
    if (!dlg.open) {
      var active = document.activeElement;
      var insideDialog = active && typeof dlg.contains === "function" && dlg.contains(active);
      if (
        active &&
        active !== document.body &&
        active !== document.documentElement &&
        !insideDialog &&
        typeof active.focus === "function"
      ) {
        unsavedGuardTriggerEl = active;
      } else if (
        target &&
        typeof target === "object" &&
        target.button &&
        typeof target.button.focus === "function"
      ) {
        unsavedGuardTriggerEl = target.button;
      } else {
        unsavedGuardTriggerEl = null;
      }
    }
    pendingExit = normalizePendingExit(target);
    if (!dlg.open) {
      if (typeof dlg.showModal === "function") {
        dlg.showModal();
      } else {
        dlg.setAttribute("open", "");
      }
    }
    var saveAction = document.getElementById("unsaved-guard-save");
    if (saveAction && typeof saveAction.focus === "function") saveAction.focus();
    return true;
  }

  function initUnsavedGuard() {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    var dlg = document.getElementById("unsaved-guard-dialog");
    var saveAction = document.getElementById("unsaved-guard-save");
    var stayAction = document.getElementById("unsaved-guard-stay");
    var leaveAction = document.getElementById("unsaved-guard-leave");
    if (!dlg || !saveAction || !stayAction || !leaveAction) return;

    syncTrackedEditorState();

    var triggeringSaveAndLeave = false;
    saveAction.addEventListener("click", function () {
      var exitTarget = pendingExit || normalizePendingExit(findEditorBackButton());
      var currentHash = getCurrentRouteHash();
      closeUnsavedGuardDialog({ restoreFocus: false });
      var editorSave = findEditorSaveButton();
      if (editorSave && isSaveButtonDirty(editorSave)) {
        armPendingSaveAndLeave(exitTarget, currentHash, editorSave);
        triggeringSaveAndLeave = true;
        try {
          editorSave.click();
        } finally {
          triggeringSaveAndLeave = false;
        }
      } else {
        clearPendingSaveAndLeave();
        pendingExit = null;
      }
    });

    stayAction.addEventListener("click", function () {
      closeUnsavedGuardDialog();
      clearPendingSaveAndLeave();
      pendingExit = null;
    });

    dlg.addEventListener("cancel", function () {
      clearPendingSaveAndLeave();
      pendingExit = null;
    });

    dlg.addEventListener("close", function () {
      restoreUnsavedGuardFocus();
    });

    leaveAction.addEventListener("click", function () {
      var targetExit = pendingExit || normalizePendingExit(findEditorBackButton());
      closeUnsavedGuardDialog({ restoreFocus: false });
      executePendingExit(targetExit);
    });

    function onEditorActivity(ev) {
      var target = resolveElementTarget(ev && ev.target);
      if (isIgnoredGuardChrome(target)) {
        return;
      }
      recordNewEntryUserEdit();
      if (pendingSaveAndLeave) {
        clearPendingSaveAndLeave();
      }
      syncTrackedEditorState();
    }

    document.addEventListener("input", onEditorActivity, true);
    document.addEventListener("change", onEditorActivity, true);
    document.addEventListener("paste", onEditorActivity, true);
    document.addEventListener("cut", onEditorActivity, true);
    document.addEventListener(
      "click",
      function (ev) {
        if (triggeringSaveAndLeave) return;
        var target = ev && ev.target;
        if (isNewEntryEditorRoute() && isNewEntryEditClickTarget(target)) {
          recordNewEntryUserEdit();
          if (pendingSaveAndLeave) {
            clearPendingSaveAndLeave();
          }
          syncTrackedEditorState();
        }
        if (!pendingSaveAndLeave) return;
        var btn = target && typeof target.closest === "function" ? target.closest("button") : null;
        if (!btn || (typeof btn.closest === "function" && btn.closest("#unsaved-guard-dialog"))) {
          return;
        }
        var editorSave = findEditorSaveButton();
        if (editorSave && (btn === editorSave || editorSave.contains(btn))) {
          clearPendingSaveAndLeave();
          pendingExit = null;
        }
      },
      true
    );
    document.addEventListener(
      "keydown",
      function (ev) {
        if (
          !triggeringSaveAndLeave &&
          pendingSaveAndLeave &&
          ev &&
          (ev.metaKey || ev.ctrlKey) &&
          String(ev.key || "").toLowerCase() === "s"
        ) {
          clearPendingSaveAndLeave();
          pendingExit = null;
        }
      },
      true
    );

    function handleHashNavigationGuard(ev) {
      if (ev.type === "hashchange" && suppressNextHashChange) {
        suppressNextHashChange = false;
        if (suppressHashChangeTimer !== null && typeof clearTimeout === "function") {
          clearTimeout(suppressHashChangeTimer);
          suppressHashChangeTimer = null;
        }
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        return;
      }

      var destinationHash = getCurrentRouteHash();

      if (shouldInterceptHashNavigation(destinationHash)) {
        var editorHashToRestore = trackedEditorHash;
        if (typeof ev.preventDefault === "function") ev.preventDefault();
        if (typeof ev.stopPropagation === "function") ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        if (ev.type === "popstate") {
          suppressNextHashChange = true;
          if (suppressHashChangeTimer !== null && typeof clearTimeout === "function") {
            clearTimeout(suppressHashChangeTimer);
          }
          if (typeof setTimeout === "function") {
            suppressHashChangeTimer = setTimeout(function () {
              suppressHashChangeTimer = null;
              suppressNextHashChange = false;
            }, 50);
          }
        }
        if (
          typeof window.history !== "undefined" &&
          typeof window.history.pushState === "function" &&
          editorHashToRestore
        ) {
          window.history.pushState(null, "", editorHashToRestore);
        }
        openUnsavedGuardDialog({ type: "hash", hash: destinationHash });
        return;
      }

      if (
        pendingSaveAndLeave &&
        pendingSaveAndLeave.editorHash &&
        destinationHash !== pendingSaveAndLeave.editorHash
      ) {
        clearPendingSaveAndLeave();
      }
      if (ev.type === "hashchange" && bypassHashNavActive) {
        clearHashNavBypass();
      }
      syncTrackedEditorState(destinationHash);
    }

    /* Capture phase so we intercept browser Back/Forward hash navigation
       before Sveltia's bubble-phase router unmounts a dirty editor. */
    window.addEventListener("popstate", handleHashNavigationGuard, true);
    window.addEventListener("hashchange", handleHashNavigationGuard, true);

    /* Capture phase so we intercept Sveltia's Back arrow before its Svelte
       onclick handler navigates away silently. */
    document.addEventListener(
      "click",
      function (ev) {
        if (bypassUnsavedGuard) return;
        var target = ev.target;
        var backBtn =
          target && typeof target.closest === "function"
            ? target.closest('button[aria-label="Cancel Editing"]')
            : null;
        if (!backBtn) return;
        if (!hasUnsavedEditorChanges()) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        openUnsavedGuardDialog({ type: "back", button: backBtn });
      },
      true
    );

    /* Capture phase for Escape (which Sveltia binds to Cancel Editing) only
       when no modal or popup menu is currently open. */
    document.addEventListener(
      "keydown",
      function (ev) {
        if (bypassUnsavedGuard || ev.key !== "Escape") return;
        if (!hasUnsavedEditorChanges()) return;
        var openOverlay = document.querySelector(
          'dialog[open], [role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden]), [role="menu"]'
        );
        if (openOverlay) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        openUnsavedGuardDialog({ type: "back", button: findEditorBackButton() });
      },
      true
    );

    window.addEventListener("beforeunload", function (ev) {
      if (bypassUnsavedGuard || !hasUnsavedEditorChanges()) return;
      ev.preventDefault();
      ev.returnValue = "";
    });
  }

  function isProductEditorRoute(hash) {
    var h =
      typeof hash === "string"
        ? hash.trim()
        : typeof location !== "undefined" && typeof location.hash === "string"
          ? location.hash.trim()
          : "";
    return /^#\/collections\/products\/(?:entries\/.+|new)(?:$|\?)/.test(h);
  }

  /**
   * Inspects currently rendered product variant inputs for the three QA rules
   * most likely to stop an automated publish (`qa-check.js` lines 505-576):
   *   1. At least one variant option must have Price difference = 0.
   *   2. Variant option names cannot contain `[`, `]`, or `|`.
   *   3. A per-option Stock count is filled in for every option or for none.
   * Returns a plain-English warning string, or `""` when valid / not applicable.
   */
  function inspectProductVariantInputs(root, hash) {
    if (!isProductEditorRoute(hash)) return "";
    var scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return "";

    var deltaInputs = [];
    var labelInputs = [];
    var stockInputs = [];
    var seenDelta = [];
    var seenLabel = [];
    var seenStock = [];

    function pushUnique(arr, seen, el) {
      if (!el || seen.indexOf(el) !== -1) return;
      if (el.closest && el.closest("#fulfillment-workspace, #unsaved-guard-dialog")) return;
      seen.push(el);
      arr.push(el);
    }

    var keyedDeltas = scope.querySelectorAll(
      '[data-key-path*="variants.options."][data-key-path$=".priceDelta"] input'
    );
    for (var i = 0; i < keyedDeltas.length; i++) {
      pushUnique(deltaInputs, seenDelta, keyedDeltas[i]);
    }
    var keyedLabels = scope.querySelectorAll(
      '[data-key-path*="variants.options."][data-key-path$=".label"] input'
    );
    for (var j = 0; j < keyedLabels.length; j++) {
      pushUnique(labelInputs, seenLabel, keyedLabels[j]);
    }

    var keyedStocks = scope.querySelectorAll(
      '[data-key-path*="variants.options."][data-key-path$=".stock"] input'
    );
    for (var q = 0; q < keyedStocks.length; q++) {
      pushUnique(stockInputs, seenStock, keyedStocks[q]);
    }

    var needFallbackDelta = !deltaInputs.length;
    var needFallbackLabel = !labelInputs.length;
    var needFallbackStock = !stockInputs.length;
    if (needFallbackDelta || needFallbackLabel || needFallbackStock) {
      var sections = scope.querySelectorAll('section, [role="group"], .field');
      for (var s = 0; s < sections.length; s++) {
        var sec = sections[s];
        if (!sec || (sec.closest && sec.closest("#fulfillment-workspace, #unsaved-guard-dialog"))) {
          continue;
        }
        var titleEl =
          sec.querySelector && (sec.querySelector("h4, label") || sec.querySelector("header"));
        var labelText = titleEl
          ? (titleEl.textContent || "")
              .replace(ISOLATE, "")
              .replace(/\s*(?:\*|Required)\s*$/i, "")
              .trim()
          : "";
        if (needFallbackDelta && labelText === "Price difference") {
          var numInput = sec.querySelector && sec.querySelector('input[type="number"], input');
          pushUnique(deltaInputs, seenDelta, numInput);
        } else if (needFallbackLabel && labelText === "Option name") {
          var txtInput = sec.querySelector && sec.querySelector('input[type="text"], input');
          pushUnique(labelInputs, seenLabel, txtInput);
        } else if (needFallbackStock && labelText === "Stock count for this option") {
          var stockInput = sec.querySelector && sec.querySelector('input[type="number"], input');
          pushUnique(stockInputs, seenStock, stockInput);
        }
      }
    }

    for (var k = 0; k < labelInputs.length; k++) {
      var optName = String(labelInputs[k].value || "");
      if (/[[\]|]/.test(optName)) {
        return "Variants check: Option names can't contain [ ] or | — those characters break the cart.";
      }
    }

    if (deltaInputs.length > 0) {
      var hasZero = false;
      for (var d = 0; d < deltaInputs.length; d++) {
        var raw = String(deltaInputs[d].value == null ? "" : deltaInputs[d].value).trim();
        var num = raw === "" ? 0 : Number(raw);
        if (Number.isFinite(num) && num === 0) {
          hasZero = true;
          break;
        }
      }
      if (!hasZero) {
        return "Variants check: One Size/Option needs Price difference = $0 (that's the base price) before this product can publish.";
      }
    }

    /* Sizes are counted separately only when EVERY option has a count
       (workers/state/stock-units.js); a count on some of them is refused by
       qa-check.js, so say so here, while the owner is still typing. */
    if (stockInputs.length > 1) {
      var filled = 0;
      for (var n = 0; n < stockInputs.length; n++) {
        var stockRaw = stockInputs[n].value;
        if (String(stockRaw == null ? "" : stockRaw).trim() !== "") filled++;
      }
      if (filled > 0 && filled < stockInputs.length) {
        return "Variants check: Give every option its own Stock count, or leave them all blank. A count on only some options can't publish.";
      }
    }

    return "";
  }

  var CLAIMS_SCAN_DEBOUNCE_MS = 180;
  var claimsScanTimer = null;
  var claimsBannerState = {
    dismissedWarning: "",
    dismissedRoute: "",
    renderedWarning: "",
    renderedBanner: null,
    returnFocusEl: null
  };

  function getCopyClaimsRules() {
    if (typeof window !== "undefined" && window.CopyClaimsRules) {
      return window.CopyClaimsRules;
    }
    if (typeof require === "function") {
      try {
        return require("./copy-claims-rules.js");
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  var PRESCRIPTION_BLOCK_RE = /prescription/i;

  function getSearchQueryPolicy() {
    if (typeof window !== "undefined" && window.SearchQueryPolicy) {
      return window.SearchQueryPolicy;
    }
    if (typeof require === "function") {
      try {
        return require("./search-query-policy.js");
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  function isSearchExtraSynonymsKeyPath(keyPath) {
    if (!keyPath || typeof keyPath !== "string") return false;
    return keyPath === "search.extraSynonyms" || keyPath.indexOf("search.extraSynonyms.") === 0;
  }

  function findSearchQueryPolicyBlockingTerms(text, keyPath) {
    if (!text || typeof text !== "string" || !isSearchExtraSynonymsKeyPath(keyPath)) return [];
    var policy = getSearchQueryPolicy();
    if (!policy) return [];
    var matchBest =
      typeof policy.bestHit === "function"
        ? policy.bestHit
        : typeof policy.firstHit === "function"
          ? policy.firstHit
          : null;
    if (!matchBest) return [];
    var medicalTerms = Array.isArray(policy.MEDICAL_QUERY_TERMS)
      ? policy.MEDICAL_QUERY_TERMS
      : null;
    var substantiationTerms = Array.isArray(policy.QUERY_SIDE_SUBSTANTIATION_WORDS)
      ? policy.QUERY_SIDE_SUBSTANTIATION_WORDS
      : Array.isArray(policy.SUBSTANTIATION_WORDS)
        ? policy.SUBSTANTIATION_WORDS
        : null;
    var normalizedSpace = text.replace(/[_.-]+/g, " ");
    var normalizedCompact = text.replace(/[-.]+/g, "");
    var candidates = [text];
    if (candidates.indexOf(normalizedSpace) === -1) candidates.push(normalizedSpace);
    if (candidates.indexOf(normalizedCompact) === -1) candidates.push(normalizedCompact);
    var hits = [];
    function collectFrom(list) {
      if (!list) return;
      for (var i = 0; i < candidates.length; i++) {
        var hit = matchBest(candidates[i], list);
        if (hit && hit.term && hits.indexOf(hit.term) === -1) {
          hits.push(hit.term);
        }
      }
    }
    collectFrom(medicalTerms);
    collectFrom(substantiationTerms);
    return hits;
  }

  function findClaimTermsInText(text) {
    if (!text || typeof text !== "string") return [];
    var rules = getCopyClaimsRules();
    if (!rules || typeof rules.findLiveClaimMatches !== "function") return [];
    return rules.findLiveClaimMatches(text);
  }

  var NON_COPY_CONTAINER_SELECTOR =
    '#fulfillment-workspace, #unsaved-guard-dialog, .cms-banner-stack, dialog, [role="dialog"], [role="alertdialog"], [role="search"]';

  var NON_COPY_INPUT_TYPES = {
    hidden: true,
    number: true,
    date: true,
    "datetime-local": true,
    time: true,
    month: true,
    week: true,
    url: true,
    email: true,
    tel: true,
    color: true,
    range: true,
    checkbox: true,
    radio: true,
    file: true,
    submit: true,
    button: true,
    reset: true,
    image: true,
    search: true,
    password: true
  };

  var NON_COPY_KEY_LEAF_RE =
    /^(?:id|slug|sku|skus|squareSku|squareSkus|mpn|url|href|link|image|images|photo|photos|video|videos|src|path|file|icon|email|handle|code|color|hex|date|startDate|endDate|publishedAt|time|month|year|price|originalPrice|priceDelta|stock|rating|count|step|order|weight|sortOrder|priority|hash|checksum|key)$|(?:Id|Slug|Url|URL|Href|Link|Image|Photo|Src|Path|File|Email|Sku|SKU|Color|Hex|Hash|Checksum)$/;

  var COPY_KEY_ALLOW_RE = /(?:Alt|estimatedBatchDate)$/;

  function extractKeyPath(el) {
    if (!el) return "";
    if (typeof el.getAttribute === "function") {
      var direct = el.getAttribute("data-key-path");
      if (direct) return String(direct).trim();
    }
    if (typeof el.closest === "function") {
      var carrier = el.closest("[data-key-path]");
      if (carrier && typeof carrier.getAttribute === "function") {
        return String(carrier.getAttribute("data-key-path") || "").trim();
      }
    }
    return "";
  }

  function isNonCopyKeyPath(keyPath) {
    if (!keyPath || typeof keyPath !== "string") return false;
    if (isSearchExtraSynonymsKeyPath(keyPath)) return false;
    var parts = keyPath.split(".").filter(function (part) {
      return part !== "" && !/^\d+$/.test(part);
    });
    if (!parts.length) return false;
    var leaf = parts[parts.length - 1];
    if (COPY_KEY_ALLOW_RE.test(leaf)) return false;
    if (NON_COPY_KEY_LEAF_RE.test(leaf)) return true;
    for (var i = 0; i < parts.length - 1; i++) {
      if (parts[i] === "squareSkus") return true;
    }
    return false;
  }

  function isElementHidden(el) {
    if (!el) return true;
    if (el.hidden) return true;
    if (typeof el.getAttribute === "function" && el.getAttribute("aria-hidden") === "true") {
      return true;
    }
    if (typeof el.closest === "function" && el.closest('[hidden], [aria-hidden="true"]')) {
      return true;
    }
    if (
      typeof window !== "undefined" &&
      typeof window.getComputedStyle === "function" &&
      typeof Element !== "undefined" &&
      el instanceof Element
    ) {
      try {
        var style = window.getComputedStyle(el);
        if (style && (style.display === "none" || style.visibility === "hidden")) {
          return true;
        }
      } catch (e) {
        // Ignore computed-style errors on detached nodes
      }
    }
    return false;
  }

  function isNonCopyControl(el, keyPath) {
    if (!el) return true;
    if (typeof el.closest === "function" && el.closest(NON_COPY_CONTAINER_SELECTOR)) {
      return true;
    }
    if (isElementHidden(el)) return true;
    if (el.disabled || el.readOnly) return true;

    var tag = el.tagName ? String(el.tagName).toUpperCase() : "";
    var role =
      typeof el.getAttribute === "function"
        ? String(el.getAttribute("role") || "").toLowerCase()
        : "";
    if (role === "combobox" || role === "searchbox" || role === "spinbutton") {
      return true;
    }

    if (tag === "INPUT") {
      var inputType =
        (typeof el.getAttribute === "function" ? el.getAttribute("type") : null) || el.type || "";
      var normalizedType = String(inputType).toLowerCase().trim();
      if (normalizedType && NON_COPY_INPUT_TYPES[normalizedType]) {
        return true;
      }
    }

    var resolvedKeyPath = typeof keyPath === "string" ? keyPath : extractKeyPath(el);
    if (resolvedKeyPath && isNonCopyKeyPath(resolvedKeyPath)) {
      return true;
    }

    return false;
  }

  function readControlText(el) {
    if (!el) return "";
    var tag = el.tagName ? String(el.tagName).toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || typeof el.value === "string") {
      return String(el.value || "");
    }
    if (typeof el.innerText === "string" && el.innerText.trim()) {
      return el.innerText;
    }
    if (typeof el.textContent === "string") {
      return el.textContent;
    }
    return "";
  }

  function cleanFieldLabel(raw) {
    if (!raw || typeof raw !== "string") return "";
    return raw
      .replace(ISOLATE, "")
      .replace(/\s*(?:\*|Required|Optional)\s*$/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function humanizeKeyPath(keyPath) {
    if (!keyPath || typeof keyPath !== "string") return "";
    var parts = keyPath.split(".").filter(function (part) {
      return part !== "" && !/^\d+$/.test(part);
    });
    if (!parts.length) return "";
    var leaf = parts[parts.length - 1];
    var spaced = leaf
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .trim();
    if (!spaced) return "";
    return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
  }

  var GENERIC_CONTROL_LABEL_RE =
    /^(?:text\s*editor|rich\s*text\s*editor|markdown\s*editor|editor)$/i;

  function resolveControlLabel(el, scope) {
    if (!el) return "";
    var root = scope || (typeof document !== "undefined" ? document : null);

    if (typeof el.getAttribute === "function") {
      var ariaLabel = cleanFieldLabel(el.getAttribute("aria-label") || "");
      if (ariaLabel && !GENERIC_CONTROL_LABEL_RE.test(ariaLabel)) {
        return ariaLabel;
      }
      var labelledBy = el.getAttribute("aria-labelledby");
      if (labelledBy && root && typeof root.getElementById === "function") {
        var ids = String(labelledBy).trim().split(/\s+/);
        var parts = [];
        for (var i = 0; i < ids.length; i++) {
          var ref = root.getElementById(ids[i]);
          var refText = ref ? cleanFieldLabel(ref.textContent || "") : "";
          if (refText) parts.push(refText);
        }
        if (parts.length) return parts.join(" ");
      }
      var id = el.id || el.getAttribute("id");
      if (id && root && typeof root.querySelector === "function") {
        var escapedId = String(id).replace(/["\\]/g, "\\$&");
        var explicitLabel = root.querySelector('label[for="' + escapedId + '"]');
        var explicitText = explicitLabel ? cleanFieldLabel(explicitLabel.textContent || "") : "";
        if (explicitText) return explicitText;
      }
    }

    if (typeof el.closest === "function") {
      var container =
        el.closest("[data-key-path]") || el.closest('section, [role="group"], .field');
      if (container && typeof container.querySelector === "function") {
        var titleEl = container.querySelector("h4, label") || container.querySelector("header");
        var titleText = titleEl ? cleanFieldLabel(titleEl.textContent || "") : "";
        if (titleText) return titleText;
      }
    }

    var keyPath = extractKeyPath(el);
    return keyPath ? humanizeKeyPath(keyPath) : "";
  }

  /**
   * Live claims heads-up for Savanna while editing any CMS entry or singleton:
   * runs the shared 70-rule copy-claims engine across all visible copy inputs,
   * textareas, and rich-text/Markdown editors, skipping non-copy controls and
   * overlays. Distinguishes advisory matches from save-blocking matches
   * (/prescription/i in any copy field or SearchQueryPolicy hits under
   * search.extraSynonyms) so the banner never claims saving will succeed when
   * pre-save validation will block it.
   */
  function analyzeEditorClaimInputs(root, hash) {
    if (!isEntryEditorRoute(hash)) return null;
    var scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return null;
    var rules = getCopyClaimsRules();
    var looksLikeCopy =
      rules && typeof rules.looksLikeCopy === "function"
        ? rules.looksLikeCopy
        : function (v) {
            return String(v || "").trim().length >= 2;
          };

    var fields = [];
    var seen = [];
    function pushField(el) {
      if (!el || seen.indexOf(el) !== -1) return;
      if (
        el.parentElement &&
        typeof el.parentElement.closest === "function" &&
        el.parentElement.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]')
      ) {
        return;
      }
      var keyPath = extractKeyPath(el);
      if (isNonCopyControl(el, keyPath)) return;
      seen.push(el);
      fields.push(el);
    }

    var controls = scope.querySelectorAll(
      'input, textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]'
    );
    for (var i = 0; i < controls.length; i++) {
      pushField(controls[i]);
    }

    if (!fields.length) {
      var legacyKeyed = scope.querySelectorAll(
        '[data-key-path="name"] input, [data-key-path="blurb"] textarea, [data-key-path="blurb"] input'
      );
      for (var k = 0; k < legacyKeyed.length; k++) {
        pushField(legacyKeyed[k]);
      }
    }

    var blockingHits = [];
    var advisoryHits = [];
    var blockingFieldLabels = [];
    var fieldLabels = [];
    function pushUniqueTerm(list, term) {
      var lower = String(term || "").toLowerCase();
      if (!lower) return;
      for (var u = 0; u < list.length; u++) {
        if (String(list[u]).toLowerCase() === lower) return;
      }
      list.push(term);
    }

    for (var f = 0; f < fields.length; f++) {
      var control = fields[f];
      var val = readControlText(control);
      if (!val || typeof val !== "string" || !val.trim()) continue;
      var keyPath = extractKeyPath(control);
      var isExtraSynonym = isSearchExtraSynonymsKeyPath(keyPath);
      var policyBlocking = isExtraSynonym ? findSearchQueryPolicyBlockingTerms(val, keyPath) : [];
      var matched = looksLikeCopy(val) ? findClaimTermsInText(val) : [];
      // Match validatePrescriptionCopy(), which skips content.search.extraSynonyms
      // so live blocking parity matches validateSearchExtraSynonyms() exactly.
      var hasPrescription = !isExtraSynonym && PRESCRIPTION_BLOCK_RE.test(val);
      if (!policyBlocking.length && !matched.length && !hasPrescription) continue;

      var fieldHadBlocking = policyBlocking.length > 0 || hasPrescription;
      var fieldHadPrescriptionHit = false;
      for (var p = 0; p < policyBlocking.length; p++) {
        pushUniqueTerm(blockingHits, policyBlocking[p]);
        if (PRESCRIPTION_BLOCK_RE.test(policyBlocking[p])) {
          fieldHadPrescriptionHit = true;
        }
      }
      for (var m = 0; m < matched.length; m++) {
        var term = matched[m];
        var isTermBlocking = isExtraSynonym
          ? findSearchQueryPolicyBlockingTerms(term, keyPath).length > 0
          : PRESCRIPTION_BLOCK_RE.test(term);
        if (isTermBlocking) {
          fieldHadBlocking = true;
          pushUniqueTerm(blockingHits, term);
          if (PRESCRIPTION_BLOCK_RE.test(term)) {
            fieldHadPrescriptionHit = true;
          }
        } else {
          pushUniqueTerm(advisoryHits, term);
        }
      }
      if (hasPrescription && !fieldHadPrescriptionHit) {
        var rxMatch = val.match(PRESCRIPTION_BLOCK_RE);
        if (rxMatch && rxMatch[0]) {
          pushUniqueTerm(blockingHits, rxMatch[0]);
        }
      }

      var label = resolveControlLabel(control, scope);
      if (label && fieldLabels.indexOf(label) === -1) {
        fieldLabels.push(label);
      }
      if (fieldHadBlocking && label && blockingFieldLabels.indexOf(label) === -1) {
        blockingFieldLabels.push(label);
      }
    }

    var hasBlocking = blockingHits.length > 0;
    var activeHits = hasBlocking ? blockingHits : advisoryHits;
    if (!activeHits.length) return null;

    var activeFieldLabels = hasBlocking ? blockingFieldLabels : fieldLabels;
    var shownTerms = activeHits.slice(0, 4).map(function (t) {
      return '"' + t + '"';
    });
    var moreTerms = activeHits.length > 4 ? " (+ " + (activeHits.length - 4) + " more)" : "";

    var fieldClause = "";
    if (activeFieldLabels.length) {
      var shownFields = activeFieldLabels.slice(0, 4);
      var moreFields =
        activeFieldLabels.length > 4 ? " (+ " + (activeFieldLabels.length - 4) + " more)" : "";
      fieldClause = " in " + shownFields.join(", ") + moreFields;
    }

    var message = hasBlocking
      ? PRE_SAVE_BLOCKED_PREFIX +
        "restricted wording: " +
        shownTerms.join(", ") +
        moreTerms +
        fieldClause +
        " will block saving until removed or rephrased. Describe what it is, how it looks, smells, or feels instead."
      : "Claims heads-up (still lets you save): " +
        shownTerms.join(", ") +
        moreTerms +
        fieldClause +
        " can read as a health or bug-repellent claim. Describe what it is, how it looks, smells, or feels instead.";

    return {
      message: message,
      hasBlocking: hasBlocking,
      blockingHits: blockingHits,
      advisoryHits: advisoryHits,
      fieldLabels: activeFieldLabels
    };
  }

  function inspectEditorClaimInputs(root, hash) {
    var analysis = analyzeEditorClaimInputs(root, hash);
    return analysis ? analysis.message : "";
  }

  function inspectProductClaimInputs(root, hash) {
    return inspectEditorClaimInputs(root, hash);
  }

  function setClaimsBannerSeverity(banner, isBlocking) {
    if (!banner) return;
    if (banner.classList) {
      if (isBlocking) banner.classList.remove("cms-validation-banner--warn");
      else banner.classList.add("cms-validation-banner--warn");
    } else if (typeof banner.className === "string") {
      var classes = banner.className.split(/\s+/).filter(function (c) {
        return c && c !== "cms-validation-banner--warn";
      });
      if (!isBlocking) classes.push("cms-validation-banner--warn");
      banner.className = classes.join(" ");
    }
    if (typeof banner.setAttribute === "function") {
      banner.setAttribute("role", isBlocking ? "alert" : "status");
      banner.setAttribute("aria-live", isBlocking ? "assertive" : "polite");
    }
  }

  function syncClaimsWarningBanner(root, hash) {
    if (claimsScanTimer) {
      clearTimeout(claimsScanTimer);
      claimsScanTimer = null;
    }
    var scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.getElementById !== "function") return;
    var banner = scope.getElementById("cms-claims-banner");
    if (!banner) return;
    var route = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
    if (claimsBannerState.dismissedRoute && claimsBannerState.dismissedRoute !== route) {
      claimsBannerState.dismissedWarning = "";
      claimsBannerState.dismissedRoute = "";
      claimsBannerState.returnFocusEl = null;
    }
    var analysis = analyzeEditorClaimInputs(scope, hash);
    var warning = analysis ? analysis.message : "";
    var isBlocking = Boolean(analysis && analysis.hasBlocking);
    if (!warning) {
      claimsBannerState.dismissedWarning = "";
      claimsBannerState.dismissedRoute = "";
      claimsBannerState.renderedWarning = "";
      claimsBannerState.renderedBanner = null;
      claimsBannerState.returnFocusEl = null;
      setClaimsBannerSeverity(banner, false);
      if (banner.textContent !== "") banner.textContent = "";
      if (banner.hidden !== true) banner.hidden = true;
      return;
    }
    setClaimsBannerSeverity(banner, isBlocking);
    if (
      claimsBannerState.dismissedWarning === warning &&
      claimsBannerState.dismissedRoute === route
    ) {
      if (banner.hidden !== true) banner.hidden = true;
      return;
    }
    claimsBannerState.dismissedWarning = "";
    claimsBannerState.dismissedRoute = "";
    if (
      (claimsBannerState.renderedBanner && claimsBannerState.renderedBanner !== banner) ||
      (claimsBannerState.renderedRoute && claimsBannerState.renderedRoute !== route)
    ) {
      claimsBannerState.returnFocusEl = null;
    }
    captureBannerReturnFocus(banner, claimsBannerState, scope);

    var canBuildDom =
      typeof scope.createElement === "function" && typeof banner.appendChild === "function";
    if (canBuildDom) {
      var hasRenderedChildren =
        banner.childNodes && typeof banner.childNodes.length === "number"
          ? banner.childNodes.length > 0
          : true;
      if (
        claimsBannerState.renderedBanner !== banner ||
        claimsBannerState.renderedWarning !== warning ||
        claimsBannerState.renderedRoute !== route ||
        !hasRenderedChildren
      ) {
        banner.textContent = "";
        var header = scope.createElement("div");
        header.className = "cms-error-card__header";

        var textEl = scope.createElement("p");
        textEl.className = "cms-claims-banner__text";
        textEl.textContent = warning;
        header.appendChild(textEl);

        var dismissBtn = scope.createElement("button");
        dismissBtn.type = "button";
        dismissBtn.className = "cms-error-card__dismiss";
        dismissBtn.textContent = "Dismiss";
        if (typeof dismissBtn.setAttribute === "function") {
          dismissBtn.setAttribute(
            "aria-label",
            isBlocking ? "Dismiss restricted wording warning" : "Dismiss claims heads-up"
          );
        }
        if (typeof dismissBtn.addEventListener === "function") {
          dismissBtn.addEventListener("focus", function (ev) {
            var related = ev && ev.relatedTarget ? ev.relatedTarget : null;
            var doc = resolveBannerDocument(banner, scope);
            if (isRestorableFocusTarget(related, banner, doc)) {
              claimsBannerState.returnFocusEl = related;
            }
          });
          dismissBtn.addEventListener("click", function () {
            var returnTarget = claimsBannerState.returnFocusEl;
            claimsBannerState.dismissedWarning = claimsBannerState.renderedWarning || warning;
            claimsBannerState.dismissedRoute = claimsBannerState.renderedRoute || route;
            claimsBannerState.returnFocusEl = null;
            banner.hidden = true;
            restoreValidationBannerFocus(banner, returnTarget, scope);
          });
        }
        header.appendChild(dismissBtn);
        banner.appendChild(header);
        claimsBannerState.renderedWarning = warning;
        claimsBannerState.renderedBanner = banner;
        claimsBannerState.renderedRoute = route;
      }
    } else {
      if (banner.textContent !== warning) banner.textContent = warning;
      claimsBannerState.renderedWarning = warning;
      claimsBannerState.renderedBanner = banner;
      claimsBannerState.renderedRoute = route;
    }
    if (banner.hidden !== false) banner.hidden = false;
  }

  function scheduleClaimsWarningBanner(delayMs, root, hash) {
    if (typeof setTimeout !== "function") {
      syncClaimsWarningBanner(root, hash);
      return;
    }
    if (claimsScanTimer) {
      clearTimeout(claimsScanTimer);
      claimsScanTimer = null;
    }
    var wait = typeof delayMs === "number" && delayMs >= 0 ? delayMs : CLAIMS_SCAN_DEBOUNCE_MS;
    claimsScanTimer = setTimeout(function () {
      claimsScanTimer = null;
      syncClaimsWarningBanner(root, hash);
    }, wait);
  }

  var preSaveBannerState = {
    active: false,
    route: "",
    suppressErrorDialog: false,
    pendingBannerFocus: false,
    returnFocusEl: null
  };

  function getValidationRules() {
    if (typeof window !== "undefined" && window.CmsValidationRules) {
      return window.CmsValidationRules;
    }
    if (typeof require === "function") {
      try {
        return require("./cms-validation-rules.js");
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  /**
   * Converts Immutable.js Maps/Lists (Sveltia CMS preSave payloads) into plain
   * JS objects/arrays so shared pure validators can inspect them cleanly.
   */
  function toPlainValue(value) {
    if (value === null || value === undefined || typeof value !== "object") return value;
    if (typeof value.toJS === "function") {
      try {
        return value.toJS();
      } catch (e) {
        // Fall through to manual traversal
      }
    }
    if (Array.isArray(value)) {
      return value.map(toPlainValue);
    }
    if (typeof value.forEach === "function" && typeof value.get === "function") {
      var isIndexed = typeof value.size === "number" && typeof value.push === "function";
      if (isIndexed) {
        var list = [];
        value.forEach(function (v) {
          list.push(toPlainValue(v));
        });
        return list;
      }
      var obj = {};
      value.forEach(function (v, k) {
        obj[k] = toPlainValue(v);
      });
      return obj;
    }
    if (Object.prototype.toString.call(value) !== "[object Object]") return value;
    var out = {};
    var keys = Object.keys(value);
    for (var i = 0; i < keys.length; i++) {
      out[keys[i]] = toPlainValue(value[keys[i]]);
    }
    return out;
  }

  function resolvePreSaveTarget(event, hash) {
    var entry = event && event.entry;
    var collection = "";
    var slug = "";
    if (entry) {
      collection = String(
        typeof entry.get === "function" ? entry.get("collection") || "" : entry.collection || ""
      ).trim();
      slug = String(
        typeof entry.get === "function" ? entry.get("slug") || "" : entry.slug || ""
      ).trim();
    }
    if (collection === "products") return "products";
    if (collection === "journal") return "journal";
    if (collection === "_singletons" || collection === "singletons") {
      if (
        slug === "storeConfig" ||
        slug === "events" ||
        slug === "content" ||
        slug === "quiz" ||
        slug === "reviews" ||
        slug === "wholesale" ||
        slug === "socialFeed"
      ) {
        return slug;
      }
    }
    if (
      collection === "storeConfig" ||
      collection === "events" ||
      collection === "content" ||
      collection === "quiz" ||
      collection === "reviews" ||
      collection === "wholesale" ||
      collection === "socialFeed"
    ) {
      return collection;
    }
    var h =
      typeof hash === "string"
        ? hash.trim()
        : typeof location !== "undefined" && typeof location.hash === "string"
          ? location.hash.trim()
          : "";
    if (/^#\/collections\/products\/(?:entries\/.+|new)(?:$|\?)/.test(h)) return "products";
    if (/^#\/collections\/journal\/(?:entries\/.+|new)(?:$|\?)/.test(h)) return "journal";
    var sngMatch = /^#\/collections\/_singletons\/entries\/([A-Za-z0-9_-]+)/.exec(h);
    if (sngMatch) return sngMatch[1];
    return "";
  }

  var PENDING_PRODUCT_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
  var PENDING_JOURNAL_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  var PENDING_SINGLETON_FILES = {
    storeConfig: "assets/data/catalog-config.json",
    reviews: "assets/data/site-reviews.json",
    content: "assets/data/content.json",
    quiz: "assets/data/quiz.json",
    wholesale: "assets/data/wholesale.json",
    socialFeed: "assets/data/social-feed.json"
  };

  function createEmptyValidationOverlay() {
    return {
      productsById: {},
      deletedProductIds: {},
      journalPostsById: {},
      deletedJournalIds: {},
      storeConfig: null,
      reviews: null,
      content: null,
      quiz: null,
      wholesale: null,
      socialFeed: null
    };
  }

  var cachedValidationContext = null;
  var validationContextPromise = null;
  var cachedLivePayloads = null;
  var livePayloadsPromise = null;
  var pendingBranchOverlay = createEmptyValidationOverlay();
  var pendingBranchFingerprint = "";
  var pendingBranchSyncIncomplete = false;
  var pendingBranchPayloadCache = {};
  var latestPendingRefs = null;
  var latestPendingRefsAt = 0;
  var sessionValidationOverlay = createEmptyValidationOverlay();
  var validationContextGen = 0;

  function resolvePendingBranchTarget(branchName) {
    if (typeof branchName !== "string") return null;
    var clean = branchName.trim().replace(/^refs\/heads\//, "");
    if (clean.indexOf("cms/") !== 0) return null;
    var rest = clean.slice("cms/".length);
    if (!rest || rest.indexOf("..") !== -1) return null;

    if (rest.indexOf("products/") === 0) {
      var slug = rest.slice("products/".length);
      if (!PENDING_PRODUCT_SLUG_RE.test(slug)) return null;
      return {
        kind: "products",
        slug: slug,
        path: "assets/data/products/" + slug + ".json"
      };
    }

    if (rest.indexOf("journal/") === 0) {
      var journalSlug = rest.slice("journal/".length);
      if (!PENDING_JOURNAL_SLUG_RE.test(journalSlug)) return null;
      return {
        kind: "journal",
        slug: journalSlug,
        path: "assets/data/journal/" + journalSlug + ".json"
      };
    }

    var singletonName = "";
    if (rest.indexOf("_singletons/") === 0) {
      singletonName = rest.slice("_singletons/".length);
    } else if (rest.indexOf("singletons/") === 0) {
      singletonName = rest.slice("singletons/".length);
    } else if (rest.indexOf("/") === -1) {
      singletonName = rest;
    }

    if (
      singletonName &&
      Object.prototype.hasOwnProperty.call(PENDING_SINGLETON_FILES, singletonName)
    ) {
      return {
        kind: singletonName,
        slug: singletonName,
        path: PENDING_SINGLETON_FILES[singletonName]
      };
    }
    return null;
  }

  function decodeBase64Utf8(rawBase64) {
    if (typeof rawBase64 !== "string") return "";
    var clean = rawBase64.replace(/\s+/g, "");
    if (!clean) return "";
    var binary = atob(clean);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  function parseGitHubContentsJson(contentsData, target) {
    if (!contentsData || typeof contentsData !== "object") return null;
    if (typeof contentsData.content !== "string") return null;
    var text;
    try {
      var enc =
        typeof contentsData.encoding === "string" ? contentsData.encoding.toLowerCase() : "base64";
      text =
        enc === "utf-8" || enc === "utf8"
          ? contentsData.content
          : decodeBase64Utf8(contentsData.content);
    } catch (e) {
      return null;
    }
    if (!text || !text.trim()) return null;
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    if (target && (target.kind === "products" || target.kind === "journal")) {
      if (Array.isArray(parsed)) return null;
      if (!parsed.id && target.slug) {
        parsed = Object.assign({}, parsed, { id: target.slug });
      }
    } else if (
      target &&
      target.kind !== "reviews" &&
      target.kind !== "socialFeed" &&
      Array.isArray(parsed)
    ) {
      return null;
    }
    return parsed;
  }

  function fetchPendingBranchPayload(apiBase, repo, branchName, sha, target, token) {
    var cacheKey = branchName + "@" + (sha || "");
    if (sha && Object.prototype.hasOwnProperty.call(pendingBranchPayloadCache, cacheKey)) {
      return Promise.resolve(pendingBranchPayloadCache[cacheKey]);
    }
    var refParam = encodeURIComponent(sha || branchName);
    var url = apiBase + "/repos/" + repo + "/contents/" + target.path + "?ref=" + refParam;
    return githubGetJson(url, token)
      .then(function (res) {
        if (!res || !res.ok) {
          if (res && res.status === 404) {
            var missingEntry = {
              kind: target.kind,
              slug: target.slug,
              deleted: target.kind === "products" || target.kind === "journal",
              data: null,
              failed: false
            };
            if (sha) pendingBranchPayloadCache[cacheKey] = missingEntry;
            return missingEntry;
          }
          return {
            kind: target.kind,
            slug: target.slug,
            deleted: false,
            data: null,
            failed: true
          };
        }
        var parsed = parseGitHubContentsJson(res.data, target);
        var entry = {
          kind: target.kind,
          slug: target.slug,
          deleted: false,
          data: parsed,
          failed: false
        };
        if (sha) pendingBranchPayloadCache[cacheKey] = entry;
        return entry;
      })
      .catch(function () {
        return {
          kind: target.kind,
          slug: target.slug,
          deleted: false,
          data: null,
          failed: true
        };
      });
  }

  function mergePayloadsWithOverlays(livePayloads, pendingOverlay, sessionOverlay) {
    var live = livePayloads || {
      productsJson: null,
      configJson: null,
      reviewsJson: null,
      contentJson: null,
      extraPayloads: null,
      offline: true
    };
    var pending = pendingOverlay || createEmptyValidationOverlay();
    var session = sessionOverlay || createEmptyValidationOverlay();

    var baseProducts =
      live.productsJson && Array.isArray(live.productsJson.products)
        ? live.productsJson.products
        : [];
    var mergedProducts = [];
    var indexById = {};

    for (var i = 0; i < baseProducts.length; i++) {
      var prod = baseProducts[i];
      if (!prod) continue;
      if (prod.id) indexById[prod.id] = mergedProducts.length;
      mergedProducts.push(prod);
    }

    var liveExtra =
      live.extraPayloads && typeof live.extraPayloads === "object" ? live.extraPayloads : null;
    var rawLiveDrafts = liveExtra ? liveExtra.draftProductRefsJson : null;
    var baseDrafts =
      rawLiveDrafts && Array.isArray(rawLiveDrafts.drafts)
        ? rawLiveDrafts.drafts
        : Array.isArray(rawLiveDrafts)
          ? rawLiveDrafts
          : [];
    var mergedDraftsById = {};
    for (var d = 0; d < baseDrafts.length; d++) {
      var draftProd = baseDrafts[d];
      if (draftProd && draftProd.id) {
        mergedDraftsById[draftProd.id] = draftProd;
      }
    }

    function removeLiveProduct(id) {
      if (!id || !Object.prototype.hasOwnProperty.call(indexById, id)) return;
      mergedProducts[indexById[id]] = null;
      delete indexById[id];
    }

    function upsertLiveProduct(id, item) {
      if (Object.prototype.hasOwnProperty.call(indexById, id)) {
        mergedProducts[indexById[id]] = item;
      } else {
        indexById[id] = mergedProducts.length;
        mergedProducts.push(item);
      }
    }

    function applyProductOverlay(overlay) {
      if (!overlay || typeof overlay !== "object") return;
      if (overlay.deletedProductIds && typeof overlay.deletedProductIds === "object") {
        var deletedIds = Object.keys(overlay.deletedProductIds);
        for (var delIdx = 0; delIdx < deletedIds.length; delIdx++) {
          var delId = deletedIds[delIdx];
          if (!overlay.deletedProductIds[delId]) continue;
          removeLiveProduct(delId);
          delete mergedDraftsById[delId];
        }
      }
      var map = overlay.productsById;
      if (!map || typeof map !== "object") return;
      var ids = Object.keys(map);
      for (var k = 0; k < ids.length; k++) {
        var id = ids[k];
        var item = map[id];
        if (!item || typeof item !== "object") continue;
        if (item.draft === true) {
          removeLiveProduct(id);
          mergedDraftsById[id] = {
            id: id,
            name: item.name || id
          };
        } else {
          delete mergedDraftsById[id];
          upsertLiveProduct(id, item);
        }
      }
    }

    applyProductOverlay(pending);
    applyProductOverlay(session);

    var finalProducts = [];
    for (var p = 0; p < mergedProducts.length; p++) {
      if (mergedProducts[p]) finalProducts.push(mergedProducts[p]);
    }

    var mergedDrafts = [];
    var draftIds = Object.keys(mergedDraftsById);
    for (var m = 0; m < draftIds.length; m++) {
      mergedDrafts.push(mergedDraftsById[draftIds[m]]);
    }

    var rawLiveJournal = liveExtra ? liveExtra.journalRefsJson : null;
    var baseJournalPosts =
      rawLiveJournal && Array.isArray(rawLiveJournal.posts)
        ? rawLiveJournal.posts
        : Array.isArray(rawLiveJournal)
          ? rawLiveJournal
          : [];
    var mergedJournalPosts = [];
    var journalIndexById = {};
    for (var jIdx = 0; jIdx < baseJournalPosts.length; jIdx++) {
      var jPost = baseJournalPosts[jIdx];
      if (!jPost) continue;
      if (jPost.id) journalIndexById[jPost.id] = mergedJournalPosts.length;
      mergedJournalPosts.push(jPost);
    }

    function removeLiveJournalPost(id) {
      if (!id || !Object.prototype.hasOwnProperty.call(journalIndexById, id)) return;
      mergedJournalPosts[journalIndexById[id]] = null;
      delete journalIndexById[id];
    }

    function upsertLiveJournalPost(id, item) {
      if (Object.prototype.hasOwnProperty.call(journalIndexById, id)) {
        mergedJournalPosts[journalIndexById[id]] = item;
      } else {
        journalIndexById[id] = mergedJournalPosts.length;
        mergedJournalPosts.push(item);
      }
    }

    function applyJournalOverlay(overlay) {
      if (!overlay || typeof overlay !== "object") return;
      if (overlay.deletedJournalIds && typeof overlay.deletedJournalIds === "object") {
        var delJIds = Object.keys(overlay.deletedJournalIds);
        for (var dj = 0; dj < delJIds.length; dj++) {
          var delJId = delJIds[dj];
          if (!overlay.deletedJournalIds[delJId]) continue;
          removeLiveJournalPost(delJId);
        }
      }
      var jMap = overlay.journalPostsById;
      if (!jMap || typeof jMap !== "object") return;
      var jIds = Object.keys(jMap);
      for (var jk = 0; jk < jIds.length; jk++) {
        var jId = jIds[jk];
        var jItem = jMap[jId];
        if (!jItem || typeof jItem !== "object") continue;
        if (jItem.draft === true) {
          removeLiveJournalPost(jId);
        } else {
          upsertLiveJournalPost(jId, jItem.id ? jItem : Object.assign({}, jItem, { id: jId }));
        }
      }
    }

    applyJournalOverlay(pending);
    applyJournalOverlay(session);

    var finalJournalPosts = [];
    for (var jp = 0; jp < mergedJournalPosts.length; jp++) {
      if (mergedJournalPosts[jp]) finalJournalPosts.push(mergedJournalPosts[jp]);
    }

    var mergedProductsJson = live.productsJson
      ? Object.assign({}, live.productsJson, { products: finalProducts })
      : finalProducts.length > 0
        ? { products: finalProducts }
        : null;
    var mergedConfigJson = session.storeConfig || pending.storeConfig || live.configJson;
    var mergedReviewsJson = session.reviews || pending.reviews || live.reviewsJson;
    var mergedContentJson = session.content || pending.content || live.contentJson;
    var mergedQuizJson = session.quiz || pending.quiz || (liveExtra ? liveExtra.quizJson : null);
    var mergedSocialFeedJson =
      session.socialFeed || pending.socialFeed || (liveExtra ? liveExtra.socialFeedJson : null);
    var mergedExtraPayloads = liveExtra
      ? Object.assign({}, liveExtra, {
          quizJson: mergedQuizJson,
          socialFeedJson: mergedSocialFeedJson,
          draftProductRefsJson: { drafts: mergedDrafts },
          journalRefsJson: { posts: finalJournalPosts }
        })
      : mergedDrafts.length > 0 ||
          finalJournalPosts.length > 0 ||
          mergedQuizJson ||
          mergedSocialFeedJson
        ? {
            quizJson: mergedQuizJson,
            socialFeedJson: mergedSocialFeedJson,
            draftProductRefsJson: { drafts: mergedDrafts },
            journalRefsJson: { posts: finalJournalPosts }
          }
        : null;

    return buildValidationContextFromPayloads(
      mergedProductsJson,
      mergedConfigJson,
      mergedReviewsJson,
      live.offline,
      mergedContentJson,
      mergedExtraPayloads
    );
  }

  function pushCatalogSnapshotToPreviews(ctx) {
    if (
      !ctx ||
      typeof window === "undefined" ||
      !window.YL_CMS_PREVIEWS ||
      typeof window.YL_CMS_PREVIEWS.setCatalogData !== "function"
    ) {
      return false;
    }
    var categories = Array.isArray(ctx.categories) ? ctx.categories : [];
    var concerns = Array.isArray(ctx.concerns) ? ctx.concerns : [];
    var sales = Array.isArray(ctx.sales) ? ctx.sales : [];
    var bundles = Array.isArray(ctx.bundles) ? ctx.bundles : [];
    var products = Array.isArray(ctx.products) ? ctx.products : [];
    var hasVolumePricing = Array.isArray(ctx.volumePricing);
    var volumePricing = hasVolumePricing ? ctx.volumePricing : [];
    var hasSite = Boolean(ctx.site && typeof ctx.site === "object");
    if (
      ctx.liveDataUnavailable &&
      !products.length &&
      !categories.length &&
      !concerns.length &&
      !sales.length &&
      !bundles.length &&
      !volumePricing.length &&
      !hasSite
    ) {
      return false;
    }
    var payload = {
      categories: categories,
      concerns: concerns,
      sales: sales,
      bundles: bundles,
      products: products
    };
    if (hasVolumePricing) payload.volumePricing = volumePricing;
    if (hasSite) payload.content = { site: ctx.site };
    window.YL_CMS_PREVIEWS.setCatalogData(payload);
    return true;
  }

  function rebuildCachedValidationContext() {
    if (!cachedLivePayloads) return null;
    cachedValidationContext = mergePayloadsWithOverlays(
      cachedLivePayloads,
      pendingBranchOverlay,
      sessionValidationOverlay
    );
    pushCatalogSnapshotToPreviews(cachedValidationContext);
    return cachedValidationContext;
  }

  function syncPendingBranchOverlayFromRefs(refs, options) {
    var opts = options || {};
    var gen = validationContextGen;
    var fp = fingerprintPendingRefs(refs);
    if (!fp) {
      pendingBranchFingerprint = "";
      pendingBranchSyncIncomplete = false;
      pendingBranchOverlay = createEmptyValidationOverlay();
      pendingBranchPayloadCache = {};
      rebuildCachedValidationContext();
      return Promise.resolve(pendingBranchOverlay);
    }
    if (fp === pendingBranchFingerprint && opts.force !== true) {
      return Promise.resolve(pendingBranchOverlay);
    }

    var apiBase =
      opts.apiBase ||
      (typeof window !== "undefined" ? resolveGitHubApiBase(window) : GITHUB_API_DEFAULT);
    var repo = opts.repo || repoSlug;
    var token = opts.token || readSveltiaToken();
    if (!token) return Promise.resolve(pendingBranchOverlay);

    var activeKeys = {};
    var tasks = [];
    for (var i = 0; i < refs.length; i++) {
      var refObj = refs[i];
      var refName = refObj && typeof refObj.ref === "string" ? refObj.ref : "";
      if (refName.indexOf("refs/heads/cms/") !== 0) continue;
      var branchName = refName.slice("refs/heads/".length);
      var target = resolvePendingBranchTarget(branchName);
      if (!target) continue;
      var sha =
        refObj.object && typeof refObj.object.sha === "string" ? refObj.object.sha.trim() : "";
      if (sha) activeKeys[branchName + "@" + sha] = true;
      tasks.push(fetchPendingBranchPayload(apiBase, repo, branchName, sha, target, token));
    }

    return Promise.all(tasks).then(function (entries) {
      if (gen !== validationContextGen) return pendingBranchOverlay;
      var nextOverlay = createEmptyValidationOverlay();
      var hadTransientFailure = false;
      for (var j = 0; j < entries.length; j++) {
        var entry = entries[j];
        if (!entry || entry.failed) {
          hadTransientFailure = true;
          continue;
        }
        if (entry.kind === "products") {
          if (entry.deleted && entry.slug) {
            nextOverlay.deletedProductIds[entry.slug] = true;
          } else if (entry.data && entry.data.id) {
            nextOverlay.productsById[entry.data.id] = entry.data;
          }
        } else if (entry.kind === "journal") {
          if (entry.deleted && entry.slug) {
            nextOverlay.deletedJournalIds[entry.slug] = true;
          } else if (entry.data && (entry.data.id || entry.slug)) {
            var journalEntryId = entry.data.id || entry.slug;
            nextOverlay.journalPostsById[journalEntryId] = entry.data.id
              ? entry.data
              : Object.assign({}, entry.data, { id: journalEntryId });
          }
        } else if (entry.data) {
          if (entry.kind === "storeConfig") nextOverlay.storeConfig = entry.data;
          else if (entry.kind === "reviews") nextOverlay.reviews = entry.data;
          else if (entry.kind === "content") nextOverlay.content = entry.data;
          else if (entry.kind === "quiz") nextOverlay.quiz = entry.data;
          else if (entry.kind === "wholesale") nextOverlay.wholesale = entry.data;
          else if (entry.kind === "socialFeed") nextOverlay.socialFeed = entry.data;
        }
      }
      var cachedKeys = Object.keys(pendingBranchPayloadCache);
      for (var c = 0; c < cachedKeys.length; c++) {
        if (!activeKeys[cachedKeys[c]]) {
          delete pendingBranchPayloadCache[cachedKeys[c]];
        }
      }
      pendingBranchOverlay = nextOverlay;
      pendingBranchFingerprint = hadTransientFailure ? "" : fp;
      pendingBranchSyncIncomplete = hadTransientFailure;
      rebuildCachedValidationContext();
      return pendingBranchOverlay;
    });
  }

  function loadPendingBranchOverlay() {
    if (typeof window === "undefined" || !canUseGitHubApi(window)) {
      return Promise.resolve(pendingBranchOverlay);
    }
    if (typeof fetch !== "function") {
      return Promise.resolve(pendingBranchOverlay);
    }
    var token = readSveltiaToken();
    if (!token) {
      return Promise.resolve(pendingBranchOverlay);
    }
    var apiBase = resolveGitHubApiBase(window);
    if (latestPendingRefs && Date.now() - latestPendingRefsAt < 60000) {
      return syncPendingBranchOverlayFromRefs(latestPendingRefs, {
        apiBase: apiBase,
        repo: repoSlug,
        token: token
      }).catch(function () {
        return pendingBranchOverlay;
      });
    }
    var refsUrl = apiBase + "/repos/" + repoSlug + "/git/matching-refs/heads/cms/";
    return githubGetJson(refsUrl, token)
      .then(function (refsRes) {
        if (!refsRes || !refsRes.ok || !Array.isArray(refsRes.data)) {
          return pendingBranchOverlay;
        }
        latestPendingRefs = refsRes.data;
        latestPendingRefsAt = Date.now();
        return syncPendingBranchOverlayFromRefs(refsRes.data, {
          apiBase: apiBase,
          repo: repoSlug,
          token: token
        });
      })
      .catch(function () {
        return pendingBranchOverlay;
      });
  }

  function recordSessionSave(target, plainData) {
    if (!target || !plainData || typeof plainData !== "object") return;
    if (target === "products") {
      if (typeof plainData.id === "string" && plainData.id.trim()) {
        sessionValidationOverlay.productsById[plainData.id.trim()] = plainData;
        delete sessionValidationOverlay.deletedProductIds[plainData.id.trim()];
      }
    } else if (target === "journal") {
      var journalId =
        typeof plainData.id === "string" && plainData.id.trim()
          ? plainData.id.trim()
          : typeof plainData.title === "string" && plainData.title.trim()
            ? slugifyProductId(plainData.title)
            : "";
      if (journalId) {
        sessionValidationOverlay.journalPostsById[journalId] = plainData.id
          ? plainData
          : Object.assign({}, plainData, { id: journalId });
        delete sessionValidationOverlay.deletedJournalIds[journalId];
      }
    } else if (target === "storeConfig") {
      sessionValidationOverlay.storeConfig = plainData;
    } else if (target === "reviews") {
      sessionValidationOverlay.reviews = plainData;
    } else if (target === "content") {
      sessionValidationOverlay.content = plainData;
    } else if (target === "quiz") {
      sessionValidationOverlay.quiz = plainData;
    } else if (target === "wholesale") {
      sessionValidationOverlay.wholesale = plainData;
    } else if (target === "socialFeed") {
      sessionValidationOverlay.socialFeed = plainData;
    } else {
      return;
    }
    rebuildCachedValidationContext();
  }

  function invalidateValidationContext() {
    validationContextGen += 1;
    cachedValidationContext = null;
    validationContextPromise = null;
    cachedLivePayloads = null;
    livePayloadsPromise = null;
    pendingBranchOverlay = createEmptyValidationOverlay();
    pendingBranchFingerprint = "";
    pendingBranchSyncIncomplete = false;
    pendingBranchPayloadCache = {};
    latestPendingRefs = null;
    latestPendingRefsAt = 0;
    sessionValidationOverlay = createEmptyValidationOverlay();
  }

  function buildValidationContextFromPayloads(
    productsJson,
    configJson,
    reviewsJson,
    offline,
    contentJson,
    extraPayloads
  ) {
    var extra = extraPayloads && typeof extraPayloads === "object" ? extraPayloads : {};
    var products =
      productsJson && Array.isArray(productsJson.products) ? productsJson.products : [];
    var productsById = {};
    for (var i = 0; i < products.length; i++) {
      if (products[i] && products[i].id) productsById[products[i].id] = products[i];
    }
    var bundles =
      (configJson && Array.isArray(configJson.bundles) ? configJson.bundles : null) ||
      (productsJson && Array.isArray(productsJson.bundles) ? productsJson.bundles : []);
    var bundlesById = {};
    for (var b = 0; b < bundles.length; b++) {
      if (bundles[b] && bundles[b].id) bundlesById[bundles[b].id] = bundles[b];
    }
    var categories =
      (configJson && Array.isArray(configJson.categories) ? configJson.categories : null) ||
      (productsJson && Array.isArray(productsJson.categories) ? productsJson.categories : []);
    var sales =
      (configJson && Array.isArray(configJson.sales) ? configJson.sales : null) ||
      (productsJson && Array.isArray(productsJson.sales) ? productsJson.sales : []);
    var volumePricing =
      (configJson && Array.isArray(configJson.volumePricing) ? configJson.volumePricing : null) ||
      (productsJson && Array.isArray(productsJson.volumePricing)
        ? productsJson.volumePricing
        : null);
    var site =
      contentJson && contentJson.site && typeof contentJson.site === "object"
        ? contentJson.site
        : null;
    var categoriesById = {};
    var categoryIds = [];
    for (var c = 0; c < categories.length; c++) {
      if (categories[c] && categories[c].id) {
        categoriesById[categories[c].id] = categories[c];
        categoryIds.push(categories[c].id);
      }
    }
    var concerns =
      (configJson && Array.isArray(configJson.concerns) ? configJson.concerns : null) ||
      (productsJson && Array.isArray(productsJson.concerns) ? productsJson.concerns : []);
    var concernsById = {};
    for (var v = 0; v < concerns.length; v++) {
      if (concerns[v] && concerns[v].id) concernsById[concerns[v].id] = concerns[v];
    }
    var productOrder =
      configJson && Array.isArray(configJson.productOrder) ? configJson.productOrder : [];
    var siteReviews =
      reviewsJson && Array.isArray(reviewsJson.reviews)
        ? reviewsJson.reviews
        : Array.isArray(reviewsJson)
          ? reviewsJson
          : [];
    var reviewedProductIds = {};
    for (var r = 0; r < siteReviews.length; r++) {
      if (siteReviews[r] && siteReviews[r].productId) {
        reviewedProductIds[siteReviews[r].productId] = true;
      }
    }
    var rawFreeGift =
      configJson && configJson.shop && configJson.shop.freeGift !== undefined
        ? configJson.shop.freeGift
        : productsJson && productsJson.shop && productsJson.shop.freeGift !== undefined
          ? productsJson.shop.freeGift
          : null;
    var freeGift =
      rawFreeGift && typeof rawFreeGift === "object" && !Array.isArray(rawFreeGift)
        ? rawFreeGift
        : null;
    var rawThreshold =
      configJson && configJson.shop && configJson.shop.freeShippingThreshold !== undefined
        ? configJson.shop.freeShippingThreshold
        : productsJson && productsJson.shop && productsJson.shop.freeShippingThreshold !== undefined
          ? productsJson.shop.freeShippingThreshold
          : null;
    var parsedThreshold =
      rawThreshold === null || rawThreshold === undefined || rawThreshold === ""
        ? null
        : Number(rawThreshold);
    var freeShippingThreshold =
      parsedThreshold !== null && isFinite(parsedThreshold) ? Math.max(parsedThreshold, 0) : null;
    var announcementText =
      contentJson &&
      contentJson.site &&
      contentJson.site.announcement &&
      typeof contentJson.site.announcement.text === "string"
        ? contentJson.site.announcement.text
        : null;
    var quizJson = extra.quizJson && typeof extra.quizJson === "object" ? extra.quizJson : null;
    var journalRefsJson = extra.journalRefsJson;
    var journalPosts =
      journalRefsJson && Array.isArray(journalRefsJson.posts)
        ? journalRefsJson.posts
        : Array.isArray(journalRefsJson)
          ? journalRefsJson
          : [];
    var socialFeedJson = extra.socialFeedJson;
    var socialFeedPosts =
      socialFeedJson && Array.isArray(socialFeedJson.posts)
        ? socialFeedJson.posts
        : Array.isArray(socialFeedJson)
          ? socialFeedJson
          : [];
    var draftProductRefsJson = extra.draftProductRefsJson;
    var draftProducts =
      draftProductRefsJson && Array.isArray(draftProductRefsJson.drafts)
        ? draftProductRefsJson.drafts
        : Array.isArray(draftProductRefsJson)
          ? draftProductRefsJson
          : [];
    var draftProductsById = {};
    for (var d = 0; d < draftProducts.length; d++) {
      if (draftProducts[d] && draftProducts[d].id) {
        draftProductsById[draftProducts[d].id] = draftProducts[d];
      }
    }
    return {
      products: products,
      productsById: productsById,
      draftProductsById: draftProductsById,
      bundles: bundles,
      bundlesById: bundlesById,
      categories: categories,
      sales: sales,
      volumePricing: volumePricing,
      site: site,
      categoriesById: categoriesById,
      categoryIds: categoryIds,
      concerns: concerns,
      concernsById: concernsById,
      productOrder: productOrder,
      siteReviews: siteReviews,
      reviewedProductIds: reviewedProductIds,
      quiz: quizJson,
      journalPosts: journalPosts,
      socialFeedPosts: socialFeedPosts,
      etsyListingIds: null,
      freeGift: freeGift,
      freeShippingThreshold: freeShippingThreshold,
      announcementText: announcementText,
      liveDataUnavailable: Boolean(offline)
    };
  }

  function loadLiveValidationPayloads() {
    if (cachedLivePayloads) return Promise.resolve(cachedLivePayloads);
    if (livePayloadsPromise) return livePayloadsPromise;
    var gen = validationContextGen;
    var anyFailed = false;
    function fetchJsonSafe(url, optional) {
      return fetch(url, { cache: "no-store" })
        .then(function (res) {
          if (!res || !res.ok) {
            if (!optional) anyFailed = true;
            return null;
          }
          return res.json();
        })
        .catch(function () {
          if (!optional) anyFailed = true;
          return null;
        });
    }
    livePayloadsPromise = Promise.all([
      fetchJsonSafe("/assets/data/products.json"),
      fetchJsonSafe("/assets/data/catalog-config.json"),
      fetchJsonSafe("/assets/data/site-reviews.json"),
      fetchJsonSafe("/assets/data/content.json"),
      fetchJsonSafe("/assets/data/quiz.json"),
      fetchJsonSafe("/assets/data/journal-refs.json"),
      fetchJsonSafe("/assets/data/social-feed.json"),
      fetchJsonSafe("/assets/data/product-draft-refs.json", true)
    ]).then(function (results) {
      var payloads = {
        productsJson: results[0],
        configJson: results[1],
        reviewsJson: results[2],
        contentJson: results[3],
        extraPayloads: {
          quizJson: results[4],
          journalRefsJson: results[5],
          socialFeedJson: results[6],
          draftProductRefsJson: results[7]
        },
        offline: anyFailed
      };
      if (gen === validationContextGen) {
        cachedLivePayloads = payloads;
        livePayloadsPromise = null;
      }
      return payloads;
    });
    return livePayloadsPromise;
  }

  function loadValidationContext() {
    if (cachedValidationContext && !pendingBranchSyncIncomplete) {
      return Promise.resolve(cachedValidationContext);
    }
    if (validationContextPromise) return validationContextPromise;
    var gen = validationContextGen;
    validationContextPromise = Promise.all([
      loadLiveValidationPayloads(),
      loadPendingBranchOverlay()
    ]).then(function (results) {
      var livePayloads = results[0];
      var ctx = mergePayloadsWithOverlays(
        livePayloads,
        pendingBranchOverlay,
        sessionValidationOverlay
      );
      if (gen === validationContextGen) {
        cachedValidationContext = ctx;
        validationContextPromise = null;
        pushCatalogSnapshotToPreviews(ctx);
      }
      return ctx;
    });
    return validationContextPromise;
  }

  /**
   * Renders plain-language error or warning cards into #cms-validation-banner
   * using safe DOM APIs (zero innerHTML, strict CSP compliance).
   */
  function renderValidationBanner(banner, issues, options) {
    if (!banner) return;
    var opts = options || {};
    var list = Array.isArray(issues) ? issues : [];
    var doc = banner.ownerDocument || (typeof document !== "undefined" ? document : null);

    while (banner.firstChild) banner.removeChild(banner.firstChild);

    if (!list.length) {
      banner.hidden = true;
      if (banner.classList) banner.classList.remove("cms-validation-banner--warn");
      return;
    }

    var isWarningOnly = list.every(function (item) {
      return item && item.severity !== "error";
    });
    if (banner.classList) {
      if (isWarningOnly) banner.classList.add("cms-validation-banner--warn");
      else banner.classList.remove("cms-validation-banner--warn");
    }

    if (!doc || typeof doc.createElement !== "function") {
      banner.textContent = list
        .map(function (item) {
          return item.field + ": " + item.message + (item.fix ? " " + item.fix : "");
        })
        .join(" ");
      banner.hidden = false;
      return;
    }

    var header = doc.createElement("div");
    header.className = "cms-error-card__header";

    var title = doc.createElement("p");
    title.className = "cms-error-card__title";
    if (opts.title) {
      title.textContent = opts.title;
    } else if (isWarningOnly) {
      title.textContent =
        list.length === 1
          ? "Heads-up (still lets you save):"
          : list.length + " heads-up notes (still lets you save):";
    } else {
      title.textContent =
        list.length === 1
          ? "Save blocked — fix 1 issue before saving:"
          : "Save blocked — fix " + list.length + " issues before saving:";
    }
    header.appendChild(title);

    if (opts.dismissible) {
      var dismissBtn = doc.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "cms-error-card__dismiss";
      dismissBtn.textContent = "Dismiss";
      dismissBtn.setAttribute("aria-label", "Dismiss validation message");
      dismissBtn.addEventListener("click", function () {
        var returnTarget = preSaveBannerState.returnFocusEl;
        if (typeof postDismissFocusGuardCleanup === "function") {
          postDismissFocusGuardCleanup();
          postDismissFocusGuardCleanup = null;
        }
        preSaveBannerState.active = false;
        preSaveBannerState.suppressErrorDialog = false;
        preSaveBannerState.pendingBannerFocus = false;
        preSaveBannerState.returnFocusEl = null;
        renderValidationBanner(banner, []);
        restoreValidationBannerFocus(banner, returnTarget);
      });
      header.appendChild(dismissBtn);
    }
    banner.appendChild(header);

    var ul = doc.createElement("ul");
    ul.className = "cms-error-card__list";

    for (var i = 0; i < list.length; i++) {
      var issue = list[i] || {};
      var li = doc.createElement("li");
      li.className = "cms-error-card__item";

      if (issue.field) {
        var fieldBadge = doc.createElement("span");
        fieldBadge.className = "cms-error-card__field";
        fieldBadge.textContent = issue.field;
        li.appendChild(fieldBadge);
      }

      var msg = doc.createElement("p");
      msg.className = "cms-error-card__msg";
      msg.textContent = issue.message || "";
      li.appendChild(msg);

      if (issue.fix) {
        var fix = doc.createElement("p");
        fix.className = "cms-error-card__fix";
        fix.textContent = "How to fix: " + issue.fix;
        li.appendChild(fix);
      }

      ul.appendChild(li);
    }

    banner.appendChild(ul);
    banner.hidden = false;
  }

  function clearPreSaveBannerOnEdit() {
    if (!preSaveBannerState.active) return;
    preSaveBannerState.active = false;
    preSaveBannerState.suppressErrorDialog = false;
    preSaveBannerState.pendingBannerFocus = false;
    preSaveBannerState.returnFocusEl = null;
    syncVariantValidationBanner();
  }

  function syncVariantValidationBanner(root, hash) {
    var doc =
      root && typeof root.getElementById === "function"
        ? root
        : typeof document !== "undefined"
          ? document
          : null;
    if (!doc) return;
    var banner = doc.getElementById("cms-validation-banner");
    if (!banner) return;
    var currentHash =
      typeof hash === "string"
        ? hash
        : typeof location !== "undefined"
          ? String(location.hash || "")
          : "";
    if (preSaveBannerState.active) {
      if (preSaveBannerState.route === currentHash) return;
      preSaveBannerState.active = false;
      preSaveBannerState.suppressErrorDialog = false;
      preSaveBannerState.pendingBannerFocus = false;
      preSaveBannerState.returnFocusEl = null;
    }
    var warning = inspectProductVariantInputs(doc);
    if (warning) {
      renderValidationBanner(
        banner,
        [
          {
            ruleId: "live-variant-check",
            severity: "error",
            field: "Variants (Sizes / Scents)",
            message: warning,
            fix: "Update the variant fields above before clicking Save."
          }
        ],
        { title: "Variant issue detected:" }
      );
    } else {
      renderValidationBanner(banner, []);
    }
  }

  function rewriteFilesBreadcrumbTextNode(node) {
    if (!node) return false;
    if (node.firstChild) {
      for (var n = node.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3 && /Files/.test(n.textContent)) {
          var next = n.textContent.replace(/^(⁨?)Files(⁩?)/, "$1" + GROUP_LABEL + "$2");
          if (next !== n.textContent) n.textContent = next;
          return true;
        }
        if (n.nodeType === 1 && rewriteFilesBreadcrumbTextNode(n)) {
          return true;
        }
      }
      return false;
    }
    if (node.childNodes && node.childNodes.length) {
      for (var i = 0; i < node.childNodes.length; i++) {
        var c = node.childNodes[i];
        if (c.nodeType === 3 && /Files/.test(c.textContent)) {
          var nextChild = c.textContent.replace(/^(⁨?)Files(⁩?)/, "$1" + GROUP_LABEL + "$2");
          if (nextChild !== c.textContent) c.textContent = nextChild;
          return true;
        }
        if (c.nodeType === 1 && rewriteFilesBreadcrumbTextNode(c)) {
          return true;
        }
      }
    }
    return false;
  }

  function rewriteSingletonBreadcrumbs(root) {
    var scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return;
    var spans = scope.querySelectorAll("span.truncated-text");
    for (var i = 0; i < spans.length; i++) {
      var span = spans[i];
      var text = (span.textContent || "").replace(ISOLATE, "").trim();
      if (
        text === "Files" &&
        span.parentElement &&
        span.parentElement.classList &&
        span.parentElement.classList.contains("label")
      ) {
        setText(span, GROUP_LABEL);
      } else if (/^(Creating|Editing) Files$/.test(text) && span.closest && span.closest("h2")) {
        var label = currentSingletonLabel();
        if (label) setText(span, text.replace("Files", label));
      } else if (/^Files › /.test(text) && span.closest && span.closest("h2")) {
        /* The editor breadcrumb is one string, "Files › 6. ⚙️ Site Settings"
           (with Sveltia's isolate marks or <bdi> wrappers around each part):
           same group name as the sidebar heading, so the same rename, leading
           word only, mutating the existing text node in place. */
        rewriteFilesBreadcrumbTextNode(span);
      }
    }
    var headings = scope.querySelectorAll("h2");
    for (var j = 0; j < headings.length; j++) {
      var h2 = headings[j];
      var h2Text = (h2.textContent || "").replace(ISOLATE, "").trim();
      if (h2Text === "Files") {
        var singletonLabel = currentSingletonLabel();
        var replacement = singletonLabel || GROUP_LABEL;
        var bdi = h2.firstChild;
        if (bdi && bdi.nodeType === 1 && bdi.firstChild && bdi.firstChild.nodeType === 3) {
          if (bdi.firstChild.textContent !== replacement) bdi.firstChild.textContent = replacement;
        } else {
          setText(h2, replacement);
        }
      }
    }
  }

  function rename() {
    dismissPreSaveErrorDialog();
    dismissSendForReviewDialog();
    syncFulfillmentLink();
    syncVariantValidationBanner();
    if (!isEntryEditorRoute()) {
      syncClaimsWarningBanner();
    } else {
      scheduleClaimsWarningBanner();
    }
    hideJournalWhenOff();
    renameJargon();
    applyHelpfulTooltips();
    rewriteSingletonBreadcrumbs();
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
    /* Dismiss synchronously before the next paint so neither the pre-save
       error modal nor the review prompt flashes when Sveltia opens it. */
    dismissPreSaveErrorDialog();
    dismissSendForReviewDialog();
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(function () {
      scheduled = false;
      rename();
      syncTrackedEditorState();
    });
  }

  var SKIP_DECIMAL_KEYS_RE =
    /(?:^|[_-])(?:id|slug|url|href|image|images|photo|photos|video|email|src|path|icon|file|handle|sku|code|color|hex|date|time|month|year|key|hash|checksum)$|(?:Id|Slug|Url|URL|Href|Image|Images|Photo|Photos|Video|Email|Src|Path|Icon|File|Handle|Sku|SKU|Code|Color|Hex|Hash|Checksum)$/;
  var LEADING_ZERO_DECIMAL_RE =
    /(^|[^A-Za-z0-9._/@-])\.(\d+)(?=\s*(?:fl\.?\s*oz\.?|oz\.?|ounces?|ml|grams?|g|kg|mg|lbs?|pounds?|inches?|in|cm|mm|%|°)(?:$|[\s),.;:!?"'’”]))/gi;

  /**
   * Adds a leading zero to bare decimal measurements (e.g. ".5 oz" -> "0.5 oz",
   * "(.25 fl oz)" -> "(0.25 fl oz)") while leaving URLs, ellipses, and
   * already-prefixed decimals ("1.5 oz", "0.5 oz") untouched.
   */
  function normalizeLeadingZeroDecimals(text) {
    if (!text || typeof text !== "string" || text.indexOf(".") === -1) return text;
    return text.replace(LEADING_ZERO_DECIMAL_RE, "$10.$2");
  }

  function shouldSkipDecimalField(keyName, value) {
    if (keyName && SKIP_DECIMAL_KEYS_RE.test(keyName)) return true;
    var trimmed = value.trim();
    return /^(?:https?:\/\/|mailto:|\/|assets\/|data:)/i.test(trimmed);
  }

  /**
   * Recursively normalizes leading-zero decimals inside Immutable.js Maps/Lists
   * (Sveltia CMS preSave payloads) and plain JS objects/arrays. Preserves the
   * original reference when nothing changes.
   */
  function normalizeDecimalsInValue(value, keyName) {
    if (typeof value === "string") {
      return shouldSkipDecimalField(keyName, value) ? value : normalizeLeadingZeroDecimals(value);
    }
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      var nextArr = null;
      for (var i = 0; i < value.length; i++) {
        var nextItem = normalizeDecimalsInValue(value[i], keyName);
        if (nextItem !== value[i]) {
          if (!nextArr) nextArr = value.slice();
          nextArr[i] = nextItem;
        }
      }
      return nextArr || value;
    }
    // Immutable.js Map, OrderedMap, or List
    if (typeof value.forEach === "function" && typeof value.set === "function") {
      var out = value;
      var changed = false;
      value.forEach(function (v, k) {
        var nextVal = normalizeDecimalsInValue(v, typeof k === "string" ? k : keyName);
        if (nextVal !== v) {
          out = out.set(k, nextVal);
          changed = true;
        }
      });
      return changed ? out : value;
    }
    if (Object.prototype.toString.call(value) !== "[object Object]") return value;
    var keys = Object.keys(value);
    var nextObj = null;
    for (var j = 0; j < keys.length; j++) {
      var key = keys[j];
      var nextProp = normalizeDecimalsInValue(value[key], key);
      if (nextProp !== value[key]) {
        if (!nextObj) nextObj = Object.assign({}, value);
        nextObj[key] = nextProp;
      }
    }
    return nextObj || value;
  }

  function slugify(text) {
    if (!text) return "";
    return String(text)
      .toLowerCase()
      .trim()
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function generateUniqueId(existingSet, rawName, fallbackPrefix, index) {
    var base = slugify(rawName) || fallbackPrefix + "-" + (index + 1);
    var candidate = base;
    var counter = 2;
    while (existingSet.has(candidate)) {
      candidate = base + "-" + counter;
      counter++;
    }
    existingSet.add(candidate);
    return candidate;
  }

  function isImmutableCollection(value) {
    return (
      Boolean(value) &&
      typeof value === "object" &&
      typeof value.get === "function" &&
      typeof value.set === "function" &&
      typeof value.forEach === "function"
    );
  }

  function isListLike(value) {
    return Array.isArray(value) || isImmutableCollection(value);
  }

  function isRecordLike(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    return (
      isImmutableCollection(value) || Object.prototype.toString.call(value) === "[object Object]"
    );
  }

  function getField(obj, key) {
    if (!isRecordLike(obj)) return undefined;
    return isImmutableCollection(obj) ? obj.get(key) : obj[key];
  }

  function setField(obj, key, val) {
    if (isImmutableCollection(obj)) return obj.set(key, val);
    var copy = Object.assign({}, obj);
    copy[key] = val;
    return copy;
  }

  function getListItems(list) {
    if (Array.isArray(list)) return list;
    var items = [];
    list.forEach(function (item) {
      items.push(item);
    });
    return items;
  }

  function updateListItems(list, mapper) {
    if (!isListLike(list)) return list;
    var items = getListItems(list);
    var changed = false;
    if (Array.isArray(list)) {
      var nextArr = null;
      for (var i = 0; i < items.length; i++) {
        var nextItem = mapper(items[i], i, items);
        if (nextItem !== items[i]) {
          if (!nextArr) nextArr = items.slice();
          nextArr[i] = nextItem;
          changed = true;
        }
      }
      return changed ? nextArr : list;
    }
    var out = list;
    for (var j = 0; j < items.length; j++) {
      var updated = mapper(items[j], j, items);
      if (updated !== items[j]) {
        out = out.set(j, updated);
        changed = true;
      }
    }
    return changed ? out : list;
  }

  function ensureListAutoIds(list, idKey, sourceFn, fallbackPrefix) {
    if (!isListLike(list)) return list;
    var items = getListItems(list);
    var used = new Set();
    var keeperIndexById = new Map();
    var keeperMatchesById = new Map();
    for (var i = 0; i < items.length; i++) {
      if (!isRecordLike(items[i])) continue;
      var existing = getField(items[i], idKey);
      if (typeof existing !== "string") continue;
      var trimmed = existing.trim();
      if (!trimmed) continue;
      used.add(trimmed);
      var matchesSlug = slugify(sourceFn(items[i], i)) === trimmed;
      if (!keeperIndexById.has(trimmed)) {
        keeperIndexById.set(trimmed, i);
        keeperMatchesById.set(trimmed, matchesSlug);
      } else if (!keeperMatchesById.get(trimmed) && matchesSlug) {
        keeperIndexById.set(trimmed, i);
        keeperMatchesById.set(trimmed, true);
      }
    }
    var kept = new Set();
    return updateListItems(list, function (item, idx) {
      if (!isRecordLike(item)) return item;
      var current = getField(item, idKey);
      var trimmedCurrent = typeof current === "string" ? current.trim() : "";
      if (
        trimmedCurrent &&
        keeperIndexById.get(trimmedCurrent) === idx &&
        !kept.has(trimmedCurrent)
      ) {
        kept.add(trimmedCurrent);
        return item;
      }
      var nextId = generateUniqueId(used, sourceFn(item, idx), fallbackPrefix, idx);
      kept.add(nextId);
      return setField(item, idKey, nextId);
    });
  }

  function ensureQuizAutoIds(questionsList) {
    if (!isListLike(questionsList)) return questionsList;
    var questions = getListItems(questionsList);
    var usedQuestionIds = new Set();
    var usedQuestionNames = new Set();
    for (var i = 0; i < questions.length; i++) {
      var qId = getField(questions[i], "id");
      var qName = getField(questions[i], "name");
      if (typeof qId === "string" && qId.trim()) usedQuestionIds.add(qId.trim());
      if (typeof qName === "string" && qName.trim()) usedQuestionNames.add(qName.trim());
    }
    return updateListItems(questionsList, function (q, qIdx) {
      if (!isRecordLike(q)) return q;
      var nextQ = q;
      var idVal = getField(nextQ, "id");
      if (!(typeof idVal === "string" && idVal.trim())) {
        idVal = generateUniqueId(usedQuestionIds, getField(nextQ, "title"), "question", qIdx);
        nextQ = setField(nextQ, "id", idVal);
      }
      var nameVal = getField(nextQ, "name");
      if (!(typeof nameVal === "string" && nameVal.trim())) {
        nameVal = generateUniqueId(usedQuestionNames, "quiz-" + idVal, "quiz-question", qIdx);
        nextQ = setField(nextQ, "name", nameVal);
      }
      var options = getField(nextQ, "options");
      if (isListLike(options)) {
        var nextOptions = ensureListAutoIds(
          options,
          "value",
          function (opt) {
            return getField(opt, "label");
          },
          "option"
        );
        if (nextOptions !== options) {
          nextQ = setField(nextQ, "options", nextOptions);
        }
      }
      return nextQ;
    });
  }

  /**
   * Auto-generates unique lowercase slugs for blank and duplicate IDs in
   * volumePricing, categories, concerns, bundles, socialFeed.posts, and
   * quiz.questions (and options) during preSave.
   * Preserves existing unique non-empty IDs and returns the original reference
   * when nothing changes.
   */
  function ensureAutoIdsInValue(data) {
    if (!isRecordLike(data)) return data;
    var out = data;

    var volumePricing = getField(out, "volumePricing");
    if (isListLike(volumePricing)) {
      var nextVolume = ensureListAutoIds(
        volumePricing,
        "id",
        function (rule) {
          return getField(rule, "name") || getField(rule, "label");
        },
        "deal"
      );
      if (nextVolume !== volumePricing) {
        out = setField(out, "volumePricing", nextVolume);
      }
    }

    var categories = getField(out, "categories");
    if (isListLike(categories)) {
      var nextCategories = ensureListAutoIds(
        categories,
        "id",
        function (cat) {
          return getField(cat, "label");
        },
        "category"
      );
      if (nextCategories !== categories) {
        out = setField(out, "categories", nextCategories);
      }
    }

    var concerns = getField(out, "concerns");
    if (isListLike(concerns)) {
      var nextConcerns = ensureListAutoIds(
        concerns,
        "id",
        function (concern) {
          return getField(concern, "name");
        },
        "concern"
      );
      if (nextConcerns !== concerns) {
        out = setField(out, "concerns", nextConcerns);
      }
    }

    var bundles = getField(out, "bundles");
    if (isListLike(bundles)) {
      var nextBundles = ensureListAutoIds(
        bundles,
        "id",
        function (bundle) {
          return getField(bundle, "name");
        },
        "bundle"
      );
      if (nextBundles !== bundles) {
        out = setField(out, "bundles", nextBundles);
      }
    }

    var posts = getField(out, "posts");
    if (isListLike(posts)) {
      var nextPosts = ensureListAutoIds(
        posts,
        "id",
        function (post) {
          var caption = getField(post, "caption");
          var snippet = typeof caption === "string" ? caption.slice(0, 30) : "";
          return snippet || getField(post, "productName");
        },
        "social"
      );
      if (nextPosts !== posts) {
        out = setField(out, "posts", nextPosts);
      }
    }

    var questions = getField(out, "questions");
    if (isListLike(questions)) {
      var nextQuestions = ensureQuizAutoIds(questions);
      if (nextQuestions !== questions) {
        out = setField(out, "questions", nextQuestions);
      }
    }

    return out;
  }

  /**
   * Normalizes malformed ounce labels ("2oz", "2  oz", "2 OZ", "2oz Glass Jar")
   * into the canonical single-space lowercase form ("2 oz", "2 oz Glass Jar").
   * Leaves non-ounce strings and already-canonical values untouched.
   */
  function normalizeOzLabel(value) {
    if (typeof value !== "string") return value;
    return value.replace(/(\d)\s*oz\b/gi, "$1 oz");
  }

  /**
   * Auto-tidies ounce spacing on product variant option labels
   * (`variants.options[*].label`) and multi-buy deal qualifiers
   * (`volumePricing[*].qualifyingVariant`) during preSave so typing "2oz"
   * saves cleanly as "2 oz" instead of blocking the editor.
   */
  function normalizeOzLabelsInValue(data) {
    if (!isRecordLike(data)) return data;
    var out = data;

    var variants = getField(out, "variants");
    if (isRecordLike(variants)) {
      var options = getField(variants, "options");
      if (isListLike(options)) {
        var nextOptions = updateListItems(options, function (opt) {
          if (!isRecordLike(opt)) return opt;
          var label = getField(opt, "label");
          if (typeof label !== "string") return opt;
          var normalized = normalizeOzLabel(label);
          return normalized !== label ? setField(opt, "label", normalized) : opt;
        });
        if (nextOptions !== options) {
          out = setField(out, "variants", setField(variants, "options", nextOptions));
        }
      }
    }

    var volumePricing = getField(out, "volumePricing");
    if (isListLike(volumePricing)) {
      var nextVolume = updateListItems(volumePricing, function (rule) {
        if (!isRecordLike(rule)) return rule;
        var qv = getField(rule, "qualifyingVariant");
        if (typeof qv !== "string") return rule;
        var normalized = normalizeOzLabel(qv);
        return normalized !== qv ? setField(rule, "qualifyingVariant", normalized) : rule;
      });
      if (nextVolume !== volumePricing) {
        out = setField(out, "volumePricing", nextVolume);
      }
    }

    return out;
  }

  function handlePreSaveNormalizeDecimals(event) {
    try {
      var entry = event && event.entry;
      if (!entry) return;
      var data = typeof entry.get === "function" ? entry.get("data") : entry.data;
      if (!data) return;
      var nextData = normalizeDecimalsInValue(data, "");
      nextData = ensureAutoIdsInValue(nextData);
      nextData = normalizeOzLabelsInValue(nextData);
      if (nextData !== data) return nextData;
    } catch (err) {
      if (typeof console !== "undefined" && console.warn) {
        console.warn("cms: preSave normalization skipped:", err && err.message);
      }
    }
  }

  function runPreSaveValidation(target, plainData, ctx, bannerEl, routeHash) {
    var rules = getValidationRules();
    if (!rules || typeof rules.validateEntry !== "function") return;
    var result = rules.validateEntry(target, plainData, ctx);
    var banner =
      bannerEl ||
      (typeof document !== "undefined" ? document.getElementById("cms-validation-banner") : null);
    var route =
      typeof routeHash === "string"
        ? routeHash
        : typeof location !== "undefined"
          ? String(location.hash || "")
          : "";

    if (result.errors && result.errors.length > 0) {
      clearPendingSaveAndLeave();
      pendingExit = null;
      if (banner) {
        captureValidationBannerReturnFocus(banner);
        preSaveBannerState.active = true;
        preSaveBannerState.route = route;
        preSaveBannerState.suppressErrorDialog = true;
        renderValidationBanner(banner, result.errors, { dismissible: true });
        focusValidationBanner(banner);
      }
      var summary = result.errors
        .map(function (err) {
          return (err.field ? err.field + ": " : "") + err.message;
        })
        .join(" | ");
      var error = new Error(PRE_SAVE_BLOCKED_PREFIX + summary);
      error.validationIssues = result.errors;
      throw error;
    }

    preSaveBannerState.suppressErrorDialog = false;

    if (result.warnings && result.warnings.length > 0) {
      if (banner) {
        captureValidationBannerReturnFocus(banner);
        preSaveBannerState.active = true;
        preSaveBannerState.route = route;
        renderValidationBanner(banner, result.warnings, { dismissible: true });
      }
      return;
    }

    if (banner) {
      preSaveBannerState.active = false;
      preSaveBannerState.pendingBannerFocus = false;
      preSaveBannerState.returnFocusEl = null;
      renderValidationBanner(banner, []);
    }
  }

  /**
   * Blocking preSave listener registered after handlePreSaveNormalizeDecimals.
   * Normalizes leading-zero decimals and populates blank auto-IDs before
   * running the shared validation rules so both sync and chained preSave
   * pipelines validate normalized, auto-ID-populated data.
   */
  function handlePreSaveValidate(event, options) {
    var opts = options || {};
    var entry = event && event.entry;
    if (!entry) return;
    var target = resolvePreSaveTarget(event, opts.hash);
    if (!target) return;

    var rawData = typeof entry.get === "function" ? entry.get("data") : entry.data;
    if (!rawData) return;

    var plainData = normalizeDecimalsInValue(toPlainValue(rawData), "");
    plainData = ensureAutoIdsInValue(plainData);
    plainData = normalizeOzLabelsInValue(plainData);
    var isNewProd = target === "products" && isNewProductEntry(entry);
    if (
      !isNewProd &&
      (target === "products" || target === "journal") &&
      plainData &&
      typeof plainData === "object" &&
      !plainData.id
    ) {
      var slug = typeof entry.get === "function" ? entry.get("slug") : entry.slug;
      if (slug && typeof slug === "string" && slug.trim()) {
        plainData = Object.assign({}, plainData, { id: slug.trim() });
      }
    }

    function applyNewProductIdForValidation(dataObj, ctx) {
      if (!isNewProd || !dataObj || typeof dataObj !== "object") return dataObj;
      var derived = slugifyProductId(dataObj.name);
      var safeId = derived && !isExistingProductId(ctx, derived) ? derived : "";
      return Object.assign({}, dataObj, { id: safeId });
    }

    if (opts.context) {
      return runPreSaveValidation(
        target,
        applyNewProductIdForValidation(plainData, opts.context),
        opts.context,
        opts.banner,
        opts.hash
      );
    }
    if (cachedValidationContext && !pendingBranchSyncIncomplete) {
      var validatedData = applyNewProductIdForValidation(plainData, cachedValidationContext);
      runPreSaveValidation(target, validatedData, cachedValidationContext, opts.banner, opts.hash);
      recordSessionSave(target, plainData);
      return;
    }
    return loadValidationContext().then(function (ctx) {
      var validatedData = applyNewProductIdForValidation(plainData, ctx);
      runPreSaveValidation(target, validatedData, ctx, opts.banner, opts.hash);
      recordSessionSave(target, plainData);
    });
  }

  function registerDecimalNormalizer(cms) {
    var api = cms || (typeof window !== "undefined" ? window.CMS : null);
    if (!api || typeof api.registerEventListener !== "function") return false;
    api.registerEventListener({
      name: "preSave",
      handler: handlePreSaveNormalizeDecimals
    });
    return true;
  }

  var PRODUCT_ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;

  function getEntryProp(obj, key) {
    if (!obj || typeof obj !== "object") return undefined;
    return typeof obj.get === "function" ? obj.get(key) : obj[key];
  }

  /**
   * Derives a valid lowercase product ID slug from a product name, matching
   * PRODUCT_ID_RE in scripts/build-site-data.js.
   */
  function slugifyProductId(name) {
    if (!name || typeof name !== "string") return "";
    var normalized = typeof name.normalize === "function" ? name.normalize("NFKD") : name;
    var slug = normalized
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim()
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 81)
      .replace(/-+$/g, "");
    return PRODUCT_ID_RE.test(slug) ? slug : "";
  }

  function isNewProductEntry(entry) {
    if (!entry) return false;
    var collection = getEntryProp(entry, "collection");
    if (collection !== "products") return false;
    var newRecord = getEntryProp(entry, "newRecord");
    if (newRecord === true) return true;
    if (newRecord === false) return false;
    var slug = getEntryProp(entry, "slug");
    var entryPath = getEntryProp(entry, "path");
    return (
      (!slug || (typeof slug === "string" && !slug.trim())) &&
      (!entryPath || (typeof entryPath === "string" && !entryPath.trim()))
    );
  }

  function isExistingProductId(ctx, candidateId) {
    if (!candidateId || !ctx || typeof ctx !== "object") return false;
    var id = String(candidateId).trim();
    if (!id) return false;
    if (ctx.productsById && Object.prototype.hasOwnProperty.call(ctx.productsById, id)) {
      return true;
    }
    if (Array.isArray(ctx.productIds) && ctx.productIds.indexOf(id) !== -1) {
      return true;
    }
    if (Array.isArray(ctx.serpEntries)) {
      for (var i = 0; i < ctx.serpEntries.length; i++) {
        var s = ctx.serpEntries[i];
        if (s && (s.kind === "product" || s.kind === "products") && s.id === id) return true;
      }
    }
    if (Array.isArray(ctx.products)) {
      for (var j = 0; j < ctx.products.length; j++) {
        if (ctx.products[j] && ctx.products[j].id === id) return true;
      }
    }
    if (
      ctx.squareSkusByProduct &&
      Object.prototype.hasOwnProperty.call(ctx.squareSkusByProduct, id)
    ) {
      return true;
    }
    return false;
  }

  /**
   * Syncs `id` from `name` when saving a new or duplicated product entry so it
   * matches Sveltia's `slug: "{{name}}"` filename (and clears a stale copied id
   * if the new name has no ASCII slug so `scripts/stamp-product-ids.js` stamps
   * the generated filename). Existing published entries are left untouched to
   * protect live URLs, bundles, and reviews.
   */
  function handlePreSaveSyncProductId(event) {
    try {
      var entry = event && event.entry;
      if (!isNewProductEntry(entry)) return;
      var data = getEntryProp(entry, "data");
      if (!data) return;
      var name = getEntryProp(data, "name");
      var derivedId = slugifyProductId(name);
      var currentId = getEntryProp(data, "id");
      var nextId = derivedId || "";
      if ((currentId || "") === nextId) return;
      if (typeof data.set === "function") {
        return data.set("id", nextId);
      }
      if (Object.prototype.toString.call(data) === "[object Object]") {
        return Object.assign({}, data, { id: nextId });
      }
    } catch (err) {
      if (typeof console !== "undefined" && console.warn) {
        console.warn("cms: product id sync skipped:", err && err.message);
      }
    }
  }

  function registerProductIdSync(cms) {
    var api = cms || (typeof window !== "undefined" ? window.CMS : null);
    if (!api || typeof api.registerEventListener !== "function") return false;
    api.registerEventListener({
      name: "preSave",
      handler: handlePreSaveSyncProductId
    });
    return true;
  }

  function registerPreSaveValidator(cms) {
    var api = cms || (typeof window !== "undefined" ? window.CMS : null);
    if (!api || typeof api.registerEventListener !== "function") return false;
    api.registerEventListener({
      name: "preSave",
      handler: handlePreSaveValidate
    });
    return true;
  }

  /**
   * Maps CmsValidationRules error issues into Sveltia CMS's
   * `CMS.registerValidator()` return shape (`{ [dotKeyPath]: string[] }`).
   * Bracket indices (`variants.options[0].priceDelta`) are converted to
   * Sveltia dot paths (`variants.options.0.priceDelta`) so inline errors attach
   * directly to the offending field. Entry-level / non-schema fallback paths
   * (`copy`, `ingredientsLabel`, `questions.*.options.*.concerns`) map to `""`
   * (Sveltia's whole-entry keyPath) so Sveltia never warns about unknown fields.
   */
  function formatValidatorFieldErrors(errors, target) {
    var map = {};
    if (!Array.isArray(errors) || errors.length === 0) return map;
    for (var i = 0; i < errors.length; i++) {
      var issue = errors[i];
      if (!issue || !issue.message) continue;
      var rawPath = typeof issue.fieldPath === "string" ? issue.fieldPath.trim() : "";
      var keyPath = rawPath.replace(/\[(\d+)\]/g, ".$1").replace(/^\.+/, "");
      if (target === "products" && /^bundles\.\d+\.price$/.test(keyPath)) {
        keyPath = "price";
      } else if (
        keyPath === "copy" ||
        keyPath === "ingredientsLabel" ||
        (target === "journal" && keyPath === "summary") ||
        /^questions\.\d+\.options\.\d+\.concerns$/.test(keyPath)
      ) {
        keyPath = "";
      }
      var text = issue.fix ? issue.message + " " + issue.fix : issue.message;
      if (!map[keyPath]) {
        map[keyPath] = [text];
      } else if (map[keyPath].indexOf(text) === -1) {
        map[keyPath].push(text);
      }
    }
    return map;
  }

  /**
   * Inline field validator registered via Sveltia 5.22+'s
   * `CMS.registerValidator()`. With `publish_mode.allow_incomplete_drafts: false`,
   * Sveltia runs this validator on Save (and via Sveltia's 300ms live debounced
   * reruns) and natively awaits the returned Promise, while
   * `handlePreSaveValidate` remains as defense-in-depth for warnings and
   * `recordSessionSave()`. Normalizes decimals, auto-IDs, and ounce labels first
   * so auto-tidied values like "2oz" never trigger false inline errors.
   */
  async function handleCmsValidator(params) {
    var opts = params || {};
    if (opts.signal && opts.signal.aborted) return undefined;
    var rules = getValidationRules();
    if (!rules || typeof rules.validateEntry !== "function") return undefined;
    var target =
      opts.collection === "_singletons"
        ? typeof opts.file === "string" && opts.file.trim()
          ? opts.file.trim()
          : null
        : typeof opts.collection === "string" && opts.collection.trim()
          ? opts.collection.trim()
          : null;
    if (!target || !opts.data || typeof opts.data !== "object") return undefined;

    var ctx;
    if (opts.context) {
      ctx = opts.context;
    } else if (cachedValidationContext && !pendingBranchSyncIncomplete) {
      ctx = cachedValidationContext;
    } else {
      try {
        ctx = (await loadValidationContext()) || {};
      } catch (err) {
        ctx = {};
      }
      if (opts.signal && opts.signal.aborted) return undefined;
    }

    var plainData = normalizeDecimalsInValue(toPlainValue(opts.data), "");
    plainData = ensureAutoIdsInValue(plainData);
    plainData = normalizeOzLabelsInValue(plainData);
    var hasSlug = typeof opts.slug === "string" && opts.slug.trim();
    var isNewProduct =
      target === "products" && (opts.isNew === true || (opts.isNew !== false && !hasSlug));
    if (isNewProduct && plainData && typeof plainData === "object") {
      var derivedId = slugifyProductId(plainData.name);
      var safeNewId = derivedId && !isExistingProductId(ctx, derivedId) ? derivedId : "";
      plainData = Object.assign({}, plainData, { id: safeNewId });
    } else if (
      (target === "products" || target === "journal") &&
      plainData &&
      typeof plainData === "object" &&
      !plainData.id &&
      hasSlug
    ) {
      plainData = Object.assign({}, plainData, { id: opts.slug.trim() });
    }

    var result = rules.validateEntry(target, plainData, ctx);
    if (!result || !Array.isArray(result.errors) || result.errors.length === 0) {
      return undefined;
    }
    var fieldErrors = formatValidatorFieldErrors(result.errors, target);
    return Object.keys(fieldErrors).length > 0 ? fieldErrors : undefined;
  }

  function registerCmsFieldValidator(cms) {
    var api = cms || (typeof window !== "undefined" ? window.CMS : null);
    if (!api || typeof api.registerValidator !== "function") return false;
    api.registerValidator({
      validate: handleCmsValidator
    });
    return true;
  }

  function registerPostSaveLeaveHandler(cms) {
    var api = cms || (typeof window !== "undefined" ? window.CMS : null);
    if (!api || typeof api.registerEventListener !== "function") return false;
    api.registerEventListener({
      name: "postSave",
      handler: handlePostSaveLeave
    });
    postSaveListenerRegistered = true;
    return true;
  }

  var SAFE_VIEWPORT_CONTENT = "width=device-width, initial-scale=1.0, viewport-fit=cover";
  var ZOOM_BLOCK_RE = /\b(?:maximum-scale\s*=\s*[\d.]+|user-scalable\s*=\s*(?:no|0|false))\b/i;
  var VIEWPORT_FIT_RE = /^viewport-fit\s*=/i;

  /**
   * Strips zoom-blocking directives (`maximum-scale=...`, `user-scalable=no`)
   * injected by @sveltia/cms@5.26.2 so mobile pinch-to-zoom (WCAG 2.2 SC 1.4.4)
   * stays enabled while preserving safe directives and `viewport-fit=cover` for
   * iOS safe-area insets. Returns the input unchanged when already zoom-safe.
   */
  function sanitizeViewportContent(content) {
    var raw = typeof content === "string" ? content.trim() : "";
    if (!raw) return SAFE_VIEWPORT_CONTENT;
    if (!ZOOM_BLOCK_RE.test(raw)) return raw;
    var parts = raw.split(",");
    var kept = [];
    var hasViewportFit = false;
    for (var i = 0; i < parts.length; i++) {
      var token = parts[i].trim();
      if (!token || ZOOM_BLOCK_RE.test(token)) continue;
      if (VIEWPORT_FIT_RE.test(token)) hasViewportFit = true;
      kept.push(token);
    }
    if (kept.length === 0) return SAFE_VIEWPORT_CONTENT;
    if (!hasViewportFit) kept.push("viewport-fit=cover");
    return kept.join(", ");
  }

  function restoreZoomableViewport(root) {
    var scope = root || (typeof document !== "undefined" ? document.head || document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return 0;
    var metas = scope.querySelectorAll('meta[name="viewport"]');
    var updated = 0;
    for (var i = 0; i < metas.length; i++) {
      var meta = metas[i];
      var current = meta.getAttribute ? meta.getAttribute("content") || "" : "";
      var next = sanitizeViewportContent(current);
      if (next !== current && typeof meta.setAttribute === "function") {
        meta.setAttribute("content", next);
        updated += 1;
      }
    }
    return updated;
  }

  function observeViewportMeta(head) {
    var targetHead = head || (typeof document !== "undefined" ? document.head : null);
    if (!targetHead) return null;
    restoreZoomableViewport(targetHead);
    if (typeof MutationObserver === "undefined") return null;
    var observer = new MutationObserver(function () {
      restoreZoomableViewport(targetHead);
    });
    observer.observe(targetHead, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["content", "name"]
    });
    return observer;
  }

  if (typeof document !== "undefined") {
    observeViewportMeta();
    registerDecimalNormalizer();
    registerProductIdSync();
    registerCmsFieldValidator();
    registerPreSaveValidator();
    registerPostSaveLeaveHandler();
    loadValidationContext();
    syncFulfillmentLink();
    window.addEventListener("hashchange", syncFulfillmentLink);
    initKeyboardOffsetListener();
    Promise.all([loadLabels(), loadJournalSwitch()]).then(function () {
      rename();
      initPublishNow();
      initUnsavedGuard();
      new MutationObserver(schedule).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["open"]
      });
      window.addEventListener("hashchange", schedule);
      window.addEventListener("hashchange", function () {
        if (!isEntryEditorRoute()) {
          syncClaimsWarningBanner();
        } else {
          scheduleClaimsWarningBanner();
        }
      });
      document.addEventListener("input", clearPreSaveBannerOnEdit, true);
      document.addEventListener("change", clearPreSaveBannerOnEdit, true);
      document.addEventListener("input", syncVariantValidationBanner, true);
      document.addEventListener("change", syncVariantValidationBanner, true);
      document.addEventListener(
        "input",
        function () {
          scheduleClaimsWarningBanner();
        },
        true
      );
      document.addEventListener(
        "change",
        function () {
          scheduleClaimsWarningBanner();
        },
        true
      );
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      replaceJargonInText: replaceJargonInText,
      renameJargon: renameJargon,
      applyHelpfulTooltips: applyHelpfulTooltips,
      hideJournalWhenOff: hideJournalWhenOff,
      dismissSendForReviewDialog: dismissSendForReviewDialog,
      dismissPreSaveErrorDialog: dismissPreSaveErrorDialog,
      focusValidationBanner: focusValidationBanner,
      restoreValidationBannerFocus: restoreValidationBannerFocus,
      clearPreSaveBannerOnEdit: clearPreSaveBannerOnEdit,
      syncVariantValidationBanner: syncVariantValidationBanner,
      preSaveBannerState: preSaveBannerState,
      PRE_SAVE_BLOCKED_PREFIX: PRE_SAVE_BLOCKED_PREFIX,
      resolveCmsViewState: resolveCmsViewState,
      resolvePublishNowViewState: resolvePublishNowViewState,
      syncFulfillmentLink: syncFulfillmentLink,
      computeKeyboardOffset: computeKeyboardOffset,
      syncKeyboardOffset: syncKeyboardOffset,
      initKeyboardOffsetListener: initKeyboardOffsetListener,
      isEntryEditorRoute: isEntryEditorRoute,
      isNewEntryEditorRoute: isNewEntryEditorRoute,
      recordNewEntryUserEdit: recordNewEntryUserEdit,
      isNewEntryEditClickTarget: isNewEntryEditClickTarget,
      isProductEditorRoute: isProductEditorRoute,
      inspectProductVariantInputs: inspectProductVariantInputs,
      findClaimTermsInText: findClaimTermsInText,
      inspectEditorClaimInputs: inspectEditorClaimInputs,
      inspectProductClaimInputs: inspectProductClaimInputs,
      syncClaimsWarningBanner: syncClaimsWarningBanner,
      scheduleClaimsWarningBanner: scheduleClaimsWarningBanner,
      isNonCopyControl: isNonCopyControl,
      resolveControlLabel: resolveControlLabel,
      CLAIMS_SCAN_DEBOUNCE_MS: CLAIMS_SCAN_DEBOUNCE_MS,
      toPlainValue: toPlainValue,
      resolvePreSaveTarget: resolvePreSaveTarget,
      resolvePendingBranchTarget: resolvePendingBranchTarget,
      buildValidationContextFromPayloads: buildValidationContextFromPayloads,
      loadValidationContext: loadValidationContext,
      syncPendingBranchOverlayFromRefs: syncPendingBranchOverlayFromRefs,
      recordSessionSave: recordSessionSave,
      invalidateValidationContext: invalidateValidationContext,
      resetValidationContextCache: invalidateValidationContext,
      renderValidationBanner: renderValidationBanner,
      normalizeLeadingZeroDecimals: normalizeLeadingZeroDecimals,
      normalizeDecimalsInValue: normalizeDecimalsInValue,
      ensureAutoIdsInValue: ensureAutoIdsInValue,
      normalizeOzLabel: normalizeOzLabel,
      normalizeOzLabelsInValue: normalizeOzLabelsInValue,
      handlePreSaveNormalizeDecimals: handlePreSaveNormalizeDecimals,
      handlePreSaveValidate: handlePreSaveValidate,
      formatValidatorFieldErrors: formatValidatorFieldErrors,
      handleCmsValidator: handleCmsValidator,
      registerCmsFieldValidator: registerCmsFieldValidator,
      registerDecimalNormalizer: registerDecimalNormalizer,
      slugifyProductId: slugifyProductId,
      handlePreSaveSyncProductId: handlePreSaveSyncProductId,
      registerProductIdSync: registerProductIdSync,
      registerPreSaveValidator: registerPreSaveValidator,
      registerPostSaveLeaveHandler: registerPostSaveLeaveHandler,
      hasUnsavedEditorChanges: hasUnsavedEditorChanges,
      normalizePendingExit: normalizePendingExit,
      armPendingSaveAndLeave: armPendingSaveAndLeave,
      clearPendingSaveAndLeave: clearPendingSaveAndLeave,
      completePendingSaveAndLeave: completePendingSaveAndLeave,
      handlePostSaveLeave: handlePostSaveLeave,
      executePendingExit: executePendingExit,
      syncTrackedEditorState: syncTrackedEditorState,
      shouldInterceptHashNavigation: shouldInterceptHashNavigation,
      getUnsavedGuardState: getUnsavedGuardState,
      resetUnsavedGuardState: resetUnsavedGuardState,
      openUnsavedGuardDialog: openUnsavedGuardDialog,
      closeUnsavedGuardDialog: closeUnsavedGuardDialog,
      sanitizeViewportContent: sanitizeViewportContent,
      restoreZoomableViewport: restoreZoomableViewport,
      observeViewportMeta: observeViewportMeta,
      parseRepoConfig: parseRepoConfig,
      canUseGitHubApi: canUseGitHubApi,
      resolveGitHubApiBase: resolveGitHubApiBase,
      readSveltiaToken: readSveltiaToken,
      summarizePendingRefs: summarizePendingRefs,
      fingerprintPendingRefs: fingerprintPendingRefs,
      shouldAutoDispatchSave: shouldAutoDispatchSave,
      isImmediatePublishRun: isImmediatePublishRun,
      classifyActiveRunMode: classifyActiveRunMode,
      formatCmsBranchLabel: formatCmsBranchLabel,
      parsePublishAnnotations: parsePublishAnnotations,
      isBlockingFailedRun: isBlockingFailedRun,
      isSafeGitHubRunUrl: isSafeGitHubRunUrl,
      buildDispatchRequest: buildDispatchRequest,
      classifyPublishError: classifyPublishError,
      publishState: publishState,
      triggerAutoBatchDispatch: triggerAutoBatchDispatch,
      triggerImmediatePublish: triggerImmediatePublish,
      renderPublishControl: renderPublishControl,
      refreshPublishStatus: refreshPublishStatus,
      initPublishNow: initPublishNow,
      handleExpiredSessionSignIn: handleExpiredSessionSignIn,
      enterExpiredSessionMode: enterExpiredSessionMode,
      clearStaleSveltiaSession: clearStaleSveltiaSession,
      clearPublishTimers: clearPublishTimers,
      PUBLISH_NOW_EVENT: PUBLISH_NOW_EVENT,
      EDIT_SAVED_EVENT: EDIT_SAVED_EVENT,
      WAITING_STATUS_MESSAGE: WAITING_STATUS_MESSAGE,
      DEFAULT_FAILED_PUBLISH_MESSAGE: DEFAULT_FAILED_PUBLISH_MESSAGE,
      EXPIRED_SESSION_MESSAGE: EXPIRED_SESSION_MESSAGE,
      GROUP_LABEL: GROUP_LABEL,
      REVIEW_PROMPT_TEXT: REVIEW_PROMPT_TEXT,
      REVIEW_PROMPT_REPLACEMENT: REVIEW_PROMPT_REPLACEMENT,
      TOOLTIP_BY_LABEL: TOOLTIP_BY_LABEL,
      extractVisibleControlText: extractVisibleControlText,
      resolveCreateNewEntryLabel: resolveCreateNewEntryLabel,
      rewriteSingletonBreadcrumbs: rewriteSingletonBreadcrumbs,
      rename: rename
    };
  }
})();
