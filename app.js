/* Game Review: board, engine pool, coach, sounds, settings. Plain script, no build step. */
{
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const L = Core.LABELS, NAMES = Core.NAMES;
const FILES = "abcdefgh";
const BAD = ["inaccuracy", "mistake", "miss", "blunder"];
const ENGINE = "stockfish-19-lite-single.js", FALLBACK = "stockfish.js";

// ---------- settings (saved only in this browser) ----------
const BOARDS = {
  wood: ["#ecd7b4", "#b3865d", "Wood"], green: ["#e8ecd6", "#6f9757", "Green"],
  blue: ["#dfe6ec", "#7f9bb3", "Blue"], slate: ["#d9dce1", "#8a919c", "Slate"]
};
const AVA_BG = ["#2f6bff", "#e2633a", "#26a17b", "#7a5af5"];
const AVA_PC = ["wn", "wq", "wk", "wr"];
const DEF = { name: "Coach", ava: 0, avatar: "", voice: "", rate: 1.05, vol: 1, auto: true, arrows: true, sound: true, pieces: "staunty", board: "wood", depth: 16, me: "" };
let S = { ...DEF };
try { Object.assign(S, JSON.parse(localStorage.getItem("gr2") || "{}")); } catch (e) {}
const save = () => { try { localStorage.setItem("gr2", JSON.stringify(S)); } catch (e) {} };

// ---------- state ----------
let game = null, an = [], rv = [], ply = 0, flipped = false, focus = null, done = false, gen = 0;
let explore = null;         // { base, fens:[...], moves:[...], infos:[...] }
let sel = null;             // selected square for tap-to-move
let showBest = false;

// ---------- pieces & board look ----------
const pieceCss = document.createElement("style");
document.head.appendChild(pieceCss);
function applyLook() {
  const set = PIECE_SETS.sets[S.pieces] || PIECE_SETS.sets.staunty;
  pieceCss.textContent = Object.keys(set).map(k => `.pc.${k}{background-image:url("${set[k]}")}`).join("\n");
  const b = BOARDS[S.board] || BOARDS.wood;
  document.documentElement.style.setProperty("--sqL", b[0]);
  document.documentElement.style.setProperty("--sqD", b[1]);
  $("brandIco").style.backgroundImage = `url("${set.wn}")`;
  drawCoachHead();
}
function avatarStyle(el) {
  if (S.ava === -1 && S.avatar) { el.style.background = `center/cover url("${S.avatar}")`; return; }
  const i = Math.max(0, S.ava) % 4, set = PIECE_SETS.sets[S.pieces] || PIECE_SETS.sets.staunty;
  el.style.background = `${AVA_BG[i]} center/78% no-repeat url("${set[AVA_PC[i]]}")`;
}

// ---------- sounds ----------
let ac = null;
let master = null;
function actx() {
  if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); master = ac.createGain(); master.gain.value = S.vol; master.connect(ac.destination); } catch (e) { ac = null; } }
  return ac;
}
function knock(t0, { f = 1800, q = 1.4, g = .55, body = 150, dur = .05 } = {}) {
  const a = actx(); if (!a) return;
  const len = Math.floor(a.sampleRate * dur), buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
  const src = a.createBufferSource(); src.buffer = buf;
  const bp = a.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = f; bp.Q.value = q;
  const gn = a.createGain(); gn.gain.value = g;
  src.connect(bp).connect(gn).connect(master); src.start(t0);
  const o = a.createOscillator(), og = a.createGain();
  o.frequency.setValueAtTime(body, t0); o.frequency.exponentialRampToValueAtTime(body * .6, t0 + .09);
  og.gain.setValueAtTime(g * .7, t0); og.gain.exponentialRampToValueAtTime(.001, t0 + .1);
  o.connect(og).connect(master); o.start(t0); o.stop(t0 + .12);
}
function ping(t0, f, g = .12, dur = .18) {
  const a = actx(); if (!a) return;
  const o = a.createOscillator(), og = a.createGain(); o.type = "sine"; o.frequency.value = f;
  og.gain.setValueAtTime(0, t0); og.gain.linearRampToValueAtTime(g, t0 + .01); og.gain.exponentialRampToValueAtTime(.001, t0 + dur);
  o.connect(og).connect(master); o.start(t0); o.stop(t0 + dur + .02);
}
function sound(m, end) {
  if (!S.sound || !m) return;
  const a = actx(); if (!a) return;
  if (a.state === "suspended") a.resume();
  const t = a.currentTime + .005;
  if (m.flags.includes("k") || m.flags.includes("q")) { knock(t); knock(t + .09, { f: 1500 }); }
  else if (m.captured) { knock(t, { f: 2400, g: .75, body: 190, dur: .06 }); knock(t + .03, { f: 1200, g: .35 }); }
  else knock(t);
  if (m.san.includes("+") || m.san.includes("#")) ping(t + .06, 880, .09);
  if (end) { ping(t + .15, 523, .1, .4); ping(t + .25, 659, .1, .4); ping(t + .35, 784, .1, .6); }
  try { navigator.vibrate && navigator.vibrate(8); } catch (e) {}
}

