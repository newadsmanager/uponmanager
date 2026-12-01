/**
 * charts.js — small dependency-free SVG charts (no external libraries, CSP-safe).
 *
 * Rules followed (data-viz method):
 *  • one y-axis per chart — two measures = two charts, never a dual axis
 *  • 2px lines, ≥8px end dot with a 2px surface ring, hairline recessive grid
 *  • bars ≤ 24px thick, 4px rounded data-end, square at the baseline, 2px gaps
 *  • crosshair + tooltip on hover AND keyboard (← →), values lead, labels follow
 *  • every chart has a table view; labels go in via textContent (untrusted data)
 *  • colours come from CSS variables (--series-1, --chart-grid …) so dark mode is selected, not flipped
 *  • time runs left → right in both languages (charts are rendered dir="ltr")
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(name, attrs = {}, parent) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (parent) parent.appendChild(node);
  return node;
}

/** "Nice" axis maximum and tick step (1, 2, 2.5, 5 × 10^n). */
function niceScale(max, ticks = 4) {
  if (!(max > 0)) return { max: 1, step: 0.25 };
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  return { max: step * Math.ceil(max / step), step };
}

function makeTooltip(host) {
  const tip = document.createElement('div');
  tip.className = 'chart-tooltip';
  tip.setAttribute('role', 'status');
  tip.hidden = true;
  host.appendChild(tip);
  return {
    show(x, y, value, label) {
      tip.replaceChildren();
      const v = document.createElement('strong');
      v.textContent = value;
      const l = document.createElement('span');
      l.textContent = label;
      tip.append(v, l);
      tip.hidden = false;
      const w = host.clientWidth;
      const tw = tip.offsetWidth;
      tip.style.left = `${Math.min(Math.max(0, x - tw / 2), Math.max(0, w - tw))}px`;
      tip.style.top = `${Math.max(0, y - tip.offsetHeight - 12)}px`;
    },
    hide() { tip.hidden = true; },
  };
}

function observeWidth(host, render) {
  let last = 0;
  const ro = new ResizeObserver(() => {
    const w = Math.round(host.clientWidth);
    if (w && w !== last) { last = w; render(w); }
  });
  ro.observe(host);
  return () => ro.disconnect();
}

/**
 * Single-series line chart.
 * opts: { points: [{ x: 'YYYY-MM-DD', y: number }], formatY, formatX, title, height }
 */
export function lineChart(host, { points, formatY = String, formatX = String, title = '', height = 220 }) {
  host.classList.add('chart');
  host.setAttribute('dir', 'ltr');
  host.replaceChildren();
  const tooltip = makeTooltip(host);

  return observeWidth(host, (width) => {
    host.querySelector('svg')?.remove();
    const pad = { top: 12, right: 16, bottom: 28, left: 56 };
    const iw = Math.max(10, width - pad.left - pad.right);
    const ih = height - pad.top - pad.bottom;
    const { max, step } = niceScale(Math.max(0, ...points.map((p) => p.y)));
    const xAt = (i) => pad.left + (points.length <= 1 ? iw / 2 : (i / (points.length - 1)) * iw);
    const yAt = (v) => pad.top + ih - (v / max) * ih;

    const svg = el('svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': title, tabindex: 0, class: 'chart-svg' });
    host.prepend(svg);

    // Grid + y labels (hairline, recessive)
    for (let v = 0; v <= max + 1e-9; v += step) {
      el('line', { x1: pad.left, x2: pad.left + iw, y1: yAt(v), y2: yAt(v), class: v === 0 ? 'chart-baseline' : 'chart-grid' }, svg);
      const t = el('text', { x: pad.left - 8, y: yAt(v) + 4, 'text-anchor': 'end', class: 'chart-label' }, svg);
      t.textContent = formatY(v);
    }
    // X labels: as many as fit (estimated from label length), the last one never crowded
    const labels = points.map((p) => formatX(p.x));
    const longest = Math.max(1, ...labels.map((l) => l.length));
    const fit = Math.max(2, Math.min(6, Math.floor(iw / (longest * 6.5 + 24))));
    const every = Math.max(1, Math.ceil(points.length / fit));
    const shown = [];
    for (let i = 0; i < points.length; i += every) shown.push(i);
    const lastIdx = points.length - 1;
    if (shown.length && lastIdx - shown[shown.length - 1] < every * 0.75) shown.pop();
    if (lastIdx > 0 || !shown.length) shown.push(lastIdx);
    for (const i of shown) {
      const t = el('text', { x: xAt(i), y: height - 8, 'text-anchor': i === 0 ? 'start' : i === lastIdx ? 'end' : 'middle', class: 'chart-label' }, svg);
      t.textContent = labels[i];
    }

    if (!points.length) return;
    const d = points.map((p, i) => `${i ? 'L' : 'M'}${xAt(i).toFixed(1)},${yAt(p.y).toFixed(1)}`).join('');
    el('path', { d, class: 'chart-line' }, svg);
    const lastI = points.length - 1;
    el('circle', { cx: xAt(lastI), cy: yAt(points[lastI].y), r: 4, class: 'chart-dot' }, svg);

    // Crosshair + tooltip (pointer + keyboard)
    const cross = el('line', { y1: pad.top, y2: pad.top + ih, class: 'chart-crosshair', visibility: 'hidden' }, svg);
    const focusDot = el('circle', { r: 4, class: 'chart-dot', visibility: 'hidden' }, svg);
    let active = -1;
    const showAt = (i) => {
      active = Math.max(0, Math.min(lastI, i));
      const p = points[active];
      const x = xAt(active);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
      focusDot.setAttribute('cx', x); focusDot.setAttribute('cy', yAt(p.y)); focusDot.setAttribute('visibility', 'visible');
      tooltip.show(x, yAt(p.y), formatY(p.y), formatX(p.x));
    };
    const hide = () => { cross.setAttribute('visibility', 'hidden'); focusDot.setAttribute('visibility', 'hidden'); tooltip.hide(); };
    const hit = el('rect', { x: pad.left, y: pad.top, width: iw, height: ih, fill: 'transparent' }, svg);
    hit.addEventListener('pointermove', (e) => {
      const rect = svg.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * width;
      showAt(Math.round(((x - pad.left) / iw) * lastI));
    });
    hit.addEventListener('pointerleave', hide);
    svg.addEventListener('focus', () => showAt(active < 0 ? lastI : active));
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); showAt(active - 1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); showAt(active + 1); }
    });
  });
}

