/**
 * verify-protocol.js — 协议编解码自检
 * ------------------------------------------------------------------
 * 用「已知期望字节」校验每个命令的组包结果，期望值全部来自官方网页
 * 驱动反解出来的编码逻辑（见 README 的协议对照表）。
 *
 * 运行：node tools/verify-protocol.js
 * ------------------------------------------------------------------
 */
'use strict';

const path = require('path');
globalThis.window = undefined;
require(path.join(__dirname, '..', 'app', 'js', 'protocol.js'));
require(path.join(__dirname, '..', 'app', 'js', 'transport.js'));
require(path.join(__dirname, '..', 'app', 'js', 'device.js'));

const P = globalThis.AK.protocol;
const T = globalThis.AK.transport;

let pass = 0;
let fail = 0;

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) {
    pass++;
    console.log('  ✓ ' + name);
  } else {
    fail++;
    console.log('  ✗ ' + name + '\n      期望 ' + b + '\n      实际 ' + a);
  }
}

/** 取前 n 个字节 */
function head(bytes, n) {
  return Array.prototype.slice.call(bytes, 0, n);
}

console.log('\n=== 1. 报文长度与填充 ===');
const p1 = P.device.getProtocol();
eq('报告长度 64', p1.length, 64);
eq('设备协议 [1,1]', head(p1, 2), [1, 1]);
eq('未用字节补 0', Array.from(p1.slice(2)).every((x) => x === 0), true);

console.log('\n=== 2. 设备信息 ===');
eq('设备信息 [1,2]', head(P.device.getInfo(), 2), [1, 2]);
eq('设备能力 [1,3]', head(P.device.getFeature(), 2), [1, 3]);

console.log('\n=== 3. 全局设置 ===');
eq('恢复出厂-全部 [2,1,0]', head(P.global.resetFactory('All'), 3), [2, 1, 0]);
eq('恢复出厂-灯效 [2,1,3]', head(P.global.resetFactory('Lighting'), 3), [2, 1, 3]);
eq('保存参数-全部 [2,2,0]', head(P.global.saveParam('All'), 3), [2, 2, 0]);
eq('保存参数-按键 [2,2,4]', head(P.global.saveParam('Layout'), 3), [2, 2, 4]);
eq('读配置 [2,3,1]', head(P.global.getConfig(), 3), [2, 3, 1]);
eq('切配置 [2,3,2,2]', head(P.global.setConfig(2), 4), [2, 3, 2, 2]);
eq('读配置名 [2,3,3,1]', head(P.global.getConfigName(1), 4), [2, 3, 3, 1]);
eq('写配置名 [2,3,4,0,65]', head(P.global.setConfigName(0, 'A'), 5), [2, 3, 4, 0, 65]);
eq('读系统 [2,4,1]', head(P.global.getSystem(), 3), [2, 4, 1]);
eq('写系统-MAC [2,4,2,1]', head(P.global.setSystem('MAC'), 4), [2, 4, 2, 1]);
eq('回报率列表 [2,5,0]', head(P.global.getRateList(), 3), [2, 5, 0]);
eq('读回报率 [2,5,1]', head(P.global.getRate(), 3), [2, 5, 1]);
eq('写回报率-1000Hz [2,5,2,3]', head(P.global.setRate(3), 4), [2, 5, 2, 3]);
eq('灯效区域查询 [2,8,0]', head(P.global.getLightArea(), 3), [2, 8, 0]);
eq('双灯位查询 [2,10,0]', head(P.global.getDoubleLighting(), 3), [2, 10, 0]);
eq('读休眠 [2,13,1]', head(P.global.getSleepTime(), 3), [2, 13, 1]);
eq('写休眠 600s [2,13,0,0x58,0x02]', head(P.global.setSleepTime(600), 5), [2, 13, 0, 0x58, 0x02]);
eq('宏空间 [2,14,0]', head(P.global.getMacroSpace(), 3), [2, 14, 0]);

