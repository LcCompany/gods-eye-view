/**
 * @module airQualityCatalog
 * @description Pure logic for the Air Quality layer — live measurements from
 * the Dutch national air-quality network (Luchtmeetnet, run by RIVM).
 *
 * WHY THIS SOURCE
 * ---------------
 * It is one of the few genuinely open, keyless, near-real-time environmental
 * sensor networks with per-station coordinates: ~125 stations reporting hourly,
 * no registration, no quota. Measurements land about an hour behind the wall
 * clock, which is the instrument cycle, not a caching artifact.
 *
 * SHAPE OF THE UPSTREAM, AND WHY THE PROXY IS SPLIT IN TWO
 * -------------------------------------------------------
 * The API separates what a station IS from what it MEASURED, and the two have
 * completely different refresh economics:
 *
 *   - `/stations` lists 125 stations across 5 pages with NO coordinates, and
 *     `/stations/{id}` must be called per station to get them. That is ~130
 *     requests for a catalogue that changes maybe twice a year, so it is built
 *     once and cached hard.
 *   - `/measurements?formula=X&start=&end=` returns EVERY station's readings
 *     for a window in ONE request (measured: 266 rows covering 87 stations for
 *     a 3-hour NO2 window). That is the live half, and it is cheap.
 *
 * Conflating them would mean either 130 requests per refresh or a stale
 * catalogue, so they are cached separately.
 *
 * BANDS ARE REFERENCED, NOT INVENTED
 * ----------------------------------
 * Colouring needs thresholds, and picking them by eye would be dressing an
 * opinion as a measurement. The bands below are expressed as multiples of the
 * WHO 2021 Global Air Quality Guideline short-term values, which are published,
 * citable, and pollutant-specific. The layer states the reference so a reader
 * can disagree with the scale rather than having to reverse-engineer it.
 *
 * @typedef {object} AirStation
 * @property {string} id Station number, e.g. "NL10741".
 * @property {number} lat Latitude, degrees.
 * @property {number} lon Longitude, degrees.
 * @property {string} label Human location name.
 * @property {string|null} municipality Municipality name.
 * @property {string|null} kind Station siting: Traffic, Background, Industry.
 * @property {string[]} components Formulas this station reports.
 *
 * @typedef {object} AirReading
 * @property {string} stationId Station number.
 * @property {string} formula Pollutant formula, e.g. "NO2".
 * @property {number} value Concentration in µg/m³.
 * @property {number} timeMs Measurement instant, epoch ms.
 */

/**
 * Pollutants the layer offers, with the WHO 2021 short-term guideline used as
 * the band reference.
 *
 * `guideline` is in µg/m³ and is the WHO 2021 AQG level for the averaging
 * period the network reports hourly against: 24-hour for the particulates and
 * NO2, 8-hour peak season for ozone. These are HEALTH guidelines, not legal
 * limits — EU limit values are considerably laxer — which is why exceeding one
 * is coloured as a concern rather than as a violation.
 */
export const AIR_POLLUTANTS = Object.freeze([
  Object.freeze({
    id: 'NO2',
    label: 'NO₂',
    name: 'Nitrogen dioxide',
    guideline: 25,
    blurb: 'Traffic and combustion. WHO 2021 24-hour guideline 25 µg/m³.',
  }),
  Object.freeze({
    id: 'PM25',
    label: 'PM2.5',
    name: 'Fine particulate matter',
    guideline: 15,
    blurb: 'Fine particulates. WHO 2021 24-hour guideline 15 µg/m³.',
  }),
  Object.freeze({
    id: 'PM10',
    label: 'PM10',
    name: 'Coarse particulate matter',
    guideline: 45,
    blurb: 'Coarse particulates. WHO 2021 24-hour guideline 45 µg/m³.',
  }),
  Object.freeze({
    id: 'O3',
    label: 'O₃',
    name: 'Ozone',
    guideline: 100,
    blurb: 'Ground-level ozone. WHO 2021 8-hour guideline 100 µg/m³.',
  }),
]);

export const AIR_POLLUTANT_IDS = Object.freeze(AIR_POLLUTANTS.map((p) => p.id));
export const DEFAULT_AIR_POLLUTANT = 'NO2';
const POLLUTANT_BY_ID = new Map(AIR_POLLUTANTS.map((p) => [p.id, p]));

/**
 * Bands, as multiples of the pollutant's WHO guideline.
 * `maxRatio` is the upper bound of the band; the last band is open-ended.
 */
