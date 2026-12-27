// Guia de copy + kit da oferta + revisor separado (27/12, pedido do Kaian).
// O guia e os kits moram no banco (esteira_cr_biblioteca, categoria "guia"), nunca neste repositório, que é público:
//   guia--copy            = o guia inteiro (método)
//   guia--oferta-<sigla>  = fatos do produto + mercado daquela oferta. Linhas "EXIGIR NA FALA: a | b" e "PROIBIR NA FALA: x | y" viram checagem automática.
// Regra: sem guia, sem kit ou sem pesquisa, o Diretor de Copy NÃO escreve. A versão do guia fica gravada em cada criativo.
import crypto from 'node:crypto';

export const ID_GUIA = 'guia--copy';
export const idKit = (ofertaId) => `guia--oferta-${String(ofertaId).toLowerCase()}`;
export const versaoGuia = (texto) => crypto.createHash('sha256').update(String(texto || '').trim()).digest('hex').slice(0, 10);

export async function carregarGuias({ sb }) {
  const rows = await sb('esteira_cr_biblioteca?categoria=eq.guia&select=id,texto,atualizado_em');
  const porId = Object.fromEntries((rows || []).map((r) => [r.id, r]));
  const g = porId[ID_GUIA];
  return { texto: g?.texto?.trim() || '', versao: g?.texto ? versaoGuia(g.texto) : null, kits: porId };
}
// Devolve o motivo de não poder escrever, ou null se está tudo no lugar.
export function faltaPara(guias, oferta) {
  if (guias.texto.length < 3000) return 'guia de copy não carregou (guia--copy vazio ou curto demais)';
  if (!guias.kits[idKit(oferta.id)]?.texto?.trim()) return `falta o kit da oferta ${oferta.id} (${idKit(oferta.id)}: fatos do produto e mercado)`;
  if (!oferta.pesquisaResumo && !oferta.pesquisaBruta) return `falta a pesquisa de público da oferta ${oferta.id}`;
  return null;
}
export const kitDe = (guias, ofertaId) => guias.kits[idKit(ofertaId)]?.texto?.trim() || '';

const lista = (kit, nome) => [...kit.matchAll(new RegExp(`^\\W*${nome}:\\s*(.+)$`, 'gim'))].flatMap((m) => m[1].split('|')).map((s) => s.trim()).filter(Boolean);
const nz = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const contem = (n, termo) => ` ${n} `.includes(` ${nz(termo)} `);

// Expressões que o guia proíbe em qualquer oferta em português. O resto (fatos, preço, palavras da oferta) vem do kit.
const PROIBIDAS = ['descubra como', 'transforme sua vida', 'o segredo que ninguém conta', 'imagine se', 'chega de', 'jornada', 'potencializar', 'destravar', 'tem até nome', 'viralizou', 'viralizando'];

// Checagem que não depende da opinião da IA. Devolve a lista do que está errado (vazia = passou).
export function checarFala(ficha, { kit = '', irmaos = [] } = {}) {
  const e = []; const fala = String(ficha.fala || ''); const n = nz(fala); const w = fala.split(/\s+/).filter(Boolean);
  const video = !['IMG', 'CAR'].includes(String(ficha.formato || '').toUpperCase());
  if (!fala.trim()) return ['não veio a fala do criativo'];
  for (const k of ['persona', 'ideia', 'angulo', 'mecanismo', 'hook', 'hipotese']) if (!String(ficha[k] || '').trim()) e.push(`falta ${k}`);
  if (String(ficha.ideia || '').split(/\s+/).length > 12) e.push('a ideia não cabe em 12 palavras');
  if ((ficha.hook_visual || []).length < 3) e.push('precisa de 3 opções de hook visual');
  if (video && (w.length < 110 || w.length > 330)) e.push(`${w.length} palavras de fala (o certo é 110 a 330)`);
  for (const p of [...PROIBIDAS, ...lista(kit, 'PROIBIR NA FALA')]) if (contem(n, p)) e.push(`expressão proibida: ${p}`);
  // "a / b" dentro de um item = qualquer uma serve.
  for (const p of lista(kit, 'EXIGIR NA FALA')) if (!p.split('/').some((x) => contem(n, x))) e.push(`não fala de: ${p}`);
  if (video) {
    if (/\d/.test(fala)) e.push('número em algarismo na fala: escrever por extenso');
    const fr = fala.split(/[.!?…]+/).filter((s) => s.trim()); const curtas = fr.filter((s) => s.trim().split(/\s+/).length <= 4).length / Math.max(1, fr.length);
    if (fr.length >= 6 && (curtas > 0.4 || w.length / fr.length < 6.5)) e.push('texto truncado: frases curtas demais, ligar as frases como quem conta para uma amiga');
    const fim = nz(w.slice(Math.floor(w.length * 0.66)).join(' '));
    if ((fim.match(/aqui embaixo|link|toca /g) || []).length < 2) e.push('falta a segunda chamada no final (CTA duplo)');
  }
  const ab = new Set(nz(w.slice(0, 20).join(' ')).split(' ').filter((x) => x.length > 3));
  for (const i of irmaos) {
    const b = new Set(nz(String(i.hook || '').split(/\s+/).slice(0, 20).join(' ')).split(' ').filter((x) => x.length > 3));
    if (ab.size < 4 || b.size < 4) continue;
    const comum = [...ab].filter((x) => b.has(x)).length / Math.min(ab.size, b.size);
    if (comum >= 0.8) { e.push(`hook quase igual ao de ${i.id}`); break; }
  }
  return e;
}

