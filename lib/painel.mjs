// API do app Lançamentos: o estado de cada oferta em cada país (etapas, resultado do teste, o que falta).
// Os dados ficam só no banco (esteira_config, chave painel_lancamentos); este repositório não guarda números.
const CHAVE = 'painel_lancamentos';
const ESTADOS = ['ok', 'andando', 'falta', 'voce', 'nao'];

export async function rotasPainel(p, m, { sb, json, fail, admin, body, setConfig }) {
  if (!admin) fail(403, 'Só o gestor vê os lançamentos.');
  const ler = async () => (await sb(`esteira_config?chave=eq.${CHAVE}&select=valor`))[0]?.valor || null;

  if (p === '/api/painel' && m === 'GET') return json(200, (await ler()) || { etapas: [], agora: [], ofertas: [] });

  if (p === '/api/painel' && m === 'PUT') {
    const b = await body();
    if (!Array.isArray(b?.ofertas) || !Array.isArray(b?.etapas)) fail(400, 'Envie etapas e ofertas.');
    await setConfig(CHAVE, b);
    return json(200, { ok: true, ofertas: b.ofertas.length });
  }

  if (p === '/api/painel/etapa' && m === 'POST') {
    const { oferta, mercado, etapa, estado } = await body();
    if (!ESTADOS.includes(estado)) fail(400, 'Estado inválido.');
    const d = await ler();
    const mk = d?.ofertas.find((o) => o.id === oferta)?.mercados.find((x) => x.id === mercado);
    if (!mk || !d.etapas.some((e) => e.id === etapa)) fail(404, 'Etapa não encontrada.');
    mk.etapas[etapa] = estado;
    await setConfig(CHAVE, d);
    return json(200, { ok: true });
  }
  return fail(404, 'Rota não encontrada.');
}