export const AIR_QUALITY_BANDS = Object.freeze([
  Object.freeze({ id: 'good', label: 'GOOD', maxRatio: 0.5, color: '#00ff88' }),
  Object.freeze({ id: 'fair', label: 'FAIR', maxRatio: 1, color: '#ffe066' }),
  Object.freeze({ id: 'poor', label: 'POOR', maxRatio: 2, color: '#ffaa00' }),
  Object.freeze({ id: 'bad', label: 'BAD', maxRatio: Infinity, color: '#ff4444' }),
]);

const UNKNOWN_BAND = Object.freeze({ id: 'unknown', label: 'NO DATA', color: '#91a4b4' });

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function text(value) {
  const trimmed = String(value ?? '').trim();
  return trimmed || null;
}

/**
 * Look up a pollutant descriptor.
 * @param {string} id Pollutant id.
 * @returns {object|null}
 */
export function airPollutant(id) {
  return POLLUTANT_BY_ID.get(String(id || '')) || null;
}

/**
 * Canonicalize a requested pollutant, falling back to the default.
 * @param {*} value Candidate id.
 * @returns {string|null} Known id, or null when unrecognized.
 */
export function normalizeAirPollutant(value) {
  const id = String(value ?? '').trim().toUpperCase();
  return POLLUTANT_BY_ID.has(id) ? id : null;
}

/**
 * Classify a concentration against its pollutant's guideline.
 * @param {number|null} value Concentration, µg/m³.
 * @param {string} pollutantId Pollutant id.
 * @returns {{id:string, label:string, color:string, ratio:number|null}}
 */
export function airQualityBand(value, pollutantId) {
  const concentration = finite(value);
  const pollutant = airPollutant(pollutantId);
  if (concentration === null || !pollutant || concentration < 0) {
    return { ...UNKNOWN_BAND, ratio: null };
  }
  const ratio = concentration / pollutant.guideline;
  for (const band of AIR_QUALITY_BANDS) {
    if (ratio <= band.maxRatio) {
      return { id: band.id, label: band.label, color: band.color, ratio };
    }
  }
  const last = AIR_QUALITY_BANDS[AIR_QUALITY_BANDS.length - 1];
  return { id: last.id, label: last.label, color: last.color, ratio };
}

// --- Upstream request builders ---------------------------------------------

const API_ROOT = 'https://api.luchtmeetnet.nl/open_api';

/**
 * URL for one page of the station list.
 * @param {number} page 1-based page number.
 * @returns {string}
 */
export function buildStationListUrl(page = 1) {
  const safePage = Math.max(1, Math.floor(finite(page) ?? 1));
  return `${API_ROOT}/stations?page=${safePage}`;
}

/**
 * URL for one station's detail record (the only place coordinates appear).
 * @param {string} stationId Station number.
 * @returns {string|null} URL, or null when the id is not a station number.
 */
export function buildStationDetailUrl(stationId) {
  const id = text(stationId);
  // Station numbers are NL + digits. Refuse anything else rather than
  // interpolating arbitrary text into an upstream path.
  if (!id || !/^[A-Z]{2}[0-9]{3,8}$/i.test(id)) return null;
  return `${API_ROOT}/stations/${encodeURIComponent(id)}`;
}

/**
 * URL for a bulk measurement window across every station.
 *
 * One request covers the whole network for the window, which is what makes a
 * live layer affordable here.
 * @param {string} pollutantId Pollutant id.
 * @param {number} nowMs Reference time.
 * @param {number} [hours=3] Window length; wide enough to survive a station
 *   reporting late without showing genuinely old air as current.
 * @returns {string|null}
 */
export function buildMeasurementsUrl(pollutantId, nowMs, hours = 3) {
  const pollutant = normalizeAirPollutant(pollutantId);
  const now = finite(nowMs);
  if (!pollutant || now === null) return null;
  const span = Math.max(1, Math.floor(finite(hours) ?? 3));
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const url = new URL(`${API_ROOT}/measurements`);
  url.searchParams.set('page', '1');
  url.searchParams.set('formula', pollutant);
  url.searchParams.set('start', iso(now - span * 3600_000));
  url.searchParams.set('end', iso(now));
  return url.toString();
}

// --- Response normalization -------------------------------------------------

/**
 * Map one station detail response to a canonical station.
 * @param {string} stationId Station number the detail was fetched for.
 * @param {object} payload Parsed `/stations/{id}` body.
 * @returns {AirStation|null} Station, or null without usable coordinates.
 */
