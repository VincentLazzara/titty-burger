// deno:reader article: extraction, the sanitizer, plain text, recipes (article.py's cases).
import { assert, assertEquals } from "../_shared/assert.ts";
import {
  BYLINE_LIMIT,
  type Element,
  finalHtml,
  fromPage,
  fromSnapshot,
  imageUrls,
  jsonLdBlocks,
  ldParse,
  MAX_DEPTH,
  PARSE_MAX_AMPERSANDS,
  PARSE_MAX_CHARS,
  PARSE_MAX_TAGS,
  parseable,
  plainText,
  READABILITY_MAX_DEPTH,
  recipeBlock,
  toHtml,
  wordCount,
} from "./article.ts";
import { ARTICLE, NO_ARTICLE } from "./test_pages.ts";

const snap = (html: string, url: string | null = null) =>
  fromSnapshot(html, url);
const html = (a: { root: Element } | null) => a ? toHtml(a.root.children) : "";

Deno.test("the sanitizer keeps article markup and removes active content", () => {
  const out = html(snap(
    '<h2 onclick="x()">Title</h2><p style="color:red">Text <em>and</em> <code>code</code></p>' +
      '<table><tr><td colspan="2" width="9">cell</td><th scope="col" colspan="x">h</th></tr></table>' +
      '<ol start="3" type="a"><li>one</li></ol><time datetime="2026-11-13">today</time>' +
      '<script>alert(1)</script><a href="javascript:x()">bad</a><a href="https://ok.example/">ok</a>' +
      '<a href="mailto:a@b.example">mail</a><a href="ftp://old.example/f">ftp</a>' +
      '<font color="red">unwrapped</font><textarea>gone</textarea>',
  ));
  assert(out.includes("<h2>Title</h2>"), out);
  assert(out.includes("<p>Text <em>and</em> <code>code</code></p>"));
  assert(out.includes('<td colspan="2">cell</td><th scope="col">h</th>'));
  assert(out.includes('<ol start="3"><li>one</li></ol>'));
  assert(out.includes('<time datetime="2026-11-13">today</time>'));
  assert(out.includes('href="https://ok.example/"'));
  assert(out.includes('href="mailto:a@b.example"'));
  assert(out.includes("unwrapped") && !out.includes("<font"));
  for (
    const gone of [
      "script",
      "style",
      "onclick",
      "javascript",
      "ftp:",
      "textarea",
      "gone",
      "width",
      "type=",
    ]
  ) {
    assert(!out.includes(gone), gone);
  }
  assert(
    out.includes("bad") && out.includes("ftp"),
    "a refused link keeps its text",
  );
});

Deno.test("the asset scheme is allowed only where finalHtml puts it", () => {
  const a = snap(
    '<p>words <img src="saver-asset://1b8f" alt="x"><a href="saver-asset://1b8f">link</a>' +
      '<a href=" SAVER-ASSET://1b8f ">link</a></p>',
  );
  const out = finalHtml(a!.root, new Map());
  assertEquals(out, "<p>words linklink</p>");
  const kept = snap('<p>words <img src="https://x.example/a.png" alt="A"></p>');
  assertEquals(
    finalHtml(kept!.root, new Map([["https://x.example/a.png", "id-a"]])),
    '<p>words <img src="saver-asset://id-a" alt="A"></p>',
  );
});

Deno.test("links and images become absolute against the base", () => {
  const a = snap(
    `<html><head><base href="/posts/"></head><body><p>${
      "word ".repeat(30)
    }</p>` +
      '<a href="two">two</a><img src="pic.png"><img src="//cdn.example.com/a.png">' +
      '<a href="#top">top</a></body></html>',
    "https://site.example.com/start/page",
  );
  assertEquals(imageUrls(a!.root), [
    "https://site.example.com/posts/pic.png",
    "https://cdn.example.com/a.png",
  ]);
  const out = html(a);
  assert(out.includes('href="https://site.example.com/posts/two"'));
  assert(out.includes('href="https://site.example.com/posts/#top"'));
});

Deno.test("a snapshot without a base keeps no relative image", () => {
  const a = snap(`<p>${"word ".repeat(10)}</p><img src="/x.png">`);
  assertEquals(imageUrls(a!.root), []);
});

Deno.test("a snapshot without text is not an article", () => {
  for (
    const raw of ["", "   \n", "<html><head><title>x</title></head></html>"]
  ) {
    assertEquals(snap(raw, "https://site.example.com/"), null, raw);
  }
});

