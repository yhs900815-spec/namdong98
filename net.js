'use strict';
// ===================== 남동 파이터즈 '98 — 온라인 대전 (2026-12-19) =====================
// 방식: 지연 락스텝 (delay-based lockstep)
//  - 두 컴퓨터가 똑같은 게임을 각자 돌리고, 틱(1/60초)마다 '입력'만 주고받는다.
//  - 내 입력은 D틱 뒤에 쓰도록 미리 보내고, 상대 입력이 아직 안 왔으면 그 틱에서 기다린다(멈춤).
//  - 게임 규칙은 같은 입력이면 같은 결과가 나와야 함 -> 연습용 키(G·R·T·W·E·Q)와 등장 건너뛰기는 온라인 중에 막음.
// 통신: claude.ai 아티팩트의 room 기능 (각자 presence에 최근 입력 30틱을 계속 실어 보냄. 빠져도 다음 것에 또 들어 있음)
//  - 아티팩트가 아닌 곳(로컬 서버)에서는 같은 브라우저의 두 탭끼리 BroadcastChannel로 시험 (주소 뒤 ?lag=80&drop=0.1 로 지연·손실 흉내)
const NET = {
  on: false, role: null, code: '', side: 0, D: 6, epoch: 0, tick: 0,
  L: [], R: [], sentF: -1, waitSince: 0, stalls: 0, rtt: 0, desync: false,
  myHash: {}, picksLocal: 'pyo', ready: 0, opp: null, oppPres: null, tr: null, msg: '',
};
// ---------- 채팅 (2026-12-20 사용자: 같이 하는 친구끼리 게임 아래에서 채팅) ----------
// 입력과 같은 presence에 내 최근 메시지 8개를 번호와 함께 실어 보냄. 받는 쪽은 처음 보는 번호만 추가 (빠져도 다음에 또 들어 있음)
// 받은 글은 textContent로만 넣음 (HTML로 해석하지 않음)
const CHAT = { cid: '', n: 0, mine: [], seen: {}, lastT: 0 };
const CHAT_MAX = 100;
const chatMyName = () => { try { return (localStorage.getItem('nf-name') || '').slice(0, 8); } catch { return ''; } };
const ROLE_TAG = { host: '1P', guest: '2P', spec: '구경' };
const chatName = p => { const nm = p && typeof p.nm === 'string' ? p.nm.replace(/\s+/g, ' ').trim().slice(0, 8) : ''; const tag = ROLE_TAG[p && p.role] || '?'; return nm ? nm + ' (' + tag + ')' : (tag === '구경' ? '구경꾼' : tag); };
function chatAdd(who, text, label) {
  const log = document.getElementById('chat-log'); if (!log) return;
  const row = document.createElement('div');
  const name = document.createElement('b');
  name.textContent = who === 'sys' ? '' : who === 'me' ? '나 (' + (ROLE_TAG[NET.role] || '') + ') ' : (label || '상대') + ' ';
  name.style.color = who === 'me' ? '#ffd27a' : label && /구경/.test(label) ? '#b8e08a' : '#7fd0ff';
  const body = document.createElement('span'); body.textContent = text;
  if (who === 'sys') body.style.color = '#889';
  row.append(name, body); log.appendChild(row);
  while (log.children.length > 200) log.removeChild(log.firstChild);
  log.scrollTop = log.scrollHeight;
}
function chatSend(text) {
  text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
  if (!text || !NET.tr) return false;
  const now = Date.now(); if (now - CHAT.lastT < 400) return false;   // 너무 빨리 연달아 보내기 막기
  CHAT.lastT = now; CHAT.n++; CHAT.mine.push([CHAT.n, text]); if (CHAT.mine.length > 8) CHAT.mine.shift();
  NET.tr.set({ ch: { c: CHAT.cid, m: CHAT.mine.map(x => x.slice()) } });
  chatAdd('me', text); return true;
}
function chatHear(p) {
  const ch = p && p.ch; if (!ch || typeof ch.c !== 'string' || ch.c.length > 20 || !Array.isArray(ch.m)) return;
  let last = CHAT.seen[ch.c] || 0;
  for (const it of ch.m.slice(-8)) {
    if (!Array.isArray(it) || !Number.isInteger(it[0]) || typeof it[1] !== 'string' || it[0] <= last) continue;
    const tx = it[1].slice(0, CHAT_MAX); last = it[0];
    const lb = chatName(p); chatAdd('opp', tx, lb);
    if (typeof say === 'function') say('💬 ' + lb + ': ' + tx);   // 대전 중에도 보이게 게임 아래 한 줄에도
  }
  CHAT.seen[ch.c] = last;
}

const NET_N = 30;   // 한 번에 실어 보내는 최근 입력 수 (중간에 몇 번 빠져도 괜찮게)

