/**
 * @fileoverview Build-time Social Feed Verification & Syndication Script.
 * Invoked by scripts/build-site-data.js during npm run build-data and Netlify
 * builds to validate images, URLs, and handles in assets/data/social-feed.json.
 */
const fs = require("fs");
const path = require("path");
const { instagramPermalink } = require("../assets/js/product-card-utils.js");

const INSTAGRAM_HOST_RE = /^https?:\/\/(?:www\.)?instagram\.com\//i;

function syncSocialFeed() {
  const feedPath = path.join(__dirname, "..", "assets", "data", "social-feed.json");
  if (!fs.existsSync(feedPath)) {
    console.warn("[social-feed-sync] Warning: assets/data/social-feed.json not found");
    return;
  }

  try {
    const raw = fs.readFileSync(feedPath, "utf8");
    const data = JSON.parse(raw);
    const posts = data.posts || [];
    let validCount = 0;

    posts.forEach((post, i) => {
      if (!post.id) post.id = `ugc-${i + 1}`;
      const trimmedHandle = typeof post.handle === "string" ? post.handle.trim() : "";
      post.handle = trimmedHandle || "@yallternativeliving";

      // Warn if a static post URL points to an Instagram profile root rather
      // than an individual /p/, /reel/, or /tv/ post permalink.
      if (post.url) {
        const trimmedUrl = String(post.url).trim();
        if (trimmedUrl && INSTAGRAM_HOST_RE.test(trimmedUrl) && !instagramPermalink(trimmedUrl)) {
          console.warn(
            `[social-feed-sync] Warning: post "${post.id}" url points to a profile root instead of a specific /p/ or /reel/ post permalink: ${trimmedUrl}`
          );
        }
      }

      // Verify local image path if specified
      if (post.image && post.image.startsWith("assets/")) {
        const imgOnDisk = path.join(__dirname, "..", post.image);
        if (!fs.existsSync(imgOnDisk)) {
          console.warn(`[social-feed-sync] Warning: image not found on disk: ${post.image}`);
        } else {
          validCount++;
        }
      }
    });

    const nextRaw = JSON.stringify(data, null, 2) + "\n";
    if (nextRaw !== raw) {
      fs.writeFileSync(feedPath, nextRaw, "utf8");
    }

    console.log(
      `[social-feed-sync] Verified ${posts.length} UGC posts (${validCount} local assets verified).`
    );
  } catch (err) {
    console.error("[social-feed-sync] Error parsing social-feed.json:", err.message);
  }
}

if (require.main === module) {
  syncSocialFeed();
}

module.exports = { syncSocialFeed };
