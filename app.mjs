import {buildActivity, distance, duration, number, pace, parsePace, routeDistance} from './activity.mjs';
import {defaultCenter, mapAttribution, observePreviews, openMap, routeThumbnail} from './maps.mjs';
import {fetchWalkingRoute} from './routing.mjs';
import {loadElevation} from './elevation.mjs';

const content = document.querySelector('#content');
const header = document.querySelector('#top');
const tabs = document.querySelector('.tabs');
const notice = document.querySelector('#notice');

const storageKey = 'marshrut.journal.v1';
const kindName = {walk: 'Ходьба', run: 'Бег'};
const plural = new Intl.PluralRules('ru-RU');
const dayFormat = new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'long'});
const dateFormat = new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'long', year: 'numeric'});
const timeFormat = new Intl.DateTimeFormat('ru-RU', {hour: '2-digit', minute: '2-digit'});
const weekday = new Intl.DateTimeFormat('ru-RU', {weekday: 'short'});

function load() {
  try {
    const state = JSON.parse(localStorage.getItem(storageKey));
    return {activities: Array.isArray(state?.activities) ? state.activities : [], goal: Number(state?.goal) || 8000, extras: state?.extras || {}, profile: readProfile(state?.profile)};
  } catch {
    return {activities: [], goal: 8000, extras: {}, profile: readProfile()};
  }
}

function readProfile(profile) {
  const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').slice(0, 60) : '';
  return {firstName: clean(profile?.firstName), lastName: clean(profile?.lastName)};
}

function escapeText(value) {
  return value.replace(/[&<>"']/g, character => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[character]);
}

function profileLabel(subtitle = '') {
  const names = [journal.profile.firstName, journal.profile.lastName].filter(Boolean);

  return `<span class="profile-avatar" aria-hidden="true"></span><span class="profile-name"><strong>${escapeText(names.join(' ') || 'Добавить имя')}</strong>${subtitle ? `<time>${subtitle}</time>` : ''}</span>`;
}

let journal = load();
let map;
let stopPreviews;
let elevationRequest;
const elevations = new Map();
let draft;
let recording;
let timer;
let toastTimer;
let wakeLock;
let gpsKind = 'walk';
let feedTab = 'Подписан';
let contestTab = 'Соревнования';
let contestSearch = '';
let statsPeriod = '30';
let statsField = 'steps';
const periods = {'7':'7 дней', '30':'30 дней', half:'6 месяцев', year:'Год'};
let placement;
let lastView;
let profileBack = 'today';
let routeTimer;
let routeRequest;
let lastRouteRequest = 0;

function commit(next) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    journal = next;
    return true;
  } catch {
    toast('Не удалось сохранить данные. Проверьте свободное место и настройки Safari.');
    return false;
  }
}

