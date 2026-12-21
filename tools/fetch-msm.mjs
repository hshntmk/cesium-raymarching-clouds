// 京都大学生存圏研究所の生存圏データベースにある気象庁 MSM の NetCDF から、
// 富士山の周りの格子の値を切り出して data/msm/<日付>.json に書き出す。
//
//   node tools/fetch-msm.mjs 2026-12-20 [2026-12-19 ...]
//
// 日付は日本時間。日本時間の1日（0〜23時）は UTC の前日 15時〜当日 14時なので、UTC の2日分のファイルを読む。
// ファイルは1日分で 130〜180 MB あるが、HTTP の範囲指定で富士山の周りの行だけを読む（1日分で 13 MB ほど）。
// 格子の大きさ（N, SPAN）と中心（ORIGIN）は index.html の WEATHER_N, WEATHER_SPAN, ORIGIN と合わせる。

import fs from "node:fs/promises";
import path from "node:path";

const BASE = "https://database.rish.kyoto-u.ac.jp/arch/jmadata/data/gpv/netcdf";
const OUT_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "data", "msm");
const ORIGIN = { lon: 138.7274, lat: 35.3606 };
const N = 13;
const SPAN = 400000;
const WIND_LEVELS = [850, 500, 300];
const CONCURRENCY = 4;

// ===== NetCDF（クラシック形式）のヘッダー =====
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 4, 6: 8 };

function readValue(view, type, offset) {
  switch (type) {
    case 1: return view.getInt8(offset);
    case 3: return view.getInt16(offset);
    case 4: return view.getInt32(offset);
    case 5: return view.getFloat32(offset);
    case 6: return view.getFloat64(offset);
    default: throw new Error(`型 ${type} は読めません`);
  }
}

function parseHeader(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.toString("latin1", 0, 3) !== "CDF" || buf[3] !== 1) throw new Error("NetCDF のクラシック形式ではありません");
  let o = 4;
  const u32 = () => { const v = view.getUint32(o); o += 4; return v; };
  const name = () => { const n = u32(); const s = buf.toString("latin1", o, o + n); o += (n + 3) & ~3; return s; };
  const values = (type, n) => {
    let v;
    if (type === 2) v = buf.toString("latin1", o, o + n);
    else v = Array.from({ length: n }, (_, i) => readValue(view, type, o + i * TYPE_SIZE[type]));
    o += (n * TYPE_SIZE[type] + 3) & ~3;
    return v;
  };
  const attrs = () => {
    u32();
    const n = u32();
    const a = {};
    for (let i = 0; i < n; i++) { const k = name(); const t = u32(); a[k] = values(t, u32()); }
    return a;
  };
  u32();  // numrecs（このデータでは0。レコード変数はない）
  u32();
  const dims = Array.from({ length: u32() }, () => ({ name: name(), size: u32() }));
  attrs();
  u32();
  const vars = {};
  const nv = u32();
  for (let i = 0; i < nv; i++) {
    const n = name();
    const shape = Array.from({ length: u32() }, () => dims[u32()].size);
    const a = attrs();
    const type = u32();
    u32();
    const begin = u32();
    vars[n] = { shape, type, begin, scale: a.scale_factor?.[0] ?? 1, offset: a.add_offset?.[0] ?? 0 };
  }
  // 座標の変数はヘッダーのすぐ後ろにあり、読み込んだ先頭部分に入っている
  const coord = (n) => {
    const v = vars[n];
    return Array.from({ length: v.shape[0] }, (_, i) => readValue(view, v.type, v.begin + i * TYPE_SIZE[v.type]));
  };
  return { vars, coord };
}

