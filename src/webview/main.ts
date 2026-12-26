import type { Change, EdgeDiff, ElementDiff, LayoutNode, ViewModel } from '../core/model';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const host = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : undefined;

const SETTINGS = '$settings';
const SVG_NS = 'http://www.w3.org/2000/svg';
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2;
/** Below this zoom, node text is too small to read, so the first view focuses on a change instead of fitting everything. */
const READABLE_ZOOM = 0.5;

type Child = Node | string | false | null | undefined;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') el.className = value;
    else el.setAttribute(key, value);
  }
  el.append(...(children.filter((c) => c !== false && c !== null && c !== undefined) as (Node | string)[]));
  return el;
}

function svg(tag: string, attrs: Record<string, string | number> = {}): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

// ── Icons: one glyph per element type, drawn on a 16×16 grid ──────────────
const ICONS: Record<string, string> = {
  start: 'M5.5 3.5v9l7-4.5z',
  decisions: 'M8 2l6 6-6 6-6-6z',
  assignments: 'M4 6h8M4 10h8',
  recordLookups: 'M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM10 10l3.5 3.5',
  recordCreates: 'M8 3v10M3 8h10',
  recordUpdates: 'M3 13l1-3 7-7 2 2-7 7z',
  recordDeletes: 'M4 4l8 8M12 4l-8 8',
  recordRollbacks: 'M4 7h6a3 3 0 0 1 0 6H7M4 7l3-3M4 7l3 3',
  screens: 'M2.5 3.5h11v8h-11zM6 14h4',
  actionCalls: 'M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z',
  apexPluginCalls: 'M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z',
  loops: 'M12.5 8a4.5 4.5 0 1 1-1.3-3.2M12.5 2.5v3h-3',
  subflows: 'M3 3h4v4H3zM9 9h4v4H9zM7 5h4v4',
  waits: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 5v3.5l2 1.5',
  customErrors: 'M8 2l6.5 11.5h-13zM8 6.5v3.5M8 12v.2',
  collectionProcessors: 'M2.5 3.5h11l-4.5 5v4l-2 1v-5z',
  transforms: 'M3 5h10l-2.5-2.5M13 11H3l2.5 2.5',
};
const DEFAULT_ICON = 'M8 3a5 5 0 1 0 0 10A5 5 0 0 0 8 3z';

function icon(type: string): SVGElement {
  const el = svg('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' });
  el.append(svg('path', { d: ICONS[type] ?? DEFAULT_ICON }));
  return el;
}

// ── State ─────────────────────────────────────────────────────────────────
let model: ViewModel | undefined;
let selected: string | undefined;
let hasFitted = false;
const view = { x: 0, y: 0, k: 1 };

let canvas: HTMLElement | undefined;
let stage: HTMLElement | undefined;
let sidebar: HTMLElement | undefined;
let position: HTMLElement | undefined;
const nodeEls = new Map<string, HTMLElement>();
const byKey = new Map<string, ElementDiff>();
const placed = new Map<string, LayoutNode>();
/** Changed canvas elements, top to bottom: the order "Next change" walks through. */
let changedNodes: ElementDiff[] = [];

const app = document.getElementById('app')!;

function statusWord(el: ElementDiff): string {
  if (el.status === 'added') return 'Added';
  if (el.status === 'removed') return 'Removed';
  if (el.status === 'modified') return el.connectionOnly ? 'Rewired' : 'Changed';
  return 'Unchanged';
}

function badge(el: ElementDiff): HTMLElement | false {
  return el.status !== 'unchanged' && h('span', { class: `badge ${el.status}` }, statusWord(el));
}

// ── Text diff: highlights the words that differ between two values ────────
function highlight(before: string, after: string): [Child[], Child[]] {
  const a = before.match(/\s+|\w+|[^\w\s]/g) ?? [];
  const b = after.match(/\s+|\w+|[^\w\s]/g) ?? [];
  if (a.length * b.length > 250_000 || a.length < 4 || b.length < 4) return [[before], [after]];

  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  // If little is shared, marking nearly everything would only add noise.
  if (lcs[0][0] < Math.min(a.length, b.length) * 0.4) return [[before], [after]];

  const outA: Child[] = [];
  const outB: Child[] = [];
  const emit = (out: Child[], text: string, changed: boolean) => {
    const last = out[out.length - 1];
    if (changed && last instanceof HTMLElement) last.append(text);
    else if (changed) out.push(h('mark', {}, text));
    else if (typeof last === 'string') out[out.length - 1] = last + text;
    else out.push(text);
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      emit(outA, a[i++], false);
      emit(outB, b[j++], false);
    } else if (j >= b.length || (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1])) emit(outA, a[i++], true);
    else emit(outB, b[j++], true);
  }
  return [outA, outB];
}