function todayKey(value = new Date()) {
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function toast(message) {
  clearTimeout(toastTimer);
  notice.textContent = message;
  notice.hidden = false;
  toastTimer = setTimeout(() => { notice.hidden = true; }, 4200);
}

function icon(name) {
  return `<svg aria-hidden="true"><use href="icons.svg#${name}"/></svg>`;
}

function control(name, label, action) {
  return `<button type="button" class="icon-button" data-action="${action}" aria-label="${label}" title="${label}">${icon(name)}</button>`;
}

function back(title, link, right = '') {
  return `<a class="icon-button" href="#${link}" aria-label="Назад">${icon('back')}</a><strong class="top-title">${title}</strong><span class="top-right">${right}</span>`;
}

function metric(label, value, unit = '') {
  return `<div class="metric"><span>${label}</span><strong>${value}${unit ? `<small> ${unit}</small>` : ''}</strong></div>`;
}

function heading(text, extra = '') {
  return `<div class="section-title"><h2>${text}</h2>${extra}</div>`;
}

function dateText(value) {
  const date = new Date(value);
  return `${dateFormat.format(date)}, ${timeFormat.format(date)}`;
}

function sumActivities(activities) {
  return activities.reduce((total, a) => ({steps: total.steps + a.steps, meters: total.meters + a.meters,
    seconds: total.seconds + a.seconds, calories: total.calories + a.calories}), {steps: 0, meters: 0, seconds: 0, calories: 0});
}

function days(count) {
  const now = new Date();
  const buckets = Array.from({length: count}, (_, i) => ({
    date: new Date(now.getFullYear(), now.getMonth(), now.getDate() + i + 1 - count), ...sumActivities([])
  }));
  const byDate = new Map(buckets.map(day => [todayKey(day.date), day]));
  for (const activity of journal.activities) {
    const day = byDate.get(todayKey(activity.startedAt));
    if (day) for (const field of ['steps','meters','seconds','calories']) day[field] += activity[field];
  }
  return buckets;
}

function activityCard(activity, compact = false) {
  const author = [journal.profile.firstName, journal.profile.lastName].filter(Boolean).join(' ');
  return `<article class="activity-card ${compact ? 'compact' : ''}">
    <a class="activity-link" href="#activity/${activity.id}" aria-label="${kindName[activity.kind]}, ${dateText(activity.startedAt)}"></a>
    <div class="activity-head"><span class="profile-avatar"></span><div><strong>${escapeText(author || 'Моя тренировка')}</strong><span>${dateText(activity.startedAt)}</span></div><span class="chevron">${icon('arrow')}</span></div>
    <div class="feed-kind">${icon('shoe')} ${activityTitle(activity)}</div>
    <div class="feed-map"><div class="map preview-map" data-map-preview="${activity.id}" aria-label="Карта маршрута">${routeThumbnail(activity.points)}</div><div class="preview-attribution">${mapAttribution}</div></div>
    <div class="metrics card-metrics">${metric('Расстояние', number(activity.meters / 1000, 2), 'км')}${metric('Длительность', duration(activity.seconds).replace(/^00:/,''))}${metric('Шаги', number(activity.steps))}</div>
  <div class="feed-actions"><button data-like="${activity.id}" aria-label="Нравится" aria-pressed="${!!journal.extras.likes?.[activity.id]}">♥</button><a aria-label="Комментарии" href="#activity/${activity.id}/comments">▤ ${journal.extras.comments?.[activity.id]?.length || ''}</a></div></article>`;
}

function weekTrend(data) {
  const max = Math.max(1, ...data.map(day => day.steps));
  const points = data.map((day, i) => [8 + 49 * i, 47 - 39 * day.steps / max]);
  return `<div class="week-trend"><svg viewBox="0 0 310 54" role="img" aria-label="Шаги за неделю">
    <path d="M8 47H302 M8 27H302" class="graph-grid"/>
    <polyline points="${points.map(p => p.join(',')).join(' ')}" class="graph-line"/>
    ${points.map(([x,y], i) => `<circle cx="${x}" cy="${y}" r="3"><title>${dayFormat.format(data[i].date)} · ${number(data[i].steps)} шагов</title></circle>`).join('')}</svg>
    <div>${data.map(day => `<span>${weekday.format(day.date)}</span>`).join('')}</div></div>`;
}

function activityTitle(activity) {
  const d = new Date(activity.startedAt), h = d.getHours();
  return `${d.toLocaleDateString('ru', {weekday:'long'})} ${h < 6 ? 'Ночь' : h < 12 ? 'Утро' : h < 18 ? 'После обеда' : 'Вечер'} ${activity.kind === 'walk' ? 'Ходить' : 'Бег'}`;
}

function choiceBar(labels, current, action) {
  return `<div class="choice-bar">${labels.map(label => `<button data-choice="${action}" data-value="${label}" aria-pressed="${current === label}">${label}</button>`).join('')}</div>`;
}

function row(title, href, detail = '') {
  return `<a class="menu-row" href="#${href}">${title}<span>${detail} ›</span></a>`;
}

function todayScreen() {
  const totals = sumActivities(journal.activities.filter(a => todayKey(a.startedAt) === todayKey()));
  const progress = Math.round(totals.steps / journal.goal * 100);
  return `<section class="panel daily"><div class="metrics daily-metrics">${metric('Калории',number(totals.calories))}${metric('Активное время',Math.floor(totals.seconds/3600)+'h '+Math.floor(totals.seconds%3600/60)+'m')}${metric('Км',number(totals.meters/1000,1))}</div>
    <div class="step-ring"><svg viewBox="0 0 220 220" aria-hidden="true"><circle class="ring-track" cx="110" cy="110" r="99" pathLength="100"/><circle class="ring-ticks" cx="110" cy="110" r="91" pathLength="100"/>${progress ? `<circle class="ring-progress" cx="110" cy="110" r="99" pathLength="100" style="--progress:${Math.min(100,progress)*.78}"/>` : ''}</svg>
    <div class="ring-text"><span>Сегодня ▦</span><strong>${totals.steps}</strong><a href="#settings">Целевое количество шагов: ${journal.goal}</a><small>${progress}% Завершено</small></div></div>
    <a class="home-week" href="#stats" aria-label="Статистика шагов за неделю">${weekTrend(days(7))}</a></section>
    <section class="panel friends"><div class="friends-tabs">Друзья <a href="#groups">＋ Создать команду</a></div><a class="rank-line" href="#profile">1 <i class="profile-avatar"></i><strong>${escapeText(journal.profile.firstName || 'Я')}</strong><b>${number(totals.steps)}</b></a>${[2,3].map(n=>`<a class="invite-row" href="#groups">${n} <i>＋</i> Пригласите друзей</a>`).join('')}</section>
    <section class="panel menu-list"><h2>Сегодняшние активности</h2>${row('Активность','journal')}${row('Тренировки','gps')}</section><h2 class="group-title">Добавить данные о состоянии здоровья</h2><section class="health-grid">${row('Вес','weight')}${row('Кровяное давление','pressure')}${row('Активность','journal')}${row('Тренировки','gps')}</section>
    ${row('Рекомендуемые соревнования','contests')}<button class="floating-add" data-action="open-manual" aria-label="Задать маршрут">+</button>`;
}

function overviewScreen() {
  const data = days(7);
  const items = [['Активное время','seconds',60,'мин'],['Расстояние','meters',1000,'км'],['Шаги','steps',1,'']];
  return items.map(([name,field,scale,unit]) => {
    const values = data.map(day=>day[field]/scale), max = Math.max(1,...values);
    return `<section class="panel overview-chart">${heading(name,`<small>Всего ${number(values.reduce((a,b)=>a+b,0),field==='meters'?1:0)} ${unit}</small>`)}
      <div class="stat-columns">${values.map(v=>`<i style="height:${100*v/max}%" title="${number(v,1)} ${unit}"></i>`).join('')}</div>
      <div class="stat-axis">${data.map(d=>`<span>${weekday.format(d.date)}</span>`).join('')}</div></section>`;
  }).join('');
}
function statsScreen() {
  const now = new Date();
  const monthly = ['half','year'].includes(statsPeriod);
  let count = Number(statsPeriod);
  if (monthly) {
    const first = new Date(now.getFullYear(), now.getMonth() - (statsPeriod === 'year' ? 11 : 5), 1);
    count = 1 + (Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()) - Date.UTC(first.getFullYear(),first.getMonth(),1)) / 86400000;
  }
  const data = days(count);
  const totals = sumActivities(data);
  const units = statsField === 'steps' ? 'шагов' : 'км';
  const display = value => statsField === 'steps' ? number(value) : number(value / 1000, 2);
  const buckets = [];
  for (const day of data) {
    const previous = buckets.at(-1);
    if (monthly && previous?.date.getMonth() === day.date.getMonth()) previous.value += day[statsField];
    else buckets.push({date: day.date, value: day[statsField]});
  }
  const high = Math.max(1, ...buckets.map(b => b.value));
  const label = date => monthly ? date.toLocaleDateString('ru', {month:'short'}) : dayFormat.format(date);
  return `  <div class="segments" aria-label="Период">${Object.entries(periods).map(([key,title]) => `<button data-period="${key}" aria-pressed="${statsPeriod === key}">${title}</button>`).join('')}</div>
  <section class="panel analysis"><div class="metrics two">${metric('В среднем',display(totals[statsField]/count))}${metric('Всего',display(totals[statsField]))}</div>
    <div class="stat-plot"><div class="stat-scale">${[1,.75,.5,.25,0].map(f=>`<span>${display(high*f)}</span>`).join('')}</div><div class="stat-columns" role="img" aria-label="${monthly ? 'По месяцам' : 'По дням'}, ${units}">${buckets.map(b => `<i style="height:${b.value/high*100}%" title="${label(b.date)} · ${display(b.value)} ${units}"></i>`).join('')}</div></div>
    <div class="stat-axis"><span>${label(buckets[0].date)}</span><span>${label(buckets[Math.floor(buckets.length/2)].date)}</span><span>${label(buckets.at(-1).date)}</span></div>
  </section><details class="trend-note"><summary>Узнайте, как меняется ${statsField === 'steps' ? 'количество шагов' : 'дистанция'} и что означает эта тенденция. <b>Изучить</b></summary><p>Среднее за день — сумма за выбранный период, делённая на число дней. Высота столбца показывает ${monthly ? 'итог месяца' : 'итог дня'}.</p></details><div class="stats-actions"><a href="#journal">Все данные</a><button data-action="print-stats">Отчет в формате PDF</button></div><div class="period-summary">${metric('В движении',duration(totals.seconds))}${metric('Калории ≈',number(totals.calories),'ккал')}</div>`;
}

function journalScreen() {
  const activities = [...journal.activities];
  if (feedTab === 'Популярные') activities.sort((a,b) => Number(!!journal.extras.likes?.[b.id]) - Number(!!journal.extras.likes?.[a.id]) || b.meters-a.meters);
  const body = feedTab === 'Группы' ? groupsScreen() : activities.map(a => activityCard(a)).join('') || '<div class="empty panel">В ленте пока нет тренировок<a href="#gps">Начать тренировку</a></div>';
  return choiceBar(['Подписан','Популярные','Группы'],feedTab,'feed')+`<div class="journal-list">${body}</div>`;
}

