// node --test testes-auto/   (banco e IA de mentira; não gasta crédito)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { checarFala, versaoGuia, faltaPara, secaoEdicao, fecharRevisao } from '../lib/guia.mjs';
import { rodarCopy, testarCopy } from '../lib/criativos.mjs';

const GUIA = '# Guia\n' + 'Regra de exemplo do guia. '.repeat(200) + '\n## Edição: padrão\nRosto sempre volta.\n## 11. Conferência\nfim';
const KIT = 'Fatos: caderno com cem folhas.\nEXIGIR NA FALA: whatsapp | manual | imprimir / celular\nPROIBIR NA FALA: reais';
const BOA = 'Se a minha irmã descobrir o que eu fiz ontem na mesa da cozinha dela, ela nunca mais me empresta a casa. Eu abri o caderno inteiro em cima da toalha e fui respondendo folha por folha, com o café esfriando do lado. Porque assim, eu sempre achei que essas coisas eram só para quem entende do assunto, sabe? Só que ele vem com um manual que explica cada folha como se fosse uma amiga sentada do seu lado. Aí eu respondi a primeira e já fiquei olhando para a parede uns dez minutos. Ele chega no seu whatsapp na hora, e você nem precisa imprimir, dá para usar no celular mesmo. O link está aqui embaixo, toca nele e começa ainda hoje. E se você ficou na dúvida, toca só para dar uma olhada nas folhas, que já vale a visita.';
const RUIM = 'Chega de sofrer. Descubra como mudar. São 100 folhas.';
const ficha = (fala) => ({ persona: 'p', ideia: 'uma ideia só', angulo: 'a', mecanismo: 'm', hook: fala.split('.')[0], hook_visual: ['1', '2', '3'], headline: 'T', formato: 'VID', fala, hipotese: 'Se eu, então, porque', caminho: 'história' });
const notas = (n) => ({ notas: Object.fromEntries(['hook', 'falado', 'mecanismo', 'concreto', 'coerencia', 'fatos', 'novo'].map((k) => [k, { nota: n, prova: 'x' }])), motivos: 'ok', ajustes: n < 8 ? 'trocar a primeira frase' : '' });

function banco({ guia = GUIA, kit = KIT, pesquisa = 'publico tal', cards = 1 } = {}) {
  const t = {
    esteira_cr_biblioteca: [guia && { id: 'guia--copy', categoria: 'guia', texto: guia }, kit && { id: 'guia--oferta-aaa', categoria: 'guia', texto: kit }].filter(Boolean),
    esteira_cr_ofertas: [{ id: 'AAA', nome: 'Caderno', estado: 'validacao', pesquisa_resumo: pesquisa }],
    esteira_cr_criativos: Array.from({ length: cards }, (_, i) => ({ id: 'AAA-L1-Z0' + i, oferta_id: 'AAA', tipo: 'zero', status: 'fila', historico: [], criado_em: '2026-01-0' + (i + 1), status_em: '2026-01-01', marcacoes: {} })),
    esteira_cr_log: [], esteira_cr_aprendizados: [], esteira_cr_levas: [], esteira_config: [], esteira_cr_vendas: [],
  };
  const sb = async (path, { method = 'GET', body } = {}) => {
    const [tab, qs = ''] = path.split('?'); if (tab.startsWith('rpc/')) return []; const p = new URLSearchParams(qs); let rows = t[tab] || (t[tab] = []);
    if (method === 'POST') { (Array.isArray(body) ? body : [body]).forEach((b) => rows.push({ em: new Date().toISOString(), ...b })); return [body]; }
    for (const [k, v] of p) { if (v.startsWith('eq.')) rows = rows.filter((r) => String(r[k]) === decodeURIComponent(v.slice(3)).replace(/^"|"$/g, '')); if (v.startsWith('neq.')) rows = rows.filter((r) => r[k] !== v.slice(4)); if (v.startsWith('in.(')) rows = rows.filter((r) => v.slice(4, -1).split(',').includes(String(r[k]))); }
    if (method === 'PATCH') { rows.forEach((r) => Object.assign(r, body)); return rows.map((r) => ({ ...r })); }
    return p.get('offset') > 0 ? [] : rows.map((r) => ({ ...r }));
  };
  const cfg = { agentesPausados: false };
  return { t, cfg, sb, q: encodeURIComponent, getConfig: async () => ({ ...cfg }), setConfig: async (k, v) => { cfg[k] = v; } };
}
async function comIA(respostas, fn) {
  const pedidos = [];
  const srv = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; pedidos.push(JSON.parse(b)); const r = respostas[Math.min(pedidos.length - 1, respostas.length - 1)]; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(r) }], usage: { input_tokens: 1000, output_tokens: 500 } })); });
  await new Promise((r) => srv.listen(0, r)); const url = `http://127.0.0.1:${srv.address().port}/`;
  try { return { out: await fn((k) => ({ ANTHROPIC_API_KEY: 'x', ANTHROPIC_BASE_URL: url }[k])), pedidos }; } finally { srv.close(); }
}