// ---------- 통신 (room 또는 로컬 시험) ----------
async function netTransport(code) {
  const name = 'nf-' + code;
  let room = null;
  if (window.claude && typeof window.claude.use === 'function') {
    try { room = await Promise.race([window.claude.use('room'), new Promise(r => setTimeout(() => r(null), 60000))]); } catch { room = null; }
  }
  if (room) {
    const nr = await room.join(name);
    const tr = { kind: 'room', pres: {}, onOther: () => {}, onLost: () => {},
      set(patch) { Object.assign(this.pres, patch); nr.presence(patch).catch(() => {}); },
      leave() { nr.leave().catch(() => {}); } };
    nr.onPeers(ch => {
      const others = ch.peers.filter(p => !p.sameTab && p.kind === 'viewer' && p.presence && p.presence.v === 1);
      for (const o of others) chatHear(o.presence);   // 채팅은 방 안 모두에게서
      NET.specN = others.filter(o => o.presence.role === 'spec').length;
      if (NET.role === 'spec') {   // 구경꾼: 방장·참가자 둘 다 봄
        const h = others.find(o => o.presence.role === 'host'), g = others.find(o => o.presence.role === 'guest');
        NET.specH = h ? h.presence : null; NET.specG = g ? g.presence : null;
        if (!h && NET.specHad) tr.onLost(); NET.specHad = !!h;
        specHear(); netUI(); return;
      }
      const want = NET.role === 'host' ? 'guest' : 'host';   // 구경꾼은 상대로 잡지 않음
      let o = others.find(p => p.peer === NET.opp && p.presence.role === want) || others.find(p => p.presence.role === want);
      if (o) { NET.opp = o.peer; tr.onOther(o.presence); }
      else if (NET.opp && !ch.peers.some(p => p.peer === NET.opp)) tr.onLost();
    }, e => { NET.msg = '연결 오류: ' + e.code; tr.onLost(); });
    return tr;
  }
  // 일반 웹 주소 (2026-12-21 사용자: claude.ai 로그인 없이 친구와): PeerJS 로 두 컴퓨터를 직접 연결 (WebRTC)
  const q = new URLSearchParams(location.search);
  const isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  if (typeof Peer === 'function' && (!isLocal || q.get('p2p'))) return p2pTransport(code);
  // 로컬 시험: 같은 브라우저의 다른 탭
  if (!isLocal) return null;
  const lag = +q.get('lag') || 0, drop = +q.get('drop') || 0;
  const bc = new BroadcastChannel(name);
  const T = msgTransport('local', m => { if (Math.random() < drop) return; setTimeout(() => bc.postMessage(m), lag); }, () => bc.close());
  bc.onmessage = e => T.recv(e.data);
  return T.tr;
}
// 메시지로 presence 를 주고받는 공통 부분 (로컬 시험·직접 연결이 같이 씀). post(m) = 보내기, recv(d) = 받은 것 처리
function msgTransport(kind, post, close) {
  const me = Math.random().toString(36).slice(2);
  const tr = { kind, me, pres: {}, onOther: () => {}, onLost: () => {}, dirty: false,
    set(patch) { Object.assign(this.pres, patch); this.dirty = true; },
    leave() { clearInterval(tr.iv); try { post({ me, bye: true }); } catch {} setTimeout(() => { try { close(); } catch {} }, 100); } };
  // 바뀐 게 있으면 바로(1/60초마다 확인), 없어도 1초마다 보냄 (구경꾼 수 세기·살아 있음 표시)
  let lastSend = 0;
  tr.iv = setInterval(() => { const now = Date.now(); if (!tr.dirty && now - lastSend < 1000) return; tr.dirty = false; lastSend = now; post({ me, pres: JSON.parse(JSON.stringify(tr.pres)) }); }, kind === 'local' ? 33 : 16);
  const peers = {};
  const countSpec = () => { const now = Date.now(); NET.specN = Object.values(peers).filter(q => q.pres.role === 'spec' && now - q.t < 4000).length; };
  const specRefresh = () => { let h = null, g = null; for (const k in peers) { const q = peers[k].pres; if (q.role === 'host') h = q; if (q.role === 'guest') g = q; } NET.specH = h; NET.specG = g; specHear(); };
  const recv = d => {
    if (!d || typeof d !== 'object' || d.me === me || typeof d.me !== 'string') return;
    if (d.bye) { const was = peers[d.me]; delete peers[d.me]; countSpec(); if (NET.role === 'spec') { if (was && was.pres.role === 'host') tr.onLost(); specRefresh(); netUI(); } else if (d.me === NET.opp) tr.onLost(); return; }
    if (!d.pres || d.pres.v !== 1) return;
    peers[d.me] = { pres: d.pres, t: Date.now() }; countSpec();
    chatHear(d.pres);
    if (NET.role === 'spec') { specRefresh(); if (!NET.on) netUI(); return; }
    if (d.pres.role !== (NET.role === 'host' ? 'guest' : 'host')) return;
    NET.opp = d.me; tr.onOther(d.pres);
  };
  return { tr, recv, peers };
}
// 직접 연결: 방장 = 'nf98-방코드' 이름으로 PeerJS 공개 중계 서버에 등록. 참가자·구경꾼은 방장에게 연결. 방장이 받은 것을 다른 사람에게 전달
const PEER_OPT = { debug: 0, config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] } };
async function p2pTransport(code) {
  const hostId = 'nf98-' + code.toLowerCase().replace(/[^a-z0-9]/g, ''), isHost = NET.role === 'host';
  const peer = await new Promise(res => {
    let p; try { p = isHost ? new Peer(hostId, PEER_OPT) : new Peer(PEER_OPT); } catch (e) { NET.p2pErr = 'start'; return res(null); }
    const to = setTimeout(() => { NET.p2pErr = 'timeout'; try { p.destroy(); } catch {} res(null); }, 20000);
    p.on('open', () => { clearTimeout(to); res(p); });
    p.on('error', e => { clearTimeout(to); NET.p2pErr = e && e.type; try { p.destroy(); } catch {} res(null); });
  });
  if (!peer) return null;
  const conns = new Set(), owner = new Map();   // owner: 연결 -> 그 연결로 들어온 사람(me)들
  const sendAll = (m, except) => { for (const c of conns) if (c !== except && c.open) try { c.send(m); } catch {} };
  const T = msgTransport('p2p', m => sendAll(m), () => peer.destroy());
  const hook = c => {
    conns.add(c); owner.set(c, new Set());
    c.on('data', d => { if (!d || typeof d.me !== 'string') return; owner.get(c).add(d.me); T.recv(d); if (isHost) sendAll(d, c); });   // 방장은 전달
    c.on('close', () => { conns.delete(c); for (const id of owner.get(c) || []) { const m = { me: id, bye: true }; T.recv(m); if (isHost) sendAll(m); } owner.delete(c); });
  };
  if (isHost) { peer.on('connection', c => c.on('open', () => hook(c))); return T.tr; }
  const ok = await new Promise(res => {
    const c = peer.connect(hostId, { serialization: 'json', reliable: true });
    const to = setTimeout(() => { NET.p2pErr = 'connect-timeout'; res(false); }, 15000);
    c.on('open', () => { clearTimeout(to); hook(c); res(true); });
    peer.on('error', e => { clearTimeout(to); NET.p2pErr = e && e.type; res(false); });
  });
  if (!ok) { try { peer.destroy(); } catch {} return null; }
  peer.on('disconnected', () => { try { peer.reconnect(); } catch {} });   // 중계 서버와만 끊긴 것 (상대와의 연결은 그대로)
  return T.tr;
}

