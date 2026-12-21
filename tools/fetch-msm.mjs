// 京都大学生存圏研究所の生存圏データベースにある気象庁 MSM の NetCDF から、
// 雲を描くのに使う値を日本時間の1日分ずつ取り出して data/msm/<日付>/ に書き出す。
//
//   node tools/fetch-msm.mjs 2026-12-20 [2026-12-19 ...]
//
// 書き出すもの
//   00.png〜23.png  日本時間の時刻ごとの、MSM の範囲全体（東経 120〜150 度、北緯 22.4〜47.6 度）の画像。
//                   0.125 度 × 0.1 度間隔（約 10km）の 241×253 画素で、北が上。
//                   r: 下層雲量, g: 中層雲量, b: 上層雲量（0〜100% を 0〜255）、
//                   a: 下層の雲底（海面からの高さ。0〜BASE_MAX m を 0〜255。0 はデータなし）
//   day.json        画像の格子、書き出した時刻、上空の風（約 1 度間隔、3 時間ごと）
//
// 日本時間の1日（0〜23時）は UTC の前日 15時〜当日 14時なので、UTC の2日分のファイルを読む。
// UTC の日ごとのファイルは、その日が終わってから置かれる。まだない時刻は最新1週間の予報から読み、
// day.json の forecast に記録する。日ごとのファイルが置かれたあとで取り込み直すと、置き換わる。
// 地表面データは範囲全体を読むので、1日分で 90MB ほどの通信になる。

import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

const BASE = "https://database.rish.kyoto-u.ac.jp/arch/jmadata/data/gpv/netcdf";
const OUT_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "data", "msm");
const BASE_MAX = 6000;  // index.html の WEATHER_BASE_MAX と合わせる
const WIND_LEVELS = [850, 500, 300];
const WIND_STEP = 8;    // 風を取り出す間隔（気圧面データの格子で何個おきか。8 で経度 1 度、緯度 0.8 度）
const CONCURRENCY = 7;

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

