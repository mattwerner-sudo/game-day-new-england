#!/usr/bin/env python3
"""Compare school calendar feeds with what the live app serves.

Read-only: fetches public ICS feeds and the public /api/v1/events endpoint. It never touches a
database or .env files.

    python3 scripts/audit_feeds.py                      # every day through the next 8 weekends, reuse cached feeds
    python3 scripts/audit_feeds.py --refresh --weeks 4  # re-download every feed

Feeds are read from --cache (newsletter/.cache, never written to). Anything downloaded goes to
--work-dir along with the API responses and the full report.json.
"""

import argparse
import collections
import concurrent.futures
import datetime as dt
import json
import os
import re
import tempfile
import urllib.error
import urllib.request
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ET = ZoneInfo("America/New_York")
UTC = dt.timezone.utc
APP = "https://game-day-new-england.vercel.app/api/v1/events"
UA = "Mozilla/5.0 (compatible; ne-sports-aggregator/0.1; feed audit)"
NE_STATES = {"CT", "ME", "MA", "NH", "RI", "VT"}

# ---------------------------------------------------------------- seed data


def load_schools():
    text = open(os.path.join(ROOT, "src/db/seed/schools.ts"), encoding="utf-8").read()
    pattern = re.compile(
        r'name: "([^"]+)",\s*conference: "[^"]*",\s*division: "([^"]*)",\s*city: "([^"]*)",'
        r'\s*state: "([^"]*)".*?websiteUrl: "([^"]+)",\s*cmsPlatform: "([^"]*)"',
        re.S,
    )
    return [
        dict(name=n, division=d, city=c, state=s, host=u.split("//")[1].strip("/"), cms=m, order=i)
        for i, (n, d, c, s, u, m) in enumerate(pattern.findall(text))
    ]


def load_aliases():
    """The app's own alias table, so the name-resolution simulation tracks the code."""
    path = os.path.join(ROOT, "src/ingestion/schoolAliases.ts")
    text = open(path, encoding="utf-8").read()
    body = text.split("SCHOOL_NAME_ALIASES", 1)[1]
    return {
        (a or b): target
        for a, b, target in re.findall(r'^\s*(?:"([^"\n]+)"|([a-z]+)):\s*"([^"\n]+)",', body, re.M)
    }


# ---------------------------------------------------------------- fetching


def http_get(url, timeout=45):
    request = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        headers = {k.lower(): v for k, v in response.headers.items()}
        return response.status, headers, response.read().decode("utf-8", "replace")


def fetch_feed(school, args):
    """Returns (text, origin, error). A bot challenge or block is recorded, never worked around."""
    host = school["host"]
    for directory, origin in ((args.cache, "cache"), (args.work_dir, "work-dir")):
        path = os.path.join(directory, f"{host}.ics")
        if not args.refresh and os.path.exists(path):
            return open(path, encoding="utf-8", errors="replace").read(), origin, None
    suffix = "/composite?print=ics" if school["cms"] == "presto" else "/calendar.ashx/calendar.ics"
    try:
        status, headers, text = http_get(f"https://{host}{suffix}")
    except urllib.error.HTTPError as err:
        return None, "network", f"HTTP {err.code}"
    except Exception as err:  # DNS, TLS, timeout
        return None, "network", f"{type(err).__name__}: {err}"
    if headers.get("x-amzn-waf-action") == "challenge":
        return None, "network", f"bot challenge (HTTP {status})"
    if "BEGIN:VCALENDAR" not in text:
        return None, "network", f"not a calendar (HTTP {status}, {len(text)} bytes)"
    with open(os.path.join(args.work_dir, f"{host}.ics"), "w", encoding="utf-8") as handle:
        handle.write(text)
    return text, "network", None


def fetch_month(month, args):
    path = os.path.join(args.work_dir, f"api-{month}.json")
    if not args.refresh_api and os.path.exists(path):
        return json.load(open(path, encoding="utf-8"))
    _, _, text = http_get(f"{APP}?range=month&date={month}-01", timeout=90)
    rows = json.loads(text)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(rows, handle)
    return rows


