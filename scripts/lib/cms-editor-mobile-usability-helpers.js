/**
 * @fileoverview Browser regression test for Sveltia CMS 5.26.2 mobile typography
 * (>= 16px inputs to prevent iOS Safari auto-zoom) and 44x44px touch targets
 * across editor controls, collections/assets search views, and live previews.
 *
 * Auto-discovered by scripts/run-integration-tests.js via the *.browser.test.js
 * naming contract.
 */

const { launchBrowser } = require("./puppeteer-launch.js");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { createStaticServer, listenLoopback } = require("../serve.js");
const { readPackageSveltiaVersion } = require("./sveltia-pins.js");
const {
  CORS_HEADERS,
  buildMockTree,
  readAdminCsp,
  installGitHubMock
} = require("./cms-github-mock.js");
const { resolvePoolConcurrency, runWorkerPool } = require("./browser-test-pool.js");
const { waitForIntentionalCooldown } = require("./browser-readiness.js");

const ROOT_DIR = path.resolve(__dirname, "../..");
const SVELTIA_CMS_VERSION = readPackageSveltiaVersion(ROOT_DIR);
const CONCURRENCY = resolvePoolConcurrency({ ciDefault: 1, localDefault: 2, max: 2 });

const MOCK_REPO_FILES = [
  {
    repoPath: "assets/data/products/cleansing-spray.json",
    fixturePath: "scripts/fixtures/catalog/products/cleansing-spray.json"
  },
  {
    repoPath: "assets/data/journal/magnesium-salve-benefits.json",
    fixturePath: "scripts/fixtures/catalog/journal/magnesium-salve-benefits.json"
  },
  {
    repoPath: "assets/data/catalog-config.json",
    fixturePath: "scripts/fixtures/catalog/catalog-config.json"
  },
  {
    repoPath: "assets/data/events.json",
    fixturePath: "scripts/fixtures/catalog/events.json"
  },
  {
    repoPath: "assets/data/content.json",
    fixturePath: "scripts/fixtures/catalog/content.json"
  },
  {
    repoPath: "assets/data/quiz.json",
    fixturePath: "scripts/fixtures/catalog/quiz.json"
  },
  {
    repoPath: "assets/data/social-feed.json",
    fixturePath: "scripts/fixtures/catalog/social-feed.json"
  },
  {
    repoPath: "assets/img/logo.png",
    fixturePath: "assets/img/logo.png"
  }
];

const CONTENT_MOCK_FILE = MOCK_REPO_FILES.find((f) => f.fixturePath.endsWith("/content.json"));
const CONTENT_REPO_PATH = CONTENT_MOCK_FILE.repoPath;

function buildPaginatedMockTree(baseTree, totalProducts = 28) {
  const templatePath = path.join(
    ROOT_DIR,
    "scripts/fixtures/catalog/products/cleansing-spray.json"
  );
  const template = JSON.parse(fs.readFileSync(templatePath, "utf8"));
  const extraEntries = [];
  for (let i = 2; i <= totalProducts; i++) {
    const num = String(i).padStart(2, "0");
    const slug = `mock-product-${num}`;
    const doc = {
      ...template,
      id: slug,
      name: `Mock Product ${num}`
    };
    const text = JSON.stringify(doc, null, 2);
    const buf = Buffer.from(text, "utf8");
    const sha = crypto.createHash("sha1").update(buf).digest("hex");
    extraEntries.push({
      path: `assets/data/products/${slug}.json`,
      mode: "100644",
      type: "blob",
      sha,
      size: buf.length,
      text
    });
  }
  return [...baseTree, ...extraEntries];
}

const IPHONE_SE_PORTRAIT = {
  width: 320,
  height: 568,
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true
};

const MOTO_G5_PORTRAIT = {
  width: 360,
  height: 640,
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true
};

const MOTO_G5_LANDSCAPE = {
  width: 640,
  height: 360,
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true
};

const MOCK_FULFILLMENT_ORDERS = [
  {
    session_id: "cs_test_1001",
    payment_intent: "pi_test_1001",
    created: 1766244600000,
    email: "long.customer.email.address.for.testing@example-domain.com",
    customer_name: "Alexandria Montgomery-Smith",
    amount_total: 4800,
    currency: "usd",
    status: "processing",
    shipping_address: "123 Long Hollow Creek Road, Landrum, SC 29356",
    gift_note: "Happy holidays! Hope you love the salve.",
    line_items_json: JSON.stringify([
      {
        id: "cleansing-spray",
        name: "Appalachian Pine & Sage Cleansing Spray",
        variant: "4 oz",
        quantity: 2
      },
      {
        id: "magnesium-salve",
        name: "Magnesium Muscle & Sleep Salve",
        variant: "2 oz",
        quantity: 1
      }
    ])
  },
  {
    session_id: "cs_test_1002",
    payment_intent: "pi_test_1002",
    created: 1766158200000,
    email: "held.order@example.com",
    customer_name: "Jordan Lee",
    amount_total: 2400,
    currency: "usd",
    status: "processing",
    fulfillment_hold: 1,
    fulfillment_hold_reason: "Address verification requested before shipping.",
    change_request: {
      id: "cr_test_1002",
      request_type: "edit_address",
      note: "Updated apartment number to Apt 4B"
    },
    claims: [
      {
        id: "clm_test_1002",
        claim_type: "exchange",
        resolution: "replacement",
        status: "submitted",
        items: [
          {
            name: "Appalachian Pine & Wild Sage Cleansing Spray",
            variant: "4 oz Amber Glass Spray Bottle",
            quantity: 1,
            requestedVariant: "8 oz Refillable Aluminum Bottle (Extra-Long-Variant-Label-For-Wrap)"
          }
        ],
        notes:
          "Lid cracked in transit. Photo: https://example.com/claims/2026/very-long-unbroken-evidence-identifier-for-mobile-wrap-verification",
        photo_count: 1
      },
      {
        id: "clm_test_1002_resolved",
        claim_type: "missing_item",
        resolution: "replacement",
        status: "resolved",
        items: [
          {
            name: "Magnesium Muscle & Sleep Salve",
            variant: "2 oz Travel Tin",
            quantity: 2
          }
        ],
        notes: "Travel salve tin missing from parcel.",
        resolution_note:
          "Replacement shipped via https://tools.usps.com/go/TrackConfirmAction?tLabels=940011189922345678901234567890",
        photo_count: 0
      }
    ],
    shipping_address: "45 Mountain View Ave, Greenville, SC 29601",
    line_items_json: JSON.stringify([
      { id: "cleansing-spray", name: "Cleansing Spray", quantity: 1 }
    ])
  },
  {
    session_id: "cs_test_1003",
    payment_intent: "pi_test_1003",
    created: 1766071800000,
    email: "shipped@example.com",
    customer_name: "Taylor Brooks",
    amount_total: 2400,
    currency: "usd",
    status: "shipped",
    carrier: "USPS",
    tracking_number: "9400111899223456789012",
    tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223456789012",
    line_items_json: JSON.stringify([
      { id: "cleansing-spray", name: "Cleansing Spray", quantity: 1 }
    ])
  }
];

const MOCK_FULFILLMENT_INVENTORY = [
  {
    productId: "cleansing-spray",
    name: "Appalachian Pine & Sage Cleansing Spray",
    onHand: 4,
    reserved: 1,
    available: 3,
    restockWaiting: 4
  },
  {
    productId: "magnesium-salve",
    name: "Magnesium Muscle & Sleep Salve",
    onHand: 0,
    reserved: 0,
    available: 0,
    restockWaiting: 9
  },
  {
    productId: "whiskey-lip-balm",
    name: "Whiskey Honey Lip Balm",
    onHand: 20,
    reserved: 2,
    available: 18,
    restockWaiting: 0
  }
];

const MOCK_FULFILLMENT_QUESTIONS = [
  {
    id: "qa_test_1",
    productId: "magnesium-salve",
    askerName: "Morgan",
    status: "pending",
    question: "Is the lavender scent subtle enough for sensitive noses?",
    answer: ""
  },
  {
    id: "qa_test_2",
    productId: "cleansing-spray",
    askerName: "Case",
    status: "published",
    question: "Can I use this on linen pillowcases?",
    answer: "Yes — spritz lightly from about 12 inches away."
  },
  {
    id: "qa_test_3",
    productId: "whiskey-lip-balm",
    askerName: "Devon",
    status: "rejected",
    question: "Do you sell this in 5-gallon buckets?",
    answer: ""
  }
];

function handleFulfillmentApiRequest({ req, url, safeRespond }) {
  if (url.includes("/api/unfulfilled-orders")) {
    return safeRespond(req, {
      status: 200,
      headers: CORS_HEADERS,
      contentType: "application/json",
      body: JSON.stringify({
        orders: MOCK_FULFILLMENT_ORDERS.filter((o) => o.status !== "shipped")
      })
    });
  }
  if (url.includes("/api/fulfillment/orders")) {
    return safeRespond(req, {
      status: 200,
      headers: CORS_HEADERS,
      contentType: "application/json",
      body: JSON.stringify({ orders: MOCK_FULFILLMENT_ORDERS })
    });
  }
  if (url.includes("/api/fulfillment/claim")) {
    let payload = {};
    try {
      payload = JSON.parse(req.postData() || "{}");
    } catch {
      payload = {};
    }
    const existingClaim =
      MOCK_FULFILLMENT_ORDERS.flatMap((o) => o.claims || []).find((c) => c.id === payload.id) || {};
    return safeRespond(req, {
      status: 200,
      headers: CORS_HEADERS,
      contentType: "application/json",
      body: JSON.stringify({
        claim: {
          ...existingClaim,
          id: payload.id || existingClaim.id || "clm_test_1002",
          status: payload.status || "under_review",
          resolution_note: payload.resolution_note || existingClaim.resolution_note || ""
        }
      })
    });
  }
  if (url.includes("/api/fulfillment/inventory")) {
    return safeRespond(req, {
      status: 200,
      headers: CORS_HEADERS,
      contentType: "application/json",
      body: JSON.stringify({ inventory: MOCK_FULFILLMENT_INVENTORY })
    });
  }
  if (url.includes("/api/fulfillment/questions")) {
    return safeRespond(req, {
      status: 200,
      headers: CORS_HEADERS,
      contentType: "application/json",
      body: JSON.stringify({ questions: MOCK_FULFILLMENT_QUESTIONS })
    });
  }
  return false;
}

const GITHUB_MOCK_OPTIONS = {
  rootDir: ROOT_DIR,
  sveltiaVersion: SVELTIA_CMS_VERSION,
  beforeRequest: handleFulfillmentApiRequest
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TRANSIENT_EXECUTION_CONTEXT_RE =
  /Execution context was destroyed|Cannot find context with specified id/i;
const CLOSED_TARGET_RE =
  /Target closed|Session closed|Connection closed|Target\.detachedFromTarget/i;

function isTransientExecutionContextError(err) {
  const message = String(err && err.message ? err.message : err || "");
  if (!message || CLOSED_TARGET_RE.test(message)) return false;
  return TRANSIENT_EXECUTION_CONTEXT_RE.test(message);
}

async function withTransientEvalRetry(fn, { maxRetries = 2, retryDelayMs = 50 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isTransientExecutionContextError(err)) {
        throw err;
      }
      if (retryDelayMs > 0) {
        await waitForIntentionalCooldown(
          retryDelayMs,
          "brief pause for Sveltia route execution context to recreate before retrying evaluate"
        );
      }
    }
  }
}

async function waitForDoubleRaf(page) {
  await withTransientEvalRetry(() =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    )
  );
}

async function waitForAnimationsSettled(page, selector = null, timeoutMs = 1500) {
  await withTransientEvalRetry(() =>
    page.evaluate(
      async (targetSelector, maxWait) => {
        const deadline = performance.now() + maxWait;
        const collectFinite = () => {
          const seen = new Set();
          const addFrom = (target) => {
            if (!target || typeof target.getAnimations !== "function") return;
            for (const anim of target.getAnimations({ subtree: true })) {
              if (seen.has(anim)) continue;
              if (anim.playState === "finished" || anim.playState === "idle") continue;
              const timing =
                anim.effect && typeof anim.effect.getComputedTiming === "function"
                  ? anim.effect.getComputedTiming()
                  : null;
              if (timing && Number.isFinite(timing.iterations)) {
                seen.add(anim);
              }
            }
          };
          // Always include document-level animations so View Transitions (::view-transition*)
          // triggered by Sveltia route navigation are awaited before hit-tests or clicks.
          addFrom(document);
          if (targetSelector) {
            for (const root of document.querySelectorAll(targetSelector)) {
              addFrom(root);
            }
          }
          return Array.from(seen);
        };

        // Wait up to two passes so animations/view-transitions launched on the frame after mount settle.
        for (let pass = 0; pass < 2; pass++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const finiteRunning = collectFinite();
          if (finiteRunning.length === 0) {
            if (pass === 0) continue;
            break;
          }
          const remaining = deadline - performance.now();
          if (remaining <= 0) break;
          let timerId;
          await Promise.race([
            Promise.allSettled(finiteRunning.map((anim) => anim.finished)),
            new Promise((resolve) => {
              timerId = setTimeout(resolve, remaining);
            })
          ]);
          if (timerId !== undefined) clearTimeout(timerId);
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      },
      selector,
      timeoutMs
    )
  );
}

async function waitForIframeAnimationsSettled(page, iframeSelector = "iframe", timeoutMs = 1500) {
  await withTransientEvalRetry(() =>
    page.evaluate(
      async (frameSel, maxWait) => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const iframe = document.querySelector(frameSel);
        const doc = iframe && iframe.contentDocument;
        if (doc && typeof doc.getAnimations === "function") {
          const finiteRunning = doc.getAnimations({ subtree: true }).filter((anim) => {
            if (anim.playState === "finished" || anim.playState === "idle") return false;
            const timing =
              anim.effect && typeof anim.effect.getComputedTiming === "function"
                ? anim.effect.getComputedTiming()
                : null;
            return Boolean(timing && Number.isFinite(timing.iterations));
          });
          if (finiteRunning.length > 0) {
            let timerId;
            await Promise.race([
              Promise.allSettled(finiteRunning.map((anim) => anim.finished)),
              new Promise((resolve) => {
                timerId = setTimeout(resolve, maxWait);
              })
            ]);
            if (timerId !== undefined) clearTimeout(timerId);
          }
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      },
      iframeSelector,
      timeoutMs
    )
  );
}

async function waitForElementHidden(page, selector, timeout = 5000) {
  await withTransientEvalRetry(() =>
    page.waitForFunction(
      (sel) => {
        const els = Array.from(document.querySelectorAll(sel));
        return els.every((el) => {
          const r = el.getBoundingClientRect();
          return r.width === 0 || r.height === 0;
        });
      },
      { timeout },
      selector
    )
  );
  await waitForDoubleRaf(page);
}

async function navigateHash(page, hash) {
  await withTransientEvalRetry(() =>
    page.evaluate((targetHash) => {
      const normalized = targetHash.startsWith("#") ? targetHash : `#${targetHash}`;
      if (window.location.hash === normalized) {
        return new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve))
        );
      }
      return new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timerId);
          window.removeEventListener("hashchange", done);
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        };
        const timerId = setTimeout(done, 1000);
        window.addEventListener("hashchange", done, { once: true });
        window.location.hash = normalized;
      });
    }, hash)
  );
}

async function waitForVisibleInput(page, selector, timeout = 12000) {
  await withTransientEvalRetry(() =>
    page.waitForFunction(
      (sel) => {
        const els = Array.from(document.querySelectorAll(sel));
        return els.some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
      },
      { timeout },
      selector
    )
  );
}

async function auditControlFamilies(page, routeLabel) {
  return page.evaluate((currentRoute) => {
    const shell = document.querySelector(".app-shell");
    if (!shell) return { hasShell: false, route: currentRoute };

    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const listHeaderLabels = [
      "Reorder Item",
      "Move Up",
      "Move Down",
      "List Item Options",
      "Remove"
    ];
    const listHeaderSelector = listHeaderLabels
      .map((lbl) => `button[aria-label="${lbl}"]`)
      .join(", ");

    const listHeaderButtons = Array.from(shell.querySelectorAll(listHeaderSelector))
      .filter(visible)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { label: el.getAttribute("aria-label"), width: r.width, height: r.height };
      });

    const addButtons = Array.from(shell.querySelectorAll(".toolbar.bottom.add button"))
      .filter(visible)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { text: el.textContent.trim(), width: r.width, height: r.height };
      });

    const removeImageButtons = Array.from(
      shell.querySelectorAll('button[aria-label="Remove Image"]')
    )
      .filter(visible)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { label: el.getAttribute("aria-label"), width: r.width, height: r.height };
      });

    const todayButtons = Array.from(
      shell.querySelectorAll(
        '.field-wrapper button[data-label="Today"], input[type="date"] + button, input[type="datetime-local"] + button'
      )
    )
      .filter(visible)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { text: el.textContent.trim(), width: r.width, height: r.height };
      });

    const checkboxes = Array.from(shell.querySelectorAll('button[role="checkbox"]'))
      .filter(visible)
      .map((el) => {
        const r = el.getBoundingClientRect();
        const bef = window.getComputedStyle(el, "::before");
        return {
          width: r.width,
          height: r.height,
          indicatorWidth: parseFloat(bef.width) || 0,
          indicatorHeight: parseFloat(bef.height) || 0
        };
      });

    const radios = Array.from(shell.querySelectorAll('.sui.radio button[role="radio"]'))
      .filter(visible)
      .map((el) => {
        const r = el.getBoundingClientRect();
        const aft = window.getComputedStyle(el, "::after");
        return {
          width: r.width,
          height: r.height,
          indicatorWidth: parseFloat(aft.width) || 0,
          indicatorHeight: parseFloat(aft.height) || 0
        };
      });

    return {
      hasShell: true,
      route: currentRoute,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      listHeaderButtons,
      addButtons,
      removeImageButtons,
      todayButtons,
      checkboxes,
      radios
    };
  }, routeLabel);
}

