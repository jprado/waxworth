#!/usr/bin/env node
/**
 * waxworth.mjs
 * Prices a vinyl collection via the Discogs API.
 * Usage: DISCOGS_TOKEN=<your_token> node waxworth.mjs
 */


import fs        from 'node:fs';
import path      from 'node:path';
import { fileURLToPath } from 'node:url';

// ─── Config ──────────────────────────────────────────────────────────────────

const BASE_URL   = 'https://api.discogs.com';
const USER_AGENT = 'VinylPricer/1.0';
const THROTTLE   = 260; // ms between requests (~230/min, safely under the 240/min limit)

// ─── Cache & Paths ────────────────────────────────────────────────────────────

const __dirname  = path.dirname(fileURLToPath(import.meta.url));
const CACHE_FILE = path.join(__dirname, '.discogs-cache.json');
const CACHE_TTL  = 24 * 60 * 60 * 1_000; // 24 hours in ms

// ─── Environment Setup ────────────────────────────────────────────────────────
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const equalsIdx = trimmed.indexOf('=');
      if (equalsIdx > -1) {
        const key = trimmed.slice(0, equalsIdx).trim();
        const val = trimmed.slice(equalsIdx + 1).trim().replace(/^['"]|['"]$/g, '');
        process.env[key] = val;
      }
    }
  }
} catch (err) {
  // Silent fallback
}

const TOKEN = process.env.DISCOGS_TOKEN;
if (!TOKEN) {
  process.stderr.write('\x1b[31m  ❌  Error: DISCOGS_TOKEN environment variable or .env file entry is missing.\x1b[0m\n');
  process.stderr.write('      Please obtain a token from: https://www.discogs.com/settings/developers\n');
  process.stderr.write('      And set it in a .env file: DISCOGS_TOKEN=your_token\n\n');
  process.exit(1);
}

