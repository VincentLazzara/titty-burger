// A page cover uploaded from a file (WP-10.35, ADR-0018 §7): the cover picker's Upload tab and a
// drop or paste of an image on the cover band. A file that is not a raster image or is over
// 50 MiB is refused with its name; otherwise PageEditor.uploadCover writes the collection_media
// row and cover_media (one undo step) and the sync loop sends the bytes.
import { uuid7 } from '@saver/extension/sync/hlc';
import { checkCoverFile } from '@/core/page/cover_upload';
import { t } from '@/messages/t';
import { useApp } from '@/ui/app/context';
import { usePage } from '../context';

/** The pixel size of an image, when this browser can decode it. */
async function imageSize(blob: Blob): Promise<{ width: number | null; height: number | null }> {
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { width: null, height: null };
  }
}

/** The first image file of a drop or paste, else its first file. */
export function coverFileOf(data: DataTransfer | null): File | null {
  const files = [...(data?.files ?? [])];
  return files.find((f) => f.type.startsWith('image/')) ?? files[0] ?? null;
}

/** Uploads `file` as the page's cover; false when it was refused or not saved. */
export function useCoverUpload(): (file: File) => Promise<boolean> {
  const { notify, sync } = useApp();
  const { run } = usePage();
  return async (file) => {
    const refused = checkCoverFile(file);
    if (refused) {
      notify(
        t(
          refused.reason === 'too_large'
            ? 'page.cover.uploadTooLarge'
            : 'page.cover.uploadNotImage',
          {
            name: refused.name,
          },
        ),
        'error',
      );
      return false;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const size = await imageSize(file);
    const ok = await run(async (ed) => {
      await ed.uploadCover(uuid7(), { bytes, mime: file.type, ...size });
      return true;
    });
    if (ok) void sync.sync();
    return ok === true;
  };
}