async function verifyEditorScrollAndClaimsDismiss(page, label, isMobile) {
  // Sveltia CMS progressively renders fields as the scroll container moves down.
  // Step incrementally so short landscape viewports (e.g. 640x360) also intersect
  // mid-form fields (Expand/Collapse, Replace Image, etc.) on the way to Product ID.
  for (let step = 0; step < 40; step++) {
    const done = await page.evaluate(() => {
      const content = document.querySelector(".app-shell .content");
      if (!content) return false;
      const maxTop = Math.max(0, content.scrollHeight - content.clientHeight);
      if (content.scrollTop < maxTop - 2) {
        const delta = Math.max(360, Math.floor(content.clientHeight * 0.9));
        content.scrollTop = Math.min(maxTop, content.scrollTop + delta);
        return false;
      }
      return Boolean(document.querySelector('[data-key-path="id"] input'));
    });
    if (done) break;
    await sleep(80);
  }

  const scrollCheck = await page.evaluate(() => {
    const content = document.querySelector(".app-shell .content");
    const helpLink = document.getElementById("admin-help-link");
    const publishControl = document.getElementById("publish-now-control");
    const publishBtn = document.getElementById("publish-now-btn");
    const productIdInput =
      document.querySelector('[data-key-path="id"] input') ||
      Array.from(document.querySelectorAll('.app-shell section[role="group"]'))
        .find((sec) => {
          const h = sec.querySelector("h4, label");
          return h && /Product ID/i.test(h.textContent || "");
        })
        ?.querySelector("input");

    if (!content || !productIdInput || !helpLink || !publishControl || !publishBtn) {
      return {
        missing: {
          content: !content,
          productIdInput: !productIdInput,
          helpLink: !helpLink,
          publishControl: !publishControl,
          publishBtn: !publishBtn
        }
      };
    }

    const prevPublishHidden = publishControl.hidden;
    publishControl.hidden = false;
    content.scrollTop = content.scrollHeight;

    const paddingBottom = parseFloat(window.getComputedStyle(content).paddingBottom) || 0;
    const inputRect = productIdInput.getBoundingClientRect();
    const helpRect = helpLink.getBoundingClientRect();
    const publishRect = publishBtn.getBoundingClientRect();

    const cx = inputRect.left + inputRect.width / 2;
    const cy = inputRect.top + inputRect.height / 2;
    const hitCenter = document.elementFromPoint(cx, cy);
    const hitLeft = document.elementFromPoint(inputRect.left + 12, cy);
    const hitRight = document.elementFromPoint(inputRect.right - 12, cy);

    const describeEl = (el) =>
      el ? `${el.tagName.toLowerCase()}#${el.id || ""}.${el.className || ""}` : "null";

    const result = {
      paddingBottom,
      inputRect: {
        top: inputRect.top,
        bottom: inputRect.bottom,
        left: inputRect.left,
        right: inputRect.right
      },
      helpRect: { top: helpRect.top, bottom: helpRect.bottom },
      publishRect: { top: publishRect.top, bottom: publishRect.bottom },
      centerHitsInput: hitCenter === productIdInput || productIdInput.contains(hitCenter),
      leftHitsInput: hitLeft === productIdInput || productIdInput.contains(hitLeft),
      rightHitsInput: hitRight === productIdInput || productIdInput.contains(hitRight),
      hitCenterDesc: describeEl(hitCenter),
      hitLeftDesc: describeEl(hitLeft),
      hitRightDesc: describeEl(hitRight)
    };

    publishControl.hidden = prevPublishHidden;
    content.scrollTop = 0;
    return result;
  });

  if (scrollCheck.missing) {
    throw new Error(
      `[${label}] Missing elements for Product ID scroll check: ${JSON.stringify(scrollCheck.missing)}`
    );
  }
  const minExpectedPadding = isMobile ? 74 : 62;
  if (scrollCheck.paddingBottom < minExpectedPadding) {
    throw new Error(
      `[${label}] Expected .app-shell .content padding-bottom >= ${minExpectedPadding}px in editor view, got ${scrollCheck.paddingBottom}px`
    );
  }
  if (
    scrollCheck.inputRect.bottom > scrollCheck.helpRect.top + 0.5 ||
    scrollCheck.inputRect.bottom > scrollCheck.publishRect.top + 0.5
  ) {
    throw new Error(
      `[${label}] Product ID overlaps fixed bottom overlays at max scroll: ${JSON.stringify(scrollCheck)}`
    );
  }
  if (!scrollCheck.centerHitsInput || !scrollCheck.leftHitsInput || !scrollCheck.rightHitsInput) {
    throw new Error(
      `[${label}] elementFromPoint on Product ID at max scroll was intercepted: ${JSON.stringify(scrollCheck)}`
    );
  }

  // Trigger live claims warning banner and verify 44x44px dismiss button hides it
  const prevValue = await page.evaluate(() => {
    const blurb =
      document.querySelector('[data-key-path="blurb"] textarea, [data-key-path="blurb"] input') ||
      document.querySelector('.app-shell input[role="textbox"]');
    if (!blurb) return null;
    const original = blurb.value;
    const proto =
      blurb.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(blurb, `${original} heals eczema fast`);
    blurb.dispatchEvent(new Event("input", { bubbles: true }));
    return original;
  });
  if (prevValue === null) {
    throw new Error(`[${label}] Could not find copy input to trigger #cms-claims-banner`);
  }

  await page.waitForFunction(
    () => {
      const b = document.getElementById("cms-claims-banner");
      return b && !b.hidden && b.querySelector(".cms-error-card__dismiss");
    },
    { timeout: 6000 }
  );

  const dismissAudit = await page.evaluate(() => {
    const banner = document.getElementById("cms-claims-banner");
    const btn = banner ? banner.querySelector(".cms-error-card__dismiss") : null;
    if (!btn) return { found: false };
    const r = btn.getBoundingClientRect();
    return {
      found: true,
      type: btn.getAttribute("type"),
      ariaLabel: btn.getAttribute("aria-label"),
      width: r.width,
      height: r.height
    };
  });

  if (!dismissAudit.found) {
    throw new Error(`[${label}] #cms-claims-banner missing .cms-error-card__dismiss button`);
  }
  if (dismissAudit.ariaLabel !== "Dismiss claims heads-up") {
    throw new Error(
      `[${label}] #cms-claims-banner dismiss button has unexpected aria-label: ${dismissAudit.ariaLabel}`
    );
  }
  if (dismissAudit.width < 43.5 || dismissAudit.height < 43.5) {
    throw new Error(
      `[${label}] #cms-claims-banner dismiss button below 44x44px: ${JSON.stringify(dismissAudit)}`
    );
  }

  await page.click("#cms-claims-banner .cms-error-card__dismiss");
  const hiddenAfterDismiss = await page.evaluate(() => {
    const banner = document.getElementById("cms-claims-banner");
    return Boolean(banner && banner.hidden);
  });
  if (!hiddenAfterDismiss) {
    throw new Error(`[${label}] Clicking #cms-claims-banner dismiss button did not hide banner`);
  }

  // Restore original field value so subsequent route checks remain clean
  await page.evaluate((original) => {
    const blurb =
      document.querySelector('[data-key-path="blurb"] textarea, [data-key-path="blurb"] input') ||
      document.querySelector('.app-shell input[role="textbox"]');
    if (!blurb) return;
    const proto =
      blurb.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(blurb, original);
    blurb.dispatchEvent(new Event("input", { bubbles: true }));
  }, prevValue);
  // Allow CLAIMS_SCAN_DEBOUNCE_MS (180ms in admin/cms-labels.js) to settle on the restored clean value.
  await new Promise((r) => setTimeout(r, 260));
}

