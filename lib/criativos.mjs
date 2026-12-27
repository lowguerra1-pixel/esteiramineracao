// API do app Criativos (Setor de Criativos): a base de criativos, o kanban de 72h, o motor de veredito,
// o sync com a Meta Marketing API e o webhook de vendas da Lastlink.
// Rotas em /api/cr/* (o prefixo /api/criativos já é do Swipe da Esteira de Repertório).

import { acharDuplicadas, relatorio } from './duplicadas.mjs';
import { chavesVapid, inscrever, desinscrever, enviarPush, inscricoes as inscricoesPush } from './push.mjs';
import { syncLastlink, lastlinkConfigurada } from './lastlink.mjs';
import { rodarCriacao, gerarTake, conferirTake, lerTakesMd, magnificConfigurado } from './criacao.mjs';
import { carregarGuias, faltaPara, kitDe, escreverERevisar, ID_GUIA, idKit } from './guia.mjs';
import { importarBiblioteca, importarPesquisa, escolherFichas, corpoFicha, SITUACOES, PESQUISA_DRIVE } from './biblioteca.mjs';

const META_API = 'https://graph.facebook.com/v21.0';
const STATUS = ['fila', 'briefing', 'producao', 'revisao', 'aprovado', 'no_ar', 'meio', 'vencedor', 'fadiga', 'morto'];
const RODANDO = ['no_ar', 'meio', 'vencedor', 'fadiga'];
const MIX_POR_ESTADO = { escalando: { modelagem: 60, variacao: 30, zero: 10 }, em_risco: { modelagem: 20, variacao: 30, zero: 50 }, validacao: { modelagem: 0, variacao: 20, zero: 80 }, pausada: { modelagem: 60, variacao: 30, zero: 10 }, encerrada: { modelagem: 60, variacao: 30, zero: 10 } };
// roasSegue = piso de lucro da operação (abaixo disso não paga a conta). Níveis de vencedor: quanto maior o ROAS, mais filhos e mais verba.
const REGRAS_PADRAO = { gastoMin: 150, vendasMin: 5, roasSegue: 1.4, roasMorre: 1.0, vencedorVendas: 20, roasVencedor: null, variacaoVendas: null, volumeVendas: 50, volumeRoas: 1.5, metaLucroDia: 3000, cotaBase: 160, cotaDegraus: [80, 160, 240, 320, 400], cotaNovosPct: 25, cotaRoiSobe: 2, cotaRoiDesce: 1, cotaCustoCampanha: 300, cotaAdsPorCampanha: 10, impostoPct: 0, fadigaQueda: 0.3, filhos: 3, horasVeredito: 72, diasRisco: 14, diasMeio: 7,
  metaSemanal: 60, // criativos novos por oferta por semana: o Analista dimensiona a leva para fechar essa conta
  // Mix da leva pelo ROAS 7d da OFERTA (não por estado fixo): oferta forte multiplica o validado (80%) e explora pouco (20%);
  // oferta fraca inverte. Em risco (14 dias sem vencedor novo) força exploração. modelagem = bodies/execuções no ângulo validado; variacao = hooks/copies dos vencedores; zero = ângulo/mecanismo novo (planilha de ângulos).
  mixPorRoas: [ { roas: 2.3, nome: 'forte', modelagem: 40, variacao: 40, zero: 20 }, { roas: 1.4, nome: 'ok', modelagem: 30, variacao: 30, zero: 40 }, { roas: 0, nome: 'fraca', modelagem: 10, variacao: 20, zero: 70 } ],
  // Árvore de multiplicação de um vencedor: hookVisual = mesmo áudio e body, só os 3 primeiros segundos mudam (barato);
  // hookFalado = copy nova no mesmo ângulo (hook falado + visual); body = corpo novo dentro do ângulo validado.
  niveis: [ { nome: 'ouro', roas: 3, hookVisual: 10, hookFalado: 10, body: 5, verba: '+20%/dia até 1,0x o custo/IC médio' }, { nome: 'prata', roas: 2, hookVisual: 8, hookFalado: 6, body: 3, verba: '+20% uma vez; reavaliar em 72h' }, { nome: 'bronze', roas: 1.4, hookVisual: 4, hookFalado: 2, body: 0, verba: 'manter' } ] };
const nivelDe = (R, roas) => (R.niveis || REGRAS_PADRAO.niveis).find((n) => (roas ?? 0) >= n.roas) || null;
// Portão de volume: nenhum filho (árvore ou variação de meio) abre sobre pai com menos de `variacaoVendas` vendas
// (padrão = vencedorVendas) e ROAS < roasVencedor (padrão = roasSegue). Com 1–2 vendas uma compra joga o ROAS a 5 e virava Ouro.
// Duas portas: a normal (≥ variacaoVendas e ROAS ≥ roasVencedor) OU a de VOLUME (≥ volumeVendas com ROAS ≥ volumeRoas) —
// muita venda derruba o ROAS porque o gasto é alto, mas o lucro absoluto compensa (regra provisória do João, 30/11: 50 vendas / 1,5).
export const passaPortao = (R, total) => {
  const v = total?.vendas ?? 0, r = total?.roas ?? 0;
  const normal = v >= (R.variacaoVendas ?? R.vencedorVendas ?? 20) && r >= (R.roasVencedor ?? R.roasSegue ?? 1.4);
  const volume = R.volumeVendas > 0 && v >= R.volumeVendas && r >= (R.volumeRoas ?? 1.5);
  return normal || volume;
};

export const agora = () => new Date().toISOString();
const diaISO = (d = new Date()) => new Date(d.getTime() - 3 * 3600e3).toISOString().slice(0, 10); // dia no fuso de Brasília
const diasAtras = (n) => diaISO(new Date(Date.now() - n * 864e5));
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(String(v).replace(',', '.')));
const round = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toFixed(d)));

// Lê um campo do payload da Lastlink sem depender de maiúsculas e minúsculas.
function pega(obj, ...caminho) {
  let o = obj;
  for (const k of caminho) {
    if (!o || typeof o !== 'object') return undefined;
    const chave = Object.keys(o).find((x) => x.toLowerCase() === k.toLowerCase());
    o = chave === undefined ? undefined : o[chave];
  }
  return o;
}