const FORMATO_JSON = `{
 "persona": "quem é ela em uma cena, o que já tentou e o que trava a compra; 1 a 3 frases",
 "ideia": "a ideia única, em até 12 palavras",
 "angulo": "nome curto do ângulo",
 "mecanismo": "o que ela já percebeu, o que explica, o que resolve; até 3 frases",
 "hooks_testados": ["10 hooks de famílias diferentes; o primeiro é o escolhido"],
 "hook_familia": "família do hook escolhido",
 "hook": "o hook escolhido, literal, igual ao começo da fala",
 "hook_visual": ["3 cenas diferentes, cada uma acontece em até 2 segundos"],
 "headline": "título na tela, até 40 caracteres",
 "caminho": "qual dos caminhos de corpo do guia",
 "formato": "IMG|VID|UGC|CAR",
 "formato_video": "o formato do vídeo inteiro (monólogo em casa, podcast, demonstração na mesa, react...)",
 "fala": "o texto completo falado, só o que sai da boca, pronto para gravar; em imagem, o texto do anúncio",
 "texto_anuncio": "texto que vai em cima do anúncio no Meta, até 60 palavras",
 "roteiro": "cenas numeradas: trecho da fala e o que aparece",
 "hipotese": "Se eu..., então a métrica..., porque...",
 "base_pesquisa": "público, dor, objeção e expressões literais da PESQUISA que usou",
 "aprendizado_usado": "qual criativo da lista ou qual ficha sustentou a escolha",
 "variavel": "hook_visual|hook_falado|body|formato|angulo|avatar|mecanismo|oferta|execucao",
 "muda": "o que fica igual ao pai e a única peça que muda; vazio se for do zero"
}`;

export function systemEscritor(guias) {
  return [
    { type: 'text', text: `Você é o Diretor de Copy. O GUIA abaixo é a sua única fonte de método: siga regra por regra. Se outra instrução ou ficha discordar do guia, vale o guia. Decisões da gestão, quando existirem no contexto, valem acima de tudo.\n\n# GUIA DE COPY (versão ${guias.versao})\n${guias.texto}`, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `# COMO TRABALHAR AQUI\nVocê escreve UM criativo, sozinho, sem fazer perguntas. Ordem: 1) responda para você as perguntas da seção "Antes de escrever"; 2) leia a pesquisa, o kit da oferta e o que já foi testado; 3) escreva 10 hooks de famílias diferentes e escolha um; 4) escreva a fala; 5) leia em voz alta e passe a conferência final do guia.\nUse só os fatos que estão no kit da oferta. Nunca invente número, estudo, especialista, depoimento de cliente, prazo, desconto ou promessa de cura. Não repita hook, persona e mecanismo que já aparecem na lista de testados.\nTipo do card: "zero" muda o motivo da compra; "variacao" e "modelagem" partem do pai e mudam UMA peça.\nDentro dos textos do JSON não use aspas duplas; separe linhas com \\n. Responda APENAS com JSON válido:\n${FORMATO_JSON}` },
  ];
}
export function systemRevisor(guias) {
  return [
    { type: 'text', text: `Você é o Revisor. Você NÃO escreveu este criativo e não tem apego a ele. O gestor não vai ler: se você deixar passar algo fraco, vira dinheiro perdido em anúncio. O GUIA abaixo é a régua.\n\n# GUIA DE COPY (versão ${guias.versao})\n${guias.texto}`, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `# COMO REVISAR\nDê nota de 0 a 10 em cada item e, em "prova", copie o trecho EXATO da fala que justifica a nota (até 15 palavras). Itens:\nhook = para o dedo de quem não sabe que é anúncio e não serviria para outro produto;\nfalado = ela falaria assim num áudio, sem frase truncada nem texto de livro;\nmecanismo = quem nunca ouviu falar entende em até 3 frases;\nconcreto = pelo menos 3 detalhes concretos (objeto, hora, lugar, número);\ncoerencia = o corpo paga o que o hook abriu, uma ideia só;\nfatos = tudo que é afirmado está no kit da oferta, nada inventado (qualquer invenção = 0);\nnovo = diferente dos testados e dos irmãos; em variação, muda uma peça só.\nNota 8 é "eu colocaria dinheiro nisso". Tudo com nota 10 é revisão mal feita. Em "ajustes", diga frase por frase o que trocar e por quê; não reescreva o texto inteiro.\nDentro dos textos não use aspas duplas. Responda APENAS com JSON válido:\n{"notas": {"hook": {"nota": 0, "prova": ""}, "falado": {"nota": 0, "prova": ""}, "mecanismo": {"nota": 0, "prova": ""}, "concreto": {"nota": 0, "prova": ""}, "coerencia": {"nota": 0, "prova": ""}, "fatos": {"nota": 0, "prova": ""}, "novo": {"nota": 0, "prova": ""}}, "motivos": "até 3 frases", "ajustes": "vazio se tudo for 8 ou mais"}` },
  ];
}
const ITENS = ['hook', 'falado', 'mecanismo', 'concreto', 'coerencia', 'fatos', 'novo'];
// Junta a checagem automática com a opinião do Revisor. Item sem nota conta como 0: revisão incompleta não aprova.
export function fecharRevisao(rev, erros, corte = 8) {
  const notas = Object.fromEntries(ITENS.map((k) => [k, Number(rev?.notas?.[k]?.nota ?? 0) || 0]));
  const fracos = ITENS.filter((k) => notas[k] < corte);
  const score = Math.min(...ITENS.map((k) => notas[k]));
  return { ok: !erros.length && !fracos.length, score: erros.length ? Math.min(score, 5) : score, notas, fracos, erros, motivos: String(rev?.motivos || '').slice(0, 600), ajustes: String(rev?.ajustes || '').slice(0, 2500) };
}

