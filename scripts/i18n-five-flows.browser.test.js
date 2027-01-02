/**
 * @fileoverview Browser test for Spanish (es) localization and live en<->es
 * language switching across the 5 high-intent conversion flows:
 *   1. Promo banner & cart drawer staged promo detail
 *   2. Mobile sticky variant trigger on PDP
 *   3. PDP bundle jump link, bundle cards, custom-box callout & missing-option alert
 *   4. Product comparison tray, modal, table, badges & card buttons
 *   5. Custom box builder progress slots, summary, checkbox aria-labels & missing-choice alert
 *
 * Run: PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome node scripts/i18n-five-flows.browser.test.js
 * Set CAPTURE_SCREENSHOTS=1 to save verification screenshots to /tmp/.
 */

"use strict";

const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const { waitForAnimationFrames, waitForFontsReady } = require("./lib/browser-readiness.js");

const ROOT = path.resolve(__dirname, "..");
const CAPTURE = process.env.CAPTURE_SCREENSHOTS === "1";

let passed = 0;
let failed = 0;

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log("  ✓ " + desc);
  } else {
    failed++;
    console.error("  ✗ " + desc + (extra ? " -- " + extra : ""));
  }
}

async function waitForSpanish(page) {
  await page.waitForFunction(
    () =>
      document.documentElement.getAttribute("lang") === "es" &&
      typeof window.YL_T === "function" &&
      window.YL_T("promo.bannerSaved", null, "") !== "",
    { timeout: 10000 }
  );
  await waitForFontsReady(page);
  await waitForAnimationFrames(page, 3);
}

async function switchLang(page, lang) {
  await page.evaluate((target) => {
    if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
      window.YL_TRANSLATOR.setLanguage(target);
    }
  }, lang);
  await page.waitForFunction(
    (target) => document.documentElement.getAttribute("lang") === target,
    { timeout: 10000 },
    lang
  );
  await waitForFontsReady(page);
  await waitForAnimationFrames(page, 3);
}

async function openCartDrawer(page) {
  await page.evaluate(() => {
    const btn = document.querySelector(".cart-toggle, [data-yl-cart-open]");
    if (btn) btn.click();
    else if (window.YL_CART && window.YL_CART.open) window.YL_CART.open();
  });
  await page.waitForFunction(
    () => {
      const d = document.querySelector("#yl-cart-drawer");
      if (!d || !d.textContent.trim()) return false;
      const isOpen =
        (typeof d.matches === "function" && d.matches(":popover-open")) ||
        d.getAttribute("data-open") === "true" ||
        d.classList.contains("open");
      return isOpen;
    },
    { timeout: 10000 }
  );
  await waitForAnimationFrames(page, 2);
}

async function newPage(browser, base, viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ ...viewport, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url === base + "/sw.js") return void req.abort("blockedbyclient").catch(() => {});
    if (url.startsWith(base + "/api/")) {
      return void req
        .respond({ status: 200, contentType: "application/json", body: "{}" })
        .catch(() => {});
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  await page.evaluateOnNewDocument(() => {
    try {
      localStorage.setItem("yl-lang", "es");
    } catch {
      /* ignore */
    }
  });
  return { ctx, page };
}