/** Load the cache from disk (returns a plain object, never throws). */
function loadCache() {
  try {
    const raw = fs.readFileSync(CACHE_FILE, 'utf8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/** Persist the in-memory cache to disk (best-effort). */
function saveCache(cache) {
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8');
  } catch (err) {
    // Non-fatal — we just won't have persistence for this entry.
    process.stderr.write(`[cache] Warning: could not write cache file: ${err.message}\n`);
  }
}

// In-memory cache, keyed by API path (without auth params).
const apiCache = loadCache();

// ─── Collection Load ──────────────────────────────────────────────────────────
let COLLECTION = [];
const COLLECTION_FILE = path.join(__dirname, 'collection.json');

try {
  if (fs.existsSync(COLLECTION_FILE)) {
    COLLECTION = JSON.parse(fs.readFileSync(COLLECTION_FILE, 'utf8'));
  } else {
    process.stderr.write('\x1b[31m  ❌  Error: collection.json not found.\x1b[0m\n');
    process.stderr.write('      Please create collection.json based on collection.example.json.\n\n');
    process.exit(1);
  }
} catch (err) {
  process.stderr.write(`\x1b[31m  ❌  Error parsing collection.json: ${err.message}\x1b[0m\n\n`);
  process.exit(1);
}

// ─── Utilities ────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function discogsGet(apiPath) {
  // ── Cache check ──────────────────────────────────────────────────────────
  const cached = apiCache[apiPath];
  if (cached && (Date.now() - cached.ts) < CACHE_TTL) {
    process.stdout.write(' (cached)');
    return cached.data;
  }

  // ── Network fetch ────────────────────────────────────────────────────────
  const url = `${BASE_URL}${apiPath}${apiPath.includes('?') ? '&' : '?'}token=${TOKEN}&currency=USD`;
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ${res.statusText} — ${apiPath}\n  ${body.slice(0, 200)}`);
  }
  const data = await res.json();

  // ── Store & persist ──────────────────────────────────────────────────────
  apiCache[apiPath] = { ts: Date.now(), data };
  saveCache(apiCache);

  return data;
}



/** ANSI helpers */
const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  cyan:   '\x1b[36m',
  yellow: '\x1b[33m',
  green:  '\x1b[32m',
  red:    '\x1b[31m',
  blue:   '\x1b[34m',
  magenta:'\x1b[35m',
};

const fmt = (color, text) => `${color}${text}${C.reset}`;
const bold   = (t) => fmt(C.bold,    t);
const dim    = (t) => fmt(C.dim,     t);
const cyan   = (t) => fmt(C.cyan,    t);
const yellow = (t) => fmt(C.yellow,  t);
const green  = (t) => fmt(C.green,   t);
const red    = (t) => fmt(C.red,     t);

/** Format a dollar amount or return a placeholder */
const usd = (val) => (val != null ? `$${Number(val).toFixed(2)}` : dim('—'));

/** Pad a string to width (truncating if needed) */
const pad = (str, width, right = false) => {
  const s = String(str ?? '').replace(/\x1b\[[0-9;]*m/g, ''); // strip ANSI for length calc
  const raw = String(str ?? '');
  const padAmount = Math.max(0, width - s.length);
  return right
    ? ' '.repeat(padAmount) + raw
    : raw + ' '.repeat(padAmount);
};

/** Print a horizontal rule */
const hr = (char = '─', len = 100) => console.log(dim(char.repeat(len)));

// ─── Discogs API helpers ───────────────────────────────────────────────────────

/**
 * Search Discogs for releases matching `query`.
 * Returns up to `limit` results sorted by community_have desc (most-collected first).
 */
async function searchReleases(query, limit = 10) {
  const encoded = encodeURIComponent(query);
  const data = await discogsGet(
    `/database/search?q=${encoded}&type=release&per_page=${limit}&page=1`
  );
  return (data.results ?? []).slice(0, limit);
}

/** Fetch release details (num_for_sale, lowest_price, etc.) */
async function getRelease(id) {
  return discogsGet(`/releases/${id}`);
}

/** Fetch marketplace price suggestions for a release */
async function getPriceSuggestions(id) {
  return discogsGet(`/marketplace/price_suggestions/${id}`);
}

// ─── Formatting helpers ────────────────────────────────────────────────────────

function formatCandidateRow(i, r) {
  // Discogs search returns "Artist - Title" in the title field; split on first " - "
  const raw     = r.title ?? '';
  const dashIdx = raw.indexOf(' - ');
  const artist  = (dashIdx > -1 ? raw.slice(0, dashIdx) : (r.artist ?? '?')).slice(0, 30);
  const title   = (dashIdx > -1 ? raw.slice(dashIdx + 3) : raw).slice(0, 34);
  const year    = r.year      ?? '?';
  const format  = (r.format   ?? []).join(', ').slice(0, 20);
  const country = r.country   ?? '?';
  const label   = (r.label    ?? []).join(', ');
  const id      = r.id;

  return [
    ` ${cyan(String(i + 1).padStart(2))}`,
    pad(artist, 32),
    pad(title,  36),
    pad(year,    6),
    pad(format, 20),
    pad(country, 8),
    label,
    yellow(String(id)),
  ].join('  ');
}

function printCandidateHeader() {
  console.log([
    '  ' + pad('#',  2),
    pad('Artist',  32),
    pad('Title',   36),
    pad('Year',     6),
    pad('Format',  22),
    pad('Country',  8),
    'Label',
    'Release ID',
  ].join('  '));
  hr('─', 150);
}

// ─── Summary table accumulator ────────────────────────────────────────────────

const summaryRows = [];   // filled as user picks releases
const skippedItems = [];  // items the user opted to skip

let sortBy = 'artist'; // 'artist', 'title', 'price', 'sales'
let order = null;      // default: asc for artist/title, desc for price/sales

function parseArgs() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      console.log(`
  Usage: node waxworth.mjs [options]

  Options:
    -s, --sort <field>    Sort by: artist, title, price, sales (default: artist)
    -o, --order <dir>     Sort order: asc, desc (default: asc for artist/title, desc for price/sales)
    -h, --help            Show this help message
      `);
      process.exit(0);
    }
    if (arg === '--sort' || arg === '-s') {
      const val = args[++i];
      if (!val) {
        console.error(red('  ❌  Error: --sort requires a value (artist, title, price, sales)'));
        process.exit(1);
      }
      const lower = val.toLowerCase();
      if (['artist', 'title', 'price', 'sales', 'sale', 'num-for-sale', 'numforsale'].includes(lower)) {
        if (['sale', 'num-for-sale', 'numforsale'].includes(lower)) {
          sortBy = 'sales';
        } else {
          sortBy = lower;
        }
      } else {
        console.error(red(`  ❌  Error: Invalid sort field "${val}". Choose from: artist, title, price, sales`));
        process.exit(1);
      }
    } else if (arg.startsWith('--sort=')) {
      const val = arg.split('=')[1];
      if (!val) {
        console.error(red('  ❌  Error: --sort requires a value (artist, title, price, sales)'));
        process.exit(1);
      }
      const lower = val.toLowerCase();
      if (['artist', 'title', 'price', 'sales', 'sale', 'num-for-sale', 'numforsale'].includes(lower)) {
        if (['sale', 'num-for-sale', 'numforsale'].includes(lower)) {
          sortBy = 'sales';
        } else {
          sortBy = lower;
        }
      } else {
        console.error(red(`  ❌  Error: Invalid sort field "${val}". Choose from: artist, title, price, sales`));
        process.exit(1);
      }
    } else if (arg === '--order' || arg === '-o') {
      const val = args[++i];
      if (!val) {
        console.error(red('  ❌  Error: --order requires a value (asc, desc)'));
        process.exit(1);
      }
      const lower = val.toLowerCase();
      if (['asc', 'ascending', 'desc', 'descending'].includes(lower)) {
        order = lower.startsWith('asc') ? 'asc' : 'desc';
      } else {
        console.error(red(`  ❌  Error: Invalid sort order "${val}". Choose from: asc, desc`));
        process.exit(1);
      }
    } else if (arg.startsWith('--order=')) {
      const val = arg.split('=')[1];
      if (!val) {
        console.error(red('  ❌  Error: --order requires a value (asc, desc)'));
        process.exit(1);
      }
      const lower = val.toLowerCase();
      if (['asc', 'ascending', 'desc', 'descending'].includes(lower)) {
        order = lower.startsWith('asc') ? 'asc' : 'desc';
      } else {
        console.error(red(`  ❌  Error: Invalid sort order "${val}". Choose from: asc, desc`));
        process.exit(1);
      }
    } else {
      console.error(red(`  ❌  Error: Unknown argument "${arg}". Run with --help for options.`));
      process.exit(1);
    }
  }

  // Determine default order if not explicitly set
  if (!order) {
    order = (sortBy === 'artist' || sortBy === 'title') ? 'asc' : 'desc';
  }
}

function printSummaryTable() {
  if (summaryRows.length === 0) {
    console.log(dim('  (no releases selected)'));
    return;
  }

  const COL = {
    title:       44,
    releaseId:   12,
    numForSale:  12,
    lowest:      14,
    vgPlus:      14,
    nm:          14,
  };

  hr('═', 116);
  console.log(bold(`\n  📊  PRICING SUMMARY (Sorted by: ${sortBy} [${order.toUpperCase()}])\n`));
  hr('─', 116);

  const hdr = [
    pad('Title / Artist',     COL.title),
    pad('Release ID',         COL.releaseId, true),
    pad('# For Sale',         COL.numForSale, true),
    pad('Lowest $',           COL.lowest,    true),
    pad('VG+ Suggest',        COL.vgPlus,    true),
    pad('NM Suggest',         COL.nm,        true),
  ].join('  ');
  console.log(bold(hdr));
  hr('─', 116);

  // Sort the rows based on the options
  const sorted = [...summaryRows].sort((a, b) => {
    let comparison = 0;
    if (sortBy === 'artist') {
      const aArtist = (a.artist ?? '').toLowerCase();
      const bArtist = (b.artist ?? '').toLowerCase();
      comparison = aArtist.localeCompare(bArtist);
      if (comparison === 0) {
        const aTitle = (a.releaseTitle ?? '').toLowerCase();
        const bTitle = (b.releaseTitle ?? '').toLowerCase();
        comparison = aTitle.localeCompare(bTitle);
      }
    } else if (sortBy === 'title') {
      const aTitle = (a.releaseTitle ?? '').toLowerCase();
      const bTitle = (b.releaseTitle ?? '').toLowerCase();
      comparison = aTitle.localeCompare(bTitle);
      if (comparison === 0) {
        const aArtist = (a.artist ?? '').toLowerCase();
        const bArtist = (b.artist ?? '').toLowerCase();
        comparison = aArtist.localeCompare(bArtist);
      }
    } else if (sortBy === 'price') {
      const aVal = a.vgPlus ?? a.lowest ?? 0;
      const bVal = b.vgPlus ?? b.lowest ?? 0;
      comparison = aVal - bVal;
    } else if (sortBy === 'sales') {
      const aVal = a.numForSale ?? 0;
      const bVal = b.numForSale ?? 0;
      comparison = aVal - bVal;
    }

    return order === 'asc' ? comparison : -comparison;
  });

  for (const row of sorted) {
    const titleCell = `${row.title.slice(0, COL.title - 2)}`;
    const line = [
      pad(titleCell,          COL.title),
      pad(row.releaseId,      COL.releaseId, true),
      pad(row.numForSale,     COL.numForSale, true),
      pad(usd(row.lowest),    COL.lowest,    true),
      pad(usd(row.vgPlus),    COL.vgPlus,    true),
      pad(usd(row.nm),        COL.nm,        true),
    ].join('  ');
    console.log(line);

    // Sub-line with collection label in dim
    console.log(dim('  ' + row.collectionLabel.slice(0, 110)));
    console.log('');
  }

  hr('─', 116);
  console.log(dim(`  ${summaryRows.length} release(s) priced  •  All prices USD  •  VG+/NM are Discogs price suggestions\n`));

  // ── Totals ──────────────────────────────────────────────────────────────────
  const totalLow  = summaryRows.reduce((s, r) => s + (r.lowest ?? 0), 0);
  const totalMed  = summaryRows.reduce((s, r) => s + (r.vgPlus ?? r.lowest ?? 0), 0);
  const totalHigh = summaryRows.reduce((s, r) => s + (r.nm     ?? r.vgPlus ?? r.lowest ?? 0), 0);

  const W = { label: 28, val: 12 };
  const totHdr = [
    pad('', W.label),
    pad('LOW',    W.val, true),
    pad('MEDIUM', W.val, true),
    pad('HIGH',   W.val, true),
  ].join('  ');

  console.log(bold('  💰  COLLECTION TOTALS\n'));
  hr('─', 68);
  console.log(bold(totHdr));
  hr('─', 68);

  const totRow = [
    pad('Total retail value',    W.label),
    pad(green(usd(totalLow)),    W.val, true),
    pad(yellow(usd(totalMed)),   W.val, true),
    pad(cyan(usd(totalHigh)),    W.val, true),
  ].join('  ');
  console.log(totRow);

  const offerLow30  = totalLow  * 0.30;
  const offerLow50  = totalLow  * 0.50;
  const offerMed30  = totalMed  * 0.30;
  const offerMed50  = totalMed  * 0.50;
  const offerHigh30 = totalHigh * 0.30;
  const offerHigh50 = totalHigh * 0.50;

  const offerRow = [
    pad('Shop offer (30–50%)',   W.label),
    pad(dim(`${usd(offerLow30)}–${usd(offerLow50)}`),   W.val + 4, true),
    pad(dim(`${usd(offerMed30)}–${usd(offerMed50)}`),   W.val + 4, true),
    pad(dim(`${usd(offerHigh30)}–${usd(offerHigh50)}`), W.val + 4, true),
  ].join('  ');
  console.log(offerRow);

  hr('─', 68);
  console.log(dim('  Low = lowest listed price  •  Medium = VG+ suggest  •  High = NM suggest'));
  console.log(dim('  Missing prices fall back to the next available tier\n'));

  if (skippedItems.length > 0) {
    console.log(dim(`  Skipped (${skippedItems.length}): ${skippedItems.join(', ')}\n`));
  }
}

// ─── Core workflow ─────────────────────────────────────────────────────────────

async function processItem(item, index, total) {
  // 1. Search
  let candidates;
  try {
    const _beforeSearch = Object.prototype.hasOwnProperty.call(apiCache, `/database/search?q=${encodeURIComponent(item.query)}&type=release&per_page=10&page=1`);
    process.stdout.write(`\r  Fetching ${index + 1}/${total}: ${item.label.slice(0, 60).padEnd(60)}`);
    candidates = await searchReleases(item.query, 10);
    if (!_beforeSearch) await sleep(THROTTLE);
  } catch (err) {
    process.stderr.write(red(`\n  ❌  Search failed for "${item.label}": ${err.message}\n`));
    skippedItems.push(item.label);
    return;
  }

  if (candidates.length === 0) {
    skippedItems.push(item.label);
    return;
  }

  // 2. Auto-select the first result
  const selected = candidates[0];
  const releaseId = selected.id;

  // 3. Fetch release details
  let release, suggestions;
  try {
    const _relCached = Object.prototype.hasOwnProperty.call(apiCache, `/releases/${releaseId}`);
    release = await getRelease(releaseId);
    if (!_relCached) await sleep(THROTTLE);
  } catch (err) {
    process.stderr.write(red(`  ❌  /releases/${releaseId} failed: ${err.message}\n`));
    return;
  }

  try {
    const _sugCached = Object.prototype.hasOwnProperty.call(apiCache, `/marketplace/price_suggestions/${releaseId}`);
    suggestions = await getPriceSuggestions(releaseId);
    if (!_sugCached) await sleep(THROTTLE);
  } catch (err) {
    if (!err.message.includes('403')) {
      process.stderr.write(red(`  ❌  price_suggestions/${releaseId} failed: ${err.message}\n`));
    }
    suggestions = null;
  }

  const numForSale = release.num_for_sale ?? null;
  const lowest     = release.lowest_price ?? null;
  const vgPlus     = suggestions?.['Very Good Plus (VG+)']?.value ?? null;
  const nm         = suggestions?.['Mint (M)']?.value
                  ?? suggestions?.['Near Mint (NM or M-)']?.value ?? null;

  summaryRows.push({
    collectionLabel: item.label,
    artist:    release.artists_sort ?? '?',
    releaseTitle: release.title ?? '?',
    title:     `${release.artists_sort ?? '?'} — ${release.title ?? '?'} (${release.year ?? '?'})`,
    releaseId: String(releaseId),
    numForSale,
    lowest,
    vgPlus,
    nm,
  });
}

// ─── Entry point ───────────────────────────────────────────────────────────────

async function main() {
  parseArgs();
  console.clear();
  console.log(bold(cyan(`\n  🎶  Waxworth — ${COLLECTION.length} records  |  Currency: USD\n`)));

  for (let i = 0; i < COLLECTION.length; i++) {
    const item = COLLECTION[i];
    try {
      await processItem(item, i, COLLECTION.length);
    } catch (err) {
      process.stderr.write(red(`\n  ❌  Unexpected error for "${item.label}": ${err.message}\n`));
      skippedItems.push(item.label);
    }
  }

  process.stdout.write('\r' + ' '.repeat(80) + '\r'); // clear the progress line
  console.log('\n');
  printSummaryTable();
}

main().catch((err) => {
  console.error(red(`\nFatal: ${err.message}`));
  process.exit(1);
});
