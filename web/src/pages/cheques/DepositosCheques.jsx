// [02/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Cheques › DEPÓSITO EM CONTA PRÓPRIA (F4). Função nova: hoje o depósito do cheque no banco
// não é registrado em lugar nenhum. Monta um LOTE (cheques da carteira + conta bancária + data), imprime a relação e permite desfazer.
// Modo atual (CHQ_DEP_MODO = 0): só registro no Gestor — o cheque fica marcado como depositado (lote), a coluna "Ocorrência" da tela do
// Mega ganha o texto "DEPOSITADO LOTE n", e NADA muda nos saldos nem gera movimento no Mega (a linha DEP CHEQUE do extrato continua
// baixando os títulos da org 10 no Baixar e Conciliar). O movimento contábil do depósito entra depois da decisão da contabilidade.
import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Loader2, X, CheckCircle2, AlertTriangle, Printer, Undo2, Search } from 'lucide-react';
import { api } from '../../api/client';
import { Badge, SIT, SITCR } from './Cheques.jsx';
import { casaCheque } from './chequeBusca';
import { useFiltroColunas } from './filtroColunas.jsx';

const fmt   = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN  = v => Number(v || 0).toLocaleString('pt-BR');
const fmtBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '—');
const fmtHr = s => (s ? `${fmtBr(s)} ${String(s).slice(11, 16)}` : '—');
const hojeIso = () => new Date().toISOString().slice(0, 10);
const r2 = v => Math.round(Number(v || 0) * 100) / 100;

function imprimirLote(l, itens) {
  const w = window.open('', '_blank', 'width=900,height=700'); if (!w) return;
  const linhas = itens.map(i => `<tr><td>${i.banco}</td><td>${i.agencia}</td><td>${i.conta}</td><td>${i.numero}</td><td>${fmtBr(i.dt_pre)}</td><td>${i.emitente || ''}</td><td style="text-align:right">${fmt(i.valor)}</td></tr>`).join('');
  w.document.write(`<html><head><title>Lote de depósito ${l.id}</title><style>body{font-family:Arial,sans-serif;font-size:12px;margin:24px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px 6px}th{background:#eee;text-align:left}h2{margin:0 0 4px}</style></head><body>
    <h2>Relação de cheques depositados — lote ${l.id}</h2><div>Conta: ${l.cta} · ${l.cta_nome}<br/>Data do depósito: ${fmtBr(l.dt)} · Filial ${l.fil} · ${l.qt} cheque(s) · total ${fmt(l.valor)}${l.obs ? `<br/>Obs: ${l.obs}` : ''}</div><br/>
    <table><thead><tr><th>Banco</th><th>Agência</th><th>Conta</th><th>Nº cheque</th><th>Bom para</th><th>Emitente</th><th>Valor</th></tr></thead><tbody>${linhas}</tbody>
    <tfoot><tr><th colspan="6">Total</th><th style="text-align:right">${fmt(l.valor)}</th></tr></tfoot></table>
    <br/><div>Gerado pelo Gestor Financeiro CCS em ${new Date().toLocaleString('pt-BR')} por ${l.login}</div><script>window.print()</script></body></html>`);
  w.document.close();
}

