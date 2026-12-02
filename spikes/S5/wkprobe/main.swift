// S5 probe: load one URL in a hidden WKWebView with a fresh persistent data store
// (no Firefox cookies), then report status, challenge markers, page state and fields as JSON.
// Build: swiftc -swift-version 5 -O -framework WebKit -framework AppKit -o <out> main.swift
// Usage: wkprobe <url> [--visible] [--wait N] [--timeout N] [--shot file.png] [--dump file.json]

import AppKit
import Foundation
import WebKit

struct Options {
    var url: URL
    var visible = false
    var wait: Double = 10
    var timeout: Double = 60
    var shot: String?
    var dump: String?
}

func parseOptions() -> Options {
    var args = Array(CommandLine.arguments.dropFirst())
    guard let first = args.first, let url = URL(string: first) else {
        FileHandle.standardError.write("usage: wkprobe <url> [--visible] [--wait N] [--timeout N] [--shot f] [--dump f]\n".data(using: .utf8)!)
        exit(2)
    }
    args.removeFirst()
    var o = Options(url: url)
    var i = 0
    while i < args.count {
        switch args[i] {
        case "--visible": o.visible = true
        case "--wait": i += 1; o.wait = Double(args[i]) ?? o.wait
        case "--timeout": i += 1; o.timeout = Double(args[i]) ?? o.timeout
        case "--shot": i += 1; o.shot = args[i]
        case "--dump": i += 1; o.dump = args[i]
        default: break
        }
        i += 1
    }
    return o
}

func log(_ s: String) { FileHandle.standardError.write("[wkprobe] \(s)\n".data(using: .utf8)!) }

// Records fetch and XHR traffic of the page (method, url, status, request body, response head).
let hookJS = #"""
(() => {
  const log = (window.__s5log = []);
  const keep = (u) => /graphql|api|lot|item|bid/i.test(String(u));
  const cut = (s, n) => (s == null ? null : String(s).slice(0, n));
  const of = window.fetch;
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input && input.url;
    const method = (init && init.method) || (input && input.method) || 'GET';
    const body = init && init.body;
    const r = await of.apply(this, arguments);
    if (keep(url)) {
      const e = { via: 'fetch', method, url: cut(url, 300), status: r.status, req: cut(typeof body === 'string' ? body : null, 6000) };
      log.push(e);
      r.clone().text().then((t) => { e.len = t.length; e.res = cut(t, 60000); }).catch(() => {});
    }
    return r;
  };
  const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__s5 = { via: 'xhr', method: m, url: cut(u, 300) }; return oo.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function (b) {
    const e = this.__s5;
    if (e && keep(e.url)) {
      e.req = cut(typeof b === 'string' ? b : null, 6000);
      this.addEventListener('loadend', () => {
        e.status = this.status;
        try { const t = this.responseType === '' || this.responseType === 'text' ? this.responseText : JSON.stringify(this.response); e.len = t ? t.length : 0; e.res = cut(t, 60000); } catch (_) {}
      });
      log.push(e);
    }
    return os.apply(this, arguments);
  };
})();
"""#

// Collects what a runner needs to know: challenge markers, page-added globals, embedded JSON,
// visible-text evidence for each ListingResult field, and candidate lot links.
let probeJS = #"""
const text = (document.body && document.body.innerText) || '';
const html = document.documentElement ? document.documentElement.outerHTML : '';
const snip = (re) => { const m = text.match(re); return m ? m[0].replace(/\s+/g, ' ').slice(0, 90) : null; };
const challenge = {
  title: /just a moment|attention required|access denied|pardon our interruption|are you a robot|verify you are human|security check|request unsuccessful/i.test(document.title),
  cloudflare: /cf-chl|challenge-platform|cf_chl_opt/i.test(html),
  akamai: /_abck|ak_bmsc|bm_sz/i.test(document.cookie) || /Reference\s*#\d+\.[0-9a-f]+/i.test(text),
  imperva: /_Incapsula_Resource|incap_ses|visid_incap/i.test(html + document.cookie),
  perimeterx: /px-captcha|_pxhd|perimeterx/i.test(html),
  datadome: /datadome|captcha-delivery/i.test(html),
  captchaFrame: [...document.querySelectorAll('iframe')].some((f) => /captcha|challenge|recaptcha|hcaptcha|turnstile/i.test(f.src)),
};
let added = [];
try {
  const f = document.createElement('iframe'); f.style.display = 'none'; document.documentElement.appendChild(f);
  const base = new Set(Object.getOwnPropertyNames(f.contentWindow)); f.remove();
  added = Object.getOwnPropertyNames(window).filter((k) => !base.has(k) && !k.startsWith('__s5') && !k.startsWith('webkit'));
} catch (_) {}
const stateKeys = added.filter((k) => { try { const v = window[k]; return v && typeof v === 'object' && !(v instanceof Node) && !Array.isArray(v) && Object.keys(v).length > 0; } catch (_) { return false; } });
const shape = (v, depth) => {
  if (v === null || typeof v !== 'object') return typeof v;
  if (depth <= 0) return Array.isArray(v) ? `array(${v.length})` : 'object';
  if (Array.isArray(v)) return v.length ? [shape(v[0], depth - 1), `len ${v.length}`] : [];
  const o = {}; for (const k of Object.keys(v).slice(0, 40)) o[k] = shape(v[k], depth - 1); return o;
};
const states = {}; for (const k of stateKeys.slice(0, 25)) { try { states[k] = shape(window[k], 2); } catch (_) {} }
const jsonScripts = [...document.querySelectorAll('script[type="application/json"],script[type="application/ld+json"],script[id]')]
  .map((s) => ({ id: s.id || null, type: s.type || null, len: s.textContent.length,
    ldType: s.type === 'application/ld+json' ? (() => { try { const j = JSON.parse(s.textContent); return [].concat(j).map((x) => x['@type']); } catch (_) { return 'unparsable'; } })() : undefined }));
