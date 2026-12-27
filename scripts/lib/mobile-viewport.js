/* global window, document */
/**
 * @fileoverview Reusable mobile viewport and layout assertion helpers for both
 * Playwright contexts and Puppeteer pages (`<= 430px` mobile widths).
 */

"use strict";

const MOBILE_VIEWPORTS = Object.freeze({
  iphone: Object.freeze({
    name: "mobile-390x844",
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true
  }),
  se: Object.freeze({
    name: "mobile-375x667",
    width: 375,
    height: 667,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true
  })
});

const DEFAULT_MOBILE_VIEWPORT = MOBILE_VIEWPORTS.iphone;

/**
 * Resolves a preset name ("iphone" | "se") or custom viewport object.
 *
 * @param {string|object} [viewport]
 * @returns {{name: string, width: number, height: number, deviceScaleFactor: number, isMobile: boolean, hasTouch: boolean}}
 */
function resolveMobileViewport(viewport) {
  if (!viewport) return DEFAULT_MOBILE_VIEWPORT;
  if (typeof viewport === "string") {
    const preset = MOBILE_VIEWPORTS[viewport];
    if (!preset) {
      throw new Error(`Unknown mobile viewport preset: ${viewport}`);
    }
    return preset;
  }
  const width = Number(viewport.width) || DEFAULT_MOBILE_VIEWPORT.width;
  const height = Number(viewport.height) || DEFAULT_MOBILE_VIEWPORT.height;
  return {
    name: viewport.name || `mobile-${width}x${height}`,
    width,
    height,
    deviceScaleFactor: Number(viewport.deviceScaleFactor) || 2,
    isMobile: viewport.isMobile !== false,
    hasTouch: viewport.hasTouch !== false
  };
}

/**
 * Builds Playwright `browser.newContext(...)` options for a mobile viewport.
 *
 * @param {string|object} [viewport]
 * @param {object} [extra]
 * @returns {object}
 */
function playwrightMobileContextOptions(viewport, extra = {}) {
  const vp = resolveMobileViewport(viewport);
  return Object.assign(
    {
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.deviceScaleFactor,
      isMobile: vp.isMobile,
      hasTouch: vp.hasTouch
    },
    extra
  );
}

/**
 * Creates a Playwright BrowserContext configured for a mobile viewport.
 *
 * @param {object} browser Playwright Browser instance
 * @param {string|object} [viewport]
 * @param {object} [extra]
 * @returns {Promise<object>}
 */
async function createPlaywrightMobileContext(browser, viewport, extra = {}) {
  return browser.newContext(playwrightMobileContextOptions(viewport, extra));
}

/**
 * Applies a mobile viewport to a Puppeteer Page instance.
 *
 * @param {object} page Puppeteer Page instance
 * @param {string|object} [viewport]
 * @returns {Promise<{name: string, width: number, height: number, deviceScaleFactor: number, isMobile: boolean, hasTouch: boolean}>}
 */
async function applyPuppeteerMobileViewport(page, viewport) {
  const vp = resolveMobileViewport(viewport);
  await page.setViewport({
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: vp.deviceScaleFactor,
    isMobile: vp.isMobile,
    hasTouch: vp.hasTouch
  });
  return vp;
}

/**
 * Measures horizontal overflow on either a Playwright or Puppeteer page.
 *
 * @param {object} page Playwright or Puppeteer page
 * @returns {Promise<{innerWidth: number, clientWidth: number, scrollWidth: number, overflowPx: number, hasOverflow: boolean, offenders: Array<{tag: string, id: string, className: string, right: number}>}>}
 */
async function measureHorizontalOverflow(page) {
  return page.evaluate(() => {
    const innerWidth = window.innerWidth;
    const docEl = document.documentElement;
    const body = document.body;
    const clientWidth = docEl ? docEl.clientWidth : innerWidth;
    const scrollWidth = Math.max(docEl ? docEl.scrollWidth : 0, body ? body.scrollWidth : 0);
    const overflowPx = Math.max(0, Math.ceil(scrollWidth - innerWidth));
    const offenders = [];
    if (overflowPx > 0) {
      const nodes = document.querySelectorAll("body *");
      for (let i = 0; i < nodes.length && offenders.length < 8; i++) {
        const el = nodes[i];
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && rect.right > innerWidth + 1) {
          offenders.push({
            tag: el.tagName,
            id: el.id || "",
            className: typeof el.className === "string" ? el.className.slice(0, 60) : "",
            right: Math.round(rect.right)
          });
        }
      }
    }
    return {
      innerWidth,
      clientWidth,
      scrollWidth,
      overflowPx,
      hasOverflow: overflowPx > 0,
      offenders
    };
  });
}

/**
 * Inspects visible interactive touch controls on either a Playwright or Puppeteer page.
 * Ensures each selector matches at least one visible element inside the viewport with
 * usable touch dimensions.
 *
 * @param {object} page Playwright or Puppeteer page
 * @param {Array<string>} selectors CSS selectors for interactive controls
 * @param {{minHeight?: number, minWidth?: number}} [options]
 * @returns {Promise<{ok: boolean, innerWidth: number, results: Array<object>}>}
 */
async function inspectTouchControls(page, selectors, options = {}) {
  const minHeight = Number(options.minHeight) || 36;
  const minWidth = Number(options.minWidth) || 36;
  return page.evaluate(
    ({ sels, minH, minW }) => {
      const innerWidth = window.innerWidth;
      const results = sels.map((selector) => {
        const el = document.querySelector(selector);
        if (!el) {
          return { selector, found: false, visible: false, ok: false, reason: "missing" };
        }
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const visible =
          !el.hidden &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          rect.width > 0 &&
          rect.height > 0;
        const withinViewport = rect.left >= -1 && rect.right <= innerWidth + 1;
        const touchSized = rect.height >= minH && rect.width >= minW;
        const ok = visible && withinViewport && touchSized;
        return {
          selector,
          found: true,
          visible,
          withinViewport,
          touchSized,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          ok,
          reason: !visible
            ? "not-visible"
            : !withinViewport
              ? "clipped-horizontally"
              : !touchSized
                ? `too-small(${Math.round(rect.width)}x${Math.round(rect.height)})`
                : "ok"
        };
      });
      return {
        ok: results.length > 0 && results.every((r) => r.ok),
        innerWidth,
        results
      };
    },
    { sels: selectors, minH: minHeight, minW: minWidth }
  );
}

module.exports = {
  MOBILE_VIEWPORTS,
  DEFAULT_MOBILE_VIEWPORT,
  resolveMobileViewport,
  playwrightMobileContextOptions,
  createPlaywrightMobileContext,
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
};