// ---------- voice ----------
let tts = null;
function voices() {
  const vs = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
  const rank = v => (/natural|neural/i.test(v.name) ? 50 : 0) + (/online/i.test(v.name) ? 20 : 0) + (/google/i.test(v.name) ? 15 : 0) + (/^en[-_]us/i.test(v.lang) ? 6 : 0) + (v.localService === false ? 4 : 0);
  return vs.filter(v => /^en/i.test(v.lang)).sort((a, b) => rank(b) - rank(a));
}
function fillVoices() {
  const opts = [];
  if (tts) ["buttery", "airy", "glassy", "rounded"].forEach(v => opts.push([`tts:${v}`, "Claude " + v]));
  voices().forEach((v, i) => opts.push([`web:${v.name}`, v.name + (i === 0 && !tts ? " (best)" : "")]));
  if (!opts.length) opts.push(["", "Device default"]);
  $("voice").innerHTML = opts.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("");
  if (!opts.some(o => o[0] === S.voice)) S.voice = opts[0][0];
  $("voice").value = S.voice;
}
if (window.speechSynthesis) speechSynthesis.onvoiceschanged = fillVoices;
(async () => { try { tts = window.claude && await window.claude.use("tts"); } catch (e) { tts = null; } if (tts) fillVoices(); })();
function speak(text) {
  stopSpeech();
  $("bSpeak").classList.add("on");
  const off = () => $("bSpeak").classList.remove("on");
  if (S.voice.startsWith("tts:") && tts) { tts.speak(text, { voice: S.voice.slice(4), rate: S.rate }).catch(() => {}).finally(off); return; }
  if (!window.speechSynthesis) return off();
  const u = new SpeechSynthesisUtterance(text);
  const v = voices().find(x => "web:" + x.name === S.voice) || voices()[0];
  if (v) u.voice = v;
  u.rate = S.rate; u.volume = S.vol; u.onend = off; u.onerror = off;
  speechSynthesis.speak(u);
}
function stopSpeech() { try { tts && tts.stop(); } catch (e) {} try { window.speechSynthesis && speechSynthesis.cancel(); } catch (e) {} $("bSpeak").classList.remove("on"); }

// ---------- engine pool ----------
const cache = new Map();
let pool = null;
function makePool(url, n) {
  const slots = [], queue = [];
  let failed = false;
  const ready = [];
  for (let k = 0; k < n; k++) {
    let w;
    try { w = new Worker(url); } catch (e) { failed = true; break; }
    const ls = [];
    w.onmessage = e => ls.forEach(f => f(e.data));
    const eng = Core.makeEngine(c => w.postMessage(c), f => ls.push(f));
    const slot = { w, eng, busy: true };
    slots.push(slot);
    ready.push(eng.init().then(() => { slot.busy = false; pump(); }));
  }
  function pump() {
    for (const s of slots) {
      if (s.busy || !queue.length) continue;
      const job = queue.shift();
      s.busy = true;
      s.eng.analyse(job.fen, job.depth, job.depth >= 20 ? 6000 : 3000).then(lines => { s.busy = false; job.resolve(lines); pump(); });
    }
  }
  const whenReady = failed ? Promise.reject(new Error("no worker")) : Promise.race([
    Promise.any(ready),
    new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 15000))
  ]);
  return {
    whenReady,
    run(fen, depth, urgent) { return new Promise(resolve => { const j = { fen, depth, resolve }; urgent ? queue.unshift(j) : queue.push(j); pump(); }); },
    clear() { queue.length = 0; },
    kill() { slots.forEach(s => s.w.terminate()); }
  };
}
async function getPool() {
  if (pool) return pool;
  const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  let p = makePool(ENGINE, n);
  try { await p.whenReady; }
  catch (e) {
    p.kill();
    p = makePool(FALLBACK, 1);
    await p.whenReady; // throws if neither engine works
  }
  pool = p;
  return pool;
}
async function evalFen(fen, depth, urgent) {
  const key = depth + "|" + fen;
  if (cache.has(key)) return cache.get(key);
  const p = await getPool();
  const res = Core.positionResult(Chess, fen, Core.needsEngine(Chess, fen) ? await p.run(fen, depth, urgent) : null);
  cache.set(key, res);
  return res;
}

// ---------- analysis of a whole game ----------
let raf = 0;
async function analyse() {
  const my = ++gen;
  done = false;
  const depth = S.depth;
  an = new Array(game.fens.length);
  try { const p = await getPool(); p.clear(); }
  catch (e) { progress(0, 1, "The engine couldn't start in this browser. Try reloading, or a different browser."); return; }
  let count = 0;
  game.fens.forEach((fen, i) => {
    evalFen(fen, depth).then(res => {
      if (my !== gen) return;
      an[i] = res; count++;
      progress(count, game.fens.length);
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (my === gen) refreshReview(); });
    });
  });
}
function refreshReview() {
  let k = 0; while (k < an.length && an[k]) k++;
  const wasLen = rv.length;
  rv = Core.review(Chess, game, an.slice(0, k), focus);
  if (k === game.fens.length && !done) { done = true; drawSummary(); if (ply === 0 && !explore) drawCoach(false); }
  drawMoves(); drawGraph(); drawBars();
  if (!explore && ply > wasLen && ply <= rv.length) { drawBoard(); drawCoach(false); }
  if (!explore && ply === 0) drawCoach(false);
  drawEval();
}
function progress(a, n, msg) {
  const on = msg || a < n;
  $("prog").style.display = on ? "block" : "none";
  $("progFill").style.width = Math.round(a / n * 100) + "%";
  $("progTxt").textContent = msg || `Analyzing… ${Math.round(a / n * 100)}%. You can start stepping through.`;
}

