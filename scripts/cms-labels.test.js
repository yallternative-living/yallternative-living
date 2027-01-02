/**
 * @fileoverview Unit test suite for CMS label replacements and automatic
 * category-based Materials vs Ingredients resolution.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");
const { createMockElement } = require("./lib/mock-dom.js");

const ROOT = path.resolve(__dirname, "..");
const { resolveIngredientsLabel } = require("./build-site-data.js");
const cmsLabels = require("../admin/cms-labels.js");

console.log("Running CMS Labels & Category Resolution Test Suite...");

// 1. Test resolveIngredientsLabel logic
console.log("--- 1. Testing resolveIngredientsLabel ---");

assert.strictEqual(
  resolveIngredientsLabel({ category: "potions" }),
  "Materials",
  "Category 'potions' must resolve to 'Materials'"
);

assert.strictEqual(
  resolveIngredientsLabel({ category: "apparel" }),
  "Materials",
  "Category 'apparel' must resolve to 'Materials'"
);

assert.strictEqual(
  resolveIngredientsLabel({ category: "salves" }),
  "Ingredients",
  "Category 'salves' must resolve to 'Ingredients'"
);

assert.strictEqual(
  resolveIngredientsLabel({ category: "body" }),
  "Ingredients",
  "Category 'body' must resolve to 'Ingredients'"
);

assert.strictEqual(
  resolveIngredientsLabel({ category: "soaks" }),
  "Ingredients",
  "Category 'soaks' must resolve to 'Ingredients'"
);

assert.strictEqual(
  resolveIngredientsLabel({ category: "ritual" }),
  "Ingredients",
  "Category 'ritual' must resolve to 'Ingredients'"
);

assert.strictEqual(
  resolveIngredientsLabel({ category: "salves", ingredientsLabel: "Custom Heading" }),
  "Custom Heading",
  "Explicit non-empty ingredientsLabel must take precedence when present"
);

console.log("✓ resolveIngredientsLabel correctly resolves headings by category");

// 2. Test Sveltia CMS jargon replacement in admin/cms-labels.js
console.log("--- 2. Testing replaceJargonInText in admin/cms-labels.js ---");

const { replaceJargonInText } = cmsLabels;

assert.strictEqual(
  replaceJargonInText("Edit Slug"),
  "Edit Web Address",
  "Edit Slug must be replaced with Edit Web Address"
);

assert.strictEqual(
  replaceJargonInText("⁨Edit Slug⁩"),
  "⁨Edit Web Address⁩",
  "Edit Slug wrapped in isolate marks must be replaced with Edit Web Address"
);

assert.strictEqual(
  replaceJargonInText("Edit slug"),
  "Edit web address",
  "Edit slug must be replaced with Edit web address"
);

assert.strictEqual(
  replaceJargonInText("Slug"),
  "Web Address",
  "Standalone Slug label must be replaced with Web Address"
);

assert.strictEqual(
  replaceJargonInText("⁨Slug⁩"),
  "⁨Web Address⁩",
  "Standalone Slug label with isolate marks must be replaced with Web Address"
);

assert.strictEqual(
  replaceJargonInText("The slug cannot be empty."),
  "The web address cannot be empty.",
  "Empty slug error message must be translated"
);

assert.strictEqual(
  replaceJargonInText("The slug cannot contain special characters, including slashes and spaces."),
  "The web address cannot contain special characters, including slashes and spaces.",
  "Invalid slug error message must be translated"
);

assert.strictEqual(
  replaceJargonInText("This slug is used for another entry."),
  "This web address is already used for another entry.",
  "Duplicate slug error message must be translated"
);

assert.strictEqual(
  replaceJargonInText("Revert All Changes"),
  "Discard All Changes",
  "Revert All Changes must be replaced with Discard All Changes"
);

assert.strictEqual(
  replaceJargonInText("Revert Changes"),
  "Discard Changes",
  "Revert Changes must be replaced with Discard Changes"
);

assert.strictEqual(
  replaceJargonInText("View in Repository"),
  "View on GitHub",
  "View in Repository must be replaced with View on GitHub"
);

assert.strictEqual(
  replaceJargonInText("Show Second Pane"),
  "Show Side-by-Side Preview",
  "Show Second Pane must be replaced with Show Side-by-Side Preview"
);

assert.strictEqual(
  replaceJargonInText("Swap Panes"),
  "Swap Preview Sides",
  "Swap Panes must be replaced with Swap Preview Sides"
);

assert.strictEqual(
  replaceJargonInText("Editorial Workflow"),
  "Pending Publishes",
  "Editorial Workflow must be replaced with Pending Publishes"
);

assert.strictEqual(
  replaceJargonInText("Unpublished Entries"),
  "Waiting to Go Live",
  "Unpublished Entries must be replaced with Waiting to Go Live"
);

assert.strictEqual(
  replaceJargonInText("Send for Review"),
  "Ready to Publish",
  "Send for Review must be replaced with Ready to Publish"
);

assert.strictEqual(
  replaceJargonInText(cmsLabels.REVIEW_PROMPT_TEXT),
  cmsLabels.REVIEW_PROMPT_REPLACEMENT,
  "Post-save Send for Review prompt text must be rewritten to auto-publish wording"
);

assert.strictEqual(
  replaceJargonInText("Assets"),
  "Photos & Media",
  "Assets must be replaced with Photos & Media"
);

assert.strictEqual(
  replaceJargonInText("Contents"),
  "Shop & Pages",
  "Contents must be replaced with Shop & Pages"
);

assert.strictEqual(
  replaceJargonInText("Contents", { allowNav: false }),
  "Contents",
  "Contents must stay untouched outside top-level navigation/headers"
);

assert.strictEqual(
  replaceJargonInText("Assets", { allowNav: false }),
  "Assets",
  "Assets must stay untouched outside top-level navigation/headers"
);

assert.strictEqual(
  replaceJargonInText("Normal Text Without Jargon"),
  "Normal Text Without Jargon",
  "Unrelated text must remain untouched"
);

console.log("✓ replaceJargonInText correctly replaces all technical jargon");

// 2b. Test auto-dismissing Sveltia's post-save "Send for Review" dialog
console.log("--- 2b. Testing dismissSendForReviewDialog ---");

const { dismissSendForReviewDialog } = cmsLabels;

function makeMockDialog({ open, text, buttons }) {
  const dlg = {
    tagName: "DIALOG",
    open: Boolean(open),
    textContent: text,
    dataset: {},
    style: {},
    hasAttribute: (k) => k === "open" && Boolean(dlg.open),
    getAttribute: (k) => (k === "open" && dlg.open ? "" : null),
    querySelectorAll: (sel) => (sel === "button" ? buttons : [])
  };
  return dlg;
}

{
  let okClicks = 0;
  let laterClicks = 0;
  const reviewDlg = makeMockDialog({
    open: true,
    text: `Send for Review ${cmsLabels.REVIEW_PROMPT_TEXT} Send for Review Later`,
    buttons: [
      { textContent: "Send for Review", click: () => (okClicks += 1) },
      {
        textContent: "Later",
        click: () => {
          laterClicks += 1;
          reviewDlg.open = false;
        }
      }
    ]
  });
  let deleteClicks = 0;
  const deleteDlg = makeMockDialog({
    open: true,
    text: "Delete Entry Are you sure you want to delete this entry? Delete Cancel",
    buttons: [
      { textContent: "Delete", click: () => (deleteClicks += 1) },
      { textContent: "Cancel", click: () => (deleteClicks += 1) }
    ]
  });
  let closedClicks = 0;
  const closedReviewDlg = makeMockDialog({
    open: false,
    text: `Send for Review ${cmsLabels.REVIEW_PROMPT_TEXT} Send for Review Later`,
    buttons: [{ textContent: "Later", click: () => (closedClicks += 1) }]
  });

  const mockRoot = {
    querySelectorAll: () => [reviewDlg, deleteDlg, closedReviewDlg]
  };

  assert.strictEqual(
    dismissSendForReviewDialog(mockRoot),
    true,
    "Open Send for Review dialog must be dismissed"
  );
  assert.strictEqual(laterClicks, 1, "Later button must be clicked once");
  assert.strictEqual(okClicks, 0, "Send for Review button must never be clicked");
  assert.strictEqual(reviewDlg.style.visibility, "hidden", "Dialog must be hidden before dismiss");
  assert.strictEqual(deleteClicks, 0, "Unrelated Delete dialog must never be touched");
  assert.strictEqual(closedClicks, 0, "Closed Send for Review dialog must never be clicked");

  // Closing pass resets the dismissal guard automatically so re-opening works
  assert.strictEqual(
    dismissSendForReviewDialog({ querySelectorAll: () => [reviewDlg] }),
    false,
    "Closed dialog pass must return false and reset guard"
  );
  assert.strictEqual(reviewDlg.style.visibility, "", "Closed dialog visibility must be restored");

  // Re-opening the same mounted <dialog> on a subsequent save must dismiss it again
  reviewDlg.open = true;
  assert.strictEqual(
    dismissSendForReviewDialog({ querySelectorAll: () => [reviewDlg] }),
    true,
    "Re-opened Send for Review dialog must be dismissed on subsequent saves"
  );
  assert.strictEqual(laterClicks, 2, "Later button must be clicked on the second save too");
}

console.log("✓ dismissSendForReviewDialog dismisses only the open Send for Review modal");

// 2c. Test auto-dismissing Sveltia's generic save-failure dialog for preSave validation blocks
console.log("--- 2c. Testing dismissPreSaveErrorDialog ---");

const {
  dismissPreSaveErrorDialog,
  preSaveBannerState,
  PRE_SAVE_BLOCKED_PREFIX,
  handlePreSaveValidate
} = cmsLabels;

{
  let okClicks = 0;
  let bannerFocusCount = 0;
  let bannerScrollCount = 0;
  const mockBanner = {
    id: "cms-validation-banner",
    hidden: false,
    attributes: {},
    hasAttribute: (k) => Object.hasOwn(mockBanner.attributes, k),
    setAttribute: (k, v) => {
      mockBanner.attributes[k] = v;
    },
    scrollIntoView: () => {
      bannerScrollCount += 1;
    },
    focus: () => {
      bannerFocusCount += 1;
    }
  };

  const preSaveErrorDlg = makeMockDialog({
    open: true,
    text: `Error There was an error while saving the entry. Please try again later. ${PRE_SAVE_BLOCKED_PREFIX}Price: Product price must be greater than $0 (currently blank). OK`,
    buttons: [
      {
        textContent: "OK",
        click: () => {
          okClicks += 1;
          preSaveErrorDlg.open = false;
        }
      }
    ]
  });

  let networkOkClicks = 0;
  const networkErrorDlg = makeMockDialog({
    open: true,
    text: "Error There was an error while saving the entry. Please try again later. GitHub API returned 503 Service Unavailable. OK",
    buttons: [
      {
        textContent: "OK",
        click: () => {
          networkOkClicks += 1;
          networkErrorDlg.open = false;
        }
      }
    ]
  });

  let deleteClicks = 0;
  const deleteDlg = makeMockDialog({
    open: true,
    text: "Delete Entry Are you sure you want to delete this entry? Delete Cancel",
    buttons: [
      { textContent: "Delete", click: () => (deleteClicks += 1) },
      { textContent: "Cancel", click: () => (deleteClicks += 1) }
    ]
  });

  const mockRoot = {
    querySelectorAll: () => [preSaveErrorDlg, networkErrorDlg, deleteDlg],
    getElementById: (id) => (id === "cms-validation-banner" ? mockBanner : null)
  };

  // When suppressErrorDialog is false, even a dialog containing the sentinel must NOT be dismissed
  preSaveBannerState.active = false;
  preSaveBannerState.suppressErrorDialog = false;
  assert.strictEqual(
    dismissPreSaveErrorDialog(mockRoot),
    false,
    "Pre-save error dialog must not be dismissed when suppressErrorDialog is false"
  );
  assert.strictEqual(okClicks, 0, "OK button must not be clicked while suppression is inactive");

  // When suppressErrorDialog is true, only the pre-save error dialog is suppressed
  preSaveBannerState.active = true;
  preSaveBannerState.suppressErrorDialog = true;
  assert.strictEqual(
    dismissPreSaveErrorDialog(mockRoot),
    true,
    "Open pre-save error dialog must be dismissed when suppression is active"
  );
  assert.strictEqual(okClicks, 1, "OK button on pre-save error dialog must be clicked once");
  assert.strictEqual(
    preSaveErrorDlg.style.visibility,
    "hidden",
    "Pre-save error dialog must be hidden before paint"
  );
  assert.strictEqual(
    preSaveBannerState.suppressErrorDialog,
    false,
    "Suppression flag must be cleared after dismissing the pre-save error dialog"
  );
  assert.strictEqual(
    networkOkClicks,
    0,
    "Genuine network/GitHub error dialog must remain open and untouched"
  );
  assert.strictEqual(deleteClicks, 0, "Delete Entry dialog must remain open and untouched");
  assert.strictEqual(
    mockBanner.attributes.tabindex,
    "-1",
    "Validation banner must receive tabindex=-1 before focus"
  );
  assert.strictEqual(bannerFocusCount, 1, "Validation banner must receive focus after dismissal");
  assert.strictEqual(
    bannerScrollCount,
    1,
    "Validation banner must be scrolled into view after dismissal"
  );

  // Closing pass restores visibility and resets dismissal guard even after suppressErrorDialog is cleared
  assert.strictEqual(
    dismissPreSaveErrorDialog({ querySelectorAll: () => [preSaveErrorDlg] }),
    false,
    "Closed dialog pass must return false"
  );
  assert.strictEqual(
    preSaveErrorDlg.style.visibility,
    "",
    "Closed dialog visibility must be restored so reused Sveltia dialogs stay visible for genuine errors"
  );

  // Re-opening the same mounted <dialog> with a genuine network error must stay visible
  preSaveErrorDlg.open = true;
  preSaveErrorDlg.textContent =
    "Error There was an error while saving the entry. Please try again later. Failed to fetch. OK";
  assert.strictEqual(
    dismissPreSaveErrorDialog({ querySelectorAll: () => [preSaveErrorDlg] }),
    false,
    "Reused dialog showing a genuine network error must not be dismissed"
  );
  assert.strictEqual(okClicks, 1, "OK button must not be clicked for genuine network error");

  // handlePreSaveValidate sets suppressErrorDialog=true on blocking errors and clears it on valid saves
  const fakeBanner = {
    hidden: true,
    firstChild: null,
    textContent: "",
    attributes: {},
    hasAttribute: (k) => Object.hasOwn(fakeBanner.attributes, k),
    setAttribute: (k, v) => {
      fakeBanner.attributes[k] = v;
    },
    focus: () => {},
    scrollIntoView: () => {}
  };
  let blockedErr = null;
  try {
    handlePreSaveValidate(
      {
        entry: {
          collection: "products",
          data: {
            id: "new-salve",
            name: "New Salve",
            price: null,
            category: "salves",
            ingredients: []
          }
        }
      },
      { banner: fakeBanner, hash: "#/collections/products/new", context: {} }
    );
  } catch (err) {
    blockedErr = err;
  }
  assert(blockedErr, "handlePreSaveValidate must throw on blocking validation errors");
  assert(
    blockedErr.message.startsWith(PRE_SAVE_BLOCKED_PREFIX),
    "Thrown preSave error must start with PRE_SAVE_BLOCKED_PREFIX"
  );
  assert.strictEqual(
    preSaveBannerState.suppressErrorDialog,
    true,
    "Blocking preSave validation must activate suppressErrorDialog"
  );

  // Valid save clears suppressErrorDialog
  handlePreSaveValidate(
    {
      entry: {
        collection: "products",
        data: {
          id: "valid-salve",
          name: "Valid Salve",
          price: 16,
          category: "salves",
          ingredients: ["Olive oil", "Beeswax"]
        }
      }
    },
    { banner: fakeBanner, hash: "#/collections/products/new", context: {} }
  );
  assert.strictEqual(
    preSaveBannerState.suppressErrorDialog,
    false,
    "Valid preSave validation must clear suppressErrorDialog"
  );
  preSaveBannerState.active = false;
}

console.log("✓ dismissPreSaveErrorDialog suppresses only pre-save validation error modals");

// 2d. Test restoring focus when dismissing #cms-validation-banner (WCAG 2.2 SC 2.4.3)
console.log("--- 2d. Testing validation banner focus restoration on dismiss ---");

{
  const { restoreValidationBannerFocus, clearPreSaveBannerOnEdit, syncVariantValidationBanner } =
    cmsLabels;

  assert.strictEqual(
    typeof restoreValidationBannerFocus,
    "function",
    "admin/cms-labels.js must export restoreValidationBannerFocus"
  );

  function createMockDom() {
    const body = { tagName: "BODY", isConnected: true, focus() {} };
    const documentElement = { tagName: "HTML", isConnected: true, focus() {} };
    const doc = {
      body,
      documentElement,
      activeElement: body,
      buttons: [],
      fields: [],
      headings: [],
      publishBtn: null,
      banner: null,
      createElement(tag) {
        const listeners = {};
        const attributes = {};
        const el = {
          tagName: String(tag).toUpperCase(),
          className: "",
          textContent: "",
          hidden: false,
          disabled: false,
          isConnected: true,
          parentNode: null,
          children: [],
          attributes,
          ownerDocument: doc,
          get firstChild() {
            return this.children[0] || null;
          },
          appendChild(child) {
            child.parentNode = this;
            this.children.push(child);
            return child;
          },
          removeChild(child) {
            const idx = this.children.indexOf(child);
            if (idx !== -1) {
              this.children.splice(idx, 1);
              child.parentNode = null;
            }
            return child;
          },
          setAttribute(k, v) {
            this.attributes[k] = String(v);
          },
          getAttribute(k) {
            return Object.hasOwn(this.attributes, k) ? this.attributes[k] : null;
          },
          hasAttribute(k) {
            return Object.hasOwn(this.attributes, k);
          },
          addEventListener(type, fn) {
            if (!listeners[type]) listeners[type] = [];
            listeners[type].push(fn);
          },
          click() {
            const fns = listeners.click || [];
            for (const fn of fns) fn({ target: this });
          },
          contains(target) {
            if (target === this) return true;
            for (const child of this.children) {
              if (
                child === target ||
                (typeof child.contains === "function" && child.contains(target))
              ) {
                return true;
              }
            }
            return false;
          },
          closest() {
            return null;
          },
          focus() {
            this.focusCount = (this.focusCount || 0) + 1;
            doc.activeElement = this;
          },
          scrollIntoView() {}
        };
        return el;
      },
      getElementById(id) {
        if (id === "cms-validation-banner") return doc.banner;
        if (id === "publish-now-btn") return doc.publishBtn;
        return null;
      },
      querySelector(sel) {
        if (sel === "#cms-validation-banner") return doc.banner;
        if (sel === "#publish-now-btn") return doc.publishBtn;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === "button") return doc.buttons;
        if (sel.includes("input")) return doc.fields;
        if (sel === "h1, h2") return doc.headings;
        return [];
      }
    };

    const banner = doc.createElement("div");
    banner.id = "cms-validation-banner";
    banner.hidden = true;
    banner.classList = {
      classes: new Set(),
      add(c) {
        this.classes.add(c);
      },
      remove(c) {
        this.classes.delete(c);
      },
      contains(c) {
        return this.classes.has(c);
      }
    };
    doc.banner = banner;

    function findDismissButton() {
      const stack = [...banner.children];
      while (stack.length) {
        const node = stack.shift();
        if (node.className === "cms-error-card__dismiss") return node;
        if (node.children && node.children.length) stack.push(...node.children);
      }
      return null;
    }

    return { doc, banner, findDismissButton };
  }

  function makeControl(doc, overrides) {
    const el = doc.createElement((overrides && overrides.tagName) || "button");
    Object.assign(el, overrides || {});
    if (overrides && overrides.attributes) {
      for (const [k, v] of Object.entries(overrides.attributes)) {
        el.setAttribute(k, v);
      }
    }
    return el;
  }

  // 1) Restores saved activeElement when dismissing a blocked-save error banner
  {
    const { doc, banner, findDismissButton } = createMockDom();
    const titleInput = makeControl(doc, { tagName: "INPUT", type: "text", id: "product-name" });
    const saveBtn = makeControl(doc, { tagName: "BUTTON", textContent: "Save" });
    doc.buttons = [saveBtn];
    doc.fields = [titleInput];
    doc.activeElement = titleInput;

    let threw = false;
    try {
      handlePreSaveValidate(
        {
          entry: {
            collection: "products",
            data: {
              id: "bad-salve",
              name: "Bad Salve",
              price: null,
              category: "salves",
              ingredients: []
            }
          }
        },
        { banner, hash: "#/collections/products/entries/bad-salve", context: {} }
      );
    } catch {
      threw = true;
    }
    assert.strictEqual(threw, true, "Blocked preSave validation must throw");
    assert.strictEqual(
      preSaveBannerState.returnFocusEl,
      titleInput,
      "Blocked preSave validation must capture prior activeElement in preSaveBannerState.returnFocusEl"
    );
    assert.strictEqual(
      doc.activeElement,
      banner,
      "Blocked preSave validation must move focus to #cms-validation-banner"
    );

    // Repeated blocked save while focus is inside #cms-validation-banner preserves returnFocusEl
    const firstDismissBtn = findDismissButton();
    assert(firstDismissBtn, "Dismissible error banner must render .cms-error-card__dismiss");
    doc.activeElement = firstDismissBtn;
    try {
      handlePreSaveValidate(
        {
          entry: {
            collection: "products",
            data: {
              id: "bad-salve",
              name: "Bad Salve",
              price: null,
              category: "salves",
              ingredients: []
            }
          }
        },
        { banner, hash: "#/collections/products/entries/bad-salve", context: {} }
      );
    } catch {
      // Expected throw
    }
    assert.strictEqual(
      preSaveBannerState.returnFocusEl,
      titleInput,
      "Repeated blocked save while focus is inside banner must preserve original returnFocusEl"
    );

    const dismissBtn = findDismissButton();
    assert(dismissBtn, "Dismiss button must exist after repeated blocked save");
    doc.activeElement = dismissBtn;
    preSaveBannerState.pendingBannerFocus = true;
    dismissBtn.click();

    assert.strictEqual(banner.hidden, true, "Dismissing banner must hide #cms-validation-banner");
    assert.strictEqual(preSaveBannerState.active, false, "Dismissing banner must clear active");
    assert.strictEqual(
      preSaveBannerState.suppressErrorDialog,
      false,
      "Dismissing banner must clear suppressErrorDialog"
    );
    assert.strictEqual(
      preSaveBannerState.pendingBannerFocus,
      false,
      "Dismissing banner must clear pendingBannerFocus"
    );
    assert.strictEqual(
      preSaveBannerState.returnFocusEl,
      null,
      "Dismissing banner must clear returnFocusEl"
    );
    assert.strictEqual(
      doc.activeElement,
      titleInput,
      "Dismissing banner must restore focus to the saved activeElement"
    );
  }

  // 2) Ignores body, documentElement, banner descendants, and open dialogs when capturing activeElement
  {
    const { doc, banner } = createMockDom();
    const openDialogBtn = makeControl(doc, {
      tagName: "BUTTON",
      closest(sel) {
        if (sel.includes("dialog")) {
          return { tagName: "DIALOG", open: true, hasAttribute: () => true };
        }
        return null;
      }
    });
    for (const ignoredEl of [doc.body, doc.documentElement, banner, openDialogBtn]) {
      preSaveBannerState.returnFocusEl = null;
      doc.activeElement = ignoredEl;
      try {
        handlePreSaveValidate(
          {
            entry: {
              collection: "products",
              data: {
                id: "bad-salve",
                name: "Bad Salve",
                price: null,
                category: "salves",
                ingredients: []
              }
            }
          },
          { banner, hash: "#/collections/products/entries/bad-salve", context: {} }
        );
      } catch {
        // Expected throw
      }
      assert.strictEqual(
        preSaveBannerState.returnFocusEl,
        null,
        "Ignored activeElement targets must not be captured as returnFocusEl"
      );
    }
    preSaveBannerState.active = false;
    preSaveBannerState.suppressErrorDialog = false;
  }

  // 3) Detached or disabled trigger falls back: Save button -> #publish-now-btn -> editor field -> heading
  {
    const { doc, banner } = createMockDom();
    const detachedTrigger = makeControl(doc, { tagName: "BUTTON", isConnected: false });
    const saveBtn = makeControl(doc, { tagName: "BUTTON", textContent: "Save" });
    const publishBtn = makeControl(doc, { tagName: "BUTTON", id: "publish-now-btn" });
    const hiddenInput = makeControl(doc, { tagName: "INPUT", type: "hidden" });
    const disabledInput = makeControl(doc, { tagName: "INPUT", type: "text", disabled: true });
    const overlayInput = makeControl(doc, {
      tagName: "INPUT",
      type: "text",
      closest(sel) {
        return sel.includes("#cms-overlay-dock") ? { id: "cms-overlay-dock" } : null;
      }
    });
    const editorInput = makeControl(doc, { tagName: "INPUT", type: "text", id: "price-field" });
    const editorHeading = makeControl(doc, { tagName: "H1", textContent: "Edit Product" });

    doc.buttons = [saveBtn];
    doc.publishBtn = publishBtn;
    doc.fields = [hiddenInput, disabledInput, overlayInput, editorInput];
    doc.headings = [editorHeading];

    // Detached trigger -> falls back to enabled Save button
    assert.strictEqual(
      restoreValidationBannerFocus(banner, detachedTrigger),
      saveBtn,
      "Detached trigger must fall back to findEditorSaveButton"
    );
    assert.strictEqual(doc.activeElement, saveBtn, "Focus must move to Save button");

    // Disabled Save button -> falls back to enabled & visible #publish-now-btn
    saveBtn.disabled = true;
    assert.strictEqual(
      restoreValidationBannerFocus(banner, detachedTrigger),
      publishBtn,
      "Disabled Save button must fall back to visible, enabled #publish-now-btn"
    );
    assert.strictEqual(doc.activeElement, publishBtn, "Focus must move to #publish-now-btn");

    // Hidden #publish-now-btn -> falls back to first enabled editor field
    publishBtn.hidden = true;
    assert.strictEqual(
      restoreValidationBannerFocus(banner, detachedTrigger),
      editorInput,
      "Hidden #publish-now-btn must fall back to first enabled editor field"
    );
    assert.strictEqual(
      doc.activeElement,
      editorInput,
      "Focus must move to first enabled editor field"
    );

    // Disabled editor field -> falls back to visible heading with tabindex="-1"
    editorInput.disabled = true;
    assert.strictEqual(
      restoreValidationBannerFocus(banner, detachedTrigger),
      editorHeading,
      "When no fields are enabled, must fall back to visible editor heading"
    );
    assert.strictEqual(
      editorHeading.getAttribute("tabindex"),
      "-1",
      "Heading fallback must receive tabindex=-1 before focus"
    );
    assert.strictEqual(doc.activeElement, editorHeading, "Focus must move to editor heading");
  }

  // 4) Warning-only banner dismissal restores focus to fallback when Save becomes disabled
  {
    const { doc, banner, findDismissButton } = createMockDom();
    const saveBtn = makeControl(doc, { tagName: "BUTTON", textContent: "Save" });
    const publishBtn = makeControl(doc, { tagName: "BUTTON", id: "publish-now-btn" });
    doc.buttons = [saveBtn];
    doc.publishBtn = publishBtn;
    doc.activeElement = saveBtn;

    handlePreSaveValidate(
      {
        entry: {
          collection: "products",
          data: {
            id: "warn-salve",
            name: "Warn Salve",
            price: 16,
            category: "salves",
            ingredients: ["Olive oil", "Beeswax"],
            rating: { value: 4.9, count: 3 }
          }
        }
      },
      {
        banner,
        hash: "#/collections/products/entries/warn-salve",
        context: { liveDataUnavailable: true }
      }
    );

    assert.strictEqual(
      banner.hidden,
      false,
      "Warning-only save must display the validation banner"
    );
    assert.strictEqual(
      preSaveBannerState.returnFocusEl,
      saveBtn,
      "Warning-only save must capture the triggering Save button"
    );

    // Sveltia disables Save after a warning-only save succeeds
    saveBtn.disabled = true;
    const dismissBtn = findDismissButton();
    assert(dismissBtn, "Warning-only banner must render .cms-error-card__dismiss");
    doc.activeElement = dismissBtn;
    dismissBtn.click();

    assert.strictEqual(banner.hidden, true, "Dismissing warning banner must hide it");
    assert.strictEqual(
      preSaveBannerState.returnFocusEl,
      null,
      "Dismissing warning banner must clear returnFocusEl"
    );
    assert.strictEqual(
      doc.activeElement,
      publishBtn,
      "Dismissing warning banner when Save is disabled must fall back to #publish-now-btn"
    );
  }

  // 5) State cleanup on valid save, user edit, and route change
  {
    const { doc, banner } = createMockDom();
    const trigger = makeControl(doc, { tagName: "INPUT", type: "text" });
    doc.activeElement = trigger;

    // Valid save clears returnFocusEl
    preSaveBannerState.active = true;
    preSaveBannerState.pendingBannerFocus = true;
    preSaveBannerState.returnFocusEl = trigger;
    handlePreSaveValidate(
      {
        entry: {
          collection: "products",
          data: {
            id: "clean-salve",
            name: "Clean Salve",
            price: 16,
            category: "salves",
            ingredients: ["Olive oil", "Beeswax"]
          }
        }
      },
      { banner, hash: "#/collections/products/entries/clean-salve", context: {} }
    );
    assert.strictEqual(
      preSaveBannerState.returnFocusEl,
      null,
      "Valid save must clear returnFocusEl"
    );
    assert.strictEqual(
      preSaveBannerState.pendingBannerFocus,
      false,
      "Valid save must clear pendingBannerFocus"
    );

    // User edit clears returnFocusEl
    preSaveBannerState.active = true;
    preSaveBannerState.suppressErrorDialog = true;
    preSaveBannerState.pendingBannerFocus = true;
    preSaveBannerState.returnFocusEl = trigger;
    clearPreSaveBannerOnEdit();
    assert.strictEqual(preSaveBannerState.active, false, "User edit must clear active");
    assert.strictEqual(
      preSaveBannerState.returnFocusEl,
      null,
      "User edit must clear returnFocusEl"
    );
    assert.strictEqual(
      preSaveBannerState.pendingBannerFocus,
      false,
      "User edit must clear pendingBannerFocus"
    );

    // Route change clears returnFocusEl (while same route preserves it)
    preSaveBannerState.active = true;
    preSaveBannerState.route = "#/collections/products/entries/clean-salve";
    preSaveBannerState.pendingBannerFocus = true;
    preSaveBannerState.returnFocusEl = trigger;
    syncVariantValidationBanner(doc, "#/collections/products/entries/clean-salve");
    assert.strictEqual(
      preSaveBannerState.returnFocusEl,
      trigger,
      "Same-route sync must preserve returnFocusEl while pre-save banner is active"
    );
    syncVariantValidationBanner(doc, "#/collections/products");
    assert.strictEqual(preSaveBannerState.active, false, "Route change must clear active");
    assert.strictEqual(
      preSaveBannerState.returnFocusEl,
      null,
      "Route change must clear returnFocusEl"
    );
    assert.strictEqual(
      preSaveBannerState.pendingBannerFocus,
      false,
      "Route change must clear pendingBannerFocus"
    );
  }
}

console.log("✓ Validation banner dismiss focus restoration & state cleanup verified");

// 3. Test admin/config.yml invariants
console.log("--- 3. Testing admin/config.yml invariants ---");

const configContent = fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8");
const config = yaml.load(configContent);

const productsCollection = config.collections.find((c) => c.name === "products");
assert(productsCollection, "products collection must exist in admin/config.yml");

const ingredientsLabelField = productsCollection.fields.find((f) => f.name === "ingredientsLabel");
assert.strictEqual(
  ingredientsLabelField,
  undefined,
  "ingredientsLabel field must NOT exist in admin/config.yml"
);

const ingredientsField = productsCollection.fields.find((f) => f.name === "ingredients");
assert(ingredientsField, "ingredients field must exist in admin/config.yml");
assert(
  !/etsy/i.test(ingredientsField.hint || ""),
  "ingredients field must NOT contain the legacy Etsy migration hint"
);
assert(
  /won't publish a product without it/.test(ingredientsField.hint || ""),
  "the ingredients hint says a product cannot publish without them (qa-check refuses it)"
);
assert.strictEqual(
  ingredientsField.collapsed,
  true,
  "ingredients list must be collapsed by default to keep product forms scannable"
);
assert.strictEqual(
  ingredientsField.summary,
  "{{fields.ingredient}}",
  "ingredients list must define summary '{{fields.ingredient}}'"
);
assert.deepStrictEqual(
  ingredientsField.field,
  { name: "ingredient", label: "Ingredient", widget: "string" },
  "ingredients list must declare a single child string field to prevent comma-splitting blends"
);
const keywordsField = productsCollection.fields.find((f) => f.name === "keywords");
assert.strictEqual(
  keywordsField && keywordsField.collapsed,
  true,
  "keywords list must be collapsed by default"
);
assert.strictEqual(
  keywordsField && keywordsField.summary,
  "{{fields.keyword}}",
  "keywords list must define summary '{{fields.keyword}}'"
);
assert.deepStrictEqual(
  keywordsField && keywordsField.field,
  { name: "keyword", label: "Keyword", widget: "string" },
  "keywords list must declare a single child string field for row-based editing"
);

// Recursive schema guard: every widget: list in admin/config.yml must declare
// field, fields, or types so Sveltia CMS never falls back to a comma-delimited input.
{
  const bareListPaths = [];
  let inspectedListWidgets = 0;

  const inspectFields = (fields, prefix) => {
    if (!Array.isArray(fields)) return;
    for (const f of fields) {
      if (!f || typeof f !== "object") continue;
      const fieldPath = prefix ? `${prefix}.${f.name || "<unnamed>"}` : f.name || "<unnamed>";
      if (f.widget === "list") {
        inspectedListWidgets += 1;
        if (!f.field && !f.fields && !f.types) {
          bareListPaths.push(fieldPath);
        }
      }
      if (f.field) inspectFields([f.field], fieldPath);
      if (f.fields) inspectFields(f.fields, fieldPath);
      if (Array.isArray(f.types)) {
        for (const t of f.types) {
          if (t && t.fields) inspectFields(t.fields, `${fieldPath}[${t.name || "<unnamed>"}]`);
        }
      }
    }
  };

  for (const col of config.collections || []) {
    if (!col) continue;
    if (col.fields) inspectFields(col.fields, `collections.${col.name}`);
    if (Array.isArray(col.files)) {
      for (const file of col.files) {
        if (file && file.fields) {
          inspectFields(file.fields, `collections.${col.name}.${file.name}`);
        }
      }
    }
  }
  for (const singleton of config.singletons || []) {
    if (singleton && singleton.fields) {
      inspectFields(singleton.fields, `singletons.${singleton.name}`);
    }
  }

  assert(
    inspectedListWidgets >= 20,
    `Expected recursive bare-list guard to inspect >= 20 list widgets, found ${inspectedListWidgets}`
  );
  assert.deepStrictEqual(
    bareListPaths,
    [],
    `Found bare widget: list field(s) omitting field/fields/types in admin/config.yml: ${bareListPaths.join(", ")}`
  );
}
assert(
  productsCollection.view_filters.some((f) => f.label === "Low Stock (1–5)"),
  "products collection must include a Low Stock (1–5) view filter"
);
const contentSingleton = config.singletons.find((s) => s && s.name === "content");
const siteObject = contentSingleton && contentSingleton.fields.find((f) => f.name === "site");
assert.strictEqual(
  siteObject && siteObject.collapsed,
  true,
  "content.site must be collapsed by default so Site Settings opens as a scannable table of contents"
);
const eventsSingleton = config.singletons.find((s) => s && s.name === "events");
const upcomingList = eventsSingleton && eventsSingleton.fields.find((f) => f.name === "upcoming");
assert.strictEqual(
  upcomingList && upcomingList.minimize_collapsed,
  undefined,
  "events.upcoming must not collapse the entire list with minimize_collapsed so upcoming dates stay visible at a glance"
);
assert.deepStrictEqual(
  config.backend && config.backend.auth_methods,
  ["oauth", "token"],
  "backend.auth_methods must be [oauth, token] so /admin offers both GitHub OAuth and token sign-in"
);
assert.deepStrictEqual(
  config.media_libraries &&
    config.media_libraries.default &&
    config.media_libraries.default.config &&
    config.media_libraries.default.config.folders,
  ["global"],
  "Sveltia 5.26.2 default media library must scope folders to [global]"
);
assert.strictEqual(
  upcomingList && upcomingList.add_to_top,
  true,
  "events.upcoming must enable add_to_top for mobile-friendly additions"
);

{
  const soloVoiceContentSingleton = (config.singletons || []).find((s) => s.name === "content");
  assert(soloVoiceContentSingleton, "content singleton must exist in admin/config.yml");
  const homeField = (soloVoiceContentSingleton.fields || []).find((f) => f.name === "home");
  const homeFindUsField = ((homeField && homeField.fields) || []).find((f) => f.name === "findUs");
  assert.strictEqual(
    homeFindUsField && homeFindUsField.label,
    "“Popping Up In The Wild” section",
    "home.findUs label must match solo-maker first-person heading in content.json"
  );
  const aboutField = (soloVoiceContentSingleton.fields || []).find((f) => f.name === "about");
  const aboutCommunityField = ((aboutField && aboutField.fields) || []).find(
    (f) => f.name === "community"
  );
  assert.strictEqual(
    aboutCommunityField && aboutCommunityField.label,
    "“Find Me In The Wild” section",
    "about.community label must match solo-maker first-person heading in content.json"
  );
}

console.log("✓ admin/config.yml is clean of ingredientsLabel and Etsy hint");

// 4. Test protection-keychain and other products in built assets
console.log("--- 4. Testing built PDP and search data invariants ---");

const sandboxWindow = {};
["assets/js/products-data.js", "assets/js/events-data.js", "assets/js/search-data.js"].forEach(
  (rel) => {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    new Function("window", src)(sandboxWindow);
  }
);
const searchData = sandboxWindow.YL_SEARCH_INDEX;
assert(searchData && Array.isArray(searchData.products), "window.YL_SEARCH_INDEX must be hydrated");

/* The heading follows the product's category, whichever products there are. */
const fixedProducts = require("./fixtures/catalog/products.json").products;
const fixedLabel = (id) => resolveIngredientsLabel(fixedProducts.find((p) => p.id === id));
assert.strictEqual(fixedLabel("protection-keychain"), "Materials", "a keychain has Materials");
assert.strictEqual(fixedLabel("frankincense-salve"), "Ingredients", "a salve has Ingredients");

const liveProducts = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
).products;
const listed = liveProducts.filter((p) => p.ingredients && p.ingredients.length);
assert(listed.length >= 10, `${listed.length} products list ingredients or materials to check`);
listed.forEach((p) => {
  const label = resolveIngredientsLabel(p);
  const item = searchData.products.find((x) => x.id === p.id);
  assert(item, `${p.id} must exist in search-data.js`);
  assert.strictEqual(item.ingredientsLabel, label, `${p.id} must be labelled ${label} in search`);
  const html = fs.readFileSync(path.join(ROOT, `products/${p.id}.html`), "utf8");
  assert(
    html.includes(`<h2 class="pdp-section-title">${label}</h2>`),
    `${p.id} PDP must contain the ${label} heading`
  );
});

console.log("✓ Built PDPs and search data reflect automatic category headings");

// 5. Test resolveCmsViewState and mobile CMS / Fulfillment CSS invariants
console.log("--- 5. Testing resolveCmsViewState & mobile CMS CSS invariants ---");

const { resolveCmsViewState } = cmsLabels;

assert.strictEqual(resolveCmsViewState(""), "home", "Empty hash must resolve to 'home'");
assert.strictEqual(resolveCmsViewState("#"), "home", "'#' hash must resolve to 'home'");
assert.strictEqual(resolveCmsViewState("#/"), "home", "'#/' hash must resolve to 'home'");
assert.strictEqual(
  resolveCmsViewState("#/collections"),
  "home",
  "'#/collections' must resolve to 'home'"
);
assert.strictEqual(
  resolveCmsViewState("#/collections/"),
  "home",
  "'#/collections/' must resolve to 'home'"
);
assert.strictEqual(
  resolveCmsViewState("#/collections/products"),
  "collection-list",
  "'#/collections/products' must resolve to 'collection-list'"
);
assert.strictEqual(
  resolveCmsViewState("#/collections/journal"),
  "collection-list",
  "'#/collections/journal' must resolve to 'collection-list'"
);
assert.strictEqual(
  resolveCmsViewState("#/collections/products/entries/cleansing-spray"),
  "editor",
  "Product entry editor route must resolve to 'editor'"
);
assert.strictEqual(
  resolveCmsViewState("#/collections/products/new"),
  "editor",
  "New product route must resolve to 'editor'"
);
assert.strictEqual(
  resolveCmsViewState("#/collections/_singletons/entries/events"),
  "editor",
  "Singleton editor route must resolve to 'editor'"
);
assert.strictEqual(
  resolveCmsViewState("#/collections/products/entries/cleansing-spray?tab=preview"),
  "editor",
  "Product entry editor route with query string must resolve to 'editor'"
);
for (const tabBarHash of [
  "#/assets",
  "#/assets/",
  "#/assets/photos",
  "#/assets/photos/",
  "#/assets?q=salve",
  "#/menu",
  "#/menu/",
  "#/search",
  "#/search?q=salve",
  "#/settings",
  "#/settings/",
  "#/unknown-route"
]) {
  assert.strictEqual(
    resolveCmsViewState(tabBarHash),
    "tab-bar",
    `Top-level tab-bar or fallback route '${tabBarHash}' must resolve to 'tab-bar'`
  );
}

const adminCss = fs.readFileSync(path.join(ROOT, "admin/admin.css"), "utf8");
const previewCss = fs.readFileSync(path.join(ROOT, "admin/preview.css"), "utf8");
const adminHtml = fs.readFileSync(path.join(ROOT, "admin/index.html"), "utf8");
assert(
  adminCss.includes(
    'button[aria-controls][aria-label="Expand"]:not(.combobox button):not(.select button)'
  ),
  "admin/admin.css must scope Expand button styling to [aria-controls] and exclude .combobox/.select"
);
/* The Help page names buttons and fields in <b>. One the editor no longer has
   sends the owner looking for something that is not there, which is how the long
   guide went wrong. */
const helpHtml = fs.readFileSync(path.join(ROOT, "admin/help.html"), "utf8");
assert(
  /id="admin-help-link"[^>]*href="help\.html"[^>]*target="_blank"[^>]*rel="noopener"/.test(
    adminHtml
  ),
  "the editor links to its help page, in a new tab with rel=noopener so an unsaved edit survives"
);
assert(
  /<meta\s+name="viewport"\s+content="[^"]*viewport-fit=cover[^"]*"/i.test(adminHtml),
  "admin/index.html viewport meta tag must include viewport-fit=cover"
);
assert(
  /<div\s+id="cms-overlay-dock"\s+class="cms-overlay-dock">[\s\S]*?<div\s+class="cms-banner-stack">[\s\S]*?id="publish-now-control"/i.test(
    adminHtml
  ),
  "admin/index.html must group .cms-banner-stack and #publish-now-control inside #cms-overlay-dock"
);
assert(
  adminCss.includes('.admin-help-link[data-cms-view="editor"]') &&
    !/\.admin-help-link\[data-cms-view="editor"\]\s*\{[^}]*display\s*:\s*none/i.test(adminCss) &&
    /\.admin-help-link\[data-cms-view="editor"\]\s*\{[^}]*min-height\s*:\s*32px/i.test(adminCss),
  "admin/admin.css must keep #admin-help-link visible as a compact pill on desktop entry editors"
);
assert(
  /\.cms-overlay-dock\s*\{[^}]*display\s*:\s*flex[^}]*flex-direction\s*:\s*column[^}]*pointer-events\s*:\s*none/is.test(
    adminCss
  ),
  "admin/admin.css must style .cms-overlay-dock as a flex column with pointer-events: none"
);
assert(
  !/body:has\(#publish-now-control[^)]*\)[^{]*\.cms-banner-stack/i.test(adminCss),
  "admin/admin.css must not use hardcoded body:has(#publish-now-control...) bottom offsets for .cms-banner-stack"
);
assert(
  adminCss.includes("env(safe-area-inset-bottom") &&
    adminCss.includes("env(safe-area-inset-left") &&
    adminCss.includes("env(safe-area-inset-right") &&
    adminCss.includes("var(--cms-keyboard-offset, 0px)"),
  "admin/admin.css must apply safe-area insets and --cms-keyboard-offset to bottom-anchored overlays"
);
const mobileMediaMatch = adminCss.match(/@media\s*\(max-width:\s*767px\)\s*\{([\s\S]*?)\n\}/);
assert(mobileMediaMatch, "admin/admin.css must define @media (max-width: 767px) rules");
assert(
  mobileMediaMatch[1].includes(
    "bottom: calc(64px + env(safe-area-inset-bottom, 0px) + var(--cms-keyboard-offset, 0px))"
  ) &&
    mobileMediaMatch[1].includes('.fulfillment-link[data-cms-view="collection-list"]') &&
    mobileMediaMatch[1].includes("100vh") &&
    mobileMediaMatch[1].includes("100dvh") &&
    mobileMediaMatch[1].includes("max-height: min(40vh, 240px)") &&
    mobileMediaMatch[1].includes("max-height: min(40dvh, 240px)"),
  "admin/admin.css @media (max-width: 767px) must keep narrow-viewport bottom-bar positioning, collection-list hiding, and dvh/vh fallbacks"
);
const shortLandscapeMediaMatch = adminCss.match(
  /@media\s*\(max-height:\s*500px\)\s*\{([\s\S]*?)\n\}/
);
assert(
  shortLandscapeMediaMatch,
  "admin/admin.css must define @media (max-height: 500px) short-viewport rules"
);
assert(
  shortLandscapeMediaMatch[1].includes("120px + env(safe-area-inset-bottom, 0px)") &&
    !shortLandscapeMediaMatch[1].includes('.fulfillment-link[data-cms-view="collection-list"]'),
  'admin/admin.css @media (max-height: 500px) must keep 120px sidebar bottom clearance and must not hide .fulfillment-link[data-cms-view="collection-list"]'
);
const wideTouchHelpMatch = adminCss.match(
  /@media\s*\(min-width:\s*768px\)\s+and\s+\(pointer:\s*coarse\),\s*\(min-width:\s*768px\)\s+and\s+\(any-pointer:\s*coarse\),\s*\(min-width:\s*768px\)\s+and\s+\(max-height:\s*500px\)\s*\{([\s\S]*?)\n\}/
);
assert(
  wideTouchHelpMatch &&
    wideTouchHelpMatch[1].includes(
      '.admin-help-link:not([data-cms-view="editor"]):not([data-cms-view="tab-bar"])'
    ) &&
    wideTouchHelpMatch[1].includes(
      "bottom: calc(66px + env(safe-area-inset-bottom, 0px) + var(--cms-keyboard-offset, 0px))"
    ),
  "admin/admin.css must stack #admin-help-link at 66px on wide touch/short viewports while excluding editor and tab-bar views"
);
const wideTabBarHelpMatch = adminCss.match(/@media\s*\(min-width:\s*768px\)\s*\{([\s\S]*?)\n\}/);
assert(
  wideTabBarHelpMatch &&
    wideTabBarHelpMatch[1].includes('.admin-help-link[data-cms-view="tab-bar"]') &&
    wideTabBarHelpMatch[1].includes(
      "bottom: calc(14px + env(safe-area-inset-bottom, 0px) + var(--cms-keyboard-offset, 0px))"
    ),
  'admin/admin.css must dock .admin-help-link[data-cms-view="tab-bar"] at 14px for min-width: 768px'
);
assert(
  /\.cms-overlay-dock\s*\{[^}]*100vh[\s\S]*?100dvh/i.test(adminCss) &&
    /\.cms-validation-banner\s*\{[^}]*min\(60vh,\s*420px\)[\s\S]*?min\(60dvh,\s*420px\)/i.test(
      adminCss
    ) &&
    /\.unsaved-guard-dialog\s*\{[^}]*100vh[\s\S]*?100dvh[\s\S]*?overflow-y:\s*auto/i.test(adminCss),
  "admin/admin.css must declare dvh with vh fallbacks on .cms-overlay-dock, .cms-validation-banner, and .unsaved-guard-dialog with overflow-y: auto"
);
const overlayTouchMediaMatch = adminCss.match(
  /@media\s*\(max-width:\s*767px\),\s*\(pointer:\s*coarse\),\s*\(any-pointer:\s*coarse\),\s*\(max-height:\s*500px\)\s*\{([\s\S]*?)\n\}/
);
assert(
  overlayTouchMediaMatch,
  "admin/admin.css must define @media (max-width: 767px), (pointer: coarse), (any-pointer: coarse), (max-height: 500px) overlay touch rules"
);
for (const mobileSelector of [
  ".fulfillment-link",
  ".admin-help-link",
  '.admin-help-link[data-cms-view="editor"]',
  ".publish-now-btn",
  ".cms-error-card__dismiss",
  ".unsaved-guard-btn"
]) {
  assert(
    overlayTouchMediaMatch[1].includes(mobileSelector) &&
      overlayTouchMediaMatch[1].includes("min-width: 44px") &&
      overlayTouchMediaMatch[1].includes("min-height: 44px"),
    `admin/admin.css @media (max-width: 767px), (pointer: coarse), (any-pointer: coarse), (max-height: 500px) must enforce 44x44px touch targets including ${mobileSelector}`
  );
}
const sveltiaTouchMediaMatch = adminCss.match(
  /@media\s*\(max-width:\s*768px\),\s*\(pointer:\s*coarse\),\s*\(any-pointer:\s*coarse\),\s*\(max-height:\s*500px\)\s*\{([\s\S]*?)\n\}/
);
assert(
  sveltiaTouchMediaMatch,
  "admin/admin.css must define @media (max-width: 768px), (pointer: coarse), (any-pointer: coarse), (max-height: 500px) Sveltia Light DOM touch rules"
);
assert(
  sveltiaTouchMediaMatch[1].includes("font-size: 16px !important") &&
    sveltiaTouchMediaMatch[1].includes("min-height: 44px !important") &&
    sveltiaTouchMediaMatch[1].includes("min-width: 44px !important"),
  "admin/admin.css @media (max-width: 768px), (pointer: coarse), (any-pointer: coarse), (max-height: 500px) must retain 44px touch targets and the 16px input font floor"
);
const previewTouchMediaMatch = previewCss.match(
  /@media\s*\(max-width:\s*540px\),\s*\(pointer:\s*coarse\),\s*\(any-pointer:\s*coarse\),\s*\(max-height:\s*500px\)\s*\{([\s\S]*?)\n\}/
);
assert(
  previewTouchMediaMatch,
  "admin/preview.css must define @media (max-width: 540px), (pointer: coarse), (any-pointer: coarse), (max-height: 500px) preview iframe touch rules"
);
for (const previewSelector of [
  ".cms-free-gift-chip",
  ".cms-free-gift-ingredients-toggle",
  ".cms-gift-wrap-row",
  ".cms-preview-theme-btn",
  ".cms-section-tab",
  ".cms-pdp-summary",
  ".cms-faq-item summary"
]) {
  assert(
    previewTouchMediaMatch[1].includes(previewSelector) &&
      previewTouchMediaMatch[1].includes("min-height: 44px") &&
      previewTouchMediaMatch[1].includes("min-width: 44px"),
    `admin/preview.css @media (max-width: 540px), (pointer: coarse), (any-pointer: coarse), (max-height: 500px) must enforce 44px touch targets including ${previewSelector}`
  );
}
assert(
  !/\.admin-help-link\[data-cms-view="collection-list"\][^{]*\{[^}]*display\s*:\s*none/i.test(
    adminCss
  ),
  "admin/admin.css must keep #admin-help-link visible on mobile collection lists"
);
assert(
  /@media\s+print\s*\{[\s\S]*?\.admin-help-link[\s\S]*?\.cms-overlay-dock[\s\S]*?display\s*:\s*none\s*!important/i.test(
    adminCss
  ),
  "admin/admin.css must keep .admin-help-link and .cms-overlay-dock hidden in @media print"
);
const screenText = (html) =>
  html
    .replace(/&amp;/g, "&")
    .replace(/&\w+;|&#\d+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const onScreen = new Set(["Save", "New", "Delete"]); // Sveltia's own buttons
(function collect(node) {
  if (Array.isArray(node)) node.forEach(collect);
  else if (node && typeof node === "object") {
    if (typeof node.label === "string") onScreen.add(screenText(node.label));
    Object.values(node).forEach(collect);
  }
})(config);
const adminScreens = screenText(
  adminHtml.replace(/<[^>]*>/g, "|") +
    "|" +
    fs
      .readFileSync(path.join(ROOT, "admin/fulfillment.js"), "utf8")
      .replace(/<\/?[a-zA-Z][^>]*>/g, "|")
);
const helpNames = [...helpHtml.matchAll(/<b>([\s\S]*?)<\/b>/g)].map((m) => screenText(m[1]));
assert(helpNames.length >= 40, `the help page names ${helpNames.length} things on screen`);
const unknownNames = helpNames.filter(
  (name) =>
    !onScreen.has(name) &&
    !adminScreens.includes(name) &&
    !fs.readFileSync(path.join(ROOT, "admin/cms-labels.js"), "utf8").includes(`"${name}"`)
);
assert.deepStrictEqual(unknownNames, [], "every name on the help page is one the editor shows");
[...helpHtml.matchAll(/href="#([\w-]+)"/g)].forEach((m) => {
  assert(helpHtml.includes(`id="${m[1]}"`), `the help page's #${m[1]} link goes somewhere`);
});

const helpNameSet = new Set(helpNames);
for (const requiredHelpLabel of [
  "Save as draft",
  "Drafts",
  "Reply from Savanna",
  "Customer photos",
  "Wholesale & Stockists"
]) {
  assert(
    helpNameSet.has(requiredHelpLabel),
    `admin/help.html must document <b>${requiredHelpLabel}</b>`
  );
}

const helpCss = fs.readFileSync(path.join(ROOT, "admin/help.css"), "utf8");
assert(
  /<meta\s+name="viewport"\s+content="[^"]*viewport-fit=cover[^"]*"/i.test(helpHtml),
  "admin/help.html viewport meta tag must include viewport-fit=cover"
);
assert(
  /<body\s+id="top">/i.test(helpHtml) &&
    /<header\s+class="top-bar">[\s\S]*?class="back"[\s\S]*?href="#top"[\s\S]*?<\/header>/i.test(
      helpHtml
    ),
  "admin/help.html must define id=top and a sticky top-bar header with .back and a #top anchor"
);
for (const insetToken of [
  "env(safe-area-inset-top",
  "env(safe-area-inset-bottom",
  "env(safe-area-inset-left",
  "env(safe-area-inset-right"
]) {
  assert(helpCss.includes(insetToken), `admin/help.css must include ${insetToken}`);
}
assert(
  /\.top-bar\s*\{[^}]*position\s*:\s*sticky[^}]*top\s*:\s*0/is.test(helpCss),
  "admin/help.css must style .top-bar with position: sticky; top: 0"
);
assert(
  /section\[id\]\s*\{[^}]*scroll-margin-top\s*:[^;]*env\(safe-area-inset-top/is.test(helpCss),
  "admin/help.css must set scroll-margin-top with env(safe-area-inset-top) on section[id]"
);
assert(
  /a:focus-visible\s*\{[^}]*outline\s*:\s*2px\s+solid\s+var\(--accent\)[^}]*outline-offset\s*:\s*2px/is.test(
    helpCss
  ),
  "admin/help.css must define a:focus-visible with a 2px solid var(--accent) outline and 2px offset"
);
assert(
  /\.back,\s*\n\.back-to-top\s*\{[^}]*min-height\s*:\s*44px/is.test(helpCss) &&
    /nav\s+a\s*\{[^}]*min-height\s*:\s*44px/is.test(helpCss),
  "admin/help.css must enforce min-height: 44px on .back, .back-to-top, and nav a"
);

/* Validate CMS navigation paths in docs/EDITING-GUIDE.md against labels from
   admin/config.yml and admin UI screens, while ignoring external UI paths
   (e.g. Stripe → ..., Square Dashboard → ...). */
const editingGuide = fs.readFileSync(path.join(ROOT, "docs/EDITING-GUIDE.md"), "utf8");
const setupGuide = fs.readFileSync(path.join(ROOT, "docs/SETUP-GUIDE.md"), "utf8");
for (const staleString of [
  "⚙️ Site Settings",
  "Site settings → Shop",
  "Live Instagram Feed",
  "Sign in to the CMS",
  "yourdomain.com/admin"
]) {
  assert(
    !editingGuide.includes(staleString),
    `docs/EDITING-GUIDE.md must not contain stale string "${staleString}"`
  );
}
for (const [guideName, guideText] of [
  ["docs/EDITING-GUIDE.md", editingGuide],
  ["docs/SETUP-GUIDE.md", setupGuide]
]) {
  for (const staleString of [
    "Have a code?",
    "Promo code + gift card notice",
    "⚙️ Site Settings",
    "Site Settings → ⚙️ Site Settings",
    "Site Settings → Emails to me →",
    "Site settings → Shop →",
    "in the **Emails to me** group"
  ]) {
    assert(
      !guideText.includes(staleString),
      `${guideName} must not contain stale string "${staleString}"`
    );
  }
}

const cmsLabelsSource = fs.readFileSync(path.join(ROOT, "admin/cms-labels.js"), "utf8");
const cmsRoots = new Set(["Orders & Fulfillment"]);
for (const entry of [...(config.collections || []), ...(config.singletons || [])]) {
  if (typeof entry.label === "string") cmsRoots.add(screenText(entry.label));
}
const cmsRootsLower = new Map([...cmsRoots].map((r) => [r.toLowerCase(), r]));
const allOnScreenLabels = [...onScreen];
const isKnownCmsLabel = (label) => {
  if (
    onScreen.has(label) ||
    adminScreens.includes(label) ||
    cmsLabelsSource.includes(`"${label}"`)
  ) {
    return true;
  }
  if (label.endsWith("…")) {
    const prefix = label.slice(0, -1).trim();
    return prefix.length > 0 && allOnScreenLabels.some((candidate) => candidate.startsWith(prefix));
  }
  return false;
};

const guidePathsChecked = [];
const unknownGuideSegments = [];

// 1. Check inline bold/parenthesized CMS paths (allowing soft line wraps).
const rootAlternation = [...cmsRoots]
  .map((r) => r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");
const boldGuidePaths = [...editingGuide.matchAll(/\*\*([^*]+?(?:→|->)[^*]+?)\*\*/g)].map((m) =>
  m[1].replace(/\s+/g, " ").trim()
);
for (const rawBold of boldGuidePaths) {
  const rootMatch = rawBold.match(new RegExp(`(${rootAlternation})\\s*(?:→|->)\\s*(.+)$`, "i"));
  if (!rootMatch) continue;
  const segments = [rootMatch[1], ...rootMatch[2].split(/\s*(?:→|->)\s*/)]
    .map((s) => s.replace(/[):.,]+$/, "").trim())
    .filter(Boolean);
  guidePathsChecked.push(segments.join(" → "));
  const canonicalRoot = cmsRootsLower.get(segments[0].toLowerCase());
  if (!canonicalRoot || canonicalRoot !== segments[0]) {
    unknownGuideSegments.push(`${segments[0]} (expected ${canonicalRoot || "known CMS root"})`);
  }
  for (const seg of segments.slice(1)) {
    if (!isKnownCmsLabel(seg)) {
      unknownGuideSegments.push(`${segments.join(" → ")} -> "${seg}"`);
    }
  }
}

// 2. Check backtick-segmented CMS paths (e.g. Quick Reference & settings tables).
for (const line of editingGuide.split("\n")) {
  if (!line.includes("→") && !line.includes("->")) continue;
  const cells = line.startsWith("|") ? line.split("|").map((c) => c.trim()) : [line];
  for (const cell of cells) {
    if (!cell.includes("`") || (!cell.includes("→") && !cell.includes("->"))) continue;
    const rootTickRe = new RegExp(`\`(${rootAlternation})\`\\s*(?:→|->)`, "gi");
    let m;
    while ((m = rootTickRe.exec(cell)) !== null) {
      // Skip matches that appear mid-chain after an external root (e.g. Stripe → `Products` → ...).
      const beforeMatch = cell.slice(0, m.index).trimEnd();
      if (beforeMatch.endsWith("→") || beforeMatch.endsWith("->")) continue;
      const tail = cell.slice(m.index);
      const rawSegments = tail.split(/\s*(?:→|->)\s*/);
      const rootText = m[1].trim();
      const canonicalRoot = cmsRootsLower.get(rootText.toLowerCase());
      const parsedLabels = [rootText];
      if (!canonicalRoot || canonicalRoot !== rootText) {
        unknownGuideSegments.push(`${rootText} (expected ${canonicalRoot || "known CMS root"})`);
      }
      for (const seg of rawSegments.slice(1)) {
        // Strip parenthetical notes outside backticks (e.g. "(add option with `priceDelta`)")
        // without stripping parentheses inside label names like `Variants (Sizes / Scents)`.
        const outsideParen = seg.replace(/\s+\([^`]*`[^`]*`[^)]*\)/g, "");
        for (const tick of outsideParen.matchAll(/`([^`]+)`/g)) {
          const label = screenText(tick[1]);
          parsedLabels.push(label);
          if (!isKnownCmsLabel(label)) {
            unknownGuideSegments.push(`${tail.trim()} -> "${label}"`);
          }
        }
      }
      guidePathsChecked.push(parsedLabels.join(" → "));
    }
  }
}

assert(
  guidePathsChecked.length >= 15,
  `docs/EDITING-GUIDE.md path check must validate at least 15 CMS paths (checked ${guidePathsChecked.length})`
);
assert.deepStrictEqual(
  unknownGuideSegments,
  [],
  "every CMS navigation path segment in docs/EDITING-GUIDE.md must match an on-screen label"
);

// 3. Validate bold field labels inside the Seasonal Hiatus and Quiz walkthroughs
//    against their exact admin/config.yml widget schemas so renamed or removed fields fail.
{
  const collectLabels = (node, out = new Set()) => {
    if (Array.isArray(node)) node.forEach((item) => collectLabels(item, out));
    else if (node && typeof node === "object") {
      if (typeof node.label === "string") out.add(screenText(node.label));
      Object.values(node).forEach((val) => collectLabels(val, out));
    }
    return out;
  };

  const extractEditingSection = (heading) => {
    const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = editingGuide.match(
      new RegExp(`^${escaped}\\n([\\s\\S]*?)(?=\\n#### |\\n---(?:\\n|$)|(?![\\s\\S]))`, "m")
    );
    assert(match, `docs/EDITING-GUIDE.md must contain section "${heading}"`);
    return match[1];
  };

  const seasonalNoticeField =
    siteObject && siteObject.fields.find((f) => f && f.name === "seasonalNotice");
  assert(seasonalNoticeField, "admin/config.yml must define content.site.seasonalNotice");
  const seasonalNoticeLabels = collectLabels(seasonalNoticeField);
  assert(
    seasonalNoticeLabels.size >= 5,
    `admin/config.yml seasonalNotice must expose at least 5 labels (found ${seasonalNoticeLabels.size})`
  );

  const seasonalSection = extractEditingSection("#### F. Seasonal Hiatus & Shipping Delay Notice");
  const seasonalBoldLabels = [...seasonalSection.matchAll(/\*\*([^*]+)\*\*/g)]
    .map((m) => screenText(m[1]))
    .filter((label) => !label.includes("→") && !label.includes("->"));
  assert(
    seasonalBoldLabels.length >= 6,
    `Seasonal Hiatus walkthrough must list at least 6 bold CMS labels (found ${seasonalBoldLabels.length})`
  );
  const unknownSeasonalLabels = seasonalBoldLabels.filter(
    (label) => label !== "Save" && !seasonalNoticeLabels.has(label)
  );
  assert.deepStrictEqual(
    unknownSeasonalLabels,
    [],
    "every bold label in the Seasonal Hiatus walkthrough must match an admin/config.yml seasonalNotice label"
  );
  for (const expectedSeasonalLabel of [
    "Turn on seasonal notice",
    "Notice message",
    "Notice link (optional)",
    "Show in cart drawer",
    "Show banner at top of site"
  ]) {
    assert(
      seasonalBoldLabels.includes(expectedSeasonalLabel),
      `Seasonal Hiatus walkthrough must document **${expectedSeasonalLabel}**`
    );
  }

  const quizSingleton = config.singletons.find((s) => s && s.name === "quiz");
  assert(quizSingleton, "admin/config.yml must define the quiz singleton");
  const quizLabels = collectLabels(quizSingleton);
  assert(
    quizLabels.size >= 8,
    `admin/config.yml quiz singleton must expose at least 8 labels (found ${quizLabels.size})`
  );

  const quizSection = extractEditingSection("#### G. Interactive Apothecary Product Quiz");
  const quizBoldLabels = [...quizSection.matchAll(/\*\*([^*]+)\*\*/g)]
    .map((m) => screenText(m[1]))
    .filter((label) => !label.includes("→") && !label.includes("->"));
  assert(
    quizBoldLabels.length >= 8,
    `Quiz walkthrough must list at least 8 bold CMS labels (found ${quizBoldLabels.length})`
  );
  const unknownQuizLabels = quizBoldLabels.filter(
    (label) => label !== "Save" && !quizLabels.has(label)
  );
  assert.deepStrictEqual(
    unknownQuizLabels,
    [],
    "every bold label in the Quiz walkthrough must match an admin/config.yml quiz label"
  );
  for (const expectedQuizLabel of [
    "Banner eyebrow",
    "Banner title",
    "Banner subtitle",
    "Shop shelf this answer opens",
    "Recommended products",
    "Recommended gift sets",
    "Recommended categories"
  ]) {
    assert(
      quizBoldLabels.includes(expectedQuizLabel),
      `Quiz walkthrough must document **${expectedQuizLabel}**`
    );
  }

  // 4. Guard docs/SETUP-GUIDE.md and docs/EDITING-GUIDE.md against auth_methods
  //    drift (disabled token instructions or single-button OAuth claims) and stale Kit URLs.
  const authMethods = config.backend && config.backend.auth_methods;
  if (Array.isArray(authMethods) && authMethods.length === 1 && authMethods[0] === "oauth") {
    assert(
      setupGuide.includes("Sign in with GitHub"),
      'docs/SETUP-GUIDE.md must document "Sign in with GitHub" when auth_methods is [oauth]'
    );
    assert(
      !/sign in using access token/i.test(setupGuide) && !/sign in with token/i.test(setupGuide),
      'docs/SETUP-GUIDE.md must not instruct "Sign In Using Access Token" when auth_methods is [oauth]'
    );
  } else if (
    Array.isArray(authMethods) &&
    authMethods.includes("oauth") &&
    authMethods.includes("token")
  ) {
    const singleOauthButtonRe = /single\s+(?:\*\*)?Sign in with GitHub(?:\*\*)?\s+OAuth\s+button/i;
    for (const [guideName, guideText] of [
      ["docs/SETUP-GUIDE.md", setupGuide],
      ["docs/EDITING-GUIDE.md", editingGuide]
    ]) {
      assert(
        /Sign [Ii]n with GitHub/.test(guideText) &&
          guideText.includes("Sign In Using Access Token"),
        `${guideName} must document both "Sign in/In with GitHub" and "Sign In Using Access Token" when auth_methods is [oauth, token]`
      );
      assert(
        !/sign in with token/i.test(guideText),
        `${guideName} must not contain stale label "Sign in with Token"`
      );
      assert(
        !singleOauthButtonRe.test(guideText),
        `${guideName} must not claim /admin uses a single "Sign in with GitHub" OAuth button when auth_methods is [oauth, token]`
      );
    }
  }
  assert(
    !setupGuide.includes("app.kit.com/f/g/"),
    'docs/SETUP-GUIDE.md must not contain stale Kit URL format "app.kit.com/f/g/"'
  );
}

assert(
  adminCss.includes('.fulfillment-link[data-cms-view="editor"]') &&
    adminCss.includes('.fulfillment-link[data-cms-view="tab-bar"]'),
  "admin/admin.css must hide .fulfillment-link inside entry editors and tab-bar routes"
);
assert(
  adminCss.includes('.admin-help-link[data-cms-view="tab-bar"]') &&
    adminCss.includes('.publish-now-control[data-cms-view="tab-bar"]') &&
    adminCss.includes('.cms-overlay-dock[data-cms-view="tab-bar"]'),
  "admin/admin.css must apply mobile tab-bar clearance rules to .admin-help-link, .publish-now-control, and .cms-overlay-dock"
);
assert(
  adminCss.includes('.fulfillment-link[data-cms-view="collection-list"]'),
  "admin/admin.css must hide .fulfillment-link on mobile collection lists"
);
assert(
  adminHtml.includes('id="publish-now-control"') &&
    adminHtml.includes('id="publish-now-btn"') &&
    adminHtml.includes('id="publish-now-badge"') &&
    adminHtml.includes('id="publish-now-status"'),
  "admin/index.html must declare the #publish-now-control button, badge, and status region"
);
assert(
  adminCss.includes('.publish-now-control[data-cms-view="editor"]') &&
    adminCss.includes(".publish-now-control[hidden]") &&
    !/\.publish-now-control\[data-cms-view="editor"\]\s*\{[^}]*display\s*:\s*none/i.test(adminCss),
  "admin/admin.css must hide #publish-now-control only when [hidden] and keep it visible as a compact bar inside entry editors"
);

// 5b. Test syncFulfillmentLink() view-state syncing onto .cms-banner-stack
const { syncFulfillmentLink } = cmsLabels;
assert.strictEqual(
  typeof syncFulfillmentLink,
  "function",
  "admin/cms-labels.js must export syncFulfillmentLink"
);
{
  const makeAttrEl = () => {
    const attrs = {};
    return {
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute: (k, v) => {
        attrs[k] = String(v);
      }
    };
  };
  const savedDocument = global.document;
  const savedLocation = global.location;
  try {
    const linkEl = makeAttrEl();
    const dockEl = makeAttrEl();
    const helpEl = makeAttrEl();
    const publishEl = makeAttrEl();
    const bannerEl = makeAttrEl();
    let includeBanner = true;
    let includeDock = true;

    global.document = {
      querySelector: (sel) => {
        if (sel === ".fulfillment-link") return linkEl;
        if (sel === ".cms-overlay-dock") return includeDock ? dockEl : null;
        if (sel === ".admin-help-link") return helpEl;
        if (sel === ".cms-banner-stack") return includeBanner ? bannerEl : null;
        return null;
      },
      getElementById: (id) => (id === "publish-now-control" ? publishEl : null)
    };
    global.location = { hash: "" };

    const cases = [
      { hash: "", link: "home", help: "home", publish: "home", banner: "home" },
      {
        hash: "#/collections/products",
        link: "collection-list",
        help: "collection-list",
        publish: "collection-list",
        banner: "collection-list"
      },
      {
        hash: "#/workflow",
        link: "tab-bar",
        help: "tab-bar",
        publish: "workflow",
        banner: "workflow"
      },
      {
        hash: "#/assets",
        link: "tab-bar",
        help: "tab-bar",
        publish: "tab-bar",
        banner: "tab-bar"
      },
      {
        hash: "#/assets/photos",
        link: "tab-bar",
        help: "tab-bar",
        publish: "tab-bar",
        banner: "tab-bar"
      },
      {
        hash: "#/menu",
        link: "tab-bar",
        help: "tab-bar",
        publish: "tab-bar",
        banner: "tab-bar"
      },
      {
        hash: "#/search?q=salve",
        link: "tab-bar",
        help: "tab-bar",
        publish: "tab-bar",
        banner: "tab-bar"
      },
      {
        hash: "#/settings",
        link: "tab-bar",
        help: "tab-bar",
        publish: "tab-bar",
        banner: "tab-bar"
      },
      {
        hash: "#/collections/products/entries/sleep-salve",
        link: "editor",
        help: "editor",
        publish: "editor",
        banner: "editor"
      }
    ];

    for (const tc of cases) {
      global.location.hash = tc.hash;
      syncFulfillmentLink();
      assert.strictEqual(
        linkEl.getAttribute("data-cms-view"),
        tc.link,
        `syncFulfillmentLink(${tc.hash}) must set .fulfillment-link data-cms-view='${tc.link}'`
      );
      assert.strictEqual(
        dockEl.getAttribute("data-cms-view"),
        tc.publish,
        `syncFulfillmentLink(${tc.hash}) must set .cms-overlay-dock data-cms-view='${tc.publish}'`
      );
      assert.strictEqual(
        helpEl.getAttribute("data-cms-view"),
        tc.help,
        `syncFulfillmentLink(${tc.hash}) must set .admin-help-link data-cms-view='${tc.help}'`
      );
      assert.strictEqual(
        publishEl.getAttribute("data-cms-view"),
        tc.publish,
        `syncFulfillmentLink(${tc.hash}) must set #publish-now-control data-cms-view='${tc.publish}'`
      );
      assert.strictEqual(
        bannerEl.getAttribute("data-cms-view"),
        tc.banner,
        `syncFulfillmentLink(${tc.hash}) must set .cms-banner-stack data-cms-view='${tc.banner}'`
      );
    }

    // Null-safety when .cms-overlay-dock and .cms-banner-stack are absent in synthetic DOMs
    includeBanner = false;
    includeDock = false;
    global.location.hash = "#/collections/products";
    syncFulfillmentLink();
    assert.strictEqual(
      publishEl.getAttribute("data-cms-view"),
      "collection-list",
      "syncFulfillmentLink must still update #publish-now-control when .cms-banner-stack is absent"
    );
  } finally {
    global.document = savedDocument;
    global.location = savedLocation;
  }
}

// 5c. Test visualViewport keyboard offset computation and listener
{
  const { computeKeyboardOffset, syncKeyboardOffset, initKeyboardOffsetListener } = cmsLabels;
  assert.strictEqual(
    computeKeyboardOffset({ innerHeight: 812 }),
    0,
    "computeKeyboardOffset must fall back to 0 when visualViewport is absent"
  );
  assert.strictEqual(
    computeKeyboardOffset({ innerHeight: 812, visualViewport: { height: 840, offsetTop: 0 } }),
    0,
    "computeKeyboardOffset must clamp negative insets to 0"
  );
  assert.strictEqual(
    computeKeyboardOffset({ innerHeight: 812, visualViewport: { height: 460, offsetTop: 0 } }),
    352,
    "computeKeyboardOffset must compute positive keyboard inset in pixels"
  );
  assert.strictEqual(
    computeKeyboardOffset({ innerHeight: 812, visualViewport: { height: 460, offsetTop: 20 } }),
    332,
    "computeKeyboardOffset must subtract visualViewport.offsetTop"
  );
  assert.strictEqual(
    computeKeyboardOffset({
      innerHeight: 812,
      visualViewport: { height: 406, offsetTop: 0, scale: 2 }
    }),
    0,
    "computeKeyboardOffset must return 0 during pinch-to-zoom (scale > 1.05)"
  );

  const props = {};
  const mockDoc = {
    documentElement: {
      style: {
        setProperty: (k, v) => {
          props[k] = v;
        }
      }
    }
  };
  const listeners = {};
  const mockWin = {
    innerHeight: 812,
    visualViewport: {
      height: 812,
      offsetTop: 0,
      addEventListener: (ev, fn) => {
        listeners[ev] = fn;
      },
      removeEventListener: (ev, fn) => {
        if (listeners[ev] === fn) delete listeners[ev];
      }
    }
  };
  const cleanup = initKeyboardOffsetListener(mockWin, mockDoc);
  assert.strictEqual(props["--cms-keyboard-offset"], "0px", "initial keyboard offset must be 0px");
  assert.strictEqual(typeof listeners.resize, "function", "must listen for visualViewport resize");
  assert.strictEqual(typeof listeners.scroll, "function", "must listen for visualViewport scroll");

  mockWin.visualViewport.height = 500;
  listeners.resize();
  assert.strictEqual(
    props["--cms-keyboard-offset"],
    "312px",
    "resize event must update --cms-keyboard-offset"
  );

  mockWin.visualViewport.offsetTop = 12;
  listeners.scroll();
  assert.strictEqual(
    props["--cms-keyboard-offset"],
    "300px",
    "scroll event must update --cms-keyboard-offset"
  );

  cleanup();
  assert.strictEqual(listeners.resize, undefined, "cleanup must remove resize listener");
  assert.strictEqual(listeners.scroll, undefined, "cleanup must remove scroll listener");

  assert.strictEqual(
    syncKeyboardOffset({ innerHeight: 812 }, mockDoc),
    0,
    "syncKeyboardOffset without visualViewport must reset --cms-keyboard-offset to 0px"
  );
  assert.strictEqual(props["--cms-keyboard-offset"], "0px");
}

// 6. Test Publish Now helpers & CMS tooltip application
console.log("--- 6. Testing Publish Now helpers & CMS tooltips ---");

const {
  applyHelpfulTooltips,
  parseRepoConfig,
  canUseGitHubApi,
  resolveGitHubApiBase,
  readSveltiaToken,
  summarizePendingRefs,
  fingerprintPendingRefs,
  shouldAutoDispatchSave,
  isBlockingFailedRun,
  buildDispatchRequest,
  classifyPublishError,
  resolvePublishNowViewState,
  PUBLISH_NOW_EVENT,
  EDIT_SAVED_EVENT
} = cmsLabels;

assert.deepStrictEqual(
  parseRepoConfig(configContent),
  { repo: "yallternative-living/yallternative-living", branch: "main" },
  "parseRepoConfig must read backend.repo and backend.branch from admin/config.yml"
);
assert.deepStrictEqual(
  parseRepoConfig("backend:\n  repo: ../bad path\n  branch: bad branch\n"),
  { repo: "yallternative-living/yallternative-living", branch: "main" },
  "parseRepoConfig must reject malformed repo/branch values and fall back safely"
);
assert.deepStrictEqual(
  parseRepoConfig("backend:\n  repo: evil..org/repo\n  branch: main/../secret\n"),
  { repo: "yallternative-living/yallternative-living", branch: "main" },
  "parseRepoConfig must reject '..' path traversal segments"
);

assert.strictEqual(
  canUseGitHubApi({
    location: { hostname: "yallternativeliving.com" },
    navigator: { webdriver: false }
  }),
  true,
  "canUseGitHubApi must be true on production host for human sessions"
);
assert.strictEqual(
  canUseGitHubApi({
    location: { hostname: "yallternativeliving.com" },
    navigator: { webdriver: true }
  }),
  false,
  "canUseGitHubApi must stay false in automated webdriver sessions without an explicit test base"
);
assert.strictEqual(
  canUseGitHubApi({ location: { hostname: "localhost" }, navigator: { webdriver: false } }),
  false,
  "canUseGitHubApi must stay false on localhost without an explicit test base"
);
assert.strictEqual(
  canUseGitHubApi({
    location: { hostname: "localhost" },
    navigator: { webdriver: true },
    __YL_GITHUB_API_BASE__: "http://localhost:8105/mock-github"
  }),
  true,
  "canUseGitHubApi must allow explicit __YL_GITHUB_API_BASE__ test override on localhost"
);
assert.strictEqual(
  resolveGitHubApiBase({
    location: { hostname: "localhost" },
    __YL_GITHUB_API_BASE__: "http://localhost:8105/mock-github///"
  }),
  "http://localhost:8105/mock-github",
  "resolveGitHubApiBase must trim trailing slashes on localhost loopback mock"
);
assert.strictEqual(
  resolveGitHubApiBase({
    location: { hostname: "yallternativeliving.com" },
    __YL_GITHUB_API_BASE__: "https://attacker.example/steal-token"
  }),
  "https://api.github.com",
  "Red-team: resolveGitHubApiBase must never redirect tokens off api.github.com on production hosts"
);
assert.strictEqual(
  resolveGitHubApiBase({
    location: { hostname: "localhost" },
    __YL_GITHUB_API_BASE__: "https://attacker.example/steal-token"
  }),
  "https://api.github.com",
  "Red-team: resolveGitHubApiBase must reject non-loopback overrides even on localhost"
);

assert.strictEqual(
  readSveltiaToken({ getItem: () => JSON.stringify({ login: "savanna", token: "gho_abc123" }) }),
  "gho_abc123",
  "readSveltiaToken must read token from sveltia-cms.user JSON"
);
assert.strictEqual(
  readSveltiaToken({ getItem: () => "{}" }),
  null,
  "readSveltiaToken must return null when signed out"
);

assert.deepStrictEqual(
  summarizePendingRefs([
    { ref: "refs/heads/cms/products/beard-salve" },
    { ref: "refs/heads/cms/products/sleep-salve" },
    { ref: "refs/heads/main" }
  ]),
  { count: 2, branches: ["cms/products/beard-salve", "cms/products/sleep-salve"] },
  "summarizePendingRefs must count only refs/heads/cms/* branches"
);

assert.strictEqual(
  fingerprintPendingRefs([
    { ref: "refs/heads/cms/products/sleep-salve", object: { sha: "bbb222" } },
    { ref: "refs/heads/main", object: { sha: "000000" } },
    { ref: "refs/heads/cms/products/beard-salve", object: { sha: "aaa111" } }
  ]),
  "cms/products/beard-salve@aaa111|cms/products/sleep-salve@bbb222",
  "fingerprintPendingRefs must sort cms/* refs with their commit SHAs deterministically"
);
assert.strictEqual(
  fingerprintPendingRefs([{ ref: "refs/heads/main", object: { sha: "000000" } }]),
  "",
  "fingerprintPendingRefs must return empty string when no cms/* branches exist"
);

assert.strictEqual(
  shouldAutoDispatchSave({
    saveTriggered: true,
    count: 1,
    fingerprint: "cms/products/sleep-salve@aaa",
    lastDispatchedFp: "",
    activeRun: false,
    mode: "ready"
  }),
  true,
  "shouldAutoDispatchSave must allow auto-dispatch once after a save produces a new fingerprint"
);
assert.strictEqual(
  shouldAutoDispatchSave({
    saveTriggered: false,
    count: 2,
    fingerprint: "cms/products/sleep-salve@aaa",
    lastDispatchedFp: "",
    activeRun: false,
    mode: "ready"
  }),
  false,
  "shouldAutoDispatchSave must NOT fire on initial page load without a save"
);
assert.strictEqual(
  shouldAutoDispatchSave({
    saveTriggered: true,
    count: 1,
    fingerprint: "cms/products/shea-butter@bad",
    lastDispatchedFp: "cms/products/shea-butter@bad",
    activeRun: false,
    mode: "ready"
  }),
  false,
  "shouldAutoDispatchSave must be loop-proof: never re-dispatch the same pending SHA fingerprint"
);
assert.strictEqual(
  shouldAutoDispatchSave({
    saveTriggered: true,
    count: 1,
    fingerprint: "cms/products/sleep-salve@bbb",
    lastDispatchedFp: "cms/products/sleep-salve@aaa",
    activeRun: true,
    mode: "ready"
  }),
  false,
  "shouldAutoDispatchSave must wait while a cms-publish workflow run is already active"
);

const fixedNow = Date.parse("2026-12-01T20:00:00Z");
assert.strictEqual(
  isBlockingFailedRun(
    { status: "completed", conclusion: "failure", updated_at: "2026-12-01T19:30:00Z" },
    fixedNow
  ),
  true,
  "isBlockingFailedRun must flag a recent failed cms-publish run"
);
assert.strictEqual(
  isBlockingFailedRun(
    { status: "completed", conclusion: "success", updated_at: "2026-12-01T19:30:00Z" },
    fixedNow
  ),
  false,
  "isBlockingFailedRun must ignore successful runs"
);
assert.strictEqual(
  isBlockingFailedRun(
    { status: "completed", conclusion: "failure", updated_at: "2026-11-29T19:30:00Z" },
    fixedNow
  ),
  false,
  "isBlockingFailedRun must ignore stale failures older than 24h"
);

const dispatchReq = buildDispatchRequest(
  "https://api.github.com",
  "yallternative-living/yallternative-living",
  "gho_tok"
);
assert.strictEqual(
  dispatchReq.url,
  "https://api.github.com/repos/yallternative-living/yallternative-living/dispatches",
  "buildDispatchRequest must target repository_dispatch so public_repo OAuth tokens work"
);
assert.strictEqual(dispatchReq.init.method, "POST", "Dispatch request must use POST");
assert.strictEqual(
  dispatchReq.init.headers.Authorization,
  "Bearer gho_tok",
  "Dispatch request must send Bearer token"
);
assert.deepStrictEqual(
  JSON.parse(dispatchReq.init.body),
  { event_type: PUBLISH_NOW_EVENT },
  "Default dispatch payload must request immediate cms-publish-now event"
);

const autoDispatchReq = buildDispatchRequest(
  "https://api.github.com",
  "yallternative-living/yallternative-living",
  "gho_tok",
  EDIT_SAVED_EVENT
);
assert.deepStrictEqual(
  JSON.parse(autoDispatchReq.init.body),
  { event_type: EDIT_SAVED_EVENT },
  "Auto-dispatch payload must request debounced cms-edit-saved event"
);

const coercedDispatchReq = buildDispatchRequest(
  "https://api.github.com",
  "yallternative-living/yallternative-living",
  "gho_tok",
  "arbitrary-injected-event"
);
assert.deepStrictEqual(
  JSON.parse(coercedDispatchReq.init.body),
  { event_type: PUBLISH_NOW_EVENT },
  "buildDispatchRequest must allow-list event_type values"
);

// Verify .github/workflows/cms-publish.yml preserves branch-replay security with repository_dispatch
const cmsWorkflow = fs.readFileSync(
  path.join(__dirname, "..", ".github", "workflows", "cms-publish.yml"),
  "utf8"
);
assert(
  cmsWorkflow.includes("repository_dispatch:") &&
    cmsWorkflow.includes("- cms-edit-saved") &&
    cmsWorkflow.includes("- cms-publish-now"),
  "cms-publish.yml must listen for cms-edit-saved and cms-publish-now repository_dispatch events"
);
assert(
  !/^\s*push:\s*$/m.test(cmsWorkflow),
  "cms-publish.yml must NOT trigger on push (would re-open branch-replay bypass)"
);
const cmsWorkflowCode = cmsWorkflow
  .split("\n")
  .filter((line) => !/^\s*#/.test(line))
  .join("\n");
assert(
  !cmsWorkflowCode.includes("client_payload"),
  "cms-publish.yml must never interpolate untrusted repository_dispatch client_payload"
);
assert(
  cmsWorkflow.includes("ref: main") && cmsWorkflow.includes("persist-credentials: false"),
  "cms-publish.yml must check out ref: main with persist-credentials: false"
);
assert(
  cmsWorkflow.includes("github.event.action == 'cms-publish-now'"),
  "cms-publish.yml debounce skip must only match cms-publish-now (keeping debounce for cms-edit-saved)"
);
assert(
  cmsWorkflow.includes("admitted_branches=()") &&
    cmsWorkflow.includes("run_content_qa()") &&
    cmsWorkflow.includes("base_head=$(git rev-parse HEAD)") &&
    cmsWorkflow.includes("pre_merge_head=$(git rev-parse HEAD)") &&
    cmsWorkflow.includes('git reset -q --hard "$base_head"') &&
    cmsWorkflow.includes('git reset -q --hard "$pre_merge_head"') &&
    cmsWorkflow.includes("node scripts/qa-check.js") &&
    cmsWorkflow.includes("loo_resolved=false") &&
    cmsWorkflow.includes("MAX_FALLBACK_QA_RUNS=") &&
    cmsWorkflow.includes("*/cms/products/*) product_candidates+=") &&
    cmsWorkflow.includes("try_sub_batch") &&
    cmsWorkflow.includes('trap \'rm -f "$raw_diff" "$prev_events" "$qa_log"\' EXIT') &&
    !/grep\b[^\n]*\|\s*head\b/.test(cmsWorkflowCode),
  "cms-publish.yml must run batch-first content QA with leave-one-out and bounded multi-pass fallback isolation without grep|head SIGPIPE under pipefail"
);
{
  const admissionLoopStart = cmsWorkflowCode.indexOf("while IFS= read -r branch; do");
  const admissionLoopEnd = cmsWorkflowCode.indexOf('done <<<"$CMS_BRANCHES"');
  assert(
    admissionLoopStart > 0 && admissionLoopEnd > admissionLoopStart,
    "cms-publish.yml must have a per-branch admission loop over CMS_BRANCHES"
  );
  const admissionLoopBody = cmsWorkflowCode.slice(admissionLoopStart, admissionLoopEnd);
  assert(
    !admissionLoopBody.includes("run_content_qa") && !admissionLoopBody.includes("node scripts/"),
    "cms-publish.yml must not run build or QA scripts inside the per-branch admission loop"
  );
  assert(
    cmsWorkflowCode.indexOf("if run_content_qa; then", admissionLoopEnd) > admissionLoopEnd,
    "cms-publish.yml must run combined batch content QA after the per-branch admission loop"
  );
}

const { isSafeGitHubRunUrl, isProductEditorRoute, inspectProductVariantInputs } = cmsLabels;

assert.strictEqual(
  isSafeGitHubRunUrl(
    "https://github.com/yallternative-living/yallternative-living/actions/runs/46567821293",
    "yallternative-living/yallternative-living"
  ),
  true,
  "isSafeGitHubRunUrl must accept canonical GitHub Actions run URLs for this repo"
);
assert.strictEqual(
  isSafeGitHubRunUrl("javascript:alert(1)", "yallternative-living/yallternative-living"),
  false,
  "isSafeGitHubRunUrl must reject javascript: URLs"
);
assert.strictEqual(
  isSafeGitHubRunUrl(
    "https://github.com/evil/other/actions/runs/123",
    "yallternative-living/yallternative-living"
  ),
  false,
  "isSafeGitHubRunUrl must reject other repositories"
);
assert.strictEqual(
  isSafeGitHubRunUrl(
    "https://github.com/yallternative-living/yallternative-living/actions/runs/123?evil=1",
    "yallternative-living/yallternative-living"
  ),
  false,
  "isSafeGitHubRunUrl must reject trailing query strings"
);

assert.strictEqual(
  isProductEditorRoute("#/collections/products/entries/shea-butter"),
  true,
  "Product entry editor route must match isProductEditorRoute"
);
assert.strictEqual(
  isProductEditorRoute("#/collections/_singletons/entries/events"),
  false,
  "Singleton route must not match isProductEditorRoute"
);

{
  // Real-time variant QA guard: flags missing priceDelta=0 (shea-butter regression)
  const makeMockSection = (label, value) => ({
    querySelector: (sel) => {
      if (sel.includes("h4") || sel.includes("header")) return { textContent: label };
      return { value };
    }
  });
  const missingZeroRoot = {
    querySelectorAll: (sel) =>
      sel.includes("data-key-path")
        ? []
        : [
            makeMockSection("Option name", "4 oz"),
            makeMockSection("Price difference", "3"),
            makeMockSection("Option name", "8 oz"),
            makeMockSection("Price difference", "5")
          ]
  };
  assert(
    inspectProductVariantInputs(
      missingZeroRoot,
      "#/collections/products/entries/shea-butter"
    ).includes("$0"),
    "inspectProductVariantInputs must flag product variants when no option has priceDelta=0"
  );

  // Fallback section scanner must read ALL options (second option is 0 -> valid!)
  const secondZeroRoot = {
    querySelectorAll: (sel) =>
      sel.includes("data-key-path")
        ? []
        : [
            makeMockSection("Option name", "8 oz"),
            makeMockSection("Price difference", "5"),
            makeMockSection("Option name", "4 oz"),
            makeMockSection("Price difference", "0")
          ]
  };
  assert.strictEqual(
    inspectProductVariantInputs(secondZeroRoot, "#/collections/products/entries/shea-butter"),
    "",
    "inspectProductVariantInputs must pass when any variant option has priceDelta=0"
  );

  // Forbidden cart delimiter in Option name -> flagged immediately
  const badOptionLabelRoot = {
    querySelectorAll: (sel) =>
      sel.includes("data-key-path")
        ? []
        : [makeMockSection("Option name", "4 oz | promo"), makeMockSection("Price difference", "0")]
  };
  assert(
    inspectProductVariantInputs(
      badOptionLabelRoot,
      "#/collections/products/entries/shea-butter"
    ).includes("[ ]"),
    "inspectProductVariantInputs must flag [ ] or | characters in option names"
  );

  // Per-option Stock count: all or none. A count on only some options is
  // refused by qa-check.js, so the guard says so while the owner is typing.
  const stockRoot = (stocks) => ({
    querySelectorAll: (sel) =>
      sel.includes("data-key-path")
        ? []
        : [
            makeMockSection("Option name", "L"),
            makeMockSection("Price difference", "0"),
            makeMockSection("Stock count for this option", stocks[0]),
            makeMockSection("Option name", "1X"),
            makeMockSection("Price difference", "0"),
            makeMockSection("Stock count for this option", stocks[1])
          ]
  });
  assert(
    inspectProductVariantInputs(
      stockRoot(["3", ""]),
      "#/collections/products/entries/tank-top"
    ).includes("every option"),
    "inspectProductVariantInputs must flag a Stock count on only some options"
  );
  assert.strictEqual(
    inspectProductVariantInputs(stockRoot(["3", "0"]), "#/collections/products/entries/tank-top"),
    "",
    "inspectProductVariantInputs must pass when every option has a Stock count (0 is a count)"
  );
  assert.strictEqual(
    inspectProductVariantInputs(stockRoot(["", ""]), "#/collections/products/entries/tank-top"),
    "",
    "inspectProductVariantInputs must pass when no option has a Stock count"
  );

  // Sveltia 5.26.2 renders Required badges inside <header>; title matching must still work
  const requiredBadgeRoot = {
    querySelectorAll: (sel) =>
      sel.includes("data-key-path")
        ? []
        : [
            {
              querySelector: (q) =>
                q.includes("h4") ? { textContent: "Price difference *" } : { value: "3" }
            }
          ]
  };
  assert(
    inspectProductVariantInputs(
      requiredBadgeRoot,
      "#/collections/products/entries/shea-butter"
    ).includes("$0"),
    "inspectProductVariantInputs must strip trailing * / Required badges when reading field labels"
  );

  // Non-product route -> no warning
  assert.strictEqual(
    inspectProductVariantInputs(missingZeroRoot, "#/collections/_singletons/entries/events"),
    "",
    "inspectProductVariantInputs must stay silent outside product editors"
  );
}

assert(
  adminHtml.includes('id="cms-validation-banner"'),
  "admin/index.html must declare #cms-validation-banner for real-time variant QA warnings"
);

assert(
  classifyPublishError(401).includes("expired"),
  "401 error message must instruct owner to sign in again"
);
assert(
  classifyPublishError(403).includes("GitHub account that owns the shop") &&
    !classifyPublishError(403).includes("Contents: Read & write") &&
    !/personal access token/i.test(classifyPublishError(403)),
  "403 error message must give plain wrong-account guidance without mentioning PATs or Contents: Read & write"
);

assert.strictEqual(
  resolvePublishNowViewState("#/workflow"),
  "workflow",
  "#/workflow must resolve to 'workflow' so Publish Now stays visible on Pending Publishes"
);
assert.strictEqual(
  resolvePublishNowViewState("#/collections/products"),
  "collection-list",
  "#/collections/products must keep Publish Now visible after saving a product"
);
assert.strictEqual(
  resolvePublishNowViewState("#/collections/products/entries/beard-salve"),
  "editor",
  "Entry editors must resolve to 'editor' so Publish Now switches to the compact editor bar"
);
for (const tabBarHash of [
  "#/assets",
  "#/assets/photos",
  "#/menu",
  "#/search",
  "#/search?q=salve",
  "#/settings"
]) {
  assert.strictEqual(
    resolvePublishNowViewState(tabBarHash),
    "tab-bar",
    `Tab-bar route '${tabBarHash}' must resolve to 'tab-bar' in resolvePublishNowViewState`
  );
}

{
  const attrs1 = {};
  const saveBtn = {
    id: "",
    textContent: "Save",
    getAttribute: (k) => (Object.hasOwn(attrs1, k) ? attrs1[k] : null),
    setAttribute: (k, v) => {
      attrs1[k] = String(v);
    }
  };
  const attrs2 = { title: "Already custom tooltip" };
  const customBtn = {
    id: "",
    textContent: "Save",
    getAttribute: (k) => (Object.hasOwn(attrs2, k) ? attrs2[k] : null),
    setAttribute: (k, v) => {
      attrs2[k] = String(v);
    }
  };
  const applied = applyHelpfulTooltips({ querySelectorAll: () => [saveBtn, customBtn] });
  assert.strictEqual(
    applied,
    1,
    "applyHelpfulTooltips must populate missing tooltip without overwriting custom ones"
  );
  assert(
    attrs1.title && attrs1.title.includes("Publish Now"),
    "Save button tooltip must mention Publish Now"
  );
  assert.strictEqual(
    attrs2.title,
    "Already custom tooltip",
    "Existing non-generic custom tooltips must stay untouched"
  );
}

console.log("✓ Publish Now helpers and CMS tooltips verified");

// 7. Test unsaved-changes navigation guard helpers & markup
console.log("--- 7. Testing unsaved-changes navigation guard ---");

const { isEntryEditorRoute, hasUnsavedEditorChanges } = cmsLabels;

assert.strictEqual(
  isEntryEditorRoute("#/collections/products/entries/beard-salve"),
  true,
  "Product editor route must match isEntryEditorRoute"
);
assert.strictEqual(
  isEntryEditorRoute("#/collections/products/new"),
  true,
  "New product route must match isEntryEditorRoute"
);
assert.strictEqual(
  isEntryEditorRoute("#/collections/_singletons/entries/events"),
  true,
  "Singleton editor route must match isEntryEditorRoute"
);
assert.strictEqual(
  isEntryEditorRoute("#/collections/products"),
  false,
  "Collection list route must not match isEntryEditorRoute"
);
assert.strictEqual(
  isEntryEditorRoute("#/workflow"),
  false,
  "Workflow board route must not match isEntryEditorRoute"
);

assert.strictEqual(
  hasUnsavedEditorChanges(
    {
      querySelectorAll: () => [
        { id: "", textContent: "Save", disabled: false, getAttribute: () => null }
      ]
    },
    "#/collections/products/entries/beard-salve"
  ),
  true,
  "Enabled Save button inside an editor route must report unsaved changes"
);
assert.strictEqual(
  hasUnsavedEditorChanges(
    {
      querySelectorAll: () => [
        { id: "", textContent: "Save", disabled: true, getAttribute: () => "true" }
      ]
    },
    "#/collections/products/entries/beard-salve"
  ),
  false,
  "Disabled Save button inside an editor route must report clean state"
);
assert.strictEqual(
  hasUnsavedEditorChanges(
    {
      querySelectorAll: () => [
        { id: "", textContent: "Save", disabled: false, getAttribute: () => null }
      ]
    },
    "#/collections/products"
  ),
  false,
  "Non-editor route must never report unsaved changes"
);

assert(
  adminHtml.includes('id="unsaved-guard-dialog"') &&
    adminHtml.includes('id="unsaved-guard-save"') &&
    adminHtml.includes('id="unsaved-guard-stay"') &&
    adminHtml.includes('id="unsaved-guard-leave"'),
  "admin/index.html must declare the unsaved-changes guard dialog and all 3 action buttons"
);

// 7b. Pending exit normalization, Save & Leave coordination, postSave, preSave cancellation, and hash guard
{
  const {
    normalizePendingExit,
    armPendingSaveAndLeave,
    clearPendingSaveAndLeave,
    completePendingSaveAndLeave,
    handlePostSaveLeave,
    executePendingExit,
    registerPostSaveLeaveHandler,
    syncTrackedEditorState,
    shouldInterceptHashNavigation,
    getUnsavedGuardState,
    resetUnsavedGuardState,
    handlePreSaveValidate
  } = cmsLabels;

  resetUnsavedGuardState();

  const mockBackBtn = {
    clicks: 0,
    sawBypass: false,
    click() {
      this.clicks += 1;
      this.sawBypass = getUnsavedGuardState().bypassUnsavedGuard;
    }
  };

  assert.deepStrictEqual(
    normalizePendingExit(mockBackBtn),
    { type: "back", button: mockBackBtn },
    "normalizePendingExit must wrap a back button element"
  );
  assert.deepStrictEqual(
    normalizePendingExit("#/collections/products"),
    { type: "hash", hash: "#/collections/products" },
    "normalizePendingExit must wrap a hash string"
  );
  assert.deepStrictEqual(
    normalizePendingExit({ type: "hash", hash: " #/workflow " }),
    { type: "hash", hash: "#/workflow" },
    "normalizePendingExit must trim structured hash targets"
  );

  // Save & Leave armed -> mismatched route cancels without exiting
  armPendingSaveAndLeave(mockBackBtn, "#/collections/products/entries/beard-salve", null, {
    hasCmsPostSave: true
  });
  assert.strictEqual(
    completePendingSaveAndLeave({ currentHash: "#/collections/products" }),
    false,
    "completePendingSaveAndLeave must cancel if user already left the editor route"
  );
  assert.strictEqual(mockBackBtn.clicks, 0, "Mismatched route must not click back button");
  assert.strictEqual(
    getUnsavedGuardState().pendingSaveAndLeave,
    null,
    "Mismatched route must clear pendingSaveAndLeave"
  );

  // Save & Leave armed -> postSave listener completes exit with bypassUnsavedGuard enabled
  const registeredListeners = [];
  const mockCms = {
    registerEventListener(cfg) {
      registeredListeners.push(cfg);
    }
  };
  assert.strictEqual(
    registerPostSaveLeaveHandler(mockCms),
    true,
    "registerPostSaveLeaveHandler must register a postSave listener on CMS"
  );
  assert.strictEqual(
    registeredListeners.length,
    1,
    "Exactly one postSave listener should be registered"
  );
  assert.strictEqual(registeredListeners[0].name, "postSave", "Listener name must be postSave");

  armPendingSaveAndLeave({ type: "back", button: mockBackBtn }, "", null, {
    hasCmsPostSave: true
  });
  registeredListeners[0].handler();
  assert.strictEqual(mockBackBtn.clicks, 1, "postSave handler must click pending back button");
  assert.strictEqual(
    mockBackBtn.sawBypass,
    true,
    "bypassUnsavedGuard must be true while executing pending back exit"
  );
  assert.strictEqual(
    getUnsavedGuardState().bypassUnsavedGuard,
    false,
    "bypassUnsavedGuard must reset after synchronous back button click"
  );
  assert.strictEqual(
    getUnsavedGuardState().pendingSaveAndLeave,
    null,
    "pendingSaveAndLeave must clear after postSave completion"
  );

  // Hash pending exit navigates with bypass active
  let navigatedHash = null;
  let sawBypassOnHashNav = false;
  assert.strictEqual(
    executePendingExit(
      { type: "hash", hash: "#/collections/products" },
      {
        navigateHash(next) {
          navigatedHash = next;
          sawBypassOnHashNav = getUnsavedGuardState().bypassUnsavedGuard;
        }
      }
    ),
    true,
    "executePendingExit must execute hash destination navigation"
  );
  assert.strictEqual(
    navigatedHash,
    "#/collections/products",
    "Hash exit must navigate to stored destination hash"
  );
  assert.strictEqual(
    sawBypassOnHashNav,
    true,
    "bypassUnsavedGuard must be active during hash exit navigation"
  );
  resetUnsavedGuardState();

  // preSave validation error cancels pending Save & Leave so a later postSave never exits
  armPendingSaveAndLeave(mockBackBtn, "#/collections/products/entries/beard-salve", null, {
    hasCmsPostSave: true
  });
  let validationThrew = false;
  try {
    handlePreSaveValidate(
      {
        entry: {
          collection: "products",
          slug: "bad-product",
          data: { id: "bad-product", name: "", price: -5 }
        }
      },
      {
        hash: "#/collections/products/entries/beard-salve",
        context: {
          products: [],
          catalogConfig: { categories: [{ id: "salves", label: "Salves" }] },
          events: { upcoming: [], past: [] },
          reviews: { reviews: [] },
          content: {},
          quiz: {}
        }
      }
    );
  } catch (err) {
    validationThrew = Boolean(err && Array.isArray(err.validationIssues));
  }
  assert.strictEqual(validationThrew, true, "Invalid product preSave must throw validation error");
  assert.strictEqual(
    getUnsavedGuardState().pendingSaveAndLeave,
    null,
    "preSave validation error must clear pendingSaveAndLeave"
  );
  assert.strictEqual(
    handlePostSaveLeave(),
    false,
    "Subsequent postSave must not exit after preSave validation canceled Save & Leave"
  );
  assert.strictEqual(mockBackBtn.clicks, 1, "Back button must not be clicked after blocked save");

  // Clean-button fallback MutationObserver completes Save & Leave when window.CMS is unavailable
  resetUnsavedGuardState();
  let observerCallback = null;
  let observerDisconnected = false;
  function MockMutationObserver(cb) {
    observerCallback = cb;
  }
  MockMutationObserver.prototype.observe = function () {};
  MockMutationObserver.prototype.disconnect = function () {
    observerDisconnected = true;
  };
  const mockSaveBtn = {
    id: "",
    textContent: "Save",
    disabled: false,
    getAttribute: () => null
  };
  armPendingSaveAndLeave(mockBackBtn, "", mockSaveBtn, {
    hasCmsPostSave: false,
    MutationObserver: MockMutationObserver
  });
  assert(observerCallback, "Fallback MutationObserver must be attached when CMS is unavailable");
  // Still dirty -> callback should not exit
  observerCallback();
  assert.strictEqual(mockBackBtn.clicks, 1, "Observer must not exit while Save is still enabled");
  // Now save completes -> Save button becomes disabled -> exits and disconnects observer
  mockSaveBtn.disabled = true;
  observerCallback();
  assert.strictEqual(
    mockBackBtn.clicks,
    2,
    "Fallback observer must complete pending exit once Save button becomes disabled"
  );
  assert.strictEqual(
    observerDisconnected,
    true,
    "Fallback observer must disconnect after completing Save & Leave"
  );

  // clearPendingSaveAndLeave cancels an armed exit cleanly
  armPendingSaveAndLeave(mockBackBtn, "", null, { hasCmsPostSave: true });
  clearPendingSaveAndLeave();
  assert.strictEqual(
    getUnsavedGuardState().pendingSaveAndLeave,
    null,
    "clearPendingSaveAndLeave must clear armed state"
  );

  // Hash navigation guard helpers
  resetUnsavedGuardState();
  const dirtyRoot = {
    querySelectorAll: () => [
      { id: "", textContent: "Save", disabled: false, getAttribute: () => null }
    ]
  };
  const cleanRoot = {
    querySelectorAll: () => [
      { id: "", textContent: "Save", disabled: true, getAttribute: () => "true" }
    ]
  };
  const emptyRoot = { querySelectorAll: () => [] };

  syncTrackedEditorState("#/collections/products/entries/beard-salve", dirtyRoot);
  assert.strictEqual(
    shouldInterceptHashNavigation("#/collections/products", dirtyRoot),
    true,
    "Leaving a dirty editor route via hash change must be intercepted"
  );
  assert.strictEqual(
    shouldInterceptHashNavigation("#/collections/products/entries/beard-salve", dirtyRoot),
    false,
    "Staying on the same editor route hash must not be intercepted"
  );
  assert.strictEqual(
    shouldInterceptHashNavigation("#/collections/products", cleanRoot),
    false,
    "Clean editor Save button in DOM must allow hash navigation without prompting"
  );
  assert.strictEqual(
    shouldInterceptHashNavigation("#/collections/products", emptyRoot),
    true,
    "Should fall back to tracked dirty state if editor Save button was already unmounted"
  );

  syncTrackedEditorState("#/collections/products", dirtyRoot);
  assert.strictEqual(
    shouldInterceptHashNavigation("#/workflow", dirtyRoot),
    false,
    "Leaving a non-editor route must never be intercepted"
  );

  // 7c. New-entry (/new) unsaved guard gating on user edits
  const { isNewEntryEditorRoute, recordNewEntryUserEdit, isNewEntryEditClickTarget } = cmsLabels;

  assert.strictEqual(
    isNewEntryEditorRoute("#/collections/products/new"),
    true,
    "New product route must match isNewEntryEditorRoute"
  );
  assert.strictEqual(
    isNewEntryEditorRoute("#/collections/journal/new"),
    true,
    "New journal route must match isNewEntryEditorRoute"
  );
  assert.strictEqual(
    isNewEntryEditorRoute("#/collections/products/new?draft=1"),
    true,
    "New product route with query string must match isNewEntryEditorRoute"
  );
  assert.strictEqual(
    isNewEntryEditorRoute("#/collections/products/entries/beard-salve"),
    false,
    "Existing entry route must not match isNewEntryEditorRoute"
  );
  assert.strictEqual(
    isNewEntryEditorRoute("#/collections/products/entries/new"),
    false,
    "Existing entry with slug 'new' must not match isNewEntryEditorRoute"
  );
  assert.strictEqual(
    isNewEntryEditorRoute("#/collections/_singletons/entries/events"),
    false,
    "Singleton editor route must not match isNewEntryEditorRoute"
  );
  assert.strictEqual(
    isNewEntryEditorRoute("#/collections/products"),
    false,
    "Collection list route must not match isNewEntryEditorRoute"
  );

  resetUnsavedGuardState();
  assert.strictEqual(
    getUnsavedGuardState().newEntryUserEdited,
    false,
    "resetUnsavedGuardState must clear newEntryUserEdited"
  );
  assert.strictEqual(
    hasUnsavedEditorChanges(dirtyRoot, "#/collections/products/new"),
    false,
    "Untouched /new product route must not report unsaved changes even when Save is enabled"
  );
  assert.strictEqual(
    hasUnsavedEditorChanges(dirtyRoot, "#/collections/journal/new"),
    false,
    "Untouched /new journal route must not report unsaved changes even when Save is enabled"
  );

  const untouchedNewState = syncTrackedEditorState("#/collections/products/new", dirtyRoot);
  assert.strictEqual(
    untouchedNewState.dirty,
    false,
    "syncTrackedEditorState must keep untouched /new route clean"
  );
  assert.strictEqual(
    shouldInterceptHashNavigation("#/collections/products", dirtyRoot),
    false,
    "Leaving an untouched /new route via hash change must not be intercepted"
  );

  assert.strictEqual(
    recordNewEntryUserEdit("#/collections/products/entries/beard-salve"),
    false,
    "recordNewEntryUserEdit must ignore non-/new routes"
  );
  assert.strictEqual(
    getUnsavedGuardState().newEntryUserEdited,
    false,
    "newEntryUserEdited must remain false after non-/new record call"
  );

  assert.strictEqual(
    recordNewEntryUserEdit("#/collections/products/new"),
    true,
    "recordNewEntryUserEdit must return true on /new routes"
  );
  assert.strictEqual(
    getUnsavedGuardState().newEntryUserEdited,
    true,
    "getUnsavedGuardState must expose newEntryUserEdited=true after edit"
  );
  assert.strictEqual(
    hasUnsavedEditorChanges(dirtyRoot, "#/collections/products/new"),
    true,
    "Edited /new route with enabled Save button must report unsaved changes"
  );
  assert.strictEqual(
    hasUnsavedEditorChanges(cleanRoot, "#/collections/products/new"),
    false,
    "Edited /new route with disabled Save button must report clean"
  );

  const editedNewState = syncTrackedEditorState("#/collections/products/new", dirtyRoot);
  assert.strictEqual(
    editedNewState.dirty,
    true,
    "syncTrackedEditorState must mark edited /new route dirty when Save is enabled"
  );
  assert.strictEqual(
    shouldInterceptHashNavigation("#/collections/products", dirtyRoot),
    true,
    "Leaving an edited /new route via hash change must be intercepted"
  );
  assert.strictEqual(
    shouldInterceptHashNavigation("#/collections/products", emptyRoot),
    true,
    "Leaving an edited /new route must fall back to trackedEditorDirty when Save is unmounted"
  );

  // Switching directly to a different /new route resets newEntryUserEdited
  const switchedNewState = syncTrackedEditorState("#/collections/journal/new", dirtyRoot);
  assert.strictEqual(
    getUnsavedGuardState().newEntryUserEdited,
    false,
    "Switching to another /new route must reset newEntryUserEdited"
  );
  assert.strictEqual(
    switchedNewState.dirty,
    false,
    "Fresh /new route after route switch must start clean"
  );

  // Leaving to collection list and returning to /new starts clean
  recordNewEntryUserEdit("#/collections/journal/new");
  syncTrackedEditorState("#/collections/journal", dirtyRoot);
  assert.strictEqual(
    getUnsavedGuardState().newEntryUserEdited,
    false,
    "Leaving /new to collection list must reset newEntryUserEdited"
  );
  assert.strictEqual(
    syncTrackedEditorState("#/collections/journal/new", dirtyRoot).dirty,
    false,
    "Re-entering /new in the same session must start clean"
  );

  // executePendingExit resets newEntryUserEdited for both hash and back exits
  recordNewEntryUserEdit("#/collections/products/new");
  executePendingExit({ type: "hash", hash: "#/collections/products" }, { navigateHash() {} });
  assert.strictEqual(
    getUnsavedGuardState().newEntryUserEdited,
    false,
    "Hash executePendingExit must reset newEntryUserEdited"
  );

  recordNewEntryUserEdit("#/collections/products/new");
  executePendingExit({ type: "back", button: mockBackBtn });
  assert.strictEqual(
    getUnsavedGuardState().newEntryUserEdited,
    false,
    "Back executePendingExit must reset newEntryUserEdited"
  );

  // Custom Svelte control click target classification
  const makeMockClickEl = ({ id = "", ariaLabel = "", textContent = "", matches = {} } = {}) => {
    const el = {
      nodeType: 1,
      id,
      textContent,
      getAttribute: (name) => (name === "aria-label" ? ariaLabel : null),
      closest: (selector) => {
        for (const [key, val] of Object.entries(matches)) {
          if (selector.includes(key)) return val === true ? el : val;
        }
        return null;
      }
    };
    return el;
  };

  assert.strictEqual(
    isNewEntryEditClickTarget(makeMockClickEl({ matches: { '[role="switch"]': true } })),
    true,
    "Clicking a [role=switch] inside the editor must be treated as a user edit"
  );
  assert.strictEqual(
    isNewEntryEditClickTarget(makeMockClickEl({ matches: { '[role="checkbox"]': true } })),
    true,
    "Clicking a [role=checkbox] inside the editor must be treated as a user edit"
  );
  assert.strictEqual(
    isNewEntryEditClickTarget(makeMockClickEl({ matches: { '[role="option"]': true } })),
    true,
    "Clicking a [role=option] inside the editor must be treated as a user edit"
  );
  assert.strictEqual(
    isNewEntryEditClickTarget(
      makeMockClickEl({
        textContent: "Add Variant",
        matches: { button: true, "[data-key-path]": {} }
      })
    ),
    true,
    "Clicking a list/field button inside [data-key-path] must be treated as a user edit"
  );
  assert.strictEqual(
    isNewEntryEditClickTarget(
      makeMockClickEl({
        ariaLabel: "Increase",
        matches: { button: true }
      })
    ),
    true,
    "Clicking a number stepper button must be treated as a user edit"
  );
  assert.strictEqual(
    isNewEntryEditClickTarget(
      makeMockClickEl({
        ariaLabel: "Cancel Editing",
        matches: { button: true, "[data-key-path]": {} }
      })
    ),
    false,
    "Clicking Cancel Editing must never be treated as a user edit"
  );
  assert.strictEqual(
    isNewEntryEditClickTarget(
      makeMockClickEl({
        textContent: "Save",
        matches: { button: true, "[data-key-path]": {} }
      })
    ),
    false,
    "Clicking Save must never be treated as a user edit"
  );
  assert.strictEqual(
    isNewEntryEditClickTarget(
      makeMockClickEl({
        ariaLabel: "Expand",
        matches: { button: true, "[data-key-path]": {} }
      })
    ),
    false,
    "Clicking Expand disclosure toggle must not be treated as a user edit"
  );
  assert.strictEqual(
    isNewEntryEditClickTarget(
      makeMockClickEl({
        matches: { "#unsaved-guard-dialog": {}, '[role="switch"]': true }
      })
    ),
    false,
    "Clicks inside #unsaved-guard-dialog must be ignored"
  );

  resetUnsavedGuardState();

  // 7e. #unsaved-guard-dialog focus capture, restoration, detached/hidden guard, and reset
  {
    const { openUnsavedGuardDialog, closeUnsavedGuardDialog } = cmsLabels;
    const prevDocument = global.document;
    try {
      const mockBody = { tagName: "BODY" };
      const mockTrigger = {
        tagName: "BUTTON",
        isConnected: true,
        disabled: false,
        hidden: false,
        focusCount: 0,
        focus() {
          this.focusCount += 1;
          mockDoc.activeElement = this;
        }
      };
      const mockSaveAction = {
        id: "unsaved-guard-save",
        focusCount: 0,
        focus() {
          this.focusCount += 1;
          mockDoc.activeElement = this;
        }
      };
      const mockDlg = {
        id: "unsaved-guard-dialog",
        open: false,
        contains(el) {
          return el === mockSaveAction;
        },
        showModal() {
          this.open = true;
        },
        close() {
          this.open = false;
        },
        removeAttribute(attr) {
          if (attr === "open") this.open = false;
        }
      };
      const mockDoc = {
        body: mockBody,
        documentElement: { tagName: "HTML" },
        activeElement: mockTrigger,
        getElementById(id) {
          if (id === "unsaved-guard-dialog") return mockDlg;
          if (id === "unsaved-guard-save") return mockSaveAction;
          return null;
        }
      };
      global.document = mockDoc;

      assert.strictEqual(
        openUnsavedGuardDialog({ type: "back", button: mockTrigger }),
        true,
        "openUnsavedGuardDialog must open dialog and return true"
      );
      assert.strictEqual(
        getUnsavedGuardState().unsavedGuardTriggerEl,
        mockTrigger,
        "openUnsavedGuardDialog must capture document.activeElement"
      );
      assert.strictEqual(
        mockDoc.activeElement,
        mockSaveAction,
        "openUnsavedGuardDialog must move focus to #unsaved-guard-save"
      );

      closeUnsavedGuardDialog();
      assert.strictEqual(
        mockDoc.activeElement,
        mockTrigger,
        "closeUnsavedGuardDialog must restore focus to triggering element"
      );
      assert.strictEqual(
        getUnsavedGuardState().unsavedGuardTriggerEl,
        null,
        "closeUnsavedGuardDialog must clear stored trigger reference"
      );

      // Detached element must not be focused on close
      mockTrigger.focusCount = 0;
      mockDoc.activeElement = mockTrigger;
      openUnsavedGuardDialog({ type: "back", button: mockTrigger });
      mockTrigger.isConnected = false;
      closeUnsavedGuardDialog();
      assert.strictEqual(
        mockTrigger.focusCount,
        0,
        "closeUnsavedGuardDialog must not focus a detached trigger element"
      );

      // restoreFocus: false skips restoring focus (used by Leave Without Saving)
      mockTrigger.isConnected = true;
      mockTrigger.focusCount = 0;
      mockDoc.activeElement = mockTrigger;
      openUnsavedGuardDialog({ type: "back", button: mockTrigger });
      closeUnsavedGuardDialog({ restoreFocus: false });
      assert.strictEqual(
        mockTrigger.focusCount,
        0,
        "closeUnsavedGuardDialog({ restoreFocus: false }) must not focus trigger element"
      );

      // resetUnsavedGuardState clears stored reference
      mockDoc.activeElement = mockTrigger;
      openUnsavedGuardDialog({ type: "back", button: mockTrigger });
      resetUnsavedGuardState();
      assert.strictEqual(
        getUnsavedGuardState().unsavedGuardTriggerEl,
        null,
        "resetUnsavedGuardState must clear unsavedGuardTriggerEl"
      );
    } finally {
      if (prevDocument === undefined) {
        delete global.document;
      } else {
        global.document = prevDocument;
      }
      resetUnsavedGuardState();
    }
  }
}

console.log("✓ Unsaved-changes navigation guard verified");

const fulfillmentHtml = fs.readFileSync(path.join(ROOT, "admin/fulfillment.html"), "utf8");
assert(
  fulfillmentHtml.includes("@media (max-width: 600px)") &&
    fulfillmentHtml.includes("overflow-wrap: anywhere"),
  "admin/fulfillment.html must include mobile media query and overflow-wrap rules"
);

console.log("✓ resolveCmsViewState and mobile CMS CSS invariants verified");

console.log("--- Testing CMS preSave leading-zero decimal normalization ---");
const {
  normalizeLeadingZeroDecimals,
  normalizeDecimalsInValue,
  handlePreSaveNormalizeDecimals,
  registerDecimalNormalizer
} = cmsLabels;

assert.strictEqual(
  normalizeLeadingZeroDecimals("Just a rich little .5 oz balm."),
  "Just a rich little 0.5 oz balm.",
  "Adds leading 0 before .5 oz"
);
assert.strictEqual(
  normalizeLeadingZeroDecimals("(.25 fl oz), .5oz, .75 ml, .5 g, .5 in., .5%"),
  "(0.25 fl oz), 0.5oz, 0.75 ml, 0.5 g, 0.5 in., 0.5%",
  "Handles parentheses, compact units, metric, inches, and percentages"
);
assert.strictEqual(
  normalizeLeadingZeroDecimals(".5 oz sample — .25 oz travel tin"),
  "0.5 oz sample — 0.25 oz travel tin",
  "Handles start-of-string and multiple decimals in one sentence"
);
assert.strictEqual(
  normalizeLeadingZeroDecimals("1.5 oz, 0.5 oz, ...5 oz, https://example.com/.5oz, file.5g"),
  "1.5 oz, 0.5 oz, ...5 oz, https://example.com/.5oz, file.5g",
  "Leaves prefixed decimals, ellipses, URLs, and dotted tokens untouched"
);

// Plain JS object skipping URL/ID/slug/image fields
const samplePlain = {
  id: "balm-.5oz",
  slug: ".5oz",
  etsyUrl: "https://example.com/.5oz",
  image: "assets/img/.5oz.jpg",
  blurb: "A .5 oz tin",
  variants: [{ label: ".5 oz tin" }]
};
const normalizedPlain = normalizeDecimalsInValue(samplePlain, "");
assert.strictEqual(normalizedPlain.id, "balm-.5oz", "Skips id field");
assert.strictEqual(normalizedPlain.slug, ".5oz", "Skips slug field");
assert.strictEqual(normalizedPlain.etsyUrl, "https://example.com/.5oz", "Skips etsyUrl field");
assert.strictEqual(normalizedPlain.image, "assets/img/.5oz.jpg", "Skips image field");
assert.strictEqual(normalizedPlain.blurb, "A 0.5 oz tin", "Normalizes blurb");
assert.strictEqual(normalizedPlain.variants[0].label, "0.5 oz tin", "Normalizes nested arrays");
assert.strictEqual(
  normalizeDecimalsInValue(normalizedPlain, ""),
  normalizedPlain,
  "Preserves reference when already normalized"
);

// Immutable-like Map/List payload as Sveltia CMS passes in preSave
function makeImmMap(obj) {
  const m = Object.assign({}, obj);
  return {
    get: (k) => m[k],
    set: (k, v) => makeImmMap(Object.assign({}, m, { [k]: v })),
    forEach: (cb) => Object.keys(m).forEach((k) => cb(m[k], k))
  };
}
const immData = makeImmMap({ blurb: "Pocket .5 oz salve", etsyUrl: "https://etsy.com/.5oz" });
const immEntry = { get: (k) => (k === "data" ? immData : undefined) };
const preSaveResult = handlePreSaveNormalizeDecimals({ entry: immEntry });
assert.strictEqual(preSaveResult.get("blurb"), "Pocket 0.5 oz salve", "Normalizes Immutable data");
assert.strictEqual(
  preSaveResult.get("etsyUrl"),
  "https://etsy.com/.5oz",
  "Preserves URL field in Immutable data"
);
assert.strictEqual(
  handlePreSaveNormalizeDecimals({ entry: { get: () => preSaveResult } }),
  undefined,
  "Returns undefined when nothing changed"
);

let registered = null;
assert.strictEqual(registerDecimalNormalizer({}), false, "No-ops when CMS API lacks listener");
assert.strictEqual(
  registerDecimalNormalizer({
    registerEventListener(cfg) {
      registered = cfg;
    }
  }),
  true,
  "Registers preSave listener when available"
);
assert.strictEqual(registered.name, "preSave", "Registers on preSave");
assert.strictEqual(registered.handler, handlePreSaveNormalizeDecimals, "Binds decimal normalizer");
console.log("✓ CMS preSave leading-zero decimal normalization verified");

console.log("--- Testing CMS preSave product ID sync for new & duplicated products ---");
const { slugifyProductId, handlePreSaveSyncProductId, registerProductIdSync } = cmsLabels;

assert.strictEqual(
  slugifyProductId("Bourbon Beard Salve"),
  "bourbon-beard-salve",
  "slugifyProductId converts product name to lowercase hyphenated slug"
);
assert.strictEqual(
  slugifyProductId("Y'allternative Cedar & Sage Balm!"),
  "yallternative-cedar-sage-balm",
  "slugifyProductId strips apostrophes and collapses punctuation"
);
assert.strictEqual(
  slugifyProductId("Café Ñight Salve"),
  "cafe-night-salve",
  "slugifyProductId strips diacritics into ASCII slug"
);
assert.strictEqual(
  slugifyProductId("a".repeat(100)),
  "a".repeat(81),
  "slugifyProductId caps slug length at 81 characters to match PRODUCT_ID_RE"
);
assert.strictEqual(
  slugifyProductId("!!!"),
  "",
  "slugifyProductId returns empty string when name contains no slugifiable characters"
);

// Duplicating a product with a renamed title (Immutable Map payload)
{
  const dupData = makeImmMap({ id: "beard-salve", name: "Cedar & Sage Beard Salve" });
  const dupEntry = makeImmMap({
    collection: "products",
    newRecord: true,
    slug: "",
    path: "",
    data: dupData
  });
  const synced = handlePreSaveSyncProductId({ entry: dupEntry });
  assert.strictEqual(
    synced && synced.get("id"),
    "cedar-sage-beard-salve",
    "Duplicated product with renamed title updates read-only id from name"
  );
  assert.strictEqual(
    synced.get("name"),
    "Cedar & Sage Beard Salve",
    "Duplicated product preserves name and other fields"
  );
}

// Duplicating a product without renaming (derived ID equals copied ID -> no-op)
{
  const unrenamedData = makeImmMap({ id: "sleep-salve", name: "Sleep Salve" });
  const unrenamedEntry = makeImmMap({
    collection: "products",
    newRecord: true,
    slug: "",
    path: "",
    data: unrenamedData
  });
  assert.strictEqual(
    handlePreSaveSyncProductId({ entry: unrenamedEntry }),
    undefined,
    "Duplicated product whose name already matches id returns undefined (handled by stamp-product-ids.js if Sveltia appends -1)"
  );
}

// Saving a new blank product (missing or empty id)
{
  const blankPlainEntry = {
    collection: "products",
    slug: "",
    path: "",
    data: { id: "", name: "Rosemary Hair Oil" }
  };
  const syncedBlank = handlePreSaveSyncProductId({ entry: blankPlainEntry });
  assert.strictEqual(
    syncedBlank && syncedBlank.id,
    "rosemary-hair-oil",
    "New blank product derives id from name"
  );

  const missingIdEntry = {
    collection: "products",
    newRecord: true,
    data: { name: "Pine Tar Soap" }
  };
  const syncedMissing = handlePreSaveSyncProductId({ entry: missingIdEntry });
  assert.strictEqual(
    syncedMissing && syncedMissing.id,
    "pine-tar-soap",
    "New product with omitted id derives id from name"
  );
}

// Existing published product must NEVER have its id overwritten even when renamed
{
  const existingByFlag = makeImmMap({
    collection: "products",
    newRecord: false,
    slug: "beard-salve",
    path: "assets/data/products/beard-salve.json",
    data: makeImmMap({ id: "beard-salve", name: "Totally Renamed Beard Salve" })
  });
  assert.strictEqual(
    handlePreSaveSyncProductId({ entry: existingByFlag }),
    undefined,
    "Existing product (newRecord: false) preserves its published id when renamed"
  );

  const existingBySlug = {
    collection: "products",
    slug: "beard-salve",
    data: { id: "beard-salve", name: "Renamed Without NewRecord Flag" }
  };
  assert.strictEqual(
    handlePreSaveSyncProductId({ entry: existingBySlug }),
    undefined,
    "Existing product identified by non-empty slug preserves its published id"
  );

  const existingByPath = {
    collection: "products",
    path: "assets/data/products/beard-salve.json",
    data: { id: "beard-salve", name: "Renamed With Path Only" }
  };
  assert.strictEqual(
    handlePreSaveSyncProductId({ entry: existingByPath }),
    undefined,
    "Existing product identified by non-empty path preserves its published id"
  );
}

// Non-product collections are untouched
{
  const journalEntry = makeImmMap({
    collection: "journal",
    newRecord: true,
    data: makeImmMap({ id: "old-post", name: "New Post" })
  });
  assert.strictEqual(
    handlePreSaveSyncProductId({ entry: journalEntry }),
    undefined,
    "Non-product collections are ignored by handlePreSaveSyncProductId"
  );
}

let registeredProductSync = null;
assert.strictEqual(
  registerProductIdSync({}),
  false,
  "registerProductIdSync no-ops when CMS API lacks registerEventListener"
);
assert.strictEqual(
  registerProductIdSync({
    registerEventListener(cfg) {
      registeredProductSync = cfg;
    }
  }),
  true,
  "registerProductIdSync registers preSave listener when available"
);
assert.strictEqual(registeredProductSync.name, "preSave", "Registers product ID sync on preSave");
assert.strictEqual(
  registeredProductSync.handler,
  handlePreSaveSyncProductId,
  "Binds handlePreSaveSyncProductId"
);
console.log("✓ CMS preSave product ID sync verified");

console.log("--- Testing live CMS claims heads-up & config UX hints ---");
const { findClaimTermsInText, inspectEditorClaimInputs } = cmsLabels;

assert.deepStrictEqual(
  findClaimTermsInText("Y'all Heal Now Salve for pain relief and mosquitoes"),
  ["heal", "relief", "pain", "mosquitoes"],
  "Detects drug and pesticide terms from copy-claims-rules.js"
);
assert.deepStrictEqual(
  findClaimTermsInText("Rich cedarwood balm that calms dry skin. Safe to gift."),
  [],
  "Does not nag on sensory copy or bare 'safe'"
);
assert.strictEqual(
  findClaimTermsInText("healing").includes("healing"),
  true,
  "Matches standalone 'healing' without substring false positives"
);
assert.deepStrictEqual(
  findClaimTermsInText("A great treat, healthy-looking glow, sticky notes"),
  ["treat"],
  "Matches whole words ('treat'), not substrings ('healthy', 'sticky')"
);

const mockClaimRoot = {
  querySelectorAll(sel) {
    if (sel.includes('data-key-path="name"')) {
      return [
        { value: "Bug Off B*tch Porch Mist" },
        { value: "Rich balm with all natural relief" }
      ];
    }
    return [];
  }
};
const claimMsg = inspectEditorClaimInputs(mockClaimRoot, "#/collections/products/entries/foo");
assert(
  claimMsg.includes("Claims heads-up (still lets you save):") &&
    claimMsg.includes('"relief"') &&
    claimMsg.includes('"all natural"'),
  "Builds non-blocking heads-up message for product editor route"
);
assert.strictEqual(
  inspectEditorClaimInputs(mockClaimRoot, "#/collections/products"),
  "",
  "Stays quiet outside product editor routes"
);
assert(
  adminHtml.includes('id="cms-claims-banner"') && adminHtml.includes('class="cms-banner-stack"'),
  "admin/index.html mounts the non-blocking claims banner inside .cms-banner-stack"
);

const configYmlText = fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8");
assert(
  configYmlText.includes(".HEIC") &&
    configYmlText.includes("Renaming keeps the product's web link safe") &&
    configYmlText.includes("wait 1 min to batch together (~3–5 min total to go live)"),
  "admin/config.yml carries JPG/PNG/HEIC, rename checklist, and unified publish-time hints"
);
assert(
  !configYmlText.includes("auto-publish in batches within ~10 minutes") &&
    !configYmlText.includes("auto-publish within ~10 minutes"),
  "No conflicting legacy publish-time wording left in admin/config.yml"
);
console.log("✓ Live CMS claims heads-up and config UX hints verified");

console.log("--- Testing newly exposed CMS fields & auto-publish allow-list ---");
const siteFields = siteObject && siteObject.fields ? siteObject.fields : [];
const byName = (arr, name) => (arr || []).find((f) => f && f.name === name);

// Saved rewards copy/badge fields stay always visible (no `condition:`) so
// toggling rewards off never hides saved wording; only the numeric earn rate
// stays conditional.
for (const rewardCopyKey of ["loyaltyPointsName", "loyaltyPointsSingular", "loyaltyBadgeEmoji"]) {
  const f = byName(siteFields, rewardCopyKey);
  assert(
    f && f.widget === "string",
    `${rewardCopyKey} must be a visible string field in content.site`
  );
  assert.strictEqual(
    f.condition,
    undefined,
    `${rewardCopyKey} must not define a condition block (saved copy must stay visible when rewards are off)`
  );
  assert(
    typeof f.hint === "string" && /stays saved/i.test(f.hint),
    `${rewardCopyKey} hint must explain that the saved value stays stored when rewards are off`
  );
}
const pointsRateField = byName(siteFields, "loyaltyPointsPerDollar");
assert(
  pointsRateField && pointsRateField.widget === "number",
  "loyaltyPointsPerDollar must be an editable number field"
);
assert.deepStrictEqual(
  pointsRateField.condition,
  { field: "enableLoyaltyPoints", eq: true },
  "loyaltyPointsPerDollar must show conditionally only when enableLoyaltyPoints is true"
);

const igField = byName(siteFields, "instagramFeedId");
assert(igField && igField.widget === "string", "site.instagramFeedId must be declared in schema");
assert.strictEqual(
  igField.condition,
  undefined,
  "site.instagramFeedId must not define a condition block (saved feed ID must stay visible when social feed is off)"
);
assert(
  typeof igField.hint === "string" && /stays saved/i.test(igField.hint),
  "site.instagramFeedId hint must explain that the saved feed ID stays stored when the social feed is off"
);

// Native Sveltia condition guards stay on numeric operational delay inputs
const usageDelayField = byName(siteFields, "usageGuideDelayDays");
assert.deepStrictEqual(
  usageDelayField && usageDelayField.condition,
  { field: "enableUsageGuideEmails", eq: true },
  "site.usageGuideDelayDays must show conditionally only when enableUsageGuideEmails is true"
);
const replenishmentDelayField = byName(siteFields, "replenishmentDelayDays");
assert.deepStrictEqual(
  replenishmentDelayField && replenishmentDelayField.condition,
  { field: "enableReplenishmentEmails", eq: true },
  "site.replenishmentDelayDays must show conditionally only when enableReplenishmentEmails is true"
);
const promoPromptField = byName(siteFields, "promoCodePrompt");
assert(
  promoPromptField && promoPromptField.widget === "string",
  "site.promoCodePrompt must be a visible string field in content.site"
);
assert.strictEqual(
  promoPromptField.condition,
  undefined,
  "site.promoCodePrompt must not define a condition block (saved wording must stay visible when promo codes are off)"
);
assert(
  typeof promoPromptField.hint === "string" && /stays saved/i.test(promoPromptField.hint),
  "site.promoCodePrompt hint must explain that saved wording stays stored when promo codes are off"
);

// Schema guard: never attach Sveltia `condition:` rules to fields that store
// saved copy (string/text/markdown/code) or prices/monetary amounts, or to
// containers wrapping them.
const COPY_WIDGETS = new Set(["string", "text", "markdown", "code"]);
const PRICE_NAME_RE = /(price|cost|amount|discount|percentoff|threshold|subtotal|total|fee)/i;
const PRICE_LABEL_RE = /(price|discount|percent off|cost|fee|cart total|threshold)/i;

function isSavedCopyOrPriceField(field) {
  if (!field || typeof field !== "object") return false;
  const widget = field.widget || "string";
  if (COPY_WIDGETS.has(widget)) return true;
  if (widget === "number") {
    const name = String(field.name || "");
    const label = String(field.label || "");
    return PRICE_NAME_RE.test(name) || PRICE_LABEL_RE.test(label);
  }
  if (widget === "list") {
    if (Array.isArray(field.fields)) {
      return field.fields.some((sub) => isSavedCopyOrPriceField(sub));
    }
    if (field.field) {
      return isSavedCopyOrPriceField(field.field);
    }
    if (Array.isArray(field.types)) {
      return field.types.some(
        (t) => t && Array.isArray(t.fields) && t.fields.some((sub) => isSavedCopyOrPriceField(sub))
      );
    }
    // A bare `widget: list` without `fields`/`field`/`types` stores string items
    return true;
  }
  if (widget === "object") {
    return Array.isArray(field.fields) && field.fields.some((sub) => isSavedCopyOrPriceField(sub));
  }
  return false;
}

function scanConditionalFields(cmsConfig) {
  let scannedCount = 0;
  const conditionalFields = [];
  const violations = [];

  function walkFields(fields, prefix) {
    if (!Array.isArray(fields)) return;
    for (const field of fields) {
      if (!field || typeof field !== "object") continue;
      scannedCount += 1;
      const fieldPath = prefix ? `${prefix}.${field.name}` : String(field.name || "<unnamed>");
      if (field.condition !== undefined) {
        conditionalFields.push(fieldPath);
        if (isSavedCopyOrPriceField(field)) {
          violations.push({
            path: fieldPath,
            widget: field.widget || "string",
            label: field.label || ""
          });
        }
      }
      if (Array.isArray(field.fields)) walkFields(field.fields, fieldPath);
      if (field.field) walkFields([field.field], fieldPath);
      if (Array.isArray(field.types)) {
        for (const t of field.types) {
          if (t && Array.isArray(t.fields)) {
            walkFields(t.fields, `${fieldPath}<${t.name || "type"}>`);
          }
        }
      }
    }
  }

  for (const col of (cmsConfig && cmsConfig.collections) || []) {
    if (Array.isArray(col.fields)) walkFields(col.fields, `collections.${col.name}`);
    for (const file of col.files || []) {
      if (Array.isArray(file.fields)) {
        walkFields(file.fields, `collections.${col.name}/${file.name}`);
      }
    }
  }
  for (const singleton of (cmsConfig && cmsConfig.singletons) || []) {
    if (Array.isArray(singleton.fields))
      walkFields(singleton.fields, `singletons.${singleton.name}`);
  }

  return { scannedCount, conditionalFields, violations };
}

const liveSchemaScan = scanConditionalFields(config);
assert(
  liveSchemaScan.scannedCount >= 400,
  `Schema guard must scan full admin/config.yml (expected >= 400 fields, saw ${liveSchemaScan.scannedCount})`
);
assert.deepStrictEqual(
  liveSchemaScan.violations,
  [],
  `Disallowed Sveltia condition: rule on saved copy or price field(s): ${liveSchemaScan.violations
    .map((v) => `${v.path} (widget: ${v.widget})`)
    .join(
      ", "
    )}. Editorial safety rule: never attach condition: to fields that store saved copy or prices because turning a toggle off hides saved values from editors.`
);
assert.deepStrictEqual(
  liveSchemaScan.conditionalFields,
  [
    "singletons.content.site.loyaltyPointsPerDollar",
    "singletons.content.site.usageGuideDelayDays",
    "singletons.content.site.replenishmentDelayDays"
  ],
  "Only the three numeric operational fields in Site Settings should carry Sveltia condition: rules"
);

// Positive controls proving the schema guard rejects condition: on copy or price fields
const copyGuardProbe = scanConditionalFields({
  singletons: [
    {
      name: "content",
      fields: [
        {
          name: "site",
          widget: "object",
          fields: [
            {
              name: "promoCodePrompt",
              widget: "string",
              condition: { field: "enablePromoCodes", eq: true }
            },
            {
              name: "usageGuideDelayDays",
              widget: "number",
              condition: { field: "enableUsageGuideEmails", eq: true }
            }
          ]
        }
      ]
    }
  ]
});
assert.deepStrictEqual(
  copyGuardProbe.violations.map((v) => v.path),
  ["singletons.content.site.promoCodePrompt"],
  "Schema guard must reject condition: on string copy fields while allowing numeric delay fields"
);

const priceGuardProbe = scanConditionalFields({
  collections: [
    {
      name: "products",
      fields: [
        {
          name: "salePrice",
          label: "Sale price",
          widget: "number",
          condition: { field: "onSale", eq: true }
        },
        {
          name: "announcement",
          widget: "object",
          condition: { field: "showAnnouncement", eq: true },
          fields: [{ name: "text", widget: "text" }]
        }
      ]
    }
  ]
});
assert.deepStrictEqual(
  priceGuardProbe.violations.map((v) => v.path),
  ["collections.products.salePrice", "collections.products.announcement"],
  "Schema guard must reject condition: on numeric price fields and on containers wrapping saved copy"
);

// enableMarketReminders uses customer prefix and sits contiguously with customer email switches
const marketRemindersField = byName(siteFields, "enableMarketReminders");
assert.strictEqual(
  marketRemindersField && marketRemindersField.label,
  "Emails to customers · Remind subscribers before a market",
  "site.enableMarketReminders must use the 'Emails to customers ·' label prefix"
);
const visibleSiteFields = siteFields.filter((f) => f && f.widget !== "hidden");
const customerEmailIndices = visibleSiteFields
  .map((f, idx) =>
    typeof f.label === "string" && f.label.startsWith("Emails to customers ·") ? idx : -1
  )
  .filter((idx) => idx !== -1);
assert.strictEqual(
  customerEmailIndices.length,
  8,
  "Expected 8 'Emails to customers ·' fields in content.site"
);
assert.strictEqual(
  customerEmailIndices[customerEmailIndices.length - 1] - customerEmailIndices[0] + 1,
  customerEmailIndices.length,
  "All 'Emails to customers ·' fields must sit in one contiguous block"
);
const customerEmailNames = customerEmailIndices.map((idx) => visibleSiteFields[idx].name);
for (const expectedName of [
  "enableUsageGuideEmails",
  "usageGuideDelayDays",
  "enableReplenishmentEmails",
  "replenishmentDelayDays",
  "enableWinbackEmails",
  "enableRewardExpiryReminders",
  "enableMarketReminders",
  "enableWorkshopReminders"
]) {
  assert(
    customerEmailNames.includes(expectedName),
    `Customer email block must include ${expectedName}`
  );
}

// enablePromoCodes and promoCodePrompt sit contiguously in the Shop toggle group
const shopIndices = visibleSiteFields
  .map((f, idx) =>
    typeof f.label === "string" && (f.label.startsWith("Shop ·") || f.label.startsWith("Rewards ·"))
      ? idx
      : -1
  )
  .filter((idx) => idx !== -1);
assert(shopIndices.length >= 14, "Expected at least 14 Shop/Rewards fields in content.site");
assert.strictEqual(
  shopIndices[shopIndices.length - 1] - shopIndices[0] + 1,
  shopIndices.length,
  "All 'Shop ·' (and conditional 'Rewards ·') fields must sit contiguously"
);
const shopFieldNames = shopIndices.map((idx) => visibleSiteFields[idx].name);
assert(
  shopFieldNames.includes("enablePromoCodes") && shopFieldNames.includes("promoCodePrompt"),
  "enablePromoCodes and promoCodePrompt must sit inside the contiguous Shop toggle group"
);

// Preserve all 9 hidden integration keys in content.site and 3 hidden operational keys in site.automations
for (const hiddenSiteKey of [
  "stripePublishableKey",
  "turnstileSiteKey",
  "kitFormAction",
  "tawkToPropertyId",
  "tawkToWidgetId",
  "formspreeContactId",
  "formspreeReviewId",
  "formspreeRestockId",
  "umamiWebsiteId"
]) {
  const hf = byName(siteFields, hiddenSiteKey);
  assert(
    hf && hf.widget === "hidden",
    `content.site.${hiddenSiteKey} must remain declared with widget: hidden`
  );
}
const automationsObject = byName(siteFields, "automations");
for (const hiddenAutoKey of ["lowStockThreshold", "orderDigestHour", "marketReminderHour"]) {
  const haf = byName(automationsObject && automationsObject.fields, hiddenAutoKey);
  assert(
    haf && haf.widget === "hidden",
    `content.site.automations.${hiddenAutoKey} must remain declared with widget: hidden`
  );
}

const dispatchField = byName(siteFields, "dispatch");
assert(
  dispatchField &&
    dispatchField.widget === "object" &&
    dispatchField.collapsed === true &&
    byName(dispatchField.fields, "cutoffHour") &&
    byName(dispatchField.fields, "cutoffMinute"),
  "site.dispatch must be a collapsed editable object with cutoffHour and cutoffMinute"
);

const pastList = eventsSingleton && eventsSingleton.fields.find((f) => f.name === "past");
const pastEmojiField = byName(pastList && pastList.fields, "emoji");
const pastUrlField = byName(pastList && pastList.fields, "url");
const pastNoteField = byName(pastList && pastList.fields, "note");
assert(
  pastEmojiField &&
    pastEmojiField.widget === "hidden" &&
    !pastEmojiField.label &&
    pastUrlField &&
    pastUrlField.widget === "hidden" &&
    !pastUrlField.label &&
    byName(pastList && pastList.fields, "endDate"),
  "events.past must keep emoji and url as widget: hidden (unlabeled) alongside editable endDate"
);
assert(
  pastNoteField &&
    typeof pastNoteField.hint === "string" &&
    !/calendar invite/i.test(pastNoteField.hint),
  "events.past.note hint must not mention calendar invites"
);

const shopSection = byName(contentSingleton && contentSingleton.fields, "shop");
const shopSectionsObj = byName(shopSection && shopSection.fields, "sections");
const faqBannerTitleField = byName(shopSectionsObj && shopSectionsObj.fields, "faqBannerTitle");
assert(
  faqBannerTitleField && faqBannerTitleField.widget === "hidden" && !faqBannerTitleField.label,
  "shop.sections.faqBannerTitle must be declared with widget: hidden and no editor label"
);

{
  const quizCfg = config.singletons.find((s) => s && s.name === "quiz");
  const quizQuestions = byName(quizCfg && quizCfg.fields, "questions");
  const quizStepField = byName(quizQuestions && quizQuestions.fields, "step");
  assert(
    quizQuestions && quizQuestions.summary === "{{fields.title}}",
    "quiz.questions summary must be '{{fields.title}}' so order follows list drag order"
  );
  assert(
    quizStepField && quizStepField.widget === "hidden" && !quizStepField.label,
    "quiz.questions[].step must be declared with widget: hidden and no editor label"
  );
}

for (const prodKey of ["imageAlt", "seoTitle", "mpn"]) {
  assert(byName(productsCollection.fields, prodKey), `products must declare ${prodKey}`);
}

const journalCollection = config.collections.find((c) => c && c.name === "journal");
for (const jKey of ["imageAlt", "seoTitle", "seoDescription"]) {
  assert(byName(journalCollection.fields, jKey), `journal must declare ${jKey}`);
}

const socialSingleton = config.singletons.find((s) => s && s.name === "socialFeed");
assert(
  socialSingleton && socialSingleton.file === "assets/data/social-feed.json",
  "socialFeed singleton must point to assets/data/social-feed.json"
);
const socialPosts = byName(socialSingleton.fields, "posts");
const socialImg = byName(socialPosts && socialPosts.fields, "image");
assert(
  socialImg &&
    socialImg.accept === "image/jpeg,image/png,image/webp,image/heic,image/heif" &&
    socialImg.choose_url === false,
  "socialFeed.posts.image must enforce accept: image/jpeg,image/png,image/webp,image/heic,image/heif and choose_url: false"
);

const cmsPublishYml = fs.readFileSync(path.join(ROOT, ".github/workflows/cms-publish.yml"), "utf8");
const cmsCompileJs = fs.readFileSync(path.join(ROOT, "scripts/cms-compile.js"), "utf8");
assert(
  !configYmlText.includes("not iPhone .HEIC") && !configYmlText.includes("export it as JPG first"),
  "No manual .HEIC conversion warnings left in admin/config.yml"
);
assert(
  cmsPublishYml.includes("assets/data/social-feed.json") &&
    cmsPublishYml.includes("*.webp") &&
    !cmsPublishYml.includes("optimize-images.js --check") &&
    !cmsCompileJs.includes("--check") &&
    (cmsPublishYml.match(/node scripts\/optimize-images\.js\b/g) || []).length === 1 &&
    cmsPublishYml.includes('node scripts/cms-compile.js --base-head "$BASE_HEAD"') &&
    cmsCompileJs.includes('"scripts/optimize-images.js"'),
  ".github/workflows/cms-publish.yml must allow assets/data/social-feed.json, allow .webp uploads, and run incremental optimize-images.js (without --check) in both QA and shared compile helper"
);
const lpRate = byName(siteFields, "loyaltyPointsPerDollar");
const lpSteps = (lpRate.default - lpRate.min) / lpRate.step;
assert(
  lpRate.default >= lpRate.min && Math.abs(lpSteps - Math.round(lpSteps)) < 1e-9,
  "loyaltyPointsPerDollar default must land cleanly on an HTML5 min/step boundary"
);
assert(
  byName(productsCollection.fields, "seoTitle").maxlength <= 60 &&
    byName(journalCollection.fields, "seoTitle").maxlength <= 60,
  "seoTitle maxlength must not exceed the 60-character PDP_TITLE_MAX ceiling"
);
const adminCssText = fs.readFileSync(path.join(ROOT, "admin/admin.css"), "utf8");
assert(
  /\.cms-overlay-dock\s*\{[^}]*display\s*:\s*flex[^}]*flex-direction\s*:\s*column/is.test(
    adminCssText
  ) &&
    adminHtml.includes('id="cms-overlay-dock"') &&
    adminHtml.includes('id="publish-now-status"'),
  "admin/admin.css must clear #publish-now-status via the flex-column .cms-overlay-dock when stacking validation/claims banners"
);
console.log("✓ Newly exposed CMS fields and auto-publish allow-list verified");

console.log("--- Testing hardened CMS schema & preSave auto-ID generation ---");
const mpnField = byName(productsCollection.fields, "mpn");
assert(mpnField && mpnField.widget === "hidden", "products.mpn must be widget: hidden");

const stripeKeySchema = byName(siteFields, "stripePublishableKey");
const turnstileKeySchema = byName(siteFields, "turnstileSiteKey");
assert(
  stripeKeySchema && stripeKeySchema.widget === "hidden",
  "site.stripePublishableKey must be widget: hidden"
);
assert(
  turnstileKeySchema && turnstileKeySchema.widget === "hidden",
  "site.turnstileSiteKey must be widget: hidden"
);

const storeConfigSingleton = config.singletons.find((s) => s && s.name === "storeConfig");
const storeFields = (storeConfigSingleton && storeConfigSingleton.fields) || [];
const volumePricingField = byName(storeFields, "volumePricing");
const volumeIdField = byName(volumePricingField && volumePricingField.fields, "id");
assert(
  volumeIdField && volumeIdField.required === false && volumeIdField.readonly === true,
  "storeConfig.volumePricing.*.id must be required: false and readonly: true"
);

const faqField = byName(storeFields, "faq");
const faqAnswerField = byName(faqField && faqField.fields, "answer");
const expectedFaqButtons = ["bold", "italic", "link", "bulleted-list", "numbered-list"];
assert(
  faqAnswerField &&
    faqAnswerField.widget === "markdown" &&
    Array.isArray(faqAnswerField.modes) &&
    faqAnswerField.modes.length === 1 &&
    faqAnswerField.modes[0] === "rich_text" &&
    Array.isArray(faqAnswerField.buttons) &&
    JSON.stringify(faqAnswerField.buttons) === JSON.stringify(expectedFaqButtons) &&
    Array.isArray(faqAnswerField.editor_components) &&
    faqAnswerField.editor_components.length === 0,
  "storeConfig.faq.*.answer must be a rich_text markdown widget exposing bold, italic, link, bulleted-list, and numbered-list"
);

const productOrderField = byName(storeFields, "productOrder");
assert(
  productOrderField &&
    productOrderField.widget === "list" &&
    productOrderField.field &&
    productOrderField.field.widget === "relation" &&
    productOrderField.field.collection === "products" &&
    productOrderField.field.value_field === "id" &&
    Array.isArray(productOrderField.field.display_fields) &&
    productOrderField.field.display_fields.includes("name"),
  "storeConfig.productOrder must be a relation list referencing products by id and displaying name"
);
assert.strictEqual(
  productOrderField.summary,
  undefined,
  "storeConfig.productOrder must not override relation display names with summary: '{{fields.id}}'"
);
assert.strictEqual(
  productOrderField.collapsed,
  false,
  "storeConfig.productOrder must keep rows expanded (collapsed: false) so product names are visible during reordering"
);

// Collapsed photo lists must define summary templates with alt -> photo fallback
const productImagesField = byName(productsCollection.fields, "images");
assert.strictEqual(
  productImagesField && productImagesField.summary,
  "{{fields.alt || fields.photo}}",
  "products.images must declare summary: '{{fields.alt || fields.photo}}'"
);
const reviewsSingleton = config.singletons.find((s) => s && s.name === "reviews");
const reviewsListField = byName(reviewsSingleton && reviewsSingleton.fields, "reviews");
const reviewPhotosField = byName(reviewsListField && reviewsListField.fields, "photos");
assert.strictEqual(
  reviewPhotosField && reviewPhotosField.summary,
  "{{fields.alt || fields.photo}}",
  "reviews.reviews.photos must declare summary: '{{fields.alt || fields.photo}}'"
);

const searchObject = ((contentSingleton && contentSingleton.fields) || []).find(
  (f) => f && f.name === "search"
);
const extraSynonymsField = byName(searchObject && searchObject.fields, "extraSynonyms");
assert(
  extraSynonymsField &&
    typeof extraSynonymsField.hint === "string" &&
    extraSynonymsField.hint.includes("spaces") &&
    !extraSynonymsField.hint.includes("Use underscores"),
  "content.search.extraSynonyms hint must instruct normal words with spaces instead of underscores"
);
const extraSynonymsTermsField = byName(extraSynonymsField && extraSynonymsField.fields, "terms");
assert.strictEqual(
  extraSynonymsTermsField && extraSynonymsTermsField.label_singular,
  "Word",
  "content.search.extraSynonyms[].terms must set label_singular: Word"
);
assert.deepStrictEqual(
  extraSynonymsTermsField && extraSynonymsTermsField.field,
  { name: "term", label: "Word or phrase", widget: "string" },
  "content.search.extraSynonyms[].terms must declare a single child string field"
);

const quizSingleton = config.singletons.find((s) => s && s.name === "quiz");
const quizQuestionsField = byName(quizSingleton && quizSingleton.fields, "questions");
const quizQId = byName(quizQuestionsField && quizQuestionsField.fields, "id");
const quizQName = byName(quizQuestionsField && quizQuestionsField.fields, "name");
const quizOptionsField = byName(quizQuestionsField && quizQuestionsField.fields, "options");
const quizOptValue = byName(quizOptionsField && quizOptionsField.fields, "value");
assert(
  quizQId && quizQId.widget === "hidden" && quizQName && quizQName.widget === "hidden",
  "quiz.questions.*.id and quiz.questions.*.name must be widget: hidden"
);
assert(
  quizOptValue && quizOptValue.widget === "hidden",
  "quiz.questions.*.options.*.value must be widget: hidden"
);

const socialIdField = byName(socialPosts && socialPosts.fields, "id");
assert(
  socialIdField && socialIdField.required === false && socialIdField.readonly === true,
  "socialFeed.posts.*.id must be required: false and readonly: true"
);

const { ensureAutoIdsInValue } = cmsLabels;
const makeImmList = (arr) => {
  const list = arr.slice();
  return {
    get: (i) => list[i],
    set: (i, v) => {
      const next = list.slice();
      next[i] = v;
      return makeImmList(next);
    },
    forEach: (cb) => list.forEach((v, i) => cb(v, i))
  };
};

// Volume pricing: blank ID gets unique lowercase slug; existing ID is preserved
const immStoreData = makeImmMap({
  volumePricing: makeImmList([
    makeImmMap({ id: "", name: "2 oz Salve Multi-Buy" }),
    makeImmMap({ id: "salves-2oz", name: "2 oz Salve Multi-Buy" }),
    makeImmMap({ id: "", name: "2 oz Salve Multi-Buy" })
  ])
});
const nextStoreData = handlePreSaveNormalizeDecimals({
  entry: { get: (k) => (k === "data" ? immStoreData : undefined) }
});
assert.strictEqual(
  nextStoreData.get("volumePricing").get(0).get("id"),
  "2-oz-salve-multi-buy",
  "preSave generates lowercase slug for blank volumePricing.id"
);
assert.strictEqual(
  nextStoreData.get("volumePricing").get(1).get("id"),
  "salves-2oz",
  "preSave never rewrites existing volumePricing.id"
);
assert.strictEqual(
  nextStoreData.get("volumePricing").get(2).get("id"),
  "2-oz-salve-multi-buy-2",
  "preSave deduplicates colliding volumePricing slugs"
);

// storeConfig categories, concerns, bundles: blank IDs get unique lowercase slugs matching build-site-data.js
const immCatalogConfig = makeImmMap({
  categories: makeImmList([
    makeImmMap({ id: "salves", label: "Salves & Balms" }),
    makeImmMap({ id: "", label: "Salves" }),
    makeImmMap({ id: "  ", label: "Herbal Teas & Elixirs" }),
    makeImmMap({ id: "", label: "" })
  ]),
  concerns: makeImmList([
    makeImmMap({ id: "dry-skin", name: "Dry, Rough Skin" }),
    makeImmMap({ id: "", name: "Dry Skin" }),
    makeImmMap({ id: "", name: "Porch Vibes" }),
    makeImmMap({ id: "", name: "!!!" })
  ]),
  bundles: makeImmList([
    makeImmMap({ id: "starter-set", name: "Starter Set" }),
    makeImmMap({ id: "", name: "Starter Set" }),
    makeImmMap({ id: "", name: "Summer Solstice Box" }),
    makeImmMap({ id: "", name: "" })
  ]),
  volumePricing: makeImmList([
    makeImmMap({ id: "salves-2oz", name: "2 oz Salve Multi-Buy" }),
    makeImmMap({ id: "", name: "3+ Soap Bundle" })
  ])
});
const nextCatalogConfig = ensureAutoIdsInValue(immCatalogConfig);
assert.strictEqual(
  nextCatalogConfig.get("categories").get(0).get("id"),
  "salves",
  "preserves existing category id"
);
assert.strictEqual(
  nextCatalogConfig.get("categories").get(1).get("id"),
  "salves-2",
  "deduplicates colliding category slug against existing id"
);
assert.strictEqual(
  nextCatalogConfig.get("categories").get(2).get("id"),
  "herbal-teas-elixirs",
  "generates slug from label for blank category id"
);
assert.strictEqual(
  nextCatalogConfig.get("categories").get(3).get("id"),
  "category-4",
  "falls back to category-<1-based-index> when category label slug is empty"
);
assert.strictEqual(
  nextCatalogConfig.get("concerns").get(0).get("id"),
  "dry-skin",
  "preserves existing concern id"
);
assert.strictEqual(
  nextCatalogConfig.get("concerns").get(1).get("id"),
  "dry-skin-2",
  "deduplicates colliding concern slug against existing id"
);
assert.strictEqual(
  nextCatalogConfig.get("concerns").get(2).get("id"),
  "porch-vibes",
  "generates slug from name for blank concern id"
);
assert.strictEqual(
  nextCatalogConfig.get("concerns").get(3).get("id"),
  "concern-4",
  "falls back to concern-<1-based-index> when concern name slug is empty"
);
assert.strictEqual(
  nextCatalogConfig.get("bundles").get(0).get("id"),
  "starter-set",
  "preserves existing bundle id"
);
assert.strictEqual(
  nextCatalogConfig.get("bundles").get(1).get("id"),
  "starter-set-2",
  "deduplicates colliding bundle slug against existing id"
);
assert.strictEqual(
  nextCatalogConfig.get("bundles").get(2).get("id"),
  "summer-solstice-box",
  "generates slug from name for blank bundle id"
);
assert.strictEqual(
  nextCatalogConfig.get("bundles").get(3).get("id"),
  "bundle-4",
  "falls back to bundle-<1-based-index> when bundle name slug is empty"
);
assert.strictEqual(
  nextCatalogConfig.get("volumePricing").get(1).get("id"),
  "3-soap-bundle",
  "generates slug for blank volumePricing id alongside categories, concerns, and bundles"
);
assert.strictEqual(
  ensureAutoIdsInValue(nextCatalogConfig),
  nextCatalogConfig,
  "ensureAutoIdsInValue returns original storeConfig reference when all IDs already exist"
);

// Duplicate non-empty IDs across volumePricing, bundles (including add_to_top), concerns, and categories
const immDuplicatedStoreConfig = makeImmMap({
  categories: makeImmList([
    makeImmMap({ id: "salves", label: "Salves" }),
    makeImmMap({ id: "salves", label: "Salves Copy" })
  ]),
  concerns: makeImmList([
    makeImmMap({ id: "dry-skin", name: "Winter Dryness" }),
    makeImmMap({ id: "dry-skin", name: "Dry Skin" })
  ]),
  // bundles has add_to_top: true — copy inserted at index 0 and renamed must not steal original ID
  bundles: makeImmList([
    makeImmMap({ id: "starter-set", name: "Holiday Gift Box" }),
    makeImmMap({ id: "starter-set", name: "Starter Set" }),
    makeImmMap({ id: "porch-set", name: "Porch Set" }),
    makeImmMap({ id: "porch-set", name: "Porch Set" })
  ]),
  volumePricing: makeImmList([
    makeImmMap({ id: "salves-2oz", name: "2 oz Salve Multi-Buy", label: "2+ for $15" }),
    makeImmMap({ id: "salves-2oz", name: "4 oz Salve Multi-Buy", label: "2+ for $25" })
  ])
});
const nextDedupedStoreConfig = ensureAutoIdsInValue(immDuplicatedStoreConfig);
assert.strictEqual(
  nextDedupedStoreConfig.get("categories").get(0).get("id"),
  "salves",
  "keeps original category ID when duplicate copy is appended"
);
assert.strictEqual(
  nextDedupedStoreConfig.get("categories").get(1).get("id"),
  "salves-copy",
  "restamps duplicated category copy with fresh slug"
);
assert.strictEqual(
  nextDedupedStoreConfig.get("concerns").get(0).get("id"),
  "winter-dryness",
  "restamps renamed top-inserted concern copy instead of stealing original ID"
);
assert.strictEqual(
  nextDedupedStoreConfig.get("concerns").get(1).get("id"),
  "dry-skin",
  "preserves original concern ID whose derived slug matches"
);
assert.strictEqual(
  nextDedupedStoreConfig.get("bundles").get(0).get("id"),
  "holiday-gift-box",
  "add_to_top duplicated bundle renamed at index 0 gets fresh slug"
);
assert.strictEqual(
  nextDedupedStoreConfig.get("bundles").get(1).get("id"),
  "starter-set",
  "add_to_top original bundle at index 1 keeps its published ID"
);
assert.strictEqual(
  nextDedupedStoreConfig.get("bundles").get(2).get("id"),
  "porch-set",
  "when duplicated bundle slugs tie, first occurrence keeps the ID"
);
assert.strictEqual(
  nextDedupedStoreConfig.get("bundles").get(3).get("id"),
  "porch-set-2",
  "when duplicated bundle slugs tie, second occurrence gets a suffixed slug"
);
assert.strictEqual(
  nextDedupedStoreConfig.get("volumePricing").get(0).get("id"),
  "salves-2oz",
  "keeps original volumePricing ID on normal list"
);
assert.strictEqual(
  nextDedupedStoreConfig.get("volumePricing").get(1).get("id"),
  "4-oz-salve-multi-buy",
  "restamps duplicated volumePricing deal with fresh slug"
);
assert.strictEqual(
  ensureAutoIdsInValue(nextDedupedStoreConfig),
  nextDedupedStoreConfig,
  "ensureAutoIdsInValue returns original reference once duplicates are resolved"
);

// Product payloads carry concerns as a string array; ensureAutoIdsInValue must return original reference
const productWithStringConcerns = {
  id: "sleep-salve",
  name: "Sleep Salve",
  concerns: ["sleep-relaxation", "dry-skin"]
};
assert.strictEqual(
  ensureAutoIdsInValue(productWithStringConcerns),
  productWithStringConcerns,
  "ensureAutoIdsInValue leaves string-array concerns on product entries untouched"
);

// Social feed: blank ID gets unique slug; existing IDs are preserved
const nextSocialData = ensureAutoIdsInValue({
  posts: [
    { id: "", caption: "Fresh lavender salve batch!" },
    { id: "ugc-1", caption: "Existing post" },
    { id: "  ", caption: "Fresh lavender salve batch!" }
  ]
});
assert.strictEqual(
  nextSocialData.posts[0].id,
  "fresh-lavender-salve-batch",
  "preSave generates slug for blank socialFeed post id"
);
assert.strictEqual(nextSocialData.posts[1].id, "ugc-1", "preSave preserves existing socialFeed id");
assert.strictEqual(
  nextSocialData.posts[2].id,
  "fresh-lavender-salve-batch-2",
  "preSave deduplicates colliding socialFeed post slugs"
);

// Quiz: blank question id/name and option value are generated; existing ones preserved
const nextQuizData = ensureAutoIdsInValue({
  questions: [
    {
      id: "vibe",
      name: "quiz-vibe",
      title: "Step 1",
      options: [
        { value: "gothic-calm", label: "Southern Gothic Calm" },
        { value: "", label: "Forest Dusk" }
      ]
    },
    {
      id: "",
      name: "",
      title: "Preferred Scent Family",
      options: [
        { value: "", label: "Earthy & Woodsy" },
        { value: "", label: "Earthy & Woodsy" }
      ]
    }
  ]
});
assert.strictEqual(nextQuizData.questions[0].id, "vibe", "preserves existing quiz question id");
assert.strictEqual(
  nextQuizData.questions[0].name,
  "quiz-vibe",
  "preserves existing quiz question name"
);
assert.strictEqual(
  nextQuizData.questions[0].options[0].value,
  "gothic-calm",
  "preserves existing quiz option value"
);
assert.strictEqual(
  nextQuizData.questions[0].options[1].value,
  "forest-dusk",
  "generates slug for blank quiz option value"
);
assert.strictEqual(
  nextQuizData.questions[1].id,
  "preferred-scent-family",
  "generates slug for blank quiz question id"
);
assert.strictEqual(
  nextQuizData.questions[1].name,
  "quiz-preferred-scent-family",
  "generates quiz-<id> for blank quiz question name"
);
assert.strictEqual(
  nextQuizData.questions[1].options[0].value,
  "earthy-woodsy",
  "generates slug for new quiz question option"
);
assert.strictEqual(
  nextQuizData.questions[1].options[1].value,
  "earthy-woodsy-2",
  "deduplicates colliding quiz option values"
);
assert.strictEqual(
  ensureAutoIdsInValue(nextQuizData),
  nextQuizData,
  "ensureAutoIdsInValue returns original reference when all IDs already exist"
);
console.log("✓ Hardened CMS schema and preSave auto-ID generation verified");

console.log("--- Testing CMS bestseller, inStock filters, tags, comments, and defaults ---");
const productTagsField = byName(productsCollection.fields, "tags");
const productTagValues = (
  productTagsField && productTagsField.options ? productTagsField.options : []
).map((o) => (typeof o === "string" ? o : o && o.value));
assert(
  productTagValues.includes("instant-delivery"),
  "products.tags options must include 'instant-delivery'"
);

const productsDir = path.join(ROOT, "assets/data/products");
const productFiles = fs.readdirSync(productsDir).filter((f) => f.endsWith(".json"));
assert(productFiles.length > 0, "assets/data/products must contain product JSON files");
let liveInStockCount = 0;
let comingSoonCount = 0;
for (const file of productFiles) {
  const prod = JSON.parse(fs.readFileSync(path.join(productsDir, file), "utf8"));
  if (prod.comingSoon === true) {
    comingSoonCount++;
    assert.strictEqual(
      prod.inStock,
      undefined,
      `${file} is comingSoon and must omit inStock so it stays out of In Stock / Out of Stock filters`
    );
  } else {
    liveInStockCount++;
    assert.strictEqual(
      prod.inStock,
      true,
      `Live buyable product ${file} must explicitly set inStock: true for the CMS In Stock view filter`
    );
  }
}
assert(
  liveInStockCount >= 15,
  `Expected at least 15 live inStock products, found ${liveInStockCount}`
);
assert(comingSoonCount > 0, "Expected comingSoon products to be verified");

for (const bsId of ["frankincense-salve", "miracle-balm"]) {
  const prod = JSON.parse(fs.readFileSync(path.join(productsDir, `${bsId}.json`), "utf8"));
  assert.strictEqual(prod.bestseller, true, `${bsId}.json must set bestseller: true`);
  assert(
    !Array.isArray(prod.tags) || !prod.tags.includes("bestseller"),
    `${bsId}.json must not keep legacy 'bestseller' in tags`
  );
}

const lowStockField = byName(siteFields, "enableLowStockAlerts");
assert(
  lowStockField &&
    typeof lowStockField.hint === "string" &&
    lowStockField.hint.includes("3") &&
    !/automation settings/i.test(lowStockField.hint),
  "enableLowStockAlerts hint must state the built-in 3-unit threshold instead of pointing to Automation settings"
);

assert.strictEqual(
  socialSingleton.description,
  undefined,
  "socialFeed singleton must not use ignored top-level description:"
);
assert(
  socialPosts && typeof socialPosts.comment === "string" && socialPosts.comment.length > 0,
  "socialFeed.posts must carry the section guidance in comment:"
);

const fixtureContentJson = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/content.json"), "utf8")
);
const liveContentJson = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
);
for (const flagKey of [
  "enableLoyaltyPoints",
  "enableLiveChat",
  "enableLowStockAlerts",
  "enableJournal",
  "enableSocialFeed"
]) {
  const field = byName(siteFields, flagKey);
  assert(field, `site.${flagKey} must exist in admin/config.yml`);
  assert.strictEqual(
    typeof field.default,
    "boolean",
    `admin/config.yml default for site.${flagKey} must be a boolean`
  );
  assert.strictEqual(
    field.default,
    fixtureContentJson.site[flagKey],
    `admin/config.yml default for site.${flagKey} (${field.default}) must match fixture content.json (${fixtureContentJson.site[flagKey]})`
  );
  if (liveContentJson.site && liveContentJson.site[flagKey] !== undefined) {
    assert.strictEqual(
      typeof liveContentJson.site[flagKey],
      "boolean",
      `live content.json site.${flagKey} must be a boolean`
    );
  }
}
console.log("✓ CMS bestseller, inStock filters, tags, comments, and defaults verified");

// 8. Test waiting state, immediate preemption, annotation parsing, workflow_run chaining, and journal draft field
console.log(
  "--- 8. Testing waiting state, preemption, annotation parsing, workflow_run, and journal draft ---"
);

const {
  classifyActiveRunMode,
  formatCmsBranchLabel,
  parsePublishAnnotations,
  publishState,
  triggerAutoBatchDispatch,
  triggerImmediatePublish,
  renderPublishControl,
  clearPublishTimers,
  DEFAULT_FAILED_PUBLISH_MESSAGE
} = cmsLabels;

// 8a. Journal draft field in admin/config.yml
const draftField = byName(journalCollection.fields, "draft");
assert(
  draftField &&
    draftField.widget === "boolean" &&
    draftField.default === false &&
    draftField.required === false,
  "journal collection must declare an optional boolean draft field defaulting to false"
);

// 8b. Split-job concurrency in cms-publish.yml
const cmsPublishParsed = yaml.load(cmsPublishYml);
assert(
  cmsPublishParsed &&
    cmsPublishParsed.jobs &&
    cmsPublishParsed.jobs.debounce &&
    cmsPublishParsed.jobs.debounce.concurrency &&
    cmsPublishParsed.jobs.debounce.concurrency["cancel-in-progress"] === true,
  "cms-publish.yml debounce job must set cancel-in-progress: true so cms-publish-now preempts sleep 60"
);
assert(
  cmsPublishParsed &&
    cmsPublishParsed.jobs &&
    cmsPublishParsed.jobs["batch-and-publish"] &&
    cmsPublishParsed.jobs["batch-and-publish"].concurrency &&
    cmsPublishParsed.jobs["batch-and-publish"].concurrency["cancel-in-progress"] === false,
  "cms-publish.yml batch-and-publish job must set cancel-in-progress: false so active pushes are never killed"
);
assert(
  cmsPublishParsed.jobs["batch-and-publish"].needs === "debounce" ||
    (Array.isArray(cmsPublishParsed.jobs["batch-and-publish"].needs) &&
      cmsPublishParsed.jobs["batch-and-publish"].needs.includes("debounce")),
  "cms-publish.yml batch-and-publish job must depend on debounce"
);
assert.strictEqual(
  cmsPublishParsed.name,
  "CMS Auto-Publisher",
  "cms-publish.yml must keep workflow name 'CMS Auto-Publisher'"
);
assert(
  typeof cmsPublishParsed["run-name"] === "string" &&
    cmsPublishParsed["run-name"].includes("cms-publish-now") &&
    cmsPublishParsed["run-name"].includes("inputs.immediate") &&
    /Immediate/.test(cmsPublishParsed["run-name"]) &&
    /Batched/.test(cmsPublishParsed["run-name"]),
  "cms-publish.yml must declare a dynamic run-name distinguishing immediate runs from batched runs"
);
const mergeStep = cmsPublishParsed.jobs["batch-and-publish"].steps.find(
  (s) => s && s.id === "merge-cms"
);
const cleanupStep = cmsPublishParsed.jobs["batch-and-publish"].steps.find(
  (s) => s && s.name === "Push to Main & Clean Up CMS Branches"
);
assert(
  mergeStep &&
    typeof mergeStep.run === "string" &&
    mergeStep.run.includes("noop_branches+=(") &&
    mergeStep.run.includes("noop_branches=${noop_branches[*]:-}") &&
    mergeStep.run.includes("stale_count=$((stale_count + 1))"),
  "cms-publish.yml merge-cms step must track path_count == 0 branches in noop_branches and trigger has_stale"
);
assert(
  cleanupStep &&
    cleanupStep.env &&
    String(cleanupStep.env.NOOP_BRANCHES || "").includes("steps.merge-cms.outputs.noop_branches") &&
    typeof cleanupStep.run === "string" &&
    cleanupStep.run.includes("noop_branch_set") &&
    cleanupStep.run.includes("noop_branch_sha") &&
    cleanupStep.run.includes('--force-with-lease="refs/heads/${remote_name}:${fetched_sha}"') &&
    cleanupStep.run.includes('"$head_oid" = "$expected_noop_sha"'),
  "cms-publish.yml cleanup step must delete no-op branches with --force-with-lease against fetched SHA and close PRs only when headRefOid matches"
);

// 8c. Explicit workflow_dispatch chaining from cms-publish.yml to claims-review.yml and search-enrich.yml
assert(
  cleanupStep &&
    typeof cleanupStep.id === "string" &&
    cleanupStep.id.length > 0 &&
    cleanupStep.env &&
    String(cleanupStep.env.BASE_HEAD || "").includes("steps.merge-cms.outputs.base_head") &&
    typeof cleanupStep.run === "string" &&
    cleanupStep.run.includes('echo "pushed=true" >> "$GITHUB_OUTPUT"') &&
    cleanupStep.run.includes('echo "base_head=${BASE_HEAD}" >> "$GITHUB_OUTPUT"') &&
    cleanupStep.run.includes('echo "published_head=${PUBLISHED_HEAD}" >> "$GITHUB_OUTPUT"') &&
    cleanupStep.run.includes('echo "copy_changed=true" >> "$GITHUB_OUTPUT"') &&
    cleanupStep.run.includes('echo "products_changed=true" >> "$GITHUB_OUTPUT"'),
  "cms-publish.yml push step must declare an id and emit pushed, base_head, published_head, copy_changed, and products_changed outputs"
);
const batchJob = cmsPublishParsed.jobs["batch-and-publish"];
assert(
  batchJob &&
    batchJob.outputs &&
    String(batchJob.outputs.pushed || "").includes(`steps.${cleanupStep.id}.outputs.pushed`) &&
    String(batchJob.outputs.base_head || "").includes(
      `steps.${cleanupStep.id}.outputs.base_head`
    ) &&
    String(batchJob.outputs.published_head || "").includes(
      `steps.${cleanupStep.id}.outputs.published_head`
    ) &&
    String(batchJob.outputs.copy_changed || "").includes(
      `steps.${cleanupStep.id}.outputs.copy_changed`
    ) &&
    String(batchJob.outputs.products_changed || "").includes(
      `steps.${cleanupStep.id}.outputs.products_changed`
    ) &&
    !(batchJob.permissions && batchJob.permissions.actions),
  "cms-publish.yml batch-and-publish must expose push outputs and must NOT grant actions: write"
);
assert(
  !cmsPublishParsed.jobs["deploy-storefront"] &&
    !cmsPublishYml.includes("deploy-storefront.yml") &&
    !cmsPublishYml.includes("cloudflare/wrangler-action") &&
    !/secrets\.CLOUDFLARE_/.test(cmsPublishYml),
  "cms-publish.yml must not declare a deploy-storefront job, call deploy-storefront.yml, map Cloudflare secrets, or run inline wrangler-action"
);
const notifyJob = cmsPublishParsed.jobs["notify-downstream"];
assert(
  notifyJob &&
    (notifyJob.needs === "batch-and-publish" ||
      (Array.isArray(notifyJob.needs) && notifyJob.needs.includes("batch-and-publish"))) &&
    typeof notifyJob.if === "string" &&
    notifyJob.if.includes("always()") &&
    notifyJob.if.includes("needs.batch-and-publish.outputs.pushed == 'true'") &&
    notifyJob.permissions &&
    notifyJob.permissions.actions === "write" &&
    Array.isArray(notifyJob.steps) &&
    !notifyJob.steps.some((s) => s && typeof s.uses === "string" && s.uses.includes("checkout")),
  "cms-publish.yml notify-downstream job must be checkout-free, depend on batch-and-publish with always() && pushed == 'true', and grant actions: write"
);
const dispatchDeployStep = notifyJob.steps.find(
  (s) => s && typeof s.run === "string" && s.run.includes("deploy.yml")
);
assert(
  dispatchDeployStep &&
    dispatchDeployStep.env &&
    String(dispatchDeployStep.env.GH_TOKEN || "").includes("secrets.GITHUB_TOKEN") &&
    dispatchDeployStep.run.includes(
      "gh workflow run deploy.yml --ref main -f storefront_only=true -f allow_same_sha=false -f notify_indexnow=true"
    ),
  "cms-publish.yml notify-downstream must dispatch deploy.yml with storefront_only=true, allow_same_sha=false, and notify_indexnow=true"
);
const dispatchClaimsStep = notifyJob.steps.find(
  (s) => s && typeof s.run === "string" && s.run.includes("claims-review.yml")
);
const dispatchEnrichStep = notifyJob.steps.find(
  (s) => s && typeof s.run === "string" && s.run.includes("search-enrich.yml")
);
assert(
  dispatchClaimsStep &&
    typeof dispatchClaimsStep.if === "string" &&
    dispatchClaimsStep.if.includes("needs.batch-and-publish.outputs.copy_changed == 'true'") &&
    dispatchClaimsStep.env &&
    String(dispatchClaimsStep.env.GH_TOKEN || "").includes("secrets.GITHUB_TOKEN") &&
    dispatchClaimsStep.run.includes(
      'gh workflow run claims-review.yml --ref main -f base="$BASE_HEAD" -f head="$PUBLISHED_HEAD"'
    ),
  "cms-publish.yml notify-downstream must dispatch claims-review.yml with base/head SHAs when copy_changed == 'true'"
);
assert(
  dispatchEnrichStep &&
    typeof dispatchEnrichStep.if === "string" &&
    dispatchEnrichStep.if.includes("needs.batch-and-publish.outputs.products_changed == 'true'") &&
    dispatchEnrichStep.env &&
    String(dispatchEnrichStep.env.GH_TOKEN || "").includes("secrets.GITHUB_TOKEN") &&
    dispatchEnrichStep.run.includes(
      "gh workflow run search-enrich.yml --ref main -f dry_run=false"
    ),
  "cms-publish.yml notify-downstream must dispatch search-enrich.yml with dry_run=false when products_changed == 'true'"
);
for (const wfFile of ["claims-review.yml", "search-enrich.yml"]) {
  const wfRaw = fs.readFileSync(path.join(ROOT, ".github/workflows", wfFile), "utf8");
  const wf = yaml.load(wfRaw);
  assert(
    wf && wf.on && !wf.on.workflow_run && wf.on.workflow_dispatch,
    `${wfFile} must trigger via explicit workflow_dispatch and must NOT use workflow_run`
  );
  const firstJob = wf.jobs[Object.keys(wf.jobs)[0]];
  assert(
    firstJob &&
      typeof firstJob.if === "string" &&
      firstJob.if.includes("workflow_dispatch") &&
      !firstJob.if.includes("workflow_run") &&
      firstJob.if.includes("github-actions[bot]"),
    `${wfFile} job if condition must accept workflow_dispatch and skip bot pushes without workflow_run`
  );
}
const claimsReviewWf = yaml.load(
  fs.readFileSync(path.join(ROOT, ".github/workflows/claims-review.yml"), "utf8")
);
assert.strictEqual(
  claimsReviewWf && claimsReviewWf.concurrency && claimsReviewWf.concurrency.group,
  "claims-review-${{ github.ref }}-${{ github.event_name }}",
  "claims-review.yml concurrency group must include github.event_name so workflow_dispatch does not cancel push runs"
);
const searchEnrichWf = yaml.load(
  fs.readFileSync(path.join(ROOT, ".github/workflows/search-enrich.yml"), "utf8")
);
assert.strictEqual(
  searchEnrichWf &&
    searchEnrichWf.on &&
    searchEnrichWf.on.workflow_dispatch &&
    searchEnrichWf.on.workflow_dispatch.inputs &&
    searchEnrichWf.on.workflow_dispatch.inputs.dry_run &&
    searchEnrichWf.on.workflow_dispatch.inputs.dry_run.default,
  true,
  "search-enrich.yml manual workflow_dispatch dry_run default must remain true"
);

// 8d. classifyActiveRunMode & shouldAutoDispatchSave in waiting state
assert.strictEqual(
  classifyActiveRunMode(
    [{ name: "Debounce Window (Batching Consecutive Saves)", status: "in_progress" }],
    "ready"
  ),
  "waiting",
  "Active debounce job must classify as 'waiting'"
);
assert.strictEqual(
  classifyActiveRunMode(
    [
      { name: "Debounce Window (Batching Consecutive Saves)", status: "completed" },
      { name: "Batch & Publish CMS Edits", status: "in_progress" }
    ],
    "waiting"
  ),
  "publishing",
  "In-progress batch-and-publish job must classify as 'publishing'"
);
assert.strictEqual(
  classifyActiveRunMode(
    [{ name: "Debounce Window (Batching Consecutive Saves)", status: "in_progress" }],
    "ready",
    {
      name: "CMS Auto-Publisher (Batched)",
      display_title: "CMS Auto-Publisher (Batched)"
    }
  ),
  "waiting",
  "Active debounce job on a batched run must classify as 'waiting'"
);
assert.strictEqual(
  classifyActiveRunMode(
    [{ name: "Debounce Window (Batching Consecutive Saves)", status: "in_progress" }],
    "ready",
    {
      name: "CMS Auto-Publisher (Immediate)",
      display_title: "CMS Auto-Publisher (Immediate)"
    }
  ),
  "publishing",
  "Active debounce job on an immediate run must classify as 'publishing'"
);
assert.strictEqual(
  classifyActiveRunMode(
    [{ name: "Debounce Window (Batching Consecutive Saves)", status: "in_progress" }],
    "waiting",
    {
      name: "CMS Auto-Publisher (Immediate)",
      display_title: "CMS Auto-Publisher (Immediate)"
    }
  ),
  "publishing",
  "Immediate run metadata must override 'waiting' fallback mode"
);
assert.strictEqual(
  classifyActiveRunMode(
    [{ name: "Debounce Window (Batching Consecutive Saves)", status: "in_progress" }],
    "publishing",
    {
      name: "CMS Auto-Publisher (Batched)",
      display_title: "CMS Auto-Publisher (Batched)"
    }
  ),
  "publishing",
  "Active 'publishing' state must never downgrade back to 'waiting'"
);
assert.strictEqual(
  shouldAutoDispatchSave({
    saveTriggered: true,
    count: 1,
    fingerprint: "cms/products/sleep-salve@ccc",
    lastDispatchedFp: "cms/products/sleep-salve@aaa",
    activeRun: false,
    mode: "waiting"
  }),
  false,
  "shouldAutoDispatchSave must not re-dispatch while already in waiting mode"
);

// 8e. Annotation error parsing
assert.strictEqual(
  formatCmsBranchLabel("origin/cms/products/shea-butter"),
  "shea-butter",
  "formatCmsBranchLabel must extract entry slug from origin/cms/ branch"
);
const qaParsed = parsePublishAnnotations([
  {
    annotation_level: "failure",
    title: "CMS branch failed content QA",
    message:
      "origin/cms/products/shea-butter was NOT merged: content QA failed (✗ shea-butter: missing image file assets/img/missing.jpg). Other valid CMS branches still publish; fix this entry in /admin and save again."
  },
  {
    annotation_level: "failure",
    title: "CMS branch(es) rejected",
    message:
      "Not merged: origin/cms/products/shea-butter. Each failed content QA, touched files outside the content allow-list."
  },
  {
    annotation_level: "failure",
    title: "",
    message: "Process completed with exit code 1."
  }
]);
assert(
  qaParsed.includes('"shea-butter"') &&
    qaParsed.includes("missing image file assets/img/missing.jpg") &&
    !qaParsed.includes("Price difference = 0"),
  "parsePublishAnnotations must extract failing entry and real QA reason without hardcoded guess"
);

const conflictParsed = parsePublishAnnotations([
  {
    annotation_level: "failure",
    title: "CMS branch conflicts with main",
    message:
      "origin/cms/journal/spring-notes was NOT merged: it conflicts with main in: assets/data/journal/spring-notes.json. Other CMS branches still publish."
  }
]);
assert(
  conflictParsed.includes('"spring-notes"') && conflictParsed.includes("conflicts"),
  "parsePublishAnnotations must format merge conflict annotations cleanly"
);
assert.strictEqual(
  parsePublishAnnotations([
    { annotation_level: "failure", title: "", message: "Process completed with exit code 1." }
  ]),
  "",
  "parsePublishAnnotations must ignore generic exit-code boilerplate when no real annotations exist"
);

// 8e-2. Post-merge gate annotations (isolated branch, multi-branch fallback, direct gate scripts)
{
  const layoutBranch = parsePublishAnnotations([
    {
      annotation_level: "failure",
      title: "CMS branch failed text-layout gate",
      message:
        'origin/cms/pages/faq was NOT merged: text-layout gate failed (Page: faq.html - orphaned last lines 4/3 budget (faq.html @375px ("Long heading"))). Other valid CMS branches still publish; fix this entry in /admin and save again.'
    },
    {
      annotation_level: "failure",
      title: "CMS branch(es) rejected",
      message: "Not merged: origin/cms/pages/faq."
    }
  ]);
  assert(
    layoutBranch.includes('"faq"') &&
      layoutBranch.includes("text layout check failed") &&
      layoutBranch.includes("faq.html") &&
      layoutBranch.includes("Shorten or adjust the wording"),
    `parsePublishAnnotations must format isolated text-layout failure cleanly, got: ${layoutBranch}`
  );

  const a11yBranch = parsePublishAnnotations([
    {
      annotation_level: "failure",
      title: "CMS branch failed accessibility gate",
      message:
        "origin/cms/products/wild-salve was NOT merged: accessibility gate failed (Page: products/wild-salve.html - 1 accessibility violation(s): image-alt). Other valid CMS branches still publish; fix this entry in /admin and save again."
    }
  ]);
  assert(
    a11yBranch.includes('"wild-salve"') &&
      a11yBranch.includes("accessibility check failed") &&
      a11yBranch.includes("image-alt"),
    `parsePublishAnnotations must format isolated accessibility failure cleanly, got: ${a11yBranch}`
  );

  const smokeBranch = parsePublishAnnotations([
    {
      annotation_level: "failure",
      title: "CMS branch failed smoke test gate",
      message:
        "origin/cms/singletons/content was NOT merged: smoke test gate failed (Page: index.html - broken internal link). Other valid CMS branches still publish; fix this entry in /admin and save again."
    }
  ]);
  assert(
    smokeBranch.includes('"content"') &&
      smokeBranch.includes("site smoke check failed") &&
      smokeBranch.includes("broken internal link"),
    `parsePublishAnnotations must format isolated smoke failure cleanly, got: ${smokeBranch}`
  );

  const unitBranch = parsePublishAnnotations([
    {
      annotation_level: "failure",
      title: "CMS branch failed unit & QA gate",
      message:
        "origin/cms/products/pine-balm was NOT merged: unit & QA gate failed (Page: shop.html - Static QA gate: invalid price). Other valid CMS branches still publish; fix this entry in /admin and save again."
    }
  ]);
  assert(
    unitBranch.includes('"pine-balm"') &&
      unitBranch.includes("automated QA check failed") &&
      unitBranch.includes("invalid price"),
    `parsePublishAnnotations must format isolated unit & QA failure cleanly, got: ${unitBranch}`
  );

  const multiIsolated = parsePublishAnnotations([
    {
      annotation_level: "failure",
      title: "CMS branch failed text-layout gate",
      message:
        "origin/cms/pages/faq was NOT merged: text-layout gate failed (Page: faq.html - orphaned last lines 4/3 budget). Other valid CMS branches still publish; fix this entry in /admin and save again."
    },
    {
      annotation_level: "failure",
      title: "CMS branch failed accessibility gate",
      message:
        "origin/cms/pages/about was NOT merged: accessibility gate failed (Page: about.html - color-contrast). Other valid CMS branches still publish; fix this entry in /admin and save again."
    }
  ]);
  assert(
    multiIsolated.includes('"faq"') && multiIsolated.includes("(+ 1 more)"),
    `parsePublishAnnotations must summarize multiple isolated branch failures, got: ${multiIsolated}`
  );

  const batchFallback = parsePublishAnnotations([
    {
      annotation_level: "failure",
      title: "CMS batch failed text-layout gate",
      message:
        "No branches were published: text-layout gate failed (Page: faq.html - orphaned last lines 5/3 budget). Automatic isolation stopped after reaching the retry budget (4/4 attempts). Branches: origin/cms/pages/faq origin/cms/products/wild-salve."
    },
    {
      annotation_level: "failure",
      title: "CMS branch(es) rejected",
      message: "Not merged: origin/cms/pages/faq origin/cms/products/wild-salve."
    }
  ]);
  assert(
    batchFallback.includes('"faq"') &&
      batchFallback.includes('"wild-salve"') &&
      batchFallback.includes("text layout check failed") &&
      batchFallback.includes("Multiple drafts could not be isolated automatically"),
    `parsePublishAnnotations must format multi-branch batch fallback cleanly, got: ${batchFallback}`
  );

  const directGates = [
    ["Text-layout gate failed", "text layout check failed", "Page: faq.html - clipped text"],
    ["Accessibility gate failed", "accessibility check failed", "Page: reviews.html - contrast"],
    ["Smoke test gate failed", "site smoke check failed", "Page: shop.html - missing asset"],
    ["Unit & QA gate failed", "automated QA check failed", "Page: site-wide - Static QA failed"]
  ];
  directGates.forEach(([title, expectedLabel, message]) => {
    const parsed = parsePublishAnnotations([
      { annotation_level: "failure", title, message },
      { annotation_level: "failure", title: "", message: "Process completed with exit code 1." }
    ]);
    assert(
      parsed.includes(expectedLabel) && parsed.includes(message),
      `parsePublishAnnotations must format direct "${title}" annotation, got: ${parsed}`
    );
  });
}

assert(
  !DEFAULT_FAILED_PUBLISH_MESSAGE.includes("Price difference = 0"),
  "DEFAULT_FAILED_PUBLISH_MESSAGE must not hardcode a Price difference = 0 guess"
);

// 8f. End-to-end state transition: auto-dispatch -> "waiting" (button enabled) -> immediate preemption ("cms-publish-now")
(async () => {
  const savedWindow = global.window;
  const savedDocument = global.document;
  const savedFetch = global.fetch;

  const dispatchedEvents = [];
  const store = {
    "sveltia-cms.user": JSON.stringify({ login: "savanna", token: "gho_test_tok" })
  };
  const makeEl = (id) => {
    const attrs = {};
    const children = [];
    const el = {
      id,
      hidden: true,
      disabled: false,
      _text: "",
      get textContent() {
        return el._text;
      },
      set textContent(v) {
        el._text = String(v);
        children.length = 0;
      },
      appendChild(node) {
        children.push(node);
        if (node && typeof node.textContent === "string") {
          el._text += node.textContent;
        }
        return node;
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      getAttribute(k) {
        return Object.hasOwn(attrs, k) ? attrs[k] : null;
      },
      removeAttribute(k) {
        delete attrs[k];
      }
    };
    return el;
  };
  const els = {
    "publish-now-control": makeEl("publish-now-control"),
    "publish-now-btn": makeEl("publish-now-btn"),
    "publish-now-label": makeEl("publish-now-label"),
    "publish-now-badge": makeEl("publish-now-badge"),
    "publish-now-status": makeEl("publish-now-status")
  };

  try {
    global.window = {
      location: { hostname: "localhost" },
      navigator: { webdriver: false },
      __YL_GITHUB_API_BASE__: "http://localhost:8999/mock-gh",
      localStorage: {
        getItem: (k) => (Object.hasOwn(store, k) ? store[k] : null),
        setItem: (k, v) => {
          store[k] = String(v);
        },
        removeItem: (k) => {
          delete store[k];
        }
      }
    };
    global.document = {
      visibilityState: "visible",
      getElementById: (id) => els[id] || null,
      createTextNode: (t) => ({ textContent: String(t) }),
      createElement: () => ({ className: "", textContent: "" })
    };
    global.fetch = async (url, init) => {
      const parsedBody = init && init.body ? JSON.parse(init.body) : {};
      dispatchedEvents.push({ url, event_type: parsedBody.event_type });
      return { ok: true, status: 204 };
    };

    clearPublishTimers();
    publishState.mode = "ready";
    publishState.pendingCount = 2;
    publishState.pendingFingerprint = "cms/products/salve@111";
    publishState.saveTriggered = true;
    publishState.statusMessage = "";
    publishState.statusTone = "";

    const autoOk = await triggerAutoBatchDispatch(false);
    assert.strictEqual(autoOk, true, "triggerAutoBatchDispatch must succeed");
    assert.strictEqual(
      publishState.mode,
      "waiting",
      "Auto-batch dispatch must transition publishState.mode to 'waiting'"
    );
    assert.strictEqual(
      els["publish-now-btn"].disabled,
      false,
      "#publish-now-btn must stay enabled during 'waiting' mode"
    );
    assert.strictEqual(
      els["publish-now-btn"].getAttribute("data-state"),
      "waiting",
      "#publish-now-btn must carry data-state='waiting'"
    );
    assert.strictEqual(
      dispatchedEvents[0].event_type,
      EDIT_SAVED_EVENT,
      "Auto-batch dispatch must send cms-edit-saved"
    );

    const preemptOk = await triggerImmediatePublish();
    assert.strictEqual(
      preemptOk,
      true,
      "triggerImmediatePublish must succeed while publishState.mode is 'waiting'"
    );
    assert.strictEqual(
      dispatchedEvents[1].event_type,
      PUBLISH_NOW_EVENT,
      "Immediate preemption must dispatch cms-publish-now"
    );
    assert.strictEqual(
      publishState.mode,
      "publishing",
      "Immediate preemption must transition publishState.mode to 'publishing'"
    );
    assert.strictEqual(
      els["publish-now-btn"].disabled,
      true,
      "#publish-now-btn must be disabled once actively 'publishing'"
    );

    // Ensure renderPublishControl keeps control visible in editor view
    els["publish-now-control"].setAttribute("data-cms-view", "editor");
    renderPublishControl();
    assert.strictEqual(
      els["publish-now-control"].hidden,
      false,
      "#publish-now-control must remain visible (hidden=false) in editor view"
    );

    // 8g. HTTP 401 during polling surfaces visible "expired" mode, preserves pending edits,
    // stops background polling until a fresh token appears, and clears stale session on click.
    clearPublishTimers();
    publishState.mode = "ready";
    publishState.inFlight = false;
    publishState.pendingCount = 2;
    publishState.pendingFingerprint = "cms/products/salve@111";
    publishState.expiredToken = "";
    publishState.statusMessage = "";
    publishState.statusTone = "";
    store["sveltia-cms.user"] = JSON.stringify({ login: "savanna", token: "gho_expired_tok" });

    let pollFetchCount = 0;
    let assignedUrl = null;
    global.window.location = {
      hostname: "localhost",
      assign: (url) => {
        assignedUrl = url;
      }
    };
    global.fetch = async () => {
      pollFetchCount += 1;
      return { ok: false, status: 401, json: async () => ({ message: "Bad credentials" }) };
    };

    await cmsLabels.refreshPublishStatus();
    assert.strictEqual(
      publishState.mode,
      "expired",
      "HTTP 401 in refreshPublishStatus must transition publishState.mode to 'expired'"
    );
    assert.strictEqual(
      publishState.pendingCount,
      2,
      "HTTP 401 must preserve pendingCount until the user signs in again"
    );
    assert.strictEqual(
      publishState.pendingFingerprint,
      "cms/products/salve@111",
      "HTTP 401 must preserve pendingFingerprint until the user signs in again"
    );
    assert.strictEqual(
      els["publish-now-control"].hidden,
      false,
      "#publish-now-control must stay visible in 'expired' mode instead of hiding silently"
    );
    assert.strictEqual(
      els["publish-now-btn"].disabled,
      false,
      "#publish-now-btn must stay clickable in 'expired' mode"
    );
    assert.strictEqual(
      els["publish-now-btn"].getAttribute("data-state"),
      "expired",
      "#publish-now-btn must carry data-state='expired'"
    );
    assert.strictEqual(
      els["publish-now-label"].textContent,
      "Session expired",
      "#publish-now-label must display 'Session expired'"
    );
    assert.strictEqual(
      els["publish-now-badge"].hidden,
      false,
      "#publish-now-badge must remain visible when pending edits exist in 'expired' mode"
    );
    assert.strictEqual(
      els["publish-now-badge"].textContent,
      "2",
      "#publish-now-badge must preserve the pending edit count in 'expired' mode"
    );
    assert.strictEqual(
      els["publish-now-status"].hidden,
      false,
      "#publish-now-status must be visible in 'expired' mode"
    );
    assert.strictEqual(
      els["publish-now-status"].getAttribute("data-tone"),
      "error",
      "#publish-now-status must use error tone in 'expired' mode"
    );
    assert(
      els["publish-now-status"].textContent.includes("expired"),
      "#publish-now-status must explain that sign-in expired"
    );
    assert.strictEqual(
      publishState.pollTimer,
      null,
      "Background polling must stop while in 'expired' mode"
    );

    // Subsequent poll attempts with the same stale token must not hit GitHub again
    const callsAfter401 = pollFetchCount;
    await cmsLabels.refreshPublishStatus();
    assert.strictEqual(
      pollFetchCount,
      callsAfter401,
      "refreshPublishStatus must not re-poll GitHub while the same expired token remains"
    );
    assert.strictEqual(
      publishState.pollTimer,
      null,
      "pollTimer must stay null while the same expired token remains"
    );

    // Clicking Publish Now in 'expired' mode clears stale session and navigates to /admin/
    const expiredClickResult = await triggerImmediatePublish();
    assert.strictEqual(
      expiredClickResult,
      false,
      "triggerImmediatePublish in 'expired' mode must redirect to sign in instead of dispatching"
    );
    assert.strictEqual(
      store["sveltia-cms.user"],
      undefined,
      "Expired-session click must clear stale sveltia-cms.user from localStorage"
    );
    assert.strictEqual(
      assignedUrl,
      "/admin/",
      "Expired-session click must navigate to /admin/ sign-in screen"
    );

    // Once a fresh token appears in storage, polling resumes and recovers cleanly
    store["sveltia-cms.user"] = JSON.stringify({ login: "savanna", token: "gho_fresh_tok" });
    global.fetch = async (url) => {
      pollFetchCount += 1;
      if (url.includes("/git/matching-refs/heads/cms/")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ ref: "refs/heads/cms/products/salve", object: { sha: "abc123" } }]
        };
      }
      return { ok: true, status: 200, json: async () => ({ workflow_runs: [] }) };
    };
    await cmsLabels.refreshPublishStatus();
    assert.strictEqual(
      publishState.mode,
      "ready",
      "A fresh token must recover publishState.mode from 'expired' to 'ready'"
    );
    assert.strictEqual(
      els["publish-now-label"].textContent,
      "Publish Now",
      "Recovered session must restore 'Publish Now' button label"
    );

    // 8h. Immediate publish stays in 'publishing' mode while debounce job starts up
    clearPublishTimers();
    publishState.mode = "publishing";
    publishState.inFlight = false;
    publishState.pendingCount = 1;
    publishState.pendingFingerprint = "cms/products/salve@abc123";
    publishState.dispatchedAt = Date.now();
    publishState.dispatchedCount = 1;
    publishState.saveTriggered = false;
    global.fetch = async (url) => {
      if (url.includes("/git/matching-refs/heads/cms/")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ ref: "refs/heads/cms/products/salve", object: { sha: "abc123" } }]
        };
      }
      if (url.includes("/actions/runs/501/jobs")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            jobs: [{ name: "Debounce Window (Batching Consecutive Saves)", status: "in_progress" }]
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          workflow_runs: [
            {
              id: 501,
              name: "CMS Auto-Publisher (Immediate)",
              display_title: "CMS Auto-Publisher (Immediate)",
              status: "in_progress",
              created_at: new Date().toISOString()
            }
          ]
        })
      };
    };
    await cmsLabels.refreshPublishStatus();
    assert.strictEqual(
      publishState.mode,
      "publishing",
      "Immediate publish must stay in 'publishing' mode while debounce job checks branches"
    );
    assert.strictEqual(
      els["publish-now-btn"].disabled,
      true,
      "#publish-now-btn must stay disabled during immediate publish startup"
    );

    // 8i. Partial-completion recovery: successful run with remaining cms/* branches exits
    // publishing/waiting into 'ready' on the next poll and schedules auto-dispatch for mid-run save
    clearPublishTimers();
    store["yl.cms.lastAutoDispatchFp"] = "cms/products/salve@old111";
    publishState.mode = "publishing";
    publishState.inFlight = false;
    publishState.dispatchedAt = Date.now() - 10000;
    publishState.dispatchedCount = 1;
    publishState.saveTriggered = true;
    global.fetch = async (url) => {
      if (url.includes("/git/matching-refs/heads/cms/")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ ref: "refs/heads/cms/products/salve", object: { sha: "new222" } }]
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          workflow_runs: [
            {
              id: 502,
              name: "CMS Auto-Publisher (Immediate)",
              status: "completed",
              conclusion: "success",
              created_at: new Date(publishState.dispatchedAt + 1000).toISOString()
            }
          ]
        })
      };
    };
    await cmsLabels.refreshPublishStatus();
    assert.strictEqual(
      publishState.mode,
      "ready",
      "Completed successful run with remaining branches must exit 'publishing' into 'ready' immediately"
    );
    assert.strictEqual(
      publishState.dispatchedAt,
      0,
      "Partial-completion recovery must reset dispatchedAt"
    );
    assert.strictEqual(
      els["publish-now-btn"].disabled,
      false,
      "#publish-now-btn must unlock on the next poll after partial completion"
    );
    assert(
      publishState.autoDispatchTimer !== null,
      "Partial-completion recovery must schedule auto-batch dispatch when a mid-run save is pending"
    );

    // Also verify exiting 'waiting' into 'ready' when a recent run completes with success
    clearPublishTimers();
    publishState.mode = "waiting";
    publishState.inFlight = false;
    publishState.dispatchedAt = Date.now() - 10000;
    publishState.saveTriggered = false;
    await cmsLabels.refreshPublishStatus();
    assert.strictEqual(
      publishState.mode,
      "ready",
      "Completed successful run with remaining branches must also exit 'waiting' into 'ready'"
    );

    // 8j. triggerAutoBatchDispatch non-2xx HTTP rollback & HTTP 401 expired-session handling
    clearPublishTimers();
    delete store["yl.cms.lastAutoDispatchFp"];
    publishState.mode = "ready";
    publishState.pendingCount = 1;
    publishState.pendingFingerprint = "cms/products/salve@fp503";
    publishState.saveTriggered = true;
    global.fetch = async () => ({ ok: false, status: 503 });

    const failedAuto = await triggerAutoBatchDispatch(false);
    assert.strictEqual(failedAuto, false, "HTTP 503 auto-dispatch must return false");
    assert.strictEqual(
      store["yl.cms.lastAutoDispatchFp"],
      undefined,
      "Non-2xx auto-dispatch must clear AUTO_DISPATCH_FP_KEY"
    );
    assert.strictEqual(
      publishState.saveTriggered,
      true,
      "Non-2xx auto-dispatch must restore saveTriggered so later polls retry"
    );

    // Subsequent retry succeeds once GitHub recovers
    global.fetch = async () => ({ ok: true, status: 204 });
    const retriedAuto = await triggerAutoBatchDispatch(false);
    assert.strictEqual(
      retriedAuto,
      true,
      "Cleared fingerprint and restored saveTriggered must allow retry to succeed"
    );
    assert.strictEqual(publishState.mode, "waiting", "Successful retry must enter 'waiting' mode");

    // HTTP 401 clears fingerprint and enters expired-session mode
    clearPublishTimers();
    delete store["yl.cms.lastAutoDispatchFp"];
    publishState.mode = "ready";
    publishState.pendingCount = 1;
    publishState.pendingFingerprint = "cms/products/salve@fp401";
    publishState.saveTriggered = true;
    global.fetch = async () => ({ ok: false, status: 401 });

    const unauthAuto = await triggerAutoBatchDispatch(false);
    assert.strictEqual(unauthAuto, false, "HTTP 401 auto-dispatch must return false");
    assert.strictEqual(
      store["yl.cms.lastAutoDispatchFp"],
      undefined,
      "HTTP 401 auto-dispatch must clear AUTO_DISPATCH_FP_KEY"
    );
    assert.strictEqual(
      publishState.mode,
      "expired",
      "HTTP 401 auto-dispatch must call enterExpiredSessionMode"
    );
    assert.strictEqual(
      els["publish-now-label"].textContent,
      "Session expired",
      "HTTP 401 auto-dispatch must render 'Session expired'"
    );

    // 8k. initPublishNow Save split-button [role="menuitem"] detection on editor routes
    clearPublishTimers();
    const savedLocation = global.location;
    const docListeners = {};
    const winListeners = {};
    const btnListeners = {};
    els["publish-now-btn"].addEventListener = (type, fn) => {
      btnListeners[type] = fn;
    };
    global.window.addEventListener = (type, fn) => {
      winListeners[type] = fn;
    };
    global.document.addEventListener = (type, fn) => {
      docListeners[type] = fn;
    };
    global.location = { hash: "#/collections/products/entries/sleep-salve" };
    global.fetch = async (url) => {
      if (url.includes("/git/matching-refs/heads/cms/")) {
        return { ok: true, status: 200, json: async () => [] };
      }
      return { ok: true, status: 200, json: async () => ({ workflow_runs: [] }) };
    };

    try {
      cmsLabels.initPublishNow();
      assert.strictEqual(
        typeof docListeners.click,
        "function",
        "initPublishNow must register a document click listener"
      );

      const makeMenuItem = (text, { disabled = false, role = "menuitem" } = {}) => {
        const item = {
          id: "",
          disabled: false,
          textContent: text,
          getAttribute: (attr) => {
            if (attr === "role") return role;
            if (attr === "aria-disabled") return disabled ? "true" : null;
            return null;
          },
          closest: (sel) => {
            if (sel.includes('[role="menuitem"]') && role === "menuitem") return item;
            return null;
          }
        };
        return item;
      };

      // Clicking a Save split-button menuitem on an editor route triggers saveTriggered + post-save timers
      clearPublishTimers();
      publishState.saveTriggered = false;
      const saveAndClose = makeMenuItem("Save and close");
      docListeners.click({ target: saveAndClose });
      assert.strictEqual(
        publishState.saveTriggered,
        true,
        "Clicking [role='menuitem'] 'Save and close' on editor route must set saveTriggered"
      );
      assert.strictEqual(
        publishState.postSaveTimers.length,
        3,
        "Clicking [role='menuitem'] 'Save and close' must schedule post-save refreshes"
      );

      // Clicking a nested span inside a Save menuitem also triggers
      clearPublishTimers();
      publishState.saveTriggered = false;
      const saveAndDup = makeMenuItem("Save and duplicate");
      const nestedSpan = {
        closest: (sel) => (sel.includes('[role="menuitem"]') ? saveAndDup : null)
      };
      docListeners.click({ target: nestedSpan });
      assert.strictEqual(
        publishState.saveTriggered,
        true,
        "Clicking child inside [role='menuitem'] 'Save and duplicate' must set saveTriggered"
      );
      assert.strictEqual(
        publishState.postSaveTimers.length,
        3,
        "Clicking child inside [role='menuitem'] Save action must schedule post-save refreshes"
      );

      // Disabled menuitem, non-Save menuitem, and non-editor route must not trigger
      clearPublishTimers();
      publishState.saveTriggered = false;
      docListeners.click({ target: makeMenuItem("Save and close", { disabled: true }) });
      docListeners.click({ target: makeMenuItem("Delete Entry") });
      global.location = { hash: "#/collections/products" };
      docListeners.click({ target: makeMenuItem("Save and close") });
      assert.strictEqual(
        publishState.saveTriggered,
        false,
        "Disabled, non-Save, or non-editor [role='menuitem'] clicks must not set saveTriggered"
      );
      assert.strictEqual(
        publishState.postSaveTimers.length,
        0,
        "Ignored [role='menuitem'] clicks must not schedule post-save refreshes"
      );
    } finally {
      global.location = savedLocation;
    }
  } finally {
    clearPublishTimers();
    publishState.mode = "idle";
    publishState.expiredToken = "";
    global.window = savedWindow;
    global.document = savedDocument;
    global.fetch = savedFetch;
  }

  console.log(
    "✓ Waiting state, preemption, annotation parsing, workflow_run, and journal draft verified"
  );

  // 9. Validation context layering: live baseline + pending cms/* branches + session saves
  console.log(
    "--- 9. Testing validation context overlays (session, GitHub cms/* branches, publish invalidation, API fallback) ---"
  );
  {
    const {
      resolvePreSaveTarget,
      resolvePendingBranchTarget,
      loadValidationContext,
      handlePreSaveValidate,
      refreshPublishStatus,
      invalidateValidationContext,
      syncPendingBranchOverlayFromRefs
    } = cmsLabels;

    // 9a. Target resolution for reviews singleton & pending branch mapping
    assert.strictEqual(
      resolvePreSaveTarget({ entry: { collection: "_singletons", slug: "reviews" } }),
      "reviews",
      "resolvePreSaveTarget must recognize _singletons/reviews"
    );
    assert.strictEqual(
      resolvePreSaveTarget({ entry: { collection: "reviews", slug: "reviews" } }),
      "reviews",
      "resolvePreSaveTarget must recognize direct reviews collection"
    );
    assert.strictEqual(
      resolvePreSaveTarget({}, "#/collections/_singletons/entries/reviews"),
      "reviews",
      "resolvePreSaveTarget must recognize reviews from hash"
    );
    assert.strictEqual(
      resolvePreSaveTarget({ entry: { collection: "_singletons", slug: "socialFeed" } }),
      "socialFeed",
      "resolvePreSaveTarget must recognize _singletons/socialFeed"
    );
    assert.strictEqual(
      resolvePreSaveTarget({ entry: { collection: "socialFeed", slug: "socialFeed" } }),
      "socialFeed",
      "resolvePreSaveTarget must recognize direct socialFeed collection"
    );
    assert.strictEqual(
      resolvePreSaveTarget({}, "#/collections/_singletons/entries/socialFeed"),
      "socialFeed",
      "resolvePreSaveTarget must recognize socialFeed from hash"
    );

    // 9a-2. admin/config.yml socialFeed.posts[].url pattern validation
    {
      const cmsCfg = yaml.load(fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8"));
      const socialSingleton = (cmsCfg.singletons || []).find((s) => s && s.name === "socialFeed");
      assert(socialSingleton, "socialFeed singleton must exist in admin/config.yml");
      const postsField = (socialSingleton.fields || []).find((f) => f && f.name === "posts");
      assert(postsField, "socialFeed.posts field must exist in admin/config.yml");
      const urlField = (postsField.fields || []).find((f) => f && f.name === "url");
      assert(
        urlField && Array.isArray(urlField.pattern) && urlField.pattern.length === 2,
        "socialFeed.posts[].url must define a [regex, message] pattern"
      );
      const urlRe = new RegExp(urlField.pattern[0]);
      assert.strictEqual(urlRe.test(""), true, "socialFeed url pattern must allow empty string");
      assert.strictEqual(
        urlRe.test("https://www.instagram.com/p/DF12345/"),
        true,
        "socialFeed url pattern must allow /p/ permalink"
      );
      assert.strictEqual(
        urlRe.test("https://instagram.com/reel/DF99999?igsh=abc"),
        true,
        "socialFeed url pattern must allow /reel/ permalink"
      );
      assert.strictEqual(
        urlRe.test("https://www.instagram.com/tv/XYZ_12-3/"),
        true,
        "socialFeed url pattern must allow /tv/ permalink"
      );
      assert.strictEqual(
        urlRe.test("https://www.instagram.com/yallternativeliving"),
        false,
        "socialFeed url pattern must reject Instagram profile URL"
      );
      assert.strictEqual(
        urlRe.test("http://www.instagram.com/p/DF12345/"),
        false,
        "socialFeed url pattern must reject http:// URL"
      );
    }
    assert.deepStrictEqual(resolvePendingBranchTarget("cms/products/moon-balm"), {
      kind: "products",
      slug: "moon-balm",
      path: "assets/data/products/moon-balm.json"
    });
    assert.deepStrictEqual(resolvePendingBranchTarget("cms/_singletons/storeConfig"), {
      kind: "storeConfig",
      slug: "storeConfig",
      path: "assets/data/catalog-config.json"
    });
    assert.deepStrictEqual(resolvePendingBranchTarget("cms/_singletons/reviews"), {
      kind: "reviews",
      slug: "reviews",
      path: "assets/data/site-reviews.json"
    });
    assert.deepStrictEqual(resolvePendingBranchTarget("cms/_singletons/content"), {
      kind: "content",
      slug: "content",
      path: "assets/data/content.json"
    });
    assert.deepStrictEqual(resolvePendingBranchTarget("cms/journal/spring-notes"), {
      kind: "journal",
      slug: "spring-notes",
      path: "assets/data/journal/spring-notes.json"
    });
    assert.strictEqual(
      resolvePendingBranchTarget("cms/journal/../evil"),
      null,
      "journal path traversal slugs must be rejected"
    );
    assert.strictEqual(
      resolvePendingBranchTarget("cms/_singletons/events"),
      null,
      "events branches must be ignored"
    );
    assert.deepStrictEqual(resolvePendingBranchTarget("cms/_singletons/quiz"), {
      kind: "quiz",
      slug: "quiz",
      path: "assets/data/quiz.json"
    });
    assert.deepStrictEqual(resolvePendingBranchTarget("cms/_singletons/wholesale"), {
      kind: "wholesale",
      slug: "wholesale",
      path: "assets/data/wholesale.json"
    });
    assert.strictEqual(
      resolvePreSaveTarget({ entry: { collection: "_singletons", slug: "wholesale" } }),
      "wholesale",
      "wholesale singleton must resolve as a pre-save validation target"
    );
    assert.deepStrictEqual(resolvePendingBranchTarget("cms/_singletons/socialFeed"), {
      kind: "socialFeed",
      slug: "socialFeed",
      path: "assets/data/social-feed.json"
    });
    assert.strictEqual(
      resolvePendingBranchTarget("cms/products/../evil"),
      null,
      "path traversal slugs must be rejected"
    );

    const encodeB64 = (obj) =>
      Buffer.from(typeof obj === "string" ? obj : JSON.stringify(obj), "utf8").toString("base64");

    const makeEntryEvent = (collection, slug, data) => ({
      entry: {
        get: (k) =>
          k === "collection" ? collection : k === "slug" ? slug : k === "data" ? data : undefined
      }
    });

    const makeLivePayloads = (threshold = 40) => ({
      "/assets/data/products.json": {
        products: [
          {
            id: "sleep-salve",
            name: "Sleep Salve",
            category: "salves",
            price: 18,
            inStock: true,
            ingredients: ["Shea Butter", "Lavender Oil"]
          },
          {
            id: "old-balm",
            name: "Old Balm",
            category: "salves",
            price: 14,
            inStock: true,
            ingredients: ["Beeswax"]
          }
        ]
      },
      "/assets/data/catalog-config.json": {
        shop: { freeShippingThreshold: threshold },
        categories: [{ id: "salves", name: "Salves" }],
        concerns: [{ id: "sleep", name: "Sleep" }],
        bundles: [],
        productOrder: ["sleep-salve", "old-balm"]
      },
      "/assets/data/site-reviews.json": {
        reviews: [{ productId: "sleep-salve", author: "A", rating: 5, text: "Great" }]
      },
      "/assets/data/content.json": {
        site: {
          announcement: {
            text: `Free shipping on orders of $${threshold} or more`
          }
        }
      },
      "/assets/data/quiz.json": { questions: [] },
      "/assets/data/journal-refs.json": { posts: [] },
      "/assets/data/social-feed.json": { posts: [] }
    });

    const makeBanner = () => ({
      hidden: true,
      firstChild: null,
      textContent: "",
      removeChild() {},
      classList: { add() {}, remove() {} }
    });

    const savedWindow9 = global.window;
    const savedDocument9 = global.document;
    const savedFetch9 = global.fetch;

    try {
      // 9b. In-session overlay: shipping threshold deadlock + new product + 5 coupled references
      invalidateValidationContext();
      global.window = undefined;
      global.document = undefined;
      const liveData = makeLivePayloads(40);
      global.fetch = async (url) => {
        if (Object.hasOwn(liveData, url)) {
          return { ok: true, status: 200, json: async () => liveData[url] };
        }
        return { ok: false, status: 404, json: async () => null };
      };

      const banner = makeBanner();

      // Save Store Settings raising threshold $40 -> $50 (succeeds with warning)
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "storeConfig", {
          shop: { freeShippingThreshold: 50 },
          categories: [{ id: "salves", name: "Salves" }],
          concerns: [{ id: "sleep", name: "Sleep" }],
          bundles: []
        }),
        { banner, hash: "#/collections/_singletons/entries/storeConfig" }
      );
      assert.strictEqual(
        banner.hidden,
        false,
        "Store Settings threshold change should show non-blocking stale-announcement warning"
      );

      // Save Site Content with mismatched threshold $45 -> must still throw shipping-threshold-mismatch
      let mismatchErr = null;
      try {
        await handlePreSaveValidate(
          makeEntryEvent("_singletons", "content", {
            site: { announcement: { text: "Free shipping on orders of $45 or more" } }
          }),
          { banner, hash: "#/collections/_singletons/entries/content" }
        );
      } catch (err) {
        mismatchErr = err;
      }
      assert(
        mismatchErr &&
          mismatchErr.validationIssues.some((i) => i.ruleId === "shipping-threshold-mismatch"),
        "Unmatched announcement threshold ($45 vs $50) must still block save"
      );

      // Save Site Content with matching threshold $50 -> must succeed cleanly!
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "content", {
          site: { announcement: { text: "Free shipping on orders of $50 or more" } }
        }),
        { banner, hash: "#/collections/_singletons/entries/content" }
      );
      assert.strictEqual(
        banner.hidden,
        true,
        "Matching $50 announcement save must succeed cleanly after Store Settings save"
      );

      // Save new product 'moon-balm'
      await handlePreSaveValidate(
        makeEntryEvent("products", "moon-balm", {
          id: "moon-balm",
          name: "Moon Balm",
          category: "salves",
          price: 16,
          inStock: true,
          ingredients: ["Shea Butter", "Chamomile"]
        }),
        { banner, hash: "#/collections/products/entries/moon-balm" }
      );

      // Reference 'moon-balm' in bundle (storeConfig) -> succeeds
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "storeConfig", {
          shop: { freeShippingThreshold: 50 },
          categories: [{ id: "salves", name: "Salves" }],
          concerns: [{ id: "sleep", name: "Sleep" }],
          bundles: [
            {
              id: "night-set",
              name: "Night Set",
              productIds: ["sleep-salve", "moon-balm"],
              price: 29
            }
          ]
        }),
        { banner, hash: "#/collections/_singletons/entries/storeConfig" }
      );

      // Duplicated bundle (add_to_top copy at index 0) and duplicated multi-buy deal -> auto-restamps and succeeds
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "storeConfig", {
          shop: { freeShippingThreshold: 50 },
          categories: [{ id: "salves", label: "Salves" }],
          concerns: [{ id: "sleep", name: "Sleep" }],
          bundles: [
            {
              id: "night-set",
              name: "Night Set Deluxe",
              productIds: ["sleep-salve", "moon-balm"],
              price: 30
            },
            {
              id: "night-set",
              name: "Night Set",
              productIds: ["sleep-salve", "moon-balm"],
              price: 29
            }
          ],
          volumePricing: [
            {
              id: "salves-2oz",
              name: "2 oz Salve Multi-Buy",
              category: "salves",
              minQuantity: 2,
              unitPrice: 10,
              label: "2+ for $10",
              enabled: true
            },
            {
              id: "salves-2oz",
              name: "4 oz Salve Multi-Buy",
              category: "salves",
              minQuantity: 2,
              unitPrice: 12,
              label: "2+ for $12",
              enabled: true
            }
          ]
        }),
        { banner, hash: "#/collections/_singletons/entries/storeConfig" }
      );
      assert.strictEqual(
        banner.hidden,
        true,
        "Store Settings save with duplicated bundle and multi-buy deal IDs must auto-restamp and succeed without Save blocked"
      );

      // Reference nonexistent product in bundle -> still throws blocking error
      let badBundleErr = null;
      try {
        await handlePreSaveValidate(
          makeEntryEvent("_singletons", "storeConfig", {
            shop: { freeShippingThreshold: 50 },
            categories: [{ id: "salves", name: "Salves" }],
            concerns: [{ id: "sleep", name: "Sleep" }],
            bundles: [
              {
                id: "bad-set",
                name: "Bad Set",
                productIds: ["sleep-salve", "typo-product"],
                price: 29
              }
            ]
          }),
          { banner, hash: "#/collections/_singletons/entries/storeConfig" }
        );
      } catch (err) {
        badBundleErr = err;
      }
      assert(badBundleErr, "Bundle referencing nonexistent product ID must still block save");

      // Reference 'moon-balm' in pairsWith -> succeeds
      await handlePreSaveValidate(
        makeEntryEvent("products", "sleep-salve", {
          id: "sleep-salve",
          name: "Sleep Salve",
          category: "salves",
          price: 18,
          inStock: true,
          ingredients: ["Shea Butter", "Lavender Oil"],
          pairsWith: ["moon-balm"]
        }),
        { banner, hash: "#/collections/products/entries/sleep-salve" }
      );

      // Reference 'moon-balm' in journal featuredProductId -> succeeds
      await handlePreSaveValidate(
        makeEntryEvent("journal", "moon-launch", {
          id: "moon-launch",
          title: "Moon Balm Launch",
          featuredProductId: "moon-balm"
        }),
        { banner, hash: "#/collections/journal/entries/moon-launch" }
      );

      // Reference 'moon-balm' in quiz -> succeeds
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "quiz", {
          questions: [
            {
              id: "q1",
              prompt: "Goal?",
              options: [{ id: "o1", label: "Calm", products: ["moon-balm"], scoreWeight: 5 }]
            }
          ]
        }),
        { banner, hash: "#/collections/_singletons/entries/quiz" }
      );

      // Saving 'moon-balm' with rating BEFORE website review exists must block with product-rating-unbacked
      let unbackedRatingErr = null;
      try {
        await handlePreSaveValidate(
          makeEntryEvent("products", "moon-balm", {
            id: "moon-balm",
            name: "Moon Balm",
            category: "salves",
            price: 16,
            inStock: true,
            ingredients: ["Shea Butter", "Chamomile"],
            rating: { value: 5, count: 1 }
          }),
          { banner, hash: "#/collections/products/entries/moon-balm" }
        );
      } catch (err) {
        unbackedRatingErr = err;
      }
      assert(
        unbackedRatingErr &&
          unbackedRatingErr.validationIssues.some((i) => i.ruleId === "product-rating-unbacked"),
        "Rating without Etsy URL or site review must block save before reviews singleton is saved"
      );

      // Save website review for 'moon-balm' in reviews singleton -> updates reviewedProductIds
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "reviews", {
          reviews: [
            { productId: "sleep-salve", author: "A", rating: 5, text: "Great" },
            { productId: "moon-balm", author: "B", rating: 5, text: "Loved it" }
          ]
        }),
        { banner, hash: "#/collections/_singletons/entries/reviews" }
      );

      // Now save 'moon-balm' with website-backed rating (no Etsy URL) -> succeeds!
      await handlePreSaveValidate(
        makeEntryEvent("products", "moon-balm", {
          id: "moon-balm",
          name: "Moon Balm",
          category: "salves",
          price: 16,
          inStock: true,
          ingredients: ["Shea Butter", "Chamomile"],
          rating: { value: 5, count: 1 }
        }),
        { banner, hash: "#/collections/products/entries/moon-balm" }
      );

      // 9c. Mocked GitHub cms/* branch overlay (reload scenario + SHA cache + ignored branches + malformed/404)
      invalidateValidationContext();
      const ghStore = {
        "sveltia-cms.user": JSON.stringify({ token: "ghp_overlay_test_token" })
      };
      global.window = {
        location: { hostname: "localhost" },
        navigator: { webdriver: false },
        __YL_GITHUB_API_BASE__: "http://localhost:8999/mock-gh",
        localStorage: {
          getItem: (k) => (Object.hasOwn(ghStore, k) ? ghStore[k] : null),
          setItem: (k, v) => {
            ghStore[k] = String(v);
          },
          removeItem: (k) => {
            delete ghStore[k];
          }
        }
      };

      const ghContentsCalls = [];
      let ghRefCalls = 0;
      let mockRefs = [
        { ref: "refs/heads/cms/products/moon-balm", object: { sha: "sha-moon-1" } },
        { ref: "refs/heads/cms/products/old-balm", object: { sha: "sha-del-1" } },
        { ref: "refs/heads/cms/products/broken-json", object: { sha: "sha-bad-1" } },
        { ref: "refs/heads/cms/_singletons/storeConfig", object: { sha: "sha-cfg-1" } },
        { ref: "refs/heads/cms/_singletons/reviews", object: { sha: "sha-rev-1" } },
        { ref: "refs/heads/cms/journal/new-post", object: { sha: "sha-jrn-1" } },
        { ref: "refs/heads/cms/_singletons/events", object: { sha: "sha-evt-1" } },
        { ref: "refs/heads/cms/_singletons/quiz", object: { sha: "sha-quiz-1" } },
        { ref: "refs/heads/cms/_singletons/socialFeed", object: { sha: "sha-soc-1" } }
      ];
      let mockStoreConfigThreshold = 55;
      let liveThreshold = 40;

      global.fetch = async (url) => {
        if (url.startsWith("/assets/data/")) {
          const live = makeLivePayloads(liveThreshold);
          return { ok: true, status: 200, json: async () => live[url] };
        }
        if (url.includes("/git/matching-refs/heads/cms/")) {
          ghRefCalls += 1;
          return { ok: true, status: 200, json: async () => mockRefs };
        }
        if (url.includes("/actions/workflows/")) {
          return { ok: true, status: 200, json: async () => ({ workflow_runs: [] }) };
        }
        if (url.includes("/contents/")) {
          ghContentsCalls.push(url);
          if (url.includes("assets/data/products/moon-balm.json")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                encoding: "base64",
                content: encodeB64({
                  id: "moon-balm",
                  name: "Moon Balm",
                  category: "salves",
                  price: 16,
                  inStock: true,
                  ingredients: ["Shea Butter"]
                })
              })
            };
          }
          if (url.includes("assets/data/products/old-balm.json")) {
            return { ok: false, status: 404, json: async () => ({ message: "Not Found" }) };
          }
          if (url.includes("assets/data/products/broken-json.json")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ encoding: "base64", content: encodeB64("{not valid json") })
            };
          }
          if (url.includes("assets/data/catalog-config.json")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                encoding: "base64",
                content: encodeB64({
                  shop: { freeShippingThreshold: mockStoreConfigThreshold },
                  categories: [{ id: "salves", name: "Salves" }],
                  concerns: [{ id: "sleep", name: "Sleep" }],
                  bundles: []
                })
              })
            };
          }
          if (url.includes("assets/data/site-reviews.json")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                encoding: "base64",
                content: encodeB64({
                  reviews: [{ productId: "moon-balm", author: "C", rating: 5, text: "Nice" }]
                })
              })
            };
          }
          if (url.includes("assets/data/quiz.json")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                encoding: "base64",
                content: encodeB64({
                  questions: [
                    {
                      id: "vibe",
                      options: [
                        {
                          value: "calm",
                          label: "Calm",
                          shopConcern: "sleep",
                          categories: ["salves"]
                        }
                      ]
                    }
                  ]
                })
              })
            };
          }
          if (url.includes("assets/data/social-feed.json")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                encoding: "base64",
                content: encodeB64({
                  posts: [{ id: "ugc-pending", productId: "moon-balm", caption: "Pending post" }]
                })
              })
            };
          }
        }
        return { ok: false, status: 404, json: async () => null };
      };

      // Background publish-status poll must NOT eagerly fetch /contents/ before validation runs
      global.document = {
        visibilityState: "visible",
        getElementById: () => null
      };
      publishState.inFlight = false;
      publishState.mode = "idle";
      await refreshPublishStatus();
      assert.strictEqual(ghRefCalls, 1, "refreshPublishStatus should fetch matching-refs once");
      assert.strictEqual(
        ghContentsCalls.length,
        0,
        "refreshPublishStatus must not eagerly fetch /contents/ before validation is requested"
      );

      // First loadValidationContext reuses the fresh refs from refreshPublishStatus (0 extra matching-refs calls)
      const reloadedCtx = await loadValidationContext();
      assert.strictEqual(
        ghRefCalls,
        1,
        "loadValidationContext should reuse fresh refs from refreshPublishStatus without a duplicate matching-refs call"
      );
      assert.strictEqual(reloadedCtx.liveDataUnavailable, false);
      assert.strictEqual(
        reloadedCtx.freeShippingThreshold,
        55,
        "Pending storeConfig branch must overlay freeShippingThreshold"
      );
      assert(
        reloadedCtx.productsById["moon-balm"],
        "Pending product branch must be merged into productsById"
      );
      assert(
        !reloadedCtx.productsById["old-balm"],
        "404 deleted product branch must remove deleted product from effective context"
      );
      assert.strictEqual(
        reloadedCtx.reviewedProductIds["moon-balm"],
        true,
        "Pending reviews branch must update reviewedProductIds"
      );
      assert.strictEqual(
        reloadedCtx.quiz &&
          reloadedCtx.quiz.questions &&
          reloadedCtx.quiz.questions[0].options[0].shopConcern,
        "sleep",
        "Pending quiz branch must update ctx.quiz"
      );
      assert(
        Array.isArray(reloadedCtx.socialFeedPosts) &&
          reloadedCtx.socialFeedPosts.some((p) => p.id === "ugc-pending"),
        "Pending socialFeed branch must update ctx.socialFeedPosts"
      );
      assert.strictEqual(
        ghContentsCalls.length,
        8,
        "Only the 8 validation-relevant branches should fetch /contents/ (events ignored)"
      );
      assert(
        ghContentsCalls.every((u) => !u.includes("events")),
        "Ignored cms/* branches (events) must not trigger /contents/ requests"
      );

      // Companion Site Content save for $55 passes after reload!
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "content", {
          site: { announcement: { text: "Free shipping on orders of $55 or more" } }
        }),
        { banner, hash: "#/collections/_singletons/entries/content" }
      );

      // Referencing the deleted 'old-balm' product must throw a blocking error
      let deletedRefErr = null;
      try {
        await handlePreSaveValidate(
          makeEntryEvent("products", "sleep-salve", {
            id: "sleep-salve",
            name: "Sleep Salve",
            category: "salves",
            price: 18,
            inStock: true,
            ingredients: ["Shea Butter"],
            pairsWith: ["old-balm"]
          }),
          { banner, hash: "#/collections/products/entries/sleep-salve" }
        );
      } catch (err) {
        deletedRefErr = err;
      }
      assert(deletedRefErr, "Referencing a product deleted on a pending branch must block save");

      // SHA caching: syncing unchanged refs triggers 0 new /contents/ calls
      const callsBeforeSameRefs = ghContentsCalls.length;
      await syncPendingBranchOverlayFromRefs(mockRefs);
      assert.strictEqual(
        ghContentsCalls.length,
        callsBeforeSameRefs,
        "Unchanged cms/* branch SHAs must not trigger extra /contents/ calls"
      );

      // Bumping only storeConfig SHA fetches ONLY catalog-config.json (1 call)
      mockStoreConfigThreshold = 60;
      mockRefs = mockRefs.map((r) =>
        r.ref === "refs/heads/cms/_singletons/storeConfig"
          ? { ref: r.ref, object: { sha: "sha-cfg-2" } }
          : r
      );
      await syncPendingBranchOverlayFromRefs(mockRefs);
      assert.strictEqual(
        ghContentsCalls.length,
        callsBeforeSameRefs + 1,
        "Updating one branch SHA must fetch only that branch"
      );
      const updatedCtx = await loadValidationContext();
      assert.strictEqual(
        updatedCtx.freeShippingThreshold,
        60,
        "Updated storeConfig SHA must update cached effective validation context"
      );

      // 9d. Cache invalidation on publish completion (refreshPublishStatus sees summary.count === 0)
      global.document = {
        visibilityState: "visible",
        getElementById: () => null
      };
      // Add a stale session save ($75) before publish completes
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "storeConfig", {
          shop: { freeShippingThreshold: 75 },
          categories: [{ id: "salves", name: "Salves" }],
          concerns: [{ id: "sleep", name: "Sleep" }],
          bundles: []
        }),
        { banner, hash: "#/collections/_singletons/entries/storeConfig" }
      );
      assert.strictEqual((await loadValidationContext()).freeShippingThreshold, 75);

      // Publish completes: live site now has threshold 60 and 0 pending cms/* branches
      liveThreshold = 60;
      mockRefs = [];
      clearPublishTimers();
      publishState.inFlight = false;
      publishState.mode = "publishing";
      publishState.pendingCount = 2;
      await refreshPublishStatus();
      assert.strictEqual(publishState.mode, "success");

      // Next validation must reload fresh live JSON ($60) without stale $75 session overlay
      let staleSessionErr = null;
      try {
        await handlePreSaveValidate(
          makeEntryEvent("_singletons", "content", {
            site: { announcement: { text: "Free shipping on orders of $75 or more" } }
          }),
          { banner, hash: "#/collections/_singletons/entries/content" }
        );
      } catch (err) {
        staleSessionErr = err;
      }
      assert(
        staleSessionErr &&
          staleSessionErr.validationIssues.some((i) => i.ruleId === "shipping-threshold-mismatch"),
        "After publish completes, stale session threshold ($75) must be cleared and fresh live threshold ($60) enforced"
      );

      // Fresh live threshold ($60) passes cleanly
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "content", {
          site: { announcement: { text: "Free shipping on orders of $60 or more" } }
        }),
        { banner, hash: "#/collections/_singletons/entries/content" }
      );

      // 9e. GitHub API error fallback: falls back to live baseline + session overlay cleanly
      invalidateValidationContext();
      liveThreshold = 40;
      global.fetch = async (url) => {
        if (url.startsWith("/assets/data/")) {
          const live = makeLivePayloads(liveThreshold);
          return { ok: true, status: 200, json: async () => live[url] };
        }
        return { ok: false, status: 500, json: async () => ({ message: "GitHub 500" }) };
      };
      const fallbackCtx = await loadValidationContext();
      assert.strictEqual(
        fallbackCtx.liveDataUnavailable,
        false,
        "GitHub API 500 must not mark liveDataUnavailable"
      );
      assert.strictEqual(
        fallbackCtx.freeShippingThreshold,
        40,
        "GitHub API 500 must fall back to live baseline"
      );
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "storeConfig", {
          shop: { freeShippingThreshold: 50 },
          categories: [{ id: "salves", name: "Salves" }],
          concerns: [{ id: "sleep", name: "Sleep" }],
          bundles: []
        }),
        { banner, hash: "#/collections/_singletons/entries/storeConfig" }
      );
      await handlePreSaveValidate(
        makeEntryEvent("_singletons", "content", {
          site: { announcement: { text: "Free shipping on orders of $50 or more" } }
        }),
        { banner, hash: "#/collections/_singletons/entries/content" }
      );

      // 9f. Draft/live product partitioning & deleted draft eviction in overlays
      const CmsValidationRules = require("../admin/cms-validation-rules.js");
      invalidateValidationContext();
      const draftGhStore = {
        "sveltia-cms.user": JSON.stringify({ token: "ghp_draft_overlay_token" })
      };
      global.window = {
        location: { hostname: "localhost" },
        navigator: { webdriver: false },
        __YL_GITHUB_API_BASE__: "http://localhost:8999/mock-gh",
        localStorage: {
          getItem: (k) => (Object.hasOwn(draftGhStore, k) ? draftGhStore[k] : null),
          setItem: (k, v) => {
            draftGhStore[k] = String(v);
          },
          removeItem: (k) => {
            delete draftGhStore[k];
          }
        }
      };

      const liveDraftRefsPayload = {
        drafts: [
          { id: "old-draft", name: "Old Draft" },
          { id: "paused-oil", name: "Paused Oil" }
        ]
      };
      const draftRefs = [
        { ref: "refs/heads/cms/products/sleep-salve", object: { sha: "sha-sleep-draft-1" } },
        { ref: "refs/heads/cms/products/old-draft", object: { sha: "sha-old-draft-del-1" } },
        { ref: "refs/heads/cms/products/paused-oil", object: { sha: "sha-paused-live-1" } }
      ];

      global.fetch = async (url) => {
        if (url === "/assets/data/product-draft-refs.json") {
          return { ok: true, status: 200, json: async () => liveDraftRefsPayload };
        }
        if (url.startsWith("/assets/data/")) {
          const live = makeLivePayloads(40);
          return { ok: true, status: 200, json: async () => live[url] };
        }
        if (url.includes("/git/matching-refs/heads/cms/")) {
          return { ok: true, status: 200, json: async () => draftRefs };
        }
        if (url.includes("/contents/assets/data/products/sleep-salve.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              encoding: "base64",
              content: encodeB64({
                id: "sleep-salve",
                name: "Sleep Salve",
                category: "salves",
                price: 18,
                inStock: true,
                draft: true,
                ingredients: ["Shea Butter", "Lavender Oil"]
              })
            })
          };
        }
        if (url.includes("/contents/assets/data/products/old-draft.json")) {
          return { ok: false, status: 404, json: async () => ({ message: "Not Found" }) };
        }
        if (url.includes("/contents/assets/data/products/paused-oil.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              encoding: "base64",
              content: encodeB64({
                id: "paused-oil",
                name: "Paused Oil",
                category: "body",
                price: 22,
                inStock: true,
                draft: false,
                ingredients: ["Jojoba Oil"]
              })
            })
          };
        }
        return { ok: false, status: 404, json: async () => null };
      };

      const partitionedCtx = await loadValidationContext();

      // Live-to-draft via pending branch: sleep-salve moved from productsById -> draftProductsById
      assert(
        !partitionedCtx.productsById["sleep-salve"],
        "Drafting a live product on a pending branch must remove it from productsById"
      );
      assert(
        partitionedCtx.draftProductsById["sleep-salve"] &&
          partitionedCtx.draftProductsById["sleep-salve"].name === "Sleep Salve",
        "Drafting a live product on a pending branch must add it to draftProductsById"
      );

      // Draft-to-live via pending branch: paused-oil moved from draftProductsById -> productsById
      assert(
        partitionedCtx.productsById["paused-oil"],
        "Republishing a drafted product (draft: false) must move it into productsById"
      );
      assert(
        !partitionedCtx.draftProductsById["paused-oil"],
        "Republishing a drafted product (draft: false) must remove it from draftProductsById"
      );

      // Deleted draft eviction: 404 on cms/products/old-draft removes it from both maps
      assert(
        !partitionedCtx.productsById["old-draft"] && !partitionedCtx.draftProductsById["old-draft"],
        "Deleting a previously drafted product (404) must evict it from draftProductsById"
      );

      // live.extraPayloads.draftProductRefsJson must not be mutated in place
      assert.deepStrictEqual(
        liveDraftRefsPayload.drafts.map((d) => d.id),
        ["old-draft", "paused-oil"],
        "Overlay merges must not mutate live draftProductRefsJson in place"
      );

      // Warnings triggered for drafted sleep-salve across bundles, pairings, and journal posts
      const bundleDraftIssues = CmsValidationRules.validateStoreConfig(
        {
          shop: { freeShippingThreshold: 40 },
          categories: [{ id: "salves", name: "Salves" }],
          concerns: [{ id: "sleep", name: "Sleep" }],
          bundles: [
            {
              id: "sleep-set",
              name: "Sleep Set",
              productIds: ["sleep-salve", "old-balm"],
              price: 25
            }
          ]
        },
        partitionedCtx
      );
      assert(
        bundleDraftIssues.some(
          (i) => i.ruleId === "bundle-draft-product" && i.severity === "warning"
        ),
        "Bundle referencing a drafted product must emit bundle-draft-product warning"
      );
      assert(
        !bundleDraftIssues.some((i) => i.ruleId === "bundle-dangling-product"),
        "Bundle referencing a drafted product must not emit bundle-dangling-product"
      );

      const pairsDraftIssues = CmsValidationRules.validateProduct(
        {
          id: "old-balm",
          name: "Old Balm",
          category: "salves",
          price: 14,
          inStock: true,
          ingredients: ["Beeswax"],
          pairsWith: ["sleep-salve"]
        },
        partitionedCtx
      );
      assert(
        pairsDraftIssues.some(
          (i) => i.ruleId === "pairs-with-draft-product" && i.severity === "warning"
        ),
        "Product pairing with a drafted product must emit pairs-with-draft-product warning"
      );

      const journalDraftIssues = CmsValidationRules.validateJournalPost(
        {
          id: "sleep-story",
          title: "Sleep Story",
          featuredProductId: "sleep-salve"
        },
        partitionedCtx
      );
      assert(
        journalDraftIssues.some(
          (i) => i.ruleId === "journal-draft-product" && i.severity === "warning"
        ),
        "Journal post featuring a drafted product must emit journal-draft-product warning"
      );

      // Deleted draft 'old-draft' triggers blocking dangling errors (not draft warnings)
      let deletedDraftBundleErr = null;
      try {
        await handlePreSaveValidate(
          makeEntryEvent("_singletons", "storeConfig", {
            shop: { freeShippingThreshold: 40 },
            categories: [{ id: "salves", name: "Salves" }],
            concerns: [{ id: "sleep", name: "Sleep" }],
            bundles: [
              {
                id: "dead-draft-set",
                name: "Dead Draft Set",
                productIds: ["old-balm", "old-draft"],
                price: 20
              }
            ]
          }),
          { banner, hash: "#/collections/_singletons/entries/storeConfig" }
        );
      } catch (err) {
        deletedDraftBundleErr = err;
      }
      assert(
        deletedDraftBundleErr &&
          deletedDraftBundleErr.validationIssues.some(
            (i) => i.ruleId === "bundle-dangling-product" && i.severity === "error"
          ) &&
          !deletedDraftBundleErr.validationIssues.some((i) => i.ruleId === "bundle-draft-product"),
        "Bundle referencing a deleted draft must throw blocking bundle-dangling-product error"
      );

      let deletedDraftJournalErr = null;
      try {
        await handlePreSaveValidate(
          makeEntryEvent("journal", "dead-draft-post", {
            id: "dead-draft-post",
            title: "Dead Draft Post",
            featuredProductId: "old-draft"
          }),
          { banner, hash: "#/collections/journal/entries/dead-draft-post" }
        );
      } catch (err) {
        deletedDraftJournalErr = err;
      }
      assert(
        deletedDraftJournalErr &&
          deletedDraftJournalErr.validationIssues.some(
            (i) => i.ruleId === "journal-dangling-product" && i.severity === "error"
          ) &&
          !deletedDraftJournalErr.validationIssues.some(
            (i) => i.ruleId === "journal-draft-product"
          ),
        "Journal post featuring a deleted draft must throw blocking journal-dangling-product error"
      );

      // Session save live-to-draft and draft-to-live round-trip on 'old-balm'
      await handlePreSaveValidate(
        makeEntryEvent("products", "old-balm", {
          id: "old-balm",
          name: "Old Balm",
          category: "salves",
          price: 14,
          inStock: true,
          draft: true,
          ingredients: ["Beeswax"]
        }),
        { banner, hash: "#/collections/products/entries/old-balm" }
      );
      const afterSessionDraftCtx = await loadValidationContext();
      assert(
        !afterSessionDraftCtx.productsById["old-balm"] &&
          afterSessionDraftCtx.draftProductsById["old-balm"],
        "Session save with draft: true must move product from productsById to draftProductsById"
      );

      await handlePreSaveValidate(
        makeEntryEvent("products", "old-balm", {
          id: "old-balm",
          name: "Old Balm",
          category: "salves",
          price: 14,
          inStock: true,
          draft: false,
          ingredients: ["Beeswax"]
        }),
        { banner, hash: "#/collections/products/entries/old-balm" }
      );
      const afterSessionRepublishCtx = await loadValidationContext();
      assert(
        afterSessionRepublishCtx.productsById["old-balm"] &&
          !afterSessionRepublishCtx.draftProductsById["old-balm"],
        "Session save with draft: false must move product back into productsById and remove from draftProductsById"
      );

      // 9g. Transient error (503, 429, network rejection) retry recovery without locking fingerprint
      invalidateValidationContext();
      const retryContentsCalls = [];
      let flakyAttempts = 0;
      const retryRefs = [
        { ref: "refs/heads/cms/products/moon-balm", object: { sha: "sha-moon-ok" } },
        { ref: "refs/heads/cms/products/flaky-salve", object: { sha: "sha-flaky-1" } }
      ];

      global.fetch = async (url) => {
        if (url.startsWith("/assets/data/")) {
          const live = makeLivePayloads(40);
          return { ok: true, status: 200, json: async () => live[url] };
        }
        if (url.includes("/git/matching-refs/heads/cms/")) {
          return { ok: true, status: 200, json: async () => retryRefs };
        }
        if (url.includes("/contents/")) {
          retryContentsCalls.push(url);
          if (url.includes("assets/data/products/moon-balm.json")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                encoding: "base64",
                content: encodeB64({
                  id: "moon-balm",
                  name: "Moon Balm",
                  category: "salves",
                  price: 16,
                  inStock: true,
                  ingredients: ["Shea Butter"]
                })
              })
            };
          }
          if (url.includes("assets/data/products/flaky-salve.json")) {
            flakyAttempts += 1;
            if (flakyAttempts === 1) {
              return {
                ok: false,
                status: 503,
                json: async () => ({ message: "Service Unavailable" })
              };
            }
            if (flakyAttempts === 2) {
              return { ok: false, status: 429, json: async () => ({ message: "Rate Limited" }) };
            }
            if (flakyAttempts === 3) {
              throw new Error("Transient network reset");
            }
            return {
              ok: true,
              status: 200,
              json: async () => ({
                encoding: "base64",
                content: encodeB64({
                  id: "flaky-salve",
                  name: "Flaky Salve",
                  category: "salves",
                  price: 19,
                  inStock: true,
                  ingredients: ["Shea Butter"]
                })
              })
            };
          }
        }
        return { ok: false, status: 404, json: async () => null };
      };

      // Pass 1: moon-balm succeeds (cached), flaky-salve returns 503 (uncached, fingerprint unlocked)
      const ctxAfter503 = await loadValidationContext();
      assert(
        ctxAfter503.productsById["moon-balm"],
        "Succeeded branch must still apply during partial failure"
      );
      assert(
        !ctxAfter503.productsById["flaky-salve"],
        "Failed 503 branch must not be in productsById"
      );
      assert.strictEqual(
        retryContentsCalls.length,
        2,
        "First sync should fetch both pending branches"
      );

      // Pass 2: unchanged refs -> retries ONLY flaky-salve (hits 429), reuses cached moon-balm
      await syncPendingBranchOverlayFromRefs(retryRefs);
      assert.strictEqual(
        retryContentsCalls.length,
        3,
        "After 503, unchanged refs must retry only the failed branch without re-fetching succeeded branches"
      );

      // Pass 3: unchanged refs via loadValidationContext -> retries ONLY flaky-salve (network error)
      const ctxAfterNetErr = await loadValidationContext();
      assert(
        !ctxAfterNetErr.productsById["flaky-salve"],
        "Network error branch must remain absent"
      );
      assert.strictEqual(
        retryContentsCalls.length,
        4,
        "After 429, loadValidationContext must retry only the failed branch"
      );

      // Pass 4: unchanged refs via loadValidationContext -> flaky-salve recovers (200 OK) and locks fingerprint
      const ctxRecovered = await loadValidationContext();
      assert(
        ctxRecovered.productsById["moon-balm"] && ctxRecovered.productsById["flaky-salve"],
        "Recovered branch must merge into productsById alongside cached branches"
      );
      assert.strictEqual(
        retryContentsCalls.length,
        5,
        "Recovery pass must fetch only the previously failed branch"
      );

      // Pass 5: unchanged refs -> fingerprint is now locked, 0 additional /contents/ calls
      await syncPendingBranchOverlayFromRefs(retryRefs);
      await loadValidationContext();
      assert.strictEqual(
        retryContentsCalls.length,
        5,
        "Once all branches succeed, unchanged refs must not trigger extra /contents/ calls"
      );

      // 9h. Preview bridge: merged overlays forward explicit arrays to window.YL_CMS_PREVIEWS.setCatalogData
      const { recordSessionSave, buildValidationContextFromPayloads } = cmsLabels;
      assert.strictEqual(
        typeof recordSessionSave,
        "function",
        "cms-labels.js must export recordSessionSave"
      );

      // buildValidationContextFromPayloads returns concerns alongside concernsById
      const builtConcernsCtx = buildValidationContextFromPayloads(
        { products: [] },
        { concerns: [{ id: "sleep-relaxation", name: "Sleep & Wind-Down", icon: "🌙" }] },
        null,
        false,
        null
      );
      assert.deepStrictEqual(
        builtConcernsCtx.concerns,
        [{ id: "sleep-relaxation", name: "Sleep & Wind-Down", icon: "🌙" }],
        "buildValidationContextFromPayloads must return concerns array"
      );
      assert.strictEqual(
        builtConcernsCtx.concernsById["sleep-relaxation"].name,
        "Sleep & Wind-Down",
        "buildValidationContextFromPayloads must preserve concernsById map"
      );
      const builtEmptyConcernsCtx = buildValidationContextFromPayloads(
        { products: [] },
        {},
        null,
        false,
        null
      );
      assert.deepStrictEqual(
        builtEmptyConcernsCtx.concerns,
        [],
        "buildValidationContextFromPayloads must default missing concerns to []"
      );

      invalidateValidationContext();
      const previewCalls = [];
      let liveBridgeProducts = [
        {
          id: "sleep-salve",
          name: "Sleep Salve",
          category: "salves",
          price: 18,
          inStock: true,
          ingredients: ["Shea Butter"]
        },
        {
          id: "old-balm",
          name: "Old Balm",
          category: "salves",
          price: 14,
          inStock: true,
          ingredients: ["Beeswax"]
        }
      ];
      let liveBridgeSales = [{ category: "salves", percentOff: 15, label: "Salve Sale" }];
      let liveBridgeCategories = [{ id: "salves", label: "Salves & Balms" }];
      let liveBridgeBundles = [
        {
          id: "night-ritual-set",
          name: "Night Ritual Set",
          productIds: ["sleep-salve", "old-balm"],
          discountPercent: 10
        }
      ];
      let bridgeRefs = [];
      const bridgeContentsCalls = [];

      const bridgeGhStore = {
        "sveltia-cms.user": JSON.stringify({ token: "ghp_preview_bridge_token" })
      };
      global.window = {
        location: { hostname: "localhost" },
        navigator: { webdriver: false },
        __YL_GITHUB_API_BASE__: "http://localhost:8999/mock-gh",
        localStorage: {
          getItem: (k) => (Object.hasOwn(bridgeGhStore, k) ? bridgeGhStore[k] : null),
          setItem: (k, v) => {
            bridgeGhStore[k] = String(v);
          },
          removeItem: (k) => {
            delete bridgeGhStore[k];
          }
        },
        YL_CMS_PREVIEWS: {
          setCatalogData: (payload) => {
            previewCalls.push(payload);
          }
        }
      };
      global.document = {
        visibilityState: "visible",
        getElementById: () => null
      };

      global.fetch = async (url) => {
        if (url === "/assets/data/products.json") {
          return { ok: true, status: 200, json: async () => ({ products: liveBridgeProducts }) };
        }
        if (url === "/assets/data/catalog-config.json") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              shop: { freeShippingThreshold: 40 },
              categories: liveBridgeCategories,
              sales: liveBridgeSales,
              bundles: liveBridgeBundles,
              concerns: [{ id: "sleep", name: "Sleep" }]
            })
          };
        }
        if (url.startsWith("/assets/data/")) {
          const live = makeLivePayloads(40);
          return { ok: true, status: 200, json: async () => live[url] || {} };
        }
        if (url.includes("/git/matching-refs/heads/cms/")) {
          return { ok: true, status: 200, json: async () => bridgeRefs };
        }
        if (url.includes("/actions/workflows/cms-publish.yml/runs")) {
          return { ok: true, status: 200, json: async () => ({ workflow_runs: [] }) };
        }
        if (url.includes("/contents/")) {
          bridgeContentsCalls.push(url);
          if (url.includes("assets/data/products/branch-potion.json")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                encoding: "base64",
                content: encodeB64({
                  id: "branch-potion",
                  name: "Branch Potion",
                  category: "potions",
                  price: 22,
                  inStock: true
                })
              })
            };
          }
          if (url.includes("assets/data/products/old-balm.json")) {
            return { ok: false, status: 404, json: async () => ({ message: "Not Found" }) };
          }
          if (url.includes("assets/data/products/sleep-salve.json")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                encoding: "base64",
                content: encodeB64({
                  id: "sleep-salve",
                  name: "Sleep Salve",
                  category: "salves",
                  price: 18,
                  draft: true
                })
              })
            };
          }
        }
        return { ok: false, status: 404, json: async () => null };
      };

      // Initial loadValidationContext pushes live arrays
      await loadValidationContext();
      assert.strictEqual(
        previewCalls.length,
        1,
        "loadValidationContext must push initial snapshot"
      );
      assert(
        Array.isArray(previewCalls[0].categories) &&
          Array.isArray(previewCalls[0].concerns) &&
          Array.isArray(previewCalls[0].sales) &&
          Array.isArray(previewCalls[0].bundles) &&
          Array.isArray(previewCalls[0].products),
        "Snapshot must pass explicit arrays for categories, concerns, sales, bundles, and products"
      );
      assert.strictEqual(previewCalls[0].products.length, 2);
      assert.strictEqual(previewCalls[0].sales.length, 1);
      assert.strictEqual(previewCalls[0].bundles[0].name, "Night Ritual Set");
      assert.deepStrictEqual(
        previewCalls[0].concerns,
        [{ id: "sleep", name: "Sleep" }],
        "loadValidationContext must push live concerns on startup"
      );

      // recordSessionSave: add product, draft product, clear all sales
      recordSessionSave("products", {
        id: "session-oil",
        name: "Session Shimmer Oil",
        category: "body",
        price: 24,
        inStock: true
      });
      const afterAdd = previewCalls[previewCalls.length - 1];
      assert(
        afterAdd.products.some((p) => p.id === "session-oil" && p.name === "Session Shimmer Oil"),
        "recordSessionSave product addition must push new product to previews"
      );

      recordSessionSave("products", {
        id: "session-oil",
        name: "Session Shimmer Oil",
        category: "body",
        price: 24,
        draft: true
      });
      const afterDraft = previewCalls[previewCalls.length - 1];
      assert(
        !afterDraft.products.some((p) => p.id === "session-oil"),
        "Drafting a product via recordSessionSave must exclude it from preview products"
      );

      recordSessionSave("storeConfig", {
        shop: { freeShippingThreshold: 40 },
        categories: [{ id: "salves", label: "Botanical Salves" }],
        concerns: [{ id: "sleep", name: "Evening Wind-Down" }],
        sales: [],
        bundles: [
          { id: "night-ritual-set", name: "Renamed Night Ritual", productIds: ["sleep-salve"] }
        ]
      });
      const afterConfig = previewCalls[previewCalls.length - 1];
      assert.deepStrictEqual(
        afterConfig.sales,
        [],
        "Clearing all sales must push explicit empty sales array to previews"
      );
      assert.strictEqual(afterConfig.categories[0].label, "Botanical Salves");
      assert.strictEqual(afterConfig.bundles[0].name, "Renamed Night Ritual");
      assert.deepStrictEqual(
        afterConfig.concerns,
        [{ id: "sleep", name: "Evening Wind-Down" }],
        "recordSessionSave(storeConfig) must push renamed concerns to previews"
      );

      recordSessionSave("storeConfig", {
        shop: { freeShippingThreshold: 40 },
        categories: [{ id: "salves", label: "Botanical Salves" }],
        concerns: [],
        sales: [],
        bundles: [
          { id: "night-ritual-set", name: "Renamed Night Ritual", productIds: ["sleep-salve"] }
        ]
      });
      const afterClearedConcerns = previewCalls[previewCalls.length - 1];
      assert.deepStrictEqual(
        afterClearedConcerns.concerns,
        [],
        "Clearing all concerns via recordSessionSave(storeConfig) must push explicit empty concerns array"
      );

      // syncPendingBranchOverlayFromRefs: adds branch-potion, deletes old-balm (404), drafts sleep-salve
      bridgeRefs = [
        { ref: "refs/heads/cms/products/branch-potion", object: { sha: "sha-bp-1" } },
        { ref: "refs/heads/cms/products/old-balm", object: { sha: "sha-ob-del" } },
        { ref: "refs/heads/cms/products/sleep-salve", object: { sha: "sha-ss-draft" } }
      ];
      await syncPendingBranchOverlayFromRefs(bridgeRefs);
      const afterPending = previewCalls[previewCalls.length - 1];
      assert(
        afterPending.products.some((p) => p.id === "branch-potion"),
        "Pending branch product addition must appear in preview snapshot"
      );
      assert(
        !afterPending.products.some((p) => p.id === "old-balm"),
        "Pending branch 404 deletion must remove product from preview snapshot"
      );
      assert(
        !afterPending.products.some((p) => p.id === "sleep-salve"),
        "Pending branch draft: true must remove product from preview snapshot"
      );

      // Publish completion: invalidates overlays and reloads fresh live catalog into previews without /contents/ calls
      const contentsBeforePublish = bridgeContentsCalls.length;
      const callsBeforePublish = previewCalls.length;
      liveBridgeProducts = [
        {
          id: "published-elixir",
          name: "Published Elixir",
          category: "potions",
          price: 28,
          inStock: true
        }
      ];
      liveBridgeSales = [];
      liveBridgeBundles = [
        { id: "fresh-bundle", name: "Fresh Bundle", productIds: ["published-elixir"] }
      ];
      bridgeRefs = [];
      clearPublishTimers();
      publishState.inFlight = false;
      publishState.mode = "publishing";
      publishState.pendingCount = 3;
      await refreshPublishStatus();
      await loadValidationContext();
      assert(
        previewCalls.length > callsBeforePublish,
        "Publish completion must push refreshed live catalog snapshot into previews"
      );
      const afterPublish = previewCalls[previewCalls.length - 1];
      assert.deepStrictEqual(
        afterPublish.products.map((p) => p.id),
        ["published-elixir"],
        "Publish completion must replace stale session/branch overlays with fresh live products"
      );
      assert.strictEqual(afterPublish.bundles[0].name, "Fresh Bundle");
      assert.strictEqual(
        bridgeContentsCalls.length,
        contentsBeforePublish,
        "Publish completion reload must not fire extra GitHub /contents/ calls"
      );

      // Guard when window.YL_CMS_PREVIEWS is absent (must not throw)
      delete global.window.YL_CMS_PREVIEWS;
      recordSessionSave("products", {
        id: "no-preview-obj",
        name: "No Preview Obj",
        category: "salves",
        price: 12
      });

      // Offline startup with all empty arrays (including concerns) must not erase preview state
      invalidateValidationContext();
      const offlinePreviewCalls = [];
      global.window.YL_CMS_PREVIEWS = {
        setCatalogData: (payload) => {
          offlinePreviewCalls.push(payload);
        }
      };
      global.fetch = async () => ({ ok: false, status: 503, json: async () => null });
      const offlineCtx = await loadValidationContext();
      assert.strictEqual(offlineCtx.liveDataUnavailable, true);
      assert.deepStrictEqual(offlineCtx.concerns, []);
      assert.strictEqual(
        offlinePreviewCalls.length,
        0,
        "Offline startup with empty catalog arrays including concerns must not call setCatalogData"
      );

      // shop.freeGift extraction in buildValidationContextFromPayloads & session storeConfig overlay
      const fgCtxFromConfig = cmsLabels.buildValidationContextFromPayloads(
        {
          products: [{ id: "frankincense-salve", name: "Frankincense Salve", inStock: true }],
          shop: {
            freeGift: { threshold: 50, name: "Fallback Gift", options: ["sleep-salve"] }
          }
        },
        {
          shop: {
            freeGift: {
              threshold: 60,
              name: "Free Handcrafted Pocket Salve",
              options: ["frankincense-salve"]
            }
          }
        },
        { reviews: [] },
        false,
        { site: {} }
      );
      assert.deepStrictEqual(
        fgCtxFromConfig.freeGift,
        {
          threshold: 60,
          name: "Free Handcrafted Pocket Salve",
          options: ["frankincense-salve"]
        },
        "buildValidationContextFromPayloads must prefer configJson.shop.freeGift"
      );

      const fgCtxFallback = cmsLabels.buildValidationContextFromPayloads(
        {
          products: [{ id: "sleep-salve", name: "Sleep Salve", inStock: true }],
          shop: {
            freeGift: { threshold: 55, name: "Fallback Gift", options: ["sleep-salve"] }
          }
        },
        null,
        { reviews: [] },
        false,
        { site: {} }
      );
      assert.deepStrictEqual(
        fgCtxFallback.freeGift,
        { threshold: 55, name: "Fallback Gift", options: ["sleep-salve"] },
        "buildValidationContextFromPayloads must fall back to productsJson.shop.freeGift"
      );

      // Saving storeConfig in session immediately updates ctx.freeGift for subsequent product draft checks
      recordSessionSave("storeConfig", {
        shop: {
          freeShippingThreshold: 40,
          freeGift: {
            threshold: 70,
            name: "Free Session Salve",
            options: ["published-elixir"]
          }
        },
        categories: [{ id: "salves", label: "Salves" }],
        sales: [],
        bundles: []
      });
      const updatedSessionCtx = await loadValidationContext();
      assert.deepStrictEqual(
        updatedSessionCtx.freeGift,
        {
          threshold: 70,
          name: "Free Session Salve",
          options: ["published-elixir"]
        },
        "Saving storeConfig in a session must immediately update ctx.freeGift"
      );
      const cmsRulesMod = require(path.join(ROOT, "admin/cms-validation-rules.js"));
      const sessionDraftWarns = cmsRulesMod.validateProductDraftReferences(
        { id: "published-elixir", name: "Published Elixir", draft: true },
        updatedSessionCtx
      );
      assert(
        sessionDraftWarns.some((w) => w.ruleId === "product-draft-referenced-free-gift"),
        "Subsequent product draft validation in the same session must see updated ctx.freeGift"
      );

      // Journal pending-branch overlay (add, edit, delete, draft) & session-save SERP blocking
      invalidateValidationContext();
      const liveJournalPayloads = {
        productsJson: {
          products: [
            {
              id: "sleep-salve",
              name: "Sleep Salve",
              blurb: "Soothing magnesium and arnica bedtime salve.",
              category: "salves",
              price: 20,
              inStock: true
            }
          ]
        },
        configJson: {
          shop: { freeShippingThreshold: 40 },
          categories: [{ id: "salves", label: "Salves" }],
          sales: [],
          bundles: []
        },
        reviewsJson: { reviews: [] },
        contentJson: { site: {} },
        extraPayloads: {
          journalRefsJson: {
            posts: [
              {
                id: "live-post",
                title: "Live Herbal Notes",
                seoTitle: "",
                seoDescription: "",
                excerpt: "Live herbal teaser text.",
                summary: "",
                featuredProductId: "sleep-salve"
              },
              {
                id: "deleted-post",
                title: "Deleted Post Title",
                seoTitle: "",
                seoDescription: "",
                excerpt: "Old teaser to be deleted.",
                summary: "",
                featuredProductId: ""
              }
            ]
          }
        },
        offline: false
      };

      const journalPendingRefs = [
        { ref: "refs/heads/cms/journal/pending-post", object: { sha: "sha-jp-1" } },
        { ref: "refs/heads/cms/journal/deleted-post", object: { sha: "sha-jp-del" } },
        { ref: "refs/heads/cms/journal/live-post", object: { sha: "sha-jp-edit" } }
      ];
      global.fetch = async (url) => {
        const u = String(url);
        if (u.includes("/git/matching-refs/heads/cms/")) {
          return { ok: true, status: 200, json: async () => journalPendingRefs };
        }
        if (u.includes("/contents/assets/data/journal/pending-post.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              encoding: "base64",
              content: encodeB64({
                title: "Pending Branch Herbal Guide",
                excerpt: "Pending branch unique teaser text."
              })
            })
          };
        }
        if (u.includes("/contents/assets/data/journal/deleted-post.json")) {
          return { ok: false, status: 404, json: async () => ({ message: "Not Found" }) };
        }
        if (u.includes("/contents/assets/data/journal/live-post.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              encoding: "base64",
              content: encodeB64({
                title: "Live Herbal Notes",
                draft: true,
                excerpt: "Drafted on pending branch."
              })
            })
          };
        }
        if (u.includes("/assets/data/products.json")) {
          return { ok: true, status: 200, json: async () => liveJournalPayloads.productsJson };
        }
        if (u.includes("/assets/data/catalog-config.json")) {
          return { ok: true, status: 200, json: async () => liveJournalPayloads.configJson };
        }
        if (u.includes("/assets/data/site-reviews.json")) {
          return { ok: true, status: 200, json: async () => liveJournalPayloads.reviewsJson };
        }
        if (u.includes("/assets/data/content.json")) {
          return { ok: true, status: 200, json: async () => liveJournalPayloads.contentJson };
        }
        if (u.includes("/assets/data/journal-refs.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => liveJournalPayloads.extraPayloads.journalRefsJson
          };
        }
        if (u.includes("/assets/data/")) {
          return { ok: true, status: 200, json: async () => ({}) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };

      const journalOverlayCtx = await loadValidationContext();
      assert.deepStrictEqual(
        journalOverlayCtx.journalPosts.map((p) => p.id),
        ["pending-post"],
        "Pending journal overlay must add pending-post, remove 404 deleted-post, and exclude drafted live-post"
      );

      // preSave blocks a product whose title collides with the pending-branch journal post
      const serpBanner = {
        id: "cms-validation-banner",
        hidden: true,
        innerHTML: "",
        children: [],
        attributes: {},
        setAttribute(k, v) {
          this.attributes[k] = v;
        },
        removeAttribute(k) {
          delete this.attributes[k];
        },
        querySelector() {
          return null;
        },
        focus() {}
      };
      let pendingCollisionBlocked = false;
      try {
        await handlePreSaveValidate(
          makeEntryEvent("products", "new-herbal-balm", {
            id: "new-herbal-balm",
            name: "Pending Branch Herbal Guide",
            blurb: "Unique short blurb.",
            price: 18,
            category: "salves",
            ingredients: ["Olive oil", "Beeswax"]
          }),
          { banner: serpBanner, hash: "#/collections/products/new" }
        );
      } catch (err) {
        pendingCollisionBlocked = /Pending Branch Herbal Guide/.test(String(err && err.message));
      }
      assert.strictEqual(
        pendingCollisionBlocked,
        true,
        "preSave must block product colliding with pending-branch journal post"
      );
      assert.strictEqual(
        serpBanner.hidden,
        false,
        "Blocking SERP collision must display #cms-validation-banner"
      );

      // Session save overlay tracks journal posts and catches back-to-back session collisions
      await handlePreSaveValidate(
        makeEntryEvent("journal", "session-post-one", {
          title: "Session Post One",
          excerpt: "Session-saved unique teaser text."
        }),
        { banner: serpBanner, hash: "#/collections/journal/entries/session-post-one" }
      );
      let sessionCollisionBlocked = false;
      try {
        await handlePreSaveValidate(
          makeEntryEvent("journal", "session-post-two", {
            title: "Session Post Two",
            excerpt: "Session-saved unique teaser text."
          }),
          { banner: serpBanner, hash: "#/collections/journal/entries/session-post-two" }
        );
      } catch (err) {
        sessionCollisionBlocked = /Session Post One/.test(String(err && err.message));
      }
      assert.strictEqual(
        sessionCollisionBlocked,
        true,
        "preSave must block second journal post colliding with session-saved journal post"
      );

      // Re-saving session-post-one (self-edit via entry.slug) must pass
      await handlePreSaveValidate(
        makeEntryEvent("journal", "session-post-one", {
          title: "Session Post One",
          excerpt: "Session-saved unique teaser text."
        }),
        { banner: serpBanner, hash: "#/collections/journal/entries/session-post-one" }
      );

      // Explicit >155-char blurb blocks in #cms-validation-banner
      let longBlurbBlocked = false;
      try {
        await handlePreSaveValidate(
          makeEntryEvent("products", "too-long-blurb", {
            id: "too-long-blurb",
            name: "Unique Salve Name",
            description: "B".repeat(160),
            price: 18,
            category: "salves",
            ingredients: ["Olive oil", "Beeswax"]
          }),
          { banner: serpBanner, hash: "#/collections/products/new" }
        );
      } catch (err) {
        longBlurbBlocked = /155/.test(String(err && err.message));
      }
      assert.strictEqual(
        longBlurbBlocked,
        true,
        "preSave must block explicit product description over 155 chars"
      );
      assert.strictEqual(
        serpBanner.hidden,
        false,
        "Over-155 explicit blurb error must display #cms-validation-banner"
      );

      // Quiz & socialFeed overlay sync: resolvePendingBranchTarget, pending branch sync, session override, and storeConfig validation
      const rules = require("../admin/cms-validation-rules.js");
      assert.deepStrictEqual(
        cmsLabels.resolvePendingBranchTarget("cms/quiz"),
        { kind: "quiz", slug: "quiz", path: "assets/data/quiz.json" },
        "resolvePendingBranchTarget must resolve cms/quiz"
      );
      assert.deepStrictEqual(
        cmsLabels.resolvePendingBranchTarget("cms/_singletons/quiz"),
        { kind: "quiz", slug: "quiz", path: "assets/data/quiz.json" },
        "resolvePendingBranchTarget must resolve cms/_singletons/quiz"
      );
      assert.deepStrictEqual(
        cmsLabels.resolvePendingBranchTarget("cms/socialFeed"),
        { kind: "socialFeed", slug: "socialFeed", path: "assets/data/social-feed.json" },
        "resolvePendingBranchTarget must resolve cms/socialFeed"
      );
      assert.deepStrictEqual(
        cmsLabels.resolvePendingBranchTarget("cms/_singletons/socialFeed"),
        { kind: "socialFeed", slug: "socialFeed", path: "assets/data/social-feed.json" },
        "resolvePendingBranchTarget must resolve cms/_singletons/socialFeed"
      );

      invalidateValidationContext();
      const liveQuizSocialBase = {
        "/assets/data/products.json": {
          products: [
            {
              id: "sleep-salve",
              name: "Sleep Salve",
              category: "salves",
              concerns: ["dry-skin"],
              price: 18,
              inStock: true
            }
          ]
        },
        "/assets/data/catalog-config.json": {
          categories: [{ id: "salves", label: "Salves" }],
          concerns: [
            { id: "sleep-relaxation", name: "Wind-Down & Relaxation" },
            { id: "dry-skin", name: "Dry Skin" }
          ],
          bundles: []
        },
        "/assets/data/site-reviews.json": { reviews: [] },
        "/assets/data/content.json": { site: {} },
        "/assets/data/quiz.json": {
          questions: [
            {
              id: "vibe",
              options: [
                {
                  value: "gothic-calm",
                  label: "Southern Gothic Calm",
                  shopConcern: "sleep-relaxation",
                  categories: ["salves"]
                }
              ]
            }
          ]
        },
        "/assets/data/journal-refs.json": { posts: [] },
        "/assets/data/social-feed.json": {
          posts: [{ id: "ugc-live", productId: "sleep-salve", caption: "Live post" }]
        },
        "/assets/data/product-draft-refs.json": { drafts: [] }
      };
      let pendingQuizPayload = {
        questions: [
          {
            id: "vibe",
            options: [
              {
                value: "gothic-calm",
                label: "Southern Gothic Calm",
                shopConcern: "dry-skin",
                categories: ["salves"]
              }
            ]
          }
        ]
      };
      let pendingSocialPayload = {
        posts: [{ id: "ugc-branch", productId: "sleep-salve", caption: "Branch post" }]
      };
      global.fetch = async (url) => {
        if (url.startsWith("/assets/data/")) {
          return { ok: true, status: 200, json: async () => liveQuizSocialBase[url] };
        }
        if (url.includes("/git/matching-refs/heads/cms/")) {
          return { ok: true, status: 200, json: async () => [] };
        }
        if (url.includes("/contents/assets/data/quiz.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ encoding: "base64", content: encodeB64(pendingQuizPayload) })
          };
        }
        if (url.includes("/contents/assets/data/social-feed.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ encoding: "base64", content: encodeB64(pendingSocialPayload) })
          };
        }
        return { ok: false, status: 404, json: async () => null };
      };

      const baseQsCtx = await loadValidationContext();
      const staleWarnings = rules.validateStoreConfig(
        {
          categories: [{ id: "salves", label: "Salves" }],
          concerns: [{ id: "dry-skin", name: "Dry Skin" }],
          bundles: []
        },
        baseQsCtx
      );
      assert(
        staleWarnings.some((i) => i.ruleId === "store-config-removed-concern-in-use"),
        "Before quiz overlay update, removing sleep-relaxation must warn about live quiz answer"
      );

      // Sync pending cms/quiz and cms/socialFeed branches
      await syncPendingBranchOverlayFromRefs([
        { ref: "refs/heads/cms/quiz", object: { sha: "sha-quiz-branch-1" } },
        { ref: "refs/heads/cms/socialFeed", object: { sha: "sha-social-branch-1" } }
      ]);
      const branchQsCtx = await loadValidationContext();
      assert.strictEqual(
        branchQsCtx.quiz.questions[0].options[0].shopConcern,
        "dry-skin",
        "Pending cms/quiz branch must update ctx.quiz"
      );
      assert.deepStrictEqual(
        branchQsCtx.socialFeedPosts.map((p) => p.id),
        ["ugc-branch"],
        "Pending cms/socialFeed branch must update ctx.socialFeedPosts"
      );
      const afterBranchWarnings = rules.validateStoreConfig(
        {
          categories: [{ id: "salves", label: "Salves" }],
          concerns: [{ id: "dry-skin", name: "Dry Skin" }],
          bundles: []
        },
        branchQsCtx
      );
      assert.strictEqual(
        afterBranchWarnings.filter((i) => i.ruleId === "store-config-removed-concern-in-use")
          .length,
        0,
        "After pending quiz branch cleans up sleep-relaxation, validateStoreConfig must emit 0 stale warnings"
      );

      // Session saves override pending branches for both quiz and socialFeed
      recordSessionSave("quiz", {
        questions: [
          {
            id: "vibe",
            options: [
              {
                value: "gothic-calm",
                label: "Southern Gothic Calm",
                shopConcern: "sleep-relaxation",
                categories: ["salves"]
              }
            ]
          }
        ]
      });
      recordSessionSave("socialFeed", {
        posts: [{ id: "ugc-session", productId: "sleep-salve", caption: "Session post" }]
      });
      const sessionQsCtx = await loadValidationContext();
      assert.strictEqual(
        sessionQsCtx.quiz.questions[0].options[0].shopConcern,
        "sleep-relaxation",
        "recordSessionSave('quiz') must override pending branch quiz"
      );
      assert.deepStrictEqual(
        sessionQsCtx.socialFeedPosts.map((p) => p.id),
        ["ugc-session"],
        "recordSessionSave('socialFeed') must override pending branch socialFeed"
      );
      const afterSessionWarnings = rules.validateStoreConfig(
        {
          categories: [{ id: "salves", label: "Salves" }],
          concerns: [{ id: "dry-skin", name: "Dry Skin" }],
          bundles: []
        },
        sessionQsCtx
      );
      assert.strictEqual(
        afterSessionWarnings.filter((i) => i.ruleId === "store-config-removed-concern-in-use")
          .length,
        1,
        "After session quiz save re-adds sleep-relaxation, validateStoreConfig must warn again"
      );
    } finally {
      clearPublishTimers();
      publishState.mode = "idle";
      publishState.inFlight = false;
      invalidateValidationContext();
      global.window = savedWindow9;
      global.document = savedDocument9;
      global.fetch = savedFetch9;
    }

    console.log(
      "✓ Validation context overlays (session, GitHub cms/* branches, publish invalidation, API fallback) verified"
    );
  }

  // 10. WCAG 2.2 SC 1.4.4 viewport restoration & SC 2.5.3 Expand/Collapse CSS label alignment
  {
    console.log("--- 10. Testing WCAG 2.2 viewport restoration & toggle label alignment ---");
    const { sanitizeViewportContent, restoreZoomableViewport, observeViewportMeta } = cmsLabels;

    assert.strictEqual(
      sanitizeViewportContent(
        "width=device-width, initial-scale=1, maximum-scale=1, interactive-widget=resizes-content"
      ),
      "width=device-width, initial-scale=1, interactive-widget=resizes-content, viewport-fit=cover",
      "sanitizeViewportContent must strip maximum-scale=1, keep safe tokens, and include viewport-fit=cover"
    );
    assert.strictEqual(
      sanitizeViewportContent("width=device-width, initial-scale=1.0, user-scalable=no"),
      "width=device-width, initial-scale=1.0, viewport-fit=cover",
      "sanitizeViewportContent must strip user-scalable=no and include viewport-fit=cover"
    );
    assert.strictEqual(
      sanitizeViewportContent(
        "width=device-width, initial-scale=1.0, maximum-scale=1, viewport-fit=cover"
      ),
      "width=device-width, initial-scale=1.0, viewport-fit=cover",
      "sanitizeViewportContent must not duplicate an existing viewport-fit=cover directive"
    );
    assert.strictEqual(
      sanitizeViewportContent(""),
      "width=device-width, initial-scale=1.0, viewport-fit=cover",
      "sanitizeViewportContent must fall back to SAFE_VIEWPORT_CONTENT with viewport-fit=cover for empty input"
    );
    assert.strictEqual(
      sanitizeViewportContent("   "),
      "width=device-width, initial-scale=1.0, viewport-fit=cover",
      "sanitizeViewportContent must fall back to SAFE_VIEWPORT_CONTENT with viewport-fit=cover for whitespace-only input"
    );
    assert.strictEqual(
      sanitizeViewportContent("maximum-scale=1, user-scalable=no"),
      "width=device-width, initial-scale=1.0, viewport-fit=cover",
      "sanitizeViewportContent must fall back to SAFE_VIEWPORT_CONTENT when all tokens are zoom blockers"
    );
    assert.strictEqual(
      sanitizeViewportContent("width=device-width, initial-scale=1.0, viewport-fit=cover"),
      "width=device-width, initial-scale=1.0, viewport-fit=cover",
      "sanitizeViewportContent must preserve zoom-safe viewport content unchanged"
    );
    assert.strictEqual(
      sanitizeViewportContent("width=device-width, initial-scale=1.0"),
      "width=device-width, initial-scale=1.0",
      "sanitizeViewportContent must preserve zoom-safe viewport content without zoom blockers unchanged"
    );

    const metas = [
      {
        content: "width=device-width, initial-scale=1.0, viewport-fit=cover",
        getAttribute(k) {
          return k === "content" ? this.content : null;
        },
        setAttribute(k, v) {
          if (k === "content") this.content = v;
        }
      },
      {
        content:
          "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, interactive-widget=resizes-content",
        getAttribute(k) {
          return k === "content" ? this.content : null;
        },
        setAttribute(k, v) {
          if (k === "content") this.content = v;
        }
      }
    ];
    const mockHead = {
      querySelectorAll(sel) {
        return sel === 'meta[name="viewport"]' ? metas : [];
      }
    };
    assert.strictEqual(
      restoreZoomableViewport(mockHead),
      1,
      "restoreZoomableViewport must update only zoom-blocking viewport meta tags"
    );
    assert.strictEqual(
      metas[1].content,
      "width=device-width, initial-scale=1, interactive-widget=resizes-content, viewport-fit=cover",
      "restoreZoomableViewport must preserve safe tokens and viewport-fit=cover on injected meta tag"
    );
    assert.strictEqual(
      restoreZoomableViewport(mockHead),
      0,
      "restoreZoomableViewport must be idempotent once restored"
    );

    const savedMO = global.MutationObserver;
    let capturedCallback = null;
    let observedTarget = null;
    let observedOpts = null;
    try {
      global.MutationObserver = class MockHeadObserver {
        constructor(cb) {
          capturedCallback = cb;
        }
        observe(target, opts) {
          observedTarget = target;
          observedOpts = opts;
        }
      };
      metas[1].content = "width=device-width, initial-scale=1, maximum-scale=1";
      observeViewportMeta(mockHead);
      assert.strictEqual(
        observedTarget,
        mockHead,
        "observeViewportMeta must observe document.head"
      );
      assert.strictEqual(observedOpts.childList, true, "observer must watch childList");
      assert.strictEqual(observedOpts.attributes, true, "observer must watch attributes");
      assert.strictEqual(
        metas[1].content,
        "width=device-width, initial-scale=1, viewport-fit=cover",
        "observeViewportMeta must sanitize existing zoom-blocking viewport immediately while preserving viewport-fit=cover"
      );
      metas[1].content =
        "width=device-width, initial-scale=1, user-scalable=no, viewport-fit=cover";
      capturedCallback();
      assert.strictEqual(
        metas[1].content,
        "width=device-width, initial-scale=1, viewport-fit=cover",
        "observeViewportMeta callback must sanitize runtime viewport mutations without duplicating viewport-fit=cover"
      );
      let setCalls = 0;
      const origSet = metas[1].setAttribute;
      metas[1].setAttribute = function (k, v) {
        setCalls += 1;
        return origSet.call(this, k, v);
      };
      capturedCallback();
      metas[1].setAttribute = origSet;
      assert.strictEqual(
        setCalls,
        0,
        "observeViewportMeta callback must be idempotent and avoid redundant setAttribute calls"
      );
    } finally {
      global.MutationObserver = savedMO;
    }

    const adminCss = fs.readFileSync(path.join(ROOT, "admin/admin.css"), "utf8");
    assert(
      /button\[aria-controls\]\[aria-label="Expand"\][^{]*::after\s*\{\s*content:\s*"Expand";/m.test(
        adminCss
      ),
      'admin/admin.css must render "Expand" in ::after on aria-label="Expand" buttons (WCAG 2.5.3)'
    );
    assert(
      /button\[aria-controls\]\[aria-label="Collapse"\][^{]*::after\s*\{\s*content:\s*"Collapse";/m.test(
        adminCss
      ),
      'admin/admin.css must render "Collapse" in ::after on aria-label="Collapse" buttons (WCAG 2.5.3)'
    );
    assert(
      !/content:\s*"Click to (?:open|close)"/i.test(adminCss),
      'admin/admin.css must not inject mismatched "Click to open" / "Click to close" labels'
    );
    console.log("✓ WCAG 2.2 viewport restoration & toggle label alignment verified");
  }

  console.log(
    "--- 11. Testing sign-in hierarchy, token modal copy rewrite, and signed-out toggle ---"
  );
  {
    const { replaceJargonInText, renameJargon } = cmsLabels;

    const repoSentence =
      "Enter your token below. It must have read/write access to the repository content. ";
    const workflowSentence =
      "Since Editorial Workflow is enabled, it must also have read/write access to pull requests.";
    const combinedCopy = `${repoSentence.trim()} ${workflowSentence}`;
    const generatePrefix = "You can generate a token on the ";

    const replacedRepo = replaceJargonInText(repoSentence);
    assert(
      !/repository content/i.test(replacedRepo) && replacedRepo.endsWith(" "),
      "token modal repository-content sentence must be rewritten in plain language while preserving trailing space"
    );

    const replacedWorkflow = replaceJargonInText(workflowSentence);
    assert(
      !/Editorial Workflow|pull requests/i.test(replacedWorkflow),
      "token modal Editorial Workflow / pull requests sentence must be rewritten in plain language"
    );

    const replacedCombined = replaceJargonInText(combinedCopy);
    assert(
      !/repository content|Editorial Workflow|pull requests/i.test(replacedCombined),
      "combined token modal copy must not retain repository content, Editorial Workflow, or pull requests jargon"
    );

    const replacedGenerate = replaceJargonInText(generatePrefix);
    assert(
      replacedGenerate !== generatePrefix && replacedGenerate.endsWith(" "),
      "token generation lead-in must be rewritten in plain language while preserving trailing space"
    );

    // Verify renameJargon() inspects [role="alertdialog"] and its text-bearing children
    const makeTextNode = (text) => ({ nodeType: 3, textContent: text, nextSibling: null });
    const text1 = makeTextNode(repoSentence);
    const text2 = makeTextNode(workflowSentence);
    const text3 = makeTextNode(generatePrefix);
    text1.nextSibling = text2;
    text2.nextSibling = text3;
    const bodyDiv = {
      firstChild: text1,
      closest: () => null,
      getAttribute: () => null,
      setAttribute: () => {}
    };
    const pNode = {
      firstChild: makeTextNode(combinedCopy),
      closest: () => null,
      getAttribute: () => null,
      setAttribute: () => {}
    };

    const savedDocument = global.document;
    let queriedSelector = "";
    try {
      global.document = {
        querySelectorAll(sel) {
          queriedSelector = sel;
          return [bodyDiv, pNode];
        }
      };
      renameJargon();
    } finally {
      global.document = savedDocument;
    }

    assert(
      queriedSelector.includes('[role="alertdialog"]') &&
        queriedSelector.includes('[role="alertdialog"] p') &&
        queriedSelector.includes('[role="alertdialog"] div'),
      'renameJargon() must query [role="alertdialog"] and text-bearing children'
    );
    const rewrittenBodyText = text1.textContent + text2.textContent + text3.textContent;
    assert(
      !/repository content|Editorial Workflow|pull requests/i.test(rewrittenBodyText),
      "renameJargon() must rewrite alertdialog body text nodes without developer jargon"
    );
    assert(
      !/repository content|Editorial Workflow|pull requests/i.test(pNode.firstChild.textContent),
      "renameJargon() must rewrite paragraph nodes inside alertdialog without developer jargon"
    );

    // Verify signed-out #fulfillment-toggle hiding in HTML, CSS, and fulfillment.js
    const adminHtmlSrc = fs.readFileSync(path.join(ROOT, "admin/index.html"), "utf8");
    const toggleTagMatch = adminHtmlSrc.match(/<button\b[^>]*id="fulfillment-toggle"[^>]*>/);
    assert(
      toggleTagMatch && /\bhidden\b/.test(toggleTagMatch[0]),
      "admin/index.html must include the hidden attribute on #fulfillment-toggle on initial load"
    );

    const adminCssSrc = fs.readFileSync(path.join(ROOT, "admin/admin.css"), "utf8");
    assert(
      /\.fulfillment-link\[hidden\]\s*\{[^}]*display\s*:\s*none\s*!important/i.test(adminCssSrc),
      "admin/admin.css must enforce display: none !important on .fulfillment-link[hidden]"
    );
    assert(
      /button\[data-label\*="Sign In with"\]\s*\{[^}]*min-height\s*:\s*44px/i.test(adminCssSrc) &&
        /button\[data-label\*="Sign In with"\]\s*\{[^}]*font-size\s*:\s*16px/i.test(adminCssSrc),
      "admin/admin.css must size primary Sign In with GitHub button to >=44px height and >=16px font"
    );
    assert(
      /button\[data-label="Sign In Using Access Token"\]\s*\{[^}]*min-height\s*:\s*44px/i.test(
        adminCssSrc
      ) &&
        /button\[data-label="Sign In Using Access Token"\]\s*\{[^}]*background(?:-color)?\s*:\s*transparent/i.test(
          adminCssSrc
        ),
      "admin/admin.css must demote Sign In Using Access Token to a transparent secondary link with >=44px height"
    );
    assert(
      /\[role="alertdialog"\]\s+input[^\n{]*\{[^}]*font-size\s*:\s*16px/i.test(adminCssSrc) &&
        /\[role="alertdialog"\]\s+input[^\n{]*\{[^}]*min-height\s*:\s*44px/i.test(adminCssSrc),
      'admin/admin.css must size [role="alertdialog"] token input to >=16px font and >=44px height'
    );
    assert(
      /\[role="alertdialog"\]\s+button\[data-label="Sign In"\][\s\S]*?\[role="alertdialog"\]\s+button\[data-label="Cancel"\]\s*\{[^}]*min-height\s*:\s*44px/i.test(
        adminCssSrc
      ),
      'admin/admin.css must size [role="alertdialog"] Sign In and Cancel buttons to >=44px height'
    );

    const fulfillmentSrc = fs.readFileSync(path.join(ROOT, "admin/fulfillment.js"), "utf8");
    assert(
      /function syncToggleVisibility\s*\(/.test(fulfillmentSrc) &&
        /function start\s*\(\)\s*\{[\s\S]*?syncToggleVisibility\(Boolean\(token\)\)/.test(
          fulfillmentSrc
        ) &&
        /function syncAuthState\s*\(\)\s*\{[\s\S]*?syncToggleVisibility\(Boolean\(currentToken\)\)/.test(
          fulfillmentSrc
        ),
      "admin/fulfillment.js must sync #fulfillment-toggle visibility with readGitHubToken() in start() and syncAuthState()"
    );

    const helpSrc = fs.readFileSync(path.join(ROOT, "admin/help.html"), "utf8");
    const helpSignInMatch = /<section\s+id="signin">[\s\S]*?<\/section>/i.exec(helpSrc);
    const helpSignInSection = helpSignInMatch ? helpSignInMatch[0] : "";
    const helpGithubIdx = helpSignInSection.indexOf("Sign In with GitHub");
    const helpTokenIdx = helpSignInSection.indexOf("Sign In Using Access Token");
    assert(
      helpSrc.includes('href="#signin"') &&
        helpSrc.includes('id="signin"') &&
        helpGithubIdx !== -1 &&
        helpTokenIdx !== -1 &&
        helpGithubIdx < helpTokenIdx &&
        /backup/i.test(helpSignInSection),
      "admin/help.html must include a #signin TOC link and list Sign In with GitHub before Sign In Using Access Token (as backup)"
    );

    console.log("✓ Sign-in hierarchy, token modal copy rewrite, and signed-out toggle verified");
  }

  // 12. Expanded live DOM claims banner: 70-rule parity, multi-collection scanning,
  //     field label reporting, non-copy filtering, and debouncing
  console.log("--- 12. Testing expanded live CMS claims banner & 70-rule copy-claims parity ---");
  {
    const browserClaimsRules = require("../admin/copy-claims-rules.js");
    const nodeClaimsRules = require("./lib/copy-claims-rules.js");
    const {
      inspectEditorClaimInputs,
      syncClaimsWarningBanner,
      scheduleClaimsWarningBanner,
      isNonCopyControl,
      resolveControlLabel,
      CLAIMS_SCAN_DEBOUNCE_MS
    } = cmsLabels;

    // 11a. Single-source 70-rule parity & browser bundle guardrails
    assert.strictEqual(
      browserClaimsRules.CLAIM_TABLE,
      nodeClaimsRules.CLAIM_TABLE,
      "admin/copy-claims-rules.js and scripts/lib/copy-claims-rules.js must share the exact same CLAIM_TABLE"
    );
    const flatBrowser = browserClaimsRules.flattenTerms(browserClaimsRules.CLAIM_TABLE);
    const flatNode = nodeClaimsRules.flattenTerms(nodeClaimsRules.CLAIM_TABLE);
    assert.strictEqual(flatBrowser.length, 70, "Shared CLAIM_TABLE must contain all 70 rules");
    assert.strictEqual(
      flatBrowser.length,
      flatNode.length,
      "Browser and Node flattened rule counts must match"
    );
    assert.strictEqual(
      flatBrowser.filter((r) => Boolean(r.pattern)).length,
      8,
      "Shared CLAIM_TABLE must include all 8 regex pattern rules"
    );
    assert(
      flatBrowser.some((r) => r.term === "bites" && r.category === "pesticide"),
      "Shared CLAIM_TABLE must include 'bites' under pesticide"
    );
    assert(
      flatBrowser.some((r) => r.term === "prescription" && r.category === "drug") &&
        flatBrowser.some((r) => r.term === "prescriptions" && r.category === "drug"),
      "Shared CLAIM_TABLE must include 'prescription' and 'prescriptions' under drug"
    );
    assert.deepStrictEqual(
      flatBrowser.map((r) => r.term).sort(),
      flatNode.map((r) => r.term).sort(),
      "Browser and Node rule terms must be identical"
    );

    const browserClaimsSrc = fs.readFileSync(path.join(ROOT, "admin/copy-claims-rules.js"), "utf8");
    assert(
      browserClaimsSrc.includes("root.CopyClaimsRules = api"),
      "admin/copy-claims-rules.js must expose window.CopyClaimsRules in browsers"
    );
    assert(
      !/\brequire\s*\(/.test(browserClaimsSrc),
      "admin/copy-claims-rules.js must have zero runtime dependencies"
    );

    const claimsScriptIdx = adminHtml.indexOf('<script src="copy-claims-rules.js" defer></script>');
    const labelsScriptIdx = adminHtml.indexOf('<script src="cms-labels.js" defer></script>');
    assert(
      claimsScriptIdx !== -1,
      "admin/index.html must load copy-claims-rules.js as a deferred same-origin script"
    );
    assert(
      claimsScriptIdx < labelsScriptIdx,
      "admin/index.html must load copy-claims-rules.js before cms-labels.js"
    );

    // 11b. All 8 regex patterns, 'bites', 'prescription', and alert-fatigue bare-word exclusions
    assert(
      browserClaimsRules
        .findLiveClaimMatches("Take our quiz for your custom apothecary prescription.")
        .includes("prescription"),
      "findLiveClaimMatches must flag 'prescription'"
    );
    assert(
      browserClaimsRules
        .findLiveClaimMatches("No prescriptions required for our daily balms.")
        .includes("prescriptions"),
      "findLiveClaimMatches must flag plural 'prescriptions'"
    );
    assert(
      findClaimTermsInText("Non-prescription botanical balm for daily comfort").includes(
        "prescription"
      ),
      "Live claims matcher must catch hyphenated 'Non-prescription'"
    );
    assert(
      findClaimTermsInText("Keeps mosquitoes and bites away on the porch").includes("bites"),
      "Live claims matcher must catch 'bites'"
    );
    assert(
      findClaimTermsInText("Our clean beauty balm for daily use").some((m) =>
        /clean beauty/i.test(m)
      ),
      "Live claims matcher must catch 'clean (as a formulation claim)' regex"
    );
    assert.deepStrictEqual(
      findClaimTermsInText("Apply to clean, dry skin after a warm shower."),
      [],
      "Literal 'clean, dry skin' must not trigger formulation-claim regex"
    );
    assert(
      findClaimTermsInText("Temporarily protects minor cuts and scrapes").some((m) =>
        /temporarily protects/i.test(m)
      ),
      "Live claims matcher must catch OTC skin-protectant monograph regex"
    );
    assert(
      findClaimTermsInText("Helps relieve minor skin irritation fast").some((m) =>
        /relieve minor skin irritation/i.test(m)
      ),
      "Live claims matcher must catch OTC colloidal-oatmeal monograph regex"
    );
    assert(
      findClaimTermsInText("Made for the treatment of blemishes").some((m) =>
        /for the treatment of/i.test(m)
      ),
      "Live claims matcher must catch OTC acne-treatment monograph regex"
    );
    assert(
      findClaimTermsInText("Controls the symptoms of dry scalp").some((m) =>
        /controls the symptoms of/i.test(m)
      ),
      "Live claims matcher must catch OTC symptom-control monograph regex"
    );
    assert(
      findClaimTermsInText("Contains calendula, known for soothing skin").some((m) =>
        /contains calendula, known for sooth/i.test(m)
      ),
      "Live claims matcher must catch ingredient-extrapolation ('contains X, known for...') regex"
    );
    assert(
      findClaimTermsInText("Arnica is traditionally used to heal bruises").some((m) =>
        /is traditionally used to heal/i.test(m)
      ),
      "Live claims matcher must catch ingredient-extrapolation ('X is traditionally used...') regex"
    );
    assert.deepStrictEqual(
      findClaimTermsInText("Soothes inflamed skin after gardening"),
      ["Soothes inflamed"],
      "Live claims matcher must catch 'soothes/calms + symptom' collocation regex"
    );
    assert.deepStrictEqual(
      findClaimTermsInText(
        "Soothing scent for a calm evening with natural light and organic cotton, safe to gift."
      ),
      [],
      "Sensory wording and bare excluded words (safe/natural/organic) must not nag while typing"
    );

    // Helper to build realistic Sveltia-like mock DOM controls
    function makeMockControl({
      tagName = "INPUT",
      type = "text",
      value = "",
      textContent = "",
      keyPath = "",
      label = "",
      ariaLabel = "",
      role = "",
      contentEditable = false,
      hidden = false,
      disabled = false,
      readOnly = false,
      inContainer = "",
      parentEditable = false
    }) {
      const section =
        keyPath || label
          ? {
              getAttribute(attr) {
                return attr === "data-key-path" ? keyPath || null : null;
              },
              querySelector(sel) {
                if (
                  label &&
                  (sel.includes("h4") || sel.includes("label") || sel.includes("header"))
                ) {
                  return { textContent: label };
                }
                return null;
              }
            }
          : null;

      return {
        tagName,
        type,
        value: tagName === "INPUT" || tagName === "TEXTAREA" ? value : undefined,
        textContent: tagName === "INPUT" || tagName === "TEXTAREA" ? "" : textContent,
        innerText: tagName === "INPUT" || tagName === "TEXTAREA" ? "" : textContent,
        hidden,
        disabled,
        readOnly,
        parentElement: parentEditable
          ? {
              closest(sel) {
                return sel.includes("contenteditable") ? {} : null;
              }
            }
          : null,
        getAttribute(attr) {
          if (attr === "type") return type || null;
          if (attr === "aria-label") return ariaLabel || null;
          if (attr === "role") return role || null;
          if (attr === "contenteditable") return contentEditable ? "true" : null;
          return null;
        },
        closest(sel) {
          if (inContainer && sel.includes(inContainer)) return {};
          if (hidden && sel.includes("[hidden]")) return {};
          if (section && sel.includes("[data-key-path]") && keyPath) return section;
          if (section && sel.includes("section") && (keyPath || label)) return section;
          return null;
        }
      };
    }

    function makeMockDoc(controls, bannerEl) {
      return {
        querySelectorAll() {
          return controls;
        },
        getElementById(id) {
          return id === "cms-claims-banner" ? bannerEl || null : null;
        }
      };
    }

    // 11c. Non-header Product copy fields & field label resolution
    const productControls = [
      makeMockControl({
        tagName: "TEXTAREA",
        keyPath: "usageGuide.howToApply",
        label: "How to apply *",
        value: "Soothes inflamed skin after yard work."
      }),
      makeMockControl({
        tagName: "TEXTAREA",
        keyPath: "description",
        label: "Full description",
        value: "Keeps mosquitoes away on summer nights."
      }),
      makeMockControl({
        tagName: "INPUT",
        keyPath: "ingredientsNote",
        label: "Ingredients note",
        value: "Preservative-free small batch."
      }),
      makeMockControl({
        tagName: "INPUT",
        keyPath: "variants.options.0.label",
        label: "Option name",
        value: "2 oz Healing Tin"
      })
    ];
    const productWarning = inspectEditorClaimInputs(
      makeMockDoc(productControls),
      "#/collections/products/entries/woodland-salve"
    );
    assert(
      productWarning.includes("Claims heads-up (still lets you save):") &&
        productWarning.includes('"Soothes inflamed"') &&
        productWarning.includes('"mosquitoes"') &&
        productWarning.includes('"preservative-free"') &&
        productWarning.includes('"healing"') &&
        productWarning.includes("in How to apply, Full description, Ingredients note, Option name"),
      `Product non-header fields must report matched phrases and field labels; got: ${productWarning}`
    );

    // Humanized keyPath fallback when no section heading exists
    const keyPathOnlyControl = makeMockControl({
      tagName: "INPUT",
      keyPath: "usageGuide.patchTest",
      label: "",
      value: "test"
    });
    assert.strictEqual(
      resolveControlLabel(keyPathOnlyControl),
      "Patch test",
      "resolveControlLabel must humanize data-key-path when no heading is present"
    );

    // 11d. All six other CMS collections/singletons + rich-text Markdown editor
    const routeCases = [
      {
        route: "#/collections/journal/entries/autumn-ritual",
        control: makeMockControl({
          tagName: "DIV",
          contentEditable: true,
          role: "textbox",
          keyPath: "body",
          label: "Post body",
          textContent: "This salve keeps bites away during evening campfires."
        }),
        expectedTerm: '"bites"',
        expectedLabel: "Post body"
      },
      {
        route: "#/collections/_singletons/entries/storeConfig",
        control: makeMockControl({
          tagName: "TEXTAREA",
          keyPath: "faq.0.answer",
          label: "Answer",
          value: "Our balm is dermatologist-tested and chemical-free."
        }),
        expectedTerm: '"chemical-free"',
        expectedLabel: "Answer"
      },
      {
        route: "#/collections/_singletons/entries/content",
        control: makeMockControl({
          tagName: "INPUT",
          keyPath: "home.heroTagline",
          label: "Hero tagline",
          value: "Clean beauty balms made in Landrum."
        }),
        expectedTerm: '"Clean beauty"',
        expectedLabel: "Hero tagline"
      },
      {
        route: "#/collections/_singletons/entries/events",
        control: makeMockControl({
          tagName: "TEXTAREA",
          keyPath: "upcoming.0.note",
          label: "Event note",
          value: "Try our anti-inflammatory cedarwood soak."
        }),
        expectedTerm: '"anti-inflammatory"',
        expectedLabel: "Event note"
      },
      {
        route: "#/collections/_singletons/entries/quiz",
        control: makeMockControl({
          tagName: "INPUT",
          keyPath: "questions.0.title",
          label: "Question",
          value: "Looking for eczema support?"
        }),
        expectedTerm: '"eczema"',
        expectedLabel: "Question"
      },
      {
        route: "#/collections/_singletons/entries/reviews",
        control: makeMockControl({
          tagName: "TEXTAREA",
          keyPath: "reviews.0.ownerReply",
          label: "Reply from Savanna",
          value: "So glad it gave you pain relief!"
        }),
        expectedTerm: '"pain"',
        expectedLabel: "Reply from Savanna"
      }
    ];

    for (const tc of routeCases) {
      const msg = inspectEditorClaimInputs(makeMockDoc([tc.control]), tc.route);
      assert(
        msg.includes(tc.expectedTerm) && msg.includes(tc.expectedLabel),
        `Route ${tc.route} must report ${tc.expectedTerm} in ${tc.expectedLabel}; got: ${msg}`
      );
    }

    assert.strictEqual(
      inspectEditorClaimInputs(makeMockDoc([routeCases[0].control]), "#/collections/journal"),
      "",
      "Collection list routes must not show claims warnings"
    );

    // 11e. Non-copy filtering (URLs, image paths, IDs, SKUs, numbers, dates, overlays)
    const nonCopyControls = [
      makeMockControl({
        type: "url",
        keyPath: "shop.etsyShopUrl",
        label: "Etsy shop link",
        value: "https://etsy.com/shop/yall-heal-now"
      }),
      makeMockControl({
        type: "text",
        keyPath: "image",
        label: "Main photo",
        value: "/assets/img/pain-relief-salve.webp"
      }),
      makeMockControl({
        type: "text",
        keyPath: "id",
        label: "Product ID",
        value: "yall-heal-now"
      }),
      makeMockControl({
        type: "text",
        keyPath: "variants.options.0.squareSku",
        label: "Square SKU",
        value: "YL-HEAL-2OZ"
      }),
      makeMockControl({
        type: "number",
        keyPath: "price",
        label: "Price",
        value: "18"
      }),
      makeMockControl({
        type: "date",
        keyPath: "date",
        label: "Date",
        value: "2026-10-01"
      }),
      makeMockControl({
        type: "text",
        keyPath: "blurb",
        label: "Unkeyed URL",
        value: "https://yallternativeliving.com/products/bug-spray.html"
      }),
      makeMockControl({
        type: "text",
        keyPath: "blurb",
        label: "Unkeyed image path",
        value: "assets/img/mosquito-balm.jpg"
      }),
      makeMockControl({
        type: "text",
        keyPath: "blurb",
        label: "Unkeyed SKU",
        value: "YL-PAIN-004"
      }),
      makeMockControl({
        type: "text",
        inContainer: "#fulfillment-workspace",
        label: "Order note",
        value: "Heal pain relief"
      }),
      makeMockControl({
        type: "text",
        inContainer: "#unsaved-guard-dialog",
        label: "Dialog input",
        value: "Cure eczema"
      }),
      makeMockControl({
        type: "text",
        hidden: true,
        keyPath: "blurb",
        label: "Hidden blurb",
        value: "Cures inflammation"
      }),
      makeMockControl({
        type: "text",
        role: "combobox",
        keyPath: "category",
        label: "Category",
        value: "Healing Salves"
      })
    ];
    assert.strictEqual(
      inspectEditorClaimInputs(
        makeMockDoc(nonCopyControls),
        "#/collections/products/entries/woodland-salve"
      ),
      "",
      "Non-copy controls, metadata values, and overlay inputs must never trigger claims warnings"
    );
    assert.strictEqual(
      isNonCopyControl(
        makeMockControl({ keyPath: "imageAlt", label: "Photo description", value: "Healing balm" })
      ),
      false,
      "imageAlt must still be scanned as copy"
    );
    assert.strictEqual(
      isNonCopyControl(
        makeMockControl({
          keyPath: "estimatedBatchDate",
          label: "Estimated batch date",
          value: "Curing now"
        })
      ),
      false,
      "estimatedBatchDate must still be scanned as copy"
    );

    // 11f. Debounced scheduling & immediate hide on route exit
    assert(
      typeof CLAIMS_SCAN_DEBOUNCE_MS === "number" && CLAIMS_SCAN_DEBOUNCE_MS >= 100,
      "CLAIMS_SCAN_DEBOUNCE_MS must be a positive debounce delay"
    );
    const mockBanner = { textContent: "", hidden: true };
    let scanCount = 0;
    const debouncedDoc = {
      querySelectorAll() {
        scanCount += 1;
        return [productControls[0]];
      },
      getElementById(id) {
        return id === "cms-claims-banner" ? mockBanner : null;
      }
    };
    scheduleClaimsWarningBanner(20, debouncedDoc, "#/collections/products/entries/woodland-salve");
    scheduleClaimsWarningBanner(20, debouncedDoc, "#/collections/products/entries/woodland-salve");
    scheduleClaimsWarningBanner(20, debouncedDoc, "#/collections/products/entries/woodland-salve");
    assert.strictEqual(scanCount, 0, "Debounced calls must not scan synchronously");
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.strictEqual(scanCount, 1, "Rapid debounced calls must coalesce into a single scan");
    assert.strictEqual(mockBanner.hidden, false, "Banner must become visible after debounced scan");
    assert(
      mockBanner.textContent.includes('"Soothes inflamed"') &&
        mockBanner.textContent.includes("How to apply"),
      "Banner text must include matched phrase and field label"
    );
    syncClaimsWarningBanner(debouncedDoc, "#/collections/products");
    assert.strictEqual(mockBanner.hidden, true, "Banner must hide when leaving an editor route");
    assert.strictEqual(mockBanner.textContent, "", "Banner text must clear when hidden");

    // 11g. Live claims banner flags save-blocking terms ("prescription" and restricted
    //      search.extraSynonyms terms) without claiming "(still lets you save)", and
    //      toggles .cms-validation-banner--warn on #cms-claims-banner.
    const faqPrescriptionControl = {
      tagName: "TEXTAREA",
      type: "textarea",
      value: "No prescription is needed for any of our handmade salves.",
      disabled: false,
      readOnly: false,
      getAttribute(name) {
        return name === "aria-label" ? "FAQ Answer" : null;
      },
      closest() {
        return null;
      }
    };
    const faqPrescriptionMsg = inspectEditorClaimInputs(
      {
        querySelectorAll() {
          return [faqPrescriptionControl];
        }
      },
      "#/collections/storeConfig/entries/catalog-config"
    );
    assert(
      faqPrescriptionMsg.includes("Save blocked") &&
        !faqPrescriptionMsg.includes("(still lets you save)") &&
        faqPrescriptionMsg.includes('"prescription"') &&
        faqPrescriptionMsg.includes("FAQ Answer"),
      "Live claims banner must flag 'prescription' as save-blocking with field label and never say '(still lets you save)'"
    );

    // search.extraSynonyms.*.terms.* medical/pest and substantiation blocking hits
    const extraSynonymMedicalControl = makeMockControl({
      tagName: "INPUT",
      type: "text",
      keyPath: "search.extraSynonyms.0.terms.0",
      label: "Word or phrase",
      value: "eczema relief"
    });
    const extraSynonymMedicalMsg = inspectEditorClaimInputs(
      makeMockDoc([extraSynonymMedicalControl]),
      "#/collections/_singletons/entries/content"
    );
    assert(
      extraSynonymMedicalMsg.includes("Save blocked") &&
        !extraSynonymMedicalMsg.includes("(still lets you save)") &&
        extraSynonymMedicalMsg.includes('"eczema"') &&
        extraSynonymMedicalMsg.includes("Word or phrase"),
      "Live claims banner must flag restricted medical terms in search.extraSynonyms.*.terms.* as save-blocking"
    );

    const extraSynonymSubstantiationControl = makeMockControl({
      tagName: "INPUT",
      type: "text",
      keyPath: "search.extraSynonyms.0.terms.1",
      label: "Word or phrase",
      value: "baby safe"
    });
    const extraSynonymSubstantiationMsg = inspectEditorClaimInputs(
      makeMockDoc([extraSynonymSubstantiationControl]),
      "#/collections/_singletons/entries/content"
    );
    assert(
      extraSynonymSubstantiationMsg.includes("Save blocked") &&
        !extraSynonymSubstantiationMsg.includes("(still lets you save)") &&
        extraSynonymSubstantiationMsg.includes('"baby safe"'),
      "Live claims banner must flag restricted substantiation terms (like 'baby safe') in search.extraSynonyms.*.terms.* as save-blocking"
    );

    // Mixed blocking + advisory hits on the same screen must show save-blocking state
    const mixedAdvisoryControl = makeMockControl({
      tagName: "TEXTAREA",
      keyPath: "blurb",
      label: "Short blurb",
      value: "Soothes inflamed skin fast."
    });
    const mixedBlockingControl = makeMockControl({
      tagName: "TEXTAREA",
      keyPath: "usage",
      label: "How to apply",
      value: "No prescription needed for daily use."
    });
    const mixedMsg = inspectEditorClaimInputs(
      makeMockDoc([mixedAdvisoryControl, mixedBlockingControl]),
      "#/collections/products/entries/woodland-salve"
    );
    assert(
      mixedMsg.includes("Save blocked") &&
        !mixedMsg.includes("(still lets you save)") &&
        mixedMsg.includes('"prescription"') &&
        mixedMsg.includes("How to apply") &&
        !mixedMsg.includes('"Soothes inflamed"') &&
        !mixedMsg.includes("Short blurb"),
      "Mixed blocking and advisory hits must report only blocking terms and fields in the save-blocking sentence"
    );

    // 4 advisory fields before 1 blocking field in DOM order must not hide the blocking field behind (+ 1 more)
    const advControls = ["Field A", "Field B", "Field C", "Field D"].map((lbl, idx) =>
      makeMockControl({
        tagName: "TEXTAREA",
        keyPath: `extra${idx}`,
        label: lbl,
        value: "Soothes dry skin."
      })
    );
    const mixedManyMsg = inspectEditorClaimInputs(
      makeMockDoc([...advControls, mixedBlockingControl]),
      "#/collections/products/entries/woodland-salve"
    );
    assert(
      mixedManyMsg.includes("How to apply") && !mixedManyMsg.includes("Field A"),
      "Mixed screens with 4+ advisory fields must still surface the blocking field label directly"
    );

    // Plural 'prescriptions' under search.extraSynonyms is advisory (not falsely Save blocked),
    // matching validatePrescriptionCopy() which skips content.search.extraSynonyms.
    const extraSynPluralControl = makeMockControl({
      tagName: "INPUT",
      type: "text",
      keyPath: "search.extraSynonyms.0.terms.0",
      label: "Word or phrase",
      value: "prescriptions"
    });
    const extraSynPluralMsg = inspectEditorClaimInputs(
      makeMockDoc([extraSynPluralControl]),
      "#/collections/_singletons/entries/content"
    );
    assert(
      extraSynPluralMsg.includes("Claims heads-up (still lets you save):") &&
        !extraSynPluralMsg.includes("Save blocked"),
      "Live claims banner matches validateSearchExtraSynonyms/validatePrescriptionCopy for 'prescriptions' under search.extraSynonyms (advisory, not save-blocking)"
    );

    // #cms-claims-banner toggles .cms-validation-banner--warn for advisory vs blocking matches
    {
      const classSet = new Set(["cms-validation-banner", "cms-validation-banner--warn"]);
      const severityBanner = {
        hidden: true,
        textContent: "",
        attributes: {},
        classList: {
          add(cls) {
            classSet.add(cls);
          },
          remove(cls) {
            classSet.delete(cls);
          },
          contains(cls) {
            return classSet.has(cls);
          }
        },
        setAttribute(name, value) {
          this.attributes[name] = String(value);
        },
        getAttribute(name) {
          return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
        }
      };
      let severityControls = [mixedAdvisoryControl];
      const severityDoc = {
        querySelectorAll() {
          return severityControls;
        },
        getElementById(id) {
          return id === "cms-claims-banner" ? severityBanner : null;
        }
      };
      const prodRoute = "#/collections/products/entries/woodland-salve";

      syncClaimsWarningBanner(severityDoc, prodRoute);
      assert.strictEqual(severityBanner.hidden, false, "Advisory hit must show banner");
      assert.strictEqual(
        severityBanner.classList.contains("cms-validation-banner--warn"),
        true,
        "Advisory-only hit must keep .cms-validation-banner--warn on #cms-claims-banner"
      );
      assert(
        severityBanner.textContent.includes("Claims heads-up (still lets you save):"),
        "Advisory-only hit must keep the advisory prefix"
      );

      severityControls = [mixedAdvisoryControl, mixedBlockingControl];
      syncClaimsWarningBanner(severityDoc, prodRoute);
      assert.strictEqual(severityBanner.hidden, false, "Mixed blocking hit must show banner");
      assert.strictEqual(
        severityBanner.classList.contains("cms-validation-banner--warn"),
        false,
        "Blocking hit must remove .cms-validation-banner--warn on #cms-claims-banner"
      );
      assert(
        severityBanner.textContent.includes("Save blocked") &&
          !severityBanner.textContent.includes("(still lets you save)"),
        "Blocking banner text must show save-blocking state"
      );

      severityControls = [extraSynonymMedicalControl];
      syncClaimsWarningBanner(severityDoc, "#/collections/_singletons/entries/content");
      assert.strictEqual(
        severityBanner.classList.contains("cms-validation-banner--warn"),
        false,
        "Extra search words blocking hit must remove .cms-validation-banner--warn"
      );

      severityControls = [mixedAdvisoryControl];
      syncClaimsWarningBanner(severityDoc, prodRoute);
      assert.strictEqual(
        severityBanner.classList.contains("cms-validation-banner--warn"),
        true,
        "Returning to advisory-only hit must restore .cms-validation-banner--warn"
      );

      severityControls = [];
      syncClaimsWarningBanner(severityDoc, prodRoute);
      assert.strictEqual(severityBanner.hidden, true, "Clearing hits must hide banner");
      assert.strictEqual(
        severityBanner.classList.contains("cms-validation-banner--warn"),
        true,
        "Hiding banner must reset .cms-validation-banner--warn"
      );
    }

    // 11h. Claims banner dismiss button, hide/re-show state, and route reset
    {
      function makeMockEl(tagName) {
        return createMockElement(tagName, {
          textNodes: true,
          overrides: {
            type: "",
            click() {
              this.dispatchEvent({ type: "click", target: this });
            }
          }
        });
      }

      const domBanner = makeMockEl("div");
      domBanner.hidden = true;
      let activeControls = [
        makeMockControl({
          tagName: "TEXTAREA",
          keyPath: "blurb",
          label: "Short blurb",
          value: "Soothes inflamed skin fast."
        })
      ];
      const domDoc = {
        createElement(tag) {
          return makeMockEl(tag);
        },
        querySelectorAll() {
          return activeControls;
        },
        getElementById(id) {
          return id === "cms-claims-banner" ? domBanner : null;
        }
      };

      const routeA = "#/collections/products/entries/woodland-salve";
      syncClaimsWarningBanner(domDoc, routeA);
      assert.strictEqual(domBanner.hidden, false, "DOM claims banner must show when claim matched");
      assert.strictEqual(domBanner.childNodes.length, 1, "DOM claims banner must render a header");
      const header = domBanner.childNodes[0];
      assert.strictEqual(header.className, "cms-error-card__header");
      const textNode = header.childNodes[0];
      const dismissBtn = header.childNodes[1];
      assert(
        textNode && textNode.textContent.includes('"Soothes inflamed"'),
        "Claims banner header must include warning text"
      );
      assert(dismissBtn && dismissBtn.tagName === "BUTTON", "Claims banner must render a button");
      assert.strictEqual(dismissBtn.type, "button", "Dismiss control must be type=button");
      assert.strictEqual(
        dismissBtn.className,
        "cms-error-card__dismiss",
        "Dismiss control must use .cms-error-card__dismiss"
      );
      assert.strictEqual(
        dismissBtn.getAttribute("aria-label"),
        "Dismiss claims heads-up",
        "Dismiss button must have accessible aria-label"
      );

      // Clicking Dismiss hides the banner and keeps it hidden on repeated scans of the same claim
      dismissBtn.click();
      assert.strictEqual(domBanner.hidden, true, "Clicking Dismiss must hide #cms-claims-banner");
      syncClaimsWarningBanner(domDoc, routeA);
      assert.strictEqual(
        domBanner.hidden,
        true,
        "Repeated scan with same claim on same route must keep banner dismissed"
      );

      // A new or changed claim re-shows the banner
      activeControls = [
        makeMockControl({
          tagName: "TEXTAREA",
          keyPath: "blurb",
          label: "Short blurb",
          value: "Soothes inflamed skin and keeps mosquitoes away."
        })
      ];
      syncClaimsWarningBanner(domDoc, routeA);
      assert.strictEqual(
        domBanner.hidden,
        false,
        "New or changed claim text must re-show #cms-claims-banner"
      );

      // Dismiss again, then clear all claims -> re-entering same claim must show banner
      domBanner.childNodes[0].childNodes[1].click();
      assert.strictEqual(domBanner.hidden, true, "Second dismissal must hide banner");
      activeControls = [
        makeMockControl({
          tagName: "TEXTAREA",
          keyPath: "blurb",
          label: "Short blurb",
          value: "Warm pine and beeswax scent."
        })
      ];
      syncClaimsWarningBanner(domDoc, routeA);
      assert.strictEqual(domBanner.hidden, true, "Resolving claims must keep banner hidden");
      activeControls = [
        makeMockControl({
          tagName: "TEXTAREA",
          keyPath: "blurb",
          label: "Short blurb",
          value: "Soothes inflamed skin and keeps mosquitoes away."
        })
      ];
      syncClaimsWarningBanner(domDoc, routeA);
      assert.strictEqual(
        domBanner.hidden,
        false,
        "Re-introducing a claim after resolving all claims must re-show banner"
      );

      // Dismiss, leave route, and re-enter with the same claim -> must show banner again
      domBanner.childNodes[0].childNodes[1].click();
      assert.strictEqual(domBanner.hidden, true, "Dismissal before route exit must hide banner");
      syncClaimsWarningBanner(domDoc, "#/collections/products");
      assert.strictEqual(domBanner.hidden, true, "Non-editor route must hide banner");
      syncClaimsWarningBanner(domDoc, routeA);
      assert.strictEqual(
        domBanner.hidden,
        false,
        "Re-entering editor route after leaving must reset dismissal and show banner"
      );

      // Clean up module state
      syncClaimsWarningBanner(domDoc, "#/collections/products");
    }

    // 11i. Claims banner dismissal restores keyboard focus to prior field, relatedTarget, or fallback
    {
      const makeFocusableEl = (docRef, tagName, extras = {}) => {
        const el = {
          tagName: String(tagName || "div").toUpperCase(),
          className: "",
          type: "",
          id: "",
          _textContent: "",
          hidden: false,
          disabled: false,
          isConnected: true,
          attributes: {},
          listeners: {},
          childNodes: [],
          focusCount: 0,
          get textContent() {
            if (this.childNodes.length) {
              return this.childNodes.map((c) => c.textContent).join("");
            }
            return this._textContent;
          },
          set textContent(val) {
            this._textContent = String(val == null ? "" : val);
            this.childNodes = [];
          },
          setAttribute(name, value) {
            this.attributes[name] = String(value);
          },
          getAttribute(name) {
            return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
          },
          hasAttribute(name) {
            return Object.hasOwn(this.attributes, name);
          },
          addEventListener(type, fn) {
            if (!this.listeners[type]) this.listeners[type] = [];
            this.listeners[type].push(fn);
          },
          focus() {
            this.focusCount += 1;
            docRef.activeElement = this;
          },
          dispatchFocus(relatedTarget) {
            docRef.activeElement = this;
            const fns = this.listeners.focus || [];
            for (const fn of fns) fn({ target: this, relatedTarget });
          },
          click() {
            const fns = this.listeners.click || [];
            for (const fn of fns) fn({ target: this });
          },
          appendChild(child) {
            this.childNodes.push(child);
            return child;
          },
          contains(node) {
            if (node === this) return true;
            return this.childNodes.some((child) =>
              typeof child.contains === "function" ? child.contains(node) : child === node
            );
          },
          ...extras
        };
        return el;
      };

      const focusDoc = {
        body: { tagName: "BODY" },
        documentElement: { tagName: "HTML" },
        activeElement: null,
        buttons: [],
        publishBtn: null,
        headings: [],
        controls: [],
        createElement(tag) {
          return makeFocusableEl(focusDoc, tag);
        },
        getElementById(id) {
          if (id === "cms-claims-banner") return claimsBanner;
          if (id === "publish-now-btn") return focusDoc.publishBtn;
          return null;
        },
        querySelector(sel) {
          if (sel === "#publish-now-btn") return focusDoc.publishBtn;
          return null;
        },
        querySelectorAll(sel) {
          if (sel === "button") return focusDoc.buttons;
          if (sel === "h1, h2") return focusDoc.headings;
          return focusDoc.controls;
        }
      };

      // Intentionally omit claimsBanner.ownerDocument to verify docFallback/scope support
      const claimsBanner = makeFocusableEl(focusDoc, "div", { hidden: true });
      const blurbField = makeMockControl({
        tagName: "TEXTAREA",
        keyPath: "blurb",
        label: "Short blurb",
        value: "Soothes inflamed skin fast."
      });
      blurbField.isConnected = true;
      blurbField.focusCount = 0;
      blurbField.focus = function () {
        this.focusCount += 1;
        focusDoc.activeElement = this;
      };

      const titleField = makeMockControl({
        tagName: "INPUT",
        type: "text",
        keyPath: "name",
        label: "Product name",
        value: "Woodland Salve"
      });
      titleField.isConnected = true;
      titleField.focusCount = 0;
      titleField.focus = function () {
        this.focusCount += 1;
        focusDoc.activeElement = this;
      };

      const saveBtn = makeFocusableEl(focusDoc, "button", { _textContent: "Save" });
      const publishBtn = makeFocusableEl(focusDoc, "button", { id: "publish-now-btn" });
      const editorHeading = makeFocusableEl(focusDoc, "h1", { _textContent: "Edit Product" });

      focusDoc.controls = [blurbField, titleField];
      focusDoc.buttons = [saveBtn];
      focusDoc.publishBtn = publishBtn;
      focusDoc.headings = [editorHeading];

      const routeFocus = "#/collections/products/entries/woodland-salve";

      // 1) Dismissing restores focus to the prior focused editor field captured on show
      focusDoc.activeElement = blurbField;
      syncClaimsWarningBanner(focusDoc, routeFocus);
      assert.strictEqual(claimsBanner.hidden, false, "Claims banner must show for focus test");
      let dismissBtn = claimsBanner.childNodes[0].childNodes[1];
      // Simulate focus moving into dismiss button without a relatedTarget (e.g. pointer click)
      dismissBtn.dispatchFocus(null);
      dismissBtn.click();
      assert.strictEqual(claimsBanner.hidden, true, "Dismiss must hide claims banner");
      assert.strictEqual(
        focusDoc.activeElement,
        blurbField,
        "Dismissing claims banner must restore focus to the prior focused editor field"
      );
      assert.strictEqual(blurbField.focusCount, 1, "Prior editor field must receive focus()");

      // 2) Focusing dismissBtn with a new restorable relatedTarget updates the return target;
      //    non-restorable relatedTarget (body / banner child) must not overwrite it
      blurbField.value = "Soothes inflamed skin and keeps mosquitoes away.";
      focusDoc.activeElement = blurbField;
      syncClaimsWarningBanner(focusDoc, routeFocus);
      assert.strictEqual(claimsBanner.hidden, false, "Changed claim must re-show claims banner");
      dismissBtn = claimsBanner.childNodes[0].childNodes[1];
      dismissBtn.dispatchFocus(titleField);
      dismissBtn.dispatchFocus(focusDoc.body);
      dismissBtn.dispatchFocus(claimsBanner.childNodes[0]);
      dismissBtn.click();
      assert.strictEqual(
        focusDoc.activeElement,
        titleField,
        "Dismissing claims banner must restore focus to updated relatedTarget control"
      );
      assert.strictEqual(titleField.focusCount, 1, "Updated relatedTarget must receive focus()");

      // 3) Detached captured element falls back through Save -> #publish-now-btn -> visible editor field -> heading
      blurbField.value = "Cures eczema overnight.";
      focusDoc.activeElement = blurbField;
      syncClaimsWarningBanner(focusDoc, routeFocus);
      dismissBtn = claimsBanner.childNodes[0].childNodes[1];
      blurbField.isConnected = false;
      dismissBtn.click();
      assert.strictEqual(
        focusDoc.activeElement,
        saveBtn,
        "Detached captured field must fall back to visible Save button"
      );

      // 4) Absent captured element (activeElement was document.body) with disabled Save & hidden Publish
      //    falls back to first visible editor field
      blurbField.isConnected = true;
      blurbField.value = "Heals cuts and repels ticks.";
      saveBtn.disabled = true;
      publishBtn.hidden = true;
      focusDoc.activeElement = focusDoc.body;
      syncClaimsWarningBanner(focusDoc, routeFocus);
      dismissBtn = claimsBanner.childNodes[0].childNodes[1];
      dismissBtn.dispatchFocus(focusDoc.body);
      dismissBtn.click();
      assert.strictEqual(
        focusDoc.activeElement,
        blurbField,
        "Absent captured target with unavailable Save/Publish must fall back to visible editor field"
      );

      // Clean up module state
      syncClaimsWarningBanner(focusDoc, "#/collections/products");
    }

    // 11h. Editor bottom scroll padding & claims dismiss CSS invariants
    assert(
      adminCss.includes(
        'body:has(.cms-overlay-dock[data-cms-view="editor"]) .app-shell .content'
      ) &&
        adminCss.includes(
          "padding-bottom: calc(64px + env(safe-area-inset-bottom, 0px) + var(--cms-keyboard-offset, 0px))"
        ) &&
        overlayTouchMediaMatch[1].includes(
          'body:has(.cms-overlay-dock[data-cms-view="editor"]) .app-shell .content'
        ) &&
        overlayTouchMediaMatch[1].includes(
          "padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px) + var(--cms-keyboard-offset, 0px))"
        ),
      "admin/admin.css must reserve 64px desktop and 76px touch/mobile bottom scroll padding on .app-shell .content in editor view"
    );
    assert(
      /#cms-claims-banner\s+\.cms-error-card__dismiss\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/s.test(
        adminCss
      ),
      "admin/admin.css must size #cms-claims-banner .cms-error-card__dismiss to at least 44x44px"
    );

    // 11i. Help page reflects expanded behavior, blocking vs advisory claims, responsive promo
    //      navigation, and Sveltia 5.26.2 inline field validation with bottom-right fallback
    const helpPlain = screenText(helpHtml);
    assert(
      helpPlain.includes("any open field across the editor") &&
        helpPlain.includes("collapsed sections are checked once opened"),
      "admin/help.html must document the expanded live banner and collapsed sections behavior"
    );
    assert(
      helpPlain.includes("bottom-right corner") &&
        helpPlain.includes("dismiss it while drafting") &&
        helpPlain.includes("advisory phrases and save-blocking terms") &&
        !helpPlain.includes("banner appears at the top") &&
        !helpPlain.includes("banner at the top of the editor"),
      "admin/help.html must state that the bottom-right live banner flags both advisory phrases and save-blocking terms and can be dismissed for advisory phrases"
    );
    const helpPromoSection = (/<section\s+id="promo">[\s\S]*?<\/section>/i.exec(helpHtml) || [
      ""
    ])[0];
    const helpPromoPlain = screenText(helpPromoSection);
    assert(
      helpPromoPlain.includes("header bar") &&
        helpPromoPlain.includes("Stripe Coupons") &&
        helpPromoPlain.includes("More") &&
        /narrow or short screens/i.test(helpPromoPlain),
      "admin/help.html #promo must document direct Stripe Coupons in the header bar and More on narrow or short screens"
    );
    const helpStuckSection = (/<section\s+id="stuck">[\s\S]*?<\/section>/i.exec(helpHtml) || [
      ""
    ])[0];
    const helpStuckPlain = screenText(helpStuckSection);
    assert(
      /inline/i.test(helpStuckPlain) &&
        helpStuckPlain.includes("Show Errors") &&
        /bottom-right banner as a fallback/i.test(helpStuckPlain),
      "admin/help.html #stuck must document Sveltia inline field errors, Show Errors toast, and bottom-right banner fallback"
    );

    console.log("✓ Expanded live CMS claims banner & 70-rule copy-claims parity verified");
  }

  // 12. Sveltia 5.26.2 UX upgrades: ounce auto-normalizer, CMS.registerValidator, theme, pagination, admin: true
  console.log(
    "--- 12. Testing Sveltia 5.26.2 UX upgrades (oz normalizer, registerValidator, config) ---"
  );
  {
    assert.strictEqual(cmsLabels.normalizeOzLabel("2oz"), "2 oz", "normalizeOzLabel tidies '2oz'");
    assert.strictEqual(
      cmsLabels.normalizeOzLabel("2  OZ"),
      "2 oz",
      "normalizeOzLabel tidies '2  OZ'"
    );
    assert.strictEqual(
      cmsLabels.normalizeOzLabel("4oz Glass Jar"),
      "4 oz Glass Jar",
      "normalizeOzLabel tidies embedded ounce label"
    );
    assert.strictEqual(
      cmsLabels.normalizeOzLabel("0.5oz"),
      "0.5 oz",
      "normalizeOzLabel tidies decimal ounce label"
    );
    assert.strictEqual(
      cmsLabels.normalizeOzLabel("Preset $25"),
      "Preset $25",
      "normalizeOzLabel leaves non-ounce labels unchanged"
    );

    const rawProduct = {
      name: "Heal Salve",
      variants: {
        label: "Size",
        options: [
          { label: "2oz", priceDelta: 0 },
          { label: "4  OZ Glass Jar", priceDelta: 8 }
        ]
      }
    };
    const normProduct = cmsLabels.normalizeOzLabelsInValue(rawProduct);
    assert.strictEqual(
      normProduct.variants.options[0].label,
      "2 oz",
      "normalizeOzLabelsInValue normalizes variants.options[0].label"
    );
    assert.strictEqual(
      normProduct.variants.options[1].label,
      "4 oz Glass Jar",
      "normalizeOzLabelsInValue normalizes variants.options[1].label"
    );
    assert.strictEqual(
      cmsLabels.normalizeOzLabelsInValue(normProduct),
      normProduct,
      "normalizeOzLabelsInValue returns the original reference when already canonical"
    );

    const rawStore = {
      volumePricing: [
        {
          id: "salve-deal",
          name: "Salves",
          qualifyingVariant: "2oz",
          minQuantity: 2,
          unitPrice: 15
        }
      ]
    };
    const normStore = cmsLabels.normalizeOzLabelsInValue(rawStore);
    assert.strictEqual(
      normStore.volumePricing[0].qualifyingVariant,
      "2 oz",
      "normalizeOzLabelsInValue normalizes volumePricing[*].qualifyingVariant"
    );

    const preSaveNorm = cmsLabels.handlePreSaveNormalizeDecimals({
      entry: {
        data: {
          price: ".50",
          variants: { label: "Size", options: [{ label: "2oz", priceDelta: 0 }] }
        }
      }
    });
    assert.strictEqual(
      preSaveNorm.variants.options[0].label,
      "2 oz",
      "handlePreSaveNormalizeDecimals auto-tidies '2oz' to '2 oz'"
    );

    // CMS.registerValidator() wiring and dot-path error mapping
    let registeredValidator = null;
    const okReg = cmsLabels.registerCmsFieldValidator({
      registerValidator: (cfg) => {
        registeredValidator = cfg;
      }
    });
    assert.strictEqual(
      okReg,
      true,
      "registerCmsFieldValidator registers via CMS.registerValidator"
    );
    assert(
      registeredValidator && typeof registeredValidator.validate === "function",
      "registerCmsFieldValidator passes a validate function"
    );

    const formatted = cmsLabels.formatValidatorFieldErrors([
      {
        fieldPath: "variants.options[0].priceDelta",
        message: "Missing base option.",
        fix: "Set one option to 0."
      },
      {
        fieldPath: "price",
        message: "Must be positive.",
        fix: ""
      },
      {
        fieldPath: "copy",
        message: "No prescription.",
        fix: ""
      },
      {
        fieldPath: "ingredientsLabel",
        message: "Must be text.",
        fix: ""
      },
      {
        fieldPath: "questions.0.options.0.concerns",
        message: "Unknown concern.",
        fix: ""
      }
    ]);
    assert.deepStrictEqual(
      formatted,
      {
        "variants.options.0.priceDelta": ["Missing base option. Set one option to 0."],
        price: ["Must be positive."],
        "": ["No prescription.", "Must be text.", "Unknown concern."]
      },
      "formatValidatorFieldErrors converts bracket indices to dot keyPaths and maps non-schema fallbacks to ''"
    );

    // Typing "2oz" on a valid product must not fail inline CMS.registerValidator (preSave auto-tidies it)
    const validWith2oz = await cmsLabels.handleCmsValidator({
      collection: "products",
      slug: "test-salve",
      context: {},
      data: {
        id: "test-salve",
        name: "Test Salve",
        category: "salves",
        price: 16,
        blurb: "Warm botanical salve.",
        image: "/assets/img/logo.png",
        ingredients: ["Shea butter"],
        variants: { name: "Size", options: [{ label: "2oz", priceDelta: 0 }] }
      }
    });
    assert.strictEqual(
      validWith2oz,
      undefined,
      "handleCmsValidator allows '2oz' since preSave auto-tidies it to '2 oz'"
    );

    // Cart-breaking pipe character in variant label still surfaces inline on variants.options.0.label
    const invalidPipeVariant = await cmsLabels.handleCmsValidator({
      collection: "products",
      slug: "test-salve",
      context: {},
      data: {
        id: "test-salve",
        name: "Test Salve",
        category: "salves",
        price: 16,
        blurb: "Warm botanical salve.",
        image: "/assets/img/logo.png",
        ingredients: ["Shea butter"],
        variants: { name: "Size", options: [{ label: "2 oz | promo", priceDelta: 0 }] }
      }
    });
    assert(
      invalidPipeVariant &&
        Array.isArray(invalidPipeVariant["variants.options.0.label"]) &&
        invalidPipeVariant["variants.options.0.label"].length > 0,
      "handleCmsValidator reports inline error on 'variants.options.0.label' for forbidden pipe character"
    );

    // Genuine error (price <= 0) must surface inline on the 'price' keyPath
    const invalidPrice = await cmsLabels.handleCmsValidator({
      collection: "products",
      slug: "test-salve",
      context: {},
      data: {
        id: "test-salve",
        name: "Test Salve",
        category: "salves",
        price: 0,
        blurb: "Warm botanical salve.",
        image: "/assets/img/logo.png",
        ingredients: ["Shea butter"]
      }
    });
    assert(
      invalidPrice && Array.isArray(invalidPrice.price) && invalidPrice.price.length > 0,
      "handleCmsValidator reports inline error on 'price' keyPath for non-positive price"
    );

    // Existing product (slug present) catches pairs-with-self inline even when data.id is omitted
    const existingProductPairsSelf = await cmsLabels.handleCmsValidator({
      collection: "products",
      isNew: false,
      slug: "new-salve",
      context: {
        productsById: { "new-salve": { id: "new-salve", name: "New Salve" } }
      },
      data: {
        name: "New Salve",
        category: "salves",
        price: 16,
        blurb: "Warm botanical salve.",
        image: "/assets/img/logo.png",
        ingredients: ["Shea butter"],
        pairsWith: ["new-salve"]
      }
    });
    assert(
      existingProductPairsSelf &&
        Array.isArray(existingProductPairsSelf["pairsWith.0"]) &&
        existingProductPairsSelf["pairsWith.0"].length > 0,
      "handleCmsValidator uses slug on existing product so pairs-with-self reports inline on 'pairsWith.0'"
    );

    // New/duplicated product whose name slugifies to an ALREADY-EXISTING product ID must NOT
    // adopt that existing ID (which would bypass SERP/SKU checks or falsely trigger pairs-with-self)
    const dupCollidingName = await cmsLabels.handleCmsValidator({
      collection: "products",
      isNew: true,
      slug: "",
      context: {
        products: [
          {
            id: "new-salve",
            name: "New Salve",
            blurb: "Warm botanical salve.",
            squareSkus: ["SKU-EXISTING"]
          }
        ],
        productsById: {
          "new-salve": {
            id: "new-salve",
            name: "New Salve",
            blurb: "Warm botanical salve."
          }
        }
      },
      data: {
        id: "new-salve",
        name: "New Salve",
        category: "salves",
        price: 16,
        blurb: "Warm botanical salve.",
        image: "/assets/img/logo.png",
        ingredients: ["Shea butter"],
        pairsWith: ["new-salve"],
        squareSkus: ["SKU-EXISTING"]
      }
    });
    assert(
      dupCollidingName && !dupCollidingName["pairsWith.0"],
      "handleCmsValidator does not falsely reject pairing a new colliding-name draft with the existing product"
    );
    assert(
      dupCollidingName &&
        Array.isArray(dupCollidingName["squareSkus.0"]) &&
        dupCollidingName["squareSkus.0"].length > 0,
      "handleCmsValidator still catches colliding Square SKU when new draft name matches an existing product ID"
    );
    assert(
      dupCollidingName &&
        Array.isArray(dupCollidingName.blurb) &&
        dupCollidingName.blurb.length > 0,
      "handleCmsValidator still catches duplicate SERP blurb when new draft name matches an existing product ID"
    );

    // square-sku-matches-id checks against OTHER product/bundle IDs (never self)
    const newProductSkuClash = await cmsLabels.handleCmsValidator({
      collection: "products",
      context: {
        products: [{ id: "other-salve", name: "Other Salve" }],
        productsById: { "other-salve": { id: "other-salve", name: "Other Salve" } }
      },
      data: {
        name: "New Salve",
        category: "salves",
        price: 16,
        blurb: "Warm botanical salve.",
        image: "/assets/img/logo.png",
        ingredients: ["Shea butter"],
        squareSkus: ["other-salve"]
      }
    });
    assert(
      newProductSkuClash &&
        Array.isArray(newProductSkuClash["squareSkus.0"]) &&
        newProductSkuClash["squareSkus.0"].length > 0,
      "handleCmsValidator reports inline square-sku-matches-id error on 'squareSkus.0' when matching another product ID"
    );

    const existingProductOwnSku = await cmsLabels.handleCmsValidator({
      collection: "products",
      isNew: false,
      slug: "new-salve",
      context: {
        products: [{ id: "new-salve", name: "New Salve" }],
        productsById: { "new-salve": { id: "new-salve", name: "New Salve" } }
      },
      data: {
        name: "New Salve",
        category: "salves",
        price: 16,
        blurb: "Warm botanical salve.",
        image: "/assets/img/logo.png",
        ingredients: ["Shea butter"],
        squareSkus: ["new-salve"]
      }
    });
    assert.strictEqual(
      existingProductOwnSku,
      undefined,
      "handleCmsValidator uses slug on existing product so its own id in squareSkus does not trigger square-sku-matches-id"
    );

    // Duplicated product (isNew: true, slug: "", copied source id) derives id from its new name
    // so it can pair with its source product without triggering false self-pairing
    const sourceSleepSalve = {
      id: "sleep-salve",
      name: "Sleep Salve",
      blurb: "Soothing lavender and chamomile bedtime salve.",
      squareSkus: ["SLEEP-2OZ"]
    };
    const duplicateProductContext = {
      products: [sourceSleepSalve],
      productsById: { "sleep-salve": sourceSleepSalve },
      reviewedProductIds: { "sleep-salve": true }
    };
    const duplicatedPairsWithSource = await cmsLabels.handleCmsValidator({
      collection: "products",
      isNew: true,
      slug: "",
      context: duplicateProductContext,
      data: {
        id: "sleep-salve",
        name: "Sleep Salve Deluxe",
        category: "salves",
        price: 18,
        blurb: "Rich nighttime botanical salve with extra magnesium.",
        image: "/assets/img/logo.png",
        ingredients: ["Shea butter"],
        pairsWith: ["sleep-salve"]
      }
    });
    assert.strictEqual(
      duplicatedPairsWithSource,
      undefined,
      "handleCmsValidator derives id from name for duplicated products so pairing with the source product is allowed"
    );

    // Duplicated product keeping copied blurb and squareSkus receives immediate inline duplicate errors
    const duplicatedCopiedFields = await cmsLabels.handleCmsValidator({
      collection: "products",
      isNew: true,
      slug: "",
      context: duplicateProductContext,
      data: {
        id: "sleep-salve",
        name: "Sleep Salve Deluxe",
        category: "salves",
        price: 18,
        blurb: "Soothing lavender and chamomile bedtime salve.",
        image: "/assets/img/logo.png",
        ingredients: ["Shea butter"],
        squareSkus: ["SLEEP-2OZ"]
      }
    });
    assert(
      duplicatedCopiedFields &&
        Array.isArray(duplicatedCopiedFields.blurb) &&
        duplicatedCopiedFields.blurb.length > 0,
      "handleCmsValidator flags copied blurb on a duplicated product inline"
    );
    assert(
      duplicatedCopiedFields &&
        Array.isArray(duplicatedCopiedFields["squareSkus.0"]) &&
        duplicatedCopiedFields["squareSkus.0"].length > 0,
      "handleCmsValidator flags copied squareSkus on a duplicated product inline"
    );

    // Duplicated product with blank or symbol-only name clears copied source id so stale id does not leak
    for (const badName of ["", "   ", "!!!"]) {
      const duplicatedBadName = await cmsLabels.handleCmsValidator({
        collection: "products",
        isNew: true,
        slug: "",
        context: duplicateProductContext,
        data: {
          id: "sleep-salve",
          name: badName,
          category: "salves",
          price: 18,
          blurb: "Soothing lavender and chamomile bedtime salve.",
          image: "/assets/img/logo.png",
          ingredients: ["Shea butter"],
          pairsWith: ["sleep-salve"],
          squareSkus: ["SLEEP-2OZ"],
          rating: 5
        }
      });
      assert(
        duplicatedBadName && !duplicatedBadName["pairsWith.0"],
        `handleCmsValidator clears copied id for duplicated product with name ${JSON.stringify(badName)} so pairsWith source is not falsely rejected as self`
      );
      assert(
        duplicatedBadName &&
          Array.isArray(duplicatedBadName.blurb) &&
          duplicatedBadName.blurb.length > 0,
        `handleCmsValidator still flags copied blurb for duplicated product with name ${JSON.stringify(badName)}`
      );
      assert(
        duplicatedBadName &&
          Array.isArray(duplicatedBadName["squareSkus.0"]) &&
          duplicatedBadName["squareSkus.0"].length > 0,
        `handleCmsValidator still flags copied squareSkus for duplicated product with name ${JSON.stringify(badName)}`
      );
      assert(
        duplicatedBadName &&
          Array.isArray(duplicatedBadName.rating) &&
          duplicatedBadName.rating.length > 0,
        `handleCmsValidator does not inherit source reviews for duplicated product with name ${JSON.stringify(badName)}`
      );
    }

    // Renamed existing product (isNew: false) keeps its existing id rather than deriving from the new name
    const renamedExistingSelfPair = await cmsLabels.handleCmsValidator({
      collection: "products",
      isNew: false,
      slug: "sleep-salve",
      context: duplicateProductContext,
      data: {
        id: "sleep-salve",
        name: "Sleep Salve Classic",
        category: "salves",
        price: 18,
        blurb: "Soothing lavender and chamomile bedtime salve.",
        image: "/assets/img/logo.png",
        ingredients: ["Shea butter"],
        pairsWith: ["sleep-salve"],
        squareSkus: ["SLEEP-2OZ"]
      }
    });
    assert(
      renamedExistingSelfPair &&
        Array.isArray(renamedExistingSelfPair["pairsWith.0"]) &&
        renamedExistingSelfPair["pairsWith.0"].length > 0,
      "handleCmsValidator preserves existing id on renamed existing product (isNew: false) so self-pairing is still caught"
    );
    assert(
      !renamedExistingSelfPair.blurb && !renamedExistingSelfPair["squareSkus.0"],
      "handleCmsValidator preserves existing id on renamed existing product (isNew: false) so its own blurb and squareSkus do not self-conflict"
    );

    // Aborted signal exits immediately without validating or fetching
    const savedFetch12 = global.fetch;
    try {
      cmsLabels.resetValidationContextCache();
      let fetchCalls = 0;
      global.fetch = async (url) => {
        fetchCalls++;
        if (url === "/assets/data/products.json") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              products: [{ id: "existing-salve", name: "Existing Salve", squareSkus: ["DUP-SKU"] }]
            })
          };
        }
        if (url === "/assets/data/catalog-config.json") {
          return {
            ok: true,
            status: 200,
            json: async () => ({ categories: [{ id: "salves", label: "Salves" }], concerns: [] })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      };

      const abortedResult = await cmsLabels.handleCmsValidator({
        collection: "products",
        slug: "test-salve",
        signal: { aborted: true },
        data: { name: "Test Salve", price: 0 }
      });
      assert.strictEqual(
        abortedResult,
        undefined,
        "handleCmsValidator returns undefined immediately when signal.aborted is true"
      );
      assert.strictEqual(
        fetchCalls,
        0,
        "handleCmsValidator does not fetch validation context when signal.aborted is true"
      );

      // Cold-cache path awaits loadValidationContext() so cross-entry rules fire inline
      const coldCacheError = await cmsLabels.handleCmsValidator({
        collection: "products",
        slug: "other-salve",
        data: {
          id: "other-salve",
          name: "Other Salve",
          category: "salves",
          price: 16,
          blurb: "Warm botanical salve.",
          image: "/assets/img/logo.png",
          ingredients: ["Shea butter"],
          squareSkus: ["DUP-SKU"]
        }
      });
      assert(fetchCalls > 0, "handleCmsValidator fetches cross-entry context when cache is cold");
      assert(
        coldCacheError &&
          Array.isArray(coldCacheError["squareSkus.0"]) &&
          coldCacheError["squareSkus.0"].length > 0,
        "handleCmsValidator awaits cold-cache context and reports duplicate Square SKU inline"
      );
    } finally {
      cmsLabels.resetValidationContextCache();
      global.fetch = savedFetch12;
    }

    // Administration route view state and tooltip coverage
    assert.strictEqual(
      cmsLabels.resolveCmsViewState("#/admin"),
      "tab-bar",
      "resolveCmsViewState('#/admin') must resolve to 'tab-bar'"
    );
    assert.strictEqual(
      cmsLabels.resolveCmsViewState("#/admin/site"),
      "tab-bar",
      "resolveCmsViewState('#/admin/site') must resolve to 'tab-bar'"
    );
    assert.strictEqual(
      cmsLabels.TOOLTIP_BY_LABEL.Administration,
      "Rarely touched settings like Social Feed Backup.",
      "TOOLTIP_BY_LABEL must define the tooltip for 'Administration'"
    );

    // Config assertions for Sveltia 5.26.2 publish_mode, theme, pagination, admin: true singletons, and schema hygiene
    const freshConfig = yaml.load(fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8"));
    assert(
      freshConfig.publish_mode &&
        freshConfig.publish_mode.type === "editorial_workflow" &&
        freshConfig.publish_mode.allow_incomplete_drafts === false,
      "admin/config.yml must set publish_mode.type='editorial_workflow' and allow_incomplete_drafts=false"
    );
    assert(
      freshConfig.theme &&
        freshConfig.theme.colors &&
        freshConfig.theme.colors.accent &&
        freshConfig.theme.colors.accent.light === "#7f4a13" &&
        freshConfig.theme.colors.accent.dark === "#d69b5c" &&
        freshConfig.theme.fonts &&
        freshConfig.theme.fonts.body.includes("DM Sans") &&
        freshConfig.theme.fonts.heading.includes("Gloock"),
      "admin/config.yml configures Y'allternative brand theme colors and self-hosted fonts"
    );
    const prodsCol = freshConfig.collections.find((c) => c.name === "products");
    const journalCol = freshConfig.collections.find((c) => c.name === "journal");
    assert(
      prodsCol &&
        prodsCol.pagination &&
        prodsCol.pagination.per_page === 25 &&
        journalCol &&
        journalCol.pagination &&
        journalCol.pagination.per_page === 25,
      "products and journal collections enable pagination (per_page: 25)"
    );
    const adminSingletons = freshConfig.singletons
      .filter((s) => s && !s.divider && s.admin === true)
      .map((s) => s.name);
    assert.deepStrictEqual(
      adminSingletons,
      ["socialFeed"],
      "only Social Feed Backup sets admin: true to move under Administration -> Site Settings"
    );
    const everydaySingletons = freshConfig.singletons
      .filter((s) => s && !s.divider && s.admin !== true)
      .map((s) => s.name);
    assert.deepStrictEqual(
      everydaySingletons,
      ["storeConfig", "events", "reviews", "content", "quiz", "wholesale"],
      "Store Operations, Site Settings, Quiz, and Wholesale remain directly visible in the primary sidebar"
    );
    const storeConfigSingleton = freshConfig.singletons.find((s) => s && s.name === "storeConfig");
    const salesField = storeConfigSingleton.fields.find((f) => f && f.name === "sales");
    assert.strictEqual(
      salesField && salesField.required,
      false,
      "storeConfig.sales sets required: false so an empty sales list validates cleanly"
    );

    // Regression tests: Sveltia 5.26.2 Journal sidebar hiding, dynamic Shop & Pages tooltip, and docs
    const { hideJournalWhenOff } = cmsLabels;
    assert.strictEqual(
      typeof hideJournalWhenOff,
      "function",
      "cms-labels.js must export hideJournalWhenOff"
    );

    const makeMockRow = (label, hasOptionParent) => {
      const parent = hasOptionParent ? { style: { display: "" } } : null;
      return {
        style: { display: "" },
        getAttribute: (k) => (k === "data-label" ? label : null),
        closest: (sel) => (sel === ".option" ? parent : null),
        _parent: parent
      };
    };

    const treeJournalRow = makeMockRow("\u2068Journal\u2069", false);
    const treeProductsRow = makeMockRow("Products", false);
    const legacyJournalBtn = makeMockRow("Journal", true);
    const mockSidebarRoot = {
      querySelectorAll: (sel) => {
        assert(
          sel.includes('div[role="treeitem"][data-label]') &&
            sel.includes('button[role="option"][data-label]'),
          "hideJournalWhenOff must query both Sveltia 5.26.2 treeitem and legacy option selectors"
        );
        return [treeJournalRow, treeProductsRow, legacyJournalBtn];
      }
    };

    assert.strictEqual(
      hideJournalWhenOff(mockSidebarRoot, false),
      2,
      "hideJournalWhenOff must match both treeitem and legacy option Journal rows"
    );
    assert.strictEqual(
      treeJournalRow.style.display,
      "none",
      "Sveltia 5.26.2 div[role=treeitem][data-label=Journal] must be hidden when disabled"
    );
    assert.strictEqual(
      legacyJournalBtn._parent.style.display,
      "none",
      "Legacy button[role=option][data-label=Journal] wrapper must be hidden when disabled"
    );
    assert.strictEqual(
      treeProductsRow.style.display,
      "",
      "Non-Journal sidebar rows must stay visible when Journal is disabled"
    );

    hideJournalWhenOff(mockSidebarRoot, true);
    assert.strictEqual(
      treeJournalRow.style.display,
      "",
      "Sveltia 5.26.2 Journal row must be restored when Journal is enabled"
    );
    assert.strictEqual(
      legacyJournalBtn._parent.style.display,
      "",
      "Legacy Journal row wrapper must be restored when Journal is enabled"
    );

    assert(
      !cmsLabels.TOOLTIP_BY_LABEL["Shop & Pages"].includes("journal posts"),
      "Default TOOLTIP_BY_LABEL['Shop & Pages'] must omit 'journal posts'"
    );

    const shopAttrs = {};
    const shopBtn = {
      id: "",
      textContent: "Shop & Pages",
      getAttribute: (k) => (Object.hasOwn(shopAttrs, k) ? shopAttrs[k] : null),
      setAttribute: (k, v) => {
        shopAttrs[k] = String(v);
      }
    };
    const customShopAttrs = { title: "Custom Shop Tooltip" };
    const customShopBtn = {
      id: "",
      textContent: "Shop & Pages",
      getAttribute: (k) => (Object.hasOwn(customShopAttrs, k) ? customShopAttrs[k] : null),
      setAttribute: (k, v) => {
        customShopAttrs[k] = String(v);
      }
    };
    const shopScope = { querySelectorAll: () => [shopBtn, customShopBtn] };

    assert.strictEqual(
      applyHelpfulTooltips(shopScope, { journalEnabled: false }),
      1,
      "applyHelpfulTooltips must set Shop & Pages tooltip when Journal is off"
    );
    assert(
      !shopAttrs.title.includes("journal posts"),
      "Shop & Pages tooltip must omit 'journal posts' when Journal is off"
    );
    assert.strictEqual(
      applyHelpfulTooltips(shopScope, { journalEnabled: true }),
      1,
      "applyHelpfulTooltips must refresh previously applied Shop & Pages tooltip when Journal turns on"
    );
    assert(
      shopAttrs.title.includes("journal posts"),
      "Shop & Pages tooltip must include 'journal posts' when Journal is on"
    );
    assert.strictEqual(
      applyHelpfulTooltips(shopScope, { journalEnabled: false }),
      1,
      "applyHelpfulTooltips must refresh Shop & Pages tooltip back when Journal turns off"
    );
    assert(
      !shopAttrs.title.includes("journal posts"),
      "Shop & Pages tooltip must omit 'journal posts' again after turning Journal off"
    );
    assert.strictEqual(
      customShopAttrs.title,
      "Custom Shop Tooltip",
      "Custom non-managed Shop & Pages tooltip must remain untouched"
    );

    assert(
      helpHtml.includes("off by default") &&
        helpHtml.includes("Site · Show the Journal (blog)") &&
        !helpHtml.includes("enableJournal") &&
        !helpHtml.includes("content.json"),
      "admin/help.html must document Journal off-by-default switch without raw developer keys"
    );
    assert(
      editingGuide.includes(
        "`Site Settings` → `Switches & branding` → `Site · Show the Journal (blog)`"
      ) &&
        editingGuide.includes("off by default") &&
        !editingGuide.includes("enableJournal"),
      "docs/EDITING-GUIDE.md must document the exact Journal enablement path without raw keys"
    );

    console.log("✓ Sveltia 5.26.2 UX upgrades verified");
  }

  console.log(
    "--- 13. Testing Sveltia 5.26.2 DOM adapters (<bdi> breadcrumbs, icon tooltips, #/assets & portaled menus) ---"
  );
  {
    const {
      replaceJargonInText,
      renameJargon,
      applyHelpfulTooltips,
      extractVisibleControlText,
      rewriteSingletonBreadcrumbs,
      TOOLTIP_BY_LABEL
    } = cmsLabels;

    // 13a. Expanded Assets jargon replacements
    for (const [raw, expected] of [
      ["All Assets", "All Photos & Media"],
      ["Global Assets", "Global Photos & Media"],
      ["Upload New Assets", "Upload New Photos & Media"],
      ["Delete Selected Assets", "Delete Selected Photos & Media"],
      ["Create Entry or Assets", "Create Entry or Photos & Media"],
      ["Show Assets", "Show Photos & Media"],
      ["⁨All Assets⁩ Asset Folder", "All Photos & Media Folder"],
      ["⁨Global Assets⁩ Asset Folder", "Global Photos & Media Folder"]
    ]) {
      assert.strictEqual(
        replaceJargonInText(raw, { allowNav: false }),
        expected,
        `replaceJargonInText("${raw}") must rewrite to "${expected}"`
      );
    }

    // Helper to build realistic nested mock DOM nodes (linked firstChild/nextSibling + childNodes)
    const linkChildren = (children) => {
      for (let i = 0; i < children.length; i++) {
        children[i].nextSibling = i + 1 < children.length ? children[i + 1] : null;
      }
      return children[0] || null;
    };
    const makeText = (text) => ({ nodeType: 3, textContent: text, nextSibling: null });
    const makeEl = ({ tagName = "DIV", attrs = {}, className = "", children = [], closest }) => {
      const attrMap = { ...attrs };
      const el = {
        nodeType: 1,
        tagName: tagName.toUpperCase(),
        id: attrMap.id || "",
        className,
        classList: {
          contains: (cls) => className.split(/\s+/).includes(cls)
        },
        childNodes: children,
        firstChild: linkChildren(children),
        nextSibling: null,
        get textContent() {
          return children.map((c) => c.textContent || "").join("");
        },
        getAttribute: (k) => (Object.hasOwn(attrMap, k) ? attrMap[k] : null),
        setAttribute: (k, v) => {
          attrMap[k] = String(v);
        },
        closest: closest || (() => null),
        _attrs: attrMap
      };
      return el;
    };

    // 13b. Singleton <bdi> breadcrumb in-place text-node mutation
    const filesTextNode = makeText("Files");
    const bdiFiles = makeEl({ tagName: "BDI", children: [filesTextNode] });
    const sepTextNode = makeText(" › ");
    const bdiSection = makeEl({ tagName: "BDI", children: [makeText("Site Settings")] });
    const breadcrumbSpan = makeEl({
      tagName: "SPAN",
      className: "sui truncated-text",
      children: [bdiFiles, sepTextNode, bdiSection],
      closest: (sel) => (sel === "h2" ? { tagName: "H2" } : null)
    });
    rewriteSingletonBreadcrumbs({
      querySelectorAll: (sel) => (sel === "span.truncated-text" ? [breadcrumbSpan] : [])
    });
    assert.strictEqual(
      filesTextNode.textContent,
      "Sections",
      "rewriteSingletonBreadcrumbs must mutate the existing text node inside <bdi> in place"
    );
    assert.strictEqual(
      bdiFiles.firstChild,
      filesTextNode,
      "Svelte <bdi> text node reference must stay intact after breadcrumb rewrite"
    );
    assert.strictEqual(
      breadcrumbSpan.textContent,
      "Sections › Site Settings",
      "Singleton breadcrumb must read 'Sections › Site Settings'"
    );

    // 13c. applyHelpfulTooltips with icon spans, aria-label overrides, menuitemcheckbox, and route-aware Create New Entry
    const viewLiveBtn = makeEl({
      tagName: "BUTTON",
      attrs: { role: "button" },
      children: [
        makeEl({
          tagName: "SPAN",
          className: "label",
          children: [makeText("View on Live Site")]
        }),
        makeEl({
          tagName: "SPAN",
          className: "sui icon material-symbols-outlined",
          attrs: { "aria-hidden": "true" },
          children: [makeText("open_in_new")]
        })
      ]
    });
    assert.strictEqual(
      extractVisibleControlText(viewLiveBtn),
      "View on Live Site",
      "extractVisibleControlText must strip aria-hidden Material Symbols icon spans"
    );

    const sideBySideItem = makeEl({
      tagName: "BUTTON",
      attrs: { role: "menuitemcheckbox" },
      children: [
        makeEl({
          tagName: "DIV",
          className: "content label",
          children: [makeText("Show Side-by-Side Preview")]
        }),
        makeEl({
          tagName: "SPAN",
          className: "sui icon material-symbols-outlined",
          attrs: { "aria-hidden": "true" },
          children: [makeText("check")]
        })
      ]
    });

    const duplicateItem = makeEl({
      tagName: "BUTTON",
      attrs: { role: "menuitem", "aria-label": "Duplicate Entry" },
      children: [
        makeEl({
          tagName: "DIV",
          className: "content label",
          children: [makeText("Duplicate")]
        })
      ]
    });

    const newEntryBtn = makeEl({
      tagName: "BUTTON",
      attrs: { role: "button", "aria-label": "Create New Entry" },
      children: [
        makeEl({
          tagName: "SPAN",
          className: "sui icon material-symbols-outlined",
          attrs: { "aria-hidden": "true" },
          children: [makeText("edit")]
        }),
        makeEl({
          tagName: "SPAN",
          className: "label",
          children: [makeText("New")]
        })
      ]
    });

    const customDuplicateItem = makeEl({
      tagName: "BUTTON",
      attrs: {
        role: "menuitem",
        "aria-label": "Duplicate Entry",
        title: "Custom duplicate hint"
      },
      children: [makeText("Duplicate")]
    });

    let queriedTooltipSelector = "";
    const tooltipScope = {
      querySelectorAll(sel) {
        queriedTooltipSelector = sel;
        return [viewLiveBtn, sideBySideItem, duplicateItem, newEntryBtn, customDuplicateItem];
      }
    };

    const appliedProducts = applyHelpfulTooltips(tooltipScope, {
      hash: "#/collections/products"
    });
    assert(
      queriedTooltipSelector.includes('[role="menuitemcheckbox"]'),
      'applyHelpfulTooltips must query [role="menuitemcheckbox"]'
    );
    assert.strictEqual(
      appliedProducts,
      4,
      "applyHelpfulTooltips must apply tooltips to all 4 Sveltia 5.26.2 controls without touching custom title"
    );
    assert.strictEqual(viewLiveBtn.getAttribute("title"), TOOLTIP_BY_LABEL["View on Live Site"]);
    assert.strictEqual(
      sideBySideItem.getAttribute("title"),
      TOOLTIP_BY_LABEL["Show Side-by-Side Preview"]
    );
    assert.strictEqual(duplicateItem.getAttribute("title"), TOOLTIP_BY_LABEL.Duplicate);
    assert.strictEqual(newEntryBtn.getAttribute("title"), TOOLTIP_BY_LABEL["New Product"]);
    assert.strictEqual(
      customDuplicateItem.getAttribute("title"),
      "Custom duplicate hint",
      "Custom non-generic tooltip must not be overwritten"
    );

    // Switching route to #/collections/journal must refresh Create New Entry tooltip to New Post
    const appliedJournal = applyHelpfulTooltips(tooltipScope, {
      hash: "#/collections/journal"
    });
    assert.strictEqual(
      appliedJournal,
      1,
      "Switching from products to journal must update Create New Entry tooltip"
    );
    assert.strictEqual(newEntryBtn.getAttribute("title"), TOOLTIP_BY_LABEL["New Post"]);

    // 13d. renameJargon() for #/assets, portaled + menu, and user-copy preservation
    const plusButton = makeEl({
      tagName: "BUTTON",
      attrs: { role: "button", "aria-label": "Create Entry or Assets" },
      closest: (sel) => (sel.includes('[role="toolbar"]') ? {} : null)
    });
    const portaledMenu = makeEl({
      tagName: "DIV",
      attrs: { role: "menu", "aria-label": "Create Entry or Assets" },
      closest: (sel) => (sel.includes('[role="menu"]') ? {} : null)
    });
    const portaledAssetsText = makeText("Assets");
    const portaledMenuItemLabel = makeEl({
      tagName: "DIV",
      className: "content label",
      children: [portaledAssetsText],
      closest: (sel) =>
        sel.includes('[role="menu"]') || sel.includes('[role="menuitem"]') ? {} : null
    });
    const mediaToggleBtn = makeEl({
      tagName: "BUTTON",
      attrs: { role: "button", "aria-label": "Show Assets" },
      closest: (sel) => (sel.includes('[role="toolbar"]') ? {} : null)
    });
    const assetsNav = makeEl({
      tagName: "NAV",
      attrs: { "aria-label": "Assets" },
      closest: (sel) => (sel.includes("nav") ? {} : null)
    });
    const assetsHeadingText = makeText("All Assets");
    const assetsHeadingBdi = makeEl({
      tagName: "BDI",
      children: [assetsHeadingText],
      closest: (sel) => (sel.includes("h2") ? {} : null)
    });
    const assetsGrid = makeEl({
      tagName: "DIV",
      attrs: { role: "grid", "aria-label": "Assets" },
      children: [makeText("Assets")]
    });
    const userCopyText = makeText("Assets");
    const userTextboxLabel = makeEl({
      tagName: "SPAN",
      className: "label",
      children: [userCopyText],
      closest: (sel) => (sel.includes('[role="textbox"]') ? {} : null)
    });

    const savedDoc13 = global.document;
    let queriedJargonSelector = "";
    try {
      global.document = {
        querySelectorAll(sel) {
          queriedJargonSelector = sel;
          return [
            plusButton,
            portaledMenu,
            portaledMenuItemLabel,
            mediaToggleBtn,
            assetsNav,
            assetsHeadingBdi,
            assetsGrid,
            userTextboxLabel
          ];
        }
      };
      renameJargon();
    } finally {
      global.document = savedDoc13;
    }

    assert(
      queriedJargonSelector.includes('[role="menu"]') &&
        queriedJargonSelector.includes('[role="menuitem"] .label') &&
        queriedJargonSelector.includes("h2 bdi"),
      'renameJargon() must query [role="menu"], [role="menuitem"] .label, and h2 bdi'
    );
    assert.strictEqual(
      plusButton.getAttribute("aria-label"),
      "Create Entry or Photos & Media",
      "+ button aria-label must replace Assets with Photos & Media"
    );
    assert.strictEqual(
      portaledMenu.getAttribute("aria-label"),
      "Create Entry or Photos & Media",
      "Portaled + menu aria-label must replace Assets with Photos & Media"
    );
    assert.strictEqual(
      portaledAssetsText.textContent,
      "Photos & Media",
      "Portaled + menuitem label must replace Assets with Photos & Media"
    );
    assert.strictEqual(
      mediaToggleBtn.getAttribute("aria-label"),
      "Show Photos & Media",
      "Collection media toggle aria-label must replace Show Assets with Show Photos & Media"
    );
    assert.strictEqual(
      assetsNav.getAttribute("aria-label"),
      "Photos & Media",
      "Assets sidebar nav aria-label must be rewritten to Photos & Media"
    );
    assert.strictEqual(
      assetsHeadingText.textContent,
      "All Photos & Media",
      "#/assets h2 > bdi heading must rewrite All Assets to All Photos & Media"
    );
    assert.strictEqual(
      assetsGrid.getAttribute("aria-label"),
      "Photos & Media",
      "#/assets grid aria-label must be rewritten to Photos & Media"
    );
    assert.strictEqual(
      assetsGrid.firstChild.textContent,
      "Assets",
      "Grid container text nodes must not be mutated by aria-only grid rewrite"
    );
    assert.strictEqual(
      userCopyText.textContent,
      "Assets",
      "User-authored copy inside [role=textbox] must remain untouched"
    );

    console.log("✓ Sveltia 5.26.2 DOM adapters verified");
  }

  console.log("==================================================");
  console.log("CMS Labels & Category Resolution: All tests passed.");
  console.log("==================================================");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
