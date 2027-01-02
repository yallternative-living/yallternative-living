/**
 * @fileoverview Lazy-loaded language switcher dropdown UI and locale switcher.
 *
 * Loaded on demand by assets/js/translator.js when the shopper opens the
 * language picker, calls setLanguage(), or arrives with a non-English locale
 * preference (or synchronously under Node.js for unit tests).
 */
/* global module */
(function () {
  "use strict";

  const G = globalThis;
  const win = () => G.window;
  const doc = () => G.document;

  function createTranslatorMenu({
    LANGUAGES,
    lookupByKey,
    t,
    loadScript,
    makeEl,
    callEng,
    getEngine,
    getLang,
    setLang
  }) {
    let reqSeq = 0;

    function ensureLocalesFor(code) {
      if (code === "en") return Promise.resolve(true);
      const dataTask = loadScript("/assets/js/locales-data.js?v=2.0", () =>
        Boolean(win()?.YL_BRAND_GLOSSARY || G.YL_BRAND_GLOSSARY)
      );
      return Promise.all([dataTask, callEng("ensureLocalesFor", code)]).then(([dataOk, dictOk]) => {
        const eng = getEngine();
        if (!dataOk || !dictOk || !eng) return false;
        eng.buildLookupIndices();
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

    function mountDropdown(wrap, toggleBtn) {
      const d = doc();
      if (!d || !wrap || !toggleBtn) return null;
      const existing = wrap.querySelector("#langDropdown");
      if (existing) return existing.__ylSetOpen || null;

      toggleBtn.__ylOff?.();
      delete toggleBtn.__ylOff;

      const langCode = getLang();
      toggleBtn.setAttribute("aria-label", toggleLabelFor(langCode));

      const dropdown = makeEl(d, "div", "lang-dropdown", {
        id: "langDropdown",
        role: "listbox",
        "aria-label": navLabelFor(langCode)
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
        const active = lang.code === langCode;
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

      wrap.appendChild(dropdown);

      toggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        setOpen(!dropdown.classList.contains("open"));
      });

      toggleBtn.addEventListener("keydown", (e) => {
        if (["ArrowDown", "Enter", " ", "ArrowUp"].includes(e.key)) {
          e.preventDefault();
          setOpen(true, e.key === "ArrowUp");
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

      dropdown.__ylSetOpen = setOpen;
      return setOpen;
    }

    async function setLanguage(langCode, options) {
      const target = LANGUAGES.some((l) => l.code === langCode) ? langCode : "en";
      const prevLang = getLang();
      const id = ++reqSeq;
      if (target !== "en" && !(await ensureLocalesFor(target))) return getLang();
      if (id !== reqSeq) return getLang();

      setLang(target);

      const d = doc();
      if (d?.documentElement) {
        document.documentElement.setAttribute("lang", target);
        d.documentElement.setAttribute("dir", "ltr");
        d.documentElement.setAttribute("data-yl-lang", target);
      }

      if (options?.persist !== false) {
        try {
          G.localStorage?.setItem("yl-lang", target);
        } catch {
          // ignore storage failures
        }
      }
      const wrap = d?.getElementById?.("langSelectorWrap");
      if (wrap && !wrap.querySelector("#langDropdown")) {
        mountDropdown(wrap, wrap.querySelector(".lang-toggle"));
      }
      updateUIState(target);

      const eng = getEngine();
      if (eng) {
        if (target !== "en") eng.initMutationObserver();
        eng.applyLanguage(target);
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

    return {
      ensureLocalesFor,
      toggleLabelFor,
      navLabelFor,
      updateUIState,
      mountDropdown,
      setLanguage,
      reset: () => {
        reqSeq = 0;
      }
    };
  }

  if (typeof window !== "undefined") {
    window.__YL_TM = createTranslatorMenu;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = createTranslatorMenu;
  }
})();
