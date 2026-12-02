// deno:link-preview (parse). The head reader on recorded heads: the same answers as the
// extension's parsePageMeta (extension/src/content/page_meta.test.ts) for the same pages.
import { assert, assertEquals } from "../_shared/assert.ts";
import {
  chooseIcon,
  decodeEntities,
  headTags,
  isoMinutes,
  needsManifest,
  normalizeColor,
  parseManifest,
  parsePageMeta,
} from "./parse.ts";
import { NEWS_HTML, NEWS_URL } from "./test_pages.ts";

Deno.test("parse: a news article", () => {
  const { facts, ...meta } = parsePageMeta(NEWS_HTML, NEWS_URL);
  assertEquals(
    facts.kind,
    null,
    "a page that does not say what it is has no kind",
  );
  const icons = "https://assets.harbourledger.example/icons";
  assertEquals(meta, {
    url: NEWS_URL,
    title: "Walnut prices climb as mills close",
    description:
      "Three of the region's last hardwood mills shut this winter. Furniture makers say walnut now costs twice what it did in 2024 &amp; supply is thin.",
    siteName: "The Harbour Ledger",
    themeColor: "#052962",
    canonical: NEWS_URL,
    images: [{
      url: "https://i.harbourledger.example/img/2400.jpg?width=1200&s=4be1",
      width: 1200,
      height: 630,
    }],
    icons: [
      {
        url: `${icons}/favicon-32x32.png`,
        rel: "icon",
        sizes: [32],
        any: false,
        type: "image/png",
      },
      {
        url: `${icons}/apple-touch-icon-152.png`,
        rel: "apple-touch-icon",
        sizes: [152],
        any: false,
        type: null,
      },
      {
        url: `${icons}/apple-touch-icon-180.png`,
        rel: "apple-touch-icon",
        sizes: [180],
        any: false,
        type: null,
      },
      {
        url: `${icons}/pinned.svg`,
        rel: "mask-icon",
        sizes: [],
        any: false,
        type: null,
      },
    ],
    manifest: "https://www.harbourledger.example/manifest.json",
    brand: null,
  });
  assertEquals(chooseIcon(meta.icons, [], NEWS_URL), [
    `${icons}/apple-touch-icon-180.png`,
    `${icons}/apple-touch-icon-152.png`,
    `${icons}/favicon-32x32.png`,
    `${icons}/pinned.svg`,
    "https://www.harbourledger.example/favicon.ico",
  ]);
  assertEquals(needsManifest(meta.icons), false);
});

Deno.test("parse: <base>, relative URLs, unquoted attributes, the first theme color", () => {
  const meta = parsePageMeta(
    `<html><head><base href="/blog/">
      <title>Oiling &amp; walnut</title>
      <META NAME=description CONTENT='Hard wax oil or Danish oil?'>
      <meta name="apple-mobile-web-app-title" content="Field Notes">
      <meta name="theme-color" content="rgb(16, 185, 129)">
      <meta name="theme-color" content="#000">
      <meta property="og:url" content="posts/oiling-walnut">
      <meta property="og:image" content="images/cover.jpg">
      <link rel="icon" sizes="16x16 32x32" href="../icons/favicon.ico">
      <link rel=icon sizes=192x192 type=image/png href=../icons/icon-192.png>
      <link rel="apple-touch-icon-precomposed" href="../icons/touch.png">
      <link rel="manifest" href="manifest.json">
    </head><body></body></html>`,
    "https://fieldnotes.example/blog/posts/oiling-walnut?ref=home",
  );
  assertEquals(meta.title, "Oiling & walnut");
  assertEquals(meta.description, "Hard wax oil or Danish oil?");
  assertEquals(meta.siteName, "Field Notes");
  assertEquals(meta.themeColor, "#10b981");
  assertEquals(
    meta.canonical,
    "https://fieldnotes.example/blog/posts/oiling-walnut",
  );
  assertEquals(meta.images.map((i) => i.url), [
    "https://fieldnotes.example/blog/images/cover.jpg",
  ]);
  assertEquals(meta.manifest, "https://fieldnotes.example/blog/manifest.json");
  assertEquals(chooseIcon(meta.icons, [], meta.url).slice(0, 3), [
    "https://fieldnotes.example/icons/touch.png",
    "https://fieldnotes.example/icons/icon-192.png",
    "https://fieldnotes.example/icons/favicon.ico",
  ]);
});

