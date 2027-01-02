/**
 * @fileoverview English-first localization shim with lazy engine loading.
 *
 * Keeps default English storefront visits lightweight by rendering the language
 * switcher, resolving English `tpl.*` templates from `assets/js/locales/en.js`,
 * and reading initial language preferences without downloading the DOM walker,
 * MutationObserver, or brand glossary until a non-English locale is active.
 */
/* global module, require */
(function () {
  "use strict";

  const G = globalThis;
  const LANGUAGES = [
    { code: "en", name: "English" },
    { code: "es", name: "Español" }
  ];

  const globeSVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="icon-globe" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/>' +
    '<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>' +
    "</svg>";

  let currentLang = "en";
  let ensureLocaleOverride = null;
  let engine = null;
  let menu = null;
  const nodeRegistry = {};
  const loads = {};

  const win = () => G.window;
  const doc = () => G.document;
  const tryGet = (fn, fb) => {
    try {
      return fn();
    } catch {
      return fb;
    }
  };
  const isKnown = (c) => Boolean(c && LANGUAGES.some((l) => l.code === c));
  const getLocales = () => win()?.YL_LOCALES || G.YL_LOCALES || nodeRegistry;

  const lookupByKey = (key, lang) => {
    if (!key || typeof key !== "string") return null;
    const loc = getLocales();
    return loc?.[lang]?.phrases?.[key] || loc?.en?.phrases?.[key] || null;
  };

  const lookupPhrase = (phrase, lang) => (engine ? engine.lookupPhrase(phrase, lang) : phrase);

  function renderTemplate(str, vars, lang) {
    if (typeof str !== "string" || !str || !vars || typeof vars !== "object") return str;
    const nonEn = lang && lang !== "en";
    const val = (v) => (nonEn ? lookupPhrase(String(v), lang) : String(v));
    return str.replace(/\{(\w+)\}/g, (m, k) => {
      if (!Object.prototype.hasOwnProperty.call(vars, k) || vars[k] == null) return m;
      return Array.isArray(vars[k]) ? vars[k].map(val).join(" / ") : val(vars[k]);
    });
  }

  function t(key, vars, targetLang) {
    const lang = targetLang || currentLang;
    const tpl = lookupByKey(key, lang);
    if (!tpl) return key;
    const out = renderTemplate(tpl, vars, lang);
    if (lang && lang !== "en" && engine && getLocales()?.[lang]?.phrases?.[key]) {
      engine.recordLocalizedOutput(lang, out);
    }
    return out;
  }

  function attachEngine(factory) {
    if (!engine && typeof factory === "function") {
      engine = factory({
        LANGUAGES,
        getLocales,
        nodeRegistry,
        lookupByKey,
        t,
        getCurrentLang: () => currentLang,
        getEnsureLocaleOverride: () => ensureLocaleOverride
      });
    }
    return engine;
  }

  function loadScript(src, ready) {
    if (ready()) return Promise.resolve(true);
    const d = doc();
    if (!d?.createElement) return Promise.resolve(true);
    if (loads[src]) return loads[src];
    loads[src] = new Promise((resolve) => {
      let done;
      let timer;
      const s = d.createElement("script");
      const finish = () => {
        if (done) return;
        done = 1;
        clearTimeout(timer);
        const ok = Boolean(ready());
        if (!ok) {
          delete loads[src];
          s.parentNode?.removeChild?.(s);
        }
        resolve(ok);
      };
      s.src = src;
      s.async = false;
      s.onload = s.onerror = finish;
      if (typeof setTimeout === "function") timer = setTimeout(finish, 10000);
      (d.head || d.body || d.documentElement).appendChild(s);
    });
    return loads[src];
  }

  const ensureEngine = () =>
    engine
      ? Promise.resolve(engine)
      : loadScript("/assets/js/translator-engine.js?v=2.0", () =>
          Boolean(engine || win()?.__YL_TE)
        ).then((ok) => (ok ? attachEngine(win()?.__YL_TE) || engine : null));

  const callEng = (m, a) =>
    engine ? engine[m](a) : ensureEngine().then((eng) => (eng ? eng[m](a) : false));

  function makeEl(d, tag, cls, attrs) {
    const el = d.createElement(tag);
    el.className = cls;
    if (tag === "button") el.type = "button";
    for (const k in attrs) {
      if (k === "id") el.id = attrs[k];
      else el.setAttribute(k, attrs[k]);
    }
    return el;
  }

  function attachMenu(factory) {
    if (!menu && typeof factory === "function") {
      menu = factory({
        LANGUAGES,
        lookupByKey,
        t,
        loadScript,
        makeEl,
        callEng,
        getEngine: () => engine,
        getLang: () => currentLang,
        setLang: (c) => {
          currentLang = c;
        }
      });
    }
    return menu;
  }

  const ensureMenu = () =>
    menu
      ? Promise.resolve(menu)
      : loadScript("/assets/js/translator-menu.js?v=2.0", () =>
          Boolean(menu || win()?.__YL_TM)
        ).then((ok) => (ok ? attachMenu(win()?.__YL_TM) || menu : null));

  const callMenu = (m, ...a) =>
    menu
      ? menu[m](...a)
      : ensureMenu().then((x) => (x ? x[m](...a) : m === "setLanguage" ? currentLang : false));

  const ensureLocalesFor = (code) =>
    code === "en" ? Promise.resolve(true) : callMenu("ensureLocalesFor", code);

  const setLanguage = (langCode, options) => callMenu("setLanguage", langCode, options);

  function initUI() {
    const d = doc();
    const navCta = d?.querySelector(".nav-cta");
    if (!navCta || d.getElementById("langSelectorWrap")) return;

    const wrap = makeEl(d, "div", "lang-selector-wrap notranslate", { id: "langSelectorWrap" });
    const toggleBtn = makeEl(d, "button", "lang-toggle", {
      "aria-label": menu
        ? menu.toggleLabelFor(currentLang)
        : "Select language, current language EN, English",
      "aria-expanded": "false",
      "aria-haspopup": "listbox",
      "aria-controls": "langDropdown"
    });
    toggleBtn.innerHTML = `${globeSVG}<span class="lang-current-code">${currentLang.toUpperCase()}</span>`;

    wrap.appendChild(toggleBtn);

    const themeToggle = d.getElementById("themeToggle");
    if (themeToggle?.parentNode === navCta) navCta.insertBefore(wrap, themeToggle);
    else navCta.appendChild(wrap);

    if (menu) {
      menu.mountDropdown(wrap, toggleBtn);
      return;
    }

    let pending;
    const activate = (openLast) =>
      (pending ||= ensureMenu().then((m) => {
        pending = null;
        m?.mountDropdown(wrap, toggleBtn)?.(true, openLast);
      }));
    const onClick = (e) => {
      e.stopPropagation();
      activate(false);
    };
    const onKey = (e) => {
      if (["ArrowDown", "Enter", " ", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        activate(e.key === "ArrowUp");
      }
    };
    toggleBtn.addEventListener("click", onClick);
    toggleBtn.addEventListener("keydown", onKey);
    toggleBtn.__ylOff = () => {
      toggleBtn.removeEventListener("click", onClick);
      toggleBtn.removeEventListener("keydown", onKey);
    };
  }

  function detectBrowserLanguage() {
    const tags = tryGet(() => {
      const nav = G.navigator;
      return nav?.languages?.length ? nav.languages : nav?.language ? [nav.language] : [];
    }, []);
    for (const tag of tags) {
      const base = String(tag || "")
        .toLowerCase()
        .split("-")[0]
        .trim();
      if (isKnown(base)) return base;
    }
    return null;
  }

  function getInitialLanguageSource() {
    const urlCode = tryGet(
      () => (new URLSearchParams(win()?.location?.search || "").get("lang") || "").toLowerCase(),
      ""
    );
    if (isKnown(urlCode)) return { lang: urlCode, source: "url" };

    const savedCode = tryGet(() => (G.localStorage?.getItem("yl-lang") || "").toLowerCase(), "");
    if (isKnown(savedCode)) return { lang: savedCode, source: "stored" };

    const detected = detectBrowserLanguage();
    return detected ? { lang: detected, source: "browser" } : { lang: "en", source: "default" };
  }

  const getInitialLanguage = () => getInitialLanguageSource().lang;

  async function init() {
    const initial = getInitialLanguageSource();
    const lang = initial.lang;
    currentLang = "en";

    initUI();
    if (menu) menu.updateUIState("en");

    engine?.buildLookupIndices();
    engine?.initMutationObserver();

    if (lang !== "en") {
      await setLanguage(lang, { persist: initial.source === "stored" });
    }
  }

  if (typeof module !== "undefined" && module.exports && typeof require === "function") {
    tryGet(() => attachEngine(require("./translator-engine.js")));
    tryGet(() => attachMenu(require("./translator-menu.js")));
  }

  const YL_TRANSLATOR = {
    LANGUAGES,
    getCurrentLanguage: () => currentLang,
    setLanguage,
    lookupPhrase,
    lookupByKey,
    t,
    renderTemplate,
    getInitialLanguage,
    getInitialLanguageSource,
    detectBrowserLanguage,
    ensureLocale: (code) => callEng("ensureLocale", code),
    ensureLocalesFor,
    _setEnsureLocaleForTest: (fn) => {
      ensureLocaleOverride = typeof fn === "function" ? fn : null;
    },
    initUI,
    init,
    _getInternalState: () => ({
      currentLang,
      observer: engine?.getObserver() ?? null,
      isTranslating: engine?.isTranslating() ?? false
    }),
    _resetInternalState: () => {
      currentLang = "en";
      engine?.reset();
      menu?.reset();
    }
  };
  for (const m of [
    "translateTree",
    "translateNode",
    "isProtectedTerm",
    "hasEnglishIndex",
    "isLocaleRegistered",
    "hydrateLocale"
  ]) {
    YL_TRANSLATOR[m] = (...a) => (engine ? engine[m](...a) : m[0] === "t" ? undefined : false);
  }

  if (win()) {
    win().YL_TRANSLATOR = YL_TRANSLATOR;
    win().YL_T = t;
  }
  if (typeof module !== "undefined" && module.exports) module.exports = YL_TRANSLATOR;

  const d = doc();
  if (d) {
    if (d.readyState !== "loading") init();
    else d.addEventListener("DOMContentLoaded", init);
  }
})();
