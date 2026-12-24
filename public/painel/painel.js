// App Lançamentos: cada oferta em cada país. Mesmo login dos outros apps; só o gestor vê.
const S = { token: localStorage.getItem('esteira.token') || '', d: null, of: null, mk: null, ord: 'gasto' };
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const N = (v, d = 0) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: d }));
const U = (v, d = 2) => (v === null || v === undefined ? '—' : 'US$ ' + N(v, d));
const P = (v, d = 1) => (v === null || v === undefined ? '—' : N(v * 100, d) + '%');
const EST = { ok: 'Pronto', andando: 'Fazendo', falta: 'Falta', voce: 'Depende de você', nao: 'Fica para depois' };
const FASE = { rodando: 'Rodando', preparo: 'Em preparo', pausado: 'Pausado', cortado: 'Teste cortado', fila: 'Na fila' };
const ICO = { ok: '<path d="M4 12.5l5 5L20 6.5"/>', andando: '<path d="M12 5v7l4.5 3"/>', falta: '', voce: '<path d="M12 5v9M12 19v.01"/>', nao: '<path d="M6 12h12"/>' };
const quad = (e) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICO[e]}</svg>`;

function toast(msg, erro = false) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (erro ? ' erro' : ''); clearTimeout(toast.h); toast.h = setTimeout(() => (t.className = ''), erro ? 6000 : 2600); }
async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(S.token ? { authorization: 'Bearer ' + S.token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { localStorage.removeItem('esteira.token'); location.href = '/'; throw new Error('Faça login de novo.'); }
  if (!r.ok) throw new Error(j.erro || `Erro ${r.status}`);
  return j;
}
function prog(ms) {
  const v = ms.flatMap((m) => Object.values(m.etapas)).filter((e) => e !== 'nao');
  return { t: v.length, ok: v.filter((e) => e === 'ok').length, an: v.filter((e) => e === 'andando').length };
}

function quadro(o) {
  return `<div class="quadro"><table><thead><tr><th scope="col">País</th>${S.d.etapas.map((e) => `<th scope="col">${esc(e.nome)}</th>`).join('')}</tr></thead><tbody>
  ${o.mercados.map((m) => `<tr class="${m.id === S.mk ? 'on' : ''}"><td><button class="pais" data-m="${esc(m.id)}" aria-pressed="${m.id === S.mk}"><span class="sg">${esc(m.sigla)}</span><span><b>${esc(m.pais)}</b><span class="fase ${m.fase}">${FASE[m.fase] || ''}</span></span></button></td>
    ${S.d.etapas.map((e) => { const s = m.etapas[e.id]; return `<td><button class="q ${s}" data-m="${esc(m.id)}" data-e="${e.id}" title="${esc(e.nome)}: ${EST[s]}" aria-label="${esc(m.pais)}, ${esc(e.nome)}: ${EST[s]}. Clique para mudar">${quad(s)}</button></td>`; }).join('')}</tr>`).join('')}
  </tbody></table></div>`;
}

function detalhe(o) {
  const m = o.mercados.find((x) => x.id === S.mk); if (!m) return '';
  const k = m.metricas, p = prog([m]), piso = S.d.pisoRoas;
  const cel = (n, v, c = '') => `<div><span>${n}</span><b class="${c}">${v}</b></div>`;
  return `<div class="det"><div>
    <h2>${esc(m.produto || o.nome)}</h2><p>${esc(m.pais)}${m.preco ? `, ${esc(m.preco)}` : ''}. ${p.ok} de ${p.t} etapas prontas.</p>
    ${m.falta.length ? `<h3>O que falta</h3><ul>${m.falta.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : `<h3>Próximo passo</h3><p>Ainda na fila. Entra depois que a primeira onda mostrar resultado.</p>`}
  </div><div>${k ? `<h3 style="margin-top:0">Resultado, ${esc(S.d.periodo)}</h3><div class="num">
    ${cel('ROAS', N(k.roas, 2), piso ? (k.roas >= piso ? 'bom' : 'ruim') : '')}${cel('Vendas', N(k.vendas))}${cel('Gasto', U(k.gasto, 0))}
    ${cel('CPA', U(k.cpa))}${cel('ARPU', U(k.arpu))}${cel('CPC', U(k.cpc))}
    ${cel('CPM', U(k.cpm))}${cel('CTR', P(k.ctr, 2))}${cel('Visita que compra', P(k.conv))}</div>` : `<div class="semteste"><b>Sem teste pago ainda.</b><br>Quando rodar, CPA, CPC, ARPU e ROAS aparecem aqui.</div>`}
    ${m.resultado ? `<h3>${k ? 'Leitura' : 'Plano do teste'}</h3><p>${esc(m.resultado)}</p>` : ''}</div></div>`;
}

