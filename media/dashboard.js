// Dashboard page. All content is built with DOM APIs (textContent), never by
// concatenating HTML, because extension names and paths are untrusted text.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const tip = document.getElementById('tooltip');
  const SVG = 'http://www.w3.org/2000/svg';
  const MB = 1024 * 1024;
  let state = null;

  // ------------------------------------------------------------ helpers

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'onclick') node.addEventListener('click', v);
      else if (k === 'style') node.style.cssText = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) node.append(c);
    return node;
  }
  function svg(tag, attrs, text) {
    const node = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
    if (text != null) node.textContent = text;
    return node;
  }
  const send = (type, extra) => vscode.postMessage({ type, ...extra });
  const button = (label, onclick, cls) => el('button', { class: cls || '', onclick, text: label });

  function fmtBytes(n) {
    if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 1 : 2) + ' GB';
    if (n >= MB) return Math.round(n / MB) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }
  const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  function showTip(evt, title, lines) {
    tip.replaceChildren(el('b', { text: title }), ...lines.map((l) => el('div', { text: l })));
    tip.hidden = false;
    const pad = 14;
    const r = tip.getBoundingClientRect();
    let x = evt.clientX + pad;
    let y = evt.clientY + pad;
    if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - pad;
    if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - pad;
    tip.style.left = Math.max(4, x) + 'px';
    tip.style.top = Math.max(4, y) + 'px';
  }
  const hideTip = () => (tip.hidden = true);

  // Status is always an icon plus a word; colour only reinforces it.
  const SEV_WORD = { good: 'OK', warning: 'High', critical: 'Critical', info: 'Note' };
  function sevIcon(sev, size) {
    const s = size || 14;
    const g = svg('svg', { width: s, height: s, viewBox: '0 0 16 16', class: 'sev-icon', 'aria-hidden': 'true' });
    const fill = 'var(--sev)';
    if (sev === 'good') {
      g.append(svg('circle', { cx: 8, cy: 8, r: 7, fill }));
      g.append(svg('path', { d: 'M4.5 8.2l2.4 2.4 4.6-4.8', fill: 'none', stroke: '#fff', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    } else if (sev === 'warning') {
      g.append(svg('path', { d: 'M8 1.2l7.2 13H.8z', fill, 'stroke-linejoin': 'round' }));
      g.append(svg('path', { d: 'M8 6v4.2M8 12.1v.4', stroke: '#0b0b0b', 'stroke-width': 1.7, 'stroke-linecap': 'round' }));
    } else if (sev === 'critical') {
      g.append(svg('path', { d: 'M5 1h6l4 4v6l-4 4H5l-4-4V5z', fill }));
      g.append(svg('path', { d: 'M5.5 5.5l5 5M10.5 5.5l-5 5', stroke: '#fff', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
    } else {
      g.append(svg('circle', { cx: 8, cy: 8, r: 7, fill }));
      g.append(svg('path', { d: 'M8 7.2v4.3M8 4.6v.4', stroke: '#fff', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
    }
    return g;
  }
  const chip = (sev, word) => el('span', { class: 'chip sev-' + sev }, sevIcon(sev), el('span', { text: word || SEV_WORD[sev] }));

  // ------------------------------------------------------------- tiles

  function meter(share, sev, ticks) {
    const m = el('div', { class: 'meter sev-' + sev, role: 'img', 'aria-label': Math.round(share * 100) + ' percent' });
    m.append(el('div', { class: 'fill', style: 'width:' + Math.min(100, Math.max(0, share * 100)).toFixed(1) + '%' }));
    for (const t of ticks || []) m.append(el('div', { class: 'tick', style: 'left:calc(' + (t * 100).toFixed(1) + '% - 1px)' }));
    return m;
  }

  function tile(label, value, ...rest) {
    return el('div', { class: 'tile' }, el('div', { class: 'label', text: label }), el('div', { class: 'value' }, value), ...rest);
  }

  function renderTiles(s) {
    const tiles = el('div', { class: 'tiles' });
    const th = s.thresholds;

    if (s.sample) {
      const scaleMax = th.criticalMB * 1.25 * MB;
      tiles.append(
        tile(
          'VS Code memory',
          [fmtBytes(s.sample.totalBytes), ' ', chip(s.status)],
          meter(s.sample.totalBytes / scaleMax, s.status, [(th.warnMB * MB) / scaleMax, (th.criticalMB * MB) / scaleMax]),
          el('div', { class: 'meter-scale' }, el('span', { text: '0' }), el('span', { text: 'warn ' + th.warnMB.toLocaleString() + ' MB · critical ' + th.criticalMB.toLocaleString() + ' MB' })),
        ),
      );
    } else {
      tiles.append(tile('VS Code memory', '…', el('div', { class: 'foot', text: 'Measuring' })));
    }

    const used = 1 - s.sys.freeBytes / s.sys.totalBytes;
    const sysSev = used > 0.95 ? 'critical' : used > 0.9 ? 'warning' : 'good';
    tiles.append(
      tile(
        'System memory free',
        [fmtBytes(s.sys.freeBytes), ' ', chip(sysSev, sysSev === 'good' ? 'OK' : sysSev === 'warning' ? 'Low' : 'Very low')],
        meter(used, sysSev),
        el('div', { class: 'meter-scale' }, el('span', { text: Math.round(used * 100) + '% in use' }), el('span', { text: 'of ' + fmtBytes(s.sys.totalBytes) })),
      ),
    );

    tiles.append(
      tile('Processes', s.sample ? String(s.sample.count) : '…', el('div', { class: 'foot', text: 'in this VS Code instance, including terminals and language servers' })),
    );

    if (s.extensions) {
      const n = s.extensions.eager.length;
      tiles.append(
        tile(
          'Extensions installed',
          String(s.extensions.installed),
          el('div', { class: 'foot', text: s.extensions.withCode + ' run code · ' + n + ' load at every startup' }),
        ),
      );
      tiles.append(tile('Reclaimable disk', fmtBytes(s.reclaimableBytes), el('div', { class: 'foot', text: 'caches, old extension versions, stale workspace state' })));
    }
    return tiles;
  }

  // ------------------------------------------------------- ranked bars

  function rankedBars(rows, total) {
    // rows: [{ name, bytes, count, hint }]
    const max = Math.max(...rows.map((r) => r.bytes), 1);
    const wrap = el('div', { class: 'bars', role: 'table' });
    for (const r of rows) {
      const share = total ? Math.round((r.bytes / total) * 100) : null;
      const row = el(
        'div',
        { class: 'row', role: 'row', tabindex: '0' },
        el('div', { class: 'name', role: 'cell', text: r.name }),
        el('div', { class: 'track', role: 'cell' }, el('div', { class: 'bar', style: 'width:' + ((r.bytes / max) * 100).toFixed(1) + '%' })),
        el('div', { class: 'num', role: 'cell' }, fmtBytes(r.bytes), el('small', { text: r.count + (r.count === 1 ? ' proc' : ' procs') })),
      );
      const lines = [fmtBytes(r.bytes) + (share != null ? ' · ' + share + '% of VS Code' : ''), r.count + (r.count === 1 ? ' process' : ' processes')];
      if (r.hint) lines.push(r.hint);
      row.addEventListener('mousemove', (e) => showTip(e, r.name, lines));
      row.addEventListener('mouseleave', hideTip);
      row.addEventListener('focus', () => {
        const b = row.firstChild.getBoundingClientRect();
        showTip({ clientX: b.left + 20, clientY: b.bottom }, r.name, lines);
      });
      row.addEventListener('blur', hideTip);
      wrap.append(row);
    }
    return wrap;
  }

  const KIND_HINT = {
    window: 'One renderer per window, plus webviews (previews, chat panels).',
    'extension-host': 'Where extensions run. Per-extension use is only visible via "Show Running Extensions".',
    'extension-child': 'Language servers and helpers launched by extensions.',
    'file-watcher': 'Grows with the number of folders being watched.',
    terminal: 'Shells in integrated terminals and whatever they are running.',
    gpu: 'Rendering. Grows with visible editors, terminals and webviews.',
  };

  function renderGroups(s) {
    const sec = el('section', {}, el('h2', { text: 'Memory by process group' }));
    if (!s.sample) return sec.append(el('div', { class: 'empty', text: 'Measuring…' })), sec;
    sec.append(el('p', { class: 'note', text: 'Working set right now. Shared pages are counted once per process, so the true total is somewhat lower.' }));
    const rows = Object.entries(s.sample.byKind)
      .sort((a, b) => b[1].bytes - a[1].bytes)
      .map(([k, v]) => ({ name: s.kindLabels[k] || k, bytes: v.bytes, count: v.count, hint: KIND_HINT[k] }));
    sec.append(rankedBars(rows, s.sample.totalBytes));
    return sec;
  }

  function renderExtensionProcs(s) {
    const sec = el('section', {}, el('h2', { text: 'Background processes started by extensions' }));
    if (!s.sample) return sec.append(el('div', { class: 'empty', text: 'Measuring…' })), sec;
    const entries = Object.entries(s.sample.byExtension).sort((a, b) => b[1].bytes - a[1].bytes);
    const all = s.sample.byKind['extension-child'] || { count: 0, bytes: 0 };
    const rows = entries.map(([id, v]) => ({ name: id, bytes: v.bytes, count: v.count }));
    const restBytes = all.bytes - entries.reduce((n, e) => n + e[1].bytes, 0);
    const restCount = all.count - entries.reduce((n, e) => n + e[1].count, 0);
    if (restCount > 0) rows.push({ name: 'Not tied to one extension', bytes: restBytes, count: restCount, hint: 'Started by the extension host from outside any extension folder.' });
    if (!rows.length) {
      sec.append(el('div', { class: 'empty', text: 'No extension has started its own processes.' }));
    } else {
      sec.append(el('p', { class: 'note', text: 'Language servers and helpers, attributed by the folder they were launched from.' }));
      sec.append(rankedBars(rows, s.sample.totalBytes));
    }
    sec.append(
      el(
        'p',
        { class: 'sub', style: 'margin:12px 0 0' },
        'Memory used inside the shared extension host is not visible from here. ',
        button('Show Running Extensions', () => send('command', { command: 'workbench.action.showRuntimeExtensions' }), 'link'),
      ),
    );
    return sec;
  }

  // ------------------------------------------------------- trend chart

  function renderTrend(s) {
    const sec = el('section', {}, el('h2', { text: 'VS Code memory over this session' }));
    const pts = s.history;
    const every = s.monitor.enabled ? 'Sampled every ' + Math.round(s.monitor.intervalSeconds / 60) + ' min while this window is focused.' : 'Background monitoring is off; samples are taken on refresh only.';
    sec.append(el('p', { class: 'note', text: every }));
    if (pts.length < 2) {
      sec.append(el('div', { class: 'empty', text: 'The trend appears once there are two samples. ' + (pts.length ? 'First sample: ' + fmtBytes(pts[0].totalBytes) + ' at ' + fmtTime(pts[0].t) + '.' : '') }));
      return sec;
    }
    const holder = el('div', { class: 'chart' });
    sec.append(holder);

    const draw = () => {
      const W = Math.max(320, holder.clientWidth);
      const H = 190;
      const m = { l: 56, r: 70, t: 12, b: 24 };
      const iw = W - m.l - m.r;
      const ih = H - m.t - m.b;
      const warn = s.thresholds.warnMB * MB;
      const peak = Math.max(...pts.map((p) => p.totalBytes));
      const showWarn = warn <= peak * 1.6;
      const yMax = niceMax(Math.max(peak, showWarn ? warn : 0) * 1.08);
      const t0 = pts[0].t;
      const t1 = pts[pts.length - 1].t;
      const x = (t) => m.l + (t1 === t0 ? iw : ((t - t0) / (t1 - t0)) * iw);
      const y = (v) => m.t + ih - (v / yMax) * ih;

      const root = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, height: H, role: 'img', 'aria-label': 'Line chart of VS Code memory from ' + fmtTime(t0) + ' to ' + fmtTime(t1) + ', latest ' + fmtBytes(pts[pts.length - 1].totalBytes) });
      for (let i = 0; i <= 3; i++) {
        const v = (yMax / 3) * i;
        root.append(svg('line', { x1: m.l, x2: m.l + iw, y1: y(v), y2: y(v), class: i === 0 ? 'axis' : 'grid' }));
        root.append(svg('text', { x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, i === 0 ? '0' : fmtBytes(v)));
      }
      root.append(svg('text', { x: m.l, y: H - 6, 'text-anchor': 'start' }, fmtTime(t0)));
      root.append(svg('text', { x: m.l + iw, y: H - 6, 'text-anchor': 'end' }, fmtTime(t1)));
      if (showWarn) {
        root.append(svg('line', { x1: m.l, x2: m.l + iw, y1: y(warn), y2: y(warn), class: 'threshold' }));
        root.append(svg('text', { x: m.l + iw + 8, y: y(warn) + 4 }, 'warn'));
      }
      root.append(svg('path', { class: 'line', d: pts.map((p, i) => (i ? 'L' : 'M') + x(p.t).toFixed(1) + ' ' + y(p.totalBytes).toFixed(1)).join(' ') }));
      const last = pts[pts.length - 1];
      root.append(svg('circle', { class: 'dot', cx: x(last.t), cy: y(last.totalBytes), r: 4 }));
      // Keep the end label clear of the threshold label.
      let ly = y(last.totalBytes) + 4;
      if (showWarn && Math.abs(ly - (y(warn) + 4)) < 13) ly += ly <= y(warn) + 4 ? -13 : 13;
      root.append(svg('text', { class: 'end-label', x: m.l + iw + 8, y: ly }, fmtBytes(last.totalBytes)));

      const cross = svg('line', { class: 'cross', y1: m.t, y2: m.t + ih, visibility: 'hidden' });
      const hover = svg('circle', { class: 'dot', r: 4, visibility: 'hidden' });
      const hit = svg('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent' });
      root.append(cross, hover, hit);
      hit.addEventListener('mousemove', (e) => {
        const box = root.getBoundingClientRect();
        const px = ((e.clientX - box.left) / box.width) * W;
        let best = pts[0];
        for (const p of pts) if (Math.abs(x(p.t) - px) < Math.abs(x(best.t) - px)) best = p;
        cross.setAttribute('x1', x(best.t));
        cross.setAttribute('x2', x(best.t));
        cross.setAttribute('visibility', 'visible');
        hover.setAttribute('cx', x(best.t));
        hover.setAttribute('cy', y(best.totalBytes));
        hover.setAttribute('visibility', 'visible');
        showTip(e, fmtBytes(best.totalBytes), [fmtTime(best.t)]);
      });
      hit.addEventListener('mouseleave', () => {
        cross.setAttribute('visibility', 'hidden');
        hover.setAttribute('visibility', 'hidden');
        hideTip();
      });
      holder.replaceChildren(root);
    };
    redraws.push(draw);
    requestAnimationFrame(draw);
    return sec;
  }

  function niceMax(v) {
    const gb = 1024 ** 3;
    const step = v > 6 * gb ? 3 * gb : v > 3 * gb ? 1.5 * gb : v > 1.5 * gb ? 0.75 * gb : v > 0.6 * gb ? 0.3 * gb : 150 * MB;
    return Math.ceil(v / step) * step;
  }

  // -------------------------------------------------------- advisories

  function renderAdvisories(s) {
    const sec = el('section', {}, el('h2', { text: 'Advisories' }));
    if (!s.advisories.length) {
      sec.append(el('div', { class: 'item' }, el('span', { class: 'sev-good' }, sevIcon('good', 16)), el('div', { class: 'body' }, el('div', { class: 'title', text: 'Nothing needs attention' }), el('div', { class: 'detail', text: s.extensions ? 'Memory is within your thresholds.' : 'Run the full analysis for extension and disk checks.' }))));
      return sec;
    }
    const label = { critical: 'Critical', warning: 'Warning', info: 'Note' };
    const list = el('div', { class: 'list' });
    for (const a of s.advisories) {
      const actions = el('div', { class: 'actions' });
      if (a.extensionId) actions.append(button('Show extension', () => send('showExtension', { extensionId: a.extensionId }), 'secondary'));
      if (a.id === 'memory-growth') actions.append(button('Reload window', () => send('command', { command: 'workbench.action.reloadWindow' }), 'secondary'));
      list.append(
        el(
          'div',
          { class: 'item' },
          el('span', { class: 'sev-' + a.severity, title: label[a.severity] }, sevIcon(a.severity, 16)),
          el('div', { class: 'body' }, el('div', { class: 'title' }, el('span', { class: 'tag', text: label[a.severity] }), a.title), a.detail ? el('div', { class: 'detail', text: a.detail }) : null),
          actions,
        ),
      );
    }
    sec.append(list);
    return sec;
  }

  // ------------------------------------------------------------ tuning

  const RISK = { low: 'No visible change', behaviour: 'Changes behaviour', removes: 'Removes something' };

  function renderTuning(s) {
    const avail = s.tuning.filter((t) => t.state === 'available');
    const applied = s.tuning.filter((t) => t.state === 'applied');
    const safe = avail.filter((t) => t.risk === 'low').length;
    const head = el(
      'div',
      { class: 'section-head' },
      el('div', {}, el('h2', { text: 'Tuning' }), el('p', { class: 'note', text: 'Settings that reduce memory, startup work or background CPU. Each change goes to your user settings and can be reverted here.' })),
      el('div', { class: 'actions', style: 'display:flex;gap:6px' }, safe ? button('Apply ' + safe + ' low-risk', () => send('applySafe')) : null, applied.length ? button('Revert all', () => send('revertAll'), 'secondary') : null),
    );
    const sec = el('section', {}, head);
    if (!s.extensions) return sec.append(el('div', { class: 'empty', text: s.analysing ? 'Analysing…' : 'Run the full analysis to see tuning options.' })), sec;
    if (!s.tuning.length) return sec.append(el('div', { class: 'empty', text: 'Your settings are already lean. Nothing to tune.' })), sec;

    const list = el('div', { class: 'list' });
    for (const t of [...avail, ...applied]) {
      const isApplied = t.state === 'applied';
      list.append(
        el(
          'div',
          { class: 'item' },
          el(
            'div',
            { class: 'body' },
            el('div', { class: 'title' }, t.title, ' ', isApplied ? chip('good', 'Applied') : null),
            el('div', { class: 'detail' }, el('code', { text: t.key }), ' → ', el('code', { text: t.valueText.length > 90 ? t.valueText.slice(0, 90) + '…' : t.valueText })),
            ...(isApplied ? [] : t.evidence.slice(0, 4).map((e) => el('div', { class: 'detail', text: e }))),
            t.why ? el('div', { class: 'detail', text: t.why }) : null,
            el('div', { class: 'detail' }, el('span', { class: 'tag', text: RISK[t.risk] }), el('span', { class: 'tag', text: 'Impact: ' + t.impact.level + ' (' + t.impact.kind + ')' }), t.riskNote),
          ),
          el('div', { class: 'actions' }, button('Settings', () => send('openSetting', { key: t.key }), 'link'), isApplied ? button('Revert', () => send('revert', { key: t.key }), 'secondary') : button('Apply', () => send('apply', { id: t.id }))),
        ),
      );
    }
    sec.append(list);
    return sec;
  }

  // ------------------------------------------------- multi-select

  // Ticked items survive re-renders (the page is rebuilt on every update).
  const picked = { ext: new Set(), clean: new Set() };

  function keepOnly(set, validIds) {
    for (const id of [...set]) if (!validIds.includes(id)) set.delete(id);
  }

  function checkbox(set, id, label, disabled) {
    const box = el('input', { type: 'checkbox', 'aria-label': label, disabled });
    box.checked = set.has(id);
    box.addEventListener('change', () => {
      if (box.checked) set.add(id);
      else set.delete(id);
      render();
    });
    return box;
  }

  function selectAll(set, ids, noun) {
    const box = el('input', { type: 'checkbox', id: 'all-' + noun });
    box.checked = ids.length > 0 && ids.every((id) => set.has(id));
    box.indeterminate = !box.checked && ids.some((id) => set.has(id));
    box.addEventListener('change', () => {
      for (const id of ids) {
        if (box.checked) set.add(id);
        else set.delete(id);
      }
      render();
    });
    return el('label', { class: 'pick-all', for: 'all-' + noun }, box, 'Select all');
  }

  function renderReviews(s) {
    const removable = s.reviews.filter((r) => r.canUninstall).map((r) => r.extensionId);
    keepOnly(picked.ext, removable);
    const n = picked.ext.size;
    const head = el(
      'div',
      { class: 'section-head' },
      el('div', {}, el('h2', { text: 'Extensions to review' })),
      removable.length > 1 ? selectAll(picked.ext, removable, 'extensions') : null,
      removable.length
        ? el('button', { disabled: n === 0, onclick: () => send('uninstall', { extensionIds: [...picked.ext] }), text: n ? 'Uninstall selected (' + n + ')…' : 'Uninstall selected…' })
        : null,
    );
    const sec = el('section', {}, head);
    if (!s.extensions) return sec.append(el('div', { class: 'empty', text: s.analysing ? 'Analysing…' : 'Run the full analysis to review extensions.' })), sec;
    sec.append(
      el('p', {
        class: 'note',
        text: 'Based on ' + s.extensions.sessions + ' logged sessions on this machine. An extension used only in remote, WSL or container windows will look unused here. To keep one but stop it loading everywhere, use Disable (Workspace) from "Show".',
      }),
    );
    if (!s.reviews.length && !s.removed.length) return sec.append(el('div', { class: 'empty', text: 'No extensions stand out.' })), sec;
    const list = el('div', { class: 'list' });
    for (const r of s.reviews) {
      list.append(
        el(
          'div',
          { class: 'item' },
          checkbox(picked.ext, r.extensionId, 'Select ' + r.title, !r.canUninstall),
          el('div', { class: 'body' }, el('div', { class: 'title' }, el('span', { class: 'tag', text: 'Impact: ' + r.impact.level }), r.title), ...r.evidence.map((e) => el('div', { class: 'detail', text: e }))),
          el('div', { class: 'actions' }, button('Show', () => send('showExtension', { extensionId: r.extensionId }), 'secondary'), r.canUninstall ? button('Uninstall…', () => send('uninstall', { extensionIds: [r.extensionId] }), 'secondary') : null),
        ),
      );
    }
    for (const r of s.removed) {
      list.append(
        el(
          'div',
          { class: 'item' },
          el('div', { class: 'body' }, el('div', { class: 'title' }, r.id, ' ', chip('good', 'Uninstalled')), el('div', { class: 'detail', text: 'Version ' + (r.version || 'unknown') + ', removed ' + new Date(r.at).toLocaleDateString() })),
          el('div', { class: 'actions' }, button('Reinstall', () => send('reinstall', { extensionId: r.id }), 'secondary')),
        ),
      );
    }
    sec.append(list);
    return sec;
  }

  function renderCleanup(s) {
    const scheduled = s.scheduledCleanup ? s.scheduledCleanup.ids : [];
    const selectable = s.cleanup.filter((c) => !scheduled.includes(c.id)).map((c) => c.id);
    keepOnly(picked.clean, selectable);
    const bytes = s.cleanup.filter((c) => picked.clean.has(c.id)).reduce((n, c) => n + c.bytes, 0);
    const head = el(
      'div',
      { class: 'section-head' },
      el('div', {}, el('h2', { text: 'Disk clean-up' })),
      selectable.length > 1 ? selectAll(picked.clean, selectable, 'cleanup') : null,
      selectable.length
        ? el('button', { disabled: picked.clean.size === 0, onclick: () => send('clean', { ids: [...picked.clean] }), text: picked.clean.size ? 'Clean selected (' + fmtBytes(bytes) + ')…' : 'Clean selected…' })
        : null,
    );
    const sec = el('section', {}, head);
    if (!s.extensions) return sec.append(el('div', { class: 'empty', text: s.analysing ? 'Analysing…' : 'Run the full analysis to see clean-up options.' })), sec;
    sec.append(el('p', { class: 'note', text: 'Frees disk space only; it does not reduce memory use. Deletions cannot be undone.' }));

    const list = el('div', { class: 'list' });
    if (s.scheduledCleanup) {
      list.append(
        el(
          'div',
          { class: 'item' },
          el('span', { class: 'sev-info' }, sevIcon('info', 16)),
          el(
            'div',
            { class: 'body' },
            el('div', { class: 'title', text: 'Clean-up scheduled: ' + fmtBytes(s.scheduledCleanup.bytes) + ' will be cleared when VS Code closes' }),
            el('div', { class: 'detail', text: 'A background helper is waiting for every VS Code window to close. Scheduled at ' + fmtTime(s.scheduledCleanup.at) + '.' }),
          ),
          el('div', { class: 'actions' }, button('Cancel', () => send('cancelClean'), 'secondary')),
        ),
      );
    }
    if (!s.cleanup.length && !s.scheduledCleanup) return sec.append(el('div', { class: 'empty', text: 'Nothing worth cleaning.' })), sec;
    for (const c of s.cleanup) {
      const isScheduled = scheduled.includes(c.id);
      list.append(
        el(
          'div',
          { class: 'item' },
          checkbox(picked.clean, c.id, 'Select ' + c.title, isScheduled),
          el(
            'div',
            { class: 'body' },
            el('div', { class: 'title' }, el('span', { class: 'tag', text: fmtBytes(c.bytes) }), c.title, ' ', isScheduled ? chip('info', 'Scheduled') : null),
            ...c.evidence.slice(1).map((e) => el('div', { class: 'detail', text: e })),
            el('div', { class: 'detail', text: c.canRunHere ? 'Deleted straight away.' : 'In use while VS Code is open, so it is deleted after you close every VS Code window.' }),
          ),
        ),
      );
    }
    sec.append(list);
    return sec;
  }

  // -------------------------------------------------------------- page

  let redraws = [];

  function render() {
    const s = state;
    redraws = [];
    hideTip();
    const scroll = window.scrollY;
    const analysed = s.analysedAt ? 'Full analysis at ' + fmtTime(s.analysedAt) : 'No full analysis yet';
    const header = el(
      'header',
      {},
      el('h1', { text: 'VS Code Trimmer' }),
      el('span', { class: 'sub', text: 'VS Code ' + s.version + ' · ' + analysed }),
      el('span', { class: 'spacer' }),
      s.analysing ? el('span', { class: 'busy', role: 'status', text: 'Analysing…' }) : null,
      button('Process Explorer', () => send('command', { command: 'workbench.action.openProcessExplorer' }), 'secondary'),
      el('button', { onclick: () => send('refresh'), disabled: s.analysing, text: 'Re-analyse' }),
    );
    app.replaceChildren(
      header,
      renderTiles(s),
      renderAdvisories(s),
      renderTrend(s),
      el('div', { class: 'grid-2' }, renderGroups(s), renderExtensionProcs(s)),
      renderTuning(s),
      renderReviews(s),
      renderCleanup(s),
    );
    window.scrollTo(0, scroll);
  }

  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'state') {
      state = e.data.state;
      render();
    }
  });
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => redraws.forEach((d) => d()), 80);
  });
  app.append(el('div', { class: 'empty', text: 'Loading…' }));
  send('ready');
})();
