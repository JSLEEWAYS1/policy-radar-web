// 웨이즈원 정책 레이더 — 회원 가입·승인·데이터 열람
// 데이터는 회원 서버(Supabase)에서 '승인된 회원'에게만 내려온다(서버의 행 단위 보안 규칙으로 막음).
const CFG = window.RADAR_CONFIG || {};
const LIBS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.110.1/+esm',
  'https://esm.sh/@supabase/supabase-js@2.110.1'
];
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const fmt = t => t ? new Date(t).toLocaleString('ko-KR', {timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'}) : '—';
const HERE = location.origin + location.pathname;

let sb = null, me = null, opened = false, users = [], aFilter = 'pending';

function gate(name, opts = {}) {
  $('#app').hidden = true; $('#gate').hidden = false;
  $$('#gate section[data-g]').forEach(s => s.hidden = s.dataset.g !== name);
  if (!opts.keepMsg) msg('');
}
function msg(text, kind = '') { const m = $('#gmsg'); m.textContent = text; m.className = 'gmsg ' + kind; }
function fail(e) { console.error(e); $('#gerr').textContent = humanErr(e); gate('error'); }
function humanErr(e) {
  const m = String(e?.message || e || '');
  if (/Invalid login credentials/i.test(m)) return '이메일 또는 비밀번호가 맞지 않습니다.';
  if (/already registered|already exists/i.test(m)) return '이미 가입된 이메일입니다. 로그인해 주세요.';
  if (/Email not confirmed/i.test(m)) return '이메일 인증이 끝나지 않았습니다. 받은편지함의 인증 메일을 확인해 주세요.';
  if (/Password should be|at least/i.test(m)) return '비밀번호가 너무 짧거나 단순합니다. 8자 이상으로 정해 주세요.';
  if (/rate limit|too many/i.test(m)) return '요청이 너무 잦습니다. 잠시 뒤에 다시 시도해 주세요.';
  if (/Failed to fetch|NetworkError|network/i.test(m)) return '서버에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도해 주세요.';
  return m || '알 수 없는 오류가 발생했습니다.';
}
async function loadLib() {
  for (const u of LIBS) { try { const m = await import(u); if (m.createClient) return m.createClient; } catch (e) { console.warn('lib', u, e); } }
  throw new Error('회원 서버 연결 모듈을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
}
const busy = (form, on) => $$('button', form).forEach(b => b.disabled = on);

async function init() {
  if (!CFG.supabaseUrl || !CFG.supabaseKey || /YOUR|여기에/.test(CFG.supabaseUrl + CFG.supabaseKey)) return gate('config');
  try {
    const createClient = await loadLib();
    sb = createClient(CFG.supabaseUrl, CFG.supabaseKey, {auth: {persistSession: true, autoRefreshToken: true, detectSessionInUrl: true}});
  } catch (e) { return fail(e); }
  sb.auth.onAuthStateChange((ev) => { if (ev === 'PASSWORD_RECOVERY') gate('recovery'); });
  const {data: {session}} = await sb.auth.getSession();
  if (location.hash.includes('type=recovery')) return gate('recovery');
  if (!session) return gate('auth');
  enter(session.user);
}

async function enter(user) {
  gate('loading', {keepMsg: true});
  const {data: p, error} = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
  if (error) return fail(error);
  me = p || {id: user.id, email: user.email, name: user.user_metadata?.name || '', status: 'pending', role: 'member'};
  if (me.status === 'pending') {
    $('#pend-name').textContent = me.name || me.email;
    $('#pend-info').innerHTML = [['이메일', me.email], ['소속', [me.org, me.dept].filter(Boolean).join(' · ')], ['신청일', fmt(me.created_at)]]
      .filter(r => r[1]).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    return gate('pending', {keepMsg: true});
  }
  if (me.status !== 'approved') return gate('rejected');
  sb.rpc('touch_last_seen').then(() => {}, () => {});
  // 12/12 속도 개선: 레이더 데이터(약 3MB)는 바뀐 때만 받는다. 먼저 갱신 시각만 묻고, 이 브라우저에 같은 시각의 보관본이 있으면 그것으로 바로 연다.
  // 보관본은 이 회원 것 하나만 두고(다른 회원이 로그인하면 덮어씀), 로그아웃하면 지운다.
  msg('레이더 데이터를 확인하는 중…');
  const {data: h, error: e1} = await sb.from('radar').select('updated_at').eq('id', 1).maybeSingle();
  if (e1) return fail(e1);
  if (!h) return fail(new Error('아직 레이더 데이터가 올라오지 않았습니다. 첫 자동 갱신이 끝난 뒤 다시 열어 주세요.'));
  const c = await cacheGet();
  if (c && c.uid === user.id && c.updated_at === h.updated_at && c.data) { msg(''); return openApp(c.data); }
  msg(c && c.uid === user.id ? `새로 갱신된 레이더 데이터를 받는 중… (${fmt(h.updated_at)} 갱신분)` : '레이더 데이터를 받는 중… 처음 한 번은 몇 초 걸립니다.');
  const {data: r, error: e2} = await sb.from('radar').select('data, updated_at').eq('id', 1).maybeSingle();
  if (e2) return fail(e2);
  if (!r || !r.data) return fail(new Error('아직 레이더 데이터가 올라오지 않았습니다. 첫 자동 갱신이 끝난 뒤 다시 열어 주세요.'));
  msg('');
  cachePut({uid: user.id, updated_at: r.updated_at, data: r.data});
  openApp(r.data);
}

/* 레이더 데이터 보관(브라우저 IndexedDB). 보관이 막힌 브라우저(사생활 보호 창 등)에서는 조용히 건너뛰고 매번 받는다 */
const CDB = 'w1radar-cache', CST = 'radar';
let CDBH = null;
function cdb() { if (CDBH) return Promise.resolve(CDBH); return new Promise((res, rej) => { try { const q = indexedDB.open(CDB, 1); q.onupgradeneeded = () => q.result.createObjectStore(CST); q.onsuccess = () => res(CDBH = q.result); q.onerror = () => rej(q.error); q.onblocked = () => rej(new Error('blocked')); } catch (e) { rej(e); } }); }
async function cacheGet() { try { const db = await cdb(); return await new Promise(res => { const q = db.transaction(CST).objectStore(CST).get('cur'); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); } catch (e) { return null; } }
async function cachePut(v) { try { const db = await cdb(); await new Promise(res => { const t = db.transaction(CST, 'readwrite'); t.objectStore(CST).put(v, 'cur'); t.oncomplete = t.onerror = t.onabort = () => res(); }); } catch (e) {} }
// 로그아웃: 보관본을 먼저 비우고(지우기가 늦어져도 남지 않게) 연결을 닫은 뒤 보관소째 지운다
async function cacheClear() { await cachePut(null); try { if (CDBH) { CDBH.close(); CDBH = null; } await new Promise(res => { const q = indexedDB.deleteDatabase(CDB); q.onsuccess = q.onerror = q.onblocked = () => res(); }); } catch (e) {} }

// 수행 실적 「직접 등록」 저장소: 회원 서버의 track_manual 표(승인된 회원만 읽고 쓴다 — supabase/track_manual.sql).
// 표가 아직 없으면(관리자가 SQL을 실행하기 전) {ok:false, why:'setup'}을 돌려 화면이 안내만 보여 준다.
async function trackStore() {
  const T = () => sb.from('track_manual');
  const probe = await T().select('id').limit(1);
  if (probe.error) {
    const m = String(probe.error.code || '') + ' ' + String(probe.error.message || '');
    return {ok: false, why: /42P01|PGRST205|PGRST106|does not exist|schema cache/i.test(m) ? 'setup' : 'error'};
  }
  const chk = r => { if (r.error) { const e = new Error(r.error.message); e.code = r.error.code; throw e; } return r.data; };
  return {
    ok: true, canWrite: me?.status === 'approved',
    list: async () => chk(await T().select('id, data, updated_at').order('updated_at', {ascending: false}).limit(200)),
    add: async data => chk(await T().insert({data})),
    set: async (id, data) => chk(await T().update({data, updated_at: new Date().toISOString()}).eq('id', id)),
    del: async id => chk(await T().delete().eq('id', id))
  };
}
// 실적증명서: 회원 서버 파일함 track-certs(비공개)와 목록 표 track_certs. 승인된 회원만 올리고 열람·삭제한다(supabase/track_manual.sql).
// 파일 이름(한글)은 목록 표에만 두고, 파일함 경로는 영문·숫자로 만든다. 열람은 5분짜리 서명 주소로 연다.
async function certStore() {
  const T = () => sb.from('track_certs'), B = () => sb.storage.from('track-certs');
  const probe = await T().select('id').limit(1);
  if (probe.error) {
    const m = String(probe.error.code || '') + ' ' + String(probe.error.message || '');
    return {ok: false, why: /42P01|PGRST205|PGRST106|does not exist|schema cache/i.test(m) ? 'setup' : 'error'};
  }
  const chk = r => { if (r.error) { const e = new Error(r.error.message); e.code = r.error.code || r.error.statusCode; throw e; } return r.data; };
  const EXT = {'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg'};
  return {
    ok: true, canWrite: me?.status === 'approved',
    list: async () => chk(await T().select('id, target, path, name, type, size, created_at').order('created_at', {ascending: true}).limit(1000)),
    upload: async (target, file, type) => {
      const path = target.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + (EXT[type] || 'bin');
      chk(await B().upload(path, file, {contentType: type, upsert: false}));
      const r = await T().insert({target, path, name: String(file.name || '실적증명서').slice(0, 160), type, size: file.size});
      if (r.error) { await B().remove([path]); chk(r); }
    },
    url: async path => chk(await B().createSignedUrl(path, 300)).signedUrl,
    remove: async row => { chk(await B().remove([row.path])); chk(await T().delete().eq('id', row.id)); }
  };
}
// 제안서·발표자료 만들기 요청: 회원 서버의 proposal_req 표(supabase/proposal_req.sql). 회원은 요청만 남기고,
// 만드는 중·완료·실패 상태는 레이더 쪽 PC 작업 결과를 GitHub Actions가 되돌려 쓴다(서버가 회원 쓰기를 늘 「요청됨」으로 바꾼다).
async function proposalStore() {
  const T = () => sb.from('proposal_req');
  let revOn = null;   // 수정 요청 표(proposal_rev) 있음 true · 없음 false · 아직 모름 null
  const probe = await T().select('no').limit(1);
  if (probe.error) {
    const m = String(probe.error.code || '') + ' ' + String(probe.error.message || '');
    return {ok: false, why: /42P01|PGRST205|PGRST106|does not exist|schema cache/i.test(m) ? 'setup' : 'error'};
  }
  const chk = r => { if (r.error) { const e = new Error(r.error.message); e.code = r.error.code; throw e; } return r.data; };
  const kst = s => { const t = Date.parse(s); return isNaN(t) ? '' : new Date(t + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' '); };
  return {
    ok: true, canWrite: me?.status === 'approved', isAdmin: me?.status === 'approved' && me?.role === 'admin',   // 12/15 사업기획팀장: 제안서·사업계획서 만들기는 관리자만
    list: async () => {
      let r = await T().select('no, state, at, req, result, dl, cancel_at').order('at', {ascending: false}).limit(300);   // cancel_at: 만들기 취소(proposal_cancel.sql, 11/17)
      if (r.error) r = await T().select('no, state, at, req, result, dl').order('at', {ascending: false}).limit(300);  // proposal_cancel.sql 실행 전
      if (r.error) r = await T().select('no, state, at, result').order('at', {ascending: false}).limit(300);  // dl 칸 추가 전(proposal_fast.sql 실행 전)
      // req(사업명·발주처·마감 — 요청할 때 남긴 값)는 레이더 목록에서 빠진 사업도 「제안서 작성 사업」 칸에 이름이 보이게 함께 읽는다
      const REQ = ['title', 'org', 'opp', 'stage', 'budget', 'deadline'];
      // 수정 요청(11/30, supabase/proposal_rev.sql): 사업마다 회원이 남긴 수정 요청 글과 반영 상태. 표가 아직 없으면 빈 목록
      const RV = {};
      if (revOn !== false) {
        const v = await sb.from('proposal_rev').select('id, no, body, target, state, note, at, done_at, requested_by').order('at', {ascending: true}).limit(1000);
        if (v.error) { const m = String(v.error.code || '') + ' ' + String(v.error.message || ''); if (/42P01|PGRST205|PGRST106|does not exist|schema cache/i.test(m)) revOn = false; }
        else { revOn = true; (v.data || []).forEach(y => { (RV[y.no] = RV[y.no] || []).push({id: y.id, body: y.body, target: y.target, state: y.state, note: y.note || '',
          at: kst(y.at), doneAt: y.done_at ? kst(y.done_at) : '', mine: !!me && y.requested_by === me.id}); }); }
      }
      return (chk(r) || []).map(x => { const q = x.req && typeof x.req === 'object' ? x.req : {}; const base = {};
        REQ.forEach(k => { if (typeof q[k] === 'string') base[k] = q[k]; });
        if (q.firm && typeof q.firm === 'object') base.firm = q.firm;   // 제안사명(주관사·컨소사, 11/17)
        return Object.assign(base, x.result || {}, {no: x.no, state: x.state, at: kst(x.at), dl: Array.isArray(x.dl) ? x.dl : null,
          cancel: x.cancel_at ? kst(x.cancel_at).slice(5).replace('-', '/') : null, revs: RV[x.no] || []}); });
    },
    // 수정 요청 남기기·철회(11/30): 서버(proposal_rev_guard)가 상태를 «접수»로 두고, 레이더 쪽 제작 실행이 반영한 뒤 상태·메모를 되돌려 쓴다
    revOk: () => revOn === true,
    rev: async (no, body, target) => { if (revOn !== true) { const e = new Error('수정 요청 서버 설정 전'); e.code = 'setup'; throw e; }
      chk(await sb.from('proposal_rev').insert({no, body, target})); },
    revDel: async id => { const d = chk(await sb.from('proposal_rev').delete().eq('id', id).eq('state', 'queued').select('id'));
      if (!Array.isArray(d) || !d.length) { const e = new Error('이미 반영이 시작돼 철회할 수 없습니다'); e.code = 'late'; throw e; } },
    request: async (no, req) => chk(await T().upsert({no, req, state: 'queued'}, {onConflict: 'no'})),
    // 만들기 취소(11/17): 요청됨·만드는 중인 요청에 취소 시각만 남긴다 — 서버(proposal_req_guard)가 그 칸만 받고, 레이더 쪽이 다음 단계에서 멈춘다
    cancel: async no => { const d = chk(await T().update({cancel_at: new Date().toISOString()}).eq('no', no).in('state', ['queued', 'working']).select('no, cancel_at'));
      if (!Array.isArray(d) || !d.length || !d[0].cancel_at) { const e = new Error('취소 기능 서버 설정 전'); e.code = 'setup'; throw e; } },
    // 제안사명 고치기(11/17): 요청됨·만드는 중에도 req.firm만 바꿀 수 있다(서버가 그 칸만 합친다)
    firm: async (no, firm) => { const d = chk(await T().update({req: {firm}}).eq('no', no).in('state', ['queued', 'working']).select('no, req'));
      const got = Array.isArray(d) && d[0] && d[0].req && d[0].req.firm;
      // 서버(jsonb)는 칸 순서를 바꿔 돌려주므로 칸별로 비교한다(11/17)
      if (!got || got.lead !== firm.lead || JSON.stringify(got.cons || []) !== JSON.stringify(firm.cons || []) || !!got.light !== !!firm.light
          || (got.strategy || '') !== (firm.strategy || '') || (got.rr || '') !== (firm.rr || '')) { const e = new Error('제안사명 서버 설정 전'); e.code = 'setup'; throw e; } },   // 핵심전략·R&R(12/14)도 맞았는지 본다
    // 초안 내려받기: 비공개 파일함 proposal-out의 5분짜리 서명 주소(파일 이름은 한글 원래 이름으로 저장되게)
    url: async (path, name) => chk(await sb.storage.from('proposal-out').createSignedUrl(path, 300, {download: name || true})).signedUrl
  };
}
// 제안요청서 올리기(2026-11-13): 나라장터에 제안요청서가 첨부되지 않는 공공사업(한국도로공사 등)은 팀원이 그 기관 전자조달에서 받은 파일을
// 「기타 공공사업」 탭에서 올린다. 비공개 파일함 rfp-in + 목록 표 rfp_uploads(supabase/rfp_upload.sql). 승인된 회원만 올리고 목록을 본다.
// 올린 뒤 상태(올림 → 글 뽑음 → 반영 완료 / 실패)는 GitHub Actions 「제안요청서 글 뽑기」와 학습 작업이 바꾼다. 지우기는 자기가 올린 것만.
// 자료 종류(제안요청서 rfp · 과업지시서 sow · 입찰공고문 notice, 11/13)는 파일함 경로 앞머리 「<공고번호>/<종류>-…」에 담는다(표를 고치지 않으려고).
async function rfpStore() {
  const T = () => sb.from('rfp_uploads'), B = () => sb.storage.from('rfp-in');
  const probe = await T().select('id').limit(1);
  if (probe.error) {
    const m = String(probe.error.code || '') + ' ' + String(probe.error.message || '');
    return {ok: false, why: /42P01|PGRST205|PGRST106|does not exist|schema cache/i.test(m) ? 'setup' : 'error'};
  }
  const chk = r => { if (r.error) { const e = new Error(r.error.message); e.code = r.error.code || r.error.statusCode; throw e; } return r.data; };
  const MIME = {hwp: 'application/x-hwp', hwpx: 'application/hwp+zip', pdf: 'application/pdf'};
  return {
    ok: true, canWrite: me?.status === 'approved',
    list: async () => (chk(await T().select('id, target, key, org, path, name, state, msg, chars, created_at, created_by').order('created_at', {ascending: false}).limit(500)) || [])
      .map(({created_by, ...r}) => Object.assign(r, {mine: !!me && created_by === me.id})),
    upload: async (target, key, file, org, kind) => {
      const ext = String((String(file.name || '').match(/\.(hwpx|hwp|pdf)$/i) || [])[1] || '').toLowerCase();
      if (!MIME[ext]) throw new Error('HWP·HWPX·PDF 파일만 올릴 수 있습니다');
      if (file.size > 50 * 1024 * 1024) throw new Error('50MB 이하 파일만 올릴 수 있습니다');
      if (!/^[A-Za-z0-9-]{5,40}$/.test(String(target || ''))) throw new Error('공고번호가 올바르지 않습니다');
      const k = ['rfp', 'sow', 'notice'].includes(kind) ? kind : 'rfp';
      const path = target + '/' + k + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
      // 한컴오피스가 깔린 PC는 HWP를 application/haansofthwp로 알려 파일함이 거절한다(11/13).
      // File(Blob)을 그대로 넘기면 그 종류가 쓰이므로, 바이트(ArrayBuffer)로 넘겨 종류를 확장자 값(contentType)으로 고정한다
      const bytes = await file.arrayBuffer();
      try { chk(await B().upload(path, bytes, {contentType: MIME[ext], upsert: false})); }
      catch (e) { throw new Error(/mime type/i.test(e.message) ? '파일 종류를 서버가 받지 않았습니다(' + ext.toUpperCase() + ') — 관리자에게 알려 주세요' : e.message); }
      const r = await T().insert({target, key: key ? String(key).slice(0, 120) : null, org: String(org || '한국도로공사').slice(0, 60), path,
        name: String(file.name || '제안요청서').slice(0, 160), type: MIME[ext], size: file.size});
      if (r.error) { await B().remove([path]); chk(r); }
    },
    remove: async row => { chk(await T().delete().eq('id', row.id)); if (row.path) await B().remove([row.path]); }
  };
}
// 제안서 만들 때 참고할 자료(12/29 사업기획팀장): 주관사 템플릿·스토리보드 등. 비공개 파일함 proposal-ref + 목록 표 proposal_ref(supabase/proposal_ref.sql).
// 관리자만 올리고 지운다. 올린 뒤 GitHub Actions가 제작 실행에 넘기면 상태가 «전달됨»으로 바뀐다.
async function refStore() {
  const T = () => sb.from('proposal_ref'), B = () => sb.storage.from('proposal-ref');
  const probe = await T().select('id').limit(1);
  if (probe.error) {
    const m = String(probe.error.code || '') + ' ' + String(probe.error.message || '');
    return {ok: false, why: /42P01|PGRST205|PGRST106|does not exist|schema cache/i.test(m) ? 'setup' : 'error'};
  }
  const chk = r => { if (r.error) { const e = new Error(r.error.message); e.code = r.error.code || r.error.statusCode; throw e; } return r.data; };
  const O = 'application/vnd.openxmlformats-officedocument.';
  const MIME = {pdf: 'application/pdf', pptx: O + 'presentationml.presentation', ppt: 'application/vnd.ms-powerpoint', xlsx: O + 'spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
    docx: O + 'wordprocessingml.document', hwp: 'application/x-hwp', hwpx: 'application/hwp+zip', png: 'image/png', jpg: 'image/jpeg'};
  return {
    ok: true, canWrite: me?.status === 'approved' && me?.role === 'admin',
    list: async () => chk(await T().select('id, no, kind, path, name, size, state, msg, created_at').order('created_at', {ascending: true}).limit(1000)) || [],
    upload: async (no, kind, file) => {
      let ext = String((String(file.name || '').match(/\.([a-z0-9]+)$/i) || [])[1] || '').toLowerCase(); if (ext === 'jpeg') ext = 'jpg';
      if (!MIME[ext]) throw new Error('PPT·엑셀·PDF·한글·워드(docx)·그림 파일만 올릴 수 있습니다');
      if (!file.size) throw new Error('빈 파일입니다');
      if (file.size > 50 * 1024 * 1024) throw new Error('50MB 이하 파일만 올릴 수 있습니다');
      if (!/^[A-Za-z0-9-]{5,40}$/.test(String(no || ''))) throw new Error('공고번호가 올바르지 않습니다');
      const path = no + '/' + (kind === 'template' ? 'template' : 'ref') + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
      chk(await B().upload(path, await file.arrayBuffer(), {contentType: MIME[ext], upsert: false}));   // 바이트로 넘겨 파일 종류를 확장자 값으로 고정(제안요청서 올리기와 같은 까닭)
      const r = await T().insert({no, kind: kind === 'template' ? 'template' : 'ref', path, name: String(file.name).slice(-160), size: file.size});
      if (r.error) { await B().remove([path]); chk(r); }
    },
    remove: async row => { chk(await T().delete().eq('id', row.id)); if (row.path) await B().remove([row.path]); }
  };
}
// 사업계획서 만들기·세부 과제(RFP) 목록 읽기(12/14 사업기획팀장 «연구개발 및 기업지원에서 사업계획서 작성이 … 홈페이지에서는 왜 그 기능이 없어?»):
// 회원 서버의 plan_req·rfp_list 표(supabase/plan_req.sql). 회원은 요청·작성 취소만 남기고, 작성 중·완료·보류·실패와 과제 목록은
// 레이더 쪽(PC 작업 → 공용 저장소 → 「홈페이지 제안서 요청 연결」 → GitHub Actions)이 되돌려 쓴다.
async function planStore() {
  const T = () => sb.from('plan_req'), L = () => sb.from('rfp_list');
  const probe = await T().select('id').limit(1);
  if (probe.error) {
    const m = String(probe.error.code || '') + ' ' + String(probe.error.message || '');
    return {ok: false, why: /42P01|PGRST205|PGRST106|does not exist|schema cache/i.test(m) ? 'setup' : 'error'};
  }
  const chk = r => { if (r.error) { const e = new Error(r.error.message); e.code = r.error.code; throw e; } return r.data; };
  const kst = s => { const t = Date.parse(s); return isNaN(t) ? '' : new Date(t + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' '); };
  const REQ = ['title', 'kind', 'url', 'agency', 'ministry', 'close', 'role', 'partners', 'rr', 'pick', 'memo', 'rfp', 'strategy'];
  return {
    ok: true, canWrite: me?.status === 'approved', isAdmin: me?.status === 'approved' && me?.role === 'admin',   // 12/15 사업기획팀장: 제안서·사업계획서 만들기는 관리자만
    list: async () => {
      const [p, l] = await Promise.all([T().select('id, state, at, req, result, cancel_at').order('at', {ascending: false}).limit(300),
                                        L().select('id, state, at, result').order('at', {ascending: false}).limit(300)]);
      const plans = (chk(p) || []).map(x => { const q = x.req && typeof x.req === 'object' ? x.req : {}, base = {};
        REQ.forEach(k => { if (q[k] != null) base[k] = q[k]; });
        return Object.assign(base, x.result || {}, {id: x.id, state: x.state, at: kst(x.at), cancel: x.cancel_at ? kst(x.cancel_at).slice(5).replace('-', '/') : null}); });
      const rfps = (l.error ? [] : (l.data || [])).map(x => Object.assign({}, x.result || {}, {id: x.id, state: x.state, at: (x.result && x.result.at) || kst(x.at)}));
      return {plans, rfps};
    },
    request: async (id, req) => chk(await T().upsert({id, req, state: 'queued'}, {onConflict: 'id'})),
    cancel: async id => { const d = chk(await T().update({cancel_at: new Date().toISOString()}).eq('id', id).in('state', ['queued', 'working']).select('id, cancel_at'));
      if (!Array.isArray(d) || !d.length || !d[0].cancel_at) { const e = new Error('이미 작성이 끝났거나 취소할 수 없습니다'); e.code = 'late'; throw e; } },
    rfpAsk: async id => chk(await L().upsert({id, state: 'queued'}, {onConflict: 'id'}))
  };
}
window.W1STORE = {trackManual: trackStore, trackCerts: certStore, proposalReq: proposalStore, rfpUploads: rfpStore, planReq: planStore, proposalRefs: refStore};

function openApp(D) {
  $('#gate').hidden = true; $('#app').hidden = false;
  $('#who').textContent = `${me.name || me.email}${me.role === 'admin' ? ' · 관리자' : ''}`;
  if (!opened) { window.renderRadar(D); opened = true; }
  if (me.role === 'admin') { $('#b-admin').hidden = false; refreshPending(); }
  route();
}

function route() {
  const adm = location.hash === '#admin' && me?.role === 'admin';
  $('#admin').hidden = !adm; $('#radar').hidden = adm;
  if (adm) { window.scrollTo({top: 0}); loadUsers(); }
}
window.addEventListener('hashchange', () => { if (opened) route(); });

/* ── 로그인·가입·재설정 ── */
function authTab(t) {
  $$('.gtabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.t === t)));
  $$('#gate form[data-f]').forEach(f => f.hidden = f.dataset.f !== t);
  msg('');
  const first = $(`#gate form[data-f="${t}"] input`); if (first) first.focus();
}
document.addEventListener('click', e => {
  const t = e.target.closest('[data-t]'); if (t) { e.preventDefault(); authTab(t.dataset.t); }
  if (e.target.closest('[data-out]')) { e.preventDefault(); signOut(); }
  if (e.target.closest('[data-reload]')) { e.preventDefault(); location.reload(); }
});
async function signOut() { await cacheClear(); try { await sb?.auth.signOut(); } catch (e) {} location.hash = ''; location.reload(); }

$('#f-login').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target;
  const email = f.email.value.trim(), password = f.password.value;
  if (!email || !password) return msg('이메일과 비밀번호를 입력해 주세요.', 'err');
  busy(f, true); msg('로그인하는 중…');
  const {data, error} = await sb.auth.signInWithPassword({email, password});
  busy(f, false);
  if (error) return msg(humanErr(error), 'err');
  msg(''); enter(data.user);
});

$('#f-signup').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target;
  const v = k => f[k].value.trim();
  if (!v('name') || !v('org') || !v('email')) return msg('이름·소속·이메일을 입력해 주세요.', 'err');
  if (f.password.value.length < 8) return msg('비밀번호는 8자 이상이어야 합니다.', 'err');
  if (f.password.value !== f.password2.value) return msg('비밀번호 확인이 일치하지 않습니다.', 'err');
  if (!f.agree.checked) return msg('내부 자료 보안 서약에 동의해 주세요.', 'err');
  busy(f, true); msg('가입 신청을 보내는 중…');
  const {data, error} = await sb.auth.signUp({email: v('email'), password: f.password.value,
    options: {emailRedirectTo: HERE, data: {name: v('name'), org: v('org'), dept: v('dept'), purpose: v('purpose')}}});
  busy(f, false);
  if (error) return msg(humanErr(error), 'err');
  if (!data.session) { f.reset(); return msg('가입 신청이 접수됐습니다. 받은편지함의 인증 메일을 확인한 뒤 관리자 승인을 기다려 주세요.', 'ok'); }
  msg('가입 신청이 접수됐습니다.', 'ok'); enter(data.user);
});

$('#f-forgot').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target; const email = f.email.value.trim();
  if (!email) return msg('이메일을 입력해 주세요.', 'err');
  busy(f, true);
  const {error} = await sb.auth.resetPasswordForEmail(email, {redirectTo: HERE});
  busy(f, false);
  if (error) return msg(humanErr(error), 'err');
  msg('재설정 메일을 보냈습니다. 메일이 오지 않으면 관리자에게 알려 주세요.', 'ok');
});

