// [25/10/2026 - CRIADO POR ALEXANDRE CARVALHO] Baixas/Conciliação › BAIXAR E CONCILIAR (fase 2 Quality).
// Pedido do Alexandre: "tela extremamente simplificada, padrão Apple, limpa; o robô automatiza, a tela é a caixa de exceções;
// pense em redução de pessoas". A baixa nasce da linha do extrato já importada no Mega e sai conciliada na mesma transação
// (MEGA.CCS_P_GFIN_BXC). Aqui: uma conta por vez, um número grande (o que está pronto), um botão primário. O resto fica
// recolhido: Decidir (ambíguos), Lançar no Mega (movimentos reais por de-para), Lote de cobrança / Conciliar (N × M),
// Informativos (aplicação automática) e Feitas hoje (trilha com Desfazer).
// Encargos: calculados pela regra do título; "Editar" direto para quem tem o módulo LIBERA_ENCARGOS, senão vira pedido de liberação.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2, XCircle, Loader2, ChevronDown, ChevronRight, Undo2, Paperclip, PencilLine, Search, Zap, Link2,
  FilePlus2, Info, EyeOff, ShieldCheck, Clock3, Sparkles, X, RefreshCw
} from 'lucide-react';
import { api, getSession } from '../../api/client';
import { casaBusca, termosBusca, textoBusca } from '../../utils/busca';
import { podeVerModulo } from '../../modulos';

const fmt    = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN   = v => Number(v || 0).toLocaleString('pt-BR');
const fmtBr  = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '—');
const fmtHr  = s => (s ? `${fmtBr(s)} ${String(s).slice(11, 16)}` : '—');
const r2     = v => Math.round((Number(v) || 0) * 100) / 100;
const isoDia = n => { const d = new Date(); d.setDate(d.getDate() - (n || 0)); return d.toISOString().slice(0, 10); };
const CONF   = { alta: ['confere', 'text-emerald-300 border-emerald-700/40 bg-emerald-900/30'], media: ['provável', 'text-amber-300 border-amber-700/40 bg-amber-900/30'], baixa: ['só o valor', 'text-gray-400 border-ink-600 bg-ink-700/60'], manual: ['escolhido', 'text-prim-400 border-prim-600/40 bg-ink-700/60'] };
const TIPO   = { P: 'pagamento', R: 'recebimento', A: 'lançamento', C: 'conciliação', I: 'informativo', L: 'lançamento pelo extrato' };
// [28/10/2026] lançamento pelo extrato (flag): adiantamento de cliente 704, a fornecedor 702, transferência entre contas 712 (sql/35)
const LANC   = { ADCLI: 'Adiantamento de Cliente', ADFOR: 'Adiantamento a Fornecedor', TRANSF: 'Transferência entre contas', ADCLIIND: 'Adiantamento de Cliente - Recebimento Indevido', RECDESP: 'Recuperação de Despesas' };
const ACAO_LANC = { ADCLI: 704, ADFOR: 702, ADCLIIND: 721, RECDESP: 711 };   // [03/11/2026]
const descLanc = (item, x) => x.tipo === 'TRANSF'
  ? `Transferência entre contas (712) ${item.linhas?.[0]?.natureza === 'C' ? 'vinda de' : 'para'} ${x.conta_nome}${x.cba2 ? ' · concilia as duas contas' : ' · a outra conta concilia depois'}`
  : `${LANC[x.tipo]} (${ACAO_LANC[x.tipo]}) · ${x.nome} (${x.agn}) · classe ${x.classe} / CC ${x.ccusto}${x.fil ? ` · fil ${x.fil}` : ''}`;

// dinheiro que o banco movimentou para este título = principal + juros + multa (o desconto só abate o título: título quita principal + desconto)
// [25/10/2026] regra alinhada com a procedure CCS_P_GFIN_BXC_X depois da prova simulada
const parcelaBanco = t => r2(Number(t.valor || 0) + Number(t.juros || 0) + Number(t.multa || 0));