# ---------------------------------------------------------------- normalisation (ports of src/ingestion)

STATE_ALIASES = {
    "connecticut": "CT", "conn": "CT", "ct": "CT", "maine": "ME", "me": "ME",
    "massachusetts": "MA", "mass": "MA", "ma": "MA", "new hampshire": "NH", "n h": "NH", "nh": "NH",
    "rhode island": "RI", "r i": "RI", "ri": "RI", "vermont": "VT", "vt": "VT",
    "new york": "NY", "n y": "NY", "ny": "NY", "new jersey": "NJ", "n j": "NJ", "nj": "NJ",
}


def normalize_state(raw):
    cleaned = re.sub(r"\s+", " ", raw.replace(".", " ")).strip().lower()
    return STATE_ALIASES.get(cleaned, raw.replace(".", "").strip().upper())


def clean_state(raw):
    return re.split(r"[|()]", raw)[0].strip()


def parse_location(location, presto=False):
    """(city, state). Presto neutral-site LOCATION is 'Venue, City, ST'; SIDEARM is 'City, ST, Venue'."""
    if not location:
        return None, None
    parts = [p.strip() for p in location.split(",") if p.strip()]
    if presto:
        if len(parts) >= 3:
            return parts[1], normalize_state(parts[2])
        return (None, normalize_state(parts[1])) if len(parts) == 2 else (None, None)
    paren = re.match(r"^(.+?)\s*\(([^,()]+),\s*([^()]+?)\)", location)
    if paren:
        return paren.group(2).strip(), normalize_state(clean_state(paren.group(3)))
    if len(parts) >= 2:
        return parts[0], normalize_state(clean_state(parts[1].split("/")[0]))
    return None, None


OUT_OF_SCOPE = re.compile(
    r"\b(club|jv|junior varsity|necba|esports|e-sports|league of legends|valorant|overwatch|"
    r"super smash bros|smash bros|marvel rivals)\b",
    re.I,
)
MEET_NAME = re.compile(
    r"\b(championships?|invitational|classic|regionals?|nationals?|open|relays?|tournament|"
    r"qualifiers?|multis?|round.?robin|festival|shootout|meet|challenge)\b",
    re.I,
)


def sport_name(title):
    n = re.sub(r"^#\d+\s+", "", title)
    n = re.sub(r"^(men'?s|women'?s)\s+", "", n, flags=re.I)
    n = re.sub(r"^[mw]-", "", n, flags=re.I)
    n = re.sub(r"\s*&\s*", " and ", n)
    n = re.sub(r"\s+", " ", n).strip().lower()
    fixed = {
        "hockey": "ice hockey", "swiming and diving": "swimming and diving",
        "indoor track": "indoor track and field", "outdoor track": "outdoor track and field",
        "cross country/track and field": "cross country", "coed sailing": "sailing",
    }
    if re.match(r"^track and field\s*\(", n):
        return "track and field"
    return fixed.get(n, n)


def gender_of(title):
    if re.match(r"^(#\d+\s+)?(women'?s|w-)", title, re.I):
        return "womens"
    if re.match(r"^(#\d+\s+)?(men'?s|m-)", title, re.I):
        return "mens"
    return None


SHORT = [
    (r"\bst\.(?=\s|$)", "state"), (r"\beng\.(?=\s|$)", "england"), (r"\bconn\.(?=\s|$)", "connecticut"),
    (r"\bmass\.(?=\s|$)", "massachusetts"), (r"\bu\.s\.", "us"),
]
FILLER = {"university", "college", "the", "of", "at", "academy"}


def clean_opponent(name):
    """Strip rankings, exhibition tags and other decorations the feeds bolt onto names."""
    name = re.sub(r"^\s*(?:(?:#|no\.\s*)\d+(?:/\d+)?|\(\d+\)|rv)\s+", "", name, flags=re.I)
    name = re.sub(r"\s*\((?:exh\.?|exhibition|scrimmage|dh|dhdr)\)", "", name, flags=re.I)
    return name.strip(" *^+%")


