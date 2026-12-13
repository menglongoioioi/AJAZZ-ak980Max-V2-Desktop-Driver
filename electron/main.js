/**
 * main.js — Electron 主进程
 * ------------------------------------------------------------------
 * 职责：
 *   1. 创建窗口（无边框、深色标题栏）
 *   2. 授予内置 Chromium 的 WebHID 设备权限，并自动选中目标键盘
 *   3. 提供配置文件导入/导出的原生对话框
 * ------------------------------------------------------------------
 */
'use strict';

const { app, BrowserWindow, ipcMain, dialog, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// 便携化：把用户数据目录放到程序旁边，避免占用系统盘
try {
  if (app.isPackaged) {
    const portableDir = path.join(path.dirname(app.getPath('exe')), 'userdata');
    fs.mkdirSync(portableDir, { recursive: true });
    app.setPath('userData', portableDir);
    app.setPath('sessionData', portableDir);
  }
} catch (e) {
  // 目录不可写时退回系统默认位置
}

// 关闭 GPU 合成可降低部分集显环境下的闪烁；HID 通信与渲染不受影响
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling');

const DEVICE_CONFIG = (() => {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'config', 'devices.json'), 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    return { devices: [] };
  }
})();

const SUPPORTED = (DEVICE_CONFIG.devices || []).map((d) => ({
  vendorId: d.vendorId,
  productId: d.productId,
  usagePage: d.usagePage,
  usage: d.usage
}));

const ACCEPT_VENDOR_ANY = !!DEVICE_CONFIG.acceptVendorAny;
const AJAZZ_VID = 7334; // 0x1CA6

function isSupported(device) {
  if (!device) return false;
  const exact = SUPPORTED.some(
    (s) => s.vendorId === device.vendorId && s.productId === device.productId
  );
  // 允许同厂商的其他 PID（例如批次差异 / V2 修订版），避免因配置表未收录而无法连接
  return exact || (ACCEPT_VENDOR_ANY && device.vendorId === AJAZZ_VID);
}

let mainWindow = null;

// 诊断日志：仅在设置 AK_TRACE 环境变量时写入文件
function trace(msg) {
  if (!process.env.AK_TRACE) return;
  try {
    fs.appendFileSync(process.env.AK_TRACE, '[' + new Date().toISOString() + '] ' + msg + '\n');
  } catch (e) { /* ignore */ }
}

