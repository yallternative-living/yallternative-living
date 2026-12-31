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

  const GROUP_LABEL = "Sections";
  const ISOLATE = /[⁨⁩]/g; // Sveltia wraps interpolated names in FSI/PDI marks
  const REVIEW_PROMPT_TEXT =
    "Your changes have been saved as a draft. Send the entry for review so someone can look at it and publish it?";
  const REVIEW_PROMPT_REPLACEMENT =
    "Saved! Changes wait 3 min to batch together, then take ~5–10 min to go live — or tap 'Publish Now' to push live right away.";
  const PRE_SAVE_BLOCKED_PREFIX = "Save blocked — ";
  const adminSession = (() => {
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
  const AUTO_DISPATCH_FP_KEY = "yl.cms.lastAutoDispatchFp";
  const DEFAULT_REPO = "yallternative-living/yallternative-living";
  const DEFAULT_BRANCH = "main";
  const PUBLISH_WORKFLOW_FILE = "cms-publish.yml";
  const PUBLISH_NOW_EVENT = "cms-publish-now";
  const EDIT_SAVED_EVENT = "cms-edit-saved";
  const GITHUB_API_DEFAULT = "https://api.github.com";
  const PRODUCTION_HOSTS = ["yallternativeliving.com", "www.yallternativeliving.com"];
  const IDLE_POLL_MS = 45000;
  const ACTIVE_POLL_MS = 15000;
  const SUCCESS_BANNER_MS = 15000;
  const AUTO_DISPATCH_DELAY_MS = 10000;
  const DISPATCH_TIMEOUT_MS = 6 * 60 * 1000;
  const FAILED_RUN_WINDOW_MS = 24 * 60 * 60 * 1000;
  const WAITING_STATUS_MESSAGE =
    "Waiting 3 min to batch saved edits — tap Publish Now to publish right away.";
  const DEFAULT_FAILED_PUBLISH_MESSAGE =
    "Automated site check stopped this publish. Open View details to see the log, then fix and save again.";
  const EXPIRED_SESSION_MESSAGE =
    "Your GitHub sign-in expired. Click Session expired to sign in again.";

  const SHOP_AND_PAGES_TOOLTIP_WITH_JOURNAL =
    "Edit products, journal posts, markets, reviews, and site settings.";
  const SHOP_AND_PAGES_TOOLTIP_WITHOUT_JOURNAL =
    "Edit products, markets, reviews, and site settings.";

  const TOOLTIP_BY_LABEL = {
    Save: "Saves your edit. Waits 3 min to batch together, then takes ~5–10 min to go live — or tap 'Publish Now' to push live right away.",
    "Shop & Pages": SHOP_AND_PAGES_TOOLTIP_WITHOUT_JOURNAL,
    "Photos & Media": "Upload, browse, or remove product and page photos.",
    "Pending Publishes":
      "Saved edits waiting to go live. Tap 'Publish Now' to publish them immediately.",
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

  const labels = {};
  let repoSlug = DEFAULT_REPO;
  /* site.enableJournal from content.json. While the Journal is switched off
     (section 6 -> Switches & branding), its sidebar entry is hidden so
     the list shows only what is live; nothing is deleted -- turning the
     switch back on brings the entry back on the next load. `null` until the
     file has been read, which leaves the entry visible. */
  let journalEnabled = null;

  const JARGON_REPLACEMENTS = {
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
    "You can generate a token on the": "Need a backup key? Create one on your"
  };

  const NAV_JARGON_REPLACEMENTS = {
    Assets: "Photos & Media",
    Contents: "Shop & Pages"
  };

  function replaceJargonInText(rawText, options) {
    if (!rawText || typeof rawText !== "string") return rawText;
    const clean = rawText.replace(ISOLATE, "").trim();
    const map = Object.hasOwn(JARGON_REPLACEMENTS, clean)
      ? JARGON_REPLACEMENTS
      : (!options || options.allowNav !== false) && Object.hasOwn(NAV_JARGON_REPLACEMENTS, clean)
        ? NAV_JARGON_REPLACEMENTS
        : null;
    return map ? rawText.replace(clean, map[clean]) : rawText;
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
    const scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return false;
    const dialogs = scope.querySelectorAll('dialog, [role="alertdialog"], [role="dialog"]');
    let dismissed = false;
    for (let i = 0; i < dialogs.length; i++) {
      const dlg = dialogs[i];
      const isNativeDialog = dlg.tagName && dlg.tagName.toUpperCase() === "DIALOG";
      const isOpen = isNativeDialog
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
      const text = (dlg.textContent || "").replace(ISOLATE, "").replace(/\s+/g, " ").trim();
      if (!text.includes(REVIEW_PROMPT_TEXT) && !text.includes(REVIEW_PROMPT_REPLACEMENT)) {
        continue;
      }
      if (dlg.dataset && dlg.dataset.ylReviewDismissed === "1") continue;
      const buttons = dlg.querySelectorAll("button");
      let cancelBtn = null;
      for (let b = 0; b < buttons.length; b++) {
        const btnText = (buttons[b].textContent || "").replace(ISOLATE, "").trim();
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
    const dlg = el.closest('dialog, [role="alertdialog"], [role="dialog"]');
    if (!dlg) return false;
    const isNativeDialog = dlg.tagName && String(dlg.tagName).toUpperCase() === "DIALOG";
    if (isNativeDialog) {
      return Boolean(
        dlg.open || (typeof dlg.hasAttribute === "function" && dlg.hasAttribute("open"))
      );
    }
    const ariaHidden =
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
    const doc = resolveBannerDocument(banner, docFallback);
    const activeEl = doc ? doc.activeElement : null;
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
    const isRealDomNode = typeof Node !== "undefined" && el instanceof Node;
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
    const doc = resolveBannerDocument(banner, docFallback);
    if (isRestorableFocusTarget(candidateEl, banner, doc)) {
      if (tryFocusElement(candidateEl, doc)) return candidateEl;
    }
    if (!doc) return null;

    const saveBtn = findEditorSaveButton(doc);
    if (isRestorableFocusTarget(saveBtn, banner, doc)) {
      if (tryFocusElement(saveBtn, doc)) return saveBtn;
    }

    const publishBtn =
      (typeof doc.getElementById === "function" ? doc.getElementById("publish-now-btn") : null) ||
      (typeof doc.querySelector === "function" ? doc.querySelector("#publish-now-btn") : null);
    if (isRestorableFocusTarget(publishBtn, banner, doc)) {
      if (tryFocusElement(publishBtn, doc)) return publishBtn;
    }

    if (typeof doc.querySelectorAll === "function") {
      const fields = doc.querySelectorAll(
        'input:not([type="hidden"]), textarea, select, [contenteditable="true"]'
      );
      for (let i = 0; i < fields.length; i++) {
        const field = fields[i];
        if (isFallbackExcludedContainer(field)) continue;
        if (isRestorableFocusTarget(field, banner, doc)) {
          if (tryFocusElement(field, doc)) return field;
        }
      }

      const headings = doc.querySelectorAll("h1, h2");
      for (let h = 0; h < headings.length; h++) {
        const heading = headings[h];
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

  let postDismissFocusGuardCleanup = null;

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
    let timer = null;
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
      const target = event && event.target;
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
    const scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return false;
    const dialogs = scope.querySelectorAll('dialog, [role="alertdialog"], [role="dialog"]');
    let dismissed = false;
    let hasOpenDialog = false;
    for (let i = 0; i < dialogs.length; i++) {
      const dlg = dialogs[i];
      const isNativeDialog = dlg.tagName && dlg.tagName.toUpperCase() === "DIALOG";
      const isOpen = isNativeDialog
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
      const text = (dlg.textContent || "").replace(ISOLATE, "").replace(/\s+/g, " ").trim();
      if (!text.includes(PRE_SAVE_BLOCKED_PREFIX)) continue;
      if (dlg.dataset && dlg.dataset.ylPreSaveErrorDismissed === "1") continue;
      const buttons = dlg.querySelectorAll("button");
      let okBtn = null;
      for (let b = 0; b < buttons.length; b++) {
        const btnText = (buttons[b].textContent || "")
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
      const stillOpenAfterClick = isNativeDialog
        ? Boolean(dlg.open || dlg.hasAttribute("open"))
        : dlg.getAttribute("aria-hidden") !== "true" && dlg.hidden !== true;
      if (!stillOpenAfterClick) {
        hasOpenDialog = false;
      }
    }
    if (dismissed || (preSaveBannerState.pendingBannerFocus && !hasOpenDialog)) {
      const banner =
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
          requestAnimationFrame(() => {
            if (preSaveBannerState.active && !banner.hidden) {
              focusValidationBanner(banner);
            }
          });
        }
      }
    }
    return dismissed;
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
    const scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return 0;
    const enabled =
      typeof options?.journalEnabled === "boolean" ? options.journalEnabled : journalEnabled;
    const controls = scope.querySelectorAll(
      'button, a[role="tab"], [role="menuitem"], [role="button"], [role="tab"]'
    );
    let applied = 0;
    for (let i = 0; i < controls.length; i++) {
      const el = controls[i];
      if (el.id === "fulfillment-toggle" || el.id === "publish-now-btn") continue;
      const rawLabel = (el.getAttribute("aria-label") || el.textContent || "")
        .replace(ISOLATE, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!rawLabel || !Object.prototype.hasOwnProperty.call(TOOLTIP_BY_LABEL, rawLabel)) continue;
      const tip = resolveTooltipForLabel(rawLabel, enabled);
      const existing = el.getAttribute("title");
      const isManagedShopAndPagesTip =
        rawLabel === "Shop & Pages" &&
        (existing === SHOP_AND_PAGES_TOOLTIP_WITH_JOURNAL ||
          existing === SHOP_AND_PAGES_TOOLTIP_WITHOUT_JOURNAL);
      if (
        !existing ||
        existing.replace(ISOLATE, "").trim() === rawLabel ||
        isManagedShopAndPagesTip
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
    const result = { repo: DEFAULT_REPO, branch: DEFAULT_BRANCH };
    if (typeof text !== "string" || !text) return result;
    const repoMatch = text.match(/^\s{2}repo:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\s*$/m);
    if (repoMatch && repoMatch[1] && !repoMatch[1].includes("..")) {
      result.repo = repoMatch[1];
    }
    const branchMatch = text.match(/^\s{2}branch:\s*([A-Za-z0-9_./-]+)\s*$/m);
    if (branchMatch && branchMatch[1] && !branchMatch[1].includes("..")) {
      result.branch = branchMatch[1];
    }
    return result;
  }

  function isProductionHost(win) {
    const w = win || (typeof window !== "undefined" ? window : null);
    const host =
      w && w.location && typeof w.location.hostname === "string" ? w.location.hostname : "";
    return PRODUCTION_HOSTS.includes(host);
  }

  function isLocalhost(win) {
    const w = win || (typeof window !== "undefined" ? window : null);
    const host =
      w && w.location && typeof w.location.hostname === "string" ? w.location.hostname : "";
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  }

  function canUseGitHubApi(win) {
    const w = win || (typeof window !== "undefined" ? window : null);
    if (!w) return false;
    if (
      isLocalhost(w) &&
      typeof w.__YL_GITHUB_API_BASE__ === "string" &&
      w.__YL_GITHUB_API_BASE__.trim()
    ) {
      return true;
    }
    const isAutomated = Boolean(w.navigator && w.navigator.webdriver === true);
    return isProductionHost(w) && !isAutomated;
  }

  function resolveGitHubApiBase(win) {
    const w = win || (typeof window !== "undefined" ? window : null);
    /* Red-team: never allow a global override to redirect GitHub Bearer tokens
       off api.github.com on production hosts -- only allow loopback test mocks
       on localhost. */
    if (w && isLocalhost(w) && typeof w.__YL_GITHUB_API_BASE__ === "string") {
      const override = w.__YL_GITHUB_API_BASE__.trim();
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
    const branches = [];
    for (let i = 0; i < refs.length; i++) {
      const refName = refs[i] && typeof refs[i].ref === "string" ? refs[i].ref : "";
      if (refName.startsWith("refs/heads/cms/")) {
        branches.push(refName.slice("refs/heads/".length));
      }
    }
    return { count: branches.length, branches };
  }

  function fingerprintPendingRefs(refs) {
    if (!Array.isArray(refs)) return "";
    const entries = [];
    for (let i = 0; i < refs.length; i++) {
      const refName = refs[i] && typeof refs[i].ref === "string" ? refs[i].ref : "";
      if (!refName.startsWith("refs/heads/cms/")) continue;
      const sha =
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
    const label = String(run.display_title || "") + " " + String(run.name || "");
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
      let debounceActive = false;
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        if (!job) continue;
        const name = String(job.name || "");
        const status = String(job.status || "");
        const isDebounce = /debounce/i.test(name);
        const isPublish = !isDebounce && /batch|publish/i.test(name);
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
    const clean = String(rawBranch || "")
      .trim()
      .replace(/^origin\//, "")
      .replace(/^cms\//, "");
    if (!clean) return "";
    const parts = clean.split("/");
    return parts[parts.length - 1] || clean;
  }

  function truncateText(text, maxLen) {
    const s = String(text || "")
      .replace(/\s+/g, " ")
      .trim();
    if (s.length <= maxLen) return s;
    return s.slice(0, maxLen - 1).trimEnd() + "…";
  }

  function parsePublishAnnotations(annotations) {
    if (!Array.isArray(annotations) || !annotations.length) return "";
    const failures = [];
    for (let i = 0; i < annotations.length; i++) {
      const ann = annotations[i];
      if (!ann || typeof ann.message !== "string" || !ann.message.trim()) continue;
      if (ann.annotation_level === "failure") failures.push(ann);
    }
    if (!failures.length) {
      for (let j = 0; j < annotations.length; j++) {
        const anyAnn = annotations[j];
        if (typeof anyAnn?.message === "string" && anyAnn.message.trim()) {
          failures.push(anyAnn);
        }
      }
    }
    if (!failures.length) return "";

    const specific = [];
    const batchFailures = [];
    let summaryAnn = null;
    const other = [];
    for (let k = 0; k < failures.length; k++) {
      const item = failures[k];
      const title = String(item.title || "").trim();
      const msg = String(item.message || "")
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

    const POST_MERGE_GATE_GUIDANCE = {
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
      const title = String(ann.title || "").trim();
      const msg = String(ann.message || "")
        .replace(/\s+/g, " ")
        .trim();
      const branchMatch = msg.match(/^(\S+)\s+was NOT merged\b/i);
      const entry = branchMatch ? formatCmsBranchLabel(branchMatch[1]) : "";
      const subject = entry ? 'Publish stopped for "' + entry + '"' : "Publish stopped";

      if (title === "CMS branch failed content QA") {
        const qaMatch = msg.match(/content QA failed \((.+?)\)\.\s*Other valid CMS branches/i);
        const reason = qaMatch ? qaMatch[1] : msg.replace(/^\S+\s+was NOT merged:\s*/i, "");
        return (
          subject + ": " + truncateText(cleanGateReason(reason), 200) + ". Fix it and save again."
        );
      }
      const postMergeMatch = title.match(/^CMS branch failed (.+)$/i);
      if (postMergeMatch) {
        const gateKey = postMergeMatch[1].trim().toLowerCase();
        const gateInfo = POST_MERGE_GATE_GUIDANCE[gateKey];
        if (gateInfo) {
          const detailMatch = msg.match(/failed \((.+?)\)\.\s*Other valid CMS branches/i);
          const gateReason = detailMatch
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
      const title = String(ann.title || "").trim();
      const msg = String(ann.message || "")
        .replace(/\s+/g, " ")
        .trim();
      const gateMatch = title.match(/^CMS batch failed (.+)$/i);
      const gateKey = gateMatch ? gateMatch[1].trim().toLowerCase() : "";
      const gateInfo = POST_MERGE_GATE_GUIDANCE[gateKey] || {
        label: gateKey || "automated site check",
        fix: "Fix the affected drafts and save again."
      };
      const detailMatch = msg.match(/failed \((.+?)\)\./i);
      const reason = detailMatch ? cleanGateReason(detailMatch[1]) : cleanGateReason(msg);
      const branchesMatch = msg.match(/\bBranches:\s*([^.]+)\.?$/i);
      const names = branchesMatch
        ? branchesMatch[1].trim().split(/\s+/).map(formatCmsBranchLabel).filter(Boolean)
        : [];
      const subject = names.length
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
      const title = String(ann.title || "").trim();
      const msg = cleanGateReason(ann.message);
      const directMatch = title.match(/^(.+?)\s+failed$/i);
      if (directMatch) {
        const gateKey = directMatch[1].trim().toLowerCase();
        const gateInfo = POST_MERGE_GATE_GUIDANCE[gateKey];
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
      const otherMsg = truncateText(msg, 200);
      return title ? title + ": " + otherMsg : otherMsg;
    }

    if (specific.length > 0) {
      const primary = formatSpecificBranchAnnotation(specific[0]);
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
      const sumMsg = String(summaryAnn.message || "")
        .replace(/\s+/g, " ")
        .trim();
      const listMatch = sumMsg.match(/^Not merged:\s*([^.]+)\./i);
      if (listMatch && listMatch[1]) {
        const names = listMatch[1].trim().split(/\s+/).map(formatCmsBranchLabel).filter(Boolean);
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
    const conclusion = typeof run.conclusion === "string" ? run.conclusion : "";
    if (
      !conclusion ||
      conclusion === "success" ||
      conclusion === "cancelled" ||
      conclusion === "skipped"
    ) {
      return false;
    }
    const ts = Date.parse(run.updated_at || run.created_at || "");
    if (!Number.isFinite(ts)) return false;
    const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
    return now - ts <= FAILED_RUN_WINDOW_MS;
  }

  function isSafeGitHubRunUrl(url, repo) {
    if (typeof url !== "string") return false;
    const cleanRepo = repo || DEFAULT_REPO;
    const prefix = "https://github.com/" + cleanRepo + "/actions/runs/";
    if (!url.startsWith(prefix)) return false;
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
    const base = String(apiBase || GITHUB_API_DEFAULT).replace(/\/+$/, "");
    const cleanRepo = repo || DEFAULT_REPO;
    const cleanEvent = eventType === EDIT_SAVED_EVENT ? EDIT_SAVED_EVENT : PUBLISH_NOW_EVENT;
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
    const h = typeof hash === "string" ? hash.trim() : "";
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
    const targets = document.querySelectorAll(
      'button, [role="menuitem"], [role="button"], dialog, [role="alertdialog"], [role="dialog"], dialog p, dialog div, [role="alertdialog"] p, [role="alertdialog"] div, [role="alertdialog"] a, [role="dialog"] p, [role="dialog"] div, label, header, h1, h2, h3, [id$="-error"], [role="alert"], span.label, span.truncated-text'
    );
    for (let i = 0; i < targets.length; i++) {
      const el = targets[i];
      const isNavChrome = Boolean(
        el.closest && el.closest('nav, [role="toolbar"], header, h1, h2')
      );
      const opts = { allowNav: isNavChrome };
      for (let n = el.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3 && n.textContent) {
          const updated = replaceJargonInText(n.textContent, opts);
          if (updated !== n.textContent) n.textContent = updated;
        }
      }
      const aria = el.getAttribute("aria-label");
      if (aria) {
        const updatedAria = replaceJargonInText(aria, opts);
        if (updatedAria !== aria) el.setAttribute("aria-label", updatedAria);
      }
      const title = el.getAttribute("title");
      if (title) {
        const updatedTitle = replaceJargonInText(title, opts);
        if (updatedTitle !== title) el.setAttribute("title", updatedTitle);
      }
    }
  }

  /* Top-level section labels (2-space "- name:" items under singletons: /
     collections:). Deeper fields are indented further, so they never match. */
  function loadLabels() {
    const link = document.querySelector('link[rel="cms-config-url"]');
    const url = (link && link.getAttribute("href")) || "config.yml";
    return fetch(url, { cache: "no-store" })
      .then((r) => {
        return r.ok ? r.text() : "";
      })
      .then((text) => {
        const re = /\n {2}- name: ([\w-]+)\n(?: {4}[^\n]*\n)*? {4}label: "?([^"\n]*?)"?\n/g;
        let m;
        while ((m = re.exec(text))) labels[m[1]] = m[2];
        const parsedRepo = parseRepoConfig(text);
        repoSlug = parsedRepo.repo;
      })
      .catch(() => {
        /* no labels: the header keeps Sveltia's wording */
      });
  }

  function loadJournalSwitch() {
    /* content.json sits beside the site, not beside the config, so resolve
       from the page origin -- /admin/ and the preview harness both work. */
    const url = new URL("/assets/data/content.json", location.href).toString();
    return fetch(url, { cache: "no-store" })
      .then((r) => {
        return r.ok ? r.json() : null;
      })
      .then((data) => {
        const site = data && data.site;
        journalEnabled = typeof site?.enableJournal === "boolean" ? site.enableJournal : null;
      })
      .catch(() => {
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
    const scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return 0;
    const enabled = typeof enabledOverride === "boolean" ? enabledOverride : journalEnabled;
    const label = labels.journal || "Journal";
    const options = scope.querySelectorAll(
      'div[role="treeitem"][data-label], button[role="option"][data-label]'
    );
    let matched = 0;
    for (let i = 0; i < options.length; i++) {
      const opt = options[i];
      const raw = opt.getAttribute("data-label");
      if (!raw || raw.replace(ISOLATE, "").trim() !== label) continue;
      const item = (typeof opt.closest === "function" && opt.closest(".option")) || opt;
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
    const m = /#\/collections\/_singletons\/entries\/([\w-]+)/.exec(location.hash);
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
    const h = typeof hash === "string" ? hash.trim() : "";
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
    [".fulfillment-link", ".admin-help-link"].forEach((selector) => {
      const link = document.querySelector(selector);
      if (!link) return;
      const state = resolveCmsViewState(location.hash);
      if (link.getAttribute("data-cms-view") !== state) {
        link.setAttribute("data-cms-view", state);
      }
    });
    const publishView = resolvePublishNowViewState(location.hash);
    const overlayDock = document.querySelector(".cms-overlay-dock");
    if (overlayDock && overlayDock.getAttribute("data-cms-view") !== publishView) {
      overlayDock.setAttribute("data-cms-view", publishView);
    }
    const publishControl = document.getElementById("publish-now-control");
    if (publishControl && publishControl.getAttribute("data-cms-view") !== publishView) {
      publishControl.setAttribute("data-cms-view", publishView);
    }
    const bannerStack = document.querySelector(".cms-banner-stack");
    if (bannerStack && bannerStack.getAttribute("data-cms-view") !== publishView) {
      bannerStack.setAttribute("data-cms-view", publishView);
    }
  }

  function computeKeyboardOffset(win) {
    const targetWin = win || (typeof window !== "undefined" ? window : null);
    if (!targetWin || !targetWin.visualViewport) return 0;
    const vv = targetWin.visualViewport;
    const scale = Number(vv.scale);
    if (Number.isFinite(scale) && scale > 1.05) return 0;
    const layoutHeight = Number(targetWin.innerHeight);
    const viewportHeight = Number(vv.height);
    const offsetTop = Number(vv.offsetTop) || 0;
    if (!Number.isFinite(layoutHeight) || !Number.isFinite(viewportHeight)) return 0;
    const inset = Math.round(layoutHeight - viewportHeight - offsetTop);
    return inset > 0 ? inset : 0;
  }

  function syncKeyboardOffset(win, doc) {
    const targetWin = win || (typeof window !== "undefined" ? window : null);
    const targetDoc = doc || (typeof document !== "undefined" ? document : null);
    const offset = computeKeyboardOffset(targetWin);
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
    const targetWin = win || (typeof window !== "undefined" ? window : null);
    const targetDoc = doc || (typeof document !== "undefined" ? document : null);
    syncKeyboardOffset(targetWin, targetDoc);
    if (
      !targetWin ||
      !targetWin.visualViewport ||
      typeof targetWin.visualViewport.addEventListener !== "function"
    ) {
      return null;
    }
    const vv = targetWin.visualViewport;
    const onViewportChange = () => {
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
  const publishState = {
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
    let store = storage;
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
    let store = storage;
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
    for (let i = 0; i < publishState.postSaveTimers.length; i++) {
      clearTimeout(publishState.postSaveTimers[i]);
    }
    publishState.postSaveTimers = [];
  }

  function clearStaleSveltiaSession(storage) {
    return adminSession ? adminSession.clearStaleSveltiaSession(storage) : false;
  }

  function enterExpiredSessionMode(token, options) {
    const opts = options || {};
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
    const wrap = document.getElementById("publish-now-control");
    const btn = document.getElementById("publish-now-btn");
    const labelEl = document.getElementById("publish-now-label");
    const badgeEl = document.getElementById("publish-now-badge");
    const statusEl = document.getElementById("publish-now-status");
    if (!wrap || !btn || !labelEl || !badgeEl || !statusEl) return;

    const token = readSveltiaToken();
    if ((!token && publishState.mode !== "expired") || publishState.mode === "idle") {
      wrap.hidden = true;
      statusEl.hidden = true;
      statusEl.textContent = "";
      return;
    }

    wrap.hidden = false;
    btn.setAttribute("data-state", publishState.mode);

    const count = publishState.pendingCount;
    const editWord = count === 1 ? "saved edit" : "saved edits";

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
        "Waiting 3 min to batch saved edits — tap Publish Now to skip the wait and publish immediately."
      );
    } else if (publishState.mode === "publishing") {
      btn.disabled = true;
      const activeCount = count > 0 ? count : publishState.dispatchedCount;
      const activeWord = activeCount === 1 ? "edit" : "edits";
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
          " waiting — tap to publish to yallternativeliving.com right now instead of waiting for auto-batch."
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
        const link = document.createElement("a");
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
    const delay =
      publishState.mode === "publishing" ||
      publishState.mode === "dispatching" ||
      publishState.mode === "waiting"
        ? ACTIVE_POLL_MS
        : IDLE_POLL_MS;
    publishState.pollTimer = setTimeout(() => {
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
    const delays = [1200, 3500, 7500];
    for (let i = 0; i < delays.length; i++) {
      const id = setTimeout(() => {
        refreshPublishStatus();
      }, delays[i]);
      publishState.postSaveTimers.push(id);
    }
  }

  function triggerAutoBatchDispatch(keepalive) {
    clearAutoDispatchTimer();
    if (typeof window === "undefined" || !canUseGitHubApi(window)) return Promise.resolve(false);
    const token = readSveltiaToken();
    if (!token) return Promise.resolve(false);
    const fp = publishState.pendingFingerprint;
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
    const req = buildDispatchRequest(
      resolveGitHubApiBase(window),
      repoSlug,
      token,
      EDIT_SAVED_EVENT
    );
    if (keepalive) {
      req.init.keepalive = true;
    }
    return fetch(req.url, req.init)
      .then((res) => {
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
      .catch(() => {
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
    publishState.autoDispatchTimer = setTimeout(() => {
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
    }).then((res) => {
      if (!res.ok) return { ok: false, status: res.status, data: null };
      return res
        .json()
        .then((data) => {
          return { ok: true, status: res.status, data };
        })
        .catch(() => {
          return { ok: false, status: res.status, data: null };
        });
    });
  }

  function fetchRunJobs(apiBase, repo, runId, token) {
    if (!runId) return Promise.resolve([]);
    const jobsUrl =
      apiBase + "/repos/" + repo + "/actions/runs/" + encodeURIComponent(String(runId)) + "/jobs";
    return githubGetJson(jobsUrl, token)
      .then((res) => {
        return res.ok && res.data && Array.isArray(res.data.jobs) ? res.data.jobs : [];
      })
      .catch(() => {
        return [];
      });
  }

  function fetchRunFailureMessage(apiBase, repo, runId, token) {
    if (!runId) return Promise.resolve("");
    if (publishState.failedRunId === runId && publishState.failedAnnotationMessage) {
      return Promise.resolve(publishState.failedAnnotationMessage);
    }
    return fetchRunJobs(apiBase, repo, runId, token)
      .then((jobs) => {
        if (!jobs.length) return "";
        let targetJobs = jobs.filter((j) => {
          return j && j.conclusion === "failure";
        });
        if (!targetJobs.length) targetJobs = jobs;
        const requests = targetJobs.slice(0, 3).map((job) => {
          const annUrl =
            apiBase +
            "/repos/" +
            repo +
            "/check-runs/" +
            encodeURIComponent(String(job.id)) +
            "/annotations";
          return githubGetJson(annUrl, token)
            .then((res) => {
              return res.ok && Array.isArray(res.data) ? res.data : [];
            })
            .catch(() => {
              return [];
            });
        });
        return Promise.all(requests).then((lists) => {
          let combined = [];
          for (let i = 0; i < lists.length; i++) {
            combined = combined.concat(lists[i]);
          }
          const parsed = parsePublishAnnotations(combined);
          if (parsed) {
            publishState.failedRunId = runId;
            publishState.failedAnnotationMessage = parsed;
          }
          return parsed;
        });
      })
      .catch(() => {
        return "";
      });
  }

  function refreshPublishStatus() {
    if (typeof window === "undefined" || !canUseGitHubApi(window)) return Promise.resolve();
    const token = readSveltiaToken();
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
    const seq = ++publishState.pollSeq;
    const apiBase = resolveGitHubApiBase(window);
    const refsUrl = apiBase + "/repos/" + repoSlug + "/git/matching-refs/heads/cms/";
    const runsUrl =
      apiBase +
      "/repos/" +
      repoSlug +
      "/actions/workflows/" +
      encodeURIComponent(PUBLISH_WORKFLOW_FILE) +
      "/runs?per_page=3";

    return Promise.all([githubGetJson(refsUrl, token), githubGetJson(runsUrl, token)])
      .then((results) => {
        if (seq !== publishState.pollSeq) return;
        const refsRes = results[0];
        const runsRes = results[1];
        if (!refsRes.ok || runsRes.status === 401) {
          if (refsRes.status === 401 || runsRes.status === 401) {
            enterExpiredSessionMode(token);
          }
          return;
        }
        const summary = summarizePendingRefs(refsRes.data);
        const fp = fingerprintPendingRefs(refsRes.data);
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

        const runs =
          runsRes.ok && runsRes.data && Array.isArray(runsRes.data.workflow_runs)
            ? runsRes.data.workflow_runs
            : [];
        let activeRun = null;
        let recentFinishedRun = null;
        let latestCompletedRun = null;
        for (let i = 0; i < runs.length; i++) {
          const run = runs[i];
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
          return fetchRunJobs(apiBase, repoSlug, activeRun.id, token).then((jobs) => {
            if (seq !== publishState.pollSeq) return;
            const activeMode = classifyActiveRunMode(jobs, publishState.mode, activeRun);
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
            loadValidationContext().catch(() => {});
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
            publishState.successTimer = setTimeout(() => {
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
              (annotationMsg) => {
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
          const isFreshSave = Boolean(
            publishState.saveTriggered && fp && fp !== readLastAutoDispatchedFp()
          );
          if (!publishState.saveTriggered && isBlockingFailedRun(latestCompletedRun)) {
            return fetchRunFailureMessage(apiBase, repoSlug, latestCompletedRun.id, token).then(
              (annotationMsg) => {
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
      .catch(() => {
        /* Network blip: leave existing UI intact and retry on next poll */
      })
      .then(() => {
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
    const token = readSveltiaToken();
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

    const req = buildDispatchRequest(
      resolveGitHubApiBase(window),
      repoSlug,
      token,
      PUBLISH_NOW_EVENT
    );
    return fetch(req.url, req.init)
      .then((res) => {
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
      .catch(() => {
        publishState.mode = "error";
        publishState.statusMessage = classifyPublishError(0);
        publishState.statusTone = "error";
        renderPublishControl();
        return false;
      });
  }

  function isEditorSaveAction(target) {
    if (!target || typeof target.closest !== "function") return false;
    const clicked = target.closest('button, [role="menuitem"]');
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
    const text = (clicked.textContent || "").replace(ISOLATE, "").replace(/\s+/g, " ").trim();
    const role = typeof clicked.getAttribute === "function" ? clicked.getAttribute("role") : "";
    const isMenuItem =
      role === "menuitem" || Boolean(clicked.closest && clicked.closest('[role="menuitem"]'));
    if (isMenuItem) {
      return /^Save(?:\s|$)/i.test(text);
    }
    return text === "Save";
  }

  function initPublishNow() {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const btn = document.getElementById("publish-now-btn");
    if (!btn) return;
    btn.addEventListener("click", () => {
      triggerImmediatePublish();
    });
    document.addEventListener("click", (ev) => {
      if (isEditorSaveAction(ev && ev.target)) {
        publishState.saveTriggered = true;
        schedulePostSaveRefresh();
      }
    });
    document.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && String(ev.key || "").toLowerCase() === "s") {
        if (isEntryEditorRoute()) {
          publishState.saveTriggered = true;
          schedulePostSaveRefresh();
        }
      }
    });
    window.addEventListener("storage", (ev) => {
      const userStorageKey = adminSession && adminSession.USER_STORAGE_KEY;
      if (!ev || ev.key === null || (userStorageKey && ev.key === userStorageKey)) {
        refreshPublishStatus();
      }
    });
    if (adminSession) {
      adminSession.onSessionExpired(
        (ev) => {
          const detail = ev && ev.detail ? ev.detail : {};
          enterExpiredSessionMode(detail.token || readSveltiaToken() || "", { fromEvent: true });
        },
        null,
        "cms-labels"
      );
    }
    window.addEventListener("hashchange", () => {
      const view = resolvePublishNowViewState(location.hash);
      if (view !== "editor") {
        refreshPublishStatus();
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        if (publishState.autoDispatchTimer) {
          triggerAutoBatchDispatch(true);
        }
      } else if (document.visibilityState === "visible") {
        refreshPublishStatus();
      }
    });
    window.addEventListener("pagehide", () => {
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
  const SAVE_AND_LEAVE_TIMEOUT_MS = 15000;
  let bypassUnsavedGuard = false;
  let bypassHashNavActive = false;
  let bypassHashNavTimer = null;
  let suppressNextHashChange = false;
  let suppressHashChangeTimer = null;
  let postSaveListenerRegistered = false;
  let pendingExit = null;
  let pendingSaveAndLeave = null;
  let trackedEditorHash = "";
  let trackedEditorDirty = false;
  let newEntryUserEdited = false;
  let unsavedGuardTriggerEl = null;

  function getCurrentRouteHash() {
    return typeof location !== "undefined" && typeof location.hash === "string"
      ? location.hash.trim()
      : "";
  }

  function isEntryEditorRoute(hash) {
    const h = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
    return /^#\/collections\/.+\/(?:entries\/.+|new)(?:$|\?)/.test(h);
  }

  function isNewEntryEditorRoute(hash) {
    const h = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
    return /^#\/collections\/[^/?#]+\/new(?:$|\?)/.test(h);
  }

  function recordNewEntryUserEdit(hash) {
    const routeHash = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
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
    const el = resolveElementTarget(target);
    if (!el || typeof el.closest !== "function") return false;
    if (isIgnoredGuardChrome(el)) return false;

    const interactiveControl = el.closest(
      '[role="switch"], [role="checkbox"], [role="radio"], [role="option"]'
    );
    if (interactiveControl) {
      const controlToolbar =
        typeof interactiveControl.closest === "function"
          ? interactiveControl.closest('[role="toolbar"]')
          : null;
      if (
        typeof controlToolbar?.querySelector === "function" &&
        controlToolbar.querySelector('button[aria-label="Cancel Editing"]')
      ) {
        return false;
      }
      return true;
    }

    const btn = el.closest("button");
    if (!btn) return false;
    if (btn.id === "unsaved-guard-save" || btn.id === "publish-now-btn") return false;
    const ariaLabel =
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
    const btnText = (btn.textContent || "").replace(ISOLATE, "").trim();
    if (btnText === "Save") return false;
    if (
      typeof btn.closest === "function" &&
      btn.closest('[role="toolbar"][aria-label="Global"], [role="toolbar"][aria-label="Secondary"]')
    ) {
      return false;
    }
    const toolbar = typeof btn.closest === "function" ? btn.closest('[role="toolbar"]') : null;
    if (
      typeof toolbar?.querySelector === "function" &&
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
    const scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return null;
    const buttons = scope.querySelectorAll("button");
    for (let i = 0; i < buttons.length; i++) {
      const btn = buttons[i];
      if (btn.id === "unsaved-guard-save" || btn.id === "publish-now-btn") continue;
      if (btn.closest && btn.closest("#unsaved-guard-dialog, #fulfillment-workspace")) continue;
      const text = (btn.textContent || "").replace(ISOLATE, "").trim();
      if (text !== "Save") continue;
      return btn;
    }
    return null;
  }

  function findEditorBackButton(root) {
    const scope = root || (typeof document !== "undefined" ? document : null);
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
    const routeHash = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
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
      bypassHashNavTimer = setTimeout(() => {
        bypassHashNavTimer = null;
        bypassHashNavActive = false;
        if (holdUnsavedGuard) {
          bypassUnsavedGuard = false;
        }
      }, 50);
    }
  }

  function syncTrackedEditorState(hash, root) {
    const currentHash = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
    if (isEntryEditorRoute(currentHash)) {
      if (trackedEditorHash && trackedEditorHash !== currentHash) {
        newEntryUserEdited = false;
      }
      trackedEditorHash = currentHash;
      const saveBtn = findEditorSaveButton(root);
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
    const destination = typeof nextHash === "string" ? nextHash.trim() : getCurrentRouteHash();
    if (!trackedEditorHash || !isEntryEditorRoute(trackedEditorHash)) return false;
    if (destination === trackedEditorHash) return false;
    if (isNewEntryEditorRoute(trackedEditorHash) && !newEntryUserEdited) return false;
    const saveBtn = findEditorSaveButton(root);
    if (saveBtn) {
      return isSaveButtonDirty(saveBtn);
    }
    return trackedEditorDirty;
  }

  function executePendingExit(target, options) {
    const opts = options || {};
    const normalized = normalizePendingExit(target, opts.root);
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

    const targetBack = normalized.button || findEditorBackButton(opts.root);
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
    const opts = options || {};
    const state = pendingSaveAndLeave;
    const activeHash =
      typeof opts.currentHash === "string" ? opts.currentHash.trim() : getCurrentRouteHash();
    if (state.editorHash && activeHash && activeHash !== state.editorHash) {
      clearPendingSaveAndLeave();
      pendingExit = null;
      return false;
    }
    return executePendingExit(state.exit, opts);
  }

  function armPendingSaveAndLeave(exitTarget, editorHash, editorSave, options) {
    const opts = options || {};
    clearPendingSaveAndLeave();
    const normalizedExit = normalizePendingExit(exitTarget, opts.root);
    const routeHash = typeof editorHash === "string" ? editorHash.trim() : getCurrentRouteHash();
    const state = {
      exit: normalizedExit,
      editorHash: routeHash,
      timerId: null,
      observer: null
    };
    pendingSaveAndLeave = state;

    const timeoutMs =
      typeof opts.timeoutMs === "number" && opts.timeoutMs > 0
        ? opts.timeoutMs
        : SAVE_AND_LEAVE_TIMEOUT_MS;
    if (typeof setTimeout === "function") {
      state.timerId = setTimeout(() => {
        if (pendingSaveAndLeave === state) {
          clearPendingSaveAndLeave();
        }
      }, timeoutMs);
    }

    const useCmsPostSave =
      typeof opts.hasCmsPostSave === "boolean" ? opts.hasCmsPostSave : postSaveListenerRegistered;
    const ObserverCtor =
      opts.MutationObserver || (typeof MutationObserver !== "undefined" ? MutationObserver : null);
    if (!useCmsPostSave && editorSave && ObserverCtor) {
      const observer = new ObserverCtor(() => {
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
      bypassUnsavedGuard,
      bypassHashNavActive,
      postSaveListenerRegistered,
      pendingExit,
      pendingSaveAndLeave,
      trackedEditorHash,
      trackedEditorDirty,
      newEntryUserEdited,
      unsavedGuardTriggerEl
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
      const rect = el.getBoundingClientRect();
      if (rect && rect.width === 0 && rect.height === 0) return false;
    }
    return true;
  }

  function restoreUnsavedGuardFocus() {
    const target = unsavedGuardTriggerEl;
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
    const shouldRestore = !(options && options.restoreFocus === false);
    if (!shouldRestore) {
      unsavedGuardTriggerEl = null;
    }
    if (typeof document === "undefined") return;
    const dlg = document.getElementById("unsaved-guard-dialog");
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
    const dlg = document.getElementById("unsaved-guard-dialog");
    if (!dlg) return false;
    if (!dlg.open) {
      const active = document.activeElement;
      const insideDialog = active && typeof dlg.contains === "function" && dlg.contains(active);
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
    const saveAction = document.getElementById("unsaved-guard-save");
    if (typeof saveAction?.focus === "function") saveAction.focus();
    return true;
  }

  function initUnsavedGuard() {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const dlg = document.getElementById("unsaved-guard-dialog");
    const saveAction = document.getElementById("unsaved-guard-save");
    const stayAction = document.getElementById("unsaved-guard-stay");
    const leaveAction = document.getElementById("unsaved-guard-leave");
    if (!dlg || !saveAction || !stayAction || !leaveAction) return;

    syncTrackedEditorState();

    let triggeringSaveAndLeave = false;
    saveAction.addEventListener("click", () => {
      const exitTarget = pendingExit || normalizePendingExit(findEditorBackButton());
      const currentHash = getCurrentRouteHash();
      closeUnsavedGuardDialog({ restoreFocus: false });
      const editorSave = findEditorSaveButton();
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

    stayAction.addEventListener("click", () => {
      closeUnsavedGuardDialog();
      clearPendingSaveAndLeave();
      pendingExit = null;
    });

    dlg.addEventListener("cancel", () => {
      clearPendingSaveAndLeave();
      pendingExit = null;
    });

    dlg.addEventListener("close", () => {
      restoreUnsavedGuardFocus();
    });

    leaveAction.addEventListener("click", () => {
      const targetExit = pendingExit || normalizePendingExit(findEditorBackButton());
      closeUnsavedGuardDialog({ restoreFocus: false });
      executePendingExit(targetExit);
    });

    function onEditorActivity(ev) {
      const target = resolveElementTarget(ev && ev.target);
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
      (ev) => {
        if (triggeringSaveAndLeave) return;
        const target = ev && ev.target;
        if (isNewEntryEditorRoute() && isNewEntryEditClickTarget(target)) {
          recordNewEntryUserEdit();
          if (pendingSaveAndLeave) {
            clearPendingSaveAndLeave();
          }
          syncTrackedEditorState();
        }
        if (!pendingSaveAndLeave) return;
        const btn = typeof target?.closest === "function" ? target.closest("button") : null;
        if (!btn || (typeof btn.closest === "function" && btn.closest("#unsaved-guard-dialog"))) {
          return;
        }
        const editorSave = findEditorSaveButton();
        if (editorSave && (btn === editorSave || editorSave.contains(btn))) {
          clearPendingSaveAndLeave();
          pendingExit = null;
        }
      },
      true
    );
    document.addEventListener(
      "keydown",
      (ev) => {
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

      const destinationHash = getCurrentRouteHash();

      if (shouldInterceptHashNavigation(destinationHash)) {
        const editorHashToRestore = trackedEditorHash;
        if (typeof ev.preventDefault === "function") ev.preventDefault();
        if (typeof ev.stopPropagation === "function") ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        if (ev.type === "popstate") {
          suppressNextHashChange = true;
          if (suppressHashChangeTimer !== null && typeof clearTimeout === "function") {
            clearTimeout(suppressHashChangeTimer);
          }
          if (typeof setTimeout === "function") {
            suppressHashChangeTimer = setTimeout(() => {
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
      (ev) => {
        if (bypassUnsavedGuard) return;
        const target = ev.target;
        const backBtn =
          typeof target?.closest === "function"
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
      (ev) => {
        if (bypassUnsavedGuard || ev.key !== "Escape") return;
        if (!hasUnsavedEditorChanges()) return;
        const openOverlay = document.querySelector(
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

    window.addEventListener("beforeunload", (ev) => {
      if (bypassUnsavedGuard || !hasUnsavedEditorChanges()) return;
      ev.preventDefault();
      ev.returnValue = "";
    });
  }

  function isProductEditorRoute(hash) {
    const h =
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
    const scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return "";

    const deltaInputs = [];
    const labelInputs = [];
    const stockInputs = [];
    const seenDelta = [];
    const seenLabel = [];
    const seenStock = [];

    function pushUnique(arr, seen, el) {
      if (!el || seen.includes(el)) return;
      if (el.closest && el.closest("#fulfillment-workspace, #unsaved-guard-dialog")) return;
      seen.push(el);
      arr.push(el);
    }

    const keyedDeltas = scope.querySelectorAll(
      '[data-key-path*="variants.options."][data-key-path$=".priceDelta"] input'
    );
    for (let i = 0; i < keyedDeltas.length; i++) {
      pushUnique(deltaInputs, seenDelta, keyedDeltas[i]);
    }
    const keyedLabels = scope.querySelectorAll(
      '[data-key-path*="variants.options."][data-key-path$=".label"] input'
    );
    for (let j = 0; j < keyedLabels.length; j++) {
      pushUnique(labelInputs, seenLabel, keyedLabels[j]);
    }

    const keyedStocks = scope.querySelectorAll(
      '[data-key-path*="variants.options."][data-key-path$=".stock"] input'
    );
    for (let q = 0; q < keyedStocks.length; q++) {
      pushUnique(stockInputs, seenStock, keyedStocks[q]);
    }

    const needFallbackDelta = !deltaInputs.length;
    const needFallbackLabel = !labelInputs.length;
    const needFallbackStock = !stockInputs.length;
    if (needFallbackDelta || needFallbackLabel || needFallbackStock) {
      const sections = scope.querySelectorAll('section, [role="group"], .field');
      for (let s = 0; s < sections.length; s++) {
        const sec = sections[s];
        if (!sec || (sec.closest && sec.closest("#fulfillment-workspace, #unsaved-guard-dialog"))) {
          continue;
        }
        const titleEl =
          sec.querySelector && (sec.querySelector("h4, label") || sec.querySelector("header"));
        const labelText = titleEl
          ? (titleEl.textContent || "")
              .replace(ISOLATE, "")
              .replace(/\s*(?:\*|Required)\s*$/i, "")
              .trim()
          : "";
        if (needFallbackDelta && labelText === "Price difference") {
          const numInput = sec.querySelector && sec.querySelector('input[type="number"], input');
          pushUnique(deltaInputs, seenDelta, numInput);
        } else if (needFallbackLabel && labelText === "Option name") {
          const txtInput = sec.querySelector && sec.querySelector('input[type="text"], input');
          pushUnique(labelInputs, seenLabel, txtInput);
        } else if (needFallbackStock && labelText === "Stock count for this option") {
          const stockInput = sec.querySelector && sec.querySelector('input[type="number"], input');
          pushUnique(stockInputs, seenStock, stockInput);
        }
      }
    }

    for (let k = 0; k < labelInputs.length; k++) {
      const optName = String(labelInputs[k].value || "");
      if (/[[\]|]/.test(optName)) {
        return "Variants check: Option names can't contain [ ] or | — those characters break the cart.";
      }
    }

    if (deltaInputs.length > 0) {
      let hasZero = false;
      for (let d = 0; d < deltaInputs.length; d++) {
        const raw = String(deltaInputs[d].value == null ? "" : deltaInputs[d].value).trim();
        const num = raw === "" ? 0 : Number(raw);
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
      let filled = 0;
      for (let n = 0; n < stockInputs.length; n++) {
        const stockRaw = stockInputs[n].value;
        if (String(stockRaw ?? "").trim() !== "") filled++;
      }
      if (filled > 0 && filled < stockInputs.length) {
        return "Variants check: Give every option its own Stock count, or leave them all blank. A count on only some options can't publish.";
      }
    }

    return "";
  }

  const CLAIMS_SCAN_DEBOUNCE_MS = 180;
  let claimsScanTimer = null;
  const claimsBannerState = {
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

  const PRESCRIPTION_BLOCK_RE = /prescription/i;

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
    return keyPath === "search.extraSynonyms" || keyPath.startsWith("search.extraSynonyms.");
  }

  function findSearchQueryPolicyBlockingTerms(text, keyPath) {
    if (!text || typeof text !== "string" || !isSearchExtraSynonymsKeyPath(keyPath)) return [];
    const policy = getSearchQueryPolicy();
    if (!policy) return [];
    const matchBest =
      typeof policy.bestHit === "function"
        ? policy.bestHit
        : typeof policy.firstHit === "function"
          ? policy.firstHit
          : null;
    if (!matchBest) return [];
    const medicalTerms = Array.isArray(policy.MEDICAL_QUERY_TERMS)
      ? policy.MEDICAL_QUERY_TERMS
      : null;
    const substantiationTerms = Array.isArray(policy.QUERY_SIDE_SUBSTANTIATION_WORDS)
      ? policy.QUERY_SIDE_SUBSTANTIATION_WORDS
      : Array.isArray(policy.SUBSTANTIATION_WORDS)
        ? policy.SUBSTANTIATION_WORDS
        : null;
    const normalizedSpace = text.replace(/[_.-]+/g, " ");
    const normalizedCompact = text.replace(/[-.]+/g, "");
    const candidates = [text];
    if (!candidates.includes(normalizedSpace)) candidates.push(normalizedSpace);
    if (!candidates.includes(normalizedCompact)) candidates.push(normalizedCompact);
    const hits = [];
    function collectFrom(list) {
      if (!list) return;
      for (let i = 0; i < candidates.length; i++) {
        const hit = matchBest(candidates[i], list);
        if (hit && hit.term && !hits.includes(hit.term)) {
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
    const rules = getCopyClaimsRules();
    if (!rules || typeof rules.findLiveClaimMatches !== "function") return [];
    return rules.findLiveClaimMatches(text);
  }

  const NON_COPY_CONTAINER_SELECTOR =
    '#fulfillment-workspace, #unsaved-guard-dialog, .cms-banner-stack, dialog, [role="dialog"], [role="alertdialog"], [role="search"]';

  const NON_COPY_INPUT_TYPES = {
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

  const NON_COPY_KEY_LEAF_RE =
    /^(?:id|slug|sku|skus|squareSku|squareSkus|mpn|url|href|link|image|images|photo|photos|video|videos|src|path|file|icon|email|handle|code|color|hex|date|startDate|endDate|publishedAt|time|month|year|price|originalPrice|priceDelta|stock|rating|count|step|order|weight|sortOrder|priority|hash|checksum|key)$|(?:Id|Slug|Url|URL|Href|Link|Image|Photo|Src|Path|File|Email|Sku|SKU|Color|Hex|Hash|Checksum)$/;

  const COPY_KEY_ALLOW_RE = /(?:Alt|estimatedBatchDate)$/;

  function extractKeyPath(el) {
    if (!el) return "";
    if (typeof el.getAttribute === "function") {
      const direct = el.getAttribute("data-key-path");
      if (direct) return String(direct).trim();
    }
    if (typeof el.closest === "function") {
      const carrier = el.closest("[data-key-path]");
      if (typeof carrier?.getAttribute === "function") {
        return String(carrier.getAttribute("data-key-path") || "").trim();
      }
    }
    return "";
  }

  function isNonCopyKeyPath(keyPath) {
    if (!keyPath || typeof keyPath !== "string") return false;
    if (isSearchExtraSynonymsKeyPath(keyPath)) return false;
    const parts = keyPath.split(".").filter((part) => {
      return part !== "" && !/^\d+$/.test(part);
    });
    if (!parts.length) return false;
    const leaf = parts[parts.length - 1];
    if (COPY_KEY_ALLOW_RE.test(leaf)) return false;
    if (NON_COPY_KEY_LEAF_RE.test(leaf)) return true;
    for (let i = 0; i < parts.length - 1; i++) {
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
        const style = window.getComputedStyle(el);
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

    const tag = el.tagName ? String(el.tagName).toUpperCase() : "";
    const role =
      typeof el.getAttribute === "function"
        ? String(el.getAttribute("role") || "").toLowerCase()
        : "";
    if (role === "combobox" || role === "searchbox" || role === "spinbutton") {
      return true;
    }

    if (tag === "INPUT") {
      const inputType =
        (typeof el.getAttribute === "function" ? el.getAttribute("type") : null) || el.type || "";
      const normalizedType = String(inputType).toLowerCase().trim();
      if (normalizedType && NON_COPY_INPUT_TYPES[normalizedType]) {
        return true;
      }
    }

    const resolvedKeyPath = typeof keyPath === "string" ? keyPath : extractKeyPath(el);
    if (resolvedKeyPath && isNonCopyKeyPath(resolvedKeyPath)) {
      return true;
    }

    return false;
  }

  function readControlText(el) {
    if (!el) return "";
    const tag = el.tagName ? String(el.tagName).toUpperCase() : "";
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
    const parts = keyPath.split(".").filter((part) => {
      return part !== "" && !/^\d+$/.test(part);
    });
    if (!parts.length) return "";
    const leaf = parts[parts.length - 1];
    const spaced = leaf
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .trim();
    if (!spaced) return "";
    return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
  }

  const GENERIC_CONTROL_LABEL_RE =
    /^(?:text\s*editor|rich\s*text\s*editor|markdown\s*editor|editor)$/i;

  function resolveControlLabel(el, scope) {
    if (!el) return "";
    const root = scope || (typeof document !== "undefined" ? document : null);

    if (typeof el.getAttribute === "function") {
      const ariaLabel = cleanFieldLabel(el.getAttribute("aria-label") || "");
      if (ariaLabel && !GENERIC_CONTROL_LABEL_RE.test(ariaLabel)) {
        return ariaLabel;
      }
      const labelledBy = el.getAttribute("aria-labelledby");
      if (labelledBy && root && typeof root.getElementById === "function") {
        const ids = String(labelledBy).trim().split(/\s+/);
        const parts = [];
        for (let i = 0; i < ids.length; i++) {
          const ref = root.getElementById(ids[i]);
          const refText = ref ? cleanFieldLabel(ref.textContent || "") : "";
          if (refText) parts.push(refText);
        }
        if (parts.length) return parts.join(" ");
      }
      const id = el.id || el.getAttribute("id");
      if (id && root && typeof root.querySelector === "function") {
        const escapedId = String(id).replace(/["\\]/g, "\\$&");
        const explicitLabel = root.querySelector('label[for="' + escapedId + '"]');
        const explicitText = explicitLabel ? cleanFieldLabel(explicitLabel.textContent || "") : "";
        if (explicitText) return explicitText;
      }
    }

    if (typeof el.closest === "function") {
      const container =
        el.closest("[data-key-path]") || el.closest('section, [role="group"], .field');
      if (typeof container?.querySelector === "function") {
        const titleEl = container.querySelector("h4, label") || container.querySelector("header");
        const titleText = titleEl ? cleanFieldLabel(titleEl.textContent || "") : "";
        if (titleText) return titleText;
      }
    }

    const keyPath = extractKeyPath(el);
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
    const scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return null;
    const rules = getCopyClaimsRules();
    const looksLikeCopy =
      typeof rules?.looksLikeCopy === "function"
        ? rules.looksLikeCopy
        : (v) => {
            return String(v || "").trim().length >= 2;
          };

    const fields = [];
    const seen = [];
    function pushField(el) {
      if (!el || seen.includes(el)) return;
      if (
        el.parentElement &&
        typeof el.parentElement.closest === "function" &&
        el.parentElement.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]')
      ) {
        return;
      }
      const keyPath = extractKeyPath(el);
      if (isNonCopyControl(el, keyPath)) return;
      seen.push(el);
      fields.push(el);
    }

    const controls = scope.querySelectorAll(
      'input, textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]'
    );
    for (let i = 0; i < controls.length; i++) {
      pushField(controls[i]);
    }

    if (!fields.length) {
      const legacyKeyed = scope.querySelectorAll(
        '[data-key-path="name"] input, [data-key-path="blurb"] textarea, [data-key-path="blurb"] input'
      );
      for (let k = 0; k < legacyKeyed.length; k++) {
        pushField(legacyKeyed[k]);
      }
    }

    const blockingHits = [];
    const advisoryHits = [];
    const blockingFieldLabels = [];
    const fieldLabels = [];
    function pushUniqueTerm(list, term) {
      const lower = String(term || "").toLowerCase();
      if (!lower) return;
      for (let u = 0; u < list.length; u++) {
        if (String(list[u]).toLowerCase() === lower) return;
      }
      list.push(term);
    }

    for (let f = 0; f < fields.length; f++) {
      const control = fields[f];
      const val = readControlText(control);
      if (!val || typeof val !== "string" || !val.trim()) continue;
      const keyPath = extractKeyPath(control);
      const isExtraSynonym = isSearchExtraSynonymsKeyPath(keyPath);
      const policyBlocking = isExtraSynonym ? findSearchQueryPolicyBlockingTerms(val, keyPath) : [];
      const matched = looksLikeCopy(val) ? findClaimTermsInText(val) : [];
      // Match validatePrescriptionCopy(), which skips content.search.extraSynonyms
      // so live blocking parity matches validateSearchExtraSynonyms() exactly.
      const hasPrescription = !isExtraSynonym && PRESCRIPTION_BLOCK_RE.test(val);
      if (!policyBlocking.length && !matched.length && !hasPrescription) continue;

      let fieldHadBlocking = policyBlocking.length > 0 || hasPrescription;
      let fieldHadPrescriptionHit = false;
      for (let p = 0; p < policyBlocking.length; p++) {
        pushUniqueTerm(blockingHits, policyBlocking[p]);
        if (PRESCRIPTION_BLOCK_RE.test(policyBlocking[p])) {
          fieldHadPrescriptionHit = true;
        }
      }
      for (let m = 0; m < matched.length; m++) {
        const term = matched[m];
        const isTermBlocking = isExtraSynonym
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
        const rxMatch = val.match(PRESCRIPTION_BLOCK_RE);
        if (rxMatch && rxMatch[0]) {
          pushUniqueTerm(blockingHits, rxMatch[0]);
        }
      }

      const label = resolveControlLabel(control, scope);
      if (label && !fieldLabels.includes(label)) {
        fieldLabels.push(label);
      }
      if (fieldHadBlocking && label && !blockingFieldLabels.includes(label)) {
        blockingFieldLabels.push(label);
      }
    }

    const hasBlocking = blockingHits.length > 0;
    const activeHits = hasBlocking ? blockingHits : advisoryHits;
    if (!activeHits.length) return null;

    const activeFieldLabels = hasBlocking ? blockingFieldLabels : fieldLabels;
    const shownTerms = activeHits.slice(0, 4).map((t) => {
      return '"' + t + '"';
    });
    const moreTerms = activeHits.length > 4 ? " (+ " + (activeHits.length - 4) + " more)" : "";

    let fieldClause = "";
    if (activeFieldLabels.length) {
      const shownFields = activeFieldLabels.slice(0, 4);
      const moreFields =
        activeFieldLabels.length > 4 ? " (+ " + (activeFieldLabels.length - 4) + " more)" : "";
      fieldClause = " in " + shownFields.join(", ") + moreFields;
    }

    const message = hasBlocking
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
      message,
      hasBlocking,
      blockingHits,
      advisoryHits,
      fieldLabels: activeFieldLabels
    };
  }

  function inspectEditorClaimInputs(root, hash) {
    const analysis = analyzeEditorClaimInputs(root, hash);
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
      const classes = banner.className.split(/\s+/).filter((c) => {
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
    const scope = root || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.getElementById !== "function") return;
    const banner = scope.getElementById("cms-claims-banner");
    if (!banner) return;
    const route = typeof hash === "string" ? hash.trim() : getCurrentRouteHash();
    if (claimsBannerState.dismissedRoute && claimsBannerState.dismissedRoute !== route) {
      claimsBannerState.dismissedWarning = "";
      claimsBannerState.dismissedRoute = "";
      claimsBannerState.returnFocusEl = null;
    }
    const analysis = analyzeEditorClaimInputs(scope, hash);
    const warning = analysis ? analysis.message : "";
    const isBlocking = Boolean(analysis && analysis.hasBlocking);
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

    const canBuildDom =
      typeof scope.createElement === "function" && typeof banner.appendChild === "function";
    if (canBuildDom) {
      const hasRenderedChildren =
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
        const header = scope.createElement("div");
        header.className = "cms-error-card__header";

        const textEl = scope.createElement("p");
        textEl.className = "cms-claims-banner__text";
        textEl.textContent = warning;
        header.appendChild(textEl);

        const dismissBtn = scope.createElement("button");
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
          dismissBtn.addEventListener("focus", (ev) => {
            const related = ev && ev.relatedTarget ? ev.relatedTarget : null;
            const doc = resolveBannerDocument(banner, scope);
            if (isRestorableFocusTarget(related, banner, doc)) {
              claimsBannerState.returnFocusEl = related;
            }
          });
          dismissBtn.addEventListener("click", () => {
            const returnTarget = claimsBannerState.returnFocusEl;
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
    const wait = typeof delayMs === "number" && delayMs >= 0 ? delayMs : CLAIMS_SCAN_DEBOUNCE_MS;
    claimsScanTimer = setTimeout(() => {
      claimsScanTimer = null;
      syncClaimsWarningBanner(root, hash);
    }, wait);
  }

  const preSaveBannerState = {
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
      const isIndexed = typeof value.size === "number" && typeof value.push === "function";
      if (isIndexed) {
        const list = [];
        value.forEach((v) => {
          list.push(toPlainValue(v));
        });
        return list;
      }
      const obj = {};
      value.forEach((v, k) => {
        obj[k] = toPlainValue(v);
      });
      return obj;
    }
    if (Object.prototype.toString.call(value) !== "[object Object]") return value;
    const out = {};
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      out[keys[i]] = toPlainValue(value[keys[i]]);
    }
    return out;
  }

  function resolvePreSaveTarget(event, hash) {
    const entry = event && event.entry;
    let collection = "";
    let slug = "";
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
      collection === "socialFeed"
    ) {
      return collection;
    }
    const h =
      typeof hash === "string"
        ? hash.trim()
        : typeof location !== "undefined" && typeof location.hash === "string"
          ? location.hash.trim()
          : "";
    if (/^#\/collections\/products\/(?:entries\/.+|new)(?:$|\?)/.test(h)) return "products";
    if (/^#\/collections\/journal\/(?:entries\/.+|new)(?:$|\?)/.test(h)) return "journal";
    const sngMatch = /^#\/collections\/_singletons\/entries\/([A-Za-z0-9_-]+)/.exec(h);
    if (sngMatch) return sngMatch[1];
    return "";
  }

  const PENDING_PRODUCT_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
  const PENDING_JOURNAL_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  const PENDING_SINGLETON_FILES = {
    storeConfig: "assets/data/catalog-config.json",
    reviews: "assets/data/site-reviews.json",
    content: "assets/data/content.json",
    quiz: "assets/data/quiz.json",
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
      socialFeed: null
    };
  }

  let cachedValidationContext = null;
  let validationContextPromise = null;
  let cachedLivePayloads = null;
  let livePayloadsPromise = null;
  let pendingBranchOverlay = createEmptyValidationOverlay();
  let pendingBranchFingerprint = "";
  let pendingBranchSyncIncomplete = false;
  let pendingBranchPayloadCache = {};
  let latestPendingRefs = null;
  let latestPendingRefsAt = 0;
  let sessionValidationOverlay = createEmptyValidationOverlay();
  let validationContextGen = 0;

  function resolvePendingBranchTarget(branchName) {
    if (typeof branchName !== "string") return null;
    const clean = branchName.trim().replace(/^refs\/heads\//, "");
    if (!clean.startsWith("cms/")) return null;
    const rest = clean.slice("cms/".length);
    if (!rest || rest.includes("..")) return null;

    if (rest.startsWith("products/")) {
      const slug = rest.slice("products/".length);
      if (!PENDING_PRODUCT_SLUG_RE.test(slug)) return null;
      return {
        kind: "products",
        slug,
        path: "assets/data/products/" + slug + ".json"
      };
    }

    if (rest.startsWith("journal/")) {
      const journalSlug = rest.slice("journal/".length);
      if (!PENDING_JOURNAL_SLUG_RE.test(journalSlug)) return null;
      return {
        kind: "journal",
        slug: journalSlug,
        path: "assets/data/journal/" + journalSlug + ".json"
      };
    }

    let singletonName = "";
    if (rest.startsWith("_singletons/")) {
      singletonName = rest.slice("_singletons/".length);
    } else if (rest.startsWith("singletons/")) {
      singletonName = rest.slice("singletons/".length);
    } else if (!rest.includes("/")) {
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
    const clean = rawBase64.replace(/\s+/g, "");
    if (!clean) return "";
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  function parseGitHubContentsJson(contentsData, target) {
    if (!contentsData || typeof contentsData !== "object") return null;
    if (typeof contentsData.content !== "string") return null;
    let text;
    try {
      const enc =
        typeof contentsData.encoding === "string" ? contentsData.encoding.toLowerCase() : "base64";
      text =
        enc === "utf-8" || enc === "utf8"
          ? contentsData.content
          : decodeBase64Utf8(contentsData.content);
    } catch (e) {
      return null;
    }
    if (!text || !text.trim()) return null;
    let parsed;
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
    const cacheKey = branchName + "@" + (sha || "");
    if (sha && Object.prototype.hasOwnProperty.call(pendingBranchPayloadCache, cacheKey)) {
      return Promise.resolve(pendingBranchPayloadCache[cacheKey]);
    }
    const refParam = encodeURIComponent(sha || branchName);
    const url = apiBase + "/repos/" + repo + "/contents/" + target.path + "?ref=" + refParam;
    return githubGetJson(url, token)
      .then((res) => {
        if (!res || !res.ok) {
          if (res && res.status === 404) {
            const missingEntry = {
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
        const parsed = parseGitHubContentsJson(res.data, target);
        const entry = {
          kind: target.kind,
          slug: target.slug,
          deleted: false,
          data: parsed,
          failed: false
        };
        if (sha) pendingBranchPayloadCache[cacheKey] = entry;
        return entry;
      })
      .catch(() => {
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
    const live = livePayloads || {
      productsJson: null,
      configJson: null,
      reviewsJson: null,
      contentJson: null,
      extraPayloads: null,
      offline: true
    };
    const pending = pendingOverlay || createEmptyValidationOverlay();
    const session = sessionOverlay || createEmptyValidationOverlay();

    const baseProducts =
      live.productsJson && Array.isArray(live.productsJson.products)
        ? live.productsJson.products
        : [];
    const mergedProducts = [];
    const indexById = {};

    for (let i = 0; i < baseProducts.length; i++) {
      const prod = baseProducts[i];
      if (!prod) continue;
      if (prod.id) indexById[prod.id] = mergedProducts.length;
      mergedProducts.push(prod);
    }

    const liveExtra =
      live.extraPayloads && typeof live.extraPayloads === "object" ? live.extraPayloads : null;
    const rawLiveDrafts = liveExtra ? liveExtra.draftProductRefsJson : null;
    const baseDrafts =
      rawLiveDrafts && Array.isArray(rawLiveDrafts.drafts)
        ? rawLiveDrafts.drafts
        : Array.isArray(rawLiveDrafts)
          ? rawLiveDrafts
          : [];
    const mergedDraftsById = {};
    for (let d = 0; d < baseDrafts.length; d++) {
      const draftProd = baseDrafts[d];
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
        const deletedIds = Object.keys(overlay.deletedProductIds);
        for (let delIdx = 0; delIdx < deletedIds.length; delIdx++) {
          const delId = deletedIds[delIdx];
          if (!overlay.deletedProductIds[delId]) continue;
          removeLiveProduct(delId);
          delete mergedDraftsById[delId];
        }
      }
      const map = overlay.productsById;
      if (!map || typeof map !== "object") return;
      const ids = Object.keys(map);
      for (let k = 0; k < ids.length; k++) {
        const id = ids[k];
        const item = map[id];
        if (!item || typeof item !== "object") continue;
        if (item.draft === true) {
          removeLiveProduct(id);
          mergedDraftsById[id] = {
            id,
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

    const finalProducts = [];
    for (let p = 0; p < mergedProducts.length; p++) {
      if (mergedProducts[p]) finalProducts.push(mergedProducts[p]);
    }

    const mergedDrafts = [];
    const draftIds = Object.keys(mergedDraftsById);
    for (let m = 0; m < draftIds.length; m++) {
      mergedDrafts.push(mergedDraftsById[draftIds[m]]);
    }

    const rawLiveJournal = liveExtra ? liveExtra.journalRefsJson : null;
    const baseJournalPosts =
      rawLiveJournal && Array.isArray(rawLiveJournal.posts)
        ? rawLiveJournal.posts
        : Array.isArray(rawLiveJournal)
          ? rawLiveJournal
          : [];
    const mergedJournalPosts = [];
    const journalIndexById = {};
    for (let jIdx = 0; jIdx < baseJournalPosts.length; jIdx++) {
      const jPost = baseJournalPosts[jIdx];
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
        const delJIds = Object.keys(overlay.deletedJournalIds);
        for (let dj = 0; dj < delJIds.length; dj++) {
          const delJId = delJIds[dj];
          if (!overlay.deletedJournalIds[delJId]) continue;
          removeLiveJournalPost(delJId);
        }
      }
      const jMap = overlay.journalPostsById;
      if (!jMap || typeof jMap !== "object") return;
      const jIds = Object.keys(jMap);
      for (let jk = 0; jk < jIds.length; jk++) {
        const jId = jIds[jk];
        const jItem = jMap[jId];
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

    const finalJournalPosts = [];
    for (let jp = 0; jp < mergedJournalPosts.length; jp++) {
      if (mergedJournalPosts[jp]) finalJournalPosts.push(mergedJournalPosts[jp]);
    }

    const mergedProductsJson = live.productsJson
      ? Object.assign({}, live.productsJson, { products: finalProducts })
      : finalProducts.length > 0
        ? { products: finalProducts }
        : null;
    const mergedConfigJson = session.storeConfig || pending.storeConfig || live.configJson;
    const mergedReviewsJson = session.reviews || pending.reviews || live.reviewsJson;
    const mergedContentJson = session.content || pending.content || live.contentJson;
    const mergedQuizJson = session.quiz || pending.quiz || (liveExtra ? liveExtra.quizJson : null);
    const mergedSocialFeedJson =
      session.socialFeed || pending.socialFeed || (liveExtra ? liveExtra.socialFeedJson : null);
    const mergedExtraPayloads = liveExtra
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
    const categories = Array.isArray(ctx.categories) ? ctx.categories : [];
    const concerns = Array.isArray(ctx.concerns) ? ctx.concerns : [];
    const sales = Array.isArray(ctx.sales) ? ctx.sales : [];
    const bundles = Array.isArray(ctx.bundles) ? ctx.bundles : [];
    const products = Array.isArray(ctx.products) ? ctx.products : [];
    const hasVolumePricing = Array.isArray(ctx.volumePricing);
    const volumePricing = hasVolumePricing ? ctx.volumePricing : [];
    const hasSite = Boolean(ctx.site && typeof ctx.site === "object");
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
    const payload = {
      categories,
      concerns,
      sales,
      bundles,
      products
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
    const opts = options || {};
    const gen = validationContextGen;
    const fp = fingerprintPendingRefs(refs);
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

    const apiBase =
      opts.apiBase ||
      (typeof window !== "undefined" ? resolveGitHubApiBase(window) : GITHUB_API_DEFAULT);
    const repo = opts.repo || repoSlug;
    const token = opts.token || readSveltiaToken();
    if (!token) return Promise.resolve(pendingBranchOverlay);

    const activeKeys = {};
    const tasks = [];
    for (let i = 0; i < refs.length; i++) {
      const refObj = refs[i];
      const refName = typeof refObj?.ref === "string" ? refObj.ref : "";
      if (!refName.startsWith("refs/heads/cms/")) continue;
      const branchName = refName.slice("refs/heads/".length);
      const target = resolvePendingBranchTarget(branchName);
      if (!target) continue;
      const sha =
        refObj.object && typeof refObj.object.sha === "string" ? refObj.object.sha.trim() : "";
      if (sha) activeKeys[branchName + "@" + sha] = true;
      tasks.push(fetchPendingBranchPayload(apiBase, repo, branchName, sha, target, token));
    }

    return Promise.all(tasks).then((entries) => {
      if (gen !== validationContextGen) return pendingBranchOverlay;
      const nextOverlay = createEmptyValidationOverlay();
      let hadTransientFailure = false;
      for (let j = 0; j < entries.length; j++) {
        const entry = entries[j];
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
            const journalEntryId = entry.data.id || entry.slug;
            nextOverlay.journalPostsById[journalEntryId] = entry.data.id
              ? entry.data
              : Object.assign({}, entry.data, { id: journalEntryId });
          }
        } else if (entry.data) {
          if (entry.kind === "storeConfig") nextOverlay.storeConfig = entry.data;
          else if (entry.kind === "reviews") nextOverlay.reviews = entry.data;
          else if (entry.kind === "content") nextOverlay.content = entry.data;
          else if (entry.kind === "quiz") nextOverlay.quiz = entry.data;
          else if (entry.kind === "socialFeed") nextOverlay.socialFeed = entry.data;
        }
      }
      const cachedKeys = Object.keys(pendingBranchPayloadCache);
      for (let c = 0; c < cachedKeys.length; c++) {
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
    const token = readSveltiaToken();
    if (!token) {
      return Promise.resolve(pendingBranchOverlay);
    }
    const apiBase = resolveGitHubApiBase(window);
    if (latestPendingRefs && Date.now() - latestPendingRefsAt < 60000) {
      return syncPendingBranchOverlayFromRefs(latestPendingRefs, {
        apiBase,
        repo: repoSlug,
        token
      }).catch(() => {
        return pendingBranchOverlay;
      });
    }
    const refsUrl = apiBase + "/repos/" + repoSlug + "/git/matching-refs/heads/cms/";
    return githubGetJson(refsUrl, token)
      .then((refsRes) => {
        if (!refsRes || !refsRes.ok || !Array.isArray(refsRes.data)) {
          return pendingBranchOverlay;
        }
        latestPendingRefs = refsRes.data;
        latestPendingRefsAt = Date.now();
        return syncPendingBranchOverlayFromRefs(refsRes.data, {
          apiBase,
          repo: repoSlug,
          token
        });
      })
      .catch(() => {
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
      const journalId =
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
    const extra = extraPayloads && typeof extraPayloads === "object" ? extraPayloads : {};
    const products =
      productsJson && Array.isArray(productsJson.products) ? productsJson.products : [];
    const productsById = {};
    for (let i = 0; i < products.length; i++) {
      if (products[i] && products[i].id) productsById[products[i].id] = products[i];
    }
    const bundles =
      (configJson && Array.isArray(configJson.bundles) ? configJson.bundles : null) ||
      (productsJson && Array.isArray(productsJson.bundles) ? productsJson.bundles : []);
    const bundlesById = {};
    for (let b = 0; b < bundles.length; b++) {
      if (bundles[b] && bundles[b].id) bundlesById[bundles[b].id] = bundles[b];
    }
    const categories =
      (configJson && Array.isArray(configJson.categories) ? configJson.categories : null) ||
      (productsJson && Array.isArray(productsJson.categories) ? productsJson.categories : []);
    const sales =
      (configJson && Array.isArray(configJson.sales) ? configJson.sales : null) ||
      (productsJson && Array.isArray(productsJson.sales) ? productsJson.sales : []);
    const volumePricing =
      (configJson && Array.isArray(configJson.volumePricing) ? configJson.volumePricing : null) ||
      (productsJson && Array.isArray(productsJson.volumePricing)
        ? productsJson.volumePricing
        : null);
    const site =
      contentJson && contentJson.site && typeof contentJson.site === "object"
        ? contentJson.site
        : null;
    const categoriesById = {};
    const categoryIds = [];
    for (let c = 0; c < categories.length; c++) {
      if (categories[c] && categories[c].id) {
        categoriesById[categories[c].id] = categories[c];
        categoryIds.push(categories[c].id);
      }
    }
    const concerns =
      (configJson && Array.isArray(configJson.concerns) ? configJson.concerns : null) ||
      (productsJson && Array.isArray(productsJson.concerns) ? productsJson.concerns : []);
    const concernsById = {};
    for (let v = 0; v < concerns.length; v++) {
      if (concerns[v] && concerns[v].id) concernsById[concerns[v].id] = concerns[v];
    }
    const productOrder =
      configJson && Array.isArray(configJson.productOrder) ? configJson.productOrder : [];
    const siteReviews =
      reviewsJson && Array.isArray(reviewsJson.reviews)
        ? reviewsJson.reviews
        : Array.isArray(reviewsJson)
          ? reviewsJson
          : [];
    const reviewedProductIds = {};
    for (let r = 0; r < siteReviews.length; r++) {
      if (siteReviews[r] && siteReviews[r].productId) {
        reviewedProductIds[siteReviews[r].productId] = true;
      }
    }
    const rawFreeGift =
      configJson && configJson.shop && configJson.shop.freeGift !== undefined
        ? configJson.shop.freeGift
        : productsJson && productsJson.shop && productsJson.shop.freeGift !== undefined
          ? productsJson.shop.freeGift
          : null;
    const freeGift =
      rawFreeGift && typeof rawFreeGift === "object" && !Array.isArray(rawFreeGift)
        ? rawFreeGift
        : null;
    const rawThreshold =
      configJson && configJson.shop && configJson.shop.freeShippingThreshold !== undefined
        ? configJson.shop.freeShippingThreshold
        : productsJson && productsJson.shop && productsJson.shop.freeShippingThreshold !== undefined
          ? productsJson.shop.freeShippingThreshold
          : null;
    const parsedThreshold =
      rawThreshold === null || rawThreshold === undefined || rawThreshold === ""
        ? null
        : Number(rawThreshold);
    const freeShippingThreshold =
      parsedThreshold !== null && isFinite(parsedThreshold) ? Math.max(parsedThreshold, 0) : null;
    const announcementText =
      contentJson &&
      contentJson.site &&
      contentJson.site.announcement &&
      typeof contentJson.site.announcement.text === "string"
        ? contentJson.site.announcement.text
        : null;
    const quizJson = extra.quizJson && typeof extra.quizJson === "object" ? extra.quizJson : null;
    const journalRefsJson = extra.journalRefsJson;
    const journalPosts =
      journalRefsJson && Array.isArray(journalRefsJson.posts)
        ? journalRefsJson.posts
        : Array.isArray(journalRefsJson)
          ? journalRefsJson
          : [];
    const socialFeedJson = extra.socialFeedJson;
    const socialFeedPosts =
      socialFeedJson && Array.isArray(socialFeedJson.posts)
        ? socialFeedJson.posts
        : Array.isArray(socialFeedJson)
          ? socialFeedJson
          : [];
    const draftProductRefsJson = extra.draftProductRefsJson;
    const draftProducts =
      draftProductRefsJson && Array.isArray(draftProductRefsJson.drafts)
        ? draftProductRefsJson.drafts
        : Array.isArray(draftProductRefsJson)
          ? draftProductRefsJson
          : [];
    const draftProductsById = {};
    for (let d = 0; d < draftProducts.length; d++) {
      if (draftProducts[d] && draftProducts[d].id) {
        draftProductsById[draftProducts[d].id] = draftProducts[d];
      }
    }
    return {
      products,
      productsById,
      draftProductsById,
      bundles,
      bundlesById,
      categories,
      sales,
      volumePricing,
      site,
      categoriesById,
      categoryIds,
      concerns,
      concernsById,
      productOrder,
      siteReviews,
      reviewedProductIds,
      quiz: quizJson,
      journalPosts,
      socialFeedPosts,
      etsyListingIds: null,
      freeGift,
      freeShippingThreshold,
      announcementText,
      liveDataUnavailable: Boolean(offline)
    };
  }

  function loadLiveValidationPayloads() {
    if (cachedLivePayloads) return Promise.resolve(cachedLivePayloads);
    if (livePayloadsPromise) return livePayloadsPromise;
    const gen = validationContextGen;
    let anyFailed = false;
    function fetchJsonSafe(url, optional) {
      return fetch(url, { cache: "no-store" })
        .then((res) => {
          if (!res || !res.ok) {
            if (!optional) anyFailed = true;
            return null;
          }
          return res.json();
        })
        .catch(() => {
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
    ]).then((results) => {
      const payloads = {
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
    const gen = validationContextGen;
    validationContextPromise = Promise.all([
      loadLiveValidationPayloads(),
      loadPendingBranchOverlay()
    ]).then((results) => {
      const livePayloads = results[0];
      const ctx = mergePayloadsWithOverlays(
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
    const opts = options || {};
    const list = Array.isArray(issues) ? issues : [];
    const doc = banner.ownerDocument || (typeof document !== "undefined" ? document : null);

    while (banner.firstChild) banner.removeChild(banner.firstChild);

    if (!list.length) {
      banner.hidden = true;
      if (banner.classList) banner.classList.remove("cms-validation-banner--warn");
      return;
    }

    const isWarningOnly = list.every((item) => {
      return item && item.severity !== "error";
    });
    if (banner.classList) {
      if (isWarningOnly) banner.classList.add("cms-validation-banner--warn");
      else banner.classList.remove("cms-validation-banner--warn");
    }

    if (!doc || typeof doc.createElement !== "function") {
      banner.textContent = list
        .map((item) => {
          return item.field + ": " + item.message + (item.fix ? " " + item.fix : "");
        })
        .join(" ");
      banner.hidden = false;
      return;
    }

    const header = doc.createElement("div");
    header.className = "cms-error-card__header";

    const title = doc.createElement("p");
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
      const dismissBtn = doc.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "cms-error-card__dismiss";
      dismissBtn.textContent = "Dismiss";
      dismissBtn.setAttribute("aria-label", "Dismiss validation message");
      dismissBtn.addEventListener("click", () => {
        const returnTarget = preSaveBannerState.returnFocusEl;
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

    const ul = doc.createElement("ul");
    ul.className = "cms-error-card__list";

    for (let i = 0; i < list.length; i++) {
      const issue = list[i] || {};
      const li = doc.createElement("li");
      li.className = "cms-error-card__item";

      if (issue.field) {
        const fieldBadge = doc.createElement("span");
        fieldBadge.className = "cms-error-card__field";
        fieldBadge.textContent = issue.field;
        li.appendChild(fieldBadge);
      }

      const msg = doc.createElement("p");
      msg.className = "cms-error-card__msg";
      msg.textContent = issue.message || "";
      li.appendChild(msg);

      if (issue.fix) {
        const fix = doc.createElement("p");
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
    const doc =
      typeof root?.getElementById === "function"
        ? root
        : typeof document !== "undefined"
          ? document
          : null;
    if (!doc) return;
    const banner = doc.getElementById("cms-validation-banner");
    if (!banner) return;
    const currentHash =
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
    const warning = inspectProductVariantInputs(doc);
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
    if (typeof document === "undefined") return;
    const spans = document.querySelectorAll("span.truncated-text");
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      const text = span.textContent.replace(ISOLATE, "").trim();
      if (
        text === "Files" &&
        span.parentElement &&
        span.parentElement.classList.contains("label")
      ) {
        setText(span, GROUP_LABEL);
      } else if (/^(Creating|Editing) Files$/.test(text) && span.closest("h2")) {
        const label = currentSingletonLabel();
        if (label) setText(span, text.replace("Files", label));
      } else if (/^Files › /.test(text) && span.closest("h2")) {
        /* The editor breadcrumb is one string, "Files › 6. ⚙️ Site Settings"
           (with Sveltia's isolate marks around each part): same group name
           as the sidebar heading, so the same rename, leading word only. */
        for (let n = span.firstChild; n; n = n.nextSibling) {
          if (n.nodeType === 3 && /Files/.test(n.textContent)) {
            const next = n.textContent.replace(/^(⁨?)Files(⁩?)/, "$1" + GROUP_LABEL + "$2");
            if (next !== n.textContent) n.textContent = next;
            break;
          }
        }
      }
    }
  }

  function setText(span, value) {
    /* Write into the existing text node so Svelte's own reference stays valid. */
    for (let n = span.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && n.textContent.trim()) {
        if (n.textContent !== value) n.textContent = value;
        return;
      }
    }
  }

  let scheduled = false;
  function schedule() {
    /* Dismiss synchronously before the next paint so neither the pre-save
       error modal nor the review prompt flashes when Sveltia opens it. */
    dismissPreSaveErrorDialog();
    dismissSendForReviewDialog();
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      rename();
      syncTrackedEditorState();
    });
  }

  const SKIP_DECIMAL_KEYS_RE =
    /(?:^|[_-])(?:id|slug|url|href|image|images|photo|photos|video|email|src|path|icon|file|handle|sku|code|color|hex|date|time|month|year|key|hash|checksum)$|(?:Id|Slug|Url|URL|Href|Image|Images|Photo|Photos|Video|Email|Src|Path|Icon|File|Handle|Sku|SKU|Code|Color|Hex|Hash|Checksum)$/;
  const LEADING_ZERO_DECIMAL_RE =
    /(^|[^A-Za-z0-9._/@-])\.(\d+)(?=\s*(?:fl\.?\s*oz\.?|oz\.?|ounces?|ml|grams?|g|kg|mg|lbs?|pounds?|inches?|in|cm|mm|%|°)(?:$|[\s),.;:!?"'’”]))/gi;

  /**
   * Adds a leading zero to bare decimal measurements (e.g. ".5 oz" -> "0.5 oz",
   * "(.25 fl oz)" -> "(0.25 fl oz)") while leaving URLs, ellipses, and
   * already-prefixed decimals ("1.5 oz", "0.5 oz") untouched.
   */
  function normalizeLeadingZeroDecimals(text) {
    if (!text || typeof text !== "string" || !text.includes(".")) return text;
    return text.replace(LEADING_ZERO_DECIMAL_RE, "$10.$2");
  }

  function shouldSkipDecimalField(keyName, value) {
    if (keyName && SKIP_DECIMAL_KEYS_RE.test(keyName)) return true;
    const trimmed = value.trim();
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
      let nextArr = null;
      for (let i = 0; i < value.length; i++) {
        const nextItem = normalizeDecimalsInValue(value[i], keyName);
        if (nextItem !== value[i]) {
          if (!nextArr) nextArr = value.slice();
          nextArr[i] = nextItem;
        }
      }
      return nextArr || value;
    }
    // Immutable.js Map, OrderedMap, or List
    if (typeof value.forEach === "function" && typeof value.set === "function") {
      let out = value;
      let changed = false;
      value.forEach((v, k) => {
        const nextVal = normalizeDecimalsInValue(v, typeof k === "string" ? k : keyName);
        if (nextVal !== v) {
          out = out.set(k, nextVal);
          changed = true;
        }
      });
      return changed ? out : value;
    }
    if (Object.prototype.toString.call(value) !== "[object Object]") return value;
    const keys = Object.keys(value);
    let nextObj = null;
    for (let j = 0; j < keys.length; j++) {
      const key = keys[j];
      const nextProp = normalizeDecimalsInValue(value[key], key);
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
    const base = slugify(rawName) || fallbackPrefix + "-" + (index + 1);
    let candidate = base;
    let counter = 2;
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
    const copy = Object.assign({}, obj);
    copy[key] = val;
    return copy;
  }

  function getListItems(list) {
    if (Array.isArray(list)) return list;
    const items = [];
    list.forEach((item) => {
      items.push(item);
    });
    return items;
  }

  function updateListItems(list, mapper) {
    if (!isListLike(list)) return list;
    const items = getListItems(list);
    let changed = false;
    if (Array.isArray(list)) {
      let nextArr = null;
      for (let i = 0; i < items.length; i++) {
        const nextItem = mapper(items[i], i, items);
        if (nextItem !== items[i]) {
          if (!nextArr) nextArr = items.slice();
          nextArr[i] = nextItem;
          changed = true;
        }
      }
      return changed ? nextArr : list;
    }
    let out = list;
    for (let j = 0; j < items.length; j++) {
      const updated = mapper(items[j], j, items);
      if (updated !== items[j]) {
        out = out.set(j, updated);
        changed = true;
      }
    }
    return changed ? out : list;
  }

  function ensureListAutoIds(list, idKey, sourceFn, fallbackPrefix) {
    if (!isListLike(list)) return list;
    const items = getListItems(list);
    const used = new Set();
    const keeperIndexById = new Map();
    const keeperMatchesById = new Map();
    for (let i = 0; i < items.length; i++) {
      if (!isRecordLike(items[i])) continue;
      const existing = getField(items[i], idKey);
      if (typeof existing !== "string") continue;
      const trimmed = existing.trim();
      if (!trimmed) continue;
      used.add(trimmed);
      const matchesSlug = slugify(sourceFn(items[i], i)) === trimmed;
      if (!keeperIndexById.has(trimmed)) {
        keeperIndexById.set(trimmed, i);
        keeperMatchesById.set(trimmed, matchesSlug);
      } else if (!keeperMatchesById.get(trimmed) && matchesSlug) {
        keeperIndexById.set(trimmed, i);
        keeperMatchesById.set(trimmed, true);
      }
    }
    const kept = new Set();
    return updateListItems(list, (item, idx) => {
      if (!isRecordLike(item)) return item;
      const current = getField(item, idKey);
      const trimmedCurrent = typeof current === "string" ? current.trim() : "";
      if (
        trimmedCurrent &&
        keeperIndexById.get(trimmedCurrent) === idx &&
        !kept.has(trimmedCurrent)
      ) {
        kept.add(trimmedCurrent);
        return item;
      }
      const nextId = generateUniqueId(used, sourceFn(item, idx), fallbackPrefix, idx);
      kept.add(nextId);
      return setField(item, idKey, nextId);
    });
  }

  function ensureQuizAutoIds(questionsList) {
    if (!isListLike(questionsList)) return questionsList;
    const questions = getListItems(questionsList);
    const usedQuestionIds = new Set();
    const usedQuestionNames = new Set();
    for (let i = 0; i < questions.length; i++) {
      const qId = getField(questions[i], "id");
      const qName = getField(questions[i], "name");
      if (typeof qId === "string" && qId.trim()) usedQuestionIds.add(qId.trim());
      if (typeof qName === "string" && qName.trim()) usedQuestionNames.add(qName.trim());
    }
    return updateListItems(questionsList, (q, qIdx) => {
      if (!isRecordLike(q)) return q;
      let nextQ = q;
      let idVal = getField(nextQ, "id");
      if (!(typeof idVal === "string" && idVal.trim())) {
        idVal = generateUniqueId(usedQuestionIds, getField(nextQ, "title"), "question", qIdx);
        nextQ = setField(nextQ, "id", idVal);
      }
      let nameVal = getField(nextQ, "name");
      if (!(typeof nameVal === "string" && nameVal.trim())) {
        nameVal = generateUniqueId(usedQuestionNames, "quiz-" + idVal, "quiz-question", qIdx);
        nextQ = setField(nextQ, "name", nameVal);
      }
      const options = getField(nextQ, "options");
      if (isListLike(options)) {
        const nextOptions = ensureListAutoIds(
          options,
          "value",
          (opt) => {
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
    let out = data;

    const volumePricing = getField(out, "volumePricing");
    if (isListLike(volumePricing)) {
      const nextVolume = ensureListAutoIds(
        volumePricing,
        "id",
        (rule) => {
          return getField(rule, "name") || getField(rule, "label");
        },
        "deal"
      );
      if (nextVolume !== volumePricing) {
        out = setField(out, "volumePricing", nextVolume);
      }
    }

    const categories = getField(out, "categories");
    if (isListLike(categories)) {
      const nextCategories = ensureListAutoIds(
        categories,
        "id",
        (cat) => {
          return getField(cat, "label");
        },
        "category"
      );
      if (nextCategories !== categories) {
        out = setField(out, "categories", nextCategories);
      }
    }

    const concerns = getField(out, "concerns");
    if (isListLike(concerns)) {
      const nextConcerns = ensureListAutoIds(
        concerns,
        "id",
        (concern) => {
          return getField(concern, "name");
        },
        "concern"
      );
      if (nextConcerns !== concerns) {
        out = setField(out, "concerns", nextConcerns);
      }
    }

    const bundles = getField(out, "bundles");
    if (isListLike(bundles)) {
      const nextBundles = ensureListAutoIds(
        bundles,
        "id",
        (bundle) => {
          return getField(bundle, "name");
        },
        "bundle"
      );
      if (nextBundles !== bundles) {
        out = setField(out, "bundles", nextBundles);
      }
    }

    const posts = getField(out, "posts");
    if (isListLike(posts)) {
      const nextPosts = ensureListAutoIds(
        posts,
        "id",
        (post) => {
          const caption = getField(post, "caption");
          const snippet = typeof caption === "string" ? caption.slice(0, 30) : "";
          return snippet || getField(post, "productName");
        },
        "social"
      );
      if (nextPosts !== posts) {
        out = setField(out, "posts", nextPosts);
      }
    }

    const questions = getField(out, "questions");
    if (isListLike(questions)) {
      const nextQuestions = ensureQuizAutoIds(questions);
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
    let out = data;

    const variants = getField(out, "variants");
    if (isRecordLike(variants)) {
      const options = getField(variants, "options");
      if (isListLike(options)) {
        const nextOptions = updateListItems(options, (opt) => {
          if (!isRecordLike(opt)) return opt;
          const label = getField(opt, "label");
          if (typeof label !== "string") return opt;
          const normalized = normalizeOzLabel(label);
          return normalized !== label ? setField(opt, "label", normalized) : opt;
        });
        if (nextOptions !== options) {
          out = setField(out, "variants", setField(variants, "options", nextOptions));
        }
      }
    }

    const volumePricing = getField(out, "volumePricing");
    if (isListLike(volumePricing)) {
      const nextVolume = updateListItems(volumePricing, (rule) => {
        if (!isRecordLike(rule)) return rule;
        const qv = getField(rule, "qualifyingVariant");
        if (typeof qv !== "string") return rule;
        const normalized = normalizeOzLabel(qv);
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
      const entry = event && event.entry;
      if (!entry) return;
      const data = typeof entry.get === "function" ? entry.get("data") : entry.data;
      if (!data) return;
      let nextData = normalizeDecimalsInValue(data, "");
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
    const rules = getValidationRules();
    if (!rules || typeof rules.validateEntry !== "function") return;
    const result = rules.validateEntry(target, plainData, ctx);
    const banner =
      bannerEl ||
      (typeof document !== "undefined" ? document.getElementById("cms-validation-banner") : null);
    const route =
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
      const summary = result.errors
        .map((err) => {
          return (err.field ? err.field + ": " : "") + err.message;
        })
        .join(" | ");
      const error = new Error(PRE_SAVE_BLOCKED_PREFIX + summary);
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
    const opts = options || {};
    const entry = event && event.entry;
    if (!entry) return;
    const target = resolvePreSaveTarget(event, opts.hash);
    if (!target) return;

    const rawData = typeof entry.get === "function" ? entry.get("data") : entry.data;
    if (!rawData) return;

    let plainData = normalizeDecimalsInValue(toPlainValue(rawData), "");
    plainData = ensureAutoIdsInValue(plainData);
    plainData = normalizeOzLabelsInValue(plainData);
    const isNewProd = target === "products" && isNewProductEntry(entry);
    if (
      !isNewProd &&
      (target === "products" || target === "journal") &&
      plainData &&
      typeof plainData === "object" &&
      !plainData.id
    ) {
      const slug = typeof entry.get === "function" ? entry.get("slug") : entry.slug;
      if (slug && typeof slug === "string" && slug.trim()) {
        plainData = Object.assign({}, plainData, { id: slug.trim() });
      }
    }

    function applyNewProductIdForValidation(dataObj, ctx) {
      if (!isNewProd || !dataObj || typeof dataObj !== "object") return dataObj;
      const derived = slugifyProductId(dataObj.name);
      const safeId = derived && !isExistingProductId(ctx, derived) ? derived : "";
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
      const validatedData = applyNewProductIdForValidation(plainData, cachedValidationContext);
      runPreSaveValidation(target, validatedData, cachedValidationContext, opts.banner, opts.hash);
      recordSessionSave(target, plainData);
      return;
    }
    return loadValidationContext().then((ctx) => {
      const validatedData = applyNewProductIdForValidation(plainData, ctx);
      runPreSaveValidation(target, validatedData, ctx, opts.banner, opts.hash);
      recordSessionSave(target, plainData);
    });
  }

  function registerDecimalNormalizer(cms) {
    const api = cms || (typeof window !== "undefined" ? window.CMS : null);
    if (!api || typeof api.registerEventListener !== "function") return false;
    api.registerEventListener({
      name: "preSave",
      handler: handlePreSaveNormalizeDecimals
    });
    return true;
  }

  const PRODUCT_ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;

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
    const normalized = typeof name.normalize === "function" ? name.normalize("NFKD") : name;
    const slug = normalized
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
    const collection = getEntryProp(entry, "collection");
    if (collection !== "products") return false;
    const newRecord = getEntryProp(entry, "newRecord");
    if (newRecord === true) return true;
    if (newRecord === false) return false;
    const slug = getEntryProp(entry, "slug");
    const entryPath = getEntryProp(entry, "path");
    return (
      (!slug || (typeof slug === "string" && !slug.trim())) &&
      (!entryPath || (typeof entryPath === "string" && !entryPath.trim()))
    );
  }

  function isExistingProductId(ctx, candidateId) {
    if (!candidateId || !ctx || typeof ctx !== "object") return false;
    const id = String(candidateId).trim();
    if (!id) return false;
    if (ctx.productsById && Object.prototype.hasOwnProperty.call(ctx.productsById, id)) {
      return true;
    }
    if (Array.isArray(ctx.productIds) && ctx.productIds.includes(id)) {
      return true;
    }
    if (Array.isArray(ctx.serpEntries)) {
      for (let i = 0; i < ctx.serpEntries.length; i++) {
        const s = ctx.serpEntries[i];
        if (s && (s.kind === "product" || s.kind === "products") && s.id === id) return true;
      }
    }
    if (Array.isArray(ctx.products)) {
      for (let j = 0; j < ctx.products.length; j++) {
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
      const entry = event && event.entry;
      if (!isNewProductEntry(entry)) return;
      const data = getEntryProp(entry, "data");
      if (!data) return;
      const name = getEntryProp(data, "name");
      const derivedId = slugifyProductId(name);
      const currentId = getEntryProp(data, "id");
      const nextId = derivedId || "";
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
    const api = cms || (typeof window !== "undefined" ? window.CMS : null);
    if (!api || typeof api.registerEventListener !== "function") return false;
    api.registerEventListener({
      name: "preSave",
      handler: handlePreSaveSyncProductId
    });
    return true;
  }

  function registerPreSaveValidator(cms) {
    const api = cms || (typeof window !== "undefined" ? window.CMS : null);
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
    const map = {};
    if (!Array.isArray(errors) || errors.length === 0) return map;
    for (let i = 0; i < errors.length; i++) {
      const issue = errors[i];
      if (!issue || !issue.message) continue;
      const rawPath = typeof issue.fieldPath === "string" ? issue.fieldPath.trim() : "";
      let keyPath = rawPath.replace(/\[(\d+)\]/g, ".$1").replace(/^\.+/, "");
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
      const text = issue.fix ? issue.message + " " + issue.fix : issue.message;
      if (!map[keyPath]) {
        map[keyPath] = [text];
      } else if (!map[keyPath].includes(text)) {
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
    const opts = params || {};
    if (opts.signal && opts.signal.aborted) return undefined;
    const rules = getValidationRules();
    if (!rules || typeof rules.validateEntry !== "function") return undefined;
    const target =
      opts.collection === "_singletons"
        ? typeof opts.file === "string" && opts.file.trim()
          ? opts.file.trim()
          : null
        : typeof opts.collection === "string" && opts.collection.trim()
          ? opts.collection.trim()
          : null;
    if (!target || !opts.data || typeof opts.data !== "object") return undefined;

    let ctx;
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

    let plainData = normalizeDecimalsInValue(toPlainValue(opts.data), "");
    plainData = ensureAutoIdsInValue(plainData);
    plainData = normalizeOzLabelsInValue(plainData);
    const hasSlug = typeof opts.slug === "string" && opts.slug.trim();
    const isNewProduct =
      target === "products" && (opts.isNew === true || (opts.isNew !== false && !hasSlug));
    if (isNewProduct && plainData && typeof plainData === "object") {
      const derivedId = slugifyProductId(plainData.name);
      const safeNewId = derivedId && !isExistingProductId(ctx, derivedId) ? derivedId : "";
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

    const result = rules.validateEntry(target, plainData, ctx);
    if (!result || !Array.isArray(result.errors) || result.errors.length === 0) {
      return undefined;
    }
    const fieldErrors = formatValidatorFieldErrors(result.errors, target);
    return Object.keys(fieldErrors).length > 0 ? fieldErrors : undefined;
  }

  function registerCmsFieldValidator(cms) {
    const api = cms || (typeof window !== "undefined" ? window.CMS : null);
    if (!api || typeof api.registerValidator !== "function") return false;
    api.registerValidator({
      validate: handleCmsValidator
    });
    return true;
  }

  function registerPostSaveLeaveHandler(cms) {
    const api = cms || (typeof window !== "undefined" ? window.CMS : null);
    if (!api || typeof api.registerEventListener !== "function") return false;
    api.registerEventListener({
      name: "postSave",
      handler: handlePostSaveLeave
    });
    postSaveListenerRegistered = true;
    return true;
  }

  const SAFE_VIEWPORT_CONTENT = "width=device-width, initial-scale=1.0, viewport-fit=cover";
  const ZOOM_BLOCK_RE = /\b(?:maximum-scale\s*=\s*[\d.]+|user-scalable\s*=\s*(?:no|0|false))\b/i;
  const VIEWPORT_FIT_RE = /^viewport-fit\s*=/i;

  /**
   * Strips zoom-blocking directives (`maximum-scale=...`, `user-scalable=no`)
   * injected by @sveltia/cms@5.26.2 so mobile pinch-to-zoom (WCAG 2.2 SC 1.4.4)
   * stays enabled while preserving safe directives and `viewport-fit=cover` for
   * iOS safe-area insets. Returns the input unchanged when already zoom-safe.
   */
  function sanitizeViewportContent(content) {
    const raw = typeof content === "string" ? content.trim() : "";
    if (!raw) return SAFE_VIEWPORT_CONTENT;
    if (!ZOOM_BLOCK_RE.test(raw)) return raw;
    const parts = raw.split(",");
    const kept = [];
    let hasViewportFit = false;
    for (let i = 0; i < parts.length; i++) {
      const token = parts[i].trim();
      if (!token || ZOOM_BLOCK_RE.test(token)) continue;
      if (VIEWPORT_FIT_RE.test(token)) hasViewportFit = true;
      kept.push(token);
    }
    if (kept.length === 0) return SAFE_VIEWPORT_CONTENT;
    if (!hasViewportFit) kept.push("viewport-fit=cover");
    return kept.join(", ");
  }

  function restoreZoomableViewport(root) {
    const scope = root || (typeof document !== "undefined" ? document.head || document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return 0;
    const metas = scope.querySelectorAll('meta[name="viewport"]');
    let updated = 0;
    for (let i = 0; i < metas.length; i++) {
      const meta = metas[i];
      const current = meta.getAttribute ? meta.getAttribute("content") || "" : "";
      const next = sanitizeViewportContent(current);
      if (next !== current && typeof meta.setAttribute === "function") {
        meta.setAttribute("content", next);
        updated += 1;
      }
    }
    return updated;
  }

  function observeViewportMeta(head) {
    const targetHead = head || (typeof document !== "undefined" ? document.head : null);
    if (!targetHead) return null;
    restoreZoomableViewport(targetHead);
    if (typeof MutationObserver === "undefined") return null;
    const observer = new MutationObserver(() => {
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
    Promise.all([loadLabels(), loadJournalSwitch()]).then(() => {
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
      window.addEventListener("hashchange", () => {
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
        () => {
          scheduleClaimsWarningBanner();
        },
        true
      );
      document.addEventListener(
        "change",
        () => {
          scheduleClaimsWarningBanner();
        },
        true
      );
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      replaceJargonInText,
      renameJargon,
      applyHelpfulTooltips,
      hideJournalWhenOff,
      dismissSendForReviewDialog,
      dismissPreSaveErrorDialog,
      focusValidationBanner,
      restoreValidationBannerFocus,
      clearPreSaveBannerOnEdit,
      syncVariantValidationBanner,
      preSaveBannerState,
      PRE_SAVE_BLOCKED_PREFIX,
      resolveCmsViewState,
      resolvePublishNowViewState,
      syncFulfillmentLink,
      computeKeyboardOffset,
      syncKeyboardOffset,
      initKeyboardOffsetListener,
      isEntryEditorRoute,
      isNewEntryEditorRoute,
      recordNewEntryUserEdit,
      isNewEntryEditClickTarget,
      isProductEditorRoute,
      inspectProductVariantInputs,
      findClaimTermsInText,
      inspectEditorClaimInputs,
      inspectProductClaimInputs,
      syncClaimsWarningBanner,
      scheduleClaimsWarningBanner,
      isNonCopyControl,
      resolveControlLabel,
      CLAIMS_SCAN_DEBOUNCE_MS,
      toPlainValue,
      resolvePreSaveTarget,
      resolvePendingBranchTarget,
      buildValidationContextFromPayloads,
      loadValidationContext,
      syncPendingBranchOverlayFromRefs,
      recordSessionSave,
      invalidateValidationContext,
      resetValidationContextCache: invalidateValidationContext,
      renderValidationBanner,
      normalizeLeadingZeroDecimals,
      normalizeDecimalsInValue,
      ensureAutoIdsInValue,
      normalizeOzLabel,
      normalizeOzLabelsInValue,
      handlePreSaveNormalizeDecimals,
      handlePreSaveValidate,
      formatValidatorFieldErrors,
      handleCmsValidator,
      registerCmsFieldValidator,
      registerDecimalNormalizer,
      slugifyProductId,
      handlePreSaveSyncProductId,
      registerProductIdSync,
      registerPreSaveValidator,
      registerPostSaveLeaveHandler,
      hasUnsavedEditorChanges,
      normalizePendingExit,
      armPendingSaveAndLeave,
      clearPendingSaveAndLeave,
      completePendingSaveAndLeave,
      handlePostSaveLeave,
      executePendingExit,
      syncTrackedEditorState,
      shouldInterceptHashNavigation,
      getUnsavedGuardState,
      resetUnsavedGuardState,
      openUnsavedGuardDialog,
      closeUnsavedGuardDialog,
      sanitizeViewportContent,
      restoreZoomableViewport,
      observeViewportMeta,
      parseRepoConfig,
      canUseGitHubApi,
      resolveGitHubApiBase,
      readSveltiaToken,
      summarizePendingRefs,
      fingerprintPendingRefs,
      shouldAutoDispatchSave,
      isImmediatePublishRun,
      classifyActiveRunMode,
      formatCmsBranchLabel,
      parsePublishAnnotations,
      isBlockingFailedRun,
      isSafeGitHubRunUrl,
      buildDispatchRequest,
      classifyPublishError,
      publishState,
      triggerAutoBatchDispatch,
      triggerImmediatePublish,
      renderPublishControl,
      refreshPublishStatus,
      initPublishNow,
      handleExpiredSessionSignIn,
      enterExpiredSessionMode,
      clearStaleSveltiaSession,
      clearPublishTimers,
      PUBLISH_NOW_EVENT,
      EDIT_SAVED_EVENT,
      WAITING_STATUS_MESSAGE,
      DEFAULT_FAILED_PUBLISH_MESSAGE,
      EXPIRED_SESSION_MESSAGE,
      GROUP_LABEL,
      REVIEW_PROMPT_TEXT,
      REVIEW_PROMPT_REPLACEMENT,
      TOOLTIP_BY_LABEL
    };
  }
})();