// ---------- board drawing ----------
function curFen() { return explore ? explore.fens[explore.fens.length - 1] : game ? game.fens[ply] : Core.START; }
function curMove() { return explore ? explore.moves[explore.moves.length - 1] : game && ply > 0 ? game.moves[ply - 1] : null; }
function curInfo() { return explore ? explore.infos[explore.infos.length - 1] : game && ply > 0 ? rv[ply - 1] : null; }
function xy(sq) { const f = FILES.indexOf(sq[0]), r = +sq[1] - 1; return flipped ? [7 - f, r] : [f, 7 - r]; }
function at(sq) { const [x, y] = xy(sq); return `left:${x * 12.5}%;top:${y * 12.5}%`; }
function sqAt(px, py) {
  const r = $("board").getBoundingClientRect();
  const x = Math.floor((px - r.left) / r.width * 8), y = Math.floor((py - r.top) / r.height * 8);
  if (x < 0 || x > 7 || y < 0 || y > 7) return null;
  return flipped ? FILES[7 - x] + (y + 1) : FILES[x] + (8 - y);
}
function parseFen(fen) {
  const b = {};
  fen.split(" ")[0].split("/").forEach((row, ri) => { let f = 0; for (const ch of row) { if (/\d/.test(ch)) f += +ch; else { b[FILES[f] + (8 - ri)] = (ch === ch.toUpperCase() ? "w" : "b") + ch.toLowerCase(); f++; } } });
  return b;
}
function drawCoords() {
  let h = "";
  for (let i = 0; i < 8; i++) {
    const rank = flipped ? i + 1 : 8 - i, file = flipped ? FILES[7 - i] : FILES[i];
    const lightR = (i % 2 === 0), lightF = (i % 2 === 1);
    h += `<div class="co r" style="left:0;top:${i * 12.5}%;color:${lightR ? "var(--sqD)" : "var(--sqL)"}">${rank}</div>`;
    h += `<div class="co f" style="left:${i * 12.5}%;top:87.5%;color:${lightF ? "var(--sqD)" : "var(--sqL)"}">${file}</div>`;
  }
  $("lyCo").innerHTML = h;
}
function drawBoard(anim) {
  const fen = curFen(), b = parseFen(fen), m = curMove(), info = curInfo();
  const c = new Chess(fen);
  // highlights
  let h = "";
  if (m) h += `<div class="hl" style="${at(m.from)}"></div><div class="hl" style="${at(m.to)}"></div>`;
  if (c.in_check()) { const k = Object.keys(b).find(s => b[s] === c.turn() + "k"); if (k) h += `<div class="chk" style="${at(k)}"></div>`; }
  if (sel) {
    h += `<div class="sel" style="${at(sel)}"></div>`;
    for (const mv of c.moves({ square: sel, verbose: true })) h += `<div class="${mv.captured ? "ringm" : "dotm"}" style="${at(mv.to)}"></div>`;
  }
  $("lyHl").innerHTML = h;
  // pieces
  $("lyPc").innerHTML = Object.keys(b).map(s => `<div class="pc ${b[s]}" data-sq="${s}" style="${at(s)}"></div>`).join("");
  // badge
  $("lyBd").innerHTML = info && m ? `<div class="bdg" style="${at(m.to)}"><span class="badge" style="background:${L[info.cls].c}">${L[info.cls].sym}</span></div>` : "";
  // arrows
  // green: what was better than the move just played. blue: the best move from here.
  let ar = "";
  if (S.arrows && info && info.best && BAD.concat(["good"]).includes(info.cls)) ar += arrow(info.best.from, info.best.to, "g");
  if (showBest) {
    const e = explore ? cache.get(S.depth + "|" + fen) : game ? an[ply] : null;
    const bm = e && e.lines[0] && e.lines[0].pv[0];
    if (bm) ar += arrow(bm.slice(0, 2), bm.slice(2, 4), "b");
  }
  $("lyAr").innerHTML = ar ? `<defs><marker id="ahg" markerWidth="3" markerHeight="3" refX="1.5" refY="1.5" orient="auto"><path d="M0,0 L3,1.5 L0,3z" fill="#3aa55d"/></marker><marker id="ahb" markerWidth="3" markerHeight="3" refX="1.5" refY="1.5" orient="auto"><path d="M0,0 L3,1.5 L0,3z" fill="#2f6bff"/></marker></defs>` + ar : "";
  // slide animation
  if (anim) for (const [from, to] of anim) {
    const el = $("lyPc").querySelector(`[data-sq="${to}"]`); if (!el) continue;
    const [x1, y1] = xy(from), [x2, y2] = xy(to);
    el.style.transition = "none";
    el.style.transform = `translate(${(x1 - x2) * 100}%,${(y1 - y2) * 100}%)`;
    el.getBoundingClientRect();
    el.style.transition = "transform .18s cubic-bezier(.2,.8,.2,1)";
    el.style.transform = "";
  }
  drawEval();
}
function arrow(a, b, col) {
  const [x1, y1] = xy(a), [x2, y2] = xy(b);
  const cx1 = x1 + .5, cy1 = y1 + .5, cx2 = x2 + .5, cy2 = y2 + .5, len = Math.hypot(cx2 - cx1, cy2 - cy1);
  const ex = cx2 - (cx2 - cx1) / len * .32, ey = cy2 - (cy2 - cy1) / len * .32;
  return `<line x1="${cx1}" y1="${cy1}" x2="${ex}" y2="${ey}" stroke="${col === "g" ? "#3aa55d" : "#2f6bff"}" stroke-opacity=".9" stroke-width=".17" stroke-linecap="round" marker-end="url(#ah${col})"/>`;
}
function animFor(m, backwards) {
  if (!m) return null;
  const a = backwards ? [[m.to, m.from]] : [[m.from, m.to]];
  const r = m.color === "w" ? "1" : "8";
  if (m.flags.includes("k")) a.push(backwards ? ["f" + r, "h" + r] : ["h" + r, "f" + r]);
  if (m.flags.includes("q")) a.push(backwards ? ["d" + r, "a" + r] : ["a" + r, "d" + r]);
  return a;
}
function drawEval() {
  const fen = curFen();
  let e = null;
  if (explore) { const key = S.depth + "|" + fen; e = cache.get(key) || null; }
  else if (game) e = an[ply] || null;
  let wp = 50, txt = "";
  if (e) {
    const stm = fen.split(" ")[1];
    const cpW = stm === "w" ? e.cp : -e.cp;
    wp = Core.winPct(cpW);
    const mateW = e.mate == null ? null : (stm === "w" ? e.mate : -e.mate);
    txt = e.terminal === "mate" ? "#" : mateW ? "M" + Math.abs(mateW) : (Math.abs(cpW) / 100).toFixed(1);
  }
  const fill = $("evFill");
  fill.style.height = wp + "%";
  fill.style.top = flipped ? "0" : "auto"; fill.style.bottom = flipped ? "auto" : "0";
  const t = $("evTxt"), whiteAhead = wp >= 50;
  t.textContent = txt; t.style.color = whiteAhead ? "#222" : "#eee";
  const atBottom = whiteAhead !== flipped;
  t.style.bottom = atBottom ? "3px" : "auto"; t.style.top = atBottom ? "auto" : "3px";
}
function drawBars() {
  const h = game ? game.headers : {};
  const s = done ? Core.summary(rv) : null;
  const bar = c => {
    const name = c === "w" ? h.White || "White" : h.Black || "Black", elo = c === "w" ? h.WhiteElo : h.BlackElo;
    const you = focus === c ? " (you)" : "";
    return `<span class="dot" style="background:${c === "w" ? "#f4f4f2" : "#2b2e33"}"></span><span>${esc(name)}${you}</span>${elo ? `<span class="rt">${esc(elo)}</span>` : ""}${s ? `<span class="acc">${s[c].acc.toFixed(1)}% accuracy</span>` : ""}`;
  };
  $("pTop").innerHTML = bar(flipped ? "w" : "b");
  $("pBot").innerHTML = bar(flipped ? "b" : "w");
}