function changeRow(change: Change, plain = false): HTMLElement {
  const row = h('div', { class: 'change' }, h('div', { class: 'path' }, change.path));
  if (plain) {
    row.append(h('div', { class: 'val plain' }, h('span', {}, change.after ?? change.before ?? '')));
    return row;
  }
  const [before, after] =
    change.before !== undefined && change.after !== undefined ? highlight(change.before, change.after) : [[change.before], [change.after]];
  if (change.before !== undefined) row.append(h('div', { class: 'val before' }, h('span', { class: 'sign' }, '−'), h('span', {}, ...before)));
  if (change.after !== undefined) row.append(h('div', { class: 'val after' }, h('span', { class: 'sign' }, '+'), h('span', {}, ...after)));
  return row;
}

// ── Pan and zoom ──────────────────────────────────────────────────────────
function applyView(animate = false): void {
  if (!stage) return;
  stage.classList.toggle('animate', animate);
  stage.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
}

function zoomAt(cx: number, cy: number, factor: number): void {
  const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.k * factor));
  view.x = cx - (cx - view.x) * (k / view.k);
  view.y = cy - (cy - view.y) * (k / view.k);
  view.k = k;
  applyView();
}

function zoomCentre(factor: number): void {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  zoomAt(rect.width / 2, rect.height / 2, factor);
}

function fit(animate = false): void {
  if (!canvas || !model?.layout) return;
  const rect = canvas.getBoundingClientRect();
  const { width, height } = model.layout;
  if (!width || !height || !rect.width || !rect.height) return;
  view.k = Math.max(MIN_ZOOM, Math.min(1, (rect.width - 32) / width, (rect.height - 32) / height));
  view.x = (rect.width - width * view.k) / 2;
  view.y = Math.max(16, (rect.height - height * view.k) / 2);
  applyView(animate);
}

function centreOn(key: string, animate = true): void {
  const node = placed.get(key);
  if (!canvas || !node) return;
  const rect = canvas.getBoundingClientRect();
  view.x = rect.width / 2 - (node.x + node.width / 2) * view.k;
  view.y = rect.height / 2 - (node.y + node.height / 2) * view.k;
  applyView(animate);
}

// ── Selection ─────────────────────────────────────────────────────────────
function select(key: string | undefined, centre = false): void {
  selected = key;
  for (const [k, el] of nodeEls) el.classList.toggle('selected', k === key);
  if (key && centre) centreOn(key);
  renderSidebar();
  updatePosition();
}

function step(direction: 1 | -1): void {
  if (changedNodes.length === 0) return;
  const current = changedNodes.findIndex((n) => n.key === selected);
  const next = current < 0 ? (direction === 1 ? 0 : changedNodes.length - 1) : (current + direction + changedNodes.length) % changedNodes.length;
  select(changedNodes[next].key, true);
}

function updatePosition(): void {
  if (!position) return;
  const at = changedNodes.findIndex((n) => n.key === selected);
  const total = changedNodes.length;
  position.textContent = at >= 0 ? `${at + 1} of ${total}` : `${total} on canvas`;
}

// ── Canvas ────────────────────────────────────────────────────────────────
function edgePath(points: { x: number; y: number }[]): string {
  let d = `M${points[0].x},${points[0].y}`;
  if (points.length < 3) return d + points.slice(1).map((p) => `L${p.x},${p.y}`).join('');
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const next = points[i + 1];
    const isLast = i === points.length - 2;
    d += `Q${p.x},${p.y} ${isLast ? next.x : (p.x + next.x) / 2},${isLast ? next.y : (p.y + next.y) / 2}`;
  }
  return d;
}

