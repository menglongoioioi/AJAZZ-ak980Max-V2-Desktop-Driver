/**
 * device.js — 设备业务层
 * ------------------------------------------------------------------
 * 把协议层封装为「读取配置 / 应用参数 / 保存 / 恢复」等业务操作，
 * 统一处理错误、状态提示与数据缓存。
 * ------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  var AK = global.AK = global.AK || {};
  var P = AK.protocol;

  function DeviceService(config) {
    this.config = config;                 // 全部设备表
    this.deviceCfg = null;                // 当前设备定义
    this.transport = null;
    this.state = {
      mode: 'idle',                       // idle | demo | connected | error
      device: null,
      info: null,
      protocol: null,
      feature: null,
      areas: [],
      lighting: {},                       // area -> {open,mode,brightness,speed,direction,colorIndex,palette}
      layout: null,                       // { rows:[{row, keys:[{row,col,ratio,type,code}]}], cols }
      layer: 0,
      settings: {
        rate: null, rateList: [], system: null,
        configIndex: 0, configNames: [], sleepSeconds: null,
        macroSpace: null, doubleLighting: 0
      },
      busy: false,
      lastError: null
    };
    this.listeners = {};
  }

  DeviceService.prototype.on = function (evt, fn) {
    (this.listeners[evt] = this.listeners[evt] || []).push(fn);
    return this;
  };
  DeviceService.prototype.emit = function (evt, data) {
    (this.listeners[evt] || []).forEach(function (fn) {
      try { fn(data); } catch (e) { console.error(e); }
    });
  };

  // ---------------- 连接管理 ----------------
  DeviceService.prototype.pickDeviceConfig = function (vid, pid) {
    var list = (this.config.devices || []).filter(function (d) { return !d.generic; });
    for (var i = 0; i < list.length; i++) {
      if (list[i].vendorId === vid && list[i].productId === pid) return list[i];
    }
    // 未收录的 PID：先查官方型号目录，再用通用配置工作
    var generic = (this.config.devices || []).filter(function (d) { return d.generic; })[0];
    if (!generic) return null;
    var g = Object.assign({}, generic);
    g.vendorId = vid;
    g.productId = pid;
    var hexPid = '0x' + pid.toString(16).toUpperCase();
    var catalog = (this.config.catalog || []).filter(function (c) { return c.pid === pid; })[0];
    if (catalog) {
      g.model = catalog.model;
      g.officialModel = catalog.model;
      g.projectCode = catalog.projectCode;
    } else {
      g.model = 'AJAZZ 键盘（' + hexPid + '）';
      g.officialModel = '';
      g.projectCode = hexPid;
    }
    return g;
  };

  DeviceService.prototype.defaultDevice = function () {
    var list = (this.config.devices || []).filter(function (d) { return !d.hidden; });
    return list[0] || null;
  };

  /** 连接真实设备；allowPrompt=false 时仅静默使用已授权设备 */
  DeviceService.prototype.connectReal = function (opts) {
    var self = this;
    var allowPrompt = !opts || opts.allowPrompt !== false;
    var T = AK.transport;
    if (!T.isWebHidSupported()) {
      return Promise.reject(new Error('当前运行环境不支持 WebHID'));
    }
    var all = (this.config.devices || []).filter(function (d) { return !d.hidden; });
    var vendorOnly = !!this.config.acceptVendorAny;
    this.deviceCfg = this.defaultDevice();
    var hid = new T.HidTransport(this.deviceCfg);
    this._bindTransportLog(hid);

    // 先尝试已授权设备，没有授权记录时按需发起授权请求
    return hid.enumerate(all, { vendorOnly: vendorOnly }).then(function (list) {
      if (list.length) return list[0];
      if (!allowPrompt) throw new Error('没有已授权的设备');
      return hid.request(all, { vendorOnly: vendorOnly });
    }).then(function (dev) {
      // 按实际 PID 匹配设备定义
      var cfg = self.pickDeviceConfig(dev.vendorId, dev.productId);
      if (cfg) {
        self.deviceCfg = cfg;
        hid.cfg = cfg;
      }
      self.state.pidKnown = !!(cfg && !cfg.generic);
      return hid.open(dev);
    }).then(function (desc) {
      self.transport = hid;
      self.state.mode = 'connected';
      self.state.device = desc;
      self.emit('status', { state: 'connected', device: desc });
      return desc;
    }).catch(function (err) {
      self.state.mode = 'error';
      self.state.lastError = err.message;
      self.emit('status', { state: 'error', message: err.message });
      throw err;
    });
  };

  /** 演示模式：无硬件预览与联调 */
  DeviceService.prototype.connectDemo = function () {
    var self = this;
    var T = AK.transport;
    var cfg = this.defaultDevice();
    this.deviceCfg = cfg;
    var mock = new T.MockTransport(cfg);
    this._bindTransportLog(mock);
    mock.on(T.EVENTS.STATUS, function (s) {
      if (s.state === 'disconnected') {
        self.state.mode = 'error';
        self.emit('status', { state: 'disconnected' });
      }
    });
    return mock.open().then(function (desc) {
      self.transport = mock;
      self.state.mode = 'demo';
      self.state.device = desc;
      self.emit('status', { state: 'connected', device: desc, demo: true });
      return desc;
    });
  };

  DeviceService.prototype._bindTransportLog = function (t) {
    var self = this;
    t.on(AK.transport.EVENTS.LOG, function (line) { self.emit('log', line); });
    if (t.on && t.constructor === AK.transport.HidTransport) {
      t.on(AK.transport.EVENTS.STATUS, function (s) {
        if (s.state === 'disconnected') {
          self.state.mode = 'error';
          self.emit('status', { state: 'disconnected' });
        }
      });
    }
  };

  DeviceService.prototype.disconnect = function () {
    var t = this.transport;
    this.transport = null;
    this.state.mode = 'idle';
    this.state.device = null;
    if (t) return t.close();
    return Promise.resolve();
  };

  DeviceService.prototype.isReady = function () {
    return !!this.transport;
  };

  // ---------------- 低层封装 ----------------
  DeviceService.prototype.rpc = function (packet, parse, timeout) {
    var self = this;
    if (!this.transport) return Promise.reject(new Error('设备未连接'));
    return this.transport.transceive(packet, { timeout: timeout || 800 }).then(function (res) {
      if (!res || !res.length) throw new Error('设备返回空数据');
      if (parse) return parse(res);
      return res;
    });
  };

  // ---------------- 读取全部配置 ----------------
  DeviceService.prototype.readAll = function (progress) {
    var self = this;
    var s = this.state;
    var steps = [];

    function step(name, fn) {
      steps.push({ name: name, fn: fn });
    }

    step('读取协议版本', function () {
      return self.rpc(P.device.getProtocol(), P.device.parseProtocol).then(function (r) { s.protocol = r; });
    });
    step('读取设备信息', function () {
      return self.rpc(P.device.getInfo(), P.device.parseInfo).then(function (r) { s.info = r; });
    });
    step('读取设备能力', function () {
      return self.rpc(P.device.getFeature(), P.device.parseFeature).then(function (r) { s.feature = r; });
    });
    step('读取灯效区域', function () {
      return self.rpc(P.global.getLightArea(), P.global.parseLightArea).then(function (r) {
        s.areas = r.length ? r : [{ value: 0, name: '主键区' }];
      }).catch(function () {
        s.areas = [{ value: 0, name: '主键区' }];
      });
    });
    step('读取双灯位信息', function () {
      return self.rpc(P.global.getDoubleLighting(), P.global.parseDoubleLighting).then(function (r) {
        s.settings.doubleLighting = r.doubleLighting;
      }).catch(function () { });
    });
    step('读取回报率', function () {
      return self.rpc(P.global.getRate(), P.global.parseRate).then(function (r) { s.settings.rate = r; }).catch(function () { });
    });
    step('读取回报率档位', function () {
      return self.rpc(P.global.getRateList(), P.global.parseRateList).then(function (r) { s.settings.rateList = r; }).catch(function () { });
    });
    step('读取系统布局', function () {
      return self.rpc(P.global.getSystem(), P.global.parseSystem).then(function (r) { s.settings.system = r; }).catch(function () { });
    });
    step('读取当前配置', function () {
      return self.rpc(P.global.getConfig(), P.global.parseConfig).then(function (r) { s.settings.configIndex = r.index; }).catch(function () { });
    });
    step('读取配置名称', function () {
      // 同名命令并行会让回包难以区分，这里按顺序逐个读取
      var chain = Promise.resolve();
      [0, 1, 2, 3].forEach(function (i) {
        chain = chain.then(function () {
          return self.rpc(P.global.getConfigName(i), P.global.parseConfigName).then(function (name) {
            s.settings.configNames[i] = name || ('配置' + (i + 1));
          }).catch(function () {
            s.settings.configNames[i] = s.settings.configNames[i] || ('配置' + (i + 1));
          });
        });
      });
      return chain;
    });
    step('读取休眠时间', function () {
      return self.rpc(P.global.getSleepTime(), P.global.parseSleepTime).then(function (r) {
        s.settings.sleepSeconds = r.seconds;
      }).catch(function () { });
    });
    step('读取宏空间', function () {
      return self.rpc(P.global.getMacroSpace(), P.global.parseMacroSpace).then(function (r) {
        s.settings.macroSpace = r;
      }).catch(function () { });
    });
    step('读取灯效参数', function () {
      var chain = Promise.resolve();
      s.areas.forEach(function (a) {
        chain = chain.then(function () {
          return self.readLighting(a.value).catch(function () { return null; });
        });
      });
      return chain;
    });
    step('读取按键布局', function () {
      return self.readLayout(s.layer).catch(function (e) {
        console.warn('读取按键布局失败', e);
      });
    });

    var idx = 0;
    function next() {
      if (idx >= steps.length) return Promise.resolve(s);
      var st = steps[idx++];
      if (progress) progress({ index: idx, total: steps.length, name: st.name });
      return Promise.resolve().then(st.fn).catch(function (err) {
        // 单项失败不阻断整体流程，记录后继续
        self.emit('log', '⚠ ' + st.name + ' 失败：' + err.message);
      }).then(next);
    }
    return next();
  };

  // ---------------- 灯效 ----------------
  // 说明：设备读回的 64 字节中，byte4..9 为基础参数；官方网页用同一条报文
  // 去解析 8 组调色板（byte4 起）与色彩校正，字段是重叠的，实际不可回读。
  // 因此调色板在本机持久化，写入时下发到键盘。
  var DEFAULT_PALETTE = [
    { r: 255, g: 90, b: 40, h: 0 },
    { r: 255, g: 42, b: 42, h: 0 },
    { r: 255, g: 190, b: 40, h: 0 },
    { r: 40, g: 220, b: 120, h: 0 },
    { r: 40, g: 200, b: 255, h: 0 },
    { r: 60, g: 90, b: 255, h: 0 },
    { r: 180, g: 70, b: 255, h: 0 },
    { r: 255, g: 255, b: 255, h: 0 }
  ];

  DeviceService.prototype._paletteKey = function (area) {
    var cfg = this.deviceCfg || {};
    return 'ak980.palette.v1.' + (cfg.productId || 0) + '.' + area;
  };

  DeviceService.prototype._loadPalette = function (area) {
    try {
      var raw = localStorage.getItem(this._paletteKey(area));
      if (raw) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr) && arr.length === 8) return arr;
      }
    } catch (e) { /* ignore */ }
    return DEFAULT_PALETTE.map(function (c) { return Object.assign({}, c); });
  };

  DeviceService.prototype._savePalette = function (area, colors) {
    try {
      localStorage.setItem(this._paletteKey(area), JSON.stringify(colors));
    } catch (e) { /* ignore */ }
  };

  DeviceService.prototype.readLighting = function (area) {
    var self = this;
    var s = this.state;
    var cfg = 0; // SingleLighting
    return this.rpc(P.lighting.getBase(area, cfg)).then(function (res) {
      var base = P.lighting.parseBase(res);
      s.lighting[area] = {
        area: area,
        config: base.config,
        open: base.open,
        mode: base.mode,
        brightness: base.brightness,
        speed: base.speed,
        direction: base.direction,
        colorIndex: base.colorIndex,
        palette: self._loadPalette(area)
      };
      return s.lighting[area];
    });
  };

  /** 应用灯效参数（单区域）：先写基础参数，再写调色板 */
  DeviceService.prototype.applyLighting = function (area, patch) {
    var self = this;
    var s = this.state;
    var cur = s.lighting[area];
    if (!cur) return Promise.reject(new Error('灯效数据尚未读取'));
    var next = Object.assign({}, cur, patch);
    return this.rpc(P.lighting.setBase({
      area: area,
      config: next.config || 0,
      open: next.open,
      mode: next.mode,
      brightness: next.brightness,
      speed: next.speed,
      direction: next.direction,     // 保留设备读回值，不做改动
      colorIndex: next.colorIndex
    })).then(function () {
      if (patch && patch.palette) {
        return self.rpc(P.lighting.setPalette(area, next.config || 0, next.palette)).then(function () {
          self._savePalette(area, next.palette);
        });
      }
    }).then(function () {
      s.lighting[area] = next;
      return next;
    });
  };

  /** 一键开/关灯 */
  DeviceService.prototype.setBlackout = function (on) {
    return this.rpc(P.lighting.blackout(on)).catch(function (err) {
      // 部分固件无回包，按无响应处理但仍视为成功
      if (/超时|无响应/.test(err.message)) return null;
      throw err;
    });
  };

  // ---------------- 按键 ----------------
  DeviceService.prototype.readLayout = function (layer) {
    var self = this;
    var s = this.state;
    var cfg = this.deviceCfg || this.defaultDevice();
    var maxRows = (cfg && cfg.layout && cfg.layout.rows) || 6;
    var rows = [];

    function readRow(r) {
      return self.rpc(P.key.getStyle(r), P.key.parseStyle).then(function (style) {
        if (!style.length) return null;
        return self.rpc(P.key.getLayout(layer, r), P.key.parseLayout).then(function (lay) {
          var keys = style.map(function (st, i) {
            // 设备以 (行, 列下标) 定位按键，col 即该行键码数组下标
            return {
              row: r,
              idx: i,
              col: i,
              styleRow: st.row,
              styleCol: st.col,
              ratio: st.ratio,
              type: st.type,
              code: lay.codes[i] == null ? 0 : lay.codes[i]
            };
          });
          rows.push({ row: r, index: r, keys: keys });
          return true;
        });
      });
    }

    var chain = Promise.resolve();
    for (var r = 0; r < maxRows + 2; r++) {
      (function (row) {
        chain = chain.then(function () {
          if (row >= maxRows && rows.length >= maxRows) return false;
          return readRow(row).then(function (ok) {
            if (ok === null && row >= 2) return false;
            return true;
          });
        });
      })(r);
    }

    return chain.then(function () {
      s.layout = { rows: rows, cols: (cfg && cfg.layout && cfg.layout.cols) || 21 };
      s.layer = layer;
      return s.layout;
    });
  };

  DeviceService.prototype.setKeycode = function (layer, row, col, code) {
    return this.rpc(P.key.setKeycode(layer, row, col, code));
  };

  /** 恢复所有按键为出厂默认（逐键写回默认表） */
  DeviceService.prototype.restoreLayout = function (layer, onProgress) {
    var self = this;
    var s = this.state;
    if (!s.layout) return Promise.reject(new Error('按键布局尚未读取'));
    var sys = (s.settings.system && s.settings.system.value) || 0;
    var total = s.layout.rows.length;
    var done = 0;

    var chain = Promise.resolve();
    s.layout.rows.forEach(function (rowObj) {
      chain = chain.then(function () {
        return self.rpc(P.key.getDefaultLayout(sys, layer, rowObj.row), P.key.parseDefaultLayout).then(function (def) {
          done++;
          if (onProgress) onProgress(done, total);
          return self.rpc(P.key.setLayout(layer, rowObj.row, def.codes)).then(function () {
            rowObj.keys.forEach(function (k, i) {
              k.code = def.codes[i] == null ? 0 : def.codes[i];
            });
          });
        });
      });
    });
    return chain;
  };

  // ---------------- 性能（磁轴） ----------------
  DeviceService.prototype.getPerformance = function (row, col) {
    return this.rpc(P.performance.get(row, col), P.performance.parse);
  };

  DeviceService.prototype.setPerformance = function (p) {
    return this.rpc(P.performance.set(p), P.performance.parse);
  };

  DeviceService.prototype.startCalibration = function () {
    return this.rpc(P.performance.calibrate(true));
  };

  DeviceService.prototype.stopCalibration = function () {
    return this.rpc(P.performance.calibrate(false));
  };

  // ---------------- 全局设置 ----------------
  DeviceService.prototype.setRate = function (value) {
    var s = this.state;
    return this.rpc(P.global.setRate(value)).then(function () {
      s.settings.rate = { value: value, label: P.REPORT_RATE[value] || String(value) };
      return s.settings.rate;
    });
  };

  DeviceService.prototype.setSystem = function (sys) {
    var s = this.state;
    return this.rpc(P.global.setSystem(sys)).then(function () {
      s.settings.system = { value: sys, label: sys === 1 ? 'MAC' : 'WIN' };
    });
  };

  DeviceService.prototype.setConfig = function (idx) {
    var s = this.state;
    return this.rpc(P.global.setConfig(idx)).then(function () {
      s.settings.configIndex = idx;
      // 切换配置后需重新读取配置内容
      return idx;
    });
  };

  DeviceService.prototype.setConfigName = function (idx, name) {
    var s = this.state;
    return this.rpc(P.global.setConfigName(idx, name)).then(function () {
      s.settings.configNames[idx] = name;
    });
  };

  DeviceService.prototype.setSleepTime = function (sec) {
    var s = this.state;
    return this.rpc(P.global.setSleepTime(sec)).then(function () {
      s.settings.sleepSeconds = sec;
    });
  };

  DeviceService.prototype.save = function (scope) {
    return this.rpc(P.global.saveParam(scope || 'All'), P.global.parseAck);
  };

  DeviceService.prototype.resetFactory = function (scope) {
    return this.rpc(P.global.resetFactory(scope || 'All'), P.global.parseAck);
  };

  // ---------------- 配置导入/导出 ----------------
  DeviceService.prototype.exportSnapshot = function () {
    var s = this.state;
    return {
      schema: 'ak980maxv2.driver/1',
      exportedAt: new Date().toISOString(),
      device: {
        model: (this.deviceCfg && this.deviceCfg.model) || 'AK980 MAX',
        projectCode: (this.deviceCfg && this.deviceCfg.projectCode) || '',
        vendorId: s.device && s.device.vendorId,
        productId: s.device && s.device.productId,
        appVersion: s.info && s.info.appVersion
      },
      settings: JSON.parse(JSON.stringify(s.settings)),
      lighting: JSON.parse(JSON.stringify(s.lighting)),
      layout: s.layout ? s.layout.rows.map(function (r) {
        return { row: r.row, codes: r.keys.map(function (k) { return k.code; }) };
      }) : []
    };
  };

  /** 把快照逐项写回设备 */
  DeviceService.prototype.applySnapshot = function (snap, onProgress) {
    var self = this;
    var tasks = [];

    if (snap.settings) {
      if (snap.settings.rate && snap.settings.rate.value != null) {
        tasks.push(['回报率', function () { return self.setRate(snap.settings.rate.value); }]);
      }
      if (snap.settings.system && snap.settings.system.value != null) {
        tasks.push(['系统布局', function () { return self.setSystem(snap.settings.system.value); }]);
      }
      if (snap.settings.sleepSeconds != null) {
        tasks.push(['休眠时间', function () { return self.setSleepTime(snap.settings.sleepSeconds); }]);
      }
    }
    if (snap.lighting) {
      Object.keys(snap.lighting).forEach(function (area) {
        var L = snap.lighting[area];
        tasks.push(['灯效区域 ' + area, function () { return self.applyLighting(+area, L); }]);
      });
    }
    if (snap.layout && snap.layout.length) {
      snap.layout.forEach(function (row) {
        tasks.push(['按键第 ' + (row.row + 1) + ' 行', function () {
          return self.rpc(P.key.setLayout(self.state.layer, row.row, row.codes));
        }]);
      });
    }

    var i = 0;
    function next() {
      if (i >= tasks.length) return Promise.resolve();
      var t = tasks[i++];
      if (onProgress) onProgress({ index: i, total: tasks.length, name: t[0] });
      return t[1]().catch(function (e) {
        throw new Error(t[0] + ' 写入失败：' + e.message);
      }).then(next);
    }
    return next();
  };

  AK.DeviceService = DeviceService;
})(typeof window !== 'undefined' ? window : globalThis);
