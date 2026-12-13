/**
 * ui.js — 界面逻辑
 * ------------------------------------------------------------------
 * 视图：概览 / 灯效 / 按键 / 性能 / 设置 / 日志 / 关于
 * 键盘图形使用内联 SVG，按设备上报的真实布局绘制，并叠加灯效发光层。
 * ------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  var AK = global.AK;
  var P = AK.protocol;
  var SVGNS = 'http://www.w3.org/2000/svg';

  var DS = null;
  var KEYCODES = [];
  var KEYMAP = {};
  var APP = null;

  var ui = {
    view: 'overview',
    area: 0,
    dirty: {},
    selectedKey: null,
    keyCat: 'basic',
    keySearch: '',
    theme: 'light'   // 默认白色机身（与常见配色一致），可在概览页切换
  };

  var THEME_KEY = 'ak980.ui.theme';
  function loadTheme() {
    try {
      var v = localStorage.getItem(THEME_KEY);
      if (v === 'light' || v === 'dark') ui.theme = v;
    } catch (e) { /* ignore */ }
  }
  function saveTheme() {
    try { localStorage.setItem(THEME_KEY, ui.theme); } catch (e) { /* ignore */ }
  }

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function svgEl(tag, attrs) {
    var n = document.createElementNS(SVGNS, tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }

  // ==================================================================
  // 键盘图形
  // ==================================================================
  // 键盘示意图配色（深色 / 白色机身）
  var THEMES = {
    dark: {
      bodyTop: '#22272f', bodyBot: '#14171c', frame: '#33383f', plate: '#0d1014',
      capTop: '#2c323b', capBot: '#1f242b', capStroke: '#3b424c',
      legend: '#b9c4d2', knob: '#2b313a', screen: '#0d1117',
    },
    light: {
      bodyTop: '#f2f5f9', bodyBot: '#dbe1ea', frame: '#bfc7d3', plate: '#e5eaf1',
      capTop: '#ffffff', capBot: '#eef2f7', capStroke: '#c9d1dd',
      legend: '#464f5d', knob: '#e7ecf3', screen: '#d5dee9',
    }
  };

  var kbSeq = 0;
  var U = 10;        // 单键基准宽
  var GAP = 1.1;     // 键间隙
  var KEYH = 9;      // 键高
  var PAD = 6;       // 外壳内边距

  // 键帽上过长的名称用短写法，避免被截断成半截单词
  var SHORT_LABEL = {
    PrtSc: 'PrtSc', ScrLk: 'ScrLk', Insert: 'Ins', Delete: 'Del',
    NumLk: 'Num', Power: 'Pwr', Space: 'Space', 'L-Shift': 'Shift', 'R-Shift': 'Shift',
    'L-Ctrl': 'Ctrl', 'R-Ctrl': 'Ctrl', 'L-Alt': 'Alt', 'R-Alt': 'Alt',
    'L-Gui': 'Win', 'R-Gui': 'Win', 'KP-Ent': 'Ent', Execute: 'Exec', Select: 'Sel'
  };

  // 实机键帽印字（与 AK980 MAX V2 白色键帽一致，仅影响示意图）
  var KEYCAP = {
    0x46: 'PS', 0x47: 'SL', 0x48: 'PB',
    0x4b: 'PG\u25B2', 0x4e: 'PG\u25BC',
    0x53: 'Num', 0x54: '/', 0x55: '*', 0x56: '-', 0x57: '+', 0x58: 'Enter',
    0x59: '1', 0x5a: '2', 0x5b: '3', 0x5c: '4', 0x5d: '5',
    0x5e: '6', 0x5f: '7', 0x60: '8', 0x61: '9', 0x62: '0', 0x63: '.',
    0x52: '\u2191', 0x50: '\u2190', 0x51: '\u2193', 0x4f: '\u2192'
  };

  /** 生成用于占位的示意布局（未连接时使用） */
  function demoLayout() {
    var widths = [
      [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      [1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.5],
      [1.75, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.25],
      [2.25, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.75],
      [1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]
    ];
    var rows = [];
    widths.forEach(function (row, ri) {
      var keys = [];
      var col = 0;
      row.forEach(function (w, ci) {
        keys.push({ row: ri, col: ci, styleCol: col, ratio: w, type: 'key', code: 0 });
        col += w;
      });
      rows.push({ row: ri, keys: keys });
    });
    return { rows: rows, cols: 15 };
  }

  /**
   * 绘制键盘
   * @param {Object} layout  { rows:[{row,keys:[...]}], cols }
   * @param {Object} opts    { lit, palette, colorIndex, mode, brightness, open, interactive, dirty, selected, legends }
   */
  function buildKeyboard(layout, opts) {
    var o = opts || {};
    var rows = normalizeRows((layout && layout.rows) || []);
    if (!rows.length) return null;

    var uid = 'kb' + (++kbSeq);
    var th = THEMES[o.theme || ui.theme] || THEMES.dark;
    var isLight = (o.theme || ui.theme) === 'light';
    var maxCol = 1;
    rows.forEach(function (r) {
      r.keys.forEach(function (k) {
        var c = (k.styleCol != null ? k.styleCol : k.col) + 1;
        if (c > maxCol) maxCol = c;
      });
    });
    var rowH = KEYH + GAP;
    var W = PAD * 2 + maxCol * U;
    var H = PAD * 2 + rows.length * rowH;

    var svg = svgEl('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      width: W,
      height: H,
      class: 'kb' + (o.interactive ? ' kb--interactive' : '') + (isLight ? ' kb--light' : '')
    });

    // 发光滤镜与键帽渐变
    var defs = svgEl('defs');
    var filter = svgEl('filter', { id: uid + '-bloom', x: '-45%', y: '-45%', width: '190%', height: '190%' });
    filter.appendChild(svgEl('feGaussianBlur', { stdDeviation: '2.1', result: 'b' }));
    defs.appendChild(filter);

    var cap = svgEl('linearGradient', { id: uid + '-cap', x1: '0', y1: '0', x2: '0', y2: '1' });
    cap.appendChild(svgEl('stop', { offset: '0', 'stop-color': th.capTop }));
    cap.appendChild(svgEl('stop', { offset: '1', 'stop-color': th.capBot }));
    defs.appendChild(cap);

    var clip = svgEl('clipPath', { id: uid + '-clip' });
    clip.appendChild(svgEl('rect', {
      x: 0.9, y: 0.9, width: W - 1.8, height: H - 1.8, rx: 3.2
    }));
    defs.appendChild(clip);

    var bodyGrad = svgEl('linearGradient', { id: uid + '-body', x1: '0', y1: '0', x2: '0', y2: '1' });
    bodyGrad.appendChild(svgEl('stop', { offset: '0', 'stop-color': th.bodyTop }));
    bodyGrad.appendChild(svgEl('stop', { offset: '1', 'stop-color': th.bodyBot }));
    defs.appendChild(bodyGrad);
    svg.appendChild(defs);

    // 机身投影（让示意图从页面里浮起来）
    svg.appendChild(svgEl('rect', {
      x: 2, y: 3.2, width: W - 4, height: H - 2.4, rx: 3.8,
      fill: '#0f172a', opacity: isLight ? '0.13' : '0.28',
      filter: 'url(#' + uid + '-bloom)'
    }));

    // 外壳
    svg.appendChild(svgEl('rect', {
      x: 0.5, y: 0.5, width: W - 1, height: H - 1, rx: 3.4,
      fill: 'url(#' + uid + '-body)', stroke: th.frame, 'stroke-width': '0.18'
    }));
    svg.appendChild(svgEl('rect', {
      x: PAD - 1.6, y: PAD - 1.6, width: W - (PAD - 1.6) * 2, height: H - (PAD - 1.6) * 2, rx: 2.2,
      fill: th.plate
    }));

    var keyGroup = svgEl('g');
    var legendGroup = svgEl('g', { class: 'kb__legends' });

    var idx = 0;
    var total = 0;
    rows.forEach(function (r) { total += r.keys.length; });

    rows.forEach(function (r, ri) {
      var keys = r.keys.slice().sort(function (a, b) {
        return (a.styleCol != null ? a.styleCol : a.col) - (b.styleCol != null ? b.styleCol : b.col);
      });

      keys.forEach(function (k, i) {
        if (k.type === 'empty') { idx++; return; }
        var col = (k.styleCol != null ? k.styleCol : k.col);
        var next = keys[i + 1];
        var nextCol = next ? (next.styleCol != null ? next.styleCol : next.col) : col + 1;
        var wUnits = Math.max(0.9, nextCol - col);
        // 普通键（ratio 1）宽度固定 1U：右侧功能区与 ↑ 后面紧接小键盘，
        // 直接用列差会把它们拉宽成 1.5U / 3U，与实机不符
        if (k.ratio === 1 && wUnits > 1.2) wUnits = 1;
        var w = wUnits * U - GAP;
        var x = PAD + col * U;
        var y = PAD + ri * rowH;

        var isKnob = k.type === 'knob';
        // ratio 10 表示双高键（小键盘 + 与 Enter 在实机上跨越两行）
        var tall = k.ratio === 10;
        var hKey = tall ? (KEYH * 2 + GAP) : KEYH;
        var rx = isKnob ? Math.min(w, hKey) / 2 : 1.3;

        // 键帽
        var rect = svgEl('rect', {
          x: x, y: y, width: w, height: hKey, rx: rx,
          fill: k.type === 'screen' ? th.screen : (isKnob ? th.knob : 'url(#' + uid + '-cap)'),
          stroke: th.capStroke,
          'stroke-width': '0.14',
          class: 'kb__key' + (isKnob ? ' kb__key--knob' : '') + (k.type === 'screen' ? ' kb__key--screen' : '')
        });

        if (o.interactive) {
          var dk = k.row + ':' + k.col;
          if (o.dirty && o.dirty[dk]) rect.classList.add('is-changed');
          if (o.selected && o.selected.row === k.row && o.selected.col === k.col) rect.classList.add('is-selected');
          rect.addEventListener('click', function () {
            if (o.onKeyClick) o.onKeyClick(k);
            else openKeyEditor(k);
          });
        }

        // 字符
        var legends = o.legends !== false;
        if (legends && !isKnob) {
          var info = KEYMAP[k.code];
          var label = '';
          if (k.code === 0) {
            label = '';   // 未分配键位不显示文字，点击后仍可在编辑器里看到「空键」
          } else if (KEYCAP[k.code]) {
            label = KEYCAP[k.code];
          } else if (info) {
            label = info.label || info.name;
          } else if (o.interactive) {
            label = '0x' + k.code.toString(16).toUpperCase();
          }
          if (label && w > 6.5) {
            var t = svgEl('text', {
              x: x + w / 2,
              y: y + hKey / 2 + 0.1,
              class: 'kb__legend'
            });
            // Fn 层切换键在键帽上只写 FN，完整名称放到悬浮提示里
            var isFnKey = k.code >= 0xF100 && k.code <= 0xF103;
            var short = isFnKey ? 'FN' : (SHORT_LABEL[label] || label);
            var narrow = w < 9.5;
            // 窄键（1U）允许 4 个字；双高键（Enter）可放宽到 5 个字
            var maxLen = w >= 22 ? 9 : w >= 14 ? 7 : narrow ? (tall ? 5 : 4) : 5;
            t.textContent = short.length > maxLen ? short.slice(0, maxLen) : short;
            if (narrow) {
              t.setAttribute('font-size', short.length > 3 ? (tall ? '1.75' : '1.95') : '2.3');
            }
            t.style.fill = th.legend;
            legendGroup.appendChild(t);
          }
        }

        var full = KEYMAP[k.code] ? (KEYMAP[k.code].name || '') : '';
        if (full) {
          var ttl = svgEl('title');
          ttl.textContent = full + (k.code ? ' · 0x' + k.code.toString(16).toUpperCase() : '');
          rect.appendChild(ttl);
        }

        keyGroup.appendChild(rect);
        idx++;
      });
    });

    // 音量旋钮：实机上位于 PG▼ 正下方（该位置无键位），按此规则自动识别
    var knobPos = null;
    rows.forEach(function (r, ri) {
      r.keys.forEach(function (k) {
        if (k.type === 'empty' || k.code !== 0x4e) return;   // PageDown
        var col = (k.styleCol != null ? k.styleCol : k.col);
        var below = rows[ri + 1];
        if (!below) return;
        var occupied = below.keys.some(function (x) {
          if (x.type === 'empty') return false;
          var c2 = (x.styleCol != null ? x.styleCol : x.col);
          return Math.abs(c2 - col) < 0.5;
        });
        if (!occupied) knobPos = { row: ri + 1, col: col };
      });
    });

    if (knobPos) {
      var kx = PAD + knobPos.col * U + (U - GAP) / 2;
      var ky = PAD + knobPos.row * rowH + KEYH / 2;
      var kr = KEYH * 0.46;
      var knobG = svgEl('g', { class: 'kb__knob' });

      // 外圈（LED 环）
      knobG.appendChild(svgEl('circle', {
        cx: kx, cy: ky, r: kr * 1.16,
        fill: 'none', stroke: isLight ? '#c9d3e0' : '#3a424d', 'stroke-width': '0.5'
      }));
      // 旋钮体
      knobG.appendChild(svgEl('circle', {
        cx: kx, cy: ky, r: kr,
        fill: isLight ? '#ffffff' : th.knob, stroke: th.capStroke, 'stroke-width': '0.2'
      }));
      // 旋钮内凹
      knobG.appendChild(svgEl('circle', {
        cx: kx, cy: ky, r: kr * 0.52,
        fill: 'none', stroke: th.capStroke, 'stroke-width': '0.22', opacity: '0.85'
      }));
      // 指示箭头
      knobG.appendChild(svgEl('path', {
        d: 'M' + (kx + kr * 0.08) + ' ' + (ky - kr * 0.3) +
          ' L' + (kx + kr * 0.3) + ' ' + (ky - kr * 0.02) +
          ' L' + (kx + kr * 0.08) + ' ' + (ky + kr * 0.26),
        fill: 'none',
        stroke: isLight ? '#8b96a6' : '#aab4c2',
        'stroke-width': '0.3',
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round'
      }));

      var kt = svgEl('title');
      kt.textContent = '音量旋钮（顺时针增大）';
      knobG.appendChild(kt);
      keyGroup.appendChild(knobG);
    }

    svg.appendChild(keyGroup);
    svg.appendChild(legendGroup);
    return svg;
  }

  /**
   * 同一行内可能存在重复坐标（设备上报的占位项），
   * 这里按坐标去重：优先保留已分配键码的项。
   */
  function normalizeRows(rows) {
    return rows.map(function (r) {
      var map = {};
      r.keys.forEach(function (k) {
        if (k.type === 'empty') return;
        var col = k.styleCol != null ? k.styleCol : k.col;
        var key = Math.round(col * 100);
        var prev = map[key];
        if (!prev || (prev.code === 0 && k.code !== 0)) map[key] = k;
      });
      var keys = Object.keys(map).map(function (k) { return map[k]; })
        .sort(function (a, b) {
          return (a.styleCol != null ? a.styleCol : a.col) - (b.styleCol != null ? b.styleCol : b.col);
        });
      return { row: r.row, keys: keys };
    });
  }

  /** 把键盘挂到容器（清空后替换） */
  function mountKeyboard(container, layout, opts) {
    if (!container) return;
    container.innerHTML = '';
    var svg = buildKeyboard(layout, opts);
    if (svg) container.appendChild(svg);
    else container.appendChild(el('div', 'empty', '尚未读取按键布局'));
  }

  // ==================================================================
  // 通用反馈
  // ==================================================================
  function toast(message, type) {
    if (/[?&]capture=1/.test(location.search)) return;
    var t = el('div', 'toast' + (type ? ' toast--' + type : ''), message);
    $('#toasts').appendChild(t);
    setTimeout(function () {
      t.style.transition = 'opacity .22s, transform .22s';
      t.style.opacity = '0';
      t.style.transform = 'translateY(4px)';
      setTimeout(function () { t.remove(); }, 240);
    }, type === 'err' ? 4600 : 2400);
  }

  function dotClass(state) {
    return 'dot ' + (state === 'ok' ? 'dot--ok' : state === 'err' ? 'dot--err' : state === 'busy' ? 'dot--busy' : 'dot--idle');
  }

  function setStatus(state, text) {
    var cls = dotClass(state);
    $('#statusDot').className = cls;
    $('#statusText').textContent = text;
    $('#titleStatus .dot').className = cls;
    $('#titleStatusText').textContent = text;
    $('#sideStatus').className = cls;
  }

  function progress(show, text, percent) {
    var wrap = $('#progressWrap');
    if (!show) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    if (text != null) $('#progressText').textContent = text;
    if (percent != null) $('#progressBar').style.width = Math.max(0, Math.min(100, percent)) + '%';
  }

  function confirmDialog(title, text, okText) {
    return new Promise(function (resolve) {
      var modal = $('#modal');
      $('#modalTitle').textContent = title;
      $('#modalText').textContent = text;
      $('#modalOk').textContent = okText || '确定';
      modal.classList.remove('hidden');
      function done(v) {
        modal.classList.add('hidden');
        $('#modalOk').removeEventListener('click', onOk);
        $('#modalCancel').removeEventListener('click', onCancel);
        resolve(v);
      }
      function onOk() { done(true); }
      function onCancel() { done(false); }
      $('#modalOk').addEventListener('click', onOk);
      $('#modalCancel').addEventListener('click', onCancel);
    });
  }

  function logLine(line) {
    var view = $('#logView');
    if (!view) return;
    var cls = 'l-sys';
    if (line.indexOf('→') === 0) cls = 'l-send';
    else if (line.indexOf('←') === 0) cls = 'l-recv';
    else if (line.indexOf('⚠') === 0) cls = 'l-err';
    view.appendChild(el('div', cls, line));
    while (view.childNodes.length > 800) view.removeChild(view.firstChild);
    view.scrollTop = view.scrollHeight;
  }

  function runAction(label, fn, opts) {
    var o = opts || {};
    setStatus('busy', label + '…');
    return Promise.resolve().then(fn).then(function (res) {
      setStatus('ok', '已连接');
      if (o.success !== false) toast(label + '完成', 'ok');
      return res;
    }).catch(function (err) {
      setStatus('err', label + '失败');
      logLine('⚠ ' + label + '失败：' + (err && err.message ? err.message : err));
      toast(label + '失败：' + (err && err.message ? err.message : err), 'err');
      throw err;
    });
  }

  // ==================================================================
  // 启动
  // ==================================================================
  function init() {
    bindChrome();
    bindRail();
    bindOverview();
    bindLighting();
    bindKeys();
    bindPerformance();
    bindSettings();
    bindLogs();
    switchView('overview');
    loadTheme();

    loadConfig().then(function () {
      DS = new AK.DeviceService(window.__DEVICES__);
      window.DS = DS;
      DS.on('log', logLine);
      DS.on('status', function (s) {
        if (s.state === 'connected') {
          setStatus('ok', s.demo ? '演示模式' : '已连接');
        } else if (s.state === 'disconnected') {
          setStatus('err', '设备已断开');
          toast('设备连接已断开，请重新插拔后点击「重连」', 'err');
          showConnectPanel();
        }
      });
      renderAbout();
      renderConnectArt();
      if (/[?&]demo=1/.test(location.search)) {
        return DS.connectDemo().then(function (desc) {
          return onConnected(desc);
        }).then(function () {
          toast('演示模式：未连接真实键盘，所有操作仅作用于本机模拟数据', 'warn');
        });
      }
      return tryAutoConnect();
    }).catch(function (err) {
      console.error(err);
      toast('初始化失败：' + err.message, 'err');
    });
  }

  function loadConfig() {
    if (!window.desktop) {
      return Promise.reject(new Error('请使用客户端运行'));
    }
    return Promise.all([
      window.desktop.config.readBundled(),
      window.desktop.getAppInfo()
    ]).then(function (res) {
      var cfg = res[0] || {};
      APP = res[1] || {};
      window.__DEVICES__ = cfg.devices || { devices: [] };
      KEYCODES = cfg.keycodes || [];
      KEYMAP = {};
      KEYCODES.forEach(function (k) { KEYMAP[k.code] = k; });
      return cfg;
    });
  }

  function tryAutoConnect() {
    if (!AK.transport.isWebHidSupported()) {
      setStatus('err', '环境不支持 WebHID');
      return Promise.resolve();
    }
    return DS.connectReal({ allowPrompt: true }).then(function (desc) {
      onConnected(desc);
    }).catch(function () {
      setStatus('idle', '未连接设备');
      showConnectPanel();
    });
  }

  function onConnected(desc) {
    $('#connectPanel').classList.add('hidden');
    $('#devicePanel').classList.remove('hidden');
    setStatus('ok', DS.state.mode === 'demo' ? '演示模式' : '已连接');
    renderOverview();
    return refreshAll(false).then(function () {
      var wantView = (location.search.match(/[?&]view=([a-z]+)/) || [])[1];
      if (wantView) switchView(wantView);
      var sc = (location.search.match(/[?&]scroll=(\d+)/) || [])[1];
      if (sc) $('#content').scrollTop = +sc;
    });
  }

  function showConnectPanel() {
    $('#connectPanel').classList.remove('hidden');
    $('#devicePanel').classList.add('hidden');
  }

  function refreshAll(notify) {
    progress(true, '读取配置…', 2);
    return DS.readAll(function (p) {
      progress(true, p.name + '（' + p.index + '/' + p.total + '）', (p.index / p.total) * 100);
    }).then(function () {
      progress(false);
      renderOverview();
      renderLighting();
      renderKeys();
      renderPerformance();
      renderSettings();
      if (notify) toast('配置已读取', 'ok');
    }).catch(function (err) {
      progress(false);
      toast('读取配置失败：' + err.message, 'err');
    });
  }

  // ==================================================================
  // 窗口 / 导航
  // ==================================================================
  function bindChrome() {
    var d = window.desktop;
    if (d && d.window) {
      $('#btnMin').onclick = function () { d.window.minimize(); };
      $('#btnMax').onclick = function () { d.window.maximize(); };
      $('#btnClose').onclick = function () { d.window.close(); };
    } else {
      ['#btnMin', '#btnMax', '#btnClose'].forEach(function (s) { $(s).style.display = 'none'; });
    }
  }

  function bindRail() {
    $$('.rail__item').forEach(function (btn) {
      btn.onclick = function () { switchView(btn.dataset.view); };
    });
  }

  function switchView(name) {
    ui.view = name;
    $$('.rail__item').forEach(function (b) { b.classList.toggle('is-active', b.dataset.view === name); });
    $$('.view').forEach(function (v) { v.classList.toggle('is-active', v.dataset.view === name); });
    $('#content').scrollTop = 0;
  }

  function renderConnectArt() {
    mountKeyboard($('#connectArt'), demoLayout(), { legends: false });
  }

  function bindOverview() {
    $('#btnConnect').onclick = function () {
      runAction('连接设备', function () {
        return DS.connectReal({ allowPrompt: true }).then(function (desc) { return onConnected(desc); });
      }, { success: false }).then(function () {
        toast('设备已连接', 'ok');
      }).catch(function () { });
    };

    $('#btnDemo').onclick = function () {
      runAction('进入演示模式', function () {
        return DS.connectDemo().then(function (desc) { return onConnected(desc); });
      }, { success: false }).then(function () {
        toast('演示模式：界面与协议流程可完整体验', 'warn');
      }).catch(function () { });
    };

    $('#btnReconnect').onclick = function () {
      if (!DS) return;
      DS.disconnect().then(tryAutoConnect).then(function () {
        if (DS.isReady()) toast('已重新连接', 'ok');
        else toast('未发现设备，请确认已用 USB 连接', 'warn');
      });
    };

    $$('#shellColorGroup button').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.shell === ui.theme);
      b.onclick = function () {
        ui.theme = b.dataset.shell;
        saveTheme();
        $$('#shellColorGroup button').forEach(function (x) {
          x.classList.toggle('is-active', x.dataset.shell === ui.theme);
        });
        renderOverview();
        renderLighting();
        renderKeys();
        renderPerformance();
      };
    });

    $('#btnRefresh').onclick = function () { refreshAll(true); };
    $('#btnSaveAll').onclick = function () { doSave('All'); };

    $$('.quick__item[data-goto]').forEach(function (b) {
      b.onclick = function () { switchView(b.dataset.goto); };
    });

    $('#quickBlackout').onclick = function () {
      runAction('关闭灯光', function () {
        return DS.setBlackout(true).then(function () {
          Object.keys(DS.state.lighting).forEach(function (a) { DS.state.lighting[a].open = 0; });
          renderLighting();
        });
      });
    };
  }

  function doSave(scope) {
    return runAction('保存参数', function () {
      return DS.save(scope);
    }).then(function () {
      logLine('参数已写入板载存储（' + scope + '）');
    }).catch(function () { });
  }

  // ==================================================================
  // 概览
  // ==================================================================
  function renderOverview() {
    var s = DS.state;
    if (!s.device) return;

    var cfg = DS.deviceCfg || {};
    $('#deviceName').textContent = cfg.model || 'AK980 MAX V2';

    var chips = $('#deviceChips');
    chips.innerHTML = '';
    chips.appendChild(el('span', 'chip', '项目码 ' + (cfg.projectCode || '—')));
    chips.appendChild(el('span', 'chip', 'PID 0x' + (s.device.productId || 0).toString(16).toUpperCase()));
    if (s.mode === 'demo') chips.appendChild(el('span', 'chip chip--warn', '演示模式'));
    else chips.appendChild(el('span', 'chip chip--ok', 'USB 已连接'));
    if (s.feature && s.feature.axisType && s.feature.axisType.magnetic) chips.appendChild(el('span', 'chip', '磁轴'));
    if (s.feature && s.feature.basic && s.feature.basic.knob) chips.appendChild(el('span', 'chip', '旋钮'));
    if (s.pidKnown === false) chips.appendChild(el('span', 'chip chip--warn', 'PID 未收录'));

    // 主视觉：按设备真实布局绘制
    mountKeyboard($('#heroKeyboard'), s.layout || demoLayout(), { legends: true });

    var grid = $('#infoGrid');
    grid.innerHTML = '';
    var items = [
      ['固件版本', s.info ? 'v' + s.info.appVersion : '—'],
      ['协议版本', s.protocol ? s.protocol.mainVersion + '.' + s.protocol.subVersion : '—'],
      ['回报率', s.settings.rate ? s.settings.rate.label : '—'],
      ['系统布局', s.settings.system ? s.settings.system.label : '—'],
      ['当前配置', '配置' + ((s.settings.configIndex || 0) + 1)],
      ['休眠', s.settings.sleepSeconds != null ? formatSleep(s.settings.sleepSeconds) : '—'],
      ['宏空间', s.settings.macroSpace ? s.settings.macroSpace.macroNumber + ' 字节' : '—'],
      ['PCB', s.info ? s.info.pcbVersion : '—']
    ];
    items.forEach(function (it) {
      var box = el('div', 'stat');
      box.appendChild(el('div', 'stat__label', it[0]));
      var v = el('div', 'stat__value');
      v.textContent = it[1];
      if (/^[0-9A-Za-z.\-: ]+$/.test(it[1]) && it[1].length > 6) v.classList.add('is-mono');
      v.title = it[1];
      box.appendChild(v);
      grid.appendChild(box);
    });

    var caps = $('#capList');
    caps.innerHTML = '';
    var f = s.feature;
    if (f) {
      [
        ['磁轴', f.axisType.magnetic], ['机械轴', f.axisType.mechanical], ['光轴', f.axisType.optical],
        ['RGB 灯效', f.basic.rgbLighting], ['旋钮', f.basic.knob], ['USB', f.connection.usb],
        ['2.4G', f.connection.mode2_4G], ['蓝牙', f.connection.ble],
        ['小屏', f.extended.smallScreen], ['全彩屏', f.extended.fullScreen], ['震动', f.extended.hapticFeedback]
      ].forEach(function (c) {
        var d = el('div', 'cap ' + (c[1] ? 'is-on' : 'is-off'));
        d.appendChild(el('i'));
        d.appendChild(el('span', null, c[0]));
        caps.appendChild(d);
      });
    }
  }

  function formatSleep(sec) {
    if (!sec) return '不自动休眠';
    if (sec % 60 === 0) return (sec / 60) + ' 分钟';
    return sec + ' 秒';
  }

  // ==================================================================
  // 灯效
  // ==================================================================
  var lightTimer = null;
  var colorTimer = null;

  function bindLighting() {
    $('#lightOpen').onchange = function () {
      applyLighting({ open: this.checked ? 1 : 0 }, true);
    };

    ['brightness', 'speed'].forEach(function (key) {
      var range = $(key === 'brightness' ? '#lightBrightness' : '#lightSpeed');
      var num = $(key === 'brightness' ? '#lightBrightnessNum' : '#lightSpeedNum');
      range.oninput = function () {
        num.value = this.value;
        scheduleLight(key, +this.value);
      };
      num.oninput = function () {
        var v = clamp(+this.value, 0, 100);
        range.value = v;
        scheduleLight(key, v);
      };
    });

    ['rgbR', 'rgbG', 'rgbB'].forEach(function (id) {
      $('#' + id).oninput = function () { syncColorInputs(); };
    });

    $('#colorPicker').oninput = function () {
      var rgb = hexToRgb(this.value);
      $('#rgbR').value = rgb.r;
      $('#rgbG').value = rgb.g;
      $('#rgbB').value = rgb.b;
      $('#colorHex').value = this.value.toUpperCase();
      scheduleColor();
    };

    $('#colorHex').onchange = function () {
      var v = this.value.trim();
      if (!/^#?[0-9a-fA-F]{6}$/.test(v)) { toast('颜色格式应为 #RRGGBB', 'warn'); return; }
      if (v[0] !== '#') v = '#' + v;
      $('#colorPicker').value = v.toLowerCase();
      var rgb = hexToRgb(v);
      $('#rgbR').value = rgb.r;
      $('#rgbG').value = rgb.g;
      $('#rgbB').value = rgb.b;
      scheduleColor();
    };

    $('#btnLightOff').onclick = function () { applyLighting({ open: 0 }, true); };
    $('#btnLightOn').onclick = function () { applyLighting({ open: 1 }, true); };
  }

  function clamp(v, min, max) {
    if (isNaN(v)) return min;
    return Math.max(min, Math.min(max, v));
  }
  function rgbToHex(c) {
    var f = function (n) { return clamp(n | 0, 0, 255).toString(16).padStart(2, '0'); };
    return ('#' + f(c.r) + f(c.g) + f(c.b)).toUpperCase();
  }
  function hexToRgb(hex) {
    var h = String(hex).replace('#', '');
    return {
      r: parseInt(h.slice(0, 2), 16) || 0,
      g: parseInt(h.slice(2, 4), 16) || 0,
      b: parseInt(h.slice(4, 6), 16) || 0
    };
  }

  function scheduleLight(key, value) {
    clearTimeout(lightTimer);
    lightTimer = setTimeout(function () {
      var patch = {};
      patch[key] = value;
      applyLighting(patch, false);
    }, 170);
  }

  function syncColorInputs() {
    var c = {
      r: clamp(+$('#rgbR').value, 0, 255),
      g: clamp(+$('#rgbG').value, 0, 255),
      b: clamp(+$('#rgbB').value, 0, 255)
    };
    $('#colorPicker').value = rgbToHex(c).toLowerCase();
    $('#colorHex').value = rgbToHex(c);
    scheduleColor();
  }

  function scheduleColor() {
    clearTimeout(colorTimer);
    colorTimer = setTimeout(function () {
      var L = DS.state.lighting[ui.area];
      if (!L) return;
      var palette = L.palette.slice();
      var i = L.colorIndex || 0;
      palette[i] = {
        r: +$('#rgbR').value,
        g: +$('#rgbG').value,
        b: +$('#rgbB').value,
        h: palette[i] ? palette[i].h : 0
      };
      applyLighting({ palette: palette }, false);
    }, 210);
  }

  function applyLighting(patch, immediate) {
    if (!DS.isReady()) { toast('请先连接设备', 'warn'); return; }
    if (immediate) clearTimeout(lightTimer);
    DS.applyLighting(ui.area, patch).then(function (next) {
      DS.state.lighting[ui.area] = next;
      renderLighting();
      setStatus('ok', DS.state.mode === 'demo' ? '演示模式' : '已连接');
    }).catch(function (err) {
      setStatus('err', '灯效写入失败');
      toast('灯效写入失败：' + err.message, 'err');
    });
  }

  function renderLighting() {
    var s = DS.state;

    var tabs = $('#areaTabs');
    tabs.innerHTML = '';
    var areas = (s.areas && s.areas.length) ? s.areas : [{ value: 0, name: '主键区' }];
    if (!areas.some(function (a) { return a.value === ui.area; })) ui.area = areas[0].value;
    areas.forEach(function (a) {
      var b = el('button', a.value === ui.area ? 'is-active' : '', a.name || ('区域' + a.value));
      b.onclick = function () {
        ui.area = a.value;
        if (!s.lighting[ui.area]) {
          DS.readLighting(ui.area).then(renderLighting).catch(function (e) {
            toast('读取灯效失败：' + e.message, 'err');
          });
        } else {
          renderLighting();
        }
      };
      tabs.appendChild(b);
    });

    var L = s.lighting[ui.area];
    if (!L) {
      $('#modeGrid').innerHTML = '<div class="note" style="margin:0">未读取到该区域灯效参数</div>';
      return;
    }

    var modeName = (P.LIGHT_MODE_MAP[L.mode] || {}).name || '未知模式';
    $('#modeHint').textContent = modeName;
    var stateHint = $('#lightStateHint');
    if (stateHint) {
      stateHint.textContent = L.open
        ? '亮度 ' + L.brightness + '% · 速度 ' + L.speed + '%'
        : '灯光已关闭';
    }
    var cur = (L.palette || [])[L.colorIndex || 0] || { r: 255, g: 255, b: 255 };
    var pc = $('#previewColor');
    pc.innerHTML = '';
    var sw = el('span', 'swatch');
    sw.style.width = '11px';
    sw.style.height = '11px';
    sw.style.borderRadius = '3px';
    sw.style.display = 'inline-block';
    sw.style.background = rgbToHex(cur);
    pc.appendChild(sw);
    pc.appendChild(document.createTextNode(' ' + rgbToHex(cur)));

    // 模式
    var grid = $('#modeGrid');
    grid.innerHTML = '';
    P.LIGHT_MODES.forEach(function (m) {
      var b = el('button', 'mode' + (L.mode === m.id ? ' is-active' : ''), m.name);
      b.onclick = function () { applyLighting({ mode: m.id }, true); };
      grid.appendChild(b);
    });

    // 数值
    $('#lightBrightness').value = L.brightness;
    $('#lightBrightnessNum').value = L.brightness;
    $('#lightSpeed').value = L.speed;
    $('#lightSpeedNum').value = L.speed;
    $('#lightOpen').checked = !!L.open;

    // 色板
    var sws = $('#swatches');
    sws.innerHTML = '';
    (L.palette || []).forEach(function (c, i) {
      var d = el('div', 'swatch' + (i === (L.colorIndex || 0) ? ' is-active' : ''));
      d.style.background = rgbToHex(c);
      d.title = '颜色 ' + (i + 1) + ' ' + rgbToHex(c);
      d.onclick = function () {
        applyLighting({ colorIndex: i }, true);
      };
      sws.appendChild(d);
    });

    $('#rgbR').value = cur.r;
    $('#rgbG').value = cur.g;
    $('#rgbB').value = cur.b;
    $('#colorPicker').value = rgbToHex(cur).toLowerCase();
    $('#colorHex').value = rgbToHex(cur);
  }

  // ==================================================================
  // 按键
  // ==================================================================
  function bindKeys() {
    $('#layerSelect').onchange = function () {
      var layer = +this.value;
      runAction('读取按键布局', function () {
        return DS.readLayout(layer).then(function () {
          ui.dirty = {};
          renderKeys();
        });
      }, { success: false }).catch(function () { });
    };

    $('#btnRestoreLayout').onclick = function () {
      confirmDialog('恢复默认按键', '将当前层的所有按键恢复为出厂默认功能，并立即写入键盘。', '恢复默认')
        .then(function (ok) {
          if (!ok) return;
          runAction('恢复默认按键', function () {
            return DS.restoreLayout(+$('#layerSelect').value, function (done, total) {
              progress(true, '恢复第 ' + done + '/' + total + ' 行', (done / total) * 100);
            });
          }).then(function () {
            progress(false);
            ui.dirty = {};
            renderKeys();
          }).catch(function () { progress(false); });
        });
    };

    $('#btnCloseKeyEditor').onclick = function () {
      $('#keyEditorCard').classList.add('hidden');
      ui.selectedKey = null;
      renderKeys();
    };

    $('#keySearch').oninput = function () {
      ui.keySearch = this.value.trim().toLowerCase();
      renderKeyList();
    };
  }

  function renderKeys() {
    var s = DS.state;
    if (!s.layout || !s.layout.rows.length) {
      var box = $('#keyboard');
      box.innerHTML = '';
      box.appendChild(el('div', 'empty', DS.isReady() ? '未读取到按键布局' : '请先连接设备'));
      return;
    }
    mountKeyboard($('#keyboard'), s.layout, {
      interactive: true,
      dirty: ui.dirty,
      selected: ui.selectedKey
    });
  }

  function openKeyEditor(k) {
    ui.selectedKey = k;
    var card = $('#keyEditorCard');
    card.classList.remove('hidden');
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    $('#keyEditorPos').textContent = '行 ' + (k.row + 1) + ' · 列 ' + (k.col + 1);
    updateKeyInfo(k);

    var cats = [
      ['basic', '基础'], ['special', '特殊'], ['media', '多媒体'], ['mouse', '鼠标'],
      ['lighting', '灯光'], ['control', '控制'], ['trimode', '三模'], ['system', '系统'],
      ['macro', '宏'], ['all', '全部']
    ];
    var tabs = $('#keyCatTabs');
    tabs.innerHTML = '';
    cats.forEach(function (c) {
      var b = el('button', ui.keyCat === c[0] ? 'is-active' : '', c[1]);
      b.onclick = function () {
        ui.keyCat = c[0];
        $$('#keyCatTabs button').forEach(function (x) { x.classList.remove('is-active'); });
        b.classList.add('is-active');
        renderKeyList();
      };
      tabs.appendChild(b);
    });

    $('#keySearch').value = ui.keySearch;
    renderKeyList();
    renderKeys();
  }

  function updateKeyInfo(k) {
    var info = KEYMAP[k.code];
    $('#keyCurrentName').textContent = info ? (info.label || info.name) : (k.code === 0 ? '空键' : '未识别');
    $('#keyCurrentHex').textContent = '0x' + k.code.toString(16).toUpperCase().padStart(4, '0');
  }

  function renderKeyList() {
    var list = $('#keyList');
    list.innerHTML = '';
    var items = KEYCODES.filter(function (k) {
      if (ui.keyCat !== 'all' && k.cat !== ui.keyCat) return false;
      if (ui.keySearch) {
        var hay = (k.name + ' ' + (k.label || '') + ' ' + k.hex).toLowerCase();
        if (hay.indexOf(ui.keySearch) === -1) return false;
      }
      return true;
    });

    if (!items.length) {
      list.appendChild(el('div', 'note', '没有匹配的按键'));
      return;
    }
    items.slice(0, 300).forEach(function (k) {
      var b = el('button', 'keyitem' + (ui.selectedKey && ui.selectedKey.code === k.code ? ' is-active' : ''),
        k.label || k.name);
      b.title = k.name + ' · ' + k.hex;
      b.onclick = function () { assignKey(k); };
      list.appendChild(b);
    });
  }

  function assignKey(k) {
    var sel = ui.selectedKey;
    if (!sel) return;
    var layer = +$('#layerSelect').value;
    runAction('修改按键', function () {
      return DS.setKeycode(layer, sel.row, sel.col, k.code).then(function () {
        sel.code = k.code;
        ui.dirty[sel.row + ':' + sel.col] = true;
        updateKeyInfo(sel);
        renderKeys();
      });
    }).catch(function () { });
  }

  // ==================================================================
  // 性能
  // ==================================================================
  var perfState = { row: null, col: null, data: null };

  function bindPerformance() {
    function link(rangeId, numId) {
      var r = $('#' + rangeId), n = $('#' + numId);
      r.oninput = function () { n.value = this.value; };
      n.oninput = function () {
        var v = parseFloat(this.value);
        if (!isNaN(v)) r.value = v;
      };
    }
    link('perfTrigger', 'perfTriggerNum');
    link('perfRelease', 'perfReleaseNum');
    link('perfRtPress', 'perfRtPressNum');
    link('perfRtRelease', 'perfRtReleaseNum');
    link('perfDeadPress', 'perfDeadPressNum');
    link('perfDeadRelease', 'perfDeadReleaseNum');

    $('#perfMode').onclick = function (e) {
      var b = e.target.closest('button[data-mode]');
      if (!b) return;
      $$('#perfMode button').forEach(function (x) { x.classList.remove('is-active'); });
      b.classList.add('is-active');
    };

    $('#btnPerfRead').onclick = function () { loadPerfKey(true); };
    $('#btnPerfApply').onclick = function () { applyPerf(); };

    $('#btnCalibStart').onclick = function () {
      confirmDialog('开始校准', '校准期间请勿触碰按键。现在开始？', '开始').then(function (ok) {
        if (!ok) return;
        runAction('开始校准', function () {
          return DS.startCalibration().then(function () {
            $('#perfCalibState').textContent = '校准中';
          });
        }, { success: false }).then(function () {
          toast('已开始校准，请勿按键', 'warn');
        }).catch(function () { });
      });
    };

    $('#btnCalibStop').onclick = function () {
      runAction('结束校准', function () {
        return DS.stopCalibration().then(function () {
          $('#perfCalibState').textContent = '已完成';
        });
      }).catch(function () { });
    };
  }

  function renderPerformance() {
    var s = DS.state;
    var on = !!(s.feature && s.feature.axisType.magnetic);
    $('#navPerf').classList.toggle('hidden', !on);
    if (!on) {
      if (ui.view === 'performance') switchView('overview');
      return;
    }
    if (!s.layout) return;

    // 可视化选键键盘
    mountKeyboard($('#perfKeyboard'), s.layout, {
      interactive: true,
      selected: perfState.row == null ? null : { row: perfState.row, col: perfState.col },
      onKeyClick: function (k) {
        perfState.row = k.row;
        perfState.col = k.col;
        $('#perfSelected').textContent = keyLabel(k) + ' · 行' + (k.row + 1) + ' 列' + (k.col + 1);
        renderPerformance();   // 重绘选中态并加载该键参数
        toast('已选择 ' + keyLabel(k), 'ok');
      }
    });

    // 首次进入默认选中第一个按键
    if (perfState.row == null) {
      var first = null;
      s.layout.rows.some(function (r) {
        return r.keys.some(function (k) {
          if (k.type === 'empty' || k.type === 'screen' || k.code === 0) return false;
          first = k;
          return true;
        });
      });
      if (first) {
        perfState.row = first.row;
        perfState.col = first.col;
        $('#perfSelected').textContent = keyLabel(first) + ' · 行' + (first.row + 1) + ' 列' + (first.col + 1);
        renderPerformance();
        return;
      }
    }

    var cur = null;
    s.layout.rows.forEach(function (r) {
      r.keys.forEach(function (k) { if (k.row === perfState.row && k.col === perfState.col) cur = k; });
    });
    if (cur) $('#perfSelected').textContent = keyLabel(cur) + ' · 行' + (cur.row + 1) + ' 列' + (cur.col + 1);
    loadPerfKey(false);
  }

  function keyLabel(k) {
    var info = KEYMAP[k.code];
    if (info) return info.label || info.name;
    return k.code === 0 ? '空键' : '0x' + k.code.toString(16).toUpperCase();
  }

  function loadPerfKey(notify) {
    if (perfState.row == null) return;
    DS.getPerformance(perfState.row, perfState.col).then(function (d) {
      perfState.data = d;
      var max = d.axisRangeMax > 0.2 ? d.axisRangeMax : 3.4;
      ['perfTrigger', 'perfRelease'].forEach(function (id) {
        $('#' + id).max = max;
        $('#' + id + 'Num').max = max;
      });
      setVal('perfTrigger', d.normalPress);
      setVal('perfRelease', d.normalRelease);
      setVal('perfRtPress', d.rtPress || 0.1);
      setVal('perfRtRelease', d.rtRelease || 0.1);
      setVal('perfDeadPress', d.pressDeadStroke);
      setVal('perfDeadRelease', d.releaseDeadStroke);

      $$('#perfMode button').forEach(function (b) {
        b.classList.toggle('is-active', +b.dataset.mode === d.mode);
      });
      $('#perfAxisInfo').textContent = '轴体 #' + d.axis + ' · 行程 0–' + (d.axisRangeMax || max) + 'mm';
      if (notify) toast('已读取该键参数', 'ok');
      setStatus('ok', DS.state.mode === 'demo' ? '演示模式' : '已连接');
    }).catch(function (err) {
      toast('读取触发参数失败：' + err.message, 'err');
    });
  }

  function setVal(id, v) {
    $('#' + id).value = v;
    $('#' + id + 'Num').value = v;
  }

  function applyPerf() {
    var d = perfState.data;
    if (!d) { toast('请先读取该键参数', 'warn'); return; }
    var modeBtn = $('#perfMode button.is-active');
    var payload = Object.assign({}, d, {
      mode: modeBtn ? +modeBtn.dataset.mode : d.mode,
      normalPress: parseFloat($('#perfTrigger').value),
      normalRelease: parseFloat($('#perfRelease').value),
      rtPress: parseFloat($('#perfRtPress').value),
      rtRelease: parseFloat($('#perfRtRelease').value),
      pressDeadStroke: parseFloat($('#perfDeadPress').value),
      releaseDeadStroke: parseFloat($('#perfDeadRelease').value)
    });
    runAction('应用触发参数', function () {
      return DS.setPerformance(payload).then(function (back) { perfState.data = back; });
    }).catch(function () { });
  }

  // ==================================================================
  // 设置
  // ==================================================================
  function bindSettings() {
    $('#btnSaveSettings').onclick = function () { doSave('All'); };
    $('#btnSaveParam').onclick = function () { doSave($('#saveScope').value); };

    $('#btnReset').onclick = function () {
      var scope = $('#resetScope').value;
      confirmDialog('恢复出厂设置',
        '将清除' + (scope === 'All' ? '全部设置' : '所选分区的设置') + '，且无法撤销。',
        '恢复出厂').then(function (ok) {
          if (!ok) return;
          runAction('恢复出厂', function () {
            return DS.resetFactory(scope).then(function () { return refreshAll(false); });
          }).catch(function () { });
        });
    };

    $('#btnExport').onclick = function () {
      if (!DS.isReady()) { toast('请先连接设备', 'warn'); return; }
      var content = JSON.stringify(DS.exportSnapshot(), null, 2);
      window.desktop.config.save('ak980max-config.json', content).then(function (r) {
        if (r.ok) toast('已导出', 'ok');
        else if (!r.canceled) toast('导出失败：' + r.error, 'err');
      });
    };

    $('#btnImport').onclick = function () {
      if (!DS.isReady()) { toast('请先连接设备', 'warn'); return; }
      window.desktop.config.load().then(function (r) {
        if (!r.ok) {
          if (!r.canceled) toast('读取失败：' + r.error, 'err');
          return;
        }
        var snap;
        try { snap = JSON.parse(r.content); } catch (e) { toast('配置文件格式错误', 'err'); return; }
        if (snap.schema !== 'ak980maxv2.driver/1') { toast('不是本客户端导出的配置', 'err'); return; }
        confirmDialog('导入配置', '将把文件中的设置逐项写入键盘并覆盖现有值。', '写入').then(function (ok) {
          if (!ok) return;
          runAction('导入配置', function () {
            return DS.applySnapshot(snap, function (p) {
              progress(true, p.name + '（' + p.index + '/' + p.total + '）', (p.index / p.total) * 100);
            }).then(function () {
              progress(false);
              return refreshAll(false);
            });
          });
        });
      });
    };

    $('#sleepRange').oninput = function () {
      var m = +this.value;
      $('#sleepValue').textContent = m ? m + ' 分钟' : '不自动休眠';
    };
    $('#sleepRange').onchange = function () {
      var m = +this.value;
      runAction('设置休眠时间', function () {
        return DS.setSleepTime(m * 60);
      }, { success: false }).then(function () {
        toast(m ? '休眠已设为 ' + m + ' 分钟' : '已关闭休眠', 'ok');
      }).catch(function () { });
    };
  }

  function renderSettings() {
    var s = DS.state.settings;

    var rg = $('#rateGroup');
    rg.innerHTML = '';
    var rates = (s.rateList && s.rateList.length) ? s.rateList : Object.keys(P.REPORT_RATE).map(function (v) {
      return { value: +v, label: P.REPORT_RATE[v] };
    });
    rates.forEach(function (r) {
      var b = el('button', s.rate && s.rate.value === r.value ? 'is-active' : '', r.label);
      b.onclick = function () {
        runAction('设置回报率', function () {
          return DS.setRate(r.value).then(renderSettings);
        }, { success: false }).then(function () {
          toast('回报率已切换为 ' + r.label, 'ok');
        }).catch(function () { });
      };
      rg.appendChild(b);
    });

    $$('#systemGroup button').forEach(function (b) {
      b.classList.toggle('is-active', !!s.system && s.system.label === b.dataset.sys);
      b.onclick = function () {
        runAction('切换系统布局', function () {
          return DS.setSystem(b.dataset.sys === 'MAC' ? 1 : 0).then(renderSettings);
        }, { success: false }).then(function () {
          toast('已切换到 ' + b.dataset.sys, 'ok');
        }).catch(function () { });
      };
    });

    var list = $('#configList');
    list.innerHTML = '';
    var names = (s.configNames && s.configNames.length) ? s.configNames : ['配置一', '配置二', '配置三', '配置四'];
    for (var i = 0; i < 4; i++) {
      (function (idx) {
        var row = el('div', 'config' + (s.configIndex === idx ? ' is-active' : ''));
        row.appendChild(el('div', 'config__idx', String(idx + 1)));

        var input = el('input');
        input.value = names[idx] || ('配置' + (idx + 1));
        input.maxLength = 32;
        input.onchange = function () {
          var v = input.value.trim() || ('配置' + (idx + 1));
          runAction('重命名配置', function () {
            return DS.setConfigName(idx, v).then(function () { names[idx] = v; });
          }, { success: false }).then(function () {
            toast('已命名为「' + v + '」', 'ok');
          }).catch(function () { });
        };
        row.appendChild(input);

        var b = el('button', 'btn btn--sm ' + (s.configIndex === idx ? 'btn--primary' : 'btn--quiet'),
          s.configIndex === idx ? '使用中' : '切换');
        b.disabled = s.configIndex === idx;
        b.onclick = function () {
          runAction('切换配置', function () {
            return DS.setConfig(idx).then(function () { return refreshAll(false); });
          }, { success: false }).then(function () {
            toast('已切换到配置 ' + (idx + 1), 'ok');
          }).catch(function () { });
        };
        row.appendChild(b);
        list.appendChild(row);
      })(i);
    }

    var m = s.sleepSeconds != null ? Math.round(s.sleepSeconds / 60) : 0;
    $('#sleepRange').value = clamp(m, 0, 30);
    $('#sleepValue').textContent = m ? m + ' 分钟' : '不自动休眠';
  }

  // ==================================================================
  // 日志 / 关于
  // ==================================================================
  function bindLogs() {
    $('#btnClearLog').onclick = function () { $('#logView').innerHTML = ''; };
    $('#btnCopyLog').onclick = function () {
      navigator.clipboard.writeText($('#logView').innerText).then(function () {
        toast('日志已复制', 'ok');
      }).catch(function () { toast('复制失败', 'err'); });
    };
  }

  function renderAbout() {
    var kv = $('#aboutKv');
    kv.innerHTML = '';
    var cfg = (window.__DEVICES__ && window.__DEVICES__.devices) || [];
    var target = cfg.filter(function (d) { return !d.hidden; })[0] || {};
    [
      ['客户端版本', APP.version || '1.0.0'],
      ['Electron', APP.electron || '—'],
      ['Chromium', APP.chrome || '—'],
      ['WebHID', AK.transport.isWebHidSupported() ? '可用' : '不可用'],
      ['支持型号', target.model || 'AK980 MAX V2'],
      ['识别依据', 'VID 0x1CA6 / PID 0x' + ((target.productId || 0) ? target.productId.toString(16).toUpperCase() : '541C')]
    ].forEach(function (r) {
      kv.appendChild(el('dt', null, r[0]));
      kv.appendChild(el('dd', null, r[1]));
    });
  }

  document.addEventListener('DOMContentLoaded', init);
  window.AKUI = { toast: toast, logLine: logLine, setStatus: setStatus, mountKeyboard: mountKeyboard };
})(typeof window !== 'undefined' ? window : globalThis);