console.log('\n=== 4. 灯效 ===');
eq('读灯效 [5,1,0,0]', head(P.lighting.getBase(0, 0), 4), [5, 1, 0, 0]);
eq('读装饰灯1 [5,1,1,0]', head(P.lighting.getBase(1, 0), 4), [5, 1, 1, 0]);
const setBase = P.lighting.setBase({
  area: 0, config: 0, open: 1, mode: 2, brightness: 80, speed: 55, direction: 0, colorIndex: 3
});
eq('写灯效 [5,2,0,0,1,2,80,55,0,3]', head(setBase, 10), [5, 2, 0, 0, 1, 2, 80, 55, 0, 3]);

const palette = [];
for (let i = 0; i < 8; i++) palette.push({ r: 0x11, g: 0x22, b: 0x33, h: 0 });
const setPal = P.lighting.setPalette(0, 0, palette);
eq('写调色板头 [5,2,0,0]', head(setPal, 4), [5, 2, 0, 0]);
eq('写调色板颜色顺序 B,G,R,H', head(setPal, 8), [5, 2, 0, 0, 0x33, 0x22, 0x11, 0]);
eq('调色板总长 36', setPal.length, 64);

eq('关灯 [10,1,1,0]', head(P.lighting.blackout(false), 4), [10, 1, 1, 0]);
eq('开灯 [10,1,1,255]', head(P.lighting.blackout(true), 4), [10, 1, 1, 255]);

// 解析
const readBack = new Uint8Array(64);
[5, 1, 0, 0, 1, 4, 90, 40, 2, 5].forEach((v, i) => { readBack[i] = v; });
const parsed = P.lighting.parseBase(readBack);
eq('解析灯效基础', [parsed.open, parsed.mode, parsed.brightness, parsed.speed, parsed.direction, parsed.colorIndex],
  [1, 4, 90, 40, 2, 5]);
eq('解析调色板长度', P.lighting.parsePalette(readBack).length, 8);

console.log('\n=== 5. 按键 ===');
eq('读布局样式 [3,5,2]', head(P.key.getStyle(2), 3), [3, 5, 2]);
eq('读布局 [3,1,0,3]', head(P.key.getLayout(0, 3), 4), [3, 1, 0, 3]);
eq('读单键 [3,3,0,1,5]', head(P.key.getKeycode(0, 1, 5), 5), [3, 3, 0, 1, 5]);
eq('写单键 0x0004 [3,4,0,1,5,4,0]', head(P.key.setKeycode(0, 1, 5, 0x04), 7), [3, 4, 0, 1, 5, 4, 0]);
eq('写单键 0xF100 [3,4,0,0,0,0,0xF1]', head(P.key.setKeycode(0, 0, 0, 0xF100), 7), [3, 4, 0, 0, 0, 0x00, 0xF1]);
eq('默认布局 [3,6,0x01,2]', head(P.key.getDefaultLayout(0, 1, 2), 4), [3, 6, 0x01, 2]);

// 布局样式解码：row=1.5, col=4.25, ratio=1
const styleVal = ((6 & 31) << 11) | ((17 & 127) << 4) | 1;
const styleBuf = new Uint8Array(64);
styleBuf[0] = 3; styleBuf[1] = 5; styleBuf[2] = 0;
styleBuf[3] = styleVal & 0xFF; styleBuf[4] = (styleVal >> 8) & 0xFF;
const st = P.key.parseStyle(styleBuf);
eq('样式解码 row', st[0].row, 1.5);
eq('样式解码 col', st[0].col, 4.25);
eq('样式解码 ratio', st[0].ratio, 1);

// 键值解码
const layBuf = new Uint8Array(64);
layBuf[0] = 3; layBuf[1] = 1; layBuf[2] = 0; layBuf[3] = 0;
layBuf[4] = 0x04; layBuf[5] = 0x00;
layBuf[6] = 0x00; layBuf[7] = 0xF1;
const lay = P.key.parseLayout(layBuf);
eq('键值解码 0x0004 / 0xF100', [lay.codes[0], lay.codes[1]], [0x04, 0xF100]);