// ---------- coach panel ----------
function drawCoachHead() { avatarStyle($("ava")); $("cname").textContent = S.name || "Coach"; }
function moveLabel(i, m) { m = m || game.moves[i]; return `${Math.floor(i / 2) + 1}${m.color === "w" ? "." : "…"} ${m.san}`; }
function coachText() {
  if (explore) {
    const info = curInfo();
    if (!explore.moves.length) return "";
    return info ? info.text : "Thinking about that move…";
  }
  if (!game) return `Hi, I'm ${S.name || "your coach"}. Paste a game link above, or pick one of your recent games, and I'll go through it move by move. You can also move the pieces to try ideas.`;
  if (ply === 0) {
    if (!done) return "I'm analyzing the game now. Press next whenever you want, I'll keep up.";
    const s = Core.summary(rv);
    if (focus) {
      const me = s[focus], n = k => me.counts[k] || 0;
      const worst = ["blunder", "mistake", "miss"].reduce((a, k) => a + n(k), 0);
      const bits = [];
      if (n("brilliant") + n("great")) bits.push(`You found ${n("brilliant") + n("great")} great move${n("brilliant") + n("great") > 1 ? "s" : ""}.`);
      bits.push(worst ? `There ${worst === 1 ? "was one big moment" : `were ${worst} big moments`} where things went wrong. Tap "Next mistake" to go straight there.` : "No big mistakes. Clean game.");
      return `Done. Your accuracy was ${Math.round(me.acc)} percent. ` + bits.join(" ");
    }
    return `Done. White played at ${Math.round(s.w.acc)} percent accuracy and Black at ${Math.round(s.b.acc)}. Press next to walk through it.`;
  }
  const r = rv[ply - 1];
  return r ? r.text : "Still analyzing this move. One moment.";
}
function drawCoach(doSpeak) {
  drawCoachHead();
  const info = curInfo();
  let meta = "";
  if (explore && explore.moves.length) meta = `Your idea · ${esc(explore.moves.map(m => m.san).join(" "))}`;
  else if (game && ply > 0) meta = esc(moveLabel(ply - 1));
  if (info) meta += ` <span class="pill"><span class="badge" style="background:${L[info.cls].c}">${L[info.cls].sym}</span>${L[info.cls].t}</span>`;
  $("cmeta").innerHTML = meta;
  const t = coachText();
  $("say").textContent = t;
  $("xbar").classList.toggle("on", !!explore);
  if (doSpeak && S.auto && t) speak(t);
}

// ---------- move list ----------
function drawMoves() {
  if (!game) { $("moves").innerHTML = `<p class="muted" style="margin:6px">Moves show up here.</p>`; return; }
  let h = "<table>";
  for (let i = 0; i < game.moves.length; i += 2) {
    h += `<tr><td class="n">${i / 2 + 1}</td>`;
    for (const j of [i, i + 1]) {
      if (j >= game.moves.length) { h += "<td></td>"; continue; }
      const r = rv[j];
      const bd = r ? `<span class="badge" style="background:${L[r.cls].c}">${L[r.cls].sym}</span>` : `<span class="ph"></span>`;
      h += `<td><button type="button" class="mv${!explore && ply === j + 1 ? " cur" : ""}" data-p="${j + 1}">${bd}${esc(game.moves[j].san)}</button></td>`;
    }
    h += "</tr>";
  }
  $("moves").innerHTML = h + "</table>";
  const cur = $("moves").querySelector(".cur");
  if (cur) { const box = $("moves"), top = cur.offsetTop - box.clientHeight / 2 + 18; box.scrollTo({ top: Math.max(0, top) }); }
}

