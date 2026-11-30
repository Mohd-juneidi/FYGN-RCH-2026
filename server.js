/*
 * From Idea to Venture · Complete Workshop — live interaction server (Session 01 polls and idea wall)
 * Zero dependencies. Node 18+.
 *
 *   PRESENTER_KEY  (required)  secret the presenter types once in presenter view
 *   PORT           (optional)  default 8080
 *   DATA_FILE      (optional)  where state is saved between restarts (default ./data/state.json)
 *
 * Participants: GET /            (mobile page, anonymous, no sign-up)
 * Projector:    GET /present     (the workshop deck, if public/present.html exists)
 * Streams:      GET /api/events?view=participant|screen|host&token=
 * Actions:      POST /api/vote, POST /api/idea, POST /api/host/login, POST /api/host/cmd
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = +process.env.PORT || 8080;
const KEY = (process.env.PRESENTER_KEY || '').trim();
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'state.json');
const PUB = path.join(__dirname, 'public');
const IDEA_MAX = 120;
const IDEA_CAP = 600;

if (!KEY) console.warn('[warn] PRESENTER_KEY is not set: presenter controls are disabled until it is.');

/* ---------- activity definitions (approved wording) ---------- */
const POLLS = {
  source: {
    q: 'Where would your next business idea come from?',
    options: [
      { k: 'A', label: 'Skills & Expertise' },
      { k: 'B', label: 'Problem Solving' },
      { k: 'C', label: 'Business Adaptation' },
      { k: 'D', label: 'Market Gaps' }
    ]
  },
  evidence: {
    q: 'Which response would give you the strongest confidence to move forward with your business?',
    options: [
      { k: 'A', label: 'Compliments', quote: '“Great idea! I really like it.”' },
      { k: 'B', label: 'Interest', quote: '“Send me more details.”' },
      { k: 'C', label: 'Intent', quote: '“Send me a proposal.”' },
      { k: 'D', label: 'Payment', quote: '“Here\'s my first month\'s payment.”' }
    ]
  }
};

/* ---------- state ---------- */
function freshPoll() { return { open: false, revealed: false, epoch: 1, votes: {} }; }
function freshIdeas() { return { open: false, deadline: 0, total: 60000, paused: false, remain: 0, wall: false, epoch: 1, seq: 0, list: [], byPid: {} }; }
let S = {
  activity: 'idle',          // idle | poll | ideas
  pollId: null,
  polls: { source: freshPoll(), evidence: freshPoll() },
  ideas: freshIdeas(),
  highlight: null
};
try {
  const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  if (saved && saved.polls && saved.ideas) { S = Object.assign(S, saved); console.log('[info] state restored from', DATA_FILE); }
} catch (e) { /* first start */ }
let saveT = null;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try { fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true }); fs.writeFileSync(DATA_FILE, JSON.stringify(S)); } catch (e) { console.warn('[warn] could not save state', e.message); }
  }, 600);
}

/* very small screen for obviously inappropriate words: such ideas are held for the presenter, never auto-shown */
const BAD = /\b(f+u+c+k\w*|sh[i1]t\w*|c+u+n+t\w*|b[i1]tch\w*|a+s+s+h+o+l+e\w*|d[i1]ck\w*|p[o0]rn\w*|n[i1]gg\w*|fag\w*|wh[o0]re\w*|slut\w*|rape\w*|nazi\w*|kill\s+(yo)?u\w*|sex\w*)\b/i;

function counts(p) { const c = [0, 0, 0, 0]; for (const k in p.votes) { const o = p.votes[k]; if (o >= 0 && o < 4) c[o]++; } return c; }
function total(p) { return Object.keys(p.votes).length; }
const now = () => Date.now();

/* ---------- views ---------- */
const clients = new Set(); // {res, view}
function participantsOnline() { let n = 0; for (const c of clients) if (c.view === 'participant') n++; return n; }

