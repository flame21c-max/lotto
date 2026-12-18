import * as L from "./lottery.js";

const $ = (id) => document.getElementById(id);
const HISTORY_KEY = "lotto-scan-history-v1";
const BASE = new URL(".", location.href).href;

// ---------------------------------------------------------------- QR 해독기
const Z = window.ZXingWASM;
Z.prepareZXingModule({
  overrides: { locateFile: (path, prefix) => (path.endsWith(".wasm") ? new URL("vendor/" + path, BASE).href : prefix + path) },
  fireImmediately: true,
}).catch(() => {});

const READ_OPTS = { formats: ["QRCode"], tryHarder: true, maxNumberOfSymbols: 4 };

function pickDhQr(results) {
  const texts = results.map((r) => r.text).filter(Boolean);
  return texts.find((t) => /dhlottery\.co\.kr/i.test(t) && /[?&]v=/.test(t)) || null;
}

// ---------------------------------------------------------------- 데이터
const data = { lotto: null, pension: null };
async function loadData() {
  const bust = `?t=${Math.floor(Date.now() / 600000)}`; // 10분 단위 캐시
  const [lt, pt] = await Promise.all([
    fetch(`data/lotto.json${bust}`).then((r) => r.json()),
    fetch(`data/pension.json${bust}`).then((r) => r.json()),
  ]);
  data.lotto = lt; data.pension = pt;
  $("dataInfo").textContent = `로또 ${lt.latest_round}회 · 연금 ${pt.latest_round}회까지`;
}
const dataReady = loadData().catch((e) => {
  $("dataInfo").textContent = "당첨번호를 불러오지 못했어요";
  console.error(e);
});

// ---------------------------------------------------------------- 실시간 카메라
let stream = null, scanning = false, scanTimer = null, startedAt = 0;

async function startCamera() {
  if (stream) return stopCamera();
  const msg = $("viewerMsg");
  if (!navigator.mediaDevices?.getUserMedia) {
    msg.textContent = "이 화면에서는 실시간 카메라를 쓸 수 없어요. 사진 찍어서 확인을 눌러주세요.";
    highlightPhoto();
    return;
  }
  try {
    msg.textContent = "카메라 켜는 중…";
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
  } catch (e) {
    stream = null;
    msg.textContent = e.name === "NotAllowedError"
      ? "카메라 권한이 거부됐어요. 설정에서 허용하거나, 사진 찍어서 확인을 눌러주세요."
      : "카메라를 열 수 없어요. 사진 찍어서 확인을 눌러주세요.";
    highlightPhoto();
    return;
  }
  const video = $("video");
  video.srcObject = stream;
  await video.play().catch(() => {});
  $("viewer").classList.add("on");
  $("camBtn").textContent = "카메라 끄기";
  msg.textContent = "";
  setupTrackTools(stream.getVideoTracks()[0]);
  scanning = true; startedAt = Date.now();
  loop();
}

function stopCamera() {
  scanning = false;
  clearTimeout(scanTimer);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  $("video").srcObject = null;
  $("viewer").classList.remove("on");
  $("viewerTools").hidden = true;
  $("camBtn").textContent = "카메라로 스캔";
  $("viewerMsg").textContent = "카메라를 켜면 QR을 자동으로 읽어요";
}

function setupTrackTools(track) {
  const caps = track?.getCapabilities?.() || {};
  let any = false;
  if (caps.torch) {
    any = true; $("torchBtn").hidden = false;
    let on = false;
    $("torchBtn").onclick = async () => {
      on = !on;
      try { await track.applyConstraints({ advanced: [{ torch: on }] }); } catch (_) { on = false; }
      $("torchBtn").classList.toggle("active", on);
    };
  }
  if (caps.zoom && caps.zoom.max > caps.zoom.min) {
    any = true; $("zoomWrap").hidden = false;
    const z = $("zoom");
    z.min = caps.zoom.min; z.max = Math.min(caps.zoom.max, 4); z.step = caps.zoom.step || 0.1;
    z.value = Math.min(Math.max(1.5, caps.zoom.min), z.max);
    const apply = () => track.applyConstraints({ advanced: [{ zoom: Number(z.value) }] }).catch(() => {});
    z.oninput = apply; apply();
  }
  $("viewerTools").hidden = !any;
}

