// Every control presses (R-56, audit #55): a hand-rolled button takes `pressable` and scales a
// little and darkens while it is held, on the --dur-fast token. Reduced motion keeps the color
// change and drops the scale.
export const pressable =
  'transition-[transform,background-color,color,box-shadow,opacity] duration-(--dur-fast) ease-(--ease-out) active:scale-[0.97] active:bg-ink/8 motion-reduce:active:scale-100';

/** The same press without the background: for controls that carry their own color. */
export const pressableScale =
  'transition-[transform,background-color,color,box-shadow,opacity] duration-(--dur-fast) ease-(--ease-out) active:scale-[0.97] motion-reduce:active:scale-100';
