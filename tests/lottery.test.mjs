// node tests/lottery.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import * as L from "../lottery.js";

const lotto = JSON.parse(fs.readFileSync(new URL("../data/lotto.json", import.meta.url)));
const pension = JSON.parse(fs.readFileSync(new URL("../data/pension.json", import.meta.url)));

// 실물 용지 QR (1254회 로또, 345회 연금복권)
const LQR = "http://qr.dhlottery.co.kr/?v=1254q010209101319q032326283537q182223273845n000000000000n000000000000165623907611100592";
const PQR = "http://qr.dhlottery.co.kr/?v=pd1203454s846800";

const t = L.parseTicket(LQR);
assert.equal(t.type, "lotto"); assert.equal(t.round, 1254); assert.equal(t.games.length, 3);
assert.deepEqual(t.games[0].numbers, [1, 2, 9, 10, 13, 19]); assert.equal(t.games[0].kind, "자동");
assert.deepEqual(t.games[2].numbers, [18, 22, 23, 27, 38, 45]);
const j = L.judgeLotto(t, lotto.rounds["1254"]);
assert.equal(j.best, 0); assert.equal(j.total, 0);

const p = L.parseTicket(PQR);
assert.equal(p.type, "pension"); assert.equal(p.round, 345);
assert.deepEqual(p.tickets, [{ group: 4, number: "846800" }]);
const pj = L.judgePension(p, pension.rounds["345"], pension.prize_table);
assert.equal(pj.best, false);

// 판정 규칙
const d = { numbers: [24, 33, 36, 39, 41, 43], bonus: 23, prizes: lotto.rounds["1254"].prizes };
assert.equal(L.lottoRank([24, 33, 36, 39, 41, 43], d).rank, 1);
assert.equal(L.lottoRank([24, 33, 36, 39, 41, 23], d).rank, 2);
assert.equal(L.lottoRank([24, 33, 36, 39, 41, 1], d).rank, 3);
assert.equal(L.lottoRank([24, 33, 36, 39, 1, 2], d).rank, 4);
assert.equal(L.lottoRank([24, 33, 36, 23, 1, 2], d).rank, 5);
assert.equal(L.lottoRank([24, 33, 23, 1, 2, 3], d).rank, 0);
const pd = { group: 4, number: "408182", bonus: "682465" };
assert.deepEqual(L.pensionRank({ group: 4, number: "408182" }, pd), ["1"]);
assert.deepEqual(L.pensionRank({ group: 2, number: "408182" }, pd), ["2"]);
assert.deepEqual(L.pensionRank({ group: 1, number: "108182" }, pd), ["3"]);
assert.deepEqual(L.pensionRank({ group: 1, number: "000002" }, pd), ["7"]);
assert.deepEqual(L.pensionRank({ group: 1, number: "682465" }, pd), ["bonus"]);
assert.deepEqual(L.pensionRank({ group: 1, number: "000000" }, pd), []);

// 날짜, 세금
assert.equal(L.drawDate("lotto", 1254), "2026-12-12");
assert.equal(L.drawDate("pension", 345), "2026-12-10");
assert.equal(L.lottoAfterTax(5000), 5000);
assert.equal(L.lottoAfterTax(65_993_802), Math.round(65_993_802 - (65_993_802 - 1000) * 0.22));

// 잘못된 입력
assert.ok(L.parseTicket("https://example.com").error);
assert.ok(L.parseTicket("1254q019999999999").error);
console.log("모든 테스트 통과");