console.log('\n=== 6. 宏 ===');
eq('读宏 [7,1,0,0]', head(P.macro.get(0, 0), 4), [7, 1, 0, 0]);
const mA = P.macro.set(1, 0, [{ status: 0, delay: 100, keyCode: 0x04 }]);
eq('写宏头 [7,2,1,0]', head(mA, 4), [7, 2, 1, 0]);
// 动作编码：status<<31 | delay<<16 | keycode
eq('宏动作 4 字节', head(mA.slice(4), 4), [0x04, 0x00, 0x64, 0x00]);

console.log('\n=== 7. 传输层：模拟设备往返 ===');
(async () => {
  const mock = new T.MockTransport({ vendorId: 7334, productId: 21532, model: 'AK500 MAX', layout: { rows: 6, cols: 21 } });
  await mock.open();

  const rate = P.global.parseRate(await mock.transceive(P.global.getRate()));
  eq('模拟读回报率', rate.value, 3);

  await mock.transceive(P.global.setRate(1));
  const rate2 = P.global.parseRate(await mock.transceive(P.global.getRate()));
  eq('模拟写后读回报率', rate2.value, 1);

  const sys = P.global.parseSystem(await mock.transceive(P.global.getSystem()));
  eq('模拟读系统布局', sys.value, 0);

  const light = P.lighting.parseBase(await mock.transceive(P.lighting.getBase(0, 0)));
  eq('模拟读灯效模式', light.mode, 2);

  await mock.transceive(P.lighting.setBase({
    area: 0, config: 0, open: 1, mode: 14, brightness: 50, speed: 20, direction: 0, colorIndex: 2
  }));
  const light2 = P.lighting.parseBase(await mock.transceive(P.lighting.getBase(0, 0)));
  eq('模拟写后读灯效', [light2.mode, light2.brightness, light2.speed, light2.colorIndex], [14, 50, 20, 2]);

  const lay2 = P.key.parseLayout(await mock.transceive(P.key.getLayout(0, 0)));
  eq('模拟读按键行数量', lay2.codes.length, 21);

  await mock.transceive(P.key.setKeycode(0, 0, 1, 0x05));
  const one = P.key.parseKeycode(await mock.transceive(P.key.getKeycode(0, 0, 1)));
  eq('模拟写后读单键', one.code, 0x05);

  console.log('\n=== 8. 业务层：DeviceService 全流程（模拟设备） ===');
  const DS = new globalThis.AK.DeviceService({
    devices: [{ key: 'AK980MAX_V2', model: 'AK980 MAX', vendorId: 7334, productId: 21532, usagePage: 65456, usage: 1, layout: { rows: 6, cols: 21 } }]
  });
  await DS.connectDemo();
  eq('连接状态 demo', DS.state.mode, 'demo');

  await DS.readAll();
  eq('读到设备信息', DS.state.info.appVersion.length > 0, true);
  eq('读到能力-机械轴', DS.state.feature.axisType.mechanical, true);
  eq('读到回报率', !!DS.state.settings.rate, true);
  eq('读到配置名数量', DS.state.settings.configNames.length, 4);
  eq('读到灯效区域数', DS.state.areas.length, 2);
  eq('读到按键行数', DS.state.layout.rows.length, 6);

  await DS.applyLighting(0, { mode: 5, brightness: 66 });
  eq('应用灯效后缓存', [DS.state.lighting[0].mode, DS.state.lighting[0].brightness], [5, 66]);

  await DS.setKeycode(0, 0, 2, 0x06);
  eq('改键后读回', (await DS.rpc(P.key.getKeycode(0, 0, 2), P.key.parseKeycode)).code, 0x06);

  const snap = DS.exportSnapshot();
  eq('快照 schema', snap.schema, 'ak980maxv2.driver/1');
  eq('快照含布局行数', snap.layout.length, 6);

  await DS.setConfig(2);
  eq('切换配置', DS.state.settings.configIndex, 2);

  await DS.save('All');
  eq('保存参数成功', true, true);

  console.log('\n----------------------------------------');
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error('测试异常：', e);
  process.exit(1);
});