Deno.test("parse: a page with only a favicon, and junk that is not read", () => {
  const { facts: _facts, ...meta } = parsePageMeta(
    `<HTML><HEAD><TITLE>  Restoring an old walnut table  </TITLE>
     <LINK REL="SHORTCUT ICON" HREF="favicon.ico">
     <meta property="og:image" content="javascript:alert(1)">
     <meta name="theme-color" content="not a color">
     <style>/* <meta name="description" content="in a style"> */</style>
     </HEAD><BODY></BODY></HTML>`,
    "http://woodworking.example/notes/walnut-table.html",
  );
  assertEquals(meta, {
    url: "http://woodworking.example/notes/walnut-table.html",
    title: "Restoring an old walnut table",
    description: null,
    siteName: null,
    themeColor: null,
    canonical: null,
    images: [],
    icons: [{
      url: "http://woodworking.example/notes/favicon.ico",
      rel: "icon",
      sizes: [],
      any: false,
      type: null,
    }],
    manifest: null,
    brand: null,
  });
  assertEquals(needsManifest(meta.icons), true);
});

Deno.test("parse: manifest icons rank after sharp page icons, 'any' before 'maskable'", () => {
  const manifest = parseManifest({
    name: "Ledgerly",
    theme_color: "#5E6AD2",
    icons: [
      { src: "/icons/maskable-512.png", sizes: "512x512", purpose: "maskable" },
      { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "javascript:alert(1)", sizes: "1024x1024" },
      { sizes: "64x64" },
    ],
  }, "https://ledgerly.example/site.webmanifest");
  assertEquals(manifest.name, "Ledgerly");
  assertEquals(manifest.themeColor, "#5e6ad2");
  assertEquals(
    chooseIcon(
      [{
        url: "https://ledgerly.example/favicon.ico",
        rel: "icon",
        sizes: [],
        any: false,
        type: null,
      }],
      manifest.icons,
      "https://ledgerly.example/changelog",
    ),
    [
      "https://ledgerly.example/icons/icon-192.png",
      "https://ledgerly.example/icons/maskable-512.png",
      "https://ledgerly.example/favicon.ico",
    ],
  );
  assertEquals(parseManifest("nope", "https://x.example/m.json"), {
    name: null,
    shortName: null,
    themeColor: null,
    icons: [],
  });
});

Deno.test("parse: entities, colors and the tokenizer", () => {
  assertEquals(
    decodeEntities("a &amp; b &#x27;c&#39; &hellip; &bogus;"),
    "a & b 'c' … &bogus;",
  );
  assertEquals(normalizeColor("#ABC"), "#aabbcc");
  assertEquals(normalizeColor("rgba(255,0,0,0.5)"), "#ff0000");
  assertEquals(normalizeColor("transparent"), null);
  const { tags, title } = headTags(
    `<head><title>T</title><meta content="a>b" name="x"><!-- <meta name="y" content="z"> --></head><body><meta name="z" content="1">`,
  );
  assertEquals(title, "T");
  assertEquals(tags.map((t) => [t.name, t.attrs.get("content")]), [[
    "meta",
    "a>b",
  ]]);
});