// ---------- 방 만들기 / 참가 ----------
async function netOpen(role, code) {
  netClose();
  NET.p2pErr = null; NET.role = role; NET.code = code; NET.opp = null; NET.oppPres = null; NET.epoch = 0; NET.ready = 0; NET.rtt = 0; NET.msg = '연결하는 중…';
  netUI();
  const tr = await netTransport(code);
  if (!tr && NET.p2pErr) { const E = { 'unavailable-id': '이 방 코드는 이미 쓰이고 있어요. 다른 코드로 다시 만들어 주세요.', 'peer-unavailable': '그 코드의 방을 찾지 못했어요. 코드를 다시 확인해 주세요.', 'connect-timeout': '방장과 연결하지 못했어요. 회사·학교 인터넷이면 막혀 있을 수 있어요.', timeout: '연결 서버에 닿지 못했어요. 인터넷을 확인하고 다시 해 주세요.' }; NET.msg = E[NET.p2pErr] || ('연결하지 못했어요 (' + NET.p2pErr + ')'); NET.p2pErr = null; NET.role = null; netUI(); return; }
  if (!tr) { NET.msg = location.hostname.endsWith('claudeusercontent.com') ? '온라인 기능을 쓸 수 없어요. claude.ai에 로그인한 뒤 이 페이지를 새로고침해 주세요.' : '온라인 기능을 쓸 수 없어요 (claude.ai에서 연 게임에서만 됨)'; NET.role = null; netUI(); return; }
  NET.tr = tr;
  tr.onOther = p => netHear(p);
  tr.onLost = () => { if (NET.on) { NET.msg = role === 'spec' ? '방장이 나갔어요' : '상대가 나갔어요'; netEnd(); } else if (role === 'spec') NET.msg = '방장이 나갔어요'; NET.oppPres = null; netUI(); };
  CHAT.cid = Math.random().toString(36).slice(2, 10); CHAT.n = 0; CHAT.mine = [];
  NET.specH = NET.specG = null; NET.specHad = false; NET.specN = 0; NET.specCk = {}; NET.desync = false;
  if (role === 'spec') {
    tr.set({ v: 1, role, nm: chatMyName(), ch: { c: CHAT.cid, m: [] } });
    NET.msg = '구경하러 들어왔어요. 두 사람의 대전이 시작되면 보여요.';
    rState = 'select'; selPhase = 0; selVs = -1; selConf = [-999, -999]; selWasConf = [false, false];
    chatAdd('sys', '방 ' + code.toUpperCase() + '에 구경꾼으로 들어왔어요.');
    netUI(); return;
  }
  tr.set({ v: 1, role, nm: chatMyName(), pick: NET.picksLocal, rdy: 0, e: 0, pg: Date.now(), pe: 0, ch: { c: CHAT.cid, m: [] } });
  chatAdd('sys', '방 ' + code.toUpperCase() + '에 들어왔어요. 여기서 채팅할 수 있어요.');
  NET.msg = role === 'host' ? '방을 만들었어요. 친구에게 방 코드를 알려 주세요.' : '방에 들어왔어요. 방장을 기다리는 중…';
  // 같은 선택 화면을 함께 봄 (킹오브처럼, 2026-12-20). 방장 = 1P 빨강, 참가자 = 2P 파랑
  const me = role === 'guest' ? 1 : 0, gi = Math.max(0, ROSTER.indexOf(NET.picksLocal));
  rState = 'select'; selPhase = 0; selVs = -1; selConf = [-999, -999]; selWasConf = [false, false]; selCur[me] = gi;
  tr.set({ cur: gi });
  netUI();
  clearInterval(NET.pingIv);
  NET.pingIv = setInterval(() => { if (NET.tr && !NET.on) NET.tr.set({ pg: Date.now() }); }, 700);   // 지연 재기 (대전 중에는 입력이 대신함)
}
function netClose() {
  clearInterval(NET.pingIv);
  if (NET.tr) NET.tr.leave();
  NET.tr = null; NET.role = null; NET.opp = null; NET.oppPres = null;
  if (NET.on) netEnd();
}
// 상대 presence를 받음 (믿지 않고 하나하나 확인)
function netHear(p) {
  const prev = NET.oppPres; NET.oppPres = p;
  // 지연: 내가 보낸 시각(pg)을 상대가 돌려줌(pe)
  if (typeof p.pe === 'number' && p.pe > 0 && NET.tr && p.pe === NET.tr.pres.pg && p.pe !== NET.rttSeen) { NET.rttSeen = p.pe; const r = Date.now() - p.pe; NET.rtt = NET.rtt ? NET.rtt * 0.7 + r * 0.3 : r; }
  if (typeof p.pg === 'number' && NET.tr && NET.tr.pres.pe !== p.pg) NET.tr.set({ pe: p.pg });
  // 대전 시작 (방장이 정함)
  if (NET.role === 'guest' && p.st && typeof p.st.e === 'number' && p.st.e > NET.epoch && Array.isArray(p.st.picks)) {
    const [a, b] = p.st.picks;
    if (ROSTER.includes(a) && ROSTER.includes(b) && Number.isInteger(p.st.D) && p.st.D >= 2 && p.st.D <= 20) netStart(p.st.e, [a, b], p.st.D);
  }
  // 상대가 다시 고르기를 누름
  if (NET.on && p.sel === NET.epoch) {
    if (p.sr === 1 || (NET.tr && NET.tr.pres.sel === NET.epoch)) { netToSelect(); return; }
    if (!prev || prev.sel !== p.sel) { NET.msg = '상대가 캐릭터를 다시 고르자고 해요. [캐릭터 다시 고르기]를 누르면 넘어가요.'; say(NET.msg); netUI(); }
  }
  // 입력
  if (NET.on && p.e === NET.epoch && Number.isInteger(p.f) && Array.isArray(p.i)) {
    for (let k = 0; k < p.i.length; k++) { const f = p.f - (p.i.length - 1 - k); const b = p.i[k]; if (f >= 0 && NET.R[f] === undefined && Number.isInteger(b) && b >= 0 && b < 512) NET.R[f] = b; }
  }
  // 동기화 확인: 같은 틱의 게임 상태 요약이 다르면 어긋남
  if (NET.on && p.e === NET.epoch && p.ck && Number.isInteger(p.ck.t) && NET.myHash[p.ck.t] !== undefined && NET.myHash[p.ck.t] !== p.ck.h) NET.desync = true;
  if (NET.role === 'host') netMaybeStart();
  if (!prev || prev.pick !== p.pick || prev.rdy !== p.rdy || !NET.on) netUI();
}
// 방장: 둘 다 준비되면 시작 신호
function netMaybeStart() {
  const p = NET.oppPres; if (!p || (NET.on && rState !== 'result')) return;   // 처음, 또는 경기 끝난 뒤 재대결
  const want = NET.epoch + 1;
  if (NET.ready === want && p.rdy === want && ROSTER.includes(p.pick)) {
    const D = Math.max(3, Math.min(15, Math.ceil(((NET.rtt || 120) / 2 + 50) / (1000 / 60))));
    NET.tr.set({ st: { e: want, picks: [NET.picksLocal, p.pick], D } });
    netStart(want, [NET.picksLocal, p.pick], D);
  }
}
function netStart(e, picks, D) {
  for (const id of picks) ensureChar(id);
  NET.on = true; NET.epoch = e; NET.D = D; NET.tick = 0; NET.L = []; NET.R = []; NET.sentF = -1; NET.waitSince = 0; NET.stalls = 0; NET.desync = false; NET.myHash = {};
  for (let f = 0; f < D; f++) { NET.L[f] = 0; NET.R[f] = 0; }
  NET.side = NET.role === 'host' ? 0 : 1;
  LOCAL_SIDE = NET.side; p2Ctl = 'remote';
  // 같은 입력 -> 같은 결과가 되도록 설정을 맞춤
  fxOn = true; slow = false; timerOn = true; dummyMode = 0;
  pick = picks; wins = [0, 0]; roundNo = 1; reset(); showMoves();
  // 둘 다 결정 -> 두 화면에 같은 VS 화면(150틱)을 락스텝으로 보여 준 뒤 시작 (selFinish가 다시 reset)
  selCur = [ROSTER.indexOf(picks[0]), ROSTER.indexOf(picks[1])]; selPhase = 2; rState = 'select'; selVs = 0;
  NET.tr.set({ e, f: D - 1, i: [], rdy: 0, sel: 0, sr: 0 });
  NET.ready = 0; NET.msg = '대전 중 · 결과 화면에서 둘 다 [재대결 준비]를 누르면 다시 붙어요 · C = 캐릭터 다시 고르기';
  say('온라인 대전 시작! ' + CHARS[picks[0]].name + ' vs ' + CHARS[picks[1]].name + ' · 나는 ' + (NET.side ? '2P (오른쪽)' : '1P (왼쪽)'));
  netUI();
}
// 온라인 캐릭터 다시 고르기 (2026-12-23 사용자). 결과 화면: 한 명만 눌러도 둘 다 선택 화면으로. 대전 중: 둘 다 눌러야 함 (혼자 판을 깨지 못하게)
function netReselect() {
  if (!NET.tr) return;
  if (NET.role === 'spec') { say('구경 중에는 고를 수 없어요'); return; }
  if (!NET.on) { NET.ready = 0; NET.tr.set({ rdy: 0 }); netUI(); return; }   // 이미 고르는 화면: 결정 취소
  const o = NET.oppPres, atRes = rState === 'result';
  NET.tr.set({ sel: NET.epoch, sr: atRes ? 1 : 0 });
  if (atRes || (o && o.sel === NET.epoch)) netToSelect();
  else { NET.msg = '다시 고르기를 신청했어요. 상대도 [캐릭터 다시 고르기]를 누르면 넘어가요.'; say(NET.msg); netUI(); }
}
function netToSelect() {
  NET.ready = 0; NET.waitSince = 0; netEnd();
  NET.msg = '캐릭터를 다시 고르세요 (← → 고르기, A 결정)'; say(NET.msg);
  const me = NET.role === 'guest' ? 1 : 0, gi = Math.max(0, ROSTER.indexOf(NET.picksLocal)); selCur[me] = gi;
  NET.tr.set({ rdy: 0, cur: gi, pick: NET.picksLocal }); netUI();
}
function netEnd() {
  NET.on = false; LOCAL_SIDE = 0; p2Ctl = 'cpu';
  rState = 'select'; selPhase = 0; reset(); rState = 'select'; selVs = -1; selConf = [-999, -999]; selWasConf = [false, false];
  netUI();
}

