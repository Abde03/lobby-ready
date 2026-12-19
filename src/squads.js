// Squad finder screen. Valorant ranked won't let a party of four queue, so
// this helps a group of four find a fifth: join a lobby that needs you, or
// post yours and pick from the players who ask to join.
//
// Data comes from squad-live.js (Supabase) when VITE_SUPABASE_URL and
// VITE_SUPABASE_KEY are set, and from squad-demo.js (simulated) otherwise.

import * as sfx from './audio.js';
import { RANKS, ROLES, REGIONS, LANGS, RIOT_ID, rankCode, clampRank, readyOf, pct, esc, mmss, ago } from './squad-common.js';
import { createDemoBackend } from './squad-demo.js';
import { postOnX, siteUrl } from './share.js';

const SB_URL = import.meta.env.VITE_SUPABASE_URL;
const SB_KEY = import.meta.env.VITE_SUPABASE_KEY;
const LIVE = Boolean(SB_URL && SB_KEY);
const OPEN_AFTER_LOGIN = 'lobby-ready/open-squads';

const REPORT_REASONS = ['Toxic or abusive', 'Spam or fake lobby', 'Cheating', 'Offensive name', 'Other'];
const MIC = '<svg class="mic" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>';
const ARROW = '<span class="cta-arrow" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12h13M13 6l6 6-6 6"/></svg></span>';

const meter = (level) => `<div class="meter">${[1, 2, 3].map((i) => `<i class="${i <= level ? 'on' : ''}"></i>`).join('')}</div>`;
const slots = (filled, mine = 0) => `<div class="slots">${Array.from({ length: 5 }, (_, i) => {
  const cls = i >= filled ? 'open' : i >= filled - mine ? 'me' : '';
  return `<i class="${cls}"></i>`;
}).join('')}</div>`;
const needText = (need, open) => (need.length ? `Need ${need.join(' + ')}` : `Need ${open === 1 ? 'a 5th' : `${open} players`} · any role`);
const article = (word) => (/^[AEIOU]/.test(word) ? 'an' : 'a');
const riotHtml = (riot) => {
  const [name, tag] = riot.split('#');
  return `${esc(name)}<span>#${esc(tag)}</span>`;
};

/** True once, right after coming back from Discord sign-in: main.js then opens this screen. */
export function returningFromLogin() {
  const yes = sessionStorage.getItem(OPEN_AFTER_LOGIN) === '1';
  sessionStorage.removeItem(OPEN_AFTER_LOGIN);
  return yes;
}

// First-visit guesses from the browser: region from the time zone, languages
// from the browser language (plus English, the usual fallback in comms).
function guessProfile() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const region = tz.startsWith('America/Sao_Paulo') ? 'BR'
    : tz.startsWith('America/') ? (/New_York|Chicago|Denver|Los_Angeles|Toronto|Vancouver|Phoenix/.test(tz) ? 'NA' : 'LATAM')
    : tz === 'Asia/Seoul' ? 'KR'
    : tz.startsWith('Asia/') || tz.startsWith('Australia/') ? 'AP'
    : 'EU';
  const lang = (navigator.language || 'en').slice(0, 2).toUpperCase();
  const langs = LANGS.includes(lang) && lang !== 'EN' ? [lang, 'EN'] : ['EN'];
  return { riotId: '', rank: 10, region, role: 'Initiator', langs, mic: true, shareDiscord: true };
}

/**
 * root:      the screen element to render into
 * readiness: () => { level, title, sub, at } for today's warmup
 * aimStats:  () => { hs, ttk } from the tactical drills, or null
 */
