/**
 * @fileoverview The ONE Markdown renderer for Apothecary Journal post text.
 *
 * A post's `content` is written by Savanna in /admin (the field is a rich-text
 * editor that stores Markdown) and is drawn in two places: by the build
 * (scripts/build-site-data.js renders every post into its own static page at
 * /journal/<slug>.html) and by the browser (assets/js/main.js, which still
 * renders a post in place on journal.html when a `#post-<slug>` link cannot be
 * redirected). Two copies of this function would drift the first time one of
 * them was edited, so both load THIS file: the build `require()`s it and
 * journal.html loads it as a plain <script> that publishes `window.YL_MARKDOWN`.
 * scripts/markdown.test.js asserts the two entry points are the same function
 * and that every published post renders identically through each.
 *
 * The renderer has exactly two jobs: cover the handful of formatting marks a
 * shop owner actually needs, and never let post text become live markup.
 *
 * Why this isn't a vendored library. Self-hosting one would have been fine --
 * the site's CSP only blocks CDN scripts, and we already self-host the fonts
 * for that same reason (docs/SELF-HOSTING-FONTS.md) -- so this was a trade,
 * not a constraint:
 *   - snarkdown (1.9 KB minified, MIT) is the closest fit by size, but its
 *     last release was 2020, it passes raw HTML straight through (an
 *     `<img src=x onerror=...>` in a post survives verbatim), writes hrefs
 *     with no scheme check (`[x](javascript:alert(1))` becomes a live link),
 *     and separates paragraphs with `<br />` instead of `<p>` -- which on its
 *     own would restyle every post already published, since the journal
 *     styles `.content p`. Fixing the first two means forking its single
 *     dense minified regex, which throws away the reason to vendor it.
 *   - marked (40 KB minified) and markdown-it (124 KB minified) are each
 *     bigger than every file this site ships except main.js itself, for a
 *     page that renders a couple of posts. marked doesn't sanitize either
 *     (its docs hand you off to DOMPurify); markdown-it is genuinely safe by
 *     default (html:false plus a scheme allowlist) but is ~15x the size of
 *     the ~8 KB below for the same handful of formatting marks.
 * So: escape FIRST, then add formatting to text that can no longer contain
 * markup. Anything unsupported degrades to plain text.
 */
