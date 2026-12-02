// "Save video" from the video menu, or from the page, image or link menu over a player that
// covers its <video> (WP-10.60, ADR-0020; menus.ts). The event page finds the element, decides
// whether its file can be kept (video.ts videoPlan), downloads it with the click's host grant,
// reads its poster, duration and size from the bytes and commits the item in one transaction
// (save.ts saveNewVideo). A video it cannot keep is saved as a link (content/reading/save.ts
// saveVideoLink) with the page's og:image and, off YouTube and Vimeo and when the option "Take a
// screenshot when I save a page" is on, a screenshot of the player (role screenshot);
// a file over the cap or one no route got also leaves a video_not_saved notice.
import { errorFields, type Logger } from '../background/log';
import type { LinkPreviews } from '../background/link_preview';
import type { SavedInfo } from '../content/hud/types';
import { saveVideoLink } from '../content/reading/save';
import { videoSite } from '../content/reading/video';
import type { Account } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import type { Install } from '../sync/install';
import { readScreenshotOption } from '../background/screenshot_option';
import type { CanvasBackend } from '../blob/thumbnail';
import type { HudState } from './capture';
import { acquire, needsHostPermission, originPattern, permissionOrigins, urlKind } from './plan';
import { enclosingPost, executors, screenshot, serverFetch, type ClickContext } from './routes';
import {
  VIDEO_NOT_SAVED,
  eventPageCanvas,
  prepareImage,
  saveNewVideo,
  type PreparedImage,
} from './save';
import {
  acquireVideo,
  eventPageVideo,
  prepareVideo,
  roundDuration,
  videoPlan,
  type LinkReason,
  type VideoExecutors,
  type VideoProbe,
} from './video';
import { locateVideo, videoExecutors, videoFrame, type LocatedVideo } from './video_routes';

/** What the menu's onShown found under the pointer (menus.ts), for the click's permission. */
export interface ShownVideo {
  tabId: number;
  frameId: number;
  /** The element's currentSrc or src. */
  src: string | null;
}

/** The browser calls of a video save; tests pass fakes. */
export interface VideoBrowser {
  /** permissions.request: called in the synchronous part of the menu listener. */
  request(origins: string[]): Promise<boolean>;
  /** Host permission for the URL's origin, held already. */
  hasAccess(url: string): Promise<boolean>;
  /** The option "Take a screenshot when I save a page" (screenshot_option.ts). */
  screenshotsOn(): Promise<boolean>;
  locate(ctx: ClickContext, targetElementId: number | undefined): Promise<LocatedVideo | null>;
  /** A JPEG of the element as the page shows it (routes.ts screenshot), or null. */
  shot(ctx: ClickContext): Promise<Uint8Array | null>;
  /** A JPEG of the frame the element shows now, drawn in the page (video_routes.ts), or null. */
  frame(ctx: ClickContext): Promise<Uint8Array | null>;
  executors(ctx: ClickContext): VideoExecutors;
  /** The element's poster image by the image routes (06), or null. */
  poster(
    ctx: ClickContext,
    account: Account,
    url: string,
  ): Promise<{ bytes: Uint8Array; mime: string } | null>;
  enclosingPost(ctx: ClickContext): Promise<string | null>;
}

export interface VideoCaptureDeps {
  install(): Promise<Install>;
  log: Logger;
  sync(): void;
  show(tabId: number, state: HudState): Promise<boolean>;
  describe(account: Account, itemId: string): Promise<SavedInfo>;
  /** The head read and the poster of a linked video (og:image, the player's screenshot). */
  previews?: LinkPreviews;
  browser?: VideoBrowser;
  probe?: VideoProbe;
  canvas?: CanvasBackend;
}

/** Why the file was not kept, when a download was tried. */
type NotKept = 'too_large' | 'not_downloaded';

/** The HUD's detail line of a linked video. */
const LINK_DETAIL: Record<LinkReason | NotKept, string> = {
  video_site: 'hudVideoLater',
  drm: 'hudVideoProtected',
  stream: 'hudVideoStream',
  no_url: 'hudVideoNoFile',
  too_large: 'hudVideoTooLarge',
  not_downloaded: 'hudVideoNotDownloaded',
};

async function hasAccess(url: string): Promise<boolean> {
  try {
    return await browser.permissions.contains({ origins: [originPattern(url)] });
  } catch {
    return false;
  }
}

export const browserVideo: VideoBrowser = {
  request: (origins) => browser.permissions.request({ origins }),
  hasAccess,
  screenshotsOn: readScreenshotOption,
  locate: (ctx, targetElementId) => locateVideo(ctx, targetElementId, ctx.itemId),
  async shot(ctx) {
    return (await screenshot(ctx, 'jpeg'))?.png ?? null;
  },
  frame: videoFrame,
  executors: (ctx) => videoExecutors(ctx),
  async poster(ctx, account, url) {
    const result = await acquire(
      [url],
      { documentUrl: ctx.documentUrl, granted: await hasAccess(url) },
      executors(ctx, (u) => serverFetch(account, u)),
    );
    return result.ok ? { bytes: result.bytes, mime: result.mime } : null;
  },
  enclosingPost,
};