// ---------- navigation ----------
function go(p, opts = {}) {
  if (!game) return;
  p = Math.max(0, Math.min(game.moves.length, p));
  const leaving = !!explore;
  if (p === ply && !leaving) return;
  let anim = null;
  if (!leaving && p === ply + 1) anim = animFor(game.moves[ply]);
  else if (!leaving && p === ply - 1) anim = animFor(game.moves[p], true);
  const forward = !leaving && p === ply + 1;
  explore = null; sel = null; showBest = false;
  ply = p;
  stopSpeech();
  drawBoard(anim); drawCoach(!opts.quiet); drawMoves(); drawGraph(); setBestBtn();
  if (forward) sound(game.moves[ply - 1], ply === game.moves.length && /#/.test(game.moves[ply - 1].san));
  else if (anim) sound(game.moves[ply], false);
}
function back() {
  if (explore) {
    if (explore.moves.length <= 1) { $("bBack").click(); return; }
    const m = explore.moves.pop(); explore.fens.pop(); explore.infos.pop();
    sel = null; drawBoard(animFor(m, true)); drawCoach(false); sound(m);
    return;
  }
  go(ply - 1);
}
function setBestBtn() { $("bBestLine").textContent = showBest ? "Hide best move" : "Best move here"; }
$("bStart").onclick = () => go(0);
$("bPrev").onclick = back;
$("bNext").onclick = () => explore ? go(explore.base + (game ? 1 : 0)) : go(ply + 1);
$("bEnd").onclick = () => game && go(game.moves.length);
$("bFlip").onclick = () => { flipped = !flipped; drawCoords(); drawBoard(); drawBars(); };
$("bSpeak").onclick = () => { const t = coachText(); if ($("bSpeak").classList.contains("on")) stopSpeech(); else if (t) speak(t); };
$("bBack").onclick = () => { if (!game) { explore = null; sel = null; drawBoard(); drawCoach(false); return; } const b = explore.base; explore = null; ply = -1; go(b, { quiet: true }); };
$("bBestLine").onclick = async () => {
  showBest = !showBest; setBestBtn(); drawBoard();
  if (showBest && (explore || !game) && !cache.get(S.depth + "|" + curFen())) { const f = curFen(); await evalFen(f, S.depth, true).catch(() => {}); if (curFen() === f) { drawBoard(); } }
};
$("bMistake").onclick = () => {
  if (!game) return;
  const who = focus || null;
  const hit = r => (!who || r.color === who) && ["mistake", "blunder", "miss"].includes(r.cls);
  for (let i = ply; i < rv.length; i++) if (hit(rv[i])) return go(i + 1);
  for (let i = 0; i < Math.min(ply, rv.length); i++) if (hit(rv[i])) return go(i + 1);
  $("say").textContent = done ? "No mistakes, misses or blunders in this game." : "None found yet. Still analyzing.";
};
$("moves").addEventListener("click", e => { const b = e.target.closest("[data-p]"); if (b) go(+b.dataset.p); });
document.addEventListener("keydown", e => {
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || $("drawer").classList.contains("on")) { if (e.key === "Escape") closeDrawer(); return; }
  if (e.key === "ArrowRight") { e.preventDefault(); $("bNext").click(); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); back(); }
  else if (e.key === "f") $("bFlip").click();
  else if (e.key === "Escape" && explore) $("bBack").click();
});

// ---------- try your own moves ----------
async function userMove(from, to) {
  const fen = curFen();
  const c = new Chess(fen);
  const mv = c.move({ from, to, promotion: "q" });
  if (!mv) return false;
  stopSpeech(); showBest = false; setBestBtn();
  if (!explore) explore = { base: game ? ply : 0, fens: [fen], moves: [], infos: [] };
  explore.fens.push(c.fen()); explore.moves.push(mv); explore.infos.push(null);
  const idx = explore.moves.length - 1, token = explore;
  sel = null;
  drawBoard(); drawCoach(false); drawMoves();
  sound(mv, c.in_checkmate());
  try {
    const before = !idx && game && an[ply] ? an[ply] : await evalFen(fen, S.depth, true);
    const after = await evalFen(c.fen(), S.depth, true);
    if (explore !== token) return true;
    const i = (game ? ply : 0) + idx;
    explore.infos[idx] = Core.classify(Chess, { fenBefore: fen, fenAfter: c.fen(), move: mv, before, after, i, focus, prevMove: idx ? explore.moves[idx - 1] : game && ply ? game.moves[ply - 1] : null });
    if (explore === token && explore.infos.length - 1 === idx) { drawBoard(); drawCoach(true); }
  } catch (e) { if (explore === token) $("say").textContent = "The engine isn't available right now."; }
  return true;
}
// drag and tap
let drag = null;
$("board").addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
  const sq = sqAt(e.clientX, e.clientY); if (!sq) return;
  const c = new Chess(curFen()), p = c.get(sq);
  if (sel && sel !== sq && c.moves({ square: sel, verbose: true }).some(m => m.to === sq)) { userMove(sel, sq); return; }
  if (!p || p.color !== c.turn()) { if (sel) { sel = null; drawBoard(); } return; }
  sel = sq; drawBoard();
  const el = $("lyPc").querySelector(`[data-sq="${sq}"]`); if (!el) return;
  const r = $("board").getBoundingClientRect();
  drag = { sq, el, x0: e.clientX, y0: e.clientY, size: r.width / 8, moved: false };
  el.classList.add("drag");
  $("board").setPointerCapture(e.pointerId);
});
$("board").addEventListener("pointermove", e => {
  if (!drag) return;
  const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
  if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
  drag.el.style.transform = `translate(${dx}px,${dy}px) scale(1.08)`;
});
$("board").addEventListener("pointerup", e => {
  if (!drag) return;
  const d = drag; drag = null;
  d.el.classList.remove("drag");
  const to = sqAt(e.clientX, e.clientY);
  if (d.moved && to && to !== d.sq) {
    d.el.style.transform = "";
    const c = new Chess(curFen());
    if (c.moves({ square: d.sq, verbose: true }).some(m => m.to === to)) { userMove(d.sq, to); return; }
    sel = null; drawBoard();
  } else d.el.style.transform = "";
});
$("board").addEventListener("pointercancel", () => { if (drag) { drag.el.classList.remove("drag"); drag.el.style.transform = ""; drag = null; } });

