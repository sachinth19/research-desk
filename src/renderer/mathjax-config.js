// MathJax settings: render LaTeX to self-contained SVG, offline, no right-click menu,
// and no hidden duplicate copy of each equation.
window.MathJax = {
  startup: { typeset: false },
  options: { enableMenu: false, enableAssistiveMml: false, menuOptions: { settings: { assistiveMml: false } } },
  svg: { fontCache: 'none' },
  tex: { inlineMath: [], displayMath: [] },
};