$('#f-newpw').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target;
  if (f.password.value.length < 8) return msg('비밀번호는 8자 이상이어야 합니다.', 'err');
  if (f.password.value !== f.password2.value) return msg('비밀번호 확인이 일치하지 않습니다.', 'err');
  busy(f, true);
  const {data, error} = await sb.auth.updateUser({password: f.password.value});
  busy(f, false);
  if (error) return msg(humanErr(error), 'err');
  history.replaceState(null, '', location.pathname);
  msg('비밀번호를 바꿨습니다.', 'ok'); enter(data.user);
});

/* ── 관리자: 회원 승인 ── */
$('#b-admin').addEventListener('click', () => { location.hash = 'admin'; });
$('#b-back').addEventListener('click', () => { location.hash = 'overview'; });

async function refreshPending() {
  const {count} = await sb.from('profiles').select('id', {count: 'exact', head: true}).eq('status', 'pending');
  const b = $('#pcount'); b.textContent = count || ''; b.hidden = !count;
}
async function loadUsers() {
  $('#ulist').innerHTML = '<div class="empty">회원 목록을 불러오는 중…</div>';
  const {data, error} = await sb.from('profiles').select('*').order('created_at', {ascending: false});
  if (error) { $('#ulist').innerHTML = `<div class="empty">${esc(humanErr(error))}</div>`; return; }
  users = data || []; renderUsers(); refreshPending();
}
const ST = {pending: '승인 대기', approved: '승인', rejected: '거절'};
function renderUsers() {
  const n = k => users.filter(u => u.status === k).length;
  $('#astats').innerHTML = [['pending', '승인 대기', 'hot'], ['approved', '승인 회원', ''], ['rejected', '거절', '']]
    .map(([k, l, c]) => `<div class="kpi ${c}"><b>${n(k)}</b><span>${l}</span></div>`).join('');
  const kinds = [['pending', '승인 대기'], ['approved', '승인 회원'], ['rejected', '거절'], ['', '전체']];
  $('#aseg').innerHTML = kinds.map(([k, l]) => `<button type="button" data-k="${k}" aria-pressed="${String(k === aFilter)}">${l} <span class="mono small">${k ? n(k) : users.length}</span></button>`).join('');
  $$('#aseg button').forEach(b => b.addEventListener('click', () => { aFilter = b.dataset.k; renderUsers(); }));
  const list = users.filter(u => !aFilter || u.status === aFilter);
  $('#ulist').innerHTML = list.length ? list.map(u => {
    const self = u.id === me.id, acts = [];
    if (u.status !== 'approved') acts.push(`<button class="pri" data-act="approved">승인</button>`);
    if (u.status === 'pending') acts.push(`<button data-act="rejected">거절</button>`);
    if (u.status === 'approved' && !self) acts.push(`<button data-act="rejected">승인 취소</button>`);
    if (u.status === 'approved' && u.role !== 'admin') acts.push(`<button data-role="admin">관리자로 지정</button>`);
    if (u.role === 'admin' && !self) acts.push(`<button data-role="member">관리자 해제</button>`);
    return `<div class="urow" data-id="${esc(u.id)}">
      <div><div class="nm">${esc(u.name || '(이름 없음)')} <span class="tag st-${esc(u.status)}">${ST[u.status] || esc(u.status)}</span>${u.role === 'admin' ? ' <span class="tag new">관리자</span>' : ''}</div>
        <div class="sub">${esc(u.email)}</div></div>
      <div><div class="pur">${esc([u.org, u.dept].filter(Boolean).join(' · ') || '소속 미기재')}</div><div class="sub">${esc(u.purpose || '')}</div></div>
      <div class="sub">신청 ${esc(fmt(u.created_at))}<br>최근 접속 ${esc(fmt(u.last_seen_at))}</div>
      <div class="acts">${self ? '<span class="sub">본인 계정</span>' : ''}${acts.join('')}</div></div>`;
  }).join('') : '<div class="empty">해당하는 회원이 없습니다.</div>';
}
$('#ulist').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act],button[data-role]'); if (!b) return;
  const id = b.closest('.urow').dataset.id; const u = users.find(x => x.id === id);
  if (b.dataset.act === 'rejected' && u.status === 'approved' && !confirm(`${u.name || u.email}님의 이용 승인을 취소할까요? 바로 접근이 막힙니다.`)) return;
  b.disabled = true;
  const {error} = b.dataset.act
    ? await sb.rpc('admin_set_status', {target: id, new_status: b.dataset.act})
    : await sb.rpc('admin_set_role', {target: id, new_role: b.dataset.role});
  if (error) { alert(humanErr(error)); b.disabled = false; return; }
  loadUsers();
});

init().catch(fail);
