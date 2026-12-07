// [02/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Cheques › DEVOLUÇÃO E REAPRESENTAÇÃO (F5). Registra cada devolução (data, alínea,
// apresentação) e executa a ação: só registrar (aguarda decisão), reapresentar (nova Data Pré, contador + 1, cheque volta à carteira) ou
// reabrir o contas a receber (estorna as baixas 706 intactas do cheque, como o motor de cheque devolvido do Baixar e Conciliar; parcela
// com comissão já paga é pulada com aviso; o título reaberto ganha a observação "cheque devolvido ... apresentações").
// Repasse a fornecedor (705) não é estornado aqui: pelo Mega. Títulos da org 10 baixados pelo depósito: motor do BXC (linha CHRD).
import React, { useEffect, useRef, useState } from 'react';
import { Search, RefreshCw, Loader2, X, CheckCircle2, AlertTriangle, Undo2, FileWarning } from 'lucide-react';
import { api } from '../../api/client';
import { Badge, SIT, SITCR } from './Cheques.jsx';
import { ALINEAS, alineaTxt, useFiltroColunas } from './filtroColunas.jsx';

const fmt   = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN  = v => Number(v || 0).toLocaleString('pt-BR');
const fmtBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '—');
const fmtHr = s => (s ? `${fmtBr(s)} ${String(s).slice(11, 16)}` : '—');
const hojeIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };   // [04/12/2026] local (UTC virava o dia as 21h)
export { ALINEAS };   // [07/12/2026] lista movida para filtroColunas.jsx (a tela Cheques mostra o motivo da devolucao)
// [04/12/2026] Alexandre: a alinea 11 sai da lista da devolucao (ALINEAS continua com ela para exibir o historico) e a devolucao
// SEMPRE reabre os titulos (acao A): "So registrar" e "Reapresentar" sairam da tela; a API so aceita A.
const ALINEAS_DEV = ALINEAS.filter(([k]) => k !== '11');
const F0 = () => ({ data: hojeIso(), alinea: '', acao: 'A', nova_pre: '', obs: '' });
const ACAO = { N: ['Registrada · aguardando decisão', 'text-amber-300'], R: ['Reapresentado', 'text-orange-300'], A: ['Títulos reabertos', 'text-rose-300'] };

function BuscaCheque({ onEscolher }) {
  const [q, setQ] = useState(''); const [itens, setItens] = useState(null); const [busy, setBusy] = useState(false); const t = useRef(null);
  useEffect(() => { clearTimeout(t.current); if (q.trim().length < 2) { setItens(null); return; } t.current = setTimeout(() => { setBusy(true); api.chqLista({ q: q.trim(), limite: 50 }).then(r => setItens(r.itens || [])).catch(() => setItens([])).finally(() => setBusy(false)); }, 350); return () => clearTimeout(t.current); }, [q]);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 input"><Search size={14} className="text-gray-500" /><input className="flex-1 bg-transparent outline-none" placeholder="número do cheque, emitente, cliente ou seq" value={q} onChange={e => setQ(e.target.value)} />{busy && <Loader2 size={14} className="animate-spin text-gray-500" />}</div>
      {itens && itens.length === 0 && <div className="text-xs text-gray-500">Nenhum cheque encontrado.</div>}
      {itens && itens.length > 0 && <div className="max-h-72 overflow-auto rounded-lg border border-ink-700">{itens.map(c => <button key={c.seq} className="w-full text-left px-3 py-2 text-xs hover:bg-ink-800 border-b border-ink-700/60 flex items-center gap-3" onClick={() => { onEscolher(c); setItens(null); setQ(''); }}>
        <span className="font-mono text-gray-100">{c.numero}</span><span className="text-gray-400 truncate flex-1">{c.emitente}</span><span className="text-gray-300">{fmt(c.valor)}</span><Badge sit={c.situacao} /></button>)}</div>}
    </div>
  );
}