// Escreve → checa → revisa; até `maxVoltas` correções. Não grava nada: quem chama decide o que fazer com o resultado.
export async function escreverERevisar({ claude, env, modelo, modeloRev, guias, kit, estavel, variavel, irmaos, fixos = null, maxVoltas = 2, aoChamar = async () => {} }) {
  const ctxTxt = { type: 'text', text: `# KIT DA OFERTA (fatos e mercado; só use o que está aqui)\n${kit}\n\n# CONTEXTO DA OFERTA\n${estavel}`, cache_control: { type: 'ephemeral' } };
  const sysE = [...systemEscritor(guias), ctxTxt], sysR = [...systemRevisor(guias), ctxTxt];
  let ficha = null, r = null; const voltas = [];
  for (let v = 0; v <= maxVoltas; v++) {
    await aoChamar('copy');
    const pedido = v === 0 ? variavel : `${variavel}\n\nVERSÃO ANTERIOR (reprovada):\n${JSON.stringify(ficha)}\n\nPOR QUE FOI REPROVADA:\n${[...r.erros, ...r.fracos.map((k) => `${k}: nota ${r.notas[k]}`)].map((x) => '- ' + x).join('\n')}\n${r.motivos}\n\nAJUSTES:\n${r.ajustes || '(corrija os pontos acima)'}\n\nReescreva o criativo inteiro no mesmo JSON.`;
    ficha = await claude(env, modelo, sysE, pedido, 6000);
    if (fixos) for (const [k, x] of Object.entries(fixos)) if (x) ficha[k] = x;
    const erros = fixos ? ((ficha.hook_visual || []).length < 3 ? ['precisa de 3 opções de hook visual'] : []) : checarFala(ficha, { kit, irmaos });
    // Erro que o código já achou volta direto para o escritor, sem gastar revisão; na última volta revisa assim mesmo, para o registro.
    if (erros.length && v < maxVoltas) { r = fecharRevisao({}, erros); r.fracos = []; voltas.push({ erros }); continue; }
    await aoChamar('revisor');
    r = fecharRevisao(await claude(env, modeloRev, sysR, `${variavel}\n\nCRIATIVO PARA REVISAR:\n${JSON.stringify({ ...ficha, hooks_testados: undefined })}`, 2500), erros);
    voltas.push({ erros, notas: r.notas });
    if (r.ok) break;
  }
  return { ficha, revisao: r, voltas, guia: guias.versao };
}
// Seção de edição do guia, para o Diretor de Criação montar o vídeo no padrão aprovado.
export function secaoEdicao(guias) {
  const m = guias.texto.match(/^##\s+Edi[çc][ãa]o[\s\S]*?(?=^##\s|(?![\s\S]))/im);
  return m ? m[0].trim() : '';
}