async function verifyMobileViewport(browser, baseUrl, tree, viewport, log = console.log) {
  const label = `${viewport.width}x${viewport.height}`;
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.setRequestInterception(true);
  installGitHubMock(page, tree, GITHUB_MOCK_OPTIONS);
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem(
      "sveltia-cms.user",
      JSON.stringify({
        backendName: "github",
        login: "savanna",
        token: "gho_test_token"
      })
    );
  });

  try {
    // 1. Product editor: #/collections/products/entries/cleansing-spray
    await page.goto(`${baseUrl}/admin/index.html#/collections/products/entries/cleansing-spray`, {
      waitUntil: "networkidle2",
      timeout: 25000
    });
    await waitForVisibleInput(page, '.app-shell input[role="textbox"]');
    await waitForAnimationsSettled(page, ".app-shell");

    const viewportMetas = await page.evaluate(() =>
      Array.from(document.querySelectorAll('meta[name="viewport"]')).map((m) =>
        (m.getAttribute("content") || "").trim()
      )
    );
    if (viewportMetas.length === 0) {
      throw new Error(
        `[${label}] Expected at least one meta[name="viewport"] tag after Sveltia load`
      );
    }
    for (const content of viewportMetas) {
      if (!/\bviewport-fit\s*=\s*cover\b/i.test(content)) {
        throw new Error(
          `[${label}] meta[name="viewport"] lost viewport-fit=cover after Sveltia load: "${content}"`
        );
      }
      if (/\b(?:maximum-scale\s*=\s*[\d.]+|user-scalable\s*=\s*(?:no|0|false))\b/i.test(content)) {
        throw new Error(
          `[${label}] meta[name="viewport"] retains zoom-blocking directive after Sveltia load: "${content}"`
        );
      }
    }

    await verifyEditorScrollAndClaimsDismiss(page, label, true);

    const editorAudit = await page.evaluate(() => {
      const shell = document.querySelector(".app-shell");
      if (!shell) return { hasShell: false };

      const visible = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };

      const inputs = Array.from(shell.querySelectorAll("input, textarea"))
        .filter(visible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          const cs = window.getComputedStyle(el);
          return {
            tag: el.tagName.toLowerCase(),
            role: el.getAttribute("role"),
            fontSize: parseFloat(cs.fontSize),
            width: r.width,
            height: r.height
          };
        });

      const comboboxes = Array.from(shell.querySelectorAll('[role="combobox"]'))
        .filter(visible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          const cs = window.getComputedStyle(el);
          return {
            fontSize: parseFloat(cs.fontSize),
            width: r.width,
            height: r.height
          };
        });

      const toolbarLabels = [
        "Cancel Editing",
        "Show Editor Options",
        "Preview",
        "Show Content Options"
      ];
      const toolbarButtons = toolbarLabels.map((lbl) => {
        const btn = shell.querySelector(`[role="toolbar"] button[aria-label="${lbl}"]`);
        if (!btn) return { label: lbl, found: false };
        const r = btn.getBoundingClientRect();
        return { label: lbl, found: true, width: r.width, height: r.height };
      });
      const saveBtn = Array.from(shell.querySelectorAll('[role="toolbar"] button')).find(
        (b) => b.textContent.trim() === "Save" && visible(b)
      );
      if (saveBtn) {
        const r = saveBtn.getBoundingClientRect();
        toolbarButtons.push({ label: "Save", found: true, width: r.width, height: r.height });
      } else {
        toolbarButtons.push({ label: "Save", found: false });
      }

      const expandToggles = Array.from(
        shell.querySelectorAll(
          'button[aria-controls][aria-label="Expand"], button[aria-controls][aria-label="Collapse"]'
        )
      )
        .filter(visible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { label: el.getAttribute("aria-label"), width: r.width, height: r.height };
        });

      const switches = Array.from(shell.querySelectorAll('button[role="switch"]'))
        .filter(visible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { width: r.width, height: r.height };
        });

      const steppers = Array.from(
        shell.querySelectorAll('button[aria-label="Increase"], button[aria-label="Decrease"]')
      )
        .filter(visible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { label: el.getAttribute("aria-label"), width: r.width, height: r.height };
        });

      return {
        hasShell: true,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        inputs,
        comboboxes,
        toolbarButtons,
        expandToggles,
        switches,
        steppers
      };
    });

    if (!editorAudit.hasShell) {
      throw new Error(`[${label}] Sveltia .app-shell did not render on cleansing-spray`);
    }
    if (editorAudit.scrollWidth > editorAudit.innerWidth + 1) {
      throw new Error(
        `[${label}] Horizontal overflow on product editor: scrollWidth=${editorAudit.scrollWidth} > innerWidth=${editorAudit.innerWidth}`
      );
    }
    if (editorAudit.inputs.length < 4) {
      throw new Error(
        `[${label}] Expected >= 4 visible inputs/textareas on cleansing-spray, found ${editorAudit.inputs.length}`
      );
    }
    const badInputs = editorAudit.inputs.filter(
      (i) => i.fontSize < 16 || (i.tag === "input" && i.height < 43.5)
    );
    if (badInputs.length > 0) {
      throw new Error(
        `[${label}] Product editor inputs failed >=16px font / >=44px height: ${JSON.stringify(badInputs)}`
      );
    }
    if (editorAudit.comboboxes.length < 1) {
      throw new Error(`[${label}] Expected >= 1 visible combobox on cleansing-spray`);
    }
    const badCombos = editorAudit.comboboxes.filter(
      (c) => c.fontSize < 16 || c.width < 43.5 || c.height < 43.5
    );
    if (badCombos.length > 0) {
      throw new Error(`[${label}] Comboboxes below 16px / 44x44px: ${JSON.stringify(badCombos)}`);
    }
    const badToolbar = editorAudit.toolbarButtons.filter(
      (b) => !b.found || b.width < 43.5 || b.height < 43.5
    );
    if (badToolbar.length > 0) {
      throw new Error(
        `[${label}] Editor toolbar buttons missing or below 44x44px: ${JSON.stringify(badToolbar)}`
      );
    }
    if (editorAudit.expandToggles.length < 1) {
      throw new Error(`[${label}] Expected >= 1 visible Expand/Collapse toggle on cleansing-spray`);
    }
    const badExpand = editorAudit.expandToggles.filter((b) => b.width < 43.5 || b.height < 43.5);
    if (badExpand.length > 0) {
      throw new Error(
        `[${label}] Expand/Collapse toggles below 44x44px: ${JSON.stringify(badExpand)}`
      );
    }
    if (editorAudit.switches.length < 1) {
      throw new Error(`[${label}] Expected >= 1 visible switch on cleansing-spray`);
    }
    const badSwitches = editorAudit.switches.filter((s) => s.width < 43.5 || s.height < 43.5);
    if (badSwitches.length > 0) {
      throw new Error(`[${label}] Switches below 44x44px: ${JSON.stringify(badSwitches)}`);
    }
    if (editorAudit.steppers.length < 2) {
      throw new Error(`[${label}] Expected >= 2 visible number stepper buttons on cleansing-spray`);
    }
    const badSteppers = editorAudit.steppers.filter((s) => s.width < 43.5 || s.height < 43.5);
    if (badSteppers.length > 0) {
      throw new Error(`[${label}] Number steppers below 44x44px: ${JSON.stringify(badSteppers)}`);
    }

    // 1b. Category combobox popup options (>= 44px tall, zero overflow)
    await page.click('.app-shell [role="combobox"]');
    await page.waitForSelector('.app-shell dialog.sui.modal.popup [role="option"]', {
      timeout: 8000
    });
    await waitForAnimationsSettled(page, ".app-shell dialog.sui.modal.popup");
    const comboboxPopupAudit = await page.evaluate(() => {
      const opts = Array.from(
        document.querySelectorAll('.app-shell dialog.sui.modal.popup [role="option"]')
      )
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { text: el.textContent.trim(), width: r.width, height: r.height };
        });
      return {
        opts,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });
    if (comboboxPopupAudit.opts.length < 1) {
      throw new Error(`[${label}] Expected visible Category [role="option"] rows in popup`);
    }
    const badOptions = comboboxPopupAudit.opts.filter((o) => o.height < 43.5);
    if (badOptions.length > 0) {
      throw new Error(
        `[${label}] Category popup [role="option"] rows below 44px: ${JSON.stringify(badOptions)}`
      );
    }
    if (comboboxPopupAudit.scrollWidth > comboboxPopupAudit.innerWidth + 1) {
      throw new Error(`[${label}] Horizontal overflow with Category combobox popup open`);
    }
    await page.keyboard.press("Escape");
    await waitForElementHidden(page, '.app-shell dialog.sui.modal.popup [role="option"]');

    // 1c. Editor More menu popup items (>= 44px tall, zero overflow)
    await page.click('.app-shell [role="toolbar"] button[aria-label="Show Editor Options"]');
    await page.waitForSelector('.app-shell dialog.sui.modal.popup [role="menuitem"]', {
      timeout: 8000
    });
    await waitForAnimationsSettled(page, ".app-shell dialog.sui.modal.popup");
    const editorMenuAudit = await page.evaluate(() => {
      const items = Array.from(
        document.querySelectorAll('.app-shell dialog.sui.modal.popup [role="menuitem"]')
      )
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { text: el.textContent.trim(), width: r.width, height: r.height };
        });
      return {
        items,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });
    if (editorMenuAudit.items.length < 1) {
      throw new Error(`[${label}] Expected visible Editor More [role="menuitem"] rows in popup`);
    }
    const badMenuItems = editorMenuAudit.items.filter((m) => m.height < 43.5);
    if (badMenuItems.length > 0) {
      throw new Error(
        `[${label}] Editor More [role="menuitem"] rows below 44px: ${JSON.stringify(badMenuItems)}`
      );
    }
    if (editorMenuAudit.scrollWidth > editorMenuAudit.innerWidth + 1) {
      throw new Error(`[${label}] Horizontal overflow with Editor More menu open`);
    }
    await page.keyboard.press("Escape");
    await waitForElementHidden(page, '.app-shell dialog.sui.modal.popup [role="menuitem"]');

    // 1d. Media Picker modal dialog buttons (>= 44x44px) & search bar width (> 200px, >= 16px)
    const openedMediaPicker = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll(".app-shell button")).find(
        (b) =>
          b.getAttribute("aria-label") === "Replace Image" ||
          (b.textContent || "").trim() === "Replace"
      );
      if (!btn) return false;
      btn.click();
      return true;
    });
    if (!openedMediaPicker) {
      throw new Error(`[${label}] Could not find Replace Image button to open Media Picker`);
    }
    await page.waitForSelector(".app-shell dialog.sui.modal.dialog .filter-tools", {
      timeout: 8000
    });
    await waitForAnimationsSettled(page, ".app-shell dialog.sui.modal.dialog");
    const mediaPickerAudit = await page.evaluate(() => {
      const dlg = document.querySelector(".app-shell dialog.sui.modal.dialog");
      if (!dlg) return { found: false };
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const allBtns = Array.from(
        dlg.querySelectorAll(".filter-tools button, .footer button")
      ).filter(visible);
      const findBtn = (match) => {
        const el = allBtns.find(match);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { width: r.width, height: r.height };
      };
      const requiredButtons = {
        "Switch to List View": findBtn(
          (b) => b.getAttribute("aria-label") === "Switch to List View"
        ),
        "New Folder": findBtn((b) => b.getAttribute("aria-label") === "New Folder"),
        Upload: findBtn((b) => (b.textContent || "").includes("Upload")),
        Insert: findBtn((b) => (b.textContent || "").trim() === "Insert"),
        Cancel: findBtn((b) => (b.textContent || "").trim() === "Cancel")
      };
      const searchInput = dlg.querySelector('input[role="searchbox"], .search-bar input');
      const searchRect = searchInput ? searchInput.getBoundingClientRect() : null;
      const searchFontSize = searchInput
        ? parseFloat(window.getComputedStyle(searchInput).fontSize)
        : 0;
      return {
        found: true,
        requiredButtons,
        searchWidth: searchRect ? searchRect.width : 0,
        searchHeight: searchRect ? searchRect.height : 0,
        searchFontSize,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });
    if (!mediaPickerAudit.found) {
      throw new Error(`[${label}] Media Picker dialog did not open`);
    }
    for (const [btnName, rect] of Object.entries(mediaPickerAudit.requiredButtons)) {
      if (!rect || rect.width < 43.5 || rect.height < 43.5) {
        throw new Error(
          `[${label}] Media Picker button "${btnName}" missing or below 44x44px: ${JSON.stringify(rect)}`
        );
      }
    }
    if (mediaPickerAudit.searchWidth <= 200 || mediaPickerAudit.searchFontSize < 16) {
      throw new Error(
        `[${label}] Media Picker search input failed >200px width / >=16px font: width=${mediaPickerAudit.searchWidth}, fontSize=${mediaPickerAudit.searchFontSize}`
      );
    }
    if (mediaPickerAudit.scrollWidth > mediaPickerAudit.innerWidth + 1) {
      throw new Error(`[${label}] Horizontal overflow with Media Picker open`);
    }
    await page.keyboard.press("Escape");
    await waitForElementHidden(page, ".app-shell dialog.sui.modal.dialog");

    // 1e. Validation error toast "Show Errors" button (>= 44x44px, zero overflow)
    const originalProductName = await page.evaluate(() => {
      const inp = document.querySelector('.app-shell input[role="textbox"]');
      const orig = inp.value;
      inp.value = "";
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      inp.dispatchEvent(new Event("change", { bubbles: true }));
      return orig;
    });
    await waitForDoubleRaf(page);
    await page.evaluate(() => {
      const saveBtn = Array.from(
        document.querySelectorAll('.app-shell [role="toolbar"] button')
      ).find((b) => b.textContent.trim() === "Save");
      if (saveBtn) saveBtn.click();
    });
    await page.waitForSelector('.app-shell .toast .alert[role="alert"] button', {
      timeout: 8000
    });
    await waitForAnimationsSettled(page, ".app-shell .toast");
    const validationToastAudit = await page.evaluate(() => {
      const alert = document.querySelector('.app-shell .toast .alert[role="alert"]');
      if (!alert) return { found: false };
      const showErrorsBtn = Array.from(alert.querySelectorAll("button")).find(
        (b) => (b.textContent || "").trim() === "Show Errors"
      );
      const r = showErrorsBtn ? showErrorsBtn.getBoundingClientRect() : null;
      return {
        found: true,
        showErrors: r ? { width: r.width, height: r.height } : null,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });
    if (
      !validationToastAudit.found ||
      !validationToastAudit.showErrors ||
      validationToastAudit.showErrors.width < 43.5 ||
      validationToastAudit.showErrors.height < 43.5
    ) {
      throw new Error(
        `[${label}] Validation error toast "Show Errors" button missing or below 44x44px: ${JSON.stringify(validationToastAudit)}`
      );
    }
    if (validationToastAudit.scrollWidth > validationToastAudit.innerWidth + 1) {
      throw new Error(`[${label}] Horizontal overflow with validation error toast open`);
    }
    await page.click('.app-shell .toast .alert[role="alert"] button');
    await sleep(250);
    await waitForAnimationsSettled(page);
    const validationSheetOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    if (validationSheetOverflow) {
      throw new Error(`[${label}] Horizontal overflow with Validation bottom sheet open`);
    }
    await page.keyboard.press("Escape");
    await waitForAnimationsSettled(page);
    // Restore original Name value so subsequent navigation does not trigger unsaved-changes prompts
    await page.evaluate((orig) => {
      const inp = document.querySelector('.app-shell input[role="textbox"]');
      if (inp) {
        inp.value = orig;
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        inp.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }, originalProductName);
    await sleep(200);

    // Audit checkboxes on products before leaving
    const productControls = await auditControlFamilies(page, "products/cleansing-spray");

    // 2. Open ProductPreview pane on mobile and verify theme toggles & card layout
    await page.click('.app-shell [role="toolbar"] button[aria-label="Preview"]');
    await page.waitForFunction(
      () => {
        const f = document.querySelector("iframe");
        return (
          f &&
          f.contentDocument &&
          f.contentDocument.querySelectorAll(".cms-preview-theme-btn").length === 2
        );
      },
      { timeout: 10000 }
    );
    await waitForIframeAnimationsSettled(page, "iframe");

    const productPreviewCheck = await page.evaluate(() => {
      const iframe = document.querySelector("iframe");
      const doc = iframe.contentDocument;
      const btns = Array.from(doc.querySelectorAll(".cms-preview-theme-btn")).map((b) => {
        const r = b.getBoundingClientRect();
        return {
          text: b.textContent.trim(),
          active: b.classList.contains("is-active"),
          width: r.width,
          height: r.height,
          bottom: r.bottom
        };
      });
      const card = doc.querySelector(".cms-preview-card-wrap");
      const cardRect = card ? card.getBoundingClientRect() : null;
      const overflow = doc.documentElement.scrollWidth > iframe.contentWindow.innerWidth + 1;
      return {
        btns,
        cardTop: cardRect ? cardRect.top : null,
        overflow
      };
    });
    if (productPreviewCheck.btns.length !== 2) {
      throw new Error(
        `[${label}] Expected 2 .cms-preview-theme-btn buttons in ProductPreview, got ${productPreviewCheck.btns.length}`
      );
    }
    const badThemeBtns = productPreviewCheck.btns.filter((b) => b.width < 43.5 || b.height < 43.5);
    if (badThemeBtns.length > 0) {
      throw new Error(
        `[${label}] ProductPreview theme buttons below 44x44px: ${JSON.stringify(badThemeBtns)}`
      );
    }
    if (
      productPreviewCheck.cardTop !== null &&
      productPreviewCheck.btns.some((b) => b.bottom > productPreviewCheck.cardTop + 0.5)
    ) {
      throw new Error(
        `[${label}] ProductPreview theme buttons overlap preview card: ${JSON.stringify(productPreviewCheck)}`
      );
    }
    if (productPreviewCheck.overflow) {
      throw new Error(`[${label}] Horizontal overflow inside ProductPreview iframe`);
    }

    // 3. #/collections search input & global toolbar
    await navigateHash(page, "#/collections");
    await waitForVisibleInput(page, '.app-shell input[role="searchbox"]');
    const collectionsAudit = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll(".app-shell input, .app-shell textarea"))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            fontSize: parseFloat(window.getComputedStyle(el).fontSize),
            height: r.height
          };
        });
      const navBtns = Array.from(
        document.querySelectorAll('.app-shell [role="toolbar"][aria-label="Global"] button')
      )
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { label: el.getAttribute("aria-label"), width: r.width, height: r.height };
        });
      const globalToolbar = document.querySelector(
        '.app-shell [role="toolbar"][aria-label="Global"]'
      );
      const globalToolbarHeight = globalToolbar ? globalToolbar.getBoundingClientRect().height : 0;
      const notificationsBtn = document.querySelector(
        '.app-shell button[aria-label="Show Notifications"]'
      );
      const notificationsRect = notificationsBtn ? notificationsBtn.getBoundingClientRect() : null;
      return {
        inputs,
        navBtns,
        globalToolbarHeight,
        notificationsBtn: notificationsRect
          ? {
              width: notificationsRect.width,
              height: notificationsRect.height,
              right: notificationsRect.right
            }
          : null,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });
    if (collectionsAudit.inputs.length < 1) {
      throw new Error(`[${label}] Expected visible search input on #/collections`);
    }
    if (collectionsAudit.inputs.some((i) => i.fontSize < 16 || i.height < 43.5)) {
      throw new Error(
        `[${label}] #/collections input failed >=16px / >=44px: ${JSON.stringify(collectionsAudit.inputs)}`
      );
    }
    if (collectionsAudit.navBtns.length < 2) {
      throw new Error(`[${label}] Expected visible Global toolbar buttons on #/collections`);
    }
    if (collectionsAudit.navBtns.some((b) => b.width < 43.5 || b.height < 43.5)) {
      throw new Error(
        `[${label}] Global toolbar buttons below 44x44px on #/collections: ${JSON.stringify(collectionsAudit.navBtns)}`
      );
    }
    if (
      !collectionsAudit.notificationsBtn ||
      collectionsAudit.notificationsBtn.width < 43.5 ||
      collectionsAudit.notificationsBtn.height < 43.5 ||
      collectionsAudit.notificationsBtn.right > collectionsAudit.innerWidth + 0.5
    ) {
      throw new Error(
        `[${label}] Show Notifications button below 44x44px or clipped on #/collections: ${JSON.stringify(collectionsAudit.notificationsBtn)}`
      );
    }
    if (collectionsAudit.globalToolbarHeight < 55 || collectionsAudit.globalToolbarHeight > 58) {
      throw new Error(
        `[${label}] Global bottom toolbar height must remain 56px to avoid overlay collisions, got ${collectionsAudit.globalToolbarHeight}px`
      );
    }
    if (collectionsAudit.scrollWidth > collectionsAudit.innerWidth + 1) {
      throw new Error(`[${label}] Horizontal overflow on #/collections`);
    }

    // 3b. #/collections/products "View on Live Site" icon buttons (>= 44x44px, unclipped, zero overflow)
    await verifyCollectionLiveLinkTouchTargets(page, label);

    // 3c. Standalone #/menu rows (>= 44px tall, zero overflow)
    await verifyStandaloneMenuTouchTargets(page, label);

    // 4. #/assets search input
    await navigateHash(page, "#/assets");
    await waitForVisibleInput(page, '.app-shell input[role="searchbox"]');
    const assetsAudit = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll(".app-shell input, .app-shell textarea"))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            fontSize: parseFloat(window.getComputedStyle(el).fontSize),
            height: r.height
          };
        });
      return {
        inputs,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });
    if (assetsAudit.inputs.length < 1) {
      throw new Error(`[${label}] Expected visible search input on #/assets`);
    }
    if (assetsAudit.inputs.some((i) => i.fontSize < 16 || i.height < 43.5)) {
      throw new Error(
        `[${label}] #/assets input failed >=16px / >=44px: ${JSON.stringify(assetsAudit.inputs)}`
      );
    }
    if (assetsAudit.scrollWidth > assetsAudit.innerWidth + 1) {
      throw new Error(`[${label}] Horizontal overflow on #/assets`);
    }

    // 5. Audit all five control families across events, socialFeed, storeConfig, quiz, journal, and content
    const multiRouteAudits = [productControls];
    const routesToAudit = [
      { name: "events", hash: "#/collections/_singletons/entries/events" },
      { name: "socialFeed", hash: "#/collections/_singletons/entries/socialFeed" },
      { name: "storeConfig", hash: "#/collections/_singletons/entries/storeConfig" },
      { name: "quiz", hash: "#/collections/_singletons/entries/quiz" },
      { name: "journal", hash: "#/collections/journal/entries/magnesium-salve-benefits" },
      { name: "content", hash: "#/collections/_singletons/entries/content" }
    ];
    for (const route of routesToAudit) {
      await navigateHash(page, route.hash);
      await page.waitForSelector(
        '.app-shell [role="toolbar"] button[aria-label="Cancel Editing"]',
        {
          timeout: 12000
        }
      );
      await waitForAnimationsSettled(page, ".app-shell");
      if (viewport.height < 500) {
        for (let step = 0; step < 6; step++) {
          const atBottom = await page.evaluate(() => {
            const content = document.querySelector(".app-shell .content");
            if (!content) return true;
            const maxTop = Math.max(0, content.scrollHeight - content.clientHeight);
            if (content.scrollTop >= maxTop - 2) return true;
            content.scrollTop = Math.min(maxTop, content.scrollTop + 420);
            return false;
          });
          if (atBottom) break;
          await sleep(80);
        }
      }
      multiRouteAudits.push(await auditControlFamilies(page, route.name));
    }

    const totals = {
      listHeaderButtons: 0,
      addButtons: 0,
      removeImageButtons: 0,
      todayButtons: 0,
      checkboxes: 0,
      radios: 0
    };
    for (const audit of multiRouteAudits) {
      if (!audit.hasShell) {
        throw new Error(`[${label}] Sveltia .app-shell missing on ${audit.route}`);
      }
      if (audit.scrollWidth > audit.innerWidth + 1) {
        throw new Error(
          `[${label}] Horizontal overflow on ${audit.route}: scrollWidth=${audit.scrollWidth} > innerWidth=${audit.innerWidth}`
        );
      }
      for (const [group, items] of [
        ["listHeaderButtons", audit.listHeaderButtons],
        ["addButtons", audit.addButtons],
        ["removeImageButtons", audit.removeImageButtons],
        ["todayButtons", audit.todayButtons],
        ["checkboxes", audit.checkboxes],
        ["radios", audit.radios]
      ]) {
        totals[group] += items.length;
        const bad = items.filter((item) => item.width < 43.5 || item.height < 43.5);
        if (bad.length > 0) {
          throw new Error(
            `[${label}] ${audit.route} ${group} below 44x44px: ${JSON.stringify(bad)}`
          );
        }
      }
      const badCheckboxIndicator = audit.checkboxes.filter(
        (c) =>
          c.indicatorWidth < 19 ||
          c.indicatorWidth > 21 ||
          c.indicatorHeight < 19 ||
          c.indicatorHeight > 21
      );
      if (badCheckboxIndicator.length > 0) {
        throw new Error(
          `[${label}] ${audit.route} checkbox 20x20px indicator distorted: ${JSON.stringify(badCheckboxIndicator)}`
        );
      }
      const badRadioIndicator = audit.radios.filter(
        (r) =>
          r.indicatorWidth < 19 ||
          r.indicatorWidth > 21 ||
          r.indicatorHeight < 19 ||
          r.indicatorHeight > 21
      );
      if (badRadioIndicator.length > 0) {
        throw new Error(
          `[${label}] ${audit.route} radio 20x20px indicator distorted: ${JSON.stringify(badRadioIndicator)}`
        );
      }
    }
    if (
      totals.listHeaderButtons < 4 ||
      totals.addButtons < 2 ||
      totals.removeImageButtons < 1 ||
      totals.todayButtons < 1 ||
      totals.checkboxes < 1 ||
      totals.radios < 1
    ) {
      throw new Error(
        `[${label}] Expected non-zero coverage across all control families, got ${JSON.stringify(totals)}`
      );
    }

    // 6. ContentPreview (already on #/collections/_singletons/entries/content)
    await page.waitForSelector('.app-shell [role="toolbar"] button[aria-label="Preview"]', {
      timeout: 12000
    });
    await page.click('.app-shell [role="toolbar"] button[aria-label="Preview"]');
    await page.waitForFunction(
      () => {
        const f = document.querySelector("iframe");
        return (
          f &&
          f.contentDocument &&
          f.contentDocument.querySelectorAll(".cms-section-tab").length === 12
        );
      },
      { timeout: 10000 }
    );
    await waitForIframeAnimationsSettled(page, "iframe");

    const contentPreviewAudit = await page.evaluate(() => {
      const iframe = document.querySelector("iframe");
      const doc = iframe.contentDocument;
      const themeBtns = Array.from(doc.querySelectorAll(".cms-preview-theme-btn")).map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent.trim(), width: r.width, height: r.height, bottom: r.bottom };
      });
      const sectionTabs = Array.from(doc.querySelectorAll(".cms-section-tab")).map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent.trim(), width: r.width, height: r.height, bottom: r.bottom };
      });
      const contentBody = doc.querySelector(".cms-singleton-preview");
      const contentTop = contentBody ? contentBody.getBoundingClientRect().top : null;
      const overflow = doc.documentElement.scrollWidth > iframe.contentWindow.innerWidth + 1;
      return { themeBtns, sectionTabs, contentTop, overflow };
    });

    if (contentPreviewAudit.themeBtns.length !== 2) {
      throw new Error(
        `[${label}] Expected 2 theme buttons in ContentPreview, got ${contentPreviewAudit.themeBtns.length}`
      );
    }
    if (contentPreviewAudit.sectionTabs.length !== 12) {
      throw new Error(
        `[${label}] Expected 12 .cms-section-tab buttons in ContentPreview, got ${contentPreviewAudit.sectionTabs.length}`
      );
    }
    const badContentTheme = contentPreviewAudit.themeBtns.filter(
      (b) => b.width < 43.5 || b.height < 43.5
    );
    if (badContentTheme.length > 0) {
      throw new Error(
        `[${label}] ContentPreview theme buttons below 44x44px: ${JSON.stringify(badContentTheme)}`
      );
    }
    const badTabs = contentPreviewAudit.sectionTabs.filter(
      (b) => b.width < 43.5 || b.height < 43.5
    );
    if (badTabs.length > 0) {
      throw new Error(
        `[${label}] ContentPreview section tabs below 44x44px: ${JSON.stringify(badTabs)}`
      );
    }
    if (
      contentPreviewAudit.contentTop !== null &&
      contentPreviewAudit.sectionTabs.some((t) => t.bottom > contentPreviewAudit.contentTop + 0.5)
    ) {
      throw new Error(`[${label}] ContentPreview section tabs overlap preview cards`);
    }
    if (contentPreviewAudit.overflow) {
      throw new Error(`[${label}] Horizontal overflow inside ContentPreview iframe`);
    }

    if (pageErrors.length > 0) {
      throw new Error(`[${label}] Uncaught page errors: ${pageErrors.join("; ")}`);
    }

    log(
      `  ✓ ${label}: 16px+ inputs (${editorAudit.inputs.length} product + collections + assets), 44x44px editor/preview/tab controls, zero overflow`
    );
  } finally {
    await page.close();
  }
}