// ---------------------------------------------------------------- nomes de anúncio
// O ID do criativo é o nome do anúncio no Meta, limpo: sem " — Cópia", sem o que vem depois de "|", sem espaços nas pontas.
export const limparNome = (s) => {
  let t = String(s || '').split('|')[0];
  try { if (/%[0-9a-f]{2}/i.test(t)) t = decodeURIComponent(t); } catch { /* fica como veio */ }
  return t.replace(/\+/g, ' ').replace(/\s*[—–-]\s*c[oó]pia(\s*\d*)?\s*$/gi, '').replace(/\//g, '-').replace(/\s+/g, ' ').trim();
};
// Chave tolerante pra casar nome de anúncio com id de card: ignora caixa, espaços em volta de hífen e hífen duplicado
// ("BARCONST - S2A-HV01" == "BARCONST-S2A-HV01" == "barconst-s2a-hv01").
export const chaveNome = (s) => limparNome(s).toLowerCase().replace(/\s*[—–-]\s*/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-');
// O Supabase devolve no máximo 1000 linhas por consulta: pagina até acabar.
export async function sbAll(sb, path, body) {
  const out = []; const sep = path.includes('?') ? '&' : '?';
  for (let off = 0; ; off += 1000) {
    const page = await sb(`${path}${sep}limit=1000&offset=${off}`, body ? { method: 'POST', body } : {});
    out.push(...page); if (page.length < 1000) break;
  }
  return out;
}
const prefixoDe = (id) => String(id || '').toUpperCase().split(/[-_ ]/)[0];
export const formatoDoNome = (id) => {
  const s = String(id || '').toUpperCase();
  if (/UGC/.test(s)) return 'UGC';
  if (/\bCAR|CARROSSEL/.test(s)) return 'CAR';
  if (/\bVID|VIDEO|HV\d|AD\d+H\d/.test(s)) return 'VID';
  if (/\bIMG|IMAGEM|ORG\d|TXT\d/.test(s)) return 'IMG';
  return null;
};
const levaDoNome = (id) => { const m = String(id || '').match(/[-_]L(\d{1,2})[-_]/i); return m ? Number(m[1]) : null; };

function ofertaDoNome(ofertas, nome) {
  const up = String(nome || '').toUpperCase();
  const pref = prefixoDe(up);
  for (const o of ofertas) {
    const prefs = [o.id, ...(o.prefixos || [])].map((p) => String(p).toUpperCase());
    if (prefs.some((p) => pref === p || up.startsWith(p + '-') || up.startsWith(p + '_') || up.startsWith(p + ' '))) return o;
  }
  return null;
}

// ---------------------------------------------------------------- formato app <-> banco
export const ofertaApp = (r) => ({ id: r.id, nome: r.nome, familia: r.familia, estado: r.estado, mix: r.mix, prefixos: r.prefixos || [], produtos: r.produtos || [], pastaDrive: r.pasta_drive, pvUrl: r.pv_url, notas: r.notas, tetoIc: r.teto_ic, metaSemanal: r.meta_semanal || null, pesquisaDrive: r.pesquisa_drive || [], temPesquisa: !!(r.pesquisa_resumo || r.pesquisa), pesquisaResumo: r.pesquisa_resumo || null, criadoEm: r.criado_em, atualizadoEm: r.atualizado_em });
const levaApp = (r) => ({ id: r.id, ofertaId: r.oferta_id, numero: r.numero, planejada: r.planejada, noAr: r.no_ar, hipotese: r.hipotese, status: r.status, codigo: r.codigo || null, veredito: r.veredito || null, hipoteses: r.hipoteses || [], criadoEm: r.criado_em });
const criativoApp = (r) => ({
  id: r.id, ofertaId: r.oferta_id, levaId: r.leva_id, tipo: r.tipo, paiId: r.pai_id, formato: r.formato, angulo: r.angulo, mecanismo: r.mecanismo,
  hook: r.hook, body: r.body, copy: r.copy, arquivoUrl: r.arquivo_url, status: r.status, statusEm: r.status_em, noArEm: r.no_ar_em, score: r.score,
  aprendizado: r.aprendizado, basePesquisa: r.base_pesquisa || null, fichas: r.fichas || [], marcacoes: r.marcacoes || {},
  projeto: r.projeto || null, projetoEm: r.projeto_em || null, entrega: r.entrega || null, variavel: r.variavel || null, hipotese: r.hipotese || null, muda: r.muda || null,
  historico: r.historico || [], criadoPor: r.criado_por, criadoEm: r.criado_em, atualizadoEm: r.atualizado_em,
});
const CAMPOS_CRIATIVO = { ofertaId: 'oferta_id', levaId: 'leva_id', tipo: 'tipo', paiId: 'pai_id', formato: 'formato', angulo: 'angulo', mecanismo: 'mecanismo', hook: 'hook', body: 'body', copy: 'copy', arquivoUrl: 'arquivo_url', score: 'score', aprendizado: 'aprendizado', basePesquisa: 'base_pesquisa', marcacoes: 'marcacoes', variavel: 'variavel', hipotese: 'hipotese', muda: 'muda' };
const CAMPOS_OFERTA = { nome: 'nome', familia: 'familia', estado: 'estado', mix: 'mix', prefixos: 'prefixos', produtos: 'produtos', pastaDrive: 'pasta_drive', pvUrl: 'pv_url', notas: 'notas', tetoIc: 'teto_ic', metaSemanal: 'meta_semanal', pesquisaDrive: 'pesquisa_drive', pesquisaResumo: 'pesquisa_resumo' };

const metricas = (r) => {
  const gasto = Number(r.gasto) || 0, receita = Number(r.receita) || 0, vendas = Number(r.vendas) || 0;
  return {
    gasto: round(gasto), vendas, receita: round(receita), reembolsos: Number(r.reembolsos) || 0,
    roas: gasto > 0 ? round(receita / gasto) : null, cpa: vendas > 0 && gasto > 0 ? round(gasto / vendas) : null,
    impressoes: Number(r.impressoes) || 0, cliques: Number(r.cliques) || 0, lpv: Number(r.lpv) || 0, ic: Number(r.ic) || 0,
    ctr: r.impressoes > 0 ? round((r.cliques / r.impressoes) * 100) : null,
    hookRate: r.impressoes > 0 && r.video_3s > 0 ? round((r.video_3s / r.impressoes) * 100) : null,
    holdRate: r.impressoes > 0 && r.video_75 > 0 ? round((r.video_75 / r.impressoes) * 100) : null,
    conversao: r.lpv > 0 ? round((vendas / r.lpv) * 100) : null,
    primeiroDia: r.primeiro_dia, ultimoDia: r.ultimo_dia,
  };
};

// ---------------------------------------------------------------- leitura agregada
async function carregarTudo(sb) {
  const [ofertas, levas, criativos, total, d7, d30, cfgRows] = await Promise.all([
    sb('esteira_cr_ofertas?select=*&order=nome.asc'),
    sb('esteira_cr_levas?select=*&order=planejada.desc.nullslast,numero.desc'),
    sbAll(sb, 'esteira_cr_criativos?select=*&order=criado_em.desc'),
    sbAll(sb, 'rpc/esteira_cr_resumo', {}),
    sbAll(sb, 'rpc/esteira_cr_resumo', { p_desde: diasAtras(6) }),
    sbAll(sb, 'rpc/esteira_cr_resumo', { p_desde: diasAtras(29) }),
    sb('esteira_config?chave=in.(cr_regras,cr_contas,cr_ultimo_sync,cr_ultimo_veredito)&select=chave,valor'),
  ]);
  const porId = (rows) => Object.fromEntries(rows.map((r) => [r.criativo_id, metricas(r)]));
  const mT = porId(total), m7 = porId(d7), m30 = porId(d30);
  const cfg = Object.fromEntries(cfgRows.map((r) => [r.chave, r.valor]));
  return {
    ofertas: ofertas.map(ofertaApp), levas: levas.map(levaApp),
    criativos: criativos.map((r) => ({ ...criativoApp(r), total: mT[r.id] || metricas({}), d7: m7[r.id] || metricas({}), d30: m30[r.id] || metricas({}) })),
    regras: { ...REGRAS_PADRAO, ...(cfg.cr_regras || {}) }, contas: cfg.cr_contas || [], ultimoSync: cfg.cr_ultimo_sync || null, ultimoVeredito: cfg.cr_ultimo_veredito || null,
  };
}

// Painel: os números que ficam no topo. Vencedor "novo" = virou vencedor nos últimos 7 dias.
async function painel(sb, tudo) {
  const hoje = diaISO();
  const [vendas7, vendas14] = await Promise.all([
    sbAll(sb, `esteira_cr_vendas?pago_em=gte.${diasAtras(6)}&reembolso=eq.false&is_test=eq.false&select=oferta_id,criativo_id,valor`),
    sbAll(sb, `esteira_cr_vendas?pago_em=gte.${diasAtras(13)}&pago_em=lt.${diasAtras(6)}&reembolso=eq.false&is_test=eq.false&select=oferta_id,valor`),
  ]);
  const soma = (rows) => rows.reduce((acc, v) => { acc[v.oferta_id || '?'] = (acc[v.oferta_id || '?'] || 0) + (Number(v.valor) || 0); return acc; }, {});
  const r7 = soma(vendas7), r14 = soma(vendas14);
  const total7 = Object.values(r7).reduce((a, b) => a + b, 0);
  const maior = Object.entries(r7).sort((a, b) => b[1] - a[1])[0];
  const venc7 = tudo.criativos.filter((c) => c.status === 'vencedor' && c.statusEm >= new Date(Date.now() - 7 * 864e5).toISOString());
  const porOferta = tudo.ofertas.map((o) => {
    const cs = tudo.criativos.filter((c) => c.ofertaId === o.id);
    const ultimoVenc = cs.filter((c) => c.status === 'vencedor' || (c.historico || []).some((h) => h.para === 'vencedor')).map((c) => (c.historico || []).filter((h) => h.para === 'vencedor').map((h) => h.em).sort().pop() || c.statusEm).sort().pop();
    const proxima = tudo.levas.filter((l) => l.ofertaId === o.id && l.status === 'planejada' && l.planejada && l.planejada >= hoje).sort((a, b) => a.planejada.localeCompare(b.planejada))[0];
    return {
      id: o.id, nome: o.nome, estado: o.estado, receita7: round(r7[o.id] || 0), receitaSemanaAnterior: round(r14[o.id] || 0),
      lucro7: round((r7[o.id] || 0) * (1 - Number(tudo.regras?.impostoPct ?? 0) / 100) - cs.reduce((a, c) => a + (c.d7.gasto || 0), 0)),
      gasto7: round(cs.reduce((a, c) => a + (c.d7.gasto || 0), 0)), roas7: (() => { const g = cs.reduce((a, c) => a + (c.d7.gasto || 0), 0); return g >= 50 ? round((r7[o.id] || 0) / g) : null; })(),
      rodando: cs.filter((c) => RODANDO.includes(c.status)).length, vencedores: cs.filter((c) => c.status === 'vencedor').length,
      emFila: cs.filter((c) => ['fila', 'briefing', 'producao', 'revisao', 'aprovado'].includes(c.status)).length,
      diasSemVencedor: ultimoVenc ? Math.floor((Date.now() - new Date(ultimoVenc).getTime()) / 864e5) : null,
      proximaLeva: proxima ? { id: proxima.id, data: proxima.planejada } : null,
    };
  });
  // Lucro por dia (14 dias): receita paga no dia − gasto do dia − imposto (regras.impostoPct, % da receita; padrão 0).
  const impostoPct = Number(tudo.regras?.impostoPct ?? 0) / 100;
  const [vendasDia, gastoDia] = await Promise.all([
    sbAll(sb, `esteira_cr_vendas?pago_em=gte.${diasAtras(13)}&reembolso=eq.false&is_test=eq.false&select=pago_em,valor,oferta_id`),
    sbAll(sb, `esteira_cr_metricas?dia=gte.${diasAtras(13).slice(0, 10)}&select=dia,gasto,criativo_id`),
  ]);
  const ofertaDoCriativo = Object.fromEntries(tudo.criativos.map((c) => [c.id, c.ofertaId]));
  const porDia = {};
  for (const v of vendasDia) { const d = diaISO(new Date(v.pago_em)); (porDia[d] ||= { receita: 0, gasto: 0 }).receita += Number(v.valor) || 0; }
  for (const g of gastoDia) { const d = String(g.dia).slice(0, 10); (porDia[d] ||= { receita: 0, gasto: 0 }).gasto += Number(g.gasto) || 0; }
  const dias = Object.keys(porDia).sort();
  const lucroDe = (x) => round(x.receita * (1 - impostoPct) - x.gasto);
  const serie = dias.map((d) => ({ dia: d, receita: round(porDia[d].receita), gasto: round(porDia[d].gasto), lucro: lucroDe(porDia[d]) }));
  const ontem = diaISO(new Date(Date.now() - 864e5));
  const ult7 = serie.filter((x) => x.dia < hoje).slice(-7);
  const lucro = {
    metaDia: Number(tudo.regras?.metaLucroDia ?? 3000), impostoPct: impostoPct * 100,
    hoje: serie.find((x) => x.dia === hoje) || { dia: hoje, receita: 0, gasto: 0, lucro: 0 },
    ontem: serie.find((x) => x.dia === ontem) || { dia: ontem, receita: 0, gasto: 0, lucro: 0 },
    media7: ult7.length ? round(ult7.reduce((a, x) => a + x.lucro, 0) / ult7.length) : 0,
    diasAcimaMeta7: ult7.filter((x) => x.lucro >= Number(tudo.regras?.metaLucroDia ?? 3000)).length,
    serie,
  };
  return {
    hoje, lucro, vencedoresSemana: venc7.length, metaVencedores: 5,
    ofertasAcima5k: porOferta.filter((o) => o.receita7 >= 5000).length, metaOfertas: 4,
    shareMaior: total7 > 0 && maior ? { oferta: maior[0], pct: Math.round((maior[1] / total7) * 100) } : null,
    receita7: round(total7), porOferta,
  };
}

// ---------------------------------------------------------------- histórico e transições
async function mudarStatus(sb, q, c, para, por, nota, extra = {}) {
  if (!STATUS.includes(para)) throw new Error(`Status desconhecido: ${para}`);
  const hist = [...(c.historico || []), { em: agora(), de: c.status, para, por, ...(nota ? { nota } : {}) }];
  const body = { status: para, status_em: agora(), historico: hist, atualizado_em: agora(), ...extra };
  if (para === 'no_ar' && !c.no_ar_em) body.no_ar_em = agora();
  const [r] = await sb(`esteira_cr_criativos?id=eq.${q(c.id)}`, { method: 'PATCH', body, prefer: 'return=representation' });
  return r;
}

async function garantirCriativo(sb, q, { id, oferta, status = 'no_ar', noArEm, criadoPor = 'sync', tipo, paiId, levaId }) {
  const [ex] = await sb(`esteira_cr_criativos?id=eq.${q(id)}&select=*`);
  if (ex) return ex;
  const row = {
    id, oferta_id: oferta.id, leva_id: levaId || null, tipo: tipo || 'modelagem', pai_id: paiId || null, formato: formatoDoNome(id), status, status_em: agora(),
    no_ar_em: status === 'no_ar' ? (noArEm || agora()) : null, criado_por: criadoPor, historico: [{ em: agora(), de: null, para: status, por: criadoPor }],
  };
  // A leva sai do nome (CFAM-L4-…) quando existir.
  const n = levaDoNome(id);
  if (n && !levaId) {
    const lid = `${oferta.id}-L${n}`;
    const [l] = await sb(`esteira_cr_levas?id=eq.${q(lid)}&select=id`);
    if (!l) await sb('esteira_cr_levas?on_conflict=id', { method: 'POST', body: { id: lid, oferta_id: oferta.id, numero: n, status: status === 'no_ar' ? 'no_ar' : 'planejada', no_ar: status === 'no_ar' ? diaISO() : null }, prefer: 'resolution=ignore-duplicates' });
    row.leva_id = lid;
  }
  const [criado] = await sb('esteira_cr_criativos?on_conflict=id', { method: 'POST', body: row, prefer: 'resolution=ignore-duplicates,return=representation' });
  return criado || (await sb(`esteira_cr_criativos?id=eq.${q(id)}&select=*`))[0];
}

// ---------------------------------------------------------------- Meta Marketing API
// Token: a variável META_ACCESS_TOKEN (System User, não expira) ou o token de usuário guardado em
// Ajustes › Conectar Meta (trocado por um de 60 dias e renovado pelo cron a cada 30 dias, como a UTMIFY faz).
export async function tokenMeta({ sb, env }) {
  if (env('META_ACCESS_TOKEN')) return env('META_ACCESS_TOKEN');
  const [cfg] = await sb('esteira_config?chave=eq.cr_meta_token&select=valor');
  return cfg?.valor?.token || '';
}
async function trocarTokenLongo(tokenCurto, env) {
  if (!env('META_APP_ID') || !env('META_APP_SECRET')) throw new Error('Faltam META_APP_ID e META_APP_SECRET na Netlify.');
  const u = new URL(`${META_API}/oauth/access_token`);
  u.searchParams.set('grant_type', 'fb_exchange_token'); u.searchParams.set('client_id', env('META_APP_ID')); u.searchParams.set('client_secret', env('META_APP_SECRET')); u.searchParams.set('fb_exchange_token', tokenCurto);
  const r = await fetch(u); const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Meta: ${j?.error?.message || r.status}`);
  return { token: j.access_token, exp: new Date(Date.now() + (Number(j.expires_in) || 60 * 86400) * 1000).toISOString() };
}
export async function renovarTokenMeta({ sb, env, setConfig }) {
  if (env('META_ACCESS_TOKEN')) return { ok: true, fonte: 'env' };
  const [cfg] = await sb('esteira_config?chave=eq.cr_meta_token&select=valor');
  const t = cfg?.valor; if (!t?.token) return { ok: false, motivo: 'sem token' };
  const diasRestantes = (new Date(t.exp).getTime() - Date.now()) / 864e5;
  if (diasRestantes > 30) return { ok: true, diasRestantes: Math.round(diasRestantes) };
  const novo = await trocarTokenLongo(t.token, env);
  await setConfig('cr_meta_token', { ...novo, renovadoEm: agora(), usuario: t.usuario || null });
  return { ok: true, renovado: true };
}

async function metaGet(path, params, token) {
  const u = new URL(`${META_API}/${path}`);
  Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v)));
  u.searchParams.set('access_token', token);
  const r = await fetch(u);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Meta: ${j?.error?.message || r.status}`);
  return j;
}
async function metaTodos(path, params, token) {
  let out = [], j = await metaGet(path, params, token);
  out = out.concat(j.data || []);
  let i = 0;
  while (j.paging?.next && i++ < 40) {
    const r = await fetch(j.paging.next); j = await r.json();
    if (!r.ok) throw new Error(`Meta: ${j?.error?.message || r.status}`);
    out = out.concat(j.data || []);
  }
  return out;
}
const acao = (lista, tipo) => Number((lista || []).find((a) => a.action_type === tipo)?.value || 0);

// ---------------------------------------------------------------- Tráfego: foto de campanhas/conjuntos (verba, status, lance) e leitura ao vivo
// Grava em esteira_cr_campanhas_dia a foto do dia (a última do dia vence). Só campanhas/conjuntos com anúncio ligado a um card nosso
// ou criados nos últimos 60 dias — evita puxar a conta inteira.
// Posicionamentos (Facebook x Instagram x AN x WhatsApp) por conta e por semana, direto do Meta: responde "o Instagram entrega?".
export async function posicionamentos(ctx, { contas, desde, ate, incremento = 7 } = {}) {
  const { sb } = ctx;
  const token = await tokenMeta(ctx); if (!token) return { ok: false, motivo: 'sem token Meta' };
  const cfgContas = contas || (await sb('esteira_config?chave=eq.cr_contas&select=valor'))[0]?.valor || [];
  const out = [];
  for (const conta of cfgContas) {
    const act = `act_${String(conta).replace(/^act_/, '')}`;
    try {
      const info = await metaGet(`${act}`, { fields: 'name,currency' }, token).catch(() => ({}));
      const j = await metaGet(`${act}/insights`, { level: 'account', breakdowns: 'publisher_platform', fields: 'spend,impressions,actions,action_values', time_range: JSON.stringify({ since: desde, until: ate }), time_increment: incremento, limit: 500 }, token);
      const linhas = (j.data || []).map((d) => {
        const act_ = (d.actions || []).find((a) => a.action_type === 'omni_purchase' || a.action_type === 'purchase');
        const val = (d.action_values || []).find((a) => a.action_type === 'omni_purchase' || a.action_type === 'purchase');
        return { de: d.date_start, ate: d.date_stop, plataforma: d.publisher_platform, gasto: Number(d.spend || 0), impressoes: Number(d.impressions || 0), compras: Number(act_?.value || 0), receita: Number(val?.value || 0) };
      });
      out.push({ conta: act, nome: info.name || act, moeda: info.currency || '?', linhas });
    } catch (e) { out.push({ conta: act, erro: e.message.slice(0, 120) }); }
  }
  return { ok: true, desde, ate, contas: out };
}
export async function syncCampanhas(ctx, { contas } = {}) {
  const { sb, env, setConfig } = ctx;
  const token = await tokenMeta(ctx); if (!token) return { ok: false, motivo: 'sem token Meta' };
  const cfgContas = contas || (await sb('esteira_config?chave=eq.cr_contas&select=valor'))[0]?.valor || [];
  const cambio = await taxasCambio({ sb, setConfig });
  const dia = diaISO();
  const linhas = []; let erros = 0;
  for (const conta of cfgContas) {
    const act = `act_${String(conta).replace(/^act_/, '')}`;
    try {
      const moeda = (await metaGet(`${act}`, { fields: 'currency' }, token).catch(() => ({})))?.currency || 'BRL';
      const fator = taxa(cambio, moeda);
      const cents = (v) => v == null || v === '' ? null : Math.round(Number(v) / 100 * fator * 100) / 100;
      const centsOrig = (v) => v == null || v === '' ? null : Number(v) / 100;
      const desde = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
      const camps = await metaGet(`${act}/campaigns`, { fields: 'id,name,status,effective_status,daily_budget,lifetime_budget,bid_strategy,updated_time', filtering: [{ field: 'updated_time', operator: 'GREATER_THAN', value: desde }], limit: 200 }, token);
      for (const c of camps.data || []) linhas.push({ dia, conta_id: act.replace('act_', ''), campaign_id: c.id, adset_id: '', nome: c.name, campaign_name: c.name, status: c.status, effective_status: c.effective_status, verba_dia: cents(c.daily_budget), verba_orig: centsOrig(c.daily_budget), moeda, verba_total: cents(c.lifetime_budget), lance: c.bid_strategy || null, atualizado_em: agora() });
      const sets = await metaGet(`${act}/adsets`, { fields: 'id,name,campaign_id,status,effective_status,daily_budget,lifetime_budget,bid_strategy,updated_time', filtering: [{ field: 'updated_time', operator: 'GREATER_THAN', value: desde }], limit: 500 }, token);
      const nomeCamp = Object.fromEntries((camps.data || []).map((c) => [c.id, c.name]));
      for (const a of sets.data || []) linhas.push({ dia, conta_id: act.replace('act_', ''), campaign_id: a.campaign_id, adset_id: a.id, nome: a.name, campaign_name: nomeCamp[a.campaign_id] || null, status: a.status, effective_status: a.effective_status, verba_dia: cents(a.daily_budget), verba_orig: centsOrig(a.daily_budget), moeda, verba_total: cents(a.lifetime_budget), lance: a.bid_strategy || null, atualizado_em: agora() });
    } catch (e) { erros++; console.error('campanhas', act, e.message); }
  }
  for (let i = 0; i < linhas.length; i += 500) await sb('esteira_cr_campanhas_dia?on_conflict=dia,campaign_id,adset_id', { method: 'POST', body: linhas.slice(i, i + 500), prefer: 'resolution=merge-duplicates' });
  return { ok: true, linhas: linhas.length, contas: cfgContas.length, erros };
}

// ---- Cota mensal de ads por oferta (30/11, João + Thiago): toda oferta começa em cotaBase (160/mês = 16 campanhas CBO 1-1-10),
// 25% obrigatoriamente do zero. No fecho do mês: ROI ≥ cotaRoiSobe E gastou pelo menos o custo de teste da cota (campanhas × R$ 300)
// → sobe um degrau; ROI < cotaRoiDesce → desce um degrau; senão mantém. Cotas vigentes ficam em config cr_cotas {OF: {cota, historico}}.
// ROI do mês = receita ÷ gasto total da oferta (bruto; impostoPct dá o líquido).
export async function cotaMensal(sb, cfg, { mes = null } = {}) {
  const R = { ...REGRAS_PADRAO, ...(cfg.regras || {}) };
  const hoje = diaISO();
  const mesRef = mes || hoje.slice(0, 7);
  const ini = `${mesRef}-01`;
  const fimD = new Date(Date.UTC(Number(mesRef.slice(0, 4)), Number(mesRef.slice(5, 7)), 1)); // 1º do mês seguinte
  const fim = fimD.toISOString().slice(0, 10);
  const diasNoMes = Math.round((Date.UTC(Number(mesRef.slice(0, 4)), Number(mesRef.slice(5, 7)), 0) - Date.UTC(Number(mesRef.slice(0, 4)), Number(mesRef.slice(5, 7)) - 1, 0)) / 864e5);
  const diasPassados = mesRef === hoje.slice(0, 7) ? Number(hoje.slice(8, 10)) : diasNoMes;
  const [ofertas, cr, met, vendas] = await Promise.all([
    sb('esteira_cr_ofertas?select=id,nome,estado'),
    sbAll(sb, 'esteira_cr_criativos?select=id,oferta_id,pai_id,variavel,status,projeto_em,entrega,criado_em'),
    sbAll(sb, `esteira_cr_metricas?dia=gte.${ini}&dia=lt.${fim}&select=criativo_id,gasto`),
    sbAll(sb, `esteira_cr_vendas?pago_em=gte.${ini}T03:00:00Z&pago_em=lt.${fim}T03:00:00Z&reembolso=eq.false&is_test=eq.false&select=oferta_id,valor`),
  ]);
  const cotas = cfg.cr_cotas || {};
  const crOf = Object.fromEntries(cr.map((c) => [c.id, c.oferta_id]));
  const gastoOf = {}; for (const m of met) { const o = crOf[m.criativo_id]; if (o) gastoOf[o] = (gastoOf[o] || 0) + Number(m.gasto || 0); }
  const recOf = {}, vdOf = {}; for (const v of vendas) { if (!v.oferta_id) continue; recOf[v.oferta_id] = (recOf[v.oferta_id] || 0) + Number(v.valor || 0); vdOf[v.oferta_id] = (vdOf[v.oferta_id] || 0) + 1; }
  const noMes = (iso) => { if (!iso) return false; const d = diaISO(new Date(iso)); return d >= ini && d < fim; }; // dia no fuso de Brasília
  const degraus = (R.cotaDegraus || [80, 160, 240, 320, 400]).slice().sort((a, b) => a - b);
  const passo = (cota, dir) => { const i = degraus.findIndex((d) => d >= cota); const j = Math.min(degraus.length - 1, Math.max(0, (i < 0 ? degraus.length - 1 : i) + dir)); return degraus[j]; };
  return ofertas.map((o) => {
    const vig = cotas[o.id] || {};
    const cota = Number(vig.cota || R.cotaBase);
    const novosMin = Math.ceil(cota * (R.cotaNovosPct / 100));
    const meus = cr.filter((c) => c.oferta_id === o.id);
    const enviados = meus.filter((c) => noMes(c.projeto_em));            // projetos mandados ao editor no mês
    const entregues = meus.filter((c) => noMes(c.entrega?.em));          // ads prontos no mês
    const ehNovo = (c) => !c.pai_id || c.variavel === 'angulo';
    const gasto = Math.round(gastoOf[o.id] || 0), receita = Math.round(recOf[o.id] || 0);
    const roi = gasto > 0 ? Math.round((receita / gasto) * 100) / 100 : null;
    const roiLiq = roi !== null && R.impostoPct ? Math.round(roi * (1 - R.impostoPct / 100) * 100) / 100 : roi;
    const custoTeste = (cota / R.cotaAdsPorCampanha) * R.cotaCustoCampanha;
    const usouCota = gasto >= custoTeste;
    let proposta = cota, motivo = 'mantém (ROI entre os limites)';
    if (roi === null) { motivo = 'sem gasto no mês'; }
    else if (roi >= R.cotaRoiSobe && usouCota) { proposta = passo(cota, +1); motivo = `ROI ${roi} ≥ ${R.cotaRoiSobe} e gastou R$ ${gasto} (≥ custo de teste R$ ${custoTeste})`; }
    else if (roi >= R.cotaRoiSobe) { motivo = `ROI ${roi} bom, mas gastou R$ ${gasto} < custo de teste R$ ${custoTeste} — não usou a cota`; }
    else if (roi < R.cotaRoiDesce) { proposta = passo(cota, -1); motivo = `ROI ${roi} < ${R.cotaRoiDesce}`; }
    if (proposta === cota && !/mantém|sem gasto|não usou/.test(motivo)) motivo += ' (já no degrau limite)';
    const ritmo = diasPassados ? Math.round((enviados.length / diasPassados) * diasNoMes) : 0;
    return {
      ofertaId: o.id, nome: o.nome, estado: o.estado, mes: mesRef, cota, novosMin, degraus,
      enviados: enviados.length, enviadosNovos: enviados.filter(ehNovo).length, entregues: entregues.length, entreguesNovos: entregues.filter(ehNovo).length,
      ritmoMes: ritmo, campanhasSemana: Math.round((cota / R.cotaAdsPorCampanha / 4) * 10) / 10,
      gasto, receita, vendas: vdOf[o.id] || 0, roi, roiLiq, custoTeste, usouCota,
      proposta, motivo, aplicadaEm: vig.em || null, historico: vig.historico || [],
    };
  });
}

// Leitura para a skill de tráfego: campanhas/conjuntos ativos hoje + métricas 7d/3d/ontem dos nossos anúncios dentro deles + mudanças de verba/status recentes.
export async function lerCampanhas(sb, { dias = 7, ofertaId = null } = {}) {
  const hoje = diaISO();
  const fotos = await sbAll(sb, `esteira_cr_campanhas_dia?dia=gte.${diasAtras(dias + 7).slice(0, 10)}&select=*&order=dia.asc`);
  const ads = await sbAll(sb, 'esteira_cr_ads?select=ad_id,ad_name,campaign_id,campaign_name,adset_id,adset_name,criativo_id,conta_id');
  const met = await sbAll(sb, `esteira_cr_metricas?dia=gte.${diasAtras(dias - 1).slice(0, 10)}&select=ad_id,dia,gasto,impressoes,cliques,lpv,ic,criativo_id`);
  const vendas = await sbAll(sb, `esteira_cr_vendas?pago_em=gte.${diasAtras(dias - 1)}&reembolso=eq.false&is_test=eq.false&select=criativo_id,valor,pago_em,oferta_id`);
  const crOf = Object.fromEntries((await sbAll(sb, 'esteira_cr_criativos?select=id,oferta_id')).map((c) => [c.id, c.oferta_id]));
  const adInfo = Object.fromEntries(ads.map((a) => [a.ad_id, a]));
  // receita por criativo por dia → distribuída por anúncio proporcionalmente ao gasto do dia (um criativo pode estar em vários conjuntos)
  const gastoCrDia = {}; for (const m of met) if (m.criativo_id) gastoCrDia[`${m.criativo_id}|${m.dia}`] = (gastoCrDia[`${m.criativo_id}|${m.dia}`] || 0) + Number(m.gasto || 0);
  const recCrDia = {}; for (const v of vendas) { const d = diaISO(new Date(v.pago_em)); if (v.criativo_id) recCrDia[`${v.criativo_id}|${d}`] = (recCrDia[`${v.criativo_id}|${d}`] || 0) + Number(v.valor || 0); }
  const vendasCrDia = {}; for (const v of vendas) { const d = diaISO(new Date(v.pago_em)); if (v.criativo_id) vendasCrDia[`${v.criativo_id}|${d}`] = (vendasCrDia[`${v.criativo_id}|${d}`] || 0) + 1; }
  const ontem = diaISO(new Date(Date.now() - 864e5)), d3 = diasAtras(2).slice(0, 10);
  const agg = {}; // chave campaign|adset
  for (const m of met) {
    const a = adInfo[m.ad_id]; if (!a) continue;
    const ofer = crOf[a.criativo_id || m.criativo_id] || null; if (ofertaId && ofer !== ofertaId) continue;
    const k = `${a.campaign_id}|${a.adset_id}`;
    const g = agg[k] ||= { campaign_id: a.campaign_id, campaign_name: a.campaign_name, adset_id: a.adset_id, adset_name: a.adset_name, conta_id: a.conta_id, oferta: ofer, anuncios: new Set(), d7: { gasto: 0, receita: 0, vendas: 0, impressoes: 0, cliques: 0, lpv: 0, ic: 0 }, d3: { gasto: 0, receita: 0, vendas: 0, ic: 0 }, ontem: { gasto: 0, receita: 0, vendas: 0, ic: 0 } };
    g.anuncios.add(a.criativo_id || a.ad_name);
    const gasto = Number(m.gasto || 0); const chave = `${a.criativo_id || m.criativo_id}|${m.dia}`;
    const parte = gastoCrDia[chave] ? gasto / gastoCrDia[chave] : 0;
    const rec = (recCrDia[chave] || 0) * parte, vd = (vendasCrDia[chave] || 0) * parte;
    for (const [nome, cond] of [['d7', true], ['d3', m.dia >= d3], ['ontem', m.dia === ontem]]) {
      if (!cond) continue; const t = g[nome];
      t.gasto += gasto; t.receita += rec; t.vendas += vd; t.ic += Number(m.ic || 0);
      if (nome === 'd7') { t.impressoes += Number(m.impressoes || 0); t.cliques += Number(m.cliques || 0); t.lpv += Number(m.lpv || 0); }
    }
  }
  const fotoHoje = {}; const hist = {};
  for (const f of fotos) { const k = `${f.campaign_id}|${f.adset_id || ''}`; (hist[k] ||= []).push(f); if (f.dia === hoje || !fotoHoje[k] || f.dia > fotoHoje[k].dia) fotoHoje[k] = f; }
  const fin = (t) => ({ gasto: round(t.gasto), receita: round(t.receita), vendas: round(t.vendas), lucro: round(t.receita - t.gasto), roas: t.gasto >= 20 ? round(t.receita / t.gasto) : null, cpa: t.vendas >= 1 ? round(t.gasto / t.vendas) : null, arpu: t.vendas >= 1 ? round(t.receita / t.vendas) : null, custoIC: t.ic >= 1 ? round(t.gasto / t.ic) : null, ic: round(t.ic), ...(t.impressoes != null ? { ctr: t.impressoes ? round(t.cliques / t.impressoes * 100) : null, cpm: t.impressoes ? round(t.gasto / t.impressoes * 1000) : null, lpv: t.lpv } : {}) });
  const mudancas = (k) => { const h = hist[k] || []; const out = []; for (let i = 1; i < h.length; i++) { const a = h[i - 1], b = h[i]; if (a.verba_dia !== b.verba_dia) out.push(`${b.dia}: verba ${a.verba_dia} → ${b.verba_dia}`); if (a.effective_status !== b.effective_status) out.push(`${b.dia}: ${a.effective_status} → ${b.effective_status}`); } return out.slice(-5); };
  const linhas = Object.values(agg).map((g) => {
    const fAd = fotoHoje[`${g.campaign_id}|${g.adset_id}`], fCamp = fotoHoje[`${g.campaign_id}|`];
    return { ...g, anuncios: [...g.anuncios], d7: fin(g.d7), d3: fin(g.d3), ontem: fin(g.ontem),
      verbaDia: fAd?.verba_dia ?? fCamp?.verba_dia ?? null, verbaNivel: fAd?.verba_dia != null ? 'conjunto' : fCamp?.verba_dia != null ? 'campanha (CBO)' : null,
      status: fAd?.effective_status || fCamp?.effective_status || null, lance: fAd?.lance || fCamp?.lance || null,
      mudancas: [...mudancas(`${g.campaign_id}|`), ...mudancas(`${g.campaign_id}|${g.adset_id}`)] };
  });
  linhas.sort((a, b) => b.d7.gasto - a.d7.gasto);
  return { hoje, dias, linhas, fotoDe: fotos.length ? fotos[fotos.length - 1].dia : null };
}

// Importa do Meta o CRIATIVO dos anúncios (texto primário, título, vídeo/imagem) para cards que estão sem copy
// (os importados pela sync só tinham métrica). Até `max` por rodada; roda na hora-bg.
// Texto primário + título de anúncios específicos, direto do Meta (sem gravar nada): para o subidor reaproveitar o texto do pai.
export async function textosMeta(ctx, ids) {
  const { sb, q } = ctx;
  const token = await tokenMeta(ctx); if (!token) return { ok: false, motivo: 'sem token Meta' };
  const ads = await sbAll(sb, `esteira_cr_ads?criativo_id=in.(${ids.map(q).join(',')})&select=ad_id,criativo_id,campaign_name,sync_em&order=sync_em.desc`);
  const out = [];
  for (const id of ids) {
    const a = ads.find((x) => x.criativo_id === id); if (!a) { out.push({ id, erro: 'sem anúncio ligado' }); continue; }
    try {
      const j = await metaGet(`${a.ad_id}`, { fields: 'creative{body,title,object_story_spec,asset_feed_spec}' }, token);
      const cr = j.creative || {}; const spec = cr.object_story_spec || {}; const vd = spec.video_data || {}; const ld = spec.link_data || {}; const af = cr.asset_feed_spec || {};
      out.push({ id, campanha: a.campaign_name, texto: cr.body || vd.message || ld.message || (af.bodies || []).map((b) => b.text).join('\n---\n') || '', titulo: cr.title || vd.title || ld.name || (af.titles || []).map((t) => t.text).join(' | ') || '' });
    } catch (e) { out.push({ id, erro: e.message.slice(0, 100) }); }
  }
  return { ok: true, textos: out };
}
export async function importarCriativosMeta(ctx, { max = 25 } = {}) {
  const { sb, q } = ctx;
  const token = await tokenMeta(ctx); if (!token) return { ok: false, motivo: 'sem token Meta' };
  const semCopy = await sbAll(sb, 'esteira_cr_criativos?copy=is.null&criado_por=eq.sync&select=id,formato,arquivo_url&order=status_em.desc');
  const ads = await sbAll(sb, 'esteira_cr_ads?criativo_id=not.is.null&select=ad_id,criativo_id,sync_em&order=sync_em.desc');
  const adDe = {}; for (const a of ads) if (!adDe[a.criativo_id]) adDe[a.criativo_id] = a.ad_id;
  let feitos = 0, semAd = 0; const erros = [];
  for (const c of semCopy) {
    if (feitos >= max) break;
    const adId = adDe[c.id]; if (!adId) { semAd++; continue; }
    try {
      const j = await metaGet(`${adId}`, { fields: 'creative{body,title,video_id,image_url,thumbnail_url,object_story_spec,asset_feed_spec,effective_object_story_id}' }, token);
      const cr = j.creative || {};
      const spec = cr.object_story_spec || {}; const vd = spec.video_data || {}; const ld = spec.link_data || {}; const af = cr.asset_feed_spec || {};
      const body = cr.body || vd.message || ld.message || (af.bodies || [])[0]?.text || '';
      const title = cr.title || vd.title || ld.name || (af.titles || [])[0]?.text || '';
      const videoId = cr.video_id || vd.video_id || (af.videos || [])[0]?.video_id || null;
      const imagem = cr.image_url || vd.image_url || ld.picture || cr.thumbnail_url || null;
      let fonte = null;
      if (videoId) { try { fonte = (await metaGet(`${videoId}`, { fields: 'permalink_url,source' }, token)); } catch {} }
      const patch = { atualizado_em: agora() };
      if (body || title) patch.copy = `${body}${title ? `\n\nHEADLINE: ${title}` : ''}`.trim();
      if (title && !body) patch.hook = title;
      if (!c.arquivo_url && (fonte?.permalink_url || fonte?.source || imagem)) patch.arquivo_url = fonte?.permalink_url ? `https://www.facebook.com${fonte.permalink_url}` : (fonte?.source || imagem);
      if (videoId && !c.formato) patch.formato = 'VID';
      if (Object.keys(patch).length > 1) { await sb(`esteira_cr_criativos?id=eq.${q(c.id)}`, { method: 'PATCH', body: patch }); feitos++; }
      else { await sb(`esteira_cr_criativos?id=eq.${q(c.id)}`, { method: 'PATCH', body: { copy: '', atualizado_em: agora() } }); }
    } catch (e) { erros.push(`${c.id}: ${e.message.slice(0, 80)}`); if (/token|permission|OAuth/i.test(e.message)) break; }
  }
  if (feitos) await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'sync', resumo: `${feitos} criativos ganharam copy/título/arquivo importados do Meta`, detalhe: { feitos, semAd, erros: erros.slice(0, 5) } } });
  return { ok: true, feitos, semAd, restantes: Math.max(0, semCopy.length - feitos - semAd), erros: erros.slice(0, 5) };
}

// Padrões empíricos: o que os criativos que ESCALARAM tinham nos primeiros dias, contra os que não escalaram. Sem modelo; mediana, quartis e taxa.
export async function padroes(sb, tudo, { ofertaId = null, diasJanela = 3, minGasto = 300, escalaGasto = 1000, escalaRoas = 2, escalaDias = 10 } = {}) {
  const met = await sbAll(sb, 'esteira_cr_metricas?criativo_id=not.is.null&select=criativo_id,dia,gasto,impressoes,cliques,lpv,ic,video_3s,video_75&order=dia.asc');
  const vendas = await sbAll(sb, 'esteira_cr_vendas?criativo_id=not.is.null&reembolso=eq.false&is_test=eq.false&select=criativo_id,valor,pago_em');
  const porCr = {};
  for (const m of met) { const c = porCr[m.criativo_id] ||= { dias: {} }; const d = c.dias[m.dia] ||= { gasto: 0, imp: 0, cli: 0, lpv: 0, ic: 0, v3: 0, v75: 0, receita: 0, vendas: 0 }; d.gasto += +m.gasto || 0; d.imp += +m.impressoes || 0; d.cli += +m.cliques || 0; d.lpv += +m.lpv || 0; d.ic += +m.ic || 0; d.v3 += +m.video_3s || 0; d.v75 += +m.video_75 || 0; }
  for (const v of vendas) { const c = porCr[v.criativo_id]; if (!c) continue; const dia = diaISO(new Date(v.pago_em)); const d = c.dias[dia] ||= { gasto: 0, imp: 0, cli: 0, lpv: 0, ic: 0, v3: 0, v75: 0, receita: 0, vendas: 0 }; d.receita += +v.valor || 0; d.vendas++; }
  const info = Object.fromEntries(tudo.criativos.map((c) => [c.id, c]));
  const amostra = [];
  for (const [id, c] of Object.entries(porCr)) {
    const i = info[id]; if (!i) continue; if (ofertaId && i.ofertaId !== ofertaId) continue;
    const dias = Object.entries(c.dias).filter(([, d]) => d.gasto > 0).sort(([a], [b]) => a.localeCompare(b));
    const tot = dias.reduce((a, [, d]) => ({ gasto: a.gasto + d.gasto, receita: a.receita + d.receita, vendas: a.vendas + d.vendas }), { gasto: 0, receita: 0, vendas: 0 });
    if (tot.gasto < minGasto) continue;
    const ini = dias.slice(0, diasJanela).reduce((a, [, d]) => { for (const k of Object.keys(d)) a[k] = (a[k] || 0) + d[k]; return a; }, {});
    const f = {
      hookRate: ini.imp ? round(ini.v3 / ini.imp * 100) : null, hold: ini.v3 ? round(ini.v75 / ini.v3 * 100) : null, ctr: ini.imp ? round(ini.cli / ini.imp * 100) : null, cpm: ini.imp ? round(ini.gasto / ini.imp * 1000) : null,
      custoLPV: ini.lpv ? round(ini.gasto / ini.lpv) : null, custoIC: ini.ic ? round(ini.gasto / ini.ic) : null, icPorLPV: ini.lpv ? round(ini.ic / ini.lpv * 100) : null, vendaPorIC: ini.ic ? round(ini.vendas / ini.ic * 100) : null,
      cpa: ini.vendas ? round(ini.gasto / ini.vendas) : null, arpu: ini.vendas ? round(ini.receita / ini.vendas) : null, roasIni: ini.gasto ? round(ini.receita / ini.gasto) : null, gastoIni: round(ini.gasto),
    };
    const escalou = tot.gasto >= escalaGasto && tot.receita / tot.gasto >= escalaRoas && dias.length >= escalaDias;
    amostra.push({ id, oferta: i.ofertaId, formato: i.formato, variavel: i.variavel || null, escalou, total: { gasto: round(tot.gasto), receita: round(tot.receita), vendas: tot.vendas, roas: round(tot.receita / tot.gasto), dias: dias.length }, f });
  }
  const mediana = (xs) => { const v = xs.filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const quartil = (xs, qq) => { const v = xs.filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(v.length * qq))] : null; };
  const feats = ['hookRate', 'hold', 'ctr', 'cpm', 'custoLPV', 'custoIC', 'icPorLPV', 'vendaPorIC', 'cpa', 'arpu', 'roasIni'];
  const menorMelhor = new Set(['cpm', 'custoLPV', 'custoIC', 'cpa']);
  const porOferta = {};
  const grupos = ofertaId ? { [ofertaId]: amostra } : amostra.reduce((a, x) => { (a[x.oferta] ||= []).push(x); return a; }, {});
  grupos.TODAS = amostra;
  for (const [of, xs] of Object.entries(grupos)) {
    const E = xs.filter((x) => x.escalou), N = xs.filter((x) => !x.escalou);
    if (xs.length < 8) { porOferta[of] = { n: xs.length, escalaram: E.length, aviso: 'amostra pequena (< 8 criativos com gasto suficiente)' }; continue; }
    const comp = {};
    for (const k of feats) {
      const me = mediana(E.map((x) => x.f[k])), mn = mediana(N.map((x) => x.f[k]));
      // sinal: quartil 25 dos escaladores (métrica maior = melhor) ou quartil 75 (menor = melhor): quem fica do lado errado disso raramente escala
      const corte = menorMelhor.has(k) ? quartil(E.map((x) => x.f[k]), 0.75) : quartil(E.map((x) => x.f[k]), 0.25);
      const dentro = (x) => x.f[k] == null ? null : menorMelhor.has(k) ? x.f[k] <= corte : x.f[k] >= corte;
      const nDentro = N.filter((x) => dentro(x) === true).length, nTot = N.filter((x) => dentro(x) !== null).length;
      comp[k] = { escalou: me, naoEscalou: mn, corte, naoEscalouQuePassaOCorte: nTot ? round(nDentro / nTot * 100, 0) : null, separa: me != null && mn != null && mn !== 0 ? round(Math.abs(me - mn) / Math.abs(mn), 2) : null };
    }
    const ranking = feats.filter((k) => comp[k].separa != null).sort((a, b) => comp[b].separa - comp[a].separa).slice(0, 5);
    porOferta[of] = { n: xs.length, escalaram: E.length, taxaEscala: round(E.length / xs.length * 100, 0), janela: `${diasJanela} primeiros dias com gasto`, criterioEscala: `gasto ≥ R$ ${escalaGasto}, ROAS ≥ ${escalaRoas}, ≥ ${escalaDias} dias`, comparacao: comp, oQueMaisSepara: ranking,
      escaladores: E.sort((a, b) => b.total.receita - a.total.receita).slice(0, 12).map((x) => ({ id: x.id, formato: x.formato, total: x.total, ini: x.f })) };
  }
  return { amostra: amostra.length, porOferta, nota: 'Métricas dos primeiros dias com gasto de cada criativo; escalou = critério acima. Correlação, não causa: o criativo que escalou também recebeu mais verba.' };
}