function funil() {
  const l = [...S.d.ofertas].filter((o) => o.funil).sort((a, b) => b.funil.arpu - a.funil.arpu); const mx = Math.max(...l.map((o) => o.funil.arpu));
  const f = S.d.ofertas.find((o) => o.id === S.of).funil;
  return `<section class="folha funil"><h2>Quanto cada comprador deixa no Brasil</h2><p class="nota">Valor líquido por comprador na Lastlink. Cinza é o produto com order bump, verde é o upsell.${f ? ` Nesta oferta: ${N(f.compradores)} compradores, ${f.bump === null ? '' : `${P(f.bump)} levam order bump e `}${P(f.taxaUpsell)} levam upsell.` : ''}</p>
  ${l.map((o) => `<div class="l ${o.id === S.of ? 'on' : ''}"><span>${esc(o.nome)}</span><span class="tira" title="Produto R$ ${N(o.funil.front, 2)}, upsell R$ ${N(o.funil.upsell, 2)}"><i style="width:${o.funil.front / mx * 100}%"></i><i style="width:${o.funil.upsell / mx * 100}%"></i></span><b>R$ ${N(o.funil.arpu, 2)}</b></div>`).join('')}</section>`;
}

function telaOfertas() {
  const o = S.d.ofertas.find((x) => x.id === S.of);
  $('#main').innerHTML = `<section class="agora"><h2>O que vem agora</h2><ol>${S.d.agora.map((a) => `<li class="${a.quem === 'Você' ? 'voce' : ''}"><b>${esc(a.quem)}</b><span>${esc(a.texto)}</span><span>${esc(a.onde)}</span></li>`).join('')}</ol></section>
  <div class="lanc"><nav class="menu" aria-label="Ofertas">${S.d.ofertas.map((x) => { const p = prog(x.mercados); const r = x.mercados.filter((m) => m.fase === 'rodando').length, pr = x.mercados.filter((m) => m.fase === 'preparo').length;
    return `<button data-o="${esc(x.id)}" class="${x.id === S.of ? 'on' : ''}" aria-pressed="${x.id === S.of}"><b>${esc(x.nome)}</b><span class="barra" aria-hidden="true"><i style="width:${p.ok / p.t * 100}%"></i><i class="a" style="width:${p.an / p.t * 100}%"></i></span><small>${p.ok} de ${p.t} prontas${r ? `, ${r} rodando` : pr ? `, ${pr} em preparo` : ''}</small></button>`; }).join('')}</nav>
  <div><section class="folha"><div class="cab"><h1>${esc(o.nome)}</h1><p>${esc(o.nota)}</p><div class="leg">${Object.entries(EST).map(([k, t]) => `<span><i class="q ${k}">${quad(k)}</i>${t}</span>`).join('')}</div></div>${quadro(o)}${detalhe(o)}</section>${funil()}</div></div>`;
  $$('.menu button').forEach((b) => b.onclick = () => abrir(b.dataset.o));
  $$('.pais').forEach((b) => b.onclick = () => { S.mk = b.dataset.m; redesenha(); if (innerWidth < 961) $('.det').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
  $$('.quadro .q').forEach((b) => b.onclick = () => muda(o, b.dataset.m, b.dataset.e));
}
function redesenha() { const y = scrollY, x = $('.quadro')?.scrollLeft || 0, mx = $('.menu')?.scrollLeft || 0; telaOfertas(); scrollTo(0, y); $('.quadro').scrollLeft = x; $('.menu').scrollLeft = mx; }
function abrir(id) { S.of = id; const o = S.d.ofertas.find((x) => x.id === id); S.mk = (o.mercados.find((m) => m.fase === 'preparo') || o.mercados[0]).id; redesenha(); }
async function muda(o, mk, et) {
  const m = o.mercados.find((x) => x.id === mk), ant = m.etapas[et], ks = Object.keys(EST), novo = ks[(ks.indexOf(ant) + 1) % ks.length];
  m.etapas[et] = novo; S.mk = mk; redesenha(); $(`.quadro .q[data-m="${mk}"][data-e="${et}"]`)?.focus();
  try { await api('/api/painel/etapa', { method: 'POST', body: { oferta: o.id, mercado: mk, etapa: et, estado: novo } }); toast(`${m.pais}: ${S.d.etapas.find((e) => e.id === et).nome} agora está em "${EST[novo]}".`); }
  catch (e) { m.etapas[et] = ant; redesenha(); toast(`Não salvou: ${e.message}`, true); }
}

function telaResultados() {
  const C = [['nome', 'Oferta e país'], ['gasto', 'Gasto'], ['vendas', 'Vendas'], ['roas', 'ROAS'], ['cpa', 'CPA'], ['arpu', 'ARPU'], ['cpc', 'CPC'], ['cpm', 'CPM'], ['ctr', 'CTR'], ['conv', 'Visita que compra']];
  const l = S.d.ofertas.flatMap((o) => o.mercados.filter((m) => m.metricas).map((m) => ({ nome: o.nome, m, ...m.metricas })));
  l.sort((a, b) => (S.ord === 'nome' ? a.nome.localeCompare(b.nome) : ['cpa', 'cpc', 'cpm'].includes(S.ord) ? a[S.ord] - b[S.ord] : b[S.ord] - a[S.ord]));
  $('#main').innerHTML = `<section class="folha tab"><div class="in"><h1>Resultados dos testes</h1><p class="nota">Utmify, ${esc(S.d.periodo)}, em dólar. Cada upsell conta como um pedido, então onde o upsell vende bem o CPA por comprador é maior que o mostrado. Clique num título para ordenar.</p></div>
  <table><thead><tr>${C.map(([k, t]) => `<th scope="col"${S.ord === k ? ' aria-sort="other"' : ''}><button data-k="${k}" class="${S.ord === k ? 'on' : ''}">${t}</button></th>`).join('')}</tr></thead><tbody>
  ${l.map((r) => `<tr><td>${esc(r.nome)}<small>${esc(r.m.pais)}, ${FASE[r.m.fase].toLowerCase()}</small></td><td>${U(r.gasto, 0)}</td><td>${N(r.vendas)}</td><td><b class="${S.d.pisoRoas ? (r.roas >= S.d.pisoRoas ? 'bom' : 'ruim') : ''}">${N(r.roas, 2)}</b></td><td>${U(r.cpa)}</td><td>${U(r.arpu)}</td><td>${U(r.cpc)}</td><td>${U(r.cpm)}</td><td>${P(r.ctr, 2)}</td><td>${P(r.conv)}</td></tr>`).join('')}</tbody></table></section>`;
  $$('.tab th button').forEach((b) => b.onclick = () => { S.ord = b.dataset.k; telaResultados(); });
}

function rota() {
  const r = location.hash.replace('#/', '');
  $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.r === r));
  r === 'resultados' ? telaResultados() : telaOfertas();
}
(async function boot() {
  if (!S.token) { location.href = '/'; return; }
  try {
    const eu = (await api('/api/eu')).usuario; S.d = await api('/api/painel');
    if (!S.d.ofertas.length) throw new Error('O painel ainda está vazio. Peça ao Maestro para carregar as ofertas.');
    S.of = S.d.ofertas[0].id; S.mk = (S.d.ofertas[0].mercados.find((m) => m.fase === 'preparo') || S.d.ofertas[0].mercados[0]).id;
    $('#app').innerHTML = `<div class="top of"><div class="brand"><a href="/" title="Voltar ao hub">Kaian Digital</a><span class="crumb">Lançamentos</span></div><span></span><div class="clock">Atualizado em <b>${esc(S.d.atualizado)}</b></div></div>
    <nav class="nav"><a href="#/" data-r="">Ofertas</a><a href="#/resultados" data-r="resultados">Resultados</a><span class="grow"></span><span class="who">${esc(eu.nome)}</span></nav><main id="main"></main>`;
    addEventListener('hashchange', rota); rota();
  } catch (e) { $('#app').innerHTML = `<div class="login"><div class="login-box"><h1>Lançamentos</h1><p class="lede">${esc(e.message)}</p><p><a class="btn ghost" href="/">Voltar ao hub</a></p></div></div>`; }
})();