export function createSquads({ root, state, save, toast, copy, readiness, aimStats }) {
  state.squad = { ...guessProfile(), ...(state.squad || {}) };
  const me = () => state.squad;
  const $ = (sel) => root.querySelector(sel);
  const baseTitle = document.title;

  // The data source. Until the live one has loaded, a stand-in that shows "Connecting".
  let B = { mode: 'live', state: { ready: false, user: null, lobbies: [], mine: null }, tick() {} };

  let tab = 'join';
  const filters = { region: null, rank: true, role: false, lang: false };
  let draft = null; // the post form
  let bodyKind = null; // what the main column shows: loading | signin | list | form | mine
  let prev = null; // last data snapshot, to notice what changed
  let lastUser = null;
  let revealNext = false;
  let closedByMe = null;
  let posting = false;
  let dialog = null; // the report form: { id, name, reason, text, block }
  const asking = new Set(); // lobbies with a join request on its way

  // Lobbies that arrive while you're looking wait behind a "new lobbies"
  // button, so the list never shifts under your cursor.
  const known = new Set();
  // Entry animations play once per item, not on every live re-render.
  const seen = new Set();
  const enter = (key) => {
    if (seen.has(key)) return '';
    seen.add(key);
    return ' enter';
  };

  const fitsRank = (l) => me().rank >= l.min && me().rank <= l.max;
  const fitsRole = (l) => !l.need.length || l.need.includes(me().role);
  const fitsLang = (l) => l.langs.some((x) => me().langs.includes(x));
  const mineNow = () => {
    const m = B.state.mine;
    return m && m.expires > Date.now() ? m : null;
  };
  const signedOut = () => B.mode === 'live' && B.state.ready && !B.state.user;

  // ---------------------------------------------------------------- your card on the server

  function payload() {
    const r = readiness();
    const a = aimStats();
    return { ...me(), ready: { level: r.level, at: r.at || null }, hs: a?.hs ?? null, ttk: a?.ttk ?? null };
  }

  let pubTimer = 0;
  function publish(delay = 600) {
    clearTimeout(pubTimer);
    pubTimer = setTimeout(() => B.saveProfile?.(payload()).catch((e) => toast(e.message)), delay);
  }
  function publishNow() {
    clearTimeout(pubTimer);
    return B.saveProfile(payload());
  }

  // ---------------------------------------------------------------- data changes

  function snapshot() {
    const m = mineNow();
    return {
      my: new Map(B.state.lobbies.filter((l) => l.my).map((l) => [l.id, l.my.status])),
      mineId: m?.id || null,
      mineStatus: m?.status || null,
      reqs: new Set((m?.requests || []).filter((r) => r.status === 'pending').map((r) => r.id)),
    };
  }

  /** Sounds and messages for what just changed: accepted, new request, squad complete… */
  function notifyChanges() {
    const now = snapshot();
    if (prev && B.state.ready) {
      for (const l of B.state.lobbies) {
        const was = prev.my.get(l.id);
        const is = l.my?.status;
        if (was === 'pending' && is === 'accepted') {
          sfx.go();
          toast(`${l.host.name} accepted you. Add them in Valorant.`);
        } else if (was === 'pending' && is === 'declined') {
          toast(`${l.host.name}'s lobby went with someone else. Try another one.`);
        } else if (was === 'accepted' && is === 'declined') {
          toast(`${l.host.name} removed you from their lobby.`);
        }
      }
      if ([...now.reqs].some((id) => !prev.reqs.has(id))) sfx.tick();
      if (now.mineId && now.mineId === prev.mineId && prev.mineStatus === 'open' && now.mineStatus === 'full') {
        sfx.done();
        toast('Squad complete. Add your new players in Valorant.');
      }
      if (prev.mineId && !now.mineId && prev.mineId !== closedByMe) toast('Your lobby closed after 20 minutes.');
    }
    prev = now;
  }

  function onData() {
    const s = B.state;
    if (s.error) {
      toast(s.error);
      s.error = null;
    }
    const user = s.user?.id || null;
    if (user !== lastUser) {
      lastUser = user;
      if (user && B.mode === 'live') publish(0); // just signed in: put your card online
    }
    notifyChanges();
    const n = mineNow()?.requests.filter((r) => r.status === 'pending').length || 0;
    document.title = n ? `(${n}) ${baseTitle}` : baseTitle;
    if (revealNext) {
      revealNext = false;
      reveal();
    }
    if (!root.hidden && $('#sq-body')) refresh();
  }

  /** Updates the parts of the screen that depend on the data. */
  function refresh() {
    renderTabs();
    renderAccount();
    if (kind() !== bodyKind) renderBody();
    else if (bodyKind === 'list') renderList();
    else if (bodyKind === 'mine') renderMine();
    renderCount();
  }

  // ---------------------------------------------------------------- layout

  function render() {
    const live = B.mode === 'live';
    root.innerHTML = `<div class="squads">
      <button class="back" data-act="menu">← Back</button>
      <div class="sq-head">
        <div>
          <div class="kicker"><span>Squad finder</span>Valorant · Competitive${live
            ? '<em class="proto is-live"><i class="live"></i>Live</em>'
            : '<em class="proto">Demo · simulated lobbies</em>'}</div>
          <h1 class="title">Find your 5th</h1>
          <p class="lead">Ranked won't let four of you queue. Join a lobby that needs one more player, or post yours and pick who joins.</p>
        </div>
        <div class="sq-live"><i class="live"></i><b id="sq-count">–</b><span>lobbies live<br />in <span id="sq-region"></span></span></div>
      </div>
      <div class="sq-grid">
        <aside class="block frame sq-me" id="sq-me"></aside>
        <section class="sq-main">
          <div class="tabs" id="sq-tabs"></div>
          <div id="sq-body"></div>
        </section>
      </div>
      <div class="sq-dialog" id="sq-dialog" hidden></div>
    </div>`;
    bodyKind = null;
    renderMe();
    renderTabs();
    renderBody();
    renderDialog();
  }

  function kind() {
    if (!B.state.ready) return 'loading';
    if (signedOut()) return 'signin';
    if (tab === 'join') return 'list';
    return mineNow() ? 'mine' : 'form';
  }

  function renderBody() {
    bodyKind = kind();
    const body = $('#sq-body');
    if (bodyKind === 'loading') {
      body.innerHTML = '<div class="sq-empty"><span class="spin"></span>Connecting to the squad finder…</div>';
    } else if (bodyKind === 'signin') {
      body.innerHTML = `<div class="block frame sq-signin">
        <div class="kicker">Sign in to play</div>
        <h2>Sign in with Discord</h2>
        <p>You need an account to see live lobbies and post yours. Other players see your rank, role, warmup and drill stats. Your full Riot ID, and your Discord name if you share it, only go to players you team up with.</p>
        <button class="btn primary" data-sq="signin">Sign in with Discord</button>
      </div>`;
    } else if (bodyKind === 'list') {
      reveal();
      body.innerHTML = '<div class="filters" id="sq-filters"></div><div id="sq-list"></div>';
      renderFilters();
      renderList();
    } else if (bodyKind === 'mine') {
      body.innerHTML = '<div class="block frame sq-mine" id="sq-mine"></div>';
      renderMine();
    } else {
      body.innerHTML = '<div class="block frame sq-form" id="sq-form"></div>';
      refreshForm();
    }
    renderCount();
  }

  function liveCount() {
    if (!B.state.ready || signedOut()) return null;
    const now = Date.now();
    return B.state.lobbies.filter((l) => l.region === me().region && l.status === 'open' && l.expires > now).length;
  }

  function renderCount() {
    const n = liveCount();
    $('#sq-count').textContent = n == null ? '–' : n;
    $('#sq-region').textContent = me().region;
  }

  // ---------------------------------------------------------------- your card

  function renderMe() {
    const m = me();
    const r = readiness();
    const aim = aimStats();
    const rid = m.riotId.trim();
    const chip = (key, label, on) => `<button class="chip-btn${on ? ' on' : ''}" data-sq="${key}">${label}</button>`;
    $('#sq-me').innerHTML = `<div class="kicker">Your player card</div>
      <div class="sq-account" id="sq-account"></div>
      <label class="field"><span>Riot ID</span><input id="sq-rid" class="${RIOT_ID.test(rid) ? 'ok' : ''}" data-field="riotId" value="${esc(m.riotId)}" placeholder="Name#TAG" spellcheck="false" autocomplete="off" maxlength="22" /></label>
      <div class="field-row">
        <label class="field"><span>Rank</span><select data-field="rank">${RANKS.map((n, i) => `<option value="${i}"${i === m.rank ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="field"><span>Region</span><select data-field="region">${REGIONS.map((x) => `<option${x === m.region ? ' selected' : ''}>${x}</option>`).join('')}</select></label>
      </div>
      <div class="field"><span>Main role</span><div class="chips two">${ROLES.map((x) => `<button class="chip-btn${x === m.role ? ' on' : ''}" data-sq="role" data-v="${x}">${x}</button>`).join('')}</div></div>
      <div class="field"><span>Languages</span><div class="chips">${LANGS.map((x) => `<button class="chip-btn${m.langs.includes(x) ? ' on' : ''}" data-sq="lang" data-v="${x}">${x}</button>`).join('')}</div></div>
      <div class="field"><span>Comms</span><div class="chips">${chip('mic', 'I have a mic', m.mic)}${B.mode === 'live' ? chip('share', 'Share my Discord', m.shareDiscord) : ''}</div></div>
      <div class="sq-shown">What other players see</div>
      <div class="sq-ready lvl-${r.level}">${meter(r.level)}<div><div class="ready-state">${r.title}</div><div class="ready-sub">${r.sub}</div></div></div>
      ${r.level < 2 ? '<button class="btn sq-warm" data-act="warmup">Warm up first · 3.5 min</button>' : ''}
      <div class="sq-aim">${aim
        ? `<div><span>Headshot rate</span><b>${pct(aim.hs)}</b></div><div><span>Time to kill</span><b>${aim.ttk ? `${Math.round(aim.ttk)} ms` : '–'}</b></div>`
        : '<p>Play a Tactical drill and your headshot rate shows up here.</p>'}</div>
      <p class="sq-fine">Your full Riot ID only goes to players you team up with.</p>`;
    renderAccount();
  }

  function renderAccount() {
    const el = $('#sq-account');
    if (!el) return;
    const u = B.state.user;
    el.hidden = B.mode !== 'live' || !u;
    el.innerHTML = u ? `<span>Signed in${u.discord ? ` as <b>${esc(u.discord)}</b>` : ''}</span><button class="link-txt" data-sq="signout">Sign out</button>` : '';
  }

  function needRiotId() {
    toast('Add your Riot ID first (Name#TAG), so players can add you.');
    const input = $('#sq-rid');
    input.classList.add('need');
    input.focus();
  }

  // ---------------------------------------------------------------- tabs

  function renderTabs() {
    const M = mineNow();
    const reqs = M ? M.requests.filter((r) => r.status === 'pending').length : 0;
    const live = M && M.status === 'open';
    $('#sq-tabs').innerHTML = `<button class="${tab === 'join' ? 'on' : ''}" data-sq="tab" data-v="join">Join a lobby</button>
      <button class="${tab === 'post' ? 'on' : ''}" data-sq="tab" data-v="post">${live ? '<i class="live"></i>' : ''}${M ? 'My lobby' : 'Post my lobby'}${reqs ? `<em>${reqs}</em>` : ''}</button>`;
  }

  // ---------------------------------------------------------------- join a lobby

  function renderFilters() {
    const region = filters.region || me().region;
    const toggle = (k, label) => `<button class="toggle${filters[k] ? ' on' : ''}" data-sq="filter" data-v="${k}"><i></i>${label}</button>`;
    $('#sq-filters').innerHTML = `<div class="seg">${['ALL', ...REGIONS].map((r) => `<button class="${r === region ? 'on' : ''}" data-sq="fregion" data-v="${r}">${r === 'ALL' ? 'All' : r}</button>`).join('')}</div>
      ${toggle('rank', 'Fits my rank')}${toggle('role', `Needs ${article(me().role)} ${me().role}`)}${toggle('lang', 'Speaks my language')}`;
  }

  /** Shows the lobbies waiting behind the "new lobbies" button. */
  function reveal() {
    for (const l of B.state.lobbies) known.add(l.id);
    for (const key of seen) if (key.startsWith('more')) seen.delete(key); // the next button pops in again
  }

  function visible() {
    const region = filters.region || me().region;
    const now = Date.now();
    return B.state.lobbies.filter((l) => l.my?.status === 'accepted' || (
      l.expires > now
      && (l.status === 'open' || l.my)
      && (region === 'ALL' || l.region === region)
      && (!filters.rank || fitsRank(l))
      && (!filters.role || fitsRole(l))
      && (!filters.lang || fitsLang(l))
    ));
  }

  function renderList() {
    const el = $('#sq-list');
    if (!el) return;
    const all = visible();
    const held = (l) => !known.has(l.id) && !l.my;
    const waiting = all.filter(held).length;
    const list = all.filter((l) => !held(l)).sort((a, b) => (b.my?.status === 'accepted') - (a.my?.status === 'accepted') || b.posted - a.posted);
    const ctx = {
      joined: B.state.lobbies.some((l) => l.my?.status === 'accepted'),
      waiting: asking.size > 0 || B.state.lobbies.some((l) => l.my?.status === 'pending'),
    };
    const more = waiting ? `<button class="sq-more${enter(`more${waiting}`)}" data-sq="more">↑ ${waiting} new ${waiting === 1 ? 'lobby' : 'lobbies'}</button>` : '';
    const offline = B.state.offline ? '<div class="sq-offline">Connection problem. Retrying…</div>' : '';
    const empty = B.mode === 'live'
      ? 'No lobby matches right now. Loosen a filter, or post yours and let players come to you.'
      : 'No lobby matches right now. New ones show up every few seconds, or loosen a filter.';
    el.innerHTML = offline + more + (list.length
      ? list.map((l) => lobbyHtml(l, ctx)).join('')
      : `<div class="sq-empty">${waiting ? 'New lobbies just came in.' : empty}</div>`);
    renderCount();
  }

  const flagLinks = (p) => `<span class="l-flag">
    <button class="link-txt" data-sq="report" data-v="${esc(p.id)}" data-n="${esc(p.name)}">Report</button>
    <button class="link-txt" data-sq="block" data-v="${esc(p.id)}" data-n="${esc(p.name)}">Block</button>
  </span>`;

  function lobbyHtml(l, ctx) {
    const my = l.my?.status;
    const inIt = my === 'accepted';
    const filled = l.size + l.taken;
    const host = l.host;
    const r = readyOf(host.ready);
    let act;
    if (asking.has(l.id)) act = '<span class="l-state"><span class="spin"></span>Asking…</span>';
    else if (my === 'pending') act = `<div class="l-pending"><span class="l-state"><span class="spin"></span>Asking…</span><button class="link-txt" data-sq="leave" data-v="${l.id}">Cancel</button></div>`;
    else if (inIt) act = '<span class="l-state good">You\'re in</span>';
    else if (my === 'declined') act = '<span class="l-state bad">Not this time</span>';
    else if (my === 'cancelled') act = '<span class="l-state">You left</span>';
    else if (l.status !== 'open') act = '<span class="l-state">Full</span>';
    else act = `<button class="btn primary" data-sq="ask" data-v="${l.id}"${ctx.joined || ctx.waiting ? ' disabled' : ''}>Ask to join</button>`;
    const gone = my === 'declined' || my === 'cancelled' || (l.status !== 'open' && !inIt);
    const cls = ['lobby', inIt && 'joined', gone && 'gone', ctx.joined && !inIt && 'dim'].filter(Boolean).join(' ') + enter(`l${l.id}`);
    return `<article class="${cls}">
      <div class="slots-wrap">${slots(filled, inIt ? 1 : 0)}<div class="slots-cap">${filled}/5</div></div>
      <div class="l-main">
        <div class="l-top">
          <b class="l-need">${needText(l.need, 5 - l.size)}</b>
          <span class="tag${fitsRank(l) ? ' hi' : ''}" title="Ranks they accept">${rankCode(l.min)}–${rankCode(l.max)}</span>
          <span class="tag">${l.region}</span>
          <span class="tag">${l.langs.join(' ')}</span>
          ${l.mic ? `<span class="tag" title="Mic required">${MIC}Mic</span>` : ''}
        </div>
        <div class="l-mid">
          <span class="l-host"><b>${esc(host.name)}</b><span class="ranks"><span>${rankCode(host.rank)}</span></span></span>
          <span class="${r.level >= 2 ? 'good' : ''}">${r.text}</span>
          ${host.hs != null ? `<span><b>${pct(host.hs)}</b> headshots</span>` : ''}
          ${l.note ? `<span class="l-note">“${esc(l.note)}”</span>` : ''}
        </div>
        <div class="l-meta"><span>Posted <span data-ago="${l.posted}">${ago(l.posted)}</span> · closes in <span data-exp="${l.expires}">${mmss(l.expires - Date.now())}</span></span>${flagLinks(host)}</div>
      </div>
      <div class="l-act">${act}</div>
      ${inIt ? `<div class="l-joined${enter(`j${l.id}`)}">
        <div>
          <div class="eyebrow">You're in · add the host</div>
          ${l.contact
            ? `<div class="rid">${riotHtml(l.contact.riot)}</div>${l.contact.discord ? `<div class="disc">Discord · <b>${esc(l.contact.discord)}</b></div>` : ''}`
            : '<div class="rid muted">Loading Riot ID…</div>'}
          <p>In Valorant, add this Riot ID as a friend. ${esc(host.name)} sends you the party invite, and you queue.</p>
        </div>
        <div class="l-joined-btns">
          ${l.contact ? `<button class="btn primary" data-sq="copy" data-v="${esc(l.contact.riot)}">Copy Riot ID</button>` : ''}
          <button class="btn" data-sq="leave" data-v="${l.id}">Leave</button>
        </div>
      </div>` : ''}
    </article>`;
  }

  async function ask(id) {
    if (!RIOT_ID.test(me().riotId.trim())) {
      needRiotId();
      return;
    }
    asking.add(id);
    renderList();
    try {
      if (B.mode === 'live') await publishNow(); // the server checks your rank against the lobby's
      await B.ask(id);
    } catch (e) {
      toast(e.message);
    } finally {
      asking.delete(id);
      renderList();
    }
  }

  // ---------------------------------------------------------------- post a lobby

  function newDraft() {
    const r = me().rank;
    return { size: 4, need: [], min: clampRank(r - 3), max: clampRank(r + 3), mic: true, note: '' };
  }

  function formHtml() {
    const d = (draft ||= newDraft());
    const open = 5 - d.size;
    const rankOptions = (sel) => RANKS.map((n, i) => `<option value="${i}"${i === sel ? ' selected' : ''}>${n}</option>`).join('');
    return `<div class="kicker">Post your lobby</div>
      <div class="field"><span>Your party</span>
        <div class="seg wide">${[1, 2, 3, 4].map((n) => `<button class="${n === d.size ? 'on' : ''}" data-sq="size" data-v="${n}">${n === 1 ? 'Just me' : `${n} of us`}</button>`).join('')}</div>
        <small class="sq-hint">You're looking for <b>${open} player${open === 1 ? '' : 's'}</b>.</small>
      </div>
      <div class="field"><span>Looking for</span>
        <div class="chips">${['Any role', ...ROLES].map((x) => {
          const on = x === 'Any role' ? !d.need.length : d.need.includes(x);
          return `<button class="chip-btn${on ? ' on' : ''}" data-sq="need" data-v="${x}">${x}</button>`;
        }).join('')}</div>
      </div>
      <div class="field-row">
        <label class="field"><span>Lowest rank</span><select data-field="min">${rankOptions(d.min)}</select></label>
        <label class="field"><span>Highest rank</span><select data-field="max">${rankOptions(d.max)}</select></label>
      </div>
      <div class="field"><span>Comms</span><div class="chips"><button class="chip-btn${d.mic ? ' on' : ''}" data-sq="dmic">Mic required</button></div></div>
      <label class="field"><span>Note · optional</span><input class="text" data-field="note" maxlength="60" value="${esc(d.note)}" placeholder="chill comp, english comms" autocomplete="off" /></label>
      <button class="cta" data-sq="post"${posting ? ' disabled' : ''}>
        <span><span class="cta-t">${posting ? 'Posting…' : 'Post my lobby'}</span><span class="cta-m">Live for 20 min · ${me().region} · ${me().langs.join(' ')}</span></span>${ARROW}
      </button>`;
  }

  function refreshForm() {
    const el = $('#sq-form');
    if (el) el.innerHTML = formHtml();
  }

  async function post() {
    if (!RIOT_ID.test(me().riotId.trim())) {
      needRiotId();
      return;
    }
    const d = draft || newDraft();
    if (d.min > d.max) [d.min, d.max] = [d.max, d.min];
    posting = true;
    refreshForm();
    try {
      if (B.mode === 'live') await publishNow();
      await B.post({ ...d, note: d.note.trim(), region: me().region, langs: [...me().langs] });
      draft = null;
      sfx.go();
    } catch (e) {
      toast(e.message);
    } finally {
      posting = false;
      refresh();
      refreshForm();
    }
  }

  // ---------------------------------------------------------------- your lobby

  function renderMine() {
    const el = $('#sq-mine');
    const M = mineNow();
    if (!el || !M) return;
    const m = me();
    const accepted = M.requests.filter((r) => r.status === 'accepted');
    const pending = M.requests.filter((r) => r.status === 'pending');
    const count = M.size + accepted.length;
    const full = count >= 5 || M.status === 'full';
    const r = readiness();
    const you = `<div class="member you"><i></i><b>${esc(m.riotId.trim())}</b><span class="ranks"><span>${rankCode(m.rank)}</span></span><small>${m.role} · ${r.title}</small></div>`;
    const friends = Array.from({ length: M.size - 1 }, (_, i) => `<div class="member"><i></i><b>Friend ${i + 1}</b><small>Already in your party</small></div>`).join('');
    const joined = accepted.map((q) => {
      const p = q.user;
      return `<div class="member new-member${enter(`m${q.id}`)}"><i></i>
        <b>${q.contact ? riotHtml(q.contact.riot) : esc(p.name)}</b><span class="ranks"><span>${rankCode(p.rank)}</span></span>
        <small>${p.role}${q.contact?.discord ? ` · Discord <b>${esc(q.contact.discord)}</b>` : ''}</small>
        <span class="member-btns">${q.contact ? `<button class="link" data-sq="copy" data-v="${esc(q.contact.riot)}">Copy ID</button>` : ''}<button class="link-txt" data-sq="decline" data-v="${q.id}">Remove</button></span>
      </div>`;
    }).join('');
    const reqs = pending.length
      ? pending.map((q) => {
        const p = q.user;
        const rd = readyOf(p.ready);
        return `<div class="req${enter(`r${q.id}`)}">
          <div class="req-who"><b>${esc(p.name)}</b><span class="ranks"><span>${rankCode(p.rank)}</span></span><span class="tag">${p.role}</span></div>
          <div class="req-stats">
            <span class="${rd.level >= 2 ? 'good' : ''}">${rd.text}</span>
            ${p.hs != null ? `<span><b>${pct(p.hs)}</b> headshots</span>` : ''}<span>${p.langs.join(' ')}</span>${p.mic ? `<span>${MIC}Mic</span>` : ''}
            ${flagLinks(p)}
          </div>
          <div class="req-btns"><button class="btn primary" data-sq="accept" data-v="${q.id}">Accept</button><button class="btn" data-sq="decline" data-v="${q.id}">Decline</button></div>
        </div>`;
      }).join('')
      : `<div class="sq-wait"><i class="live"></i>Waiting for players. Requests show up here${B.mode === 'live' ? ', and in the tab title if you switch away' : ''}.</div>`;
    const ids = accepted.filter((q) => q.contact).map((q) => q.contact.riot);
    el.innerHTML = `<div class="kicker">${full
        ? '<span>Full</span>Your lobby<em>hidden from the list</em>'
        : `<span><i class="live"></i>Live</span>Your lobby<em>closes in <span data-exp="${M.expires}">${mmss(M.expires - Date.now())}</span></em>`}</div>
      <div class="mine-head">${slots(count, accepted.length)}
        <div><h2>${full ? 'Squad complete' : `${count}/5 · need ${5 - count}`}</h2>
        <p>${needText(M.need, 5 - M.size)} · ${rankCode(M.min)}–${rankCode(M.max)} · ${M.region} · ${M.langs.join(' ')}${M.mic ? ' · Mic' : ''}${M.note ? ` · “${esc(M.note)}”` : ''}</p></div>
      </div>
      ${full ? `<div class="l-joined${enter(`full${M.id}`)}">
        <div><div class="eyebrow">Ready to queue</div><p>Add your new players in Valorant with their Riot IDs, then invite them to your party.</p></div>
        <div class="l-joined-btns">${ids.length ? `<button class="btn primary" data-sq="copy" data-v="${esc(ids.join(', '))}">Copy all Riot IDs</button>` : ''}</div>
      </div>` : ''}
      <div class="kicker section-label"><span>Party</span>${count}/5</div>
      <div class="members">${you}${friends}${joined}</div>
      ${full ? '' : `<div class="kicker section-label"><span>Requests</span>${pending.length}</div><div class="requests">${reqs}</div>`}
      <div class="btns">${full ? '' : `<button class="btn x-btn" data-sq="sharex"><svg class="x-logo" viewBox="0 0 24 24" aria-hidden="true"><path d="M18.9 2H22l-7.6 8.7L23.3 22h-7l-5.5-7.2L4.5 22H1.4l8.1-9.3L1 2h7.2l5 6.6L18.9 2Zm-1.1 18h1.7L7.3 3.9H5.5L17.8 20Z"/></svg>Find players on X</button>`}<button class="btn" data-sq="close">Close lobby</button></div>`;
  }

  // ---------------------------------------------------------------- report

  function renderDialog() {
    const el = $('#sq-dialog');
    if (!el) return;
    el.hidden = !dialog;
    if (!dialog) {
      el.innerHTML = '';
      return;
    }
    const d = dialog;
    el.innerHTML = `<div class="sheet frame sq-report" role="dialog" aria-label="Report a player">
      <div class="kicker"><span>Report</span>${esc(d.name)}</div>
      <h2>What happened?</h2>
      <div class="chips">${REPORT_REASONS.map((x) => `<button class="chip-btn${d.reason === x ? ' on' : ''}" data-sq="reason" data-v="${x}">${x}</button>`).join('')}</div>
      <label class="field"><span>Details · optional</span><input class="text" data-field="reportText" maxlength="200" value="${esc(d.text)}" autocomplete="off" /></label>
      <button class="toggle${d.block ? ' on' : ''}" data-sq="reportBlock"><i></i>Also block ${esc(d.name)}</button>
      <p class="sq-fine">${B.mode === 'demo' ? 'Demo: nothing is sent.' : 'Reports are kept for the people who run Lobby Ready to review.'}</p>
      <div class="btns"><button class="btn primary" data-sq="sendReport"${d.reason ? '' : ' disabled'}>Send report</button><button class="btn" data-sq="closeDialog">Cancel</button></div>
    </div>`;
  }

  async function sendReport() {
    const d = dialog;
    dialog = null;
    renderDialog();
    try {
      await B.report(d.id, d.text.trim() ? `${d.reason}: ${d.text.trim()}` : d.reason);
      if (d.block) await B.block(d.id);
      toast(d.block ? `Report sent, and ${d.name} is blocked.` : 'Report sent. Thanks.');
    } catch (e) {
      toast(e.message);
    }
  }

  // ---------------------------------------------------------------- clocks

  function clocks() {
    for (const el of root.querySelectorAll('[data-exp]')) el.textContent = mmss(Number(el.dataset.exp) - Date.now());
    for (const el of root.querySelectorAll('[data-ago]')) el.textContent = ago(Number(el.dataset.ago));
  }

  setInterval(() => {
    B.tick(!root.hidden);
    if (!root.hidden) clocks();
  }, 1000);

  // ---------------------------------------------------------------- events

  const run = (promise) => promise.catch((e) => toast(e.message));

  root.addEventListener('click', (e) => {
    // Click outside the report form closes it.
    if (dialog && e.target === $('#sq-dialog')) {
      dialog = null;
      renderDialog();
      return;
    }
    const b = e.target.closest('[data-sq]');
    if (!b || b.disabled) return;
    const v = b.dataset.v;
    const m = me();
    switch (b.dataset.sq) {
      case 'tab':
        tab = v;
        renderTabs();
        renderBody();
        break;
      case 'more':
        reveal();
        renderList();
        break;
      case 'signin':
        sessionStorage.setItem(OPEN_AFTER_LOGIN, '1');
        run(B.signIn());
        break;
      case 'signout':
        run(B.signOut());
        break;
      case 'role':
        m.role = v;
        save();
        publish();
        renderMe();
        if (bodyKind === 'list') renderFilters();
        renderList();
        break;
      case 'lang':
        if (m.langs.includes(v)) {
          if (m.langs.length > 1) m.langs = m.langs.filter((x) => x !== v);
        } else {
          m.langs = [...m.langs, v];
        }
        save();
        publish();
        renderMe();
        renderList();
        if (bodyKind === 'form') refreshForm();
        break;
      case 'mic':
        m.mic = !m.mic;
        save();
        publish();
        renderMe();
        break;
      case 'share':
        m.shareDiscord = !m.shareDiscord;
        save();
        publish();
        renderMe();
        break;
      case 'fregion':
        filters.region = v;
        reveal();
        renderFilters();
        renderList();
        break;
      case 'filter':
        filters[v] = !filters[v];
        reveal();
        renderFilters();
        renderList();
        break;
      case 'ask':
        ask(v);
        break;
      case 'leave':
        run(B.leave(v));
        break;
      case 'size':
        draft.size = Number(v);
        refreshForm();
        break;
      case 'need':
        if (v === 'Any role') draft.need = [];
        else draft.need = draft.need.includes(v) ? draft.need.filter((x) => x !== v) : [...draft.need, v];
        refreshForm();
        break;
      case 'dmic':
        draft.mic = !draft.mic;
        refreshForm();
        break;
      case 'post':
        post();
        break;
      case 'accept':
        run(B.accept(v));
        break;
      case 'decline':
        run(B.decline(v));
        break;
      case 'close':
        closedByMe = mineNow()?.id || null;
        run(B.close());
        break;
      case 'copy':
        copy(v);
        break;
      case 'sharex': {
        const M = mineNow();
        if (!M) break;
        const open = 5 - M.size - M.requests.filter((r) => r.status === 'accepted').length;
        const roles = M.need.length ? `, need ${M.need.join(' or ')}` : '';
        postOnX(`${open === 1 ? 'Need a 5th' : `Need ${open} players`} for Valorant ranked: ${RANKS[M.min]}–${RANKS[M.max]}, ${M.region}${roles}${M.mic ? ', mic on' : ''}. Join my lobby on Lobby Ready (open for 20 min):`, siteUrl('?squads'));
        break;
      }
      case 'block':
        run(B.block(v).then(() => toast(`${b.dataset.n} is blocked. You won't see each other's lobbies or requests.`)));
        break;
      case 'report':
        dialog = { id: v, name: b.dataset.n, reason: null, text: '', block: true };
        renderDialog();
        break;
      case 'reason':
        dialog.reason = v;
        renderDialog();
        break;
      case 'reportBlock':
        dialog.block = !dialog.block;
        renderDialog();
        break;
      case 'sendReport':
        sendReport();
        break;
      case 'closeDialog':
        dialog = null;
        renderDialog();
        break;
      default:
    }
  });

  // Esc closes the report form (before main.js's Esc takes you to the menu).
  document.addEventListener('keydown', (e) => {
    if (dialog && e.key === 'Escape') {
      e.stopImmediatePropagation();
      dialog = null;
      renderDialog();
    }
  }, true);

  root.addEventListener('input', (e) => {
    const f = e.target.dataset.field;
    if (f === 'riotId') {
      me().riotId = e.target.value;
      const ok = RIOT_ID.test(e.target.value.trim());
      e.target.classList.remove('need');
      e.target.classList.toggle('ok', ok);
      save();
      if (ok) publish(1000);
    } else if (f === 'note' && draft) {
      draft.note = e.target.value;
    } else if (f === 'reportText' && dialog) {
      dialog.text = e.target.value;
    }
  });

  root.addEventListener('change', (e) => {
    const f = e.target.dataset.field;
    if (f === 'rank' || f === 'region') {
      me()[f] = f === 'rank' ? Number(e.target.value) : e.target.value;
      save();
      filters.region = null;
      draft = null;
      revealNext = true; // the demo makes new lobbies around your new rank or region
      publish(0);
      renderMe();
      renderBody();
    } else if ((f === 'min' || f === 'max') && draft) {
      draft[f] = Number(e.target.value);
    }
  });

  // ---------------------------------------------------------------- start

  if (LIVE) {
    import('./squad-live.js')
      .then(({ createLiveBackend }) => {
        B = createLiveBackend({ url: SB_URL, key: SB_KEY, emit: onData });
      })
      .catch((err) => {
        console.error('[squads] live mode failed to load', err);
        B = createDemoBackend({ profile: me, emit: onData });
        B.saveProfile(payload());
        toast('The live squad finder didn\'t load, so this shows the demo.');
        if (!root.hidden) render();
      });
  } else {
    B = createDemoBackend({ profile: me, emit: onData });
    B.saveProfile(payload()); // makes demo lobbies around your rank
  }

  return {
    show() {
      render();
      publish(0); // your latest warmup and drill stats
    },
    /** After a warmup: updates what other players see. */
    refreshMe() {
      if (B.mode === 'live') publish(0);
    },
    liveCount,
  };
}
