/**
 * protocol.js — AK980 MAX V2 HID 协议编解码
 * ------------------------------------------------------------------
 * 通信结构（来自官方网页驱动逆向）：
 *   - 报告长度 64 字节，reportId = 0，usagePage = 0xFFB0，usage = 1
 *   - 包体：byte0 = 功能类别，byte1 = 子命令，byte2.. = 负载，其余补 0x00
 *   - 所有多字节数值统一小端序（LE）
 *   - 读/写以 byte1 区分：1 = Read，2 = Write（部分模块使用自有枚举）
 *
 * 功能类别：
 *   1 Device / 2 Global / 3 LayoutAndKey / 4 Performance / 5 Lighting /
 *   6 HigherKey / 7 Macro / 8 FirmwareUpgrade / 10 CustomCommand
 * ------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  var AK = global.AK = global.AK || {};

  var REPORT_SIZE = 64;

  // ---- 功能类别 ----------------------------------------------------
  var CAT = {
    DEVICE: 1,
    GLOBAL: 2,
    KEY: 3,
    PERFORMANCE: 4,
    LIGHTING: 5,
    HIGHER_KEY: 6,
    MACRO: 7,
    FIRMWARE: 8,
    CUSTOM: 10
  };

  // ---- 全局设置子命令 ----------------------------------------------
  var GLOBAL_CMD = {
    RESET_FACTORY: 1,
    SAVE_PARAM: 2,
    CONFIG_SWITCH: 3,
    SYSTEM_SETTING: 4,
    REPORT_RATE: 5,
    CALIBRATION: 6,
    AXIS_LIBRARY: 7,
    EFFECT_AREA: 8,
    DEFAULT_AXIS: 9,
    DOUBLE_LIGHTING: 10,
    SPECIAL_LIGHTING: 11,
    RT_PRECISION: 12,
    SLEEP_TIME: 13,
    MACRO_SPACE: 14,
    USB_MODE: 18
  };

  // ---- 按键模块子命令 ----------------------------------------------
  var KEY_CMD = {
    GET_LAYOUT: 1,
    SET_LAYOUT: 2,
    GET_KEYCODE: 3,
    SET_KEYCODE: 4,
    GET_STYLE: 5,
    GET_DEFAULT_LAYOUT: 6
  };

  // ---- 灯效模块子命令 ----------------------------------------------
  var LIGHT_CMD = {
    READ: 1,
    WRITE: 2,
    CUSTOM: 4,
    DIRECT_DRIVE: 5,
    CAPS: 6
  };

  var RW = { READ: 1, WRITE: 2 };

  // ---- 枚举表 ------------------------------------------------------
  // 恢复出厂/保存参数的分区
  var SCOPE = {
    All: 0, Calibration: 1, Performance: 2, Lighting: 3,
    Layout: 4, HigherKey: 5, Macro: 6, Axis: 7
  };

  // 系统布局
  var SYSTEM = { WIN: 0, MAC: 1 };

  // 回报率：值 -> 频率
  var REPORT_RATE = {
    0: '8000Hz', 1: '4000Hz', 2: '2000Hz', 3: '1000Hz',
    4: '500Hz', 5: '250Hz', 6: '125Hz'
  };

  // 配置文件
  var CONFIG = { Config1: 0, Config2: 1, Config3: 2, Config4: 3 };

  // 灯效区域
  var LIGHT_AREA = { Keyboard: 0, Decorate1: 1, Decorate2: 2, Decorate3: 3, Decorate4: 4, Decorate5: 5 };

  // 灯效模式（mode -> 名称/是否支持速度/是否支持方向）
  var LIGHT_MODES = [
    { id: 1, key: 'ripple', name: '涟漪', speed: true, dir: false, color: true },
    { id: 2, key: 'EbbAndFlow', name: '潮汐', speed: true, dir: false, color: true },
    { id: 3, key: 'RippleGently', name: '微波荡漾', speed: true, dir: false, color: true },
    { id: 4, key: 'RotatingStorm', name: '旋转风暴', speed: true, dir: false, color: true },
    { id: 5, key: 'LuckyRainbow', name: '幸运彩虹', speed: true, dir: false, color: false },
    { id: 6, key: 'ShiningRainbow', name: '闪耀彩虹', speed: true, dir: false, color: false },
    { id: 7, key: 'Shining', name: '闪耀', speed: true, dir: false, color: true },
    { id: 8, key: 'MovingWindow', name: '移动窗口', speed: true, dir: false, color: true },
    { id: 9, key: 'WaveTransformation', name: '波浪变换', speed: true, dir: false, color: true },
    { id: 10, key: 'Shift', name: '位移', speed: true, dir: true, color: true },
    { id: 11, key: 'SineCurve', name: '正弦曲线', speed: true, dir: false, color: true },
    { id: 12, key: 'CloudFlow', name: '云流', speed: true, dir: false, color: true },
    { id: 13, key: 'Blooming', name: '绽放', speed: true, dir: false, color: true },
    { id: 14, key: 'Rainbow', name: '彩虹', speed: true, dir: false, color: false },
    { id: 15, key: 'Rainfall', name: '落雨', speed: true, dir: false, color: true },
    { id: 16, key: 'Jump', name: '跳跃', speed: true, dir: false, color: true }
  ];

  var LIGHT_MODE_MAP = {};
  LIGHT_MODES.forEach(function (m) { LIGHT_MODE_MAP[m.id] = m; });

  // ---- 基础工具 ----------------------------------------------------
  /** 构造 64 字节报告并填入字节序列 */
  function build(bytes) {
    var buf = new Uint8Array(REPORT_SIZE);
    for (var i = 0; i < bytes.length && i < REPORT_SIZE; i++) {
      buf[i] = bytes[i] & 0xFF;
    }
    return buf;
  }

  /** uint16 -> [lo, hi] */
  function u16(v) {
    return [v & 0xFF, (v >> 8) & 0xFF];
  }

  /** [lo, hi] -> uint16 */
  function readU16(arr, i) {
    return (arr[i] | (arr[i + 1] << 8)) & 0xFFFF;
  }

  function toArray(data) {
    if (!data) return [];
    return Array.prototype.slice.call(data);
  }

  /** 解码 UTF-8 字节（过滤 0x00 / 0xFF 填充） */
  function decodeString(arr) {
    var bytes = toArray(arr).filter(function (b) { return b !== 0 && b !== 0xFF; });
    if (!bytes.length) return '';
    try {
      return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
    } catch (e) {
      return '';
    }
  }

  function encodeString(str, max) {
    var bytes = Array.prototype.slice.call(new TextEncoder().encode(String(str || '')));
    while (bytes.length > max) bytes.pop();
    return bytes;
  }

  /**
   * 序列号解码：优先按可打印 ASCII 解析；
   * 若全是 0~9 的数值（每字节一位数字）则按数字拼接；否则用十六进制。
   */
  function decodeSn(cells) {
    var arr = toArray(cells);
    if (!arr.length) return '';
    var printable = arr.every(function (b) { return b >= 0x20 && b <= 0x7E; });
    if (printable) return decodeString(arr).trim();
    var digits = arr.every(function (b) { return b >= 0 && b <= 9; });
    if (digits) return arr.join('');
    return arr.map(function (b) { return b.toString(16).toUpperCase().padStart(2, '0'); }).join('');
  }

  // ==================================================================
  // 设备信息（CAT.DEVICE）
  // ==================================================================
  var device = {
    /** [1,1] 协议版本 */
    getProtocol: function () { return build([CAT.DEVICE, 1]); },
    parseProtocol: function (r) {
      return {
        mainVersion: r[2],
        subVersion: r[3],
        hardwareVersion: r[4],
        softwareVersion: r[5],
        text: r[2] + '.' + r[3] + ' / HW ' + r[4] + ' / SW ' + r[5]
      };
    },

    /** [1,2] 设备信息（型号、固件、SN） */
    getInfo: function () { return build([CAT.DEVICE, 2]); },
    parseInfo: function (r) {
      var snCells = r.slice(17, 29);
      return {
        type: r[2],
        subType: r[3],
        boardId: (r[4] << 24 | r[5] << 16 | r[6] << 8 | r[7]) >>> 0,
        appVersion: r.slice(8, 12).join('.'),
        pcbVersion: r.slice(12, 16).join('-'),
        runModeVersion: r[16],
        // SN 有两种上传方式：ASCII 字符 或 每字节一位数字，这里自动识别
        sn: decodeSn(snCells),
        timestamp: decodeString(r.slice(29, 41)).trim()
      };
    },

    /** [1,3] 设备能力位 */
    getFeature: function () { return build([CAT.DEVICE, 3]); },
    parseFeature: function (r) {
      var axis = r[2] || 0;
      var conn = r[3] || 0;
      var basic = r[4] || 0;
      var ext = r[5] || 0;
      return {
        axisType: {
          mechanical: !!(axis & 1),
          magnetic: !!(axis & 2),
          optical: !!(axis & 4),
          inductive: !!(axis & 8),
          magnetic3D: !!(axis & 16)
        },
        connection: {
          usb: !!(conn & 1),
          mode2_4G: !!(conn & 2),
          ble: !!(conn & 4),
          usb3: !!(conn & 8)
        },
        basic: {
          rgbLighting: !!(basic & 1),
          knob: !!(basic & 2)
        },
        extended: {
          smallScreen: !!(ext & 1),
          fullScreen: !!(ext & 2),
          hapticFeedback: !!(ext & 4),
          voicePlayback: !!(ext & 8),
          voiceRecognition: !!(ext & 16),
          gamepad: !!(ext & 32),
          dotMatrix: !!(ext & 64)
        }
      };
    }
  };

  // ==================================================================
  // 全局设置（CAT.GLOBAL）
  // ==================================================================
  var global_ = {
    /** [2,1,scope] 恢复出厂 */
    resetFactory: function (scope) {
      return build([CAT.GLOBAL, GLOBAL_CMD.RESET_FACTORY, SCOPE[scope] != null ? SCOPE[scope] : 0]);
    },

    /** [2,2,scope] 保存参数到板载 */
    saveParam: function (scope) {
      return build([CAT.GLOBAL, GLOBAL_CMD.SAVE_PARAM, SCOPE[scope] != null ? SCOPE[scope] : 0]);
    },

    /** [2,3,1] 读取当前配置文件 */
    getConfig: function () {
      return build([CAT.GLOBAL, GLOBAL_CMD.CONFIG_SWITCH, RW.READ]);
    },
    /** [2,3,2,idx] 切换配置文件 */
    setConfig: function (idx) {
      return build([CAT.GLOBAL, GLOBAL_CMD.CONFIG_SWITCH, RW.WRITE, idx & 0xFF]);
    },
    /** [2,3,3,idx] 读取配置名 */
    getConfigName: function (idx) {
      return build([CAT.GLOBAL, GLOBAL_CMD.CONFIG_SWITCH, 3, idx & 0xFF]);
    },
    /** [2,3,4,idx,...name] 写入配置名（最长 32 字节） */
    setConfigName: function (idx, name) {
      return build([CAT.GLOBAL, GLOBAL_CMD.CONFIG_SWITCH, 4, idx & 0xFF].concat(encodeString(name, 32)));
    },

    /** [2,4,1] 读取系统布局 */
    getSystem: function () {
      return build([CAT.GLOBAL, GLOBAL_CMD.SYSTEM_SETTING, RW.READ]);
    },
    /** [2,4,2,sys] 写入系统布局 */
    setSystem: function (sys) {
      return build([CAT.GLOBAL, GLOBAL_CMD.SYSTEM_SETTING, RW.WRITE, SYSTEM[sys] != null ? SYSTEM[sys] : 0]);
    },

    /** [2,5,0] 回报率档位列表 */
    getRateList: function () {
      return build([CAT.GLOBAL, GLOBAL_CMD.REPORT_RATE, 0]);
    },
    /** [2,5,1] 读取当前回报率 */
    getRate: function () {
      return build([CAT.GLOBAL, GLOBAL_CMD.REPORT_RATE, RW.READ]);
    },
    /** [2,5,2,rate] 设置回报率 */
    setRate: function (rate) {
      return build([CAT.GLOBAL, GLOBAL_CMD.REPORT_RATE, RW.WRITE, rate & 0xFF]);
    },

    /** [2,8,0] 灯效区域查询 */
    getLightArea: function () {
      return build([CAT.GLOBAL, GLOBAL_CMD.EFFECT_AREA, 0]);
    },

    /** [2,10,0] 是否双灯位 */
    getDoubleLighting: function () {
      return build([CAT.GLOBAL, GLOBAL_CMD.DOUBLE_LIGHTING, 0]);
    },

    /** [2,13,1] 读取休眠时间（秒） */
    getSleepTime: function () {
      return build([CAT.GLOBAL, GLOBAL_CMD.SLEEP_TIME, 1]);
    },
    /** [2,13,0,lo,hi] 设置休眠时间（秒） */
    setSleepTime: function (sec) {
      return build([CAT.GLOBAL, GLOBAL_CMD.SLEEP_TIME, 0].concat(u16(sec)));
    },

    /** [2,14,0] 宏空间信息 */
    getMacroSpace: function () {
      return build([CAT.GLOBAL, GLOBAL_CMD.MACRO_SPACE, 0]);
    },

    /** [2,12,0] RT 精度（磁轴机型有效） */
    getRtPrecision: function () {
      return build([CAT.GLOBAL, GLOBAL_CMD.RT_PRECISION, 0]);
    },

    // ---- 解析 ----
    parseAck: function (r) {
      // 返回值在 byte3：与写入值一致即成功
      return { value: r[3], ok: true };
    },
    parseRateList: function (r) {
      var total = r[3] || 0;
      var list = [];
      for (var i = 0; i < total && 4 + i < REPORT_SIZE; i++) {
        var v = r[4 + i];
        if (REPORT_RATE[v]) list.push({ value: v, label: REPORT_RATE[v] });
      }
      return list;
    },
    parseRate: function (r) {
      var v = r[3];
      return { value: v, label: REPORT_RATE[v] || ('档位' + v) };
    },
    parseConfig: function (r) {
      return { value: r[3], index: r[3], label: '配置' + ((r[3] | 0) + 1) };
    },
    parseConfigName: function (r) {
      return decodeString(r.slice(4, 36)).trim();
    },
    parseSystem: function (r) {
      return { value: r[3], label: r[3] === 1 ? 'MAC' : 'WIN' };
    },
    parseSleepTime: function (r) {
      return { seconds: readU16(r, 3) };
    },
    parseMacroSpace: function (r) {
      return { macroCount: r[3], macroNumber: readU16(r, 4) };
    },
    parseDoubleLighting: function (r) {
      return { doubleLighting: r[3] };
    },
    parseLightArea: function (r) {
      // byte3 = 区域数量，随后每字节一个区域编号；只接受已定义区域（0~5）
      var total = r[3] || 0;
      var list = [];
      var seen = {};
      for (var i = 0; i < total && 4 + i < REPORT_SIZE; i++) {
        var v = r[4 + i];
        if (v > 5 || seen[v]) continue;
        seen[v] = true;
        list.push({ value: v, name: v === 0 ? '主键区' : ('装饰灯' + v) });
      }
      if (!list.length) list.push({ value: 0, name: '主键区' });
      return list;
    }
  };

  // ==================================================================
  // 灯效（CAT.LIGHTING）
  // ==================================================================
  var lighting = {
    /**
     * 读取灯效：一次读取即可同时得到基础参数、8 组调色板与色彩校正
     * 包体：[5,1,area,config]
     */
    getBase: function (area, config) {
      return build([CAT.LIGHTING, LIGHT_CMD.READ, area | 0, config | 0]);
    },

    /**
     * 写入灯效基础参数
     * 包体：[5,2,area,config, open, mode, brightness, speed, direction, colorIndex]
     * direction 保留设备读回值（站点未暴露方向选项，避免破坏原值）
     */
    setBase: function (p) {
      return build([
        CAT.LIGHTING, LIGHT_CMD.WRITE, p.area | 0, p.config | 0,
        p.open ? 1 : 0,
        p.mode | 0,
        p.brightness | 0,
        p.speed | 0,
        p.direction | 0,
        p.colorIndex | 0
      ]);
    },

    /**
     * 写入调色板（8 组静态色）
     * 包体：[5,2,area,config, B,G,R,H × 8]
     */
    setPalette: function (area, config, colors) {
      var bytes = [CAT.LIGHTING, LIGHT_CMD.WRITE, area | 0, config | 0];
      for (var i = 0; i < 8; i++) {
        var c = colors[i] || { r: 255, g: 255, b: 255, h: 0 };
        bytes.push(c.b & 0xFF, c.g & 0xFF, c.r & 0xFF, c.h & 0xFF);
      }
      return build(bytes);
    },

    /** 解析 [5,1,...] 读回数据 */
    parseBase: function (r) {
      var open = r[4] === 0 ? 0 : 1;
      return {
        area: r[2],
        config: r[3],
        open: open,
        mode: r[5],
        brightness: r[6],
        speed: r[7],
        direction: r[8],
        colorIndex: r[9]
      };
    },
    parsePalette: function (r) {
      var colors = [];
      for (var i = 0; i < 8; i++) {
        var b = r[4 + i * 4];
        var g = r[5 + i * 4];
        var rr = r[6 + i * 4];
        var h = r[7 + i * 4];
        colors.push({ r: rr, g: g, b: b, h: h });
      }
      return colors;
    },
    parseColorCorrection: function (r) {
      return { r: r[4], g: r[5], b: r[6] };
    },

    /** 一键关灯（黑屏）自定义命令：[10,1,1,0]；开灯 [10,1,1,255] */
    blackout: function (on) {
      return build([CAT.CUSTOM, 1, 1, on ? 255 : 0]);
    }
  };

  // ==================================================================
  // 按键映射（CAT.KEY）
  // ==================================================================
  var key = {
    /** [3,5,row] 读取该行按键布局样式 */
    getStyle: function (row) {
      return build([CAT.KEY, KEY_CMD.GET_STYLE, row & 0xFF]);
    },
    /**
     * 解析布局样式：byte3 起每 2 字节一个键，最多 21 个
     * 16bit 位域：row = (v>>11)&31 / 4，col = (v>>4)&127 / 4，ratio = v&15
     * ratio: 12 = 旋钮，13/14/15 = 屏幕
     */
    parseStyle: function (r) {
      var out = [];
      for (var i = 0; i < 21; i++) {
        var lo = r[3 + i * 2];
        var hi = r[4 + i * 2];
        if (lo === undefined || hi === undefined) break;
        var v = lo | (hi << 8);
        var row = (v >> 11) & 31;
        var col = (v >> 4) & 127;
        var ratio = v & 15;
        var type = 'key';
        if (row === 0 && col === 0 && ratio === 0) type = 'empty';   // 网格空位，保留以对齐键码索引
        else if (ratio === 12) type = 'knob';
        else if (ratio === 13 || ratio === 14 || ratio === 15) type = 'screen';
        out.push({ row: row / 4, col: col / 4, ratio: ratio, type: type });
      }
      return out;
    },

    /** [3,1,layer,row] 读取该行键值 */
    getLayout: function (layer, row) {
      return build([CAT.KEY, KEY_CMD.GET_LAYOUT, layer & 0xFF, row & 0xFF]);
    },
    parseLayout: function (r) {
      var codes = [];
      for (var i = 0; i < 21; i++) {
        var lo = r[4 + i * 2];
        var hi = r[5 + i * 2];
        if (lo === undefined) break;
        codes.push(lo | (hi << 8));
      }
      return { layer: r[2], row: r[3], codes: codes };
    },

    /** [3,2,layer,row,...u16] 整行写入键值 */
    setLayout: function (layer, row, codes) {
      var bytes = [CAT.KEY, KEY_CMD.SET_LAYOUT, layer & 0xFF, row & 0xFF];
      codes.forEach(function (c) { bytes = bytes.concat(u16(c)); });
      return build(bytes);
    },

    /** [3,3,layer,row,col] 读取单键 */
    getKeycode: function (layer, row, col) {
      return build([CAT.KEY, KEY_CMD.GET_KEYCODE, layer & 0xFF, row & 0xFF, col & 0xFF]);
    },
    parseKeycode: function (r) {
      return { layer: r[2], row: r[3], col: r[4], code: readU16(r, 5) };
    },

    /** [3,4,layer,row,col,lo,hi] 写入单键 */
    setKeycode: function (layer, row, col, code) {
      return build([CAT.KEY, KEY_CMD.SET_KEYCODE, layer & 0xFF, row & 0xFF, col & 0xFF].concat(u16(code)));
    },

    /** [3,6, system<<4|fn, row] 读取出厂默认键值 */
    getDefaultLayout: function (system, fnLayer, row) {
      return build([CAT.KEY, KEY_CMD.GET_DEFAULT_LAYOUT, ((system & 0x0F) << 4) | (fnLayer & 0x0F), row & 0xFF]);
    },
    parseDefaultLayout: function (r) {
      var codes = [];
      for (var i = 0; i < 21; i++) {
        var lo = r[4 + i * 2];
        var hi = r[5 + i * 2];
        if (lo === undefined) break;
        codes.push(lo | (hi << 8));
      }
      return { system: r[2] >> 4, fn: r[2] & 15, row: r[3], codes: codes };
    }
  };

  // ==================================================================
  // 性能 / 磁轴（CAT.PERFORMANCE）
  // ==================================================================
  var PERF_CMD = { GET: 1, SET: 2, AXIS_DATA: 3 };
  var AXIS_SUB = { ADC: 0, ROUTE: 1, CALIBRATE: 2, KEY_STATUS: 3 };
  var PERF_MODE = { Normal: 0, RT: 1, IntervalRT: 2 };

  function mm(v) { return Math.round((v || 0) * 1000); }

  var performance = {
    /** [4,1,row,col] 读取单键触发参数 */
    get: function (row, col) {
      return build([CAT.PERFORMANCE, PERF_CMD.GET, row & 0xFF, col & 0xFF]);
    },
    parse: function (r) {
      return {
        row: r[2],
        col: r[3],
        mode: r[4],
        normalPress: readU16(r, 5) / 1000,
        normalRelease: readU16(r, 7) / 1000,
        rtFirstTouch: readU16(r, 9) / 1000,
        rtPress: readU16(r, 11) / 1000,
        rtRelease: readU16(r, 13) / 1000,
        pressDeadStroke: readU16(r, 15) / 1000,
        releaseDeadStroke: readU16(r, 17) / 1000,
        axis: r[19],
        calibrate: r[20],
        axisV2Id: readU16(r, 21),
        axisRangeMax: readU16(r, 23) / 1000,
        axisCoefficient: readU16(r, 25) / 1000
      };
    },
    /** [4,2,row,col, mode, 7×u16, axis, calibrate, axisV2, rangeMax, coeff] */
    set: function (p) {
      var bytes = [
        CAT.PERFORMANCE, PERF_CMD.SET, p.row & 0xFF, p.col & 0xFF,
        p.mode & 0xFF
      ];
      [
        p.normalPress, p.normalRelease, p.rtFirstTouch, p.rtPress, p.rtRelease,
        p.pressDeadStroke, p.releaseDeadStroke
      ].forEach(function (v) { bytes = bytes.concat(u16(mm(v))); });
      bytes = bytes.concat([
        p.axis & 0xFF,
        p.calibrate & 0xFF,
        (p.axisV2Id & 0xFF), ((p.axisV2Id >> 8) & 0xFF),
        (mm(p.axisRangeMax) & 0xFF), ((mm(p.axisRangeMax) >> 8) & 0xFF),
        (mm(p.axisCoefficient) & 0xFF), ((mm(p.axisCoefficient) >> 8) & 0xFF)
      ]);
      return build(bytes);
    },
    /** [4,3,2,row] 读取校准状态 */
    getCalibrate: function (row) {
      return build([CAT.PERFORMANCE, PERF_CMD.AXIS_DATA, AXIS_SUB.CALIBRATE, row & 0xFF]);
    },
    /** [2,6,0/1] 校准开始 / 结束（Open=0, Close=1） */
    calibrate: function (start) {
      return build([CAT.GLOBAL, GLOBAL_CMD.CALIBRATION, start ? 0 : 1]);
    }
  };

  // ==================================================================
  // 宏（CAT.MACRO）
  // ==================================================================
  var MACRO_CMD = { GET: 1, SET: 2, GET_MODE: 3, SET_MODE: 4 };
  var macro = {
    /** [7,1,id,offset] 读取宏数据 */
    get: function (id, offset) {
      return build([CAT.MACRO, MACRO_CMD.GET, id & 0xFF, offset & 0xFF]);
    },
    parse: function (r) {
      var actions = [];
      for (var i = 4; i + 3 < REPORT_SIZE; i += 4) {
        var v = (r[i] | (r[i + 1] << 8) | (r[i + 2] << 16) | (r[i + 3] << 24)) >>> 0;
        actions.push({
          status: (v >>> 31) & 1,     // 0 = 按下, 1 = 抬起
          delay: (v >>> 16) & 0x7FFF, // ms
          keyCode: v & 0xFFFF
        });
      }
      return { id: r[2], offset: r[3], actions: actions };
    },
    /** [7,2,id,offset,...4字节动作] 写入宏数据 */
    set: function (id, offset, actions) {
      var bytes = [CAT.MACRO, MACRO_CMD.SET, id & 0xFF, offset & 0xFF];
      actions.forEach(function (a) {
        var v = ((a.status ? 1 : 0) << 31) | ((a.delay & 0x7FFF) << 16) | (a.keyCode & 0xFFFF);
        v = v >>> 0;
        bytes = bytes.concat([v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF]);
      });
      return build(bytes);
    },
    getMode: function (id) {
      return build([CAT.MACRO, MACRO_CMD.GET_MODE, id & 0xFF]);
    },
    setMode: function (p) {
      return build([
        CAT.MACRO, MACRO_CMD.SET_MODE, p.id & 0xFF,
        p.valid ? 1 : 0,
        (p.actionCount & 0xFF), ((p.actionCount >> 8) & 0xFF),
        (p.repeat & 0xFF), ((p.repeat >> 8) & 0xFF),
        p.mode & 0xFF
      ]);
    },
    parseMode: function (r) {
      return {
        id: r[2],
        valid: r[3],
        actionCount: readU16(r, 4),
        repeat: readU16(r, 6),
        mode: r[8]
      };
    }
  };

  // ---- 导出 --------------------------------------------------------
  AK.protocol = {
    REPORT_SIZE: REPORT_SIZE,
    CAT: CAT,
    GLOBAL_CMD: GLOBAL_CMD,
    KEY_CMD: KEY_CMD,
    LIGHT_CMD: LIGHT_CMD,
    RW: RW,
    SCOPE: SCOPE,
    SYSTEM: SYSTEM,
    REPORT_RATE: REPORT_RATE,
    CONFIG: CONFIG,
    LIGHT_AREA: LIGHT_AREA,
    LIGHT_MODES: LIGHT_MODES,
    LIGHT_MODE_MAP: LIGHT_MODE_MAP,
    MACRO_CMD: MACRO_CMD,
    PERF_MODE: PERF_MODE,
    AXIS_SUB: AXIS_SUB,

    build: build,
    u16: u16,
    readU16: readU16,
    decodeString: decodeString,
    encodeString: encodeString,

    device: device,
    global: global_,
    lighting: lighting,
    key: key,
    performance: performance,
    macro: macro
  };
})(typeof window !== 'undefined' ? window : globalThis);
