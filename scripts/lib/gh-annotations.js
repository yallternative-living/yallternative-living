/**
 * @fileoverview Sanitized GitHub Actions `::error` workflow command helpers.
 *
 * Ensures page content, selector text, or error messages emitted in workflow
 * annotations can never inject newlines, control characters, or workflow
 * commands (`::...::` or `%0A` / `%0D` escapes).
 */

const MAX_ANNOTATION_LEN = 500;

/**
 * Sanitizes text for use inside a GitHub Actions workflow command message.
 * Strips CR/LF and control characters, neutralizes `::` command delimiters
 * and `%XX` percent-escapes that GitHub Actions decodes into newlines.
 *
 * @param {string} text
 * @param {number} [maxLen=500]
 * @returns {string}
 */
function sanitizeAnnotationText(text, maxLen = MAX_ANNOTATION_LEN) {
  let clean = String(text == null ? "" : text)
    // eslint-disable-next-line no-control-regex
    .replace(/[\r\n\x00-\x1f\x7f]+/g, " ")
    .replace(/::+/g, ": ")
    .replace(/%(?=[0-9a-fA-F]{2})/g, "%25")
    .replace(/\s+/g, " ")
    .trim();

  if (maxLen > 3 && clean.length > maxLen) {
    clean = clean.slice(0, maxLen - 3).trimEnd() + "...";
  }
  return clean;
}

/**
 * Sanitizes a GitHub Actions workflow command `title=` property value.
 * Strips control chars and property delimiters (`:`, `,`, `%`).
 *
 * @param {string} title
 * @returns {string}
 */
function sanitizeAnnotationTitle(title) {
  return (
    String(title == null ? "" : title)
      // eslint-disable-next-line no-control-regex
      .replace(/[\r\n\x00-\x1f\x7f]+/g, " ")
      .replace(/[:,%]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * Sanitizes a GitHub Actions workflow command `file=` property value.
 * Normalizes path separators, strips leading `./`, and removes control chars
 * and property delimiters (`:`, `,`, `%`).
 *
 * @param {string} filePath
 * @returns {string}
 */
function sanitizeAnnotationFile(filePath) {
  return (
    String(filePath == null ? "" : filePath)
      .replace(/\\/g, "/")
      // eslint-disable-next-line no-control-regex
      .replace(/[\r\n\x00-\x1f\x7f]+/g, " ")
      .replace(/[:,%]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.\//, "")
  );
}

/**
 * Formats a sanitized GitHub Actions `::error` command line.
 *
 * @param {string} title
 * @param {string} message
 * @param {{ file?: string }} [options]
 * @returns {string}
 */
function formatWorkflowError(title, message, options) {
  const safeFile = options && options.file ? sanitizeAnnotationFile(options.file) : "";
  const safeTitle = sanitizeAnnotationTitle(title);
  const safeMessage = sanitizeAnnotationText(message);
  const props = [];
  if (safeFile) props.push(`file=${safeFile}`);
  if (safeTitle) props.push(`title=${safeTitle}`);
  if (props.length) {
    return `::error ${props.join(",")}::${safeMessage}`;
  }
  return `::error::${safeMessage}`;
}

/**
 * Emits a sanitized GitHub Actions `::error` annotation line to stdout.
 *
 * @param {string} title
 * @param {string} message
 * @param {{ file?: string }} [options]
 * @returns {string} The emitted line
 */
function emitWorkflowError(title, message, options) {
  const line = formatWorkflowError(title, message, options);
  console.log(line);
  return line;
}

/**
 * Extracts the first `::error` annotation from a captured gate log.
 *
 * @param {string} logText
 * @returns {{ title: string, message: string, file?: string } | null}
 */
function extractWorkflowErrorFromLog(logText) {
  const lines = String(logText || "").split(/\r?\n/);
  for (const rawLine of lines) {
    const match = rawLine.match(/^::error(?:\s+([^:]*))?::(.*)$/);
    if (match) {
      let title = "";
      let file = "";
      if (match[1]) {
        const props = match[1].split(",");
        for (const prop of props) {
          const eqIdx = prop.indexOf("=");
          if (eqIdx === -1) continue;
          const key = prop.slice(0, eqIdx).trim();
          const val = prop.slice(eqIdx + 1);
          if (key === "title") title = sanitizeAnnotationTitle(val);
          if (key === "file") file = sanitizeAnnotationFile(val);
        }
      }
      const result = {
        title,
        message: sanitizeAnnotationText(match[2] || "")
      };
      if (file) result.file = file;
      return result;
    }
  }
  return null;
}

/**
 * Extracts unique HTML page paths mentioned in text (e.g. `shop.html`,
 * `products/miracle-balm.html`, `journal/spring-notes.html`).
 *
 * @param {string|string[]} input
 * @param {number} [limit=3]
 * @returns {string[]}
 */
function extractMentionedPages(input, limit = 3) {
  const items = Array.isArray(input) ? input : [input];
  const pages = [];
  const seen = new Set();
  const pageRegex = /(?:^|[\s/("'`])((?:products\/|journal\/)?[a-z0-9][a-z0-9-]*\.html)\b/gi;
  for (const item of items) {
    const text = String(item || "");
    let match;
    while ((match = pageRegex.exec(text)) !== null) {
      const page = match[1].replace(/^\/+/, "");
      if (!seen.has(page)) {
        seen.add(page);
        pages.push(page);
        if (pages.length >= limit) return pages;
      }
    }
  }
  return pages;
}

module.exports = {
  MAX_ANNOTATION_LEN,
  sanitizeAnnotationText,
  sanitizeAnnotationTitle,
  sanitizeAnnotationFile,
  formatWorkflowError,
  emitWorkflowError,
  extractWorkflowErrorFromLog,
  extractMentionedPages
};