// Sync de um intervalo de dias: insights por anúncio e por dia. Cria o criativo quando o nome bate com uma oferta.
// Tudo pré-carregado em memória: uma consulta por tabela, não uma por anúncio.
// Câmbio para converter o gasto das contas em dólar (e outras moedas) para BRL. Busca a taxa do dia (open.er-api.com, sem chave)
// e guarda em esteira_config cr_cambio; se a busca falhar, usa a última guardada ou o padrão.
const CAMBIO_PADRAO = { USD: 5.4, EUR: 5.9 };
export async function taxasCambio({ sb, setConfig }) {
  const [row] = await sb('esteira_config?chave=eq.cr_cambio&select=valor');
  const guardado = row?.valor || {};
  if (guardado.em && Date.now() - new Date(guardado.em).getTime() < 20 * 3600e3) return guardado;
  try {
    const r = await fetch('https://open.er-api.com/v6/latest/BRL');
    const j = await r.json();
    if (j?.rates?.USD) {
      const novo = { USD: Number((1 / j.rates.USD).toFixed(4)), EUR: Number((1 / j.rates.EUR).toFixed(4)), em: agora(), fonte: 'open.er-api.com', manual: guardado.manual || null };
      await setConfig('cr_cambio', novo); return novo;
    }
  } catch {}
  return { ...CAMBIO_PADRAO, ...guardado };
}
const taxa = (cambio, moeda) => moeda === 'BRL' || !moeda ? 1 : Number(cambio.manual?.[moeda]) || Number(cambio[moeda]) || CAMBIO_PADRAO[moeda] || 1;

export async function syncMeta({ sb, q, env, setConfig }, { desde, ate, contas, silencioso = false }) {
  const token = await tokenMeta({ sb, env });
  if (!token) throw new Error('Conecte a Meta em Criativos › Ajustes.');
  const cambio = await taxasCambio({ sb, setConfig });
  const [ofertasRows, adsRows, crRows] = await Promise.all([
    sb('esteira_cr_ofertas?select=id,prefixos'),
    sbAll(sb, 'esteira_cr_ads?select=ad_id,criativo_id'),
    sbAll(sb, 'esteira_cr_criativos?select=id'),
  ]);
  const ofertas = ofertasRows.map(ofertaApp);
  const adMap = new Map(adsRows.map((a) => [a.ad_id, a.criativo_id]));
  const criativos = new Set(crRows.map((c) => c.id));
  const porChave = new Map(crRows.map((c) => [chaveNome(c.id), c.id]));
  const resumo = { contas: 0, anuncios: 0, linhas: 0, criados: 0, semPar: 0 };
  for (const conta of contas) {
    const act = String(conta).startsWith('act_') ? conta : `act_${conta}`;
    // Moeda da conta: o gasto vem nela e é convertido para BRL (vendas da Lastlink são em BRL).
    const moeda = (await metaGet(`${act}`, { fields: 'currency' }, token).catch(() => ({})))?.currency || 'BRL';
    const fator = taxa(cambio, moeda);
    const rows = await metaTodos(`${act}/insights`, {
      level: 'ad', time_increment: 1, limit: 500, time_range: { since: desde, until: ate },
      fields: 'ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,spend,impressions,inline_link_clicks,actions,video_play_actions,video_p75_watched_actions',
    }, token);
    resumo.contas++;
    const ads = new Map();
    const novos = [];
    const metricasRows = [];
    for (const r of rows) {
      const nome = limparNome(r.ad_name);
      let info = ads.get(r.ad_id);
      if (!info) {
        let criativoId = adMap.get(r.ad_id) || null;
        if (!criativoId) {
          if (criativos.has(nome)) criativoId = nome;
          else if (porChave.has(chaveNome(nome))) criativoId = porChave.get(chaveNome(nome));
          else {
            const o = ofertaDoNome(ofertas, nome);
            if (o) {
              const n = levaDoNome(nome);
              novos.push({ id: nome, oferta_id: o.id, leva_id: n ? `${o.id}-L${n}` : null, tipo: 'modelagem', formato: formatoDoNome(nome), status: 'no_ar', status_em: agora(), no_ar_em: new Date(r.date_start).toISOString(), criado_por: 'sync', historico: [{ em: agora(), de: null, para: 'no_ar', por: 'sync' }] });
              criativos.add(nome); porChave.set(chaveNome(nome), nome); criativoId = nome; resumo.criados++;
            } else resumo.semPar++;
          }
        }
        info = { ad_id: r.ad_id, conta_id: act.replace('act_', ''), ad_name: r.ad_name, adset_id: r.adset_id, adset_name: r.adset_name, campaign_id: r.campaign_id, campaign_name: r.campaign_name, criativo_id: criativoId, sync_em: agora() };
        ads.set(r.ad_id, info); adMap.set(r.ad_id, criativoId);
      }
      metricasRows.push({
        ad_id: r.ad_id, dia: r.date_start, criativo_id: info.criativo_id,
        gasto: Math.round((Number(r.spend) || 0) * fator * 100) / 100, gasto_orig: Number(r.spend) || 0, moeda, impressoes: Number(r.impressions) || 0, cliques: Number(r.inline_link_clicks) || 0,
        lpv: acao(r.actions, 'landing_page_view'), ic: acao(r.actions, 'initiate_checkout') || acao(r.actions, 'omni_initiated_checkout'),
        video_views: acao(r.video_play_actions, 'video_view'), video_3s: acao(r.actions, 'video_view'), video_75: acao(r.video_p75_watched_actions, 'video_view'),
      });
    }
    // Levas que os nomes novos citam, depois os criativos, depois anúncios e métricas, tudo em lotes.
    const levas = [...new Set(novos.map((c) => c.leva_id).filter(Boolean))].map((lid) => ({ id: lid, oferta_id: lid.split('-L')[0], numero: Number(lid.split('-L')[1]), status: 'no_ar' }));
    if (levas.length) await sb('esteira_cr_levas?on_conflict=id', { method: 'POST', body: levas, prefer: 'resolution=ignore-duplicates' });
    for (let i = 0; i < novos.length; i += 500) await sb('esteira_cr_criativos?on_conflict=id', { method: 'POST', body: novos.slice(i, i + 500), prefer: 'resolution=ignore-duplicates' });
    const adRows = [...ads.values()];
    for (let i = 0; i < adRows.length; i += 500) await sb('esteira_cr_ads?on_conflict=ad_id', { method: 'POST', body: adRows.slice(i, i + 500), prefer: 'resolution=merge-duplicates' });
    for (let i = 0; i < metricasRows.length; i += 1000) await sb('esteira_cr_metricas?on_conflict=ad_id,dia', { method: 'POST', body: metricasRows.slice(i, i + 1000), prefer: 'resolution=merge-duplicates' });
    resumo.anuncios += adRows.length; resumo.linhas += metricasRows.length;
    // Card que ainda estava na esteira (aprovado/produção/entregue) e apareceu na conta: subiu → "no ar".
    const subiram = [...new Set(adRows.map((a) => a.criativo_id).filter(Boolean))];
    if (subiram.length) {
      const ids = subiram.map((id) => `"${id.replace(/"/g, '')}"`).join(',');
      const esperando = await sbAll(sb, `esteira_cr_criativos?select=id,status,historico,no_ar_em&status=in.(fila,briefing,revisao,aprovado,producao)&id=in.(${q(ids)})`);
      for (const c of esperando) {
        const primeiroDia = metricasRows.filter((mr) => mr.criativo_id === c.id).map((mr) => mr.dia).sort()[0];
        await mudarStatus(sb, q, c, 'no_ar', 'sync', 'apareceu na conta do Meta', primeiroDia ? { no_ar_em: new Date(primeiroDia).toISOString() } : {});
        resumo.subiram = (resumo.subiram || 0) + 1;
      }
    }
  }
  await setConfig('cr_ultimo_sync', { em: agora(), desde, ate, ...resumo });
  if (!silencioso || resumo.subiram || resumo.criados) await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'sync', resumo: `${desde}→${ate}: ${resumo.linhas} linhas, ${resumo.anuncios} anúncios, ${resumo.criados} criativos novos, ${resumo.subiram || 0} subiram, ${resumo.semPar} sem par`, detalhe: resumo } });
  return resumo;
}

// Liga as vendas sem criativo (chegaram antes do cadastro) e as métricas de anúncios que ganharam par depois.
async function religar(sb, q) {
  const [ads, ofertasRows, crRows] = await Promise.all([
    sbAll(sb, 'esteira_cr_ads?criativo_id=is.null&select=ad_id,ad_name'),
    sb('esteira_cr_ofertas?select=id,prefixos'),
    sbAll(sb, 'esteira_cr_criativos?select=id,oferta_id'),
  ]);
  const ofertas = ofertasRows.map(ofertaApp);
  const cr = new Map(crRows.map((c) => [c.id, c.oferta_id]));
  const porChave = new Map(crRows.map((c) => [chaveNome(c.id), c.id]));
  let ligados = 0;
  for (const a of ads) {
    const nome = limparNome(a.ad_name);
    let id = cr.has(nome) ? nome : porChave.get(chaveNome(nome)) || null;
    if (!id) { const o = ofertaDoNome(ofertas, nome); if (o) { await garantirCriativo(sb, q, { id: nome, oferta: o }); cr.set(nome, o.id); porChave.set(chaveNome(nome), nome); id = nome; } }
    if (id) {
      await sb(`esteira_cr_ads?ad_id=eq.${q(a.ad_id)}`, { method: 'PATCH', body: { criativo_id: id } });
      await sb(`esteira_cr_metricas?ad_id=eq.${q(a.ad_id)}`, { method: 'PATCH', body: { criativo_id: id } });
      ligados++;
    }
  }
  const vendas = await sbAll(sb, 'esteira_cr_vendas?criativo_id=is.null&utm_content=not.is.null&select=id,utm_content');
  for (const v of vendas) {
    const nome0 = limparNome(v.utm_content);
    const nome = cr.has(nome0) ? nome0 : porChave.get(chaveNome(nome0));
    if (nome) { await sb(`esteira_cr_vendas?id=eq.${q(v.id)}`, { method: 'PATCH', body: { criativo_id: nome, oferta_id: cr.get(nome) } }); ligados++; }
  }
  return { ligados };
}

// ---------------------------------------------------------------- motor de veredito
export { religar };
// Árvore de multiplicação de um vencedor: hooks visuais (mesmo áudio e body) → copies novas no ângulo → bodies novos no ângulo.
// Estático (IMG): hook_visual = arte nova com o mesmo texto; hook_falado = headline/texto novo na mesma arte.
// custom (opcional, árvore manual): { hookVisual, hookFalado, body } — cada um é um número OU uma lista de hipóteses
// (uma por filho, ex.: ["perda: agenda vazia", "contraste: comum x cigana"]), que vira a hipótese do card e orienta o Copy.
export async function abrirArvore(sb, row, roas, R, por = 'veredito', custom = null, total = null) {
  if (!custom && total && !passaPortao(R, total)) return { nome: 'sem_portao', hookVisual: 0, hookFalado: 0, body: 0, abertos: 0, motivo: `${row.id}: ${total.vendas} vendas / ROAS ${total.roas} — abaixo do portão (${R.variacaoVendas ?? R.vencedorVendas} vendas e ROAS ${R.roasVencedor ?? R.roasSegue}); nenhum filho aberto` };
  const nv = custom ? { nome: 'manual', ...custom } : (nivelDe(R, roas) || { nome: 'bronze', hookVisual: 4, hookFalado: 2, body: 0 });
  const img = String(row.formato || '').toUpperCase() === 'IMG';
  const lote = [];
  const filho = (tipo, i, letra, variavel, hip, extra) => lote.push({ id: `${row.id}-${letra}${String(i).padStart(2, '0')}`, oferta_id: row.oferta_id, leva_id: null, tipo, pai_id: row.id, formato: row.formato, variavel, hipotese: `Vencedor ${nv.nome} (ROAS ${roas}): ${hip}${extra ? ' — ' + extra : ''}`, status: 'fila', criado_por: por, historico: [{ em: agora(), de: null, para: 'fila', por, nota: `filho de ${row.id} · nível ${nv.nome} · ${variavel}` }] });
  const qtd = (v, alt) => Array.isArray(v) ? v.length : (v ?? alt ?? 0);
  const hip = (v, i) => Array.isArray(v) ? v[i - 1] : null;
  for (let i = 1; i <= qtd(nv.hookVisual, nv.variacao); i++) filho('variacao', i, 'HV', 'hook_visual', img ? 'arte nova com o mesmo texto (headline e copy iguais)' : 'mesmo áudio e body, só os 3 primeiros segundos mudam', hip(nv.hookVisual, i));
  for (let i = 1; i <= qtd(nv.hookFalado); i++) filho('variacao', i, 'HF', 'hook_falado', img ? 'headline e texto novos no mesmo ângulo, mesma arte' : 'copy nova no mesmo ângulo: hook falado + hook visual novos, body igual', hip(nv.hookFalado, i));
  for (let i = 1; i <= qtd(nv.body, nv.modelagem); i++) filho('modelagem', i, 'B', 'body', img ? 'arte e texto novos dentro do ângulo validado' : 'corpo novo dentro do ângulo validado (estrutura diferente, mesma promessa)', hip(nv.body, i));
  if (lote.length) await sb('esteira_cr_criativos?on_conflict=id', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: lote });
  return { ...nv, hookVisual: qtd(nv.hookVisual, nv.variacao), hookFalado: qtd(nv.hookFalado), body: qtd(nv.body, nv.modelagem), abertos: lote.length };
}

export async function rodarVeredito({ sb, q, setConfig, getConfig }) {
  const tudo = await carregarTudo(sb);
  const R = tudo.regras;
  const porOferta = Object.fromEntries(tudo.ofertas.map((o) => [o.id, o]));
  const log = [];
  const criativosDb = await sbAll(sb, `esteira_cr_criativos?status=in.(${RODANDO.join(',')})&select=*`);
  const porId = Object.fromEntries(tudo.criativos.map((c) => [c.id, c]));
  for (const row of criativosDb) {
    const c = porId[row.id]; if (!c) continue;
    const T = c.total, D7 = c.d7, D30 = c.d30;
    const horasNoAr = c.noArEm ? (Date.now() - new Date(c.noArEm).getTime()) / 3600e3 : 0;
    const temAmostra = T.gasto >= R.gastoMin || T.vendas >= R.vendasMin;
    let para = null, nota = null;
    const parado = D30.gasto === 0 && D30.vendas === 0 && c.noArEm && (Date.now() - new Date(c.noArEm).getTime()) / 864e5 >= R.diasRisco;
    const horasStatus = row.status_em ? (Date.now() - new Date(row.status_em).getTime()) / 3600e3 : 0;
    if ((row.status === 'no_ar' || row.status === 'meio') && parado) {
      para = 'morto'; nota = 'sem gasto nem venda há 30 dias';
    } else if (row.status === 'meio' && horasStatus >= (R.diasMeio || 7) * 24 && (D7.roas ?? 0) < R.roasSegue) {
      para = 'morto'; nota = `meio há ${Math.round(horasStatus / 24)} dias sem passar de ${R.roasSegue} (ROAS 7d ${D7.roas ?? 0})`;
    // Vencedor só se está VIVO (gastou nos últimos 7 dias): baixar a régua de vendas não pode promover anúncio parado e abrir árvore em cima dele (29/11: 4 árvores, 84 cards, US$ 5).
    } else if ((row.status === 'no_ar' || row.status === 'meio') && passaPortao({ ...R, variacaoVendas: R.vencedorVendas }, T) && (D7.gasto ?? 0) > 0) {
      para = 'vencedor'; nota = `${T.vendas} vendas, ROAS ${T.roas} · nível ${nivelDe(R, T.roas)?.nome || 'bronze'}`;
    } else if (row.status === 'no_ar' && horasNoAr >= R.horasVeredito && temAmostra) {
      if ((T.roas ?? 0) >= R.roasSegue) nota = `segue: ROAS ${T.roas} com R$ ${T.gasto}`;
      else if ((T.roas ?? 0) < R.roasMorre) { para = 'morto'; nota = `ROAS ${T.roas ?? 0} com R$ ${T.gasto} e ${T.vendas} vendas`; }
      else { para = 'meio'; nota = `ROAS ${T.roas} entre ${R.roasMorre} e ${R.roasSegue}: pede 1 variação`; }
    } else if (row.status === 'vencedor' && D30.gasto > 0 && D7.gasto > 0 && D7.roas !== null && D30.roas !== null && D7.roas < D30.roas * (1 - R.fadigaQueda)) {
      para = 'fadiga'; nota = `ROAS 7d ${D7.roas} vs 30d ${D30.roas}`;
    } else if (row.status === 'fadiga' && D7.roas !== null && D30.roas !== null && D7.roas >= D30.roas) {
      para = 'vencedor'; nota = 'voltou a performar';
    }
    if (!para) continue;
    await mudarStatus(sb, q, row, para, 'veredito', nota);
    await sb('esteira_cr_aprendizados', { method: 'POST', body: { oferta_id: row.oferta_id, leva_id: row.leva_id, criativo_id: row.id, tipo: 'veredito', texto: `${row.status} → ${para}: ${nota}`, autor: 'veredito' } });
    log.push(`${row.id}: ${row.status} → ${para} (${nota})`);
    // Vencedor novo abre filhos na fila conforme o nível (ouro: 3 modelagens + 3 variações; prata: 2+2; bronze: 1 variação).
    if (para === 'vencedor' && !(row.historico || []).some((h) => h.para === 'vencedor') && !(await agentesPausados(getConfig))) {
      const nv = await abrirArvore(sb, row, T.roas, R, 'veredito', null, T);
      if (nv.verba) await sb('esteira_cr_aprendizados', { method: 'POST', body: { oferta_id: row.oferta_id, criativo_id: row.id, tipo: 'veredito', texto: `Verba sugerida para ${row.id} (nível ${nv.nome}, ROAS ${T.roas}): ${nv.verba}.`, autor: 'veredito' } });
    }
    // Meio: abre 1 variação de hook se ainda não tem filho.
    // (só abre a variação de meio se o pai tem volume; ROAS aqui é por definição < roasSegue)
    if (para === 'meio' && !(row.historico || []).some((h) => h.para === 'meio') && (T.vendas ?? 0) >= (R.variacaoVendas ?? R.vencedorVendas ?? 20) && !(await agentesPausados(getConfig))) {
      await sb('esteira_cr_criativos?on_conflict=id', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: { id: `${row.id}-V1`, oferta_id: row.oferta_id, leva_id: null, tipo: 'variacao', pai_id: row.id, formato: row.formato, variavel: 'hook_falado', hipotese: `Meio (ROAS ${T.roas}): o body vende, o hook não para — 1 variação de hook`, status: 'fila', criado_por: 'veredito', historico: [{ em: agora(), de: null, para: 'fila', por: 'veredito', nota: `variação do meio ${row.id}` }] } });
    }
  }
  // Estado da oferta: escalando sem vencedor novo há N dias vira em_risco.
  const p = await painel(sb, await carregarTudo(sb));
  for (const o of p.porOferta) {
    const of = porOferta[o.id]; if (!of) continue;
    if (of.estado === 'escalando' && o.diasSemVencedor !== null && o.diasSemVencedor >= R.diasRisco) {
      await sb(`esteira_cr_ofertas?id=eq.${q(o.id)}`, { method: 'PATCH', body: { estado: 'em_risco', mix: MIX_POR_ESTADO.em_risco, atualizado_em: agora() } });
      await sb('esteira_cr_aprendizados', { method: 'POST', body: { oferta_id: o.id, tipo: 'veredito', texto: `Oferta em risco: ${o.diasSemVencedor} dias sem vencedor novo. Próxima leva com mais ângulo novo.`, autor: 'veredito' } });
      log.push(`${o.id}: escalando → em_risco`);
    }
  }
  await setConfig('cr_ultimo_veredito', { em: agora(), mudancas: log.length });
  await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'veredito', resumo: `${log.length} mudanças`, detalhe: log } });
  return { mudancas: log };
}

// ---------------------------------------------------------------- IA: Analista e dissecação
// ---------------------------------------------------------------- medidor de uso e teto diário
// Cada chamada à IA grava uma linha em esteira_cr_log (tipo 'uso') com tokens e custo estimado em US$.
// Preços por milhão de tokens (entrada, saída, leitura de cache, escrita de cache); ajustáveis em /config {precos}.
export const PRECOS_PADRAO = { sonnet: { in: 3, out: 15, cacheIn: 0.3, cacheW: 3.75 }, haiku: { in: 1, out: 5, cacheIn: 0.1, cacheW: 1.25 }, opus: { in: 15, out: 75, cacheIn: 1.5, cacheW: 18.75 } };
export const medidor = { sb: null, agente: null, ref: null, precos: null };
export function ligarMedidor(sb, agente, precos = null) { medidor.sb = sb; medidor.agente = agente; medidor.ref = null; medidor.precos = precos || null; }
export function custoDe(modelo, u, precos = null) {
  const tab = { ...PRECOS_PADRAO, ...(precos || {}) };
  const f = /^nano:/i.test(modelo) ? (tab.nano || { in: 3, out: 15, cacheIn: 3, cacheW: 3 }) : /haiku/i.test(modelo) ? tab.haiku : /opus/i.test(modelo) ? tab.opus : tab.sonnet;
  const n = (k) => Number(u?.[k] || 0);
  return Math.round(((n('input_tokens') * f.in + n('output_tokens') * f.out + n('cache_read_input_tokens') * f.cacheIn + n('cache_creation_input_tokens') * f.cacheW) / 1e6) * 1e4) / 1e4;
}
async function registrarUso(modelo, usage, extra = '') {
  if (!medidor.sb || !usage) return;
  const custo = custoDe(modelo, usage, medidor.precos);
  await medidor.sb('esteira_cr_log', { method: 'POST', body: { tipo: 'uso', resumo: `${medidor.agente || '?'} ${modelo} ${medidor.ref || ''}${extra} US$ ${custo}`, detalhe: { agente: medidor.agente, modelo, ref: medidor.ref, entrada: usage.input_tokens || 0, saida: usage.output_tokens || 0, cacheLeitura: usage.cache_read_input_tokens || 0, cacheEscrita: usage.cache_creation_input_tokens || 0, custo } } }).catch(() => {});
}
// Soma do custo de hoje (fuso -03) e teto configurado (cr config tetoDiarioUSD; padrão US$ 5).
export async function usoHoje(sb) {
  const ini = new Date(new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10) + 'T03:00:00Z').toISOString();
  const rows = await sbAll(sb, `esteira_cr_log?tipo=eq.uso&em=gte.${ini}&select=em,detalhe`);
  const por = {}; let total = 0;
  for (const r of rows) { const d = r.detalhe || {}; total += Number(d.custo || 0); por[d.agente || '?'] = (por[d.agente || '?'] || 0) + Number(d.custo || 0); }
  return { total: Math.round(total * 100) / 100, por, chamadas: rows.length };
}
// Pausa geral dos agentes (Copy, Criação, Analista, árvores automáticas). Config agentesPausados; enquanto não houver valor gravado, vale PAUSA_PADRAO.
// 30/11: Kaian pediu pausa total até mandar reativar (limpeza + processo novo). Reativar: POST /api/cr/config {agentesPausados:false} (ou maestro.py config set agentesPausados=false).
const PAUSA_PADRAO = true;
export async function agentesPausados(getConfig) { const cfg = await getConfig(); return cfg.agentesPausados === undefined ? PAUSA_PADRAO : !!cfg.agentesPausados; }
export async function tetoAtingido({ sb, getConfig, setConfig }, { forcar = false } = {}) {
  if (!forcar && await agentesPausados(getConfig)) { await setConfig('cr_api_erro', { em: agora(), msg: 'Agentes pausados pelo gestor (limpeza geral). Nada é escrito, montado ou aberto até reativar em Ajustes.', pausa: true }); return true; }
  const cfg = await getConfig();
  const teto = Number(cfg.tetoDiarioUSD ?? 5);
  if (!(teto > 0)) return false;
  const u = await usoHoje(sb);
  if (u.total >= teto) {
    await setConfig('cr_api_erro', { em: agora(), msg: `Teto diário de US$ ${teto} atingido (gasto hoje US$ ${u.total}). Os agentes param até amanhã; suba o teto em Ajustes se quiser continuar.`, teto: true });
    return true;
  }
  return false;
}