const challenges = [
  ['distance','Соревнования по дистанции','Как далеко вы можете пройти за месяц?'],
  ['steps','Соревнования по шагам','Пройдите 10 000 шагов в день'],
];
const categories = ['Глобальная конкуренция','Лига','Приключения','Медали','Поблизости','Группы','Значки и сертификаты','История'];

function contestScreen() {
  const items = challenges.filter(([,title]) => title.toLocaleLowerCase('ru').includes(contestSearch.toLocaleLowerCase('ru')));
  const joined = journal.extras.joined || {};
  const now = new Date();
  const remaining = new Date(now.getFullYear(),now.getMonth()+1,0).getDate() - now.getDate();
  const month = now.toLocaleDateString('ru',{month:'long'});
  const cards = items.map(([id,title,sub]) => `<article class="challenge"><b class="medal" style="--sprite:${id==='steps'?9:8}">${now.getMonth()+1}</b><div><h2>${month}, ${title.toLowerCase()}</h2><p>${sub}</p><div class="challenge-count"><span>♙ ${Number(!!joined[id])}</span><span>Дней осталось: ${remaining}</span></div><button data-join="${id}" aria-pressed="${!!joined[id]}">${joined[id] ? 'Вы участвуете' : 'Присоединиться'}</button></div></article>`).join('');
  return choiceBar(['Соревнования','Группы','Задание','Поблизости'],contestTab,'contest')+
    (contestTab === 'Соревнования' ? `<div class="category-grid">${categories.map((label,i)=>`<a href="#${i===1?'league':i===5?'groups':i===0||i===2?'challenge':'category/'+i}"><i aria-hidden="true" style="--sprite:${i}"></i>${label}</a>`).join('')}</div><a href="#challenge" class="quest"><img src="quest.png" alt="November Quest"></a><h2 class="group-title">РЕКОМЕНДУЕМЫЕ</h2>${cards || '<p class="empty">Соревнований не найдено</p>'}` :
     contestTab === 'Группы' ? groupsScreen() : contestTab === 'Задание' ? joined.steps || joined.distance ? challenges.filter(([id])=>joined[id]).map(([,name])=>row(name,'challenge')).join('') : row('Выбрать соревнование','challenge') : `<p class="empty">${contestTab === 'Группы' ? 'Групп пока нет' : 'Поблизости пока нет соревнований'}</p>`);
}

function groupsScreen() {
  const groups = journal.extras.groups || [];
  return `<section class="panel menu-list"><h2>Группы</h2>${groups.map(name=>`<p>${escapeText(name)}</p>`).join('') || '<p>Групп пока нет</p>'}
    <form class="settings" id="team-form"><label>Название команды<input name="name" maxlength="60" required></label><button class="secondary">Создать команду</button></form></section>`;
}
function leagueScreen() {
  return '<section class="league-state"><img src="league.png" alt=""><h1>Эта лига закрыта</h1><p>Новые лиги открываются каждый понедельник утром.</p><details class="league-help"><summary>Что такое Лиги Pacer?</summary><p>Раздел для недельного рейтинга участников по активности.</p></details></section>';
}

function moreScreen() {
  return `<section class="panel menu-list">${row('Профиль','profile')}${row('Настройки','settings')}${row('Тренировки GPS','gps')}${row('Задать маршрут','manual')}${row('Мои тренировки','journal')}${row('Вес','weight')}${row('Кровяное давление','pressure')}</section>`;
}

function healthScreen(key) {
  const weight = key === 'weight';
  const values = journal.extras[key] || [];
  return `<form class="panel settings" id="health-form"><label>${weight ? 'Вес, кг' : 'Верхнее давление, мм рт. ст.'}<input name="first" type="number" step="${weight ? '0.1' : '1'}" min="1" required></label>${weight?'':'<label>Нижнее давление, мм рт. ст.<input name="second" type="number" min="1" required></label>'}<button class="primary">Добавить запись</button></form><section class="panel menu-list"><h2>История</h2>${values.map(v=>`<p>${escapeText(v.date)}　${Number(v.first)}${weight?' кг':' / '+Number(v.second)}</p>`).join('') || '<p>Записей пока нет</p>'}</section>`;
}

function workoutChart(title, summary, points, meters, id, source = '') {
  if (points.length < 2 || !points.every(point => Number.isFinite(point.value))) return '';
  const values = points.map(point => point.value);
  const step = Math.max(1, Math.ceil((Math.max(...values) - Math.min(...values)) / 3));
  const lower = Math.floor(Math.min(...values));
  const upper = lower + 3 * (step + 1);
  const series = points.map(point => [Math.min(310, 310 * point.meters / meters).toFixed(2), (117 - (point.value - lower) * 114 / (upper - lower)).toFixed(2)]);
  const line = series.map(point => point.join(',')).join(' ');
  const divisions = meters >= 800 ? 7 : 3;
  return `<section class="panel detail-chart">${heading(title, `<span class="muted">${summary}</span>`)}
    <div class="graph"><div class="graph-scale" aria-hidden="true">${[3,2,1,0].map(index => `<span>${number(lower + index * (step + 1))}</span>`).join('')}</div>
    <svg viewBox="0 0 310 120" preserveAspectRatio="none" role="img" aria-label="${title} по дистанции"><defs><linearGradient id="${id}" x2="0" y2="1"><stop offset="0" class="graph-stop"/><stop offset="1" class="graph-stop graph-stop-end"/></linearGradient></defs><path class="graph-grid" d="M0 3H310 M0 41H310 M0 79H310 M0 117H310"/><polygon points="${series[0][0]},117 ${line} ${series.at(-1)[0]},117" fill="url(#${id})"/><polyline points="${line}" class="graph-line"/></svg></div>
    <div class="graph-labels"><span>0</span>${Array.from({length: divisions}, (_, index) => `<span>${number(meters * (index + 1) / (1000 * divisions), meters < 800 ? 2 : 1)}${index === divisions - 1 ? ' км' : ''}</span>`).join('')}</div>${source}
  </section>`;
}

function cadenceChart(activity) {
  const stride = activity.meters / Math.max(1, activity.steps);
  const points = activity.samples.slice(1).map((point, index) => {
    const previous = activity.samples[index];
    return {meters: (point.meters + previous.meters) / 2,
      value: Math.min(260, 60 * (point.meters - previous.meters) / Math.max(0.1, point.seconds - previous.seconds) / stride)};
  });
  if (points.length) points.unshift({...points[0], meters: 0});
  if (points.length) points.push({...points.at(-1), meters: activity.meters});
  return workoutChart('Частота шагов ≈', `Средняя ${number(activity.steps * 60 / activity.seconds)} шаг/мин`, points, activity.meters, 'cadence-fill');
}