Deno.test("a snapshot of a few words is kept, a page of a few words is not", () => {
  const short =
    "<html><body><article><p>Just a short note.</p></article></body></html>";
  assert(snap(short) !== null);
  assertEquals(fromPage(short, "https://site.example.com/note"), null);
  assertEquals(fromPage(NO_ARTICLE, "https://spa.example.com/"), null);
});

const nested = (depth: number) =>
  "<div>".repeat(depth) + "one two three" + "</div>".repeat(depth);

Deno.test("deep markup keeps its text up to the depth limit", () => {
  assertEquals(plainText(snap(nested(400))!.root), "one two three");
  assertEquals(snap(nested(MAX_DEPTH + 10)), null);
});

Deno.test("the byline collapses spaces and has a limit", () => {
  const doc =
    '<meta name="byline" content="  Ann \n  Lee "><p>some words in a snapshot</p>';
  assertEquals(snap(doc)!.byline, "Ann Lee");
  const long = `<meta name="author" content="${
    "x".repeat(500)
  }"><p>some words in a snapshot</p>`;
  assertEquals(snap(long)!.byline!.length, BYLINE_LIMIT);
  assertEquals(snap("<p>some words in a snapshot</p>")!.byline, null);
});

Deno.test("plain text has one line per block", () => {
  const a = snap(
    "<h1>Head</h1><p>one  <b>two</b>\n three</p><ul><li>a</li><li>b</li></ul>" +
      "<table><tr><td>x</td><td>y</td></tr></table><p>end<br>line</p>",
  );
  const text = plainText(a!.root);
  assertEquals(text, "Head\none two three\na\nb\nx y\nend\nline");
  assertEquals(wordCount(text), 10);
});

Deno.test("finalHtml removes images that were not rehosted and links left empty", () => {
  const a = snap(
    '<p>t <img src="https://x.example/a.png" alt="A" width="9"><img src="https://x.example/b.png">' +
      '<a href="https://x.example/"><img src="https://x.example/c.png"></a><a href="https://y/">y</a></p>',
  );
  assertEquals(
    finalHtml(a!.root, new Map([["https://x.example/a.png", "id-a"]])),
    '<p>t <img src="saver-asset://id-a" alt="A"><a href="https://y/" rel="noopener noreferrer">y</a></p>',
  );
});

Deno.test("server extraction of the article has no page furniture", () => {
  const a = fromPage(ARTICLE, "https://blog.example.com/p");
  assertEquals(a!.byline, "Marta Quill");
  const text = plainText(a!.root);
  assert(text.includes("The first plan for a bridge"));
  for (const furniture of ["Home", "Most read", "Copyright", "dataLayer"]) {
    assert(!text.includes(furniture), furniture);
  }
});

Deno.test("scripts, styles, SVG and comments are cut before parsing, and the parse is capped", () => {
  assertEquals(
    parseable(
      "a<script>x</script>b<STYLE>y</STYLE>c<svg><text>z</text></svg>d<!-- w -->e\0f",
    ),
    "abcdef",
  );
  const big = parseable("<p>" + "x".repeat(PARSE_MAX_CHARS + 10));
  assertEquals(big.length, PARSE_MAX_CHARS);
});

const recipeOf = (ld: unknown) =>
  toHtml([recipeBlock(ldParse([JSON.stringify(ld)]))!]);

Deno.test("a recipe's steps can be one string, plain steps or HowToSteps", () => {
  assertEquals(
    recipeOf({
      "@type": "Recipe",
      recipeIngredient: "1 egg",
      recipeInstructions: "Whisk the egg.\nCook it.<br>Eat it.",
    }),
    "<section><h2>Ingredients</h2><ul><li>1 egg</li></ul><h2>Steps</h2><ol>" +
      "<li>Whisk the egg.</li><li>Cook it.</li><li>Eat it.</li></ol></section>",
  );
  assertEquals(
    recipeOf([{ "@type": "WebPage" }, {
      "@type": "recipe",
      recipeInstructions: [
        "Boil water.",
        { "@type": "HowToStep", name: "Add pasta" },
        { "@type": "HowToStep", text: "Salt &lt;generously&gt; &amp; stir." },
      ],
    }]),
    "<section><h2>Steps</h2><ol><li>Boil water.</li><li>Add pasta</li>" +
      "<li>Salt &lt;generously&gt; &amp; stir.</li></ol></section>",
  );
});