let frameNo = 0;
async function loop() {
  if (!scanning) return;
  const video = $("video");
  if (video.readyState >= 2 && video.videoWidth) {
    const vw = video.videoWidth, vh = video.videoHeight;
    // 번갈아 가며 가운데 확대 영역과 전체 화면을 본다 (작은 QR + 멀리 있는 QR 모두)
    const crop = frameNo++ % 2 === 0 ? 0.6 : 1;
    const side = Math.floor(Math.min(vw, vh) * crop);
    const sx = Math.floor((vw - side) / 2), sy = Math.floor((vh - side) / 2);
    const size = Math.min(side, 1000);
    const c = $("canvas"); c.width = size; c.height = size;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(video, sx, sy, side, side, 0, 0, size, size);
    try {
      const res = await Z.readBarcodes(ctx.getImageData(0, 0, size, size), READ_OPTS);
      const hit = pickDhQr(res);
      if (hit) {
        navigator.vibrate?.(60);
        stopCamera();
        return handleQr(hit);
      }
      if (res.length && !hit) $("viewerMsg").textContent = "동행복권 QR이 아니에요";
    } catch (e) { console.warn(e); }
    if (Date.now() - startedAt > 6000) {
      $("hint").textContent = "잘 안 읽히나요? 사진 찍어서 확인을 눌러보세요. 초점이 더 잘 맞아요.";
      highlightPhoto();
    }
  }
  scanTimer = setTimeout(loop, 120);
}

function highlightPhoto() { $("photoBtn").classList.add("pulse"); }

// ---------------------------------------------------------------- 사진 모드
async function decodePhoto(file) {
  if (!file) return;
  $("hint").textContent = "사진에서 QR 찾는 중…";
  try {
    let res = await Z.readBarcodes(file, READ_OPTS);
    let hit = pickDhQr(res);
    if (!hit) {
      // 큰 사진은 줄여서 한 번 더
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = $("canvas"); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      res = await Z.readBarcodes(ctx.getImageData(0, 0, c.width, c.height), READ_OPTS);
      hit = pickDhQr(res);
    }
    if (hit) return handleQr(hit);
    $("hint").textContent = "사진에서 동행복권 QR을 찾지 못했어요. QR이 크게 나오도록 다시 찍어주세요.";
  } catch (e) {
    console.error(e);
    $("hint").textContent = "사진을 읽지 못했어요. 다시 시도해 주세요.";
  } finally {
    $("photoInput").value = "";
  }
}

// ---------------------------------------------------------------- 판정 + 표시
async function handleQr(text, { save = true } = {}) {
  const ticket = L.parseTicket(text);
  if (ticket.error) return showError(ticket.error);
  await dataReady;
  if (save) addHistory(text, ticket);
  render(ticket);
}

function showError(msg) {
  $("result").innerHTML = `<div class="card"><p class="big">😕</p><p>${esc(msg)}</p></div>`;
  showResult();
}

function showResult() {
  $("scanView").hidden = true;
  $("resultView").hidden = false;
  window.scrollTo({ top: 0, behavior: "smooth" });
  renderHistory();
}

function backToScan() {
  $("resultView").hidden = true;
  $("scanView").hidden = false;
  $("hint").textContent = "QR이 화면 가운데 네모 안에 들어오게, 15~20cm 거리에서 비춰주세요.";
  history.replaceState(null, "", location.pathname);
}

function render(ticket) {
  const db = ticket.type === "lotto" ? data.lotto : data.pension;
  const rec = db?.rounds?.[String(ticket.round)];
  const date = rec?.date || L.drawDate(ticket.type, ticket.round);
  const title = ticket.type === "lotto" ? "로또 6/45" : "연금복권720+";
  let body = "";

  if (!rec) {
    const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    const reason = date >= today || ticket.round > (db?.latest_round || 0)
      ? `아직 추첨 전이거나 결과가 집계 중이에요. 추첨일: ${date}`
      : `${ticket.round}회는 보관 범위(최근 60회) 밖이에요. 지급기한(1년)이 지났을 수 있어요.`;
    body = `<p class="state">${esc(reason)}</p>` + (ticket.type === "lotto" ? lottoGamesOnly(ticket) : pensionOnly(ticket));
  } else if (ticket.type === "lotto") {
    body = renderLotto(ticket, rec);
  } else {
    body = renderPension(ticket, rec);
  }

  const st = L.statusText(rec);
  $("result").innerHTML = `
    <div class="card">
      <div class="card-head"><b>${title}</b> <span>${ticket.round}회 · ${date}</span></div>
      ${body}
      ${rec ? `<p class="verify ${st.level}">${st.level === "ok" ? "✓" : "!"} ${esc(st.text)}</p>` : ""}
    </div>`;
  showResult();
}

