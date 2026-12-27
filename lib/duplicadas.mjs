// Vendas contadas duas vezes: a mesma venda entrou pela planilha (origem importacao, id "LL-<código>") e pelo sync da Lastlink
// (origem lastlink_api, id "<código>"). O par é exato, pelo código da venda; hora e valor não entram na conta.
// Aqui só se MARCA a cópia da planilha (is_test = true, que todas as somas já ignoram, e origem importacao_dup): nada é apagado e dá para desfazer.
export function acharDuplicadas(vendas) {
  const api = new Map(vendas.filter((v) => v.origem === 'lastlink_api').map((v) => [String(v.id), v]));
  return vendas.filter((v) => v.origem === 'importacao' && !v.is_test && String(v.id).startsWith('LL-') && api.has(String(v.id).slice(3))).map((b) => {
    const a = api.get(String(b.id).slice(3));
    return { fica: a.id, sai: b.id, origemSai: 'importacao', dia: String(a.pago_em).slice(0, 10), criativo: b.criativo_id, criativoFica: a.criativo_id, valor: Number(b.valor) || 0, valorFica: Number(a.valor) || 0, reembolsoFica: !!a.reembolso, reembolsoSai: !!b.reembolso };
  });
}

export function relatorio(vendas, pares) {
  const conta = (xs, f) => xs.reduce((o, x) => { const k = f(x); o[k] = (o[k] || 0) + 1; return o; }, {});
  const saem = new Set(pares.map((p) => p.sai));
  const validas = vendas.filter((v) => !v.is_test);
  return {
    total: vendas.length, contam: validas.length, marcadas: vendas.filter((v) => /_dup$/.test(v.origem || '')).length,
    porOrigemMes: conta(validas, (v) => `${String(v.pago_em).slice(0, 7)} ${v.origem}`), porOrigem: conta(validas, (v) => v.origem),
    duplicadas: pares.length, porMes: conta(pares, (p) => p.dia.slice(0, 7)), valorDiferente: pares.filter((p) => Math.abs(p.valor - p.valorFica) > 0.01).length, perdeCriativo: pares.filter((p) => p.criativo && !p.criativoFica).length, trocaCriativo: pares.filter((p) => p.criativo && p.criativoFica && p.criativo !== p.criativoFica).length, reembolsadaQueContava: pares.filter((p) => p.reembolsoFica && !p.reembolsoSai).length,
    sobraImportacao: conta(validas.filter((v) => v.origem === 'importacao' && !saem.has(v.id)), (v) => String(v.pago_em).slice(0, 7)),
    valorRetirado: Math.round(pares.reduce((s, p) => s + p.valor, 0)),
  };
}
