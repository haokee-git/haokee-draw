import WebSocket from 'ws';
import fetch from 'node-fetch';
import fs from 'fs/promises';
import { PNG } from 'pngjs';

// 配置常量
const API_BASE = 'https://paintboard.luogu.me';
const WS_URL = 'wss://paintboard.luogu.me/api/paintboard/ws';
const ACCESS_KEY_PATH = './绘版_accesskey.txt';
const IMAGE_PATH = './image.png';
const UID = PLEASE_INPUT; // 用户提供的 UID

// 绘版尺寸与平铺参数
const BOARD_WIDTH = 1000;
const BOARD_HEIGHT = 600;
const TILE_W = 200;
const TILE_H = 200;
const TILE_COLS = Math.floor(BOARD_WIDTH / TILE_W); // 5
const TILE_ROWS = Math.floor(BOARD_HEIGHT / TILE_H); // 3
const ROW_GROUP_SIZE = 5; // 5 行为一组

// 粘包与速率控制
const UNITS_PER_MERGE = 512; // 256 个包粘一个包
const MERGES_PER_SECOND = 120; // 每秒发送 120 个包

// 运行状态
let ws = null;
let running = false;
let restarting = false;
let paintId = 0;
let paintCount = 0;

// 粘包队列
let unitQueue = []; // 存放单元包 Uint8Array
let queuedUnits = 0; // 队列中单元个数

// 发送调度
let sendTicker = null;
let sendStartEpoch = 0;
let sentMerges = 0; // 已发送的粘包数量（每秒重置）
let lastSecondEpoch = 0;

// 重连控制
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 10;
const RECONNECT_INTERVAL_MS = 1000;

// 工具函数
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function uuidToBytes(uuid) {
  const hex = uuid.replace(/-/g, '').toLowerCase();
  if (hex.length !== 32) throw new Error('Token 字符串不是 128 位 UUID');
  const arr = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    arr[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return arr;
}

function uintToBytesLE(uint, bytes) {
  const array = new Uint8Array(bytes);
  let v = uint >>> 0;
  for (let i = 0; i < bytes; i++) {
    array[i] = v & 0xff;
    v = v >>> 8;
  }
  return array;
}

async function readAccessKey() {
  const content = await fs.readFile(ACCESS_KEY_PATH, 'utf-8');
  return content.trim();
}

async function getToken(uid, accessKey) {
  const resp = await fetch(`${API_BASE}/api/auth/gettoken`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ uid, access_key: accessKey })
  });
  if (!resp.ok) {
    throw new Error(`获取 Token 失败：HTTP ${resp.status}`);
  }
  const json = await resp.json().catch(async () => {
    const text = await resp.text();
    throw new Error(`获取 Token 响应无法解析：${text}`);
  });
  // 兼容不同封装结构
  const data = json?.data ?? json;
  if (data?.errorType) {
    throw new Error(`获取 Token 错误：${data.errorType}`);
  }
  const token = data?.token;
  if (!token || typeof token !== 'string') {
    throw new Error('获取 Token 成功但未返回 token 字符串');
  }
  return token;
}

async function loadImagePNG(path) {
  const buf = await fs.readFile(path);
  const img = PNG.sync.read(buf);
  const { width, height, data } = img; // data: RGBA
  if (width !== TILE_W || height !== TILE_H) {
    throw new Error(`图片尺寸必须为 ${TILE_W}x${TILE_H}，当前为 ${width}x${height}`);
  }
  return { width, height, data, channels: 4 };
}

function getPixelRGB(image, x, y) {
  const { data, channels, width } = image;
  const idx = (y * width + x) * channels;
  const r = data[idx];
  const g = data[idx + 1];
  const b = data[idx + 2];
  const a = channels >= 4 ? data[idx + 3] : 255;
  // 若透明像素，则不绘制；返回 null 表示跳过
  if (a < 128) return null;
  return { r, g, b };
}

function appendUnit(unit) {
  unitQueue.push(unit);
  queuedUnits += 1;
}