def key_name(name):
    text = clean_opponent(name or "").lower()
    for pattern, repl in SHORT:
        text = re.sub(pattern, repl, text)
    words = re.findall(r"[a-z0-9]+", text)
    return " ".join(w for w in words if w not in FILLER)


RESOLVE = None  # set in main()


def canonical(name):
    """The seeded school a name refers to under the app's strict rules, else a comparison key."""
    school = RESOLVE(name) if name and RESOLVE else None
    return school["name"] if school else key_name(name)


def names_match(a, b):
    x, y = RESOLVE(a or ""), RESOLVE(b or "")
    if x or y:
        return bool(x and y) and x["name"] == y["name"]
    i, j = key_name(a), key_name(b)
    return bool(i and j) and (i == j or f" {i} " in f" {j} " or f" {j} " in f" {i} ")


def norm_name(raw):
    """Port of schoolNames.ts normalizeSchoolName."""
    text = re.sub(r"[’']", "", raw.lower())
    for pattern, repl in SHORT:
        if "state" not in repl:
            text = re.sub(pattern, repl, text)
    text = re.sub(r"\bst\.?$", "state", text)
    text = re.sub(r"^st\.?\s", "saint ", text)
    return re.sub(r"[^a-z0-9&]+", " ", text).strip()


AMBIGUOUS = {"boston", "saint joseph", "saint josephs", "new england", "american"}
QUALIFIERS = dict(ma="MA", mass="MA", massachusetts="MA", me="ME", maine="ME", ct="CT", conn="CT",
                  connecticut="CT", nh="NH", ri="RI", vt="VT", vermont="VT")


def short_form(name):
    return norm_name(re.sub(r"\s+(University|College|Academy)$", "", re.sub(r"^University of ", "", name, flags=re.I), flags=re.I))


class Resolver:
    """Port of src/ingestion/schoolNames.ts resolveSchool (strict, no substring matching)."""

    def __init__(self, schools, aliases):
        self.schools, self.aliases = schools, aliases
        self.by_name = {s["name"]: s for s in schools}
        self.memo = {}

    def __call__(self, raw):
        if raw not in self.memo:
            self.memo[raw] = self._resolve(raw)
        return self.memo[raw]

    def _resolve(self, raw):
        cleaned = re.sub(r"\s*\((?:exh\.?|exhibition|scrimmage|game \d+|dh|rv)\)", "", re.sub(r"\[[^\]]*\]", " ", raw), flags=re.I)
        cleaned = clean_opponent(re.sub(r"\s+", " ", cleaned).strip())
        key = norm_name(cleaned)
        if not key:
            return None
        for school in self.schools:
            if norm_name(school["name"]) == key:
                return school
        if key in self.aliases:
            return self.by_name.get(self.aliases[key])
        if key not in AMBIGUOUS:
            short = [s for s in self.schools if short_form(s["name"]) == key]
            if len(short) == 1:
                return short[0]
        match = re.match(r"^(.+?)\s*\(([^()]+)\)$", cleaned)
        state = QUALIFIERS.get(re.sub(r"[^a-z]", "", match.group(2).lower())) if match else None
        if not state:
            return None
        base = norm_name(match.group(1))
        hits = [
            s for s in self.schools
            if s["state"] == state and (
                norm_name(s["name"]) == base or s["name"] == self.aliases.get(base) or short_form(s["name"]) == base
                or (re.match(r"^saint josephs?$", base) and re.search(r"saint joseph", s["name"], re.I))
            )
        ]
        return hits[0] if len(hits) == 1 else None


