/**
 * @fileoverview Auto-generated image manifest mapping original product photos
 * to responsive AVIF and WebP sizes.
 * Do not hand-edit this file.
 * @const {!Object}
 */
window.YL_IMAGES = (function () {
  var rows = [
    ["apple-touch-icon.png", 180, 180, []],
    ["backroad-soak-alt1.jpg", 900, 1200, [480, 800]],
    ["backroad-soak-alt2.jpg", 1200, 900, [480, 800]],
    ["backroad-soak-alt3.jpg", 903, 1200, [480, 800]],
    ["backroad-soak.jpg", 1053, 1400, [480, 800]],
    ["beard-salve-alt1.jpg", 1588, 1017, [480, 800]],
    ["beard-salve.jpg", 1400, 933, [480, 800]],
    ["bug-spray-alt1.jpg", 900, 1200, [480, 800]],
    ["bug-spray-alt2.jpg", 900, 1200, [480, 800]],
    ["bug-spray-alt3.jpg", 1200, 899, [480, 800]],
    ["bug-spray.jpg", 1050, 1400, [480, 800]],
    ["cream-deodorant-alt1.jpg", 1448, 1086, [480, 800]],
    ["cream-deodorant.jpg", 1448, 1086, [480, 800]],
    ["frankincense-salve-alt1.jpg", 900, 1200, [480, 800]],
    ["frankincense-salve-alt2.jpg", 1200, 900, [480, 800]],
    ["frankincense-salve-alt3.jpg", 900, 1200, [480, 800]],
    ["frankincense-salve.jpg", 1400, 1050, [480, 800]],
    ["gift-card.png", 1024, 646, [480, 800]],
    ["hand-scrub-alt1.jpg", 1080, 1440, [480, 800]],
    ["hand-scrub-alt2.jpg", 900, 1200, [480, 800]],
    ["hand-scrub-alt3.jpg", 1080, 813, [480, 800]],
    ["hand-scrub.jpg", 1007, 804, [480, 800]],
    ["hero-apothecary.jpg", 1200, 896, [480, 800]],
    ["hot-unbothered-spell-bottle.jpg", 600, 510, [480]],
    ["lavender-soak-alt1.jpg", 1080, 810, [480, 800]],
    ["lavender-soak-alt2.jpg", 1080, 1440, [480, 800]],
    ["lavender-soak.jpg", 953, 1200, [480, 800]],
    ["logo.png", 512, 512, [48, 96, 144, 192], 0],
    ["market-qr-code.png", 500, 500, [480]],
    ["miracle-balm.jpg", 1400, 933, [480, 800]],
    ["not-today-satan-spell-bottle.jpg", 600, 510, [480]],
    ["og-image.jpg", 1200, 630, [480, 800]],
    ["placeholder-coming-soon-1200.png", 1200, 1200, [480, 800]],
    ["placeholder-coming-soon-og.jpg", 1200, 630, [480, 800]],
    ["protection-keychain-alt1.jpg", 800, 1200, [480]],
    ["protection-keychain-alt2.jpg", 1588, 1588, [480, 800]],
    ["protection-keychain.jpg", 933, 1400, [480, 800]],
    ["shea-butter-alt1.jpg", 1080, 720, [480, 800]],
    ["shea-butter-alt2.jpg", 1080, 720, [480, 800]],
    ["shea-butter.jpg", 1400, 933, [480, 800]],
    ["shimmer-oil-alt1.jpg", 846, 1200, [480, 800]],
    ["shimmer-oil-alt2.jpg", 1588, 1588, [480, 800]],
    ["shimmer-oil-alt3.jpg", 1200, 900, [480, 800]],
    ["shimmer-oil.jpg", 1400, 1050, [480, 800]],
    ["sleep-salve-alt1.jpg", 1588, 1191, [480, 800]],
    ["sleep-salve.jpg", 1400, 1050, [480, 800]],
    ["tank-top-alt1.jpg", 1620, 2160, [480, 800]],
    ["tank-top-alt2.jpg", 1620, 2160, [480, 800]],
    ["tank-top-alt3.jpg", 903, 1200, [480, 800]],
    ["tank-top.jpg", 1050, 1400, [480, 800]],
    ["unisex-tshirt-alt1.jpg", 903, 1200, [480, 800]],
    ["unisex-tshirt-alt2.jpg", 1620, 2160, [480, 800]],
    ["unisex-tshirt-alt3.jpg", 900, 1200, [480, 800]],
    ["unisex-tshirt.jpg", 1050, 1400, [480, 800]]
  ];
  var out = {};
  var imgPrefix = "assets/img/";
  var optPrefix = "assets/img-optimized/";
  var extRe = /\.(jpe?g|png|webp)$/i;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var file = r[0];
    var w = r[1];
    var h = r[2];
    var widths = r[3];
    var flags = r.length > 4 ? r[4] : 1;
    var base = r[5] || file.replace(extRe, "");
    var key = imgPrefix + file;
    var avif = [];
    var webp = [];
    for (var j = 0; j < widths.length; j++) {
      var vw = widths[j];
      var stem = optPrefix + base + "-" + vw;
      avif.push({ width: vw, file: stem + ".avif" });
      webp.push({ width: vw, file: stem + ".webp" });
    }
    if (flags & 1) {
      avif.push({ width: w, file: optPrefix + base + ".avif" });
      webp.push({ width: w, file: flags & 2 ? key : optPrefix + base + ".webp" });
    }
    out[key] = {
      key: key,
      width: w,
      height: h,
      variants: { avif: avif, webp: webp }
    };
  }
  return out;
})();
