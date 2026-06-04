# Waxworth

Node.js script that automatically prices a vinyl collection using the **Discogs API**. It fetches current marketplace sales counts, lowest pricing, and community value suggestions (VG+/NM), outputs a detailed summary table, and computes overall retail and shop-buyout values.

## Features

- **Automated Processing**: Searches and matches the collection hands-free, selecting the best release candidate.
- **Local Cache**: Avoids redundant API calls by caching responses locally (valid for 24 hours).
- **Flexible Sorting**: Sort results by artist, title, price, or number of active listings directly from the command line.
- **Zero Dependencies**: Built using vanilla Node.js ES modules and standard APIs.

## Requirements

- Node 18+ (uses built-in `fetch` and ES modules)
- A Discogs account with developer token (required to query the API)
- A Discogs account with **seller settings configured** (required for the API to return `price_suggestions`)

## Setup

1. **Clone & Setup**:
   Initialize git and make sure `collection.json` and `.env` are set up.

2. **Configure API Token**:
   Generate a personal access token at [Discogs Settings → Developers](https://www.discogs.com/settings/developers).
   Copy `.env.example` to `.env` and insert your token:
   ```bash
   cp .env.example .env
   # Edit .env and set your DISCOGS_TOKEN=your_token
   ```

3. **Define Your Collection**:
   Create a `collection.json` based on the example template:
   ```bash
   cp collection.example.json collection.json
   ```
   Add the albums you want to price into `collection.json`. For example:
   ```json
   [
     { "label": "George Michael – Faith", "query": "George Michael Faith", "type": "title" }
   ]
   ```
   *Note: Both `.env` and `collection.json` are ignored by git so they will not be checked into version control.*

## How Caching Works

To protect your Discogs API rate limit (240 requests/minute) and speed up subsequent runs, Waxworth implements a local file cache:
- **Cache File**: Stored locally in the workspace as `.discogs-cache.json`.
- **TTL (Time to Live)**: Cached entries expire after **24 hours**.
- **Behavior**: 
  - Every API request checks `.discogs-cache.json` first.
  - If a fresh entry exists, the script retrieves it immediately (printing `(cached)` in the console progress line) and bypasses the request throttle.
  - If the cache is expired or missing, it makes the live API request, obeys the rate-limit throttle, and updates the local cache.

## Sorting Options

You can sort the final summary table using command line flags.

### Options
- `-s, --sort <field>`: Sort by one of:
  - `artist`: Alphabetical sort by artist name (case-insensitive), then release title.
  - `title`: Alphabetical sort by release title (case-insensitive), then artist name.
  - `price`: Numeric sort by VG+ price suggestion (falls back to lowest price if VG+ is missing).
  - `sales`: Numeric sort by number of copies currently for sale in the marketplace.
- `-o, --order <dir>`: Sort order direction:
  - `asc` (ascending)
  - `desc` (descending)
- `-h, --help`: Show help instructions.

### Default Order Behaviors
If you select a sort field but omit the `--order` option, the script defaults to the most intuitive order:
- **Alphabetical fields** (`artist`, `title`) default to **`asc`** (A to Z).
- **Numeric/Value fields** (`price`, `sales`) default to **`desc`** (highest to lowest).

### Usage Examples

```bash
# 1. Sort alphabetically by artist (A-Z) - Default Behavior
node waxworth.mjs

# 2. Sort by priciest items first (Highest price to Lowest price)
node waxworth.mjs --sort price

# 3. Sort by cheapest items first (Lowest price to Highest price)
node waxworth.mjs --sort price --order asc

# 4. Sort by the most common items in the marketplace (Most copies for sale first)
node waxworth.mjs -s sales

# 5. Sort by the rarest items in the marketplace (Fewest copies for sale first)
node waxworth.mjs -s sales -o asc

# 6. Sort alphabetically by album title (Z-A)
node waxworth.mjs --sort title --order desc
```

## Reading the Output Summary

The final table prints:
- **Title / Artist**: Cleaned artist and title information.
- **# For Sale**: Active marketplace listings (useful signal: high counts indicate common/filler records, low counts represent rarer pressings).
- **Lowest $**: The cheapest active listing.
- **VG+ Suggest**: Discogs suggested Very Good Plus price.
- **NM Suggest**: Discogs suggested Near Mint price.

### Collection Totals
At the bottom, it aggregates:
- **Low total**: Sum of the cheapest active listings.
- **Medium total**: Sum of VG+ suggestions (falling back to lowest if missing).
- **High total**: Sum of NM suggestions (falling back to VG+ or lowest if missing).
- **Shop Offer (30–50%)**: Helpful buyout range estimation if selling the collection in bulk to a record store.

## Sample Output

Here is a sample preview of the console output table and calculated totals:

```text
  📊  PRICING SUMMARY (Sorted by: price [DESC])

Title / Artist                                Release ID    # For Sale      Lowest $    VG+ Suggest    NM Suggest
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
George Michael — Faith (1987)                       413315           290           $5.81          $60.78          $88.84
  George Michael – Faith

Wings (2) — Wings Greatest (1978)                   636400            88           $3.66          $33.25          $48.59
  Wings – Wings Greatest

Eydie Gormé — Eydie Gorme's Greatest Hits          1684965            71           $0.84          $13.00          $19.00
  Eydie Gormé – Greatest Hits

Glen Campbell — The Astounding 12-String G         2196049            40           $1.29           $3.25           $4.75
  Glen Campbell – The Astounding 12-String Guitar of Glen Campbell
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  59 release(s) priced  •  All prices USD  •  VG+/NM are Discogs price suggestions

  💰  COLLECTION TOTALS

────────────────────────────────────────────────────────────────────
                                       LOW        MEDIUM          HIGH
────────────────────────────────────────────────────────────────────
Total retail value                 $146.14       $991.36      $1448.91
Shop offer (30–50%)              $43.84–$73.07   $297.41–$495.68   $434.67–$724.46
────────────────────────────────────────────────────────────────────
  Low = lowest listed price  •  Medium = VG+ suggest  •  High = NM suggest
  Missing prices fall back to the next available tier
```

## Rate Limiting & Safety

The script enforces a **260 ms throttle** between live API calls to stay safely under the Discogs limit. Per-item errors (such as failed search or release retrieval) are caught and printed without halting the program, allowing the rest of the collection to finish processing.
