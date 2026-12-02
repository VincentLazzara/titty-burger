# ADR-0007 — Stored article HTML: sanitized fragment, images by asset id

Status: Proposed (engineering default)

## Context
Articles must stay readable offline with their images (READ-02, TEST-10). The worker writes the archived article once; the Mac and iPhone readers open it for years, and the Firefox extension may snapshot pages in a format that the worker must accept. The stored bytes cannot be changed after clients cache them.

## Decision
- `article_html` is one sanitized HTML fragment (nh3 allow-list in `03`, "Archive output"). The worker sanitizes both inputs: the Firefox snapshot and the trafilatura extraction.
- Every image is `<img src="saver-asset://<asset_id>">`, where `<asset_id>` is an `article_image` asset of the same item. The stored HTML has no other `src`, `srcset`, style or script. An image that was not rehosted is removed, never replaced.
- Readers load HTML with `loadHTMLString` and answer `saver-asset://` from the local asset cache. They block every other load and sanitize again.
- Images are rehosted from their bytes: JPEG, PNG, GIF, WebP and AVIF only, so SVG never reaches a reader.
- `content_text` (plain text, first 400,000 characters) is the search text. The full text stays in `article_html`.

## Consequences
- A reader needs no network and no knowledge of the original page. An export can write the HTML and the images by id.
- Layout and style of the source page are not kept. Captions that trafilatura drops are lost on server fetch. Snapshots keep them.
- Re-archiving an item creates new assets when the bytes change; the old ones stay as orphans until the server retires them (open item in `21`).
- A change to the allow-list or to the `saver-asset` form needs a new archive run for every article.

## Alternatives considered
- Inline `data:` images in the HTML: no asset rows, so no per-image status, pinning or export, and large rows to sync.
- Keep the original image URLs and cache them in the reader: breaks offline reading when a site removes the image, and makes the reader fetch from the network.
- Store the page as a web archive (WebKit `.webarchive`): Apple-only, not sanitized, not searchable.
