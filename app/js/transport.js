/**
 * transport.js — HID 传输层
 * ------------------------------------------------------------------
 * 负责：设备枚举/授权、打开、发送 64 字节报告、接收 inputreport、
 *       请求-响应配对、超时与重试、断线检测。
 *
 * 真实设备：WebHID（Chromium 内置，Electron 同样支持，与网页驱动同一套 API）
 * 演示模式：MockTransport，用于无硬件时预览界面与联调协议
 * ------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  var AK = global.AK = global.AK || {};
  var P = AK.protocol;

  var EVENTS = { LOG: 'log', STATUS: 'status' };

  // ------------------------------------------------------------------
  // 事件总线
  // ------------------------------------------------------------------
  function Emitter() {
    this._h = {};
  }
  Emitter.prototype.on = function (evt, fn) {
    (this._h[evt] = this._h[evt] || []).push(fn);
    return this;
  };
  Emitter.prototype.off = function (evt, fn) {
    var list = this._h[evt];
    if (!list) return this;
    this._h[evt] = list.filter(function (f) { return f !== fn; });
    return this;
  };
  Emitter.prototype.emit = function (evt, payload) {
    (this._h[evt] || []).forEach(function (fn) {
      try { fn(payload); } catch (e) { console.error('[emit]', evt, e); }
    });
  };

  function hex(bytes, limit) {
    var arr = Array.prototype.slice.call(bytes, 0, limit || 16);
    return arr.map(function (b) { return b.toString(16).padStart(2, '0'); }).join(' ').toUpperCase();
  }

  // 演示模式的持久化：浏览器用 localStorage，Node 环境退回内存
  var mockStore = (function () {
    var mem = {};
    var ok = typeof localStorage !== 'undefined';
    try { ok = ok && !!localStorage.getItem; } catch (e) { ok = false; }
    return {
      get: function (k) { return ok ? localStorage.getItem(k) : (mem[k] == null ? null : mem[k]); },
      set: function (k, v) { if (ok) localStorage.setItem(k, v); else mem[k] = v; }
    };
  })();

  // ==================================================================
  // WebHID 传输
  // ==================================================================
  function HidTransport(deviceConfig) {
    Emitter.call(this);
    this.cfg = deviceConfig;
    this.device = null;
    this.filter = null;
    this.closed = false;
    this._onReport = this._handleReport.bind(this);
    this._onDisconnect = this._handleDisconnect.bind(this);
    this._queue = [];
    this._resolvers = [];
    this._sending = false;
  }
  HidTransport.prototype = Object.create(Emitter.prototype);
  HidTransport.prototype.constructor = HidTransport;

  HidTransport.isSupported = function () {
    return typeof navigator !== 'undefined' && !!navigator.hid;
  };

  HidTransport.prototype.makeFilter = function (all, opts) {
    var o = opts || {};
    if (o.vendorOnly && this.cfg) {
      // 只限定厂商，允许同厂商不同 PID（批次 / 修订版）
      return [{ vendorId: this.cfg.vendorId, usagePage: this.cfg.usagePage, usage: this.cfg.usage }];
    }
    var list = all || [this.cfg];
    return list.map(function (d) {
      return {
        vendorId: d.vendorId,
        productId: d.productId,
        usagePage: d.usagePage,
        usage: d.usage
      };
    });
  };

  /** 请求浏览器授权（触发系统/应用内设备选择） */
  HidTransport.prototype.request = function (allDevices, opts) {
    var self = this;
    if (!HidTransport.isSupported()) {
      return Promise.reject(new Error('当前环境不支持 WebHID，请使用内置 Chromium 客户端运行'));
    }
    return navigator.hid.requestDevice({ filters: this.makeFilter(allDevices, opts) }).then(function (devices) {
      if (!devices || !devices.length) throw new Error('未选择设备');
      var dev = devices[0];
      self.emit(EVENTS.LOG, '已授权设备：' + (dev.productName || '未知') + ' (VID 0x' + dev.vendorId.toString(16).toUpperCase() +
        ' / PID 0x' + dev.productId.toString(16).toUpperCase() + ')');
      return dev;
    });
  };

  /** 判断设备是否包含厂商自定义集合（0xFFB0 / usage 1），这是协议通道 */
  HidTransport.prototype.hasVendorCollection = function (dev, page, use) {
    var p = page == null ? (this.cfg && this.cfg.usagePage) || 65456 : page;
    var u = use == null ? (this.cfg && this.cfg.usage) || 1 : use;
    var cols = (dev && dev.collections) || [];
    for (var i = 0; i < cols.length; i++) {
      if (cols[i].usagePage === p && (u == null || cols[i].usage === u)) return true;
    }
    return false;
  };

  /** 已授权设备列表：优先返回带厂商集合的接口 */
  HidTransport.prototype.enumerate = function (allDevices, opts) {
    var self = this;
    var o = opts || {};
    if (!HidTransport.isSupported()) return Promise.resolve([]);
    return navigator.hid.getDevices().then(function (devices) {
      var vendorOnly = !!o.vendorOnly;
      var cfg = self.cfg || {};
      var candidates = devices.filter(function (d) {
        return vendorOnly ? d.vendorId === cfg.vendorId : (allDevices || [cfg]).some(function (w) {
          return d.vendorId === w.vendorId && d.productId === w.productId;
        });
      });
      // 只保留真正带 0xFFB0 集合的接口；没有时退回全部候选
      var vendorIfaces = candidates.filter(function (d) { return self.hasVendorCollection(d); });
      var list = vendorIfaces.length ? vendorIfaces : candidates;
      // 同型号优先
      list.sort(function (a, b) {
        var am = a.productId === cfg.productId ? 1 : 0;
        var bm = b.productId === cfg.productId ? 1 : 0;
        return bm - am;
      });
      return list;
    });
  };

  /** 打开设备并挂载监听 */
  HidTransport.prototype.open = function (device) {
    var self = this;
    var target = device || this.device;
    if (!target) return Promise.reject(new Error('没有可用的设备对象'));
    this.closed = false;
    var ready = target.opened ? Promise.resolve() : target.open();
    return ready.then(function () {
      self.device = target;
      target.removeEventListener('inputreport', self._onReport);
      target.addEventListener('inputreport', self._onReport);
      target.removeEventListener('disconnect', self._onDisconnect);
      target.addEventListener('disconnect', self._onDisconnect);
      self.emit(EVENTS.STATUS, { state: 'connected', device: self.describe(target) });
      return self.describe(target);
    });
  };

  HidTransport.prototype.describe = function (d) {
    var dev = d || this.device || {};
    var cols = dev.collections || [];
    var target = this.cfg || {};
    var vendorCol = null;
    for (var i = 0; i < cols.length; i++) {
      if (cols[i].usagePage === target.usagePage && cols[i].usage === target.usage) { vendorCol = cols[i]; break; }
    }
    return {
      vendorId: dev.vendorId,
      productId: dev.productId,
      productName: dev.productName || target.model,
      serialNumber: dev.serialNumber || '',
      collections: cols.length,
      usagePage: vendorCol ? vendorCol.usagePage : ((cols[0] && cols[0].usagePage) || -1),
      hasVendorCollection: !!vendorCol
    };
  };

  HidTransport.prototype.close = function () {
    var self = this;
    this.closed = true;
    this._queue = [];
    this._resolvers.splice(0).forEach(function (r) { r(null); });
    if (!this.device) return Promise.resolve();
    var dev = this.device;
    this.device = null;
    try {
      dev.removeEventListener('inputreport', self._onReport);
      dev.removeEventListener('disconnect', self._onDisconnect);
    } catch (e) { /* ignore */ }
    return dev.close().catch(function () { });
  };

  HidTransport.prototype._handleDisconnect = function (e) {
    this.emit(EVENTS.STATUS, { state: 'disconnected', device: this.describe(e.device || this.device) });
    this.device = null;
  };

  HidTransport.prototype._handleReport = function (event) {
    var data;
    try {
      var dv = event.data;
      data = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
      data = new Uint8Array(data); // 复制，避免底层缓冲区复用
    } catch (e) {
      return;
    }
    this.emit(EVENTS.LOG, '← ' + hex(data, 12) + (data.length > 12 ? ' …' : ''));

    // 优先交给匹配的等待者（按 类别+子命令 匹配，避免迟到回包被下一条命令误收）
    for (var i = 0; i < this._resolvers.length; i++) {
      var w = this._resolvers[i];
      if (!w.match || w.match(data)) {
        this._resolvers.splice(i, 1);
        if (!w.done) {
          w.done = true;
          clearTimeout(w.timer);
          w.resolve(data);
        }
        return;
      }
    }
    // 无匹配等待者：暂存（供紧接着的同命令取用）
    this._queue.push({ data: data, time: Date.now() });
    if (this._queue.length > 60) this._queue.shift();
  };

  /** 与请求报文匹配：类别与子命令一致 */
  function makeMatcher(packet) {
    return function (res) {
      return res && res.length >= 2 && res[0] === packet[0] && res[1] === packet[1];
    };
  }

  HidTransport.prototype._waitResponse = function (timeout, sendTime, matcher) {
    var self = this;
    return new Promise(function (resolve) {
      // 1) 队列中已存在匹配回包 → 直接取用
      for (var i = 0; i < self._queue.length; i++) {
        if (matcher(self._queue[i].data)) {
          var hit = self._queue.splice(i, 1)[0];
          return resolve(hit.data);
        }
      }
      // 2) 注册等待者
      var w = { match: matcher, resolve: resolve, done: false, timer: null };
      w.timer = setTimeout(function () {
        if (w.done) return;
        w.done = true;
        var idx = self._resolvers.indexOf(w);
        if (idx !== -1) self._resolvers.splice(idx, 1);
        resolve(null);
      }, Math.max(0, timeout));
      self._resolvers.push(w);
    });
  };

  /** 发送单包并等待响应；超时可重试 */
  HidTransport.prototype.transceive = function (packet, options) {
    var self = this;
    var opt = options || {};
    var timeout = opt.timeout || 1200;
    var retries = opt.retries == null ? 1 : opt.retries;
    var matcher = makeMatcher(packet);

    function attempt(n) {
      if (!self.device || self.closed) return Promise.reject(new Error('设备未连接'));
      var sendTime = Date.now();
      self.emit(EVENTS.LOG, '→ ' + hex(packet, 12) + (packet.length > 12 ? ' …' : ''));
      return self.device.sendReport(0, packet).then(function () {
        return self._waitResponse(timeout, sendTime, matcher);
      }).then(function (res) {
        if (res) return res;
        if (n < retries) {
          self.emit(EVENTS.LOG, '无响应，重试 ' + (n + 1) + '/' + retries);
          return attempt(n + 1);
        }
        throw new Error('设备无响应（超时 ' + timeout + 'ms）');
      }).catch(function (err) {
        if (n < retries && /timeout|无响应/i.test(err.message || '')) {
          return attempt(n + 1);
        }
        throw err;
      });
    }
    return attempt(0);
  };

  /** 仅发送不等待（用于逐帧直驱、大量写入） */
  HidTransport.prototype.send = function (packet) {
    if (!this.device) return Promise.reject(new Error('设备未连接'));
    this.emit(EVENTS.LOG, '→(noack) ' + hex(packet, 12));
    return this.device.sendReport(0, packet);
  };

  // ==================================================================
  // 演示模式（无硬件）
  // ==================================================================
  function MockTransport(cfg) {
    Emitter.call(this);
    this.cfg = cfg;
    this.device = null;
    this._state = null;
    this._storeKey = 'ak980.mock.state.v2';
  }
  MockTransport.prototype = Object.create(Emitter.prototype);
  MockTransport.prototype.constructor = MockTransport;

  MockTransport.prototype._defaults = function () {
    var rows = (this.cfg.layout && this.cfg.layout.rows) || 6;
    var cols = (this.cfg.layout && this.cfg.layout.cols) || 21;
    var palette = [];
    for (var i = 0; i < 8; i++) palette.push({ r: 255, g: 90, b: 40, h: 0 });
    var layout = {};
    var base = [0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F,
      0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18];
    for (var r = 0; r < rows; r++) {
      var codes = [];
      for (var c = 0; c < cols; c++) codes.push(base[(r * cols + c) % base.length] + (r * 3));
      layout['0_' + r] = codes;
    }
    return {
      protocol: { mainVersion: 1, subVersion: 3, hardwareVersion: 1, softwareVersion: 3 },
      info: {
        type: 1, subType: 2, boardId: 0x0C084028,
        appVersion: '1.2.6.0', pcbVersion: '1-0-2-0', runModeVersion: 2,
        // 设备以「每字节一个数字」的形式上报 SN，这里保持一致
        sn: '202407180001', timestamp: '2024-07-18'
      },
      feature: {
        axisType: { mechanical: true, magnetic: false, optical: false, inductive: false, magnetic3D: false },
        connection: { usb: true, mode2_4G: true, ble: true, usb3: false },
        basic: { rgbLighting: true, knob: true },
        extended: {
          smallScreen: false, fullScreen: false, hapticFeedback: false,
          voicePlayback: false, voiceRecognition: false, gamepad: false, dotMatrix: false
        }
      },
      rate: 3,
      rateList: [0, 1, 2, 3, 4, 5, 6],
      system: 0,
      config: 0,
      configNames: ['配置1', '配置2', '配置3', '配置4'],
      sleepSeconds: 600,
      macroSpace: { macroCount: 0, macroNumber: 0 },
      doubleLighting: 0,
      areas: [0, 1],
      lighting: {
        0: { area: 0, config: 0, open: 1, mode: 2, brightness: 80, speed: 55, direction: 0, colorIndex: 1, palette: palette },
        1: { area: 1, config: 0, open: 1, mode: 14, brightness: 70, speed: 40, direction: 0, colorIndex: 2, palette: palette }
      },
      layout: layout,
      version: 1
    };
  };

  MockTransport.prototype._load = function () {
    if (this._state) return this._state;
    var raw = null;
    try { raw = mockStore.get(this._storeKey); } catch (e) { raw = null; }
    if (raw) {
      try {
        this._state = JSON.parse(raw);
      } catch (e) { this._state = this._defaults(); }
    } else {
      this._state = this._defaults();
    }
    return this._state;
  };

  MockTransport.prototype._save = function () {
    try { mockStore.set(this._storeKey, JSON.stringify(this._state)); } catch (e) { }
  };

  MockTransport.prototype.reset = function () {
    this._state = this._defaults();
    this._save();
  };

  MockTransport.prototype.open = function () {
    var self = this;
    this._load();
    return new Promise(function (resolve) {
      setTimeout(function () {
        self.device = { mock: true };
        self.emit(EVENTS.STATUS, { state: 'connected', device: self.describe() });
        resolve(self.describe());
      }, 160);
    });
  };

  MockTransport.prototype.describe = function () {
    return {
      vendorId: this.cfg.vendorId,
      productId: this.cfg.productId,
      productName: this.cfg.model + '（演示模式）',
      serialNumber: 'DEMO-0001',
      collections: 1,
      usagePage: this.cfg.usagePage
    };
  };

  MockTransport.prototype.close = function () {
    this.device = null;
    this.emit(EVENTS.STATUS, { state: 'disconnected', device: null });
    return Promise.resolve();
  };

  MockTransport.prototype.send = function (packet) {
    return this.transceive(packet);
  };

  MockTransport.prototype.transceive = function (packet) {
    var self = this;
    var s = this._load();
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        var res;
        try {
          res = self._handle(packet, s);
        } catch (e) {
          return reject(e);
        }
        if (!res) return reject(new Error('演示模式：不支持的命令 0x' + packet[0].toString(16)));
        self.emit(EVENTS.LOG, '→ ' + hex(packet, 10) + (packet.length > 10 ? ' …' : ''));
        self.emit(EVENTS.LOG, '← ' + hex(res, 10) + ' …');
        resolve(res);
      }, 24);
    });
  };

  MockTransport.prototype._handle = function (pkt, s) {
    var P2 = AK.protocol;
    var out = function (bytes) { return P2.build(bytes); };
    var cat = pkt[0], sub = pkt[1];
    var i, k;

    if (cat === 1) {
      if (sub === 1) return out([1, 1, s.protocol.mainVersion, s.protocol.subVersion, s.protocol.hardwareVersion, s.protocol.softwareVersion]);
      if (sub === 2) {
        var info = s.info;
        var b = [1, 2, info.type, info.subType,
          (info.boardId >>> 24) & 255, (info.boardId >>> 16) & 255, (info.boardId >>> 8) & 255, info.boardId & 255];
        info.appVersion.split('.').forEach(function (n) { b.push(+n & 255); });
        info.pcbVersion.split('-').forEach(function (n) { b.push(+n & 255); });
        b.push(info.runModeVersion);
        info.sn.split('').forEach(function (ch) { b.push(ch.charCodeAt(0)); });
        P2.encodeString(info.timestamp, 12).forEach(function (x) { b.push(x); });
        return out(b);
      }
      if (sub === 3) {
        var f = s.feature;
        var a = (f.axisType.mechanical ? 1 : 0) | (f.axisType.magnetic ? 2 : 0) | (f.axisType.optical ? 4 : 0) | (f.axisType.inductive ? 8 : 0) | (f.axisType.magnetic3D ? 16 : 0);
        var c2 = (f.connection.usb ? 1 : 0) | (f.connection.mode2_4G ? 2 : 0) | (f.connection.ble ? 4 : 0) | (f.connection.usb3 ? 8 : 0);
        var bf = (f.basic.rgbLighting ? 1 : 0) | (f.basic.knob ? 2 : 0);
        var ef = (f.extended.smallScreen ? 1 : 0) | (f.extended.fullScreen ? 2 : 0) | (f.extended.hapticFeedback ? 4 : 0) | (f.extended.voicePlayback ? 8 : 0) | (f.extended.voiceRecognition ? 16 : 0) | (f.extended.gamepad ? 32 : 0) | (f.extended.dotMatrix ? 64 : 0);
        return out([1, 3, a, c2, bf, ef]);
      }
      return null;
    }

    if (cat === 2) {
      switch (sub) {
        case 1: // reset
          this.reset();
          return out([2, 1, pkt[2], pkt[2]]);
        case 2: // save
          this._save();
          return out([2, 2, pkt[2], pkt[2]]);
        case 3:
          if (pkt[2] === 1) return out([2, 3, 1, s.config]);
          if (pkt[2] === 2) { s.config = pkt[3]; this._save(); return out([2, 3, 2, s.config]); }
          if (pkt[2] === 3) return out([2, 3, 3, pkt[3]].concat(P2.encodeString(s.configNames[pkt[3]] || '', 32)));
          if (pkt[2] === 4) {
            s.configNames[pkt[3]] = P2.decodeString(pkt.slice(4, 36));
            this._save();
            return out([2, 3, 4, pkt[3]]);
          }
          return null;
        case 4:
          if (pkt[2] === 1) return out([2, 4, 1, s.system]);
          if (pkt[2] === 2) { s.system = pkt[3]; this._save(); return out([2, 4, 2, s.system]); }
          return null;
        case 5:
          if (pkt[2] === 0) return out([2, 5, 0, s.rateList.length].concat(s.rateList));
          if (pkt[2] === 1) return out([2, 5, 1, s.rate]);
          if (pkt[2] === 2) { s.rate = pkt[3]; this._save(); return out([2, 5, 2, s.rate]); }
          return null;
        case 8:
          return out([2, 8, 0, s.areas.length].concat(s.areas));
        case 10:
          return out([2, 10, 0, s.doubleLighting]);
        case 12:
          return out([2, 12, 0, 500]);
        case 13:
          if (pkt[2] === 1) return out([2, 13, 1, s.sleepSeconds & 255, (s.sleepSeconds >> 8) & 255]);
          s.sleepSeconds = pkt[3] | (pkt[4] << 8);
          this._save();
          return out([2, 13, 0, pkt[3], pkt[4]]);
        case 14:
          return out([2, 14, 0, s.macroSpace.macroCount, s.macroSpace.macroNumber & 255, (s.macroSpace.macroNumber >> 8) & 255]);
      }
      return null;
    }

    if (cat === 5) {
      var area = pkt[2], cfg = pkt[3];
      var L = s.lighting[area] || (s.lighting[area] = { area: area, config: cfg, open: 1, mode: 1, brightness: 80, speed: 50, direction: 0, colorIndex: 1, palette: s.lighting[0].palette.slice() });
      if (sub === 1) {
        var b2 = [5, 1, area, cfg, L.open, L.mode, L.brightness, L.speed, L.direction, L.colorIndex];
        while (b2.length < 4) b2.push(0);
        for (var n = 0; n < 8; n++) {
          var col = L.palette[n] || { r: 0, g: 0, b: 0, h: 0 };
          b2.push(col.b & 255, col.g & 255, col.r & 255, col.h & 255);
        }
        return out(b2);
      }
      if (sub === 2) {
        // 同时兼容基础参数写入与调色板写入（调色板携带 32 字节颜色）
        if (pkt.length >= 36 && pkt.slice(4).some(function (x, idx) { return idx >= 6 && x !== 0; })) {
          for (var m = 0; m < 8; m++) {
            L.palette[m] = { b: pkt[4 + m * 4], g: pkt[5 + m * 4], r: pkt[6 + m * 4], h: pkt[7 + m * 4] };
          }
        } else {
          L.open = pkt[4];
          L.mode = pkt[5];
          L.brightness = pkt[6];
          L.speed = pkt[7];
          L.direction = pkt[8];
          L.colorIndex = pkt[9];
        }
        this._save();
        return out([5, 2, area, cfg, L.open, L.mode, L.brightness, L.speed, L.direction, L.colorIndex]);
      }
      return null;
    }

    if (cat === 10) {
      return out([10, pkt[1], pkt[2], pkt[3]]);
    }

    if (cat === 3) {
      var layer = pkt[2], row = pkt[3];
      if (sub === 5) {
        var style = [3, 5, row];
        var cols = (this.cfg.layout && this.cfg.layout.cols) || 21;
        for (var ci = 0; ci < 21; ci++) {
          var rr = row * 4, cc = ci * 4, ratio = 1;
          if (ci >= cols) { rr = 0; cc = 0; ratio = 0; }
          var v = ((rr & 31) << 11) | ((cc & 127) << 4) | (ratio & 15);
          style.push(v & 255, (v >> 8) & 255);
        }
        return out(style);
      }
      if (sub === 1) {
        var codes = s.layout[layer + '_' + row] || [];
        var b3 = [3, 1, layer, row];
        for (var x = 0; x < 21; x++) {
          var cv = codes[x] == null ? 0 : codes[x];
          b3.push(cv & 255, (cv >> 8) & 255);
        }
        return out(b3);
      }
      if (sub === 4) {
        var key2 = layer + '_' + row;
        s.layout[key2] = s.layout[key2] || [];
        s.layout[key2][pkt[4]] = pkt[5] | (pkt[6] << 8);
        this._save();
        return out([3, 4, layer, row, pkt[4], pkt[5], pkt[6]]);
      }
      if (sub === 3) {
        var arr = s.layout[layer + '_' + row] || [];
        var code3 = arr[pkt[4]] || 0;
        return out([3, 3, layer, row, pkt[4], code3 & 255, (code3 >> 8) & 255]);
      }
      if (sub === 6) {
        var d = s.layout['0_' + row] || [];
        var b4 = [3, 6, pkt[2], row];
        for (var y = 0; y < 21; y++) {
          var dv = d[y] == null ? 0 : d[y];
          b4.push(dv & 255, (dv >> 8) & 255);
        }
        return out(b4);
      }
      return null;
    }

    if (cat === 7) {
      if (sub === 1) return out([7, 1, pkt[2], pkt[3]]);
      if (sub === 2) return out([7, 2, pkt[2], pkt[3]]);
      if (sub === 3) return out([7, 3, pkt[2], 0, 0, 0, 0, 0, 0]);
      if (sub === 4) return out([7, 4, pkt[2], 1]);
      return null;
    }
    return null;
  };

  AK.transport = {
    EVENTS: EVENTS,
    Emitter: Emitter,
    HidTransport: HidTransport,
    MockTransport: MockTransport,
    hex: hex,
    isWebHidSupported: HidTransport.isSupported
  };
})(typeof window !== 'undefined' ? window : globalThis);