function mergeUpToN(maxUnits) {
  if (queuedUnits === 0) return null;
  const takeUnits = Math.min(maxUnits, queuedUnits);
  // 计算总长度
  let totalSize = 0;
  for (let i = 0; i < takeUnits; i++) totalSize += unitQueue[i].length;
  const merged = new Uint8Array(totalSize);
  let offset = 0;
  for (let i = 0; i < takeUnits; i++) {
    merged.set(unitQueue[i], offset);
    offset += unitQueue[i].length;
  }
  // 移除已取出的单元
  unitQueue = unitQueue.slice(takeUnits);
  queuedUnits -= takeUnits;
  return merged;
}

function buildPaintUnit(uid, tokenBytes, x, y, r, g, b) {
  const id = (paintId++) % 4294967296; // Uint32
  paintCount++;
  const unit = new Uint8Array([
    0xfe,
    ...uintToBytesLE(x, 2),
    ...uintToBytesLE(y, 2),
    r, g, b,
    ...uintToBytesLE(uid, 3),
    ...tokenBytes,
    ...uintToBytesLE(id, 4)
  ]);
  return unit;
}

function startSendScheduler() {
  if (sendTicker) return;
  sendStartEpoch = Date.now();
  lastSecondEpoch = sendStartEpoch;
  sentMerges = 0;
  // 使用高频 tick，根据时间预算精确发送 120 个粘包每秒
  sendTicker = setInterval(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    // 每秒重置统计（防止漂移）
    if (now - lastSecondEpoch >= 1000) {
      lastSecondEpoch += 1000 * Math.floor((now - lastSecondEpoch) / 1000);
      sentMerges = 0;
    }
    // 计算目标应发送的粘包数量
    const elapsedSinceStart = now - sendStartEpoch;
    const targetMerges = Math.floor(elapsedSinceStart / (1000 / MERGES_PER_SECOND));
    let toSend = targetMerges - sentMerges;
    // 限制每次 tick 只送一个，避免长时间 backlog 导致瞬时暴增
    if (toSend > 1) toSend = 1;
    while (toSend > 0) {
      const merged = mergeUpToN(UNITS_PER_MERGE);
      if (!merged) break;
      try {
        ws.send(merged);
        sentMerges += 1;
      } catch (e) {
        // 发送失败不增加 sentMerges，稍后重试
        break;
      }
      toSend -= 1;
    }
  }, 5);
}

function stopSendScheduler() {
  if (sendTicker) {
    clearInterval(sendTicker);
    sendTicker = null;
  }
}

async function connectWS() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(WS_URL);
    socket.on('open', () => resolve(socket));
    socket.on('error', (err) => reject(err));
    // 若 5 秒内未打开，视为失败
    const timeout = setTimeout(() => {
      try { socket.terminate(); } catch (_) {}
      reject(new Error('连接 WebSocket 超时'));
    }, 5000);
    socket.on('open', () => clearTimeout(timeout));
    socket.on('close', () => clearTimeout(timeout));
  });
}

function bindWSHandlers(tokenBytes) {
  ws.on('message', (data /*, isBinary*/ ) => {
    // ws@8 返回的是 Buffer
    const buf = data instanceof Buffer ? new Uint8Array(data) : new Uint8Array(data);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let offset = 0;
    while (offset < dv.byteLength) {
      const type = dv.getUint8(offset); offset += 1;
      switch (type) {
        case 0xfa: {
          const x = dv.getUint16(offset, true);
          const y = dv.getUint16(offset + 2, true);
          const r = dv.getUint8(offset + 4);
          const g = dv.getUint8(offset + 5);
          const b = dv.getUint8(offset + 6);
          offset += 7;
          // 服务端广播绘画事件，此处可用于本地镜像或统计
          break;
        }
        case 0xfc: {
          // 心跳：立即回复 Pong
          try { ws.send(new Uint8Array([0xfb])); } catch (_) {}
          break;
        }
        case 0xff: {
          const id = dv.getUint32(offset, true);
          const code = dv.getUint8(offset + 4);
          offset += 5;
          // 绘画结果可选日志
          // 0xef 成功，0xee 冷却，0xed Token 无效等
          if (code === 0xef) {
            // 成功，不额外操作
          } else if (code === 0xee) {
            // 正在冷却，忽略继续
          } else if (code === 0xed) {
            console.error(`绘图识别码 ${id} 返回：Token 无效 (0xed)`);
          } else if (code === 0xea) {
            console.error(`绘图识别码 ${id} 返回：服务器错误 (0xea)`);
          }
          break;
        }
        default: {
          // 未知类型，忽略
          break;
        }
      }
    }
  });

  ws.on('close', (code, reason) => {
    console.log(`WebSocket 已关闭 (${code}): ${reason || ''}`);
    stopSendScheduler();
    // 尝试重连
    handleReconnect(tokenBytes).catch(async (err) => {
      console.error(`重连失败：${err.message}，准备重启程序。`);
      await restartProgram();
    });
  });

  ws.on('error', (err) => {
    console.error(`WebSocket 错误：${err.message}`);
  });
}