// ---------- 구경 (2026-12-20 사용자) ----------
// 구경꾼은 방장·참가자가 보내는 입력을 둘 다 받아서 같은 게임을 자기 화면에서 똑같이 돌림 (영상을 받는 게 아님)
// 대전 중간에 들어오면 처음 입력이 없어서 못 따라감 -> 다음 판(재대결)부터 보여 줌
function specHear() {
  if (NET.role !== 'spec') return;
  const h = NET.specH, g = NET.specG, okP = id => ROSTER.includes(id);
  // 새 판 시작 (방장이 정함)
  if (h && h.st && Number.isInteger(h.st.e) && h.st.e > NET.epoch && Array.isArray(h.st.picks) && okP(h.st.picks[0]) && okP(h.st.picks[1]) && Number.isInteger(h.st.D) && h.st.D >= 2 && h.st.D <= 20) {
    if (h.e === h.st.e && Number.isInteger(h.f) && Array.isArray(h.i)) {
      const first = h.f - h.i.length + 1;
      if (first <= h.st.D) specStart(h.st.e, h.st.picks, h.st.D);
      else { NET.epoch = h.st.e; NET.msg = '대전이 이미 진행 중이에요. 다음 판(재대결)부터 보여요.'; netUI(); }
    }
  }
  if (NET.on && [h, g].some(q => q && q.sel === NET.epoch) && ([h, g].some(q => q && q.sel === NET.epoch && q.sr === 1) || [h, g].every(q => q && q.sel === NET.epoch))) {
    netEnd(); NET.msg = '두 사람이 캐릭터를 다시 고르는 중이에요'; netUI(); return;
  }
  if (NET.on) {
    for (const [q, A, key] of [[h, NET.L, 'specHF'], [g, NET.R, 'specGF']]) {
      if (!q || q.e !== NET.epoch || !Number.isInteger(q.f) || !Array.isArray(q.i)) continue;
      for (let k = 0; k < q.i.length; k++) { const f = q.f - (q.i.length - 1 - k), b = q.i[k]; if (f >= NET.tick && A[f] === undefined && Number.isInteger(b) && b >= 0 && b < 512) A[f] = b; }
      NET[key] = Math.max(NET[key] || 0, q.f);
    }
    if (h && h.e === NET.epoch && h.ck && Number.isInteger(h.ck.t)) NET.specCk[h.ck.t] = h.ck.h;
  } else if (rState === 'select' && selVs < 0) {   // 고르는 화면: 두 사람 커서를 그대로
    const G = selGrid();
    [h, g].forEach((q, s) => { if (q && Number.isInteger(q.cur) && q.cur >= 0 && q.cur < G.length) selCur[s] = q.cur; });
  }
}
function specStart(e, picks, D) {
  NET.on = true; NET.epoch = e; NET.D = D; NET.tick = 0; NET.L = []; NET.R = []; NET.waitSince = 0; NET.stalls = 0; NET.desync = false; NET.myHash = {}; NET.specCk = {}; NET.specHF = NET.specGF = 0;
  for (let f = 0; f < D; f++) { NET.L[f] = 0; NET.R[f] = 0; }
  NET.side = 0; LOCAL_SIDE = -1; p2Ctl = 'remote';   // 내 키보드는 어느 쪽도 안 움직임
  fxOn = true; slow = false; timerOn = true; dummyMode = 0;
  pick = picks; wins = [0, 0]; roundNo = 1; reset(); showMoves();
  selCur = [ROSTER.indexOf(picks[0]), ROSTER.indexOf(picks[1])]; selPhase = 2; rState = 'select'; selVs = 0;
  NET.msg = '구경 중 · ' + CHARS[picks[0]].name + ' (1P) vs ' + CHARS[picks[1]].name + ' (2P)';
  say('구경 시작! ' + CHARS[picks[0]].name + ' vs ' + CHARS[picks[1]].name);
  specHear(); netUI();
}
// 구경꾼이 많이 뒤처졌는지 (그러면 한 화면에 몇 틱 더 돌려 따라잡음)
const netSpecBehind = () => NET.role === 'spec' && Math.min(NET.specHF || 0, NET.specGF || 0) - NET.tick > NET.D + 12;