process.on('uncaughtException', (err) => {
  trace('UNCAUGHT: ' + (err && err.stack ? err.stack : err));
  try {
    dialog.showErrorBox('客户端启动异常', String(err && err.stack ? err.stack : err));
  } catch (e) { /* ignore */ }
  app.exit(1);
});
process.on('unhandledRejection', (err) => {
  trace('REJECTION: ' + (err && err.stack ? err.stack : err));
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 840,
    minWidth: 1000,
    minHeight: 700,
    show: false,
    backgroundColor: '#0e1116',
    title: '黑爵 AK980 MAX V2 驱动',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: false,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'app', 'index.html'),
    (process.env.AK_DEMO || process.env.AK_VIEW || process.env.AK_CAPTURE)
      ? {
        query: Object.assign(
          {},
          process.env.AK_DEMO ? { demo: '1' } : {},
          process.env.AK_VIEW ? { view: process.env.AK_VIEW } : {},
          process.env.AK_CAPTURE ? { capture: '1' } : {},
          process.env.AK_SCROLL ? { scroll: process.env.AK_SCROLL } : {}
        )
      }
      : undefined);


  // ---- 开发用：由渲染进程缩放出多尺寸图标并打包 ICO ----
  if (process.env.AK_ICON) {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const iconPath = path.join(__dirname, '..', 'app', 'assets', 'logo.png');
        const b64 = fs.readFileSync(iconPath).toString('base64');
        const sizes = [16, 24, 32, 48, 64, 128, 256];
        const js = `(async () => {
          const img = new Image();
          img.src = 'data:image/png;base64,${b64}';
          await img.decode();
          const out = {};
          for (const s of ${JSON.stringify(sizes)}) {
            const c = document.createElement('canvas');
            c.width = s; c.height = s;
            const g = c.getContext('2d');
            g.imageSmoothingQuality = 'high';
            const pad = Math.max(0.4, s * 0.02);
            const r = Math.max(2, s * 0.22);
            const w = s - pad * 2;
            g.beginPath();
            g.moveTo(pad + r, pad);
            g.arcTo(pad + w, pad, pad + w, pad + w, r);
            g.arcTo(pad + w, pad + w, pad, pad + w, r);
            g.arcTo(pad, pad + w, pad, pad, r);
            g.arcTo(pad, pad, pad + w, pad, r);
            g.closePath();
            g.fillStyle = '#ffffff'; g.fill();
            g.strokeStyle = '#e2e6ec'; g.lineWidth = Math.max(0.5, s * 0.012); g.stroke();
            const inner = s * 0.74;
            g.drawImage(img, (s - inner) / 2, (s - inner) / 2, inner, inner);
            out[s] = c.toDataURL('image/png');
          }
          return out;
        })()`;
        const data = await mainWindow.webContents.executeJavaScript(js);

        const imgs = sizes.map((sz) => ({
          size: sz,
          buf: Buffer.from(String(data[sz]).replace(/^data:image\/png;base64,/, ''), 'base64')
        }));
        const header = Buffer.alloc(6);
        header.writeUInt16LE(1, 2);
        header.writeUInt16LE(imgs.length, 4);
        const entries = [];
        const chunks = [];
        let offset = 6 + imgs.length * 16;
        for (const it of imgs) {
          const e = Buffer.alloc(16);
          e.writeUInt8(it.size >= 256 ? 0 : it.size, 0);
          e.writeUInt8(it.size >= 256 ? 0 : it.size, 1);
          e.writeUInt16LE(1, 4);
          e.writeUInt16LE(32, 6);
          e.writeUInt32LE(it.buf.length, 8);
          e.writeUInt32LE(offset, 12);
          entries.push(e);
          chunks.push(it.buf);
          offset += it.buf.length;
        }
        fs.writeFileSync(process.env.AK_ICON, Buffer.concat([header, ...entries, ...chunks]));
        trace('icon written: ' + process.env.AK_ICON);
      } catch (e) {
        trace('ICON_ERR: ' + e.message);
      }
      app.quit();
    });
  }

  // 自动化截图（仅开发校验用，正常启动不会触发）
  if (process.env.AK_CAPTURE) {
    mainWindow.webContents.once('did-finish-load', () => {
      if (process.env.AK_ZOOM) {
        mainWindow.webContents.setZoomFactor(parseFloat(process.env.AK_ZOOM) || 1);
      }
      setTimeout(() => {
        const done = () => {
          mainWindow.webContents.capturePage().then((img) => {
            try {
              fs.writeFileSync(process.env.AK_CAPTURE, img.toPNG());
            } catch (e) { /* ignore */ }
            app.quit();
          }).catch(() => app.quit());
        };
        if (process.env.AK_EVAL) {
          Promise.resolve(mainWindow.webContents.executeJavaScript(process.env.AK_EVAL))
            .then((r) => { trace('EVAL: ' + JSON.stringify(r)); done(); })
            .catch((err) => { trace('EVAL_ERR: ' + err.message); done(); });
        } else {
          done();
        }
      }, 3200);
    });
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // 渲染进程日志转发到诊断文件
  mainWindow.webContents.on('console-message', (e, level, message) => {
    trace('CONSOLE[' + level + ']: ' + message);
  });

  mainWindow.on('maximize', () => mainWindow.webContents.send('window:state', { maximized: true }));
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('window:state', { maximized: false }));

  // 顶部标题栏拖拽区域内的双击行为
  mainWindow.on('closed', () => { mainWindow = null; });

  // 外部链接交给系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function setupHidPermissions() {
  const ses = session.defaultSession;

  // 1) 设备级权限：只放行配置表内的 VID/PID
  ses.setDevicePermissionHandler((details) => {
    if (details.deviceType !== 'hid') return false;
    return isSupported(details.device);
  });

  // 2) 权限检查（部分版本会先走这里）
  ses.setPermissionCheckHandler((wc, permission, origin, details) => {
    if (permission === 'hid') {
      if (details && details.device) return isSupported(details.device);
      return true;
    }
    return false;
  });

  // 3) 设备选择：优先选择带厂商集合（usagePage 0xFFB0）的接口
  ses.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();
    const list = details.deviceList || [];

    const hasVendor = (d) => (d.collections || []).some(
      (c) => c.usagePage === 65456 && c.usage === 1
    );

    const ranked = list
      .filter(isSupported)
      .sort((a, b) => {
        const score = (d) => (hasVendor(d) ? 2 : 0) + (d.productId === 21532 ? 1 : 0);
        return score(b) - score(a);
      });

    if (ranked.length) {
      callback(ranked[0].deviceId);
      return;
    }
    // 未匹配到时回传空串，让前端收到「未选择设备」并可给出提示
    callback('');
  });

  // WebHID 需要显式允许权限请求
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    if (permission === 'hid') return callback(true);
    return callback(true);
  });
}

app.whenReady().then(() => {
  trace('app ready');
  setupHidPermissions();
  trace('hid permissions ok');
  createWindow();
  trace('window created');

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------------- IPC ----------------
ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  platform: process.platform,
  arch: process.arch,
  devices: DEVICE_CONFIG.devices || []
}));

/** 渲染进程读取打包内置配置（file:// 下无法直接 fetch） */
ipcMain.handle('config:read', () => {
  const read = (name, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', name), 'utf8'));
    } catch (e) {
      return fallback;
    }
  };
  return {
    devices: DEVICE_CONFIG,
    keycodes: read('keycodes.json', []),
    limits: read('limits.json', {})
  };
});

ipcMain.handle('window:minimize', () => mainWindow && mainWindow.minimize());
ipcMain.handle('window:maximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
});
ipcMain.handle('window:close', () => mainWindow && mainWindow.close());
ipcMain.handle('window:isMaximized', () => !!(mainWindow && mainWindow.isMaximized()));

ipcMain.handle('config:save', async (evt, payload) => {
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: '导出键盘配置',
    defaultPath: payload && payload.defaultName ? payload.defaultName : 'ak980max-config.json',
    filters: [{ name: '配置文件', extensions: ['json'] }]
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(filePath, payload.content, 'utf8');
    return { ok: true, filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('config:load', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: '导入键盘配置',
    properties: ['openFile'],
    filters: [{ name: '配置文件', extensions: ['json'] }]
  });
  if (canceled || !filePaths || !filePaths.length) return { ok: false, canceled: true };
  try {
    const content = fs.readFileSync(filePaths[0], 'utf8');
    return { ok: true, filePath: filePaths[0], content };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