// ===== どのファイルのどの時刻を読むか =====
// 解析値を中心に再構成した日ごとのファイル（netcdf/MSM-S/<年>/<月日>.nc）を使う。
// それがまだ置かれていない日は、最新1週間の予報（latest/<年月日>/MSM<年月日時>S.nc）から、
// その時刻より前で最も新しい初期時刻の予報値を使う
const LATEST = "https://database.rish.kyoto-u.ac.jp/arch/jmadata/data/gpv/latest";
const MAX_LEAD = 33;  // 予報のファイルに入っている時間（初期時刻から何時間後まで）
const pad2 = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`;

const files = new Map();  // URL → ファイルを開く処理（Promise）。なければ null
function openFile(url) {
  if (!files.has(url)) {
    files.set(url, fetchRange(url, 0, 65535).then((head) => (head ? { url, ...parseHeader(head) } : null)));
  }
  return files.get(url);
}

const listings = new Map();  // UTC の日付 → その日の予報の初期時刻（Date）の一覧
function latestInits(day) {
  const key = ymd(day);
  if (!listings.has(key)) {
    listings.set(key, fetch(`${LATEST}/${key}/`).then(async (res) => {
      if (!res.ok) return [];
      const names = (await res.text()).match(/MSM\d{10}S\.nc/g) ?? [];
      return [...new Set(names)].map((n) => new Date(Date.UTC(+n.slice(3, 7), +n.slice(7, 9) - 1, +n.slice(9, 11), +n.slice(11, 13))));
    }));
  }
  return listings.get(key);
}

// UTC の正時 time（Date）の値がある { file, t（時刻の添字）, forecast }。kind は "S"（地表面）か "P"（気圧面）。なければ null
async function locate(kind, time) {
  const step = kind === "S" ? 1 : 3;  // ファイルの時刻の間隔
  const h = time.getUTCHours();
  if (h % step) return null;
  const archive = await openFile(`${BASE}/MSM-${kind}/${time.getUTCFullYear()}/${ymd(time).slice(4)}.nc`);
  if (archive) return { file: archive, t: h / step, forecast: false };
  const prevDay = new Date(time.getTime() - 86400e3);
  const inits = [...(await latestInits(prevDay)), ...(await latestInits(time))]
    .filter((init) => init <= time)
    .sort((a, b) => b - a);
  for (const init of inits) {
    const lead = (time - init) / 3600e3;
    if (lead > MAX_LEAD) break;
    const file = await openFile(`${LATEST}/${ymd(init)}/MSM${ymd(init)}${pad2(init.getUTCHours())}${kind}.nc`);
    if (file && lead / step < file.vars.u.shape[0]) return { file, t: lead / step, forecast: true };
  }
  return null;
}

// 変数 name の、先頭の添字 lead（time や time,p）の面全体を読み、物理量の配列にする
async function readSlice(file, name, lead) {
  const v = file.vars[name];
  const [nlat, nlon] = v.shape.slice(-2);
  let index = 0;
  lead.forEach((x, k) => { index = index * v.shape[k] + x; });
  const size = TYPE_SIZE[v.type];
  const start = v.begin + index * nlat * nlon * size;
  const buf = await fetchRange(file.url, start, start + nlat * nlon * size - 1);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = new Float32Array(nlat * nlon);
  for (let i = 0; i < out.length; i++) out[i] = readValue(view, v.type, i * size) * v.scale + v.offset;
  return out;
}

// ===== PNG（RGBA 8bit）=====
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
// 行ごとに、差の絶対値の和が最も小さくなるフィルターを選ぶ
function encodePng(rgba, width, height) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  const line = Buffer.alloc(stride);
  const best = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const cur = rgba.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? rgba.subarray((y - 1) * stride, y * stride) : null;
    let bestSum = Infinity, bestType = 0;
    for (let type = 0; type < 5; type++) {
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? cur[i - 4] : 0, b = up ? up[i] : 0, c = up && i >= 4 ? up[i - 4] : 0;
        const pred = type === 0 ? 0 : type === 1 ? a : type === 2 ? b : type === 3 ? (a + b) >> 1 : paeth(a, b, c);
        const v = (cur[i] - pred) & 0xff;
        line[i] = v;
        sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) { bestSum = sum; bestType = type; line.copy(best); }
    }
    raw[y * (stride + 1)] = bestType;
    best.copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ===== 1時間分の画像 =====
// 相対湿度 (%) と気温 (℃) から露点 (℃)。Magnus の式
function dewPoint(t, rh) {
  const g = Math.log(Math.max(rh, 1) / 100) + (17.62 * t) / (243.12 + t);
  return (243.12 * g) / (17.62 - g);
}

// 海面気圧と地上気圧の比から、モデルの地形の標高 (m) を出す。気温は地上の値から 6.5 K/km で下ろした平均を使う
function elevationFrom(psea, sp, tK) {
  let z = 0;
  for (let k = 0; k < 3; k++) z = 29.27 * (tK + 0.00325 * z) * Math.log(psea / sp);
  return Math.max(z, 0);
}

// 地表面データ（約 5km 間隔）の1時刻分から、2つおきの格子点（気圧面データと同じ約 10km 間隔）の画像を作る。
// 値は周りの 3×3 点を 1-2-1 の重みで平均する
function makeImage(f, nlonS, nlatS) {
  const width = (nlonS + 1) / 2, height = (nlatS + 1) / 2;
  const n = nlonS * nlatS;
  // 5km の格子点ごとの雲底。値がおかしい点は NaN
  const base = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const tK = f.temp[k], rh = f.rh[k], psea = f.psea[k], sp = f.sp[k];
    const ok = [f.ncld_low[k], f.ncld_mid[k], f.ncld_upper[k]].every((c) => c >= -1 && c <= 101)
      && tK > 180 && tK < 340 && rh >= 0 && rh <= 105 && sp > 40000 && psea > 85000;
    if (!ok) { base[k] = NaN; continue; }
    // 地上の空気が持ち上がって飽和する高さ（持ち上げ凝結高度）を、気温と露点の差から見積もり（1℃ につき 125m）、標高に足す
    const t = tK - 273.15;
    base[k] = elevationFrom(psea, sp, tK) + 125 * Math.max(t - dewPoint(t, rh), 0);
  }
  const rgba = Buffer.alloc(width * height * 4);
  const pct = (v) => Math.round((Math.min(Math.max(v, 0), 100) / 100) * 255);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const acc = [0, 0, 0, 0];
      let wsum = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const jj = 2 * j + dj, ii = 2 * i + di;
          if (jj < 0 || jj >= nlatS || ii < 0 || ii >= nlonS) continue;
          const k = jj * nlonS + ii;
          if (Number.isNaN(base[k])) continue;
          const w = (2 - Math.abs(di)) * (2 - Math.abs(dj));
          acc[0] += w * f.ncld_low[k];
          acc[1] += w * f.ncld_mid[k];
          acc[2] += w * f.ncld_upper[k];
          acc[3] += w * base[k];
          wsum += w;
        }
      }
      if (wsum === 0) continue;  // a が 0 のままなら、データなし
      const o = (j * width + i) * 4;
      rgba[o] = pct(acc[0] / wsum);
      rgba[o + 1] = pct(acc[1] / wsum);
      rgba[o + 2] = pct(acc[2] / wsum);
      rgba[o + 3] = Math.max(1, Math.round((Math.min(acc[3] / wsum, BASE_MAX) / BASE_MAX) * 255));
    }
  }
  return { rgba, width, height };
}

// ===== 1日分 =====
const round1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const S_VARS = ["ncld_low", "ncld_mid", "ncld_upper", "temp", "rh", "psea", "sp"];

// 緯度経度の座標の配列から、始点と間隔（step 個おき）。float32 の端数を丸める
const axis = (arr, step) => ({ start: Math.round(arr[0] * 1e4) / 1e4, step: Math.round((arr[1] - arr[0]) * step * 1e4) / 1e4 });

async function fetchDay(date) {
  const day = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) throw new Error("日付が読めません");
  // 日本時間 h 時の UTC
  const utc = (h) => new Date(day.getTime() + (h - 9) * 3600e3);

  // 日本時間 0〜23 時の地表面のファイル
  const sLocs = await Promise.all(Array.from({ length: 24 }, (_, h) => locate("S", utc(h))));
  const sRef = sLocs.find(Boolean)?.file;
  if (!sRef) throw new Error("MSM-S のファイルがありません");
  const dir = path.join(OUT_DIR, date);
  await fs.mkdir(dir, { recursive: true });

  // ---- 地表面（1時間ごと）----
  const latS = sRef.coord("lat"), lonS = sRef.coord("lon");
  const nlatS = latS.length, nlonS = lonS.length;
  const lonAxis = axis(lonS, 2), latAxis = axis(latS, 2);
  const grid = { lon0: lonAxis.start, dlon: lonAxis.step, lat0: latAxis.start, dlat: latAxis.step, width: (nlonS + 1) / 2, height: (nlatS + 1) / 2 };
  const hours = [], forecast = [];
  for (let h = 0; h < 24; h++) {
    const loc = sLocs[h];
    const png = path.join(dir, `${pad2(h)}.png`);
    if (!loc) {
      await fs.rm(png, { force: true });
      continue;
    }
    if (loc.forecast) forecast.push(h);
    const slices = await runLimited(S_VARS.map((v) => () => readSlice(loc.file, v, [loc.t])));
    const f = Object.fromEntries(S_VARS.map((v, k) => [v, slices[k]]));
    const img = makeImage(f, nlonS, nlatS);
    await fs.writeFile(png, encodePng(img.rgba, img.width, img.height));
    hours.push(h);
    process.stdout.write(`\r${date}: ${h + 1}/24 時間`);
  }
  process.stdout.write("\r");

  // ---- 気圧面（3時間ごと）の風。WIND_STEP おきの格子点で取り出す ----
  // 日本時間 0, 3, …, 24 時（24 は翌日の 0 時）
  const pLocs = await Promise.all(Array.from({ length: 9 }, (_, k) => locate("P", utc(k * 3))));
  const pRef = pLocs.find(Boolean)?.file;
  let wind = null;
  if (pRef) {
    const latP = pRef.coord("lat"), lonP = pRef.coord("lon"), levels = pRef.coord("p");
    const nlonP = lonP.length;
    const rows = [], cols = [];
    for (let j = 0; j < latP.length; j += WIND_STEP) rows.push(j);
    for (let i = 0; i < nlonP; i += WIND_STEP) cols.push(i);
    const tasks = [];
    for (const level of WIND_LEVELS) {
      const kp = levels.indexOf(level);
      if (kp < 0) throw new Error(`${level} hPa がありません`);
      pLocs.forEach((loc, k) => {
        for (const v of ["u", "v"]) {
          tasks.push(async () => {
            if (!loc) return { level, k, v, values: null };
            const s = await readSlice(loc.file, v, [loc.t, kp]);
            const values = rows.flatMap((j) => cols.map((i) => {
              const x = s[j * nlonP + i];
              return Math.abs(x) < 150 ? round1(x) : null;
            }));
            return { level, k, v, values };
          });
        }
      });
    }
    const lonW = axis(lonP, WIND_STEP), latW = axis(latP, WIND_STEP);
    wind = {
      lon0: lonW.start, dlon: lonW.step, lat0: latW.start, dlat: latW.step,
      width: cols.length, height: rows.length,
      hours: pLocs.map((_, k) => k * 3),  // 日本時間。24 は翌日の 0 時
      levels: WIND_LEVELS,
      // [高さ][時刻] に、北の行から順に東西に並べた値（m/s）。その時刻のファイルがなければ null
      u: WIND_LEVELS.map(() => []),
      v: WIND_LEVELS.map(() => []),
    };
    for (const r of await runLimited(tasks)) wind[r.v][WIND_LEVELS.indexOf(r.level)][r.k] = r.values;
  }

  const meta = {
    date,
    source: "気象庁 MSM（京都大学生存圏研究所 生存圏データベースの NetCDF）",
    grid,       // 画像の左上の画素の経度・緯度と、画素の間隔（緯度は北から南へ進むので負）
    baseMax: BASE_MAX,
    hours,      // 画像がある時刻（日本時間）
    forecast,   // そのうち、日ごとのファイルがまだなく、最新の予報の値を使った時刻
    wind,
  };
  await fs.writeFile(path.join(dir, "day.json"), JSON.stringify(meta));
  return { dir, hours, forecast };
}

// ===== 実行 =====
const dates = process.argv.slice(2);
if (!dates.length || dates.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))) {
  console.error("使い方: node tools/fetch-msm.mjs YYYY-MM-DD [YYYY-MM-DD ...]（日本時間の日付）");
  process.exit(1);
}
for (const date of dates) {
  try {
    const { dir, hours, forecast } = await fetchDay(date);
    const notes = [];
    if (forecast.length) notes.push(`${forecast.length} 時間分は予報値`);
    if (hours.length < 24) notes.push(`${24 - hours.length} 時間分はデータがありません`);
    console.log(`${date}: ${path.relative(process.cwd(), dir)} に書き出しました${notes.length ? `（${notes.join("、")}）` : ""}`);
  } catch (e) {
    console.error(`${date}: ${e.message}`);
    process.exitCode = 1;
  }
}
