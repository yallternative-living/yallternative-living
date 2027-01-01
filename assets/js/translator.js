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
  let pendingWatch = null;
  let reqSeq = 0;
  let ensureLocaleOverride = null;
  let engine = null;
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
      const finish = () => {
        if (done) return;
        done = 1;
        clearTimeout(timer);
        const ok = Boolean(ready());
        if (!ok) delete loads[src];
        resolve(ok);
      };
      const s = d.createElement("script");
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

  function ensureLocalesFor(code) {
    if (code === "en") return Promise.resolve(true);
    const dataTask = loadScript("/assets/js/locales-data.js?v=2.0", () =>
      Boolean(win()?.YL_BRAND_GLOSSARY || G.YL_BRAND_GLOSSARY)
    );
    return Promise.all([dataTask, callEng("ensureLocalesFor", code)]).then(([dataOk, dictOk]) => {
      if (!dataOk || !dictOk || !engine) return false;
      engine.buildLookupIndices();
      return true;
    });
  }

  function toggleLabelFor(code) {
    const upper = String(code || "en").toUpperCase();
    const name = LANGUAGES.find((l) => l.code === code)?.name || code;
    const loc = t("tpl.selectLanguageCurrent", { code: upper, name }, code);
    return loc && loc !== "tpl.selectLanguageCurrent"
      ? loc
      : `Select language, current language ${upper}, ${name}`;
  }

  const navLabelFor = (code) => lookupByKey("nav.selectLanguage", code) || "Select language";

  function updateUIState(langCode) {
    const d = doc();
    if (!d) return;
    d.querySelectorAll(".lang-option").forEach((btn) => {
      const sel = btn.getAttribute("data-lang") === langCode;
      btn.classList.toggle("active", sel);
      btn.setAttribute("aria-selected", String(sel));
    });
    const ind = d.querySelector(".lang-current-code");
    if (ind) ind.textContent = langCode.toUpperCase();
    d.querySelector(".lang-toggle")?.setAttribute?.("aria-label", toggleLabelFor(langCode));
    (d.getElementById?.("langDropdown") || d.querySelector("#langDropdown"))?.setAttribute?.(
      "aria-label",
      navLabelFor(langCode)
    );
  }

  async function setLanguage(langCode, options) {
    const target = isKnown(langCode) ? langCode : "en";
    const prevLang = currentLang;
    const id = ++reqSeq;
    if (target !== "en" && !(await ensureLocalesFor(target))) return currentLang;
    if (id !== reqSeq) return currentLang;

    currentLang = target;

    const d = doc();
    if (d?.documentElement) {
      document.documentElement.setAttribute("lang", target);
      d.documentElement.setAttribute("dir", "ltr");
      d.documentElement.setAttribute("data-yl-lang", target);
    }

    if (options?.persist !== false) tryGet(() => G.localStorage?.setItem("yl-lang", target));
    updateUIState(target);

    if (engine) {
      if (target !== "en") engine.initMutationObserver();
      engine.applyLanguage(target);
    }

    if (d?.dispatchEvent && typeof G.CustomEvent === "function") {
      d.dispatchEvent(
        new G.CustomEvent("yl-language-changed", { detail: { lang: target, prevLang } })
      );
    }
    if (
      typeof window !== "undefined" &&
      typeof window.plausible === "function" &&
      prevLang !== target
    ) {
      window.plausible("Language Changed", { props: { language: target } });
    }
    return target;
  }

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

  function initUI() {
    const d = doc();
    const navCta = d?.querySelector(".nav-cta");
    if (!navCta || d.getElementById("langSelectorWrap")) return;

    const wrap = makeEl(d, "div", "lang-selector-wrap notranslate", { id: "langSelectorWrap" });
    const toggleBtn = makeEl(d, "button", "lang-toggle", {
      "aria-label": toggleLabelFor(currentLang),
      "aria-expanded": "false",
      "aria-haspopup": "listbox",
      "aria-controls": "langDropdown"
    });
    toggleBtn.innerHTML = `${globeSVG}<span class="lang-current-code">${currentLang.toUpperCase()}</span>`;

    const dropdown = makeEl(d, "div", "lang-dropdown", {
      id: "langDropdown",
      role: "listbox",
      "aria-label": navLabelFor(currentLang)
    });

    const opts = [];
    const setOpen = (open, last) => {
      dropdown.classList.toggle("open", open);
      toggleBtn.setAttribute("aria-expanded", String(open));
      if (open && opts.length) {
        (last
          ? opts[opts.length - 1]
          : dropdown.querySelector(".lang-option.active") || opts[0]
        )?.focus?.();
      }
    };

    for (const lang of LANGUAGES) {
      const active = lang.code === currentLang;
      const btn = makeEl(d, "button", `lang-option${active ? " active" : ""}`, {
        role: "option",
        "aria-selected": String(active),
        "data-lang": lang.code,
        lang: lang.code
      });
      btn.textContent = lang.name;
      btn.addEventListener("click", async () => {
        setOpen(false);
        await setLanguage(lang.code);
        toggleBtn.focus();
      });
      dropdown.appendChild(btn);
      opts.push(btn);
    }

    wrap.appendChild(toggleBtn);
    wrap.appendChild(dropdown);

    const themeToggle = d.getElementById("themeToggle");
    if (themeToggle?.parentNode === navCta) navCta.insertBefore(wrap, themeToggle);
    else navCta.appendChild(wrap);

    toggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setOpen(!dropdown.classList.contains("open"));
    });

    toggleBtn.addEventListener("keydown", (e) => {
      const k = e.key;
      if (k === "ArrowDown" || k === "Enter" || k === " " || k === "ArrowUp") {
        e.preventDefault();
        setOpen(true, k === "ArrowUp");
      }
    });

    dropdown.addEventListener("keydown", (e) => {
      const k = e.key;
      const len = opts.length;
      if (k === "Tab") return setOpen(false);
      if (k === "Escape") {
        e.preventDefault();
        setOpen(false);
        return toggleBtn.focus();
      }
      const idx = opts.indexOf(d.activeElement);
      const next =
        k === "ArrowDown"
          ? (idx + 1) % len
          : k === "ArrowUp"
            ? (idx - 1 + len) % len
            : k === "Home"
              ? 0
              : k === "End"
                ? len - 1
                : -1;
      if (next >= 0 && len) {
        e.preventDefault();
        opts[next].focus();
      }
    });

    d.addEventListener("click", (e) => {
      if (!wrap.contains(e.target)) setOpen(false);
    });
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

  function waitForLocales() {
    if (pendingWatch !== null || typeof setTimeout !== "function") return;
    let attempts = 0;
    const tick = () => {
      const loc = getLocales();
      if (loc?.en?.phrases && Object.keys(loc).some((c) => c !== "en" && loc[c]?.phrases)) {
        pendingWatch = null;
        init();
      } else {
        pendingWatch = ++attempts < 100 ? setTimeout(tick, 50) : null;
      }
    };
    pendingWatch = setTimeout(tick, 50);
  }

  async function init() {
    const initial = getInitialLanguageSource();
    const lang = initial.lang;
    currentLang = "en";

    initUI();
    updateUIState("en");

    engine?.buildLookupIndices();
    engine?.initMutationObserver();

    if (lang !== "en") {
      if ((await setLanguage(lang, { persist: initial.source === "stored" })) !== lang) {
        waitForLocales();
      }
    }
  }

  if (typeof module !== "undefined" && module.exports && typeof require === "function") {
    tryGet(() => attachEngine(require("./translator-engine.js")));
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
      if (pendingWatch !== null) {
        clearTimeout(pendingWatch);
        pendingWatch = null;
      }
      engine?.reset();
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