export default function DepositosCheques() {
  const [filtros, setFiltros] = useState(null); const [fil, setFil] = useState('');
  const [contas, setContas] = useState([]); const [cta, setCta] = useState('');
  const [cheques, setCheques] = useState(null); const [busca, setBusca] = useState(''); const [sel, setSel] = useState({});
  const [data, setData] = useState(hojeIso()); const [obs, setObs] = useState(''); const [confPre, setConfPre] = useState(false);
  const [sim, setSim] = useState(null); const [res, setRes] = useState(null); const [rodando, setRodando] = useState(false); const [erro, setErro] = useState('');
  const [lotes, setLotes] = useState(null); const [aberto, setAberto] = useState(null); const [itensLote, setItensLote] = useState(null); const [desfazer, setDesfazer] = useState(null);

  useEffect(() => {
    api.chqFiltros().then(r => { setFiltros(r); if (r.filiais?.length) setFil(String(r.filiais[0].fil)); }).catch(e => setErro(e.detalhe || e.message));
    api.chqContas().then(r => { setContas(r.itens || []); const c14424 = (r.itens || []).find(x => x.agn === 14424); if (c14424) setCta(String(c14424.agn)); }).catch(() => {});
  }, []);
  const carregarCheques = () => { if (!fil) return; setCheques(null); api.chqLista({ fil, status: 'B', com_saldo: 'P', situacao: 'A_COMPENSAR,DISPONIVEL,REPASSE_PARCIAL', limite: 600 }).then(r => setCheques(r.itens || [])).catch(e => { setCheques([]); setErro(e.detalhe || e.message); }); };
  const carregarLotes = () => { setLotes(null); api.chqLotes(90).then(r => setLotes(r.itens || [])).catch(() => setLotes([])); };
  useEffect(() => { carregarCheques(); setSel({}); }, [fil]);
  useEffect(() => { carregarLotes(); }, [res]);
  useEffect(() => { if (aberto) { setItensLote(null); api.chqLote(aberto.id).then(r => setItensLote(r.itens || [])).catch(() => setItensLote([])); } }, [aberto]);

  const selecionados = Object.values(sel);
  const total = useMemo(() => r2(selecionados.reduce((a, c) => a + c.saldo_pag, 0)), [sel]);
  const preFuturo = selecionados.filter(c => c.dt_pre && c.dt_pre > data);
  const org = selecionados[0]?.org || Number(filtros?.filiais?.find(x => String(x.fil) === fil)?.org) || 20;
  const listaBusca = (cheques || []).filter(c => casaCheque(c, busca));
  // [07/12/2026] Quality: filtro em cada coluna da grade.
  const FC = useFiltroColunas(listaBusca, [null, { k: 'bco', txt: c => `${c.banco}/${c.agencia}/${c.conta}` }, { k: 'num', txt: c => `${c.numero} seq ${c.seq}` },
    { k: 'pre', txt: c => fmtBr(c.dt_pre) }, { k: 'emi', txt: c => `${c.emitente} ${c.agn} ${c.agn_nome} ${c.agn_fantasia}` }, { k: 'sal', txt: c => fmt(c.saldo_pag) },
    { k: 'sit', txt: c => `${SIT[c.situacao]?.[0] || c.situacao} ${SITCR[c.sit_cr]?.[0] || ''}` }]);
  const lista = FC.filtradas;
  const marcarTodos = (soDisponiveis) => { const n = {}; for (const c of lista) if (!soDisponiveis || c.situacao === 'DISPONIVEL') n[c.seq] = c; setSel(n); setSim(null); };

  async function rodar(simular) {
    setRodando(true); setErro('');
    try {
      const r = await api.chqLoteCriar({ org, fil: Number(fil), cta: Number(cta), data, obs, confirma_pre: confPre, simular, seqs: selecionados.map(c => c.seq) });
      if (simular) { setSim(r); setRodando(false); return r; }
      else if (r.status === 'B') { setRes(r); setSel({}); setSim(null); setObs(''); setConfPre(false); carregarCheques(); }
      else setErro(r.mensagem || 'Recusado.');
    } catch (e) { setErro(e.detalhe || e.message || 'Falha.'); }
    setRodando(false);
    return null;
  }
  // [03/12/2026] Quality: o botao principal so liberava depois do Simular e parecia ativo (verde) travado. Agora valida e grava no mesmo clique.
  async function executar() { const v = sim && sim.status === 'S' ? sim : await rodar(true); if (v && v.status === 'S') await rodar(false); }
  async function confirmarDesfazer() {
    setRodando(true);
    try { const r = await api.chqLoteDesfazer(desfazer.id, desfazer.motivo); if (r.status === 'B') { setDesfazer(null); setAberto(null); carregarLotes(); carregarCheques(); } else setErro(r.mensagem); } catch (e) { setErro(e.detalhe || e.message); }
    setRodando(false);
  }

  return (
    <div className="p-6 space-y-5 max-w-[1500px] mx-auto">
      <div className="flex flex-wrap items-end gap-4">
        <div><h1 className="text-2xl font-semibold text-gray-100 tracking-tight">Depósito em conta própria</h1><p className="text-sm text-gray-500">Monte o lote com os cheques que vão para o banco, imprima a relação e acompanhe. O cheque sai da carteira e fica marcado como depositado.</p></div>
        <div className="ml-auto flex items-center gap-2">
          <select className="input w-auto" value={fil} onChange={e => setFil(e.target.value)}>{(filtros?.filiais || []).map(x => <option key={x.fil} value={x.fil}>{x.fil} · {x.nome}</option>)}</select>
          <button className="btn-ghost text-xs" onClick={() => { carregarCheques(); carregarLotes(); }}><RefreshCw size={14} /> Atualizar</button>
        </div>
      </div>
      {erro && <div className="bg-rose-900/40 text-rose-200 text-sm rounded-lg p-3 flex justify-between"><span>{erro}</span><button onClick={() => setErro('')}><X size={14} /></button></div>}
      {res && <div className="bg-emerald-900/30 text-emerald-200 text-sm rounded-lg p-4 flex items-center gap-2"><CheckCircle2 size={16} /> {res.mensagem}<button className="ml-auto" onClick={() => setRes(null)}><X size={14} /></button></div>}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 card p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2"><h2 className="text-sm font-semibold text-gray-200">1. Cheques na carteira (com saldo a pagar)</h2>
            <div className="ml-auto flex items-center gap-2">
              <div className="flex items-center gap-1 input w-56 py-1"><Search size={13} className="text-gray-500" /><input className="flex-1 bg-transparent outline-none text-xs" placeholder="nº, emitente, cliente (nome ou código), CNPJ, valor 10,00" value={busca} onChange={e => setBusca(e.target.value)} /></div>
              <button className="btn-ghost text-xs py-1" onClick={() => marcarTodos(true)}>Marcar os que já podem ir</button>
              <button className="btn-ghost text-xs py-1" onClick={() => setSel({})}>Limpar</button></div></div>
          {cheques === null && <div className="text-xs text-gray-400 flex items-center gap-2 py-6 justify-center"><Loader2 size={14} className="animate-spin" /> carregando…</div>}
          {cheques && listaBusca.length === 0 && <div className="text-xs text-gray-500 py-6 text-center">Nenhum cheque na carteira desta filial.</div>}
          {listaBusca.length > 0 && <div className="max-h-[480px] overflow-auto"><table className="w-full text-xs"><thead className="text-gray-500 uppercase text-[10px] tracking-wider sticky top-0 bg-ink-800"><tr><th></th><th className="text-left px-2 py-1">Banco/ag/conta</th><th className="text-left px-2 py-1">Nº</th><th className="text-left px-2 py-1">Bom para</th><th className="text-left px-2 py-1">Emitente / cliente</th><th className="text-right px-2 py-1">Saldo a pagar</th><th className="px-2 py-1">Situação</th></tr>{FC.linha()}</thead>
            <tbody>{lista.length === 0 && <tr><td colSpan={7} className="px-2 py-4 text-center text-gray-500">Nenhum cheque com os filtros das colunas.</td></tr>}{lista.map(c => { const on = !!sel[c.seq]; return (
              <tr key={c.seq} className={`border-t border-ink-700 cursor-pointer ${on ? 'bg-prim-600/20' : 'hover:bg-ink-700/40'}`} onClick={() => { setSim(null); setSel(s => { const n = { ...s }; if (n[c.seq]) delete n[c.seq]; else n[c.seq] = c; return n; }); }}>
                <td className="px-2"><input type="checkbox" readOnly checked={on} /></td>
                <td className="px-2 py-1 font-mono text-gray-400 whitespace-nowrap">{c.banco}/{c.agencia}/{c.conta}</td>
                <td className="px-2 py-1 font-mono text-gray-100">{c.numero}<div className="text-[10px] text-gray-500">seq {c.seq}</div></td>
                <td className={`px-2 py-1 whitespace-nowrap ${c.dt_pre > data ? 'text-amber-300' : 'text-gray-200'}`}>{fmtBr(c.dt_pre)}</td>
                <td className="px-2 py-1 text-gray-300 max-w-[240px]"><div className="truncate">{c.emitente}</div><div className="text-[10px] text-gray-500 truncate">{c.agn_nome}</div></td>
                <td className="px-2 py-1 text-right text-emerald-300 whitespace-nowrap">{fmt(c.saldo_pag)}</td>
                <td className="px-2 py-1"><Badge sit={c.situacao} /><div className={`text-[10px] ${SITCR[c.sit_cr]?.[1]}`}>{SITCR[c.sit_cr]?.[0]}</div></td></tr>); })}</tbody></table></div>}
        </div>
        <div className="card p-4 space-y-3">
          <h2 className="text-sm font-semibold text-gray-200">2. Lote</h2>
          <label className="text-xs text-gray-400 space-y-1 block"><span>Conta bancária de destino</span><select className="input" value={cta} onChange={e => { setCta(e.target.value); setSim(null); }}><option value="">escolha…</option><optgroup label="Contas do Gestor (o extrato concilia no Baixar e conciliar)">{contas.filter(c => c.gestor).map(c => <option key={c.agn} value={c.agn}>{c.agn} · {c.nome}{c.fil ? ` (fil ${c.fil})` : ''}</option>)}</optgroup><optgroup label="Outras contas do Mega (só registra o lote)">{contas.filter(c => !c.gestor).map(c => <option key={c.agn} value={c.agn}>{c.agn} · {c.nome}{c.fil ? ` (fil ${c.fil})` : ''}</option>)}</optgroup></select>{cta && contas.find(c => String(c.agn) === String(cta) && !c.gestor) && <div className="text-[11px] text-amber-300">Conta fora do Baixar e conciliar: o lote fica registrado, mas a linha do extrato dessa conta não concilia pelo Gestor.</div>}</label>
          <label className="text-xs text-gray-400 space-y-1 block"><span>Data do depósito</span><input type="date" className="input" value={data} max={hojeIso()} onChange={e => { setData(e.target.value); setSim(null); }} /></label>
          <label className="text-xs text-gray-400 space-y-1 block"><span>Observação</span><input className="input" maxLength={400} value={obs} onChange={e => setObs(e.target.value)} /></label>
          <div className="kpi"><div className="kpi-label">cheques no lote</div><div className="kpi-value text-gray-100">{fmtN(selecionados.length)}</div><div className="text-sm text-emerald-300">{fmt(total)}</div></div>
          {preFuturo.length > 0 && <label className="text-xs text-amber-300 flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={confPre} onChange={e => { setConfPre(e.target.checked); setSim(null); }} /><span><AlertTriangle size={12} className="inline" /> {preFuturo.length} cheque(s) com bom-para depois de {fmtBr(data)} ({preFuturo.map(c => c.numero).slice(0, 6).join(', ')}{preFuturo.length > 6 ? '…' : ''}). Confirmo o depósito antecipado.</span></label>}
          {sim && <div className={`text-sm rounded-lg p-3 flex items-start gap-2 ${sim.status === 'S' ? 'bg-emerald-900/30 text-emerald-200' : 'bg-rose-900/40 text-rose-200'}`}>{sim.status === 'S' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}<span>{sim.mensagem}</span></div>}
          <div className="flex gap-2 justify-end">
            <button className="btn-ghost text-xs" disabled={rodando || !selecionados.length || !cta} onClick={() => rodar(true)}>{rodando ? <Loader2 size={13} className="animate-spin" /> : null} Simular</button>
            <button className="btn-prim text-xs disabled:opacity-50" disabled={rodando} title="Valida no Mega e grava" onClick={executar}>{rodando ? <Loader2 size={13} className="animate-spin" /> : null} Gravar lote</button>
          </div>
          <div className="text-[11px] text-gray-600">Modo atual: registro no Gestor. Sem movimento no Mega; os saldos do cheque não mudam. Desfazer é livre enquanto o cheque não for devolvido ou repassado.</div>
        </div>
      </div>

      <div className="card p-4 space-y-2">
        <h2 className="text-sm font-semibold text-gray-200">Lotes (90 dias)</h2>
        {lotes === null && <div className="text-xs text-gray-500">carregando…</div>}
        {lotes && lotes.length === 0 && <div className="text-xs text-gray-500">Nenhum lote ainda.</div>}
        {(lotes || []).map(l => (
          <div key={l.id} className="border-t border-ink-700 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-gray-100 font-semibold">Lote {l.id}</span><span className="text-gray-400">{fmtBr(l.dt)} · conta {l.cta} {l.cta_nome} · fil {l.fil}</span>
              <span className="text-gray-100">{fmtN(l.qt)} cheque(s) · {fmt(l.valor)}</span>
              {l.status === 'D' ? <span className="text-rose-300">desfeito por {l.des_login} em {fmtHr(l.des_dt)}: {l.des_motivo}</span> : <span className="text-emerald-300">ativo</span>}
              {l.devolvidos > 0 && <span className="text-amber-300">{l.devolvidos} devolvido(s)</span>}
              <span className="text-gray-600">{l.login} · {fmtHr(l.dt_inc)}</span>
              <div className="ml-auto flex gap-2">
                <button className="btn-ghost text-xs py-1" onClick={() => setAberto(aberto?.id === l.id ? null : l)}>{aberto?.id === l.id ? 'Fechar' : 'Ver cheques'}</button>
                {l.status === 'A' && <button className="btn-ghost text-xs py-1" onClick={() => api.chqLote(l.id).then(r => imprimirLote(l, r.itens || []))}><Printer size={13} /> Imprimir</button>}
                {l.status === 'A' && <button className="btn-ghost text-xs py-1" onClick={() => setDesfazer({ id: l.id, motivo: '' })}><Undo2 size={13} /> Desfazer</button>}
              </div>
            </div>
            {l.obs && <div className="text-gray-500">obs: {l.obs}</div>}
            {aberto?.id === l.id && (itensLote === null ? <div className="text-gray-500 py-2">carregando…</div> : <table className="w-full text-xs mt-2"><thead className="text-gray-500 uppercase text-[10px]"><tr><th className="text-left px-2">Banco/ag/conta</th><th className="text-left px-2">Nº</th><th className="text-left px-2">Bom para</th><th className="text-left px-2">Emitente</th><th className="text-right px-2">Valor</th><th className="px-2">Hoje</th></tr></thead>
              <tbody>{itensLote.map(i => <tr key={i.seq} className="border-t border-ink-700/60"><td className="px-2 py-1 font-mono text-gray-400">{i.banco}/{i.agencia}/{i.conta}</td><td className="px-2 py-1 font-mono text-gray-100">{i.numero}</td><td className="px-2 py-1 text-gray-300">{fmtBr(i.dt_pre)}</td><td className="px-2 py-1 text-gray-300">{i.emitente}</td><td className="px-2 py-1 text-right text-gray-100">{fmt(i.valor)}</td><td className="px-2 py-1"><Badge sit={i.situacao} /></td></tr>)}</tbody></table>)}
            {desfazer?.id === l.id && <div className="mt-2 rounded-lg bg-ink-900 border border-ink-700 p-3 space-y-2">
              <div className="text-rose-200 flex items-center gap-2"><AlertTriangle size={14} /> Desfazer o lote {l.id}? Os cheques voltam para a carteira.</div>
              <input className="input" placeholder="motivo (obrigatório)" value={desfazer.motivo} onChange={e => setDesfazer({ ...desfazer, motivo: e.target.value })} />
              <div className="flex gap-2 justify-end"><button className="btn-ghost text-xs" disabled={rodando} onClick={() => setDesfazer(null)}>Cancelar</button><button className="btn-prim text-xs" disabled={rodando || !desfazer.motivo.trim()} onClick={confirmarDesfazer}>Confirmar</button></div>
            </div>}
          </div>))}
      </div>
    </div>
  );
}