async function verifyCollectionLiveLinkTouchTargets(page, label) {
  await navigateHash(page, "#/collections/products");
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('.app-shell button[aria-label="View on Live Site"]');
      if (!btn) return false;
      const r = btn.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    },
    { timeout: 12000 }
  );
  await waitForAnimationsSettled(page, ".app-shell");

  const audit = await page.evaluate(() => {
    const btns = Array.from(
      document.querySelectorAll('.app-shell button[aria-label="View on Live Site"]')
    )
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .map((el) => {
        const r = el.getBoundingClientRect();
        const icon = el.querySelector("svg, .sui.icon, span");
        const iconRect = icon ? icon.getBoundingClientRect() : null;
        return {
          width: r.width,
          height: r.height,
          left: r.left,
          right: r.right,
          iconClipped: iconRect
            ? iconRect.left < r.left - 1 ||
              iconRect.right > r.right + 1 ||
              iconRect.top < r.top - 1 ||
              iconRect.bottom > r.bottom + 1
            : false
        };
      });
    return {
      btns,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    };
  });

  if (audit.btns.length < 1) {
    throw new Error(
      `[${label}] Expected >= 1 visible "View on Live Site" button on #/collections/products`
    );
  }
  const badSize = audit.btns.filter((b) => b.width < 43.5 || b.height < 43.5);
  if (badSize.length > 0) {
    throw new Error(
      `[${label}] "View on Live Site" button below 44x44px on #/collections/products: ${JSON.stringify(badSize)}`
    );
  }
  const clipped = audit.btns.filter(
    (b) => b.iconClipped || b.left < -0.5 || b.right > audit.innerWidth + 0.5
  );
  if (clipped.length > 0) {
    throw new Error(
      `[${label}] "View on Live Site" button clipped on #/collections/products: ${JSON.stringify(clipped)}`
    );
  }
  if (audit.scrollWidth > audit.innerWidth + 1) {
    throw new Error(
      `[${label}] Horizontal overflow on #/collections/products: scrollWidth=${audit.scrollWidth} > innerWidth=${audit.innerWidth}`
    );
  }
}

async function verifyStandaloneMenuTouchTargets(page, label) {
  await navigateHash(page, "#/menu");
  await page.waitForFunction(
    () => {
      const items = document.querySelectorAll('.app-shell [role="menuitem"]');
      return Array.from(items).some((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
    },
    { timeout: 12000 }
  );
  await waitForAnimationsSettled(page, ".app-shell");

  const audit = await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.app-shell [role="menuitem"]'))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          text: (el.textContent || "").trim(),
          width: r.width,
          height: r.height
        };
      });
    return {
      items,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    };
  });

  if (audit.items.length < 1) {
    throw new Error(`[${label}] Expected >= 1 visible [role="menuitem"] row on #/menu`);
  }
  const badItems = audit.items.filter((m) => m.height < 43.5);
  if (badItems.length > 0) {
    throw new Error(
      `[${label}] Standalone #/menu [role="menuitem"] rows below 44px: ${JSON.stringify(badItems)}`
    );
  }
  if (audit.scrollWidth > audit.innerWidth + 1) {
    throw new Error(
      `[${label}] Horizontal overflow on #/menu: scrollWidth=${audit.scrollWidth} > innerWidth=${audit.innerWidth}`
    );
  }
}

async function verifyCoarseTabletOverlays(browser, baseUrl, tree, viewport, options = {}) {
  const isHybrid = Boolean(options.hybridTouch);
  const log = options.log || console.log;
  const label = `${isHybrid ? "tablet-hybrid" : "tablet-coarse"} ${viewport.width}x${viewport.height}`;
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.setRequestInterception(true);
  installGitHubMock(page, tree, GITHUB_MOCK_OPTIONS);
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem(
      "sveltia-cms.user",
      JSON.stringify({
        backendName: "github",
        login: "savanna",
        token: "gho_test_token"
      })
    );
  });

  try {
    // 1. Home view (#/collections): verify 44px touch targets & standard 14px bottom inset (no mobile 64px/116px gap)
    await page.goto(`${baseUrl}/admin/index.html#/collections`, {
      waitUntil: "networkidle2",
      timeout: 25000
    });
    await waitForVisibleInput(page, '.app-shell input[role="searchbox"]');
    await waitForAnimationsSettled(page, ".app-shell");

    const homeAudit = await page.evaluate(() => {
      const fulfillment = document.getElementById("fulfillment-toggle");
      const help = document.getElementById("admin-help-link");
      const dock = document.getElementById("cms-overlay-dock");
      const publishControl = document.getElementById("publish-now-control");
      const publishBtn = document.getElementById("publish-now-btn");
      const validationBanner = document.getElementById("cms-validation-banner");
      if (!fulfillment || !help || !dock || !publishControl || !publishBtn || !validationBanner) {
        return { missing: true };
      }

      const prevFulfillmentHidden = fulfillment.hidden;
      const prevPublishHidden = publishControl.hidden;
      const prevBannerHidden = validationBanner.hidden;
      fulfillment.hidden = false;
      publishControl.hidden = false;

      const probeBtn = document.createElement("button");
      probeBtn.type = "button";
      probeBtn.className = "cms-error-card__dismiss";
      probeBtn.textContent = "Dismiss";
      validationBanner.appendChild(probeBtn);
      validationBanner.hidden = false;

      const fulfillmentRect = fulfillment.getBoundingClientRect();
      const helpRect = help.getBoundingClientRect();
      const publishRect = publishBtn.getBoundingClientRect();
      const dismissRect = probeBtn.getBoundingClientRect();
      const fulfillmentBottom = parseFloat(window.getComputedStyle(fulfillment).bottom) || 0;
      const dockBottom = parseFloat(window.getComputedStyle(dock).bottom) || 0;
      const coarseMatched = window.matchMedia("(pointer: coarse)").matches;
      const fineMatched = window.matchMedia("(pointer: fine)").matches;
      const anyCoarseMatched = window.matchMedia("(any-pointer: coarse)").matches;

      const globalToolbar = document.querySelector(
        '.app-shell [role="toolbar"][aria-label="Global"]'
      );
      const globalToolbarButtons = globalToolbar
        ? Array.from(globalToolbar.querySelectorAll("button"))
            .filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            })
            .map((el) => {
              const r = el.getBoundingClientRect();
              return {
                label: el.getAttribute("aria-label") || (el.textContent || "").trim(),
                width: r.width,
                height: r.height,
                right: r.right
              };
            })
        : [];
      const accountMenuBtn = globalToolbar
        ? globalToolbar.querySelector('button[aria-label="Show Account Menu"]')
        : null;
      const accountMenuRect = accountMenuBtn ? accountMenuBtn.getBoundingClientRect() : null;

      probeBtn.remove();
      validationBanner.hidden = prevBannerHidden;
      publishControl.hidden = prevPublishHidden;
      fulfillment.hidden = prevFulfillmentHidden;

      return {
        missing: false,
        innerWidth: window.innerWidth,
        coarseMatched,
        fineMatched,
        anyCoarseMatched,
        fulfillmentBottom,
        dockBottom,
        fulfillment: {
          width: fulfillmentRect.width,
          height: fulfillmentRect.height,
          top: fulfillmentRect.top
        },
        help: {
          width: helpRect.width,
          height: helpRect.height,
          bottom: helpRect.bottom
        },
        publish: { width: publishRect.width, height: publishRect.height },
        dismiss: { width: dismissRect.width, height: dismissRect.height },
        globalToolbar: globalToolbar
          ? {
              clientWidth: globalToolbar.clientWidth,
              scrollWidth: globalToolbar.scrollWidth,
              height: globalToolbar.getBoundingClientRect().height,
              buttons: globalToolbarButtons,
              accountMenu: accountMenuRect
                ? {
                    width: accountMenuRect.width,
                    height: accountMenuRect.height,
                    right: accountMenuRect.right
                  }
                : null
            }
          : null
      };
    });

    if (homeAudit.missing) {
      throw new Error(`[${label}] Missing overlay elements on #/collections`);
    }
    if (!homeAudit.globalToolbar) {
      throw new Error(`[${label}] Missing Global toolbar on #/collections`);
    }
    if (homeAudit.globalToolbar.scrollWidth > homeAudit.globalToolbar.clientWidth) {
      throw new Error(
        `[${label}] Global toolbar overflows horizontally on #/collections: scrollWidth=${homeAudit.globalToolbar.scrollWidth} > clientWidth=${homeAudit.globalToolbar.clientWidth}`
      );
    }
    if (homeAudit.globalToolbar.height < 55 || homeAudit.globalToolbar.height > 58) {
      throw new Error(
        `[${label}] Global toolbar height must remain 56px, got ${homeAudit.globalToolbar.height}px`
      );
    }
    if (homeAudit.globalToolbar.buttons.some((b) => b.width < 43.5 || b.height < 43.5)) {
      throw new Error(
        `[${label}] Global toolbar buttons below 44x44px on #/collections: ${JSON.stringify(homeAudit.globalToolbar.buttons)}`
      );
    }
    if (
      !homeAudit.globalToolbar.accountMenu ||
      homeAudit.globalToolbar.accountMenu.right > homeAudit.innerWidth + 0.5
    ) {
      throw new Error(
        `[${label}] Show Account Menu button missing or clipped on #/collections: ${JSON.stringify(homeAudit.globalToolbar.accountMenu)}`
      );
    }
    if (isHybrid) {
      if (!homeAudit.fineMatched || homeAudit.coarseMatched || !homeAudit.anyCoarseMatched) {
        throw new Error(
          `[${label}] Expected (pointer: fine), !(pointer: coarse), and (any-pointer: coarse) to match: ${JSON.stringify(
            {
              fineMatched: homeAudit.fineMatched,
              coarseMatched: homeAudit.coarseMatched,
              anyCoarseMatched: homeAudit.anyCoarseMatched
            }
          )}`
        );
      }
    } else if (!homeAudit.coarseMatched) {
      throw new Error(`[${label}] Expected (pointer: coarse) media query to match`);
    }
    if (Math.abs(homeAudit.fulfillmentBottom - 14) > 1.5) {
      throw new Error(
        `[${label}] Expected .fulfillment-link bottom ~14px (no mobile bottom-nav gap), got ${homeAudit.fulfillmentBottom}px`
      );
    }
    if (Math.abs(homeAudit.dockBottom - 14) > 1.5) {
      throw new Error(
        `[${label}] Expected .cms-overlay-dock bottom ~14px (no mobile bottom-nav gap), got ${homeAudit.dockBottom}px`
      );
    }
    if (homeAudit.help.bottom > homeAudit.fulfillment.top + 0.5) {
      throw new Error(
        `[${label}] .admin-help-link overlaps .fulfillment-link: helpBottom=${homeAudit.help.bottom}, fulfillmentTop=${homeAudit.fulfillment.top}`
      );
    }
    for (const [name, rect] of [
      [".fulfillment-link", homeAudit.fulfillment],
      [".admin-help-link", homeAudit.help],
      [".publish-now-btn", homeAudit.publish],
      [".cms-error-card__dismiss", homeAudit.dismiss]
    ]) {
      if (rect.width < 43.5 || rect.height < 43.5) {
        throw new Error(
          `[${label}] ${name} below 44x44px on tablet home view: ${JSON.stringify(rect)}`
        );
      }
    }

    // 2. Product editor view: verify 44px overlay controls and 44px #unsaved-guard-dialog buttons
    await navigateHash(page, "#/collections/products/entries/cleansing-spray");
    await waitForVisibleInput(page, '.app-shell input[role="textbox"]');
    await waitForAnimationsSettled(page, ".app-shell");

    const editorOverlayAudit = await page.evaluate(() => {
      const help = document.getElementById("admin-help-link");
      const publishControl = document.getElementById("publish-now-control");
      const publishBtn = document.getElementById("publish-now-btn");
      const validationBanner = document.getElementById("cms-validation-banner");
      const dlg = document.getElementById("unsaved-guard-dialog");
      if (!help || !publishControl || !publishBtn || !validationBanner || !dlg) {
        return { missing: true };
      }

      const prevPublishHidden = publishControl.hidden;
      const prevBannerHidden = validationBanner.hidden;
      publishControl.hidden = false;

      const probeBtn = document.createElement("button");
      probeBtn.type = "button";
      probeBtn.className = "cms-error-card__dismiss";
      probeBtn.textContent = "Dismiss";
      validationBanner.appendChild(probeBtn);
      validationBanner.hidden = false;

      const helpRect = help.getBoundingClientRect();
      const publishRect = publishBtn.getBoundingClientRect();
      const dismissRect = probeBtn.getBoundingClientRect();

      if (!dlg.open) dlg.showModal();
      const dialogButtons = Array.from(dlg.querySelectorAll(".unsaved-guard-btn")).map((b) => {
        const r = b.getBoundingClientRect();
        return { id: b.id, width: r.width, height: r.height };
      });
      if (dlg.open) dlg.close();

      probeBtn.remove();
      validationBanner.hidden = prevBannerHidden;
      publishControl.hidden = prevPublishHidden;

      const textInput = document.querySelector('.app-shell input[role="textbox"]');
      const backBtn = document.querySelector(
        '.app-shell [role="toolbar"] button[aria-label="Cancel Editing"]'
      );
      const inputRect = textInput ? textInput.getBoundingClientRect() : null;
      const inputFontSize = textInput ? parseFloat(window.getComputedStyle(textInput).fontSize) : 0;
      const backRect = backBtn ? backBtn.getBoundingClientRect() : null;

      return {
        missing: false,
        help: { width: helpRect.width, height: helpRect.height },
        publish: { width: publishRect.width, height: publishRect.height },
        dismiss: { width: dismissRect.width, height: dismissRect.height },
        input: inputRect
          ? { width: inputRect.width, height: inputRect.height, fontSize: inputFontSize }
          : null,
        backBtn: backRect ? { width: backRect.width, height: backRect.height } : null,
        dialogButtons
      };
    });

    if (editorOverlayAudit.missing) {
      throw new Error(`[${label}] Missing overlay or dialog elements on product editor`);
    }
    for (const [name, rect] of [
      [".admin-help-link[editor]", editorOverlayAudit.help],
      [".publish-now-btn[editor]", editorOverlayAudit.publish],
      [".cms-error-card__dismiss[editor]", editorOverlayAudit.dismiss]
    ]) {
      if (rect.width < 43.5 || rect.height < 43.5) {
        throw new Error(
          `[${label}] ${name} below 44x44px on tablet editor view: ${JSON.stringify(rect)}`
        );
      }
    }
    if (!editorOverlayAudit.input || editorOverlayAudit.input.fontSize < 16) {
      throw new Error(
        `[${label}] Editor textbox font-size below 16px on tablet: ${JSON.stringify(editorOverlayAudit.input)}`
      );
    }
    if (editorOverlayAudit.input.height < 43.5) {
      throw new Error(
        `[${label}] Editor textbox height below 44px on tablet: ${JSON.stringify(editorOverlayAudit.input)}`
      );
    }
    if (
      !editorOverlayAudit.backBtn ||
      editorOverlayAudit.backBtn.width < 43.5 ||
      editorOverlayAudit.backBtn.height < 43.5
    ) {
      throw new Error(
        `[${label}] Editor Cancel Editing button below 44x44px on tablet: ${JSON.stringify(editorOverlayAudit.backBtn)}`
      );
    }
    if (editorOverlayAudit.dialogButtons.length !== 3) {
      throw new Error(
        `[${label}] Expected 3 .unsaved-guard-btn controls, found ${editorOverlayAudit.dialogButtons.length}`
      );
    }
    const badDialogBtns = editorOverlayAudit.dialogButtons.filter(
      (b) => b.width < 43.5 || b.height < 43.5
    );
    if (badDialogBtns.length > 0) {
      throw new Error(
        `[${label}] .unsaved-guard-btn below 44x44px on tablet: ${JSON.stringify(badDialogBtns)}`
      );
    }

    // 2b. Split-pane "Swap Preview Sides" button (>= 44x44px, zero overlap, zero overflow)
    const swapAudit = await page.evaluate(() => {
      const btn = document.querySelector('.app-shell button[aria-label="Swap Preview Sides"]');
      const rect = btn ? btn.getBoundingClientRect() : null;
      const visible = Boolean(rect && rect.width > 0 && rect.height > 0);
      let overlaps = [];
      if (visible && btn) {
        const siblings = Array.from(document.querySelectorAll(".app-shell button")).filter((el) => {
          if (el === btn) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        overlaps = siblings
          .map((el) => {
            const r = el.getBoundingClientRect();
            const ow = Math.max(0, Math.min(rect.right, r.right) - Math.max(rect.left, r.left));
            const oh = Math.max(0, Math.min(rect.bottom, r.bottom) - Math.max(rect.top, r.top));
            return {
              label: el.getAttribute("aria-label") || (el.textContent || "").trim(),
              overlapArea: ow * oh
            };
          })
          .filter((o) => o.overlapArea > 0.5);
      }
      return {
        visible,
        rect: rect ? { width: rect.width, height: rect.height } : null,
        overlaps,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });
    if (viewport.width >= 1024 && !swapAudit.visible) {
      throw new Error(
        `[${label}] Expected visible "Swap Preview Sides" button on split-pane product editor`
      );
    }
    if (swapAudit.visible) {
      if (swapAudit.rect.width < 43.5 || swapAudit.rect.height < 43.5) {
        throw new Error(
          `[${label}] "Swap Preview Sides" button below 44x44px: ${JSON.stringify(swapAudit.rect)}`
        );
      }
      if (swapAudit.overlaps.length > 0) {
        throw new Error(
          `[${label}] "Swap Preview Sides" overlaps adjacent controls: ${JSON.stringify(swapAudit.overlaps)}`
        );
      }
    }
    if (swapAudit.scrollWidth > swapAudit.innerWidth + 1) {
      throw new Error(
        `[${label}] Horizontal overflow on tablet product editor: scrollWidth=${swapAudit.scrollWidth} > innerWidth=${swapAudit.innerWidth}`
      );
    }

    // 3. Collection list "View on Live Site" and standalone #/menu rows on coarse tablets
    await verifyCollectionLiveLinkTouchTargets(page, label);
    await verifyStandaloneMenuTouchTargets(page, label);

    if (pageErrors.length > 0) {
      throw new Error(`[${label}] Uncaught page errors: ${pageErrors.join("; ")}`);
    }

    log(
      `  ✓ ${label}: 44px+ overlays & dialog buttons, bottom inset=14px (no mobile bottom-nav gap)`
    );
  } finally {
    await page.close();
  }
}

async function verifyLandscapePhoneDockAndDialog(
  browser,
  baseUrl,
  tree,
  viewport = { width: 667, height: 375, hasTouch: true, isMobile: true },
  log = console.log
) {
  const label = `landscape-phone ${viewport.width}x${viewport.height}`;
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.setRequestInterception(true);
  installGitHubMock(page, tree, GITHUB_MOCK_OPTIONS);
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem(
      "sveltia-cms.user",
      JSON.stringify({
        backendName: "github",
        login: "savanna",
        token: "gho_test_token"
      })
    );
  });

  try {
    await page.goto(`${baseUrl}/admin/index.html#/collections/products/entries/cleansing-spray`, {
      waitUntil: "networkidle2",
      timeout: 25000
    });
    await waitForVisibleInput(page, '.app-shell input[role="textbox"]');
    await waitForAnimationsSettled(page, ".app-shell");

    const audit = await page.evaluate(() => {
      const dock = document.getElementById("cms-overlay-dock");
      const dlg = document.getElementById("unsaved-guard-dialog");
      const desc = document.getElementById("unsaved-guard-desc");
      if (!dock || !dlg || !desc) return { missing: true };

      const dockMaxHeight = parseFloat(window.getComputedStyle(dock).maxHeight) || 0;
      const origDesc = desc.textContent;

      if (!dlg.open) dlg.showModal();
      const baseRect = dlg.getBoundingClientRect();
      const overflowY = window.getComputedStyle(dlg).overflowY;
      const baseButtons = Array.from(dlg.querySelectorAll(".unsaved-guard-btn")).map((b) => {
        const r = b.getBoundingClientRect();
        return { id: b.id, width: r.width, height: r.height, bottom: r.bottom };
      });

      // Verify scroll containment when content overflows the short 375px viewport
      desc.textContent = `${origDesc} `.repeat(35);
      const overflowRect = dlg.getBoundingClientRect();
      const canScroll = dlg.scrollHeight > dlg.clientHeight;
      dlg.scrollTo({ top: dlg.scrollHeight, behavior: "instant" });
      const leaveBtn = document.getElementById("unsaved-guard-leave");
      const leaveRect = leaveBtn.getBoundingClientRect();
      const hitLeave = document.elementFromPoint(
        leaveRect.left + leaveRect.width / 2,
        leaveRect.top + leaveRect.height / 2
      );
      const leaveTappable = hitLeave === leaveBtn || leaveBtn.contains(hitLeave);

      desc.textContent = origDesc;
      dlg.scrollTop = 0;
      if (dlg.open) dlg.close();

      return {
        missing: false,
        innerHeight: window.innerHeight,
        dockMaxHeight,
        overflowY,
        baseRect: { top: baseRect.top, bottom: baseRect.bottom, height: baseRect.height },
        overflowRect: {
          top: overflowRect.top,
          bottom: overflowRect.bottom,
          height: overflowRect.height
        },
        canScroll,
        baseButtons,
        leaveBottom: leaveRect.bottom,
        leaveTappable
      };
    });

    if (audit.missing) {
      throw new Error(`[${label}] Missing dock or #unsaved-guard-dialog`);
    }
    if (audit.dockMaxHeight <= 0 || audit.dockMaxHeight > audit.innerHeight) {
      throw new Error(
        `[${label}] .cms-overlay-dock maxHeight (${audit.dockMaxHeight}px) must stay within ${audit.innerHeight}px viewport`
      );
    }
    if (audit.overflowY !== "auto" && audit.overflowY !== "scroll") {
      throw new Error(
        `[${label}] #unsaved-guard-dialog overflow-y must be auto, got ${audit.overflowY}`
      );
    }
    if (
      audit.baseRect.height > audit.innerHeight ||
      audit.overflowRect.height > audit.innerHeight
    ) {
      throw new Error(
        `[${label}] #unsaved-guard-dialog exceeded viewport height: ${JSON.stringify(audit)}`
      );
    }
    if (!audit.canScroll || !audit.leaveTappable || audit.leaveBottom > audit.innerHeight + 1) {
      throw new Error(
        `[${label}] #unsaved-guard-dialog failed scroll containment or button tappability: ${JSON.stringify(audit)}`
      );
    }
    const badBtns = audit.baseButtons.filter((b) => b.width < 43.5 || b.height < 43.5);
    if (badBtns.length > 0) {
      throw new Error(
        `[${label}] .unsaved-guard-btn below 44x44px on landscape phone: ${JSON.stringify(badBtns)}`
      );
    }
    if (pageErrors.length > 0) {
      throw new Error(`[${label}] Uncaught page errors: ${pageErrors.join("; ")}`);
    }

    log(
      `  ✓ ${label}: dock maxHeight=${Math.round(audit.dockMaxHeight)}px, #unsaved-guard-dialog bounded (${Math.round(audit.overflowRect.height)}px <= ${viewport.height}px), scrollable, all 3 buttons >=44px & tappable`
    );
  } finally {
    await page.close();
  }
}