const summarize = (attempts: { step: string; error: string }[]) =>
  attempts.map((a) => `${a.step}:${a.error.split(' ')[0]}`).join(',');

export class VideoCapture {
  private readonly browser: VideoBrowser;
  private readonly probe: VideoProbe;
  private readonly canvas: CanvasBackend;

  constructor(private readonly deps: VideoCaptureDeps) {
    this.browser = deps.browser ?? browserVideo;
    this.probe = deps.probe ?? eventPageVideo;
    this.canvas = deps.canvas ?? eventPageCanvas;
  }

  /**
   * The menus.onClicked handler. permissions.request is its first API call (Firefox accepts it
   * only in the synchronous part of the listener): for a file on another origin than its page,
   * the file's origin and the page's. A YouTube or Vimeo page never asks (its video is linked).
   * `shown`: the video onShown found under an overlay, which gives the file's URL.
   */
  onClick(info: browser.menus.OnClickData, tab: browser.tabs.Tab, shown?: ShownVideo | null) {
    if (tab.id === undefined) return;
    const documentUrl = info.frameUrl ?? info.pageUrl ?? tab.url ?? '';
    const pageUrl = info.pageUrl ?? tab.url ?? documentUrl;
    const fromShown =
      shown && shown.tabId === tab.id && shown.frameId === (info.frameId ?? 0) ? shown.src : null;
    const srcUrl = info.srcUrl || fromShown || '';
    const origins =
      !videoSite(pageUrl) && !videoSite(documentUrl) && needsHostPermission(srcUrl, documentUrl)
        ? permissionOrigins(srcUrl, documentUrl)
        : [];
    const request = origins.length ? this.browser.request(origins) : Promise.resolve(true);
    const ctx: ClickContext = {
      itemId: uuid7(),
      tabId: tab.id,
      windowId: tab.windowId ?? browser.windows.WINDOW_ID_CURRENT,
      frameId: info.frameId ?? 0,
      pageUrl,
      documentUrl,
      pageTitle: tab.title ?? null,
      srcUrl,
    };
    this.capture(ctx, info.targetElementId, request, origins).catch((error) => {
      this.deps.log.log('warn', 'capture', 'video_failed', {
        item: ctx.itemId,
        ...errorFields(error),
      });
      void this.deps.show(ctx.tabId, {
        itemId: ctx.itemId,
        phase: 'failed',
        titleKey: 'hudSaveFailed',
        detailKey: 'hudSaveFailedDetail',
        canRetry: false,
        canScreenshot: false,
      });
    });
  }

  private async explainPrompt(ctx: ClickContext, origins: string[], answered: () => boolean) {
    const granted = await browser.permissions.contains({ origins }).catch(() => false);
    if (granted || answered()) return;
    const hosts = origins.map((o) => new URL(o.replace('/*', '/')).hostname);
    await this.deps.show(ctx.tabId, { itemId: ctx.itemId, phase: 'saving', asking: hosts });
  }