function ball(n, cls = "") {
  const c = n <= 10 ? "y" : n <= 20 ? "b" : n <= 30 ? "r" : n <= 40 ? "g" : "e";
  return `<span class="ball ${c} ${cls}">${n}</span>`;
}

function renderLotto(ticket, rec) {
  const j = L.judgeLotto(ticket, rec);
  const win = `<div class="draw">${rec.numbers.map((n) => ball(n)).join("")}<span class="plus">+</span>${ball(rec.bonus, "bonus")}</div>`;
  const rows = j.games.map((g) => {
    const set = new Set(rec.numbers);
    const nums = g.numbers.map((n) => ball(n, set.has(n) ? "hit" : n === rec.bonus && g.rank === 2 ? "hit bonus" : "dim")).join("");
    const res = g.rank
      ? `<b class="win">${g.rank}등</b> ${L.won(g.prize)}${g.prize > 2_000_000 ? `<small>세후 약 ${L.won(g.afterTax)}</small>` : ""}`
      : `<span class="muted">낙첨 (${g.matched.length}개 일치)</span>`;
    return `<li><span class="lbl">${g.label}<small>${g.kind}</small></span><span class="nums">${nums}</span><span class="res">${res}</span></li>`;
  }).join("");
  const head = j.best
    ? `<p class="headline win">🎉 당첨! 총 ${L.won(j.total)}</p>`
    : `<p class="headline">아쉽지만 낙첨이에요</p>`;
  return `${head}<p class="label">당첨번호</p>${win}<ul class="games">${rows}</ul>${j.best ? claimGuide(j.best) : ""}`;
}

function renderPension(ticket, rec) {
  const j = L.judgePension(ticket, rec, data.pension.prize_table);
  const digits = (s) => s.split("").map((d) => `<span class="digit">${d}</span>`).join("");
  const win = `<div class="pdraw"><span class="grp">${rec.group}조</span>${digits(rec.number)}</div>
    <div class="pdraw small"><span class="grp">보너스 각조</span>${digits(rec.bonus || "------")}</div>`;
  const rows = j.tickets.map((t) => {
    const mine = t.number.split("").map((d, i) => {
      const tail = 6 - i;
      const hit = t.number.slice(-tail) === rec.number.slice(-tail);
      return `<span class="digit ${hit ? "hit" : "dim"}">${d}</span>`;
    }).join("");
    const res = t.ranks.length
      ? t.prizes.map((p) => `<b class="win">${p.label}</b> ${esc(p.amount_text)}`).join("<br>")
      : `<span class="muted">낙첨</span>`;
    return `<li><span class="lbl">${t.group}조</span><span class="nums">${mine}</span><span class="res">${res}</span></li>`;
  }).join("");
  const head = j.best ? `<p class="headline win">🎉 당첨!</p>` : `<p class="headline">아쉽지만 낙첨이에요</p>`;
  const annuity = j.annuity.length
    ? `<p class="note">연금형 당첨금은 매월 지급되며 세후 약 ${L.won(j.annuity[0].monthly * 0.78)}/월이에요.</p>` : "";
  return `${head}<p class="label">당첨번호</p>${win}<ul class="games">${rows}</ul>${annuity}${j.best ? pensionClaim(j.tickets) : ""}`;
}

function pensionClaim(tickets) {
  const ranks = tickets.flatMap((t) => t.ranks);
  const where = ranks.some((r) => r === "1" || r === "2" || r === "bonus") ? "동행복권 본사 (신분증 지참)"
    : ranks.includes("3") ? "NH농협은행 지점"
    : "가까운 복권 판매점";
  return `<p class="note">수령처: ${where} · 지급기한은 추첨일로부터 1년이에요. 용지를 잘 보관하세요.</p>`;
}

function lottoGamesOnly(ticket) {
  return `<ul class="games">${ticket.games.map((g) => `<li><span class="lbl">${g.label}<small>${g.kind}</small></span><span class="nums">${g.numbers.map((n) => ball(n)).join("")}</span></li>`).join("")}</ul>`;
}
function pensionOnly(ticket) {
  return `<ul class="games">${ticket.tickets.map((t) => `<li><span class="lbl">${t.group}조</span><span class="nums">${t.number.split("").map((d) => `<span class="digit">${d}</span>`).join("")}</span></li>`).join("")}</ul>`;
}