async function verifyFulfillmentMobileErgonomics(
  browser,
  baseUrl,
  tree,
  viewport,
  log = console.log
) {
  const label = `fulfillment ${viewport.width}x${viewport.height}`;
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.setRequestInterception(true);
  installGitHubMock(page, tree, GITHUB_MOCK_OPTIONS);
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem(
      "sveltia-cms.user",
      JSON.stringify({
        backendName: "github",
        login: "savanna",
        token: "gho_test_token"
      })
    );
  });

  try {
    await page.goto(`${baseUrl}/admin/index.html#/collections`, {
      waitUntil: "networkidle2",
      timeout: 25000
    });
    await waitForVisibleInput(page, '.app-shell input[role="searchbox"]');
    await waitForAnimationsSettled(page, ".app-shell");

    // Verify .publish-now-status__link meets >= 44x44px touch target floor on mobile/touch
    const statusLinkAudit = await page.evaluate(() => {
      const pub = document.getElementById("publish-now-control");
      const status = document.getElementById("publish-now-status");
      if (!pub || !status) return { missing: true };
      const prevPubHidden = pub.hidden;
      const prevStatusHidden = status.hidden;
      const prevHtml = status.innerHTML;
      status.innerHTML =
        'Publish check failed <a href="#publish-log" class="publish-now-status__link">View details</a>';
      pub.hidden = false;
      status.hidden = false;
      const link = status.querySelector(".publish-now-status__link");
      const r = link ? link.getBoundingClientRect() : null;
      const docScrollW = document.documentElement.scrollWidth;
      const docClientW = document.documentElement.clientWidth;
      status.innerHTML = prevHtml;
      status.hidden = prevStatusHidden;
      pub.hidden = prevPubHidden;
      return {
        missing: false,
        width: r ? r.width : 0,
        height: r ? r.height : 0,
        docScrollW,
        docClientW
      };
    });
    if (
      statusLinkAudit.missing ||
      statusLinkAudit.width < 43.5 ||
      statusLinkAudit.height < 43.5 ||
      statusLinkAudit.docScrollW > statusLinkAudit.docClientW + 1
    ) {
      throw new Error(
        `[${label}] .publish-now-status__link missing, below 44x44px, or caused overflow: ${JSON.stringify(statusLinkAudit)}`
      );
    }

    // Open Orders & Fulfillment workspace
    await page.evaluate(() => {
      const toggle = document.getElementById("fulfillment-toggle");
      if (toggle) {
        toggle.hidden = false;
        toggle.click();
      }
    });
    await page.waitForFunction(
      () => {
        const ws = document.getElementById("fulfillment-workspace");
        return Boolean(ws && !ws.hidden && ws.querySelectorAll(".card").length >= 1);
      },
      { timeout: 10000 }
    );
    await waitForAnimationsSettled(page, "#fulfillment-workspace");

    const tabs = [
      { id: "fulfillment-tab-unfulfilled", name: "To Ship", expectedCards: 2 },
      { id: "fulfillment-tab-all", name: "All Orders", expectedCards: 3 },
      { id: "fulfillment-tab-inventory", name: "Live Inventory", expectedCards: 3 },
      { id: "fulfillment-tab-questions", name: "Product Q&A", expectedCards: 3 }
    ];

    for (const tab of tabs) {
      await page.evaluate((id) => {
        const el = document.getElementById(id);
        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ inline: "center", block: "nearest", behavior: "instant" });
        }
      }, tab.id);
      await page.click(`#${tab.id}`);
      await page.evaluate((id) => {
        const el = document.getElementById(id);
        if (el && el.getAttribute("aria-selected") !== "true") el.click();
      }, tab.id);
      await page.waitForFunction(
        (expected) => {
          const ws = document.getElementById("fulfillment-workspace");
          return Boolean(ws && ws.querySelectorAll(".card, .inventory-row").length >= expected);
        },
        { timeout: 10000 },
        tab.expectedCards
      );
      await waitForAnimationsSettled(page, "#fulfillment-workspace");

      const audit = await page.evaluate(() => {
        const ws = document.getElementById("fulfillment-workspace");
        const panel = ws.querySelector(".fulfillment-workspace__panel");
        const header = ws.querySelector(".fulfillment-workspace__header");
        const body = ws.querySelector(".fulfillment-workspace__body");
        const visible = (el) => {
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            window.getComputedStyle(el).display !== "none" &&
            !el.closest("[hidden]")
          );
        };
        const controls = Array.from(ws.querySelectorAll("button, a, input, select, textarea"))
          .filter(visible)
          .map((el) => {
            const r = el.getBoundingClientRect();
            const cs = window.getComputedStyle(el);
            return {
              tag: el.tagName.toLowerCase(),
              id: el.id || "",
              cls: el.className || "",
              text: (el.textContent || "").trim().slice(0, 30),
              width: r.width,
              height: r.height,
              right: r.right,
              fontSize: parseFloat(cs.fontSize)
            };
          });
        const claimItems = Array.from(ws.querySelectorAll(".order-claim-item")).map((el) => ({
          scrollW: el.scrollWidth,
          clientW: el.clientWidth
        }));
        const claimItemLists = Array.from(ws.querySelectorAll(".order-claim-items-list")).map(
          (el) => ({
            scrollW: el.scrollWidth,
            clientW: el.clientWidth
          })
        );
        const holdNoteInputs = Array.from(ws.querySelectorAll(".order-hold-note-input")).map(
          (el) => {
            const r = el.getBoundingClientRect();
            const cs = window.getComputedStyle(el);
            return {
              id: el.id || "",
              hasLabel: Boolean(el.id && ws.querySelector(`label[for="${el.id}"]`)),
              width: r.width,
              height: r.height,
              fontSize: parseFloat(cs.fontSize)
            };
          }
        );
        const qaTextareas = Array.from(ws.querySelectorAll("textarea.fulfillment-qa-answer")).map(
          (el) => ({
            id: el.id || "",
            hasLabel: Boolean(el.id && ws.querySelector(`label[for="${el.id}"]`))
          })
        );
        const qaActionGaps = Array.from(ws.querySelectorAll(".fulfillment-card-actions")).map(
          (el) => {
            const cs = window.getComputedStyle(el);
            return Math.min(parseFloat(cs.columnGap) || 0, parseFloat(cs.rowGap) || 0);
          }
        );
        const filterBar = document.getElementById("fulfillment-filter-bar");
        const tabList = ws.querySelector(".fulfillment-tabs");
        const tabListCs = tabList ? window.getComputedStyle(tabList) : null;
        const fulfillmentTabs = Array.from(ws.querySelectorAll(".fulfillment-tab")).map((el) => {
          const cs = window.getComputedStyle(el);
          return {
            id: el.id || "",
            text: (el.textContent || "").trim(),
            flexShrink: cs.flexShrink,
            scrollW: el.scrollWidth,
            clientW: el.clientWidth
          };
        });
        let tabListScrollable = false;
        if (tabList && tabList.scrollWidth > tabList.clientWidth) {
          const prevScrollLeft = tabList.scrollLeft;
          tabList.scrollTo({ left: tabList.scrollWidth, behavior: "instant" });
          tabListScrollable = tabList.scrollLeft > 0;
          tabList.scrollTo({ left: prevScrollLeft, behavior: "instant" });
        }
        return {
          docScrollW: document.documentElement.scrollWidth,
          docClientW: document.documentElement.clientWidth,
          panelScrollW: panel.scrollWidth,
          panelClientW: panel.clientWidth,
          headerScrollW: header.scrollWidth,
          headerClientW: header.clientWidth,
          bodyScrollW: body.scrollWidth,
          bodyClientW: body.clientWidth,
          innerWidth: window.innerWidth,
          holdButtons: ws.querySelectorAll(".order-hold-btn").length,
          holdNoteInputs,
          claimButtons: ws.querySelectorAll(".order-claim-btn").length,
          claimNoteInputs: ws.querySelectorAll(".order-claim-note-input").length,
          claimItems,
          claimItemLists,
          claimExchangeBadges: ws.querySelectorAll(".order-claim-item-exchange").length,
          waitlistBadges: ws.querySelectorAll(".inventory-waitlist-badge").length,
          filterBarHidden: Boolean(filterBar && filterBar.hidden),
          qaTextareas,
          qaActionGaps,
          fulfillmentTabs,
          tabListOverflowX: tabListCs ? tabListCs.overflowX : "",
          tabListScrollW: tabList ? tabList.scrollWidth : 0,
          tabListClientW: tabList ? tabList.clientWidth : 0,
          tabListScrollable,
          controls
        };
      });

      if (tab.id === "fulfillment-tab-unfulfilled" && audit.holdButtons < 2) {
        throw new Error(
          `[${label} / ${tab.name}] Expected held order action buttons (.order-hold-btn) to render, found ${audit.holdButtons}`
        );
      }
      if (tab.id === "fulfillment-tab-unfulfilled") {
        if (audit.holdNoteInputs.length < 1) {
          throw new Error(
            `[${label} / ${tab.name}] Expected hold note input (.order-hold-note-input) to render`
          );
        }
        const badHoldInputs = audit.holdNoteInputs.filter(
          (inp) => !inp.hasLabel || inp.width < 43.5 || inp.height < 43.5 || inp.fontSize < 16
        );
        if (badHoldInputs.length > 0) {
          throw new Error(
            `[${label} / ${tab.name}] .order-hold-note-input ergonomics/label failed: ${JSON.stringify(badHoldInputs)}`
          );
        }
        if (audit.claimButtons < 1 || audit.claimNoteInputs < 1) {
          throw new Error(
            `[${label} / ${tab.name}] Expected claim controls (.order-claim-btn & .order-claim-note-input) to render`
          );
        }
        if (audit.claimItemLists.length < 2 || audit.claimExchangeBadges < 1) {
          throw new Error(
            `[${label} / ${tab.name}] Expected claim item lists (.order-claim-items-list) and exchange callout (.order-claim-item-exchange) to render, got lists=${audit.claimItemLists.length} exchange=${audit.claimExchangeBadges}`
          );
        }
        const overflowingClaimLists = audit.claimItemLists.filter(
          (cl) => cl.scrollW > cl.clientW + 1
        );
        if (overflowingClaimLists.length > 0) {
          throw new Error(
            `[${label} / ${tab.name}] .order-claim-items-list horizontal overflow: ${JSON.stringify(overflowingClaimLists)}`
          );
        }
        const overflowingClaims = audit.claimItems.filter((ci) => ci.scrollW > ci.clientW + 1);
        if (overflowingClaims.length > 0) {
          throw new Error(
            `[${label} / ${tab.name}] .order-claim-item horizontal overflow: ${JSON.stringify(overflowingClaims)}`
          );
        }
      }
      if (tab.id === "fulfillment-tab-inventory" && audit.waitlistBadges < 2) {
        throw new Error(
          `[${label} / ${tab.name}] Expected inventory waitlist badges (.inventory-waitlist-badge) to render, found ${audit.waitlistBadges}`
        );
      }
      if (tab.id === "fulfillment-tab-questions") {
        if (!audit.filterBarHidden) {
          throw new Error(
            `[${label} / ${tab.name}] Expected #fulfillment-filter-bar to be hidden on Product Q&A tab`
          );
        }
        const unlabeled = audit.qaTextareas.filter((t) => !t.hasLabel);
        if (audit.qaTextareas.length < 3 || unlabeled.length > 0) {
          throw new Error(
            `[${label} / ${tab.name}] Expected labeled Q&A textareas, got ${JSON.stringify(audit.qaTextareas)}`
          );
        }
        const tightGaps = audit.qaActionGaps.filter((g) => g < 7.5);
        if (audit.qaActionGaps.length < 3 || tightGaps.length > 0) {
          throw new Error(
            `[${label} / ${tab.name}] Expected .fulfillment-card-actions gap >= 8px, got ${JSON.stringify(audit.qaActionGaps)}`
          );
        }
      }

      if (audit.fulfillmentTabs.length !== tabs.length) {
        throw new Error(
          `[${label} / ${tab.name}] Expected ${tabs.length} .fulfillment-tab buttons, found ${audit.fulfillmentTabs.length}`
        );
      }
      const badFlexShrink = audit.fulfillmentTabs.filter((t) => t.flexShrink !== "0");
      if (badFlexShrink.length > 0) {
        throw new Error(
          `[${label} / ${tab.name}] .fulfillment-tab must set flex-shrink: 0: ${JSON.stringify(badFlexShrink)}`
        );
      }
      const clippedTabs = audit.fulfillmentTabs.filter((t) => t.scrollW > t.clientW);
      if (clippedTabs.length > 0) {
        throw new Error(
          `[${label} / ${tab.name}] .fulfillment-tab label clipped (scrollWidth > clientWidth): ${JSON.stringify(clippedTabs)}`
        );
      }
      const tabsExceedViewport = audit.tabListScrollW > audit.tabListClientW;
      if (viewport.width <= 320 && !tabsExceedViewport) {
        throw new Error(
          `[${label} / ${tab.name}] Expected .fulfillment-tabs to overflow horizontally on ${viewport.width}px viewport (${audit.tabListScrollW} <= ${audit.tabListClientW})`
        );
      }
      if (tabsExceedViewport) {
        if (
          (audit.tabListOverflowX !== "auto" && audit.tabListOverflowX !== "scroll") ||
          !audit.tabListScrollable
        ) {
          throw new Error(
            `[${label} / ${tab.name}] .fulfillment-tabs must scroll horizontally when tabs exceed width (overflowX=${audit.tabListOverflowX}, scrollW=${audit.tabListScrollW}, clientW=${audit.tabListClientW}, scrollable=${audit.tabListScrollable})`
          );
        }
      }

      if (audit.docScrollW > audit.docClientW + 1) {
        throw new Error(
          `[${label} / ${tab.name}] Document horizontal overflow: ${audit.docScrollW} > ${audit.docClientW}`
        );
      }
      if (audit.panelScrollW > audit.panelClientW + 1) {
        throw new Error(
          `[${label} / ${tab.name}] Workspace panel horizontal overflow: ${audit.panelScrollW} > ${audit.panelClientW}`
        );
      }
      if (audit.headerScrollW > audit.headerClientW + 1) {
        throw new Error(
          `[${label} / ${tab.name}] Workspace header horizontal overflow: ${audit.headerScrollW} > ${audit.headerClientW}`
        );
      }
      if (audit.bodyScrollW > audit.bodyClientW + 1) {
        throw new Error(
          `[${label} / ${tab.name}] Workspace body horizontal overflow: ${audit.bodyScrollW} > ${audit.bodyClientW}`
        );
      }
      const badSize = audit.controls.filter((c) => c.width < 43.5 || c.height < 43.5);
      if (badSize.length > 0) {
        throw new Error(
          `[${label} / ${tab.name}] Controls below 44x44px: ${JSON.stringify(badSize)}`
        );
      }
      const badFont = audit.controls.filter(
        (c) => (c.tag === "input" || c.tag === "select" || c.tag === "textarea") && c.fontSize < 16
      );
      if (badFont.length > 0) {
        throw new Error(
          `[${label} / ${tab.name}] Inputs/selects/textareas below 16px font: ${JSON.stringify(badFont)}`
        );
      }
      if (tab.id === "fulfillment-tab-unfulfilled") {
        await page.evaluate(() => {
          const btn = document.querySelector(".order-claim-btn:not([disabled])");
          if (btn) btn.click();
        });
        await waitForAnimationsSettled(page, ".order-claim-confirm");
        const confirmAudit = await page.evaluate(() => {
          const item = document.querySelector(".order-claim-item");
          const confirmBtn = document.querySelector(".order-claim-confirm-btn");
          const cancelBtn = document.querySelector(".order-claim-cancel-btn");
          const cr = confirmBtn ? confirmBtn.getBoundingClientRect() : null;
          const xr = cancelBtn ? cancelBtn.getBoundingClientRect() : null;
          const res = {
            itemScrollW: item ? item.scrollWidth : 0,
            itemClientW: item ? item.clientWidth : 0,
            confirmW: cr ? cr.width : 0,
            confirmH: cr ? cr.height : 0,
            cancelW: xr ? xr.width : 0,
            cancelH: xr ? xr.height : 0
          };
          if (cancelBtn) cancelBtn.click();
          return res;
        });
        if (
          confirmAudit.confirmW < 43.5 ||
          confirmAudit.confirmH < 43.5 ||
          confirmAudit.cancelW < 43.5 ||
          confirmAudit.cancelH < 43.5 ||
          confirmAudit.itemScrollW > confirmAudit.itemClientW + 1
        ) {
          throw new Error(
            `[${label} / ${tab.name}] Claim confirm/cancel ergonomics failed: ${JSON.stringify(confirmAudit)}`
          );
        }

        // Confirm an order claim action and verify focus stays inside the updated .order-claim-item (never BODY)
        await page.evaluate(() => {
          const btn = document.querySelector(".order-claim-btn:not([disabled])");
          if (btn) btn.click();
        });
        await waitForAnimationsSettled(page, ".order-claim-confirm");
        await page.evaluate(() => {
          const confirmBtn = document.querySelector(".order-claim-confirm-btn");
          if (confirmBtn) confirmBtn.click();
        });
        await page.waitForFunction(
          () => {
            const pill = document.querySelector(
              '.order-claim-item .order-claim-status-pill[data-claim-status="under_review"]'
            );
            return Boolean(pill);
          },
          { timeout: 10000 }
        );
        const postConfirmAudit = await page.evaluate(() => {
          const item = document.querySelector(".order-claim-item");
          const active = document.activeElement;
          return {
            activeTag: active ? active.tagName : "",
            activeClass: active ? active.className || "" : "",
            focusInsideClaim: Boolean(item && active && item.contains(active)),
            itemScrollW: item ? item.scrollWidth : 0,
            itemClientW: item ? item.clientWidth : 0
          };
        });
        if (
          !postConfirmAudit.focusInsideClaim ||
          postConfirmAudit.activeTag === "BODY" ||
          postConfirmAudit.itemScrollW > postConfirmAudit.itemClientW + 1
        ) {
          throw new Error(
            `[${label} / ${tab.name}] Post-confirm claim focus/overflow failed: ${JSON.stringify(postConfirmAudit)}`
          );
        }
      }
      const clippedRight = audit.controls.filter(
        (c) =>
          c.right > audit.innerWidth + 1 &&
          !c.cls.includes("fulfillment-chip") &&
          !c.cls.includes("fulfillment-tab")
      );
      if (clippedRight.length > 0) {
        throw new Error(
          `[${label} / ${tab.name}] Controls clipped past right edge: ${JSON.stringify(clippedRight)}`
        );
      }
    }

    // Open More menu dropdown and confirm it stays within viewport bounds
    await page.click("#fulfillment-more-btn");
    await waitForAnimationsSettled(page, "#fulfillment-secondary-actions");
    const moreMenuAudit = await page.evaluate(() => {
      const menu = document.getElementById("fulfillment-secondary-actions");
      if (!menu) return { missing: true };
      const r = menu.getBoundingClientRect();
      return {
        missing: false,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        vw: window.innerWidth,
        vh: window.innerHeight
      };
    });
    if (
      moreMenuAudit.missing ||
      moreMenuAudit.left < -1 ||
      moreMenuAudit.right > moreMenuAudit.vw + 1 ||
      moreMenuAudit.bottom > moreMenuAudit.vh + 1
    ) {
      throw new Error(
        `[${label}] Fulfillment More menu clipped outside viewport: ${JSON.stringify(moreMenuAudit)}`
      );
    }

    await page.click("#fulfillment-close");
    if (pageErrors.length > 0) {
      throw new Error(`[${label}] Uncaught page errors: ${pageErrors.join("; ")}`);
    }

    log(
      `  ✓ ${label}: To Ship (incl. claims), All Orders (incl. tracking links), Live Inventory, Product Q&A, More menu & .publish-now-status__link all >=44x44px, inputs/textareas >=16px, zero overflow`
    );
  } finally {
    await page.close();
  }
}

