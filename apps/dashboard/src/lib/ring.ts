/**
 * The browser shows the ring also where a click led, once something was typed before it. Here only the keys
 * that move the focus bring it (`globals.css`).
 */
const MOVES = /^(Tab|Arrow(Up|Down|Left|Right)|Home|End|Page(Up|Down))$/;

export function followFocus() {
  const root = document.documentElement;
  const clicked = () => root.toggleAttribute('data-clicked', true);
  const moved = (e: KeyboardEvent) => MOVES.test(e.key) && root.removeAttribute('data-clicked');
  addEventListener('pointerdown', clicked, true);
  addEventListener('keydown', moved, true);
  return () => {
    removeEventListener('pointerdown', clicked, true);
    removeEventListener('keydown', moved, true);
  };
}