function buildCanvas(): HTMLElement {
  const { diff, layout } = model!;
  const area = h('div', { class: 'canvas' });
  const sheet = h('div', { class: 'stage' });
  sheet.style.width = `${layout!.width}px`;
  sheet.style.height = `${layout!.height}px`;

  const edges = svg('svg', { class: 'edges', width: layout!.width, height: layout!.height });
  const defs = svg('defs');
  for (const status of ['unchanged', 'added', 'removed']) {
    const marker = svg('marker', { id: `arrow-${status}`, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' });
    marker.append(svg('path', { d: 'M0,0.5L8,4L0,7.5z', class: `arrow ${status}` }));
    defs.append(marker);
  }
  edges.append(defs);

  const edgeInfo = new Map<string, EdgeDiff>(diff!.edges.map((e) => [e.id, e]));
  const drawOrder = { unchanged: 0, removed: 1, added: 2 };
  const laidOut = [...layout!.edges].sort((a, b) => drawOrder[edgeInfo.get(a.id)!.status] - drawOrder[edgeInfo.get(b.id)!.status]);
  const labels: HTMLElement[] = [];
  for (const edge of laidOut) {
    const info = edgeInfo.get(edge.id)!;
    edges.append(svg('path', { d: edgePath(edge.points), class: `edge ${info.status} ${info.kind === 'fault' ? 'fault' : ''}`, 'marker-end': `url(#arrow-${info.status})` }));
    if (info.label && edge.labelX !== undefined && edge.labelY !== undefined) {
      const label = h('div', { class: `edge-label ${info.status}`, title: info.label }, info.label);
      label.style.left = `${edge.labelX}px`;
      label.style.top = `${edge.labelY}px`;
      labels.push(label);
    }
  }
  sheet.append(edges, ...labels);

  nodeEls.clear();
  for (const node of layout!.nodes) {
    const el = byKey.get(node.key)!;
    const classes = ['node', el.status, el.connectionOnly ? 'rewired' : '', node.key === selected ? 'selected' : ''].join(' ');
    const button = h(
      'button',
      { class: classes, type: 'button', title: `${el.label} (${el.name})`, 'aria-label': `${el.label}, ${el.typeLabel}, ${statusWord(el)}` },
      h('span', { class: 'icon' }, icon(el.type)),
      h('span', { class: 'text' }, h('span', { class: 'name' }, el.label), h('span', { class: 'sub' }, el.subtitle)),
      badge(el),
    );
    button.style.left = `${node.x}px`;
    button.style.top = `${node.y}px`;
    button.style.width = `${node.width}px`;
    button.style.height = `${node.height}px`;
    button.addEventListener('click', () => select(node.key));
    nodeEls.set(node.key, button);
    sheet.append(button);
  }

  area.append(sheet, h('div', { class: 'hint' }, 'Drag to pan · scroll to move · Ctrl/Cmd + scroll to zoom'));

  area.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const rect = area.getBoundingClientRect();
        zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.01));
      } else {
        view.x -= e.deltaX;
        view.y -= e.deltaY;
        applyView();
      }
    },
    { passive: false },
  );

  let drag: { x: number; y: number; moved: boolean } | undefined;
  area.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.node')) return;
    drag = { x: e.clientX, y: e.clientY, moved: false };
    area.setPointerCapture(e.pointerId);
  });
  area.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    area.classList.add('dragging');
    view.x += dx;
    view.y += dy;
    drag.x = e.clientX;
    drag.y = e.clientY;
    applyView();
  });
  const endDrag = (e: PointerEvent) => {
    if (!drag) return;
    // A click on empty canvas, without dragging, clears the selection.
    if (!drag.moved && e.type === 'pointerup') select(undefined);
    drag = undefined;
    area.classList.remove('dragging');
  };
  area.addEventListener('pointerup', endDrag);
  area.addEventListener('pointercancel', endDrag);

  canvas = area;
  stage = sheet;
  return area;
}

// ── Sidebar ───────────────────────────────────────────────────────────────
function preview(change: Change): HTMLElement {
  const text =
    change.before === undefined ? `added ${change.after}` : change.after === undefined ? `removed ${change.before}` : `${change.before} → ${change.after}`;
  return h('li', {}, h('b', {}, `${change.path}: `), text);
}