// [28/10/2026] "Achar combinação" do painel de busca: subconjunto cuja soma = alvo (centavos), mesma poda do motor (baixarConciliar.js)
function subconjunto(itens, alvo, maxQt = 6, orcamento = 150000) {
  const ord = [...itens].sort((a, b) => b.saldo - a.saldo), cents = ord.map(x => Math.round(x.saldo * 100)), alvoC = Math.round(alvo * 100);
  let nos = 0, achado = null;
  const rec = (i, resto, pick) => {
    if (achado || nos++ > orcamento) return;
    if (resto === 0) { if (pick.length) achado = [...pick]; return; }
    if (i >= cents.length || pick.length >= maxQt) return;
    let soma = 0; for (let k = i; k < cents.length && k < i + maxQt - pick.length; k++) soma += cents[k];
    if (soma < resto) return;
    if (cents[i] <= resto) { pick.push(i); rec(i + 1, resto - cents[i], pick); pick.pop(); }
    rec(i + 1, resto, pick);
  };
  rec(0, alvoC, []);
  return achado ? achado.map(i => ord[i]) : null;
}
const somaDias = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// [03/11/2026] a mesma conta atende mais de uma filial (14424 = 100 e 200): a filial do titulo precisa saltar aos olhos
const Fil = ({ f }) => f ? <Pilula cls="text-sky-300 border-sky-700/40 bg-sky-900/30" title="Filial do título">Fil {f}</Pilula> : null;
function Pilula({ cls = '', children, title }) {
  return <span title={title} className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] leading-4 whitespace-nowrap ${cls}`}>{children}</span>;
}
// [04/12/2026] "LANCAR DIFERENCA ADTO" (sql/60, pedido do Alexandre: cliente arredonda o PIX): cliente do adiantamento da diferenca.
// Um cliente nos marcados = ele; varios = escolhe entre eles; nenhum (CONSUMIDOR FINAL / sem cliente) = busca no cadastro.
const CONSUMIDOR = n => /CONSUMIDOR\s+FINAL/i.test(String(n || ''));
const clientesDe = lista => { const m = new Map(); for (const x of lista) if (x.id && !CONSUMIDOR(x.nome) && !m.has(x.id)) m.set(x.id, x); return [...m.values()]; };
const valBr = v => r2(v).toFixed(2).replace('.', ',');
function DifCliente({ opcoes, valor, onEscolher }) {
  const [busca, setBusca] = useState(''); const [achados, setAchados] = useState(null);
  const chave = opcoes.map(o => o.id).join(',');
  useEffect(() => { if (!valor && opcoes.length === 1) onEscolher(opcoes[0]); }, [chave]);
  if (valor) return <span className="text-xs text-gray-300">adiantamento para <b className="text-gray-100">{valor.id} · {valor.nome}</b> <button className="ml-1 text-prim-300 hover:text-white" onClick={() => onEscolher(null)}>trocar</button></span>;
  const procurar = async () => { if (busca.trim().length < 2) return; try { const r = await api.bxcAgentes({ tau: 'C', busca: busca.trim() }); setAchados(r.agentes || []); } catch { setAchados([]); } };
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    {opcoes.length > 1 && <select className="input py-0.5 text-xs w-auto" value="" onChange={e => { const o = opcoes.find(x => String(x.id) === e.target.value); if (o) onEscolher(o); }}><option value="">cliente do adiantamento…</option>{opcoes.map(o => <option key={o.id} value={o.id}>{o.id} · {o.nome}</option>)}</select>}
    <input className="input py-0.5 text-xs w-56" placeholder="buscar cliente (nome ou CNPJ) e Enter" value={busca} onChange={e => setBusca(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') procurar(); }} />
    {achados && (achados.length ? <select className="input py-0.5 text-xs w-auto" value="" onChange={e => { const a = achados.find(x => String(x.agn) === e.target.value); if (a) onEscolher({ id: a.agn, nome: a.nome }); }}><option value="">{achados.length} encontrado(s)…</option>{achados.map(a => <option key={a.agn} value={a.agn}>{a.agn} · {a.nome}</option>)}</select> : <span className="text-amber-300">nada encontrado</span>)}
  </div>;
}
function Encargos({ t }) {
  const j = Number(t.juros || 0), m = Number(t.multa || 0), d = Number(t.desconto || 0);
  if (!j && !m && !d) return <Pilula cls="text-gray-400 border-ink-600 bg-ink-700/60">sem encargos</Pilula>;
  return <>
    {j > 0 && <Pilula cls="text-amber-300 border-amber-700/40 bg-amber-900/30">juros {fmt(j)}</Pilula>}
    {m > 0 && <Pilula cls="text-amber-300 border-amber-700/40 bg-amber-900/30">multa {fmt(m)}</Pilula>}
    {d > 0 && <Pilula cls="text-sky-300 border-sky-700/40 bg-sky-900/30">desconto {fmt(d)}</Pilula>}
  </>;
}
function Modal({ titulo, children, onClose, acoes, largura = 'max-w-xl' }) {
  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className={`bg-ink-900 border border-ink-700 rounded-2xl shadow-2xl w-full max-h-[94vh] overflow-y-auto ${largura}`} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-6 pt-5 pb-3">
          <h3 className="text-lg font-semibold text-gray-100">{titulo}</h3>
          {onClose && <button className="text-gray-500 hover:text-white" onClick={onClose}><X size={20} /></button>}
        </div>
        <div className="px-6 pb-4 text-sm text-gray-300 space-y-3">{children}</div>
        {acoes && <div className="px-6 py-4 border-t border-ink-700 flex flex-wrap justify-end gap-2">{acoes}</div>}
      </div>
    </div>
  );
}
function Secao({ titulo, qt, aberta, onToggle, icone: I, children, nota }) {
  return (
    <section className="space-y-3">
      <button className="w-full flex items-center gap-2 text-left group" onClick={onToggle}>
        {aberta ? <ChevronDown size={16} className="text-gray-500" /> : <ChevronRight size={16} className="text-gray-500" />}
        {I && <I size={16} className="text-gray-400" />}
        <span className="text-sm font-semibold text-gray-200">{titulo}</span>
        <span className="text-xs text-gray-500">{fmtN(qt)}</span>
        {nota && <span className="text-xs text-gray-600 ml-2 hidden md:inline">{nota}</span>}
      </button>
      {aberta && <div className="space-y-2">{children}</div>}
    </section>
  );
}
function Resultado({ r }) {
  if (!r) return null;
  if (r.fase === 'rodando') return <div className="mt-3 text-sm text-prim-400 flex items-center gap-2"><Loader2 size={15} className="animate-spin" /> {r.simular ? 'validando no Mega…' : 'gravando no Mega…'}</div>;
  if (r.status === 'B') return <div className="mt-3 text-sm text-emerald-300 flex items-center gap-2"><CheckCircle2 size={15} /> Baixado e conciliado{r.lancto_fin ? ` · lançamento ${r.lancto_fin}` : ''}</div>;
  if (r.status === 'S') return <div className="mt-3 text-sm text-sky-300 flex items-center gap-2"><ShieldCheck size={15} /> Validado, nada gravado</div>;
  return <div className="mt-3 text-sm text-rose-300 flex items-start gap-2"><XCircle size={15} className="shrink-0 mt-0.5" /> <span>{r.mensagem || 'Recusado pelo Mega.'}</span></div>;
}

export default function BaixarConciliar() {
  const user = getSession()?.user;
  const liberaDireto = podeVerModulo(user, 'LIBERA_ENCARGOS');
  const [contas, setContas]   = useState(null);
  const [conta, setConta]     = useState(null);
  const [tipo, setTipo]       = useState('T');
  const [ini, setIni]         = useState(isoDia(15));
  const [fim, setFim]         = useState(isoDia(0));
  const [busca, setBusca]     = useState('');
  const [dados, setDados]     = useState(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro]       = useState('');
  const [marcados, setMarcados] = useState(new Set());
  const [foraLote, setForaLote] = useState(new Set());   // [30/11/2026] itens de Conciliar que a usuaria tirou do "Conciliar marcados"
  const [abertos, setAbertos] = useState(new Set());
  const [edits, setEdits]     = useState({});       // id -> { tit: { lancto: {juros,multa,desconto} }, comp }
  const [res, setRes]         = useState({});       // ref -> { fase, simular, status, mensagem, lancto_fin }
  const [rodando, setRodando] = useState(false);
  const [confirma, setConfirma] = useState(null);   // { payloads, fn, titulo, texto, fase, recusas, validos }
  const [secoes, setSecoes]   = useState({ chdev: true, decidir: true, real: true, lote: true, conciliar: true, info: false, feitas: true });
  const [feitas, setFeitas]   = useState([]);
  const [modal, setModal]     = useState(null);     // { tipo: 'encargos'|'pedido'|'ignorar'|'desfazer', ... }
  const [filtroPool, setFiltroPool] = useState({});   // [23/11] conta de loja: filtro da lista de lancamentos do Mega
  const [escolha, setEscolha] = useState({});       // id -> Set(lancto) na seção Decidir
  const [somaLin, setSomaLin] = useState({});       // [02/12/2026] conta de loja: id -> Set(cba) de OUTRAS linhas do banco somadas a esta
  const [filtroLin, setFiltroLin] = useState({});   // [02/12/2026] filtro da lista "somar com outra linha do banco"
  const [trocar, setTrocar] = useState(new Set());  // [03/12/2026] conta de loja: itens de Conciliar em que a usuaria troca os lancamentos sugeridos
  const [periodo, setPeriodo] = useState({});       // [03/12/2026] conta de loja: id -> { de, ate } das duas listas (padrao: o dia da linha do banco)
  const [manual, setManual]   = useState({});       // [28/10/2026] id -> títulos escolhidos no painel de busca (o item vira "pronto")
  const [difCli, setDifCli]   = useState({});       // [04/12/2026] id -> { id, nome } cliente do adiantamento da diferenca (sql/60)
  const [difAdto, setDifAdto] = useState({});
  const [difDesc, setDifDesc] = useState({});
  const [restoFora, setRestoFora] = useState({});   // [04/12/2026] id -> Set(lancto) restos que a usuaria desmarcou (sql/62)       // [04/12/2026] id -> valor: titulos da busca com a falta do banco como desconto 608 (sql/61)       // [04/12/2026] id -> valor: titulos da busca com a sobra do banco como adiantamento (nao juros)
  const [lanc, setLanc]       = useState({});       // [28/10/2026] id -> { tipo: ADCLI|ADFOR|TRANSF, agn, nome, classe, ccusto, cba2, conta_nome } (flag marcada)
  const fileRef = useRef(null);
  const alvoArquivo = useRef(null);

  useEffect(() => {
    api.bxcContas().then(r => {
      const cs = (r.contas || []).filter(c => c.ativa !== 'N' && c.ativa !== false);
      setContas(cs);
      if (!conta && cs.length) setConta([...cs].sort((a, b) => (b.pendentes || 0) - (a.pendentes || 0))[0].agn_id);
    }).catch(() => { setContas([]); setErro('Não consegui carregar as contas.'); });
  }, []);

  async function carregar() {
    if (!conta) return;
    setCarregando(true); setErro('');
    try {
      const [d, f] = await Promise.all([api.bxcPendentes({ conta, tipo, ini, fim }), api.bxcFeitas({ dias: 1, conta }).catch(() => ({ itens: [] }))]);
      setDados(d); setFeitas(f.itens || []); setRes({});
      const vivosL = new Set((d.itens || []).filter(i => i.sugestao).map(i => i.id));
      setLanc(l => Object.fromEntries(Object.entries(l).filter(([id]) => vivosL.has(id))));
      setMarcados(new Set([...(d.itens || []).filter(i => i.situacao === 'pronto' && !bloqueado(i)).map(i => i.id), ...Object.keys(lanc).filter(id => vivosL.has(id))]));
      // títulos escolhidos à mão: refaz saldo e pedido de liberação (o motor não conhece esses títulos); some o que a linha já não tem
      const vivos = new Set((d.itens || []).map(i => i.id)), novo = {};
      for (const [id, tits] of Object.entries(manual)) {
        if (!vivos.has(id) || !tits.length) continue;
        try {
          const r = await api.bxcTitulos({ tipo: tits[0].tipo_item, org: tits[0].org, lanctos: tits.map(t => t.lancto).join(',') });
          novo[id] = tits.map(t => { const x = (r.titulos || []).find(y => y.lancto === t.lancto && y.seq === t.seq); return x ? { ...t, saldo: x.saldo, pedido: x.pedido, bloqueio: x.bloqueio } : null; }).filter(Boolean);
        } catch { novo[id] = tits; }
      }
      setManual(novo);
    } catch (e) { setErro(e.message || 'Falha ao consultar o Mega.'); setDados(null); }
    finally { setCarregando(false); }
  }
  useEffect(() => { carregar(); }, [conta, tipo, ini, fim]);

  const bloqueado = item => (item.titulos || []).some(t => (t.pedido && t.pedido.status === 'P') || t.bloqueio);
  const q = useMemo(() => termosBusca(busca), [busca]); // [11/12/2026] data dd/mm/aaaa, valor 1.234,56, sem acento, varias palavras
  // [28/10/2026] item de conciliacao nivel 3 (possivel lancamento) tambem pode ir para a busca: D = pagar, C = receber
  const tipoTit = i => ['P', 'R'].includes(i.tipo) ? i.tipo : (i.linhas?.[0]?.natureza === 'C' ? 'R' : 'P');
  // [23/11/2026] conta de loja: a entrada nunca baixa titulo (a baixa automatica do varejo ja baixou), entao sem "Buscar no contas a receber"
  const buscavel = i => !i.loja && (['P', 'R'].includes(i.tipo) || (i.situacao === 'conciliar' && i.nivel === 3));
  const itens = useMemo(() => (dados?.itens || []).map(i => lanc[i.id] ? { ...i, tipo: 'L', situacao: 'pronto', confianca: 'manual', titulos: [], candidatos: [], movs: [], motivo: LANC[lanc[i.id].tipo] }
    : manual[i.id]?.length ? { ...i, tipo: tipoTit(i), situacao: 'pronto', confianca: 'manual', titulos: manual[i.id], candidatos: [], motivo: 'Títulos escolhidos na busca' } : i).filter(i => casaBusca(textoBusca([i.linhas, i.titulos?.map(t => [t.agn_nome, t.doc, t.valor, t.vencto])]), q)), [dados, q, manual, lanc]);
  const por = s => itens.filter(i => i.situacao === s);
  const prontos = por('pronto'), decidir = por('decidir'), reais = por('real'), lotes = por('lote'), conciliar = por('conciliar');
  // [03/11/2026] cheque recebido devolvido (CHRD) tem secao propria e aberta: dentro de Informativos (fechada) parecia ter sumido
  const chdevs = por('informativo').filter(i => i.chdev), infos = por('informativo').filter(i => !i.chdev);
  const selecionados = prontos.filter(i => marcados.has(i.id) && res[i.id]?.status !== 'B');
  const somaSel = selecionados.reduce((s, i) => s + Number(i.valor_banco || 0), 0);
  const contaAtual = contas?.find(c => c.agn_id === conta);

  // título com os encargos editados nesta tela (o dinheiro do banco não muda; o principal se ajusta)
  // [10/11/2026 - Alexandre Carvalho] pedido de encargos LIBERADO manda: usa os valores liberados mesmo sem edicao local.
  // Antes, recarregar a tela depois da liberacao perdia o juros (Quality, IMPCREC 12968/003: juros 99,56 liberado,
  // baixa saiu com juros 0 e o pedido ficou como usado). O servidor tambem confere o pedido sempre.
  const titEditado = (item, t) => {
    const ped = t.pedido?.status === 'L' ? t.pedido : null;
    const e = ped || edits[item.id]?.tit?.[t.lancto];
    if (!e) return { ...t };
    const juros = r2(e.juros), multa = r2(e.multa), desconto = r2(e.desconto);
    return { ...t, juros, multa, desconto, valor: r2(parcelaBanco(t) - juros - multa) };
  };
  const payloadBaixa = item => ({
    ref: item.id, tipo: item.tipo, conta, data: item.data, tpd_fin: item.tpd_fin, doc_fin: item.doc_fin,
    hist: (item.linhas || []).map(l => l.historico).join(' | ').slice(0, 120),
    cbas: (item.linhas || []).map(l => l.cba),
    titulos: (item.titulos || []).map(t => { const x = titEditado(item, t); return { seq: x.seq, lancto: x.lancto, valor: x.valor, juros: x.juros, multa: x.multa, desconto: x.desconto, ped_id: x.pedido?.status === 'L' ? x.pedido.id : undefined }; }),
    comp_id: edits[item.id]?.comp?.comp_id,
    ...(difAdto[item.id] ? { adto_valor: difAdto[item.id], adto_agn: difCli[item.id]?.id } : {}),   // [04/12/2026] sql/60 (sem cliente a API recusa com mensagem)
    ...(difDesc[item.id] ? { desc_acao: 608 } : {})                                                  // [04/12/2026] sql/61
  });

  // executa uma lista: valida tudo (simular) -> mostra recusas -> grava os válidos
  async function rodar(payloads, fn, simular) {
    const saida = [];
    for (const p of payloads) {
      setRes(r => ({ ...r, [p.ref]: { fase: 'rodando', simular } }));
      try {
        const { _fn, ...corpo } = p;                         // [28/10/2026] item de lançamento pelo extrato vai para /bxc/lancar
        const out = await (_fn || fn)({ simular, itens: [corpo] });
        const x = out.resultados?.[0] || { status: 'X', mensagem: 'O servidor não devolveu resultado.' };
        setRes(r => ({ ...r, [p.ref]: { fase: 'fim', simular, ...x } })); saida.push({ ...p, ...x });
      } catch (e) {
        // [12/11/2026] o texto legivel vem em e.detalhe (e.message e o codigo, ex.: 'Bad Request'); limite de lista vira frase em portugues
        const lim = /titulos must NOT have more than (\d+) items/.exec(e.detalhe || '');
        const x = { status: 'X', mensagem: lim ? `Mais de ${lim[1]} títulos numa só baixa. Divida a baixa ou faça pelo Mega e concilie aqui.` : (e.detalhe || e.message || 'Falha ao falar com o servidor.') };
        setRes(r => ({ ...r, [p.ref]: { fase: 'fim', simular, ...x } })); saida.push({ ...p, ...x });
      }
    }
    return saida;
  }
  const pedirConfirmacao = (payloads, fn, titulo, texto) => setConfirma({ payloads, fn, titulo, texto, fase: 'perguntar' });
  async function confirmar() {
    const c = confirma; if (!c) return;
    setRodando(true);
    if (c.fase === 'perguntar') {
      const sim = await rodar(c.payloads, c.fn, true);
      const recusas = sim.filter(x => x.status !== 'S'), validos = c.payloads.filter(p => sim.find(x => x.ref === p.ref)?.status === 'S');
      if (recusas.length) { setConfirma({ ...c, fase: 'simulado', recusas, validos }); setRodando(false); return; }
      await rodar(validos, c.fn, false);
    } else {
      await rodar(c.validos, c.fn, false);
    }
    setConfirma(null); setRodando(false);
    await carregar();
  }

  // ações
  const payloadLanc = item => { const x = lanc[item.id]; return { _fn: api.bxcLancar, ref: item.id, cba: item.linhas[0]?.cba, tipo: x.tipo, agn: x.tipo === 'TRANSF' ? x.conta : x.agn, cba2: x.cba2 || null, classe: x.classe || null, ccusto: x.ccusto || null, fil: x.fil || null, fil2: x.fil2 || null }; };
  const baixarSelecionados = () => pedirConfirmacao(selecionados.map(i => (lanc[i.id] ? payloadLanc(i) : payloadBaixa(i))), api.bxcExecutar, `Baixar e conciliar ${fmtN(selecionados.length)} item(ns)?`, `${fmt(somaSel)} na conta ${contaAtual?.nome || conta}. Cada item vira baixa no Mega, na data do banco, já conciliada com a linha do extrato. Primeiro valido tudo; só gravo o que passar.`);
  // [03/11/2026] cheque recebido devolvido: 971 conciliada + reabre as parcelas que o cheque baixou (a nova baixa e do usuario, como hoje)
  const tratarChdev = item => { const d = item.chdev, ch = d.cheque;
    pedirConfirmacao([{ ref: item.id, cba: item.linhas[0]?.cba, cheque: ch.seq }], api.bxcChdev, 'Tratar a devolução do cheque?',
      `${fmt(item.valor_banco)} · cheque ${d.banco}/${d.numero} de ${ch.nome}, alínea ${d.alinea}. Lança a ação 971 já conciliada com esta linha${d.titulos.length ? ` e reabre ${d.titulos.join(', ')}` : ''}. A nova baixa dessas parcelas é feita como hoje.`); };
  const lancarReal = item => pedirConfirmacao([{ ref: item.id, cba: item.linhas[0]?.cba, dep_id: item.depara?.id, hist: item.linhas[0]?.historico }], api.bxcReal, 'Lançar no Mega?', `${fmt(item.valor_banco)} · ${item.linhas[0]?.historico} → ${item.depara?.descricao || 'de-para'}. Nasce o lançamento avulso já conciliado.`);
  // [23/11/2026] conta de loja: a usuaria marca os lancamentos do Mega que somam a linha (como a conciliacao manual do Mega)
  // [02/12/2026] + outras linhas do banco marcadas em "Somar com outra linha do banco" (cliente pagou um pedido em 2 PIX: N linhas x 1 baixa).
  // A CCS_P_GFIN_BXC_CONC ja aceita N x M e confere soma, natureza, conta e janela de datas; aqui so passa as linhas a mais.
  // [04/12/2026] + descontos: restos ate 0,99 das notas dos lancamentos marcados viram desconto 608 na mesma operacao (sql/62); o titulo quita
  const conciliarEscolhidos = (item, movs, extras = [], descontos = []) => { const ls = [...(item.linhas || []), ...extras], tot = r2(ls.reduce((s, l) => s + Number(l.valor || 0), 0)), td = r2(descontos.reduce((s, d) => s + d.saldo, 0));
    pedirConfirmacao([{ ref: item.id, conta, movs: movs.map(m => ({ seq: m.seq, lancto: m.lancto })), cbas: ls.map(l => l.cba), ...(descontos.length ? { descontos: descontos.map(d => ({ seq: d.seq, lancto: d.lancto, valor: d.saldo })) } : {}) }], api.bxcConciliar,
      descontos.length ? 'Conciliar e Lançar Diferença Desconto?' : 'Conciliar no Mega?',
      `${fmtN(movs.length)} lançamento(s) do Mega × ${fmtN(ls.length)} linha(s) do extrato · ${fmt(tot)}. ${descontos.length ? `E desconto 608 (classe 468, CC 311) de ${fmt(td)} em ${descontos.map(d => `${d.doc}/${d.parcela} ${fmt(d.saldo)}`).join(', ')}: os títulos ficam quitados.` : 'Não baixa nada: só concilia.'}`); };
  const restosDe = movs => { const m = new Map(); for (const x of movs) for (const r of (x.restos || [])) if (!m.has(r.lancto)) m.set(r.lancto, r); return [...m.values()]; };
  // [02/12/2026] linhas do banco de OUTROS itens que podem somar com esta: mesma natureza, ate 5 dias (a procedure confere a janela de novo)
  const difDias = (a, b) => Math.round((new Date(`${String(a).slice(0, 10)}T12:00:00Z`) - new Date(`${String(b).slice(0, 10)}T12:00:00Z`)) / 864e5);
  // [03/12/2026] pedido da Quality: as listas do cartao de loja mostram so o DIA da linha do banco; "de - ate" amplia, ate a janela de 5 dias
  // (o motor so traz lancamentos a +-5 dias e a CCS_P_GFIN_BXC_CONC recusa lote com datas a mais de BXC_JANELA_DIAS de distancia)
  const JAN_LOJA = 5;
  // [03/12/2026] lista do cartao de loja: a do proprio item (Decidir) ou, no Conciliar com "Trocar", a movs_loja da resposta (sem os de outro item)
  const poolDe = item => item.movs_pool || (dados?.movs_loja || []).filter(m => (!m.dono || m.dono === item.id) && Math.abs(difDias(m.data, item.data)) <= JAN_LOJA)
    .sort((a, b) => Math.abs(difDias(a.data, item.data)) - Math.abs(difDias(b.data, item.data)) || b.vl - a.vl);
  const modoLoja = item => item.loja && !item.depdin && (item.situacao === 'decidir' || trocar.has(item.id));
  const perDe = item => { const d = String(item.data).slice(0, 10); return periodo[item.id] || { de: d, ate: d }; };
  const noPer = (data, p) => { const d = String(data).slice(0, 10); return d >= p.de && d <= p.ate; };
  const linhasOutras = item => { const nat = item.linhas?.[0]?.natureza, proprias = new Set((item.linhas || []).map(l => l.cba)), vistas = new Set();
    return (dados?.itens || []).filter(o => o.id !== item.id && !o.depdin && !o.chdev && res[o.id]?.status !== 'B').flatMap(o => o.linhas || [])
      .filter(l => { if (proprias.has(l.cba) || vistas.has(l.cba)) return false; vistas.add(l.cba); return l.natureza === nat && Math.abs(difDias(l.data, item.data)) <= 5; })
      .sort((a, b) => Math.abs(difDias(a.data, item.data)) - Math.abs(difDias(b.data, item.data)) || Number(b.valor) - Number(a.valor)); };
  // [23/11/2026] deposito em dinheiro do dia (loja): as linhas DEP DIN marcadas (padrao: todas) viram uma 712 da conta do dinheiro, ja conciliada
  const linhasDepdin = item => { const des = escolha[item.id] || new Set(); return (item.linhas || []).filter(l => !des.has(l.cba)); };
  const lancarDepdin = item => { const ls = linhasDepdin(item), soma = r2(ls.reduce((s, l) => s + Number(l.valor || 0), 0)), c = item.depdin?.conta;
    pedirConfirmacao([{ ref: item.id, cbas: ls.map(l => l.cba) }], api.bxcDepdin, 'Lançar o depósito em dinheiro?',
      `${fmt(soma)} · ${fmtN(ls.length)} depósito(s) de ${fmtBr(item.data)}. Nasce a transferência (712) da conta ${c?.agn || ''} ${c?.nome || ''} para esta conta, já conciliada com essas linhas. Complemento: ${c?.compl || ''} - DEP DIN ${fmtBr(item.data)}.`); };
  // [30/11/2026] CONCILIAR MARCADOS (Alexandre: "acertar todos de uma vez"): os itens da secao Conciliar que o motor ja marcou (nivel 1/2, com
  // lancamento escolhido) e que a usuaria nao tirou do lote. Mesma /bxc/conciliar de cada item: simula todos, mostra as recusas, grava os validos.
  // Nao baixa nada. Nivel 3 (candidatos, sem lancamento escolhido) e a soma do mesmo dia sem fornecedor comum (desmarcada) ficam de fora.
  const noLote = i => i.selecionado && (i.movs || []).length > 0 && res[i.id]?.status !== 'B' && !trocar.has(i.id);
  const loteConc = [...lotes, ...conciliar].filter(i => noLote(i) && !foraLote.has(i.id));
  const somaLoteConc = r2(loteConc.reduce((s, i) => s + Number(i.valor_banco || 0), 0));
  const conciliarMarcados = () => pedirConfirmacao(loteConc.map(i => ({ ref: i.id, conta, movs: i.movs.map(m => ({ seq: m.seq, lancto: m.lancto })), cbas: (i.linhas || []).map(l => l.cba) })),
    api.bxcConciliar, `Conciliar ${fmtN(loteConc.length)} item(ns) no Mega?`, `${fmt(somaLoteConc)} na conta ${contaAtual?.nome || conta}. Não baixa nada: só liga ao extrato os lançamentos que já estão no Mega. Antes de gravar, cada item é conferido; o que o Mega recusar aparece e fica de fora.`);
  const conciliarItem = item => pedirConfirmacao([{ ref: item.id, conta, movs: (item.movs || []).map(m => ({ seq: m.seq, lancto: m.lancto })), cbas: (item.linhas || []).map(l => l.cba) }], api.bxcConciliar, 'Conciliar no Mega?', `${fmtN(item.movs?.length || 0)} lançamento(s) × ${fmtN(item.linhas?.length || 0)} linha(s) do extrato · ${fmt(item.valor_banco)}.`);
  // [04/12/2026] "LANCAR DIFERENCA ADTO" (sql/60): banco maior que o Mega -> adiantamento de cliente (704, classe 505, CC 196) SO da diferenca,
  // conciliado junto. Loja: com os lancamentos marcados (/bxc/lancar valor + movs_conc). Industria: com a baixa dos titulos (/bxc/executar adto_*).
  const lancarDifLoja = (item, movs, dif) => { const c = difCli[item.id], soma = r2(movs.reduce((s, m) => s + Number(m.vl || 0), 0));
    pedirConfirmacao([{ _fn: api.bxcLancar, ref: item.id, cba: item.linhas[0]?.cba, tipo: 'ADCLI', agn: c.id, valor: dif, movs_conc: movs.map(m => ({ seq: m.seq, lancto: m.lancto })), hist: `ADIANTAMENTO DE CLIENTE - DIFERENCA (MEGA ${valBr(soma)})` }],
      api.bxcLancar, 'Lançar Diferença Adto?', `Banco ${fmt(item.valor_banco)} − ${fmtN(movs.length)} lançamento(s) do Mega ${fmt(soma)} = adiantamento de cliente de ${fmt(dif)} para ${c.id} · ${c.nome} (ação 704, classe 505, CC 196). A linha do extrato fica conciliada com os lançamentos marcados e o adiantamento.`); };
  function decidirBaixarDif(item) {
    const sel = escolha[item.id] || new Set(), c = difCli[item.id];
    const tits = (item.candidatos || []).filter(x => sel.has(x.lancto)).map(x => ({ seq: x.seq, lancto: x.lancto, valor: r2(x.saldo), juros: 0, multa: 0, desconto: 0 }));
    const soma = r2(tits.reduce((s, t) => s + t.valor, 0)), dif = r2(Number(item.valor_banco) - soma);
    if (!tits.length || dif <= 0.005 || !c) return;
    pedirConfirmacao([{ ...payloadBaixa(item), titulos: tits, adto_agn: c.id, adto_valor: dif }], api.bxcExecutar, 'Baixar e Lançar Diferença Adto?',
      `${fmt(item.valor_banco)}: ${fmtN(tits.length)} título(s) quitado(s) (${fmt(soma)}) + adiantamento de cliente de ${fmt(dif)} para ${c.id} · ${c.nome} (ação 704, classe 505, CC 196). Tudo conciliado junto com a linha do extrato.`);
  }
  // [04/12/2026] "LANCAR DIFERENCA DESCONTO" (sql/61): banco MENOR que os titulos ate 0,99 -> quita os titulos e a falta vira desconto
  // na acao 608 (Desconto Concedido CRE, classe 468, CC 311) no ultimo titulo por vencimento.
  const DESC_MAX = 0.99;
  function decidirBaixarDesc(item) {
    const sel = escolha[item.id] || new Set();
    const cands = (item.candidatos || []).filter(c => sel.has(c.lancto)).sort((a, b) => String(a.venc).localeCompare(String(b.venc)));
    const soma = r2(cands.reduce((s2, c) => s2 + Number(c.saldo || 0), 0)), dif = r2(soma - Number(item.valor_banco));
    if (!cands.length || dif <= 0.005 || dif > DESC_MAX + 0.0001) return;
    const tits = cands.map((c, i) => { const ult = i === cands.length - 1; return { seq: c.seq, lancto: c.lancto, valor: ult ? r2(Number(c.saldo) - dif) : r2(c.saldo), juros: 0, multa: 0, desconto: ult ? dif : 0 }; });
    if (tits[tits.length - 1].valor <= 0) return;
    const u = cands[cands.length - 1];
    pedirConfirmacao([{ ...payloadBaixa(item), titulos: tits, desc_acao: 608 }], api.bxcExecutar, 'Baixar e Lançar Diferença Desconto?',
      `${fmt(item.valor_banco)} quita ${fmtN(tits.length)} título(s) (${fmt(soma)}) com desconto de ${fmt(dif)} em ${u.doc}/${u.parcela} (ação 608 Desconto Concedido, classe 468, CC 311). Tudo conciliado com a linha do extrato.`);
  }
  function decidirBaixar(item) {
    const sel = escolha[item.id] || new Set();
    const cands = (item.candidatos || []).filter(c => sel.has(c.lancto)).sort((a, b) => String(a.venc).localeCompare(String(b.venc)));
    let resta = r2(item.valor_banco); const tits = [];
    // [03/11/2026] 1 titulo escolhido cujos encargos calculados fecham com o banco (ex.: gemeo de filial com desconto 4,00): baixa com esses encargos
    const c1 = cands.length === 1 ? cands[0] : null;
    if (c1 && Math.abs(r2(Number(c1.valor || 0) + Number(c1.juros || 0) + Number(c1.multa || 0)) - resta) < 0.005 && (c1.juros || c1.multa || c1.desconto)) {
      tits.push({ seq: c1.seq, lancto: c1.lancto, valor: r2(c1.valor), juros: r2(c1.juros || 0), multa: r2(c1.multa || 0), desconto: r2(c1.desconto || 0) }); resta = 0;
    }
    for (const c of (tits.length ? [] : cands)) { const v = r2(Math.min(Number(c.saldo || 0), resta)); if (v > 0) { tits.push({ seq: c.seq, lancto: c.lancto, valor: v, juros: 0, multa: 0, desconto: 0 }); resta = r2(resta - v); } }
    if (resta > 0.005 || !tits.length) return;
    pedirConfirmacao([{ ...payloadBaixa(item), titulos: tits }], api.bxcExecutar, 'Baixar com os títulos escolhidos?', `${fmt(item.valor_banco)} em ${fmtN(tits.length)} título(s)${tits.some(t => t.desconto > 0 || t.juros > 0 || t.multa > 0) ? ` · encargos pela regra do título (juros ${fmt(tits[0].juros)} · multa ${fmt(tits[0].multa)} · desconto ${fmt(tits[0].desconto)})` : tits.some((t, i) => t.valor < Number(cands[i]?.saldo || 0)) ? ' · o último fica com saldo (baixa parcial)' : ''}.`);
  }
  // [28/10/2026] títulos vindos do painel de busca: soma ≥ banco → o último fica parcial; soma < banco → a diferença vira juros no último
  // (precisa de "Editar encargos" ou do pedido de liberação, como qualquer encargo fora da regra; o servidor confere de novo).
  function usarTitulos(item, sel, modo = '') {   // [04/12/2026] modo: '' | 'adto' (sql/60) | 'desc' (sql/61)
    const comoAdto = modo === 'adto';
    const ord = [...sel].sort((a, b) => String(a.venc).localeCompare(String(b.venc)) || a.lancto - b.lancto);
    let resta = r2(item.valor_banco); const tits = [];
    for (const t of ord) {
      const v = r2(Math.min(Number(t.saldo || 0), resta)); if (v <= 0) break;
      tits.push({ ...t, tipo_item: item.tipo, valor: v, juros: 0, multa: 0, desconto: 0, calc: { juros: 0, multa: 0, desconto: 0 } }); resta = r2(resta - v);
    }
    // [04/12/2026] "Lancar Diferenca Desconto": o que falta no ultimo titulo (ate 0,99) vira desconto 608 e ele quita
    const falta = tits.length ? r2(Number(tits[tits.length - 1].saldo || 0) - tits[tits.length - 1].valor) : 0;
    if (modo === 'desc' && falta > 0.005 && falta <= 0.99 + 0.0001) { tits[tits.length - 1].desconto = falta; setDifDesc(d => ({ ...d, [item.id]: falta })); }
    else setDifDesc(d => { const n = { ...d }; delete n[item.id]; return n; });
    // [04/12/2026] "Lancar Diferenca Adto": a sobra vira adiantamento de cliente (sql/60) em vez de juros no ultimo titulo
    if (comoAdto && resta > 0.005 && tits.length) {
      setDifAdto(d => ({ ...d, [item.id]: resta }));
      const cs = clientesDe(tits.map(t => ({ id: t.agn_id, nome: t.agn_nome }))); if (cs.length === 1) setDifCli(x => ({ ...x, [item.id]: cs[0] }));
    } else {
      setDifAdto(d => { const n = { ...d }; delete n[item.id]; return n; });
      if (resta > 0.005 && tits.length) { const u = tits[tits.length - 1]; u.juros = resta; }
    }
    setManual(m => ({ ...m, [item.id]: tits }));
    setEdits(e => { const n = { ...e }; if (n[item.id]) delete n[item.id].tit; return n; });
    setMarcados(m => { const n = new Set(m); n.add(item.id); return n; });
    setAbertos(a => { const n = new Set(a); n.add(item.id); return n; });
    setModal(null);
  }
  const usarLanc = (item, x) => {
    setLanc(l => ({ ...l, [item.id]: x })); setManual(m => { const n = { ...m }; delete n[item.id]; return n; });
    setMarcados(m => { const n = new Set(m); n.add(item.id); return n; }); setModal(null);
  };
  const desfazerEscolha = item => { setDifDesc(d => { const n = { ...d }; delete n[item.id]; return n; }); setDifAdto(d => { const n = { ...d }; delete n[item.id]; return n; }); setManual(m => { const n = { ...m }; delete n[item.id]; return n; }); setLanc(l => { const n = { ...l }; delete n[item.id]; return n; }); setMarcados(m => { const n = new Set(m); n.delete(item.id); return n; }); };
  async function ignorar(item, motivo) {
    setRodando(true);
    try { for (const l of item.linhas || []) await api.bxcIgnorar(l.cba, motivo); } catch (e) { setErro(e.message); }
    setModal(null); setRodando(false); await carregar();
  }
  async function desfazer(f) {
    setRodando(true);
    try { const r = await api.bxcEstornar(f.log_id); if (!r.ok) setErro(r.log?.mensagem || 'O Mega não deixou desfazer.'); } catch (e) { setErro(e.message); }
    setModal(null); setRodando(false); await carregar();
  }
  async function anexar(file) {
    const item = alvoArquivo.current; if (!item || !file) return;
    const fd = new FormData(); fd.append('arquivo', file); fd.append('cba', item.linhas[0]?.cba ?? ''); fd.append('valor_esperado', String(item.valor_banco));
    setRodando(true);
    try { const r = await api.bxcComprovante(fd); setEdits(e => ({ ...e, [item.id]: { ...e[item.id], comp: r } })); }
    catch (e) { setErro(e.message || 'Falha ao ler o comprovante.'); }
    setRodando(false);
  }
  function salvarEncargos(item, t, v) {
    const juros = r2(v.juros), multa = r2(v.multa), desconto = r2(v.desconto);
    const principal = r2(parcelaBanco(t) - juros - multa);
    if (principal <= 0) return 'O principal ficaria zero ou negativo.';
    if (principal + desconto > Number(t.saldo || 0) + 0.005) return `Principal + desconto (${fmt(principal + desconto)}) passa do saldo do título (${fmt(t.saldo)}).`;
    setEdits(e => ({ ...e, [item.id]: { ...e[item.id], tit: { ...(e[item.id]?.tit || {}), [t.lancto]: { juros, multa, desconto } } } }));
    setModal(null); return '';
  }
  async function pedirLiberacao(item, t, v, motivo) {
    setRodando(true);
    try {
      await api.bxcPedidoCriar({ tipo: item.tipo, org: t.org, seq: t.seq, lancto: t.lancto, cba: item.linhas[0]?.cba, saldo: t.saldo, valor_banco: parcelaBanco(t),
        calc: t.calc || { juros: t.juros, multa: t.multa, desconto: t.desconto }, pedido: { juros: r2(v.juros), multa: r2(v.multa), desconto: r2(v.desconto) }, motivo });
      setModal(null);
    } catch (e) { setErro(e.message || 'Não consegui registrar o pedido.'); }
    setRodando(false); await carregar();
  }
  const toggle = (set, id) => { const n = new Set(set); n.has(id) ? n.delete(id) : n.add(id); return n; };

  // ---------------------------------------------------------------------------------------------------- cartão de item
  function Titulo({ item, t, compacto }) {
    const x = titEditado(item, t);
    const ped = t.pedido;
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="text-gray-100 truncate max-w-[260px]" title={t.agn_nome}>{t.agn_nome}</span>
        <span className="font-mono text-gray-400">{t.doc}/{t.parcela}</span>
        <Fil f={t.fil_id} /><span className="text-gray-500 text-xs">venc. {fmtBr(t.venc)}</span>
        {!compacto && <span className="text-gray-500 text-xs">saldo {fmt(t.saldo)}{x.valor < Number(t.saldo || 0) - 0.005 && !x.desconto ? ' · parcial' : ''}</span>}
        <Encargos t={x} />
        {edits[item.id]?.tit?.[t.lancto] && <Pilula cls="text-prim-400 border-prim-600/40 bg-ink-700/60">editado</Pilula>}
        {ped?.status === 'P' && <Pilula cls="text-amber-300 border-amber-700/40 bg-amber-900/30"><Clock3 size={11} className="mr-1" /> aguardando liberação</Pilula>}
        {ped?.status === 'L' && <Pilula cls="text-emerald-300 border-emerald-700/40 bg-emerald-900/30">liberado</Pilula>}
        {ped?.status === 'N' && <Pilula cls="text-rose-300 border-rose-700/40 bg-rose-900/30">liberação negada</Pilula>}
        {t.bloqueio && <Pilula cls="text-rose-300 border-rose-700/40 bg-rose-900/30">bloqueado: {t.bloqueio}</Pilula>}
      </div>
    );
  }
  function Linhas({ item }) {
    return (
      <div className="text-xs text-gray-400 space-y-0.5">
        {(item.linhas || []).map(l => <div key={l.cba} className="flex gap-3"><span className="font-mono text-gray-500 w-20">{fmtBr(l.data)}</span><span className="text-gray-300 flex-1 truncate">{l.historico}</span>{l.documento && <span className="font-mono text-gray-600">{l.documento}</span>}<span className={`font-mono ${l.natureza === 'D' ? 'text-rose-300' : 'text-emerald-300'}`}>{fmt(l.valor)}</span></div>)}
      </div>
    );
  }
  // [28/10/2026] flags "Lançar como ..." (desligadas; o robô nunca usa). Marcar abre a confirmação do agente/classe; desmarcar volta ao robô.
  function OpcoesLanc({ item }) {
    const s = item.sugestao, atual = lanc[item.id]?.tipo;
    if (!s || res[item.id]?.status === 'B') return null;
    const entrada = item.linhas?.[0]?.natureza === 'C';
    const op = [s.transf ? ['TRANSF', `Lançar Transferência entre contas (${entrada ? 'vinda de' : 'para'} ${s.transf.conta_nome})`] : s.transf_manual && ['TRANSF', 'Lançar Transferência entre contas (escolher a conta)'], s.adcli && ['ADCLI', 'Lançar como Adiantamento de Cliente'], s.adcliind && ['ADCLIIND', 'Lançar como Adiantamento de Cliente - Recebimento Indevido'], s.recdesp && ['RECDESP', `Lançar como Recuperação de Despesas${s.recdesp.regra ? ` (regra: ${s.recdesp.regra})` : ''}`], s.adfor && ['ADFOR', 'Lançar como Adiantamento a Fornecedor']].filter(Boolean);
    const abrir = tp => {
      const b = tp === 'TRANSF' ? (s.transf || { conta: null, conta_nome: '', cba2: null, data: null, ccusto: s.transf_manual?.ccusto ?? 215, manual: true }) : ({ ADCLI: s.adcli, ADFOR: s.adfor, ADCLIIND: s.adcliind, RECDESP: s.recdesp })[tp];
      setModal({ tipo: 'lancar', item, lt: tp, v: tp === 'TRANSF' ? { tipo: tp, conta: b.conta, conta_nome: b.conta_nome, cba2: b.cba2, data2: b.data, ccusto: b.ccusto, manual: !!b.manual }
        : { tipo: tp, agn: b.agn, nome: b.nome, classe: b.classe, ccusto: b.ccusto, regra: b.regra || null } });
    };
    return <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1.5">{op.map(([tp, txt]) => (
      <label key={tp} className="inline-flex items-center gap-1.5 text-xs text-gray-300 cursor-pointer">
        <input type="checkbox" className="accent-prim-500" checked={atual === tp} disabled={rodando} onChange={() => (atual === tp ? desfazerEscolha(item) : abrir(tp))} /> {txt}
      </label>))}</div>;
  }
  function Card({ item, acao }) {
    const aberto = abertos.has(item.id), r = res[item.id], feito = r?.status === 'B';
    const pronto = item.situacao === 'pronto', blq = bloqueado(item);
    const nat = item.linhas?.[0]?.natureza || (item.tipo === 'P' ? 'D' : 'C');
    return (
      <div className={`card p-4 transition ${feito ? 'opacity-60' : ''} ${pronto && marcados.has(item.id) && !feito ? 'border-prim-600/40' : ''}`}>
        <div className="flex flex-wrap sm:flex-nowrap items-start gap-x-4 gap-y-2">
          {pronto && <input type="checkbox" className="accent-prim-500 w-5 h-5 mt-1 shrink-0" checked={feito || (marcados.has(item.id) && !blq)} disabled={feito || rodando || blq} onChange={() => setMarcados(m => toggle(m, item.id))} />}
          <div className="w-20 shrink-0 pt-0.5 text-sm text-gray-400 font-mono">{fmtBr(item.data)}</div>
          <div className="flex-1 min-w-[200px]">
            <div className="text-gray-100 truncate" title={item.linhas?.map(l => l.historico).join(' | ')}>{item.linhas?.[0]?.historico || '—'}{item.linhas?.length > 1 && <span className="text-gray-500 text-xs"> +{item.linhas.length - 1} linha(s)</span>}</div>
            <div className="text-xs text-gray-500 mt-0.5">{TIPO[item.tipo] || ''}{item.linhas?.[0]?.documento ? ` · doc. ${item.linhas[0].documento}` : ''}{item.motivo && item.situacao !== 'pronto' ? ` · ${item.motivo}` : ''}</div>
            {!aberto && !feito && buscavel(item) && !lanc[item.id] && <div className="flex flex-wrap gap-3 mt-1.5">
              <button className="inline-flex items-center gap-1 text-xs text-prim-300 hover:text-white disabled:opacity-50" disabled={rodando} onClick={() => setModal({ tipo: 'buscar', item: { ...item, tipo: tipoTit(item) } })}><Search size={12} /> Buscar no contas a {tipoTit(item) === 'P' ? 'pagar' : 'receber'}</button>
              {(manual[item.id] || lanc[item.id]) && <button className="inline-flex items-center gap-1 text-xs text-gray-400 hover:text-white disabled:opacity-50" disabled={rodando} onClick={() => desfazerEscolha(item)}><Undo2 size={12} /> Desfazer escolha</button>}
            </div>}
            {!aberto && !feito && <OpcoesLanc item={item} />}
            {!feito && item.depdin && !item.depdin.existentes?.length && item.depdin.conta && <div className="mt-1.5"><button className="btn-prim text-xs py-1.5" disabled={rodando || !linhasDepdin(item).length} onClick={() => lancarDepdin(item)}><FilePlus2 size={13} /> Lançar depósito em dinheiro ({fmtN(linhasDepdin(item).length)} · {fmt(linhasDepdin(item).reduce((s, l) => s + Number(l.valor || 0), 0))})</button></div>}
            {!feito && item.chdev?.cheque && <div className="mt-1.5"><button className="btn-prim text-xs py-1.5" disabled={rodando} onClick={() => tratarChdev(item)}><Undo2 size={13} /> Tratar devolução</button></div>}
          </div>
          <div className="text-right shrink-0">
            <div className={`text-lg font-semibold ${nat === 'D' ? 'text-rose-300' : 'text-emerald-300'}`}>{nat === 'D' ? '−' : '+'} {fmt(item.valor_banco)}</div>
            {item.confianca && item.situacao === 'pronto' && <Pilula cls={CONF[item.confianca]?.[1] || ''}>{CONF[item.confianca]?.[0]}</Pilula>}
          </div>
          <div className="w-[40%] min-w-[260px] space-y-1 hidden lg:block">
            {lanc[item.id] ? <div className="text-sm text-gray-200">{descLanc(item, lanc[item.id])}</div>
              : (item.titulos || []).length ? item.titulos.map(t => <Titulo key={t.lancto} item={item} t={t} compacto />)
              : item.depara ? <div className="text-sm text-gray-300">{item.depara.descricao}{item.depara.classe ? <span className="text-gray-500 text-xs"> · classe {item.depara.classe}</span> : <span className="text-amber-300 text-xs"> · de-para sem classe: configure</span>}</div>
              : item.movs?.length ? <div className="text-sm text-gray-300">{fmtN(item.movs.length)} lançamento(s) no Mega somam {fmt(item.movs.reduce((s, m) => s + Number(m.vl ?? m.valor ?? 0), 0))}</div>
              : item.depdin ? <div className="text-sm text-gray-300">{item.depdin.existentes?.length ? `transferência do dia no Mega com outro valor: ${item.depdin.existentes.map(m => fmt(m.vl)).join(', ')}` : `${fmtN(item.depdin.qt)} depósito(s) em dinheiro · transferência de ${item.depdin.conta?.agn || '—'} ${item.depdin.conta?.nome || ''}`}</div>
              : item.loja && item.situacao === 'decidir' ? <div className="text-sm text-gray-300">{item.movs_pool?.length ? `${fmtN(item.movs_pool.length)} lançamento(s) pendente(s) na conta: abra e marque os que somam o valor` : 'nenhum lançamento pendente no Mega'}</div>
              : item.candidatos_mov?.length ? <div className="text-sm text-gray-300">possível lançamento no Mega: {item.candidatos_mov.slice(0, 2).map(m => `${m.lancto} de ${fmtBr(m.data)} · ${m.tpd} ${m.doc}${m.hist ? ` · ${m.hist.trim()}` : ''} · ${fmt(m.vl)}`).join(' | ')}</div>
              : <div className="text-sm text-gray-500">{item.candidatos?.length ? `${fmtN(item.candidatos.length)} candidato(s)` : 'sem título correspondente'}</div>}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {acao}
            <button className="text-gray-500 hover:text-white p-1" onClick={() => setAbertos(a => toggle(a, item.id))} title="detalhes">{aberto ? <ChevronDown size={18} /> : <ChevronRight size={18} />}</button>
          </div>
        </div>
        <Resultado r={r} />
        {aberto && (
          <div className="mt-4 pt-4 border-t border-ink-700 grid md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <div className="text-[11px] uppercase tracking-wider text-gray-500">No extrato do banco</div>
              <Linhas item={item} />
              {edits[item.id]?.comp && <div className="text-xs mt-2 p-2 rounded bg-ink-900 border border-ink-700">
                <div className="flex items-center gap-1 text-gray-300"><Paperclip size={12} /> comprovante lido: {fmt(edits[item.id].comp.ocr?.valor)} · {fmtBr(edits[item.id].comp.ocr?.data)} · {edits[item.id].comp.ocr?.favorecido || edits[item.id].comp.ocr?.pagador || ''}</div>
                <div className={edits[item.id].comp.confere === 'S' ? 'text-emerald-300' : edits[item.id].comp.confere === 'N' ? 'text-rose-300' : 'text-amber-300'}>{edits[item.id].comp.confere === 'S' ? 'confere com o título e o extrato' : edits[item.id].comp.confere === 'N' ? `não confere: ${edits[item.id].comp.motivo || ''}` : `não deu para conferir: ${edits[item.id].comp.motivo || ''}`}</div>
              </div>}
              <div className="flex flex-wrap gap-2 pt-1">
                {['P', 'R'].includes(item.tipo) && <button className="btn-ghost text-xs py-1.5" disabled={rodando || feito} onClick={() => { alvoArquivo.current = item; fileRef.current?.click(); }}><Paperclip size={13} /> {edits[item.id]?.comp ? 'Trocar comprovante' : 'Anexar comprovante'}</button>}
                {!feito && buscavel(item) && <button className="btn-ghost text-xs py-1.5" disabled={rodando} onClick={() => setModal({ tipo: 'buscar', item: { ...item, tipo: tipoTit(item) } })}><Search size={13} /> Buscar no contas a {tipoTit(item) === 'P' ? 'pagar' : 'receber'}</button>}
                {!feito && (manual[item.id] || lanc[item.id]) && <button className="btn-ghost text-xs py-1.5" disabled={rodando} onClick={() => desfazerEscolha(item)}><Undo2 size={13} /> Desfazer escolha</button>}
                {!feito && <button className="btn-ghost text-xs py-1.5" disabled={rodando} onClick={() => setModal({ tipo: 'ignorar', item, motivo: '' })}><EyeOff size={13} /> Ignorar</button>}
              </div>
              {!feito && <OpcoesLanc item={item} />}
              {item.outra_ponta && <div className="text-[11px] text-gray-500">outra ponta: {item.outra_ponta.conta_nome} · {fmtBr(item.outra_ponta.data)}{item.outra_ponta.hist ? ` · ${item.outra_ponta.hist}` : ''}{item.outra_ponta.conciliada ? ' · já conciliada lá' : ''} · {item.outra_ponta.mesma_raiz ? 'mesma empresa (raiz do CNPJ)' : item.outra_ponta.fil_nome}</div>}
            </div>
            <div className="space-y-2">
              {(item.titulos || []).length > 0 && <>
                <div className="text-[11px] uppercase tracking-wider text-gray-500">No Mega</div>
                {item.titulos.map(t => (
                  <div key={t.lancto} className="flex flex-wrap items-center gap-2">
                    <div className="flex-1 min-w-0"><Titulo item={item} t={t} /></div>
                    {!feito && ['P', 'R'].includes(item.tipo) && (t.pedido?.status === 'P'
                      ? <span className="text-xs text-amber-300">pedido em análise</span>
                      : <button className="btn-ghost text-xs py-1.5" disabled={rodando} onClick={() => setModal({ tipo: liberaDireto ? 'encargos' : 'pedido', item, t, v: { juros: titEditado(item, t).juros, multa: titEditado(item, t).multa, desconto: titEditado(item, t).desconto }, motivo: '', erro: '' })}>
                          <PencilLine size={13} /> {liberaDireto ? 'Editar encargos' : 'Pedir liberação'}</button>)}
                  </div>
                ))}
                {!feito && difDesc[item.id] > 0 && <div className="rounded-lg border border-amber-700/40 bg-amber-900/10 p-2 text-xs text-gray-200">Diferença Desconto: <b>{fmt(difDesc[item.id])}</b> de desconto no último título (ação 608 Desconto Concedido, classe 468, CC 311); o título fica quitado.</div>}
                {!feito && difAdto[item.id] > 0 && <div className="rounded-lg border border-prim-700/40 bg-prim-900/10 p-2 space-y-1">
                  <div className="text-xs text-gray-200">Diferença Adto: <b>{fmt(difAdto[item.id])}</b> vira adiantamento de cliente (ação 704, classe 505, CC 196), conciliado junto com a baixa.</div>
                  <DifCliente opcoes={clientesDe((item.titulos || []).map(t => ({ id: t.agn_id, nome: t.agn_nome })))} valor={difCli[item.id]} onEscolher={c => setDifCli(x => ({ ...x, [item.id]: c }))} />
                </div>}
                {(item.titulos || []).some(t => t.calc) && <div className="text-[11px] text-gray-500">calculado pela regra do título: {item.titulos.map(t => `juros ${fmt(t.calc?.juros)} · multa ${fmt(t.calc?.multa)} · desconto ${fmt(t.calc?.desconto)}`).join(' | ')}</div>}
              </>}
              {!feito && item.trocavel && <div className="flex justify-end">{trocar.has(item.id)
                ? <button className="btn-ghost text-xs py-1" disabled={rodando} onClick={() => { setTrocar(t => toggle(t, item.id)); setEscolha(e => { const n = { ...e }; delete n[item.id]; return n; }); }}><Undo2 size={12} /> Voltar à sugestão</button>
                : <button className="btn-ghost text-xs py-1" disabled={rodando} onClick={() => { setTrocar(t => toggle(t, item.id)); setEscolha(e => { const n = { ...e }; delete n[item.id]; return n; }); }}><PencilLine size={12} /> Trocar lançamentos</button>}</div>}
              {(item.movs || []).length > 0 && !trocar.has(item.id) && <>
                <div className="text-[11px] uppercase tracking-wider text-gray-500">Lançamentos no Mega</div>
                <div className="text-xs text-gray-400 space-y-0.5">{item.movs.map(m => <div key={m.lancto} className="flex gap-3"><span className="font-mono text-gray-500 w-20">{fmtBr(m.data)}</span><span className="flex-1 truncate text-gray-300">{m.hist || m.tpd} {m.doc ? `· ${m.doc}` : ''}</span><span className="font-mono">{fmt(m.vl ?? m.valor)}</span></div>)}</div>
              </>}
              {/* [27/11/2026] nivel 3: o motor so sugere (candidatos_mov); aqui a pessoa escolhe com qual lancamento do Mega concilia */}
              {!feito && !trocar.has(item.id) && !(item.movs || []).length && (item.candidatos_mov || []).length > 0 && <>
                <div className="text-[11px] uppercase tracking-wider text-gray-500">Possíveis lançamentos no Mega: escolha com qual conciliar</div>
                <div className="space-y-1">{item.candidatos_mov.map(m => (
                  <div key={m.lancto} className="flex items-center gap-2 text-xs">
                    <span className="font-mono text-gray-500 w-20">{fmtBr(m.data)}</span>
                    <span className="flex-1 truncate text-gray-300" title={m.hist || ''}>{m.lancto} · {m.tpd} {m.doc ? `· ${m.doc}` : ''} {m.hist ? `· ${m.hist.trim()}` : ''}</span>
                    <span className="font-mono text-gray-300">{fmt(m.vl ?? m.valor)}</span>
                    <button className="btn-prim text-xs py-1" disabled={rodando} onClick={() => conciliarItem({ ...item, movs: [m] })}><Link2 size={12} /> Conciliar com este</button>
                  </div>))}</div>
              </>}
              {item.situacao === 'decidir' && item.depdin && (
                <div className="space-y-1">
                  <div className="text-[11px] uppercase tracking-wider text-gray-500">Depósitos em dinheiro do dia (desmarque o que não for dinheiro da loja)</div>
                  <div className="max-h-72 overflow-y-auto pr-1 space-y-0.5">
                  {(item.linhas || []).map(l => { const des = escolha[item.id] || new Set();
                    return <label key={l.cba} className="flex items-center gap-2 text-xs cursor-pointer">
                      <input type="checkbox" className="accent-prim-500" checked={!des.has(l.cba)} onChange={() => setEscolha(e => ({ ...e, [item.id]: toggle(des, l.cba) }))} />
                      <span className="text-gray-300 truncate flex-1">{l.historico}</span><span className="font-mono text-gray-300">{fmt(l.valor)}</span>
                    </label>; })}
                  </div>
                  {item.depdin.existentes?.length > 0 && <div className="text-xs text-amber-300">Já existe transferência neste dia com outro valor ({item.depdin.existentes.map(m => `${m.doc || m.lancto}: ${fmt(m.vl)}`).join(', ')}). Confira no Mega: se ela é deste depósito, ajuste lá e concilie; o Gestor não lança outra.</div>}
                  {!item.depdin.conta && <div className="text-xs text-amber-300">Conta do dinheiro desta loja não configurada (Configuração › contas).</div>}
                </div>
              )}
              {modoLoja(item) && (
                <div className="space-y-1">
                  <div className="text-[11px] uppercase tracking-wider text-gray-500">Conciliar com lançamentos do Mega (conta de loja: os títulos já foram baixados)</div>
                  {(() => { const p = perDe(item), d0 = String(item.data).slice(0, 10), mn = somaDias(d0, -JAN_LOJA), mx = somaDias(d0, JAN_LOJA);
                    const muda = (k, v) => { if (!v) return; const n = { ...p, [k]: v < mn ? mn : v > mx ? mx : v }; if (n.de > n.ate) { if (k === 'de') n.ate = n.de; else n.de = n.ate; } setPeriodo(x => ({ ...x, [item.id]: n })); };
                    return <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
                      <span>Período</span>
                      <input type="date" className="input py-0.5 text-xs w-[8.5rem]" value={p.de} min={mn} max={mx} onChange={e => muda('de', e.target.value)} />
                      <span>até</span>
                      <input type="date" className="input py-0.5 text-xs w-[8.5rem]" value={p.ate} min={mn} max={mx} onChange={e => muda('ate', e.target.value)} />
                      {(p.de !== d0 || p.ate !== d0) && <button className="text-prim-300 hover:text-white" onClick={() => setPeriodo(x => { const n = { ...x }; delete n[item.id]; return n; })}>só o dia {fmtBr(d0)}</button>}
                      <span className="text-gray-600">(até {JAN_LOJA} dias da data do banco)</span>
                    </div>; })()}
                  {(poolDe(item) || []).length === 0 && <div className="text-xs text-gray-500">Nenhum lançamento pendente na conta perto desta data. Lance pelo Mega ou use as opções de lançamento acima.</div>}
                  {(poolDe(item) || []).length > 0 && <input className="input w-full py-1 text-xs" placeholder={`Filtrar ${fmtN(poolDe(item).filter(m => noPer(m.data, perDe(item))).length)} lançamento(s) do período: cliente, documento, tipo ou valor (ex.: 996,00) e Enter`} defaultValue={filtroPool[item.id] || ''}
                    onKeyDown={e => { if (e.key === 'Enter') { const v = e.currentTarget.value; setFiltroPool(f => ({ ...f, [item.id]: v })); } }} onBlur={e => { const v = e.currentTarget.value; if (v !== (filtroPool[item.id] || '')) setFiltroPool(f => ({ ...f, [item.id]: v })); }} />}
                  <div className="max-h-72 overflow-y-auto pr-1 space-y-0.5">
                  {(() => { const sel = escolha[item.id] || new Set(); const fq = String(filtroPool[item.id] || '').trim().toUpperCase(); const fv = fq.replace(/\./g, '').replace(',', '.');
                    const per = perDe(item);
                    const lista = (poolDe(item) || []).filter(m => sel.has(m.lancto) || (noPer(m.data, per) && (!fq || `${m.contraparte} ${m.hist} ${m.doc} ${m.tpd}`.toUpperCase().includes(fq) || (Number.isFinite(Number(fv)) && fv !== '' && String(Number(m.vl).toFixed(2)).startsWith(String(Number(fv)))))));
                    return <>{lista.slice(0, 120).map(m => {
                    return <label key={m.lancto} className="flex items-center gap-2 text-xs cursor-pointer">
                      <input type="checkbox" className="accent-prim-500" checked={sel.has(m.lancto)} onChange={() => setEscolha(e => ({ ...e, [item.id]: toggle(sel, m.lancto) }))} />
                      <span className="font-mono text-gray-500 w-20">{fmtBr(m.data)}</span><span className="text-gray-400 w-16">{m.tpd}</span>
                      <span className="text-gray-200 truncate flex-1" title={`${m.hist || ''} ${m.doc ? '· ' + m.doc : ''}`}>{m.contraparte || m.hist || m.doc}</span>
                      <span className="font-mono text-gray-300">{fmt(m.vl)}</span>
                    </label>; })}{lista.length > 120 && <div className="text-[11px] text-gray-500">mostrando 120 de {fmtN(lista.length)}: use o filtro</div>}</>; })()}
                  </div>
                  {/* [02/12/2026] Quality, conta de loja: pedido pago em 2 PIX (DOUGLAS 1.592,24 + MAYARA 500,00 em 04/11) x 1 baixa automatica de 2.092,24.
                      Marcar aqui as outras linhas do banco do mesmo pagamento: o alvo do "marcado" vira a soma das linhas. */}
                  {(() => { const outras = linhasOutras(item); if (!outras.length) return null; const per = perDe(item), nPer = outras.filter(l => noPer(l.data, per)).length;
                    const selL = somaLin[item.id] || new Set(), aberto = selL.size > 0 || filtroLin[item.id] !== undefined;
                    if (!aberto) return <button className="text-xs text-prim-300 hover:text-white pt-1" onClick={() => setFiltroLin(f => ({ ...f, [item.id]: '' }))}>+ Somar com outra linha do banco (pagamento em mais de um PIX)</button>;
                    const fq = String(filtroLin[item.id] || '').trim().toUpperCase(), fv = fq.replace(/\./g, '').replace(',', '.');
                    const lista = outras.filter(l => selL.has(l.cba) || (noPer(l.data, per) && (!fq || `${l.historico} ${l.documento || ''}`.toUpperCase().includes(fq) || (fv !== '' && Number.isFinite(Number(fv)) && Number(l.valor).toFixed(2).startsWith(String(Number(fv)))))));
                    return <div className="space-y-1 pt-2">
                      <div className="text-[11px] uppercase tracking-wider text-gray-500">Somar com outras linhas do banco (mesmo período)</div>
                      <input className="input w-full py-1 text-xs" placeholder={`Filtrar ${fmtN(nPer)} linha(s) do período: nome no histórico ou valor (ex.: 500,00) e Enter`} defaultValue={filtroLin[item.id] || ''}
                        onKeyDown={e => { if (e.key === 'Enter') { const v = e.currentTarget.value; setFiltroLin(f => ({ ...f, [item.id]: v })); } }} onBlur={e => { const v = e.currentTarget.value; if (v !== (filtroLin[item.id] || '')) setFiltroLin(f => ({ ...f, [item.id]: v })); }} />
                      <div className="max-h-48 overflow-y-auto pr-1 space-y-0.5">
                        {lista.slice(0, 60).map(l => <label key={l.cba} className="flex items-center gap-2 text-xs cursor-pointer">
                          <input type="checkbox" className="accent-prim-500" checked={selL.has(l.cba)} onChange={() => setSomaLin(s => ({ ...s, [item.id]: toggle(selL, l.cba) }))} />
                          <span className="font-mono text-gray-500 w-20">{fmtBr(l.data)}</span><span className="text-gray-200 truncate flex-1">{l.historico}</span>
                          <span className={`font-mono ${l.natureza === 'D' ? 'text-rose-300' : 'text-emerald-300'}`}>{fmt(l.valor)}</span>
                        </label>)}
                        {lista.length > 60 && <div className="text-[11px] text-gray-500">mostrando 60 de {fmtN(lista.length)}: use o filtro</div>}
                      </div>
                    </div>; })()}
                  {(() => { const sel = escolha[item.id] || new Set(); const esc = (poolDe(item) || []).filter(m => sel.has(m.lancto)); const soma = r2(esc.reduce((s, m) => s + Number(m.vl || 0), 0));
                    const selL = somaLin[item.id] || new Set(), extras = linhasOutras(item).filter(l => selL.has(l.cba));
                    const alvo = r2(Number(item.valor_banco) + extras.reduce((s, l) => s + Number(l.valor || 0), 0)), dif = r2(alvo - soma);
                    return (sel.size > 0 || extras.length > 0) && <div className="flex flex-wrap items-center gap-3 pt-1">
                      {extras.length > 0 && <span className="text-xs text-gray-400">banco {fmt(alvo)} ({fmtN(extras.length + 1)} linhas)</span>}
                      <span className={`text-xs ${Math.abs(dif) < 0.005 ? 'text-emerald-300' : 'text-rose-300'}`}>marcado {fmt(soma)} {Math.abs(dif) < 0.005 ? '· fecha com o banco' : dif > 0 ? '· ainda falta ' + fmt(dif) : '· passou ' + fmt(-dif)}</span>
                      {(() => { const rs = restosDe(esc), fora = restoFora[item.id] || new Set(), usar = rs.filter(r => !fora.has(r.lancto)), td = r2(usar.reduce((s2, r) => s2 + r.saldo, 0));
                        return <>
                          <button className="btn-prim text-xs py-1.5" disabled={rodando || !sel.size || Math.abs(dif) >= 0.005} onClick={() => conciliarEscolhidos(item, esc, extras, usar)}><Link2 size={13} /> {usar.length ? `Conciliar e Lançar Diferença Desconto (${fmt(td)})` : 'Conciliar'}</button>
                          {/* [04/12/2026] restos ate 0,99 das notas destes lancamentos (sql/62): desconto 608 junto, o titulo quita */}
                          {rs.length > 0 && <div className="w-full rounded-lg border border-amber-700/40 bg-amber-900/10 p-2 space-y-1">
                            <div className="text-xs text-gray-300">Restos até R$ 0,99 nas notas destes lançamentos: desconto 608 (classe 468, CC 311) ao conciliar; o título fica quitado.</div>
                            {rs.map(r => <label key={r.lancto} className="flex items-center gap-2 text-xs cursor-pointer">
                              <input type="checkbox" className="accent-amber-500" checked={!fora.has(r.lancto)} onChange={() => setRestoFora(x => ({ ...x, [item.id]: toggle(fora, r.lancto) }))} />
                              <span className="text-gray-400 w-14">{r.tpd}</span><span className="text-gray-200 flex-1">{r.doc}/{r.parcela}</span><span className="font-mono text-amber-200">{fmt(r.saldo)}</span></label>)}
                          </div>}
                        </>; })()}
                      {/* [04/12/2026] banco maior que o marcado: a diferenca vira adiantamento de cliente, conciliado junto (sql/60). So com 1 linha do banco. */}
                      {sel.size > 0 && dif > 0.005 && !extras.length && item.linhas?.[0]?.natureza === 'C' && <div className="w-full flex flex-wrap items-center gap-2">
                        <DifCliente opcoes={clientesDe(esc.map(m => ({ id: m.cp_agn, nome: m.contraparte })))} valor={difCli[item.id]} onEscolher={c => setDifCli(x => ({ ...x, [item.id]: c }))} />
                        <button className="btn-prim text-xs py-1.5" disabled={rodando || !difCli[item.id]} onClick={() => lancarDifLoja(item, esc, dif)}><FilePlus2 size={13} /> Lançar Diferença Adto ({fmt(dif)})</button>
                      </div>}
                    </div>; })()}
                </div>
              )}
              {item.situacao === 'decidir' && !item.loja && (
                <div className="space-y-1">
                  <div className="text-[11px] uppercase tracking-wider text-gray-500">Escolha o título (ou títulos)</div>
                  {(item.candidatos || []).length === 0 && <div className="text-xs text-gray-500">Nenhum título em aberto parecido. Use “Buscar no contas a {item.tipo === 'P' ? 'pagar' : 'receber'}”, lance pelo Mega ou registre como adiantamento.</div>}
                  {(item.candidatos || []).map(c => {
                    const sel = escolha[item.id] || new Set();
                    return <label key={c.lancto} className="flex items-center gap-2 text-sm cursor-pointer">
                      <input type="checkbox" className="accent-prim-500" checked={sel.has(c.lancto)} onChange={() => setEscolha(e => ({ ...e, [item.id]: toggle(sel, c.lancto) }))} />
                      <span className="text-gray-200 truncate max-w-[220px]">{c.agn_nome}</span><span className="font-mono text-gray-400">{c.doc}/{c.parcela}</span><Fil f={c.fil_id} />
                      <span className="text-gray-500 text-xs">venc. {fmtBr(c.venc)} · saldo {fmt(c.saldo)}</span>{c.confianca && <Pilula cls={CONF[c.confianca]?.[1]}>{CONF[c.confianca]?.[0]}</Pilula>}
                    </label>; })}
                  {(() => { const sel = escolha[item.id] || new Set(); const soma = (item.candidatos || []).filter(c => sel.has(c.lancto)).reduce((s, c) => s + Number(c.saldo || 0), 0);
                    return sel.size > 0 && <div className="flex flex-wrap items-center gap-3 pt-1">
                      <span className={`text-xs ${soma + 0.005 >= Number(item.valor_banco) ? 'text-emerald-300' : 'text-rose-300'}`}>saldo escolhido {fmt(soma)} {soma + 0.005 >= Number(item.valor_banco) ? (soma - Number(item.valor_banco) > 0.005 ? '· sobra no título (baixa parcial)' : '· fecha com o banco') : '· ainda falta ' + fmt(Number(item.valor_banco) - soma)}</span>
                      <button className="btn-prim text-xs py-1.5" disabled={rodando || soma + 0.005 < Number(item.valor_banco)} onClick={() => decidirBaixar(item)}><Zap size={13} /> Baixar e conciliar</button>
                      {/* [04/12/2026] banco menor que os titulos ate 0,99 (so receber): quita e a falta vira desconto 608 (sql/61) */}
                      {item.tipo === 'R' && soma - Number(item.valor_banco) > 0.005 && soma - Number(item.valor_banco) <= DESC_MAX + 0.0001 &&
                        <button className="btn-prim text-xs py-1.5" disabled={rodando} onClick={() => decidirBaixarDesc(item)}><FilePlus2 size={13} /> Lançar Diferença Desconto ({fmt(r2(soma - Number(item.valor_banco)))})</button>}
                      {/* [04/12/2026] banco maior que os titulos (so receber): quita os titulos e a diferenca vira adiantamento de cliente (sql/60) */}
                      {item.tipo === 'R' && Number(item.valor_banco) - soma > 0.005 && <div className="w-full flex flex-wrap items-center gap-2">
                        <DifCliente opcoes={clientesDe((item.candidatos || []).filter(c => sel.has(c.lancto)).map(c => ({ id: c.agn_id, nome: c.agn_nome })))} valor={difCli[item.id]} onEscolher={c => setDifCli(x => ({ ...x, [item.id]: c }))} />
                        <button className="btn-prim text-xs py-1.5" disabled={rodando || !difCli[item.id]} onClick={() => decidirBaixarDif(item)}><FilePlus2 size={13} /> Lançar Diferença Adto ({fmt(r2(Number(item.valor_banco) - soma))})</button>
                      </div>}
                    </div>; })()}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // ---------------------------------------------------------------------------------------------------- tela
  const vazio = dados && itens.length === 0 && !carregando;
  return (
    <div className="p-6 space-y-6 max-w-[1500px] mx-auto">
      <input ref={fileRef} type="file" accept="image/*,.pdf" className="hidden" onChange={e => { anexar(e.target.files?.[0]); e.target.value = ''; }} />

      <div className="flex flex-wrap items-end gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-gray-100 tracking-tight">Baixar e conciliar</h1>
          <p className="text-sm text-gray-500">O que o banco já movimentou e ainda não está no Mega. Confira e aprove; o resto o robô faz.</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button className="btn-ghost text-xs" onClick={carregar} disabled={carregando}><RefreshCw size={14} className={carregando ? 'animate-spin' : ''} /> Atualizar</button>
        </div>
      </div>

      {/* contas */}
      <div className="flex flex-wrap gap-2">
        {(contas || []).map(c => (
          <button key={c.agn_id} onClick={() => setConta(c.agn_id)} title={c.nome}
                  className={`px-4 py-2 rounded-full text-sm border transition flex items-center gap-2 ${conta === c.agn_id ? 'bg-prim-600 border-prim-600 text-white' : 'bg-ink-800 border-ink-700 text-gray-300 hover:border-prim-500/50'}`}>
            <span className="truncate max-w-[180px]">{String(c.nome || c.agn_id).replace(/\s*-\s*AG\..*$/i, '').replace(/\s+I\s+.*$/, '')}</span>
            {c.pendentes > 0 && <span className={`text-[11px] px-1.5 rounded-full ${conta === c.agn_id ? 'bg-white/20' : 'bg-ink-700 text-gray-300'}`}>{fmtN(c.pendentes)}</span>}
          </button>
        ))}
        {contas && contas.length === 0 && <span className="text-sm text-gray-500">Nenhuma conta no escopo. Configure em Baixas/Conciliação › Configurar.</span>}
      </div>

      {/* filtros discretos */}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <div className="inline-flex rounded-lg bg-ink-800 border border-ink-700 p-0.5">
          {[['T', 'Tudo'], ['P', 'Pagar'], ['R', 'Receber']].map(([k, l]) => <button key={k} onClick={() => setTipo(k)} className={`px-3 py-1.5 rounded-md text-xs ${tipo === k ? 'bg-ink-700 text-white' : 'text-gray-400 hover:text-gray-200'}`}>{l}</button>)}
        </div>
        <input type="date" className="input w-auto py-1.5 text-xs" value={ini} onChange={e => setIni(e.target.value)} />
        <span className="text-gray-600 text-xs">a</span>
        <input type="date" className="input w-auto py-1.5 text-xs" value={fim} onChange={e => setFim(e.target.value)} />
        <div className="relative ml-auto"><Search size={14} className="absolute left-2.5 top-2.5 text-gray-500" /><input className="input pl-8 py-1.5 text-xs w-64" placeholder="buscar cliente, fornecedor, documento…" value={busca} onChange={e => setBusca(e.target.value)} /></div>
      </div>

      {erro && <div className="bg-rose-900/40 text-rose-200 text-sm rounded-lg p-3">{erro}</div>}

      {/* faixa de status */}
      {dados && (
        <div className="card p-6 flex flex-wrap items-center gap-6">
          <div>
            <div className="text-5xl font-semibold text-gray-100 tracking-tight">{fmtN(prontos.length)}</div>
            <div className="text-sm text-gray-400 mt-1">pronto(s) para baixar e conciliar · <span className="text-gray-200">{fmt(prontos.reduce((s, i) => s + Number(i.valor_banco || 0), 0))}</span></div>
          </div>
          <div className="flex gap-6 text-sm text-gray-400 ml-2">
            <div><div className="text-xl text-gray-200">{fmtN(decidir.length)}</div>decidir</div>
            <div><div className="text-xl text-gray-200">{fmtN(reais.length)}</div>lançar</div>
            <div><div className="text-xl text-gray-200">{fmtN(lotes.length + conciliar.length)}</div>conciliar</div>
            <div><div className="text-xl text-gray-200">{fmtN(infos.length)}</div>informativos</div>
          </div>
          <div className="ml-auto">
            <button className="btn-prim text-base px-6 py-3 rounded-xl disabled:opacity-40" disabled={!selecionados.length || rodando} onClick={baixarSelecionados}>
              <Zap size={18} /> Baixar e conciliar {selecionados.length ? `${fmtN(selecionados.length)} selecionado(s) · ${fmt(somaSel)}` : ''}
            </button>
          </div>
        </div>
      )}

      {carregando && !dados && <div className="text-sm text-gray-400 flex items-center gap-2 py-10 justify-center"><Loader2 size={16} className="animate-spin" /> cruzando o extrato com o Mega…</div>}
      {vazio && <div className="py-16 text-center"><div className="text-3xl font-semibold text-gray-200">Nada pendente nesta conta</div><div className="text-sm text-gray-500 mt-2">Tudo o que o banco movimentou no período já está baixado e conciliado.</div></div>}

      {prontos.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center gap-3 text-sm text-gray-400">
            <Sparkles size={15} className="text-prim-400" /><span className="font-semibold text-gray-200">Pronto</span>
            <button className="text-xs hover:text-gray-200" onClick={() => setMarcados(new Set(prontos.filter(i => !bloqueado(i)).map(i => i.id)))}>marcar todos</button>
            <button className="text-xs hover:text-gray-200" onClick={() => setMarcados(new Set())}>nenhum</button>
          </div>
          {prontos.map(i => <Card key={i.id} item={i} />)}
        </section>
      )}

      {chdevs.length > 0 && <Secao titulo="Cheques devolvidos" qt={chdevs.length} icone={Undo2} aberta={secoes.chdev} onToggle={() => setSecoes(s => ({ ...s, chdev: !s.chdev }))} nota="linha CHRD do extrato: Tratar devolução lança a 971 conciliada e reabre as parcelas do cheque">
        {chdevs.map(i => <Card key={i.id} item={i} />)}</Secao>}
      {decidir.length > 0 && <Secao titulo="Decidir" qt={decidir.length} icone={Info} aberta={secoes.decidir} onToggle={() => setSecoes(s => ({ ...s, decidir: !s.decidir }))} nota="casamento ambíguo ou parcial: escolha o título">
        {decidir.map(i => <Card key={i.id} item={i} />)}</Secao>}
      {reais.length > 0 && <Secao titulo="Lançar no Mega" qt={reais.length} icone={FilePlus2} aberta={secoes.real} onToggle={() => setSecoes(s => ({ ...s, real: !s.real }))} nota="tarifas e outros movimentos reais, sem título">
        {reais.map(i => <Card key={i.id} item={i} acao={<button className="btn-prim text-xs py-1.5" disabled={rodando || res[i.id]?.status === 'B' || !i.depara?.id || !i.depara?.classe} title={!i.depara?.id ? 'sem de-para para esta linha' : !i.depara?.classe ? 'de-para sem classe financeira: configure' : ''} onClick={() => lancarReal(i)}><FilePlus2 size={13} /> Lançar</button>} />)}</Secao>}
      {(lotes.length + conciliar.length) > 0 && <Secao titulo="Conciliar" qt={lotes.length + conciliar.length} icone={Link2} aberta={secoes.conciliar} onToggle={() => setSecoes(s => ({ ...s, conciliar: !s.conciliar }))} nota="já está no Mega, só falta ligar ao extrato (inclui lote de cobrança)">
        {loteConc.length + [...lotes, ...conciliar].filter(i => noLote(i) && foraLote.has(i.id)).length > 0 && <div className="flex flex-wrap items-center gap-3 mb-3">
          <button className="btn-prim text-sm px-4 py-2 rounded-xl disabled:opacity-40" disabled={!loteConc.length || rodando} onClick={conciliarMarcados}><Link2 size={15} /> Conciliar marcados {loteConc.length ? `${fmtN(loteConc.length)} · ${fmt(somaLoteConc)}` : ''}</button>
          <span className="text-xs text-gray-500">só os que já vêm marcados (lançamento escolhido); desmarque no item o que não quiser. Os de confiança baixa ficam de fora.</span>
        </div>}
        {[...lotes, ...conciliar].map(i => <Card key={i.id} item={i} acao={trocar.has(i.id) ? <span className="text-xs text-amber-300">trocando: abra e marque</span> : <>{noLote(i) && <label className="inline-flex items-center gap-1 text-xs text-gray-400 mr-2 cursor-pointer" title="Incluir no Conciliar marcados"><input type="checkbox" className="accent-prim-500 w-4 h-4" checked={!foraLote.has(i.id)} disabled={rodando} onChange={() => setForaLote(f => toggle(f, i.id))} /> no lote</label>}<button className="btn-prim text-xs py-1.5" disabled={rodando || res[i.id]?.status === 'B' || !((i.movs || []).length || (i.candidatos_mov || []).length)} onClick={() => (i.movs || []).length ? conciliarItem(i) : i.candidatos_mov.length === 1 ? conciliarItem({ ...i, movs: [i.candidatos_mov[0]] }) : setAbertos(a => a.has?.(i.id) ? a : toggle(a, i.id))}><Link2 size={13} /> Conciliar</button></>} />)}</Secao>}
      {infos.length > 0 && <Secao titulo="Informativos" qt={infos.length} icone={Info} aberta={secoes.info} onToggle={() => setSecoes(s => ({ ...s, info: !s.info }))} nota="aplicação automática e rendimentos: não são títulos">
        {infos.map(i => <Card key={i.id} item={i} />)}</Secao>}

      <Secao titulo="Feitas hoje" qt={feitas.length} icone={CheckCircle2} aberta={secoes.feitas} onToggle={() => setSecoes(s => ({ ...s, feitas: !s.feitas }))} nota="trilha do que foi gravado por aqui, pela tela ou pelo robô">
        {feitas.length === 0 && <div className="text-xs text-gray-500">Nada gravado hoje nesta conta.</div>}
        {feitas.map(f => (
          <div key={f.log_id} className={`card px-4 py-3 flex flex-wrap items-center gap-4 text-sm ${f.status === 'E' ? 'opacity-50' : ''}`}>
            <span className="font-mono text-gray-500 text-xs">{fmtHr(f.em)}</span>
            <span className="text-gray-300">{TIPO[f.tipo] || f.tipo}{f.qt_titulos ? ` · ${fmtN(f.qt_titulos)} título(s)` : ''}</span>
            <span className="text-gray-100 font-semibold">{fmt(f.valor_banco)}</span>
            {(f.juros > 0 || f.multa > 0 || f.desconto > 0) && <Encargos t={f} />}
            <span className="text-xs text-gray-500">{f.origem === 'R' ? 'robô' : f.usuario}</span>
            {f.status === 'E' && <Pilula cls="text-gray-400 border-ink-600">desfeita</Pilula>}
            {f.status === 'B' && f.mensagem && <span className="text-xs text-amber-300">{f.mensagem}</span>}
            {f.status === 'B' && <button className="btn-ghost text-xs py-1 ml-auto" disabled={rodando} onClick={() => setModal({ tipo: 'desfazer', f })}><Undo2 size={13} /> Desfazer</button>}
          </div>
        ))}
      </Secao>

      {/* ------------------------------------------------------------------ modais */}
      {confirma && (
        <Modal titulo={confirma.titulo} onClose={rodando ? null : () => setConfirma(null)} acoes={<>
          <button className="btn-ghost" disabled={rodando} onClick={() => setConfirma(null)}>Cancelar</button>
          {confirma.fase === 'perguntar'
            ? <button className="btn-prim" disabled={rodando} onClick={confirmar}>{rodando ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />} Validar e gravar</button>
            : <button className="btn-prim" disabled={rodando || !confirma.validos?.length} onClick={confirmar}>{rodando ? <Loader2 size={15} className="animate-spin" /> : <Zap size={15} />} Gravar os {fmtN(confirma.validos?.length || 0)} válidos</button>}
        </>}>
          <p>{confirma.texto}</p>
          {confirma.fase === 'simulado' && <div className="space-y-1">
            <div className="text-rose-300">{fmtN(confirma.recusas.length)} item(ns) o Mega recusou e ficam de fora:</div>
            {confirma.recusas.map(x => <div key={x.ref} className="text-xs text-gray-400 pl-3">• {x.mensagem}</div>)}
          </div>}
        </Modal>
      )}
      {modal?.tipo === 'encargos' && <EncargosModal modal={modal} setModal={setModal} onSalvar={salvarEncargos} />}
      {modal?.tipo === 'pedido' && <EncargosModal modal={modal} setModal={setModal} pedido onPedir={pedirLiberacao} rodando={rodando} />}
      {modal?.tipo === 'buscar' && <BuscaTitulos item={modal.item} conta={conta} usados={new Set(itens.filter(i => i.id !== modal.item.id).flatMap(i => (i.titulos || []).map(t => t.lancto)))}
        onUsar={sel => usarTitulos(modal.item, sel)} onUsarDif={sel => usarTitulos(modal.item, sel, 'adto')} onUsarDesc={sel => usarTitulos(modal.item, sel, 'desc')} onConciliar={movs => { const it = modal.item; setModal(null); conciliarEscolhidos(it, movs); }} onClose={() => setModal(null)} />}
      {modal?.tipo === 'lancar' && <LancarModal modal={modal} setModal={setModal} onUsar={usarLanc} conta={conta} />}
      {modal?.tipo === 'ignorar' && (
        <Modal titulo="Ignorar esta linha do extrato?" onClose={() => setModal(null)} acoes={<><button className="btn-ghost" onClick={() => setModal(null)}>Voltar</button><button className="btn-prim" disabled={rodando || !modal.motivo.trim()} onClick={() => ignorar(modal.item, modal.motivo.trim())}>Ignorar</button></>}>
          <p>Ela deixa de aparecer aqui. Não muda nada no Mega.</p>
          <input className="input" autoFocus placeholder="motivo (obrigatório)" value={modal.motivo} onChange={e => setModal({ ...modal, motivo: e.target.value })} />
        </Modal>
      )}
      {modal?.tipo === 'desfazer' && (
        <Modal titulo="Desfazer esta operação?" onClose={() => setModal(null)} acoes={<><button className="btn-ghost" onClick={() => setModal(null)}>Voltar</button><button className="btn-prim" disabled={rodando} onClick={() => desfazer(modal.f)}><Undo2 size={15} /> Desfazer</button></>}>
          <p>{fmt(modal.f.valor_banco)} de {fmtHr(modal.f.em)}. A conciliação é desfeita e os lançamentos criados são apagados, se nada mudou no Mega depois.</p>
        </Modal>
      )}
    </div>
  );
}

// edita ou pede liberação de encargos de UM título; o dinheiro do banco não muda, o principal se ajusta
function EncargosModal({ modal, setModal, onSalvar, onPedir, pedido, rodando }) {
  const { item, t, v, motivo, erro } = modal;
  const set = (k, val) => setModal({ ...modal, v: { ...v, [k]: val } });
  const principal = r2(parcelaBanco(t) - r2(v.juros) - r2(v.multa));
  const calc = t.calc || { juros: t.juros, multa: t.multa, desconto: t.desconto };
  return (
    <Modal titulo={pedido ? 'Pedir liberação de encargos' : 'Editar encargos'} onClose={() => setModal(null)} acoes={<>
      <button className="btn-ghost" onClick={() => setModal(null)}>Cancelar</button>
      {pedido
        ? <button className="btn-prim" disabled={rodando || !motivo.trim()} onClick={() => onPedir(item, t, v, motivo.trim())}>Enviar pedido</button>
        : <button className="btn-prim" onClick={() => { const e = onSalvar(item, t, v); if (e) setModal({ ...modal, erro: e }); }}>Aplicar</button>}
    </>}>
      <div className="text-gray-400 text-xs">{t.agn_nome} · {t.doc}/{t.parcela} · saldo {fmt(t.saldo)} · o banco movimentou {fmt(parcelaBanco(t))}</div>
      <div className="grid grid-cols-3 gap-3">
        {[['juros', 'Juros', item.tipo !== 'P' || true], ['multa', 'Multa', item.tipo === 'R'], ['desconto', 'Desconto', true]].map(([k, l, mostra]) => mostra && (
          <label key={k} className="text-xs text-gray-400 space-y-1"><span>{l} <span className="text-gray-600">· regra {fmt(calc?.[k])}</span></span>
            <input type="number" step="0.01" min="0" className="input" value={v[k]} onChange={e => set(k, e.target.value)} /></label>
        ))}
      </div>
      <div className="text-xs text-gray-400">Principal que fica baixado: <b className={principal > 0 ? 'text-gray-100' : 'text-rose-300'}>{fmt(principal)}</b>{principal + r2(v.desconto) < Number(t.saldo || 0) - 0.005 ? <span className="text-amber-300"> · sobra {fmt(Number(t.saldo) - principal - r2(v.desconto))} no título</span> : ''}</div>
      {pedido && <textarea className="input" rows={3} placeholder="por que isentar ou alterar? (obrigatório)" value={motivo} onChange={e => setModal({ ...modal, motivo: e.target.value })} />}
      {pedido && <div className="text-xs text-gray-500">Quem libera encargos recebe o pedido na tela Liberação de Encargos. Enquanto não decidirem, este item fica fora da baixa.</div>}
      {erro && <div className="text-xs text-rose-300">{erro}</div>}
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------------- [28/10/2026] lançamento pelo extrato
// Pedido do Alexandre: em depósito, perguntar (flag) se lança Adiantamento de Cliente; mesma raiz de CNPJ dos dois lados, Transferência entre contas
// "nas duas filiais"; do lado de quem pagou (empresa do grupo), Adiantamento a Fornecedor se ainda não existe. Aqui só confirma agente/classe/CC.
function LancarModal({ modal, setModal, onUsar, conta }) {
  const { item, lt, v } = modal, transf = lt === 'TRANSF', entrada = item.linhas?.[0]?.natureza === 'C';
  // [03/11/2026] filial de cada lado (a mesma conta atende varias filiais); vazio = padrao do servidor
  const [filiais, setFiliais] = useState([]); const [contas, setContas] = useState([]);
  // [03/11/2026] contas da ORGANIZACAO (inclui as fora do Gestor, ex.: 21724 da filial 402), menos a propria
  useEffect(() => { api.bxcFiliais(item.org).then(r => setFiliais(r.filiais || [])).catch(() => setFiliais([])); if (transf) { api.bxcContasOrg(item.org).then(r => setContas((r.contas || []).filter(c => c.agn_id !== conta))).catch(() => setContas([])); } }, []);
  const filLinha = item.linhas?.[0]?.fil || null, filConta = contas.find(c => c.agn_id === v.conta)?.fil_id || null;
  const [busca, setBusca] = useState(''); const [achados, setAchados] = useState(null); const [aviso, setAviso] = useState('');
  const set = (k, val) => setModal({ ...modal, v: { ...v, [k]: val } });
  async function procurar() {
    setAviso('');
    try { const r = await api.bxcAgentes({ tau: lt === 'ADFOR' ? 'F' : 'C', busca: busca.trim() }); setAchados(r.agentes || []); if (!(r.agentes || []).length) setAviso('Nada encontrado.'); }
    catch (e) { setAviso(e.message); }
  }
  const ok = transf ? !!v.conta : !!v.agn && Number(v.classe) > 0 && Number(v.ccusto) > 0;
  return (
    <Modal titulo={`Lançar ${LANC[lt]}?`} onClose={() => setModal(null)} acoes={<>
      <button className="btn-ghost" onClick={() => setModal(null)}>Cancelar</button>
      <button className="btn-prim" disabled={!ok} onClick={() => onUsar(item, { ...v, classe: Number(v.classe) || null, ccusto: Number(v.ccusto) || null })}><CheckCircle2 size={15} /> Usar</button>
    </>}>
      <div className="text-xs text-gray-400">{fmtBr(item.data)} · {item.linhas?.[0]?.historico} · <b className={entrada ? 'text-emerald-300' : 'text-rose-300'}>{entrada ? '+' : '−'} {fmt(item.valor_banco)}</b> · documento EXT{item.linhas?.[0]?.cba}</div>
      {transf ? <div className="space-y-2 text-sm">
        {v.manual
          // [03/11/2026] outra ponta nao importada: o usuario escolhe a conta (o servidor confere raiz de CNPJ e duplicidade)
          ? <label className="text-xs text-gray-400 space-y-1 block"><span>{entrada ? 'Conta de origem (de onde saiu o dinheiro)' : 'Conta de destino (para onde foi o dinheiro)'}</span>
              <select className="input" value={v.conta ?? ''} onChange={e => { const c = contas.find(x => x.agn_id === Number(e.target.value)); setModal({ ...modal, v: { ...v, conta: c ? c.agn_id : null, conta_nome: c ? c.nome : '' } }); }}>
                <option value="">escolha a conta</option>
                {contas.map(c => <option key={c.agn_id} value={c.agn_id}>{c.agn_id} · {c.nome} · fil {c.fil_id}{c.escopo ? '' : ' (fora do Gestor)'}</option>)}
              </select></label>
          : null}
        {v.conta && <div>{entrada ? 'Sai de' : 'Vai para'} <b>{v.conta_nome}</b> ({v.conta}). Nasce o TRANSFD na conta de origem e o TRANSFC na de destino, como na tela do Mega.</div>}
        {filiais.length > 1 && <div className="flex flex-wrap gap-3">
          <label className="text-xs text-gray-400 space-y-1 block"><span>Filial desta conta ({entrada ? 'destino' : 'origem'})</span>
            <select className="input" value={v.fil ?? filLinha ?? ''} onChange={e => set('fil', Number(e.target.value) || null)}>
              {filiais.map(f => <option key={f.fil} value={f.fil}>{f.fil} · {f.nome}</option>)}</select></label>
          <label className="text-xs text-gray-400 space-y-1 block"><span>Filial da outra conta ({entrada ? 'origem' : 'destino'})</span>
            <select className="input" value={v.fil2 ?? filConta ?? ''} onChange={e => set('fil2', Number(e.target.value) || null)}>
              <option value="">padrão da conta</option>
              {filiais.map(f => <option key={f.fil} value={f.fil}>{f.fil} · {f.nome}</option>)}</select></label>
        </div>}
        <div className="text-xs text-gray-400">{v.cba2 ? `A linha de ${fmtBr(v.data2)} da outra conta também fica conciliada (as duas empresas na mesma operação).` : 'A outra conta não tem a linha aberta no extrato: o lançamento dela fica para conciliar lá.'}</div>
        <label className="text-xs text-gray-400 space-y-1 block w-40"><span>Centro de custo</span><input type="number" className="input" value={v.ccusto ?? ''} onChange={e => set('ccusto', e.target.value)} /></label>
      </div> : <div className="space-y-3">
        <div className="text-sm">{lt === 'ADFOR' ? 'Fornecedor' : lt === 'RECDESP' ? 'Agente (padrão 2400 MOVIMENTO À VISTA)' : 'Cliente'}: {v.agn ? <b>{v.nome} ({v.agn})</b> : <span className="text-amber-300">escolha abaixo</span>}</div>
        <div className="flex gap-2"><input className="input flex-1" placeholder={`buscar ${lt === 'ADFOR' ? 'fornecedor' : 'cliente'} por nome, fantasia, CNPJ ou código`} value={busca} onChange={e => setBusca(e.target.value)} onKeyDown={e => e.key === 'Enter' && procurar()} />
          <button className="btn-ghost" onClick={procurar} disabled={busca.trim().length < 3}><Search size={14} /> Buscar</button></div>
        {aviso && <div className="text-xs text-amber-300">{aviso}</div>}
        {achados?.length > 0 && <div className="max-h-48 overflow-y-auto border border-ink-700 rounded divide-y divide-ink-700">{achados.map(a => (
          <button key={a.agn} className={`w-full text-left px-3 py-1.5 text-xs hover:bg-ink-700 ${a.agn === v.agn ? 'bg-ink-700' : ''}`} onClick={() => setModal({ ...modal, v: { ...v, agn: a.agn, nome: a.nome } })}>
            <span className="text-gray-100">{a.nome}</span> <span className="text-gray-500">{a.fantasia} · {a.cnpj} · {a.agn}</span></button>))}</div>}
        <div className="flex gap-3">
          <label className="text-xs text-gray-400 space-y-1 w-32"><span>Classe</span><input type="number" className="input" value={v.classe ?? ''} onChange={e => set('classe', e.target.value)} /></label>
          <label className="text-xs text-gray-400 space-y-1 w-32"><span>Centro de custo</span><input type="number" className="input" value={v.ccusto ?? ''} onChange={e => set('ccusto', e.target.value)} /></label>
          {filiais.length > 1 && <label className="text-xs text-gray-400 space-y-1"><span>Filial</span>
            <select className="input" value={v.fil ?? item.linhas?.[0]?.fil ?? ''} onChange={e => set('fil', Number(e.target.value) || null)}>
              {filiais.map(f => <option key={f.fil} value={f.fil}>{f.fil} · {f.nome}</option>)}</select></label>}
        </div>
        {v.regra && <div className="text-xs text-sky-300">Classe e centro de custo pela regra “{v.regra}” (Configurar).</div>}
        <div className="text-xs text-gray-500">Como na tela do Mega: {({ ADCLI: 'ADCLI na conta + CREDITO no cliente (adiantamento em aberto para descontar depois) · ação 704', ADFOR: 'ADIFOR na conta + DEBITO no fornecedor (adiantamento em aberto para descontar depois) · ação 702',
          ADCLIIND: 'ADCLI na conta + CREDITO no cliente, adiantamento em aberto para devolver ou descontar · ação 721 (Recebimento Indevido)', RECDESP: 'entrada na conta + CREDITO à vista no agente com a classe da despesa recuperada · ação 711' })[lt]}, já conciliado com a linha do extrato.</div>
      </div>}
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------------- [28/10/2026] painel de busca
// Pedido do Alexandre: "abra uma caixa permitindo filtrar por data, nome e valor o contas a pagar que consta no Mega" (banco agrupa títulos,
// nome diferente) e "títulos bloqueados aparecem mas com a informação de bloqueado e a caixa de seleção desligada até que seja aprovado".
// [30/11/2026] + "Já baixados no Mega: só conciliar" (Alexandre): lançamentos da conta já feitos e não conciliados, achados pelo título que
// baixaram. Marcar título em aberto e marcar lançamento se excluem: ou baixa, ou só concilia. Conciliar exige a soma = valor do banco.
function BuscaTitulos({ item, conta, usados, onUsar, onUsarDif, onUsarDesc, onConciliar, onClose }) {
  const pagar = item.tipo === 'P', banco = r2(item.valor_banco);
  const [f, setF] = useState({ venc_ini: somaDias(item.data, -5), venc_fim: somaDias(item.data, 5), nome: '', doc: '', fil: '', modo: 'qualquer', valor: '', vmax: '' });
  const [lista, setLista] = useState(null);
  const [mais, setMais] = useState(false);
  const [sel, setSel] = useState(new Map());          // lancto -> título
  const [baixados, setBaixados] = useState(null);      // lançamentos já baixados e não conciliados
  const [selB, setSelB] = useState(new Map());        // lancto -> lançamento
  const [carregando, setCarregando] = useState(false);
  const [aviso, setAviso] = useState('');
  const num = v => Number(String(v || '').replace(/\./g, '').replace(',', '.'));
  async function filtrar() {
    setCarregando(true); setAviso('');
    const v = num(f.valor), vx = num(f.vmax);
    const faixa = f.modo === 'exato' && v > 0 ? { vmin: v, vmax: v } : f.modo === 'faixa' ? { vmin: v > 0 ? v : '', vmax: vx > 0 ? vx : '' } : {};
    try {
      const r = await api.bxcTitulos({ tipo: item.tipo, org: item.org, conta, data: item.data, venc_ini: f.venc_ini, venc_fim: f.venc_fim, nome: f.nome.trim(), doc: f.doc.trim(), fil: f.fil.trim(), ...faixa });
      setLista(r.titulos || []); setMais(!!r.mais); setBaixados(r.baixados || []);
      setSelB(m => new Map([...m].filter(([k]) => (r.baixados || []).some(b => b.lancto === k))));
    } catch (e) { setAviso(e.detalhe || e.message || 'Falha ao consultar o Mega.'); setLista([]); setBaixados([]); }
    setCarregando(false);
  }
  useEffect(() => { filtrar(); }, []);
  const marcaveis = (lista || []).filter(t => !t.bloqueio);
  const soma = r2([...sel.values()].reduce((s, t) => s + Number(t.saldo || 0), 0)), dif = r2(banco - soma);
  const alterna = t => { setSelB(new Map()); setSel(m => { const n = new Map(m); n.has(t.lancto) ? n.delete(t.lancto) : n.set(t.lancto, t); return n; }); };
  const alternaB = b => { setSel(new Map()); setSelB(m => { const n = new Map(m); n.has(b.lancto) ? n.delete(b.lancto) : n.set(b.lancto, b); return n; }); };
  const somaB = r2([...selB.values()].reduce((s, b) => s + Number(b.vl || 0), 0)), fechaB = selB.size > 0 && Math.abs(r2(banco - somaB)) < 0.005;
  function acharCombinacao() {
    // [30/11/2026] primeiro os já baixados: se eles fecham o valor, a linha é só conciliação (não baixar de novo)
    const subB = (baixados || []).length ? subconjunto((baixados || []).map(b => ({ ...b, saldo: b.vl })), banco) : null;
    if (subB) { setSel(new Map()); setSelB(new Map(subB.map(b => [b.lancto, b]))); setAviso(''); return; }
    const sub = subconjunto(marcaveis, banco);
    if (sub) { setSelB(new Map()); setSel(new Map(sub.map(t => [t.lancto, t]))); setAviso(''); }
    else setAviso(`Nenhuma combinação de até 6 títulos da lista soma ${fmt(banco)}. Ajuste os filtros ou marque à mão.`);
  }
  const enter = e => { if (e.key === 'Enter') filtrar(); };
  const txtDif = Math.abs(dif) < 0.005 ? 'fecha com o banco' : dif > 0 ? `faltam ${fmt(dif)} (vira juros no último título: edite ou peça liberação${pagar ? '' : '; ou use "Lançar Diferença Adto"'})` : `sobram ${fmt(-dif)} (o último título fica com saldo${!pagar && -dif <= 0.99 + 0.0001 ? '; ou use "Lançar Diferença Desconto"' : ''})`;
  return (
    <Modal largura="max-w-4xl" titulo={`Buscar no contas a ${pagar ? 'pagar' : 'receber'}`} onClose={onClose} acoes={<>
      <button className="btn-ghost mr-auto" disabled={carregando || (!marcaveis.length && !(baixados || []).length)} onClick={acharCombinacao}><Sparkles size={15} /> Achar combinação</button>
      <button className="btn-ghost" onClick={onClose}>Cancelar</button>
      {selB.size > 0
        ? <button className="btn-prim" disabled={!fechaB} title={fechaB ? '' : 'A soma dos lançamentos marcados tem que ser igual ao valor do banco'} onClick={() => onConciliar([...selB.values()])}><Link2 size={15} /> Conciliar com {selB.size > 1 ? `estes ${selB.size} lançamentos` : 'este lançamento'}</button>
        : <>{!pagar && sel.size > 0 && dif < -0.005 && -dif <= 0.99 + 0.0001 && onUsarDesc && <button className="btn-ghost" title="Quita os títulos e a falta (até R$ 0,99) vira desconto na ação 608 Desconto Concedido" onClick={() => onUsarDesc([...sel.values()])}><FilePlus2 size={15} /> Usar e Lançar Diferença Desconto ({fmt(-dif)})</button>}
          {!pagar && sel.size > 0 && dif > 0.005 && onUsarDif && <button className="btn-ghost" title="Quita os títulos e a sobra do banco vira adiantamento de cliente (ação 704), conciliado junto" onClick={() => onUsarDif([...sel.values()])}><FilePlus2 size={15} /> Usar e Lançar Diferença Adto ({fmt(dif)})</button>}
          <button className="btn-prim" disabled={!sel.size} onClick={() => onUsar([...sel.values()])}><CheckCircle2 size={15} /> Usar {sel.size > 1 ? `estes ${sel.size} títulos` : 'este título'}</button></>}
    </>}>
      <div className="text-xs text-gray-400 flex flex-wrap gap-x-4">
        <span>{fmtBr(item.data)} · {item.linhas?.[0]?.historico}</span>
        <span className={pagar ? 'text-rose-300' : 'text-emerald-300'}>{pagar ? '−' : '+'} {fmt(banco)}</span>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-6 gap-2 items-end">
        <label className="text-[11px] text-gray-500 col-span-1">Vencimento de<input type="date" className="input py-1.5 mt-1" value={f.venc_ini} onChange={e => setF({ ...f, venc_ini: e.target.value })} /></label>
        <label className="text-[11px] text-gray-500 col-span-1">até<input type="date" className="input py-1.5 mt-1" value={f.venc_fim} onChange={e => setF({ ...f, venc_fim: e.target.value })} /></label>
        <label className="text-[11px] text-gray-500 col-span-2">{pagar ? 'Fornecedor' : 'Cliente'} (nome, fantasia ou CNPJ)<input className="input py-1.5 mt-1" autoFocus value={f.nome} onKeyDown={enter} onChange={e => setF({ ...f, nome: e.target.value })} /></label>
        <label className="text-[11px] text-gray-500 col-span-1">Documento<input className="input py-1.5 mt-1" value={f.doc} onKeyDown={enter} onChange={e => setF({ ...f, doc: e.target.value })} /></label>
        <label className="text-[11px] text-gray-500 col-span-1">Filial (vazio = todas)<input className="input py-1.5 mt-1" inputMode="numeric" placeholder="todas" value={f.fil} onKeyDown={enter} onChange={e => setF({ ...f, fil: e.target.value.replace(/\D/g, '') })} /></label>
        <label className="text-[11px] text-gray-500 col-span-1">Valor (saldo)<select className="input py-1.5 mt-1" value={f.modo} onChange={e => setF({ ...f, modo: e.target.value })}><option value="qualquer">qualquer</option><option value="exato">exato</option><option value="faixa">faixa</option></select></label>
        {f.modo !== 'qualquer' && <label className="text-[11px] text-gray-500 col-span-1">{f.modo === 'faixa' ? 'de' : 'valor'}<input className="input py-1.5 mt-1 text-right" inputMode="decimal" placeholder="0,00" value={f.valor} onKeyDown={enter} onChange={e => setF({ ...f, valor: e.target.value })} /></label>}
        {f.modo === 'faixa' && <label className="text-[11px] text-gray-500 col-span-1">até<input className="input py-1.5 mt-1 text-right" inputMode="decimal" placeholder="0,00" value={f.vmax} onKeyDown={enter} onChange={e => setF({ ...f, vmax: e.target.value })} /></label>}
        <button className="btn-prim py-1.5 col-span-1" disabled={carregando} onClick={filtrar}>{carregando ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} Filtrar</button>
      </div>
      {(baixados || []).length > 0 && <div className="border border-emerald-700/40 rounded-xl">
        <div className="px-3 py-2 text-[11px] uppercase tracking-wider text-emerald-300 border-b border-emerald-800/40">Já baixados no Mega: só conciliar ({fmtN(baixados.length)}) <span className="normal-case tracking-normal text-gray-500">· lançamentos desta conta perto de {fmtBr(item.data)}, ainda não conciliados; o filtro de valor não vale aqui</span></div>
        <div className="max-h-[22vh] overflow-y-auto">{baixados.map(b => {
          const on = selB.has(b.lancto);
          return (
            <label key={`${b.org}.${b.seq}.${b.lancto}`} className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 border-b border-ink-800 last:border-0 cursor-pointer hover:bg-ink-800/60 ${on ? 'bg-emerald-900/20' : ''}`}>
              <input type="checkbox" className="accent-emerald-500 w-4 h-4" checked={on} onChange={() => alternaB(b)} />
              <span className="font-mono text-gray-500 text-xs">{fmtBr(b.data)}</span>
              <span className="text-gray-100 truncate max-w-[240px]" title={b.contraparte}>{b.contraparte || '(sem título)'}</span>
              <span className="text-gray-400 text-xs">{b.tpd} {b.doc} · lanç. {b.lancto}</span>
              <span className="text-gray-500 text-xs truncate max-w-[220px]" title={b.titulos.map(t => `${t.doc}/${t.parcela}`).join(', ')}>baixou {b.titulos.map(t => `${t.doc}/${t.parcela}`).join(', ')}</span>
              <span className="ml-auto font-mono text-gray-200">{fmt(b.vl)}</span>
            </label>);
        })}</div>
        {selB.size > 0 && <div className="px-3 py-1.5 text-xs border-t border-emerald-800/40 flex gap-4"><span>marcados <b className="text-gray-200">{fmtN(selB.size)}</b></span><span>soma <b className="text-gray-200 font-mono">{fmt(somaB)}</b></span>
          <span className={fechaB ? 'text-emerald-300' : 'text-amber-300'}>{fechaB ? 'fecha com o banco: só concilia, não baixa nada' : `diferença ${fmt(Math.abs(r2(banco - somaB)))} para o banco`}</span></div>}
      </div>}
      <div className="border border-ink-700 rounded-xl max-h-[36vh] md:max-h-[46vh] overflow-y-auto">
        {lista === null ? <div className="p-4 text-gray-500 flex items-center gap-2"><Loader2 size={15} className="animate-spin" /> consultando o Mega…</div>
          : !lista.length ? <div className="p-4 text-gray-500">Nenhum título em aberto com esses filtros.</div>
          : lista.map(t => {
              const blq = !!t.bloqueio, on = sel.has(t.lancto);
              return (
                <label key={t.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 border-b border-ink-800 last:border-0 ${blq ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:bg-ink-800/60'} ${on ? 'bg-prim-900/20' : ''}`}
                  title={blq ? `Bloqueado: ${t.bloqueio}. Só pode ser escolhido depois de liberado no Mega.` : ''}>
                  <input type="checkbox" className="accent-prim-500 w-4 h-4" checked={on} disabled={blq} onChange={() => alterna(t)} />
                  <span className="text-gray-100 truncate max-w-[260px]" title={`${t.agn_nome}${t.fantasia && t.fantasia !== t.agn_nome ? ` (${t.fantasia})` : ''} ${t.cnpj}`}>{t.agn_nome}</span>
                  <span className="font-mono text-gray-400">{t.doc}/{t.parcela}</span>
                  <Fil f={t.fil_id} /><span className="text-gray-500 text-xs">venc. {fmtBr(t.venc)}</span>
                  {blq && <Pilula cls="text-rose-300 border-rose-700/40 bg-rose-900/30">bloqueado: {t.bloqueio}</Pilula>}
                  {usados.has(t.lancto) && <Pilula cls="text-amber-300 border-amber-700/40 bg-amber-900/30" title="O mesmo título está sugerido para outra linha do extrato">já sugerido em outra linha</Pilula>}
                  {t.pedido?.status === 'P' && <Pilula cls="text-amber-300 border-amber-700/40 bg-amber-900/30">liberação pendente</Pilula>}
                  <span className="ml-auto font-mono text-gray-200">{fmt(t.saldo)}</span>
                </label>);
            })}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-gray-400">
        <span>{fmtN(lista?.length || 0)}{mais ? '+' : ''} título(s){mais ? ' · refine os filtros para ver todos' : ''}</span>
        <span>marcados <b className="text-gray-200">{fmtN(sel.size)}</b></span>
        <span>soma <b className="text-gray-200 font-mono">{fmt(soma)}</b></span>
        <span>banco <b className="text-gray-200 font-mono">{fmt(banco)}</b></span>
        {sel.size > 0 && <span className={Math.abs(dif) < 0.005 ? 'text-emerald-300' : 'text-amber-300'}>diferença {fmt(Math.abs(dif))} · {txtDif}</span>}
      </div>
      {aviso && <div className="text-xs text-amber-300">{aviso}</div>}
    </Modal>
  );
}