async function verifyLandscapeTouchOverlays(browser, baseUrl, tree, log = console.log) {
  const viewport = { width: 812, height: 375, hasTouch: true, isMobile: true };
  const label = `${viewport.width}x${viewport.height}`;
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.setRequestInterception(true);
  installGitHubMock(page, tree, GITHUB_MOCK_OPTIONS);
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem(
      "sveltia-cms.user",
      JSON.stringify({
        backendName: "github",
        login: "savanna",
        token: "gho_test_token"
      })
    );
  });

  try {
    await page.goto(`${baseUrl}/admin/index.html#/collections/products/entries/cleansing-spray`, {
      waitUntil: "networkidle2",
      timeout: 25000
    });
    await waitForVisibleInput(page, '.app-shell input[role="textbox"]');
    await waitForAnimationsSettled(page, ".app-shell");

    const overlayAudit = await page.evaluate(() => {
      const content = document.querySelector(".app-shell .content");
      const helpLink = document.getElementById("admin-help-link");
      const publishControl = document.getElementById("publish-now-control");
      const publishBtn = document.getElementById("publish-now-btn");
      const validationBanner = document.getElementById("cms-validation-banner");
      if (!content || !helpLink || !publishControl || !publishBtn || !validationBanner) {
        return { missing: true };
      }

      const prevPublishHidden = publishControl.hidden;
      publishControl.hidden = false;

      const prevBannerHidden = validationBanner.hidden;
      const probeBtn = document.createElement("button");
      probeBtn.type = "button";
      probeBtn.className = "cms-error-card__dismiss";
      probeBtn.textContent = "Dismiss";
      validationBanner.appendChild(probeBtn);
      validationBanner.hidden = false;

      const helpRect = helpLink.getBoundingClientRect();
      const publishRect = publishBtn.getBoundingClientRect();
      const dismissRect = probeBtn.getBoundingClientRect();
      const paddingBottom = parseFloat(window.getComputedStyle(content).paddingBottom) || 0;

      probeBtn.remove();
      validationBanner.hidden = prevBannerHidden;
      publishControl.hidden = prevPublishHidden;

      return {
        missing: false,
        paddingBottom,
        help: { width: helpRect.width, height: helpRect.height },
        publish: { width: publishRect.width, height: publishRect.height },
        dismiss: { width: dismissRect.width, height: dismissRect.height }
      };
    });

    if (overlayAudit.missing) {
      throw new Error(`[${label}] Missing overlay elements in landscape touch audit`);
    }
    if (overlayAudit.paddingBottom < 76) {
      throw new Error(
        `[${label}] Expected .app-shell .content padding-bottom >= 76px in landscape touch editor view, got ${overlayAudit.paddingBottom}px`
      );
    }
    for (const [name, rect] of [
      ["#admin-help-link", overlayAudit.help],
      ["#publish-now-btn", overlayAudit.publish],
      [".cms-error-card__dismiss", overlayAudit.dismiss]
    ]) {
      if (rect.width < 43.5 || rect.height < 43.5) {
        throw new Error(
          `[${label}] ${name} below 44x44px on landscape touch viewport: ${JSON.stringify(rect)}`
        );
      }
    }

    await verifyEditorScrollAndClaimsDismiss(page, label, true);

    const auditSidebarAtMaxScroll = async (routeHash) => {
      await navigateHash(page, routeHash);
      await page.waitForFunction(
        () => {
          const sidebar = document.querySelector(
            '.app-shell .primary-sidebar [role="tree"], .app-shell .primary-sidebar [role="listbox"]'
          );
          if (!sidebar) return false;
          const items = sidebar.querySelectorAll(
            '[role="treeitem"], button[role="option"][data-label]'
          );
          return items.length >= 2;
        },
        { timeout: 12000 }
      );
      await waitForAnimationsSettled(page, ".app-shell .primary-sidebar");

      return page.evaluate(() => {
        const sidebar = document.querySelector(
          '.app-shell .primary-sidebar [role="tree"], .app-shell .primary-sidebar [role="listbox"]'
        );
        const items = sidebar
          ? Array.from(
              sidebar.querySelectorAll('[role="treeitem"], button[role="option"][data-label]')
            )
          : [];
        const lastItem = items[items.length - 1];
        const fulfillment = document.getElementById("fulfillment-toggle");
        const help = document.getElementById("admin-help-link");
        if (!sidebar || !lastItem || !fulfillment || !help) {
          return {
            missing: {
              sidebar: !sidebar,
              lastItem: !lastItem,
              fulfillment: !fulfillment,
              help: !help
            }
          };
        }

        sidebar.scrollTo({ top: sidebar.scrollHeight, behavior: "instant" });
        const maxScrollTop = sidebar.scrollTop;
        const sidebarCs = window.getComputedStyle(sidebar);
        const sidebarPaddingBottom = parseFloat(sidebarCs.paddingBottom) || 0;
        const sidebarRect = sidebar.getBoundingClientRect();
        const lastRect = lastItem.getBoundingClientRect();
        const fulfillmentCs = window.getComputedStyle(fulfillment);
        const fulfillmentRect = fulfillment.getBoundingClientRect();
        const helpCs = window.getComputedStyle(help);
        const helpRect = help.getBoundingClientRect();

        const overlapArea = (a, b) => {
          if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return 0;
          const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
          const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          return w * h;
        };

        const cx = lastRect.left + lastRect.width / 2;
        const cy = lastRect.top + lastRect.height / 2;
        const hitEl = document.elementFromPoint(cx, cy);
        const describeEl = (el) =>
          el ? `${el.tagName.toLowerCase()}#${el.id || ""}.${el.className || ""}` : "null";

        return {
          hash: window.location.hash,
          itemCount: items.length,
          lastItemLabel: (lastItem.getAttribute("data-label") || lastItem.textContent || "")
            .trim()
            .replace(/\s+/g, " "),
          maxScrollTop,
          sidebarPaddingBottom,
          innerHeight: window.innerHeight,
          sidebarBottom: sidebarRect.bottom,
          lastRect: {
            top: lastRect.top,
            bottom: lastRect.bottom,
            left: lastRect.left,
            right: lastRect.right,
            width: lastRect.width,
            height: lastRect.height
          },
          fulfillment: {
            view: fulfillment.getAttribute("data-cms-view"),
            display: fulfillmentCs.display,
            width: fulfillmentRect.width,
            height: fulfillmentRect.height,
            top: fulfillmentRect.top,
            bottom: fulfillmentRect.bottom
          },
          help: {
            view: help.getAttribute("data-cms-view"),
            display: helpCs.display,
            width: helpRect.width,
            height: helpRect.height,
            top: helpRect.top,
            bottom: helpRect.bottom,
            bottomGap: window.innerHeight - helpRect.bottom
          },
          overlapWithFulfillment: overlapArea(lastRect, fulfillmentRect),
          overlapWithHelp: overlapArea(lastRect, helpRect),
          overlapBetweenPills: overlapArea(helpRect, fulfillmentRect),
          centerHitsLastItem:
            hitEl === lastItem || lastItem.contains(hitEl) || (hitEl && hitEl.contains(lastItem)),
          hitDesc: describeEl(hitEl)
        };
      });
    };

    const listSidebar = await auditSidebarAtMaxScroll("#/collections/products");
    if (listSidebar.missing) {
      throw new Error(
        `[${label}] Missing elements in landscape #/collections/products sidebar audit: ${JSON.stringify(listSidebar.missing)}`
      );
    }
    if (listSidebar.maxScrollTop <= 0 || listSidebar.sidebarPaddingBottom < 120) {
      throw new Error(
        `[${label}] Expected scrollable sidebar with padding-bottom >= 120px on #/collections/products, got scrollTop=${listSidebar.maxScrollTop}, paddingBottom=${listSidebar.sidebarPaddingBottom}px`
      );
    }
    if (listSidebar.fulfillment.view !== "collection-list") {
      throw new Error(
        `[${label}] Expected #fulfillment-toggle data-cms-view="collection-list" on #/collections/products: ${JSON.stringify(listSidebar.fulfillment)}`
      );
    }
    if (
      listSidebar.fulfillment.display === "none" ||
      listSidebar.fulfillment.width < 43.5 ||
      listSidebar.fulfillment.height < 43.5
    ) {
      throw new Error(
        `[${label}] Expected #fulfillment-toggle visible (>=44x44px) on #/collections/products at 812x375: ${JSON.stringify(listSidebar.fulfillment)}`
      );
    }
    if (
      listSidebar.help.display === "none" ||
      listSidebar.help.width < 43.5 ||
      listSidebar.help.height < 43.5
    ) {
      throw new Error(
        `[${label}] Expected #admin-help-link visible (>=44x44px) on #/collections/products at 812x375: ${JSON.stringify(listSidebar.help)}`
      );
    }
    if (
      listSidebar.overlapBetweenPills > 0 ||
      listSidebar.help.bottom >= listSidebar.fulfillment.top
    ) {
      throw new Error(
        `[${label}] Expected #admin-help-link stacked cleanly above #fulfillment-toggle without overlap on #/collections/products: help=${JSON.stringify(listSidebar.help)}, fulfillment=${JSON.stringify(listSidebar.fulfillment)}`
      );
    }
    if (listSidebar.overlapWithFulfillment > 0 || listSidebar.overlapWithHelp > 0) {
      throw new Error(
        `[${label}] Last sidebar option overlapped fixed pills on #/collections/products: ${JSON.stringify(listSidebar)}`
      );
    }
    if (!listSidebar.centerHitsLastItem) {
      throw new Error(
        `[${label}] elementFromPoint on last sidebar option (${listSidebar.lastItemLabel}) was intercepted by ${listSidebar.hitDesc} on #/collections/products: ${JSON.stringify(listSidebar)}`
      );
    }

    await page.click("#fulfillment-toggle");
    await page.waitForFunction(
      () => {
        const ws = document.getElementById("fulfillment-workspace");
        if (!ws || ws.hidden) return false;
        const rect = ws.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      },
      { timeout: 6000 }
    );
    await page.click("#fulfillment-close");
    await page.waitForFunction(
      () => {
        const ws = document.getElementById("fulfillment-workspace");
        return Boolean(ws && ws.hidden);
      },
      { timeout: 6000 }
    );

    await navigateHash(page, "#/assets");
    await page.waitForFunction(
      () => {
        const help = document.getElementById("admin-help-link");
        return Boolean(help && help.getAttribute("data-cms-view") === "tab-bar");
      },
      { timeout: 12000 }
    );
    await waitForAnimationsSettled(page, "#admin-help-link");

    const assetsAudit = await page.evaluate(() => {
      const fulfillment = document.getElementById("fulfillment-toggle");
      const help = document.getElementById("admin-help-link");
      if (!fulfillment || !help) return { missing: true };
      const fulfillmentCs = window.getComputedStyle(fulfillment);
      const fulfillmentRect = fulfillment.getBoundingClientRect();
      const helpCs = window.getComputedStyle(help);
      const helpRect = help.getBoundingClientRect();
      return {
        missing: false,
        fulfillment: {
          view: fulfillment.getAttribute("data-cms-view"),
          display: fulfillmentCs.display,
          width: fulfillmentRect.width,
          height: fulfillmentRect.height
        },
        help: {
          view: help.getAttribute("data-cms-view"),
          display: helpCs.display,
          width: helpRect.width,
          height: helpRect.height,
          bottomGap: window.innerHeight - helpRect.bottom
        }
      };
    });
    if (assetsAudit.missing) {
      throw new Error(`[${label}] Missing pill elements on #/assets at 812x375`);
    }
    if (
      assetsAudit.fulfillment.display !== "none" ||
      assetsAudit.fulfillment.width > 0 ||
      assetsAudit.fulfillment.height > 0
    ) {
      throw new Error(
        `[${label}] Expected #fulfillment-toggle hidden on #/assets (tab-bar) at 812x375: ${JSON.stringify(assetsAudit.fulfillment)}`
      );
    }
    if (
      assetsAudit.help.display === "none" ||
      assetsAudit.help.width < 43.5 ||
      assetsAudit.help.height < 43.5 ||
      assetsAudit.help.bottomGap < 10 ||
      assetsAudit.help.bottomGap > 20
    ) {
      throw new Error(
        `[${label}] Expected #admin-help-link visible (>=44x44px) and docked near 14px on #/assets at 812x375: ${JSON.stringify(assetsAudit.help)}`
      );
    }

    if (pageErrors.length > 0) {
      throw new Error(`[${label}] Uncaught page errors: ${pageErrors.join("; ")}`);
    }

    log(
      `  ✓ ${label} landscape touch overlays: #admin-help-link=${Math.round(overlayAudit.help.width)}x${Math.round(overlayAudit.help.height)}, #publish-now-btn=${Math.round(overlayAudit.publish.width)}x${Math.round(overlayAudit.publish.height)}, .cms-error-card__dismiss=${Math.round(overlayAudit.dismiss.width)}x${Math.round(overlayAudit.dismiss.height)}, paddingBottom=${Math.round(overlayAudit.paddingBottom)}px; collection-list pills stacked (${Math.round(listSidebar.sidebarPaddingBottom)}px clearance, workspace opens) & #/assets Help docked at ${Math.round(assetsAudit.help.bottomGap)}px`
    );
  } finally {
    await page.close();
  }
}

