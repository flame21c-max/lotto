"""로또 6/45 · 연금복권720+ 당첨번호 수집기 (교차검증).

출처
  - official : 동행복권 공식 사이트 (기준값)
  - naver    : 네이버 검색 결과 카드 (독립 검증)
  - smok95   : smok95.github.io 공개 데이터 (로또만, 독립 검증)

판정
  - confirmed   : 공식 값이 있고, 다른 출처 1곳 이상과 번호가 일치
  - provisional : 공식 값이 없지만 다른 출처 2곳이 일치하거나, 공식 값만 있음
  - mismatch    : 출처끼리 번호가 다름 (앱에서 "확인 필요" 표시)

표준 라이브러리만 사용한다. 실행: python collector/collect.py
"""
from __future__ import annotations

import datetime as dt
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
KST = dt.timezone(dt.timedelta(hours=9))

# 지급기한이 1년이라 그보다 조금 넉넉하게 보관한다.
KEEP_ROUNDS = 60

UA_DESKTOP = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)

LOTTO_FIRST_DRAW = dt.date(2002, 12, 7)   # 1회 (토)
PENSION_FIRST_DRAW = dt.date(2020, 5, 7)  # 연금복권720+ 1회 (목)

# 연금복권720+ 등수별 당첨금 (고정)
PENSION_PRIZES = {
    "1": {"label": "1등", "amount_text": "월 700만원 × 20년", "monthly": 7_000_000, "months": 240},
    "2": {"label": "2등", "amount_text": "월 100만원 × 10년", "monthly": 1_000_000, "months": 120},
    "3": {"label": "3등", "amount_text": "100만원", "amount": 1_000_000},
    "4": {"label": "4등", "amount_text": "10만원", "amount": 100_000},
    "5": {"label": "5등", "amount_text": "5만원", "amount": 50_000},
    "6": {"label": "6등", "amount_text": "5천원", "amount": 5_000},
    "7": {"label": "7등", "amount_text": "1천원", "amount": 1_000},
    "bonus": {"label": "보너스", "amount_text": "월 100만원 × 10년", "monthly": 1_000_000, "months": 120},
}


# ---------------------------------------------------------------- HTTP
def http_get(url: str, *, headers: dict | None = None, retries: int = 2) -> str:
    h = {"User-Agent": UA_DESKTOP, "Accept-Language": "ko-KR,ko;q=0.9"}
    h.update(headers or {})
    last: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=h)
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.read().decode("utf-8", errors="replace")
        except Exception as e:  # noqa: BLE001 - 출처 하나가 실패해도 계속 진행
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"GET 실패 {url}: {last}")


def http_json(url: str, **kw) -> dict:
    return json.loads(http_get(url, **kw))


def safe(fn, *args):
    """출처 하나의 실패가 전체를 멈추지 않게 한다."""
    try:
        return fn(*args)
    except Exception as e:  # noqa: BLE001
        print(f"  ! {fn.__name__}{args}: {e}", file=sys.stderr)
        return None


# ---------------------------------------------------------------- 회차 계산
def now_kst() -> dt.datetime:
    return dt.datetime.now(KST)


def latest_lotto_round(now: dt.datetime | None = None) -> int:
    """추첨(토 20:35) 결과가 나왔을 법한 최신 회차."""
    now = now or now_kst()
    d = now.date()
    if now.weekday() == 5 and now.time() < dt.time(21, 0):
        d -= dt.timedelta(days=1)
    return (d - LOTTO_FIRST_DRAW).days // 7 + 1


def latest_pension_round(now: dt.datetime | None = None) -> int:
    """추첨(목 19:05) 결과가 나왔을 법한 최신 회차."""
    now = now or now_kst()
    d = now.date()
    if now.weekday() == 3 and now.time() < dt.time(19, 30):
        d -= dt.timedelta(days=1)
    return (d - PENSION_FIRST_DRAW).days // 7 + 1


# ---------------------------------------------------------------- 로또: 출처별
def lotto_official(rnd: int) -> dict | None:
    url = f"https://www.dhlottery.co.kr/lt645/selectPstLt645InfoNew.do?srchLtEpsd={rnd}"
    j = http_json(url, headers={"X-Requested-With": "XMLHttpRequest",
                                "Referer": "https://www.dhlottery.co.kr/lt645/result"})
    for it in (j.get("data") or {}).get("list") or []:
        if int(it.get("ltEpsd", -1)) == rnd:
            return {
                "date": f"{it['ltRflYmd'][:4]}-{it['ltRflYmd'][4:6]}-{it['ltRflYmd'][6:]}",
                "numbers": [int(it[f"tm{i}WnNo"]) for i in range(1, 7)],
                "bonus": int(it["bnsWnNo"]),
                "prizes": {str(k): {"amount": int(it[f"rnk{k}WnAmt"]),
                                    "winners": int(it[f"rnk{k}WnNope"])} for k in range(1, 6)},
            }
    return None