async function showElevation(activity, target) {
  let profile = elevations.get(activity.id);
  if (!profile) {
    const request = new AbortController();
    elevationRequest = request;
    const timeout = setTimeout(() => request.abort(), 6000);
    try {
      profile = await loadElevation(activity.points, request.signal);
      if (profile) elevations.set(activity.id, profile);
    } catch { /* The workout remains readable when the terrain service is unavailable. */ }
    finally { clearTimeout(timeout); }
  }
  if (!target.isConnected) return;
  if (!profile) {
    target.innerHTML = '<section class="panel detail-chart"><h2>Высота</h2><p class="helper">Данные рельефа недоступны.</p><button class="text-link retry-height" data-action="retry-height">Повторить</button></section>';
    return;
  }
  const source = '<p class="chart-source">Рельеф по карте · <a href="https://open-meteo.com/en/docs/elevation-api" target="_blank" rel="noopener">Open-Meteo / Copernicus DEM</a></p>';
  if (profile) {
    const climb = profile.reduce((sum, point, index) => index ? sum + Math.max(0, point.value - profile[index - 1].value) : 0, 0);
    target.innerHTML = workoutChart('Высота', `Набор ≈ ${number(climb)} м`, profile, activity.meters, 'elevation-fill', source);
    document.querySelector('#workout-climb').textContent = `${number(climb)} м`;
    let meters = 0;
    let previous = profile[0].value;
    for (const [index, cell] of [...document.querySelectorAll('.split-elevation')].entries()) {
      meters += activity.splits[index].meters;
      const end = profile.findIndex(point => point.meters >= meters);
      const from = profile[Math.max(0, end - 1)];
      const to = profile[end];
      const value = end > 0 ? from.value + (to.value - from.value) * (meters - from.meters) / (to.meters - from.meters) : profile.at(-1).value;
      const delta = Math.round(value - previous) || 0;
      cell.textContent = `${delta > 0 ? '+' : ''}${number(delta)} м`;
      previous = value;
    }
  }
}

function reportPace(seconds) {
  const value = pace(seconds);
  return value.includes(':') ? `${value.replace(':', '′')}″` : value;
}

function activityScreen(activity) {
  const splitPaces = activity.splits.map(split => split.seconds * 1000 / split.meters);
  const fastest = Math.min(...splitPaces);
  const slowest = Math.max(...splitPaces);
  const started = new Date(activity.startedAt);
  return `<div class="workout-report"><div class="workout-map-wrap"><div id="map" class="map activity-map" aria-label="Карта тренировки"></div></div>
  <button class="fit-workout icon-button" data-action="fit-workout" aria-label="Показать весь маршрут">${icon('locate')}</button><div class="workout-map-tools"><a class="workout-profile" href="#profile">${profileLabel(dateFormat.format(started))}</a>
    <button class="report-toggle" type="button" data-action="toggle-workout" aria-expanded="false" aria-controls="workout-scroll">Показатели</button></div>
  <div class="workout-scroll" id="workout-scroll" tabindex="0" role="region" aria-label="Показатели тренировки"><div class="map-window"><button type="button" class="window-fit" data-action="fit-workout" aria-label="Вписать маршрут">${icon('locate')}</button><button type="button" class="window-map" aria-label="Карта" data-action="toggle-workout" aria-expanded="true" aria-controls="workout-scroll">${icon('layers')}</button><span>${mapAttribution}</span></div><div class="workout-sheet">
  <section class="detail-summary"><div class="activity-meta"><span>${icon('shoe')}${activityTitle(activity)}</span></div>
    <div class="distance-row"><div class="main-distance">${number(activity.meters / 1000, 2)} <small>км</small></div><time>${dateText(started)}</time></div>
    ${activity.samples.length > 2 ? '<div class="speed-key"><span>Медленнее</span><i aria-hidden="true"></i><span>Быстрее</span></div>' : ''}
    <div class="metrics detail-metrics">${metric('Сред. темп', reportPace(activity.averagePace), '/км')}${metric('Длительность', duration(activity.seconds).replace(/^00:/, ''))}${metric('Калории', number(activity.calories))}${metric('Шаги', number(activity.steps))}${metric('Восхождение', '<span id="workout-climb">—</span>')}${metric('Ср. скорость', number(activity.meters / activity.seconds * 3.6, 1), 'км/ч')}</div>
  </section>
  <section class="splits">${heading('Отрезки')}<div class="split-list"><div class="split split-head"><span>Км</span><span>Pace</span><span>Высота</span></div>${activity.splits.map((split, index) => `<div class="split"><span>${split.meters >= 999.9 ? index + 1 : `&lt;${index + 1}`}</span><div class="split-track${splitPaces[index] === fastest ? ' fastest' : ''}"><i style="--bar:${Math.max(12, splitPaces[index] / slowest * 100)}%"></i><strong>${reportPace(splitPaces[index])}</strong></div><span class="split-elevation">—</span></div>`).join('')}</div></section>
  ${cadenceChart(activity)}<div id="workout-elevation"><p class="helper terrain-loading">Загружаем профиль высоты…</p></div><button type="button" class="route-export secondary" data-action="share-route">${icon('share')}Отправить маршрут <small>Отправить ›</small></button>
  <section class="comment-list"><div class="comment-heading"><h2>Комментарии</h2><small>${activity.source === 'manual' ? 'Ручной маршрут' : 'Запись GPS'}</small></div>${(journal.extras.comments?.[activity.id] || []).map(text=>`<p>${escapeText(text)}</p>`).join('')}</section></div></div>
  <form class="comment-form" id="comment-form"><input name="text" maxlength="400" aria-label="Комментарий" required><button>Отправить</button></form></div>`;
}