test('checagem automática', () => {
  assert.deepEqual(checarFala(ficha(BOA), { kit: KIT }), []);
  const e = checarFala(ficha(RUIM), { kit: KIT }).join('|');
  for (const x of ['chega de', 'descubra como', 'whatsapp', 'manual', 'algarismo', 'CTA duplo']) assert.match(e, new RegExp(x));
  assert.match(checarFala(ficha(BOA + ' Custa vinte reais.'), { kit: KIT }).join(), /reais/);
  assert.match(checarFala(ficha(BOA), { kit: KIT, irmaos: [{ id: 'X1', hook: BOA }] }).join(), /X1/);
});
test('revisão incompleta não aprova', () => { assert.equal(fecharRevisao({}, []).ok, false); assert.equal(fecharRevisao(notas(8), []).ok, true); assert.equal(fecharRevisao(notas(9), ['x']).ok, false); });
test('seção de edição sai do guia', () => assert.equal(secaoEdicao({ texto: GUIA }), '## Edição: padrão\nRosto sempre volta.'));
test('sem guia, sem kit ou sem pesquisa: nenhuma chamada à IA', async () => {
  for (const x of [{ guia: null }, { guia: 'curto' }, { kit: null }, { pesquisa: null }]) {
    const b = banco(x); const { out, pedidos } = await comIA([ficha(BOA)], (env) => rodarCopy({ ...b, env }, { forcar: true }));
    assert.equal(pedidos.length, 0, JSON.stringify(x)); assert.equal(out.escritos, 0); assert.ok(out.erros.length); assert.equal(b.t.esteira_cr_criativos[0].status, 'fila');
  }
});
test('escritor e revisor recebem o guia inteiro; passou = aprovado com a versão gravada', async () => {
  const b = banco(); const { out, pedidos } = await comIA([ficha(BOA), notas(9)], (env) => rodarCopy({ ...b, env }));
  assert.equal(pedidos.length, 2); for (const p of pedidos) { assert.ok(p.system.map((s) => s.text).join('').includes(GUIA)); assert.ok(p.system.map((s) => s.text).join('').includes(KIT)); }
  assert.match(pedidos[1].system[0].text, /NÃO escreveu/); const c = b.t.esteira_cr_criativos[0];
  assert.equal(c.status, 'aprovado'); assert.equal(c.marcacoes.guia, versaoGuia(GUIA)); assert.ok(c.copy.startsWith(BOA)); assert.equal(out.fora, 0);
});
test('reprovado duas vezes e aprovado na terceira', async () => {
  const b = banco(); const { pedidos } = await comIA([ficha(RUIM), ficha(BOA), notas(6), ficha(BOA), notas(8)], (env) => rodarCopy({ ...b, env }));
  assert.equal(pedidos.length, 5); assert.match(pedidos[1].messages[0].content, /chega de/); assert.match(pedidos[3].messages[0].content, /trocar a primeira frase/); assert.equal(b.t.esteira_cr_criativos[0].status, 'aprovado');
});
test('três versões fracas: fica fora com motivo e não volta para a fila', async () => {
  const b = banco(); const { out, pedidos } = await comIA([ficha(BOA), notas(5), ficha(BOA), notas(5), ficha(BOA), notas(5)], (env) => rodarCopy({ ...b, env }));
  const c = b.t.esteira_cr_criativos[0]; assert.equal(pedidos.length, 6); assert.equal(c.status, 'briefing'); assert.match(c.historico.at(-1).nota, /FORA/); assert.equal(out.fora, 1);
  const de_novo = await comIA([ficha(BOA)], (env) => rodarCopy({ ...b, env })); assert.equal(de_novo.pedidos.length, 0);
});
test('segundo card da rodada não repete o hook do primeiro', async () => {
  const b = banco({ cards: 2 }); await comIA([ficha(BOA), notas(9), ficha(BOA), ficha(BOA), ficha(BOA), notas(9)], (env) => rodarCopy({ ...b, env }));
  assert.deepEqual(b.t.esteira_cr_criativos.map((c) => c.status), ['aprovado', 'briefing']);
});
test('teste sem gravar: roda com os agentes pausados e não cria nem muda card', async () => {
  const b = banco(); b.cfg.agentesPausados = true; const antes = JSON.stringify(b.t.esteira_cr_criativos);
  await comIA([ficha(BOA), notas(9)], (env) => testarCopy({ ...b, env }, { ofertaId: 'AAA' }));
  assert.equal(b.cfg.cr_copy_teste.estado, 'pronto', JSON.stringify(b.cfg.cr_copy_teste)); assert.equal(b.cfg.cr_copy_teste.revisao.ok, true); assert.ok(b.cfg.cr_copy_teste.custo > 0); assert.equal(JSON.stringify(b.t.esteira_cr_criativos), antes);
});
test('pausado: a fila não anda', async () => { const b = banco(); b.cfg.agentesPausados = true; const { pedidos } = await comIA([ficha(BOA)], (env) => rodarCopy({ ...b, env })); assert.equal(pedidos.length, 0); });