async function verifyDesktopBaseline(browser, baseUrl, tree, log = console.log) {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  installGitHubMock(page, tree, GITHUB_MOCK_OPTIONS);
  await page.setViewport({ width: 1280, height: 800 });
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem(
      "sveltia-cms.user",
      JSON.stringify({
        backendName: "github",
        login: "savanna",
        token: "gho_test_token"
      })
    );
  });

  try {
    await page.goto(`${baseUrl}/admin/index.html#/collections/products/entries/cleansing-spray`, {
      waitUntil: "networkidle2",
      timeout: 25000
    });
    await waitForVisibleInput(page, '.app-shell input[role="textbox"]');
    await page.waitForFunction(
      () => {
        const f = document.querySelector("iframe");
        return (
          f &&
          f.contentDocument &&
          f.contentDocument.querySelectorAll(".cms-preview-theme-btn").length === 2
        );
      },
      { timeout: 10000 }
    );
    await waitForIframeAnimationsSettled(page, "iframe");

    const desktop = await page.evaluate(() => {
      const input = document.querySelector('.app-shell input[role="textbox"]');
      const backBtn = document.querySelector(
        '.app-shell [role="toolbar"] button[aria-label="Cancel Editing"]'
      );
      const checkbox = document.querySelector('.app-shell button[role="checkbox"]');
      const iframe = document.querySelector("iframe");
      const themeBtn = iframe.contentDocument.querySelector(".cms-preview-theme-btn");
      const content = document.querySelector(".app-shell .content");
      const helpLink = document.getElementById("admin-help-link");
      const publishControl = document.getElementById("publish-now-control");
      const publishBtn = document.getElementById("publish-now-btn");
      const prevPublishHidden = publishControl ? publishControl.hidden : true;
      if (publishControl) publishControl.hidden = false;
      const helpHeight = helpLink ? helpLink.getBoundingClientRect().height : 0;
      const publishHeight = publishBtn ? publishBtn.getBoundingClientRect().height : 0;
      const contentPaddingBottom = content
        ? parseFloat(window.getComputedStyle(content).paddingBottom) || 0
        : 0;
      if (publishControl) publishControl.hidden = prevPublishHidden;
      return {
        inputFontSize: parseFloat(window.getComputedStyle(input).fontSize),
        inputHeight: input.getBoundingClientRect().height,
        backHeight: backBtn.getBoundingClientRect().height,
        checkboxHeight: checkbox ? checkbox.getBoundingClientRect().height : 0,
        themeBtnHeight: themeBtn.getBoundingClientRect().height,
        helpHeight,
        publishHeight,
        contentPaddingBottom
      };
    });

    if (
      desktop.inputFontSize !== 15 ||
      desktop.inputHeight > 36 ||
      desktop.backHeight > 36 ||
      desktop.checkboxHeight === 0 ||
      desktop.checkboxHeight > 24 ||
      desktop.themeBtnHeight > 32 ||
      desktop.helpHeight === 0 ||
      desktop.helpHeight > 36 ||
      desktop.publishHeight === 0 ||
      desktop.publishHeight > 36 ||
      desktop.contentPaddingBottom < 62 ||
      desktop.contentPaddingBottom > 66
    ) {
      throw new Error(`Desktop 1280x800 baseline altered unexpectedly: ${JSON.stringify(desktop)}`);
    }

    await verifyEditorScrollAndClaimsDismiss(page, "1280x800", false);

    log(
      `  ✓ 1280x800 desktop baseline unchanged (input=${desktop.inputFontSize}px/${Math.round(desktop.inputHeight)}px, toolbar=${Math.round(desktop.backHeight)}px, previewBtn=${Math.round(desktop.themeBtnHeight)}px, help=${Math.round(desktop.helpHeight)}px, publish=${Math.round(desktop.publishHeight)}px, paddingBottom=${Math.round(desktop.contentPaddingBottom)}px) + Product ID scroll clearance & claims dismiss verified`
    );
  } finally {
    await page.close();
  }
}

async function verifyCollectionListPublishDockClearance(
  browser,
  baseUrl,
  tree,
  viewport,
  log = console.log
) {
  const label = `${viewport.width}x${viewport.height}`;
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.setRequestInterception(true);
  installGitHubMock(page, tree, GITHUB_MOCK_OPTIONS);
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem(
      "sveltia-cms.user",
      JSON.stringify({
        backendName: "github",
        login: "savanna",
        token: "gho_test_token"
      })
    );
  });

  const collectionRoutes = ["#/collections/products", "#/collections/journal"];

  try {
    for (let i = 0; i < collectionRoutes.length; i++) {
      const hash = collectionRoutes[i];
      if (i === 0) {
        await page.goto(`${baseUrl}/admin/index.html${hash}`, {
          waitUntil: "networkidle2",
          timeout: 25000
        });
      } else {
        await navigateHash(page, hash);
      }

      await page.waitForFunction(
        () => {
          const createBtn = document.querySelector('button[aria-label="Create New Entry"]');
          const dock = document.querySelector(".cms-overlay-dock");
          if (!createBtn || !dock) return false;
          const r = createBtn.getBoundingClientRect();
          return (
            r.width > 0 && r.height > 0 && dock.getAttribute("data-cms-view") === "collection-list"
          );
        },
        { timeout: 12000 }
      );
      await waitForAnimationsSettled(page, ".cms-overlay-dock");

      const audit = await page.evaluate(() => {
        const dock = document.querySelector(".cms-overlay-dock");
        const publishControl = document.getElementById("publish-now-control");
        const createBtn = document.querySelector('button[aria-label="Create New Entry"]');
        if (!dock || !publishControl || !createBtn) {
          return {
            missing: {
              dock: !dock,
              publishControl: !publishControl,
              createBtn: !createBtn
            }
          };
        }

        const prevHidden = publishControl.hidden;
        publishControl.hidden = false;

        const dockView = dock.getAttribute("data-cms-view");
        const publishRect = publishControl.getBoundingClientRect();
        const createRect = createBtn.getBoundingClientRect();

        const overlapWidth = Math.max(
          0,
          Math.min(publishRect.right, createRect.right) -
            Math.max(publishRect.left, createRect.left)
        );
        const overlapHeight = Math.max(
          0,
          Math.min(publishRect.bottom, createRect.bottom) -
            Math.max(publishRect.top, createRect.top)
        );
        const overlapArea = overlapWidth * overlapHeight;

        const cx = createRect.left + createRect.width / 2;
        const cy = createRect.top + createRect.height / 2;
        const hitCenter = document.elementFromPoint(cx, cy);
        const describeEl = (el) =>
          el ? `${el.tagName.toLowerCase()}#${el.id || ""}.${el.className || ""}` : "null";

        const result = {
          dockView,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          publishRect: {
            top: publishRect.top,
            bottom: publishRect.bottom,
            left: publishRect.left,
            right: publishRect.right,
            width: publishRect.width,
            height: publishRect.height
          },
          createRect: {
            top: createRect.top,
            bottom: createRect.bottom,
            left: createRect.left,
            right: createRect.right,
            width: createRect.width,
            height: createRect.height
          },
          overlapArea,
          centerHitsCreate: hitCenter === createBtn || createBtn.contains(hitCenter),
          hitCenterDesc: describeEl(hitCenter)
        };

        publishControl.hidden = prevHidden;
        return result;
      });

      if (audit.missing) {
        throw new Error(
          `[${label}] Missing elements on ${hash} for collection-list overlay check: ${JSON.stringify(audit.missing)}`
        );
      }
      if (audit.dockView !== "collection-list") {
        throw new Error(
          `[${label}] Expected .cms-overlay-dock data-cms-view="collection-list" on ${hash}, got "${audit.dockView}"`
        );
      }
      if (audit.publishRect.width <= 0 || audit.publishRect.height <= 0) {
        throw new Error(
          `[${label}] #publish-now-control not visible on ${hash}: ${JSON.stringify(audit.publishRect)}`
        );
      }
      if (audit.publishRect.top < 0 || audit.publishRect.bottom > audit.innerHeight + 0.5) {
        throw new Error(
          `[${label}] #publish-now-control clipped outside viewport on ${hash}: ${JSON.stringify(audit)}`
        );
      }
      if (audit.overlapArea > 0) {
        throw new Error(
          `[${label}] #publish-now-control overlaps Create New Entry button on ${hash}: ${JSON.stringify(audit)}`
        );
      }
      if (!audit.centerHitsCreate) {
        throw new Error(
          `[${label}] elementFromPoint at Create New Entry center on ${hash} was intercepted by ${audit.hitCenterDesc}: ${JSON.stringify(audit)}`
        );
      }
      if (audit.scrollWidth > audit.innerWidth + 1) {
        throw new Error(
          `[${label}] Horizontal overflow on ${hash}: scrollWidth=${audit.scrollWidth} > innerWidth=${audit.innerWidth}`
        );
      }
    }

    if (pageErrors.length > 0) {
      throw new Error(
        `[${label}] Uncaught page errors during collection-list check: ${pageErrors.join("; ")}`
      );
    }

    log(
      `  ✓ ${label}: collection-list #publish-now-control clears Create New Entry button on products & journal (0px overlap, center hit-test passed)`
    );
  } finally {
    await page.close();
  }
}