async function handleReconnect(tokenBytes) {
  reconnectAttempts = 0;
  while (reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
    reconnectAttempts += 1;
    console.log(`尝试重连 (${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`);
    try {
      ws = await connectWS();
      console.log('重连成功。');
      startSendScheduler();
      bindWSHandlers(tokenBytes);
      return; // 成功重连
    } catch (err) {
      console.error(`重连失败：${err.message}`);
      await sleep(RECONNECT_INTERVAL_MS);
    }
  }
  throw new Error('达到最大重连次数');
}

async function restartProgram() {
  if (restarting) return;
  restarting = true;
  console.log('正在重启绘图程序...');
  try {
    stopSendScheduler();
    try { ws?.terminate(); } catch (_) {}
  } catch (_) {}
  // 清空状态
  unitQueue = [];
  queuedUnits = 0;
  paintId = 0;
  paintCount = 0;
  reconnectAttempts = 0;
  sendStartEpoch = 0;
  sentMerges = 0;
  lastSecondEpoch = 0;
  running = false;
  restarting = false;
  // 重新启动主流程
  await main();
}

async function drawLoop(uid, tokenBytes, image) {
  running = true;
  while (running) {
    const loopStart = Date.now();
    for (let tileRow = 0; tileRow < TILE_ROWS; tileRow++) {
      for (let tileCol = 0; tileCol < TILE_COLS; tileCol++) {
        const baseX = tileCol * TILE_W;
        const baseY = tileRow * TILE_H;
        for (let rg = 0; rg < TILE_H; rg += ROW_GROUP_SIZE) {
          // 一组 5 行同时入队
          for (let dy = 0; dy < ROW_GROUP_SIZE && (rg + dy) < TILE_H; dy++) {
            const yLocal = rg + dy;
            const yBoard = baseY + yLocal;
            for (let xLocal = 0; xLocal < TILE_W; xLocal++) {
              const xBoard = baseX + xLocal;
              const rgb = getPixelRGB(image, xLocal, yLocal);
              if (!rgb) continue; // 透明跳过
              const unit = buildPaintUnit(uid, tokenBytes, xBoard, yBoard, rgb.r, rgb.g, rgb.b);
              appendUnit(unit);
            }
          }
        }
      }
    }
    const loopEnd = Date.now();
    console.log(`一轮入队完成，耗时 ${(loopEnd - loopStart)}ms，累计绘图单元 ${paintCount}`);
    // 等待队列清空再开始下一轮，避免无限增长
    while (queuedUnits > 0) {
      await sleep(100);
    }
    // 继续下一轮（循环）
  }
}

async function main() {
  try {
    const accessKey = await readAccessKey();
    console.log('AccessKey 已读取。');
    const token = await getToken(UID, accessKey);
    console.log('Token 获取成功。');
    const tokenBytes = uuidToBytes(token);
    const image = await loadImagePNG(IMAGE_PATH);
    console.log(`图片加载完成：${image.width}x${image.height}`);

    // 建立 WebSocket 连接
    ws = await connectWS();
    console.log('WebSocket 连接已打开。');
    bindWSHandlers(tokenBytes);
    startSendScheduler();

    // 启动绘图循环（平铺覆盖 + 分组绘制 + 循环）
    await drawLoop(UID, tokenBytes, image);
  } catch (err) {
    console.error(`主流程错误：${err.message}`);
    // 在初始化阶段失败，稍后重试启动
    await sleep(1000);
    await restartProgram();
  }
}

// 优雅退出
process.on('SIGINT', async () => {
  console.log('收到中断信号，正在退出...');
  running = false;
  stopSendScheduler();
  try { ws?.close(); } catch (_) {}
  process.exit(0);
});

// 启动
main();