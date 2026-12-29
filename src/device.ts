/** A phone or tablet with nothing but a touch screen. The game needs a keyboard, so it is not loaded there. */
export function isPhone(): boolean {
  if (!navigator.maxTouchPoints || !matchMedia('(pointer: coarse)').matches) return false;
  // Phones with a pen also claim a fine pointer; their size gives them away
  return !matchMedia('(any-pointer: fine)').matches || Math.min(screen.width, screen.height) < 600;
}