Deno.test("recipe text is plain text, even when the JSON-LD carries markup", () => {
  const out = recipeOf({
    "@type": "Recipe",
    recipeIngredient: [
      '<img src=x onerror="steal()">2 cups <a href="javascript:x()">rice</a>',
      "</p><script>alert(1)</script>",
    ],
  });
  assertEquals(
    out,
    "<section><h2>Ingredients</h2><ul><li>2 cups rice</li><li>alert(1)</li></ul></section>",
  );
});

Deno.test("a page without a Recipe, or a Recipe without lines, adds nothing", () => {
  assertEquals(
    recipeBlock(ldParse(['{"@type": "NewsArticle"}', "not json"])),
    null,
  );
  assertEquals(
    recipeBlock(ldParse(['{"@type": "Recipe", "name": "x"}'])),
    null,
  );
  assertEquals(
    jsonLdBlocks(
      '<script type="application/ld+json">{"a":1}</script><script>{"b":2}</script>' +
        "<script type='application/ld+json' id=x>[1]</script>",
    ),
    ['{"a":1}', "[1]"],
  );
});

Deno.test("a recipe page whose prose Readability cannot find still reads as its recipe", () => {
  const ld = {
    "@type": "Recipe",
    recipeIngredient: Array.from(
      { length: 12 },
      (_, i) => `${i + 1} tbsp sugar`,
    ),
    recipeInstructions: Array.from(
      { length: 6 },
      (_, i) => `Stir for ${i + 1} minutes.`,
    ),
  };
  const page = `<html><head><script type="application/ld+json">${
    JSON.stringify(ld)
  }</script></head><body><div id="app"></div></body></html>`;
  const a = fromPage(page, "https://recipes.example.com/x");
  assert(a);
  assert(plainText(a.root).startsWith("Ingredients\n1 tbsp sugar"));
});

/** Runs fn and fails when it takes longer than `ms` (generous: a linear pass takes a few ms). */
function within<T>(ms: number, label: string, fn: () => T): T {
  const t0 = performance.now();
  const out = fn();
  const took = performance.now() - t0;
  assert(took < ms, `${label}: ${Math.round(took)} ms`);
  return out;
}
const MB = 1024 * 1024;

Deno.test("unclosed scripts, styles and comments cost one pass, and cut the rest of the page", () => {
  for (
    const [label, unit] of [
      ["<script ", "<script "],
      ["<style>", "<style>"],
      ["<svg ", "<svg "],
      ["<!--", "<!--"],
      ["a </script", "<script>a </script"],
    ]
  ) {
    const page = "<p>kept</p>" +
      unit.repeat(Math.floor((5 * MB) / unit.length));
    assertEquals(within(300, label, () => parseable(page)), "<p>kept</p>");
  }
  const ld = '<script type="application/ld+json">'.repeat(150_000);
  assertEquals(within(300, "unclosed JSON-LD", () => jsonLdBlocks(ld)), []);
  const typeSpam = ("<script" + " type".repeat(2000) + ">x</script>").repeat(
    400,
  );
  assertEquals(within(300, "type spam", () => jsonLdBlocks(typeSpam)), []);
  assertEquals(
    within(
      1_000,
      "a page of unclosed comments",
      () => fromPage("<!--".repeat(MB), "https://e.example/"),
    ),
    null,
  );
});

Deno.test("custom elements named like script, style or svg are not cut", () => {
  const a = snap(
    "<p>Intro <svg-icon></svg-icon> more</p><p>Second <style-guide>x</style-guide></p>" +
      "<script-loader>y</script-loader><svg><text>drawn</text></svg><p>End</p>",
  );
  const text = plainText(a!.root).replace(/ +/g, " ");
  assertEquals(text, "Intro more\nSecond x\ny\nEnd");
  assertEquals(
    parseable(
      "a<svg/>b</svg>c<SCRIPT\ttype=x>d</script >e<style\n>f</style\n>g",
    ),
    "aceg",
  );
});

Deno.test("an empty comment ends at once, as in a browser", () => {
  assertEquals(
    parseable("a<!-->b<!--->c<!---->d<!-- x --!>e<!-- -->f"),
    "abcdef",
  );
  assertEquals(
    jsonLdBlocks(
      '<!-- <script type="application/ld+json">{"in":"comment"}</script> -->' +
        '<!--><script type="application/ld+json">{"a":1}</script>',
    ),
    ['{"a":1}'],
  );
});

