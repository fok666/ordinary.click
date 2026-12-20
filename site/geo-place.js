// ordinary.click — cheap geo coordinate to city name resolution
//
// Two-tier, zero-cost lookup:
//   1. Instant offline nearest-city match against a compact built-in table
//      within CITY_RADIUS_KM (default 25 km), plus any persisted localStorage hits.
//   2. Optional, rate-limited (1 req/s) OpenStreetMap Nominatim /reverse lookup
//      at zoom=10 (city/town level), deduplicated by ~2 km grid cell (0.02°)
//      and cached in localStorage so repeat views cost zero requests.
// Always falls back cleanly to coordinates when offline, outside city range,
// or rate-limited.

export const NOMINATIM_REVERSE = "https://nominatim.openstreetmap.org/reverse";
export const CACHE_KEY = "oc.geo-cities.v1";
export const RATE_MS = 1000;
export const MAX_CACHE = 500;
export const MAX_QUEUE = 12;
export const CITY_RADIUS_KM = 25;

// Compact [lat, lng, name] table of major world & regional cities.
// Kept small (~300 entries) so offline lookup is <0.1 ms with zero network calls.
export const BUILTIN_CITIES = [
  // DACH & Alps
  [47.3769, 8.5417, "Zürich"],
  [46.2044, 6.1432, "Geneva"],
  [47.5596, 7.5886, "Basel"],
  [46.948, 7.4474, "Bern"],
  [46.5197, 6.6323, "Lausanne"],
  [47.0502, 8.3093, "Lucerne"],
  [47.4245, 9.3767, "St. Gallen"],
  [47.4988, 8.7237, "Winterthur"],
  [46.0037, 8.9511, "Lugano"],
  [46.8508, 9.532, "Chur"],
  [46.6863, 7.8632, "Interlaken"],
  [46.0207, 7.7491, "Zermatt"],
  [46.4908, 9.8355, "St. Moritz"],
  [47.141, 9.5209, "Vaduz"],
  [47.2331, 9.598, "Feldkirch"],
  [47.5031, 9.7471, "Bregenz"],
  [47.2692, 11.4041, "Innsbruck"],
  [47.8095, 13.055, "Salzburg"],
  [48.2082, 16.3738, "Vienna"],
  [47.0707, 15.4395, "Graz"],
  [48.3069, 14.2858, "Linz"],
  [46.6247, 14.305, "Klagenfurt"],
  [52.52, 13.405, "Berlin"],
  [48.1351, 11.582, "Munich"],
  [53.5511, 9.9937, "Hamburg"],
  [50.1109, 8.6821, "Frankfurt"],
  [50.9375, 6.9603, "Cologne"],
  [48.7758, 9.1829, "Stuttgart"],
  [51.2277, 6.7735, "Düsseldorf"],
  [51.3397, 12.3731, "Leipzig"],
  [51.0504, 13.7373, "Dresden"],
  [49.4521, 11.0767, "Nuremberg"],
  [52.3759, 9.732, "Hannover"],
  [53.0793, 8.8017, "Bremen"],
  [51.5136, 7.4653, "Dortmund"],
  [51.4556, 7.0116, "Essen"],
  [47.999, 7.8421, "Freiburg"],
  [47.6779, 9.1732, "Konstanz"],
  [49.3988, 8.6724, "Heidelberg"],
  [48.3705, 10.8978, "Augsburg"],
  [49.0134, 12.1016, "Regensburg"],
  [50.7374, 7.0982, "Bonn"],
  [49.9929, 8.2473, "Mainz"],
  [49.0069, 8.4037, "Karlsruhe"],
  [49.4875, 8.466, "Mannheim"],
  [54.3233, 10.1228, "Kiel"],
  [53.8655, 10.6866, "Lübeck"],
  [54.0924, 12.0991, "Rostock"],
  // Western & Northern Europe
  [51.5074, -0.1278, "London"],
  [53.4808, -2.2426, "Manchester"],
  [52.4862, -1.8904, "Birmingham"],
  [55.9533, -3.1883, "Edinburgh"],
  [55.8642, -4.2518, "Glasgow"],
  [53.4084, -2.9916, "Liverpool"],
  [51.4545, -2.5879, "Bristol"],
  [53.8008, -1.5491, "Leeds"],
  [51.752, -1.2577, "Oxford"],
  [52.2053, 0.1218, "Cambridge"],
  [50.8225, -0.1372, "Brighton"],
  [51.4816, -3.1791, "Cardiff"],
  [54.5973, -5.9301, "Belfast"],
  [53.3498, -6.2603, "Dublin"],
  [51.8985, -8.4756, "Cork"],
  [53.2707, -9.0568, "Galway"],
  [48.8566, 2.3522, "Paris"],
  [45.764, 4.8357, "Lyon"],
  [43.2965, 5.3698, "Marseille"],
  [43.7102, 7.262, "Nice"],
  [43.6047, 1.4442, "Toulouse"],
  [44.8378, -0.5792, "Bordeaux"],
  [48.5734, 7.7521, "Strasbourg"],
  [50.6292, 3.0573, "Lille"],
  [47.2184, -1.5536, "Nantes"],
  [43.6108, 3.8767, "Montpellier"],
  [45.8992, 6.1294, "Annecy"],
  [45.9237, 6.8694, "Chamonix"],
  [43.7384, 7.4246, "Monaco"],
  [52.3676, 4.9041, "Amsterdam"],
  [51.9244, 4.4777, "Rotterdam"],
  [52.0705, 4.3007, "The Hague"],
  [52.0907, 5.1214, "Utrecht"],
  [51.4416, 5.4697, "Eindhoven"],
  [50.8503, 4.3517, "Brussels"],
  [51.2194, 4.4025, "Antwerp"],
  [51.0543, 3.7174, "Ghent"],
  [51.2093, 3.2247, "Bruges"],
  [49.6116, 6.1319, "Luxembourg"],
  [55.6761, 12.5683, "Copenhagen"],
  [56.1629, 10.2039, "Aarhus"],
  [59.3293, 18.0686, "Stockholm"],
  [57.7089, 11.9746, "Gothenburg"],
  [55.605, 13.0038, "Malmö"],
  [59.9139, 10.7522, "Oslo"],
  [60.3913, 5.3221, "Bergen"],
  [63.4305, 10.3951, "Trondheim"],
  [69.6492, 18.9553, "Tromsø"],
  [60.1699, 24.9384, "Helsinki"],
  [61.4978, 23.761, "Tampere"],
  [64.1466, -21.9426, "Reykjavik"],
  // Southern Europe
  [41.9028, 12.4964, "Rome"],
  [45.4642, 9.19, "Milan"],
  [45.4408, 12.3155, "Venice"],
  [43.7696, 11.2558, "Florence"],
  [40.8518, 14.2681, "Naples"],
  [45.0703, 7.6869, "Turin"],
  [44.4949, 11.3426, "Bologna"],
  [44.4056, 8.9463, "Genoa"],
  [45.4384, 10.9916, "Verona"],
  [38.1157, 13.3615, "Palermo"],
  [37.5079, 15.083, "Catania"],
  [46.4983, 11.3548, "Bolzano"],
  [45.6495, 13.7768, "Trieste"],
  [41.1171, 16.8719, "Bari"],
  [40.4168, -3.7038, "Madrid"],
  [41.3874, 2.1686, "Barcelona"],
  [39.4699, -0.3763, "Valencia"],
  [37.3891, -5.9845, "Seville"],
  [36.7213, -4.4214, "Málaga"],
  [43.263, -2.935, "Bilbao"],
  [37.1773, -3.5986, "Granada"],
  [39.5696, 2.6502, "Palma"],
  [28.1235, -15.4363, "Las Palmas"],
  [38.7223, -9.1393, "Lisbon"],
  [41.1579, -8.6291, "Porto"],
  [37.0194, -7.9322, "Faro"],
  [32.6669, -16.9241, "Funchal"],
  [37.9838, 23.7275, "Athens"],
  [40.6401, 22.9444, "Thessaloniki"],
  [35.3387, 25.1442, "Heraklion"],
  [36.3932, 25.4615, "Santorini"],
  [35.8989, 14.5146, "Valletta"],
  [35.1856, 33.3823, "Nicosia"],
  // Central & Eastern Europe
  [50.0755, 14.4378, "Prague"],
  [49.1951, 16.6068, "Brno"],
  [48.1486, 17.1077, "Bratislava"],
  [47.4979, 19.0402, "Budapest"],
  [52.2297, 21.0122, "Warsaw"],
  [50.0647, 19.945, "Kraków"],
  [54.352, 18.6466, "Gdańsk"],
  [51.1079, 17.0385, "Wrocław"],
  [52.4064, 16.9252, "Poznań"],
  [46.0569, 14.5058, "Ljubljana"],
  [45.815, 15.9819, "Zagreb"],
  [43.5081, 16.4402, "Split"],
  [42.6507, 18.0944, "Dubrovnik"],
  [44.7866, 20.4489, "Belgrade"],
  [43.8563, 18.4131, "Sarajevo"],
  [44.4268, 26.1025, "Bucharest"],
  [46.7712, 23.6236, "Cluj-Napoca"],
  [42.6977, 23.3219, "Sofia"],
  [59.437, 24.7536, "Tallinn"],
  [56.9496, 24.1052, "Riga"],
  [54.6872, 25.2797, "Vilnius"],
  [50.4501, 30.5234, "Kyiv"],
  [49.8397, 24.0297, "Lviv"],
  [41.0082, 28.9784, "Istanbul"],
  [39.9334, 32.8597, "Ankara"],
  [38.4237, 27.1428, "İzmir"],
  [36.8969, 30.7133, "Antalya"],
  [55.7558, 37.6173, "Moscow"],
  [59.9343, 30.3351, "Saint Petersburg"],
  [41.7151, 44.8271, "Tbilisi"],
  [40.1792, 44.4991, "Yerevan"],
  [40.4093, 49.8671, "Baku"],
  // North America
  [40.7128, -74.006, "New York"],
  [34.0522, -118.2437, "Los Angeles"],
  [41.8781, -87.6298, "Chicago"],
  [37.7749, -122.4194, "San Francisco"],
  [47.6062, -122.3321, "Seattle"],
  [42.3601, -71.0589, "Boston"],
  [38.9072, -77.0369, "Washington"],
  [39.9526, -75.1652, "Philadelphia"],
  [25.7617, -80.1918, "Miami"],
  [33.749, -84.388, "Atlanta"],
  [30.2672, -97.7431, "Austin"],
  [32.7767, -96.797, "Dallas"],
  [29.7604, -95.3698, "Houston"],
  [39.7392, -104.9903, "Denver"],
  [33.4484, -112.074, "Phoenix"],
  [32.7157, -117.1611, "San Diego"],
  [36.1699, -115.1398, "Las Vegas"],
  [45.5152, -122.6784, "Portland"],
  [29.9511, -90.0715, "New Orleans"],
  [36.1627, -86.7816, "Nashville"],
  [44.9778, -93.265, "Minneapolis"],
  [42.3314, -83.0458, "Detroit"],
  [40.7608, -111.891, "Salt Lake City"],
  [21.3069, -157.8583, "Honolulu"],
  [61.2181, -149.9003, "Anchorage"],
  [43.6532, -79.3832, "Toronto"],
  [45.5017, -73.5673, "Montreal"],
  [49.2827, -123.1207, "Vancouver"],
  [45.4215, -75.6972, "Ottawa"],
  [51.0447, -114.0719, "Calgary"],
  [53.5461, -113.4938, "Edmonton"],
  [46.8139, -71.208, "Quebec City"],
  [44.6488, -63.5752, "Halifax"],
  [19.4326, -99.1332, "Mexico City"],
  [20.6597, -103.3496, "Guadalajara"],
  [25.6866, -100.3161, "Monterrey"],
  [21.1619, -86.8515, "Cancún"],
  [23.1136, -82.3666, "Havana"],
  [9.9281, -84.0907, "San José"],
  [8.9824, -79.5199, "Panama City"],
  // South America
  [-23.5505, -46.6333, "São Paulo"],
  [-22.9068, -43.1729, "Rio de Janeiro"],
  [-15.7975, -47.8919, "Brasília"],
  [-12.9714, -38.5014, "Salvador"],
  [-19.9167, -43.9345, "Belo Horizonte"],
  [-25.4284, -49.2733, "Curitiba"],
  [-30.0346, -51.2177, "Porto Alegre"],
  [-27.5954, -48.548, "Florianópolis"],
  [-8.0476, -34.877, "Recife"],
  [-3.7319, -38.5267, "Fortaleza"],
  [-34.6037, -58.3816, "Buenos Aires"],
  [-31.4201, -64.1888, "Córdoba"],
  [-32.8895, -68.8458, "Mendoza"],
  [-41.1335, -71.3103, "Bariloche"],
  [-54.8019, -68.303, "Ushuaia"],
  [-34.9011, -56.1645, "Montevideo"],
  [-33.4489, -70.6693, "Santiago"],
  [-33.0472, -71.6127, "Valparaíso"],
  [-12.0464, -77.0428, "Lima"],
  [-13.5319, -71.9675, "Cusco"],
  [4.711, -74.0721, "Bogotá"],
  [6.2442, -75.5812, "Medellín"],
  [10.391, -75.4794, "Cartagena"],
  [-0.1807, -78.4678, "Quito"],
  [-16.4897, -68.1193, "La Paz"],
  [-25.2637, -57.5759, "Asunción"],
  [10.4806, -66.9036, "Caracas"],
  // Asia & Middle East
  [35.6762, 139.6503, "Tokyo"],
  [34.6937, 135.5023, "Osaka"],
  [35.0116, 135.7681, "Kyoto"],
  [35.4437, 139.638, "Yokohama"],
  [43.0618, 141.3545, "Sapporo"],
  [33.5904, 130.4017, "Fukuoka"],
  [35.1815, 136.9066, "Nagoya"],
  [34.3853, 132.4553, "Hiroshima"],
  [37.5665, 126.978, "Seoul"],
  [35.1796, 129.0756, "Busan"],
  [33.4996, 126.5312, "Jeju"],
  [39.9042, 116.4074, "Beijing"],
  [31.2304, 121.4737, "Shanghai"],
  [22.3193, 114.1694, "Hong Kong"],
  [22.1987, 113.5439, "Macau"],
  [22.5431, 114.0579, "Shenzhen"],
  [23.1291, 113.2644, "Guangzhou"],
  [30.5728, 104.0668, "Chengdu"],
  [34.3416, 108.9398, "Xi'an"],
  [30.2741, 120.1551, "Hangzhou"],
  [25.033, 121.5654, "Taipei"],
  [1.3521, 103.8198, "Singapore"],
  [13.7563, 100.5018, "Bangkok"],
  [18.7883, 98.9853, "Chiang Mai"],
  [7.8804, 98.3923, "Phuket"],
  [3.139, 101.6869, "Kuala Lumpur"],
  [5.4164, 100.3327, "Penang"],
  [21.0278, 105.8342, "Hanoi"],
  [10.8231, 106.6297, "Ho Chi Minh City"],
  [16.0544, 108.2022, "Da Nang"],
  [11.5564, 104.9282, "Phnom Penh"],
  [13.3633, 103.8564, "Siem Reap"],
  [14.5995, 120.9842, "Manila"],
  [-6.2088, 106.8456, "Jakarta"],
  [-8.65, 115.2167, "Denpasar"],
  [-7.7956, 110.3695, "Yogyakarta"],
  [28.6139, 77.209, "New Delhi"],
  [19.076, 72.8777, "Mumbai"],
  [12.9716, 77.5946, "Bengaluru"],
  [22.5726, 88.3639, "Kolkata"],
  [13.0827, 80.2707, "Chennai"],
  [17.385, 78.4867, "Hyderabad"],
  [26.9124, 75.7873, "Jaipur"],
  [15.4909, 73.8278, "Goa"],
  [27.7172, 85.324, "Kathmandu"],
  [6.9271, 79.8612, "Colombo"],
  [25.2048, 55.2708, "Dubai"],
  [24.4539, 54.3773, "Abu Dhabi"],
  [25.2854, 51.531, "Doha"],
  [24.7136, 46.6753, "Riyadh"],
  [21.4858, 39.1925, "Jeddah"],
  [23.588, 58.3829, "Muscat"],
  [31.9539, 35.9106, "Amman"],
  [32.0853, 34.7818, "Tel Aviv"],
  [31.7683, 35.2137, "Jerusalem"],
  [33.8938, 35.5018, "Beirut"],
  [43.222, 76.8512, "Almaty"],
  [41.2995, 69.2401, "Tashkent"],
  // Oceania
  [-33.8688, 151.2093, "Sydney"],
  [-37.8136, 144.9631, "Melbourne"],
  [-27.4698, 153.0251, "Brisbane"],
  [-31.9505, 115.8605, "Perth"],
  [-34.9285, 138.6007, "Adelaide"],
  [-35.2809, 149.13, "Canberra"],
  [-42.8821, 147.3272, "Hobart"],
  [-36.8485, 174.7633, "Auckland"],
  [-41.2865, 174.7762, "Wellington"],
  [-43.5321, 172.6362, "Christchurch"],
  [-45.0312, 168.6626, "Queenstown"],
  // Africa
  [30.0444, 31.2357, "Cairo"],
  [31.2001, 29.9187, "Alexandria"],
  [33.5731, -7.5898, "Casablanca"],
  [31.6295, -7.9811, "Marrakesh"],
  [34.0209, -6.8416, "Rabat"],
  [36.8065, 10.1815, "Tunis"],
  [36.7538, 3.0588, "Algiers"],
  [-33.9249, 18.4241, "Cape Town"],
  [-26.2041, 28.0473, "Johannesburg"],
  [-29.8587, 31.0218, "Durban"],
  [-1.2921, 36.8219, "Nairobi"],
  [-6.7924, 39.2083, "Dar es Salaam"],
  [9.0192, 38.7525, "Addis Ababa"],
  [6.5244, 3.3792, "Lagos"],
  [5.6037, -0.187, "Accra"],
  [14.7167, -17.4677, "Dakar"],
];

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = Math.PI / 180;
  const dLat = (lat2 - lat1) * R;
  const dLng = (lng2 - lng1) * R;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * R) * Math.cos(lat2 * R) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function cellKey(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  const r = (n) => (Math.round(n * 50) / 50).toFixed(2);
  return `${r(a)},${r(b)}`;
}