/**
 * Horizontal bar chart (one measure), direct value labels outside the bar end.
 * opts: { items: [{ label, value }], formatValue, title }
 */
export function barChart(host, { items, formatValue = String, title = '' }) {
  host.classList.add('chart');
  host.setAttribute('dir', 'ltr');
  host.replaceChildren();
  const tooltip = makeTooltip(host);

  return observeWidth(host, (width) => {
    host.querySelector('svg')?.remove();
    const band = 36;
    const thick = 20; // ≤ 24px
    const labelW = Math.min(180, Math.round(width * 0.35));
    const valueW = 80;
    const height = Math.max(band, items.length * band) + 8;
    const iw = Math.max(10, width - labelW - valueW - 8);
    const max = Math.max(0, ...items.map((i) => i.value)) || 1;

    const svg = el('svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': title, class: 'chart-svg' });
    host.prepend(svg);
    el('line', { x1: labelW, x2: labelW, y1: 0, y2: height - 8, class: 'chart-baseline' }, svg);

    items.forEach((it, i) => {
      const y = i * band + (band - thick) / 2;
      const w = Math.max(2, (it.value / max) * iw);
      const name = el('text', { x: labelW - 8, y: y + thick / 2 + 4, 'text-anchor': 'end', class: 'chart-label chart-label-strong' }, svg);
      name.textContent = it.label.length > 26 ? `${it.label.slice(0, 25)}…` : it.label;
      // 4px rounded data-end, square at the baseline
      const r = Math.min(4, w / 2);
      const path = `M${labelW},${y} H${labelW + w - r} Q${labelW + w},${y} ${labelW + w},${y + r} V${y + thick - r} Q${labelW + w},${y + thick} ${labelW + w - r},${y + thick} H${labelW} Z`;
      const bar = el('path', { d: path, class: 'chart-bar', tabindex: 0 }, svg);
      const value = el('text', { x: labelW + w + 6, y: y + thick / 2 + 4, class: 'chart-label' }, svg);
      value.textContent = formatValue(it.value);
      const hitArea = el('rect', { x: 0, y: i * band, width, height: band, fill: 'transparent' }, svg);
      const show = () => { bar.classList.add('is-hover'); tooltip.show(labelW + w / 2, y, formatValue(it.value), it.label); };
      const hide = () => { bar.classList.remove('is-hover'); tooltip.hide(); };
      hitArea.addEventListener('pointerenter', show);
      hitArea.addEventListener('pointerleave', hide);
      bar.addEventListener('focus', show);
      bar.addEventListener('blur', hide);
    });
  });
}

/** Accessible table alternative for any chart. columns: [{ label, value: (row) => string }] */
export function tableView(rows, columns) {
  const table = document.createElement('table');
  table.className = 'table';
  const head = table.createTHead().insertRow();
  for (const c of columns) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = c.label;
    head.appendChild(th);
  }
  const body = table.createTBody();
  for (const r of rows) {
    const tr = body.insertRow();
    for (const c of columns) tr.insertCell().textContent = c.value(r);
  }
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';
  wrap.appendChild(table);
  return wrap;
}
