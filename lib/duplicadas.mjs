// Vendas contadas duas vezes: a mesma venda entrou pela planilha (importacao, id LL-…), pelo sync da API e/ou pelo webhook, com ids diferentes.
// Aqui só se MARCA a cópia (is_test = true, que todas as somas já ignoram, e origem + "_dup"); nada é apagado e dá para desfazer.
const PRIORIDADE = { lastlink_api: 0, webhook: 1, importacao: 2 }; // quem fica quando há mais de uma origem
const nome = (v) => String(v.utm_content || v.criativo_id || '').split('|')[0].trim().toLowerCase().replace(/\s+/g, ' ');
const MIN = 60000;

// Duas linhas são a mesma venda quando vêm de ORIGENS diferentes e a hora bate (a planilha gravou a hora de Brasília como UTC,
// por isso também vale a diferença exata de 3 h). Três passadas, da mais certa para a mais solta; cada venda casa só uma vez:
//   1 anúncio + valor iguais, até 3 min · 2 valor igual, anúncio vazio ou escrito diferente, até 1 min · 3 anúncio igual, valor diferente (bruto × líquido), até 1 min
const PASSADAS = [
  { n: 1, chave: (v) => nome(v), serve: (a, b) => Math.abs(a.valor - b.valor) < 0.011, tol: 3 * MIN },
  { n: 2, chave: (v) => v.valor.toFixed(2), serve: () => true, tol: MIN },
  { n: 3, chave: (v) => nome(v), serve: () => true, tol: MIN },
];
export function acharDuplicadas(vendas) {
  const linhas = vendas.filter((v) => !v.is_test && v.origem in PRIORIDADE && v.pago_em).map((v) => ({ ...v, t: new Date(v.pago_em).getTime(), valor: Number(v.valor) || 0 }));
  const pares = [], fora = new Set();
  for (const [manter, tirar] of [['lastlink_api', 'webhook'], ['lastlink_api', 'importacao'], ['webhook', 'importacao']]) {
    const usadas = new Set();
    for (const ps of PASSADAS) {
      const idx = new Map();
      for (const a of linhas) { if (a.origem !== manter || usadas.has(a.id) || fora.has(a.id)) continue; const k = ps.chave(a); if (!k) continue; if (!idx.has(k)) idx.set(k, []); idx.get(k).push(a); }
      const cand = [];
      for (const b of linhas) {
        if (b.origem !== tirar || fora.has(b.id)) continue;
        for (const a of idx.get(ps.chave(b)) || []) {
          const d = Math.abs(a.t - b.t), d3 = Math.abs(d - 180 * MIN), dif = Math.min(d, d3);
          if (dif <= ps.tol && ps.serve(a, b)) cand.push({ a, b, dif, fuso: d3 < d });
        }
      }
      cand.sort((x, y) => x.dif - y.dif);
      for (const c of cand) {
        if (usadas.has(c.a.id) || fora.has(c.b.id)) continue;
        usadas.add(c.a.id); fora.add(c.b.id);
        pares.push({ fica: c.a.id, sai: c.b.id, origemFica: manter, origemSai: tirar, passada: ps.n, dia: c.a.pago_em.slice(0, 10), criativo: c.b.criativo_id, valor: c.b.valor, valorFica: c.a.valor, fuso: c.fuso, difSeg: Math.round(c.dif / 1000) });
      }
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
    duplicadas: pares.length, porPar: conta(pares, (p) => `${p.origemSai} -> ${p.origemFica}`), porPassada: conta(pares, (p) => p.passada), porMes: conta(pares, (p) => p.dia.slice(0, 7)), comFuso: pares.filter((p) => p.fuso).length,
    sobraImportacao: conta(validas.filter((v) => v.origem === 'importacao' && !saem.has(v.id)), (v) => String(v.pago_em).slice(0, 7)),
    amostraSobra: validas.filter((v) => v.origem === 'importacao' && !saem.has(v.id) && v.pago_em >= '2026-06-05').slice(0, 25).map((v) => ({ em: v.pago_em, valor: v.valor, anuncio: nome(v), reembolso: v.reembolso })),
    valorRetirado: Math.round(pares.reduce((s, p) => s + p.valor, 0)),
  };
}