// ===== HTTP =====
async function fetchRange(url, start, end) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
      if (res.status === 404) return null;
      if (res.status !== 206) throw new Error(`${res.status} ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 2) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
}

async function runLimited(tasks) {
  const results = new Array(tasks.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]();
    }
  }));
  return results;
}

// UTC の日付 d（Date）のファイル。なければ null
async function openFile(kind, d) {
  const y = d.getUTCFullYear();
  const md = String(d.getUTCMonth() + 1).padStart(2, "0") + String(d.getUTCDate()).padStart(2, "0");
  const url = `${BASE}/${kind}/${y}/${md}.nc`;
  const head = await fetchRange(url, 0, 65535);
  if (!head) return null;
  return { url, ...parseHeader(head) };
}

// 変数 v の、先頭の添字 lead（time や time,p）と緯度の行 j0〜j1 を読み、物理量の配列にする。
// 値はないものとして扱う範囲（物理的にありえない値）は NaN にする
async function readRows(file, name, lead, j0, j1) {
  const v = file.vars[name];
  const [nlat, nlon] = v.shape.slice(-2);
  let index = 0;
  lead.forEach((x, k) => { index = index * v.shape[k] + x; });
  const size = TYPE_SIZE[v.type];
  const start = v.begin + ((index * nlat + j0) * nlon) * size;
  const buf = await fetchRange(file.url, start, start + (j1 - j0 + 1) * nlon * size - 1);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = new Float64Array((j1 - j0 + 1) * nlon);
  for (let i = 0; i < out.length; i++) out[i] = readValue(view, v.type, i * size) * v.scale + v.offset;
  return out;
}

// ===== 格子の点（index.html の weatherPoints と同じ並び。南西の角から東へ、行ごとに北へ）=====
const WGS84_A = 6378137;
const WGS84_E2 = 6.69437999014e-3;

function enuToLonLat(x, y) {
  const lon0 = (ORIGIN.lon * Math.PI) / 180, lat0 = (ORIGIN.lat * Math.PI) / 180;
  const sl = Math.sin(lon0), cl = Math.cos(lon0), sp = Math.sin(lat0), cp = Math.cos(lat0);
  const n0 = WGS84_A / Math.sqrt(1 - WGS84_E2 * sp * sp);
  const X = n0 * cp * cl - x * sl - y * sp * cl;
  const Y = n0 * cp * sl + x * cl - y * sp * sl;
  const Z = n0 * (1 - WGS84_E2) * sp + y * cp;
  const p = Math.hypot(X, Y);
  let lat = Math.atan2(Z, p * (1 - WGS84_E2));
  for (let i = 0; i < 5; i++) {
    const s = Math.sin(lat);
    const nn = WGS84_A / Math.sqrt(1 - WGS84_E2 * s * s);
    const h = p / Math.cos(lat) - nn;
    lat = Math.atan2(Z, p * (1 - (WGS84_E2 * nn) / (nn + h)));
  }
  return { lon: (Math.atan2(Y, X) * 180) / Math.PI, lat: (lat * 180) / Math.PI };
}

const STEP = SPAN / (N - 1);
const points = [];
for (let j = 0; j < N; j++) {
  for (let i = 0; i < N; i++) {
    const c = enuToLonLat((i - (N - 1) / 2) * STEP, (j - (N - 1) / 2) * STEP);
    // 点の周りの STEP 四方（緯度経度の幅）
    const phi = (c.lat * Math.PI) / 180;
    const mLat = 111132.92 - 559.82 * Math.cos(2 * phi);
    const mLon = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
    points.push({ ...c, dLat: STEP / 2 / mLat, dLon: STEP / 2 / mLon });
  }
}

// 緯度経度の配列 lat, lon の上で、各点の周りに入る格子の添字を集める。
// 返す行の範囲 j0〜j1 と、点ごとの [行 - j0, 列] の一覧
function cellsFor(lat, lon) {
  const lists = points.map((pt) => {
    const cells = [];
    lat.forEach((la, j) => {
      if (Math.abs(la - pt.lat) > pt.dLat) return;
      lon.forEach((lo, i) => { if (Math.abs(lo - pt.lon) <= pt.dLon) cells.push([j, i]); });
    });
    if (!cells.length) throw new Error("格子の点が MSM の範囲の外にあります");
    return cells;
  });
  const rows = lists.flat().map(([j]) => j);
  const j0 = Math.min(...rows), j1 = Math.max(...rows);
  return { j0, j1, lists: lists.map((cells) => cells.map(([j, i]) => [j - j0, i])) };
}

// 富士山の位置での双線形補間に使う4点と重み
function bilinearFor(lat, lon) {
  const find = (arr, x) => {
    for (let k = 0; k < arr.length - 1; k++) {
      const a = arr[k], b = arr[k + 1];
      if ((x - a) * (x - b) <= 0) return [k, (x - a) / (b - a)];
    }
    throw new Error("富士山が MSM の範囲の外にあります");
  };
  const [j, tj] = find(lat, ORIGIN.lat);
  const [i, ti] = find(lon, ORIGIN.lon);
  return { j0: j, j1: j + 1, weights: [[0, i, (1 - tj) * (1 - ti)], [0, i + 1, (1 - tj) * ti], [1, i, tj * (1 - ti)], [1, i + 1, tj * ti]] };
}

// ===== 1日分 =====
const round1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

// 相対湿度 (%) と気温 (℃) から露点 (℃)。Magnus の式
function dewPoint(t, rh) {
  const g = Math.log(Math.max(rh, 1) / 100) + (17.62 * t) / (243.12 + t);
  return (243.12 * g) / (17.62 - g);
}

// 海面気圧と地上気圧の比から、モデルの地形の標高 (m) を出す。気温は地上の値から 6.5 K/km で下ろした平均を使う
function elevationFrom(psea, sp, tK) {
  let z = 0;
  for (let k = 0; k < 3; k++) z = 29.27 * (tK + 0.00325 * z) * Math.log(psea / sp);
  return z;
}

async function fetchDay(date) {
  const day = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) throw new Error(`日付が読めません: ${date}`);
  const prev = new Date(day.getTime() - 86400e3);

  // ---- 地表面（1時間ごと）----
  const sFiles = await Promise.all([openFile("MSM-S", prev), openFile("MSM-S", day)]);
  const sRef = sFiles.find(Boolean);
  if (!sRef) throw new Error("MSM-S のファイルがありません");
  const sCells = cellsFor(sRef.coord("lat"), sRef.coord("lon"));
  // 日本時間 h 時 → [ファイル, 時刻の添字]。前日のファイルの 15〜23 時と当日のファイルの 0〜14 時
  const sHours = Array.from({ length: 24 }, (_, h) => (h < 9 ? [sFiles[0], h + 15] : [sFiles[1], h - 9]));
  const S_VARS = ["ncld_low", "ncld_mid", "ncld_upper", "temp", "rh", "psea", "sp"];
  const tasks = [];
  sHours.forEach(([file, t], h) => {
    if (!file) return;
    for (const v of S_VARS) tasks.push(async () => ({ h, v, rows: await readRows(file, v, [t], sCells.j0, sCells.j1) }));
  });
  const nlonS = sRef.vars.temp.shape[2];
  const sData = Array.from({ length: 24 }, () => ({}));
  for (const r of await runLimited(tasks)) sData[r.h][r.v] = r.rows;

  const out = points.map(() => ({ low: [], mid: [], high: [], temp: [], dew: [], elevation: null }));
  const elevSum = points.map(() => [0, 0]);
  for (let h = 0; h < 24; h++) {
    const d = sData[h];
    points.forEach((_, k) => {
      const o = out[k];
      if (!d.temp) {
        for (const key of ["low", "mid", "high", "temp", "dew"]) o[key].push(null);
        return;
      }
      const acc = { low: 0, mid: 0, high: 0, temp: 0, dew: 0, n: 0 };
      for (const [j, i] of sCells.lists[k]) {
        const idx = j * nlonS + i;
        const low = d.ncld_low[idx], mid = d.ncld_mid[idx], high = d.ncld_upper[idx];
        const tK = d.temp[idx], rh = d.rh[idx], psea = d.psea[idx], sp = d.sp[idx];
        const valid = [low, mid, high].every((c) => c >= -1 && c <= 101) && tK > 180 && tK < 340 && rh >= 0 && rh <= 105 && sp > 50000 && psea > 85000;
        if (!valid) continue;
        acc.low += low; acc.mid += mid; acc.high += high;
        acc.temp += tK - 273.15;
        acc.dew += dewPoint(tK - 273.15, rh);
        acc.n++;
        elevSum[k][0] += Math.max(elevationFrom(psea, sp, tK), 0);
        elevSum[k][1]++;
      }
      // 半分より多くの格子点が欠けていたら、その時刻の値はないことにする
      const ok = acc.n * 2 > sCells.lists[k].length;
      const clampPct = (v) => Math.min(Math.max(v, 0), 100);
      o.low.push(ok ? round1(clampPct(acc.low / acc.n)) : null);
      o.mid.push(ok ? round1(clampPct(acc.mid / acc.n)) : null);
      o.high.push(ok ? round1(clampPct(acc.high / acc.n)) : null);
      o.temp.push(ok ? round1(acc.temp / acc.n) : null);
      o.dew.push(ok ? round1(acc.dew / acc.n) : null);
    });
  }
  out.forEach((o, k) => { o.elevation = elevSum[k][1] ? Math.round(elevSum[k][0] / elevSum[k][1]) : null; });

  // ---- 気圧面（3時間ごと）の風。富士山の位置で補間する ----
  const pFiles = await Promise.all([openFile("MSM-P", prev), openFile("MSM-P", day)]);
  const pRef = pFiles.find(Boolean);
  const wind = {};
  if (pRef) {
    const bl = bilinearFor(pRef.coord("lat"), pRef.coord("lon"));
    const levels = pRef.coord("p");
    const nlonP = pRef.vars.u.shape[3];
    // 日本時間 0, 3, …, 24 時（UTC 前日 15 時〜当日 15 時）→ [ファイル, 時刻の添字]
    const pTimes = Array.from({ length: 9 }, (_, k) => (k < 3 ? [pFiles[0], k + 5] : [pFiles[1], k - 3]));
    const pTasks = [];
    for (const level of WIND_LEVELS) {
      const kp = levels.indexOf(level);
      if (kp < 0) throw new Error(`${level} hPa がありません`);
      pTimes.forEach(([file, t], k) => {
        if (!file) return;
        for (const v of ["u", "v"]) {
          pTasks.push(async () => {
            const rows = await readRows(file, v, [t, kp], bl.j0, bl.j1);
            const value = bl.weights.reduce((s, [j, i, w]) => s + w * rows[j * nlonP + i], 0);
            return { level, k, v, value: Math.abs(value) < 150 ? value : NaN };
          });
        }
      });
    }
    const samples = {};
    for (const r of await runLimited(pTasks)) ((samples[r.level] ??= { u: [], v: [] })[r.v][r.k] = r.value);
    for (const level of WIND_LEVELS) {
      wind[level] = { u: [], v: [] };
      for (const c of ["u", "v"]) {
        const s = samples[level]?.[c] ?? [];
        for (let h = 0; h < 24; h++) {
          const k = Math.floor(h / 3), t = (h % 3) / 3;
          // 次の時刻のファイルがまだないときは、直前の値をそのまま使う
          const a = s[k] ?? NaN, b = Number.isFinite(s[k + 1]) ? s[k + 1] : a;
          wind[level][c].push(round1(a + (b - a) * t));
        }
      }
    }
  } else {
    for (const level of WIND_LEVELS) wind[level] = { u: Array(24).fill(null), v: Array(24).fill(null) };
  }

  return {
    date,
    source: "気象庁 MSM（京都大学生存圏研究所 生存圏データベースの NetCDF）",
    grid: { n: N, span: SPAN },
    points: out,
    wind,
  };
}

// ===== 実行 =====
const dates = process.argv.slice(2);
if (!dates.length || dates.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))) {
  console.error("使い方: node tools/fetch-msm.mjs YYYY-MM-DD [YYYY-MM-DD ...]（日本時間の日付）");
  process.exit(1);
}
await fs.mkdir(OUT_DIR, { recursive: true });
for (const date of dates) {
  let data;
  try {
    data = await fetchDay(date);
  } catch (e) {
    console.error(`${date}: ${e.message}`);
    process.exitCode = 1;
    continue;
  }
  const missing = data.points[0].temp.filter((v) => v == null).length;
  const file = path.join(OUT_DIR, `${date}.json`);
  await fs.writeFile(file, JSON.stringify(data));
  console.log(`${date}: ${path.relative(process.cwd(), file)} に書き出しました${missing ? `（${missing} 時間分はデータがありません）` : ""}`);
}