/* global module, require */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./storefront-utils.js"));
  } else {
    root.YL_MARKDOWN = factory(root.YL_UTILS);
  }
})(typeof self !== "undefined" ? self : this, function (utils) {
  "use strict";

  var escapeHtml = utils.escapeHtml;
  var safeLinkUrl = utils.safeLinkUrl;

  /* Inline emphasis tokenizer. Sveltia's editor writes **bold** and _italic_;
     *italic* and __bold__ are accepted too because that's what people type by
     hand. Underscores and asterisks inside a word (soap_batch_2, Bug Off B*tch)
     are not emphasis, which is why the rules check the characters on either
     side. Returns pure token objects so callers can emit either escaped HTML
     (renderMarkdown) or safe vDOM nodes (CMS preview) without duplicating
     parsing logic. */
  function splitEmphasisTokens(tokens, re, type) {
    var out = [];
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (tok.type !== "text") {
        if (tok.children) {
          out.push({
            type: tok.type,
            href: tok.href,
            children: splitEmphasisTokens(tok.children, re, type)
          });
        } else {
          out.push(tok);
        }
        continue;
      }
      var str = tok.text;
      var lastIndex = 0;
      var match;
      re.lastIndex = 0;
      while ((match = re.exec(str)) !== null) {
        var prefix = match[1] || "";
        var inner = match[2];
        var start = match.index + prefix.length;
        if (start > lastIndex) {
          out.push({ type: "text", text: str.slice(lastIndex, start) });
        }
        out.push({ type: type, children: [{ type: "text", text: inner }] });
        lastIndex = re.lastIndex;
      }
      if (lastIndex < str.length) {
        out.push({ type: "text", text: str.slice(lastIndex) });
      }
    }
    return out;
  }

  var DOUBLE_UNDERSCORE_RE = /(^|[^A-Za-z0-9_])__([^\n]+?)__(?![A-Za-z0-9_])/g;
  var DOUBLE_ASTERISK_RE = /()\*\*([^\n]+?)\*\*/g;
  var SINGLE_UNDERSCORE_RE = /(^|[^A-Za-z0-9_])_([^_\n]+?)_(?![A-Za-z0-9_])/g;
  var SINGLE_ASTERISK_RE =
    /(^|[^A-Za-z0-9_*])\*([^*\s\n](?:[^*\n]*?[^*\s\n])?)\*(?![A-Za-z0-9_*])/g;

  function parseEmphasis(str) {
    if (!str) return [];
    var tokens = [{ type: "text", text: str }];
    tokens = splitEmphasisTokens(tokens, DOUBLE_UNDERSCORE_RE, "strong");
    tokens = splitEmphasisTokens(tokens, DOUBLE_ASTERISK_RE, "strong");
    tokens = splitEmphasisTokens(tokens, SINGLE_UNDERSCORE_RE, "em");
    tokens = splitEmphasisTokens(tokens, SINGLE_ASTERISK_RE, "em");
    return tokens;
  }

  /* [label](url). The URL may not contain whitespace, and may contain at most
     one nested pair of parentheses -- enough for the Wikipedia-style
     ".../Arnica_(plant)" links an herbal blog actually uses, while staying a
     single unambiguous match per link (the two alternatives can't match the
     same character, so there is nothing here to backtrack over). */
  var MD_LINK_RE = /\[([^\]\n]*)\]\(((?:[^()\s]|\([^()\s]*\))*)\)/g;

  /* One run of markdown text -> safe inline token array. URLs are checked in
     their raw form (before "&" becomes "&amp;") via safeLinkUrl(). */
  function parseInline(text) {
    var tokens = [];
    var lastIndex = 0;
    var match;
    MD_LINK_RE.lastIndex = 0;
    while ((match = MD_LINK_RE.exec(text)) !== null) {
      if (match.index > lastIndex) {
        tokens = tokens.concat(parseEmphasis(text.slice(lastIndex, match.index)));
      }
      var href = safeLinkUrl(match[2]);
      var labelTokens = parseEmphasis(match[1]);
      // A rejected URL (javascript:, data:, ...) keeps the words and drops
      // the link -- it never reaches an href.
      if (href) {
        tokens.push({ type: "link", href: href, children: labelTokens });
      } else {
        tokens = tokens.concat(labelTokens);
      }
      lastIndex = MD_LINK_RE.lastIndex;
    }
    if (lastIndex < text.length) {
      tokens = tokens.concat(parseEmphasis(text.slice(lastIndex)));
    }
    return tokens;
  }

  function renderInlineTokens(tokens) {
    var html = "";
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (tok.type === "text") {
        html += escapeHtml(tok.text);
      } else if (tok.type === "strong") {
        html += "<strong>" + renderInlineTokens(tok.children || []) + "</strong>";
      } else if (tok.type === "em") {
        html += "<em>" + renderInlineTokens(tok.children || []) + "</em>";
      } else if (tok.type === "link") {
        html +=
          '<a href="' +
          escapeHtml(tok.href) +
          '">' +
          renderInlineTokens(tok.children || []) +
          "</a>";
      }
    }
    return html;
  }

  /* Block structure: blank-line separated paragraphs (what every post written
     before this existed already is), "## " headings, "- " / "* " / "+ " bullet
     lists, "1. " numbered lists, and "***" / "---" / "___" dividers.
     Deliberately not a CommonMark parser -- no tables, code blocks,
     blockquotes or images, all of which are also switched off in the editor
     (see admin/config.yml's `buttons` and `editor_components` for the journal
     `content` field).

     options.headingLevel is the tag a "##" heading becomes (a "###" or deeper
     heading is one level below it, and nothing goes past <h6>). It defaults
     to 3 because on journal.html the post title is the page's <h2>, so
     headings inside a post start at <h3> and never skip a level; the static
     post pages put the title in an <h1> and pass 2 for the same reason. */
  function parseMarkdown(text, options) {
    if (text == null) return [];
    var base = options && options.headingLevel ? Number(options.headingLevel) : 3;
    if (!(base >= 1 && base <= 6)) base = 3;
    var lines = String(text).replace(/\r\n?/g, "\n").split("\n");
    var blocks = [];
    var para = [];
    var items = [];
    var listTag = "";

    function flushPara() {
      if (!para.length) return;
      // Joined with "\n", not " ": a plain-text post then renders the exact
      // same bytes it did before this function existed.
      blocks.push({ type: "p", children: parseInline(para.join("\n")) });
      para = [];
    }

    function flushList() {
      if (!items.length) return;
      blocks.push({
        type: listTag,
        items: items.map(function (item) {
          return parseInline(item);
        })
      });
      items = [];
      listTag = "";
    }

    function pushItem(tag, item) {
      // A "1." right after a "-" starts a second, differently-tagged list.
      if (listTag && listTag !== tag) flushList();
      flushPara();
      listTag = tag;
      items.push(item);
    }

    lines.forEach(function (line) {
      var trimmed = line.trim();
      var heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
      var bullet = /^[-*+]\s+(.+)$/.exec(trimmed);
      var numbered = /^\d{1,9}[.)]\s+(.+)$/.exec(trimmed);

      if (!trimmed) {
        flushPara();
        flushList();
      } else if (/^(\*{3,}|-{3,}|_{3,})$/.test(trimmed)) {
        flushPara();
        flushList();
        blocks.push({ type: "hr" });
      } else if (heading) {
        flushPara();
        flushList();
        var level = Math.min(6, heading[1].length > 2 ? base + 1 : base);
        blocks.push({ type: "h", level: level, children: parseInline(heading[2]) });
      } else if (bullet) {
        pushItem("ul", bullet[1]);
      } else if (numbered) {
        pushItem("ol", numbered[1]);
      } else {
        flushList();
        para.push(line);
      }
    });

    flushPara();
    flushList();
    return blocks;
  }

  function renderMarkdown(text, options) {
    if (text == null) return "";
    var blocks = parseMarkdown(text, options);
    var html = "";
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b.type === "p") {
        html += "<p>" + renderInlineTokens(b.children) + "</p>";
      } else if (b.type === "hr") {
        html += "<hr>";
      } else if (b.type === "h") {
        var tag = "h" + b.level;
        html += "<" + tag + ">" + renderInlineTokens(b.children) + "</" + tag + ">";
      } else if (b.type === "ul" || b.type === "ol") {
        html +=
          "<" +
          b.type +
          ">" +
          b.items
            .map(function (itemTokens) {
              return "<li>" + renderInlineTokens(itemTokens) + "</li>";
            })
            .join("") +
          "</" +
          b.type +
          ">";
      }
    }
    return html;
  }

  function inlineTokensToPlainText(tokens) {
    var text = "";
    if (!Array.isArray(tokens)) return text;
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (!tok || typeof tok !== "object") continue;
      if (tok.type === "text") {
        text += String(tok.text || "");
      } else if (tok.children) {
        text += inlineTokensToPlainText(tok.children);
      }
    }
    return text;
  }

  function markdownToPlainText(text) {
    if (text == null) return "";
    var blocks = parseMarkdown(text);
    var parts = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b.type === "p" || b.type === "h") {
        var blockText = inlineTokensToPlainText(b.children).replace(/\s+/g, " ").trim();
        if (blockText) parts.push(blockText);
      } else if (b.type === "ul" || b.type === "ol") {
        for (var j = 0; j < b.items.length; j++) {
          var itemText = inlineTokensToPlainText(b.items[j]).replace(/\s+/g, " ").trim();
          if (itemText) parts.push(itemText);
        }
      }
    }
    return parts.join(" ");
  }

  return {
    parseMarkdown: parseMarkdown,
    renderMarkdown: renderMarkdown,
    markdownToPlainText: markdownToPlainText,
    escapeHtml: escapeHtml,
    safeLinkUrl: safeLinkUrl
  };
});