// Thinking desligado, do jeito que cada modelo aceita (docs 11/2026): Haiku 5.5 aceita {type:'disabled'} (sem o campo ele pensa
// sozinho e em 30/11 gastou os 1200 tokens do Revisor pensando); Sonnet/Opus 5.5 rejeitam 'disabled' (400) e o mínimo deles é
// {type:'between_tools'} = sem pensar antes de responder. Se o modelo recusar o campo, repete a chamada sem ele.
function configThinking(modelo) { return /haiku/i.test(modelo) ? { type: 'disabled' } : { type: 'between_tools' }; }
async function chamarAnthropic(env, body) {
  const corpo = { ...body, thinking: configThinking(body.model) };
  const post = (b) => fetch(env('ANTHROPIC_BASE_URL') || 'https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01' }, body: JSON.stringify(b),
  });
  let r = await post(corpo);
  if (r.status === 400) { const t = await r.clone().text(); if (/thinking/i.test(t)) { console.error('thinking recusado', body.model, t.slice(0, 200)); r = await post(body); } }
  return r;
}
// Conserto local (sem custo) do JSON que o modelo devolve com aspas e quebras de linha cruas dentro das strings — causa dos
// "Expected ',' or ']' after array element" nos projetos longos da Criação (30/11). Anda caractere a caractere: dentro de uma
// string, uma aspa que não é seguida de , } ] : (ignorando espaços) é texto e vira \"; quebra de linha vira \n.
export function consertarJson(txt) {
  let out = '', dentro = false, chave = false; const pilha = []; let esperaChave = false;
  for (let i = 0; i < txt.length; i++) {
    const ch = txt[i];
    if (!dentro) {
      if (ch === '{') { pilha.push('o'); esperaChave = true; }
      else if (ch === '[') { pilha.push('a'); esperaChave = false; }
      else if (ch === '}' || ch === ']') { pilha.pop(); esperaChave = false; }
      else if (ch === ',') esperaChave = pilha[pilha.length - 1] === 'o';
      else if (ch === ':') esperaChave = false;
      else if (ch === '"') { dentro = true; chave = esperaChave; }
      out += ch; continue;
    }
    if (ch === '\\') { out += ch + (txt[i + 1] ?? ''); i++; continue; }
    if (ch === '"') {
      // Fim de string só se o que vem depois faz sentido na gramática: chave → ":" ; valor → , } ] ou fim.
      const resto = txt.slice(i + 1);
      const fecha = chave ? /^\s*:/.test(resto) : /^\s*([,}\]]|$)/.test(resto);
      if (fecha) { dentro = false; out += ch; } else out += '\\"';
      continue;
    }
    if (ch === '\n') { out += '\\n'; continue; }
    if (ch === '\r') continue;
    if (ch === '\t') { out += '\\t'; continue; }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}
// Modelos de fora da Anthropic via NanoGPT (API compatível com OpenAI). Ativa com modelo "nano:<id do NanoGPT>",
// ex.: "nano:moonshotai/kimi-k3" ou "nano:deepseek/deepseek-v4-pro". Chave em NANOGPT_API_KEY (Netlify). 20/12: pedido do Kaian
// para o Diretor de Copy escrever com outro modelo (config modeloCopy); Revisor, Criação e Analista seguem no Claude.
async function chamarNano(env, modelo, system, user, maxTokens) {
  if (!env('NANOGPT_API_KEY')) throw Object.assign(new Error('Falta NANOGPT_API_KEY no Netlify para usar ' + modelo), { fatal: true });
  const sys = Array.isArray(system) ? system.map((b) => b.text || '').join('') : String(system || '');
  const r = await fetch(env('NANOGPT_BASE_URL') || 'https://nano-gpt.com/api/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env('NANOGPT_API_KEY')}` },
    body: JSON.stringify({ model: modelo.replace(/^nano:/i, ''), max_tokens: maxTokens, messages: [{ role: 'system', content: sys }, { role: 'user', content: user }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const msg = j?.error?.message || j?.error || `NanoGPT respondeu ${r.status}`; throw Object.assign(new Error(String(msg)), { fatal: r.status === 401 || r.status === 402 }); }
  const u = j.usage || {};
  await registrarUso(modelo, { input_tokens: u.prompt_tokens || 0, output_tokens: u.completion_tokens || 0 });
  return { text: String(j.choices?.[0]?.message?.content || ''), stop: j.choices?.[0]?.finish_reason };
}
async function jsonNano(env, modelo, system, user, maxTokens) {
  const { text, stop } = await chamarNano(env, modelo, system, user + '\n\nResponda somente com o JSON, começando por {.', maxTokens);
  const limpo = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  let m = limpo.match(/\{[\s\S]*\}/);
  if (!m && limpo.includes('{')) m = [limpo.slice(limpo.indexOf('{'))];
  if (!m) throw new Error(`${modelo} não devolveu JSON (${stop || 'sem conteúdo'}): ${limpo.slice(0, 120)}`);
  try { return JSON.parse(m[0]); } catch {}
  try { return JSON.parse(m[0].replace(/,\s*([}\]])/g, '$1')); } catch {}
  return JSON.parse(consertarJson(m[0]));
}
export async function claude(env, modelo, system, user, maxTokens = 3000) {
  if (/^nano:/i.test(modelo)) return jsonNano(env, modelo, system, user, maxTokens);
  const r = await chamarAnthropic(env, { model: modelo, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user + '\n\nResponda somente com o JSON, começando por {.' }] });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const msg = j?.error?.message || `A API da IA respondeu ${r.status}`; const e = new Error(msg); e.fatal = /credit balance|billing|invalid x-api-key|authentication/i.test(msg) || r.status === 401; throw e; }
  await registrarUso(modelo, j.usage);
  const text = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  let m = text.match(/\{[\s\S]*\}/);
  // Resposta cortada no max_tokens (sem "}" final): manda o fragmento para o conserto.
  if (!m && text.includes('{')) m = [text.slice(text.indexOf('{'))];
  if (!m) throw new Error(`A IA não devolveu JSON (${j.stop_reason || 'sem conteúdo'}; blocos ${(j.content || []).map((c) => c.type + ':' + (c.text || c.thinking || '').length).join(',') || 'nenhum'}; uso ${JSON.stringify(j.usage || {})}: ${text.slice(0, 120)}).`);
  try { return JSON.parse(m[0]); } catch {}
  try { return JSON.parse(m[0].replace(/,\s*([}\]])/g, '$1')); } catch {}
  try { return JSON.parse(consertarJson(m[0])); } catch (e) { console.error('JSON ainda inválido após conserto local', e.message); }
  // Último recurso: pede à IA para consertar o próprio JSON (quebras de linha e aspas dentro dos textos).
  const r2 = await chamarAnthropic(env, { model: modelo, max_tokens: maxTokens, system: 'Você recebe um JSON inválido e devolve o MESMO conteúdo como JSON válido (escape aspas e quebras de linha dentro das strings). Responda apenas com o JSON.', messages: [{ role: 'user', content: m[0] }] });
  const j2 = await r2.json().catch(() => ({}));
  await registrarUso(modelo, j2.usage, ' (conserto)');
  const t2 = (j2.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  const m2 = t2.match(/\{[\s\S]*\}/);
  if (!m2) throw new Error('JSON inválido da IA.');
  try { return JSON.parse(m2[0]); } catch { return JSON.parse(consertarJson(m2[0])); }
}

const PROMPT_ANALISTA = `Você é o Analista do Setor de Criativos de uma operação de infoprodutos low-ticket (R$ 27–57) no Meta Ads. Lê os números de UMA oferta e devolve o veredito e as hipóteses da próxima leva de criativos. Regras da operação: veredito em 72h; ROAS ≥ 1,3 segue, < 1,0 morre; vencedor = 20+ vendas com ROAS ≥ 1,3; mix da leva por estado da oferta: escalando 60% modelagem / 30% variação / 10% do zero; em risco 20/30/50; validação 0/20/80. "Modelagem" = modelar um vencedor vivo (mesmo ângulo, nova execução). "Variação" = trocar hook, formato ou body de um vencedor. "Do zero" = ângulo ou mecanismo novo. REGRA DAS HIPÓTESES: as 3 hipóteses testam VARIÁVEIS DIFERENTES entre si (hook_visual, hook_falado, body, formato, angulo, avatar, mecanismo, oferta) — nunca três execuções da mesma ideia; cada uma diz o que já foi testado antes sobre aquela variável (ja_testado) olhando as levas e criativos do contexto, e muda uma coisa só em relação ao pai. Frases curtas, concretas, sem elogio. Cite IDs de criativos reais do contexto. Dentro dos textos não use aspas duplas nem quebras de linha. Responda APENAS com JSON válido:
{
 "veredito": "3 a 5 frases: o que os números dizem desta oferta nesta semana, o que está carregando a receita, o que está morrendo e por quê",
 "hipoteses": [ {"titulo": "até 10 palavras", "porque": "evidência nos dados", "tipo": "modelagem|variacao|zero", "pai": "ID do criativo que serve de base ou null", "variavel": "hook_visual|hook_falado|body|formato|angulo|avatar|mecanismo|oferta", "ja_testado": "leva ou criativo que já testou isso e o resultado, ou null"} ],
 "leva": { "mix": {"modelagem": 6, "variacao": 3, "zero": 1}, "pais": ["IDs dos vencedores a modelar"], "hipotese": "1 frase: o que esta leva testa" }
}`;

// Decisões do Maestro/gestor (tipo 'decisao' em aprendizados): globais (oferta null) + da oferta. Entram no contexto do Analista e do Copy.
async function decisoesPara(sb, q, ofertaId, limite = 10) {
  const rows = await sb(`esteira_cr_aprendizados?tipo=eq.decisao&or=(oferta_id.is.null,oferta_id.eq.${q(ofertaId)})&select=texto,autor,criado_em,oferta_id&order=criado_em.desc&limit=${limite}`).catch(() => []);
  return rows.length ? `DECISÕES DA GESTÃO (valem acima das regras padrão; mais recente primeiro):\n${rows.map((r) => `- ${String(r.criado_em).slice(0, 10)} [${r.oferta_id || 'todas'}] ${r.texto}`).join('\n')}` : '';
}
function contextoOferta(o, tudo, painelOferta, aprendizados, decisoes = '') {
  const cs = tudo.criativos.filter((c) => c.ofertaId === o.id);
  const fmt = (c) => `${c.id} [${c.status}|${c.tipo}|${c.formato || '?'}${c.paiId ? '|pai:' + c.paiId : ''}] 7d: gasto ${c.d7.gasto} rec ${c.d7.receita} roas ${c.d7.roas ?? '-'} vendas ${c.d7.vendas} · total: gasto ${c.total.gasto} rec ${c.total.receita} roas ${c.total.roas ?? '-'} vendas ${c.total.vendas}${c.total.hookRate ? ' hook ' + c.total.hookRate + '%' : ''}${c.total.holdRate ? ' hold ' + c.total.holdRate + '%' : ''}${c.angulo ? ' · ângulo: ' + c.angulo : ''}${c.hook ? ' · hook: ' + c.hook : ''}${c.aprendizado ? ' · aprendizado: ' + c.aprendizado : ''}`;
  const rodando = cs.filter((c) => RODANDO.includes(c.status) && (c.d7.gasto > 0 || c.d7.vendas > 0)).sort((a, b) => b.d7.receita - a.d7.receita);
  const venc = cs.filter((c) => c.status === 'vencedor');
  const mortos = cs.filter((c) => c.status === 'morto' && c.statusEm >= new Date(Date.now() - 14 * 864e5).toISOString()).sort((a, b) => b.total.gasto - a.total.gasto).slice(0, 8);
  return [
    decisoes,
    `OFERTA ${o.id} — ${o.nome} · estado: ${o.estado} · ROAS 7d da oferta: ${painelOferta.roas7 ?? '—'} (gasto R$ ${painelOferta.gasto7 ?? 0}) · regra: oferta com ROAS ≥ 2,3 = 80% em cima do validado (hooks, copies e bodies dos vencedores) e 20% ângulos novos; ROAS 1,4–2,3 = 60/40; abaixo de 1,4 = 30/70${o.notas ? ' · notas: ' + o.notas : ''}`,
    o.pesquisaResumo ? `PESQUISA DA OFERTA (resumo em 6 camadas; as hipóteses devem nascer daqui + dos números):\n${o.pesquisaResumo.slice(0, 5000)}` : '',
    `SEMANA: receita 7d R$ ${painelOferta.receita7} (semana anterior R$ ${painelOferta.receitaSemanaAnterior}) · ${painelOferta.rodando} no ar · ${painelOferta.vencedores} vencedores · ${painelOferta.emFila} na fila · último vencedor há ${painelOferta.diasSemVencedor ?? '—'} dias`,
    `VENCEDORES VIVOS (${venc.length}):\n` + (venc.map(fmt).join('\n') || 'nenhum'),
    `RODANDO NA SEMANA (${rodando.length}, top 15 por receita 7d):\n` + (rodando.slice(0, 15).map(fmt).join('\n') || 'nenhum'),
    `MORTOS NOS ÚLTIMOS 14 DIAS (top 8 por gasto):\n` + (mortos.map(fmt).join('\n') || 'nenhum'),
    `APRENDIZADOS RECENTES:\n` + (aprendizados.slice(0, 12).map((a) => `[${a.tipo}|${a.autor}|${String(a.criado_em).slice(0, 10)}] ${a.texto.slice(0, 300)}`).join('\n') || 'nenhum'),
  ].join('\n\n');
}

// Roda após o cron: por oferta viva, grava veredito + 3 hipóteses, planeja a próxima leva e abre os cards na fila.
// Também disseca vencedores novos que tenham copy/roteiro na ficha.
export async function rodarAnalista(ctx) {
  const { sb, q, env, getConfig, setConfig, promptDissecacao } = ctx;
  if (!env('ANTHROPIC_API_KEY')) return { ok: false, motivo: 'sem ANTHROPIC_API_KEY' };
  if (await tetoAtingido(ctx)) return { ok: false, motivo: 'teto diário de gasto atingido' };
  const cfg = await getConfig();
  ligarMedidor(sb, 'analista', cfg.precos);
  const modelo = cfg.modelo || 'claude-sonnet-5-5';
  const tudo = await carregarTudo(sb);
  const p = await painel(sb, tudo);
  const hoje = diaISO();
  const amanha = diaISO(new Date(Date.now() + 864e5));
  const out = { ofertas: [], dissecados: 0, erros: [] };
  for (const o of tudo.ofertas.filter((x) => ['escalando', 'em_risco', 'validacao'].includes(x.estado))) {
    try {
      const po = p.porOferta.find((x) => x.id === o.id);
      const apr = await sb(`esteira_cr_aprendizados?oferta_id=eq.${q(o.id)}&tipo=neq.decisao&select=tipo,autor,texto,criado_em&order=criado_em.desc&limit=12`);
      // Não repete no mesmo dia.
      if (apr.some((a) => a.autor === 'analista' && String(a.criado_em).slice(0, 10) === hoje)) { out.ofertas.push(`${o.id}: já analisada hoje`); continue; }
      const decisoes = await decisoesPara(sb, q, o.id);
      const r = await claude(env, modelo, PROMPT_ANALISTA, contextoOferta(o, tudo, po, apr, decisoes));
      const novos = [{ oferta_id: o.id, tipo: 'veredito', texto: r.veredito, autor: 'analista' }];
      for (const h of (r.hipoteses || []).slice(0, 3)) novos.push({ oferta_id: o.id, tipo: 'hipotese', texto: `${h.titulo} — ${h.porque} [${h.tipo}${h.pai ? ' · pai: ' + h.pai : ''}]`, autor: 'analista' });
      await sb('esteira_cr_aprendizados', { method: 'POST', body: novos });
      // Próxima leva: só se não houver leva planejada em aberto.
      const aberta = tudo.levas.find((l) => l.ofertaId === o.id && l.status === 'planejada');
      if (!aberta && r.leva) {
        const [ult] = await sb(`esteira_cr_levas?oferta_id=eq.${q(o.id)}&select=numero&order=numero.desc&limit=1`);
        const n = (ult?.numero || 0) + 1; const lid = `${o.id}-L${n}`;
        const hips = (r.hipoteses || []).slice(0, 3).map((h) => ({ titulo: String(h.titulo || '').slice(0, 120), porque: String(h.porque || '').slice(0, 400), tipo: h.tipo, pai: h.pai || null, variavel: String(h.variavel || 'execucao').slice(0, 20), ja_testado: h.ja_testado || null }));
        await sb('esteira_cr_levas', { method: 'POST', body: { id: lid, oferta_id: o.id, numero: n, planejada: amanha, hipotese: String(r.leva.hipotese || '').slice(0, 300), status: 'planejada', veredito: String(r.veredito || '').slice(0, 2000), hipoteses: hips } });
        // Tamanho da leva = o que falta para a meta semanal da oferta (descontando o que já nasceu nos últimos 7 dias), respeitando o mix do estado.
        const meta = Number(o.metaSemanal) || Number(R.metaSemanal) || 60;
        const criados7d = tudo.criativos.filter((c) => c.ofertaId === o.id && c.criadoEm >= new Date(Date.now() - 7 * 864e5).toISOString() && ['fila', 'briefing', 'producao', 'revisao', 'aprovado'].includes(c.status)).length;
        const alvo = Math.max(10, Math.min(40, meta - criados7d));
        const faixa = o.estado === 'em_risco' ? null : (R.mixPorRoas || REGRAS_PADRAO.mixPorRoas).find((m) => (po?.roas7 ?? 0) >= m.roas);
        const mixPct = o.estado === 'em_risco' ? MIX_POR_ESTADO.em_risco : (faixa || o.mix || MIX_POR_ESTADO[o.estado] || MIX_POR_ESTADO.escalando);
        const mix = { modelagem: Math.round(alvo * (mixPct.modelagem || 0) / 100), variacao: Math.round(alvo * (mixPct.variacao || 0) / 100), zero: Math.max(0, alvo - Math.round(alvo * (mixPct.modelagem || 0) / 100) - Math.round(alvo * (mixPct.variacao || 0) / 100)) };
        const pais = (r.leva.pais || []).filter((id) => tudo.criativos.some((c) => c.id === id && c.ofertaId === o.id));
        const cards = []; let k = 0;
        // Cada card nasce ligado a UMA hipótese (variável + pai), em rodízio dentro do tipo; sem hipótese do tipo, rodízio nos pais.
        const add = (tipo, qtd, letra) => { const hs = hips.filter((h) => h.tipo === tipo); let j = 0; for (let i = 1; i <= (Number(qtd) || 0); i++) { const h = hs.length ? hs[j++ % hs.length] : null; const pai = tipo === 'zero' ? null : ((h?.pai && tudo.criativos.some((c) => c.id === h.pai)) ? h.pai : (pais[k++ % Math.max(pais.length, 1)] || null)); cards.push({ id: `${lid}-${letra}${String(i).padStart(2, '0')}`, oferta_id: o.id, leva_id: lid, tipo, pai_id: pai, variavel: h?.variavel || (tipo === 'zero' ? 'angulo' : tipo === 'variacao' ? 'hook_falado' : 'execucao'), hipotese: h?.titulo || String(r.leva.hipotese || '').slice(0, 120), status: 'fila', criado_por: 'analista', historico: [{ em: agora(), de: null, para: 'fila', por: 'analista', nota: `leva ${n}${h ? ' · hipótese: ' + h.titulo : ''}` }] }); } };
        add('modelagem', mix.modelagem, 'M'); add('variacao', mix.variacao, 'V'); add('zero', mix.zero, 'Z');
        if (cards.length) await sb('esteira_cr_criativos?on_conflict=id', { method: 'POST', body: cards, prefer: 'resolution=ignore-duplicates' });
        out.ofertas.push(`${o.id}: veredito + ${novos.length - 1} hipóteses + ${lid} com ${cards.length} cards`);
      } else out.ofertas.push(`${o.id}: veredito + ${novos.length - 1} hipóteses`);
    } catch (e) { out.erros.push(`${o.id}: ${e.message}`); }
  }
  // Dissecação automática: vencedor com copy e sem dissecação.
  const dissRows = await sbAll(sb, "esteira_cr_aprendizados?tipo=eq.dissecacao&select=criativo_id,autor");
  const dissecadas = new Set(dissRows.filter((a) => a.autor === 'dissecacao').map((a) => a.criativo_id));
  const pendentes = new Set(dissRows.filter((a) => a.autor === 'sistema').map((a) => a.criativo_id));
  for (const c of tudo.criativos.filter((x) => x.status === 'vencedor' && !dissecadas.has(x.id))) {
    if (!c.copy || c.copy.trim().length < 20) {
      if (pendentes.has(c.id)) continue;
      await sb('esteira_cr_aprendizados', { method: 'POST', body: { oferta_id: c.ofertaId, criativo_id: c.id, tipo: 'dissecacao', texto: 'PENDENTE: cole a copy/roteiro na ficha do criativo; a dissecação roda sozinha no próximo ciclo.', autor: 'sistema' } });
      continue;
    }
    try {
      medidor.agente = 'dissecacao'; medidor.ref = c.id;
      const ficha = await claude(env, cfg.modeloBarato || 'claude-haiku-5-5', promptDissecacao(), `TRANSCRIÇÃO:\n${c.copy.slice(0, 20000)}`, 2000);
      await sb('esteira_cr_aprendizados', { method: 'POST', body: { oferta_id: c.ofertaId, criativo_id: c.id, tipo: 'dissecacao', texto: JSON.stringify(ficha), autor: 'dissecacao' } });
      out.dissecados++;
    } catch (e) { out.erros.push(`dissecação ${c.id}: ${e.message}`); }
  }
  await setConfig('cr_ultimo_analista', { em: agora(), ...out });
  await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'analista', resumo: `${out.ofertas.length} ofertas, ${out.dissecados} dissecações${out.erros.length ? ', erros: ' + out.erros.length : ''}`, detalhe: out } });
  return out;
}

