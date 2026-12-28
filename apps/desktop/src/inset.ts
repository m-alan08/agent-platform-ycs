/**
 * The Mac's window without a bar of its own: the page goes up to the top, and the three buttons stand
 * on it. This much of the top belongs to them, and to the hand that moves the window.
 */
export const BAR = 28;

/**
 * What the app adds to every page. What can be pressed is still pressed there. A page that does not
 * know about this window (an older server, "No connection") goes down by as much.
 */
export const INSET_CSS = `
html[data-window=inset]::before {
  content: '';
  position: fixed;
  inset: 0 0 auto 0;
  height: ${BAR}px;
  pointer-events: none;
  -webkit-app-region: drag;
}
html[data-window=inset] :is(a, button, input, textarea, select, summary, label, [role=button], [role=menuitem], [role=tab], [role=option], dialog, [role=dialog], [role=menu]) {
  -webkit-app-region: no-drag;
}
html[data-window=inset] aside[role=dialog]::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: ${BAR}px;
  pointer-events: none;
  -webkit-app-region: drag;
}
html[data-window=inset]:not(:has(meta[name=agentycs-window])) body {
  box-sizing: border-box;
  padding-top: ${BAR}px;
}
html[data-window=inset]:not(:has(meta[name=agentycs-window])) .h-dvh {
  height: calc(100dvh - ${BAR}px);
}
html[data-window=inset]:not(:has(meta[name=agentycs-window])) .min-h-dvh {
  min-height: calc(100dvh - ${BAR}px);
}
`;
