// Recorded heads for the link-preview tests (parse_test.ts, index_test.ts).

export const NEWS_URL =
  "https://www.harbourledger.example/business/2026/nov/07/walnut-prices-mills-close";

// extension/src/content/fixtures/page_meta/news_article.html, trimmed.
export const NEWS_HTML = `<!doctype html>
<html lang="en-GB">
  <head>
    <meta charset="utf-8" />
    <title>Walnut prices climb as mills close | Business | The Harbour Ledger</title>
    <meta
      name="description"
      content="Three of the region's last hardwood mills shut this winter. Furniture makers say walnut now costs twice what it did in 2024 &amp;amp; supply is thin."
    />
    <meta property="og:site_name" content="The Harbour Ledger" />
    <meta property="og:title" content="Walnut prices climb as mills close" />
    <meta property="og:image" content="http://i.harbourledger.example/img/2400.jpg?width=1200&amp;s=4be1" />
    <meta property="og:image:secure_url" content="https://i.harbourledger.example/img/2400.jpg?width=1200&amp;s=4be1" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta name="twitter:image" content="https://i.harbourledger.example/img/2400.jpg?width=1200&amp;s=4be1" />
    <meta name="theme-color" content="#052962" />
    <link rel="canonical" href="${NEWS_URL}" />
    <link rel="icon" type="image/png" sizes="32x32" href="https://assets.harbourledger.example/icons/favicon-32x32.png" />
    <link rel="apple-touch-icon" sizes="152x152" href="https://assets.harbourledger.example/icons/apple-touch-icon-152.png" />
    <link rel="apple-touch-icon" sizes="180x180" href="https://assets.harbourledger.example/icons/apple-touch-icon-180.png" />
    <link rel="mask-icon" href="https://assets.harbourledger.example/icons/pinned.svg" color="#052962" />
    <link rel="manifest" href="/manifest.json" />
    <script>
      document.write('<meta property="og:image" content="https://evil.example/x.png">');
    </script>
    <!-- <link rel="icon" href="/commented.png"> -->
  </head>
  <body>
    <main><h1>Walnut prices climb as mills close</h1></main>
    <meta property="og:description" content="After the body: not read by the server." />
  </body>
</html>`;

// WP-10.39: a product page on a shopping site, as its head reads (no og:image; JSON-LD with the
// product, its brand and pictures, and an offer whose price must never be read).
export const SHOP_URL = "https://www.amazon.com/dp/B0SHOWER13";
export const SHOP_HTML = `<!doctype html>
<html lang="en-us">
  <head>
    <meta charset="utf-8">
    <title>Amazon.com: 13 Inch Rainfall Shower System with Handheld, Brushed Nickel : Tools &amp; Home Improvement</title>
    <meta name="description" content="Rainfall shower head and handheld sprayer with a pressure-balance valve.">
    <meta name="title" content="13 Inch Rainfall Shower System">
    <link rel="canonical" href="https://www.amazon.com/Rainfall-Shower-System/dp/B0SHOWER13">
    <link rel="icon" href="https://www.amazon.com/favicon.ico">
    <link rel="apple-touch-icon" sizes="192x192" href="https://m.media-amazon.com/images/G/01/touch-icon-192.png">
    <script type="application/ld+json">
      {"@context": "https://schema.org", "@graph": [
        {"@type": "BreadcrumbList", "itemListElement": []},
        {"@type": "Product", "name": "13\\" Rainfall Shower System, Brushed Nickel",
         "brand": {"@type": "Brand", "name": "Showerline"},
         "image": ["https://m.media-amazon.com/images/I/shower-main.jpg", "https://m.media-amazon.com/images/I/shower-2.jpg"],
         "offers": {"@type": "Offer", "price": "189.99", "priceCurrency": "USD", "availability": "https://schema.org/InStock"}}
      ]}
    </script>
    <script type="application/ld+json">not json at all {</script>
  </head>
  <body><span id="priceblock">$189.99</span></body>
</html>`;

// An auction lot page: Open Graph only, the current bid and end time in the body.
export const LOT_URL = "https://hibid.com/lot/2611001/brass-restroom-sign";
export const LOT_HTML = `<!doctype html>
<html>
  <head>
    <title>Brass Restroom Sign | HiBid</title>
    <meta property="og:site_name" content="HiBid">
    <meta property="og:title" content="Brass Restroom Sign">
    <meta property="og:description" content="Vintage brass sign, 8 x 3 in.">
    <meta property="og:image" content="https://cdn.hibid.com/img.axd?id=2611001&amp;w=1200">
    <meta name="theme-color" content="#0b5ea8">
    <link rel="icon" sizes="196x196" href="https://hibid.com/favicon-196.png">
  </head>
  <body><div class="current-bid">Current bid: $35.00</div><div class="ends">Ends Nov 9, 7:00 PM</div></body>
</html>`;