// ---------- 매 틱 (루프에서 부름) ----------
// 이번 틱을 진행해도 되면 true. 내 입력은 D틱 뒤 몫을 지금 읽어 보내 둠
function netCanStep() {
  // 캐릭터 그림을 아직 받는 중이면 이 틱을 시작하지 않음 (2026-12-21 필요할 때 받기). 상대에게 ld:0 을 알려 20초 끊김 판정을 멈춤
  if (typeof charsReady === 'function' && !charsReady(pick)) {
    if (NET.tr && NET.tr.pres.ld !== 0 && NET.role !== 'spec') NET.tr.set({ ld: 0 });
    NET.waitSince = 0; loadGateMsg(); return false;
  }
  if (NET.tr && NET.tr.pres.ld === 0) NET.tr.set({ ld: 1 });
  if (typeof loadGateDone === 'function') loadGateDone();
  if (NET.role === 'spec') {
    if (NET.L[NET.tick] !== undefined && NET.R[NET.tick] !== undefined) { NET.waitSince = 0; return true; }
    const now = performance.now(); if (!NET.waitSince) NET.waitSince = now;
    if ((NET.specH && NET.specH.ld === 0) || (NET.specG && NET.specG.ld === 0)) NET.waitSince = now;   // 둘 중 누가 그림 받는 중
    if (now - NET.waitSince > 8000) { NET.msg = '구경 화면이 따라가지 못했어요. 다음 판부터 다시 보여요.'; netEnd(); }
    return false;
  }
  const fNew = NET.tick + NET.D;
  if (NET.L[fNew] === undefined) {
    NET.L[fNew] = kbBits();
    const from = Math.max(0, fNew - NET_N + 1), arr = [];
    for (let f = from; f <= fNew; f++) arr.push(NET.L[f] || 0);
    NET.tr.set({ e: NET.epoch, f: fNew, i: arr });
  }
  if (NET.R[NET.tick] === undefined) {
    const now = performance.now();
    if (!NET.waitSince) { NET.waitSince = now; NET.kaT = now; }
    // 기다리는 중: 보낸 게 빠졌을 수 있으니 0.1초마다 내 최근 입력을 다시 보냄 (둘 다 기다리다 멈추는 것 방지)
    if (NET.oppPres && NET.oppPres.ld === 0) { NET.waitSince = now; if (msgEl) msgEl.textContent = '상대가 캐릭터 그림을 받는 중이에요…'; gateOn = true; }
    if (now - NET.waitSince > 20000) { NET.msg = '상대 응답이 20초 동안 없어서 대전을 끝냈어요'; netEnd(); return false; }
    if (now - NET.kaT > 100) { NET.kaT = now; NET.tr.set({ ka: Math.round(now) % 100000 }); }
    return false;
  }
  if (NET.waitSince) { if (performance.now() - NET.waitSince > 50) NET.stalls++; NET.waitSince = 0; }
  return true;
}
// 이 틱에 쓸 입력 (게임의 feed()가 부름)
function netBits(side) { return side === NET.side ? (NET.L[NET.tick] || 0) : (NET.R[NET.tick] || 0); }
// 한 틱 끝: 오래된 입력 지우고, 1초마다 상태 요약을 보내 서로 비교
function netAfterStep() {
  const t = NET.tick;
  if (rState !== NET.lastState) { NET.lastState = rState; netUI(); }   // 결과 화면이 되면 [재대결 준비] 버튼을 켬
  if (t % 60 === 0) {
    const s = [p1, p2].map(p => [p.x.toFixed(2), p.y ? p.y.toFixed(2) : 0, p.hp.toFixed(2), p.move, p.fi, p.pstock]).join('|') + '|' + rState + '|' + frameN + '|' + wins.join(',');
    let h = 5381; for (let k = 0; k < s.length; k++) h = ((h << 5) + h + s.charCodeAt(k)) | 0;
    NET.myHash[t] = h;
    if (NET.role === 'spec') { if (NET.specCk[t] !== undefined && NET.specCk[t] !== h) NET.desync = true; delete NET.specCk[t]; }
    else NET.tr.set({ ck: { t, h } });
    delete NET.myHash[t - 600];
  }
  delete NET.L[t - NET_N - 5]; delete NET.R[t - NET_N - 5];
  NET.tick++;
}