function listItem(el: ElementDiff): HTMLElement {
  const item = h(
    'button',
    { class: `item ${el.status}`, type: 'button' },
    h('span', { class: 'head' }, h('span', { class: 'name' }, el.label), badge(el)),
    h('span', { class: 'sub' }, el.subtitle),
  );
  if (el.changes.length > 0) {
    const shown = el.changes.slice(0, 3);
    const list = h('ul', {}, ...shown.map(preview));
    if (el.changes.length > shown.length) list.append(h('li', {}, `and ${el.changes.length - shown.length} more`));
    item.append(list);
  }
  item.addEventListener('click', () => select(el.key, true));
  return item;
}

function renderList(): void {
  const { diff, beforeLabel, afterLabel } = model!;
  const resources = diff!.elements.filter((e) => !e.isNode && e.status !== 'unchanged');
  const total = changedNodes.length + resources.length + diff!.settings.length;

  sidebar!.append(h('h2', {}, 'Changes'));
  if (total === 0) {
    sidebar!.append(
      h('p', {}, `No differences between ${beforeLabel} and ${afterLabel}.`),
      h('p', { class: 'muted' }, 'Canvas positions, element order in the file and formatting are not compared. Select any element to see its properties.'),
    );
    return;
  }
  sidebar!.append(h('p', { class: 'muted' }, `What is different in ${afterLabel}, compared with ${beforeLabel}.`));

  if (changedNodes.length > 0) sidebar!.append(h('h3', {}, `On the canvas (${changedNodes.length})`), ...changedNodes.map(listItem));
  if (resources.length > 0) sidebar!.append(h('h3', {}, `Resources (${resources.length})`), ...resources.map(listItem));
  if (diff!.settings.length > 0) {
    const item = h('button', { class: 'item modified', type: 'button' }, h('span', { class: 'head' }, h('span', { class: 'name' }, 'Flow settings')));
    const shown = diff!.settings.slice(0, 3);
    const list = h('ul', {}, ...shown.map(preview));
    if (diff!.settings.length > shown.length) list.append(h('li', {}, `and ${diff!.settings.length - shown.length} more`));
    item.append(list);
    item.addEventListener('click', () => select(SETTINGS));
    sidebar!.append(h('h3', {}, `Flow settings (${diff!.settings.length})`), item);
  }
}

function backLink(): HTMLElement {
  const back = h('button', { class: 'link', type: 'button' }, '← All changes');
  back.addEventListener('click', () => select(undefined));
  return back;
}

function renderDetail(el: ElementDiff): void {
  sidebar!.append(
    backLink(),
    h('div', { class: 'detail-head' }, h('h2', {}, el.label), badge(el)),
    h('p', { class: 'muted' }, el.key.startsWith('$') ? el.subtitle : `${el.subtitle} · ${el.name}`),
  );

  if (host && !el.key.startsWith('$') && el.status !== 'removed') {
    const show = h('button', { class: 'link', type: 'button' }, 'Show in XML');
    show.addEventListener('click', () => host.postMessage({ type: 'reveal', name: el.name }));
    sidebar!.append(h('p', {}, show));
  }

  if (el.status === 'modified') {
    sidebar!.append(h('h3', {}, `What changed (${el.changes.length})`), ...el.changes.map((c) => changeRow(c)));
  }

  const title = el.status === 'removed' ? 'Properties before removal' : el.status === 'modified' ? 'All properties now' : 'Properties';
  const all = h('details', {}, h('summary', {}, `${title} (${el.properties.length})`), ...el.properties.map((c) => changeRow(c, true)));
  if (el.status !== 'modified') all.setAttribute('open', '');
  sidebar!.append(all);
}

function renderSidebar(): void {
  if (!sidebar || !model?.diff) return;
  sidebar.replaceChildren();
  sidebar.scrollTop = 0;
  const el = selected ? byKey.get(selected) : undefined;
  if (selected === SETTINGS) {
    sidebar.append(backLink(), h('div', { class: 'detail-head' }, h('h2', {}, 'Flow settings')), h('h3', {}, `What changed (${model.diff.settings.length})`), ...model.diff.settings.map((c) => changeRow(c)));
  } else if (el) renderDetail(el);
  else renderList();
}

// ── Page ──────────────────────────────────────────────────────────────────
function toolButton(text: string, title: string, onClick: () => void, extra = ''): HTMLButtonElement {
  const button = h('button', { class: `btn ${extra}`, type: 'button', title, 'aria-label': title }, text);
  button.addEventListener('click', onClick);
  return button;
}