async function verifyPaginatedCollectionListOverlays(
  browser,
  baseUrl,
  paginatedTree,
  viewport,
  { expectTouchTargets, log = console.log }
) {
  const label = `${viewport.width}x${viewport.height}`;
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.setRequestInterception(true);
  installGitHubMock(page, paginatedTree, {
    ...GITHUB_MOCK_OPTIONS,
    commitOid: "paginatedbeef5678"
  });
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem(
      "sveltia-cms.user",
      JSON.stringify({
        backendName: "github",
        login: "savanna",
        token: "gho_test_token"
      })
    );
  });

  try {
    await page.goto(`${baseUrl}/admin/index.html#/collections/products`, {
      waitUntil: "networkidle2",
      timeout: 25000
    });

    await page.waitForFunction(
      () => {
        const nav = document.querySelector(".app-shell nav.pagination-bar");
        const prevBtn = nav && nav.querySelector('button[aria-label="Previous Page"]');
        const nextBtn = nav && nav.querySelector('button[aria-label="Next Page"]');
        const dock = document.querySelector(".cms-overlay-dock");
        if (!nav || !prevBtn || !nextBtn || !dock) return false;
        const navRect = nav.getBoundingClientRect();
        const nextRect = nextBtn.getBoundingClientRect();
        return (
          navRect.width > 0 &&
          navRect.height > 0 &&
          nextRect.width > 0 &&
          nextRect.height > 0 &&
          dock.getAttribute("data-cms-view") === "collection-list"
        );
      },
      { timeout: 15000 }
    );
    await waitForAnimationsSettled(page, ".app-shell nav.pagination-bar, .cms-overlay-dock");

    const audit = await page.evaluate(() => {
      const nav = document.querySelector(".app-shell nav.pagination-bar");
      const prevBtn = nav && nav.querySelector('button[aria-label="Previous Page"]');
      const nextBtn = nav && nav.querySelector('button[aria-label="Next Page"]');
      const dock = document.querySelector(".cms-overlay-dock");
      const publishControl = document.getElementById("publish-now-control");
      const publishStatus = document.getElementById("publish-now-status");
      const helpLink = document.getElementById("admin-help-link");
      const createBtn = document.querySelector('button[aria-label="Create New Entry"]');

      if (!nav || !prevBtn || !nextBtn || !dock || !publishControl || !helpLink) {
        return {
          missing: {
            nav: !nav,
            prevBtn: !prevBtn,
            nextBtn: !nextBtn,
            dock: !dock,
            publishControl: !publishControl,
            helpLink: !helpLink
          }
        };
      }

      const prevHidden = publishControl.hidden;
      const prevStatusHidden = publishStatus ? publishStatus.hidden : true;
      const prevStatusHtml = publishStatus ? publishStatus.innerHTML : "";
      publishControl.hidden = false;
      if (publishStatus) {
        publishStatus.innerHTML =
          'Unpublished changes ready — tap Publish to deploy updates to the live storefront <a href="#publish-log" class="publish-now-status__link">View details</a>';
        publishStatus.hidden = false;
      }

      const rectOf = (el) => {
        const r = el.getBoundingClientRect();
        return {
          top: r.top,
          bottom: r.bottom,
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height
        };
      };

      const overlapArea = (a, b) => {
        if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return 0;
        const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        return w * h;
      };

      const describeEl = (el) =>
        el ? `${el.tagName.toLowerCase()}#${el.id || ""}.${el.className || ""}` : "null";

      const rangeEl =
        Array.from(nav.querySelectorAll("*")).find((el) => {
          if (el.closest("button")) return false;
          const txt = (el.textContent || "").trim();
          const r = el.getBoundingClientRect();
          return /\d+.*\bof\b.*28/i.test(txt) && r.width > 0 && r.height > 0;
        }) || null;

      const navRect = rectOf(nav);
      const prevRect = rectOf(prevBtn);
      const nextRect = rectOf(nextBtn);
      const rangeRect = rangeEl ? rectOf(rangeEl) : null;
      const dockRect = rectOf(dock);
      const publishRect = rectOf(publishControl);
      const helpRect = rectOf(helpLink);
      const createRect = createBtn ? rectOf(createBtn) : null;

      const nextHit = document.elementFromPoint(
        nextRect.left + nextRect.width / 2,
        nextRect.top + nextRect.height / 2
      );
      const rangeHit = rangeRect
        ? document.elementFromPoint(
            rangeRect.left + rangeRect.width / 2,
            rangeRect.top + rangeRect.height / 2
          )
        : null;
      const createHit =
        createBtn && createRect && createRect.width > 0 && createRect.height > 0
          ? document.elementFromPoint(
              createRect.left + createRect.width / 2,
              createRect.top + createRect.height / 2
            )
          : null;

      const result = {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        navRect,
        prevRect,
        nextRect,
        rangeText: rangeEl ? (rangeEl.textContent || "").trim() : "",
        rangeRect,
        dockRect,
        publishRect,
        helpRect,
        createRect,
        overlapPublishNav: overlapArea(publishRect, navRect),
        overlapDockNav: overlapArea(dockRect, navRect),
        overlapHelpNav: overlapArea(helpRect, navRect),
        overlapHelpDock: overlapArea(helpRect, dockRect),
        overlapPublishCreate:
          createRect && createRect.width > 0 && createRect.height > 0
            ? overlapArea(publishRect, createRect)
            : 0,
        nextHitsNextBtn: nextHit === nextBtn || nextBtn.contains(nextHit),
        nextHitDesc: describeEl(nextHit),
        rangeHitsNav: Boolean(
          rangeHit && (rangeHit === nav || nav.contains(rangeHit)) && !helpLink.contains(rangeHit)
        ),
        rangeHitDesc: describeEl(rangeHit),
        createVisible: Boolean(createRect && createRect.width > 0 && createRect.height > 0),
        createHitsCreateBtn: Boolean(
          createBtn && createHit && (createHit === createBtn || createBtn.contains(createHit))
        ),
        createHitDesc: describeEl(createHit)
      };

      publishControl.hidden = prevHidden;
      if (publishStatus) {
        publishStatus.innerHTML = prevStatusHtml;
        publishStatus.hidden = prevStatusHidden;
      }
      return result;
    });

    if (audit.missing) {
      throw new Error(
        `[${label}] Missing elements in paginated collection-list audit: ${JSON.stringify(audit.missing)}`
      );
    }
    if (!audit.rangeRect) {
      throw new Error(
        `[${label}] Missing pagination range label (expected "of 28") inside nav.pagination-bar`
      );
    }
    if (audit.publishRect.top < 0 || audit.publishRect.bottom > audit.innerHeight + 0.5) {
      throw new Error(
        `[${label}] #publish-now-control clipped outside viewport on paginated list: ${JSON.stringify(audit.publishRect)}`
      );
    }
    if (audit.helpRect.top < 0 || audit.helpRect.bottom > audit.innerHeight + 0.5) {
      throw new Error(
        `[${label}] #admin-help-link clipped outside viewport on paginated list: ${JSON.stringify(audit.helpRect)}`
      );
    }
    if (audit.overlapPublishNav > 0 || audit.overlapDockNav > 0) {
      throw new Error(
        `[${label}] Overlay dock overlaps nav.pagination-bar: publish=${JSON.stringify(audit.publishRect)}, nav=${JSON.stringify(audit.navRect)}`
      );
    }
    if (audit.overlapHelpNav > 0) {
      throw new Error(
        `[${label}] #admin-help-link overlaps nav.pagination-bar: help=${JSON.stringify(audit.helpRect)}, nav=${JSON.stringify(audit.navRect)}`
      );
    }
    if (audit.overlapHelpDock > 0) {
      throw new Error(
        `[${label}] #admin-help-link collides with .cms-overlay-dock on paginated list: help=${JSON.stringify(audit.helpRect)}, dock=${JSON.stringify(audit.dockRect)}`
      );
    }
    if (audit.createVisible && (audit.overlapPublishCreate > 0 || !audit.createHitsCreateBtn)) {
      throw new Error(
        `[${label}] Create New Entry blocked on paginated list (overlap=${audit.overlapPublishCreate}, hit=${audit.createHitDesc}): publish=${JSON.stringify(audit.publishRect)}, create=${JSON.stringify(audit.createRect)}`
      );
    }
    if (!audit.nextHitsNextBtn) {
      throw new Error(
        `[${label}] Next Page button center intercepted by ${audit.nextHitDesc}: next=${JSON.stringify(audit.nextRect)}, publish=${JSON.stringify(audit.publishRect)}`
      );
    }
    if (!audit.rangeHitsNav) {
      throw new Error(
        `[${label}] Pagination range label "${audit.rangeText}" center intercepted by ${audit.rangeHitDesc}: range=${JSON.stringify(audit.rangeRect)}, help=${JSON.stringify(audit.helpRect)}`
      );
    }
    if (expectTouchTargets) {
      if (
        audit.prevRect.width < 43.5 ||
        audit.prevRect.height < 43.5 ||
        audit.nextRect.width < 43.5 ||
        audit.nextRect.height < 43.5
      ) {
        throw new Error(
          `[${label}] Pagination buttons below 44x44px touch target: prev=${Math.round(audit.prevRect.width)}x${Math.round(audit.prevRect.height)}, next=${Math.round(audit.nextRect.width)}x${Math.round(audit.nextRect.height)}`
        );
      }
    } else if (
      audit.prevRect.width > 36 ||
      audit.prevRect.height > 36 ||
      audit.nextRect.width > 36 ||
      audit.nextRect.height > 36
    ) {
      throw new Error(
        `[${label}] Desktop fine-pointer pagination buttons unexpectedly enlarged: prev=${Math.round(audit.prevRect.width)}x${Math.round(audit.prevRect.height)}, next=${Math.round(audit.nextRect.width)}x${Math.round(audit.nextRect.height)}`
      );
    }
    if (audit.scrollWidth > audit.innerWidth + 1) {
      throw new Error(
        `[${label}] Horizontal overflow on paginated collection list: scrollWidth=${audit.scrollWidth} > innerWidth=${audit.innerWidth}`
      );
    }
    if (pageErrors.length > 0) {
      throw new Error(
        `[${label}] Uncaught page errors on paginated collection list: ${pageErrors.join("; ")}`
      );
    }

    log(
      `  ✓ ${label}: paginated collection-list overlays clear nav.pagination-bar ("${audit.rangeText}", 0px overlap, Next Page=${Math.round(audit.nextRect.width)}x${Math.round(audit.nextRect.height)}px, Previous Page=${Math.round(audit.prevRect.width)}x${Math.round(audit.prevRect.height)}px, hit-tests passed)`
    );
  } finally {
    await page.close();
  }
}

async function verifyJournalSwitchCase(context, baseUrl, tree, enableJournal, contentText, vp) {
  const page = await context.newPage();
  await page.setRequestInterception(true);
  installGitHubMock(page, tree, {
    ...GITHUB_MOCK_OPTIONS,
    commitOid: enableJournal ? "journalon1234" : "journaloff1234",
    contentJsonOverride: contentText
  });
  await page.setViewport(vp.viewport);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem(
      "sveltia-cms.user",
      JSON.stringify({
        backendName: "github",
        login: "savanna",
        token: "gho_test_token"
      })
    );
  });

  try {
    await page.goto(`${baseUrl}/admin/index.html#/collections`, {
      waitUntil: "networkidle2",
      timeout: 25000
    });
    await page.waitForFunction(
      () => document.querySelectorAll('div[role="treeitem"][data-label]').length > 0,
      { timeout: 15000 }
    );
    await waitForAnimationsSettled(page, ".app-shell");

    const sidebarState = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('div[role="treeitem"][data-label]'));
      const clean = (s) => (s || "").replace(/[⁨⁩]/g, "").trim();
      const journalRow = rows.find((el) => clean(el.getAttribute("data-label")) === "Journal");
      const journalVisible = journalRow
        ? window.getComputedStyle(journalRow).display !== "none" &&
          journalRow.getBoundingClientRect().width > 0 &&
          journalRow.getBoundingClientRect().height > 0
        : false;

      const controls = Array.from(
        document.querySelectorAll(
          'button, a[role="tab"], [role="menuitem"], [role="button"], [role="tab"]'
        )
      );
      const shopBtn = controls.find(
        (el) => clean(el.getAttribute("aria-label") || el.textContent) === "Shop & Pages"
      );
      return {
        foundJournalRow: Boolean(journalRow),
        journalVisible,
        shopTitle: shopBtn ? shopBtn.getAttribute("title") || "" : null
      };
    });

    if (!sidebarState.foundJournalRow) {
      throw new Error(
        `[${vp.name} enableJournal=${enableJournal}] Expected div[role="treeitem"][data-label="Journal"] in Sveltia sidebar`
      );
    }
    if (sidebarState.journalVisible !== enableJournal) {
      throw new Error(
        `[${vp.name} enableJournal=${enableJournal}] Expected Journal row visible=${enableJournal}, got ${sidebarState.journalVisible}`
      );
    }
    if (sidebarState.shopTitle !== null) {
      const hasJournalPosts = sidebarState.shopTitle.includes("journal posts");
      if (hasJournalPosts !== enableJournal) {
        throw new Error(
          `[${vp.name} enableJournal=${enableJournal}] Shop & Pages tooltip mismatch: "${sidebarState.shopTitle}"`
        );
      }
    } else if (vp.isDesktop) {
      throw new Error(
        `[${vp.name} enableJournal=${enableJournal}] Expected Shop & Pages button on desktop`
      );
    }

    if (vp.isDesktop) {
      await navigateHash(page, "#/collections/_singletons/entries/content");
      await page.waitForFunction(
        () => {
          const f = document.querySelector("iframe");
          return (
            f &&
            f.contentDocument &&
            f.contentDocument.querySelector('[data-flag-key="enableJournal"]') &&
            f.contentDocument.querySelector('[data-content-section="journal"]')
          );
        },
        { timeout: 15000 }
      );
      await waitForIframeAnimationsSettled(page, "iframe");

      const previewState = await page.evaluate(() => {
        const doc = document.querySelector("iframe").contentDocument;
        const flagEl = doc.querySelector('[data-flag-key="enableJournal"]');
        const journalCard = doc.querySelector('[data-content-section="journal"]');
        const banner = journalCard
          ? journalCard.querySelector('.cms-banner-bar.cms-banner-draft[role="status"]')
          : null;
        return {
          flagOn: flagEl ? flagEl.getAttribute("data-flag-on") : null,
          flagMuted: flagEl ? flagEl.classList.contains("is-muted") : false,
          hasBanner: Boolean(banner),
          bannerText: banner ? banner.textContent.trim() : ""
        };
      });

      if (previewState.flagOn !== String(enableJournal)) {
        throw new Error(
          `[enableJournal=${enableJournal}] Expected Journal (Blog) data-flag-on="${enableJournal}", got "${previewState.flagOn}"`
        );
      }
      if (previewState.flagMuted !== !enableJournal) {
        throw new Error(
          `[enableJournal=${enableJournal}] Expected Journal (Blog) is-muted=${!enableJournal}, got ${previewState.flagMuted}`
        );
      }
      if (previewState.hasBanner !== !enableJournal) {
        throw new Error(
          `[enableJournal=${enableJournal}] Expected Journal Page off-state banner=${!enableJournal}, got ${previewState.hasBanner}`
        );
      }
      if (!enableJournal && !previewState.bannerText.includes("Site · Show the Journal (blog)")) {
        throw new Error(
          `[enableJournal=false] Unexpected Journal Page off-state banner text: "${previewState.bannerText}"`
        );
      }
    }
  } finally {
    await page.close();
  }
}

async function withContexts(browser, count, fn) {
  const contexts = [];
  try {
    for (let i = 0; i < count; i++) {
      contexts.push(await browser.createBrowserContext());
    }
    return await fn(contexts);
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
  }
}

async function runPoolWithContexts(tasks, contexts) {
  if (!tasks.length || !contexts.length) return [];
  const results = new Array(tasks.length);
  try {
    await runWorkerPool(
      tasks,
      contexts.length,
      async (task, idx, workerIdx) => {
        // One BrowserContext per concurrent worker slot avoids Sveltia IndexedDB upgrade deadlocks
        // while keeping each slot's cache warm for the group's commitOid tree.
        const ctx = contexts[workerIdx];
        const logs = [];
        const log = (...args) => logs.push(args.join(" "));
        try {
          await task.fn(ctx, log);
          results[idx] = {
            order: task.order,
            logs,
            passed: true,
            failed: false,
            error: null
          };
        } catch (err) {
          results[idx] = {
            order: task.order,
            logs,
            passed: false,
            failed: true,
            error: err
          };
          throw err;
        }
      },
      { stopOnError: true }
    );
  } catch {
    // Failure details are captured in results[] and rethrown by flushBufferedResults().
  }
  return results.filter(Boolean);
}

function flushBufferedResults(allResults) {
  const ordered = allResults.slice().sort((a, b) => a.order - b.order);
  let firstError = null;
  for (const res of ordered) {
    for (const line of res.logs) {
      console.log(line);
    }
    if (res.failed && !firstError) {
      firstError = res.error;
    }
  }
  return firstError;
}

async function verifyJournalSwitchSidebarAndPreview(browser, baseUrl, baseTree, log = console.log) {
  const rawContent = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, CONTENT_MOCK_FILE.fixturePath), "utf8")
  );
  const viewports = [
    { name: "desktop-1280x800", viewport: { width: 1280, height: 800 }, isDesktop: true },
    { name: "mobile-360x640", viewport: MOTO_G5_PORTRAIT, isDesktop: false }
  ];

  const makeJournalTree = (enableJournal) => {
    const contentDoc = {
      ...rawContent,
      site: {
        ...(rawContent.site || {}),
        enableJournal
      }
    };
    const contentText = JSON.stringify(contentDoc, null, 2);
    const contentBuf = Buffer.from(contentText, "utf8");
    const contentSha = crypto.createHash("sha1").update(contentBuf).digest("hex");
    const tree = baseTree.map((entry) =>
      entry.path === CONTENT_REPO_PATH
        ? { ...entry, sha: contentSha, size: contentBuf.length, text: contentText }
        : entry
    );
    return { tree, contentText };
  };

  const journalOff = makeJournalTree(false);
  const journalOn = makeJournalTree(true);

  const runBranch = async (ctx, bundle, enableJournal) => {
    for (const vp of viewports) {
      await verifyJournalSwitchCase(
        ctx,
        baseUrl,
        bundle.tree,
        enableJournal,
        bundle.contentText,
        vp
      );
    }
  };

  if (CONCURRENCY === 1) {
    await withContexts(browser, 1, ([ctx]) => runBranch(ctx, journalOff, false));
    await withContexts(browser, 1, ([ctx]) => runBranch(ctx, journalOn, true));
  } else {
    // Separate contexts keep IndexedDB isolated per commitOid tree and avoid concurrent open() blocking.
    await withContexts(browser, 2, async ([journalOffCtx, journalOnCtx]) => {
      const settled = await Promise.allSettled([
        runBranch(journalOffCtx, journalOff, false),
        runBranch(journalOnCtx, journalOn, true)
      ]);
      const rejected = settled.find((s) => s.status === "rejected");
      if (rejected) throw rejected.reason;
    });
  }

  log(
    "  ✓ Journal switch parity verified on desktop (1280x800) & mobile (360x640) for enableJournal=false and true"
  );
}

async function runCmsUsabilitySuite(label, runnerFn) {
  console.log(`Starting ${label}...`);
  const tree = buildMockTree(MOCK_REPO_FILES, ROOT_DIR);
  const adminCsp = readAdminCsp(ROOT_DIR);
  const server = createStaticServer(ROOT_DIR, {
    headers: (info) =>
      info.pathname.startsWith("/admin") ? { "Content-Security-Policy": adminCsp } : {}
  });
  let browser;
  try {
    await listenLoopback(server, 0);
    const { port } = server.address();
    const baseUrl = `http://localhost:${port}`;

    browser = await launchBrowser();
    await runnerFn({ browser, baseUrl, tree, launchBrowser });
    console.log(`${label} passed.`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

module.exports = {
  CONCURRENCY,
  IPHONE_SE_PORTRAIT,
  MOTO_G5_PORTRAIT,
  MOTO_G5_LANDSCAPE,
  isTransientExecutionContextError,
  withTransientEvalRetry,
  buildPaginatedMockTree,
  withContexts,
  runPoolWithContexts,
  flushBufferedResults,
  runCmsUsabilitySuite,
  verifyMobileViewport,
  verifyCollectionListPublishDockClearance,
  verifyFulfillmentMobileErgonomics,
  verifyCoarseTabletOverlays,
  verifyLandscapePhoneDockAndDialog,
  verifyLandscapeTouchOverlays,
  verifyDesktopBaseline,
  verifyJournalSwitchSidebarAndPreview,
  verifyPaginatedCollectionListOverlays
};
