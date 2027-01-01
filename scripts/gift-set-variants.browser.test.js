/**
 * @fileoverview Browser suite for the gift-set option pickers and the cart
 * drawer's Undo, both found by the 2026-09-02 live production audit.
 *
 * C1 (critical): a gift set is a single cart line, but its members are real
 * products and several of them are sold in sizes, scents or blends.
 *
 * H1 (high): removing a cart line and pressing Undo restores the line even
 * when the undo button lives in `.yl-cart-foot`.
 *
 * M9 (medium): the build-your-own box line names its contents, and
 * YLCart.addItems hydrates bundleVariants and boxProductIds across reloads.
 *
 * Every assertion drives the real page through Puppeteer and discovers live
 * catalog subjects dynamically from `window.YL_PRODUCTS` so routine CMS edits
 * never break this suite.
 *
 * Run: node scripts/gift-set-variants.browser.test.js
 */

const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ ${desc}${extra ? " — " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Open shop.html with a clean cart and the gift-set filter applied. */
async function openGiftSets(page, base) {
  await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
  await page.evaluate(() => {
    try {
      localStorage.clear();
    } catch {
      /* private mode */
    }
  });
  await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
  await page.waitForSelector('#filterRow button[data-filter="gift-sets"]', { timeout: 10000 });
  await page.click('#filterRow button[data-filter="gift-sets"]');
  await page.waitForSelector(".bundle-card", { timeout: 10000 });
  await sleep(200);
}

async function run() {
  const server = await startStaticServer({ root: ROOT });
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;

  try {
    browser = await launchBrowser();

    /* ================================================================== C1 */
    console.log("\n--- C1: gift sets with variant members ---");
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1366, height: 900 });
      await openGiftSets(page, base);

      const discovery = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll(".bundle-card")).map((card) => ({
          id: card.getAttribute("data-bundle-id"),
          nativeSelects: card.querySelectorAll("select").length,
          selects: Array.from(card.querySelectorAll(".bundle-variant-field")).map((f) => ({
            productId: f.getAttribute("data-product-id"),
            options: Array.from(f.querySelectorAll(".bundle-variant-radio")).map((r) => ({
              value: r.value,
              checked: r.checked,
              disabled: r.disabled
            })),
            labelled: Boolean(
              f.querySelector("legend") && f.querySelector("legend").textContent.trim()
            )
          }))
        }));

        const catalog = window.YL_PRODUCTS || {};
        const products = Array.isArray(catalog.products) ? catalog.products : [];
        const bundles = Array.isArray(catalog.bundles) ? catalog.bundles : [];
        const byId = new Map(products.map((p) => [p.id, p]));
        const renderedIds = new Set(cards.map((c) => c.id));

        const candidates = bundles
          .filter((b) => b && renderedIds.has(b.id) && Array.isArray(b.productIds))
          .map((b) => {
            const variantMembers = b.productIds
              .map((pid) => byId.get(pid))
              .filter(
                (p) =>
                  p &&
                  p.variants &&
                  Array.isArray(p.variants.options) &&
                  p.variants.options.length > 0
              )
              .map((p) => ({
                productId: p.id,
                openOptionCount: p.variants.options.filter(
                  (o) =>
                    o &&
                    o.soldOut !== true &&
                    !(typeof o.stock === "number" && Number.isFinite(o.stock) && o.stock <= 0)
                ).length
              }));
            return {
              id: b.id,
              name: b.name || b.id,
              price: Number(b.price) || 0,
              variantMembers
            };
          })
          .filter((b) => b.variantMembers.some((m) => m.openOptionCount >= 2))
          .sort((a, b) => b.variantMembers.length - a.variantMembers.length);

        const targetBundle = candidates[0] || null;
        return { cards, targetBundle };
      });

      const { cards, targetBundle } = discovery;
      check("the gift-set grid rendered cards at all", cards.length > 0, `${cards.length} cards`);
      check(
        "discovered a live gift set with variant-bearing member(s) having >=2 open options",
        Boolean(targetBundle),
        targetBundle
          ? `${targetBundle.id} (${targetBundle.variantMembers.length} variant members)`
          : "none found"
      );

      if (!targetBundle) {
        await page.close();
      } else {
        const targetBundleId = targetBundle.id;
        const expectedCartBundleId = `bundle-${targetBundleId}`;
        const expectedPickerCount = targetBundle.variantMembers.length;
        const targetMemberId = targetBundle.variantMembers[0].productId;
        const targetCard = cards.find((c) => c.id === targetBundleId);

        check(`the ${targetBundle.name} card is on the page`, Boolean(targetCard));
        if (targetCard) {
          check(
            `${targetBundle.name} renders zero native <select> elements`,
            targetCard.nativeSelects === 0,
            `selects=${targetCard.nativeSelects}`
          );
          check(
            `${targetBundle.name} renders one picker per variant-bearing member (${expectedPickerCount})`,
            targetCard.selects.length === expectedPickerCount,
            `got ${targetCard.selects.length}, expected ${expectedPickerCount}`
          );
          check(
            "every picker names the product it belongs to via a real <legend>",
            targetCard.selects.every((s) => s.labelled)
          );
          check(
            "every picker starts unselected, so nothing is chosen for the shopper",
            targetCard.selects.every(
              (s) => s.options.length > 0 && s.options.every((o) => !o.checked)
            )
          );
        }

        /* Sold-out member options must be disabled exactly as the PDP does.
           Mark one option on the discovered variant-bearing member sold out in
           the live catalog, re-render, and assert the renderer's actual behaviour. */
        const soldOutProof = await page.evaluate(
          async ({ bundleId, memberId }) => {
            const catalog = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
            const member = catalog.find((p) => p.id === memberId);
            if (!member || !member.variants || !member.variants.options.length) {
              return { setup: false };
            }
            const target =
              member.variants.options.find((o) => o && !o.soldOut) || member.variants.options[0];
            const prevSoldOut = target.soldOut;
            target.soldOut = true;
            // Re-render the gift-set grid through the page's own filter path.
            document.querySelector('#filterRow button[data-filter="all"]').click();
            await new Promise((r) => setTimeout(r, 150));
            document.querySelector('#filterRow button[data-filter="gift-sets"]').click();
            await new Promise((r) => setTimeout(r, 200));
            const field = document.querySelector(
              `.bundle-card[data-bundle-id="${bundleId}"] .bundle-variant-field[data-product-id="${memberId}"]`
            );
            const opt = field
              ? Array.from(field.querySelectorAll(".bundle-variant-radio")).find(
                  (r) => r.value === target.label
                )
              : null;
            const optLabel = opt ? opt.closest(".pdp-variant-option") : null;
            const result = {
              setup: true,
              label: target.label,
              found: Boolean(opt),
              disabled: opt ? opt.disabled : null,
              text: optLabel ? optLabel.textContent : ""
            };
            // Put the catalog back so later assertions see the real shop.
            if (prevSoldOut === undefined) {
              delete target.soldOut;
            } else {
              target.soldOut = prevSoldOut;
            }
            document.querySelector('#filterRow button[data-filter="all"]').click();
            await new Promise((r) => setTimeout(r, 150));
            document.querySelector('#filterRow button[data-filter="gift-sets"]').click();
            await new Promise((r) => setTimeout(r, 200));
            return result;
          },
          { bundleId: targetBundleId, memberId: targetMemberId }
        );
        check("a sold-out member option could be set up for the test", soldOutProof.setup === true);
        check(
          "a sold-out member option still renders (honestly) in the picker",
          soldOutProof.found === true
        );
        check(
          "…but is disabled, so a gift set can never be bought in a sold-out option",
          soldOutProof.disabled === true
        );
        check(
          "…and says so on the option itself",
          /sold out/i.test(soldOutProof.text || ""),
          soldOutProof.text
        );

        const restoredPicker = await page.evaluate(
          ({ bundleId, memberId }) => {
            const field = document.querySelector(
              `.bundle-card[data-bundle-id="${bundleId}"] .bundle-variant-field[data-product-id="${memberId}"]`
            );
            return field
              ? Array.from(field.querySelectorAll(".bundle-variant-radio")).filter(
                  (r) => r.value && !r.disabled
                ).length
              : 0;
          },
          { bundleId: targetBundleId, memberId: targetMemberId }
        );
        check(
          "the picker is back to fully selectable once the option is in stock again",
          restoredPicker > 0,
          `${restoredPicker} selectable options`
        );

        // Add Set is refused until every choice is made.
        const refusal = await page.evaluate((bundleId) => {
          const card = document.querySelector(`.bundle-card[data-bundle-id="${bundleId}"]`);
          if (!card) return null;
          card.querySelector(".bundle-add-btn").click();
          const err = card.querySelector(".bundle-variant-error");
          return {
            cartCount: (window.YLCart && window.YLCart.count()) || 0,
            errorShown: Boolean(err && !err.hidden && err.textContent.trim()),
            errorText: err ? err.textContent.trim() : "",
            hasMissingClass: Boolean(card.querySelector(".bundle-variant-field.is-missing")),
            focusedIsRadio:
              document.activeElement &&
              document.activeElement.classList.contains("bundle-variant-radio")
          };
        }, targetBundleId);
        check("clicking Add Set with nothing chosen was handled", refusal !== null);
        if (refusal) {
          check(
            "…nothing was added to the cart",
            refusal.cartCount === 0,
            `count ${refusal.cartCount}`
          );
          check(
            "…a visible message says which choice is missing",
            refusal.errorShown,
            refusal.errorText
          );
          check("…missing picker group is highlighted with .is-missing", refusal.hasMissingClass);
          check(
            "…and focus moved to the first available radio in the outstanding picker",
            refusal.focusedIsRadio
          );
        }

        // Choose every variant-bearing member, then add.
        const added = await page.evaluate((bundleId) => {
          const card = document.querySelector(`.bundle-card[data-bundle-id="${bundleId}"]`);
          const fields = Array.from(card.querySelectorAll(".bundle-variant-field"));
          const picks = {};
          fields.forEach((field) => {
            const first = Array.from(field.querySelectorAll(".bundle-variant-radio")).find(
              (r) => r.value && !r.disabled
            );
            first.click();
            picks[field.getAttribute("data-product-id")] = first.value;
          });
          card.querySelector(".bundle-add-btn").click();
          const items = (window.YLCart && window.YLCart.items()) || [];
          return { picks, items, errorHidden: card.querySelector(".bundle-variant-error").hidden };
        }, targetBundleId);
        check("a fully-chosen gift set adds exactly one line", added.items.length === 1);
        const line = added.items[0] || {};
        check(
          "…the line is the discovered bundle",
          line.id === expectedCartBundleId,
          String(line.id)
        );
        const storedPicks = line.bundleVariants || {};
        const pickKeys = Object.keys(added.picks);
        check(
          "…and it carries the chosen option for every variant-bearing member",
          pickKeys.length === expectedPickerCount &&
            pickKeys.length === Object.keys(storedPicks).length &&
            pickKeys.every((k) => storedPicks[k] === added.picks[k]),
          JSON.stringify(storedPicks) + " vs " + JSON.stringify(added.picks)
        );
        check("…the refusal message cleared", added.errorHidden === true);

        // The drawer shows them (inline composite variant pickers for multi-option
        // members and/or .yl-cart-line-contents for static members).
        await page
          .waitForSelector(
            ".yl-cart-item .yl-cart-line-contents, .yl-cart-item .yl-cart-composite-select",
            { timeout: 5000 }
          )
          .catch(() => {});
        const drawerDisplay = await page.evaluate(() => {
          const lineEl = document.querySelector(".yl-cart-item");
          if (!lineEl) return null;
          const contentsEl = lineEl.querySelector(".yl-cart-line-contents");
          const selects = Array.from(lineEl.querySelectorAll(".yl-cart-composite-select")).map(
            (s) => ({
              memberId: s.getAttribute("data-member-id") || "",
              value: s.value
            })
          );
          return {
            text: contentsEl ? contentsEl.textContent.trim() : "",
            selects
          };
        });
        const hasDisplay = Boolean(
          drawerDisplay && (drawerDisplay.text || drawerDisplay.selects.length > 0)
        );
        check("the cart line shows the chosen options", hasDisplay, JSON.stringify(drawerDisplay));
        if (hasDisplay) {
          const byMember = new Map(drawerDisplay.selects.map((s) => [s.memberId, s.value]));
          const entries = Object.entries(added.picks);
          check(
            "…naming every choice the shopper made",
            entries.every(([pid, val]) =>
              byMember.has(pid) ? byMember.get(pid) === val : drawerDisplay.text.includes(val)
            ),
            JSON.stringify(drawerDisplay)
          );
        }

        // The checkout payload carries them.
        const payload = await page.evaluate(() => {
          const items = (window.YLCart && window.YLCart.items()) || [];
          return items.map((it) => ({
            id: it.id,
            qty: it.qty,
            bundleVariants: it.bundleVariants
          }));
        });
        check(
          "the line the drawer will POST carries bundleVariants",
          payload[0] &&
            payload[0].bundleVariants &&
            Object.keys(payload[0].bundleVariants).length > 0,
          JSON.stringify(payload)
        );

        // Two different option combinations are two lines, not a qty of 2.
        const twoLines = await page.evaluate((bundleId) => {
          const card = document.querySelector(`.bundle-card[data-bundle-id="${bundleId}"]`);
          const fields = Array.from(card.querySelectorAll(".bundle-variant-field"));
          const multiField = fields.find(
            (field) =>
              Array.from(field.querySelectorAll(".bundle-variant-radio")).filter(
                (r) => r.value && !r.disabled
              ).length >= 2
          );
          if (!multiField) return { skipped: true };
          const options = Array.from(multiField.querySelectorAll(".bundle-variant-radio")).filter(
            (r) => r.value && !r.disabled
          );
          options[1].click();
          card.querySelector(".bundle-add-btn").click();
          const items = (window.YLCart && window.YLCart.items()) || [];
          return { count: items.length, qtys: items.map((i) => i.qty) };
        }, targetBundleId);
        if (twoLines.skipped) {
          check(
            "two different member choices stay separate lines",
            false,
            "no second option to pick"
          );
        } else {
          check(
            "two different member choices are two lines, not one line of qty 2",
            twoLines.count === 2 && twoLines.qtys.every((q) => q === 1),
            JSON.stringify(twoLines)
          );
        }

        // The share link round-trips the choices.
        const shared = await page.evaluate(() => {
          const items = (window.YLCart && window.YLCart.items()) || [];
          return {
            url: window.YLCart.__shareForTest
              ? window.YLCart.__shareForTest(items)
              : (function () {
                  const btn = document.querySelector(".yl-cart-share-btn");
                  return btn ? "has-button" : "";
                })(),
            first: items[0]
          };
        });
        const shareParam = await page.evaluate(() => {
          const items = (window.YLCart && window.YLCart.items()) || [];
          return items
            .map((it) => {
              const parts = [it.id, it.qty];
              if (it.bundleVariants) {
                parts.push(
                  "~" +
                    Object.keys(it.bundleVariants)
                      .map(
                        (pid) =>
                          encodeURIComponent(pid) + "=" + encodeURIComponent(it.bundleVariants[pid])
                      )
                      .join("|")
                );
              } else if (it.variantLabel) {
                parts.push(it.variantLabel);
              }
              return parts.join(":");
            })
            .join(",");
        });
        check("a shareable cart string was built", Boolean(shareParam) && Boolean(shared.first));

        const sharePage = await browser.newPage();
        await sharePage.setViewport({ width: 1366, height: 900 });
        await sharePage.goto(`${base}/shop.html?cart=${encodeURIComponent(shareParam)}`, {
          waitUntil: "networkidle2"
        });
        await sleep(700);
        const restored = await sharePage.evaluate(() =>
          window.YLCart ? window.YLCart.items() : []
        );
        check(
          "opening the shared link rebuilds the gift-set lines",
          restored.length === (twoLines.skipped ? 1 : 2),
          `${restored.length} lines`
        );
        check(
          "…with the member choices intact",
          restored.every((it) => it.bundleVariants && Object.keys(it.bundleVariants).length > 0),
          JSON.stringify(restored.map((r) => r.bundleVariants))
        );
        check(
          "…and a real price, not $0.00",
          restored.every((it) => Number(it.price) > 0),
          JSON.stringify(restored.map((r) => r.price))
        );
        await sharePage.close();

        // A stored line whose choice has since sold out is dropped, the same way
        // a variant line is.
        const sanitised = await page.evaluate(
          ({ cartBundleId, bundleName, bundlePrice, memberId, validPicks }) => {
            const staleVariants = Object.assign({}, validPicks, {
              [memberId]: "XXXL-does-not-exist"
            });
            const raw = {
              version: 1,
              items: [
                {
                  id: cartBundleId,
                  name: bundleName,
                  price: bundlePrice || 1,
                  qty: 1,
                  bundleVariants: staleVariants
                }
              ]
            };
            localStorage.setItem("yl-cart-v1", JSON.stringify(raw));
            return true;
          },
          {
            cartBundleId: expectedCartBundleId,
            bundleName: targetBundle.name,
            bundlePrice: targetBundle.price,
            memberId: targetMemberId,
            validPicks: added.picks
          }
        );
        check("a stale gift-set line was planted in storage", sanitised === true);
        const afterReload = await page.evaluate(() => location.reload());
        void afterReload;
        await page.waitForFunction(() => Boolean(window.YLCart), { timeout: 10000 });
        await sleep(400);
        const keptItems = await page.evaluate(() => window.YLCart.items());
        check(
          "a gift-set line whose member option no longer exists is dropped on load",
          keptItems.length === 0,
          JSON.stringify(keptItems)
        );

        await page.close();
      }
    }

    /* ================================================================== H1 */
    console.log("\n--- H1: cart drawer Undo ---");
    for (const vp of [
      { name: "desktop", width: 1366, height: 900 },
      { name: "mobile", width: 375, height: 812 }
    ]) {
      const page = await browser.newPage();
      await page.setViewport({ width: vp.width, height: vp.height });
      await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
      await page.evaluate(() => {
        try {
          localStorage.clear();
        } catch {
          /* private mode */
        }
      });
      await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
      await page.waitForFunction(() => Boolean(window.YLCart), { timeout: 10000 });

      const seededUndo = await page.evaluate(() => {
        const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
        const buyable = products.filter(
          (p) =>
            p &&
            !p.comingSoon &&
            p.inStock !== false &&
            p.category !== "gift-cards" &&
            !(typeof p.stock === "number" && p.stock <= 0) &&
            (!p.variants || !p.variants.options || !p.variants.options.length)
        );
        if (buyable.length < 2) return false;
        window.YLCart.addItem({
          id: buyable[0].id,
          name: buyable[0].name,
          price: Number(buyable[0].price),
          qty: 1
        });
        window.YLCart.addItem({
          id: buyable[1].id,
          name: buyable[1].name,
          price: Number(buyable[1].price),
          qty: 1
        });
        return true;
      });
      check(`[${vp.name}] discovered two live buyable products for Undo`, seededUndo);
      await page
        .waitForSelector('.yl-cart-remove[data-cart-action="remove"]', { timeout: 5000 })
        .catch(() => {});

      const before = await page.evaluate(() => window.YLCart.count());
      check(`[${vp.name}] two lines are in the cart to start`, before === 2, String(before));

      const removed = await page.evaluate(() => {
        const btn = document.querySelector('.yl-cart-remove[data-cart-action="remove"]');
        if (!btn) return null;
        btn.click();
        return {
          count: window.YLCart.count(),
          noticeVisible: Boolean(document.querySelector(".yl-cart-undo-notice")),
          undoBtn: Boolean(document.querySelector(".yl-cart-undo-btn"))
        };
      });
      check(`[${vp.name}] a remove button was found and clicked`, removed !== null);
      if (removed) {
        check(`[${vp.name}] the line was removed`, removed.count === 1, String(removed.count));
        check(`[${vp.name}] the "Removed … Undo" notice appeared`, removed.noticeVisible);
        check(`[${vp.name}] the Undo button rendered`, removed.undoBtn);
      }

      const undone = await page.evaluate(() => {
        const inItems = document.querySelector(".yl-cart-items .yl-cart-undo-btn");
        const btn = document.querySelector(".yl-cart-undo-btn");
        if (!btn) return null;
        btn.click();
        return {
          undoWasOutsideItems: !inItems,
          count: window.YLCart.count(),
          noticeStillThere: Boolean(document.querySelector(".yl-cart-undo-notice")),
          ids: window.YLCart.items().map((i) => i.id)
        };
      });
      check(`[${vp.name}] the Undo button was clickable`, undone !== null);
      if (undone) {
        check(
          `[${vp.name}] Undo really does live outside .yl-cart-items (the original defect)`,
          undone.undoWasOutsideItems
        );
        check(
          `[${vp.name}] Undo restores the removed line`,
          undone.count === 2,
          `count ${undone.count} — ${undone.ids.join(", ")}`
        );
        check(
          `[${vp.name}] …and the "Removed … Undo" notice is cleared`,
          undone.noticeStillThere === false
        );
      }

      const lastLine = await page.evaluate(async () => {
        for (let guard = 0; guard < 5; guard++) {
          const btn = document.querySelector('.yl-cart-remove[data-cart-action="remove"]');
          if (!btn) break;
          btn.click();
          await new Promise((r) => setTimeout(r, 50));
        }
        return {
          count: window.YLCart.count(),
          emptyState: Boolean(document.querySelector(".yl-cart-empty")),
          noticeVisible: Boolean(document.querySelector(".yl-cart-undo-notice")),
          undoBtn: Boolean(document.querySelector(".yl-cart-foot .yl-cart-undo-btn"))
        };
      });
      check(
        `[${vp.name}] emptying the cart shows the empty state`,
        lastLine.count === 0 && lastLine.emptyState
      );
      check(`[${vp.name}] the Undo notice survives emptying the cart`, lastLine.noticeVisible);
      check(`[${vp.name}] the Undo button renders in the foot of an empty cart`, lastLine.undoBtn);
      const lastUndone = await page.evaluate(() => {
        const btn = document.querySelector(".yl-cart-undo-btn");
        if (!btn) return null;
        btn.click();
        return {
          count: window.YLCart.count(),
          emptyState: Boolean(document.querySelector(".yl-cart-empty"))
        };
      });
      check(
        `[${vp.name}] Undo brings the last line back and leaves the empty state`,
        Boolean(lastUndone && lastUndone.count === 1 && !lastUndone.emptyState),
        JSON.stringify(lastUndone)
      );
      await page.close();
    }

    /* ================================================================== M9 */
    console.log("\n--- M9: build-your-own box contents on the cart line ---");
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1366, height: 900 });
      await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
      await page.evaluate(() => {
        try {
          localStorage.clear();
        } catch {
          /* private mode */
        }
      });
      await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
      await page.waitForFunction(() => Boolean(window.YLCart), { timeout: 10000 });

      const boxedNames = await page.evaluate(() => {
        const catalog = window.YL_PRODUCTS || {};
        const products = catalog.products || [];
        const boxCfg = (catalog.shop && catalog.shop.customBox) || {};
        const eligibleCats = Array.isArray(boxCfg.eligibleCategories)
          ? boxCfg.eligibleCategories
          : [];
        const minItems = Number(boxCfg.minItems) || 3;
        const discountPct = Number(boxCfg.discountPercent) || 10;
        const eligible = products.filter(
          (p) =>
            p &&
            !p.comingSoon &&
            p.inStock !== false &&
            !(typeof p.stock === "number" && p.stock <= 0) &&
            (!eligibleCats.length || eligibleCats.includes(p.category))
        );
        const chosen = eligible.slice(0, minItems);
        const ids = chosen.map((p) => p.id);
        const choices = {};
        let subtotal = 0;
        chosen.forEach((p) => {
          const open =
            p.variants && Array.isArray(p.variants.options)
              ? p.variants.options.filter((o) => o && !o.soldOut)
              : [];
          if (open.length) choices[p.id] = open[0].label;
          subtotal += Number(p.price) || 0;
        });
        const boxPrice = Math.round(subtotal * (1 - discountPct / 100) * 100) / 100;
        window.YLCart.addCustomBox({ productIds: ids, choices, price: boxPrice });
        return chosen.map((p) => p.name);
      });
      await page
        .waitForSelector(".yl-cart-line-contents, .yl-cart-composite-variants", { timeout: 5000 })
        .catch(() => {});
      const boxed = await page.evaluate((names) => {
        const lineEl = document.querySelector(".yl-cart-item");
        const parts = [];
        if (lineEl) {
          const contentsEl = lineEl.querySelector(".yl-cart-line-contents");
          if (contentsEl && contentsEl.textContent.trim()) {
            parts.push(contentsEl.textContent.trim());
          }
          lineEl.querySelectorAll(".yl-cart-composite-label").forEach((lbl) => {
            if (lbl.textContent.trim()) parts.push(lbl.textContent.trim());
          });
        }
        return {
          text: parts.length ? parts.join(" · ") : null,
          names
        };
      }, boxedNames);
      check("the box line renders a contents list", Boolean(boxed.text), String(boxed.text));
      if (boxed.text) {
        check(
          "…naming every product in the box",
          boxed.names.length > 0 && boxed.names.every((n) => boxed.text.includes(n)),
          boxed.text
        );
      }

      // YLCart.addItems (used by orders.js reorder) must also preserve bundleVariants & boxProductIds
      const bulkHydrated = await page.evaluate(() => {
        window.YLCart.clear();
        const catalog = window.YL_PRODUCTS || {};
        const products = catalog.products || [];
        const byId = new Map(products.map((p) => [p.id, p]));
        const bundles = catalog.bundles || [];
        const targetBundle = bundles.find(
          (b) =>
            b &&
            Array.isArray(b.productIds) &&
            b.productIds.every((pid) => {
              const p = byId.get(pid);
              return (
                p &&
                !p.comingSoon &&
                p.inStock !== false &&
                !(typeof p.stock === "number" && p.stock <= 0)
              );
            }) &&
            b.productIds.some((pid) => {
              const p = byId.get(pid);
              return (
                p &&
                p.variants &&
                Array.isArray(p.variants.options) &&
                p.variants.options.some((o) => o && !o.soldOut)
              );
            })
        );
        if (!targetBundle) return { found: false };
        const setChoices = {};
        targetBundle.productIds.forEach((pid) => {
          const p = byId.get(pid);
          const open =
            p && p.variants && Array.isArray(p.variants.options)
              ? p.variants.options.find((o) => o && !o.soldOut)
              : null;
          if (open) setChoices[pid] = open.label;
        });

        const boxCfg = (catalog.shop && catalog.shop.customBox) || {};
        const eligibleCats = Array.isArray(boxCfg.eligibleCategories)
          ? boxCfg.eligibleCategories
          : [];
        const minItems = Number(boxCfg.minItems) || 3;
        const discountPct = Number(boxCfg.discountPercent) || 10;
        const boxProds = products
          .filter(
            (p) =>
              p &&
              !p.comingSoon &&
              p.inStock !== false &&
              !(typeof p.stock === "number" && p.stock <= 0) &&
              (!eligibleCats.length || eligibleCats.includes(p.category))
          )
          .slice(0, minItems);
        const boxIds = boxProds.map((p) => p.id);
        const boxChoices = {};
        let boxSubtotal = 0;
        boxProds.forEach((p) => {
          const open =
            p.variants && Array.isArray(p.variants.options)
              ? p.variants.options.find((o) => o && !o.soldOut)
              : null;
          if (open) boxChoices[p.id] = open.label;
          boxSubtotal += Number(p.price) || 0;
        });
        const boxPrice = Math.round(boxSubtotal * (1 - discountPct / 100) * 100) / 100;
        const bundleCartId = `bundle-${targetBundle.id}`;

        window.YLCart.addItems([
          {
            id: bundleCartId,
            name: targetBundle.name || targetBundle.id,
            price: Number(targetBundle.price) || 1,
            qty: 1,
            bundleVariants: setChoices
          },
          {
            id: "custom-box",
            name: `Build-Your-Own Box (${boxIds.length} items)`,
            price: boxPrice,
            qty: 1,
            boxProductIds: boxIds,
            ...(Object.keys(boxChoices).length ? { bundleVariants: boxChoices } : {})
          }
        ]);
        const items = window.YLCart.items();
        return {
          found: true,
          bundleCartId,
          items,
          setChoices,
          boxIds,
          boxChoices
        };
      });
      check("discovered live bundle & box subjects for YLCart.addItems", bulkHydrated.found);
      if (bulkHydrated.found) {
        const sortObj = (obj) =>
          Object.fromEntries(
            Object.keys(obj || {})
              .sort()
              .map((k) => [k, obj[k]])
          );
        const addedSet = bulkHydrated.items.find((i) => i.id === bulkHydrated.bundleCartId);
        const addedBox = bulkHydrated.items.find((i) => i.id === "custom-box");
        check(
          `YLCart.addItems hydrates ${bulkHydrated.bundleCartId} with bundleVariants`,
          Boolean(
            addedSet &&
            JSON.stringify(sortObj(addedSet.bundleVariants)) ===
              JSON.stringify(sortObj(bulkHydrated.setChoices))
          ),
          JSON.stringify(addedSet)
        );
        check(
          "YLCart.addItems hydrates custom-box with boxProductIds and bundleVariants",
          Boolean(
            addedBox &&
            JSON.stringify(addedBox.boxProductIds) === JSON.stringify(bulkHydrated.boxIds) &&
            (!Object.keys(bulkHydrated.boxChoices).length ||
              JSON.stringify(sortObj(addedBox.bundleVariants)) ===
                JSON.stringify(sortObj(bulkHydrated.boxChoices)))
          ),
          JSON.stringify(addedBox)
        );
        await page.reload({ waitUntil: "networkidle2" });
        await page.waitForFunction(() => Boolean(window.YLCart), { timeout: 10000 });
        const persistedBulk = await page.evaluate(() => window.YLCart.items());
        check(
          "addItems-hydrated gift set and custom box survive reload (sanitizeStoredItems)",
          persistedBulk.length === 2 &&
            persistedBulk.some((i) => i.id === bulkHydrated.bundleCartId) &&
            persistedBulk.some((i) => i.id === "custom-box"),
          JSON.stringify(persistedBulk)
        );
      }
      await page.close();
    }

    /* ====================================== Stacked composite picker layout */
    console.log("\n--- Stacked composite variant picker rows (desktop / tablet / mobile) ---");
    for (const vp of [
      { name: "desktop", width: 1366, height: 900, expectTouchTarget: false },
      { name: "tablet", width: 768, height: 1024, expectTouchTarget: true },
      { name: "mobile", width: 375, height: 812, expectTouchTarget: true }
    ]) {
      const page = await browser.newPage();
      await page.setViewport({ width: vp.width, height: vp.height });
      await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
      await page.evaluate(() => {
        try {
          localStorage.clear();
        } catch {
          /* private mode */
        }
      });
      await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
      await page.waitForFunction(() => Boolean(window.YLCart), { timeout: 10000 });

      const seededCount = await page.evaluate(() => {
        const catalog = window.YL_PRODUCTS || {};
        const products = catalog.products || [];
        const boxCfg = (catalog.shop && catalog.shop.customBox) || {};
        const eligibleCats = Array.isArray(boxCfg.eligibleCategories)
          ? boxCfg.eligibleCategories
          : [];
        const minItems = Number(boxCfg.minItems) || 3;
        const discountPct = Number(boxCfg.discountPercent) || 10;
        const withMultiVariants = products.filter(
          (p) =>
            p &&
            !p.comingSoon &&
            p.inStock !== false &&
            !(typeof p.stock === "number" && p.stock <= 0) &&
            (!eligibleCats.length || eligibleCats.includes(p.category)) &&
            p.variants &&
            Array.isArray(p.variants.options) &&
            p.variants.options.filter((o) => o && !o.soldOut).length >= 2
        );
        const chosen = withMultiVariants.slice(0, minItems);
        if (!chosen.length) return 0;
        const ids = chosen.map((p) => p.id);
        const choices = {};
        let subtotal = 0;
        chosen.forEach((p) => {
          const open = p.variants.options.filter((o) => o && !o.soldOut);
          choices[p.id] = open[0].label;
          subtotal += Number(p.price) || 0;
        });
        const boxPrice = Math.round(subtotal * (1 - discountPct / 100) * 100) / 100;
        window.YLCart.addCustomBox({ productIds: ids, choices, price: boxPrice });
        return chosen.length;
      });
      check(
        `[${vp.name}] discovered live multi-variant products for stacked composite picker check`,
        seededCount > 0,
        `${seededCount} products`
      );
      await page.waitForSelector(".yl-cart-composite-row", { timeout: 5000 }).catch(() => {});
      await sleep(250);

      const layout = await page.evaluate(() => {
        const drawer = document.querySelector(".yl-cart-drawer");
        const rows = Array.from(document.querySelectorAll(".yl-cart-composite-row")).map((row) => {
          const label = row.querySelector(".yl-cart-composite-label");
          const wrap = row.querySelector(".yl-select-wrap");
          const select = row.querySelector(".yl-cart-composite-select");
          const rowRect = row.getBoundingClientRect();
          const rowStyle = getComputedStyle(row);
          const padL = parseFloat(rowStyle.paddingLeft) || 0;
          const padR = parseFloat(rowStyle.paddingRight) || 0;
          const borderL = parseFloat(rowStyle.borderLeftWidth) || 0;
          const borderR = parseFloat(rowStyle.borderRightWidth) || 0;
          const innerWidth = rowRect.width - padL - padR - borderL - borderR;
          const labelRect = label ? label.getBoundingClientRect() : null;
          const wrapRect = wrap ? wrap.getBoundingClientRect() : null;
          const selectRect = select ? select.getBoundingClientRect() : null;
          const labelStyle = label ? getComputedStyle(label) : null;
          const selectStyle = select ? getComputedStyle(select) : null;
          return {
            text: label ? label.textContent.trim() : "",
            flexDirection: rowStyle.flexDirection,
            innerWidth,
            labelScrollWidth: label ? label.scrollWidth : 0,
            labelClientWidth: label ? label.clientWidth : 0,
            labelWhiteSpace: labelStyle ? labelStyle.whiteSpace : "",
            labelLeft: labelRect ? labelRect.left : 0,
            labelBottom: labelRect ? labelRect.bottom : 0,
            wrapWidth: wrapRect ? wrapRect.width : 0,
            selectLeft: selectRect ? selectRect.left : 0,
            selectTop: selectRect ? selectRect.top : 0,
            selectWidth: selectRect ? selectRect.width : 0,
            selectHeight: selectRect ? selectRect.height : 0,
            selectTextAlign: selectStyle ? selectStyle.textAlign : ""
          };
        });
        return {
          drawerOverflow: drawer ? drawer.scrollWidth - drawer.clientWidth : -1,
          rows
        };
      });

      check(
        `[${vp.name}] composite variant rows rendered in the cart drawer`,
        layout.rows.length === seededCount && layout.rows.length > 0,
        `${layout.rows.length} rows`
      );
      check(
        `[${vp.name}] cart drawer has zero horizontal overflow`,
        layout.drawerOverflow >= 0 && layout.drawerOverflow <= 1,
        `overflow=${layout.drawerOverflow}px`
      );
      check(
        `[${vp.name}] every composite row stacks vertically with zero label truncation`,
        layout.rows.every(
          (r) =>
            r.flexDirection === "column" &&
            r.labelWhiteSpace !== "nowrap" &&
            r.labelScrollWidth <= r.labelClientWidth &&
            r.selectTop >= r.labelBottom - 1
        ),
        JSON.stringify(layout.rows)
      );
      check(
        `[${vp.name}] every composite select is full-width and left-aligned under its label`,
        layout.rows.every(
          (r) =>
            r.selectTextAlign === "left" &&
            Math.abs(r.selectLeft - r.labelLeft) <= 2 &&
            Math.abs(r.wrapWidth - r.innerWidth) <= 2 &&
            Math.abs(r.selectWidth - r.innerWidth) <= 2
        ),
        JSON.stringify(layout.rows)
      );
      if (vp.expectTouchTarget) {
        check(
          `[${vp.name}] every composite select meets >= 44x44px touch-target size`,
          layout.rows.every((r) => r.selectWidth >= 44 && r.selectHeight >= 44),
          JSON.stringify(
            layout.rows.map((r) => ({
              w: Math.round(r.selectWidth),
              h: Math.round(r.selectHeight)
            }))
          )
        );
      }
      await page.close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`gift-set-variants.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN gift-set-variants.browser.test.js:", err);
  process.exit(1);
});