export function normalizeAirStation(stationId, payload) {
  const id = text(stationId);
  const data = payload?.data;
  const coordinates = data?.geometry?.coordinates;
  if (!id || !Array.isArray(coordinates)) return null;
  const lon = finite(coordinates[0]);
  const lat = finite(coordinates[1]);
  if (lon === null || lat === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return {
    id,
    lat,
    lon,
    label: text(data.location) || id,
    municipality: text(data.municipality),
    // Siting matters for interpretation: a Traffic station is metres from a
    // kerb and reads high by design, which is not the same as bad regional air.
    kind: text(data.type),
    components: Array.isArray(data.components) ? data.components.map(String) : [],
  };
}

/**
 * Map one bulk measurement row to a canonical reading.
 * @param {object} raw Row from `/measurements`.
 * @returns {AirReading|null}
 */
export function normalizeAirReading(raw) {
  const stationId = text(raw?.station_number);
  const formula = text(raw?.formula);
  const value = finite(raw?.value);
  if (!stationId || !formula || value === null) return null;
  const stamp = Date.parse(String(raw?.timestamp_measured || ''));
  if (!Number.isFinite(stamp)) return null;
  // A negative concentration is an instrument artifact, not clean air.
  if (value < 0) return null;
  return { stationId, formula, value, timeMs: stamp };
}

/**
 * Extract station numbers from a station-list page.
 * @param {object} payload Parsed `/stations` body.
 * @returns {string[]} Station numbers.
 */
export function extractStationNumbers(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  return rows.map((row) => text(row?.number)).filter(Boolean);
}

/**
 * Total pages reported by a paginated response.
 * @param {object} payload Parsed body.
 * @returns {number} At least 1.
 */
export function paginationPages(payload) {
  const last = finite(payload?.pagination?.last_page);
  return last === null ? 1 : Math.max(1, Math.floor(last));
}

/**
 * Reduce a window of readings to the newest per station.
 *
 * The window deliberately spans several hours so a late-reporting station is
 * not dropped, which means most stations appear more than once. Only the
 * newest is current air; older rows in the same window are history.
 * @param {AirReading[]} readings Readings in any order.
 * @returns {Map<string, AirReading>} Station id → newest reading.
 */
export function latestReadingByStation(readings) {
  const latest = new Map();
  for (const reading of Array.isArray(readings) ? readings : []) {
    if (!reading) continue;
    const existing = latest.get(reading.stationId);
    if (!existing || reading.timeMs > existing.timeMs) latest.set(reading.stationId, reading);
  }
  return latest;
}

/**
 * Join stations to their newest reading, dropping stations with nothing to say.
 *
 * A station with no reading in the window is OMITTED rather than drawn grey:
 * an instrument that is offline has not measured clean air, and a grey dot on
 * a map reads as a measurement to most people.
 * @param {AirStation[]} stations Station catalogue.
 * @param {AirReading[]} readings Readings for one pollutant.
 * @param {string} pollutantId Pollutant id, for banding.
 * @returns {Array<object>} Joined records, worst air first.
 */
export function joinAirObservations(stations, readings, pollutantId) {
  const latest = latestReadingByStation(readings);
  const out = [];
  for (const station of Array.isArray(stations) ? stations : []) {
    const reading = latest.get(station.id);
    if (!reading) continue;
    const band = airQualityBand(reading.value, pollutantId);
    out.push({
      ...station,
      pollutant: pollutantId,
      value: reading.value,
      timeMs: reading.timeMs,
      band: band.id,
      bandLabel: band.label,
      color: band.color,
      ratio: band.ratio,
    });
  }
  // Worst first, with station id as a stable tie-break so equal readings do
  // not reshuffle between polls.
  out.sort((a, b) => (b.ratio ?? -Infinity) - (a.ratio ?? -Infinity)
    || String(a.id).localeCompare(String(b.id)));
  return out;
}

/**
 * Summarize observations for the panel legend.
 * @param {Array<object>} observations Joined records.
 * @returns {{count:number, bands:Array<object>, newestMs:number|null, worst:object|null}}
 */
export function summarizeAirObservations(observations) {
  const list = Array.isArray(observations) ? observations : [];
  const counts = new Map();
  let newestMs = null;
  for (const item of list) {
    counts.set(item.band, (counts.get(item.band) || 0) + 1);
    if (newestMs === null || item.timeMs > newestMs) newestMs = item.timeMs;
  }
  const bands = AIR_QUALITY_BANDS
    .filter((band) => counts.get(band.id))
    .map((band) => ({ id: band.id, label: band.label, color: band.color, count: counts.get(band.id) }));
  return { count: list.length, bands, newestMs, worst: list[0] ?? null };
}
