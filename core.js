/* Review core: loading games, engine protocol, move ratings and the coach's explanations.
   Works in the browser (global Core) and in node (module.exports). Needs chess.js 0.10.x (Chess). */
(function (root) {
  const TCN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?{~}(^)[_]@#$,./&-*++=";
  const FILES = "abcdefgh";
  const NAMES = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
  const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
  const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

  // ---------- loading ----------
  // Chess.com's compact move list ("TCN") -> [{from,to,promotion}]
  function decodeTCN(s) {
    const out = [];
    for (let i = 0; i + 1 < s.length; i += 2) {
      const a = TCN.indexOf(s[i]);
      let b = TCN.indexOf(s[i + 1]);
      const mv = {};
      if (b > 63) {
        mv.promotion = "qnrbkp"[Math.floor((b - 64) / 3)];
        b = a + (a < 16 ? -8 : 8) + ((b - 1) % 3) - 1;
      }
      mv.from = FILES[a % 8] + (Math.floor(a / 8) + 1);
      mv.to = FILES[b % 8] + (Math.floor(b / 8) + 1);
      out.push(mv);
    }
    return out;
  }

  // Recognise Chess.com and Lichess game links.
  function parseLink(text) {
    text = String(text).trim();
    let m = text.match(/chess\.com\/(?:[a-z]{2}\/)?(?:analysis\/)?game\/(live|daily|computer)\/(?:analysis\/)?(\d{5,})/i)
      || text.match(/chess\.com\/(?:[a-z]{2}\/)?(live|daily)\/game\/(\d{5,})/i);
    if (m) {
      const user = (text.match(/[?&]username=([\w-]+)/i) || [])[1] || null;
      return { site: "chesscom", kind: m[1].toLowerCase(), id: m[2], user };
    }
    m = text.match(/lichess\.org\/(?:game\/export\/)?([a-zA-Z0-9]{8})(?:[a-zA-Z0-9]{4})?\b/);
    if (m) return { site: "lichess", id: m[1] };
    return null;
  }

  // Build a game from pasted text: PGN, Chess.com game JSON, or a bare move list.
  function buildGame(Chess, input) {
    input = String(input || "").trim();
    if (input.startsWith("{")) {
      const j = JSON.parse(input);
      const g = j.game || j;
      const headers = g.pgnHeaders || {};
      const c = new Chess(headers.FEN && headers.SetUp === "1" ? headers.FEN : undefined);
      const moves = [];
      for (const mv of decodeTCN(g.moveList || "")) {
        const r = c.move(mv);
        if (!r) throw new Error("Couldn't read move " + (moves.length + 1));
        moves.push(r);
      }
      return finish(Chess, headers, moves);
    }
    // a PGN pasted into a one-line box loses its line breaks: put them back
    input = input.replace(/\]\s*\[/g, "]\n[").replace(/\]\s*(\d+\.)/, "]\n\n$1");
    const c = new Chess();
    if (!c.load_pgn(input, { sloppy: true })) throw new Error("That doesn't look like a game. Paste a Chess.com or Lichess link, or a PGN.");
    return finish(Chess, c.header(), c.history({ verbose: true }));
  }

  function finish(Chess, headers, moves) {
    if (!moves.length) throw new Error("No moves found in that game.");
    const start = headers.FEN && headers.SetUp === "1" ? headers.FEN : START;
    const c = new Chess(start);
    const fens = [c.fen()];
    for (const m of moves) { c.move(m); fens.push(c.fen()); }
    return { headers, moves, fens };
  }

  // ---------- engine protocol ----------
  // send(cmd) and onLine(cb). analyse(fen, depth) -> Promise<[{cp, mate, pv}]>
  function makeEngine(send, onLine) {
    let resolve = null, lines = [], ready = null;
    onLine(function (line) {
      line = String(line);
      if (line === "uciok" || line === "readyok") { if (ready) { const r = ready; ready = null; r(); } return; }
      if (line.startsWith("info") && line.includes(" pv ") && line.includes(" score ")) {
        if (/ (lowerbound|upperbound)/.test(line)) return;
        const k = +(line.match(/ multipv (\d+)/) || [0, 1])[1];
        const cp = line.match(/ score cp (-?\d+)/);
        const mt = line.match(/ score mate (-?\d+)/);
        lines[k - 1] = { cp: cp ? +cp[1] : null, mate: mt ? +mt[1] : null, pv: line.split(" pv ")[1].trim().split(" ") };
      } else if (line.startsWith("bestmove")) {
        if (resolve) { const r = resolve; resolve = null; r(lines.filter(Boolean)); }
      }
    });
    const wait = cmd => new Promise(r => { ready = r; send(cmd); });
    async function init() { await wait("uci"); send("setoption name MultiPV value 2"); await wait("isready"); }
    function analyse(fen, depth, maxMs) {
      return new Promise(r => { lines = []; resolve = r; send("position fen " + fen); send("go depth " + depth + (maxMs ? " movetime " + maxMs : "")); });
    }
    return { init, analyse };
  }

  // ---------- scoring ----------
  const cpOf = l => l.mate != null ? (l.mate > 0 ? 10000 - l.mate : -10000 - l.mate) : l.cp;
  const winPct = cp => { const c = Math.max(-1500, Math.min(1500, cp)); return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1); };

  // Turn engine lines for one position into a stored result. cp/mate are from the side to move.
  function positionResult(Chess, fen, lines) {
    const c = new Chess(fen);
    if (c.in_checkmate()) return { cp: -10000, mate: 0, terminal: "mate", lines: [] };
    if (c.in_draw() || c.in_stalemate()) return { cp: 0, mate: null, terminal: "draw", lines: [] };
    const l0 = (lines && lines[0]) || { cp: 0, mate: null, pv: [] };
    return { cp: cpOf(l0), mate: l0.mate, lines: lines || [] };
  }
  function needsEngine(Chess, fen) { const c = new Chess(fen); return !(c.in_checkmate() || c.in_draw() || c.in_stalemate()); }

  // node helper: analyse a whole game with one engine
  async function analyseGame(Chess, engine, game, depth, onProgress) {
    const res = [];
    for (let i = 0; i < game.fens.length; i++) {
      const f = game.fens[i];
      res.push(positionResult(Chess, f, needsEngine(Chess, f) ? await engine.analyse(f, depth) : null));
      onProgress && onProgress(i + 1, game.fens.length);
    }
    return res;
  }

  // ---------- board helpers ----------
  function uciMove(Chess, fen, uci) {
    if (!uci) return null;
    return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || "q" });
  }
  function withTurn(fen, color) { const p = fen.split(" "); p[1] = color; p[3] = "-"; return p.join(" "); }
  // Enemy pieces the piece on `square` (owned by `color`) attacks in position `fen`.
  function attacks(Chess, fen, square, color) {
    const c = new Chess(withTurn(fen, color));
    return c.moves({ square, verbose: true, legal: false }).filter(x => x.captured).map(x => ({ sq: x.to, p: x.captured }));
  }
  // After `capture` is played in `fen`, can the other side take back on that square?
  function canRecapture(Chess, fen, capture) {
    const c = new Chess(fen);
    if (!c.move(capture)) return false;
    return c.moves({ verbose: true }).some(x => x.to === capture.to && x.captured);
  }
  // Does this capture win material outright (free piece, or a cheaper piece takes a dearer one)?
  function winsMaterial(Chess, fen, mv) {
    if (!mv || !mv.captured) return false;
    if (VAL[mv.piece] < VAL[mv.captured]) return true;
    return !canRecapture(Chess, fen, mv);
  }
  // Fork: after move `mv` (from position fen), the moved piece hits two valuable targets.
  function forkTargets(Chess, fenBefore, mv) {
    if (!mv) return null;
    const c = new Chess(fenBefore); c.move(mv);
    const t = attacks(Chess, c.fen(), mv.to, mv.color);
    const me = VAL[mv.promotion || mv.piece];
    const good = t.filter(x => x.p === "k" || VAL[x.p] > me || (VAL[x.p] >= 3 && VAL[x.p] >= me));
    if (good.length >= 2 && good.some(x => x.p !== "p")) return good.sort((a, b) => VAL[b.p] - VAL[a.p]).slice(0, 2);
    return null;
  }
  function isSacrifice(Chess, fenAfter, move) {
    if (move.piece === "p" || move.piece === "k") return false;
    const c = new Chess(fenAfter);
    const val = VAL[move.promotion || move.piece];
    const gained = move.captured ? VAL[move.captured] : 0;
    if (val <= gained) return false;
    for (const h of c.moves({ verbose: true }).filter(x => x.to === move.to && x.captured)) {
      if (VAL[h.piece] < val) return true;
      c.move(h);
      const back = c.moves({ verbose: true }).some(x => x.to === move.to && x.captured);
      c.undo();
      if (!back) return true;
    }
    return false;
  }
  function phaseOf(fen) {
    const board = fen.split(" ")[0];
    let mat = 0;
    for (const ch of board.toLowerCase()) if ("nbrq".includes(ch)) mat += VAL[ch];
    if (mat <= 26) return "endgame";
    const full = +fen.split(" ")[5] || 1;
    return full <= 10 ? "opening" : "middlegame";
  }

  // ---------- words ----------
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  function say(m) {
    if (!m) return "";
    if (m.flags.includes("k")) return "castle kingside" + (m.san.includes("+") ? ", with check" : "");
    if (m.flags.includes("q")) return "castle queenside" + (m.san.includes("+") ? ", with check" : "");
    let s = m.captured ? `${NAMES[m.piece]} takes the ${NAMES[m.captured]} on ${m.to}` : `${NAMES[m.piece]} to ${m.to}`;
    if (m.promotion) s += `, promoting to a ${NAMES[m.promotion]}`;
    if (m.san.endsWith("#")) s += ", checkmate";
    else if (m.san.endsWith("+")) s += ", check";
    return s;
  }
  const pick = (arr, i) => arr[(i * 7 + 3) % arr.length];

  const LABELS = {
    brilliant: { t: "Brilliant", sym: "!!", c: "#26c2a3" },
    great: { t: "Great find", sym: "!", c: "#5b8bd9" },
    best: { t: "Best", sym: "★", c: "#7fb44c" },
    excellent: { t: "Excellent", sym: "+", c: "#93bd5c" },
    good: { t: "Good", sym: "✓", c: "#9bb39a" },
    forced: { t: "Only move", sym: "□", c: "#9aa3ab" },
    inaccuracy: { t: "Inaccuracy", sym: "?!", c: "#e9b62b" },
    mistake: { t: "Mistake", sym: "?", c: "#f08c3a" },
    miss: { t: "Miss", sym: "✗", c: "#ee6a5a" },
    blunder: { t: "Blunder", sym: "??", c: "#e2433a" }
  };
  const VERDICT = {
    brilliant: ["Brilliant!", "Wow. Brilliant.", "That's a brilliant move."],
    great: ["Great find.", "Great move, and the only one that works here.", "Nice. That was the only good move."],
    best: ["Best move.", "Spot on.", "Exactly right.", "That's the top engine move."],
    excellent: ["Excellent.", "Very strong.", "Nearly perfect."],
    good: ["Solid move.", "That's fine.", "Reasonable."],
    forced: ["Only legal move."],
    inaccuracy: ["A small slip.", "Not the most accurate.", "Slightly off."],
    mistake: ["That's a mistake.", "This one hurts.", "Careful, that's a mistake."],
    miss: ["Missed chance!", "That lets them off the hook."],
    blunder: ["Ouch, blunder.", "That's a big blunder.", "Blunder."]
  };

  // Who's who for pronouns. focus = the reviewed player's colour, or null.
  function people(color, focus) {
    const side = c => (c === "w" ? "White" : "Black");
    const other = color === "w" ? "b" : "w";
    if (!focus) return { me: { s: side(color), pos: side(color) + "'s" }, them: { s: side(other), pos: side(other) + "'s" } };
    if (color === focus) return { me: { s: "you", pos: "your" }, them: { s: "your opponent", pos: "your opponent's" } };
    return { me: { s: "your opponent", pos: "their" }, them: { s: "you", pos: "your" } };
  }
  function evalWords(wp, me) {
    if (wp >= 92) return `It's winning for ${me.s}.`;
    if (wp >= 68) return `${cap(me.s)} still ${me.s === "you" ? "have" : "has"} the better position.`;
    if (wp > 32) return "The game is roughly balanced now.";
    if (wp > 8) return `${cap(me.s)} ${me.s === "you" ? "are" : "is"} now clearly worse.`;
    return `It's now losing for ${me.s}.`;
  }

  // ---------- classify one move ----------
  // ctx: { fenBefore, fenAfter, move, before, after, i, prevCls, beforePrev, focus, legalCount }
  function classify(Chess, ctx) {
    const { fenBefore, fenAfter, move: m, before, after, i } = ctx;
    const best = before.lines[0], second = before.lines[1];
    const uci = m.from + m.to + (m.promotion || "");
    const wpBefore = winPct(before.cp);
    const wpAfter = 100 - winPct(after.cp);
    const isBest = !!best && best.pv[0] === uci;
    let loss = isBest ? 0 : Math.max(0, wpBefore - wpAfter);
    const legal = ctx.legalCount != null ? ctx.legalCount : new Chess(fenBefore).moves().length;
    const slack = i < 8 ? 3 : 0;
    let cls;
    if (legal === 1) cls = "forced";
    else if (isBest || loss < 1) cls = "best";
    else if (loss < 3) cls = "excellent";
    else if (loss < 6 + slack) cls = "good";
    else if (loss < 12 + slack) cls = "inaccuracy";
    else if (loss < 22) cls = "mistake";
    else cls = "blunder";
    if (after.terminal === "mate") { cls = "best"; loss = 0; }

    if ((cls === "mistake" || cls === "blunder") && ["mistake", "blunder", "miss"].includes(ctx.prevCls) && ctx.beforePrev) {
      const wpBeforeGift = 100 - winPct(ctx.beforePrev.cp);
      if (wpAfter >= wpBeforeGift - 5) cls = "miss";
    }
    if (cls === "best" && wpAfter > 30 && wpBefore < 97 && isSacrifice(Chess, fenAfter, m)) cls = "brilliant";
    else if (cls === "best" && second && legal > 1 && after.terminal !== "mate") {
      const wp2 = winPct(cpOf(second));
      const recapture = ctx.prevMove && ctx.prevMove.captured && ctx.prevMove.to === m.to;
      const freeGrab = m.captured && VAL[m.captured] >= 3;
      if (wpBefore - wp2 >= 15 && wpBefore < 95 && !recapture && !freeGrab) cls = "great";
    }
    const acc = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));

    // ----- the coach's words -----
    const { me, them } = people(m.color, ctx.focus);
    const bestMove = best ? uciMove(Chess, fenBefore, best.pv[0]) : null;
    const reply = after.lines[0] ? uciMove(Chess, fenAfter, after.lines[0].pv[0]) : null;
    const ply = i;
    const parts = [cap(say(m)) + ".", pick(VERDICT[cls], i)];
    const bad = ["inaccuracy", "mistake", "miss", "blunder"].includes(cls);
    const goodish = ["best", "great", "brilliant", "excellent"].includes(cls);
    let why = "";

    if (after.terminal === "mate") why = "Game over.";
    else if (after.terminal === "draw") why = "That ends the game in a draw.";
    else if (bad) {
      const replyFork = reply && forkTargets(Chess, fenAfter, reply);
      const bestFork = bestMove && forkTargets(Chess, fenBefore, bestMove);
      if (before.mate > 0 && bestMove) {
        why = before.mate === 1 ? `${cap(me.s)} had checkmate in one: ${say(bestMove)}.` : `${cap(me.s)} had a forced checkmate in ${before.mate}, starting with ${say(bestMove)}.`;
      } else if (after.mate > 0 && reply) {
        why = after.mate === 1 ? `This walks into mate in one: ${them.s} can play ${say(reply)}.` : `This allows a forced checkmate in ${after.mate}, starting with ${say(reply)}.`;
      } else if (reply && reply.captured && reply.captured !== "p" && winsMaterial(Chess, fenAfter, reply)) {
        const already = new Chess(withTurn(fenBefore, reply.color)).moves({ verbose: true }).some(x => x.to === reply.to && x.captured === reply.captured);
        const piece = NAMES[reply.captured];
        if (reply.to === m.to) why = `The ${piece} on ${reply.to} isn't safe there. ${cap(them.s)} can take it with ${say(reply)}.`;
        else if (already) why = `${cap(me.pos)} ${piece} on ${reply.to} was under attack and is still hanging. ${cap(them.s)} can take it.`;
        else why = `It leaves ${me.pos} ${piece} on ${reply.to} hanging. ${cap(them.s)} can take it with ${say(reply)}.`;
      } else if (replyFork) {
        why = `It allows a fork: ${say(reply)} hits ${me.pos} ${NAMES[replyFork[0].p]} and ${NAMES[replyFork[1].p]} at once.`;
      } else if (bestFork) {
        why = `There was a fork: ${say(bestMove)} attacks the ${NAMES[bestFork[0].p]} and the ${NAMES[bestFork[1].p]}.`;
      } else if (bestMove && bestMove.captured && winsMaterial(Chess, fenBefore, bestMove)) {
        why = `${cap(me.s)} could have won the ${NAMES[bestMove.captured]}: ${say(bestMove)}.`;
      } else if (m.piece === "q" && ply < 14 && !m.captured) {
        why = `Bringing the queen out early lets ${them.s} chase it while developing. Better was ${say(bestMove)}.`;
      } else if (m.piece === "k" && !m.flags.includes("k") && !m.flags.includes("q") && phaseOf(fenBefore) !== "endgame" && (m.color === "w" ? /[KQ]/ : /[kq]/).test(fenBefore.split(" ")[2])) {
        why = `Walking the king out gives up castling and makes it a target. Better was ${say(bestMove)}.`;
      } else if (bestMove) {
        why = `Better was ${say(bestMove)}.` + (reply ? ` Now ${them.pos} best reply is ${say(reply)}.` : "");
      }
      why += " " + evalWords(wpAfter, me);
    } else if (goodish || cls === "good") {
      const fork = forkTargets(Chess, fenBefore, m);
      if (fork && goodish) why = `It's a fork: the ${NAMES[m.piece]} attacks the ${NAMES[fork[0].p]} and the ${NAMES[fork[1].p]}.`;
      else if (cls === "brilliant") why = `${cap(me.s)} offered the ${NAMES[m.piece]}, and it still works.`;
      else if (m.captured && ctx.prevMove && ctx.prevMove.captured && ctx.prevMove.to === m.to) why = "Taking back keeps the material even.";
      else if (m.captured && winsMaterial(Chess, fenBefore, m)) why = `That wins the ${NAMES[m.captured]} for free.`;
      else if (m.captured && VAL[m.captured] === VAL[m.piece] && m.piece !== "p") why = "A fair trade.";
      else if (m.flags.includes("k") || m.flags.includes("q")) why = "Castling tucks the king away and brings a rook into play.";
      else if (ply < 20 && (m.piece === "n" || m.piece === "b") && /[18]$/.test(m.from)) why = `It gets the ${NAMES[m.piece]} into the game.`;
      else if (ply < 16 && m.piece === "p" && ["e4", "d4", "e5", "d5", "c4", "c5"].includes(m.to)) why = "It claims space in the center.";
      else if (goodish && best && isBest && best.pv.length >= 3) {
        const r1 = uciMove(Chess, fenAfter, best.pv[1]);
        if (r1) {
          const c3 = new Chess(fenAfter); c3.move(r1);
          const f = c3.move({ from: best.pv[2].slice(0, 2), to: best.pv[2].slice(2, 4), promotion: best.pv[2][4] || "q" });
          if (f && (f.captured || f.san.includes("+"))) why = `The idea: if ${them.s} ${them.s === "you" ? "answer" : "answers"} ${say(r1)}, then ${say(f)}.`;
        }
      }
      if (!why && m.san.includes("+")) why = "A check that forces a reaction.";
      if (cls === "good" && bestMove && !why) why = `${cap(say(bestMove))} was a bit stronger.`;
      else if (cls === "good" && bestMove) why += ` ${cap(say(bestMove))} was a bit stronger.`;
    }
    const text = (parts.join(" ") + " " + why).replace(/\s+/g, " ").trim();
    const evalWhite = m.color === "w" ? { cp: -after.cp, mate: after.mate == null ? null : -after.mate } : { cp: after.cp, mate: after.mate };
    if (after.terminal === "mate") evalWhite.cp = m.color === "w" ? 10000 : -10000;
    return { san: m.san, color: m.color, cls, loss, acc, text, best: bestMove, reply, evalWhite, uci, phase: phaseOf(fenBefore) };
  }

  // Review every analysed move. an[k] must exist for k <= move index + 1.
  function review(Chess, game, an, focus) {
    const out = [];
    const n = Math.min(game.moves.length, an.length - 1);
    for (let i = 0; i < n; i++) {
      if (!an[i] || !an[i + 1]) break;
      const r = classify(Chess, {
        fenBefore: game.fens[i], fenAfter: game.fens[i + 1], move: game.moves[i],
        before: an[i], after: an[i + 1], i, focus,
        prevCls: out[i - 1] && out[i - 1].cls, beforePrev: an[i - 1], prevMove: game.moves[i - 1]
      });
      r.i = i;
      out.push(r);
    }
    return out;
  }

  function summary(rv) {
    const mk = () => ({ acc: 0, n: 0, counts: {}, phases: { opening: [0, 0], middlegame: [0, 0], endgame: [0, 0] } });
    const s = { w: mk(), b: mk() };
    for (const r of rv) {
      const p = s[r.color];
      p.acc += r.acc; p.n++; p.counts[r.cls] = (p.counts[r.cls] || 0) + 1;
      p.phases[r.phase][0] += r.acc; p.phases[r.phase][1]++;
    }
    for (const k of ["w", "b"]) {
      s[k].acc = s[k].n ? s[k].acc / s[k].n : 0;
      for (const ph in s[k].phases) { const [a, n] = s[k].phases[ph]; s[k].phases[ph] = n ? a / n : null; }
    }
    return s;
  }

  const api = { START, decodeTCN, parseLink, buildGame, makeEngine, positionResult, needsEngine, analyseGame, classify, review, summary, winPct, LABELS, NAMES, VAL, say, cap, phaseOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Core = api;
})(typeof self !== "undefined" ? self : this);