class LegacyResolver:
    """What wrote the rows now in the database: ILIKE '%name%' ordered by name, two aliases."""

    def __init__(self, schools):
        self.schools = sorted(schools, key=lambda s: s["name"])
        self.by_name = {s["name"]: s for s in schools}

    def __call__(self, raw):
        alias = {"rhode island": "University of Rhode Island", "massachusetts": "University of Massachusetts Amherst"}.get(raw.strip().lower())
        if alias:
            return self.by_name.get(alias)
        return next((s for s in self.schools if raw and raw.lower() in s["name"].lower()), None)


# ---------------------------------------------------------------- ICS


def unescape(value):
    return value.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\")


def parse_ics(text):
    text = re.sub(r"\r?\n[ \t]", "", text)
    for block in re.findall(r"BEGIN:VEVENT\r?\n(.*?)END:VEVENT", text, re.S):
        fields = {}
        for line in block.splitlines():
            head, _, value = line.partition(":")
            name, _, params = head.partition(";")
            fields.setdefault(name, (params, value))
        if "DTSTART" not in fields or "SUMMARY" not in fields:
            continue
        params, value = fields["DTSTART"]
        all_day = len(value) == 8
        try:
            if all_day:
                start = dt.datetime.strptime(value, "%Y%m%d").replace(tzinfo=ET)
            elif value.endswith("Z"):
                start = dt.datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)
            else:
                zone = re.search(r"TZID=([^;:]+)", params)
                start = dt.datetime.strptime(value, "%Y%m%dT%H%M%S").replace(
                    tzinfo=ZoneInfo(zone.group(1)) if zone else ET
                )
        except (ValueError, KeyError):
            continue
        get = lambda n: unescape(fields[n][1]).strip() if n in fields else None
        yield dict(
            start=start.astimezone(UTC), all_day=all_day, summary=get("SUMMARY"),
            location=get("LOCATION"), category=get("CATEGORIES"), url=get("URL"),
            description=get("DESCRIPTION"),
        )


def common_prefix_words(summaries):
    """The school's own name as SIDEARM writes it: the longest word prefix >=80% of summaries share."""
    split = [s.split() for s in summaries]
    prefix = []
    while split:
        counts = collections.Counter(
            w[len(prefix)] for w in split if len(w) > len(prefix) and w[: len(prefix)] == prefix
        )
        if not counts:
            break
        word, count = counts.most_common(1)[0]
        if count < 0.8 * len(split) or re.match(r"(men'?s|women'?s)$", word, re.I):
            break
        prefix.append(word)
    return " ".join(prefix)


def feed_games(school, text, resolve):
    events = list(parse_ics(text))
    presto = school["cms"] == "presto"
    stripped = [re.sub(r"^\[[^\]]*\]\s*", "", e["summary"]) for e in events]
    prefix = "" if presto else common_prefix_words(stripped)
    out = []
    for event, summary in zip(events, stripped):
        game = dict(event, school=school["name"], opponent=None, meet=None, home=None, neutral=False)
        if presto:
            title = event["category"] or ""
            body = re.sub(r"^\([^)]+\)\s*", "", summary)
            body = re.sub(r"\s*\(\d[\d\s\-–]*\)\s*$", "", body).strip()
            match = re.match(r"^(.+?)\s+(at|vs\.?)\s+(.+)$", body, re.I)
            if match:
                if match.group(2).lower() == "at":
                    game.update(home=False, opponent=match.group(3))
                elif event["location"]:
                    game.update(home=False, neutral=True, opponent=match.group(3))
                    game["self_listed"] = match.group(1)
                    game["other_listed"] = match.group(3)
                else:
                    game.update(home=True, opponent=match.group(1))
            else:
                game["meet"] = body
        else:
            # Skip the school's own name first: "University of Maine at Farmington" has an "at".
            tail = summary[len(prefix):] if summary.startswith(prefix) else summary
            match = re.match(r"^(.*?)\s+(vs\.?|at)\s+(.+)$", tail, re.I)
            rest = (match.group(1) if match else tail).strip()
            if match:
                title = rest
                name = re.split(r"\s+-\s+", match.group(3))[0]
                game.update(home=match.group(2).lower().startswith("vs"), opponent=name)
            else:
                title, _, meet = rest.partition("  ")
                game["meet"] = meet.strip() or rest
        if not title or OUT_OF_SCOPE.search(title):
            continue
        game.update(sport=sport_name(title), gender=gender_of(title))
        if game["opponent"]:
            game["opponent"] = clean_opponent(game["opponent"])
            found = resolve(game["opponent"])
            if not found and MEET_NAME.search(game["opponent"]):
                game.update(meet=game["opponent"], opponent=None)

        city, state = parse_location(event["location"], presto)
        if presto and not game["neutral"]:
            if game["home"]:
                city, state = school["city"], school["state"]
            elif game["opponent"]:
                found = resolve(game["opponent"])
                city, state = (found["city"], found["state"]) if found else (None, None)
        game.update(city=city, state=state)
        local = event["start"].astimezone(ET)
        game["date"] = local.date()
        game["tba"] = event["all_day"] or (local.hour, local.minute) == (0, 0)
        out.append(game)
    return out


