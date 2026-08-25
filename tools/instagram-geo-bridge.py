#!/usr/bin/env python3
"""
Instagram geo bridge for the God's Eye View "Geo Media" layer.

    ⚠️  READ THIS BEFORE RUNNING IT  ⚠️

This script talks to Instagram's UNOFFICIAL mobile API — the private endpoints
the app itself calls. That is not a supported integration:

  * It violates Meta's Terms of Service.
  * It authenticates as a real account, and that account can be rate-limited,
    challenged, or PERMANENTLY BANNED. Use a throwaway account you can afford
    to lose. Never point this at an account you care about.
  * It breaks whenever Meta changes anything, with no notice and no contract.
  * It is YOUR call and YOUR risk. This file ships as a reference so the choice
    is deliberate and the mitigations are in place — not as an endorsement.

It is deliberately NOT part of the app. God's Eye View never scrapes anything;
it only reads a bridge that an operator chose to stand up. The app talks to
this process over localhost and treats everything it returns as untrusted
input (see `createBridgeRecordNormalizer` in src/data/geoMediaProviders.js).

THE OFFICIAL ALTERNATIVE, WHICH YOU SHOULD CONSIDER FIRST
---------------------------------------------------------
Meta Content Library (transparency.meta.com/researchtools/meta-content-library)
gives sanctioned access to public Instagram content with 100+ fields, in
near-real-time. It is gated to approved academic and non-profit researchers
via ICPSR/SOMAR, and since January 2026 the virtual data enclave carries a
monthly fee. If you qualify, that is the path with no ban risk and no ToS
problem — wire it into `GEV_GEO_MEDIA_CUSTOM_URL` instead of this.

HOW BAN RISK IS MITIGATED HERE
------------------------------
Ban risk scales with request volume and with how often you log in. The layer
re-queries whenever the camera settles, which would be catastrophic pointed
straight at Instagram, so this bridge sits in between and refuses to pass that
traffic through:

  * Session reuse. The device fingerprint and session are persisted to disk and
    reused. Re-logging in on every start is the single fastest way to get
    challenged, so a fresh login happens only when the saved session dies.
  * A hard floor between upstream calls (MIN_REQUEST_INTERVAL_S), enforced
    globally, no matter how fast the app asks.
  * A daily upstream budget (DAILY_REQUEST_BUDGET). Past it the bridge serves
    cache or empty, and never calls Instagram again until the next UTC day.
  * A long response cache (CACHE_TTL_S), reused by PROXIMITY rather than by a
    rounding grid, so panning around one neighbourhood costs one upstream
    pass, not dozens (CACHE_REUSE_RADIUS_KM).
  * Only the nearest few locations per query (MAX_LOCATIONS_PER_QUERY).

USAGE
-----
    pip install instagrapi
    export IG_USERNAME=throwaway_account
    export IG_PASSWORD=...
    python3 tools/instagram-geo-bridge.py --port 8765

Then point the app at it and restart the dev server:

    # .env
    GEV_INSTAGRAM_BRIDGE_URL=http://127.0.0.1:8765/search

The bridge binds to loopback only. Do not expose it: it is an unauthenticated
endpoint that spends your account's reputation.
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import os
import sys
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

LOG = logging.getLogger("ig-bridge")

# --- Throttling policy ------------------------------------------------------
# These are the numbers that decide whether your account survives. They are
# deliberately conservative; raising them raises your ban risk directly.

#: Minimum seconds between two upstream Instagram calls, enforced globally.
MIN_REQUEST_INTERVAL_S = 6.0
#: Upstream calls allowed per UTC day. Past this the bridge stops calling out.
DAILY_REQUEST_BUDGET = 400
#: How long a search result stays fresh. Long on purpose.
CACHE_TTL_S = 3600
#: Cached entries retained (bounded so a long session cannot grow without end).
CACHE_MAX_ENTRIES = 256
#: Locations queried per search. Instagram returns many; the nearest few carry
#: almost all the signal and each extra one is another upstream call.
MAX_LOCATIONS_PER_QUERY = 3
#: Media fetched per location.
MEDIA_PER_LOCATION = 24
#: A cached result is reused for any later query within this distance of it
#: (at the same radius).
#:
#: This is a PROXIMITY test, not a rounding grid, and the difference matters.
#: A grid of rounded cells has hard boundaries: two points 10 m apart can round
#: into different cells and buy a second upstream call for the same view. That
#: is the exact traffic this bridge exists to suppress, and no choice of
#: decimals removes it — it just moves the seams around. Measuring distance to
#: what is already cached has no seams.
#:
#: Sized above the app's own 400 m re-query threshold
#: (`REQUERY_MIN_MOVE_KM`), so a pan that wakes the app still reuses the cache.
CACHE_REUSE_RADIUS_KM = 0.75

#: Where the persisted device/session lives. Reusing it avoids re-login.
SESSION_PATH = Path(
    os.environ.get("IG_BRIDGE_SESSION", Path.home() / ".gev-instagram-bridge.json")
)

#: Trailing windows, mirroring GEO_MEDIA_WINDOWS in the app.
WINDOW_SECONDS = {
    "24h": 24 * 3600,
    "7d": 7 * 24 * 3600,
    "30d": 30 * 24 * 3600,
    "1y": 365 * 24 * 3600,
    "all": None,
}


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in kilometres."""
    radius = 6371.0
    d_lat = math.radians(lat2 - lat1)
    d_lon = math.radians(lon2 - lon1)
    a = (
        math.sin(d_lat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(d_lon / 2) ** 2
    )
    return radius * 2 * math.asin(min(1.0, math.sqrt(a)))


class RateLimiter:
    """Global floor between upstream calls plus a per-UTC-day budget.

    Both limits exist because they fail differently: the interval stops a burst,
    the budget stops a slow leak that would still add up to thousands of calls
    over a day of panning around.
    """

    def __init__(self, min_interval_s: float, daily_budget: int) -> None:
        self._min_interval_s = min_interval_s
        self._daily_budget = daily_budget
        self._lock = threading.Lock()
        self._last_call = 0.0
        self._day = None
        self._spent = 0

    def _utc_day(self) -> str:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d")

    def budget_remaining(self) -> int:
        with self._lock:
            if self._day != self._utc_day():
                return self._daily_budget
            return max(0, self._daily_budget - self._spent)

    def acquire(self) -> bool:
        """Block until the interval has elapsed, then claim one budget unit.

        Returns False when the day's budget is spent — the caller must then
        serve cache or empty rather than calling Instagram.
        """
        with self._lock:
            today = self._utc_day()
            if self._day != today:
                self._day = today
                self._spent = 0
            if self._spent >= self._daily_budget:
                return False
            wait = self._min_interval_s - (time.monotonic() - self._last_call)
            if wait > 0:
                # Held under the lock on purpose: the floor is global, so
                # concurrent requests must queue rather than all slip through.
                time.sleep(wait)
            self._last_call = time.monotonic()
            self._spent += 1
            return True


class ResultCache:
    """Bounded TTL cache of results, looked up by PROXIMITY rather than by key.

    Entries remember where they were fetched. A later query reuses one when it
    asks for the same radius from somewhere close enough — see
    CACHE_REUSE_RADIUS_KM for why this is not a rounding grid.
    """

    def __init__(self, ttl_s: float, max_entries: int, reuse_km: float) -> None:
        self._ttl_s = ttl_s
        self._max_entries = max_entries
        self._reuse_km = reuse_km
        self._lock = threading.Lock()
        #: (lat, lon, radius_km, stored_at, records), newest last.
        self._entries: list[tuple[float, float, float, float, list]] = []

    def get(self, lat: float, lon: float, radius_km: float, allow_stale: bool = False):
        now = time.time()
        with self._lock:
            best = None
            best_distance = None
            for entry_lat, entry_lon, entry_radius, stored_at, records in self._entries:
                # A different radius is a different question, not a nearby one.
                if abs(entry_radius - radius_km) > 1e-6:
                    continue
                if not allow_stale and (now - stored_at) >= self._ttl_s:
                    continue
                distance = haversine_km(lat, lon, entry_lat, entry_lon)
                if distance > self._reuse_km:
                    continue
                if best_distance is None or distance < best_distance:
                    best, best_distance = records, distance
            return best

    def put(self, lat: float, lon: float, radius_km: float, records: list) -> None:
        with self._lock:
            self._entries.append((lat, lon, radius_km, time.time(), records))
            # Oldest-first eviction; the list is append-ordered by fetch time.
            while len(self._entries) > self._max_entries:
                self._entries.pop(0)


class InstagramSource:
    """Thin wrapper over instagrapi that speaks the bridge's canonical shape."""

    def __init__(self, username: str, password: str) -> None:
        try:
            from instagrapi import Client  # noqa: PLC0415 — optional dependency
        except ImportError:  # pragma: no cover - environment dependent
            sys.exit("instagrapi is not installed. Run: pip install instagrapi")
        self._client = Client()
        self._client.delay_range = [1, 3]
        self._login(username, password)

    def _login(self, username: str, password: str) -> None:
        """Reuse a persisted session where possible; log in only when forced.

        A fresh login is the highest-risk action this script can take, so the
        saved device fingerprint is reused and validated with one cheap call
        before falling back.
        """
        if SESSION_PATH.exists():
            try:
                self._client.load_settings(SESSION_PATH)
                self._client.login(username, password)
                self._client.get_timeline_feed()
                LOG.info("Reused saved session from %s", SESSION_PATH)
                return
            except Exception as err:  # noqa: BLE001 - any failure means re-login
                LOG.warning("Saved session unusable (%s) — logging in fresh", err)
                self._client = type(self._client)()
                self._client.delay_range = [1, 3]

        self._client.login(username, password)
        self._client.dump_settings(SESSION_PATH)
        try:
            SESSION_PATH.chmod(0o600)
        except OSError:
            LOG.warning("Could not restrict permissions on %s — do it yourself", SESSION_PATH)
        LOG.info("Logged in and saved session to %s", SESSION_PATH)

    def search(self, lat: float, lon: float, radius_km: float, limiter: RateLimiter) -> list:
        """Nearest locations → their recent media, as canonical records."""
        if not limiter.acquire():
            LOG.warning("Daily upstream budget spent — not calling Instagram")
            return []
        locations = self._client.location_search(lat, lon)

        nearby = []
        for location in locations:
            loc_lat = getattr(location, "lat", None)
            loc_lng = getattr(location, "lng", None)
            if loc_lat is None or loc_lng is None:
                continue
            distance = haversine_km(lat, lon, loc_lat, loc_lng)
            if distance <= radius_km:
                nearby.append((distance, location))
        nearby.sort(key=lambda pair: pair[0])

        records = []
        for _, location in nearby[:MAX_LOCATIONS_PER_QUERY]:
            if not limiter.acquire():
                LOG.warning("Budget spent mid-query — returning what we have")
                break
            try:
                medias = self._client.location_medias_recent(
                    location.pk, amount=MEDIA_PER_LOCATION
                )
            except Exception as err:  # noqa: BLE001 - one bad location is not fatal
                LOG.warning("location %s failed: %s", location.pk, err)
                continue
            for media in medias:
                record = self._to_record(media, location)
                if record:
                    records.append(record)
        return records

    @staticmethod
    def _to_record(media, location) -> dict | None:
        """Map one instagrapi Media onto the app's canonical record shape."""
        pk = getattr(media, "pk", None)
        code = getattr(media, "code", None)
        if not pk or not code:
            return None

        # Media carries its own coordinates only sometimes; the location we
        # queried is the reliable anchor.
        media_location = getattr(media, "location", None)
        lat = getattr(media_location, "lat", None) or getattr(location, "lat", None)
        lon = getattr(media_location, "lng", None) or getattr(location, "lng", None)
        if lat is None or lon is None:
            return None

        taken_at = getattr(media, "taken_at", None)
        captured_ms = None
        if isinstance(taken_at, datetime):
            stamp = taken_at if taken_at.tzinfo else taken_at.replace(tzinfo=timezone.utc)
            captured_ms = int(stamp.timestamp() * 1000)

        caption = (getattr(media, "caption_text", "") or "").strip().replace("\n", " ")
        user = getattr(media, "user", None)
        thumbnail = getattr(media, "thumbnail_url", None)

        # media_type 2 is video; 1 photo; 8 album (whose cover is a still).
        kind = "video" if getattr(media, "media_type", 1) == 2 else "photo"

        return {
            "id": str(pk),
            "lat": float(lat),
            "lon": float(lon),
            "kind": kind,
            "title": caption[:120] or "Untitled",
            "author": getattr(user, "username", None),
            "capturedAtMs": captured_ms,
            "thumbnailUrl": str(thumbnail) if thumbnail else None,
            "pageUrl": f"https://www.instagram.com/p/{code}/",
            "license": None,
        }


def filter_window(records: list, window: str, now_ms: int) -> list:
    """Drop records outside the trailing window.

    An unknown timestamp is kept only on the unbounded window — the same rule
    the app applies, so the bridge cannot answer "last 24 hours" with media of
    unknown age.
    """
    span = WINDOW_SECONDS.get(window, WINDOW_SECONDS["30d"])
    if span is None:
        return records
    start_ms = now_ms - span * 1000
    return [r for r in records if r.get("capturedAtMs") and r["capturedAtMs"] >= start_ms]


class BridgeHandler(BaseHTTPRequestHandler):
    source: InstagramSource
    limiter: RateLimiter
    cache: ResultCache

    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # noqa: A003 - BaseHTTPRequestHandler API
        LOG.info("%s", fmt % args)

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802 - BaseHTTPRequestHandler API
        parsed = urlparse(self.path)
        if parsed.path not in ("/search", "/"):
            self._send_json(404, {"error": "unknown endpoint"})
            return

        params = parse_qs(parsed.query)

        def one(name, default=None):
            values = params.get(name)
            return values[0] if values else default

        try:
            lat = float(one("lat"))
            lon = float(one("lon"))
        except (TypeError, ValueError):
            self._send_json(400, {"error": "invalid lat/lon"})
            return
        if not (-90 <= lat <= 90) or not (-180 <= lon <= 180):
            self._send_json(400, {"error": "lat/lon out of range"})
            return

        try:
            radius_km = min(10.0, max(0.25, float(one("radiusKm", "2"))))
        except ValueError:
            radius_km = 2.0
        window = one("window", "30d")
        if window not in WINDOW_SECONDS:
            window = "30d"
        try:
            limit = min(100, max(1, int(one("limit", "50"))))
        except ValueError:
            limit = 50

        # The cache is keyed on PLACE and RADIUS only — never on the window.
        # The upstream call is window-agnostic, so re-filtering an already
        # fetched result for a different window costs nothing and saves a
        # request against the daily budget.
        records = self.cache.get(lat, lon, radius_km)
        served_from = "cache"
        if records is None:
            try:
                records = self.source.search(lat, lon, radius_km, self.limiter)
                self.cache.put(lat, lon, radius_km, records)
                served_from = "upstream"
            except Exception as err:  # noqa: BLE001 - never crash the bridge
                LOG.error("search failed: %s", err)
                # A stale result beats an empty globe when Instagram is angry.
                records = self.cache.get(lat, lon, radius_km, allow_stale=True) or []
                served_from = "stale" if records else "error"

        now_ms = int(time.time() * 1000)
        in_window = filter_window(records, window, now_ms)
        in_window.sort(key=lambda r: r.get("capturedAtMs") or 0, reverse=True)

        self._send_json(
            200,
            {
                "records": in_window[:limit],
                "servedFrom": served_from,
                "budgetRemaining": self.limiter.budget_remaining(),
            },
        )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help="Loopback by default. This endpoint is unauthenticated — think hard before changing it.",
    )
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )

    username = os.environ.get("IG_USERNAME", "").strip()
    password = os.environ.get("IG_PASSWORD", "").strip()
    if not username or not password:
        sys.exit("Set IG_USERNAME and IG_PASSWORD. Use a throwaway account.")

    if args.host not in ("127.0.0.1", "localhost", "::1"):
        LOG.warning(
            "Binding to %s exposes an unauthenticated endpoint that spends your "
            "account's reputation. Only do this on a network you control.",
            args.host,
        )

    LOG.warning(
        "This bridge uses Instagram's unofficial API. It violates Meta's ToS "
        "and the account it authenticates with can be banned. Budget: %d "
        "upstream calls/day, %.1fs minimum between calls.",
        DAILY_REQUEST_BUDGET,
        MIN_REQUEST_INTERVAL_S,
    )

    BridgeHandler.source = InstagramSource(username, password)
    BridgeHandler.limiter = RateLimiter(MIN_REQUEST_INTERVAL_S, DAILY_REQUEST_BUDGET)
    BridgeHandler.cache = ResultCache(CACHE_TTL_S, CACHE_MAX_ENTRIES, CACHE_REUSE_RADIUS_KM)

    server = ThreadingHTTPServer((args.host, args.port), BridgeHandler)
    LOG.info("Bridge listening on http://%s:%d/search", args.host, args.port)
    LOG.info("Set GEV_INSTAGRAM_BRIDGE_URL=http://%s:%d/search", args.host, args.port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        LOG.info("Shutting down")
        server.shutdown()


if __name__ == "__main__":
    main()
