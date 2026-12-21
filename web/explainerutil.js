'use strict';
// explainerutil.js: pure helpers of the explainer (explainer.js): a ```flow block's source (JSON or a
// YAML subset) read into lanes, nodes, edges and views, and drawn as an SVG of swimlanes. Node and
// edge kinds: current (today's failure, dashed red), proposal (the path in question, orange),
// unresolved (a "?"), verified (solid). No DOM, so node tests load it; the browser sees the global
// explainerutil.

const explainerutil = (() => {
  const KINDS = ['current', 'proposal', 'unresolved', 'verified'];
  const LEGEND = {
    current: "dashed red = today's failure",
    proposal: 'orange = the path in question',
    unresolved: '? = unresolved',
    verified: 'solid = verified',
  };
  const LANE_W = 190, LANE_GAP = 12, NODE_W = 168, NODE_H = 38, ROW_H = 53, HEAD_H = 26, PAD = 10;

  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const esc = s => str(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const kindOf = k => (KINDS.includes(str(k).toLowerCase()) ? str(k).toLowerCase() : 'verified');

  function scalar(s) {
    const t = s.trim();
    if (/^(["']).*\1$/.test(t)) return t.slice(1, -1);
    if (/^-?\d+(\.\d+)?$/.test(t)) return +t;
    if (t === 'true' || t === 'false') return t === 'true';
    if (t === 'null' || t === '~') return null;
    if (t.startsWith('[') || t.startsWith('{')) return inline(t);
    return t;
  }

  function splitTop(s) {
    const out = [];
    let depth = 0, quote = '', cur = '';
    for (const c of s) {
      if (quote) { cur += c; if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '[' || c === '{') depth++;
      else if (c === ']' || c === '}') depth--;
      if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur);
    return out;
  }

  function inline(t) {
    const body = t.slice(1, -1);
    if (t.startsWith('[')) return splitTop(body).map(scalar);
    const out = {};
    for (const part of splitTop(body)) {
      const i = part.indexOf(':');
      if (i > 0) out[part.slice(0, i).trim().replace(/^["']|["']$/g, '')] = scalar(part.slice(i + 1));
    }
    return out;
  }

  // yamlOf reads the YAML a flow block may hold: maps, lists ("- "), scalars and inline [..] / {..}.
  function yamlOf(src) {
    const lines = str(src).split('\n').map(l => l.replace(/\t/g, '  ').replace(/\s+#\s.*$/, '')).filter(l => l.trim() && !l.trim().startsWith('#'));
    let i = 0;
    const indent = l => l.length - l.trimStart().length;
    const KV = /^([\w-]+):(?:\s+(.*))?$/;
    function block(min) {
      if (i >= lines.length || indent(lines[i]) < min) return null;
      const ind = indent(lines[i]);
      if (/^-( |$)/.test(lines[i].trimStart())) {
        const arr = [];
        while (i < lines.length && indent(lines[i]) === ind && /^-( |$)/.test(lines[i].trimStart())) {
          const rest = lines[i].trimStart().slice(1).trim();
          if (!rest) { i++; arr.push(block(ind + 1)); continue; }
          if (KV.test(rest) && !rest.startsWith('{')) { lines[i] = ' '.repeat(ind + 2) + rest; arr.push(block(ind + 2)); continue; }
          arr.push(scalar(rest));
          i++;
        }
        return arr;
      }
      const obj = {};
      while (i < lines.length && indent(lines[i]) === ind) {
        const m = KV.exec(lines[i].trim());
        if (!m) throw new Error(`"${lines[i].trim()}" is no key: value`);
        i++;
        obj[m[1]] = m[2] != null && m[2] !== '' ? scalar(m[2]) : block(ind + 1);
      }
      return obj;
    }
    return block(0);
  }

  // parseFlow reads a flow block's source: {ok, flow: {lanes, nodes, edges, views}, error}.
  function parseFlow(src) {
    const s = str(src).trim();
    let raw;
    try { raw = s.startsWith('{') ? JSON.parse(s) : yamlOf(s); } catch (e) { return { ok: false, flow: null, error: e.message }; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, flow: null, error: 'a flow is a map of lanes, nodes and edges' };
    const lanes = list(raw.lanes).map((l, k) => (l && typeof l === 'object' ? { id: str(l.id || `lane${k + 1}`), label: str(l.label || l.id) } : { id: str(l), label: str(l) }));
    const laneIds = new Set(lanes.map(l => l.id)), rows = new Map();
    const nodes = list(raw.nodes).filter(n => n && n.id != null).map(n => {
      const lane = laneIds.has(str(n.lane)) ? str(n.lane) : (lanes[0] || { id: '' }).id;
      const row = n.row != null && n.row !== '' && Number.isFinite(+n.row) ? +n.row : (rows.get(lane) || 0);
      rows.set(lane, Math.max(rows.get(lane) || 0, row + 1));
      return { id: str(n.id), lane, label: str(n.label || n.id), sub: str(n.sub), kind: kindOf(n.kind), row };
    });
    if (!lanes.length && nodes.length) lanes.push({ id: '', label: '' });
    const kindById = new Map(nodes.map(n => [n.id, n.kind]));
    const edges = list(raw.edges).filter(e => e && kindById.has(str(e.from)) && kindById.has(str(e.to)))
      .map(e => ({ from: str(e.from), to: str(e.to), kind: e.kind ? kindOf(e.kind) : kindById.get(str(e.from)), label: str(e.label) }));
    const views = list(raw.views).filter(v => v && v.id != null).map(v => ({ id: str(v.id), label: str(v.label || v.id), nodes: list(v.nodes).map(str), default: !!v.default }));
    return { ok: true, flow: { lanes, nodes, edges, views }, error: '' };
  }

  // viewOf is the view to draw: the one named, else the one marked default, else the first; null for none.
  function viewOf(flow, id = '') {
    const vs = list(flow && flow.views);
    return vs.find(v => v.id === id) || vs.find(v => v.default) || vs[0] || null;
  }

  // legendOf lists the kinds a flow uses, in KINDS order: [{kind, text}].
  function legendOf(flow) {
    const used = new Set([...list(flow && flow.nodes).map(n => n.kind), ...list(flow && flow.edges).map(e => e.kind)]);
    return KINDS.filter(k => used.has(k)).map(k => ({ kind: k, text: LEGEND[k] }));
  }

  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  function edgeGeometry(a, b) {
    if (Math.abs(a.x - b.x) < 1) {
      const down = b.y >= a.y, p1 = [a.x + NODE_W / 2, down ? a.y + NODE_H : a.y], p2 = [b.x + NODE_W / 2, down ? b.y : b.y + NODE_H];
      return { p1, p2, d: `M${p1[0]} ${p1[1]}L${p2[0]} ${p2[1]}` };
    }
    const right = b.x > a.x, p1 = [right ? a.x + NODE_W : a.x, a.y + NODE_H / 2], p2 = [right ? b.x : b.x + NODE_W, b.y + NODE_H / 2];
    const mx = (p1[0] + p2[0]) / 2;
    return { p1, p2, d: p1[1] === p2[1] ? `M${p1[0]} ${p1[1]}L${p2[0]} ${p2[1]}` : `M${p1[0]} ${p1[1]}H${mx}V${p2[1]}H${p2[0]}` };
  }

  // flowSVG draws a flow as swimlanes, lanes side by side, each node a box in its lane's column at its
  // row; a view dims what it leaves out.
  function flowSVG(flow, { view = '' } = {}) {
    const f = flow || { lanes: [], nodes: [], edges: [] };
    const v = viewOf(f, view), shown = v && v.nodes.length ? new Set(v.nodes) : null;
    const laneX = new Map(f.lanes.map((l, k) => [l.id, PAD + k * (LANE_W + LANE_GAP)]));
    const rowsN = Math.max(1, ...f.nodes.map(n => n.row + 1));
    const W = PAD * 2 + Math.max(1, f.lanes.length) * (LANE_W + LANE_GAP) - LANE_GAP, H = PAD * 2 + HEAD_H + rowsN * ROW_H;
    const at = new Map(f.nodes.map(n => [n.id, { x: (laneX.get(n.lane) || PAD) + (LANE_W - NODE_W) / 2, y: PAD + HEAD_H + n.row * ROW_H + (ROW_H - NODE_H) / 2 }]));
    const dim = on => (on ? ' data-dim=""' : '');
    let out = `<svg class="fx-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Flow">`;
    for (const l of f.lanes) {
      const x = laneX.get(l.id);
      out += `<g class="fx-lane"><rect x="${x}" y="${PAD}" width="${LANE_W}" height="${H - PAD * 2}" rx="8"/><text x="${x + 10}" y="${PAD + 17}">${esc(l.label)}</text></g>`;
    }
    for (const e of f.edges) {
      const { p1, p2, d } = edgeGeometry(at.get(e.from), at.get(e.to)), mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
      const dots = e.kind === 'proposal' ? `<circle cx="${p1[0]}" cy="${p1[1]}" r="3"/><circle cx="${p2[0]}" cy="${p2[1]}" r="3"/>` : e.kind === 'verified' ? `<circle cx="${mid[0]}" cy="${mid[1]}" r="3"/>` : '';
      out += `<g class="fx-edge" data-kind="${e.kind}"${dim(shown && !(shown.has(e.from) && shown.has(e.to)))}><path d="${d}"/>${dots}` +
        `${e.label ? `<text x="${mid[0]}" y="${mid[1] - 5}">${esc(e.label)}</text>` : ''}</g>`;
    }
    for (const n of f.nodes) {
      const p = at.get(n.id), q = n.kind === 'unresolved' ? `<text class="fx-q" x="${p.x + NODE_W - 14}" y="${p.y + 16}">?</text>` : '';
      out += `<g class="fx-node" data-kind="${n.kind}" data-id="${esc(n.id)}"${dim(shown && !shown.has(n.id))}><title>${esc(n.label)}${n.sub ? ' · ' + esc(n.sub) : ''}</title>` +
        `<rect x="${p.x}" y="${p.y}" width="${NODE_W}" height="${NODE_H}" rx="6"/>` +
        `<text class="fx-label" x="${p.x + 11}" y="${p.y + (n.sub ? 16 : 23)}">${esc(clip(n.label, 26))}</text>` +
        (n.sub ? `<text class="fx-sub" x="${p.x + 11}" y="${p.y + 30}">${esc(clip(n.sub, 32))}</text>` : '') + `${q}</g>`;
    }
    return out + '</svg>';
  }

  // chipsHTML is a flow's view chips, the one shown pressed; '' without views.
  function chipsHTML(flow, view = '') {
    const vs = list(flow && flow.views), cur = viewOf(flow, view);
    if (!vs.length) return '';
    return `<div class="fx-chips" role="group" aria-label="Views">${vs.map(v => `<button class="fx-chip" data-fx-view="${esc(v.id)}" aria-pressed="${!!cur && cur.id === v.id}">${esc(v.label)}</button>`).join('')}</div>`;
  }

  function legendHTML(flow) {
    const l = legendOf(flow);
    return l.length ? `<div class="fx-legend">${l.map(x => `<span data-kind="${x.kind}"><i></i>${esc(x.text)}</span>`).join('')}</div>` : '';
  }

  // flowHTML is a flow block drawn: chips, the SVG and a legend; its source shown with the error when
  // it does not read.
  function flowHTML(src, { view = '', chips = true, legend = true } = {}) {
    const r = parseFlow(src);
    if (!r.ok) return `<div class="fx-flow fx-bad"><div class="fx-err">This flow does not read: ${esc(r.error)}</div><pre>${esc(src)}</pre></div>`;
    const v = viewOf(r.flow, view);
    return `<div class="fx-flow" data-fx-cur="${esc(v ? v.id : '')}">${chips ? chipsHTML(r.flow, view) : ''}<div class="fx-canvas">${flowSVG(r.flow, { view })}</div>${legend ? legendHTML(r.flow) : ''}</div>`;
  }

  return { KINDS, LEGEND, yamlOf, parseFlow, viewOf, legendOf, flowSVG, chipsHTML, legendHTML, flowHTML };
})();

if (typeof module !== 'undefined') module.exports = explainerutil;
