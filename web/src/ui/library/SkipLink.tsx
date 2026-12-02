// "Skip to library" (audit AU-1 follow-up): the first Tab stop on every route, shown only while
// it has the focus; Return moves the focus past the sidebar (about 200 stops on a real library)
// to the main pane, so the next Tab is in the content. It is a link to nothing: the routes are
// hashes, so it focuses the pane instead of following its href.
import { t } from '@/messages/t';

export const MAIN_ID = 'library-main';

export function SkipLink() {
  return (
    <a
      href={`#${MAIN_ID}`}
      className="skip-link"
      data-skip-link
      onClick={(e) => {
        e.preventDefault();
        document.getElementById(MAIN_ID)?.focus({ preventScroll: true });
      }}
    >
      {t('nav.skipToLibrary')}
    </a>
  );
}
