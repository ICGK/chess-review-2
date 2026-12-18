/* Review core: game loading, engine analysis, move ratings, coach commentary.
   Works in the browser (global Core) and in node (module.exports). Needs a Chess class (chess.js 0.10.x). */
(function (root) {
  const TCN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?{~}(^)[_]@#$,./&-*++=";
  const FILES = "abcdefgh";
  const NAMES = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
  const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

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

  function gameIdFromLink(text) {
    const m = String(text).match(/chess\.com\/(?:[a-z]{2}\/)?(?:game\/)?(live|daily|computer)?\/?(?:game\/)?(\d{6,})/i);
    if (!m) return null;
    const user = (String(text).match(/[?&]username=([\w-]+)/i) || [])[1] || null;
    return { id: m[2], kind: (m[1] || "live").toLowerCase(), user };
  }

  // Build a game from pasted text: PGN, chess.com callback JSON, or a bare move list.
  function buildGame(Chess, input) {
    input = String(input || "").trim();
    let headers = {};
    let moves = [];
    if (input.startsWith("{")) {
      const j = JSON.parse(input);
      const g = j.game || j;
      headers = g.pgnHeaders || {};
      const c = new Chess(headers.FEN && headers.SetUp === "1" ? headers.FEN : undefined);
      for (const mv of decodeTCN(g.moveList || "")) {
        const r = c.move(mv);
        if (!r) throw new Error("Couldn't read move " + (moves.length + 1));
        moves.push(r);
      }
      return finish(Chess, headers, moves);
    }
    const c = new Chess();
    if (!c.load_pgn(input, { sloppy: true })) throw new Error("That doesn't look like a PGN. On Chess.com: Share → PGN → Copy, then paste it here.");
    headers = c.header();
    moves = c.history({ verbose: true });
    return finish(Chess, headers, moves);
  }

  function finish(Chess, headers, moves) {
    if (!moves.length) throw new Error("No moves found in that game.");
    const start = headers.FEN && headers.SetUp === "1" ? headers.FEN : "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const c = new Chess(start);
    const fens = [c.fen()];
    for (const m of moves) { c.move(m); fens.push(c.fen()); }
    return { headers, moves, fens };
  }

  // ---------- engine ----------
  // send(cmd), and onLine(cb) registering a line listener. Returns analyse(fen, depth) -> Promise<{lines:[{score,mate,pv}]}>
  function makeEngine(send, onLine) {
    let resolve = null, lines = [], ready = null;
    onLine(function (line) {
      if (line === "uciok" || line === "readyok") { if (ready) { const r = ready; ready = null; r(); } return; }
      if (line.startsWith("info") && line.includes(" pv ") && line.includes(" score ")) {
        const k = +(line.match(/ multipv (\d+)/) || [0, 1])[1];
        const cp = line.match(/ score cp (-?\d+)/);
        const mt = line.match(/ score mate (-?\d+)/);
        if (/ (lowerbound|upperbound)/.test(line)) return;
        lines[k - 1] = {
          depth: +(line.match(/ depth (\d+)/) || [0, 0])[1],
          cp: cp ? +cp[1] : null,
          mate: mt ? +mt[1] : null,
          pv: line.split(" pv ")[1].trim().split(" ")
        };
      } else if (line.startsWith("bestmove")) {
        if (resolve) { const r = resolve; resolve = null; r(lines.filter(Boolean)); }
      }
    });
    function wait(cmd) { return new Promise(r => { ready = r; send(cmd); }); }
    async function init() {
      await wait("uci");
      send("setoption name MultiPV value 2");
      await wait("isready");
    }
    function analyse(fen, depth) {
      return new Promise(r => { lines = []; resolve = r; send("position fen " + fen); send("go depth " + depth); });
    }
    return { init, analyse, stop: () => send("stop") };
  }

  // ---------- scoring ----------
  function cpOf(l) { return l.mate != null ? (l.mate > 0 ? 10000 - l.mate : -10000 - l.mate) : l.cp; }
  function winPct(cp) { const c = Math.max(-1500, Math.min(1500, cp)); return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1); }

  // Analyse every position. onProgress(done,total). Returns per-position {cp (side to move), mate, best, second, pv}
  async function analyseGame(Chess, engine, game, depth, onProgress) {
    const res = [];
    for (let i = 0; i < game.fens.length; i++) {
      const c = new Chess(game.fens[i]);
      if (c.in_checkmate()) res.push({ cp: -10000, mate: 0, terminal: "mate", lines: [] });
      else if (c.in_draw() || c.in_stalemate()) res.push({ cp: 0, mate: null, terminal: "draw", lines: [] });
      else {
        const lines = await engine.analyse(game.fens[i], depth);
        const l0 = lines[0] || { cp: 0, pv: [] };
        res.push({ cp: cpOf(l0), mate: l0.mate, lines });
      }
      onProgress && onProgress(i + 1, game.fens.length);
    }
    return res;
  }

  // ---------- describing moves in plain words ----------
  function uciToMove(Chess, fen, uci) {
    if (!uci) return null;
    const c = new Chess(fen);
    return c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || "q" });
  }

  function say(m, opts) {
    opts = opts || {};
    if (!m) return "";
    const who = opts.owner ? opts.owner + " " : "";
    if (m.flags.includes("k")) return "castle kingside";
    if (m.flags.includes("q")) return "castle queenside";
    let s;
    if (m.captured) s = `${who}${NAMES[m.piece]} on ${m.from} takes the ${NAMES[m.captured]} on ${m.to}`;
    else s = `${who}${NAMES[m.piece]} from ${m.from} to ${m.to}`;
    if (m.promotion) s += `, promoting to a ${NAMES[m.promotion]}`;
    if (m.san.endsWith("#")) s += ", checkmate";
    else if (m.san.endsWith("+")) s += ", with check";
    return s;
  }
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

  // Is the moved piece left where the opponent can win it (a sacrifice)?
  function isSacrifice(Chess, fenAfter, move) {
    if (move.piece === "p" || move.piece === "k") return false;
    const c = new Chess(fenAfter);
    const val = VAL[move.promotion || move.piece];
    const gained = move.captured ? VAL[move.captured] : 0;
    if (val <= gained) return false;
    const hits = c.moves({ verbose: true }).filter(x => x.to === move.to && x.captured);
    for (const h of hits) {
      if (VAL[h.piece] < val) return true;
      c.move(h);
      const back = c.moves({ verbose: true }).some(x => x.to === move.to && x.captured);
      c.undo();
      if (!back) return true;
    }
    return false;
  }

  const LABELS = {
    brilliant: { t: "Brilliant", sym: "!!", c: "#1bada6" },
    great: { t: "Great", sym: "!", c: "#5c8bb0" },
    best: { t: "Best", sym: "★", c: "#81b64c" },
    excellent: { t: "Excellent", sym: "+", c: "#81b64c" },
    good: { t: "Good", sym: "✓", c: "#95af8a" },
    forced: { t: "Forced", sym: "□", c: "#97a1a8" },
    inaccuracy: { t: "Inaccuracy", sym: "?!", c: "#f7c631" },
    mistake: { t: "Mistake", sym: "?", c: "#ffa459" },
    miss: { t: "Miss", sym: "✗", c: "#ff7769" },
    blunder: { t: "Blunder", sym: "??", c: "#fa412d" }
  };

  function evalWords(cpWhite, mateWhite) {
    if (mateWhite != null && mateWhite !== 0) return (mateWhite > 0 ? "White" : "Black") + " has a forced mate in " + Math.abs(mateWhite);
    const a = Math.abs(cpWhite) / 100, side = cpWhite > 0 ? "White" : "Black";
    if (a < 0.4) return "The position is about even";
    if (a < 1.2) return side + " is slightly better";
    if (a < 2.5) return side + " is clearly better, about a pawn or two up";
    if (a < 5) return side + " is winning, roughly a piece up";
    return side + " is completely winning";
  }

  // Turn engine results into per-move reviews.
  function review(Chess, game, an) {
    const out = [];
    const n = Math.min(game.moves.length, an.length - 1);
    for (let i = 0; i < n; i++) {
      const m = game.moves[i];
      const color = m.color; // 'w' | 'b'
      const before = an[i], after = an[i + 1];
      const best = before.lines[0], second = before.lines[1];
      const uci = m.from + m.to + (m.promotion || "");
      const wpBefore = winPct(before.cp);
      const wpAfter = 100 - winPct(after.cp);
      const isBest = best && best.pv[0] === uci;
      let loss = isBest ? 0 : Math.max(0, wpBefore - wpAfter);
      const legal = new Chess(game.fens[i]).moves().length;
      let cls;
      // Opening moves get extra slack: quick engine depth is noisy there.
      const slack = i < 8 ? 6 : 0;
      if (legal === 1) cls = "forced";
      else if (isBest || loss < 1) cls = "best";
      else if (loss < 3) cls = "excellent";
      else if (loss < 6 + slack) cls = "good";
      else if (loss < 12 + slack) cls = "inaccuracy";
      else if (loss < 22) cls = "mistake";
      else cls = "blunder";
      if (after.terminal === "mate") cls = "best", loss = 0;

      const prev = out[i - 1];
      const oppErred = prev && ["mistake", "blunder", "miss"].includes(prev.cls);
      // Miss: the opponent handed you a chance and you let it go, without ending up worse than before their slip.
      if ((cls === "mistake" || cls === "blunder") && oppErred) {
        const wpBeforeGift = 100 - winPct(an[i - 1].cp);
        if (wpAfter >= wpBeforeGift - 5) cls = "miss";
      }

      if (cls === "best" && wpAfter > 30 && isSacrifice(Chess, game.fens[i + 1], m) && !(wpBefore > 97)) cls = "brilliant";
      else if (cls === "best" && second && legal > 1) {
        const wp2 = winPct(cpOf(second));
        const recapture = prev && game.moves[i - 1].captured && game.moves[i - 1].to === m.to;
        const freeGrab = m.captured && VAL[m.captured] >= 3;
        if (wpBefore - wp2 >= 15 && wpBefore < 95 && !recapture && !freeGrab && after.terminal !== "mate") cls = "great";
      }

      const acc = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
      const evalWhite = { cp: color === "w" ? -after.cp : after.cp, mate: after.mate == null ? null : (color === "w" ? -after.mate : after.mate) };
      if (after.terminal === "mate") evalWhite.mate = 0, evalWhite.cp = color === "w" ? 10000 : -10000;

      // words
      const side = color === "w" ? "White" : "Black";
      const bestMove = best ? uciToMove(Chess, game.fens[i], best.pv[0]) : null;
      const reply = after.lines[0] ? uciToMove(Chess, game.fens[i + 1], after.lines[0].pv[0]) : null;
      let text = cap(say(m)) + ". ";
      switch (cls) {
        case "brilliant": text += "Brilliant! You put the " + NAMES[m.piece] + " where it can be taken, and it's still the strongest move. "; break;
        case "great": text += "Great find. This was the only move that keeps your position. Everything else was clearly worse. "; break;
        case "best": text += after.terminal === "mate" ? "Game over, that's checkmate. " : "That's the engine's top move. "; break;
        case "excellent": text += "Excellent, almost as strong as the top move. "; break;
        case "good": text += "A good, solid move. "; break;
        case "forced": text += "This was the only legal move. "; break;
        case "inaccuracy": text += "Inaccuracy. Not a disaster, but there was something better. "; break;
        case "mistake": text += "Mistake. This makes your position noticeably worse. "; break;
        case "miss": text += "Miss. Your opponent just slipped up, and this lets them off the hook. "; break;
        case "blunder": text += "Blunder. This throws away a lot. "; break;
      }
      if (["best", "great", "brilliant"].includes(cls) && best && best.pv.length >= 3 && isBest && !after.terminal) {
        const r1 = uciToMove(Chess, game.fens[i + 1], best.pv[1]);
        if (r1) {
          const c3 = new Chess(game.fens[i + 1]); c3.move(r1);
          const f = c3.move({ from: best.pv[2].slice(0, 2), to: best.pv[2].slice(2, 4), promotion: best.pv[2][4] || "q" });
          if (f && (f.captured || f.san.includes("+"))) text += `The point: if ${color === "w" ? "Black" : "White"} answers with ${say(r1)}, you follow up with ${say(f)}. `;
        }
      }
      if (["good", "inaccuracy", "mistake", "miss", "blunder", "excellent"].includes(cls) && bestMove) {
        text += "Better was " + say(bestMove) + ". ";
      }
      if (["inaccuracy", "mistake", "miss", "blunder"].includes(cls) && reply && !after.terminal) {
        const opp = color === "w" ? "Black" : "White";
        if (after.mate != null && after.mate > 0) text += `Now ${opp} has a forced checkmate in ${after.mate}, starting with ${say(reply)}. `;
        else if (reply.captured && VAL[reply.captured] >= 3) text += `Now ${opp} can play ${say(reply)}, winning your ${NAMES[reply.captured]}. `;
        else text += `${opp}'s best answer is ${say(reply)}. `;
      }
      if (!after.terminal) text += evalWords(evalWhite.cp, evalWhite.mate) + ".";
      out.push({ i, san: m.san, color, cls, loss, acc, text: text.trim(), best: bestMove, reply, evalWhite, uci });
    }
    return out;
  }

  function summary(rv) {
    const s = { w: { acc: 0, n: 0, counts: {} }, b: { acc: 0, n: 0, counts: {} } };
    for (const r of rv) {
      const p = s[r.color]; p.acc += r.acc; p.n++; p.counts[r.cls] = (p.counts[r.cls] || 0) + 1;
    }
    for (const k of ["w", "b"]) s[k].acc = s[k].n ? s[k].acc / s[k].n : 0;
    return s;
  }

  const api = { decodeTCN, gameIdFromLink, buildGame, makeEngine, analyseGame, review, summary, winPct, LABELS, NAMES, say, cap };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Core = api;
})(typeof self !== "undefined" ? self : this);
