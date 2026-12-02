// A Display panel slider (07 §4.4): its value shows in a bubble over the thumb while it is
// dragged or has the keyboard. Changes show as they happen; the value is kept when let go.
import { Slider as S } from 'radix-ui';
import { useState } from 'react';
import { t } from '@/messages/t';

export function ValueSlider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange(v: number): void;
  onCommit(v: number): void;
}) {
  const [active, setActive] = useState(false);
  return (
    <S.Root
      className="value-slider"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={[value]}
      onValueChange={([v]) => onChange(v)}
      onValueCommit={([v]) => {
        setActive(false);
        onCommit(v);
      }}
      onPointerDown={() => setActive(true)}
      onPointerUp={() => setActive(false)}
    >
      <S.Track className="value-slider-track">
        <S.Range className="value-slider-range" />
      </S.Track>
      <S.Thumb
        className="value-slider-thumb"
        aria-label={label}
        data-active={active ? '' : undefined}
      >
        <span className="value-slider-bubble" aria-hidden>
          {t('display.px', { n: value })}
        </span>
      </S.Thumb>
    </S.Root>
  );
}