async function shareRoute(activity) {
  const track = activity.points.map(([lat, lon]) => `<trkpt lat="${Number(lat)}" lon="${Number(lon)}"/>`).join('');
  const title = `${kindName[activity.kind]} · ${dateText(activity.startedAt)}`;
  const file = new File([`<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Маршрут" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${title}</name><trkseg>${track}</trkseg></trk></gpx>`], `marshrut-${todayKey(activity.startedAt)}.gpx`, {type: 'application/gpx+xml'});
  if (navigator.canShare?.({files: [file]})) {
    try { await navigator.share({title, files: [file]}); return; }
    catch (error) { if (error.name === 'AbortError') return; }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

function kinds(selected, action) {
  return `<div class="segments" aria-label="Тип тренировки">${Object.entries(kindName).map(([type, label]) => `<button type="button" data-action="${action}" data-kind="${type}" aria-pressed="${selected === type}">${icon(type)}${label}</button>`).join('')}</div>`;
}

function gpsScreen() {
  return `<div class="page-head"><h1>Тренировка</h1>${recording ? '' : '<button type="button" class="secondary" data-action="open-manual">Задать маршрут</button>'}</div>
    ${recording ? '' : kinds(gpsKind, 'gps-kind')}
    <div class="panel gps-panel"><div class="map gps-map" id="map" aria-label="Карта GPS"></div><div class="map-tools">${control('locate', 'Моё местоположение', 'locate')}</div></div>
    <div class="panel gps-performance"><div class="metrics detail-metrics">${metric('Дистанция', `<span id="gps-distance">${number((recording?.meters || 0) / 1000, 2)}</span>`, 'км')}${metric('Время', `<span id="gps-time">${duration(recording ? elapsed() : 0)}</span>`)}${metric('Темп', `<span id="gps-pace">${recording?.meters > 0 ? pace(elapsed() * 1000 / recording.meters) : '—'}</span>`, '/км')}</div>
    <button class="primary ${recording ? 'stop' : ''}" data-action="${recording ? 'stop' : 'start'}">${icon(recording ? 'stop' : 'play')}${recording ? 'Завершить' : 'Начать'}</button>
    <p class="helper" id="gps-status">${recording?.status || 'Для записи GPS держите приложение открытым.'}</p></div>`;
}

function manualScreen() {
  return `<form id="manual-form"><section class="panel compose-map"><div id="map" class="map draft-map" aria-label="Карта для добавления точек"></div>
  <div class="map-tools">${control('locate', 'Моё местоположение', 'locate')}</div><div class="compose-tools"><div><strong id="draft-distance">—</strong><span id="point-count"></span></div>${control('undo', 'Убрать последнюю точку', 'undo')}${control('pin', 'Перейти к координатам', 'coords')}</div>
  <div class="segments route-mode" aria-label="Соединение точек">${[['roads','По дорожкам'],['direct','По прямой']].map(([mode,label]) => `<button type="button" data-action="route-mode" data-mode="${mode}" aria-pressed="${draft.mode === mode}">${label}</button>`).join('')}</div>
  <div class="route-status" id="route-status" hidden><span id="route-message" role="status"></span><button type="button" class="secondary" data-action="retry-route" hidden>Повторить</button></div>
  <div class="coords" id="coords" hidden><label for="coordinate">Координаты центра карты</label><div><input id="coordinate" placeholder="56.8391, 60.6135" autocomplete="off"><button type="button" class="secondary" data-action="move">Перейти</button></div></div></section>
  <section class="panel compose-fields">${kinds(draft.kind, 'draft-kind')}<div class="field-grid"><label>Дата<input name="date" type="date" required></label><label>Время старта<input name="time" type="time" required></label><label>Примерный темп<input name="pace" type="text" required placeholder="10:30" autocomplete="off" aria-describedby="pace-hint"></label></div>
  <p class="helper" id="pace-hint">Темп в минутах и секундах на километр</p><p class="form-error" id="manual-error" role="alert" hidden></p><button type="submit" class="primary">Сохранить тренировку</button></section></form>`;
}

function settingsScreen() {
  return `<div class="page-head"><h1>Настройки</h1></div><form class="panel settings" id="goal-form"><label>Дневная цель по шагам<input name="goal" type="number" required min="100" max="100000" step="1" value="${journal.goal}"></label><button class="primary">Сохранить цель</button></form>
  <section class="panel settings">${heading('Перенос журнала')}<button type="button" class="secondary" data-action="export-journal">Скачать журнал</button><button type="button" class="secondary" data-action="import-journal">Загрузить журнал</button><input id="journal-file" type="file" accept="application/json,.json" aria-label="Файл журнала" hidden></section>
  <section class="panel settings">${heading('Установка на iPhone')}<p>В Safari нажмите «Поделиться», затем «На экран Домой». Включите «Открывать как веб-приложение», если Safari покажет этот переключатель.</p><p>Журнал хранится на этом устройстве. Шаги и калории рассчитываются по тренировкам.</p></section>`;
}

function profileScreen() {
  return `<div class="page-head"><h1>Профиль</h1></div><form class="panel settings profile-form" id="profile-form">
    <div class="profile-identity">${profileLabel()}</div>
    <div class="profile-fields"><label>Имя<input name="firstName" maxlength="60" autocomplete="given-name" required></label>
    <label>Фамилия<input name="lastName" maxlength="60" autocomplete="family-name" required></label></div>
    <button class="primary">Сохранить профиль</button></form>`;
}

function newDraft() {
  const now = new Date();
  return {mode: 'roads', points: [], route: null, routeState: 'idle', kind: gpsKind, date: todayKey(now), time: timeFormat.format(now), pace: gpsKind === 'walk' ? '10:30' : '6:00'};
}

function currentScreen() {
  return location.hash.slice(1) || 'today';
}

function render(keepPosition = false) {
  const view = currentScreen();
  const [screen, id] = view.split('/');
  if (lastView === 'manual' && draft && map) placement = {center: map.center(), zoom: map.zoom()};
  stopPreviews?.();
  stopPreviews = null;
  elevationRequest?.abort();
  map?.remove();
  map = null;
  content.dataset.screen = screen;
  const titles = {groups:'Группы',league:'Лига',journal:'Лента',more:'Еще',weight:'Вес',pressure:'Кровяное давление',challenge:'Соревнования',category:categories[Number(id)] || 'Соревнования'};
  const homeTabs = `<a href="#today" class="${screen==='today'?'chosen':''}">Дом</a><a href="#gps" id="gps-tab" class="${screen==='gps'?'chosen':''}">GPS</a>`;
  const statTabs = `<a href="#overview" class="${screen==='overview'?'chosen':''}">Статистика</a><button data-stats-field="steps" class="${screen==='stats' && statsField==='steps'?'chosen':''}">Шаги</button><a href="#weight" class="${screen==='weight'?'chosen':''}">Вес</a><a href="#pressure" class="${screen==='pressure'?'chosen':''}">Кровяное давление</a><button data-stats-field="meters" class="${screen==='stats' && statsField==='meters'?'chosen':''}">Дистанция</button>`;
  header.innerHTML = `<a class="profile-avatar" href="#profile" aria-label="Профиль"></a><div class="top-switch">${['today','gps'].includes(screen)?homeTabs:['stats','overview','weight','pressure'].includes(screen)?statTabs:screen==='contests'?'<form id="contest-search"><input type="search" name="query" placeholder="Введите ключевое слово или событие" aria-label="Поиск соревнований" value="'+escapeText(contestSearch)+'"></form>':titles[screen] || ''}</div><a class="icon-button" href="#more" aria-label="Еще">${icon('more')}</a>`;
  header.classList.remove('subpage');
  content.classList.remove('workout-page');
  tabs.hidden = screen === 'activity' || screen === 'manual';
  for (const tab of tabs.querySelectorAll('a')) {
    if (tab.dataset.tab === ({gps:'today',overview:'stats',weight:'stats',pressure:'stats',category:'contests',challenge:'contests',profile:'more',settings:'more'}[screen] || screen)) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (screen === 'manual') {
    draft ||= newDraft();
    header.innerHTML = back('Новая тренировка', 'gps');
    header.classList.add('subpage');
    content.innerHTML = manualScreen();
    const fields = document.querySelector('#manual-form').elements;
    for (const name of ['date', 'time', 'pace']) fields[name].value = draft[name];
    map = openMap(document.querySelector('#map'), {...placement, onPoint: addPoint});
    refreshDraft();
  } else if (screen === 'activity') {
    const activity = journal.activities.find(a => a.id === id);
    header.innerHTML = back(activity ? (activity.kind === 'walk' ? 'Ходить' : 'Бег') : 'Тренировка', 'journal', activity ? control('share', 'Поделиться маршрутом', 'share-route') + control('more', 'Удалить тренировку', 'activity-menu') : '');
    header.classList.add('subpage');
    content.classList.toggle('workout-page', Boolean(activity));
    content.innerHTML = activity ? activityScreen(activity) : '<div class="empty panel"><strong>Тренировка не найдена</strong><a href="#journal">Открыть журнал</a></div>';
    if (activity) {
      const scroller = document.querySelector('#workout-scroll');
      map = openMap(document.querySelector('#map'), {points: activity.points, samples: activity.samples, averagePace: activity.averagePace,
        workoutVisibleHeight: () => scroller.hidden ? null : scroller.offsetTop + scroller.querySelector('.map-window').offsetHeight});
      if (view.endsWith('/comments')) requestAnimationFrame(()=>document.querySelector('.comment-list')?.scrollIntoView({block:'end'}));
      void showElevation(activity, document.querySelector('#workout-elevation'));
    }
  } else if (screen === 'gps') {
    content.innerHTML = gpsScreen();
    const points = recording?.points || [];
    map = openMap(document.querySelector('#map'), {center: points.at(-1) || defaultCenter, zoom: points.length ? 16 : 14});
    map?.draw(points);
  } else {
    const page = {overview:overviewScreen, groups:groupsScreen, league:leagueScreen, contests:contestScreen, more:moreScreen, weight:()=>healthScreen('weight'),pressure:()=>healthScreen('pressure'),
      challenge:() => challenges.map(([id,title,sub])=>`<section class="panel settings"><h2>${title}</h2><p>${sub}</p><button class="secondary" data-join="${id}">${journal.extras.joined?.[id]?'Вы участвуете':'Присоединиться'}</button></section>`).join(''),
      category:() => row('Соревнования','contests') + (Number(id)===7 ? challenges.filter(([key])=>journal.extras.joined?.[key]).map(([,name])=>row(name,'challenge')).join('') : '<p class="empty">Записей пока нет</p>'), today: todayScreen, journal: journalScreen, stats: statsScreen, settings: settingsScreen, profile: profileScreen};
    content.innerHTML = (page[screen] || todayScreen)();
    if (screen === 'journal' || screen === 'today') stopPreviews = observePreviews(content, journal.activities);
    if (screen === 'settings') {
      header.innerHTML = back('Настройки', 'more');
      header.classList.add('subpage');
    }
    if (screen === 'profile') {
      if (lastView !== 'profile') profileBack = /^(activity\/[a-z0-9-]+|today|journal|stats|settings|more|gps)$/.test(lastView || '') ? lastView : 'today';
      header.innerHTML = back('Маршрут', profileBack);
      header.classList.add('subpage');
      const fields = document.querySelector('#profile-form').elements;
      fields.firstName.value = journal.profile.firstName;
      fields.lastName.value = journal.profile.lastName;
    }
  }
  if (!keepPosition && lastView !== view) {
    window.scrollTo(0, 0);
    content.focus({preventScroll: true});
  }
  lastView = view;
}

function addPoint(point) {
  if (draft.points.length >= 50) return toast('В одном маршруте можно поставить до 50 точек.');
  if (draft.points.length && distance(draft.points.at(-1), point) < 2) return;
  draft.points.push(point);
  planRoute();
}

function refreshDraft() {
  const form = document.querySelector('#manual-form');
  if (!form) return;
  const count = draft.points.length;
  const route = draft.route;
  map?.draw(route?.points || [], {markers: draft.points});
  document.querySelector('#draft-distance').textContent = route ? `${number(route.meters / 1000, 2)} км` : '—';
  document.querySelector('#point-count').textContent = count ? `${count} ${({one:'точка',few:'точки',many:'точек'})[plural.select(count)]}` : 'Нажмите на карту, чтобы добавить точку';
  document.querySelector('[data-action="undo"]').disabled = !count;
  form.querySelector('[type="submit"]').disabled = !route;
  const messages = {
    loading: 'Строим пешеходный маршрут…',
    unreachable: 'Не удалось найти путь между точками. Поставьте точки ближе к пешеходной дорожке.',
    short: 'Путь короче 10 м. Добавьте ещё точку.',
    error: 'Сервис прокладки недоступен. Проверьте интернет и повторите попытку.',
  };
  document.querySelector('#route-status').hidden = !messages[draft.routeState];
  document.querySelector('#route-message').textContent = messages[draft.routeState] || '';
  document.querySelector('[data-action="retry-route"]').hidden = draft.routeState !== 'error';
}

function planRoute() {
  clearTimeout(routeTimer);
  routeRequest?.abort();
  routeRequest = null;
  const currentDraft = draft;
  const points = draft.points.slice();
  draft.route = null;
  draft.routeState = points.length < 2 ? 'idle' : 'loading';
  document.querySelector('#manual-error').hidden = true;
  refreshDraft();
  if (points.length < 2) return;
  if (draft.mode === 'direct') {
    const meters = routeDistance(points);
    draft.routeState = meters < 10 ? 'short' : 'ready';
    if (meters >= 10) draft.route = {points, meters};
    refreshDraft();
    return;
  }

  // Debounce point edits and leave at least a second between public routing requests.
  routeTimer = setTimeout(async () => {
    const request = new AbortController();
    routeRequest = request;
    lastRouteRequest = Date.now();
    const timeout = setTimeout(() => request.abort(), 12000);
    try {
      const path = await fetchWalkingRoute(points, request.signal);
      if (routeRequest !== request) return;
      const meters = path ? routeDistance(path) : 0;
      if (!path) currentDraft.routeState = 'unreachable';
      else if (meters < 10) currentDraft.routeState = 'short';
      else {
        currentDraft.route = {points: path, meters};
        currentDraft.routeState = 'ready';
      }
    } catch {
      if (routeRequest !== request) return;
      currentDraft.routeState = 'error';
    } finally {
      clearTimeout(timeout);
      if (routeRequest === request) {
        routeRequest = null;
        refreshDraft();
      }
    }
  }, Math.max(500, lastRouteRequest + 1100 - Date.now()));
}

function showError(message, field) {
  const error = document.querySelector('#manual-error');
  error.textContent = message;
  error.hidden = false;
  field?.focus();
}

function appendActivity(activity) {
  const activities = [...journal.activities, activity].sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
  return commit({...journal, activities});
}

function exportJournal() {
  const backup = JSON.stringify({format: 'marshrut-journal', version: 1, activities: journal.activities});
  const download = document.createElement('a');
  download.href = URL.createObjectURL(new Blob([backup], {type: 'application/json'}));
  download.download = `marshrut-${todayKey()}.json`;
  document.body.appendChild(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(download.href), 30000);
}

function validBackupActivity(activity) {
  if (!activity || typeof activity.id !== 'string' || !/^[a-f0-9-]{32,36}$/.test(activity.id)) return false;
  if (!['walk', 'run'].includes(activity.kind) || !['gps', 'manual'].includes(activity.source)) return false;
  if (typeof activity.startedAt !== 'string' || !Number.isFinite(Date.parse(activity.startedAt))) return false;
  const validNumber = value => Number.isFinite(value) && value >= 0;
  return ['meters', 'seconds', 'averagePace'].every(key => validNumber(activity[key]) && activity[key] > 0)
    && ['steps', 'calories'].every(key => Number.isSafeInteger(activity[key]) && activity[key] >= 0)
    && Array.isArray(activity.points) && activity.points.length >= 2 && activity.points.length <= 20000
    && activity.points.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)
      && Math.abs(point[0]) <= 90 && Math.abs(point[1]) <= 180)
    && Array.isArray(activity.samples) && activity.samples.length >= 2 && activity.samples.length <= 20000
    && Array.isArray(activity.splits) && activity.splits.length >= 1 && activity.splits.length <= 1000
    && [...activity.samples, ...activity.splits].every(sample => sample && validNumber(sample.seconds) && validNumber(sample.meters));
}

async function importJournal(file) {
  let backup;
  try {
    if (file.size > 4 * 1024 * 1024) throw new Error('File too large');
    backup = JSON.parse(await file.text());
    if (backup?.format !== 'marshrut-journal' || backup.version !== 1 || !Array.isArray(backup.activities)
      || !backup.activities.every(validBackupActivity)) throw new Error('Invalid journal');
  } catch {
    toast('Выберите файл журнала, скачанный из приложения «Маршрут».');
    return;
  }
  const activitiesById = new Map(journal.activities.map(activity => [activity.id, activity]));
  for (const activity of backup.activities) {
    if (!activitiesById.has(activity.id)) activitiesById.set(activity.id, activity);
  }
  const added = activitiesById.size - journal.activities.length;
  if (!added) return toast('В файле нет новых тренировок.');
  const activities = [...activitiesById.values()].sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
  if (commit({...journal, activities})) toast(`Добавлено тренировок: ${number(added)}.`);
}

function locate() {
  if (!navigator.geolocation || !isSecureContext) return toast('Для геолокации откройте приложение по HTTPS.');
  const targetMap = map;
  navigator.geolocation.getCurrentPosition(({coords}) => {
    if (targetMap === map) map?.move([coords.latitude, coords.longitude]);
  }, gpsError => toast(gpsError.code === 1 ? 'Разрешите геолокацию для этого сайта в Safari.' : 'Не удалось определить местоположение.'), {enableHighAccuracy: true, timeout: 10000});
}

function elapsed() {
  return recording ? Math.max(0, (Date.now() - recording.startMillis) / 1000) : 0;
}

function updateGPS() {
  if (!recording || currentScreen() !== 'gps') return;
  document.querySelector('#gps-distance').textContent = number(recording.meters / 1000, 2);
  document.querySelector('#gps-time').textContent = duration(elapsed());
  document.querySelector('#gps-pace').textContent = recording.meters >= 10 ? pace(elapsed() * 1000 / recording.meters) : '—';
  document.querySelector('#gps-status').textContent = recording.status;
}

async function keepAwake() {
  if (!recording || document.hidden || !navigator.wakeLock || (wakeLock && !wakeLock.released)) return;
  const active = recording;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (recording === active) wakeLock = lock;
    else await lock.release();
  } catch { /* Screen wake lock is optional. */ }
}