// ---------------------------------------------------------------- Diretor de Copy + Revisor
// Pega cards em "fila", escreve ângulo/hook/body/copy modelando os vencedores da oferta (método do James),
// o Revisor pontua, reescreve uma vez se a nota for baixa, e o card vai para "revisao" esperando o gestor.
// Os prompts do escritor e do revisor ficam em lib/guia.mjs; o método vem do guia guardado no banco.
function contextoCard(c, o, tudo, apr, bib = []) {
  const cs = tudo.criativos.filter((x) => x.ofertaId === o.id);
  const ficha = (x) => `${x.id} [${x.status}|${x.tipo}|${x.formato || '?'}] roas ${x.total.roas ?? '-'} vendas ${x.total.vendas} gasto R$ ${x.total.gasto}${x.total.hookRate ? ' hook ' + x.total.hookRate + '%' : ''}${x.angulo ? '\n   ângulo: ' + x.angulo : ''}${x.hook ? '\n   hook: ' + x.hook : ''}${x.body ? '\n   body: ' + x.body : ''}${x.copy ? '\n   copy: ' + x.copy.slice(0, 700) : ''}${x.aprendizado ? '\n   aprendizado: ' + x.aprendizado : ''}`;
  const pai = c.paiId ? cs.find((x) => x.id === c.paiId) : null;
  const venc = cs.filter((x) => x.status === 'vencedor').sort((a, b) => b.total.receita - a.total.receita).slice(0, 6);
  const mortos = cs.filter((x) => x.status === 'morto' && x.total.gasto >= 150).sort((a, b) => b.statusEm.localeCompare(a.statusEm)).slice(0, 5);
  const diss = apr.filter((a) => a.tipo === 'dissecacao' && a.autor === 'dissecacao' && (a.criativo_id === c.paiId || venc.some((v) => v.id === a.criativo_id))).slice(0, 3);
  // O que já rodou nesta oferta (maior gasto primeiro): o escritor não repete e o revisor cobra.
  const testados = cs.filter((x) => x.hook && x.id !== c.id && x.total.gasto >= 50).sort((a, b) => b.total.gasto - a.total.gasto).slice(0, 40);
  const leva = tudo.levas.find((l) => l.id === c.levaId);
  const fichas = escolherFichas(c, leva, o, bib);
  c._fichas = fichas.map((f) => f.id);
  // Bloco estável (vai para o system com cache: igual para todos os cards da mesma oferta/situação) + bloco do card.
  const estavel = [
    `OFERTA ${o.id} — ${o.nome}${o.familia ? ' (' + o.familia + ')' : ''} · estado ${o.estado}${o.pvUrl ? ' · PV: ' + o.pvUrl : ''}`,
    `PESQUISA DA OFERTA (6 camadas; leia antes de tudo):\n${o.pesquisaResumo || (o.pesquisaBruta ? o.pesquisaBruta.slice(0, 14000) : '(sem pesquisa cadastrada; use o que os vencedores mostram e diga isso em base_pesquisa)')}${o.notas ? '\n\nNOTAS DO GESTOR:\n' + o.notas : ''}${o.decisoes ? '\n\n' + o.decisoes : ''}`,
    fichas.length ? `REPERTÓRIO (fichas de estudo escolhidas pelo índice para este card; não copie frases):\n${fichas.map((f) => `### ${f.id} — ${f.titulo}\n${corpoFicha(f)}`).join('\n\n')}` : '',
    `VENCEDORES VIVOS DA OFERTA:\n${venc.map(ficha).join('\n') || 'nenhum'}`,
    `MORTOS RECENTES (não repetir):\n${mortos.map((x) => `${x.id} roas ${x.total.roas ?? 0}${x.hook ? ' · hook: ' + x.hook : ''}${x.angulo ? ' · ' + x.angulo : ''}`).join('\n') || 'nenhum'}`,
    `HOOKS JÁ TESTADOS NESTA OFERTA (não repetir como se fosse novo; o mesmo anúncio em outra conta é um só):\n${testados.map((x) => `${x.id} · vendas ${x.total.vendas} · roas ${x.total.roas ?? '-'} · ${String(x.hook).slice(0, 140)}`).join('\n') || 'nenhum'}`,
    `ANALISTA (veredito e hipóteses recentes):\n${apr.filter((a) => a.autor === 'analista').slice(0, 4).map((a) => `[${a.tipo}] ${a.texto}`).join('\n') || 'nenhum'}`,
  ].filter(Boolean).join('\n\n');
  const variavel = [
    `CARD A ESCREVER: ${c.id} · tipo ${c.tipo}${c.formato ? ' · formato ' + c.formato : ''}${leva?.hipotese ? ' · hipótese da leva: ' + leva.hipotese : ''}${c.hipotese ? '\nHIPÓTESE DESTE CARD: ' + c.hipotese : ''}${c.variavel ? '\nVARIÁVEL A TESTAR: ' + c.variavel + ' — em relação ao pai, mude SÓ isso; tudo o mais fica igual (é um teste de variável única).' : ''}${c.angulo ? ' · ângulo pedido: ' + c.angulo : ''}${c.hook ? ' · hook pedido: ' + c.hook : ''}`,
    pai ? `CRIATIVO-PAI (modelar / variar a partir dele):\n${ficha(pai)}` : 'SEM PAI: criativo do zero.',
    diss.length ? `DISSECAÇÕES:\n${diss.map((d) => `${d.criativo_id}: ${d.texto.slice(0, 900)}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  return { estavel, variavel };
}

// Monta tudo que o escritor e o revisor leem para um card e roda a escrita. Não grava: serve para a rodada normal e para o teste.
async function escreverCard(ctx, { c, o, tudo, apr, bib, guias, cfg, irmaos, retrabalho = '' }) {
  const { env } = ctx;
  const pai = c.paiId ? tudo.criativos.find((x) => x.id === c.paiId) : null;
  const soVisual = c.variavel === 'hook_visual' && pai && pai.copy;
  const { estavel, variavel } = contextoCard(c, o, tudo, apr, bib);
  const modo = soVisual ? `\n\nMODO HOOK VISUAL: a fala e o hook falado são os do pai ${pai.id}, iguais. Você só cria os 3 hooks visuais (até 2 segundos cada, famílias diferentes entre si e das já usadas nos irmãos: ${tudo.criativos.filter((x) => x.paiId === pai.id && x.id !== c.id && x.body).map((x) => x.body.slice(0, 80)).join(' | ') || 'nenhuma'}), a headline e o roteiro desses segundos. Para o Revisor: a fala já rodou, então dê 8 em falado, mecanismo, concreto, coerencia e fatos, e julgue de verdade só hook (as cenas) e novo.` : '';
  const modelo = cfg.modeloCopy || cfg.modelo || 'claude-sonnet-5-5';
  // O revisor decide sozinho o que vai para produção (o gestor não lê): roda no modelo principal, não no barato.
  const modeloRev = cfg.modeloRevisor || cfg.modelo || 'claude-sonnet-5-5';
  medidor.ref = c.id;
  // Hook visual: fala, hook e ângulo são os do pai, sempre, mesmo que o modelo mexa neles.
  const fixos = soVisual ? { fala: pai.copy.split('\n\nHEADLINE:')[0].split('\n\nROTEIRO')[0], hook: pai.hook, angulo: pai.angulo, mecanismo: pai.mecanismo } : null;
  const outros = irmaos.filter((x) => x.id !== c.id && !(x.id === c.paiId && c.variavel !== 'hook_falado'));
  const r = await escreverERevisar({ claude, env, modelo, modeloRev, guias, kit: kitDe(guias, o.id), estavel, variavel: variavel + modo + retrabalho, irmaos: outros, fixos, aoChamar: async (agente) => { medidor.agente = agente; } });
  return r;
}

// Teste sem gravar card: escreve e revisa um criativo e guarda o resultado em cr_copy_teste (a tela do guia mostra).
export async function testarCopy(ctx, { ofertaId, tipo = 'zero', formato = 'VID', pedido = '', paiId = null, variavel = null }) {
  const { sb, q, env, getConfig, setConfig } = ctx;
  const t0 = Date.now(); const fim = (x) => setConfig('cr_copy_teste', { em: agora(), ofertaId, ...x }).then(() => x);
  try {
    if (!env('ANTHROPIC_API_KEY')) return fim({ estado: 'erro', erro: 'sem ANTHROPIC_API_KEY' });
    if (await tetoAtingido(ctx, { forcar: true })) return fim({ estado: 'erro', erro: 'teto diário de gasto atingido' });
    const cfg = await getConfig(); ligarMedidor(sb, 'copy', cfg.precos);
    const [tudo, guias, bib] = await Promise.all([carregarTudo(sb), carregarGuias(ctx), sbAll(sb, 'esteira_cr_biblioteca?select=id,categoria,titulo,fonte,peso,texto&categoria=neq.guia')]);
    const o = tudo.ofertas.find((x) => x.id === ofertaId); if (!o) return fim({ estado: 'erro', erro: 'oferta não encontrada' });
    const [pesq] = await sb(`esteira_cr_ofertas?id=eq.${q(o.id)}&select=pesquisa`); o.pesquisaBruta = pesq?.pesquisa || null;
    const falta = faltaPara(guias, o); if (falta) return fim({ estado: 'erro', erro: `não escrevi: ${falta}` });
    o.decisoes = await decisoesPara(sb, q, o.id);
    const apr = await sb(`esteira_cr_aprendizados?oferta_id=eq.${q(o.id)}&tipo=neq.decisao&select=tipo,autor,texto,criativo_id,criado_em&order=criado_em.desc&limit=30`);
    const c = { id: `TESTE-${o.id}`, ofertaId: o.id, tipo, formato, paiId, variavel, hipotese: pedido || null, levaId: null };
    const r = await escreverCard(ctx, { c, o, tudo, apr, bib, guias, cfg, irmaos: tudo.criativos.filter((x) => x.ofertaId === o.id && x.hook) });
    const usos = await sb(`esteira_cr_log?tipo=eq.uso&em=gte.${new Date(t0).toISOString()}&select=detalhe`);
    const custo = usos.filter((u) => u.detalhe?.ref === c.id).reduce((a, u) => a + Number(u.detalhe.custo || 0), 0);
    return fim({ estado: 'pronto', ...r, custo: Math.round(custo * 1000) / 1000, chamadas: usos.filter((u) => u.detalhe?.ref === c.id).length, segundos: Math.round((Date.now() - t0) / 1000) });
  } catch (e) { return fim({ estado: 'erro', erro: String(e.message).slice(0, 300) }); }
}

export async function rodarCopy(ctx, { maxCards = 15, paiId = null, ofertaId = null, variavel = null, forcar = false } = {}) {
  const { sb, q, env, getConfig, setConfig } = ctx;
  if (!env('ANTHROPIC_API_KEY')) return { ok: false, motivo: 'sem ANTHROPIC_API_KEY' };
  if (await tetoAtingido(ctx, { forcar })) return { ok: false, escritos: 0, erros: ['teto diário de gasto atingido'], motivo: 'teto diário de gasto atingido' };
  const cfg = await getConfig();
  ligarMedidor(sb, 'copy', cfg.precos);
  // Trava do guia: sem o guia carregado, ninguém escreve (nem com forcar).
  const guias = await carregarGuias(ctx);
  if (!guias.versao || guias.texto.length < 3000) { const msg = 'O guia de copy não carregou: nada foi escrito. Confira em Criativos > Guia.'; await setConfig('cr_api_erro', { em: agora(), msg, pausa: true }); return { ok: false, escritos: 0, erros: [msg], motivo: msg }; }
  const inicio = Date.now();
  const tudo = await carregarTudo(sb);
  // Prioridade opcional (pai / oferta / variável): o gestor pede "escreve primeiro os filhos do S2A".
  // Devolvido = card em briefing cuja última mudança foi de uma pessoa (nota = o motivo); o Copy reescreve até 2 vezes.
  const devolvido = (c) => { if (c.status !== 'briefing') return false; const h = (c.historico || []).slice(-1)[0]; if (!h || h.por === 'copy' || h.por === 'revisor' || h.de !== 'revisao') return false; return (c.historico || []).filter((x) => x.de === 'revisao' && x.para === 'briefing').length <= 2; };
  const fila = tudo.criativos.filter((c) => (c.status === 'fila' || devolvido(c)) && (!paiId || c.paiId === paiId) && (!ofertaId || c.ofertaId === ofertaId) && (!variavel || c.variavel === variavel)).sort((a, b) => a.ofertaId.localeCompare(b.ofertaId) || a.criadoEm.localeCompare(b.criadoEm)).slice(0, maxCards);
  const out = { escritos: 0, reescritos: 0, fora: 0, guia: guias.versao, erros: [] };
  const aprCache = {};
  // Biblioteca (fichas do repertório) e pesquisa das ofertas: carregadas uma vez por rodada.
  const bib = fila.length ? await sbAll(sb, 'esteira_cr_biblioteca?select=id,categoria,titulo,fonte,peso,texto&categoria=neq.guia') : [];
  const pesq = fila.length ? await sb('esteira_cr_ofertas?select=id,pesquisa&pesquisa_resumo=is.null&pesquisa=not.is.null') : [];
  for (const o of tudo.ofertas) o.pesquisaBruta = pesq.find((x) => x.id === o.id)?.pesquisa || null;
  for (const c of fila) {
    const o = tudo.ofertas.find((x) => x.id === c.ofertaId); if (!o) continue;
    // Cada card pode levar até 6 chamadas: não começa outro perto do limite de 15 min da função (a próxima rodada continua).
    if (Date.now() - inicio > 9 * 60e3) break;
    const falta = faltaPara(guias, o);
    if (falta) { if (!out.erros.includes(falta)) out.erros.push(falta); continue; }
    try {
      // Marca como briefing para ninguém pegar o mesmo card.
      const [row] = await sb(`esteira_cr_criativos?id=eq.${q(c.id)}&status=in.(fila,briefing)&select=*`);
      if (!row) continue;
      const dev = devolvido(c) ? (c.historico || []).slice(-1)[0] : null;
      await mudarStatus(sb, q, row, 'briefing', 'copy', dev ? `Diretor de Copy reescrevendo (devolvido: ${String(dev.nota || '').slice(0, 80)})` : 'Diretor de Copy escrevendo');
      aprCache[o.id] ||= await sb(`esteira_cr_aprendizados?oferta_id=eq.${q(o.id)}&tipo=neq.decisao&select=tipo,autor,texto,criativo_id,criado_em&order=criado_em.desc&limit=30`);
      if (o.decisoes === undefined) o.decisoes = await decisoesPara(sb, q, o.id);
      const retrabalho = dev ? `\n\nDEVOLVIDO PELO GESTOR — motivo: ${dev.nota || '(sem nota)'}\nVERSÃO DEVOLVIDA (não repita o que foi criticado; mantenha o que não foi):\nângulo: ${c.angulo || '-'}\nhook: ${c.hook || '-'}\nbody: ${c.body || '-'}\ncopy: ${(c.copy || '').slice(0, 1500)}` : '';
      if (await tetoAtingido(ctx, { forcar })) { await mudarStatus(sb, q, row, 'fila', 'copy', 'teto diário de gasto atingido'); out.erros.push('teto diário de gasto atingido'); break; }
      const irmaos = tudo.criativos.filter((x) => x.ofertaId === o.id && x.hook && (x.total.gasto >= 50 || ['aprovado', 'revisao', 'producao'].includes(x.status)));
      const { ficha, revisao: rev, voltas } = await escreverCard(ctx, { c, o, tudo, apr: aprCache[o.id], bib, guias, cfg, irmaos, retrabalho });
      if (voltas.length > 1) out.reescritos++;
      const copy = [ficha.fala, ficha.headline ? `\n\nHEADLINE: ${ficha.headline}` : '', ficha.roteiro ? `\n\nROTEIRO / ARTE:\n${ficha.roteiro}` : '', ficha.texto_anuncio ? `\n\nTEXTO DO ANÚNCIO:\n${ficha.texto_anuncio}` : '', ficha.hipotese ? `\n\nPOR QUE: ${ficha.hipotese}` : ''].join('');
      const visual = (ficha.hook_visual || []).map(String);
      // A versão do guia e a revisão ficam no criativo: dá para conferir depois com qual guia ele foi escrito.
      const marcacoes = { ...(row.marcacoes || {}), guia: guias.versao, persona: String(ficha.persona || '').slice(0, 400), ideia: String(ficha.ideia || '').slice(0, 140), hipotese_teste: String(ficha.hipotese || '').slice(0, 400), hook_visual: visual.slice(0, 3), formato_video: String(ficha.formato_video || '').slice(0, 120), revisao: { ok: rev.ok, notas: rev.notas, voltas: voltas.length } };
      const formato = ['IMG', 'VID', 'UGC', 'CAR'].includes(String(ficha.formato).toUpperCase()) ? String(ficha.formato).toUpperCase() : row.formato;
      const [atual] = await sb(`esteira_cr_criativos?id=eq.${q(c.id)}`, { method: 'PATCH', prefer: 'return=representation', body: { angulo: String(ficha.angulo || '').slice(0, 200), mecanismo: String(ficha.mecanismo || '').slice(0, 400), hook: String(ficha.hook || '').slice(0, 400), body: (c.variavel === 'hook_visual' ? `HOOK VISUAL: ${visual[0] || ''}` : String(ficha.caminho || '')).slice(0, 400), copy, formato, marcacoes, base_pesquisa: String(ficha.base_pesquisa || '').slice(0, 1500) || null, fichas: c._fichas || [], variavel: String(ficha.variavel || c.variavel || '').slice(0, 20) || null, muda: String(ficha.muda || '').slice(0, 500) || null, score: Math.max(0, Math.min(10, Math.round(Number(rev.score) || 0))), atualizado_em: agora() } });
      const porque = [...rev.erros, ...rev.fracos.map((k) => `${k} ${rev.notas[k]}`)].join('; ');
      // Passou = aprovado direto (o gestor não revisa; config aprovarSozinho=false volta para a coluna Revisão). Não passou = fica fora, com o motivo.
      if (rev.ok) await mudarStatus(sb, q, atual, cfg.aprovarSozinho === false ? 'revisao' : 'aprovado', 'revisor', `Revisor: ${rev.score}/10 · guia ${guias.versao} — ${rev.motivos}`);
      else { out.fora++; await mudarStatus(sb, q, atual, 'briefing', 'revisor', `FORA (não passou em ${voltas.length} versões): ${porque || rev.motivos}`.slice(0, 600)); out.porqueFora = { ...(out.porqueFora || {}), [c.id]: porque.slice(0, 200) }; }
      await sb('esteira_cr_aprendizados', { method: 'POST', body: { oferta_id: o.id, leva_id: c.levaId, criativo_id: c.id, tipo: 'nota', texto: `Revisor ${rev.score}/10${rev.ok ? '' : ' (FORA)'}: ${rev.motivos}${porque ? ' · ' + porque : ''}${ficha.aprendizado_usado ? ' · base: ' + String(ficha.aprendizado_usado).slice(0, 400) : ''}`.slice(0, 1500), autor: 'revisor' } });
      out.escritos++;
      // O próximo card da rodada já enxerga este e não repete o hook.
      Object.assign(c, { hook: ficha.hook, status: rev.ok ? 'aprovado' : 'briefing' });
    } catch (e) {
      out.erros.push(`${c.id}: ${e.message}`);
      const [row] = await sb(`esteira_cr_criativos?id=eq.${q(c.id)}&select=*`);
      if (row && row.status === 'briefing') await mudarStatus(sb, q, row, 'fila', 'copy', `erro: ${e.message.slice(0, 120)}`);
      if (e.fatal) { await setConfig('cr_api_erro', { em: agora(), msg: e.message.slice(0, 200) }); break; }
    }
  }
  if (!out.erros.some((x) => /credit balance|billing/i.test(x)) && out.escritos) await setConfig('cr_api_erro', {});
  if (fila.length) {
    await setConfig('cr_ultimo_copy', { em: agora(), ...out });
    await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'copy', resumo: `${out.escritos} cards escritos com o guia ${out.guia} (${out.reescritos} reescritos, ${out.fora} ficaram fora)${out.erros.length ? ', erros: ' + out.erros.length : ''}`, detalhe: out } });
  }
  return out;
}

// ---------------------------------------------------------------- webhook da Lastlink
async function receberLastlink(ev, { sb, q }) {
  const evento = String(pega(ev, 'Event') || '');
  const d = pega(ev, 'Data') || {};
  const utm = pega(d, 'Utm') || {};
  const compra = pega(d, 'Purchase') || {};
  const produtos = pega(d, 'Products') || [];
  const pagamento = String(pega(compra, 'PaymentId') || pega(ev, 'Id') || '');
  const valor = num(pega(compra, 'Price', 'Value'));
  const produtoNome = String(pega(produtos[0] || {}, 'Name') || '');
  const utmContent = String(pega(utm, 'UtmContent') || '').slice(0, 300);
  const utmCampaign = String(pega(utm, 'UtmCampaign') || '').slice(0, 300);
  const ehTeste = !!pega(ev, 'IsTest');
  const reembolso = /^payment_(refund|chargeback)$/i.test(evento);
  const aprovada = !reembolso && /purchase_order_confirmed/i.test(evento);
  let resultado = 'ignorado', criativoId = null, ofertaId = null;
  if (aprovada && pagamento) {
    const nome = limparNome(utmContent);
    if (nome) { const [c] = await sb(`esteira_cr_criativos?id=eq.${q(nome)}&select=id,oferta_id`); if (c) { criativoId = c.id; ofertaId = c.oferta_id; } }
    if (!ofertaId && produtoNome) {
      const ofs = (await sb('esteira_cr_ofertas?select=id,produtos')).map(ofertaApp);
      ofertaId = ofs.find((o) => (o.produtos || []).some((p) => produtoNome.toLowerCase().includes(String(p).toLowerCase())))?.id || null;
    }
    await sb('esteira_cr_vendas?on_conflict=id', {
      method: 'POST', prefer: 'resolution=merge-duplicates',
      body: { id: pagamento, criativo_id: criativoId, oferta_id: ofertaId, utm_content: utmContent, utm_campaign: utmCampaign, valor, produto: produtoNome.slice(0, 200), pago_em: pega(compra, 'PaymentDate') || pega(ev, 'CreatedAt') || agora(), is_test: ehTeste, origem: 'webhook' },
    });
    resultado = criativoId ? `venda do criativo ${criativoId}` : 'venda sem criativo conhecido';
  } else if (reembolso && pagamento) {
    await sb(`esteira_cr_vendas?id=eq.${q(pagamento)}`, { method: 'PATCH', body: { reembolso: true } });
    resultado = 'reembolso marcado';
  }
  await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'webhook', resumo: resultado, detalhe: { evento, pagamento, utm_content: utmContent, produto: produtoNome.slice(0, 120), valor, is_test: ehTeste } } });
  return { ok: true, resultado };
}

// ---------------------------------------------------------------- rotas públicas (sem login)
export async function rotasCriativosPublicas(p, m, req, ctx) {
  const { json, fail, tokenWebhookCr } = ctx;
  const mw = p.match(/^\/api\/cr\/lastlink\/([\w-]+)$/);
  if (mw && m === 'POST') {
    if (mw[1] !== tokenWebhookCr()) fail(403, 'Endereço inválido.');
    const ev = await req.json().catch(() => null);
    if (!ev) fail(400, 'Corpo vazio.');
    return json(200, await receberLastlink(ev, ctx));
  }
  return null;
}