Deno.test("the parse is cut before too many start tags or character references", () => {
  const tags = parseable("<i>x</i>".repeat(PARSE_MAX_TAGS + 50));
  assertEquals(tags.match(/<i>/g)?.length, PARSE_MAX_TAGS);
  assert(tags.endsWith("x</i>"));
  const amps = parseable("<p>" + "&amp;".repeat(PARSE_MAX_AMPERSANDS + 50));
  assertEquals(amps.match(/&/g)?.length, PARSE_MAX_AMPERSANDS);
  // A page of small elements or of references stays well within the hosted CPU and memory.
  within(1_500, "small divs", () =>
    fromPage(
      "<html><body>" +
        "<div class='c'><span>a, b</span><a href='/x'>l</a></div>".repeat(
          100_000,
        ),
      "https://e.example/",
    ));
  within(1_500, "references", () =>
    fromPage(
      "<html><body><article><p>" + "word ".repeat(50) + "&amp;x".repeat(MB / 4),
      "https://e.example/",
    ));
});

Deno.test("Readability does not read a page nested too deep, or with too much depth in all", () => {
  const deep = "<html><body>" + "<div>".repeat(READABILITY_MAX_DEPTH + 400) +
    "word ".repeat(100);
  assertEquals(
    within(1_000, "deep", () => fromPage(deep, "https://e.example/")),
    null,
  );
  const chains = "<html><body>" +
    ("<div>".repeat(150) + "<p>" + "lorem ipsum dolor, sit amet ".repeat(8) +
      "</p>" + "</div>".repeat(150)).repeat(130);
  within(1_000, "chains", () => fromPage(chains, "https://e.example/"));
  const ok = "<html><body><article>" +
    "<div>".repeat(READABILITY_MAX_DEPTH - 10) +
    "<p>" + "one two three four five six ".repeat(30) + "</p>" +
    "</div>".repeat(READABILITY_MAX_DEPTH - 10) + "</article></body></html>";
  assert(fromPage(ok, "https://e.example/"), "a page within the limit is read");
  const recipe = `<html><head><script type="application/ld+json">${
    JSON.stringify({
      "@type": "Recipe",
      recipeIngredient: Array.from({ length: 30 }, (_, i) => `${i} cups flour`),
    })
  }</script></head><body>${"<div>".repeat(READABILITY_MAX_DEPTH + 10)}x`;
  assert(
    plainText(fromPage(recipe, "https://e.example/")!.root).startsWith(
      "Ingredients",
    ),
    "a recipe on a page Readability does not read is still kept",
  );
});

Deno.test("recipe text with long runs of < or references is read in one pass", () => {
  const steps = Array.from({ length: 100 }, () => "<".repeat(4000));
  const out = within(
    300,
    "< runs",
    () => recipeBlock([{ "@type": "Recipe", recipeInstructions: steps }]),
  );
  assert(out);
  const refs = within(300, "references", () =>
    recipeBlock([{
      "@type": "Recipe",
      recipeIngredient: Array.from(
        { length: 100 },
        (_, i) =>
          "&amp;&frac12;&#189;&#xBD;&nope;".repeat(100) + `&#${1000 + i};`,
      ),
    }]));
  const first = (refs!.children[1] as Element).children[0] as Element;
  assert(
    String(first.children[0]).startsWith("&½½½&nope;&½"),
    String(first.children[0]),
  );
  assertEquals(
    recipeOf({
      "@type": "Recipe",
      recipeIngredient: ["&frac12; cup &lt;b&gt; &ampx 5 < 6"],
    }),
    "<section><h2>Ingredients</h2><ul><li>½ cup &lt;b&gt; &amp;x 5 &lt; 6</li></ul></section>",
  );
});

Deno.test("deeply nested recipe JSON-LD leaves the recipe out, not the article", () => {
  let text: unknown = "deep";
  for (let i = 0; i < 20_000; i++) text = { text };
  const ld = JSON.stringify({ "@type": "Recipe", recipeIngredient: [text] });
  assert(ld.length < 256 * 1024);
  const page =
    `<html><head><script type="application/ld+json">${ld}</script></head>` +
    ARTICLE.slice(ARTICLE.indexOf("<body"));
  const a = fromPage(page, "https://blog.example.com/p");
  assert(a, "the article is still read");
  assert(!plainText(a.root).startsWith("Ingredients"));
});
