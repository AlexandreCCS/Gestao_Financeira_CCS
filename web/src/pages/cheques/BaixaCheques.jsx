// [02/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Cheques › BAIXAR CONTAS A RECEBER (tipo R, F2) e PAGAR CONTAS A PAGAR / REPASSE (tipo P, F3).
// Mesma tela para os dois: 1) escolhe cheques na carteira (com saldo a receber ou a pagar), 2) escolhe o agente e os titulos em aberto
// (cliente do cheque por padrao; cheque de terceiro pode baixar titulo de outro cliente; fornecedor no repasse), 3) distribui o valor
// (automatico FIFO por vencimento, editavel), 4) Simular -> Gravar. Grava pela MESMA rotina do Mega (CCS_P_BAIXA_CHEQUE via
// CCS_P_GFIN_CHQ_BAIXA, sql/53): receber sai na Data Pre do cheque; pagar exige titulo aprovado e sem retencao PIS/COFINS/CSLL.
// Estorno continua pela exclusao do movimento no Mega (trigger CCS_T_MOV_CHQ devolve o saldo ao cheque).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, RefreshCw, Loader2, X, CheckCircle2, AlertTriangle, Wand2, History } from 'lucide-react';
import { api } from '../../api/client';
import { Badge, SIT, SITCR } from './Cheques.jsx';
import { casaCheque } from './chequeBusca';
import { useFiltroColunas } from './filtroColunas.jsx';

const fmt   = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN  = v => Number(v || 0).toLocaleString('pt-BR');
const fmtBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '—');
const fmtHr = s => (s ? `${fmtBr(s)} ${String(s).slice(11, 16)}` : '—');
const r2 = v => Math.round(Number(v || 0) * 100) / 100;
// [04/12/2026] data LOCAL (toISOString e UTC: depois das 21h ja dava o dia seguinte)
const hojeIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// [04/12/2026] data da baixa do PAGAR por cheque, a mesma regra do banco (sql/58): ate a Data Pre = Data Pre; depois dela = hoje
const dataBaixaPag = c => { const pre = String(c.dt_pre || '').slice(0, 10); const h = hojeIso(); return pre && pre > h ? pre : h; };

function Agente({ tau, value, nome, onChange }) {
  const [q, setQ] = useState(''); const [itens, setItens] = useState([]); const [busy, setBusy] = useState(false); const t = useRef(null);
  useEffect(() => { clearTimeout(t.current); if (q.trim().length < 2) { setItens([]); return; } t.current = setTimeout(() => { setBusy(true); api.chqAgentes(q.trim(), tau).then(r => setItens(r.itens || [])).catch(() => setItens([])).finally(() => setBusy(false)); }, 350); return () => clearTimeout(t.current); }, [q, tau]);
  if (value) return <div className="flex items-center gap-2 input"><span className="flex-1 truncate text-gray-100">{value} · {nome}</span><button type="button" className="text-gray-500 hover:text-gray-200" onClick={() => { onChange(null, ''); setQ(''); }}><X size={14} /></button></div>;
  return (
    <div className="relative">
      <div className="flex items-center gap-2 input"><Search size={14} className="text-gray-500" /><input className="flex-1 bg-transparent outline-none" placeholder={tau === 'F' ? 'fornecedor: nome, fantasia, CNPJ ou código' : 'cliente: nome, fantasia, CNPJ ou código'} value={q} onChange={e => setQ(e.target.value)} />{busy && <Loader2 size={14} className="animate-spin text-gray-500" />}</div>
      {itens.length > 0 && <div className="absolute z-20 mt-1 w-full max-h-64 overflow-auto rounded-lg bg-ink-900 border border-ink-700 shadow-xl">{itens.map(a => <button type="button" key={a.id} className="w-full text-left px-3 py-2 text-sm hover:bg-ink-800" onClick={() => { onChange(a.id, a.nome); setItens([]); setQ(''); }}><div className="text-gray-100">{a.nome}</div><div className="text-[11px] text-gray-500">{a.id}{a.cgc ? ` · ${a.cgc}` : ''}</div></button>)}</div>}
    </div>
  );
}