// ---------------------------------------------------------------- rotas com login
export async function rotasCriativos(p, m, ctx) {
  const { sb, json, fail, q, user, admin, body, getConfig, setConfig, env, origem, tokenWebhookCr, reqUrl } = ctx;

  if (p === '/api/cr/bootstrap' && m === 'GET') {
    const tudo = await carregarTudo(sb);
    const [tk] = await sb('esteira_config?chave=eq.cr_meta_token&select=valor');
    const meta = env('META_ACCESS_TOKEN') ? { fonte: 'env' } : tk?.valor?.token ? { fonte: 'usuario', usuario: tk.valor.usuario, exp: tk.valor.exp } : null;
    return json(200, { ...tudo, painel: await painel(sb, tudo), webhook: admin ? `${origem}/api/cr/lastlink/${tokenWebhookCr()}` : null, apiErro: (await sb('esteira_config?chave=eq.cr_api_erro&select=valor'))[0]?.valor || null, metaConfigurado: !!meta, meta, cambio: (await sb('esteira_config?chave=eq.cr_cambio&select=valor'))[0]?.valor || null, lastlinkConfigurada: lastlinkConfigurada(env), magnificConfigurado: magnificConfigurado(env), status: STATUS });
  }

  // ---- ofertas
  if (p === '/api/cr/ofertas' && m === 'POST') {
    const b = await body();
    const id = String(b.id || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!id || !String(b.nome || '').trim()) fail(400, 'Oferta precisa de sigla (ex.: CFAM) e nome.');
    const row = { id, nome: b.nome.trim(), familia: b.familia || null, estado: b.estado || 'validacao', prefixos: b.prefixos || [], produtos: b.produtos || [], pasta_drive: b.pastaDrive || null, pv_url: b.pvUrl || null, notas: b.notas || null };
    if (b.mix) row.mix = b.mix;
    const [r] = await sb('esteira_cr_ofertas', { method: 'POST', body: row, prefer: 'return=representation' });
    return json(201, ofertaApp(r));
  }
  let mm = p.match(/^\/api\/cr\/ofertas\/([A-Z0-9]+)$/);
  if (mm && m === 'PATCH') {
    const b = await body();
    const patch = { atualizado_em: agora() };
    for (const [k, col] of Object.entries(CAMPOS_OFERTA)) if (k in b) patch[col] = b[k];
    if (b.estado && !b.mix && MIX_POR_ESTADO[b.estado]) patch.mix = MIX_POR_ESTADO[b.estado];
    const [r] = await sb(`esteira_cr_ofertas?id=eq.${q(mm[1])}`, { method: 'PATCH', body: patch, prefer: 'return=representation' });
    if (!r) fail(404, 'Oferta não encontrada.');
    return json(200, ofertaApp(r));
  }

  // ---- levas
  if (p === '/api/cr/levas' && m === 'POST') {
    const b = await body();
    const [of] = await sb(`esteira_cr_ofertas?id=eq.${q(b.ofertaId || '')}&select=id`);
    if (!of) fail(400, 'Escolha a oferta.');
    let numero = Number(b.numero);
    if (!numero) { const [ult] = await sb(`esteira_cr_levas?oferta_id=eq.${q(of.id)}&select=numero&order=numero.desc&limit=1`); numero = (ult?.numero || 0) + 1; }
    const row = { id: `${of.id}-L${numero}`, oferta_id: of.id, numero, planejada: b.planejada || null, hipotese: b.hipotese || null, codigo: b.codigo || null, status: 'planejada' };
    const [r] = await sb('esteira_cr_levas', { method: 'POST', body: row, prefer: 'return=representation' });
    return json(201, levaApp(r));
  }
  mm = p.match(/^\/api\/cr\/levas\/([\w-]+)$/);
  if (mm && m === 'PATCH') {
    const b = await body();
    const patch = {};
    for (const k of ['planejada', 'hipotese', 'status', 'codigo']) if (k in b) patch[k] = b[k];
    if ('noAr' in b) patch.no_ar = b.noAr;
    const [r] = await sb(`esteira_cr_levas?id=eq.${q(mm[1])}`, { method: 'PATCH', body: patch, prefer: 'return=representation' });
    if (!r) fail(404, 'Leva não encontrada.');
    return json(200, levaApp(r));
  }

  // ---- criativos (cards)
  if (p === '/api/cr/criativos' && m === 'POST') {
    const b = await body();
    const id = limparNome(b.id);
    if (!/^[A-Z0-9][A-Z0-9._-]{3,}$/i.test(id)) fail(400, 'ID inválido. Use o nome que o anúncio terá no Meta, sem espaços (ex.: CFAM-L5-UGC-01).');
    const [of] = await sb(`esteira_cr_ofertas?id=eq.${q(b.ofertaId || '')}&select=id`);
    if (!of) fail(400, 'Escolha a oferta.');
    if ((await sb(`esteira_cr_criativos?id=eq.${q(id)}&select=id`)).length) fail(409, 'Já existe um criativo com esse ID.');
    const status = STATUS.includes(b.status) ? b.status : 'fila';
    const row = { id, oferta_id: of.id, leva_id: b.levaId || null, tipo: ['modelagem', 'variacao', 'zero'].includes(b.tipo) ? b.tipo : 'modelagem', pai_id: b.paiId || null, formato: b.formato || formatoDoNome(id), angulo: b.angulo || null, mecanismo: b.mecanismo || null, hook: b.hook || null, body: b.body || null, copy: b.copy || null, arquivo_url: b.arquivoUrl || null, status, status_em: agora(), no_ar_em: status === 'no_ar' ? agora() : null, criado_por: user.id, historico: [{ em: agora(), de: null, para: status, por: user.id }] };
    const [r] = await sb('esteira_cr_criativos', { method: 'POST', body: row, prefer: 'return=representation' });
    return json(201, criativoApp(r));
  }
  mm = p.match(/^\/api\/cr\/criativos\/([^/]+)$/);
  if (mm && m === 'PATCH') {
    const b = await body();
    const patch = { atualizado_em: agora() };
    for (const [k, col] of Object.entries(CAMPOS_CRIATIVO)) if (k in b) patch[col] = b[k];
    if (b.novoId) {
      // Renomear = o nome final do anúncio no Meta (um card da fila nasce com ID provisório).
      const novo = limparNome(b.novoId);
      if (!/^[A-Z0-9][A-Z0-9 ._-]{3,}$/i.test(novo)) fail(400, 'ID inválido.');
      if ((await sb(`esteira_cr_criativos?id=eq.${q(novo)}&select=id`)).length) fail(409, 'Já existe um criativo com esse ID.');
      patch.id = novo;
      for (const t of ['esteira_cr_vendas', 'esteira_cr_metricas', 'esteira_cr_ads']) await sb(`${t}?criativo_id=eq.${q(mm[1])}`, { method: 'PATCH', body: { criativo_id: novo } });
      await sb(`esteira_cr_aprendizados?criativo_id=eq.${q(mm[1])}`, { method: 'PATCH', body: { criativo_id: novo } });
    }
    const [r] = await sb(`esteira_cr_criativos?id=eq.${q(mm[1])}`, { method: 'PATCH', body: patch, prefer: 'return=representation' });
    if (!r) fail(404, 'Criativo não encontrado.');
    return json(200, criativoApp(r));
  }
  mm = p.match(/^\/api\/cr\/criativos\/([^/]+)\/status$/);
  if (mm && m === 'POST') {
    const { para, nota } = await body();
    const [c] = await sb(`esteira_cr_criativos?id=eq.${q(mm[1])}&select=*`);
    if (!c) fail(404, 'Criativo não encontrado.');
    if (!STATUS.includes(para)) fail(400, 'Status desconhecido.');
    if (para === 'aprovado' && !admin) fail(403, 'Só o gestor aprova.');
    const r = await mudarStatus(sb, q, c, para, user.id, nota);
    // Devolveu: o Copy reescreve com a nota (até 2 vezes); a partir da 3ª o card fica em briefing esperando você.
    if (para === 'briefing' && c.status === 'revisao') {
      const n = (c.historico || []).filter((x) => x.de === 'revisao' && x.para === 'briefing').length + 1;
      if (n <= 2) fetch(`${origem}/cr-copy-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr(), 'content-type': 'application/json' }, body: JSON.stringify({ maxCards: 15 }) }).catch(() => {});
      else await sb('esteira_cr_aprendizados', { method: 'POST', body: { oferta_id: c.oferta_id, leva_id: c.leva_id, criativo_id: c.id, tipo: 'nota', texto: `Devolvido 3 vezes; o Copy não reescreve mais. Edite na ficha ou mate o card. Último motivo: ${nota || '-'}`, autor: 'sistema' } });
    }
    // Aprovou → o Diretor de Criação monta o projeto de edição em segundo plano.
    if (para === 'aprovado' && c.copy && !c.projeto) fetch(`${origem}/cr-criacao-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr(), 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
    if (c.leva_id && para === 'no_ar') await sb(`esteira_cr_levas?id=eq.${q(c.leva_id)}&status=neq.no_ar`, { method: 'PATCH', body: { status: 'no_ar', no_ar: diaISO() } });
    return json(200, criativoApp(r));
  }
  mm = p.match(/^\/api\/cr\/criativos\/([^/]+)\/serie$/);
  if (mm && m === 'GET') {
    const [met, vendas] = await Promise.all([
      sb(`esteira_cr_metricas?criativo_id=eq.${q(mm[1])}&select=dia,gasto,impressoes,cliques,lpv,ic,video_3s,video_75&order=dia.asc`),
      sb(`esteira_cr_vendas?criativo_id=eq.${q(mm[1])}&reembolso=eq.false&is_test=eq.false&select=pago_em,valor`),
    ]);
    const dias = {};
    for (const r of met) { const d = dias[r.dia] ||= { dia: r.dia, gasto: 0, impressoes: 0, cliques: 0, lpv: 0, ic: 0, video_3s: 0, video_75: 0, vendas: 0, receita: 0 }; for (const k of ['gasto', 'impressoes', 'cliques', 'lpv', 'ic', 'video_3s', 'video_75']) d[k] += Number(r[k]) || 0; }
    for (const v of vendas) { const dia = String(v.pago_em).slice(0, 10); const d = dias[dia] ||= { dia, gasto: 0, impressoes: 0, cliques: 0, lpv: 0, ic: 0, video_3s: 0, video_75: 0, vendas: 0, receita: 0 }; d.vendas++; d.receita += Number(v.valor) || 0; }
    return json(200, Object.values(dias).sort((a, b) => a.dia.localeCompare(b.dia)));
  }

  // ---- aprendizados
  if (p === '/api/cr/aprendizados' && m === 'GET') {
    const u = new URL(req_url(ctx));
    const of = u.searchParams.get('oferta'), cr = u.searchParams.get('criativo');
    const f = of ? `oferta_id=eq.${q(of)}&` : cr ? `criativo_id=eq.${q(cr)}&` : '';
    return json(200, await sb(`esteira_cr_aprendizados?${f}select=*&order=criado_em.desc&limit=300`));
  }
  if (p === '/api/cr/aprendizados' && m === 'POST') {
    const b = await body();
    if (!String(b.texto || '').trim()) fail(400, 'Escreva o aprendizado.');
    const [r] = await sb('esteira_cr_aprendizados', { method: 'POST', body: { oferta_id: b.ofertaId || null, leva_id: b.levaId || null, criativo_id: b.criativoId || null, tipo: ['veredito', 'dissecacao', 'hipotese', 'nota', 'decisao'].includes(b.tipo) ? b.tipo : 'nota', texto: b.texto.trim(), autor: user.id }, prefer: 'return=representation' });
    return json(201, r);
  }

  // ---- anúncios sem par e ligação manual
  // Anúncios do Meta ligados a um card (campanha e conjunto onde ele roda)
  mm = p.match(/^\/api\/cr\/criativos\/([^/]+)\/ads$/);
  if (mm && m === 'GET') return json(200, await sb(`esteira_cr_ads?criativo_id=eq.${q(mm[1])}&select=ad_id,ad_name,campaign_id,campaign_name,adset_id,adset_name,conta_id,sync_em&order=sync_em.desc`));
  if (p === '/api/cr/ads/sem-par' && m === 'GET') return json(200, await sb('esteira_cr_ads?criativo_id=is.null&select=ad_id,ad_name,campaign_name,conta_id,sync_em&order=sync_em.desc&limit=500'));
  mm = p.match(/^\/api\/cr\/ads\/(\d+)\/ligar$/);
  if (mm && m === 'POST') {
    const { criativoId } = await body();
    const [c] = await sb(`esteira_cr_criativos?id=eq.${q(criativoId || '')}&select=id`);
    if (!c) fail(404, 'Criativo não encontrado.');
    await sb(`esteira_cr_ads?ad_id=eq.${q(mm[1])}`, { method: 'PATCH', body: { criativo_id: c.id } });
    await sb(`esteira_cr_metricas?ad_id=eq.${q(mm[1])}`, { method: 'PATCH', body: { criativo_id: c.id } });
    return json(200, { ok: true });
  }

  // ---- conectar a Meta com um token de usuário (Graph API Explorer): troca por 60 dias e guarda
  if (p === '/api/cr/meta/conectar' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const { token } = await body();
    if (!String(token || '').trim()) fail(400, 'Cole o token.');
    const novo = await trocarTokenLongo(token.trim(), env);
    const me = await metaGet('me', { fields: 'id,name' }, novo.token).catch(() => ({}));
    await setConfig('cr_meta_token', { ...novo, conectadoEm: agora(), usuario: me.name || null });
    return json(200, { ok: true, usuario: me.name || null, exp: novo.exp });
  }
  if (p === '/api/cr/meta/renovar' && m === 'POST') { if (!admin) fail(403, 'Só o gestor.'); return json(200, await renovarTokenMeta(ctx)); }

  // ---- contas de anúncio que o token enxerga (liga/desliga igual à UTMIFY)
  if (p === '/api/cr/meta/contas' && m === 'GET') {
    const token = await tokenMeta({ sb, env });
    if (!token) fail(400, 'Conecte a Meta em Ajustes.');
    const [cfg] = await sb('esteira_config?chave=eq.cr_contas&select=valor');
    const ativas = new Set((cfg?.valor || []).map(String));
    const lista = await metaTodos('me/adaccounts', { fields: 'account_id,name,account_status,currency', limit: 200 }, token);
    const STATUS_CONTA = { 1: 'ativa', 2: 'desativada', 3: 'não liquidada', 7: 'em revisão', 8: 'pendente', 9: 'período de carência', 100: 'fechamento pendente', 101: 'fechada', 201: 'qualquer ativa', 202: 'qualquer fechada' };
    return json(200, lista.map((a) => ({ id: a.account_id, nome: a.name, status: STATUS_CONTA[a.account_status] || String(a.account_status), moeda: a.currency, bm: a.business?.name || null, ativa: ativas.has(String(a.account_id)) })).sort((a, b) => (b.ativa - a.ativa) || a.nome.localeCompare(b.nome)));
  }

  // ---- config, sync, veredito, importação (gestor)
  // ---- chamada direta a um modelo do NanoGPT (gestor/Maestro): devolve o texto cru, sem formatar.
  // POST /api/cr/nano {modelo: "moonshotai/kimi-k3" ou "nano:...", system?, prompt, maxTokens?}. Conta no medidor e respeita o teto.
  if (p === '/api/cr/nano' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body();
    if (!b.prompt || !String(b.prompt).trim()) fail(400, 'Falta prompt.');
    const cfg = await getConfig();
    const modelo = 'nano:' + String(b.modelo || cfg.modeloCopy || 'moonshotai/kimi-k3').replace(/^nano:/i, '');
    if (await tetoAtingido(ctx, { forcar: true })) fail(429, 'Teto diário de gasto atingido.');
    ligarMedidor(sb, 'nano', cfg.precos); medidor.ref = user.id;
    const t0 = Date.now();
    const r = await chamarNano(env, modelo, String(b.system || ''), String(b.prompt), Math.min(8000, Math.max(200, Number(b.maxTokens) || 3000)));
    return json(200, { modelo, texto: r.text.replace(/<think>[\s\S]*?<\/think>/g, '').trim(), fim: r.stop, ms: Date.now() - t0 });
  }
  if (p === '/api/cr/config' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body();
    if (b.contas) await setConfig('cr_contas', b.contas.map((c) => String(c).trim().replace(/^act_/, '')).filter(Boolean));
    if (b.regras) { const [atual] = await sb('esteira_config?chave=eq.cr_regras&select=valor'); await setConfig('cr_regras', { ...REGRAS_PADRAO, ...(atual?.valor || {}), ...b.regras }); await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'regras', resumo: `${user.id} mudou regras: ${Object.keys(b.regras).join(', ')}`, detalhe: b.regras } }); }
    if (b.modeloBarato !== undefined) await setConfig('modeloBarato', b.modeloBarato || null);
    if (b.modeloRevisor !== undefined) await setConfig('modeloRevisor', b.modeloRevisor || null);
    if (b.aprovarSozinho !== undefined) await setConfig('aprovarSozinho', !!b.aprovarSozinho);
    if (b.modeloCopy !== undefined) { await setConfig('modeloCopy', b.modeloCopy || null); await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'regras', resumo: `${user.id}: Diretor de Copy agora em ${b.modeloCopy || 'modelo padrão'}` } }); }
    if (b.criacaoAdiantada !== undefined) await setConfig('criacaoAdiantada', Number(b.criacaoAdiantada) || 10);
    if (b.hooksPorProjeto !== undefined) await setConfig('hooksPorProjeto', Math.max(1, Number(b.hooksPorProjeto) || 1));
    if (b.agentesPausados !== undefined) { await setConfig('agentesPausados', !!b.agentesPausados); if (!b.agentesPausados) { const [e] = await sb('esteira_config?chave=eq.cr_api_erro&select=valor'); if (e?.valor?.pausa) await setConfig('cr_api_erro', {}); } await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'cron', resumo: `${user.id}: agentes ${b.agentesPausados ? 'PAUSADOS' : 'reativados'}` } }); }
    if (b.tetoDiarioUSD !== undefined) { await setConfig('tetoDiarioUSD', Math.max(0, Number(b.tetoDiarioUSD) || 0)); const [e] = await sb('esteira_config?chave=eq.cr_api_erro&select=valor'); if (e?.valor?.teto) await setConfig('cr_api_erro', {}); }
    if (b.precos && typeof b.precos === 'object') await setConfig('precos', b.precos);
    if (b.cambio) { const [row] = await sb('esteira_config?chave=eq.cr_cambio&select=valor'); await setConfig('cr_cambio', { ...(row?.valor || {}), manual: b.cambio }); }
    return json(200, { ok: true });
  }
  if (p === '/api/cr/sync' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body();
    const [cfg] = await sb('esteira_config?chave=eq.cr_contas&select=valor');
    const contas = cfg?.valor || [];
    if (!contas.length) fail(400, 'Cadastre as contas de anúncio em Ajustes.');
    const dias = Math.min(Math.max(Number(b.dias) || 3, 1), 31);
    const ate = b.ate || diaISO(), desde = b.desde || diasAtras(dias - 1);
    const span = (new Date(ate) - new Date(desde)) / 864e5;
    if (span > 7 && origem && !b.agora) {
      // Períodos longos rodam na função em segundo plano (15 min), que avisa no log quando termina.
      const r = await fetch(`${origem}/cr-sync-bg`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cr-chave': tokenWebhookCr() }, body: JSON.stringify({ desde, ate, contas }) });
      if (r.status !== 202 && !r.ok) fail(502, `Não consegui iniciar o sync em segundo plano (${r.status}).`);
      return json(202, { segundoPlano: true, desde, ate, aviso: 'Rodando em segundo plano; acompanhe em "Ver log".' });
    }
    const r = await syncMeta(ctx, { desde, ate, contas });
    const l = await religar(sb, q);
    return json(200, { ...r, ...l, desde, ate });
  }
  if (p === '/api/cr/veredito' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    return json(200, await rodarVeredito(ctx));
  }
  // Normaliza IDs antigos (com '+', '/', ' — Cópia'): funde duplicatas e religa vendas/métricas/anúncios.
  if (p === '/api/cr/normalizar' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const todos = await sbAll(sb, 'esteira_cr_criativos?select=id,oferta_id,status,no_ar_em,historico');
    const ids = new Set(todos.map((c) => c.id));
    const res = { renomeados: 0, fundidos: 0 };
    for (const c of todos) {
      const novo = limparNome(c.id);
      if (!novo || novo === c.id) continue;
      if (ids.has(novo)) {
        // Já existe o canônico: move as referências e apaga o duplicado.
        await sb(`esteira_cr_vendas?criativo_id=eq.${q(c.id)}`, { method: 'PATCH', body: { criativo_id: novo } });
        await sb(`esteira_cr_metricas?criativo_id=eq.${q(c.id)}`, { method: 'PATCH', body: { criativo_id: novo } });
        await sb(`esteira_cr_ads?criativo_id=eq.${q(c.id)}`, { method: 'PATCH', body: { criativo_id: novo } });
        await sb(`esteira_cr_criativos?pai_id=eq.${q(c.id)}`, { method: 'PATCH', body: { pai_id: novo } });
        await sb(`esteira_cr_criativos?id=eq.${q(c.id)}`, { method: 'DELETE' });
        res.fundidos++;
      } else {
        await sb(`esteira_cr_criativos?id=eq.${q(c.id)}`, { method: 'PATCH', body: { id: novo } });
        await sb(`esteira_cr_vendas?criativo_id=eq.${q(c.id)}`, { method: 'PATCH', body: { criativo_id: novo } });
        await sb(`esteira_cr_metricas?criativo_id=eq.${q(c.id)}`, { method: 'PATCH', body: { criativo_id: novo } });
        await sb(`esteira_cr_ads?criativo_id=eq.${q(c.id)}`, { method: 'PATCH', body: { criativo_id: novo } });
        ids.add(novo); res.renomeados++;
      }
      ids.delete(c.id);
    }
    // Vendas cujo utm_content normalizado agora bate com um criativo.
    const vendas = await sbAll(sb, 'esteira_cr_vendas?utm_content=not.is.null&select=id,criativo_id,utm_content');
    let religadas = 0;
    for (const v of vendas) {
      const nome = limparNome(v.utm_content);
      if (nome && nome !== v.criativo_id && ids.has(nome)) { await sb(`esteira_cr_vendas?id=eq.${q(v.id)}`, { method: 'PATCH', body: { criativo_id: nome } }); religadas++; }
    }
    const l = await religar(sb, q);
    return json(200, { ...res, religadas, ...l });
  }
  if (p === '/api/cr/copy' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body().catch(() => ({}));
    const r = await fetch(`${origem}/cr-copy-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr(), 'content-type': 'application/json' }, body: JSON.stringify({ paiId: b.paiId || null, ofertaId: b.ofertaId || null, variavel: b.variavel || null, maxCards: Number(b.maxCards) || 15, forcar: !!b.forcar }) });
    if (r.status !== 202 && !r.ok) fail(502, `Não consegui iniciar o Diretor de Copy (${r.status}).`);
    return json(202, { segundoPlano: true, aviso: 'Diretor de Copy rodando; os cards da fila vão para Revisão.' });
  }
  if (p === '/api/cr/analista' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const r = await fetch(`${origem}/cr-analista-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr() } });
    if (r.status !== 202 && !r.ok) fail(502, `Não consegui iniciar o Analista (${r.status}).`);
    return json(202, { segundoPlano: true, aviso: 'Analista rodando; veja em Ver log e nos aprendizados.' });
  }
  mm = p.match(/^\/api\/cr\/criativos\/([^/]+)\/dissecar$/);
  if (mm && m === 'POST') {
    const [c] = await sb(`esteira_cr_criativos?id=eq.${q(mm[1])}&select=id,oferta_id,copy`);
    if (!c) fail(404, 'Criativo não encontrado.');
    if (!c.copy || c.copy.trim().length < 20) fail(400, 'Cole a copy/roteiro na ficha antes.');
    const cfg = await ctx.getConfig();
    const ficha = await claude(env, cfg.modeloBarato || 'claude-haiku-5-5', ctx.promptDissecacao(), `TRANSCRIÇÃO:\n${c.copy.slice(0, 20000)}`, 2000);
    const [r] = await sb('esteira_cr_aprendizados', { method: 'POST', body: { oferta_id: c.oferta_id, criativo_id: c.id, tipo: 'dissecacao', texto: JSON.stringify(ficha), autor: 'dissecacao' }, prefer: 'return=representation' });
    return json(200, r);
  }
  if (p === '/api/cr/religar' && m === 'POST') { if (!admin) fail(403, 'Só o gestor.'); return json(200, await religar(sb, q)); }
  // ---- agentes ao vivo: o que cada um está fazendo agora, última rodada, próxima, fila
  // ---- uso da IA: custo de hoje, 7 dias e 30 dias, por agente; teto diário
  // ---- Tráfego: campanhas ao vivo (verba, status, 7d/3d/ontem por conjunto), foto de verba, experimentos, padrões
  if (p === '/api/cr/trafego/campanhas' && m === 'GET') { const u = new URL(reqUrl); return json(200, await lerCampanhas(sb, { dias: Number(u.searchParams.get('dias')) || 7, ofertaId: u.searchParams.get('oferta') || null })); }
  if (p === '/api/cr/importar-criativos-meta' && m === 'POST') { if (!admin) fail(403, 'Só o gestor.'); const bb = await body().catch(() => ({})); return json(200, await importarCriativosMeta(ctx, { max: Number(bb.max) || 25 })); }
  if (p === '/api/cr/textos-meta' && m === 'POST') { const bb = await body().catch(() => ({})); const ids = Array.isArray(bb.ids) ? bb.ids.slice(0, 20) : []; if (!ids.length) fail(400, 'ids'); return json(200, await textosMeta(ctx, ids)); }
  if (p === '/api/cr/trafego/posicionamentos' && m === 'GET') { const u = new URL(reqUrl); const g = (k, d) => u.searchParams.get(k) || d; const contas = g('contas', '') ? g('contas', '').split(',') : undefined; return json(200, await posicionamentos(ctx, { contas, desde: g('desde', diasAtras(27).slice(0, 10)), ate: g('ate', diaISO()), incremento: Number(g('inc', 7)) })); }
  if (p === '/api/cr/trafego/sync' && m === 'POST') { if (!admin) fail(403, 'Só o gestor.'); return json(200, await syncCampanhas(ctx)); }
  // ---- Cota mensal por oferta
  if (p === '/api/cr/cota' && m === 'GET') {
    const cfg = await getConfig(); const u = new URL(reqUrl); const mes = u.searchParams.get('mes') || null;
    return json(200, { mes: mes || diaISO().slice(0, 7), ofertas: await cotaMensal(sb, cfg, { mes }) });
  }
  if (p === '/api/cr/cota/aplicar' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body();
    const of = String(b.ofertaId || '').toUpperCase(); const cota = Number(b.cota);
    if (!of || !(cota > 0)) fail(400, 'ofertaId e cota (número) são obrigatórios.');
    const cfg = await getConfig(); const cotas = { ...(cfg.cr_cotas || {}) };
    const antes = Number(cotas[of]?.cota || ({ ...REGRAS_PADRAO, ...(cfg.regras || {}) }).cotaBase);
    const hist = [...(cotas[of]?.historico || []), { em: agora(), de: antes, para: cota, mes: b.mes || diaISO().slice(0, 7), por: user.id, motivo: b.motivo || null }].slice(-24);
    cotas[of] = { cota, em: agora(), historico: hist };
    await setConfig('cr_cotas', cotas);
    await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'cota', resumo: `${of}: cota mensal ${antes} → ${cota}${b.motivo ? ' — ' + b.motivo : ''}`, detalhe: { ofertaId: of, de: antes, para: cota, por: user.id } } });
    return json(200, { ok: true, ofertaId: of, de: antes, para: cota });
  }
  if (p === '/api/cr/trafego/padroes' && m === 'GET') {
    const u = new URL(reqUrl); const tudo = await carregarTudo(sb);
    const num = (k, d) => Number(u.searchParams.get(k)) || d;
    return json(200, await padroes(sb, tudo, { ofertaId: u.searchParams.get('oferta') || null, diasJanela: num('janela', 3), minGasto: num('minGasto', 300), escalaGasto: num('escalaGasto', 1000), escalaRoas: num('escalaRoas', 2), escalaDias: num('escalaDias', 10) }));
  }
  if (p === '/api/cr/trafego/experimentos' && m === 'GET') { const u = new URL(reqUrl); const st = u.searchParams.get('status'); const of = u.searchParams.get('oferta'); return json(200, await sb(`esteira_cr_experimentos?select=*${st ? '&status=eq.' + q(st) : ''}${of ? '&oferta_id=eq.' + q(of) : ''}&order=em.desc&limit=200`)); }
  if (p === '/api/cr/trafego/experimentos' && m === 'POST') {
    const b = await body();
    if (!b.acao || !b.alvoId) fail(400, 'Diga a ação e o alvo (campanha/conjunto/anúncio).');
    let base = b.base || null;
    if (!base) { try { const lc = await lerCampanhas(sb, { dias: 7 }); const l = lc.linhas.find((x) => x.adset_id === b.alvoId || x.campaign_id === b.alvoId); if (l) base = { d7: l.d7, d3: l.d3, ontem: l.ontem, verbaDia: l.verbaDia, status: l.status }; } catch {} }
    const [r] = await sb('esteira_cr_experimentos', { method: 'POST', prefer: 'return=representation', body: { autor: user.id, oferta_id: b.ofertaId || null, alvo_tipo: b.alvoTipo || 'conjunto', alvo_id: String(b.alvoId), alvo_nome: b.alvoNome || null, acao: b.acao, de: b.de != null ? String(b.de) : null, para: b.para != null ? String(b.para) : null, hipotese: b.hipotese || null, esperar: b.esperar || null, reler_em: b.relerEm || diasAtras(-3), base, status: 'aberto' } });
    await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'trafego', resumo: `${user.id}: ${b.acao} ${b.alvoNome || b.alvoId}${b.de != null ? ` ${b.de} → ${b.para}` : ''}`, detalhe: r } });
    return json(201, r);
  }
  mm = p.match(/^\/api\/cr\/trafego\/experimentos\/(\d+)$/);
  if (mm && m === 'PATCH') {
    const b = await body();
    const patch = { ...(b.resultado != null ? { resultado: b.resultado, resultado_em: agora(), status: 'lido' } : {}), ...(b.acerto != null ? { acerto: !!b.acerto } : {}), ...(b.status ? { status: b.status } : {}), ...(b.relerEm ? { reler_em: b.relerEm } : {}) };
    const [r] = await sb(`esteira_cr_experimentos?id=eq.${mm[1]}`, { method: 'PATCH', body: patch, prefer: 'return=representation' });
    if (!r) fail(404, 'Experimento não encontrado.');
    if (b.resultado != null) await sb('esteira_cr_aprendizados', { method: 'POST', body: { oferta_id: r.oferta_id, tipo: 'nota', autor: user.id, texto: `Experimento #${r.id} (${r.acao} ${r.alvo_nome || r.alvo_id}${r.de != null ? ` ${r.de}→${r.para}` : ''}): ${b.resultado}${b.acerto != null ? (b.acerto ? ' · hipótese confirmada' : ' · hipótese refutada') : ''}`.slice(0, 900) } });
    return json(200, r);
  }
  // ---- Push (PWA): chave pública, inscrição do aparelho, envio; briefings do Maestro
  if (p === '/api/cr/push/chave' && m === 'GET') return json(200, { publicKey: (await chavesVapid(ctx)).publicKey });
  if (p === '/api/cr/push/inscrever' && m === 'POST') {
    const b = await body();
    if (!b.subscription?.endpoint) fail(400, 'Inscrição inválida.');
    return json(200, { ok: true, aparelhos: await inscrever(ctx, { usuario: user.id, subscription: b.subscription, aparelho: b.aparelho }) });
  }
  if (p === '/api/cr/push/inscrever' && m === 'DELETE') { const b = await body().catch(() => ({})); return json(200, { ok: true, aparelhos: await desinscrever(ctx, b.endpoint) }); }
  if (p === '/api/cr/push/aparelhos' && m === 'GET') return json(200, (await inscricoesPush(ctx)).map((i) => ({ usuario: i.usuario, aparelho: i.aparelho, em: i.em, meu: i.usuario === user.id })));
  if (p === '/api/cr/push/testar' && m === 'POST') return json(200, await enviarPush(ctx, { titulo: 'Criativos · teste', texto: `Notificações ativas neste aparelho (${user.nome || user.id}).`, para: user.id, tag: 'teste' }));
  if (p === '/api/cr/maestro/briefing' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor (ou a chave do Maestro).');
    const b = await body();
    const texto = String(b.texto || '').trim(); if (!texto) fail(400, 'Sem texto.');
    await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'briefing', resumo: texto.slice(0, 200), detalhe: { texto, autor: user.id, titulo: b.titulo || null } } });
    const push = b.push === false ? null : await enviarPush(ctx, { titulo: b.titulo || 'Maestro · briefing do dia', texto, url: '/criativos/#maestro', tag: 'briefing' });
    return json(201, { ok: true, push });
  }
  if (p === '/api/cr/maestro/briefings' && m === 'GET') return json(200, (await sb('esteira_cr_log?tipo=eq.briefing&select=em,detalhe&order=em.desc&limit=30')).map((r) => ({ em: r.em, titulo: r.detalhe?.titulo || null, texto: r.detalhe?.texto || '', autor: r.detalhe?.autor || null })));
  if (p === '/api/cr/push/enviar' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body();
    return json(200, await enviarPush(ctx, { titulo: b.titulo || 'Criativos', texto: b.texto || '', url: b.url, tag: b.tag, para: b.para || null }));
  }
  // ---- Maestro: estado consolidado da operação numa chamada (painel, esteira, alertas, uso, regras, decisões)
  if (p === '/api/cr/maestro/estado' && m === 'GET') {
    const tudo = await carregarTudo(sb);
    const pn = await painel(sb, tudo);
    const cfg = await getConfig();
    const cr = tudo.criativos;
    const porStatus = {}; for (const c of cr) porStatus[c.status] = (porStatus[c.status] || 0) + 1;
    const esteira = {};
    for (const o of tudo.ofertas) {
      const cs = cr.filter((c) => c.ofertaId === o.id);
      const n = (st) => cs.filter((c) => c.status === st).length;
      esteira[o.id] = { fila: n('fila'), escrevendo: n('briefing'), revisao: n('revisao'), aprovado: n('aprovado'), semProjeto: cs.filter((c) => c.status === 'aprovado' && !c.projetoEm).length, editando: cs.filter((c) => c.status === 'producao' && !c.entrega).length, prontosParaSubir: cs.filter((c) => c.status === 'producao' && c.entrega).length, noAr: n('no_ar'), meio: n('meio'), vencedor: n('vencedor'), fadiga: n('fadiga') };
    }
    const log = await sb('esteira_cr_log?tipo=in.(veredito,arvore,analista,cron,copy,criacao,sync,lastlink)&select=em,tipo,resumo&order=em.desc&limit=25');
    const vereditos = (await sb('esteira_cr_aprendizados?tipo=eq.veredito&select=oferta_id,criativo_id,texto,criado_em&order=criado_em.desc&limit=40')).map((r) => ({ em: r.criado_em, oferta: r.oferta_id, criativo: r.criativo_id, texto: r.texto }));
    const decisoes = await sb('esteira_cr_aprendizados?tipo=eq.decisao&select=id,oferta_id,texto,autor,criado_em&order=criado_em.desc&limit=30');
    const analista = await sb('esteira_cr_aprendizados?autor=eq.analista&select=oferta_id,texto,criado_em&order=criado_em.desc&limit=8');
    const uso = await usoHoje(sb);
    const [apiErro] = await sb('esteira_config?chave=eq.cr_api_erro&select=valor');
    const alertas = [];
    if (apiErro?.valor?.msg) alertas.push({ tipo: apiErro.valor.teto ? 'teto' : 'api', msg: apiErro.valor.msg });
    const dias = (iso) => iso ? Math.round((Date.now() - new Date(iso).getTime()) / 864e5) : null;
    for (const c of cr) {
      if (c.status === 'producao' && c.entrega && dias(c.entrega.em) >= 2) alertas.push({ tipo: 'nao_subiu', msg: `${c.id} entregue há ${dias(c.entrega.em)} dias e não apareceu no Meta`, criativo: c.id });
      if (c.status === 'revisao' && dias(c.statusEm) >= 2) alertas.push({ tipo: 'revisao_parada', msg: `${c.id} em Revisão há ${dias(c.statusEm)} dias`, criativo: c.id });
      if (c.status === 'aprovado' && c.projetoEm && dias(c.projetoEm) >= 5) alertas.push({ tipo: 'editor_parado', msg: `${c.id} com projeto pronto há ${dias(c.projetoEm)} dias sem o Editor pegar`, criativo: c.id });
      if (['vencedor', 'fadiga'].includes(c.status) && c.d7 && c.d7.gasto > 300 && (c.d7.roas ?? 0) < (tudo.regras.roasMorre || 1)) alertas.push({ tipo: 'queimando', msg: `${c.id} (${c.status}) gastou R$ ${Math.round(c.d7.gasto)} em 7d com ROAS ${c.d7.roas}`, criativo: c.id });
    }
    // Cota mensal: do dia 1 ao 5, propõe o degrau do mês com base no mês anterior; o gestor aplica (POST /cota/aplicar).
    try {
      const diaMes = Number(diaISO().slice(8, 10));
      if (diaMes <= 5) {
        const mesAnt = new Date(Date.UTC(Number(diaISO().slice(0, 4)), Number(diaISO().slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
        for (const c of await cotaMensal(sb, cfg, { mes: mesAnt })) {
          if (c.proposta !== c.cota && !(c.historico || []).some((h) => h.mes === diaISO().slice(0, 7))) alertas.push({ tipo: 'cota', msg: `${c.ofertaId}: cota ${c.cota} → ${c.proposta} (${mesAnt}: ${c.motivo}). Aplicar: POST /api/cr/cota/aplicar`, ofertaId: c.ofertaId, de: c.cota, para: c.proposta });
        }
      }
    } catch (e) { console.error('cota', e.message); }
    for (const o of pn.porOferta) if (o.gasto7 > 500 && o.roas7 !== null && o.roas7 < (tudo.regras.roasSegue || 1.4)) alertas.push({ tipo: 'oferta_abaixo', msg: `${o.id}: ROAS 7d ${o.roas7} com R$ ${Math.round(o.gasto7)} gastos`, oferta: o.id });
    if (dias(cfg.cr_ultimo_sync?.em) >= 1) alertas.push({ tipo: 'sync', msg: `última sync da Meta há ${dias(cfg.cr_ultimo_sync?.em)} dia(s)` });
    if (pn.lucro && pn.lucro.ontem.lucro < pn.lucro.metaDia) alertas.push({ tipo: 'lucro', msg: `lucro de ontem R$ ${pn.lucro.ontem.lucro} (meta R$ ${pn.lucro.metaDia}; média 7d R$ ${pn.lucro.media7})` });
    const expAbertos = await sb(`esteira_cr_experimentos?status=eq.aberto&reler_em=lte.${diaISO()}&select=id,acao,alvo_nome,reler_em`).catch(() => []);
    for (const e of expAbertos) alertas.push({ tipo: 'experimento', msg: `experimento #${e.id} (${e.acao} ${e.alvo_nome || ''}) vence a leitura em ${e.reler_em}`, experimento: e.id });
    return json(200, {
      agora: agora(), painel: pn, esteira, porStatus, regras: tudo.regras, mixPorRoas: tudo.regras.mixPorRoas || null,
      ofertas: tudo.ofertas.map((o) => ({ id: o.id, nome: o.nome, estado: o.estado, metaSemanal: o.metaSemanal, temPesquisa: o.temPesquisa, notas: o.notas || null })),
      levas: tudo.levas.filter((l) => l.status !== 'encerrada').map((l) => ({ id: l.id, ofertaId: l.ofertaId, status: l.status, codigo: l.codigo, hipotese: l.hipotese })),
      vencedores: cr.filter((c) => ['vencedor', 'fadiga', 'meio'].includes(c.status)).map((c) => ({ id: c.id, oferta: c.ofertaId, status: c.status, total: c.total, d7: c.d7, variavel: c.variavel, pai: c.paiId })),
      vereditosRecentes: vereditos, analistaRecente: analista, decisoes, alertas, uso: { ...uso, teto: Number(cfg.tetoDiarioUSD ?? 5) }, log,
      config: { modelo: cfg.modelo, modeloBarato: cfg.modeloBarato, modeloCopy: cfg.modeloCopy || null, criacaoAdiantada: cfg.criacaoAdiantada, tetoDiarioUSD: cfg.tetoDiarioUSD, ultimoSync: cfg.cr_ultimo_sync, ultimoVeredito: cfg.cr_ultimo_veredito, ultimoCopy: cfg.cr_ultimo_copy },
    });
  }
  if (p === '/api/cr/uso' && m === 'GET') {
    const cfg = await getConfig();
    const ini30 = new Date(Date.now() - 30 * 864e5).toISOString();
    const rows = await sbAll(sb, `esteira_cr_log?tipo=eq.uso&em=gte.${ini30}&select=em,detalhe`);
    const hojeIni = new Date(new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10) + 'T03:00:00Z').getTime();
    const ini7 = Date.now() - 7 * 864e5;
    const soma = (filtro) => { const por = {}; let total = 0, n = 0; for (const r of rows) { if (!filtro(new Date(r.em).getTime())) continue; const d = r.detalhe || {}; total += Number(d.custo || 0); n++; por[d.agente || '?'] = Math.round(((por[d.agente || '?'] || 0) + Number(d.custo || 0)) * 100) / 100; } return { total: Math.round(total * 100) / 100, chamadas: n, por }; };
    const porDia = {}; for (const r of rows) { const d = new Date(new Date(r.em).getTime() - 3 * 3600e3).toISOString().slice(0, 10); porDia[d] = Math.round(((porDia[d] || 0) + Number(r.detalhe?.custo || 0)) * 100) / 100; }
    return json(200, { teto: Number(cfg.tetoDiarioUSD ?? 5), hoje: soma((t) => t >= hojeIni), d7: soma((t) => t >= ini7), d30: soma(() => true), porDia, precos: { ...PRECOS_PADRAO, ...(cfg.precos || {}) }, estimado: true });
  }
  if (p === '/api/cr/agentes' && m === 'GET') {
    const tudo = await carregarTudo(sb);
    const cfg = await ctx.getConfig();
    const log = await sb('esteira_cr_log?select=em,tipo,resumo&order=em.desc&limit=40');
    const ult = (tipo) => log.find((l) => l.tipo === tipo) || null;
    const escrevendo = tudo.criativos.filter((c) => c.status === 'briefing' && (c.historico || []).some((h) => h.por === 'copy')).map((c) => ({ id: c.id, ofertaId: c.ofertaId, variavel: c.variavel, paiId: c.paiId, hipotese: c.hipotese, desde: c.statusEm }));
    const hojeIni = new Date(); hojeIni.setUTCHours(3, 0, 0, 0); if (hojeIni > new Date()) hojeIni.setUTCDate(hojeIni.getUTCDate() - 1); // 00:00 de Brasília
    const escritosHoje = tudo.criativos.filter((c) => (c.historico || []).some((h) => h.por === 'revisor' && h.em >= hojeIni.toISOString()));
    const recentes = tudo.criativos.filter((c) => ['revisao', 'aprovado', 'producao'].includes(c.status)).sort((a, b) => (b.statusEm || '').localeCompare(a.statusEm || '')).slice(0, 12).map((c) => ({ id: c.id, ofertaId: c.ofertaId, status: c.status, score: c.score, variavel: c.variavel, paiId: c.paiId, hook: (c.hook || '').slice(0, 120), em: c.statusEm }));
    const semProjeto = tudo.criativos.filter((c) => c.status === 'aprovado' && !c.projeto).map((c) => c.id);
    const agora_ = Date.now(), min = (iso) => iso ? Math.round((agora_ - new Date(iso).getTime()) / 60000) : null;
    const prox = (minuto, horas) => { const d = new Date(); d.setUTCSeconds(0, 0); const h = d.getUTCHours(); let alvo = new Date(d); alvo.setUTCMinutes(minuto); if (alvo <= d) alvo.setUTCHours(h + 1); if (horas) while (!horas.includes(alvo.getUTCHours())) alvo.setUTCHours(alvo.getUTCHours() + 1); return alvo.toISOString(); };
    const horasCopy = [...Array(15).keys()].map((i) => 9 + i).concat([0, 1]);
    return json(200, {
      agora: agora(),
      agentes: [
        { id: 'sync', nome: 'Sync Meta', fazendo: null, ultima: cfg.cr_ultimo_sync || ult('sync'), proxima: '06:10', ativo: min(ult('sync')?.em) !== null && min(ult('sync')?.em) < 3 },
        { id: 'lastlink', nome: 'Vendas Lastlink', ultima: ult('lastlink'), proxima: prox(40), ativo: false },
        { id: 'veredito', nome: 'Veredito', ultima: cfg.cr_ultimo_veredito || ult('veredito'), proxima: '06:10', ativo: false },
        { id: 'analista', nome: 'Analista', ultima: ult('analista'), proxima: '06:10 (após o veredito)', ativo: min(ult('analista')?.em) !== null && min(ult('analista')?.em) < 1 },
        { id: 'copy', nome: 'Diretor de Copy + Revisor', fazendo: escrevendo, fila: tudo.criativos.filter((c) => c.status === 'fila').length, ultima: cfg.cr_ultimo_copy || ult('copy'), proxima: tudo.criativos.some((c) => c.status === 'fila') ? 'contínuo (enquanto houver fila)' : prox(25, horasCopy), ativo: escrevendo.length > 0 || !!(cfg.cr_copy_lock?.em && Date.now() - new Date(cfg.cr_copy_lock.em).getTime() < 12 * 60e3) },
        { id: 'criacao', nome: 'Diretor de Criação', fila: semProjeto.length, fazendo: semProjeto.slice(0, 5), ultima: ult('criacao'), proxima: 'ao aprovar / :25', ativo: semProjeto.length > 0 && min(ult('criacao')?.em) !== null && min(ult('criacao')?.em) < 3 },
        { id: 'editor', nome: 'Editor (oficina)', fila: tudo.criativos.filter((c) => c.status === 'aprovado' && c.projeto).length, fazendo: tudo.criativos.filter((c) => c.status === 'producao' && !c.entrega).map((c) => ({ id: c.id, desde: c.statusEm })), prontos: tudo.criativos.filter((c) => c.status === 'producao' && c.entrega).length, ultima: ult('entrega'), proxima: 'manual', ativo: tudo.criativos.some((c) => c.status === 'producao' && !c.entrega) },
      ],
      porStatus: Object.fromEntries(['fila', 'briefing', 'revisao', 'aprovado', 'producao'].map((st) => [st, tudo.criativos.filter((c) => c.status === st).length])),
      hoje: { escritos: escritosHoje.length, notaMedia: escritosHoje.length ? Math.round(escritosHoje.reduce((a, c) => a + (c.score || 0), 0) / escritosHoje.length * 10) / 10 : null, aprovados: tudo.criativos.filter((c) => (c.historico || []).some((h) => h.para === 'aprovado' && h.em >= hojeIni.toISOString())).length },
      recentes,
      log: log.slice(0, 20),
    });
  }
  // ---- esteira ao vivo (kanban leve): só os cards em movimento + quem está mexendo neles
  if (p === '/api/cr/aovivo' && m === 'GET') {
    const lim = new Date(Date.now() - 48 * 3600e3).toISOString();
    const rows = await sbAll(sb, `esteira_cr_criativos?select=id,oferta_id,pai_id,tipo,formato,status,status_em,score,variavel,hipotese,hook,projeto_em,historico,entrega&or=(status.in.(fila,briefing,revisao,aprovado,producao),and(status.eq.no_ar,status_em.gte.${lim}))&order=status_em.desc`);
    const log = await sb('esteira_cr_log?select=em,tipo,resumo&order=em.desc&limit=12');
    const cards = rows.map((r) => {
      const h = (r.historico || []).slice(-1)[0] || {};
      // 'entregue' é um status virtual só do kanban: produção com arquivo entregue pelo Editor, esperando subir no Meta.
      const status = r.status === 'producao' && r.entrega ? 'entregue' : r.status;
      return { id: r.id, ofertaId: r.oferta_id, paiId: r.pai_id, tipo: r.tipo, formato: r.formato, status, em: status === 'entregue' ? (r.entrega.em || r.status_em) : r.status_em, arquivos: status === 'entregue' ? (r.entrega.arquivos || []).map((a) => typeof a === 'string' ? a : a.nome || a.arquivo || '').filter(Boolean).slice(0, 3) : undefined, score: r.score, variavel: r.variavel, hipotese: r.hipotese, hook: (r.hook || '').slice(0, 90), por: h.por || null, nota: (h.nota || '').slice(0, 120), temProjeto: !!r.projeto_em };
    });
    const minAgo = (iso) => iso ? (Date.now() - new Date(iso).getTime()) / 60000 : 1e9;
    const copyAtivo = cards.some((c) => c.status === 'briefing' && c.por === 'copy');
    const criacaoPend = cards.filter((c) => c.status === 'aprovado' && !c.temProjeto).length;
    const ultCriacao = log.find((l) => l.tipo === 'criacao');
    const [apiErro] = await sb('esteira_config?chave=eq.cr_api_erro&select=valor');
    return json(200, {
      agora: agora(), apiErro: apiErro?.valor?.msg ? apiErro.valor : null,
      colunas: [
        { id: 'fila', nome: 'Fila', agente: 'esperando o Copy', ativo: false },
        { id: 'briefing', nome: 'Escrevendo', agente: 'Diretor de Copy + Revisor', ativo: copyAtivo },
        { id: 'revisao', nome: 'Revisão', agente: 'você', ativo: false },
        { id: 'aprovado', nome: 'Aprovado', agente: 'Diretor de Criação monta o projeto', ativo: criacaoPend > 0 && minAgo(ultCriacao?.em) < 5 || criacaoPend > 0 },
        { id: 'producao', nome: 'Editando', agente: 'Editor (oficina)', ativo: cards.some((c) => c.status === 'producao') },
        { id: 'entregue', nome: 'Pronto pra subir', agente: 'você · sobe no Meta com o nome do card', ativo: false },
        { id: 'no_ar', nome: 'No ar (48 h)', agente: 'veredito em 72 h', ativo: false },
      ],
      cards, log,
    });
  }

  // ---- aprovar em lote (por pai, leva, oferta e nota mínima)
  if (p === '/api/cr/criativos/aprovar-lote' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body().catch(() => ({}));
    const minScore = Number(b.minScore ?? 6);
    const tudo = await carregarTudo(sb);
    const alvo = tudo.criativos.filter((c) => c.status === 'revisao' && (c.score ?? 0) >= minScore && (!b.paiId || c.paiId === b.paiId) && (!b.levaId || c.levaId === b.levaId) && (!b.ofertaId || c.ofertaId === b.ofertaId) && (!b.variavel || c.variavel === b.variavel) && (!b.ids?.length || b.ids.includes(c.id)));
    const ids = [];
    for (const c of alvo) {
      const [row] = await sb(`esteira_cr_criativos?id=eq.${q(c.id)}&select=*`);
      await mudarStatus(sb, q, row, 'aprovado', user.id, b.nota || `aprovado em lote (nota ≥ ${minScore})`);
      ids.push(c.id);
    }
    if (ids.length) fetch(`${origem}/cr-criacao-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr(), 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
    return json(200, { aprovados: ids.length, ids });
  }

  // ---- árvore retroativa de um vencedor e limpeza de cards gerados
  mm = p.match(/^\/api\/cr\/criativos\/([^/]+)\/arvore$/);
  if (mm && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const tudo = await carregarTudo(sb);
    const c = tudo.criativos.find((x) => x.id === mm[1]); if (!c) fail(404, 'Criativo não encontrado.');
    const [row] = await sb(`esteira_cr_criativos?id=eq.${q(c.id)}&select=*`);
    const b = await body().catch(() => ({}));
    const custom = b && (b.hookVisual != null || b.hookFalado != null || b.body != null) ? { hookVisual: b.hookVisual ?? 0, hookFalado: b.hookFalado ?? 0, body: b.body ?? 0 } : null;
    const nv = await abrirArvore(sb, row, c.total.roas ?? 0, tudo.regras, user.id, custom, c.total);
    if (nv.motivo) fail(400, nv.motivo + ' (passe quantidades manuais para forçar).');
    await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'arvore', resumo: `${c.id}: árvore ${nv.nome} (ROAS ${c.total.roas}) — ${nv.abertos} filhos na fila`, detalhe: nv } });
    return json(200, { criativo: c.id, nivel: nv.nome, roas: c.total.roas, abertos: nv.abertos });
  }
  if (p === '/api/cr/criativos/limpar' && m === 'POST') {
    // Apaga cards gerados por agentes (sem anúncio no ar): { ofertaId?, status?: [...], criadoPor?: [...] }. Nunca apaga card com métrica ou venda.
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body().catch(() => ({}));
    const status = b.status?.length ? b.status : ['fila', 'briefing', 'revisao', 'aprovado'];
    const porQuem = b.criadoPor?.length ? b.criadoPor : ['analista', 'veredito', 'copy', 'criacao'];
    const tudo = await carregarTudo(sb);
    // Com { ids: [...] } apaga SÓ esses (ainda sem gasto/venda). Sem ids, vale o filtro por status/autor.
    // (30/11: a rota ignorava ids e apagou 186 cards quando o pedido era 118 — nunca mais.)
    const soIds = Array.isArray(b.ids) && b.ids.length ? new Set(b.ids) : null;
    const alvo = tudo.criativos.filter((c) => (soIds ? soIds.has(c.id) : status.includes(c.status) && porQuem.includes(c.criadoPor)) && (!b.ofertaId || c.ofertaId === b.ofertaId) && c.total.gasto === 0 && c.total.vendas === 0 && !RODANDO.includes(c.status));
    if (soIds && alvo.length !== soIds.size) { const faltam = [...soIds].filter((id) => !alvo.some((c) => c.id === id)); if (!b.ignorarFaltantes) fail(400, `${faltam.length} id(s) não podem ser apagados (não existem, têm gasto/venda ou estão rodando): ${faltam.slice(0, 5).join(', ')}. Mande ignorarFaltantes:true para apagar só os demais.`); }
    for (const c of alvo) {
      await sb(`esteira_cr_aprendizados?criativo_id=eq.${q(c.id)}`, { method: 'DELETE' });
      await sb(`esteira_cr_criativos?id=eq.${q(c.id)}`, { method: 'DELETE' });
    }
    await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'limpeza', resumo: `${alvo.length} cards gerados apagados${b.ofertaId ? ' (' + b.ofertaId + ')' : ''}`, detalhe: alvo.map((c) => c.id) } });
    return json(200, { apagados: alvo.length, ids: alvo.map((c) => c.id) });
  }

  // ---- "Por que esta leva?": a cadeia vencedores → veredito → hipóteses → cards, legível
  mm = p.match(/^\/api\/cr\/levas\/([\w-]+)\/porque$/);
  if (mm && m === 'GET') {
    const tudo = await carregarTudo(sb);
    const leva = tudo.levas.find((l) => l.id === mm[1]); if (!leva) fail(404, 'Leva não encontrada.');
    const o = tudo.ofertas.find((x) => x.id === leva.ofertaId);
    const cs = tudo.criativos.filter((c) => c.ofertaId === o.id);
    const byId = Object.fromEntries(cs.map((c) => [c.id, c]));
    const apr = await sb(`esteira_cr_aprendizados?oferta_id=eq.${q(o.id)}&criado_em=lte.${q(leva.criadoEm)}&autor=in.(analista,veredito)&select=tipo,autor,texto,criativo_id,criado_em&order=criado_em.desc&limit=40`);
    const resumo = (c) => ({ id: c.id, status: c.status, roas7: c.d7.roas, vendas7: c.d7.vendas, roas: c.total.roas, vendas: c.total.vendas, hook: c.hook, angulo: c.angulo, formato: c.formato, temCopy: !!(c.copy && c.copy.length > 20) });
    return json(200, {
      leva: { id: leva.id, numero: leva.numero, status: leva.status, planejada: leva.planejada, hipotese: leva.hipotese, criadoEm: leva.criadoEm },
      oferta: { id: o.id, nome: o.nome, estado: o.estado, mix: o.mix },
      vencedores: cs.filter((c) => c.status === 'vencedor').sort((a, b) => b.d7.receita - a.d7.receita).map(resumo),
      fadiga: cs.filter((c) => ['fadiga', 'meio'].includes(c.status) && c.d7.gasto > 0).sort((a, b) => b.d7.gasto - a.d7.gasto).map(resumo),
      veredito: leva.veredito || apr.find((a) => a.autor === 'analista' && a.tipo === 'veredito')?.texto || null,
      hipoteses: leva.hipoteses?.length ? leva.hipoteses : apr.filter((a) => a.autor === 'analista' && a.tipo === 'hipotese').slice(0, 3).map((a) => ({ titulo: a.texto.split(' — ')[0], porque: a.texto.split(' — ').slice(1).join(' — ') })),
      mudancasDoMotor: apr.filter((a) => a.autor === 'veredito').slice(0, 12).map((a) => ({ criativo: a.criativo_id, em: a.criado_em.slice(0, 10), texto: a.texto })),
      cards: cs.filter((c) => c.levaId === leva.id).sort((a, b) => a.id.localeCompare(b.id)).map((c) => ({ id: c.id, tipo: c.tipo, status: c.status, score: c.score, formato: c.formato, variavel: c.variavel, hipotese: c.hipotese, muda: c.muda || ((c.copy || '').includes('POR QUE:') ? c.copy.split('POR QUE:').pop().trim().slice(0, 400) : null), hook: c.hook, angulo: c.angulo, pai: c.paiId ? (byId[c.paiId] ? resumo(byId[c.paiId]) : { id: c.paiId }) : null })),
    });
  }

  // ---- guia de copy: situação por oferta e teste sem gravar
  if (p === '/api/cr/guia' && m === 'GET') {
    if (!admin) fail(403, 'Só o gestor.');
    const [g, ofs, cfg] = await Promise.all([carregarGuias(ctx), sb('esteira_cr_ofertas?select=*&order=nome.asc'), getConfig()]);
    return json(200, { versao: g.versao, texto: g.texto, idGuia: ID_GUIA, aprovarSozinho: cfg.aprovarSozinho !== false, pausados: await agentesPausados(getConfig), modelo: cfg.modeloCopy || cfg.modelo, modeloRevisor: cfg.modeloRevisor || cfg.modelo, teste: cfg.cr_copy_teste || null,
      ofertas: ofs.map((r) => { const o = { ...ofertaApp(r), pesquisaBruta: r.pesquisa || null }; return { id: o.id, nome: o.nome, estado: o.estado, idKit: idKit(o.id), kit: kitDe(g, o.id), falta: faltaPara(g, o) }; }) });
  }
  if (p === '/api/cr/guia/teste' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body();
    if (!b.ofertaId) fail(400, 'Escolha a oferta.');
    await setConfig('cr_copy_teste', { em: agora(), ofertaId: b.ofertaId, estado: 'escrevendo' });
    const r = await fetch(`${origem}/cr-copy-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr(), 'content-type': 'application/json' }, body: JSON.stringify({ teste: { ofertaId: String(b.ofertaId), tipo: ['zero', 'variacao', 'modelagem'].includes(b.tipo) ? b.tipo : 'zero', formato: b.formato || 'VID', pedido: String(b.pedido || '').slice(0, 1500), paiId: b.paiId || null, variavel: b.variavel || null } }) });
    if (r.status !== 202 && !r.ok) { await setConfig('cr_copy_teste', { em: agora(), estado: 'erro', erro: `não iniciou (${r.status})` }); fail(502, `Não consegui iniciar o teste (${r.status}).`); }
    return json(202, { ok: true });
  }

  // ---- biblioteca de copy (fichas do REPERTORIO) e pesquisa das ofertas
  if (p === '/api/cr/biblioteca' && m === 'GET') {
    const rows = await sbAll(sb, 'esteira_cr_biblioteca?select=id,categoria,titulo,fonte,peso,consulte_quando,drive_id,atualizado_em&order=categoria.asc,id.asc');
    return json(200, { fichas: rows, situacoes: SITUACOES });
  }
  if (p === '/api/cr/biblioteca/importar' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body().catch(() => ({}));
    const r = await importarBiblioteca({ sb }, b.ids);
    await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'biblioteca', resumo: `${r.importadas.length} fichas importadas do Drive${r.erros.length ? ', ' + r.erros.length + ' erros' : ''}`, detalhe: r } });
    return json(200, r);
  }
  mm = p.match(/^\/api\/cr\/biblioteca\/([\w.-]+)$/);
  if (mm && m === 'GET') {
    const [f] = await sb(`esteira_cr_biblioteca?id=eq.${q(mm[1])}&select=*`);
    if (!f) fail(404, 'Ficha não encontrada.');
    return json(200, f);
  }
  if (mm && m === 'PUT') {
    // Ficha escrita à mão (ou colada pelo Chat 2): o id vira "categoria--nome".
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body();
    if (!String(b.texto || '').trim()) fail(400, 'Ficha precisa de texto.');
    const id = mm[1].toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const row = { id, categoria: b.categoria || id.split('--')[0], titulo: b.titulo || id, fonte: b.fonte || null, peso: b.peso || 'complementar', consulte_quando: b.consulteQuando || null, texto: b.texto, atualizado_em: agora() };
    await sb('esteira_cr_biblioteca?on_conflict=id', { method: 'POST', prefer: 'resolution=merge-duplicates', body: row });
    return json(200, row);
  }
  if (mm && m === 'DELETE') {
    if (!admin) fail(403, 'Só o gestor.');
    await sb(`esteira_cr_biblioteca?id=eq.${q(mm[1])}`, { method: 'DELETE' });
    return json(200, { ok: true });
  }
  mm = p.match(/^\/api\/cr\/ofertas\/([A-Z0-9]+)\/pesquisa$/);
  if (mm && m === 'GET') {
    const [o] = await sb(`esteira_cr_ofertas?id=eq.${q(mm[1])}&select=id,pesquisa,pesquisa_resumo,pesquisa_drive`);
    if (!o) fail(404, 'Oferta não encontrada.');
    return json(200, { id: o.id, resumo: o.pesquisa_resumo, bruto: o.pesquisa, driveIds: o.pesquisa_drive || [], sugeridos: PESQUISA_DRIVE[o.id] || [] });
  }
  if (mm && m === 'POST') {
    // Importa a pesquisa da oferta: do Drive (driveIds, ou os já cadastrados, ou os sugeridos) ou texto colado; e resume em 6 camadas.
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body().catch(() => ({}));
    const [o] = await sb(`esteira_cr_ofertas?id=eq.${q(mm[1])}&select=*`);
    if (!o) fail(404, 'Oferta não encontrada.');
    // Roda em segundo plano (download do Drive + resumo pela IA passam dos 26 s). Resultado em "Ver log" e em GET /ofertas/:id/pesquisa.
    const r = await fetch(`${origem}/cr-pesquisa-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr(), 'content-type': 'application/json' }, body: JSON.stringify({ ofertaId: o.id, driveIds: b.driveIds, texto: b.texto }) });
    if (!r.ok && r.status !== 202) fail(502, `Não consegui disparar a importação (${r.status}).`);
    return json(202, { segundoPlano: true, aviso: 'Importando e resumindo a pesquisa (até 2 min); veja em Ver log.' });
  }

  // ---- vendas da Lastlink pela API (cobre front, bumps e upsells; o webhook fica como tempo real)
  if (p === '/api/cr/vendas/sync' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body().catch(() => ({}));
    const desde = b.desde || diasAtras(1), ate = b.ate || diaISO();
    const dias = Math.round((new Date(ate) - new Date(desde)) / 864e5);
    if (dias > 20) {
      const r = await fetch(`${origem}/cr-lastlink-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr(), 'content-type': 'application/json' }, body: JSON.stringify({ desde, ate }) });
      if (!r.ok && r.status !== 202) fail(502, `Não consegui disparar (${r.status}).`);
      return json(202, { segundoPlano: true, desde, ate, aviso: 'Puxando o histórico da Lastlink em segundo plano; veja em Ver log.' });
    }
    return json(200, await syncLastlink({ sb, q, env }, { desde, ate }));
  }

  // ---- vendas em dobro (planilha importada + API + webhook): GET mostra, POST { aplicar, esperado } marca, POST { desfazer } volta
  if (p === '/api/cr/vendas/duplicadas' && (m === 'GET' || m === 'POST')) {
    if (!admin) fail(403, 'Só o gestor.');
    const b = m === 'POST' ? await body().catch(() => ({})) : {};
    if (b.desfazer) {
      let n = 0;
      for (const o of ['importacao', 'webhook']) n += (await sb(`esteira_cr_vendas?origem=eq.${o}_dup`, { method: 'PATCH', body: { is_test: false, origem: o }, prefer: 'return=representation' }))?.length || 0;
      await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'vendas', resumo: `${user.id}: ${n} vendas desmarcadas como duplicadas` } });
      return json(200, { desfeitas: n });
    }
    const vendas = await sbAll(sb, 'esteira_cr_vendas?select=id,criativo_id,utm_content,valor,pago_em,reembolso,is_test,origem&order=id.asc');
    const pares = acharDuplicadas(vendas), rel = relatorio(vendas, pares);
    if (m === 'GET') return json(200, { ...rel, pares: new URL(req_url(ctx)).searchParams.get('lista') ? pares : undefined });
    if (!b.aplicar) fail(400, 'Mande { aplicar: true, esperado: N } ou { desfazer: true }.');
    if (Number(b.esperado) !== pares.length) fail(409, `Esperado ${b.esperado}, mas agora são ${pares.length}. Leia de novo antes de aplicar.`);
    for (const o of ['importacao', 'webhook']) {
      const ids = pares.filter((x) => x.origemSai === o).map((x) => x.sai);
      for (let i = 0; i < ids.length; i += 100) await sb(`esteira_cr_vendas?id=in.(${ids.slice(i, i + 100).map((x) => encodeURIComponent(`"${x}"`)).join(',')})&origem=eq.${o}`, { method: 'PATCH', body: { is_test: true, origem: `${o}_dup` } });
    }
    await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'vendas', resumo: `${user.id}: ${pares.length} vendas marcadas como duplicadas (nada apagado)`, detalhe: rel } });
    return json(200, { ...rel, aplicado: pares.length });
  }

  // ---- Diretor de Criação: projeto de edição, fila do Editor, banco de takes
  // ---- planilha de subida (fila do Subidor): cards entregues pelo Editor esperando subir no Meta, em CSV
  if (p === '/api/cr/prontos.csv' && m === 'GET') {
    const rows = await sbAll(sb, 'esteira_cr_criativos?status=eq.producao&entrega=not.is.null&select=*&order=status_em.asc');
    const ofs = await sb('esteira_cr_ofertas?select=id,pv_url');
    const cols = ['nome_anuncio', 'arquivo', 'drive', 'pasta', 'oferta', 'pai', 'variavel', 'formato', 'texto_primario', 'headline', 'pv_url', 'utm_content', 'entregue_em', 'nota_editor'];
    const cel = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const linhas = rows.map((r) => {
      const e = r.entrega || {}; const nome = r.id.replace(/\s*-\s*/g, '-').replace(/\s+/g, '-');
      const copy = r.copy || ''; const hl = /HEADLINE:/.test(copy) ? copy.split('HEADLINE:')[1].split('\n')[0].trim() : '';
      return [nome, (e.arquivos || []).map((a) => typeof a === 'string' ? a : a.nome || a.arquivo || '').filter(Boolean).join(' | '), (e.drive || []).filter((d) => d.subpasta === 'FINAIS').map((d) => d.link).join(' | ') || r.arquivo_url || '', e.pasta || '', r.oferta_id, r.pai_id || '', r.variavel || '', r.formato || '',
        copy.split('\n\nHEADLINE:')[0].trim(), hl, ofs.find((o) => o.id === r.oferta_id)?.pv_url || '', `${nome}|{{ad.id}}`, e.em || '', String(e.nota || '').slice(0, 200)].map(cel).join(',');
    });
    return new Response('\ufeff' + [cols.join(','), ...linhas].join('\r\n'), { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="subida-${new Date().toISOString().slice(0, 10)}.csv"`, 'cache-control': 'no-store' } });
  }
  if (p === '/api/cr/producao' && m === 'GET') {
    // "Pega os pedidos": cards aprovados (com projeto) e em produção, com o que o Editor precisa.
    const rows = await sbAll(sb, 'esteira_cr_criativos?status=in.(aprovado,producao)&select=*&order=status_em.asc');
    const ofs = await sb('esteira_cr_ofertas?select=id,nome,pasta_drive,pv_url');
    return json(200, rows.map((r) => ({ ...criativoApp(r), oferta: ofs.find((o) => o.id === r.oferta_id) || null })));
  }
  mm = p.match(/^\/api\/cr\/criativos\/([^/]+)\/criacao$/);
  if (mm && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const r = await fetch(`${origem}/cr-criacao-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr(), 'content-type': 'application/json' }, body: JSON.stringify({ ids: [mm[1]] }) });
    if (!r.ok && r.status !== 202) fail(502, `Não consegui disparar (${r.status}).`);
    return json(202, { segundoPlano: true, aviso: 'Diretor de Criação montando o projeto (1–2 min); recarregue a ficha.' });
  }
  if (p === '/api/cr/criacao' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const bc = await body().catch(() => ({}));
    const r = await fetch(`${origem}/cr-criacao-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr(), 'content-type': 'application/json' }, body: JSON.stringify({ forcar: !!bc.forcar, max: Number(bc.max) || 5, ids: Array.isArray(bc.ids) ? bc.ids : undefined }) });
    if (!r.ok && r.status !== 202) fail(502, `Não consegui disparar (${r.status}).`);
    return json(202, { segundoPlano: true, aviso: 'Diretor de Criação rodando nos cards aprovados sem projeto.' });
  }
  mm = p.match(/^\/api\/cr\/criativos\/([^/]+)\/producao$/);
  if (mm && m === 'POST') {
    const [c] = await sb(`esteira_cr_criativos?id=eq.${q(mm[1])}&select=*`);
    if (!c) fail(404, 'Criativo não encontrado.');
    const r = c.status === 'producao' ? c : await mudarStatus(sb, q, c, 'producao', user.id, 'Editor começou');
    // O Editor pegou um: o Diretor de Criação repõe o próximo projeto pronto (até o limite criacaoAdiantada).
    fetch(`${origem}/cr-criacao-bg`, { method: 'POST', headers: { 'x-cr-chave': tokenWebhookCr(), 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
    return json(200, criativoApp(r));
  }
  // Upload de um arquivo da entrega direto pro Drive (sessão resumível): { nome, tipo, tamanho, subpasta: FINAIS|TAKES|HOOK|BODY|AUDIO, leva }
  // Pasta: CRIATIVOS/<OFERTA>/<AAAA-MM-DD>-<leva>/<subpasta>. O cliente faz PUT dos bytes na uploadUrl; a resposta traz id e webViewLink.
  mm = p.match(/^\/api\/cr\/criativos\/([^/]+)\/upload$/);
  if (mm && m === 'POST') {
    const b = await body();
    const [c] = await sb(`esteira_cr_criativos?id=eq.${q(mm[1])}&select=id,oferta_id,leva_id,pai_id,entrega`);
    if (!c) fail(404, 'Criativo não encontrado.');
    const sub = ['FINAIS', 'TAKES', 'HOOK', 'BODY', 'AUDIO'].includes(String(b.subpasta || '').toUpperCase()) ? String(b.subpasta).toUpperCase() : 'FINAIS';
    const leva = String(b.leva || c.entrega?.levaDrive || c.leva_id || c.pai_id || 'avulso').replace(/[\\/]/g, '-').slice(0, 60);
    const dia = (c.entrega?.levaDia) || diaISO();
    const nome = String(b.nome || `${c.id}.mp4`).replace(/[\\/]/g, '-');
    const out = await ctx.driveUploadUrl({ caminho: [c.oferta_id, `${dia}-${leva}`, sub], nome, tipo: b.tipo, tamanho: b.tamanho, origin: ctx.origemReq, props: { criativo: c.id, subpasta: sub } });
    return json(200, { ...out, subpasta: sub, levaPasta: `${dia}-${leva}` });
  }
  mm = p.match(/^\/api\/cr\/criativos\/([^/]+)\/entrega$/);
  if (mm && m === 'POST') {
    // O Editor devolve: arquivos entregues, hooks (codigo_hook → arquivo), takes usados, marcações visuais, rejeitados.
    const b = await body();
    const [c] = await sb(`esteira_cr_criativos?id=eq.${q(mm[1])}&select=*`);
    if (!c) fail(404, 'Criativo não encontrado.');
    const entrega = { em: agora(), por: user.id, pasta: b.pasta || null, drive: b.drive || null, pastaDrive: b.pastaDrive || null, levaDrive: b.leva || null, levaDia: b.levaDia || null, arquivos: b.arquivos || [], hooks: b.hooks || [], takesUsados: b.takesUsados || [], rejeitados: b.rejeitados || [], nota: b.nota || null };
    const patch = { entrega, atualizado_em: agora() };
    if (b.arquivoUrl) patch.arquivo_url = b.arquivoUrl;
    if (b.marcacoes) patch.marcacoes = { ...(c.marcacoes || {}), ...b.marcacoes };
    await sb(`esteira_cr_criativos?id=eq.${q(c.id)}`, { method: 'PATCH', body: patch });
    for (const t of entrega.takesUsados) { const [tk] = await sb(`esteira_cr_takes?id=eq.${q(t)}&select=usado_em`); if (tk) await sb(`esteira_cr_takes?id=eq.${q(t)}`, { method: 'PATCH', body: { usado_em: [...new Set([...(tk.usado_em || []), c.id])], atualizado_em: agora() } }); }
    for (const r of entrega.rejeitados) if (r.take) await sb(`esteira_cr_takes?id=eq.${q(r.take)}`, { method: 'PATCH', body: { rejeitado: true, motivo: String(r.motivo || '').slice(0, 200), atualizado_em: agora() } });
    const [atual] = await sb(`esteira_cr_criativos?id=eq.${q(c.id)}&select=*`);
    const r = ['aprovado', 'producao'].includes(atual.status) ? await mudarStatus(sb, q, atual, 'producao', user.id, `Entregue: ${entrega.arquivos.length} arquivo(s), ${entrega.hooks.length} hook(s)${b.nota ? ' · ' + b.nota : ''}`) : atual;
    await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'entrega', resumo: `${c.id}: ${entrega.arquivos.length} arquivo(s), ${entrega.hooks.length} hook(s)`, detalhe: entrega } });
    return json(200, criativoApp(r));
  }
  if (p === '/api/cr/takes' && m === 'GET') {
    const of = new URL(reqUrl).searchParams.get('oferta');
    const rows = await sbAll(sb, `esteira_cr_takes?select=*${of ? '&oferta_id=eq.' + q(of) : ''}&order=oferta_id.asc,criado_em.asc`);
    return json(200, rows);
  }
  if (p === '/api/cr/takes' && m === 'POST') {
    const b = await body();
    if (!b.ofertaId || !b.arquivo) fail(400, 'Take precisa de ofertaId e arquivo.');
    const row = { id: `${b.ofertaId}/${String(b.arquivo).trim()}`, oferta_id: b.ofertaId, arquivo: String(b.arquivo).trim(), tipo: b.tipo || 'video', ferramenta: b.ferramenta || null, descricao: b.descricao || null, bom_para: b.bomPara || null, usado_em: b.usadoEm || [], prompt: b.prompt || null, prompt_animacao: b.promptAnimacao || null, arquivo_url: b.arquivoUrl || null, rejeitado: !!b.rejeitado, motivo: b.motivo || null, atualizado_em: agora() };
    await sb('esteira_cr_takes?on_conflict=id', { method: 'POST', prefer: 'resolution=merge-duplicates', body: row });
    return json(200, row);
  }
  if (p === '/api/cr/takes/importar' && m === 'POST') {
    // Corpo: { ofertaId, texto } = conteúdo do _TAKES.md da oferta (tabela markdown).
    const b = await body();
    if (!b.ofertaId || !b.texto) fail(400, 'Informe ofertaId e o texto do _TAKES.md.');
    const rows = lerTakesMd(b.ofertaId, String(b.texto));
    if (rows.length) await sb('esteira_cr_takes?on_conflict=id', { method: 'POST', prefer: 'resolution=merge-duplicates', body: rows });
    return json(200, { importados: rows.length, ids: rows.map((r) => r.id) });
  }
  mm = p.match(/^\/api\/cr\/takes\/(.+?)\/gerar$/);
  if (mm && (m === 'POST' || m === 'GET')) {
    if (!admin) fail(403, 'Só o gestor.');
    const [t] = await sb(`esteira_cr_takes?id=eq.${q(decodeURIComponent(mm[1]))}&select=*`);
    if (!t) fail(404, 'Take não encontrado.');
    if (m === 'POST') return json(202, await gerarTake({ sb, q, env }, t));
    return json(200, await conferirTake({ sb, q, env }, t));
  }
  mm = p.match(/^\/api\/cr\/takes\/(.+)$/);
  if (mm && m === 'PATCH') {
    const b = await body();
    const patch = { atualizado_em: agora() };
    for (const [k, col] of Object.entries({ tipo: 'tipo', ferramenta: 'ferramenta', descricao: 'descricao', bomPara: 'bom_para', usadoEm: 'usado_em', prompt: 'prompt', promptAnimacao: 'prompt_animacao', arquivoUrl: 'arquivo_url', rejeitado: 'rejeitado', motivo: 'motivo' })) if (k in b) patch[col] = b[k];
    const [r] = await sb(`esteira_cr_takes?id=eq.${q(decodeURIComponent(mm[1]))}`, { method: 'PATCH', body: patch, prefer: 'return=representation' });
    if (!r) fail(404, 'Take não encontrado.');
    return json(200, r);
  }

  if (p === '/api/cr/log' && m === 'GET') return json(200, await sb('esteira_cr_log?select=*&order=em.desc&limit=100'));

  // Importação da semente: linhas de criativos e de vendas vindas de CSV (o navegador faz o parse).
  if (p === '/api/cr/importar' && m === 'POST') {
    if (!admin) fail(403, 'Só o gestor.');
    const b = await body();
    const ofertas = (await sb('esteira_cr_ofertas?select=*')).map(ofertaApp);
    const res = { ofertas: 0, criativos: 0, vendas: 0, metricas: 0, ignorados: 0 };
    for (const o of b.ofertas || []) {
      if (!o.id) continue;
      await sb('esteira_cr_ofertas?on_conflict=id', { method: 'POST', prefer: 'resolution=merge-duplicates', body: { id: String(o.id).toUpperCase(), nome: o.nome || o.id, familia: o.familia || null, estado: o.estado || 'validacao', prefixos: o.prefixos || [], produtos: o.produtos || [] } });
      res.ofertas++;
    }
    const ofs = (await sb('esteira_cr_ofertas?select=*')).map(ofertaApp);
    for (const c of b.criativos || []) {
      const id = limparNome(c.id); if (!id) { res.ignorados++; continue; }
      const of = ofs.find((o) => o.id === String(c.ofertaId || '').toUpperCase()) || ofertaDoNome(ofs, id);
      if (!of) { res.ignorados++; continue; }
      const status = STATUS.includes(c.status) ? c.status : 'no_ar';
      const row = { id, oferta_id: of.id, tipo: ['modelagem', 'variacao', 'zero'].includes(c.tipo) ? c.tipo : 'modelagem', pai_id: c.paiId || null, formato: c.formato || formatoDoNome(id), angulo: c.angulo || null, hook: c.hook || null, body: c.body || null, status, status_em: c.statusEm || agora(), no_ar_em: c.noArEm || null, aprendizado: c.aprendizado || null, criado_por: 'importacao', historico: [{ em: agora(), de: null, para: status, por: 'importacao' }] };
      const n = levaDoNome(id);
      if (n) { row.leva_id = `${of.id}-L${n}`; await sb('esteira_cr_levas?on_conflict=id', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: { id: row.leva_id, oferta_id: of.id, numero: n, status: 'encerrada', no_ar: c.noArEm ? String(c.noArEm).slice(0, 10) : null } }); }
      await sb('esteira_cr_criativos?on_conflict=id', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: row });
      res.criativos++;
    }
    const vendas = (b.vendas || []).map((v) => ({ id: String(v.id), criativo_id: v.criativoId ? limparNome(v.criativoId) : null, oferta_id: v.ofertaId ? String(v.ofertaId).toUpperCase() : null, utm_content: v.utmContent || null, utm_campaign: v.utmCampaign || null, valor: num(v.valor), produto: v.produto || null, pago_em: v.pagoEm, reembolso: v.reembolso === true || /^(true|1|sim)$/i.test(String(v.reembolso || '')), origem: 'importacao' })).filter((v) => v.id && v.pago_em);
    for (let i = 0; i < vendas.length; i += 500) { await sb('esteira_cr_vendas?on_conflict=id', { method: 'POST', prefer: 'resolution=merge-duplicates', body: vendas.slice(i, i + 500) }); res.vendas += Math.min(500, vendas.length - i); }
    const mets = (b.metricas || []).map((x) => ({ ad_id: String(x.adId), dia: x.dia, criativo_id: x.criativoId ? limparNome(x.criativoId) : null, gasto: num(x.gasto) || 0, impressoes: Number(x.impressoes) || 0, cliques: Number(x.cliques) || 0, lpv: Number(x.lpv) || 0, ic: Number(x.ic) || 0, video_views: Number(x.videoViews) || 0, video_3s: Number(x.video3s) || 0, video_75: Number(x.video75) || 0 })).filter((x) => x.ad_id && x.dia);
    for (let i = 0; i < mets.length; i += 500) { await sb('esteira_cr_metricas?on_conflict=ad_id,dia', { method: 'POST', prefer: 'resolution=merge-duplicates', body: mets.slice(i, i + 500) }); res.metricas += Math.min(500, mets.length - i); }
    await religar(sb, q);
    await sb('esteira_cr_log', { method: 'POST', body: { tipo: 'importacao', resumo: JSON.stringify(res), detalhe: res } });
    return json(200, res);
  }

  fail(404, 'Rota não encontrada.');
}
const req_url = (ctx) => ctx.reqUrl;
