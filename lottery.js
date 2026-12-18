// 복권 QR 해석과 당첨 판정. 브라우저와 node 양쪽에서 쓴다.

export const LOTTO_FIRST_DRAW = "2002-12-07";
export const PENSION_FIRST_DRAW = "2020-05-07";

const LOTTO_KIND = { q: "자동", m: "수동", s: "반자동" };

/** QR 문자열(주소 전체, ?v= 값, 또는 v 값 자체)에서 v 값을 꺼낸다. */
export function extractV(text) {
  const t = String(text || "").trim();
  if (!t) return null;
  try {
    if (/^https?:\/\//i.test(t)) {
      const u = new URL(t);
      const v = u.searchParams.get("v");
      if (v) return v;
    }
  } catch (_) { /* 주소가 아니면 아래로 */ }
  const m = t.match(/[?&]v=([0-9a-z]+)/i);
  if (m) return m[1];
  if (/^[0-9a-z]+$/i.test(t)) return t;
  return null;
}

/** QR을 해석한다. 결과: {type:'lotto'|'pension', round, games|tickets} 또는 {error} */
export function parseTicket(text) {
  const v = extractV(text);
  if (!v) return { error: "동행복권 QR이 아니에요." };
  if (/^pd/i.test(v)) return parsePension(v);
  if (/^\d{4}[a-z]/i.test(v)) return parseLotto(v);
  return { error: "알 수 없는 QR 형식이에요.", raw: v };
}

function parseLotto(v) {
  const round = parseInt(v.slice(0, 4), 10);
  const games = [];
  let i = 4;
  const labels = "ABCDE";
  let slot = 0;
  while (i < v.length && /[a-z]/i.test(v[i]) && i + 13 <= v.length) {
    const kind = v[i].toLowerCase();
    const digits = v.slice(i + 1, i + 13);
    if (!/^\d{12}$/.test(digits)) break;
    if (kind !== "n") {
      const nums = [];
      for (let k = 0; k < 12; k += 2) nums.push(parseInt(digits.slice(k, k + 2), 10));
      const ok = nums.every((n) => n >= 1 && n <= 45) && new Set(nums).size === 6;
      if (!ok) return { error: "QR 안의 번호가 올바르지 않아요.", raw: v };
      games.push({ label: labels[slot] || String(slot + 1), kind: LOTTO_KIND[kind] || kind, numbers: nums });
    }
    slot += 1;
    i += 13;
  }
  if (!games.length) return { error: "QR에서 게임을 찾지 못했어요.", raw: v };
  return { type: "lotto", round, games, raw: v };
}

function parsePension(v) {
  // 예: pd1203454s846800 → pd + 2자리(상품 코드 추정) + 회차 4자리 + (조 1자리 + 구분자 + 번호 6자리)+
  const m = v.match(/^pd(\d{2})(\d{4})((?:\d[a-z]\d{6})+)$/i);
  if (!m) return { error: "연금복권 QR 형식을 읽지 못했어요.", raw: v };
  const round = parseInt(m[2], 10);
  const tickets = [];
  for (const t of m[3].matchAll(/(\d)[a-z](\d{6})/gi)) {
    tickets.push({ group: parseInt(t[1], 10), number: t[2] });
  }
  return { type: "pension", round, tickets, raw: v };
}

/** 회차 → 추첨일(YYYY-MM-DD) */
export function drawDate(type, round) {
  const base = new Date((type === "lotto" ? LOTTO_FIRST_DRAW : PENSION_FIRST_DRAW) + "T00:00:00Z");
  base.setUTCDate(base.getUTCDate() + (round - 1) * 7);
  return base.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- 로또 판정
export function lottoRank(numbers, draw) {
  const win = new Set(draw.numbers);
  const matched = numbers.filter((n) => win.has(n));
  const bonusHit = numbers.includes(draw.bonus);
  const c = matched.length;
  let rank = 0;
  if (c === 6) rank = 1;
  else if (c === 5 && bonusHit) rank = 2;
  else if (c === 5) rank = 3;
  else if (c === 4) rank = 4;
  else if (c === 3) rank = 5;
  return { rank, matched, bonusHit: bonusHit && c === 5 };
}

/** 로또 당첨금 세후 예상 (2026 기준: 200만원 이하 비과세, 3억까지 22%, 초과분 33%) */
export function lottoAfterTax(amount) {
  if (!amount || amount <= 2_000_000) return amount || 0;
  const base = amount - 1000; // 구입비 공제
  const upTo3 = Math.min(base, 300_000_000);
  const over3 = Math.max(0, base - 300_000_000);
  return Math.round(amount - (upTo3 * 0.22 + over3 * 0.33));
}

export function judgeLotto(ticket, draw) {
  const games = ticket.games.map((g) => {
    const r = lottoRank(g.numbers, draw);
    const prize = r.rank ? (draw.prizes?.[String(r.rank)]?.amount ?? null) : 0;
    return { ...g, ...r, prize, afterTax: prize ? lottoAfterTax(prize) : 0 };
  });
  const total = games.reduce((s, g) => s + (g.prize || 0), 0);
  const best = games.reduce((b, g) => (g.rank && (!b || g.rank < b) ? g.rank : b), 0);
  return { games, total, best };
}

// ---------------------------------------------------------------- 연금복권 판정
export function pensionRank(t, draw) {
  const ranks = [];
  if (t.number === draw.number) ranks.push(t.group === draw.group ? "1" : "2");
  else {
    for (let k = 5; k >= 1; k--) {
      if (t.number.slice(-k) === draw.number.slice(-k)) { ranks.push(String(8 - k)); break; }
    }
  }
  if (draw.bonus && t.number === draw.bonus) ranks.push("bonus");
  return ranks;
}

export function judgePension(ticket, draw, prizeTable) {
  const tickets = ticket.tickets.map((t) => {
    const ranks = pensionRank(t, draw);
    const prizes = ranks.map((r) => ({ rank: r, ...(prizeTable?.[r] || {}) }));
    return { ...t, ranks, prizes };
  });
  const lump = tickets.flatMap((t) => t.prizes).reduce((s, p) => s + (p.amount || 0), 0);
  const annuity = tickets.flatMap((t) => t.prizes).filter((p) => p.monthly);
  return { tickets, lump, annuity, best: tickets.some((t) => t.ranks.length) };
}

/** 데이터 신뢰도 문구 */
export function statusText(rec) {
  if (!rec) return { level: "none", text: "당첨번호 정보가 없어요" };
  const n = 1 + (rec.agree?.length || 0);
  switch (rec.status) {
    case "confirmed": return { level: "ok", text: `공식 포함 ${n}곳 교차검증 일치` };
    case "provisional": return { level: "warn", text: "검증 진행 중 (출처 1곳만 확인)" };
    case "mismatch": return { level: "bad", text: "출처끼리 번호가 달라요. 동행복권에서 꼭 확인하세요" };
    default: return { level: "warn", text: rec.status };
  }
}

export const won = (n) => (n == null ? "-" : Number(n).toLocaleString("ko-KR") + "원");
