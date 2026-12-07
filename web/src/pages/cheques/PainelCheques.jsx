// [02/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Cheques › POSIÇÃO DE CHEQUES (F6 painel). Visão da carteira em uma tela, com a MESMA
// regra de situação da grade (view CCS_VW_GFIN_CHQ): sem movimentação, a compensar (pré-datados), prontos para depósito, repassados,
// depositados (F4) e devolvidos (F5). Somente leitura.
import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Loader2, Download } from 'lucide-react';
import { api } from '../../api/client';
import { SIT } from './Cheques.jsx';

const fmt   = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN  = v => Number(v || 0).toLocaleString('pt-BR');
const fmtBr = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '—');
const CARTEIRA = ['A_COMPENSAR', 'DISPONIVEL', 'REPASSE_PARCIAL'];

export default function PainelCheques() {
  const [filtros, setFiltros] = useState(null); const [fil, setFil] = useState('');
  const [d, setD] = useState(null); const [erro, setErro] = useState('');
  const carregar = () => { setD(null); api.chqPainel({ fil }).then(setD).catch(e => { setD({ cards: [], vencimentos: [], filiais: [], devolvidos: [] }); setErro(e.detalhe || e.message); }); };
  useEffect(() => { api.chqFiltros().then(setFiltros).catch(e => setErro(e.detalhe || e.message)); }, []);
  useEffect(() => { carregar(); }, [fil]);

  const soma = (pred, campo = 'saldo_pag') => (d?.cards || []).filter(pred).reduce((a, c) => ({ n: a.n + c.n, v: a.v + c[campo] }), { n: 0, v: 0 });
  const cards = useMemo(() => d ? [
    ['Sem movimentação', 'nada feito com o cheque ainda', soma(c => CARTEIRA.includes(c.situacao) && c.sit_cr === 'SEM_BAIXA'), 'text-gray-100'],
    ['A compensar (pré-datados)', 'na carteira, Data Pré no futuro', soma(c => c.situacao === 'A_COMPENSAR'), 'text-amber-300'],
    ['Prontos para depósito', 'na carteira, Data Pré já venceu', soma(c => c.situacao === 'DISPONIVEL'), 'text-emerald-300'],
    ['Repassados a fornecedor', 'pagaram contas a pagar', soma(c => c.situacao === 'REPASSADO' || c.situacao === 'REPASSE_PARCIAL', 'valor'), 'text-sky-300'],
    ['Depositados', 'lotes de depósito do Gestor', soma(c => c.situacao === 'DEPOSITADO', 'valor'), 'text-indigo-300'],
    ['Devolvidos', 'status D no Mega', soma(c => c.situacao === 'DEVOLVIDO' || c.situacao === 'REAPRESENTADO', 'valor'), 'text-rose-300'],
  ] : [], [d]);
  const hoje = d?.hoje || new Date().toISOString().slice(0, 10);
  const vencidos = (d?.vencimentos || []).filter(v => v.dia < hoje);
  const proximos = (d?.vencimentos || []).filter(v => v.dia >= hoje);
  const porFilial = useMemo(() => { const m = new Map(); for (const r of d?.filiais || []) { const x = m.get(r.fil) || { fil: r.fil, nome: r.nome, sit: {} }; x.sit[r.situacao] = r; m.set(r.fil, x); } return [...m.values()]; }, [d]);
  const exportar = () => {
    const linhas = [['Filial', 'Situação', 'Quantidade', 'Valor', 'Saldo a pagar'], ...(d?.filiais || []).map(r => [r.fil + ' ' + r.nome, SIT[r.situacao]?.[0] || r.situacao, r.n, r.valor.toFixed(2).replace('.', ','), r.saldo_pag.toFixed(2).replace('.', ',')])];
    const csv = linhas.map(l => l.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })); a.download = `posicao_cheques_${hoje}.csv`; a.click();
  };
  return (
    <div className="p-6 space-y-6 max-w-[1300px] mx-auto">
      <div className="flex flex-wrap items-end gap-4">
        <div><h1 className="text-2xl font-semibold text-gray-100 tracking-tight">Posição de cheques</h1><p className="text-sm text-gray-500">Carteira de cheques recebidos, com a mesma regra de situação da tela Cheques.</p></div>
        <div className="ml-auto flex items-center gap-2">
          <select className="input w-auto" value={fil} onChange={e => setFil(e.target.value)}><option value="">todas as filiais</option>{(filtros?.filiais || []).map(x => <option key={x.fil} value={x.fil}>{x.fil} · {x.nome}</option>)}</select>
          <button className="btn-ghost text-xs" onClick={exportar} disabled={!d}><Download size={14} /> CSV</button>
          <button className="btn-ghost text-xs" onClick={carregar}><RefreshCw size={14} /> Atualizar</button>
        </div>
      </div>
      {erro && <div className="bg-rose-900/40 text-rose-200 text-sm rounded-lg p-3">{erro}</div>}
      {!d && <div className="text-sm text-gray-400 flex items-center gap-2 py-10 justify-center"><Loader2 size={16} className="animate-spin" /> carregando…</div>}
      {d && (<>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {cards.map(([t, sub, s, cor]) => <div key={t} className="kpi"><div className="kpi-label">{t}</div><div className={`kpi-value ${cor}`}>{fmt(s.v)}</div><div className="text-xs text-gray-500">{fmtN(s.n)} cheque(s) · {sub}</div></div>)}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="card p-4 space-y-2">
            <h3 className="text-sm font-semibold text-gray-200">Vencimentos da carteira (Data Pré, ±30 dias)</h3>
            {vencidos.length > 0 && <div className="text-xs text-amber-300">Já venceram e seguem na carteira: {fmtN(vencidos.reduce((a, v) => a + v.n, 0))} cheque(s), {fmt(vencidos.reduce((a, v) => a + v.saldo_pag, 0))}</div>}
            <div className="max-h-72 overflow-auto"><table className="w-full text-xs"><tbody>
              {proximos.map(v => <tr key={v.dia} className="border-t border-ink-700"><td className="py-1 text-gray-300">{fmtBr(v.dia)}{v.dia === hoje ? <span className="ml-1 text-emerald-300">hoje</span> : null}</td><td className="py-1 text-right text-gray-400">{fmtN(v.n)}</td><td className="py-1 text-right text-gray-100">{fmt(v.saldo_pag)}</td></tr>)}
              {proximos.length === 0 && <tr><td className="py-3 text-gray-500">Nenhum vencimento nos próximos 30 dias.</td></tr>}
            </tbody></table></div>
          </div>
          <div className="card p-4 space-y-2">
            <h3 className="text-sm font-semibold text-gray-200">Devolvidos</h3>
            {(d.devolvidos || []).length === 0 && <div className="text-xs text-gray-500">Nenhum cheque devolvido.</div>}
            {(d.devolvidos || []).map(x => <div key={x.devol} className="flex justify-between text-sm border-t border-ink-700 py-1"><span className="text-gray-300">{{ N: 'sem tratamento no Gestor', P: 'devolução pendente', R: 'reapresentados', A: 'título reaberto', C: 'resolvidos' }[x.devol] || x.devol}</span><span className="text-gray-400">{fmtN(x.n)}</span><span className="text-gray-100">{fmt(x.valor)}</span></div>)}
            <div className="text-[11px] text-gray-600">O tratamento (reapresentar ou reabrir o título) entra na fase de devolução.</div>
          </div>
        </div>
        <div className="card overflow-auto">
          <table className="w-full text-xs">
            <thead className="text-gray-500 uppercase tracking-wider text-[10px]"><tr><th className="text-left px-3 py-2">Filial</th>{Object.keys(SIT).map(k => <th key={k} className="text-right px-3 py-2 whitespace-nowrap">{SIT[k][0]}</th>)}</tr></thead>
            <tbody>{porFilial.map(r => <tr key={r.fil} className="border-t border-ink-700"><td className="px-3 py-1.5 text-gray-200 whitespace-nowrap">{r.fil} · {r.nome}</td>
              {Object.keys(SIT).map(k => { const x = r.sit[k]; return <td key={k} className="px-3 py-1.5 text-right whitespace-nowrap">{x ? <><span className="text-gray-100">{fmt(CARTEIRA.includes(k) ? x.saldo_pag : x.valor)}</span><span className="text-gray-500"> · {fmtN(x.n)}</span></> : <span className="text-gray-700">—</span>}</td>; })}</tr>)}</tbody>
          </table>
          <div className="text-[11px] text-gray-600 px-3 py-2">Na carteira: saldo a pagar. Repassados, depositados e devolvidos: valor do cheque.</div>
        </div>
      </>)}
    </div>
  );
}