function viewParticipant() {
  const out = { t: now(), activity: S.activity, poll: null, ideas: { open: S.ideas.open, deadline: S.ideas.deadline, total: S.ideas.total, paused: !!S.ideas.paused, remain: S.ideas.remain || 0, epoch: S.ideas.epoch } };
  if (S.activity === 'poll' && S.pollId) {
    const p = S.polls[S.pollId], d = POLLS[S.pollId];
    out.poll = { id: S.pollId, epoch: p.epoch, open: p.open, q: d.q, options: d.options };
  }
  return out;
}
function viewScreen() {
  const polls = {};
  for (const id in S.polls) {
    const p = S.polls[id];
    polls[id] = { open: p.open, revealed: p.revealed, epoch: p.epoch, total: total(p), counts: p.revealed ? counts(p) : null };
  }
  return {
    t: now(), activity: S.activity, pollId: S.pollId, polls, joined: participantsOnline(),
    ideas: {
      open: S.ideas.open, deadline: S.ideas.deadline, total: S.ideas.total, paused: !!S.ideas.paused, remain: S.ideas.remain || 0, wall: S.ideas.wall, epoch: S.ideas.epoch,
      count: S.ideas.list.length,
      list: S.ideas.list.filter(i => !i.hidden && !i.held).map(i => ({ id: i.id, text: i.text }))
    },
    highlight: S.highlight
  };
}
function viewHost() {
  const v = viewScreen();
  for (const id in S.polls) v.polls[id].counts = counts(S.polls[id]);
  v.ideas.list = S.ideas.list.map(i => ({ id: i.id, text: i.text, hidden: !!i.hidden, held: !!i.held, at: i.at }));
  v.host = true;
  return v;
}
function payload(view) { return view === 'host' ? viewHost() : view === 'screen' ? viewScreen() : viewParticipant(); }

let bT = null;
function broadcast() {
  save();
  if (bT) return;
  bT = setTimeout(() => {
    bT = null;
    const cache = {};
    for (const c of clients) {
      if (!cache[c.view]) cache[c.view] = 'data: ' + JSON.stringify(payload(c.view)) + '\n\n';
      try { c.res.write(cache[c.view]); } catch (e) { /* dropped */ }
    }
  }, 120);
}
setInterval(() => { for (const c of clients) { try { c.res.write(': ping\n\n'); } catch (e) {} } }, 20000);
// participant count changes are pushed to screen/host every few seconds
let lastJoined = -1;
setInterval(() => { const n = participantsOnline(); if (n !== lastJoined) { lastJoined = n; broadcast(); } }, 3000);