function receivePosition(position) {
  if (!recording || position.timestamp < recording.startMillis) return;
  const {latitude, longitude, accuracy} = position.coords;
  if (accuracy > 42) {
    recording.status = 'Слабый сигнал GPS. Подождите на открытом месте.';
    updateGPS();
    return;
  }
  const point = [latitude, longitude];
  const previous = recording.points.at(-1);
  const seconds = Math.max(0, (position.timestamp - recording.startMillis) / 1000);
  if (previous) {
    const segment = distance(previous, point);
    const interval = seconds - recording.times.at(-1);
    if (segment < Math.max(4, Math.min(accuracy * 0.55, 13)) || interval <= 0 || segment / interval > 13) return;
    recording.meters += segment;
  }
  recording.points.push(point);
  recording.times.push(recording.times.length ? seconds : 0);
  recording.status = 'GPS активен. Держите приложение открытым.';
  if (currentScreen() === 'gps') {
    map?.move(point);
    map?.draw(recording.points);
  }
  updateGPS();
}

function stopWatch() {
  navigator.geolocation.clearWatch(recording.watchId);
  clearInterval(timer);
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  recording = null;
}

function startGPS() {
  if (!navigator.geolocation || !isSecureContext) return toast('Для записи GPS откройте приложение по HTTPS.');
  recording = {kind: gpsKind, startMillis: Date.now(), points: [], times: [], meters: 0, status: 'Ищем сигнал GPS…'};
  recording.watchId = navigator.geolocation.watchPosition(receivePosition, error => {
    if (!recording) return;
    if (error.code === 1) {
      stopWatch();
      render(true);
      toast('Разрешите геолокацию для этого сайта в Safari.');
      return;
    }
    recording.status = 'Сигнал GPS недоступен. Ищем снова…';
    updateGPS();
  }, {enableHighAccuracy: true, maximumAge: 0, timeout: 15000});
  timer = setInterval(updateGPS, 1000);
  render(true);
  void keepAwake();
}