// ---------- graph ----------
const gsvg = $("gsvg"), tip = $("tip");
function drawGraph() {
  const W = gsvg.clientWidth || 600, H = 120;
  gsvg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  if (!game) { gsvg.innerHTML = `<rect width="${W}" height="${H}" rx="10" fill="var(--panel2)"/><text x="${W / 2}" y="${H / 2 + 5}" text-anchor="middle" font-size="14" fill="var(--mute)">The game's swings show up here.</text>`; return; }
  const n = game.fens.length, xs = i => (n > 1 ? i / (n - 1) : 0) * (W - 8) + 4, ys = wp => H - wp / 100 * H;
  const pts = [];
  for (let i = 0; i < n && an[i]; i++) { const stm = game.fens[i].split(" ")[1]; pts.push([xs(i), ys(Core.winPct(stm === "w" ? an[i].cp : -an[i].cp))]); }
  let s = `<rect width="${W}" height="${H}" rx="10" fill="#33373d"/>`;
  if (pts.length > 1) s += `<path d="M${pts[0][0]},${H} ${pts.map(p => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")} L${pts[pts.length - 1][0]},${H}Z" fill="#f1f1ef"/>`;
  s += `<line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#8a8f96" stroke-dasharray="3 5"/>`;
  s += `<line x1="${xs(ply)}" x2="${xs(ply)}" y1="0" y2="${H}" stroke="#2f6bff" stroke-width="2"/>`;
  rv.forEach((r, i) => { if (["mistake", "blunder", "miss", "brilliant", "great"].includes(r.cls) && pts[i + 1]) s += `<circle cx="${pts[i + 1][0]}" cy="${pts[i + 1][1]}" r="5" fill="${L[r.cls].c}" stroke="#fff" stroke-width="2"/>`; });
  gsvg.innerHTML = s;
}
const gro = new ResizeObserver(drawGraph); gro.observe(gsvg);
const plyAt = ev => { const r = gsvg.getBoundingClientRect(); return Math.round((ev.clientX - r.left - 4) / (r.width - 8) * (game.fens.length - 1)); };
gsvg.addEventListener("pointermove", ev => {
  if (!game) return;
  const p = Math.max(0, Math.min(game.moves.length, plyAt(ev))), r = p > 0 ? rv[p - 1] : null;
  tip.textContent = p === 0 ? "Start" : moveLabel(p - 1) + (r ? " · " + L[r.cls].t : "");
  tip.style.display = "block"; tip.style.left = ev.clientX + 12 + "px"; tip.style.top = ev.clientY - 34 + "px";
});
gsvg.addEventListener("pointerleave", () => tip.style.display = "none");
gsvg.addEventListener("click", ev => { if (game) { go(plyAt(ev)); window.scrollTo({ top: 0, behavior: "smooth" }); } });

// ---------- summary ----------
const ORDER = ["brilliant", "great", "best", "excellent", "good", "forced", "inaccuracy", "mistake", "miss", "blunder"];
function phaseCell(v) {
  if (v == null) return `<span class="muted">—</span>`;
  const col = v >= 85 ? "#7fb44c" : v >= 65 ? "#e9b62b" : "#e2433a";
  return `<span class="phi"><i style="background:${col}"></i>${Math.round(v)}</span>`;
}
function drawSummary() {
  if (!game || !done) {
    $("accs").innerHTML = `<p class="muted">${game ? "Shows up when the analysis finishes." : "Review a game to see accuracy for both players."}</p>`;
    $("phases").innerHTML = ""; $("counts").innerHTML = ""; $("keys").innerHTML = ""; drawBars(); return;
  }
  const h = game.headers, s = Core.summary(rv);
  const nm = c => esc(c === "w" ? h.White || "White" : h.Black || "Black") + (focus === c ? " (you)" : "");
  $("accs").innerHTML = ["w", "b"].map(c => `<div class="accbox"><span>${nm(c)}</span><b>${s[c].acc.toFixed(1)}</b><span>${c === "w" ? "White" : "Black"}</span></div>`).join("");
  $("phases").innerHTML = `<tr><th>Phase</th><th>White</th><th>Black</th></tr>` + ["opening", "middlegame", "endgame"].map(p =>
    `<tr><td>${p[0].toUpperCase() + p.slice(1)}</td><td>${phaseCell(s.w.phases[p])}</td><td>${phaseCell(s.b.phases[p])}</td></tr>`).join("");
  $("counts").innerHTML = `<tr><th></th><th>White</th><th>Black</th></tr>` + ORDER.filter(k => s.w.counts[k] || s.b.counts[k]).map(k =>
    `<tr><td><span class="lab"><span class="badge" style="background:${L[k].c}">${L[k].sym}</span>${L[k].t}</span></td><td>${s.w.counts[k] || 0}</td><td>${s.b.counts[k] || 0}</td></tr>`).join("");
  const pool = rv.filter(r => (!focus || r.color === focus) && BAD.includes(r.cls)).sort((a, b) => b.loss - a.loss).slice(0, 5).sort((a, b) => a.i - b.i);
  $("keysNote").textContent = focus ? "Your biggest swings. Tap one to jump there." : "The biggest swings in the game. Tap one to jump there.";
  $("keys").innerHTML = pool.length ? pool.map(r => `<button class="btn" data-p="${r.i + 1}"><span class="badge" style="background:${L[r.cls].c}">${L[r.cls].sym}</span>${esc(moveLabel(r.i))} · ${L[r.cls].t}</button>`).join("") : `<p class="muted">No big mistakes. Clean game.</p>`;
  drawBars();
}
$("keys").addEventListener("click", e => { const b = e.target.closest("[data-p]"); if (b) { go(+b.dataset.p); window.scrollTo({ top: 0, behavior: "smooth" }); } });

