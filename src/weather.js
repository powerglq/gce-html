/**
 * 天气：Open-Meteo（免费、无需密钥，数据 CC BY 4.0，需注明来源）。
 * 完整移植自 D:\gce extension/src/core/utils/weather.ts 的接口与缓存逻辑。
 */
(function () {
  const GEOCODE_API = 'https://geocoding-api.open-meteo.com/v1/search';
  const FORECAST_API = 'https://api.open-meteo.com/v1/forecast';
  const CACHE_KEY = 'gce_weather_cache';
  const WEATHER_TTL_MS = 30 * 60 * 1000;

  const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const finiteNum = (v) => typeof v === 'number' && Number.isFinite(v);

  async function getJson(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(10000), credentials: 'omit' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  function sanitizeCity(raw) {
    if (!isRecord(raw)) return null;
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : '';
    if (!name || !finiteNum(raw.lat) || !finiteNum(raw.lon)) return null;
    if (Math.abs(raw.lat) > 90 || Math.abs(raw.lon) > 180) return null;
    const out = { name, lat: raw.lat, lon: raw.lon };
    if (typeof raw.admin === 'string' && raw.admin.trim()) out.admin = raw.admin.trim().slice(0, 60);
    if (typeof raw.country === 'string' && raw.country.trim()) out.country = raw.country.trim().slice(0, 60);
    return out;
  }

  /** 按名称搜索城市（中文名可用） */
  async function searchCity(query) {
    const params = new URLSearchParams({ name: query, count: '8', language: 'zh', format: 'json' });
    const data = await getJson(GEOCODE_API + '?' + params);
    const list = isRecord(data) && Array.isArray(data.results) ? data.results : [];
    const out = [];
    for (const r of list) {
      if (!isRecord(r)) continue;
      const city = sanitizeCity({ name: r.name, admin: r.admin1, country: r.country, lat: r.latitude, lon: r.longitude });
      if (city) out.push(city);
    }
    return out;
  }

  const cacheId = (c) => c.lat.toFixed(3) + ',' + c.lon.toFixed(3);

  function readCache(c) {
    try {
      const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (!isRecord(raw) || raw.id !== cacheId(c) || !finiteNum(raw.at) || Date.now() - raw.at > WEATHER_TTL_MS) return null;
      const v = raw.value;
      if (!isRecord(v) || !finiteNum(v.temp) || !finiteNum(v.code) || typeof v.isDay !== 'boolean') return null;
      return { temp: v.temp, code: v.code, isDay: v.isDay };
    } catch {
      return null;
    }
  }

  /** 获取当前天气（30 分钟缓存） */
  async function getWeather(city) {
    const hit = readCache(city);
    if (hit) return hit;
    const params = new URLSearchParams({
      latitude: String(city.lat),
      longitude: String(city.lon),
      current: 'temperature_2m,weather_code,is_day',
      timezone: 'auto',
    });
    const data = await getJson(FORECAST_API + '?' + params);
    const cur = isRecord(data) ? data.current : undefined;
    if (!isRecord(cur) || !finiteNum(cur.temperature_2m) || !finiteNum(cur.weather_code)) throw new Error('天气数据格式错误');
    const value = { temp: cur.temperature_2m, code: cur.weather_code, isDay: cur.is_day !== 0 };
    localStorage.setItem(CACHE_KEY, JSON.stringify({ id: cacheId(city), at: Date.now(), value }));
    return value;
  }

  /** WMO 天气代码（Open-Meteo 文档中的对照表） */
  const WMO = {
    0: '晴', 1: '晴间多云', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇',
    51: '小毛毛雨', 53: '毛毛雨', 55: '大毛毛雨', 56: '冻毛毛雨', 57: '强冻毛毛雨',
    61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '强冻雨',
    71: '小雪', 73: '中雪', 75: '大雪', 77: '米雪',
    80: '阵雨', 81: '中阵雨', 82: '强阵雨', 85: '阵雪', 86: '强阵雪',
    95: '雷雨', 96: '雷雨伴小冰雹', 97: '强雷雨', 99: '雷雨伴大冰雹',
  };

  function weatherText(code) {
    return WMO[code] || '未知天气';
  }

  function cityLabel(c) {
    return [c.name, c.admin && c.admin !== c.name ? c.admin : '', c.country].filter(Boolean).join('，');
  }

  window.GCE = window.GCE || {};
  window.GCE.weather = { WEATHER_TTL_MS, searchCity, getWeather, weatherText, cityLabel };
})();