export function nearestBuiltinCity(lat, lng, maxKm = CITY_RADIUS_KM) {
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  // Rough degree prefilter: 1° lat ≈ 111 km
  const latPad = maxKm / 110 + 0.05;
  let best = null;
  let bestDist = maxKm;
  for (let i = 0; i < BUILTIN_CITIES.length; i++) {
    const [cLat, cLng, name] = BUILTIN_CITIES[i];
    if (Math.abs(cLat - a) > latPad) continue;
    const d = haversineKm(a, b, cLat, cLng);
    if (d <= bestDist) {
      bestDist = d;
      best = name;
    }
  }
  return best;
}

export function nominatimReverseUrl(lat, lng) {
  return `${NOMINATIM_REVERSE}?${new URLSearchParams({
    format: "jsonv2",
    lat: String(lat),
    lon: String(lng),
    zoom: "10",
    addressdetails: "1",
  })}`;
}

export function extractCityName(payload) {
  if (!payload || typeof payload !== "object") return null;
  const addr = payload.address && typeof payload.address === "object" ? payload.address : null;
  const raw =
    addr?.city ||
    addr?.town ||
    addr?.village ||
    addr?.municipality ||
    addr?.hamlet ||
    addr?.suburb ||
    addr?.county ||
    addr?.state ||
    (typeof payload.name === "string" ? payload.name : "");
  const name = String(raw || "").trim();
  return name || null;
}