// ---------- loading games ----------
function notice(html) { $("notice").innerHTML = html; $("notice").classList.toggle("on", !!html); }
async function getJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(r.status); return r.json(); }
async function findChesscom(user, id) {
  const arch = await getJSON(`https://api.chess.com/pub/player/${encodeURIComponent(user.toLowerCase())}/games/archives`);
  for (const url of (arch.archives || []).slice(-12).reverse()) {
    const month = await getJSON(url);
    const g = (month.games || []).find(x => String(x.url || "").endsWith("/" + id));
    if (g && g.pgn) return g.pgn;
  }
  return null;
}
async function loadText(text) {
  text = String(text || "").trim();
  if (!text) return;
  notice("");
  const link = /^[\[{1]/.test(text) ? null : Core.parseLink(text);
  try {
    if (link && link.site === "lichess") {
      $("say").textContent = "Fetching the game from Lichess…";
      const r = await fetch(`https://lichess.org/game/export/${link.id}?clocks=false&evals=false`, { headers: { Accept: "application/x-chess-pgn" } });
      if (!r.ok) throw new Error("Lichess couldn't find that game.");
      return start(Core.buildGame(Chess, await r.text()), null);
    }
    if (link && link.site === "chesscom") {
      const user = link.user || S.me;
      if (!user) return askUser(link);
      $("say").textContent = "Fetching the game from Chess.com…";
      const pgn = await findChesscom(user, link.id).catch(() => null);
      if (pgn) return start(Core.buildGame(Chess, pgn), user);
      if (!link.user) return askUser(link, true);
      notice(`<b>Couldn't find that game.</b> Chess.com may not have published it yet (it can take a minute after the game ends). You can also copy the PGN: on the game page click <b>Share → PGN → Copy</b> and paste it above.`);
      drawCoach(false);
      return;
    }
    start(Core.buildGame(Chess, text), null);
  } catch (e) {
    notice(`<b>Couldn't load that.</b> ${esc(e.message || e)}`);
    drawCoach(false);
  }
}
function askUser(link, retry) {
  notice(`<b>Whose game is this?</b> ${retry ? "It wasn't in that player's recent games. " : ""}Type either player's Chess.com username and I'll find it.
    <div class="row"><input id="askU" placeholder="Chess.com username" autocomplete="off"><button class="btn primary" id="askGo" type="button">Find game</button></div>`);
  const go = () => { const u = $("askU").value.trim(); if (!u) return; loadText(`https://www.chess.com/game/${link.kind}/${link.id}?username=${encodeURIComponent(u)}`); };
  $("askGo").onclick = go;
  $("askU").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); go(); } };
  $("askU").focus();
}
function start(g, user) {
  stopSpeech();
  game = g; an = []; rv = []; ply = 0; done = false; explore = null; sel = null; showBest = false;
  const u = (user || S.me || "").toLowerCase(), h = g.headers;
  focus = u && String(h.White || "").toLowerCase() === u ? "w" : u && String(h.Black || "").toLowerCase() === u ? "b" : null;
  flipped = focus === "b";
  notice("");
  drawCoords(); drawBoard(); drawCoach(false); drawMoves(); drawGraph(); drawSummary(); setBestBtn();
  window.scrollTo({ top: 0, behavior: "smooth" });
  analyse();
}
$("loadForm").addEventListener("submit", e => { e.preventDefault(); actx(); loadText($("src").value); });

// My recent games
$("bMyGames").onclick = () => {
  notice(`<b>Your recent Chess.com games</b>
    <div class="row"><input id="myU" placeholder="Chess.com username" autocomplete="off" value="${esc(S.me)}"><button class="btn primary" id="myGo" type="button">Show games</button></div><div class="games" id="glist"></div>`);
  const run = async () => {
    const u = $("myU").value.trim(); if (!u) return;
    S.me = u; save(); $("me").value = u;
    $("glist").innerHTML = `<p class="muted">Loading…</p>`;
    try {
      const arch = await getJSON(`https://api.chess.com/pub/player/${encodeURIComponent(u.toLowerCase())}/games/archives`);
      let games = [];
      for (const url of (arch.archives || []).slice(-3).reverse()) { const m = await getJSON(url); games = games.concat((m.games || []).reverse()); if (games.length >= 15) break; }
      games = games.filter(g => g.pgn && (g.rules || "chess") === "chess").slice(0, 15);
      if (!games.length) { $("glist").innerHTML = `<p class="muted">No recent games found.</p>`; return; }
      window._games = games;
      $("glist").innerHTML = games.map((g, i) => {
        const meW = g.white.username.toLowerCase() === u.toLowerCase(), me = meW ? g.white : g.black, opp = meW ? g.black : g.white;
        const res = me.result === "win" ? ["W", "#6fa64a"] : ["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"].includes(me.result) ? ["D", "#8a919c"] : ["L", "#d9483b"];
        const when = new Date((g.end_time || 0) * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
        return `<button type="button" data-g="${i}"><span class="res" style="background:${res[1]}">${res[0]}</span><span><b>vs ${esc(opp.username)}</b> <span class="muted">(${esc(opp.rating)})</span><br><span class="muted" style="font-size:13px">${esc(g.time_class || "")} · you played ${meW ? "White" : "Black"}</span></span><span class="muted" style="font-size:13px">${esc(when)}</span></button>`;
      }).join("");
    } catch (e) { $("glist").innerHTML = `<p class="muted">Couldn't load games for that username.</p>`; }
  };
  $("myGo").onclick = run;
  $("myU").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); run(); } };
  $("notice").onclick = e => { const b = e.target.closest("[data-g]"); if (!b) return; const g = window._games[+b.dataset.g]; actx(); start(Core.buildGame(Chess, g.pgn), S.me); };
  if (S.me) run(); else $("myU").focus();
};

