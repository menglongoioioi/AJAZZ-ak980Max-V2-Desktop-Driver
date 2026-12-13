/**
 * fill-keycodes.js — 补全按键字典
 * 官方页面字典覆盖 285 项，标准 HID 键位区间仍有缺口（如 0x35 `~）。
 * 这里按 HID Usage Table（Keyboard/Keypad 0x04–0xE7）补齐，名称风格与官方一致。
 */
'use strict';

const fs = require('fs');
const path = 'Q:/3/config/keycodes.json';
const list = JSON.parse(fs.readFileSync(path, 'utf8'));
const have = new Set(list.map((k) => k.code));

const names = {};
// 字母
'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach((ch, i) => { names[0x04 + i] = ch; });
// 数字行
['1!', '2@', '3#', '4$', '5%', '6^', '7&', '8*', '9(', '0)', 'Enter', 'Esc', 'Backspace', 'Tab', 'Space',
  '-_', '=+', '[{', ']}', '\\|', '#~', ';:', '\'"', '`~', ',<', '.>', '/?', 'Caps'].forEach((n, i) => {
    names[0x1E + i] = n;
  });
// 功能键
for (let i = 0; i < 12; i++) names[0x3A + i] = 'F' + (i + 1);
// 编辑与方向
['PrtSc', 'ScrLk', 'Pause', 'Insert', 'Home', 'PgUp', 'Delete', 'End', 'PgDn',
  '→', '←', '↓', '↑'].forEach((n, i) => { names[0x46 + i] = n; });
// 小键盘
['NumLk', 'KP/', 'KP*', 'KP-', 'KP+', 'KP-Ent', 'KP1', 'KP2', 'KP3', 'KP4', 'KP5', 'KP6', 'KP7', 'KP8', 'KP9', 'KP0', 'KP.', 'KP\\|', 'App', 'Power', 'KP=']
  .forEach((n, i) => { names[0x53 + i] = n; });
// F13–F24
for (let i = 0; i < 12; i++) names[0x68 + i] = 'F' + (13 + i);
// 常用系统键
Object.assign(names, {
  0x74: 'Execute', 0x75: 'Help', 0x76: 'Menu', 0x77: 'Select', 0x78: 'Stop', 0x79: 'Again',
  0x7A: 'Undo', 0x7B: 'Cut', 0x7C: 'Copy', 0x7D: 'Paste', 0x7E: 'Find', 0x7F: 'Mute',
  0x80: 'Vol+', 0x81: 'Vol-', 0x85: 'KP,', 0x87: 'Intl1', 0x88: 'Intl2', 0x89: 'Intl3',
  0x8A: 'Intl4', 0x8B: 'Intl5', 0x8C: 'Intl6', 0x8D: 'Intl7', 0x8E: 'Intl8', 0x8F: 'Intl9',
  0x90: 'Lang1', 0x91: 'Lang2', 0x92: 'Lang3', 0x93: 'Lang4', 0x94: 'Lang5',
  0x95: 'Lang6', 0x96: 'Lang7', 0x97: 'Lang8', 0x98: 'Lang9'
});
// 左右修饰键
['L-Ctrl', 'L-Shift', 'L-Alt', 'L-Gui', 'R-Ctrl', 'R-Shift', 'R-Alt', 'R-Gui']
  .forEach((n, i) => { names[0xE0 + i] = n; });

let added = 0;
Object.keys(names).forEach((k) => {
  const code = Number(k);
  if (have.has(code)) return;
  list.push({
    code,
    name: names[k],
    cat: 'basic',
    label: names[k],
    hex: '0x' + code.toString(16).toUpperCase().padStart(4, '0')
  });
  have.add(code);
  added++;
});

list.sort((a, b) => a.code - b.code || String(a.name).localeCompare(String(b.name)));
fs.writeFileSync(path, JSON.stringify(list, null, 1), 'utf8');
console.log('added', added, 'total', list.length);
