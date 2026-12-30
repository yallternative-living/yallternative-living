/* global module */
/**
 * @fileoverview UGC community social feed renderer (static fallback + optional
 * live Behold Instagram feed hydration). Loaded only by index.html and
 * shop.html as a plain deferred <script> BEFORE main.js.
 *
 * Publishes window.YL_UGC_FEED (called once by main.js). In Node (the unit
 * tests) main.js imports it with require("./ugc-feed.js").
 */
((root) => {
  "use strict";

  /* Only fetch the live Behold Instagram feed on production hosts and outside
     automated browsers (same boundary as assets/js/telemetry.js). Every local
     preview, CI integration run, and browser audit that opens index.html or
     shop.html otherwise counts against Behold's monthly view quota (which hit
     HTTP 402 pausedByOverage on 2026-11-28). Non-production and webdriver
     sessions render the static YL_SOCIAL_FEED fallback instead. */
  var LIVE_SOCIAL_PROD_HOSTS = ["yallternativeliving.com", "www.yallternativeliving.com"];

  var makeUgcFeed = (S) => {
    S = S || {};
    var {
      _S,
      attrEsc,
      byId,
      enableSocialFeed,
      i18nVarsAttr,
      instagramFeedId,
      instagramPermalink,
      pictureHTML,
      safeImageSrc,
      wireReveal
    } = S;

    function shouldFetchLiveSocialFeed() {
      if (
        (typeof window !== "undefined" && window.navigator && window.navigator.webdriver) ||
        (typeof navigator !== "undefined" && navigator && navigator.webdriver)
      ) {
        return false;
      }
      var host;
      try {
        host = (typeof window !== "undefined" && window.location && window.location.hostname) || "";
      } catch {
        return false;
      }
      return LIVE_SOCIAL_PROD_HOSTS.indexOf(String(host).toLowerCase()) !== -1;
    }

    function renderUgcFeed(gridElem, sectionElem) {
      var isEnabled =
        window.YL_CONTENT &&
        window.YL_CONTENT.site &&
        window.YL_CONTENT.site.enableSocialFeed !== undefined
          ? window.YL_CONTENT.site.enableSocialFeed
          : enableSocialFeed;
      if (!isEnabled || !gridElem || !sectionElem) return;

      var feedId =
        window.YL_CONTENT &&
        window.YL_CONTENT.site &&
        window.YL_CONTENT.site.instagramFeedId !== undefined
          ? String(window.YL_CONTENT.site.instagramFeedId).trim()
          : instagramFeedId;

      function renderCards(posts) {
        if (!posts || posts.length === 0) return;
        sectionElem.style.display = "block";
        var catalogProducts =
          window.YL_PRODUCTS && Array.isArray(window.YL_PRODUCTS.products)
            ? window.YL_PRODUCTS.products
            : [];
        gridElem.innerHTML = posts
          .map((post) => {
            var captionText = typeof post.caption === "string" ? post.caption : "";
            var altText =
              (post.imageAlt && String(post.imageAlt).trim()) ||
              post.altText ||
              (captionText
                ? "Instagram post: " + captionText.slice(0, 80)
                : "Y'allternative Living customer post");
            var productId = typeof post.productId === "string" ? post.productId.trim() : "";
            var resolvedProductName =
              typeof post.productName === "string" ? post.productName.trim() : "";
            if (!resolvedProductName && productId) {
              var matchedProduct = catalogProducts.find(function (p) {
                return p && p.id === productId;
              });
              if (
                matchedProduct &&
                typeof matchedProduct.name === "string" &&
                matchedProduct.name.trim()
              ) {
                resolvedProductName = matchedProduct.name.trim();
              }
            }
            var productTagHtml = "";
            var encodedProductId = productId ? encodeURIComponent(productId) : "";
            if (productId && resolvedProductName) {
              productTagHtml =
                '<a href="shop.html#' +
                attrEsc(encodedProductId) +
                '" class="ugc-product-tag" aria-label="View ' +
                attrEsc(resolvedProductName) +
                ' in shop">' +
                '  <svg class="yl-icon" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                _S.bag +
                "</svg> " +
                attrEsc(resolvedProductName) +
                "</a>";
            }
            var postLink = instagramPermalink(post.url);
            var postHandle =
              (typeof post.handle === "string" && post.handle.trim()) || "@yallternativeliving";
            var linkHtml = "";
            if (postLink) {
              linkHtml =
                '<a href="' +
                attrEsc(postLink) +
                '" target="_blank" rel="noopener noreferrer" class="ugc-post-link">View Post <span aria-hidden="true">&#8599;</span><span class="sr-only" data-i18n-tpl="tpl.ugcPostContext" data-i18n-vars="' +
                i18nVarsAttr({ handle: postHandle }) +
                '"> by ' +
                attrEsc(postHandle) +
                " (opens in new tab)</span></a>";
            } else if (productId && resolvedProductName) {
              linkHtml =
                '<a href="shop.html#' +
                attrEsc(encodedProductId) +
                '" class="ugc-product-link">Shop ' +
                attrEsc(resolvedProductName) +
                ' <span aria-hidden="true">&#8594;</span></a>';
            }

            var badgeHtml = "";
            if (postLink) {
              var isReel = Boolean(
                post.isReel ||
                post.mediaType === "VIDEO" ||
                /^https:\/\/(?:www\.)?instagram\.com\/reel\//i.test(postLink)
              );
              var trimmedBadge = typeof post.badge === "string" ? post.badge.trim() : "";
              var badgeLabel = isReel ? "Reel" : trimmedBadge || "Instagram";
              var badgeIcon = isReel
                ? '<svg class="yl-icon" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="6 3 20 12 6 21 6 3"/></svg>'
                : '<svg class="yl-icon" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.2" cy="6.8" r="1"/></svg>';
              badgeHtml =
                '    <div class="ugc-media-badge">' +
                badgeIcon +
                "      <span>" +
                attrEsc(badgeLabel) +
                "</span>" +
                "    </div>";
            }

            var ugcImgSrc = safeImageSrc(post.image);
            var ugcMediaHtml = pictureHTML(
              { image: ugcImgSrc },
              {
                alt: altText,
                width: 400,
                height: 400,
                loading: "lazy",
                sizes: "(max-width: 600px) 92vw, (max-width: 980px) 46vw, 400px"
              }
            );

            return (
              /* A <div>, not an <article>: role="listitem" is not a valid role
                 override for <article>, so each card announced itself as a
                 stray article instead of as item N of the surrounding
                 role="list" feed (axe aria-allowed-role). */
              '<div class="ugc-card reveal" role="listitem">' +
              '  <div class="ugc-card-media">' +
              "    " +
              ugcMediaHtml +
              badgeHtml +
              productTagHtml +
              "  </div>" +
              '  <div class="ugc-card-body">' +
              '    <div class="ugc-author-row">' +
              '      <span class="ugc-author-handle">' +
              attrEsc(postHandle) +
              "</span>" +
              "    </div>" +
              '    <p class="ugc-caption">' +
              attrEsc(post.caption) +
              "</p>" +
              linkHtml +
              "  </div>" +
              "</div>"
            );
          })
          .join("");
        wireReveal(sectionElem);
      }

      function fallbackToStaticFeed() {
        if (!window.YL_SOCIAL_FEED) return;
        var socialPosts = window.YL_SOCIAL_FEED.posts || [];
        if (socialPosts.length === 0) return;
        renderCards(socialPosts);
      }

      // Zero CLS: render static fallback feed synchronously on initial paint
      // so the section height and card grid layout are established before the
      // asynchronous Behold network request completes.
      fallbackToStaticFeed();

      if (feedId && shouldFetchLiveSocialFeed()) {
        fetch("https://feeds.behold.so/" + encodeURIComponent(feedId))
          .then((res) => {
            if (!res.ok) throw new Error("Behold fetch failed: " + res.status);
            return res.json();
          })
          .then(function (data) {
            var rawPosts = Array.isArray(data) ? data : (data && data.posts) || [];
            if (rawPosts.length === 0) {
              fallbackToStaticFeed();
              return;
            }
            var defaultUsername =
              String((data && data.username) || "yallternativeliving")
                .trim()
                .replace(/^@+/, "") || "yallternativeliving";
            var normalized = rawPosts
              .map((p) => {
                var safePermalink = instagramPermalink(p.permalink);
                var isReel = Boolean(
                  p.isReel ||
                  p.mediaType === "VIDEO" ||
                  /^https:\/\/(?:www\.)?instagram\.com\/reel\//i.test(safePermalink)
                );
                var img =
                  (p.sizes && p.sizes.medium && p.sizes.medium.mediaUrl) ||
                  (p.sizes && p.sizes.small && p.sizes.small.mediaUrl) ||
                  (p.sizes && p.sizes.large && p.sizes.large.mediaUrl) ||
                  p.thumbnailUrl ||
                  (!isReel ? p.mediaUrl : "") ||
                  "";
                var cap = p.prunedCaption || p.caption || "";
                var rawUser =
                  typeof p.username === "string" ? p.username.trim().replace(/^@+/, "") : "";
                var handle = "@" + (rawUser || defaultUsername);
                return {
                  image: img,
                  caption: cap,
                  altText:
                    p.altText ||
                    p.accessibilityCaption ||
                    (cap
                      ? "Y'allternative Living post: " + cap.slice(0, 80)
                      : "Y'allternative Living Instagram post"),
                  author:
                    p.author ||
                    (p.username && p.username !== defaultUsername
                      ? p.username
                      : "Y'allternative Living"),
                  handle: handle,
                  /* A permalink that is not on instagram.com is dropped rather
                     than fixed up: the card then renders with no View Post link. */
                  url:
                    instagramPermalink(p.permalink) ||
                    (!p.permalink && p.id ? "https://www.instagram.com/p/" + p.id : ""),
                  isReel: isReel,
                  mediaType: p.mediaType
                };
              })
              .filter((post) => {
                return Boolean(post.image);
              });
            renderCards(normalized.slice(0, 6));
          })
          .catch(() => {
            fallbackToStaticFeed();
          });
      } else {
        fallbackToStaticFeed();
      }
    }

    function initUgcFeed() {
      var socialFeedGrid = byId("socialFeedGrid");
      var homeSocialFeedSection = byId("homeSocialFeed");
      var shopSocialFeedGrid = byId("shopSocialFeedGrid");
      var shopSocialFeedSection = byId("shopSocialFeed");
      renderUgcFeed(socialFeedGrid, homeSocialFeedSection);
      if (shopSocialFeedGrid && shopSocialFeedSection) {
        var hydrateShopSocial = () => renderUgcFeed(shopSocialFeedGrid, shopSocialFeedSection);
        var socialAnchor =
          shopSocialFeedSection.style?.display === "none"
            ? shopSocialFeedSection.previousElementSibling || shopSocialFeedSection
            : shopSocialFeedSection;
        if (window.location?.hash === "#shopSocialFeed" || !window.YL_UTILS?.observeNear) {
          hydrateShopSocial();
        } else {
          window.YL_UTILS.observeNear(socialAnchor, hydrateShopSocial);
        }
      }
    }

    return {
      shouldFetchLiveSocialFeed: shouldFetchLiveSocialFeed,
      renderUgcFeed: renderUgcFeed,
      initUgcFeed: initUgcFeed
    };
  };

  root.YL_UGC_FEED = makeUgcFeed;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeUgcFeed;
  }
})(typeof window !== "undefined" ? window : globalThis);