export default function BaixaCheques({ tipo }) {
  const R = tipo === 'R';
  const [filtros, setFiltros] = useState(null); const [fil, setFil] = useState('');
  const [cheques, setCheques] = useState(null); const [busca, setBusca] = useState('');
  const [sel, setSel] = useState({});                   // seq -> cheque selecionado
  const [agn, setAgn] = useState(null); const [agnNome, setAgnNome] = useState('');
  const [doc, setDoc] = useState('');
  const [titulos, setTitulos] = useState(null);
  const [aloc, setAloc] = useState({});                 // chave titulo -> valor alocado (string)
  const [sim, setSim] = useState(null); const [res, setRes] = useState(null); const [rodando, setRodando] = useState(false); const [erro, setErro] = useState('');
  const [hist, setHist] = useState(null);
  const chaveT = t => `${t.org}:${t.tab}:${t.mseq}:${t.lanc}`;

  useEffect(() => { api.chqFiltros().then(r => { setFiltros(r); if (r.filiais?.length) setFil(String(r.filiais[0].fil)); }).catch(e => setErro(e.detalhe || e.message)); }, []);
  // [03/12/2026] RECEBER: saldo a receber e saldo a pagar sao independentes (como no Mega). Cheque ja repassado ao fornecedor (REPASSADO,
  // saldo a pagar 0) ainda pode baixar o contas a receber; o filtro de carteira so vale para o PAGAR. Devolvido fica fora pelo status B.
  const carregarCheques = () => { if (!fil) return; setCheques(null); api.chqLista({ fil, status: 'B', com_saldo: tipo, ...(R ? {} : { situacao: 'A_COMPENSAR,DISPONIVEL,REPASSE_PARCIAL' }), q: busca, limite: 400 }).then(r => setCheques(r.itens || [])).catch(e => { setCheques([]); setErro(e.detalhe || e.message); }); };
  useEffect(() => { carregarCheques(); }, [fil]);
  useEffect(() => { api.chqBaixas(tipo, 30).then(r => setHist(r.itens || [])).catch(() => setHist([])); }, [tipo, res]);

  const selecionados = Object.values(sel);
  const totalCheques = useMemo(() => r2(selecionados.reduce((a, c) => a + (R ? c.saldo_rec : c.saldo_pag), 0)), [sel]);
  const datasPag = useMemo(() => [...new Set(selecionados.map(dataBaixaPag))].sort(), [sel]);
  const org = selecionados[0]?.org || Number(filtros?.filiais?.find(x => String(x.fil) === fil)?.org) || 20;
  useEffect(() => { if (R && selecionados.length && !agn) { setAgn(selecionados[0].agn); setAgnNome(selecionados[0].agn_nome); } }, [sel]);

  // so titulos da MESMA organizacao do cheque: cheque da org 20 contra titulo da org 10 o Mega recusa ("codigo de contabilizacao nao
  // encontrado", medido em simulacao 02/12). O titulo da industria (org 10) e baixado pelo deposito, no Baixar e Conciliar.
  const buscarTitulos = () => { if (!agn && doc.trim().length < 2) return; setTitulos(null); setSim(null); setAloc({}); api.chqTitulos({ tipo, agn: agn || '', doc: doc.trim(), org }).then(r => setTitulos(r.itens || [])).catch(e => { setTitulos([]); setErro(e.detalhe || e.message); }); };
  useEffect(() => { if (agn) buscarTitulos(); else setTitulos(null); }, [agn, tipo]);

  const totalAloc = useMemo(() => r2(Object.values(aloc).reduce((a, v) => a + (Number(String(v).replace(',', '.')) || 0), 0)), [aloc]);
  const distribuir = () => {
    let resto = totalCheques; const a = {};
    for (const t of (titulos || [])) { if (resto <= 0) break; if (!R && (!t.reconhecido || t.pcc)) continue; const v = r2(Math.min(t.saldo, resto)); if (v > 0) { a[chaveT(t)] = v.toFixed(2); resto = r2(resto - v); } }
    setAloc(a); setSim(null);
  };
  // itens = cheques x titulos: percorre os cheques na ordem escolhida e enche cada titulo alocado (um titulo pode levar mais de um cheque)
  const itens = useMemo(() => {
    const out = []; const chq = selecionados.map(c => ({ seq: c.seq, resto: r2(R ? c.saldo_rec : c.saldo_pag) })); let i = 0;
    for (const t of (titulos || [])) {
      let falta = r2(Number(String(aloc[chaveT(t)] || '').replace(',', '.')) || 0);
      while (falta > 0 && i < chq.length) {
        const v = r2(Math.min(falta, chq[i].resto));
        if (v > 0) { out.push({ seq: chq[i].seq, tab: t.tab, mseq: t.mseq, lanc: t.lanc, valor: v, doc: t.doc, parcela: t.parcela }); falta = r2(falta - v); chq[i].resto = r2(chq[i].resto - v); }
        if (chq[i].resto <= 0) i++;
      }
      if (falta > 0) out.push({ erro: `faltam ${fmt(falta)} de cheque para ${t.doc}-${t.parcela}`, doc: t.doc });
    }
    return out;
  }, [aloc, sel, titulos]);
  const itensErro = itens.find(x => x.erro);
  const podeSimular = selecionados.length > 0 && itens.length > 0 && !itensErro && totalAloc > 0;

  async function rodar(simular) {
    setRodando(true); setErro('');
    try {
      const r = await api.chqBaixa({ tipo, org, fil: Number(fil), simular, itens: itens.filter(x => !x.erro).map(x => ({ seq: x.seq, tab: x.tab, mseq: x.mseq, lanc: x.lanc, valor: x.valor })) });
      if (simular) { setSim(r); setRodando(false); return r; }
      else if (r.status === 'B') { setRes(r); setSel({}); setAloc({}); setTitulos(null); setAgn(null); setAgnNome(''); setSim(null); carregarCheques(); }
      else setErro(r.mensagem || 'Recusado.');
    } catch (e) { setErro(e.detalhe || e.message || 'Falha.'); }
    setRodando(false);
    return null;
  }
  // [03/12/2026] Quality: o botao principal so liberava depois do Simular e parecia ativo (verde) travado. Agora valida e grava no mesmo clique.
  async function executar() { const v = sim && sim.status === 'S' ? sim : await rodar(true); if (v && v.status === 'S') await rodar(false); }
  const listaBusca = (cheques || []).filter(c => casaCheque(c, busca));
  // [07/12/2026] Quality: filtro em cada coluna das grades de cheque e de titulo.
  const FC = useFiltroColunas(listaBusca, [null, { k: 'num', txt: c => `${c.numero} seq ${c.seq} ${c.banco}/${c.agencia}` }, { k: 'pre', txt: c => fmtBr(c.dt_pre) },
    { k: 'emi', txt: c => `${c.emitente} ${c.agn} ${c.agn_nome} ${c.agn_fantasia}` }, { k: 'sal', txt: c => `${fmt(R ? c.saldo_rec : c.saldo_pag)} ${fmt(c.valor)}` },
    { k: 'sit', txt: c => `${SIT[c.situacao]?.[0] || c.situacao} ${SITCR[c.sit_cr]?.[0] || ''}` }]);
  const listaCheques = FC.filtradas;
  const FT = useFiltroColunas(titulos || [], [{ k: 'doc', txt: t => `${t.doc}-${t.parcela} ${t.tpd} ${t.forma || ''} ${t.nome || ''}` }, { k: 'org', txt: t => `${t.org}/${t.fil}` },
    { k: 'ven', txt: t => fmtBr(t.prorrogado || t.venc) }, { k: 'sal', txt: t => `${fmt(t.saldo)} ${fmt(t.valor)}` }, null]);

  return (
    <div className="p-6 space-y-5 max-w-[1500px] mx-auto">
      <div className="flex flex-wrap items-end gap-4">
        <div><h1 className="text-2xl font-semibold text-gray-100 tracking-tight">{R ? 'Baixar contas a receber com cheque' : 'Pagar contas a pagar com cheque (repasse)'}</h1>
          <p className="text-sm text-gray-500">{R ? 'Escolha os cheques e os títulos do cliente. A baixa sai na Data Pré do cheque, como no Mega (ação 706, conta 1100).' : 'Escolha os cheques da carteira e as duplicatas aprovadas do fornecedor. Sai na Data Pré do cheque, ou hoje se ela já passou (ação 705, forma CHP, conta 1100).'}</p></div>
        <div className="ml-auto flex items-center gap-2">
          <select className="input w-auto" value={fil} onChange={e => { setFil(e.target.value); setSel({}); }}>{(filtros?.filiais || []).map(x => <option key={x.fil} value={x.fil}>{x.fil} · {x.nome}</option>)}</select>
          <button className="btn-ghost text-xs" onClick={carregarCheques}><RefreshCw size={14} /> Atualizar</button>
        </div>
      </div>
      {erro && <div className="bg-rose-900/40 text-rose-200 text-sm rounded-lg p-3 flex justify-between"><span>{erro}</span><button onClick={() => setErro('')}><X size={14} /></button></div>}
      {res && <div className="bg-emerald-900/30 text-emerald-200 text-sm rounded-lg p-4 space-y-1">
        <div className="flex items-center gap-2"><CheckCircle2 size={16} /> {res.mensagem} <span className="text-emerald-400/70">· log {res.log_id}</span><button className="ml-auto text-emerald-300" onClick={() => setRes(null)}><X size={14} /></button></div>
        {(res.titulos || []).map((t, i) => <div key={i} className="text-xs">cheque {t.seq} → {t.doc}-{t.parcela} (org {t.org}) {fmt(t.valor)}{t.baixa ? ` · lançamento da baixa ${t.baixa}` : ''}{t.acaom ? ` · ação-movimento ${t.acaom}` : ''}</div>)}
      </div>}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* 1. cheques */}
        <div className="card p-4 space-y-3">
          <div className="flex items-center gap-2"><h2 className="text-sm font-semibold text-gray-200">1. Cheques na carteira {R ? 'com saldo a receber' : 'com saldo a pagar'}</h2>
            <div className="ml-auto flex items-center gap-1 input w-64 py-1"><Search size={13} className="text-gray-500" /><input className="flex-1 bg-transparent outline-none text-xs" placeholder="nº, emitente, cliente (nome ou código), CNPJ, valor 10,00" value={busca} onChange={e => setBusca(e.target.value)} /></div></div>
          {cheques === null && <div className="text-xs text-gray-400 flex items-center gap-2 py-6 justify-center"><Loader2 size={14} className="animate-spin" /> carregando…</div>}
          {cheques && listaBusca.length === 0 && <div className="text-xs text-gray-500 py-6 text-center">Nenhum cheque com saldo nesta filial.</div>}
          {listaBusca.length > 0 && <div className="max-h-[420px] overflow-auto"><table className="w-full text-xs"><thead className="text-gray-500 uppercase text-[10px] tracking-wider sticky top-0 bg-ink-800"><tr><th></th><th className="text-left px-2 py-1">Nº</th><th className="text-left px-2 py-1">Data Pré</th><th className="text-left px-2 py-1">Emitente / cliente</th><th className="text-right px-2 py-1">{R ? 'Saldo rec.' : 'Saldo pag.'}</th><th className="px-2 py-1">Situação</th></tr>{FC.linha()}</thead>
            <tbody>{listaCheques.length === 0 && <tr><td colSpan={6} className="px-2 py-4 text-center text-gray-500">Nenhum cheque com os filtros das colunas.</td></tr>}{listaCheques.map(c => { const on = !!sel[c.seq]; return (
              <tr key={c.seq} className={`border-t border-ink-700 cursor-pointer ${on ? 'bg-prim-600/20' : 'hover:bg-ink-700/40'}`} onClick={() => { setSim(null); setSel(s => { const n = { ...s }; if (n[c.seq]) delete n[c.seq]; else n[c.seq] = c; return n; }); }}>
                <td className="px-2"><input type="checkbox" readOnly checked={on} /></td>
                <td className="px-2 py-1 font-mono text-gray-100">{c.numero}<div className="text-[10px] text-gray-500">seq {c.seq} · {c.banco}/{c.agencia}</div></td>
                <td className={`px-2 py-1 ${c.dt_pre > hojeIso() ? 'text-amber-300' : 'text-gray-200'}`}>{fmtBr(c.dt_pre)}</td>
                <td className="px-2 py-1 text-gray-300 max-w-[240px]"><div className="truncate">{c.emitente}</div><div className="text-[10px] text-gray-500 truncate">{c.agn} · {c.agn_nome}</div></td>
                <td className="px-2 py-1 text-right text-emerald-300 whitespace-nowrap">{fmt(R ? c.saldo_rec : c.saldo_pag)}<div className="text-[10px] text-gray-500">de {fmt(c.valor)}</div></td>
                <td className="px-2 py-1"><Badge sit={c.situacao} /><div className={`text-[10px] ${SITCR[c.sit_cr]?.[1]}`}>{SITCR[c.sit_cr]?.[0]}</div></td></tr>); })}</tbody></table></div>}
          <div className="text-sm text-gray-300 flex justify-between"><span>{fmtN(selecionados.length)} cheque(s) selecionado(s)</span><span className="text-gray-100 font-semibold">{fmt(totalCheques)}</span></div>
        </div>

        {/* 2. agente + titulos */}
        <div className="card p-4 space-y-3">
          <h2 className="text-sm font-semibold text-gray-200">2. {R ? 'Cliente e títulos a receber' : 'Fornecedor e duplicatas a pagar'}</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <div className="md:col-span-2"><Agente tau={R ? 'C' : 'F'} value={agn} nome={agnNome} onChange={(id, nome) => { setAgn(id); setAgnNome(nome); setTitulos(null); setAloc({}); }} /></div>
            <div className="flex gap-1"><input className="input" placeholder="ou nº do documento" value={doc} onChange={e => setDoc(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') buscarTitulos(); }} /><button className="btn-ghost px-2" onClick={buscarTitulos}><Search size={14} /></button></div>
          </div>
          {R && selecionados.length > 0 && agn && selecionados.some(c => c.agn !== agn) && <div className="text-[11px] text-amber-300 flex items-center gap-1"><AlertTriangle size={12} /> cheque de terceiro: o título é de outro cliente que não o do cheque.</div>}
          <div className="text-[11px] text-gray-600">Só títulos da organização {org} (a do cheque): o Mega não baixa título de outra organização com cheque.</div>
          {/* [04/12/2026] data da baixa travada: calculada por cheque (Data Pré; se já passou, hoje). O banco aplica a mesma regra. */}
          {!R && <div className="text-xs text-gray-400 flex flex-wrap items-center gap-2">Data da baixa
            <span className="input w-auto py-1 bg-ink-900 text-gray-200 cursor-not-allowed" title="Automática: não pode ser alterada">{datasPag.length === 0 ? '—' : datasPag.length === 1 ? fmtBr(datasPag[0]) : 'por cheque (ver abaixo)'}</span>
            <span className="text-gray-600">(automática: a Data Pré do cheque; se ela já passou, hoje. O contas a pagar é baixado na mesma data.)</span></div>}
          {titulos === null && agn && <div className="text-xs text-gray-400 flex items-center gap-2 py-4 justify-center"><Loader2 size={14} className="animate-spin" /> buscando títulos…</div>}
          {titulos && titulos.length === 0 && <div className="text-xs text-gray-500 py-4 text-center">Nenhum título em aberto.</div>}
          {titulos && titulos.length > 0 && (<>
            <div className="flex items-center gap-2"><button className="btn-ghost text-xs py-1" onClick={distribuir} disabled={!selecionados.length}><Wand2 size={13} /> Distribuir {fmt(totalCheques)} por vencimento</button><span className="text-xs text-gray-500">ou digite o valor em cada título</span></div>
            <div className="max-h-[360px] overflow-auto"><table className="w-full text-xs"><thead className="text-gray-500 uppercase text-[10px] tracking-wider sticky top-0 bg-ink-800"><tr><th className="text-left px-2 py-1">Documento</th><th className="text-left px-2 py-1">Org/fil</th><th className="text-left px-2 py-1">Venc.</th><th className="text-right px-2 py-1">Saldo</th><th className="text-right px-2 py-1 w-32">Usar</th></tr>{FT.linha()}</thead>
              <tbody>{FT.filtradas.map(t => { const k = chaveT(t); const bloq = !R && (!t.reconhecido || t.pcc); return (
                <tr key={k} className={`border-t border-ink-700 ${bloq ? 'opacity-60' : ''}`}>
                  <td className="px-2 py-1 text-gray-100">{t.doc}-{t.parcela} <span className="text-gray-500">{t.tpd}</span>{t.forma ? <div className="text-[10px] text-gray-500">{t.forma}</div> : null}{!R && !t.reconhecido && <div className="text-[10px] text-rose-300">não aprovada (reconhecida)</div>}{t.pcc && <div className="text-[10px] text-rose-300">retenção PIS/COFINS/CSLL: pagar pelo Mega</div>}{agn && t.agn !== agn ? <div className="text-[10px] text-gray-500">{t.nome}</div> : null}</td>
                  <td className="px-2 py-1 text-gray-400">{t.org}/{t.fil}</td>
                  <td className={`px-2 py-1 ${(t.prorrogado || t.venc) < hojeIso() ? 'text-amber-300' : 'text-gray-300'}`}>{fmtBr(t.prorrogado || t.venc)}</td>
                  <td className="px-2 py-1 text-right text-gray-100 whitespace-nowrap">{fmt(t.saldo)}<div className="text-[10px] text-gray-500">de {fmt(t.valor)}</div></td>
                  <td className="px-2 py-1"><input type="number" step="0.01" min="0" max={t.saldo} disabled={bloq} className="input text-right py-1" value={aloc[k] ?? ''} onChange={e => { setAloc(a => ({ ...a, [k]: e.target.value })); setSim(null); }} /></td></tr>); })}</tbody></table></div>
          </>)}
          <div className="text-sm flex justify-between"><span className="text-gray-300">usado nos títulos</span><span className={`font-semibold ${totalAloc > totalCheques + 0.004 ? 'text-rose-300' : 'text-gray-100'}`}>{fmt(totalAloc)} <span className="text-gray-500 font-normal">de {fmt(totalCheques)}</span></span></div>
          {itensErro && <div className="text-xs text-rose-300">{itensErro.erro}</div>}
          {totalAloc > 0 && totalAloc < totalCheques - 0.004 && <div className="text-[11px] text-gray-500">O que sobrar fica como saldo no cheque (baixa parcial do cheque).</div>}
        </div>
      </div>

      {/* 3. resumo + simular/gravar */}
      <div className="card p-4 space-y-3">
        <h2 className="text-sm font-semibold text-gray-200">3. Confirmação</h2>
        {itens.filter(x => !x.erro).length > 0 && <div className="flex flex-wrap gap-2 text-xs">{itens.filter(x => !x.erro).map((x, i) => <span key={i} className="px-2 py-1 rounded bg-ink-900 border border-ink-700 text-gray-300">cheque {x.seq} → {x.doc}-{x.parcela} <span className="text-gray-100">{fmt(x.valor)}</span>{!R && sel[x.seq] ? <span className="text-gray-500"> · baixa em {fmtBr(dataBaixaPag(sel[x.seq]))}</span> : null}</span>)}</div>}
        {sim && <div className={`text-sm rounded-lg p-3 flex items-start gap-2 ${sim.status === 'S' ? 'bg-emerald-900/30 text-emerald-200' : 'bg-rose-900/40 text-rose-200'}`}>{sim.status === 'S' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}<span>{sim.mensagem}</span></div>}
        <div className="flex gap-2 justify-end">
          <button className="btn-ghost text-xs" disabled={rodando || !podeSimular} onClick={() => rodar(true)}>{rodando ? <Loader2 size={13} className="animate-spin" /> : null} Simular</button>
          <button className="btn-prim text-xs disabled:opacity-50" disabled={rodando} title="Valida no Mega e grava" onClick={executar}>{rodando ? <Loader2 size={13} className="animate-spin" /> : null} {R ? 'Baixar no Mega' : 'Pagar no Mega'}</button>
        </div>
      </div>

      <div className="card p-4 space-y-2">
        <h2 className="text-sm font-semibold text-gray-200 flex items-center gap-2"><History size={14} /> Feitas pelo Gestor nos últimos 30 dias</h2>
        {hist === null && <div className="text-xs text-gray-500">carregando…</div>}
        {hist && hist.length === 0 && <div className="text-xs text-gray-500">Nenhuma ainda.</div>}
        {(hist || []).map(h => <div key={h.id} className="text-xs text-gray-300 border-t border-ink-700 py-1.5"><span className="text-gray-500">{fmtHr(h.dt)}</span> · log {h.id} · fil {h.fil} · {h.login} · <span className="text-gray-100">{fmt(h.valor)}</span> · {h.qt} título(s) · controle {h.ctrl || '—'}{h.status === 'E' ? <span className="text-rose-300"> · estornada</span> : null}<div className="text-[11px] text-gray-500 break-words">{h.itens}</div></div>)}
      </div>
    </div>
  );
}