def lotto_naver(rnd: int) -> dict | None:
    q = urllib.parse.urlencode({"where": "nexearch", "query": f"로또 {rnd}회 당첨번호"})
    s = http_get(f"https://search.naver.com/search.naver?{q}")
    i = s.find('class="win_area type_lotto')
    if i < 0:
        return None
    head = s[:i]
    labels = re.findall(r'_select_trigger _text"[^>]*>\s*(\d+)회차', head)
    if not labels or int(labels[-1]) != rnd:
        return None  # 네이버가 다른 회차를 보여주면 쓰지 않는다
    box = s[i:i + 4000]
    win = re.search(r'class="winning_number">(.*?)</div>', box, re.S)
    bon = re.search(r'class="bonus_number">(.*?)</div>', box, re.S)
    if not win or not bon:
        return None
    nums = [int(x) for x in re.findall(r'class="ball[^"]*">(\d+)<', win.group(1))]
    bonus = [int(x) for x in re.findall(r'class="ball[^"]*">(\d+)<', bon.group(1))]
    out = {"numbers": nums, "bonus": bonus[0] if bonus else None}
    m = re.search(r'1등 당첨금 <strong[^>]*>([\d,]+)</strong>원 \(당첨게임 수 ([\d,]+)개\)', box)
    if m:
        out["prizes"] = {"1": {"amount": int(m.group(1).replace(",", "")),
                               "winners": int(m.group(2).replace(",", ""))}}
    return out if len(nums) == 6 else None


def lotto_smok95(rnd: int) -> dict | None:
    j = http_json(f"https://smok95.github.io/lotto/results/{rnd}.json")
    if int(j.get("draw_no", -1)) != rnd:
        return None
    return {
        "numbers": [int(x) for x in j["numbers"]],
        "bonus": int(j["bonus_no"]),
        "prizes": {str(i + 1): {"amount": int(d["prize"]), "winners": int(d["winners"])}
                   for i, d in enumerate(j.get("divisions") or [])},
    }


# ---------------------------------------------------------------- 연금복권: 출처별
_pension_list_cache: dict | None = None


def pension_official(rnd: int) -> dict | None:
    global _pension_list_cache
    hdr = {"X-Requested-With": "XMLHttpRequest",
           "Referer": "https://www.dhlottery.co.kr/pt720/result"}
    if _pension_list_cache is None:
        j = http_json("https://www.dhlottery.co.kr/pt720/selectPstPt720WnList.do", headers=hdr)
        _pension_list_cache = {int(r["psltEpsd"]): r for r in (j.get("data") or {}).get("result") or []}
    r = _pension_list_cache.get(rnd)
    if not r:
        return None
    out = {
        "date": f"{r['psltRflYmd'][:4]}-{r['psltRflYmd'][4:6]}-{r['psltRflYmd'][6:]}",
        "group": int(r["wnBndNo"]),
        "number": str(r["wnRnkVl"]).zfill(6),
        "bonus": str(r["bnsRnkVl"]).zfill(6),
    }
    w = safe(http_json, f"https://www.dhlottery.co.kr/pt720/selectPstPt720WnInfo.do?srchPsltEpsd={rnd}")
    if w:
        winners = {}
        for it in (w.get("data") or {}).get("result") or []:
            key = "bonus" if int(it["wnRnk"]) == 8 else str(it["wnRnk"])
            winners[key] = int(it["wnTotalCnt"])
        out["winners"] = winners
    return out


def pension_naver(rnd: int) -> dict | None:
    q = urllib.parse.urlencode({"where": "nexearch", "query": f"연금복권720 {rnd}회"})
    s = http_get(f"https://search.naver.com/search.naver?{q}")
    i = s.find('class="win_area type_pension')
    if i < 0:
        return None
    head = s[:i]
    labels = re.findall(r'_select_trigger _text"[^>]*>\s*(\d+)회차', head)
    if not labels or int(labels[-1]) != rnd:
        return None
    box = s[i:i + 8000]
    win = re.search(r'class="winning_number">(.*?)</div>', box, re.S)
    if not win:
        return None
    digits = re.findall(r'class="ball unit(\d)">(\d)<', win.group(1))
    d = {int(k): v for k, v in digits}
    if len(d) != 7:
        return None
    out = {"group": int(d[1]), "number": "".join(d[k] for k in range(2, 8))}
    bm = re.search(r'보너스</td>\s*<td[^>]*>각조</td>((?:\s*<td[^>]*>\d</td>){6})', box)
    if bm:
        out["bonus"] = "".join(re.findall(r'>(\d)<', bm.group(1)))
    return out