export default function DevolucoesCheques() {
  const [chq, setChq] = useState(null); const [det, setDet] = useState(null);
  const [f, setF] = useState(F0);
  const reabrePag = true;   // [04/12/2026] Alexandre: "Sempre reabrir" - a devolucao sempre estorna o repasse e reabre a duplicata do fornecedor
  const [sim, setSim] = useState(null); const [res, setRes] = useState(null); const [rodando, setRodando] = useState(false); const [erro, setErro] = useState('');
  const [lista, setLista] = useState(null);
  const carregarLista = () => { setLista(null); api.chqDevolucoes(90).then(r => setLista(r.itens || [])).catch(() => setLista([])); };
  useEffect(() => { carregarLista(); }, [res]);
  // [07/12/2026] Quality: filtro por campo na lista de devolucoes.
  const FD = useFiltroColunas(lista || [], [{ k: 'dt', ph: 'data', txt: d => fmtBr(d.dt) }, { k: 'fil', ph: 'filial', txt: d => d.fil }, { k: 'num', ph: 'nº', txt: d => d.numero },
    { k: 'emi', ph: 'emitente / cliente', txt: d => `${d.emitente} ${d.agn} ${d.agn_nome}` }, { k: 'val', ph: 'valor', txt: d => fmt(d.valor) }, { k: 'ali', ph: 'alínea / motivo', txt: d => alineaTxt(d.alinea) },
    { k: 'aca', ph: 'ação', txt: d => ACAO[d.acao]?.[0] || '' }, { k: 'sit', ph: 'situação', txt: d => SIT[d.situacao]?.[0] || d.situacao }, { k: 'usu', ph: 'usuário', txt: d => d.login }]);
  useEffect(() => { if (!chq) { setDet(null); return; } setDet(null); api.chqDetalhe(chq.seq).then(setDet).catch(e => setErro(e.detalhe || e.message)); }, [chq?.seq]);
  const set = (k, v) => { setF(x => ({ ...x, [k]: v })); setSim(null); };
  const baixasAtivas = (det?.ocorrencias || []).filter(o => /^BAIXA/.test(o.texto) && o.tpconta === 'RECEBER' && !(det.ocorrencias || []).some(e => /^ESTORNO/.test(e.texto) && e.ref === o.ref));
  const repasses = (det?.ocorrencias || []).filter(o => /^BAIXA/.test(o.texto) && o.tpconta === 'PAGAR' && !(det.ocorrencias || []).some(e => /^ESTORNO/.test(e.texto) && e.ref === o.ref));
  async function rodar(simular) {
    setRodando(true); setErro('');
    try {
      const r = await api.chqDevolucao({ seq: chq.seq, data: f.data, alinea: f.alinea, acao: 'A', obs: f.obs, reabre_pag: true, simular });
      if (simular) { setSim(r); setRodando(false); return r; }
      else if (r.status === 'B') { setRes(r); setSim(null); setChq(null); setF(F0()); }
      else setErro(r.mensagem || 'Recusado.');
    } catch (e) { setErro(e.detalhe || e.message || 'Falha.'); }
    setRodando(false);
    return null;
  }
  // [03/12/2026] Quality: o botao principal so liberava depois do Simular e parecia ativo (verde) travado. Agora valida e grava no mesmo clique.
  async function executar() { const v = sim && sim.status === 'S' ? sim : await rodar(true); if (v && v.status === 'S') await rodar(false); }
  const tratar = d => { setChq({ seq: d.seq, numero: d.numero, emitente: d.emitente, valor: d.valor, situacao: d.situacao, status: d.status }); setF({ data: d.dt || hojeIso(), alinea: d.alinea && d.alinea !== '11' ? d.alinea : '', acao: 'A', nova_pre: '', obs: '' }); setSim(null); window.scrollTo({ top: 0, behavior: 'smooth' }); };

  return (
    <div className="p-6 space-y-5 max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-end gap-4">
        <div><h1 className="text-2xl font-semibold text-gray-100 tracking-tight">Devolução e reapresentação</h1><p className="text-sm text-gray-500">Registre a devolução com a alínea: os títulos que o cheque pagou são reabertos automaticamente. Tudo fica no histórico do cheque.</p></div>
        <div className="ml-auto"><button className="btn-ghost text-xs" onClick={carregarLista}><RefreshCw size={14} /> Atualizar</button></div>
      </div>
      {erro && <div className="bg-rose-900/40 text-rose-200 text-sm rounded-lg p-3 flex justify-between"><span>{erro}</span><button onClick={() => setErro('')}><X size={14} /></button></div>}
      {res && <div className="bg-emerald-900/30 text-emerald-200 text-sm rounded-lg p-4 flex items-start gap-2"><CheckCircle2 size={16} className="mt-0.5" /><span>{res.mensagem}</span><button className="ml-auto" onClick={() => setRes(null)}><X size={14} /></button></div>}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="card p-4 space-y-3">
          <h2 className="text-sm font-semibold text-gray-200">1. Cheque</h2>
          {!chq && <BuscaCheque onEscolher={c => { setChq(c); setSim(null); }} />}
          {chq && <div className="rounded-lg bg-ink-900 border border-ink-700 p-3 space-y-1 text-sm">
            <div className="flex items-center gap-3"><span className="font-mono text-gray-100 text-base">{chq.numero}</span><span className="text-gray-300 truncate flex-1">{chq.emitente}</span><span className="text-gray-100">{fmt(chq.valor)}</span><Badge sit={chq.situacao} /><button className="text-gray-500 hover:text-gray-200" onClick={() => { setChq(null); setSim(null); }}><X size={14} /></button></div>
            {det && <div className="text-xs text-gray-400">seq {det.cheque.seq} · filial {det.cheque.fil} · cliente {det.cheque.agn} {det.cheque.agn_nome} · Data Pré {fmtBr(det.cheque.dt_pre)} · apresentações {det.cheque.apresent} · status Mega {det.cheque.status}{det.cheque.status_txt ? ` · ${det.cheque.status_txt}` : ''}{det.cheque.lote ? ` · lote de depósito ${det.cheque.lote}` : ''}</div>}
            {det && <div className="text-xs space-y-0.5">
              <div className={baixasAtivas.length ? 'text-rose-200' : 'text-gray-500'}>{baixasAtivas.length} baixa(s) do contas a receber ativa(s){baixasAtivas.length ? ': ' + baixasAtivas.map(o => o.texto.replace(/^BAIXA AGRUPADA DE CHEQUES CONTRA CONTA A RECEBER\s*/, '') + (o.fil ? ` filial ${o.fil}` : '') + ` (${fmt(o.valor)})`).join('; ') : ''}</div>
              {repasses.length > 0 && <div className="text-amber-300">{repasses.length} repasse(s) a fornecedor: {repasses.map(o => o.texto.replace(/^BAIXA AGRUPADA DE CHEQUES CONTRA CONTA A PAGAR\s*/, '') + (o.fil ? ` filial ${o.fil}` : '')).join('; ')} — será estornado e a duplicata do fornecedor reaberta.</div>}
            </div>}
            {!det && <div className="text-xs text-gray-500 flex items-center gap-2"><Loader2 size={12} className="animate-spin" /> carregando histórico…</div>}
          </div>}
        </div>
        <div className="card p-4 space-y-3">
          <h2 className="text-sm font-semibold text-gray-200">2. Devolução</h2>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs text-gray-400 space-y-1 block"><span>Data da devolução</span><input type="date" className="input" max={hojeIso()} value={f.data} onChange={e => set('data', e.target.value)} /></label>
            <label className="text-xs text-gray-400 space-y-1 block"><span>Alínea (motivo)</span><select className="input" value={f.alinea} onChange={e => set('alinea', e.target.value)}><option value="" disabled>escolha a alínea</option>{ALINEAS_DEV.map(([k, l]) => <option key={k} value={k}>{k} · {l}</option>)}</select></label>
          </div>
          <label className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm bg-prim-600/20 border border-prim-600/40 cursor-not-allowed" title="A devolução sempre reabre os títulos">
            <input type="checkbox" className="mt-1 accent-prim-500" checked readOnly disabled /><span><span className="text-gray-100">Reabrir os títulos</span><div className="text-xs text-gray-500">sempre: estorna a baixa do contas a receber (e o repasse ao fornecedor, se houver) e reabre os títulos com a observação de cheque devolvido; avisa no WhatsApp</div></span></label>
          {repasses.length > 0 && <label className="flex items-center gap-2 text-xs text-gray-200 cursor-not-allowed rounded-lg px-3 py-2 bg-ink-900 border border-ink-700" title="Sempre reabre"><input type="checkbox" className="accent-prim-500" checked readOnly disabled /> Reabrir também o contas a pagar ({repasses.length} repasse(s) ao fornecedor: estorna a baixa e reabre a duplicata)</label>}
          {det && baixasAtivas.length === 0 && !(repasses.length > 0 && reabrePag) && <div className="text-xs text-amber-300 flex items-center gap-1"><AlertTriangle size={12} /> este cheque não tem baixa ativa para reabrir: só a devolução será registrada.</div>}
          <label className="text-xs text-gray-400 space-y-1 block"><span>Observação</span><input className="input" maxLength={400} value={f.obs} onChange={e => set('obs', e.target.value)} /></label>
          {sim && <div className={`text-sm rounded-lg p-3 flex items-start gap-2 ${sim.status === 'S' ? 'bg-emerald-900/30 text-emerald-200' : 'bg-rose-900/40 text-rose-200'}`}>{sim.status === 'S' ? <CheckCircle2 size={16} className="mt-0.5" /> : <AlertTriangle size={16} className="mt-0.5" />}<span>{sim.mensagem}</span></div>}
          <div className="flex gap-2 justify-end">
            <button className="btn-ghost text-xs" disabled={rodando || !chq || !f.alinea} onClick={() => rodar(true)}>{rodando ? <Loader2 size={13} className="animate-spin" /> : null} Simular</button>
            <button className="btn-prim text-xs disabled:opacity-50" disabled={rodando || !chq || !f.alinea} title="Valida no Mega e grava" onClick={executar}>{rodando ? <Loader2 size={13} className="animate-spin" /> : null} Devolver e reabrir títulos</button>
          </div>
        </div>
      </div>

      <div className="card p-4 space-y-2">
        <h2 className="text-sm font-semibold text-gray-200 flex items-center gap-2"><FileWarning size={14} /> Devoluções registradas pelo Gestor (90 dias)</h2>
        {lista === null && <div className="text-xs text-gray-500">carregando…</div>}
        {lista && lista.length === 0 && <div className="text-xs text-gray-500">Nenhuma ainda. Cheques devolvidos pela tela do Mega aparecem na tela Cheques com a situação "Devolvido" e podem ser tratados aqui.</div>}
        {lista && lista.length > 0 && <table className="w-full text-xs"><thead>{FD.linha('px-0.5 py-1')}</thead></table>}
        {lista && lista.length > 0 && FD.ativos > 0 && <div className="text-xs text-gray-500">{fmtN(FD.filtradas.length)} de {fmtN(lista.length)} · <button className="text-prim-400 hover:underline" onClick={FD.limpar}>limpar filtros</button></div>}
        {FD.filtradas.map(d => (
          <div key={d.id} className="border-t border-ink-700 py-2 text-xs flex flex-wrap items-center gap-3">
            <span className="text-gray-500">{fmtBr(d.dt)}</span><span className="font-mono text-gray-100">{d.numero}</span><span className="text-gray-300 truncate max-w-[220px]">{d.emitente}</span><span className="text-gray-100">{fmt(d.valor)}</span>
            <span className="text-gray-500">fil {d.fil}</span><span className="text-gray-400" title={alineaTxt(d.alinea)}>{alineaTxt(d.alinea)} · {d.apres}ª apres.</span><span className={ACAO[d.acao]?.[1]}>{ACAO[d.acao]?.[0]}{d.acao === 'R' && d.nova_pre ? ` · bom para ${fmtBr(d.nova_pre)}` : ''}{d.acao === 'A' ? ` · ${fmtN(d.reabertos || 0)} título(s) ${fmt(d.vreaberto)}` : ''}</span>
            {d.lote && <span className="text-gray-500">saiu do lote {d.lote}</span>}
            <Badge sit={d.situacao} /><span className="text-gray-600">{d.login} · {fmtHr(d.dt_inc)}</span>
            {d.acao === 'N' && d.status === 'D' && <div className="ml-auto flex gap-2"><button className="btn-ghost text-xs py-1" onClick={() => tratar(d)}><Undo2 size={12} /> Reabrir título</button></div>}
            {(d.titulos || d.puladas) && <div className="w-full text-gray-500">{d.titulos}{d.puladas ? <span className="text-amber-300"> · pulados (comissão paga): {d.puladas}</span> : null}</div>}
            {d.obs && <div className="w-full text-gray-600">obs: {d.obs}</div>}
          </div>))}
      </div>
    </div>
  );
}
