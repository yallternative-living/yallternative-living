#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for assets/js/welcome-modal.js.
 * Covers lazy dialog creation, copy hydration from YL_CONTENT, open/close
 * focus management via YL_A11y, Tab focus trapping, Escape handling,
 * honeypot guard, and submission delegation to newsletter-signup.js.
 *
 * Run: node scripts/welcome-modal.test.js
 */

const fs = require("fs");
const path = require("path");
const { Window } = require("happy-dom");

const ROOT = path.resolve(__dirname, "..");
const A11Y_SRC = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"), "utf8");
const A11Y_MODAL_SRC = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-modal.js"), "utf8");
const MODAL_SRC = fs.readFileSync(path.join(ROOT, "assets/js/welcome-modal.js"), "utf8");

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${msg}`);
  }
}

function createEnv() {
  const win = new Window({ url: "https://yallternativeliving.com/shop.html" });
  const doc = win.document;
  doc.body.innerHTML =
    '<main><button type="button" id="openerBtn" data-welcome-trigger="pill">Get 10% Off</button></main>';
  win.YL_CONTENT = {
    site: {
      newsletterTitle: "Get 10% Off Your First Order",
      newsletterSubtext: "Drop your email for a welcome code, plus new batch alerts."
    }
  };

  // Patch showModal/close on HTMLDialogElement if happy-dom lacks them
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = function (tag) {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === "dialog") {
      if (typeof el.showModal !== "function") {
        el.showModal = function () {
          this.open = true;
          this.setAttribute("open", "");
        };
      }
      if (typeof el.close !== "function") {
        el.close = function () {
          this.open = false;
          this.removeAttribute("open");
        };
      }
    }
    return el;
  };

  // Evaluate YL_A11y and YL_WELCOME_MODAL in the happy-dom window
  const origWindow = global.window;
  const origDocument = global.document;
  global.window = win;
  global.document = doc;
  try {
    new Function("window", "document", A11Y_SRC)(win, doc);
    new Function("window", "document", A11Y_MODAL_SRC)(win, doc);
    new Function("window", "document", MODAL_SRC)(win, doc);
  } finally {
    global.window = origWindow;
    global.document = origDocument;
  }

  return { win, doc };
}

console.log("=== Welcome Modal Unit Tests ===");

const { win, doc } = createEnv();
const origWindow = global.window;
const origDocument = global.document;
global.window = win;
global.document = doc;

try {
  let submittedArgs = null;
  let subscribed = false;

  const modal = win.YL_WELCOME_MODAL({
    byId: (id) => doc.getElementById(id),
    submitNewsletterForm: (form, hp) => {
      submittedArgs = { form, hp };
    },
    isNewsletterSubscribed: () => subscribed
  });

  const opener = doc.getElementById("openerBtn");
  opener.focus();

  // 1. Open creates dialog, hydrates copy, opens modal, and focuses email input
  modal.open(opener);
  const dialog = doc.getElementById("yl-welcome-modal");
  assert(dialog !== null, "open() lazily creates #yl-welcome-modal dialog");
  assert(dialog.hasAttribute("open"), "open() opens the dialog");
  assert(
    doc.getElementById("yl-welcome-modal-title").textContent === "Get 10% Off Your First Order",
    "dialog heading uses site.newsletterTitle"
  );
  assert(
    dialog.querySelector(".yl-welcome-modal-sub").textContent.includes("welcome code"),
    "dialog subtext uses site.newsletterSubtext"
  );
  assert(
    doc.activeElement && doc.activeElement.id === "yl-welcome-email",
    "open() moves focus to #yl-welcome-email"
  );

  // 2. Honeypot populated blocks submission
  const form = dialog.querySelector(".yl-welcome-modal-form");
  const emailInput = doc.getElementById("yl-welcome-email");
  const hpInput = doc.getElementById("yl-welcome-website");
  emailInput.value = "bot@example.com";
  hpInput.value = "https://spam.example";
  form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  assert(submittedArgs === null, "honeypot field blocks form submission");

  // 3. Valid submit delegates to submitNewsletterForm with form and hp
  hpInput.value = "";
  emailInput.value = "friend@example.com";
  form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  assert(
    submittedArgs !== null && submittedArgs.form === form && submittedArgs.hp === hpInput,
    "submit delegates form and honeypot input to submitNewsletterForm"
  );

  // 4. Tab focus trap wraps from last focusable back to first
  const closeBtn = doc.getElementById("yl-welcome-modal-close");
  const submitBtn = dialog.querySelector(".yl-welcome-submit");
  submitBtn.focus();
  const tabEvt = new win.KeyboardEvent("keydown", {
    key: "Tab",
    bubbles: true,
    cancelable: true
  });
  dialog.dispatchEvent(tabEvt);
  assert(
    doc.activeElement === closeBtn,
    "Tab from last focusable element wraps back to close button"
  );

  // 5. Escape closes dialog and restores focus to opener
  const escEvt = new win.KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true
  });
  dialog.dispatchEvent(escEvt);
  assert(!dialog.hasAttribute("open"), "Escape closes #yl-welcome-modal");
  assert(doc.activeElement === opener, "Escape restores focus to opener element");

  // 6. Subscribed state shows confirmation and hides form on reopen
  subscribed = true;
  modal.open(opener);
  assert(
    dialog.querySelector(".yl-welcome-modal-body").classList.contains("is-subscribed"),
    "reopening when subscribed adds .is-subscribed state"
  );
  closeBtn.click();
  assert(!dialog.hasAttribute("open"), "close button closes #yl-welcome-modal");
  assert(doc.activeElement === opener, "close button restores focus to opener");
} finally {
  global.window = origWindow;
  global.document = origDocument;
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