Deno.test("parse: hostile heads parse in linear time (2 MB in well under a second)", () => {
  const size = 2 * 1024 * 1024;
  const fill = (unit: (i: number) => string) => {
    const parts: string[] = [];
    let length = 0;
    for (let i = 0; length < size; i++) {
      const part = unit(i);
      parts.push(part);
      length += part.length;
    }
    return parts.join("");
  };
  const pages: Record<string, string> = {
    // Tags that never close: each one used to rescan the rest of the text.
    "unclosed link": fill(() => `<link '`),
    "unclosed meta": fill(() => `<meta "`),
    "unclosed title": fill(() => `<title>`),
    "unclosed quote": fill(() => `<meta content='x `),
    "open comments": fill(() => `<!-<meta `),
    "raw text": fill(() => `<script><style>`),
    // Distinct tags: deduplication must not compare each with all before it.
    "many icons": fill((i) => `<link rel=icon href=/i/${i}.png>`),
    "many images": fill((i) => `<meta name=twitter:image content=/i/${i}.png>`),
    "many entities": fill(() =>
      `<meta name=description content="&amp;&#x41;&bogus">`
    ),
    "closed titles": fill(() => `<title>a</title>`),
    "only <": fill(() => "<"),
    "one long tag": `<meta ${fill(() => "a=b ")}>`,
  };
  // The best of three tries: a machine busy with other work slows one try, never all three, and a
  // quadratic parse of 2 MB takes minutes, not a few hundred ms.
  for (const [name, html] of Object.entries(pages)) {
    let ms = Infinity;
    for (let i = 0; i < 3 && ms >= 400; i++) {
      const start = performance.now();
      parsePageMeta(html, "https://hostile.example.com/");
      ms = Math.min(ms, performance.now() - start);
    }
    assert(ms < 400, `${name}: ${Math.round(ms)} ms`);
  }
});

Deno.test("parse: tags are read the way a browser tokenizes them", () => {
  const { tags, title } = headTags(
    `<!doctype html><head>
      <title>Walnut &amp; oak</title>
      <meta name=x content=it's>
      <meta content="a > b" name='q"uote'>
      <meta name="after" content="z"/>
      <link rel=icon href=/favicon.ico/>
      <div title="<meta name=inside content=1>"></div>
      <script>document.write('<meta name=script content=1>')</script>
      <TEXTAREA><meta name=textarea content=1></textarea>
      <meta name="last" content="end">
      <meta name="cut" content="never closed`,
  );
  assertEquals(title, "Walnut & oak");
  assertEquals(
    tags.map((
      t,
    ) => [
      t.name,
      t.attrs.get("name") ?? null,
      t.attrs.get("content") ?? t.attrs.get("href") ?? null,
    ]),
    [
      ["meta", "x", "it's"],
      ["meta", 'q"uote', "a > b"],
      ["meta", "after", "z"],
      ["link", null, "/favicon.ico/"],
      ["meta", "last", "end"],
    ],
  );
  // An unclosed title does not hide the tags after it.
  assertEquals(
    headTags(`<title>Never closed<meta name="description" content="d">`).tags
      .map((t) => t.attrs.get("content")),
    ["d"],
  );
});

Deno.test("parse: an empty comment ends where a browser ends it", () => {
  // `<!-->` and `<!--->` are whole (empty) comments to a browser: the tags after them are read.
  const { tags } = headTags(
    `<head><!--><meta name="a" content="1"><!---><meta name="b" content="2"><!-- x --></head>`,
  );
  assertEquals(tags.map((t) => t.attrs.get("name")), ["a", "b"]);
});

const ld = (o: unknown, extra = "") =>
  `<html><head>${extra}<script type="application/ld+json">${
    JSON.stringify(o)
  }</script></head></html>`;

Deno.test("parse: page facts from an article's JSON-LD (WP-10.55)", () => {
  const { facts } = parsePageMeta(
    ld({
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebSite", name: "The Atlantic" },
        {
          "@type": ["NewsArticle"],
          headline: "The Last Museum",
          author: [{ "@type": "Person", name: "Jane Doe" }, {
            "@type": "Person",
            name: "Sam Roe",
          }, "Third"],
          datePublished: "2026-10-01T09:00:00-04:00",
          articleSection: ["Culture", "Art"],
          wordCount: "2300",
        },
      ],
    }),
    "https://example.com/a",
  );
  assertEquals(facts.kind, "article");
  assertEquals(facts.author, "Jane Doe and Sam Roe");
  assertEquals(facts.published, "2026-10-01T13:00:00.000Z");
  assertEquals(facts.section, "Culture");
  assertEquals(facts.wordCount, 2300);
  assertEquals(facts.minutes, 10);
  assertEquals(facts.ingredients, null);
});