function finishGPS() {
  if (!recording) return;
  if (recording.meters < 10) {
    if (!confirm('GPS ещё не записал маршрут. Завершить тренировку без сохранения?')) return;
    stopWatch();
    render(true);
    return;
  }
  const seconds = Math.max(1, Math.ceil(elapsed()));
  const track = recording.times.slice();
  track[track.length - 1] = seconds;
  const activity = buildActivity({points: recording.points.slice(), startedAt: new Date(recording.startMillis).toISOString(),
    kind: recording.kind, source: 'gps', track, elapsed: seconds});
  if (!appendActivity(activity)) return;
  stopWatch();
  location.hash = `activity/${activity.id}`;
}

function openDraft() {
  if (recording) return toast('Сначала завершите запись GPS.');
  location.hash = 'manual';
}

const gpsTab = header;
let hold;
let pointerStart;
let suppressTapUntil = 0;
function stopHold() { clearTimeout(hold); pointerStart = null; }
function holdDraft() {
  if (suppressTapUntil > Date.now()) return;
  suppressTapUntil = Date.now() + 1000;
  openDraft();
}
gpsTab.addEventListener('pointerdown', event => {
  if (!event.target.closest('#gps-tab') || !event.isPrimary || event.button !== 0) return;
  pointerStart = [event.clientX, event.clientY];
  hold = setTimeout(holdDraft, 650);
});
gpsTab.addEventListener('pointermove', event => {
  if (pointerStart && Math.hypot(event.clientX - pointerStart[0], event.clientY - pointerStart[1]) > 10) stopHold();
});
for (const event of ['pointerup', 'pointercancel', 'pointerleave']) gpsTab.addEventListener(event, stopHold);
gpsTab.addEventListener('click', event => { if (suppressTapUntil > Date.now()) event.preventDefault(); });
gpsTab.addEventListener('contextmenu', event => { if (event.target.closest('#gps-tab')) { event.preventDefault(); stopHold(); holdDraft(); } });
gpsTab.addEventListener('keydown', event => {
  if (event.target.closest('#gps-tab') && event.shiftKey && event.key === 'Enter') { event.preventDefault(); openDraft(); }
});

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.choice) {
    if (button.dataset.choice === 'feed') feedTab = button.dataset.value;
    else contestTab = button.dataset.value;
    render(true); return;
  }
  if (button.dataset.like || button.dataset.join) {
    const key = button.dataset.like ? 'likes' : 'joined', id = button.dataset.like || button.dataset.join;
    const values = {...journal.extras[key], [id]:!journal.extras[key]?.[id]};
    if (commit({...journal, extras:{...journal.extras,[key]:values}})) {
      if (key === 'likes') button.setAttribute('aria-pressed',String(values[id]));
      else render(true);
    }
    return;
  }
  if (button.dataset.statsField) { statsField = button.dataset.statsField; if (currentScreen() === 'stats') render(true); else location.hash = 'stats'; return; }
  if (button.dataset.period) { statsPeriod = button.dataset.period; render(true); return; }
  switch (button.dataset.action) {
    case 'print-stats': window.print(); break;
    case 'fit-workout': map?.fit(); break;
    case 'open-manual': openDraft(); break;
    case 'route-mode':
      draft.mode = button.dataset.mode;
      for (const option of document.querySelectorAll('[data-mode]')) option.setAttribute('aria-pressed', String(option === button));
      planRoute();
      break;
    case 'retry-height':
    case 'share-route': {
      const activity = journal.activities.find(a => a.id === currentScreen().split('/')[1]);
      if (!activity) break;
      if (button.dataset.action === 'share-route') void shareRoute(activity);
      else {
        button.disabled = true;
        if (view.endsWith('/comments')) requestAnimationFrame(()=>document.querySelector('.comment-list')?.scrollIntoView({block:'end'}));
      void showElevation(activity, document.querySelector('#workout-elevation'));
      }
      break;
    }
    case 'export-journal': exportJournal(); break;
    case 'import-journal': document.querySelector('#journal-file').click(); break;
    case 'locate': locate(); break;
    case 'start': startGPS(); break;
    case 'toggle-workout': {
      const scroller = document.querySelector('#workout-scroll');
      scroller.hidden = !scroller.hidden;
      document.querySelectorAll('[data-action="toggle-workout"]').forEach(control => control.setAttribute('aria-expanded',String(!scroller.hidden)));
      document.querySelector(scroller.hidden ? '.report-toggle' : '.window-map').focus({preventScroll:true});
      if (!scroller.hidden) scroller.scrollTop = 0;
      map?.fit();
      break;
    }
    case 'stop': finishGPS(); break;
    case 'undo': draft.points.pop(); planRoute(); break;
    case 'retry-route': planRoute(); break;
    case 'coords': {
      const row = document.querySelector('#coords');
      row.hidden = !row.hidden;
      if (!row.hidden) document.querySelector('#coordinate').focus();
      break;
    }
    case 'move': {
      const input = document.querySelector('#coordinate');
      const pair = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(input.value);
      if (!pair || Math.abs(Number(pair[1])) > 85 || Math.abs(Number(pair[2])) > 180) return toast('Введите широту и долготу через запятую.');
      map?.move([Number(pair[1]), Number(pair[2])]);
      document.querySelector('#coords').hidden = true;
      break;
    }
    case 'gps-kind': gpsKind = button.dataset.kind; render(true); break;
    case 'draft-kind': {
      const oldDefault = draft.kind === 'walk' ? '10:30' : '6:00';
      draft.kind = button.dataset.kind;
      if (draft.pace === oldDefault) draft.pace = draft.kind === 'walk' ? '10:30' : '6:00';
      render(true);
      break;
    }
    case 'activity-menu': {
      const activityId = currentScreen().split('/')[1];
      if (confirm('Удалить эту тренировку из журнала?') && commit({...journal, activities: journal.activities.filter(a => a.id !== activityId)})) location.hash = 'journal';
      break;
    }
  }
});