/** Tells the extension what ended up on screen, so problems inside the webview are not silent. */
function report(): void {
  host?.postMessage({ type: 'rendered', nodes: nodeEls.size, changes: changedNodes.length, error: model?.error });
}

function render(): void {
  if (!model) return;
  try {
    draw();
  } catch (e) {
    app.replaceChildren(h('div', { class: 'message' }, h('h2', {}, 'Flow Diff could not draw this flow'), h('p', {}, e instanceof Error ? e.message : String(e))));
    host?.postMessage({ type: 'rendered', nodes: 0, changes: 0, error: e instanceof Error ? e.stack ?? e.message : String(e) });
    return;
  }
  report();
}

function draw(): void {
  if (!model) return;
  const { diff, layout, error, fileName, beforeLabel, afterLabel } = model;

  const versions = h('span', { class: 'versions' }, h('b', {}, beforeLabel), ' → ', h('b', {}, afterLabel));
  if (error || !diff || !layout) {
    app.replaceChildren(
      h('header', { class: 'topbar' }, h('span', { class: 'title' }, fileName), versions),
      h('div', { class: 'message' }, h('h2', {}, 'This flow could not be compared'), h('p', {}, error ?? 'Unknown error.')),
    );
    nodeEls.clear();
    changedNodes = [];
    return;
  }

  byKey.clear();
  placed.clear();
  for (const el of diff.elements) byKey.set(el.key, el);
  for (const node of layout.nodes) placed.set(node.key, node);
  changedNodes = diff.elements
    .filter((e) => e.isNode && e.status !== 'unchanged')
    .sort((a, b) => placed.get(a.key)!.y - placed.get(b.key)!.y || placed.get(a.key)!.x - placed.get(b.key)!.x);
  if (selected && selected !== SETTINGS && !byKey.has(selected)) selected = undefined;

  position = h('span', { class: 'position' });
  const previous = toolButton('‹ Previous', 'Previous change', () => step(-1));
  const next = toolButton('Next ›', 'Next change', () => step(1));
  previous.disabled = next.disabled = changedNodes.length === 0;

  const { counts } = diff;
  const topbar = h(
    'header',
    { class: 'topbar' },
    h('span', { class: 'title' }, diff.flowLabel || fileName),
    versions,
    h(
      'span',
      { class: 'counts' },
      h('span', { class: 'count added' }, `${counts.added} added`),
      h('span', { class: 'count removed' }, `${counts.removed} removed`),
      h('span', { class: 'count modified' }, `${counts.modified} changed`),
    ),
    h(
      'span',
      { class: 'tools' },
      previous,
      position,
      next,
      h('span', { class: 'gap' }),
      toolButton('−', 'Zoom out', () => zoomCentre(1 / 1.25), 'square'),
      toolButton('+', 'Zoom in', () => zoomCentre(1.25), 'square'),
      toolButton('Fit', 'Fit the whole flow in view', () => fit(true)),
    ),
  );

  sidebar = h('aside', { class: 'sidebar' });
  app.replaceChildren(topbar, h('div', { class: 'main' }, buildCanvas(), sidebar));
  renderSidebar();
  updatePosition();

  if (hasFitted) {
    applyView();
    return;
  }
  // First view: show the whole flow if that stays readable, otherwise start at the first change.
  hasFitted = true;
  fit();
  if (view.k < READABLE_ZOOM) {
    view.k = READABLE_ZOOM;
    const first = placed.get((changedNodes[0] ?? diff.elements.find((e) => e.isNode))?.key ?? '');
    if (first && canvas) {
      view.x = canvas.getBoundingClientRect().width / 2 - (first.x + first.width / 2) * view.k;
      view.y = 72 - first.y * view.k;
      applyView();
    }
  }
}

window.addEventListener('message', (event: MessageEvent) => {
  if (event.data?.type !== 'data') return;
  model = event.data.payload as ViewModel;
  render();
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && selected) select(undefined);
});

const embedded = (window as unknown as { __FLOW_DIFF_DATA__?: ViewModel }).__FLOW_DIFF_DATA__;
if (embedded) {
  // Standalone preview only: `#Element_Name` in the address opens with that element selected.
  const wanted = decodeURIComponent(location.hash.slice(1));
  if (wanted && embedded.diff?.elements.some((e) => e.key === wanted)) selected = wanted;
  model = embedded;
  render();
}
host?.postMessage({ type: 'ready' });