// ---------- settings drawer ----------
function openDrawer() { $("drawer").classList.add("on"); $("drawer").setAttribute("aria-hidden", "false"); drawSettings(); $("bClose").focus(); }
function closeDrawer() { $("drawer").classList.remove("on"); $("drawer").setAttribute("aria-hidden", "true"); }
$("bSettings").onclick = openDrawer; $("bClose").onclick = closeDrawer; $("scrim").onclick = closeDrawer;
function drawSettings() {
  const set = PIECE_SETS.sets[S.pieces] || PIECE_SETS.sets.staunty;
  $("avaOpts").innerHTML = AVA_BG.map((bg, i) => `<button class="opt${S.ava === i ? " on" : ""}" data-a="${i}" aria-label="Coach picture ${i + 1}" style="background:${bg} center/78% no-repeat url('${set[AVA_PC[i]]}')"></button>`).join("")
    + (S.avatar ? `<button class="opt${S.ava === -1 ? " on" : ""}" data-a="-1" aria-label="Your picture" style="background:center/cover url('${S.avatar}')"></button>` : "");
  $("pieceOpts").innerHTML = Object.keys(PIECE_SETS.sets).map(k => `<button class="opt${S.pieces === k ? " on" : ""}" data-p="${k}" aria-label="${PIECE_SETS.names[k]} pieces" style="background:var(--sqL) center/80% no-repeat url('${PIECE_SETS.sets[k].wn}')"><small>${PIECE_SETS.names[k]}</small></button>`).join("");
  $("boardOpts").innerHTML = Object.keys(BOARDS).map(k => `<button class="opt${S.board === k ? " on" : ""}" data-b="${k}" aria-label="${BOARDS[k][2]} board" style="background:repeating-conic-gradient(${BOARDS[k][1]} 0 25%,${BOARDS[k][0]} 0 50%) 0 0/50% 50%"><small>${BOARDS[k][2]}</small></button>`).join("");
  $("coachName").value = S.name; $("auto").checked = S.auto; $("sound").checked = S.sound; $("arrowsOn").checked = S.arrows;
  $("vol").value = S.vol; $("volTxt").textContent = Math.round(S.vol * 100) + "%";
  $("rate").value = S.rate; $("rateTxt").textContent = (+S.rate).toFixed(2) + "×"; $("me").value = S.me;
  $("depthSeg").querySelectorAll("button").forEach(b => b.classList.toggle("on", +b.dataset.d === +S.depth));
  fillVoices();
}
$("avaOpts").onclick = e => { const b = e.target.closest("[data-a]"); if (!b) return; S.ava = +b.dataset.a; save(); drawSettings(); drawCoachHead(); };
$("pieceOpts").onclick = e => { const b = e.target.closest("[data-p]"); if (!b) return; S.pieces = b.dataset.p; save(); applyLook(); drawSettings(); };
$("boardOpts").onclick = e => { const b = e.target.closest("[data-b]"); if (!b) return; S.board = b.dataset.b; save(); applyLook(); drawSettings(); };
$("depthSeg").onclick = e => { const b = e.target.closest("[data-d]"); if (!b) return; S.depth = +b.dataset.d; save(); drawSettings(); if (game) { rv = []; analyse(); } };
$("coachName").oninput = e => { S.name = e.target.value.slice(0, 24); save(); drawCoachHead(); };
$("auto").onchange = e => { S.auto = e.target.checked; save(); if (!S.auto) stopSpeech(); };
$("sound").onchange = e => { S.sound = e.target.checked; save(); };
$("arrowsOn").onchange = e => { S.arrows = e.target.checked; save(); drawBoard(); };
$("rate").oninput = e => { S.rate = +e.target.value; $("rateTxt").textContent = S.rate.toFixed(2) + "×"; save(); };
$("vol").oninput = e => { S.vol = +e.target.value; $("volTxt").textContent = Math.round(S.vol * 100) + "%"; if (master) master.gain.value = S.vol; save(); };
$("vol").onchange = () => { sound({ flags: "n", san: "e4" }); };
$("voice").onchange = e => { S.voice = e.target.value; save(); speak(`Hi, I'm ${S.name || "your coach"}.`); };
$("me").onchange = e => { S.me = e.target.value.trim(); save(); };
$("upload").onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  const img = new Image();
  img.onload = () => {
    const c = document.createElement("canvas"); c.width = c.height = 200;
    const s = Math.min(img.width, img.height);
    c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 200, 200);
    S.avatar = c.toDataURL("image/jpeg", .85); S.ava = -1; save(); drawSettings(); drawCoachHead(); URL.revokeObjectURL(img.src);
  };
  img.src = URL.createObjectURL(f);
};

// ---------- boot ----------
applyLook();
drawCoords(); drawBoard(); drawCoach(false); drawMoves(); drawSummary(); drawBars();
fillVoices();
getPool().catch(() => {}); // warm the engine up
const qs = new URLSearchParams(location.search).get("game");
if (qs) { $("src").value = qs; loadText(qs); }
}