// ---------- 화면 (게임 아래 패널) ----------
function netUI() {
  const box = document.getElementById('netbox'); if (!box) return;
  const $ = id => document.getElementById(id);
  const inRoom = !!NET.role;
  document.body.classList.toggle('room', inRoom);   // 온라인 방: 채팅 입력칸까지 한 화면에 (index.html의 body.room)
  $('net-start').style.display = inRoom ? 'none' : '';
  const ci = $('chat-in'), cb = $('chat-send');
  if (ci) { ci.disabled = !inRoom; cb.disabled = !inRoom; ci.placeholder = inRoom ? (NET.oppPres ? '메시지 입력 후 Enter' : '상대가 들어오면 볼 수 있어요') : '온라인 방에 들어가면 채팅할 수 있어요'; }
  $('net-room').style.display = inRoom ? '' : 'none';
  $('net-msg').textContent = NET.msg || '';
  if (!inRoom) return;
  $('net-code').textContent = NET.code.toUpperCase();
  const spec = NET.role === 'spec';
  $('net-ready').style.display = spec ? 'none' : ''; $('net-hint').style.display = spec ? 'none' : '';
  if (spec) {
    const h = NET.specH, g = NET.specG, nm = q => q && ROSTER.includes(q.pick) ? CHARS[q.pick].name : '고르는 중';
    $('net-opp').textContent = '👀 구경 중 · 1P ' + (h ? chatName(h) + ' / ' + nm(h) : '없음') + ' · 2P ' + (g ? chatName(g) + ' / ' + nm(g) : '없음') + (NET.specN > 1 ? ' · 다른 구경꾼 ' + (NET.specN - 1) + '명' : '');
    return;
  }
  const o = NET.oppPres;
  $('net-opp').textContent = o ? ('상대 연결됨 · 상대 캐릭터: ' + (ROSTER.includes(o.pick) ? CHARS[o.pick].name : '?') + (o.rdy === NET.epoch + 1 ? ' · 준비 완료' : ' · 준비 전') + (NET.rtt ? ' · 왕복 지연 약 ' + Math.round(NET.rtt) + 'ms' : '')) : '상대를 기다리는 중… (같은 방 코드로 들어와야 해요)';
  if (NET.specN) $('net-opp').textContent += ' · 👀 구경 ' + NET.specN + '명';
  $('net-ready').disabled = !o || (NET.on && rState !== 'result');
  $('net-ready').textContent = NET.ready === NET.epoch + 1 ? '준비 취소' : (NET.epoch ? '재대결 준비' : '준비');
  $('net-pick').disabled = (NET.on && rState !== 'result') || NET.ready === NET.epoch + 1;
  $('net-pick').value = NET.picksLocal;
}
function netInitUI() {
  const info = document.getElementById('info');
  const box = document.createElement('div'); box.id = 'netbox';
  box.style.cssText = 'min-width:250px;border:2px solid #3a6ea5;border-radius:8px;padding:8px 12px;background:#101a26';
  box.innerHTML = '<h3 style="color:#7fd0ff">🌐 온라인 대전</h3>' +
    '<div id="net-start">친구와 같은 방 코드로 들어가면 대전할 수 있어요.<br>' +
    '<button id="net-host" type="button">방 만들기</button> 또는 코드 <input id="net-in" maxlength="6" size="6" style="text-transform:uppercase"> <button id="net-join" type="button">참가</button> <button id="net-watch" type="button">👀 구경</button></div>' +
    '<div id="net-room" style="display:none">방 코드: <b id="net-code" style="color:#ffe14a;font-size:16px;letter-spacing:2px"></b> <button id="net-leave" type="button">나가기</button><br>' +
    '<span style="display:none">내 캐릭터: <select id="net-pick"></select></span><span id="net-hint">게임 화면에서 ← → 로 고르고 A로 결정 · </span><button id="net-ready" type="button">준비</button><br><span id="net-opp"></span></div>' +
    '<div id="net-msg" style="color:#ff8"></div>';
  // 배치 (2026-12-20 사용자): 채팅 · 온라인 대전 · [캐릭터 다시 고르기 / 기술표 / 조작법 (위아래 한 칸)]
  info.insertBefore(box, info.firstChild);
  // 채팅 칸 (온라인 대전 칸 바로 옆)
  const cbx = document.createElement('div'); cbx.id = 'chatbox';
  cbx.style.cssText = 'min-width:250px;width:320px;border:2px solid #3a6ea5;border-radius:8px;padding:8px 12px;background:#101a26';
  cbx.innerHTML = '<h3 style="color:#7fd0ff">💬 채팅</h3>' +
    '<div id="chat-log" style="min-width:0;overflow-y:auto;background:#0a0f16;border:1px solid #234;border-radius:4px;padding:4px 6px;font-size:13px;word-break:break-all"></div>' +
    '<div style="min-width:0;display:flex;gap:6px;margin-top:6px"><input id="chat-in" maxlength="' + CHAT_MAX + '" style="flex:1;font:inherit" autocomplete="off"> <button id="chat-send" type="button">보내기</button></div>' +
    '<div style="min-width:0;margin-top:4px;font-size:12px;color:#99a">내 이름 <input id="chat-name" maxlength="8" size="8" style="font:inherit" placeholder="예: 형승" autocomplete="off"> (채팅에 보임, 8자까지)</div>';
  info.insertBefore(cbx, box);
  const sc = document.getElementById('sidecol') || document.getElementById('reselect'); if (sc) { sc.style.alignSelf = 'flex-start'; info.insertBefore(sc, box.nextSibling); }   // 다시 고르기 밑에 기술표·조작법 (2026-12-20 사용자)
  const ci = document.getElementById('chat-in');
  const send = () => { if (chatSend(ci.value)) ci.value = ''; };
  ci.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); send(); } else if (e.key === 'Escape') ci.blur(); });
  document.getElementById('chat-send').onclick = e => { send(); ci.focus(); };
  const cn = document.getElementById('chat-name'); cn.value = chatMyName();
  cn.addEventListener('change', () => { try { localStorage.setItem('nf-name', cn.value.trim().slice(0, 8)); } catch {} if (NET.tr) NET.tr.set({ nm: chatMyName() }); });
  cn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') cn.blur(); });
  const sel = document.getElementById('net-pick');
  for (const id of ROSTER) { const op = document.createElement('option'); op.value = id; op.textContent = CHARS[id].name; sel.appendChild(op); }
  sel.onchange = () => { NET.picksLocal = sel.value; if (NET.tr) NET.tr.set({ pick: sel.value }); sel.blur(); };
  const code4 = () => { const A = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; const r = crypto.getRandomValues(new Uint32Array(4)); for (const x of r) s += A[x % A.length]; return s; };
  document.getElementById('net-host').onclick = e => { e.target.blur(); netOpen('host', code4()); };
  const joinAs = role => e => { e.target.blur(); const c = document.getElementById('net-in').value.trim().toLowerCase(); if (!/^[a-z0-9]{3,6}$/.test(c)) { NET.msg = '방 코드를 확인해 주세요'; netUI(); return; } netOpen(role, c); };
  document.getElementById('net-join').onclick = joinAs('guest');
  document.getElementById('net-watch').onclick = joinAs('spec');
  document.getElementById('net-leave').onclick = e => { e.target.blur(); netClose(); NET.msg = '방에서 나왔어요'; netUI(); };
  document.getElementById('net-ready').onclick = e => {
    e.target.blur(); if (!NET.tr || NET.role === 'spec' || (NET.on && rState !== 'result')) return;
    NET.ready = NET.ready === NET.epoch + 1 ? 0 : NET.epoch + 1;
    NET.tr.set({ rdy: NET.ready, pick: NET.picksLocal });
    if (NET.role === 'host') netMaybeStart();
    netUI();
  };
  addEventListener('pagehide', () => { if (NET.tr) NET.tr.leave(); });   // 창을 닫으면 상대에게 나갔다고 알림
  netUI();
}