document.addEventListener('change', event => {
  if (event.target.id !== 'journal-file' || !event.target.files.length) return;
  void importJournal(event.target.files[0]);
  event.target.value = '';
});

document.addEventListener('input', event => {
  if (event.target.form?.id === 'manual-form' && ['date','time','pace'].includes(event.target.name)) {
    draft[event.target.name] = event.target.value;
    document.querySelector('#manual-error').hidden = true;
  }
});

document.addEventListener('submit', event => {
  const form = event.target;
  event.preventDefault();
  if (form.id === 'team-form') {
    const name=form.elements.name.value.trim();
    if (name && commit({...journal,extras:{...journal.extras,groups:[...new Set([...(journal.extras.groups || []),name])]}})) render(true);
    return;
  }
  if (form.id === 'contest-search') {
    contestSearch = form.elements.query.value.trim(); contestTab = 'Соревнования'; render(true); return;
  }
  if (form.id === 'comment-form') {
    const text = form.elements.text.value.trim(), id = currentScreen().split('/')[1];
    if (!text) return;
    const comments = {...journal.extras.comments,[id]:[...(journal.extras.comments?.[id] || []),text]};
    if (commit({...journal,extras:{...journal.extras,comments}})) {
      const item = document.createElement('p'); item.textContent=text; document.querySelector('.comment-list').append(item); form.reset(); item.scrollIntoView({block:'nearest'});
    }
    return;
  }
  if (form.id === 'health-form') {
    const key=currentScreen(), entry={date:dateText(new Date()),first:Number(form.elements.first.value),second:Number(form.elements.second?.value || 0)};
    if (commit({...journal,extras:{...journal.extras,[key]:[entry,...(journal.extras[key] || [])]}})) render(true);
    return;
  }
  if (form.id === 'manual-form') {
    if (!draft.route) return;
    const values = new FormData(form);
    const targetPace = parsePace(String(values.get('pace')));
    if (!targetPace) return showError('Введите темп в формате 10:30, от 2:00 до 60:00 мин/км.', form.elements.pace);
    const start = new Date(`${values.get('date')}T${values.get('time')}`);
    if (!Number.isFinite(start.getTime()) || start.getTime() > Date.now()) return showError('Укажите дату и время в прошлом или настоящем.', form.elements.date);
    const activity = buildActivity({points: draft.route.points, kind: draft.kind, source: 'manual', startedAt: start.toISOString(), targetPace});
    if (!appendActivity(activity)) return;
    draft = null;
    placement = null;
    location.hash = `activity/${activity.id}`;
  }
  if (form.id === 'goal-form') {
    const goal = Number(new FormData(form).get('goal'));
    if (commit({...journal, goal})) toast('Дневная цель сохранена.');
  }
  if (form.id === 'profile-form') {
    const profile = readProfile(Object.fromEntries(new FormData(form)));
    if (!profile.firstName || !profile.lastName) return toast('Введите имя и фамилию.');
    if (commit({...journal, profile})) {
      form.elements.firstName.value = profile.firstName;
      form.elements.lastName.value = profile.lastName;
      form.querySelector('.profile-identity').innerHTML = profileLabel();
      toast('Профиль сохранён.');
    }
  }
});

window.addEventListener('hashchange', () => render());
document.addEventListener('visibilitychange', () => { if (!document.hidden) { updateGPS(); void keepAwake(); } });
window.addEventListener('pagehide', event => { if (recording && !event.persisted) stopWatch(); });
window.addEventListener('beforeunload', event => { if (recording) event.preventDefault(); });
window.addEventListener('storage', event => {
  if (event.key === storageKey) { journal = load(); render(true); }
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
render();
