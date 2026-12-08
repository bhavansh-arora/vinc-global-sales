'use strict';
// Small HTML charts for the admin dashboard. One series each, drawn in --teal (validated for
// contrast on both themes), 24px-max bars with 4px rounded data ends, hairline grid, a
// hover/focus tooltip (public/js/app.js) and a table view, so nothing depends on hover.
const { esc } = require('./web');
const { num } = require('./util');

function niceMax(v) {
  if (v <= 5) return 5;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const compact = (n) => (n >= 10000 ? `${Math.round(n / 1000)}K` : num(n));

/** Columns over time: [{ label, short, value }]. Every Nth x label is shown to avoid collisions. */
function columns(data, { title, unit = '', every = 5, height = 200 } = {}) {
  const max = niceMax(Math.max(0, ...data.map((d) => d.value)));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  const bars = data.map((d, i) => {
    const h = max ? (d.value / max) * 100 : 0;
    const tip = `${d.label}: ${num(d.value)}${unit ? ' ' + unit : ''}`;
    return `<div class="col" tabindex="0" role="img" aria-label="${esc(tip)}" data-tip-v="${esc(num(d.value) + (unit ? ' ' + unit : ''))}" data-tip-k="${esc(d.label)}">
      <i style="height:${h.toFixed(2)}%"${d.value ? '' : ' class="zero"'}></i>
      <span class="xl">${i % every === 0 || i === data.length - 1 ? esc(d.short || d.label) : ''}</span></div>`;
  }).join('');
  return `<div class="chart cols" style="--h:${height}px">
    <div class="grid-y">${ticks.map((t) => `<div style="bottom:${(t / max) * 100}%"><span>${compact(t)}</span></div>`).join('')}</div>
    <div class="plot">${bars}</div>
  </div>${table(data, title, unit)}`;
}

/** Horizontal bars for categories: [{ label, value, href? }], value printed at the bar tip. */
function bars(data, { title, unit = '', empty = 'Nothing yet.' } = {}) {
  if (!data.length) return `<p class="empty">${esc(empty)}</p>`;
  const max = Math.max(1, ...data.map((d) => d.value));
  const rows = data.map((d) => {
    const w = (d.value / max) * 100;
    const label = d.href ? `<a href="${esc(d.href)}">${esc(d.label)}</a>` : esc(d.label);
    return `<div class="hb-row" tabindex="0" data-tip-k="${esc(d.label)}" data-tip-v="${esc(num(d.value) + (unit ? ' ' + unit : ''))}">
      <span class="hb-l">${label}</span>
      <span class="hb-track"><i style="width:${w.toFixed(2)}%"${d.value ? '' : ' class="zero"'}></i><b>${num(d.value)}</b></span></div>`;
  }).join('');
  return `<div class="chart hbars">${rows}</div>${table(data, title, unit)}`;
}

function table(data, title, unit) {
  return `<details class="chart-table"><summary>Show as table</summary><div class="table-wrap"><table class="t"><thead><tr><th>${esc(title || 'Item')}</th><th class="num">${esc(unit || 'Value')}</th></tr></thead><tbody>
    ${data.map((d) => `<tr><td>${esc(d.label)}</td><td class="num">${num(d.value)}</td></tr>`).join('')}</tbody></table></div></details>`;
}

module.exports = { columns, bars };