# ---------------------------------------------------------------- comparison


def prep_row(row, seeded):
    start = dt.datetime.strptime(row["startDatetime"][:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=UTC)
    local = start.astimezone(ET)
    names = [n for n in (row["homeSchoolName"], row["awaySchoolName"]) if n]
    names += row.get("participatingSchoolNames") or []
    row.update(
        start=start, date=local.date(), tba=(local.hour, local.minute) == (0, 0),
        schools=[n for n in names if n in seeded],
    )
    return row


def describe(row):
    local = row["start"].astimezone(ET)
    when = local.strftime("%a %m-%d ") + ("TBA" if row["tba"] else local.strftime("%-I:%M%p"))
    who = row["eventName"] or f'{row["awaySchoolName"]} @ {row["homeSchoolName"]}'
    return f'{when} {row["gender"]} {row["sport"]}: {who} [{row["venueName"]}, {row["venueState"]}]'


def describe_game(game):
    local = game["start"].astimezone(ET)
    when = local.strftime("%a %m-%d ") + ("TBA" if game["tba"] else local.strftime("%-I:%M%p"))
    return f'{game["school"]}: {when} "{game["summary"]}" [{game["location"]}]'


def sport_family(sport):
    """Port of src/ingestion/sportFamily.ts: "swimming" and "swimming and diving" are one sport."""
    name = re.sub(r"\b(indoor|outdoor)\b|\band diving\b", "", sport.lower().replace("&", "and"))
    name = " ".join(name.split())
    return "rowing" if name == "crew" else name


def same_kind(game, row):
    if sport_family(game["sport"]) != sport_family(row["sport"]):
        return False
    return game["gender"] is None or row["gender"] in (game["gender"], "coed")


def other_side(row, school):
    return row["awaySchoolName"] if row["homeSchoolName"] == school else row["homeSchoolName"]


def compare(games, rows, loaded, window_dates, seeded, legacy):
    by_school = collections.defaultdict(list)
    for row in rows:
        for name in row["schools"]:
            by_school[name].append(row)

    found = collections.defaultdict(list)
    stats = collections.defaultdict(collections.Counter)
    missing_keys = set()

    for game in games:
        if game["date"] not in window_dates:
            continue
        school = game["school"]
        in_ne = game["state"] in NE_STATES or (game["state"] is None and game["home"])
        kind = [r for r in by_school[school] if same_kind(game, r)]
        same_day = [r for r in kind if r["date"] == game["date"]]
        if game["opponent"]:
            matched = [r for r in same_day if r["type"] == "game" and names_match(game["opponent"], other_side(r, school))]
        else:
            matched = [r for r in same_day if r["type"] == "special_event" or names_match(game["meet"] or "", r["eventName"] or "")]

        if in_ne:
            stats[school]["expected"] += 1
        if game["opponent"]:
            old, new = legacy(game["opponent"]), RESOLVE(game["opponent"])
            if old and old != new:
                wrong = [r for r in same_day if r["type"] == "game" and other_side(r, school) == old["name"]]
                if wrong:
                    found["wrong_school"].append(f'{describe_game(game)} || app shows {old["name"]}: {describe(wrong[0])}')
                    if in_ne:
                        stats[school]["found"] += 1
                    continue
        if matched:
            if in_ne:
                stats[school]["found"] += 1
            if any(r["start"] == game["start"] for r in matched) or (game["tba"] and any(r["tba"] for r in matched)):
                continue
            row = matched[0]
            if game["meet"]:
                continue  # schools list different start times for one meet
            bucket = "app_tba_feed_has_time" if row["tba"] else "app_has_time_feed_tba" if game["tba"] else "time_mismatch"
            found[bucket].append(f"{describe_game(game)} || app: {describe(row)}")
            continue
        clash = [r for r in same_day if r["type"] == "game" and r["start"] == game["start"] and not game["tba"]]
        if game["opponent"] and clash:
            found["opponent_differs"].append(f"{describe_game(game)} || app: {describe(clash[0])}")
            continue
        shifted = [
            r for r in kind
            if abs((r["date"] - game["date"]).days) == 1 and game["opponent"] and names_match(game["opponent"], other_side(r, school))
        ]
        if shifted and game["tba"]:
            found["date_shifted"].append(f"{describe_game(game)} || app: {describe(shifted[0])}")
            continue
        if not in_ne:
            continue
        if game["state"] is None:
            found["invisible_no_state"].append(describe_game(game))
        # one real game appears in both schools' feeds; count it once
        pair = frozenset([canonical(school), canonical(game["opponent"] or game["meet"] or "")])
        dedupe = (game["date"], game["sport"], game["gender"], pair)
        if dedupe not in missing_keys:
            missing_keys.add(dedupe)
            found["missing"].append(describe_game(game))

    by_feed = collections.defaultdict(list)
    for game in games:
        by_feed[game["school"]].append(game)

    for row in rows:
        checkable = [s for s in row["schools"] if s in loaded]
        if not checkable:
            found["unverifiable"].append(describe(row))
            continue
        near = [g for s in checkable for g in by_feed[s] if g["date"] == row["date"] and same_kind(g, row)]
        if row["type"] == "game":
            exact = [g for g in near if g["opponent"] and names_match(g["opponent"], other_side(row, g["school"]))]
        else:
            exact = near
        if not exact:
            (found["opponent_unsupported"] if near else found["not_in_any_feed"]).append(describe(row))
        elif row["type"] == "game" and not row["tba"] and all(g["start"] != row["start"] and not g["tba"] for g in exact):
            found["row_time_not_in_feed"].append(f'{describe(row)} || feed: {describe_game(exact[0])}')
    return found, stats


def superseded_rows(rows, games, loaded, legacy):
    """App rows no feed supports that have a feed-confirmed twin: the same matchup that day at
    another time, the same game under the wrong school, or a TBA game shifted a day early."""
    by_feed = collections.defaultdict(list)
    for game in games:
        by_feed[game["school"]].append(game)

    def supporting(row):
        return [
            (s, g)
            for s in row["schools"] for g in by_feed[s]
            if g["date"] == row["date"] and same_kind(g, row) and g["opponent"]
            and names_match(g["opponent"], other_side(row, s))
            and (g["start"] == row["start"] or (g["tba"] and row["tba"]))
        ]

    game_rows = [r for r in rows if r["type"] == "game"]
    support = {r["id"]: supporting(r) for r in game_rows}
    index = collections.defaultdict(list)
    for row in game_rows:
        if support[row["id"]]:
            for school in row["schools"]:
                index[(school, row["sport"], row["gender"])].append(row)

    out = {}
    for row in game_rows:
        if support[row["id"]] or not row["schools"] or not all(s in loaded for s in row["schools"]):
            continue
        for school in row["schools"]:
            other = other_side(row, school)
            for twin in index[(school, row["sport"], row["gender"])]:
                gap = (twin["date"] - row["date"]).days
                same_pair = names_match(other, other_side(twin, school))
                reason = None
                if gap == 0 and same_pair:
                    reason = "old time"
                elif gap == 1 and same_pair and twin["tba"] and row["start"].astimezone(ET).hour in (19, 20):
                    reason = "TBA shifted a day early"
                elif gap == 0 and any(
                    (legacy(g["opponent"]) or {}).get("name") == other and names_match(g["opponent"], other_side(twin, s))
                    for s, g in support[twin["id"]] if s == school
                ):
                    reason = "wrong school"
                if reason:
                    out[row["id"]] = dict(id=row["id"], reason=reason, remove=describe(row), keep=describe(twin))
    return list(out.values())


def find_duplicates(rows, games):
    out = collections.defaultdict(list)
    pairs = collections.defaultdict(list)
    slots = collections.defaultdict(list)
    for row in rows:
        if row["type"] != "game":
            continue
        home, away = row["homeSchoolName"], row["awaySchoolName"]
        if home and away and canonical(home) == canonical(away):
            out["self_play"].append(describe(row))
        pairs[(row["date"], row["sport"], row["gender"], frozenset([canonical(home), canonical(away)]))].append(row)
        for school in row["schools"]:
            slots[(row["start"], row["sport"], row["gender"], school)].append(row)
    doubles = collections.Counter(
        (g["school"], g["date"], g["sport"], canonical(g["opponent"])) for g in games if g["opponent"]
    )
    seen = set()
    for (date, sport, _, _), group in pairs.items():
        if len(group) < 2:
            continue
        legit = max(
            (doubles[(s, date, sport, canonical(other_side(r, s) or ""))] for r in group for s in r["schools"]),
            default=0,
        )
        if len(group) > max(legit, 1):
            seen.update(r["id"] for r in group)
            out["same_matchup_same_day"].append(" || ".join(describe(r) for r in group))
    for (_, _, _, school), group in slots.items():
        if len(group) > 1 and not all(r["id"] in seen for r in group) and not group[0]["tba"]:
            seen.update(r["id"] for r in group)
            out["one_school_two_games_same_time"].append(f"{school}: " + " || ".join(describe(r) for r in group))
    return out


URL_FIELDS = ("ticketUrl", "sourceUrl", "streamingVideoUrl", "streamingAudioUrl", "homeSchoolLogoUrl", "awaySchoolLogoUrl")


def bad_urls(rows):
    out = []
    for row in rows:
        for field in URL_FIELDS:
            url = row.get(field)
            if url and (not re.match(r"^https?://[^\s/]+\.[^\s]+$", url) or re.match(r"^https?://[^/?#]*https?:", url)):
                out.append(dict(field=field, url=url, game=describe(row)))
    return out


def resolution_table(games, resolve):
    table = collections.defaultdict(lambda: dict(count=0, feeds=set(), locations=set()))
    for game in games:
        raw = game["opponent"]
        if not raw:
            continue
        school = resolve(raw)
        if school and key_name(school["name"]) != key_name(raw):
            entry = table[(raw, school["name"])]
            entry["count"] += 1
            entry["feeds"].add(game["school"])
            if game["location"]:
                entry["locations"].add(game["location"])
    return [
        dict(raw=r, resolved=s, count=e["count"], feeds=sorted(e["feeds"])[:4], locations=sorted(e["locations"])[:3])
        for (r, s), e in sorted(table.items(), key=lambda kv: -kv[1]["count"])
    ]


# ---------------------------------------------------------------- main


def main():
    global RESOLVE
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--start", help="first Friday, YYYY-MM-DD (default: the upcoming one)")
    parser.add_argument("--weeks", type=int, default=8)
    parser.add_argument("--cache", default=os.path.join(ROOT, "newsletter/.cache"))
    parser.add_argument("--work-dir", default=os.path.join(tempfile.gettempdir(), "gdne-audit"))
    parser.add_argument("--refresh", action="store_true", help="re-download every feed")
    parser.add_argument("--refresh-api", action="store_true", help="re-download API responses")
    parser.add_argument("--samples", type=int, default=8)
    args = parser.parse_args()
    os.makedirs(args.work_dir, exist_ok=True)

    today = dt.datetime.now(ET).date()
    first = dt.date.fromisoformat(args.start) if args.start else today + dt.timedelta((4 - today.weekday()) % 7)
    fridays = [first + dt.timedelta(weeks=i) for i in range(args.weeks)]
    # Every day, not just weekends: stale and duplicate rows sit on weekdays too.
    window_dates = {today + dt.timedelta(days=d) for d in range((fridays[-1] - today).days + 3)}

    schools = load_schools()
    resolve = RESOLVE = Resolver(schools, load_aliases())
    legacy = LegacyResolver(schools)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        feeds = list(pool.map(lambda s: (s, fetch_feed(s, args)), schools))

    games, loaded, failures, origins = [], set(), [], collections.Counter()
    for school, (text, origin, error) in feeds:
        if error:
            failures.append(f'{school["name"]} ({school["host"]}): {error}')
            continue
        origins[origin] += 1
        parsed = feed_games(school, text, resolve)
        upcoming = [g for g in parsed if g["date"] >= today]
        if not upcoming:
            failures.append(f'{school["name"]} ({school["host"]}): feed loads but has no upcoming events')
        loaded.add(school["name"])
        games.extend(parsed)

    seeded = {s["name"] for s in schools}
    by_id = {}
    for month in sorted({d.strftime("%Y-%m") for d in window_dates}):
        by_id.update({r["id"]: r for r in fetch_month(month, args)})
    rows = [r for r in (prep_row(r, seeded) for r in by_id.values()) if r["date"] in window_dates]

    found, stats = compare(games, rows, loaded, window_dates, seeded, legacy)
    found.update(find_duplicates(rows, games))
    urls = bad_urls(rows)
    coverage = [
        dict(school=s["name"], order=s["order"], cms=s["cms"], expected=stats[s["name"]]["expected"], found=stats[s["name"]]["found"])
        for s in schools
    ]
    report = dict(
        generated=dt.datetime.now(ET).isoformat(timespec="seconds"),
        fridays=[f.isoformat() for f in fridays],
        feed_origins=origins,
        app_rows=len(rows),
        app_rows_by_type=collections.Counter(r["type"] for r in rows),
        app_rows_tba=sum(r["tba"] for r in rows),
        feed_events_in_window=sum(g["date"] in window_dates for g in games),
        feed_failures=failures,
        counts={k: len(v) for k, v in sorted(found.items())},
        findings=found,
        bad_urls=urls,
        resolutions=resolution_table([g for g in games if g["date"] >= today], resolve),
        superseded=superseded_rows(rows, games, loaded, legacy),
        coverage=coverage,
    )
    out = os.path.join(args.work_dir, "report.json")
    with open(out, "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=1, default=str)

    print(f'{report["app_rows"]} app rows, {report["feed_events_in_window"]} feed events, {len(loaded)}/{len(schools)} feeds')
    for failure in failures:
        print("FEED", failure)
    for key, items in sorted(found.items()):
        print(f"\n== {key}: {len(items)}")
        for item in items[: args.samples]:
            print("  ", item)
    print(f"\n== bad_urls: {len(urls)}", dict(collections.Counter(u["field"] for u in urls)))
    stale = os.path.join(args.work_dir, "superseded.json")
    with open(stale, "w", encoding="utf-8") as handle:
        json.dump(report["superseded"], handle, indent=1)
    print(f'\n== superseded rows safe to delete: {len(report["superseded"])} -> {stale}')
    print("report:", out)


if __name__ == "__main__":
    main()