# ---------------------------------------------------------------- 교차검증
def verdict(official: dict | None, others: dict[str, dict | None], keys: tuple[str, ...]):
    def sig(x):
        return tuple(json.dumps(x.get(k), sort_keys=True) for k in keys)

    present = {n: v for n, v in others.items() if v}
    agree = [n for n, v in present.items() if official and sig(v) == sig(official)]
    disagree = [n for n, v in present.items() if official and sig(v) != sig(official)]
    if official:
        if disagree:
            return "mismatch", agree, disagree
        return ("confirmed" if agree else "provisional"), agree, disagree
    vals = list(present.values())
    if len(vals) >= 2 and all(sig(v) == sig(vals[0]) for v in vals):
        return "provisional", list(present), []
    if len(vals) >= 2:
        return "mismatch", [], list(present)
    return "unavailable", [], []


def build_lotto(rnd: int) -> dict | None:
    off = safe(lotto_official, rnd)
    nav = safe(lotto_naver, rnd)
    smk = safe(lotto_smok95, rnd)
    status, agree, disagree = verdict(off, {"naver": nav, "smok95": smk}, ("numbers", "bonus"))
    if status == "unavailable":
        return None
    base = off or nav or smk
    rec = {
        "round": rnd,
        "date": (off or {}).get("date"),
        "numbers": base["numbers"],
        "bonus": base["bonus"],
        "prizes": (off or smk or {}).get("prizes"),
        "status": status,
        "sources": {"official": bool(off), "naver": bool(nav), "smok95": bool(smk)},
        "agree": agree,
        "disagree": disagree,
    }
    # 당첨금도 교차 확인 (공식 기준)
    if off and smk and smk.get("prizes") and smk["prizes"] != off["prizes"]:
        rec["prize_check"] = "smok95와 당첨금 불일치"
    elif off and nav and nav.get("prizes") and nav["prizes"]["1"] != off["prizes"]["1"]:
        rec["prize_check"] = "네이버와 1등 당첨금 불일치"
    else:
        rec["prize_check"] = "ok" if off and (smk or nav) else "unchecked"
    return rec


def build_pension(rnd: int) -> dict | None:
    off = safe(pension_official, rnd)
    nav = safe(pension_naver, rnd)
    status, agree, disagree = verdict(off, {"naver": nav}, ("group", "number", "bonus"))
    if status == "unavailable":
        return None
    base = off or nav
    return {
        "round": rnd,
        "date": (off or {}).get("date"),
        "group": base["group"],
        "number": base["number"],
        "bonus": base.get("bonus"),
        "winners": (off or {}).get("winners"),
        "status": status,
        "sources": {"official": bool(off), "naver": bool(nav)},
        "agree": agree,
        "disagree": disagree,
    }


# ---------------------------------------------------------------- 저장
def load(name: str) -> dict:
    p = DATA / name
    if p.exists():
        return json.loads(p.read_text(encoding="utf-8"))
    return {}


def save(name: str, obj: dict) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    (DATA / name).write_text(json.dumps(obj, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def needs_refresh(rec: dict | None) -> bool:
    return not rec or rec.get("status") != "confirmed" or rec.get("prize_check") not in (None, "ok")


def update(kind: str, latest: int, builder, extra: dict | None = None) -> dict:
    fname = f"{kind}.json"
    db = load(fname)
    rounds: dict = db.get("rounds", {})
    lo = max(1, latest - KEEP_ROUNDS + 1)
    for rnd in range(latest, lo - 1, -1):
        if not needs_refresh(rounds.get(str(rnd))) and rnd < latest:
            continue
        print(f"[{kind}] {rnd}회 수집", file=sys.stderr)
        rec = builder(rnd)
        if rec:
            rounds[str(rnd)] = rec
        time.sleep(0.7)
    rounds = {k: v for k, v in rounds.items() if int(k) >= lo}
    rounds = dict(sorted(rounds.items(), key=lambda kv: -int(kv[0])))
    have = [int(k) for k in rounds]
    out = {
        "kind": kind,
        "updated_at": now_kst().isoformat(timespec="seconds"),
        "latest_round": max(have) if have else None,
        **(extra or {}),
        "rounds": rounds,
    }
    save(fname, out)
    return out


def main() -> int:
    lotto = update("lotto", latest_lotto_round(), build_lotto)
    pension = update("pension", latest_pension_round(), build_pension,
                     extra={"prize_table": PENSION_PRIZES})
    bad = [f"lotto {r['round']}" for r in lotto["rounds"].values() if r["status"] == "mismatch"]
    bad += [f"pension {r['round']}" for r in pension["rounds"].values() if r["status"] == "mismatch"]
    print(f"로또 최신 {lotto['latest_round']}회, 연금 최신 {pension['latest_round']}회")
    if bad:
        print("불일치:", ", ".join(bad))
    return 0


if __name__ == "__main__":
    sys.exit(main())
