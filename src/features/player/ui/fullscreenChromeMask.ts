// The rim and the controls share one glass surface, so their joins don't darken.
export function fullscreenChromeMask(width: number, height: number, toolbarLeft: number, toolbarWidth: number) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const left = Math.max(52, Math.round(toolbarLeft));
  const right = Math.min(w - 104, Math.round(toolbarLeft + toolbarWidth));
  const rim = `
    M0 0 H${w} V${h} H0 Z
    M6 48 Q6 36 18 36 H24 Q40 36 40 20 V18 Q40 6 52 6
    H${w - 104} A8 8 0 0 1 ${w - 96} 14 V21
    A15 15 0 0 0 ${w - 81} 36 H${w - 14} A8 8 0 0 1 ${w - 6} 44
    V${h - 18} Q${w - 6} ${h - 6} ${w - 18} ${h - 6}
    H18 Q6 ${h - 6} 6 ${h - 18} Z`;
  const middle = right > left
    ? `<path d="M${left - 12} 0 H${right + 12} V6 Q${right} 6 ${right} 18 V20 Q${right} 36 ${right - 16} 36 H${left + 16} Q${left} 36 ${left} 20 V18 Q${left} 6 ${left - 12} 6 Z"/>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><g fill="white"><path fill-rule="evenodd" d="${rim}"/>${middle}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