  /** The save. Exposed for tests: onClick runs it with the click's permission request. */
  async capture(
    ctx: ClickContext,
    targetElementId: number | undefined,
    request: Promise<boolean>,
    origins: string[] = [],
  ): Promise<void> {
    const b = this.browser;
    const located = await b.locate(ctx, targetElementId);
    // A YouTube or Vimeo page, or its player embedded in another page.
    const site = videoSite(ctx.pageUrl) ?? videoSite(ctx.documentUrl);
    const reading = this.deps.previews
      ? this.deps.previews.readPage(ctx.tabId, ctx.pageUrl, { screenshot: false })
      : Promise.resolve(null);
    // Before the HUD shows, so it is not in the picture: the player as the page shows it, the
    // poster of a linked video and the last poster fallback of a stored one. A DRM video can
    // capture as a black frame, and a YouTube or Vimeo page has its own poster (og:image).
    // Only when the user keeps "Take a screenshot when I save a page" on.
    const shot =
      !site && !located?.mediaKeys && ctx.frameId === 0 && (await b.screenshotsOn())
        ? await b.shot(ctx).catch(() => null)
        : null;
    void this.deps.show(ctx.tabId, { itemId: ctx.itemId, phase: 'saving' });
    let answered = false;
    if (origins.length) void this.explainPrompt(ctx, origins, () => answered);
    const granted = await request.catch(() => false);
    answered = true;
    if (origins.length) void this.deps.show(ctx.tabId, { itemId: ctx.itemId, phase: 'saving' });
    const read = await reading;
    const plan = site
      ? ({ kind: 'linked', reason: 'video_site' } as const)
      : videoPlan(ctx.pageUrl, ctx.srcUrl, located, read?.meta?.videos ?? []);
    const account = await (await this.deps.install()).captureTarget();
    let notKept: NotKept | null = null;
    if (plan.kind === 'stored') {
      const access = granted || (ctx.srcUrl ? await b.hasAccess(ctx.srcUrl) : false);
      const result = await acquireVideo(
        plan.candidates,
        { documentUrl: ctx.documentUrl, granted: access },
        b.executors(ctx),
      );
      if (result.ok) {
        const prepared = await prepareVideo(result.bytes, result.mime, this.probe, this.canvas);
        prepared.width ??= located?.width ?? null;
        prepared.height ??= located?.height ?? null;
        prepared.duration ??= roundDuration(located?.duration);
        let posterFrom = prepared.poster ? 'file' : 'none';
        let screenshot: PreparedImage | null = null;
        if (!prepared.poster) {
          const fallback = await this.fallbackPoster(ctx, account, located);
          if (fallback) {
            prepared.poster = fallback.poster;
            posterFrom = fallback.from;
          } else if (shot) {
            // The last fallback is labeled as what it is: a screenshot, as the cover.
            const image = await prepareImage(shot, 'image/jpeg', this.canvas);
            if (image.width !== null) {
              screenshot = image;
              posterFrom = 'screenshot';
            }
          }
        }
        const postUrl = await b.enclosingPost(ctx).catch(() => null);
        await saveNewVideo(
          account,
          ctx.itemId,
          { pageUrl: ctx.pageUrl, pageTitle: ctx.pageTitle, postUrl },
          {
            prepared,
            acquisition: result.acquisition,
            sourceUrl: urlKind(result.url) === 'http' ? result.url : null,
            screenshot,
          },
        );
        this.deps.log.log('info', 'capture', 'video_saved', {
          item: ctx.itemId,
          step: result.step,
          bytes: prepared.bytes.length,
          mime: prepared.mime,
          poster: posterFrom,
          ...(prepared.probeError ? { probe: prepared.probeError } : {}),
          tried: summarize(result.attempts),
        });
        const saved = await this.deps.describe(account, ctx.itemId);
        await this.deps.show(ctx.tabId, {
          itemId: ctx.itemId,
          phase: 'saved',
          titleKey: 'hudVideoSaved',
          saved,
        });
        this.deps.sync();
        return;
      }
      // Only blob: URLs, none a file: a MediaSource stream, which is linked by design.
      const streamed = !result.tooLarge && plan.candidates.every((c) => urlKind(c.url) === 'blob');
      if (!streamed) notKept = result.tooLarge ? 'too_large' : 'not_downloaded';
      this.deps.log.log(streamed ? 'info' : 'warn', 'capture', 'video_not_saved', {
        item: ctx.itemId,
        reason: notKept ?? 'stream',
        tried: summarize(result.attempts),
      });
    }
    await saveVideoLink(
      account,
      {
        itemId: ctx.itemId,
        url: ctx.pageUrl,
        title: ctx.pageTitle,
        read,
        duration: roundDuration(located?.duration),
        ...(notKept
          ? { notice: { kind: VIDEO_NOT_SAVED, detail: { reason: notKept, url: ctx.srcUrl } } }
          : {}),
      },
      this.deps.previews,
    );
    if (shot && !site) this.deps.previews?.startShot(account, ctx.itemId, shot);
    let reason = notKept ?? (plan.kind === 'linked' ? plan.reason : 'stream');
    // An embedded player's page is not the video's: no transcript is queued for it.
    if (reason === 'video_site' && !videoSite(ctx.pageUrl)) reason = 'stream';
    this.deps.log.log('info', 'capture', 'video_linked', { item: ctx.itemId, reason });
    const saved = await this.deps.describe(account, ctx.itemId);
    await this.deps.show(ctx.tabId, {
      itemId: ctx.itemId,
      phase: 'saved',
      titleKey: 'hudVideoSavedAsLink',
      saved: { ...saved, detailKey: LINK_DETAIL[reason] },
    });
    this.deps.sync();
  }

  /**
   * A poster when the file gave no frame here (a codec this Firefox cannot decode, or no decoder
   * in the event page: Firefox on macOS refuses one there, "Expected Planar YCbCr image"): the
   * element's poster image by the image routes, then the frame the element shows (drawn in the
   * page, when its canvas is readable). The player's screenshot is not a poster: the caller keeps
   * it as role screenshot.
   */
  private async fallbackPoster(
    ctx: ClickContext,
    account: Account,
    located: LocatedVideo | null,
  ): Promise<{ poster: Pick<PreparedImage, 'thumbnail' | 'dominantColor'>; from: string } | null> {
    const sources: [string, () => Promise<{ bytes: Uint8Array; mime: string } | null>][] = [
      [
        'poster',
        async () => (located?.poster ? this.browser.poster(ctx, account, located.poster) : null),
      ],
      [
        'shown',
        async () => {
          const frame = await this.browser.frame(ctx);
          return frame ? { bytes: frame, mime: 'image/jpeg' } : null;
        },
      ],
    ];
    for (const [from, source] of sources) {
      const image = await source().catch(() => null);
      if (!image) continue;
      const prepared = await prepareImage(image.bytes, image.mime, this.canvas);
      if (prepared.thumbnail) {
        return {
          poster: { thumbnail: prepared.thumbnail, dominantColor: prepared.dominantColor },
          from,
        };
      }
    }
    return null;
  }
}