const inlineAssigns = [...new Set([...html.matchAll(/window\.(__[A-Za-z0-9_]+|[A-Za-z_]*[Ss]tate[A-Za-z_]*)\s*=/g)].map((m) => m[1]))];
const meta = {}; for (const m of document.querySelectorAll('meta[property^="og:"],meta[name^="twitter:"],meta[property^="product:"]')) meta[m.getAttribute('property') || m.getAttribute('name')] = (m.content || '').slice(0, 90);
const fields = {
  title: (document.querySelector('h1') || {}).innerText ? document.querySelector('h1').innerText.slice(0, 90) : null,
  current_bid: snip(/(current|high|winning|leading)\s*bid[^\n]{0,40}/i),
  bid_count: snip(/\b\d+\s*bids?\b|bids?\s*:?\s*\d+/i),
  lot_number: snip(/lot\s*(#|no\.?|number)?\s*:?\s*[A-Z0-9-]{1,10}\b/i),
  ends_at: snip(/(time left|time remaining|closes?|clos(ing|es) (on|at|in)|ends?|ending|bidding (ends|closes))[^\n]{0,60}/i),
  starts_at: snip(/(starts?|begins?|live (auction|bidding) (on|at|starts))[^\n]{0,60}/i),
  countdown: snip(/\b\d+\s*[dD]\s*\d+\s*[hH]|\b\d{1,2}:\d{2}:\d{2}\b/),
  house: snip(/(auctioneer|auction house|presented by|seller|hosted by|company)[^\n]{0,60}/i),
  estimate: snip(/est(imate|\.)\s*:?[^\n]{0,40}/i),
  buyers_premium: snip(/buyer'?s\s*premium[^\n]{0,40}/i),
  pickup: snip(/(pick\s*-?up|removal|location)[^\n]{0,60}/i),
  status: snip(/\b(closed|sold|passed|lot closed|bidding closed|ended|unsold|live now|open for bidding)\b[^\n]{0,30}/i),
  price_any: snip(/(US\s*)?\$\s?\d[\d,]*(\.\d{2})?/),
};
const linkRe = /\/lot\/\d+|\/item\/\d+|lotdetail|lotinformation|\/lot-|\/lots\//i;
const links = [...new Set([...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => linkRe.test(h)))].slice(0, 40);
const net = (window.__s5log || []).map((e) => ({ via: e.via, method: e.method, url: e.url, status: e.status, len: e.len,
  op: (() => { try { const j = JSON.parse(e.req || 'null'); return j ? [].concat(j).map((x) => x.operationName || Object.keys(x).join(',')) : null; } catch (_) { return null; } })() }));
return { href: location.href, title: document.title, visibility: document.visibilityState, readyState: document.readyState,
  ua: navigator.userAgent, textLen: text.length, htmlLen: html.length, challenge, globals: added.slice(0, 80), states,
  jsonScripts, inlineAssigns, meta, fields, links, net, rawNet: window.__s5log || [] };
"""#

@MainActor
final class Probe: NSObject, WKNavigationDelegate {
    let opts: Options
    let storeID = UUID()
    var store: WKWebsiteDataStore!
    var webView: WKWebView!
    var window: NSWindow!
    var navs: [[String: Any]] = []
    var errors: [String] = []
    var finished = false
    var probed = false
    let started = Date()

    init(_ opts: Options) { self.opts = opts }

    func start() {
        store = WKWebsiteDataStore(forIdentifier: storeID)
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = store
        cfg.userContentController.addUserScript(
            WKUserScript(source: hookJS, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 900), configuration: cfg)
        webView.navigationDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 900), styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = webView
        if opts.visible { window.orderFrontRegardless() }
        log("store \(storeID) visible=\(opts.visible) loading \(opts.url)")
        webView.load(URLRequest(url: opts.url))
        DispatchQueue.main.asyncAfter(deadline: .now() + opts.timeout) { [weak self] in
            self?.errors.append("watchdog: no didFinish within \(self?.opts.timeout ?? 0)s")
            self?.runProbe()
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        if navigationResponse.isForMainFrame, let r = navigationResponse.response as? HTTPURLResponse {
            let keep = ["server", "cf-ray", "cf-mitigated", "x-iinfo", "x-cdn", "via", "x-cache", "content-type",
                        "akamai-grn", "x-amz-cf-pop", "x-powered-by", "set-cookie", "location", "x-datadome", "x-px"]
            var headers: [String: String] = [:]
            for (k, v) in r.allHeaderFields {
                let key = "\(k)".lowercased()
                guard keep.contains(key) else { continue }
                // Cookie values are not recorded, only names.
                headers[key] = key == "set-cookie"
                    ? "\(v)".split(separator: ",").compactMap { $0.split(separator: "=").first?.trimmingCharacters(in: .whitespaces) }.joined(separator: ",")
                    : "\(v)"
            }
            navs.append(["url": r.url?.absoluteString ?? "", "status": r.statusCode, "headers": headers,
                         "t": Date().timeIntervalSince(started)])
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        log("didFinish \(webView.url?.absoluteString ?? "") after \(Int(Date().timeIntervalSince(started)))s")
        guard !finished else { return }
        finished = true
        DispatchQueue.main.asyncAfter(deadline: .now() + opts.wait) { [weak self] in self?.runProbe() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        errors.append("didFail: \(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        errors.append("didFailProvisional: \(error.localizedDescription)")
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.runProbe() }
    }

    func runProbe() {
        guard !probed else { return }
        probed = true
        webView.callAsyncJavaScript(probeJS, arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self else { return }
            var page: Any = NSNull()
            switch result {
            case .success(let v): page = v
            case .failure(let e): self.errors.append("probe: \(e.localizedDescription)")
            }
            self.store.httpCookieStore.getAllCookies { cookies in
                let names = cookies.map { "\($0.domain):\($0.name)" }.sorted()
                self.snapshotThenEmit(page: page, cookies: names)
            }
        }
    }

    func snapshotThenEmit(page: Any, cookies: [String]) {
        let emit = {
            var out: [String: Any] = ["requested": self.opts.url.absoluteString, "visible": self.opts.visible,
                                      "elapsed": Date().timeIntervalSince(self.started), "mainFrame": self.navs,
                                      "cookies": cookies, "errors": self.errors, "page": page]
            if let dump = self.opts.dump, var p = page as? [String: Any] {
                if let d = try? JSONSerialization.data(withJSONObject: p, options: [.prettyPrinted, .sortedKeys]) {
                    try? d.write(to: URL(fileURLWithPath: dump))
                }
                p.removeValue(forKey: "rawNet")
                out["page"] = p
            } else if var p = page as? [String: Any] {
                p.removeValue(forKey: "rawNet")
                out["page"] = p
            }
            let data = (try? JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys])) ?? Data()
            FileHandle.standardOutput.write(data)
            FileHandle.standardOutput.write("\n".data(using: .utf8)!)
            self.cleanup()
        }
        guard let shot = opts.shot else { emit(); return }
        webView.takeSnapshot(with: nil) { image, error in
            if let image, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
               let png = rep.representation(using: .png, properties: [:]) {
                try? png.write(to: URL(fileURLWithPath: shot))
            } else if let error {
                self.errors.append("snapshot: \(error.localizedDescription)")
            }
            emit()
        }
    }

    func cleanup() {
        // Removing the store fails while the web content process lives ("Data store is in use");
        // each run uses a new UUID, so stores are isolated and deleted afterwards with
        // rm -rf ~/Library/WebKit/wkprobe.
        exit(0)
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let probe = Probe(parseOptions())
    probe.start()
    app.run()
}