function claimGuide(best) {
  const where = best === 1 ? "NH농협은행 본점"
    : best <= 3 ? "NH농협은행 지점"
    : "가까운 복권 판매점 (고액은 농협)";
  return `<p class="note">수령처: ${where} · 지급기한은 추첨일로부터 1년이에요. 용지를 잘 보관하세요.</p>`;
}

// ---------------------------------------------------------------- 기록
function getHistory() { try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch (_) { return []; } }
function addHistory(text, ticket) {
  const h = getHistory().filter((x) => x.text !== text);
  h.unshift({ text, type: ticket.type, round: ticket.round, at: Date.now() });
  localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(0, 30)));
}
function renderHistory() {
  const h = getHistory();
  $("historyEmpty").hidden = h.length > 0;
  $("history").innerHTML = h.map((x, i) => {
    const t = L.parseTicket(x.text);
    let tag = "";
    if (!t.error) {
      const db = t.type === "lotto" ? data.lotto : data.pension;
      const rec = db?.rounds?.[String(t.round)];
      if (!rec) tag = `<span class="tag">결과 대기</span>`;
      else if (t.type === "lotto") { const j = L.judgeLotto(t, rec); tag = j.best ? `<span class="tag win">${j.best}등</span>` : `<span class="tag">낙첨</span>`; }
      else { const j = L.judgePension(t, rec, db.prize_table); tag = j.best ? `<span class="tag win">당첨</span>` : `<span class="tag">낙첨</span>`; }
    }
    const name = x.type === "lotto" ? "로또" : "연금복권";
    const when = new Date(x.at).toLocaleDateString("ko-KR", { month: "short", day: "numeric" });
    return `<li data-i="${i}"><span>${name} ${x.round}회</span><span class="muted small">${when}</span>${tag}<button class="x" data-del="${i}" aria-label="삭제">×</button></li>`;
  }).join("");
}
$("history").addEventListener("click", (e) => {
  const del = e.target.closest("[data-del]");
  if (del) {
    const h = getHistory(); h.splice(Number(del.dataset.del), 1);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(h)); renderHistory(); return;
  }
  const li = e.target.closest("li[data-i]");
  if (li) handleQr(getHistory()[Number(li.dataset.i)].text, { save: false });
});

// ---------------------------------------------------------------- 수동 입력
$("qrTextBtn").onclick = () => handleQr($("qrText").value);
$("mLottoBtn").onclick = () => {
  const r = parseInt($("mRound").value, 10);
  const nums = ($("mNums").value.match(/\d+/g) || []).map(Number);
  if (!r || nums.length !== 6) return alertHint("회차와 번호 6개를 입력해 주세요.");
  const v = String(r).padStart(4, "0") + "m" + nums.map((n) => String(n).padStart(2, "0")).join("");
  handleQr(v);
};
$("mPensionBtn").onclick = () => {
  const r = parseInt($("pRound").value, 10), g = parseInt($("pGroup").value, 10), n = $("pNum").value.trim();
  if (!r || !g || !/^\d{6}$/.test(n)) return alertHint("회차, 조, 번호 6자리를 입력해 주세요.");
  handleQr(`pd12${String(r).padStart(4, "0")}${g}s${n}`);
};
function alertHint(msg) { $("hint").textContent = msg; $("hint").scrollIntoView({ behavior: "smooth", block: "center" }); }

function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

// ---------------------------------------------------------------- 시작
$("camBtn").onclick = startCamera;
$("photoInput").onchange = (e) => decodePhoto(e.target.files[0]);
$("againBtn").onclick = () => { backToScan(); startCamera(); };
$("shortcutUrl").textContent = BASE + "?qr=";
document.addEventListener("visibilitychange", () => { if (document.hidden && stream) stopCamera(); });

// 단축어나 링크로 넘어온 QR: ?qr=<QR 전체> 또는 ?v=<v 값>
const params = new URLSearchParams(location.search);
const incoming = params.get("qr") || (params.get("v") ? `?v=${params.get("v")}` : null);
dataReady.then(() => {
  renderHistory();
  if (incoming) handleQr(incoming);
});