(async () => {
  const server = createStaticServer(ROOT);
  await listenLoopback(server, 0);
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await launchBrowser();

  try {
    // -----------------------------------------------------------------------
    // Flow 1: Promo banner & cart drawer staged promo detail
    // -----------------------------------------------------------------------
    console.log("\n[Flow 1] Promo banner & cart drawer staged promo detail");
    {
      const { ctx, page } = await newPage(browser, base, { width: 1440, height: 900 });
      await page.goto(base + "/shop.html?promo=BDAY5", { waitUntil: "networkidle0" });
      await waitForSpanish(page);

      const esBanner = await page.evaluate(() => {
        const b = document.querySelector(".yl-promo-banner");
        const dismiss = b && b.querySelector(".yl-promo-banner-dismiss");
        return {
          visible: !!(b && !b.hidden),
          text: b ? b.textContent.trim() : "",
          dismissAria: dismiss ? dismiss.getAttribute("aria-label") : ""
        };
      });
      check("1a: promo banner visible in Spanish", esBanner.visible, esBanner.text);
      check(
        "1b: promo banner keeps promo code verbatim and translates status copy",
        esBanner.text.includes("BDAY5") && /Guardado/i.test(esBanner.text),
        esBanner.text
      );
      check(
        "1c: promo banner dismiss aria-label translated in Spanish",
        esBanner.dismissAria === "Cerrar aviso promocional",
        esBanner.dismissAria
      );

      if (CAPTURE) {
        await page.screenshot({ path: "/tmp/es-flow1-promo-banner-1440.png" });
      }

      // Live switch es -> en -> es while cart drawer is closed
      await switchLang(page, "en");
      const enText = await page.evaluate(
        () => document.querySelector(".yl-promo-banner")?.textContent?.trim() || ""
      );
      check(
        "1d: live switch to EN updates closed-drawer promo banner immediately",
        /Saved/i.test(enText) && enText.includes("BDAY5"),
        enText
      );
      await switchLang(page, "es");
      const esText2 = await page.evaluate(
        () => document.querySelector(".yl-promo-banner")?.textContent?.trim() || ""
      );
      check(
        "1e: live switch back to ES updates promo banner immediately",
        /Guardado/i.test(esText2) && esText2.includes("BDAY5"),
        esText2
      );

      // Open cart drawer and verify staged detail is Spanish
      await openCartDrawer(page);
      const stagedDetail = await page.evaluate(
        () => document.querySelector("#yl-cart-drawer")?.textContent || ""
      );
      check(
        "1f: cart drawer shows Spanish staged promo copy",
        /Guardado/i.test(stagedDetail) && stagedDetail.includes("BDAY5"),
        stagedDetail.slice(0, 240)
      );
      await ctx.close();
    }

    // -----------------------------------------------------------------------
    // Flow 2 & 3: Mobile sticky variant trigger + PDP bundles & missing-option alert
    // -----------------------------------------------------------------------
    console.log("\n[Flow 2 & 3] Mobile sticky variant trigger & PDP bundles");
    {
      const { ctx, page } = await newPage(browser, base, { width: 390, height: 844 });
      await page.goto(base + "/products/frankincense-salve.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);

      // Scroll down to trigger mobile sticky bar
      await page.evaluate(() => window.scrollTo(0, 900));
      await waitForAnimationFrames(page, 4);

      const stickyEs = await page.evaluate(() => {
        const el = document.querySelector(".pdp-sticky-variant-trigger-text");
        return el ? el.textContent.trim() : "";
      });
      check(
        "2a: mobile sticky variant trigger translates variant label to Spanish (Tamaño:)",
        /Tama[ñn]o:/i.test(stickyEs) && !/\bSize:/i.test(stickyEs),
        stickyEs
      );

      if (CAPTURE) {
        await page.screenshot({ path: "/tmp/es-flow2-mobile-sticky-390.png" });
      }

      await switchLang(page, "en");
      const stickyEn = await page.evaluate(() => {
        const el = document.querySelector(".pdp-sticky-variant-trigger-text");
        return el ? el.textContent.trim() : "";
      });
      check(
        "2b: live switch to EN updates sticky variant trigger to Size:",
        /Size:/i.test(stickyEn),
        stickyEn
      );
      await switchLang(page, "es");

      // Flow 3: PDP jump link, bundle cards, custom box callout, missing-option alert
      const pdpEs = await page.evaluate(() => {
        const jump = document.querySelector(".pdp-bundle-jump span");
        const sec = document.querySelector("#pdpBundlesSection");
        const eyebrow = sec && sec.querySelector(".eyebrow");
        const title = sec && sec.querySelector("#pdpBundlesHeading");
        const sub = sec && sec.querySelector(".pdp-bundles-sub");
        const badges = sec
          ? [...sec.querySelectorAll(".bundle-savings-badge")].map((x) => x.textContent.trim())
          : [];
        const boxTitle = sec && sec.querySelector(".pdp-custom-box-card h3");
        const boxDesc = sec && sec.querySelector(".pdp-custom-box-card p");
        const boxLink = sec && sec.querySelector(".pdp-custom-box-link");
        const shopLinks = sec
          ? [...sec.querySelectorAll(".pdp-bundle-shop-link")].map((x) => x.textContent.trim())
          : [];
        return {
          jump: jump ? jump.textContent.trim() : "",
          eyebrow: eyebrow ? eyebrow.textContent.trim() : "",
          title: title ? title.textContent.trim() : "",
          sub: sub ? sub.textContent.trim() : "",
          badges,
          boxTitle: boxTitle ? boxTitle.textContent.trim() : "",
          boxDesc: boxDesc ? boxDesc.textContent.trim() : "",
          boxLink: boxLink ? boxLink.textContent.trim() : "",
          shopLinks
        };
      });
      check(
        "3a: PDP bundle jump link translated in Spanish",
        /Ahorra/i.test(pdpEs.jump),
        pdpEs.jump
      );
      check(
        "3b: PDP bundles eyebrow translated",
        pdpEs.eyebrow === "Arma un paquete y ahorra",
        pdpEs.eyebrow
      );
      check(
        "3c: PDP bundles heading translated with product name verbatim",
        /^Ahorra en /i.test(pdpEs.title),
        pdpEs.title
      );
      check(
        "3d: PDP bundles subtitle translated",
        /set de regalo|caja personalizada/i.test(pdpEs.sub),
        pdpEs.sub
      );
      check(
        "3e: PDP savings badges translated",
        pdpEs.badges.length > 0 && pdpEs.badges.every((b) => /^Ahorra \d+%$/i.test(b)),
        JSON.stringify(pdpEs.badges)
      );
      check(
        "3f: PDP custom box callout translated",
        pdpEs.boxTitle === "Caja personalizada Elige y combina" &&
          /Empieza tu caja/i.test(pdpEs.boxDesc) &&
          pdpEs.boxLink === "Armar caja personalizada",
        JSON.stringify({ t: pdpEs.boxTitle, d: pdpEs.boxDesc, l: pdpEs.boxLink })
      );
      if (pdpEs.shopLinks.length) {
        check(
          "3g: PDP 'View in Gift Sets' link translated",
          pdpEs.shopLinks.every((l) => l === "Ver en sets de regalo"),
          JSON.stringify(pdpEs.shopLinks)
        );
      }

      // Trigger missing-option validation on a PDP bundle card (if any has variant radios)
      const bundleTest = await page.evaluate(() => {
        const card = document.querySelector("#pdpBundlesSection .bundle-card");
        if (!card) return { skipped: true };
        const radios = [...card.querySelectorAll('input[type="radio"]')];
        radios.forEach((r) => {
          r.checked = false;
        });
        const btn = card.querySelector(".bundle-add-btn");
        if (!btn) return { skipped: true };
        btn.click();
        const err = card.querySelector(".bundle-missing-msg, [role='alert']");
        return {
          skipped: false,
          hasRadios: radios.length > 0,
          errText: err && !err.hidden ? err.textContent.trim() : ""
        };
      });
      if (!bundleTest.skipped && bundleTest.hasRadios) {
        check(
          "3h: PDP bundle missing-option alert is in Spanish",
          /Elige .* antes de agregar este set\./i.test(bundleTest.errText),
          bundleTest.errText
        );
        if (CAPTURE) {
          await page.evaluate(() => {
            const sec = document.querySelector("#pdpBundlesSection");
            if (sec) sec.scrollIntoView({ behavior: "instant", block: "start" });
          });
          await waitForAnimationFrames(page, 3);
          await page.screenshot({ path: "/tmp/es-flow3-pdp-bundles-390.png" });
        }
        await switchLang(page, "en");
        const errEn = await page.evaluate(() => {
          const err = document.querySelector("#pdpBundlesSection .bundle-card [role='alert']");
          return err && !err.hidden ? err.textContent.trim() : "";
        });
        check(
          "3i: live switch to EN updates visible bundle missing-option alert",
          /Choose .* before adding this set\./i.test(errEn),
          errEn
        );
        await switchLang(page, "es");
      }
      await ctx.close();
    }

    // -----------------------------------------------------------------------
    // Flow 4: Product comparison tray, modal, table, badges & card buttons
    // -----------------------------------------------------------------------
    console.log("\n[Flow 4] Product comparison tray, modal, table & card buttons");
    {
      const { ctx, page } = await newPage(browser, base, { width: 1440, height: 900 });
      await page.goto(base + "/shop.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);

      const initialBtn = await page.evaluate(() => {
        const b = document.querySelector(".card-compare-btn");
        return b ? { text: b.textContent.trim(), aria: b.getAttribute("aria-label") || "" } : null;
      });
      check(
        "4a: card compare button starts in Spanish",
        initialBtn && /^Comparar$/i.test(initialBtn.text) && /^Comparar /i.test(initialBtn.aria),
        JSON.stringify(initialBtn)
      );

      // Click 2 compare buttons
      await page.evaluate(() => {
        const btns = [...document.querySelectorAll(".card-compare-btn")];
        if (btns[0]) btns[0].click();
        if (btns[1]) btns[1].click();
      });
      await waitForAnimationFrames(page, 3);

      const trayEs = await page.evaluate(() => {
        const bar = document.querySelector("#ylCompareBar");
        const activeBtn = document.querySelector(".card-compare-btn.is-comparing");
        return {
          visible: !!(bar && !bar.hidden),
          barAria: bar ? bar.getAttribute("aria-label") : "",
          summary: bar?.querySelector(".yl-compare-bar-summary")?.textContent?.trim() || "",
          openBtn: bar?.querySelector(".yl-compare-open-btn")?.textContent?.trim() || "",
          clearBtn: bar?.querySelector(".yl-compare-clear-btn")?.textContent?.trim() || "",
          activeText: activeBtn?.textContent?.trim() || "",
          activeAria: activeBtn?.getAttribute("aria-label") || ""
        };
      });
      check(
        "4b: compare tray visible with Spanish region aria-label",
        trayEs.visible && trayEs.barAria === "Bandeja de comparación de productos",
        JSON.stringify(trayEs)
      );
      check(
        "4c: compare tray summary & open/clear buttons in Spanish",
        trayEs.summary === "2 seleccionados" &&
          trayEs.openBtn === "Comparar (2/3)" &&
          trayEs.clearBtn === "Limpiar",
        JSON.stringify(trayEs)
      );
      check(
        "4d: active card compare button shows Comparando",
        trayEs.activeText === "Comparando" && /^Comparando /i.test(trayEs.activeAria),
        JSON.stringify(trayEs)
      );

      // Open compare modal
      await page.evaluate(() => document.querySelector(".yl-compare-open-btn")?.click());
      await waitForAnimationFrames(page, 4);

      const modalEs = await page.evaluate(() => {
        const m = document.querySelector("#ylCompareModal");
        const title = m?.querySelector("#ylCompareModalTitle")?.textContent?.trim() || "";
        const closeAria =
          m?.querySelector(".yl-compare-close-btn")?.getAttribute("aria-label") || "";
        const rowHeaders = m
          ? [...m.querySelectorAll("tbody th[scope='row']")].map((th) => th.textContent.trim())
          : [];
        const rmAria = m?.querySelector(".yl-compare-remove-btn")?.getAttribute("aria-label") || "";
        const rmText = m?.querySelector(".yl-compare-remove-btn")?.textContent?.trim() || "";
        const addBtn = m?.querySelector(".yl-add-item")?.textContent?.trim() || "";
        return { open: !!(m && m.open), title, closeAria, rowHeaders, rmAria, rmText, addBtn };
      });
      check(
        "4e: compare modal opens with Spanish title and close aria-label",
        modalEs.open &&
          modalEs.title === "Comparar productos" &&
          modalEs.closeAria === "Cerrar comparación",
        JSON.stringify(modalEs)
      );
      check(
        "4f: compare table row headers are translated in Spanish",
        modalEs.rowHeaders.includes("Precio") &&
          modalEs.rowHeaders.includes("Alérgenos y sensibilidades") &&
          modalEs.rowHeaders.includes("Fórmula") &&
          modalEs.rowHeaders.includes("Acción"),
        JSON.stringify(modalEs.rowHeaders)
      );
      check(
        "4g: compare modal remove button & aria-label translated",
        /^Quitar .* de la comparación$/i.test(modalEs.rmAria) && /Quitar/i.test(modalEs.rmText),
        JSON.stringify({ rmAria: modalEs.rmAria, rmText: modalEs.rmText })
      );

      if (CAPTURE) {
        await page.screenshot({ path: "/tmp/es-flow4-compare-modal-1440.png" });
      }

      // Live switch inside open modal es -> en -> es
      await switchLang(page, "en");
      const modalEnTitle = await page.evaluate(
        () => document.querySelector("#ylCompareModalTitle")?.textContent?.trim() || ""
      );
      const trayEnOpen = await page.evaluate(
        () => document.querySelector(".yl-compare-open-btn")?.textContent?.trim() || ""
      );
      check(
        "4h: live switch to EN updates compare modal & tray without losing state",
        modalEnTitle === "Compare Products" && trayEnOpen === "Compare (2/3)",
        modalEnTitle + " | " + trayEnOpen
      );
      await switchLang(page, "es");
      const modalEsTitle2 = await page.evaluate(
        () => document.querySelector("#ylCompareModalTitle")?.textContent?.trim() || ""
      );
      check(
        "4i: live switch back to ES restores Spanish compare modal",
        modalEsTitle2 === "Comparar productos",
        modalEsTitle2
      );

      // Close modal before Flow 5
      await page.evaluate(() => document.querySelector(".yl-compare-close-btn")?.click());
      await waitForAnimationFrames(page, 3);

      // ---------------------------------------------------------------------
      // Flow 5: Custom box builder progress slots, summary, aria-labels & alert
      // ---------------------------------------------------------------------
      console.log("\n[Flow 5] Custom box builder");
      await page.evaluate(() => {
        const sec = document.querySelector("#custom-box-section");
        if (sec) sec.scrollIntoView({ behavior: "instant", block: "center" });
      });
      await page
        .waitForSelector("#custom-box-section .custom-box-slot", { timeout: 5000 })
        .catch(() => {});
      await waitForAnimationFrames(page, 4);

      const boxInitial = await page.evaluate(() => {
        const sec = document.querySelector("#custom-box-section");
        const sub =
          sec?.querySelector(".custom-box-head p.muted, p.muted")?.textContent?.trim() || "";
        const sum = sec?.querySelector(".custom-box-summary")?.textContent?.trim() || "";
        const slots = sec
          ? [...sec.querySelectorAll(".custom-box-slot")].map((s) => s.textContent.trim())
          : [];
        const incBtn = sec?.querySelector(".custom-box-options .custom-box-inc");
        const decBtn = sec?.querySelector(".custom-box-options .custom-box-dec");
        const qtyGroup = sec?.querySelector(".custom-box-options .custom-box-stepper");
        const shareText = sec?.querySelector("#customBoxShare")?.textContent?.trim() || "";
        return {
          sub,
          sum,
          slots,
          cbAria: incBtn ? incBtn.getAttribute("aria-label") : "",
          decAria: decBtn ? decBtn.getAttribute("aria-label") : "",
          qtyAria: qtyGroup ? qtyGroup.getAttribute("aria-label") : "",
          shareText
        };
      });
      check(
        "5a: custom box subtitle translated in Spanish",
        /Elige 3–5 productos artesanales/i.test(boxInitial.sub),
        boxInitial.sub
      );
      check(
        "5b: custom box empty summary translated in Spanish",
        /Todavía no has elegido nada/i.test(boxInitial.sum),
        boxInitial.sum
      );
      check(
        "5c: custom box progress slots translated (+ Artículo 1..3, + Opcional)",
        boxInitial.slots[0] === "+ Artículo 1" &&
          boxInitial.slots[1] === "+ Artículo 2" &&
          boxInitial.slots[2] === "+ Artículo 3" &&
          boxInitial.slots.some((s) => s === "+ Opcional"),
        JSON.stringify(boxInitial.slots)
      );
      check(
        "5d: custom box stepper aria-labels and share button translated",
        /^Incluir .* en tu caja personalizada$/i.test(boxInitial.cbAria) &&
          /^Quitar uno de /i.test(boxInitial.decAria) &&
          /^Cantidad de /i.test(boxInitial.qtyAria) &&
          /^Compartir esta caja$/i.test(boxInitial.shareText),
        JSON.stringify({
          cbAria: boxInitial.cbAria,
          decAria: boxInitial.decAria,
          qtyAria: boxInitial.qtyAria,
          shareText: boxInitial.shareText
        })
      );

      // Pick 3 items (re-query each click because selection re-renders the options list)
      const picked = await page.evaluate(() => {
        for (let i = 0; i < 3; i++) {
          const btn = document.querySelectorAll(
            "#custom-box-section .custom-box-options .custom-box-inc"
          )[i];
          if (btn && !btn.disabled) btn.click();
        }
        const radios = [...document.querySelectorAll('#custom-box-section input[type="radio"]')];
        radios.forEach((r) => {
          r.checked = false;
        });
        return {
          count: document.querySelectorAll(
            "#custom-box-section .custom-box-options .custom-box-option.is-chosen"
          ).length,
          hasVariantItem: radios.length > 0
        };
      });
      await waitForAnimationFrames(page, 3);

      const boxSelected = await page.evaluate(() => {
        const sum =
          document.querySelector("#custom-box-section .custom-box-summary")?.textContent?.trim() ||
          "";
        return { sum };
      });
      check(
        "5e: custom box summary shows Spanish count & savings after picking 3 items",
        /3 de 5 artículos seleccionados/i.test(boxSelected.sum) &&
          /¡Ahorras .* \(10% de descuento\)!/i.test(boxSelected.sum),
        boxSelected.sum
      );

      if (picked.hasVariantItem) {
        await page.evaluate(() => document.querySelector("#customBoxAdd")?.click());
        await waitForAnimationFrames(page, 3);
        const boxErrEs = await page.evaluate(() => {
          const el = document.querySelector("#custom-box-section [role='alert']");
          return el && !el.hidden ? el.textContent.trim() : "";
        });
        check(
          "5f: custom box missing-choice alert is in Spanish",
          /^Elige .* — .* antes de agregar esta caja\.$/i.test(boxErrEs),
          boxErrEs
        );

        if (CAPTURE) {
          await page.screenshot({ path: "/tmp/es-flow5-custom-box-1440.png" });
        }

        // Live switch es -> en -> es preserves selected items AND updates missing-choice alert
        await switchLang(page, "en");
        const boxEnState = await page.evaluate(() => {
          const checkedCount = document.querySelectorAll(
            "#custom-box-section .custom-box-options .custom-box-option.is-chosen"
          ).length;
          const err = document.querySelector("#custom-box-section [role='alert']");
          const sum =
            document
              .querySelector("#custom-box-section .custom-box-summary")
              ?.textContent?.trim() || "";
          return { checkedCount, errText: err && !err.hidden ? err.textContent.trim() : "", sum };
        });
        check(
          "5g: live switch to EN preserves 3 selected items and translates custom box summary & alert",
          boxEnState.checkedCount === 3 &&
            /3 of 5 (chosen|items selected)/i.test(boxEnState.sum) &&
            /^Choose .* — .* before adding this box\.$/i.test(boxEnState.errText),
          JSON.stringify(boxEnState)
        );
        await switchLang(page, "es");
        const boxEsCount = await page.evaluate(
          () =>
            document.querySelectorAll(
              "#custom-box-section .custom-box-options .custom-box-option.is-chosen"
            ).length
        );
        check(
          "5h: live switch back to ES still preserves all 3 selected items",
          boxEsCount === 3,
          String(boxEsCount)
        );
      }

      await ctx.close();
    }

    // -----------------------------------------------------------------------
    // Flow 6: Audited 17-group Spanish UI copy & ARIA labels + EN round-trip
    // -----------------------------------------------------------------------
    console.log("\n[Flow 6] Audited 17-group Spanish UI copy & ARIA labels + EN round-trip");
    {
      const { ctx, page } = await newPage(browser, base, { width: 1280, height: 800 });

      // 6a. Home page: header brand aria-label, UGC featured links, Backroad tagline
      await page.goto(base + "/index.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);
      const homeEs = await page.evaluate(() => ({
        brandAriaLookupEs:
          window.YL_TRANSLATOR?.lookupPhrase?.(
            document.querySelector("header a.brand")?.getAttribute("aria-label") || "",
            "es"
          ) || "",
        ugcTagArias: [...document.querySelectorAll(".ugc-product-tag")].map((el) =>
          el.getAttribute("aria-label")
        ),
        ugcLinks: [...document.querySelectorAll(".ugc-product-link")].map((el) =>
          el.textContent.trim()
        ),
        backroadBlurb:
          document
            .querySelector('article[data-id="backroad-soak"] .card-blurb')
            ?.textContent?.trim() || ""
      }));
      check(
        "6a: header logo aria-label resolves in Spanish dictionary while preserving brand name",
        homeEs.brandAriaLookupEs === "Inicio de Y'allternative Living",
        homeEs.brandAriaLookupEs
      );
      check(
        "6b: UGC featured product tag aria-labels translate to Spanish",
        homeEs.ugcTagArias.length === 3 &&
          homeEs.ugcTagArias.every((a) => /^Ver .+ en la tienda$/.test(a || "")),
        JSON.stringify(homeEs.ugcTagArias)
      );
      check(
        "6c: UGC featured CTA links translate to Spanish",
        homeEs.ugcLinks.length === 3 && homeEs.ugcLinks.every((t) => /^Comprar /.test(t)),
        JSON.stringify(homeEs.ugcLinks)
      );
      check(
        "6d: Backroad Recovery tagline translates to Spanish",
        homeEs.backroadBlurb.startsWith("Menta, lavanda, pimienta negra"),
        homeEs.backroadBlurb
      );

      await switchLang(page, "en");
      const homeEn = await page.evaluate(() => ({
        brandAria: document.querySelector("header a.brand")?.getAttribute("aria-label") || "",
        ugcTagArias: [...document.querySelectorAll(".ugc-product-tag")].map((el) =>
          el.getAttribute("aria-label")
        ),
        ugcLinks: [...document.querySelectorAll(".ugc-product-link")].map((el) =>
          el.textContent.trim()
        ),
        backroadBlurb:
          document
            .querySelector('article[data-id="backroad-soak"] .card-blurb')
            ?.textContent?.trim() || ""
      }));
      check(
        "6e: home page audited strings restore cleanly back to English",
        homeEn.brandAria === "Y'allternative Living home" &&
          homeEn.ugcTagArias.every((a) => /^View .+ in shop$/.test(a || "")) &&
          homeEn.ugcLinks.every((t) => /^Shop /.test(t)) &&
          homeEn.backroadBlurb.startsWith("Peppermint, lavender, black pepper"),
        JSON.stringify(homeEn)
      );
      await switchLang(page, "es");

      // 6f. Shop page: Alt-Points Rewards callout, Gift card mode aria-label, cart drawer Edit box
      await page.goto(base + "/shop.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);
      const discoveredPdps = await page.evaluate(() => {
        const reviewedHref =
          document
            .querySelector("article.card .card-rating")
            ?.closest("article.card")
            ?.querySelector("a.card-title-link")
            ?.getAttribute("href") || "";
        const threePhotoHref =
          document
            .querySelector('.card-gallery[data-count="3"] a.card-media-link')
            ?.getAttribute("href") || "";
        const giftCardHref =
          document
            .querySelector('article.card[data-category="gift-cards"] a.card-title-link')
            ?.getAttribute("href") || "";
        return { reviewedHref, threePhotoHref, giftCardHref };
      });
      await page.evaluate(() => {
        const openGiftBtn = document.querySelector("#openGiftCardModalBtn, [data-open-gift-card]");
        if (openGiftBtn) openGiftBtn.click();
      });
      await waitForAnimationFrames(page, 3);
      const shopEs = await page.evaluate(() => {
        const callout = document.querySelector("#shopLoyaltyCallout");
        const giftTabs = document.querySelector("#giftCardModal .gift-modal-tabs");
        return {
          calloutStrong: callout?.querySelector("strong")?.textContent?.trim() || "",
          calloutText: callout?.textContent?.trim() || "",
          giftModeAria: giftTabs?.getAttribute("aria-label") || ""
        };
      });
      check(
        "6f: shop Alt-Points Rewards callout translates to Spanish",
        shopEs.calloutStrong === "Recompensas Alt-Points:" &&
          shopEs.calloutText.includes("Gana 1 Alt-Point por cada dólar entero"),
        JSON.stringify(shopEs)
      );
      if (shopEs.giftModeAria) {
        check(
          "6g: shop gift card modal tablist aria-label translates to Spanish",
          shopEs.giftModeAria === "Modo de tarjeta de regalo",
          shopEs.giftModeAria
        );
      }

      // Cart drawer Edit box button: seed a schema-valid custom box in cart and open drawer
      await page.evaluate(() => {
        const cat = window.YL_PRODUCTS || {};
        const boxCfg = cat.shop?.customBox || {};
        const minBox = Number.isFinite(boxCfg.minItems) ? boxCfg.minItems : 3;
        const cats = Array.isArray(boxCfg.eligibleCategories) ? boxCfg.eligibleCategories : [];
        const openOpt = (p) => {
          const opts = p?.variants?.options;
          if (!Array.isArray(opts) || !opts.length) return null;
          return opts.find((o) => o && o.label && !o.soldOut && o.stock !== 0) || null;
        };
        const eligible = (cat.products || []).filter((p) => {
          if (
            !p ||
            p.id === "yallternative-gift-card" ||
            p.soldOut ||
            p.comingSoon ||
            p.stock === 0
          ) {
            return false;
          }
          if (cats.length && !cats.includes(p.category)) return false;
          const opts = p.variants?.options;
          if (Array.isArray(opts) && opts.length && !openOpt(p)) return false;
          return true;
        });
        const picked = [];
        const bundleVariants = {};
        for (let i = 0; i < minBox && eligible.length; i++) {
          const prod = eligible[i % eligible.length];
          picked.push(prod.id);
          const opt = openOpt(prod);
          if (opt) bundleVariants[prod.id] = opt.label;
        }
        const entry = {
          id: "custom-box",
          name: `Build Your Own Box (${picked.length} items)`,
          price: 30,
          qty: 1,
          boxProductIds: picked
        };
        if (Object.keys(bundleVariants).length) entry.bundleVariants = bundleVariants;
        localStorage.setItem("yl-cart-v1", JSON.stringify([entry]));
      });
      await page.reload({ waitUntil: "networkidle0" });
      await waitForSpanish(page);
      await openCartDrawer(page);
      const editBoxEs = await page.evaluate(
        () =>
          document.querySelector("#yl-cart-drawer .yl-cart-edit-box-btn")?.textContent?.trim() || ""
      );
      check(
        "6h: cart drawer Edit box button translates to Spanish",
        editBoxEs === "Editar caja",
        editBoxEs
      );
      await switchLang(page, "en");
      const editBoxEn = await page.evaluate(
        () =>
          document.querySelector("#yl-cart-drawer .yl-cart-edit-box-btn")?.textContent?.trim() || ""
      );
      check(
        "6i: cart drawer Edit box button restores to English",
        editBoxEn === "Edit box",
        editBoxEn
      );
      await switchLang(page, "es");

      // 6j. Events page: countdown units, carousel slide aria-labels (mobile <= 768px), Oddities Market badge & descs
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await page.goto(base + "/events.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);
      const eventsEs = await page.evaluate(() => ({
        countdownLabels: [
          ...document.querySelectorAll("#eventsCountdownBanner .countdown-label")
        ].map((el) => el.textContent.trim()),
        countdownCaption:
          document
            .querySelector("#eventsCountdownBanner .countdown-caption")
            ?.textContent?.trim() || "",
        slideArias: [
          ...document.querySelectorAll('#pastEvents [aria-roledescription="slide"]')
        ].map((el) => el.getAttribute("aria-label")),
        odditiesBadges: [...document.querySelectorAll("#upcomingEvents .event-card .card-cat")].map(
          (el) => el.textContent.trim()
        ),
        odditiesDescs: [
          ...document.querySelectorAll("#upcomingEvents .event-card .event-desc")
        ].map((el) => el.textContent.trim())
      }));
      check(
        "6j: events countdown units and caption translate to Spanish",
        eventsEs.countdownLabels.every((l) =>
          ["Día", "Días", "Hora", "Horas", "Min.", "Minutos"].includes(l)
        ) &&
          (eventsEs.countdownCaption === "para el pop-up" ||
            eventsEs.countdownCaption === "para el taller" ||
            eventsEs.countdownCaption === ""),
        JSON.stringify({ labels: eventsEs.countdownLabels, caption: eventsEs.countdownCaption })
      );
      check(
        "6k: events carousel slide aria-labels translate to Spanish",
        JSON.stringify(eventsEs.slideArias) === JSON.stringify(["1 de 3", "2 de 3", "3 de 3"]),
        JSON.stringify(eventsEs.slideArias)
      );
      check(
        "6l: Oddities Market badge and descriptions translate to Spanish",
        eventsEs.odditiesBadges.includes("Mercado de rarezas") &&
          eventsEs.odditiesDescs.includes("Mercado bajo techo con estacionamiento gratuito.") &&
          eventsEs.odditiesDescs.includes("Mercado bajo techo; horario por confirmar."),
        JSON.stringify({ badges: eventsEs.odditiesBadges, descs: eventsEs.odditiesDescs })
      );
      if (CAPTURE) {
        await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
        await waitForAnimationFrames(page, 3);
        await page.screenshot({ path: "/tmp/es-flow6-events-1280.png" });
        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
        await waitForAnimationFrames(page, 3);
      }
      await switchLang(page, "en");
      const eventsEnSlides = await page.evaluate(() =>
        [...document.querySelectorAll('#pastEvents [aria-roledescription="slide"]')].map((el) =>
          el.getAttribute("aria-label")
        )
      );
      check(
        "6m: events carousel aria-labels restore cleanly to English",
        JSON.stringify(eventsEnSlides) === JSON.stringify(["1 of 3", "2 of 3", "3 of 3"]),
        JSON.stringify(eventsEnSlides)
      );
      await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
      await switchLang(page, "es");

      // 6n. Reviews page: Sort: Most helpful and Helpful ( button prefix
      await page.goto(base + "/reviews.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);
      const reviewsEs = await page.evaluate(() => ({
        sortHelpful:
          document
            .querySelector('#reviewSortSelect option[value="helpful"]')
            ?.textContent?.trim() || "",
        helpfulBtn:
          document.querySelector(".review-helpful-btn")?.textContent?.replace(/\s+/g, " ").trim() ||
          ""
      }));
      check(
        "6n: reviews Sort: Most helpful and Helpful ( button translate to Spanish",
        reviewsEs.sortHelpful === "Ordenar: Más útiles" &&
          /^Útil \(\d+\)$/.test(reviewsEs.helpfulBtn),
        JSON.stringify(reviewsEs)
      );

      // 6o. Reviewed PDP: review search label/placeholder and With photos, 0 reviews aria-label
      check("6o-route: discovered a reviewed PDP route", Boolean(discoveredPdps.reviewedHref));
      await page.goto(base + "/" + discoveredPdps.reviewedHref.replace(/^\//, ""), {
        waitUntil: "networkidle0"
      });
      await waitForSpanish(page);
      const bugSprayEs = await page.evaluate(() => ({
        searchLabel:
          document.querySelector('label[for="pdpReviewSearchInput"]')?.textContent?.trim() || "",
        searchPlaceholder:
          document.querySelector("#pdpReviewSearchInput")?.getAttribute("placeholder") || "",
        photoFilterLookupEs:
          window.YL_TRANSLATOR?.lookupPhrase?.("With photos, 0 reviews", "es") || ""
      }));
      check(
        "6o: PDP review search label, placeholder, and With photos aria-label resolve in Spanish",
        bugSprayEs.searchLabel === "Buscar reseñas de este producto" &&
          bugSprayEs.searchPlaceholder === "Buscar reseñas de este producto…" &&
          bugSprayEs.photoFilterLookupEs === "Con fotos, 0 reseñas",
        JSON.stringify(bugSprayEs)
      );

      // 6p. 3-photo PDP: Show photo 1 of 3 through 3 of 3 aria-labels
      check("6p-route: discovered a 3-photo PDP route", Boolean(discoveredPdps.threePhotoHref));
      await page.goto(base + "/" + discoveredPdps.threePhotoHref.replace(/^\//, ""), {
        waitUntil: "networkidle0"
      });
      await waitForSpanish(page);
      const galleryEs = await page.evaluate(() =>
        [...document.querySelectorAll(".pdp-thumbs .pdp-thumb")].map((el) =>
          el.getAttribute("aria-label")
        )
      );
      check(
        "6p: PDP 3-photo gallery aria-labels translate to Spanish",
        JSON.stringify(galleryEs) ===
          JSON.stringify(["Mostrar foto 1 de 3", "Mostrar foto 2 de 3", "Mostrar foto 3 de 3"]),
        JSON.stringify(galleryEs)
      );

      // 6q. Gift card PDP: balance prompt, Select amount (optional), Preset $10..$500
      check("6q-route: discovered gift card PDP route", Boolean(discoveredPdps.giftCardHref));
      await page.goto(base + "/" + discoveredPdps.giftCardHref.replace(/^\//, ""), {
        waitUntil: "networkidle0"
      });
      await waitForSpanish(page);
      const giftPdpEs = await page.evaluate(() => ({
        balancePrompt:
          document.querySelector("#giftCardBalancePanel p.muted")?.textContent?.trim() || "",
        variantOpts: [...document.querySelectorAll("#review_variant option")].map((o) =>
          o.textContent.trim()
        )
      }));
      check(
        "6q: gift card PDP balance prompt, Select amount, and Preset options translate to Spanish",
        giftPdpEs.balancePrompt === "Ingresa tu código para ver el saldo restante." &&
          JSON.stringify(giftPdpEs.variantOpts) ===
            JSON.stringify([
              "Seleccionar monto (opcional)",
              "Predefinido $10",
              "Predefinido $25",
              "Predefinido $50",
              "Predefinido $100",
              "Predefinido $200",
              "Predefinido $500"
            ]),
        JSON.stringify(giftPdpEs)
      );
      if (CAPTURE) {
        await page.screenshot({ path: "/tmp/es-flow6-gift-card-1280.png" });
      }

      // 6r. Thank-you page: Referral Program and Referral Link aria-labels
      await page.goto(base + "/thank-you.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);
      const thankYouEs = await page.evaluate(() => ({
        programAria:
          document.querySelector("#thankYouReferralCard")?.getAttribute("aria-label") || "",
        linkAria: document.querySelector("#thankYouReferralLink")?.getAttribute("aria-label") || ""
      }));
      check(
        "6r: thank-you page Referral Program and Referral Link aria-labels translate to Spanish",
        thankYouEs.programAria === "Programa de referidos" &&
          thankYouEs.linkAria === "Enlace de referidos",
        JSON.stringify(thankYouEs)
      );
      await switchLang(page, "en");
      const thankYouEn = await page.evaluate(() => ({
        programAria:
          document.querySelector("#thankYouReferralCard")?.getAttribute("aria-label") || "",
        linkAria: document.querySelector("#thankYouReferralLink")?.getAttribute("aria-label") || ""
      }));
      check(
        "6s: thank-you page referral aria-labels restore cleanly to English",
        thankYouEn.programAria === "Referral Program" && thankYouEn.linkAria === "Referral Link",
        JSON.stringify(thankYouEn)
      );

      await ctx.close();
    }

    // -----------------------------------------------------------------------
    // Flow 7: Synced 8 static phrase groups (policies, privacy, quiz Step 4,
    // events, gift card PDP, sleep-salve scent/ingredients, variant benefits)
    // -----------------------------------------------------------------------
    console.log("\n[Flow 7] Synced 8 static phrase groups in Spanish + EN round-trip");
    {
      const { ctx, page } = await newPage(browser, base, { width: 1280, height: 800 });

      // 7a. Policies page: 6 drifted policy sections + intact inline links
      await page.goto(base + "/policies.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);
      const policiesEs = await page.evaluate(() => {
        const glanceDds = [...document.querySelectorAll(".policy-glance dd")].map((el) =>
          el.textContent.replace(/\s+/g, " ").trim()
        );
        const shippingPs = [...document.querySelectorAll("#shipping-policy ~ p")].map((el) =>
          el.textContent.replace(/\s+/g, " ").trim()
        );
        const returnPs = [...document.querySelectorAll("#return-exchange-policy ~ p")].map((el) =>
          el.textContent.replace(/\s+/g, " ").trim()
        );
        const ordersLinks = [
          ...document.querySelectorAll('.policy-prose a[href="orders.html"]')
        ].map((a) => a.textContent.trim());
        return { glanceDds, shippingPs, returnPs, ordersLinks };
      });
      check(
        "7a: policies At A Glance exchanges & broken/missing rows translate in Spanish with Your Orders links intact",
        policiesEs.glanceDds.some((t) => /Ropa sin usar y productos sellados/.test(t)) &&
          policiesEs.glanceDds.some(
            (t) =>
              /Reporta artículos rotos, incorrectos o faltantes dentro de los 7 días/.test(t) &&
              /paquete perdido en tránsito/.test(t)
          ) &&
          policiesEs.ordersLinks.length >= 5 &&
          policiesEs.ordersLinks.every((t) => t === "Tus pedidos"),
        JSON.stringify({ glanceDds: policiesEs.glanceDds, ordersLinks: policiesEs.ordersLinks })
      );
      check(
        "7b: policies Shipping Policy free-shipping line and address/cancellation paragraph translate in Spanish",
        policiesEs.shippingPs.some((t) =>
          /La barra de envío gratis en el carrito sigue tu subtotal/.test(t)
        ) &&
          policiesEs.shippingPs.some(
            (t) =>
              /Es tu responsabilidad asegurarte/.test(t) &&
              /Cancelar o editar dirección/.test(t) &&
              /marcaremos tu paquete en espera/.test(t)
          ),
        JSON.stringify(policiesEs.shippingPs)
      );
      check(
        "7c: policies Return & Exchange paragraphs translate in Spanish with inline links intact",
        policiesEs.returnPs.some(
          (t) =>
            /La ropa sin usar y los productos completamente sellados/.test(t) &&
            /para iniciar un cambio directamente/.test(t)
        ) &&
          policiesEs.returnPs.some(
            (t) =>
              /¿Tu pedido llegó roto, dañado, equivocado o le falta un artículo\?/.test(t) &&
              /las fotos son obligatorias para artículos rotos o incorrectos y opcionales para artículos faltantes/.test(
                t
              ) &&
              /Y'allternative Living lo resolverá con un reemplazo o reembolso\./.test(t)
          ),
        JSON.stringify(policiesEs.returnPs)
      );
      if (CAPTURE) {
        await page.screenshot({ path: "/tmp/es-flow7-policies-1280.png" });
      }

      // 7d. Privacy page: updated Cloudflare Workers disclosure paragraph
      await page.goto(base + "/privacy.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);
      const privacyEs = await page.evaluate(() => {
        const cfLink = document.querySelector(
          '#everyone-who-touches-your-data ~ ul a[href*="cloudflare.com/privacypolicy"]'
        );
        return {
          liText: cfLink?.closest("li")?.textContent?.replace(/\s+/g, " ").trim() || "",
          href: cfLink?.getAttribute("href") || ""
        };
      });
      check(
        "7d: privacy Cloudflare Workers disclosure translates in Spanish with external link intact",
        /Cloudflare Workers/.test(privacyEs.liText) &&
          /aloja este sitio web y opera nuestro servicio de pago/.test(privacyEs.liText) &&
          privacyEs.href.includes("cloudflare.com/privacypolicy"),
        JSON.stringify(privacyEs)
      );

      // 7e. Shop page: Apothecary Quiz modal heading + Step 4 allergens + variant descriptors + brand title
      await page.goto(base + "/shop.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);
      const shopStaticEs = await page.evaluate(() => {
        const variantSpans = [
          ...document.querySelectorAll(
            'article[data-id="protection-keychain"] .pdp-variant-option span'
          )
        ].map((el) => el.textContent.trim());
        const satanTitle =
          document
            .querySelector('article[data-id="not-today-satan-spell-bottle"] .card-title-link')
            ?.textContent?.trim() || "";
        const giftCardHref =
          document
            .querySelector('article.card[data-category="gift-cards"] a.card-title-link')
            ?.getAttribute("href") || "";
        const sleepSalveHref =
          [...document.querySelectorAll("article.card a.card-title-link")]
            .find((a) => /Sleep Salve/i.test(a.textContent || ""))
            ?.getAttribute("href") || "";
        return { variantSpans, satanTitle, giftCardHref, sleepSalveHref };
      });
      check(
        "7e: Protection Potion Keychain parenthetical variant descriptors translate in Spanish",
        shopStaticEs.variantSpans.includes(
          "Sal de lava negra y sal rosa del Himalaya (Protección + Amor propio)"
        ) &&
          shopStaticEs.variantSpans.includes("Sal de lava negra y romero (Proteger + Purificar)") &&
          shopStaticEs.variantSpans.includes("Sal de lava negra y mirra (Proteger + Resguardar)"),
        JSON.stringify(shopStaticEs.variantSpans)
      );
      check(
        "7f: Not Today, Satan Spell Bottle stays protected verbatim with comma in Spanish",
        shopStaticEs.satanTitle === "Not Today, Satan Spell Bottle",
        shopStaticEs.satanTitle
      );

      // Open Apothecary Quiz and advance to Step 4
      await page.evaluate(() => {
        document.querySelector("#open-apothecary-quiz-btn")?.click();
      });
      await waitForAnimationFrames(page, 4);
      await page.evaluate(() => {
        const step4 = document.querySelector("#quiz-step-4");
        if (step4) {
          document.querySelectorAll(".quiz-step").forEach((s) => {
            s.style.display = s.id === "quiz-step-4" ? "block" : "none";
          });
        }
      });
      await waitForAnimationFrames(page, 3);
      const quizStep4Es = await page.evaluate(() => ({
        modalHeading: document.querySelector("#apothecaryModalHeading")?.textContent?.trim() || "",
        step4Heading: document.querySelector("#quiz-step-4-heading")?.textContent?.trim() || "",
        step4Sub: document.querySelector("#quiz-step-4-subtitle")?.textContent?.trim() || "",
        labels: [...document.querySelectorAll("#quiz-step-4 .quiz-option-card strong")].map((el) =>
          el.textContent.trim()
        ),
        descs: [...document.querySelectorAll("#quiz-step-4 .quiz-option-desc")].map((el) =>
          el.textContent.trim()
        )
      }));
      check(
        "7g: Apothecary Quiz modal heading and Step 4 allergen labels & descriptions render in Spanish",
        quizStep4Es.modalHeading === "Tu cuestionario de botica" &&
          quizStep4Es.step4Heading === "Paso 4 de 4: ¿Algún ingrediente que evitar? (Opcional)" &&
          quizStep4Es.step4Sub ===
            "Marca cualquier sensibilidad para excluirla o elige Sin sensibilidades." &&
          quizStep4Es.labels.includes("Sin sensibilidades") &&
          quizStep4Es.labels.includes("Frutos secos / Aceite de almendra") &&
          quizStep4Es.labels.includes("Cera de abeja") &&
          quizStep4Es.labels.includes("Bicarbonato de sodio") &&
          quizStep4Es.descs.includes("Mostrar todas las recomendaciones de botica") &&
          quizStep4Es.descs.includes("Aceite de almendra dulce y de frutos secos") &&
          quizStep4Es.descs.includes("Ungüentos y bálsamos con cera de abeja") &&
          quizStep4Es.descs.includes("Bicarbonato de sodio") &&
          quizStep4Es.descs.includes("Mezclas de aceites botánicos") &&
          quizStep4Es.descs.includes("Base de bálsamo derivada de la lana") &&
          quizStep4Es.descs.includes("Lauril sulfato de sodio"),
        JSON.stringify(quizStep4Es)
      );
      if (CAPTURE) {
        await page.screenshot({ path: "/tmp/es-flow7-quiz-step4-1280.png" });
      }

      // 7h. Events page: Bookish Market pill + 6 active event descriptions
      await page.goto(base + "/events.html", { waitUntil: "networkidle0" });
      await waitForSpanish(page);
      const eventsStaticEs = await page.evaluate(() => ({
        cats: [...document.querySelectorAll("#upcomingEvents .event-card .card-cat")].map((el) =>
          el.textContent.trim()
        ),
        descs: [...document.querySelectorAll("#upcomingEvents .event-card .event-desc")].map((el) =>
          el.textContent.trim()
        )
      }));
      check(
        "7h: events Bookish Market pill and 6 active event descriptions render in Spanish",
        eventsStaticEs.cats.includes("Mercado literario") &&
          eventsStaticEs.descs.includes("Rarezas, ocultismo, artículos rituales y tarot.") &&
          eventsStaticEs.descs.includes(
            "Mercado queer para mayores de 21 — busca mi puesto interior."
          ) &&
          eventsStaticEs.descs.includes("Expo bajo techo de dos días (horario tentativo).") &&
          eventsStaticEs.descs.includes(
            "Arranque gratuito FoL Eve el vie. 23 de abr. (6–10 p. m.)."
          ) &&
          eventsStaticEs.descs.includes("20 autores y 20 creadores — puesto al aire libre.") &&
          eventsStaticEs.descs.includes("Encuéntrame en el puesto #611."),
        JSON.stringify(eventsStaticEs)
      );

      // 7i. Gift card PDP: singular Digital Gift Card heading & breadcrumb
      check("7i-route: discovered gift card PDP route", Boolean(shopStaticEs.giftCardHref));
      await page.goto(base + "/" + shopStaticEs.giftCardHref.replace(/^\//, ""), {
        waitUntil: "networkidle0"
      });
      await waitForSpanish(page);
      const giftCardTitleEs = await page.evaluate(() => ({
        h1: document.querySelector("h1.pdp-title")?.textContent?.trim() || "",
        crumb:
          document.querySelector('.breadcrumb [aria-current="page"]')?.textContent?.trim() || ""
      }));
      check(
        "7i: gift card PDP singular Digital Gift Card heading and breadcrumb render in Spanish",
        giftCardTitleEs.h1 === "Tarjeta de regalo digital" &&
          giftCardTitleEs.crumb === "Tarjeta de regalo digital",
        JSON.stringify(giftCardTitleEs)
      );

      // 7j. Sleep Salve PDP: scent pyramid notes + plain-English ingredient names + EN round-trip
      check("7j-route: discovered Sleep Salve PDP route", Boolean(shopStaticEs.sleepSalveHref));
      await page.goto(base + "/" + shopStaticEs.sleepSalveHref.replace(/^\//, ""), {
        waitUntil: "networkidle0"
      });
      await waitForSpanish(page);
      const sleepSalveEs = await page.evaluate(() => ({
        notes: [...document.querySelectorAll(".scent-notes-grid .note-desc")].map((el) =>
          el.textContent.trim()
        ),
        ingredients: [...document.querySelectorAll(".pdp-ingredients-list li")].map((el) =>
          (el.querySelector(".ing-name") || el).textContent.trim()
        )
      }));
      check(
        "7j: sleep-salve scent pyramid notes and plain-English ingredients render in Spanish",
        JSON.stringify(sleepSalveEs.notes) ===
          JSON.stringify([
            "Lavanda, naranja dulce",
            "Manzanilla, árnica herbal",
            "Cedro, incienso"
          ]) &&
          sleepSalveEs.ingredients.includes("Manteca de karité") &&
          sleepSalveEs.ingredients.includes("Aceite de coco") &&
          sleepSalveEs.ingredients.includes("Árnica") &&
          sleepSalveEs.ingredients.includes("Aceite de almendra dulce") &&
          sleepSalveEs.ingredients.includes("Cera de abeja") &&
          sleepSalveEs.ingredients.includes("Magnesio") &&
          sleepSalveEs.ingredients.includes("Vitamina E") &&
          sleepSalveEs.ingredients.includes("Polisorbato 80") &&
          sleepSalveEs.ingredients.includes("Optiphen (conservante)") &&
          sleepSalveEs.ingredients.includes(
            "Aceites esenciales (lavanda, cedro, manzanilla, naranja, incienso)"
          ),
        JSON.stringify(sleepSalveEs)
      );
      if (CAPTURE) {
        await page.evaluate(() => {
          document
            .querySelector(".pdp-scent-profile")
            ?.scrollIntoView({ behavior: "instant", block: "start" });
        });
        await waitForAnimationFrames(page, 3);
        await page.screenshot({ path: "/tmp/es-flow7-sleep-salve-1280.png" });
      }

      await switchLang(page, "en");
      const sleepSalveEn = await page.evaluate(() => {
        const firstLi = document.querySelector(".pdp-ingredients-list li");
        return {
          notes: [...document.querySelectorAll(".scent-notes-grid .note-desc")].map((el) =>
            el.textContent.trim()
          ),
          firstIng: (firstLi?.querySelector(".ing-name") || firstLi)?.textContent?.trim() || ""
        };
      });
      check(
        "7k: sleep-salve scent notes and ingredients restore cleanly to English",
        JSON.stringify(sleepSalveEn.notes) ===
          JSON.stringify([
            "Lavender, Sweet Orange",
            "Chamomile, Herbal Arnica",
            "Cedarwood, Frankincense"
          ]) && sleepSalveEn.firstIng === "Shea Butter",
        JSON.stringify(sleepSalveEn)
      );

      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log("\n================================================================");
  console.log("i18n-five-flows.browser.test.js: " + passed + " passed, " + failed + " failed");
  console.log("================================================================");
  process.exit(failed || process.exitCode ? 1 : 0);
})();