/* ---------- presenter auth: key -> short-lived bearer tokens ---------- */
const tokens = new Map(); // token -> expiry
function safeEq(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
let failed = 0, lockUntil = 0;
function login(key) {
  if (!KEY) return { error: 'PRESENTER_KEY is not set on the server.' };
  if (now() < lockUntil) return { error: 'Too many attempts. Wait a minute.' };
  if (!safeEq(key || '', KEY)) { if (++failed >= 8) { lockUntil = now() + 60000; failed = 0; } return { error: 'Wrong presenter key.' }; }
  failed = 0;
  const tok = crypto.randomBytes(24).toString('hex');
  tokens.set(tok, now() + 1000 * 60 * 60 * 16);
  return { token: tok };
}
function authed(tok) { const e = tokens.get(tok || ''); return !!e && e > now(); }

/* ---------- host commands ---------- */
let ideaTimer = null;
function closeIdeasAt(deadline) {
  clearTimeout(ideaTimer);
  if (!deadline) return;
  ideaTimer = setTimeout(() => { if (S.ideas.open && now() >= S.ideas.deadline) { S.ideas.open = false; broadcast(); } }, Math.max(0, deadline - now() + 3000));
}
if (S.ideas.open && S.ideas.deadline) closeIdeasAt(S.ideas.deadline);

function cmd(c) {
  const poll = c.poll && S.polls[c.poll] ? c.poll : null;
  switch (c.cmd) {
    case 'openPoll':
      if (!poll) return 'unknown poll';
      for (const id in S.polls) if (id !== poll) S.polls[id].open = false;
      S.ideas.open = false;
      S.activity = 'poll'; S.pollId = poll; S.polls[poll].open = true; break;
    case 'closePoll': if (!poll) return 'unknown poll'; S.polls[poll].open = false; break;
    case 'reveal': if (!poll) return 'unknown poll'; S.polls[poll].open = false; S.polls[poll].revealed = true; break;
    case 'hideResults': if (!poll) return 'unknown poll'; S.polls[poll].revealed = false; break;
    case 'resetPoll': if (!poll) return 'unknown poll'; { const ep = S.polls[poll].epoch + 1; S.polls[poll] = freshPoll(); S.polls[poll].epoch = ep; } break;
    case 'startIdeas': {
      const secs = Math.max(10, Math.min(600, +c.seconds || 60));
      for (const id in S.polls) S.polls[id].open = false;
      S.activity = 'ideas'; S.ideas.open = true; S.ideas.paused = false; S.ideas.remain = 0; S.ideas.total = secs * 1000; S.ideas.deadline = now() + secs * 1000; closeIdeasAt(S.ideas.deadline); break;
    }
    case 'stopIdeas': S.ideas.open = false; S.ideas.paused = false; S.ideas.remain = 0; S.ideas.deadline = Math.min(S.ideas.deadline, now()); clearTimeout(ideaTimer); break;
    // pause keeps submissions open (people can finish typing); only the countdown stops
    case 'pauseIdeas': if (!S.ideas.open || S.ideas.paused) return 'the idea countdown is not running'; S.ideas.remain = Math.max(0, S.ideas.deadline - now()); S.ideas.paused = true; clearTimeout(ideaTimer); break;
    case 'resumeIdeas': if (!S.ideas.paused) return 'the idea countdown is not paused'; S.ideas.paused = false; S.ideas.open = true; S.ideas.deadline = now() + Math.max(1000, S.ideas.remain); S.ideas.remain = 0; closeIdeasAt(S.ideas.deadline); break;
    case 'resetTimer': clearTimeout(ideaTimer); S.ideas.open = false; S.ideas.paused = false; S.ideas.remain = 0; S.ideas.deadline = 0; break;
    case 'showWall': S.ideas.wall = !!c.on; if (!S.ideas.wall) S.highlight = null; break;
    case 'hideIdea': case 'showIdea': {
      const it = S.ideas.list.find(i => i.id === c.id); if (!it) return 'unknown idea';
      it.hidden = c.cmd === 'hideIdea'; if (c.cmd === 'showIdea') it.held = false;
      if (it.hidden && S.highlight === it.id) S.highlight = null; break;
    }
    case 'highlight': {
      if (c.id == null) { S.highlight = null; break; }
      const it = S.ideas.list.find(i => i.id === c.id); if (!it || it.hidden || it.held) return 'idea is not visible';
      S.highlight = S.highlight === c.id ? null : c.id; break;
    }
    case 'addIdea': { // presenter types an idea (e.g. one shouted from the room)
      const text = clean(c.text); if (!text) return 'empty idea';
      S.ideas.list.push({ id: ++S.ideas.seq, text, at: now(), pid: 'presenter' }); break;
    }
    case 'resetIdeas': { const ep = S.ideas.epoch + 1; clearTimeout(ideaTimer); S.ideas = freshIdeas(); S.ideas.epoch = ep; S.highlight = null; if (S.activity === 'ideas') S.activity = 'idle'; break; }
    case 'idle': S.activity = 'idle'; for (const id in S.polls) S.polls[id].open = false; S.ideas.open = false; break;
    case 'resetAll': {
      const e1 = S.polls.source.epoch + 1, e2 = S.polls.evidence.epoch + 1, e3 = S.ideas.epoch + 1;
      clearTimeout(ideaTimer);
      S = { activity: 'idle', pollId: null, polls: { source: freshPoll(), evidence: freshPoll() }, ideas: freshIdeas(), highlight: null };
      S.polls.source.epoch = e1; S.polls.evidence.epoch = e2; S.ideas.epoch = e3; break;
    }
    default: return 'unknown command';
  }
  broadcast();
  return null;
}
function clean(t) { return String(t || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, IDEA_MAX); }
const validPid = p => typeof p === 'string' && /^[a-zA-Z0-9_-]{12,64}$/.test(p);

/* ---------- http ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' };
function send(res, code, obj, extra) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS, extra || {}));
  res.end(body);
}
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Host-Token', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
function readBody(req) {
  return new Promise((resolve) => {
    let b = '', over = false;
    req.on('data', d => { b += d; if (b.length > 4096) { over = true; req.destroy(); } });
    req.on('end', () => { if (over) return resolve(null); try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}
function serveFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }

  if (req.method === 'GET') {
    if (p === '/' || p === '/join' || p === '/index.html') return serveFile(res, path.join(PUB, 'join.html'));
    if (p === '/present' || p === '/present/') return serveFile(res, path.join(PUB, 'present.html'));
    if (p === '/api/health') return send(res, 200, { ok: true, t: now(), keySet: !!KEY });
    if (p === '/api/events') {
      let view = u.searchParams.get('view');
      if (!['participant', 'screen', 'host'].includes(view)) view = 'participant';
      if (view === 'host' && !authed(u.searchParams.get('token'))) return send(res, 401, { error: 'presenter login required' });
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }, CORS));
      res.write('retry: 2000\n\n');
      res.write('data: ' + JSON.stringify(payload(view)) + '\n\n');
      const c = { res, view };
      clients.add(c);
      req.on('close', () => clients.delete(c));
      return;
    }
    if (p === '/api/state') { // polling fallback for networks that break streaming
      let view = u.searchParams.get('view');
      if (view === 'host') { if (!authed(req.headers['x-host-token'])) return send(res, 401, { error: 'login' }); }
      else if (view !== 'screen') view = 'participant';
      return send(res, 200, payload(view));
    }
    const safe = path.normalize(p).replace(/^([/\\])+/, '');
    if (/^[\w.-]+$/.test(safe) && fs.existsSync(path.join(PUB, safe))) return serveFile(res, path.join(PUB, safe));
    return send(res, 404, { error: 'not found' });
  }

  if (req.method === 'POST') {
    const b = await readBody(req);
    if (!b) return send(res, 400, { error: 'bad request' });

    if (p === '/api/vote') {
      if (!validPid(b.pid)) return send(res, 400, { error: 'bad participant id' });
      const poll = S.polls[b.poll];
      if (!poll || S.pollId !== b.poll || S.activity !== 'poll') return send(res, 409, { error: 'This poll is not active.' });
      if (!poll.open) return send(res, 409, { error: 'Voting is closed.' });
      const o = +b.option;
      if (!(o >= 0 && o < 4)) return send(res, 400, { error: 'bad option' });
      // one vote per phone: a second answer while the poll is open REPLACES the first (never counted twice)
      const prev = (b.pid in poll.votes) ? poll.votes[b.pid] : null;
      if (prev === o) return send(res, 200, { ok: true, duplicate: true, option: o, epoch: poll.epoch });
      poll.votes[b.pid] = o; broadcast();
      return send(res, 200, { ok: true, option: o, changed: prev !== null, epoch: poll.epoch });
    }
    if (p === '/api/idea') {
      if (!validPid(b.pid)) return send(res, 400, { error: 'bad participant id' });
      const I = S.ideas;
      if (!I.open || (!I.paused && now() > I.deadline + 3000)) return send(res, 409, { error: 'Idea submissions are closed.' });
      const text = clean(b.text);
      if (text.length < 2) return send(res, 400, { error: 'Please write your idea first.' });
      if (I.byPid[b.pid]) return send(res, 200, { ok: true, duplicate: true, epoch: I.epoch });
      if (I.list.length >= IDEA_CAP) return send(res, 429, { error: 'The wall is full.' });
      I.byPid[b.pid] = 1;
      I.list.push({ id: ++I.seq, text, at: now(), held: BAD.test(text) });
      broadcast();
      return send(res, 200, { ok: true, epoch: I.epoch });
    }
    if (p === '/api/host/login') {
      const r = login(b.key);
      return send(res, r.error ? 401 : 200, r);
    }
    if (p === '/api/host/cmd') {
      if (!authed(req.headers['x-host-token'])) return send(res, 401, { error: 'presenter login required' });
      const err = cmd(b);
      return send(res, err ? 400 : 200, err ? { error: err } : { ok: true });
    }
  }
  send(res, 404, { error: 'not found' });
});
server.keepAliveTimeout = 65000;
server.listen(PORT, () => console.log('[info] live server on :' + PORT));