function readStorageCache(storage) {
  const map = new Map();
  if (!storage?.getItem) return map;
  try {
    const raw = JSON.parse(storage.getItem(CACHE_KEY));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === "string" && v.trim()) map.set(k, v.trim());
      }
    }
  } catch {
    // storage unavailable or corrupt
  }
  return map;
}

function writeStorageCache(storage, map, maxCache) {
  if (!storage?.setItem) return;
  try {
    const entries = [...map.entries()].filter(([, v]) => typeof v === "string" && v);
    const trimmed = entries.length > maxCache ? entries.slice(entries.length - maxCache) : entries;
    storage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch {
    // storage full or unavailable
  }
}

export function createCityResolver({
  fetchFn = typeof fetch === "function" ? (u, i) => fetch(u, i) : null,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  rateMs = RATE_MS,
  maxQueue = MAX_QUEUE,
  maxCache = MAX_CACHE,
  radiusKm = CITY_RADIUS_KM,
} = {}) {
  const cache = readStorageCache(storage); // key -> string | null (null is session-only negative cache)
  const inFlight = new Map(); // key -> Promise<string | null>
  const queue = []; // { key, lat, lng, priority, resolve }
  let lastSent = -Infinity;
  let timer = null;
  let pumping = false;

  function getCached(lat, lng) {
    const key = cellKey(lat, lng);
    if (!key) return null;
    if (cache.has(key)) return cache.get(key);
    const builtin = nearestBuiltinCity(lat, lng, radiusKm);
    if (builtin) {
      cache.set(key, builtin);
      return builtin;
    }
    return null;
  }

  function remember(lat, lng, name) {
    const key = cellKey(lat, lng);
    const clean = String(name || "").trim();
    if (!key || !clean) return;
    cache.set(key, clean);
    writeStorageCache(storage, cache, maxCache);
  }

  async function runOne(item) {
    lastSent = now();
    let city = null;
    if (fetchFn) {
      try {
        const res = await fetchFn(nominatimReverseUrl(item.lat, item.lng), {
          headers: { accept: "application/json" },
        });
        if (res?.ok) {
          const body = await res.json();
          city = extractCityName(body);
        }
      } catch {
        city = null;
      }
    }
    cache.set(item.key, city);
    if (city) writeStorageCache(storage, cache, maxCache);
    inFlight.delete(item.key);
    item.resolve(city);
  }

  function pump() {
    if (pumping || !queue.length) return;
    const wait = lastSent + rateMs - now();
    if (wait > 0) {
      if (timer === null) {
        timer = setTimer(() => {
          timer = null;
          pump();
        }, wait);
      }
      return;
    }
    const item = queue.shift();
    pumping = true;
    runOne(item).finally(() => {
      pumping = false;
      if (queue.length) pump();
    });
  }

  function resolve(lat, lng, { priority = false } = {}) {
    const key = cellKey(lat, lng);
    if (!key) return Promise.resolve(null);
    if (cache.has(key)) return Promise.resolve(cache.get(key));
    const builtin = nearestBuiltinCity(lat, lng, radiusKm);
    if (builtin) {
      cache.set(key, builtin);
      return Promise.resolve(builtin);
    }
    if (inFlight.has(key)) return inFlight.get(key);
    if (!fetchFn) return Promise.resolve(null);

    if (queue.length >= maxQueue) {
      if (!priority) return Promise.resolve(null);
      const dropIdx = queue.findLastIndex ? queue.findLastIndex((q) => !q.priority) : -1;
      if (dropIdx >= 0) {
        const [dropped] = queue.splice(dropIdx, 1);
        inFlight.delete(dropped.key);
        dropped.resolve(null);
      } else {
        return Promise.resolve(null);
      }
    }

    let resolvePromise;
    const promise = new Promise((r) => {
      resolvePromise = r;
    });
    const entry = { key, lat: Number(lat), lng: Number(lng), priority, resolve: resolvePromise };
    inFlight.set(key, promise);
    if (priority) queue.unshift(entry);
    else queue.push(entry);
    pump();
    return promise;
  }

  function cancel() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    while (queue.length) {
      const item = queue.shift();
      inFlight.delete(item.key);
      item.resolve(null);
    }
  }

  return { getCached, resolve, remember, cancel };
}

const defaultResolver = createCityResolver();

export const cachedCity = (lat, lng) => defaultResolver.getCached(lat, lng);
export const resolveCity = (lat, lng, opts) => defaultResolver.resolve(lat, lng, opts);
export const rememberCity = (lat, lng, name) => defaultResolver.remember(lat, lng, name);
