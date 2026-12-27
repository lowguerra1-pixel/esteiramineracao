// Vendas contadas duas vezes: a mesma venda entrou pela planilha (importacao, id LL-…), pelo sync da API e/ou pelo webhook, com ids diferentes.
// Aqui só se MARCA a cópia (is_test = true, que todas as somas já ignoram, e origem + "_dup"); nada é apagado e dá para desfazer.
const PRIORIDADE = { lastlink_api: 0, webhook: 1, importacao: 2 }; // quem fica quando há mais de uma origem
const nome = (v) => String(v.utm_content || v.criativo_id || '').split('|')[0].trim().toLowerCase().replace(/\s+/g, ' ');
const MIN = 60000;

// Duas linhas são a mesma venda quando vêm de ORIGENS diferentes, têm o mesmo anúncio e valor (±1 centavo) e a hora bate
// (até tolMin minutos; a planilha pode ter gravado a hora de Brasília como UTC, por isso também vale a diferença exata de 3 h).
export function acharDuplicadas(vendas, { tolMin = 3, valorTol = 0.011 } = {}) {
  const grupos = new Map();
  for (const v of vendas) {
    if (v.is_test || !(v.origem in PRIORIDADE) || !v.pago_em) continue;
    const k = nome(v); if (!k) continue;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push({ ...v, t: new Date(v.pago_em).getTime(), valor: Number(v.valor) || 0 });
  }
  const pares = [];
  for (const g of grupos.values()) {
    const fora = new Set();
    for (const [manter, tirar] of [['lastlink_api', 'webhook'], ['lastlink_api', 'importacao'], ['webhook', 'importacao']]) {
      const A = g.filter((v) => v.origem === manter && !fora.has(v.id)), B = g.filter((v) => v.origem === tirar && !fora.has(v.id));
      const cand = [];
      for (const b of B) for (const a of A) {
        if (Math.abs(a.valor - b.valor) > valorTol) continue;
        const d = Math.abs(a.t - b.t), d3 = Math.abs(d - 180 * MIN), dif = Math.min(d, d3);
        if (dif <= tolMin * MIN) cand.push({ a, b, dif, fuso: d3 < d });
      }
      cand.sort((x, y) => x.dif - y.dif);
      const usadas = new Set();
      for (const c of cand) { if (usadas.has(c.a.id) || fora.has(c.b.id)) continue; usadas.add(c.a.id); fora.add(c.b.id); pares.push({ fica: c.a.id, sai: c.b.id, origemFica: manter, origemSai: tirar, dia: c.a.pago_em.slice(0, 10), criativo: c.b.criativo_id, valor: c.b.valor, fuso: c.fuso }); }
    }
  }
  return pares;
}

export function relatorio(vendas, pares) {
  const conta = (xs, f) => xs.reduce((o, x) => { const k = f(x); o[k] = (o[k] || 0) + 1; return o; }, {});
  const saem = new Set(pares.map((p) => p.sai));
  const validas = vendas.filter((v) => !v.is_test);
  return {
    total: vendas.length, contam: validas.length, marcadas: vendas.filter((v) => /_dup$/.test(v.origem || '')).length,
    porOrigemMes: conta(validas, (v) => `${String(v.pago_em).slice(0, 7)} ${v.origem}`), porOrigem: conta(validas, (v) => v.origem),
    duplicadas: pares.length, porPar: conta(pares, (p) => `${p.origemSai} -> ${p.origemFica}`), porMes: conta(pares, (p) => p.dia.slice(0, 7)), comFuso: pares.filter((p) => p.fuso).length,
    sobraImportacao: conta(validas.filter((v) => v.origem === 'importacao' && !saem.has(v.id)), (v) => String(v.pago_em).slice(0, 7)),
    valorRetirado: Math.round(pares.reduce((s, p) => s + p.valor, 0)),
  };
}
