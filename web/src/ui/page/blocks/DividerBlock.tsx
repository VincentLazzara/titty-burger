// A separator between blocks (WP-10.15, ADR-0013 §3 `divider.style`; Craft's separator styles):
// a hairline that fades at its ends, three dots, a wave, an ornament between two rules, or plain
// space. A divider without its own style takes the page's.
import { useId } from 'react';
import { SEPARATORS, type Separator } from '@/core/page/style';
import { t } from '@/messages/t';
import type { BlockProps } from './registry';

export function dividerStyle(props: Record<string, unknown>, fallback: Separator): Separator {
  return (SEPARATORS as readonly unknown[]).includes(props.style)
    ? (props.style as Separator)
    : fallback;
}

export function DividerBlock({ block, page }: BlockProps) {
  const style = dividerStyle(block.props, page.style.separator);
  return (
    <div
      role="separator"
      aria-label={t(`page.separator.${style}`)}
      data-block-kind="divider"
      data-style={style}
      className="page-divider"
    >
      <DividerArt style={style} />
    </div>
  );
}

export function DividerArt({ style }: { style: Separator }) {
  const id = useId().replace(/:/g, '');
  switch (style) {
    case 'line':
      return <span className="page-divider-line" />;
    case 'dots':
      return (
        <span className="page-divider-dots" aria-hidden>
          <i />
          <i />
          <i />
        </span>
      );
    case 'wave':
      return (
        <svg className="page-divider-wave" height="12" width="100%" aria-hidden>
          <defs>
            <pattern
              id={`wave-${id}`}
              width="28"
              height="12"
              patternUnits="userSpaceOnUse"
              x="0"
              y="0"
            >
              <path
                d="M0 6 C 4.7 0.5, 9.3 0.5, 14 6 S 23.3 11.5, 28 6"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </pattern>
            <linearGradient id={`fade-${id}`} x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="white" stopOpacity="0" />
              <stop offset="0.18" stopColor="white" stopOpacity="1" />
              <stop offset="0.82" stopColor="white" stopOpacity="1" />
              <stop offset="1" stopColor="white" stopOpacity="0" />
            </linearGradient>
            <mask id={`mask-${id}`}>
              <rect width="100%" height="12" fill={`url(#fade-${id})`} />
            </mask>
          </defs>
          <rect width="100%" height="12" fill={`url(#wave-${id})`} mask={`url(#mask-${id})`} />
        </svg>
      );
    case 'ornament':
      return (
        <span className="page-divider-ornament" aria-hidden>
          <span />
          <svg viewBox="0 0 24 24" className="size-4">
            <path
              d="M12 2.5c.9 3.7 2.6 5.9 6.8 7.2-4.2 1.3-5.9 3.5-6.8 7.2-.9-3.7-2.6-5.9-6.8-7.2 4.2-1.3 5.9-3.5 6.8-7.2Z"
              fill="currentColor"
            />
            <circle cx="12" cy="20.5" r="1.2" fill="currentColor" />
          </svg>
          <span />
        </span>
      );
    case 'space':
      return <span className="page-divider-space" />;
  }
}