Deno.test("parse: a recipe wins over the Article beside it and gives its time and ingredients", () => {
  const { facts } = parsePageMeta(
    ld([
      { "@type": "Article", author: "Someone Else", wordCount: 9000 },
      {
        "@type": "Recipe",
        author: { "@type": "Person", name: "Ina" },
        prepTime: "PT15M",
        cookTime: "PT1H",
        recipeIngredient: ["2 eggs", "flour", "salt"],
        recipeYield: ["4 servings", "4"],
      },
    ]),
    "https://example.com/r",
  );
  assertEquals(facts.kind, "recipe");
  assertEquals(facts.author, "Ina");
  assertEquals(facts.minutes, 75, "no totalTime: prep + cook");
  assertEquals(facts.ingredients, 3);
  assertEquals(facts.yield, "4 servings");
});

Deno.test("parse: og:type and meta tags when there is no JSON-LD", () => {
  const { facts } = parsePageMeta(
    `<html><head><meta property="og:type" content="video.movie">
     <meta name="author" content="By  Agnes Varda"><meta property="article:published_time" content="1985-12-04">
     <meta property="article:section" content="Film"></head></html>`,
    "https://example.com/m",
  );
  assertEquals(facts.kind, "movie");
  assertEquals(facts.author, "Agnes Varda");
  assertEquals(facts.year, 1985);
  assertEquals(facts.section, "Film");
  const none = parsePageMeta(
    `<html><head><title>x</title></head></html>`,
    "https://example.com/",
  ).facts;
  assertEquals(none.kind, null);
  assertEquals(none.minutes, null);
  const urlAuthor = parsePageMeta(
    `<html><head><meta property="article:author" content="https://facebook.com/someone"></head></html>`,
    "https://example.com/",
  ).facts;
  assertEquals(urlAuthor.author, null, "a profile URL is not a name");
});

Deno.test("parse: a book's ISBN, and broken JSON-LD reads as no facts", () => {
  const book = parsePageMeta(
    ld({ "@type": "Book", isbn: "978-0-14-118776-1", author: "Jean Rhys" }),
    "https://e.com/",
  )
    .facts;
  assertEquals(book.kind, "book");
  assertEquals(book.isbn, "9780141187761");
  assertEquals(book.author, "Jean Rhys");
  const broken = parsePageMeta(
    `<html><head><script type="application/ld+json">{"@type": "Recipe",</script></head></html>`,
    "https://e.com/",
  ).facts;
  assertEquals(broken.kind, null);
});

Deno.test("parse: ISO 8601 durations to minutes", () => {
  assertEquals(isoMinutes("PT1H20M"), 80);
  assertEquals(isoMinutes("P0DT25M"), 25);
  assertEquals(isoMinutes("PT90S"), 2);
  assertEquals(isoMinutes("P1D"), 1440);
  assertEquals(isoMinutes("pt5m"), 5);
  assertEquals(isoMinutes("PT"), null);
  assertEquals(isoMinutes("P"), null);
  assertEquals(isoMinutes("20 minutes"), null);
  assertEquals(isoMinutes(20), null);
  assertEquals(isoMinutes("PT0M"), null);
  assertEquals(isoMinutes("P9999D"), null, "absurd");
});

Deno.test("parse: a publish date Postgres cannot store is left out", () => {
  const far = parsePageMeta(
    `<html><head><meta property="article:published_time" content="+275760-09-13T00:00:00Z"></head></html>`,
    "https://e.com/",
  ).facts;
  assertEquals(far.published, null);
  const ok = parsePageMeta(
    `<html><head><meta property="article:published_time" content="2026-10-01"></head></html>`,
    "https://e.com/",
  ).facts;
  assertEquals(ok.published, "2026-10-01T00:00:00.000Z");
});
