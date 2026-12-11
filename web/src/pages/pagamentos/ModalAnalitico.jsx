// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Modal analitico do modulo Inteligencia de Pagamentos.
// Pedido do Alexandre: "todas as telas que apresentam dados devem abrir modais analiticos". Qualquer numero do
// painel abre este modal com os titulos / pagamentos / recebimentos por tras dele (GET /pagamentos/analitico),
// com busca, total e Excel. Linha de titulo abre a Ficha do fornecedor.
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, FileSpreadsheet, Search } from 'lucide-react';
import * as XLSX from 'xlsx';
import { api } from '../../api/client';
import { ClasseBadge } from '../credito/CarteiraCredito.jsx';

const fmt  = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN = v => Number(v || 0).toLocaleString('pt-BR');
const dBR  = s => s ? s.split('-').reverse().join('/') : '—';
// [11/12/2026] "Filtrar nao pesquisa" (devolutiva Quality): a busca olhava o dado cru (2026-11-26, 1234.56). Agora cada valor entra
// tambem como aparece na tela: data dd/mm/aaaa e numero no formato brasileiro (1.234,56 / 1234,56 / R$ 1.234,56).
const textoBusca = l => Object.values(l).map(v => {
  if (v == null) return '';
  if (typeof v === 'number') return [String(v), v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }), fmtN(v), fmt(v)].join(' ');
  const t = String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(t) ? `${t} ${dBR(t.slice(0, 10))}` : t;
}).join(' | ').toLowerCase();

export default function ModalAnalitico({ tipo, chave, onClose, titulo }) {
  const nav = useNavigate();
  const [r, setR] = useState(null); const [erro, setErro] = useState(''); const [busca, setBusca] = useState('');
  useEffect(() => { setR(null); setErro(''); if (!tipo) return; api.pagAnalitico(tipo, chave).then(setR).catch(e => setErro(e.message || 'Erro ao carregar')); }, [tipo, chave]);
  useEffect(() => { const h = e => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);

  const linhas = useMemo(() => {
    if (!r) return [];
    if (!busca.trim()) return r.linhas;
    const q = busca.toLowerCase();
    return r.linhas.filter(l => textoBusca(l).includes(q));
  }, [r, busca]);
  const totalFiltro = useMemo(() => linhas.reduce((x, l) => x + Number(l.saldo ?? l.valor ?? 0), 0), [linhas]);

  function exportXlsx() {
    const ws = XLSX.utils.json_to_sheet(linhas); const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Analítico');
    XLSX.writeFile(wb, `analitico-${tipo}${chave ? '-' + chave : ''}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }
  if (!tipo) return null;
  const t = r?.tipo || 'titulos';
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-6xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-3">
          <div className="flex-1">
            <div className="text-sm font-semibold text-prim-400">{r?.titulo || titulo || 'Analítico'}</div>
            <div className="text-xs text-gray-400">{r ? <>{fmtN(r.qt)} linha(s) · total {fmt(r.total)}{busca && <> · filtro: {fmtN(linhas.length)} linha(s), {fmt(totalFiltro)}</>}{r.qt >= 3000 && ' · lista limitada a 3.000 linhas'}</> : 'Carregando...'}</div>
          </div>
          <div className="flex items-center gap-2 bg-ink-800 px-2 rounded"><Search size={14} className="text-gray-500" /><input className="bg-transparent outline-none py-1 text-sm w-48" placeholder="Filtrar (nome, documento, data, valor)..." value={busca} onChange={e => setBusca(e.target.value)} /></div>
          <button className="btn-ghost" onClick={exportXlsx} disabled={!linhas.length}><FileSpreadsheet size={16} /> Excel</button>
          <button className="btn-ghost" onClick={onClose}><X size={16} /></button>
        </div>
        {erro && <div className="m-4 bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div>}
        <div className="overflow-auto flex-1">
          {t === 'titulos' && (
            <table className="w-full text-sm">
              <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0"><tr>
                <th className="text-left p-2 pl-4">Fornecedor</th><th className="text-center p-2">Classe</th><th className="text-left p-2">Documento</th><th className="text-center p-2">Tipo</th><th className="text-center p-2">Filial</th>
                <th className="text-center p-2">Vencto</th><th className="text-center p-2">Prorrog.</th><th className="text-right p-2">Valor</th><th className="text-right p-2">Saldo</th><th className="text-right p-2">Atraso</th><th className="text-left p-2 pr-4">Situação</th></tr></thead>
              <tbody>{linhas.map(l => (
                <tr key={l.lancto} className="border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer" onClick={() => nav(`/pagamentos/fornecedor/${l.agn_id}`)}>
                  <td className="p-2 pl-4"><div className="text-gray-200">{l.fornecedor}</div><div className="text-[10px] text-gray-500 font-mono">cód. {l.agn_id}{l.hist ? ` · ${l.hist}` : ''}</div></td>
                  <td className="p-2 text-center"><ClasseBadge classe={l.classe} /></td>
                  <td className="p-2 font-mono text-gray-300">{l.documento}-{l.parcela}</td><td className="p-2 text-center text-gray-400">{l.tipo}</td>
                  <td className="p-2 text-center font-mono text-gray-300">{l.fil_id}</td><td className="p-2 text-center font-mono text-gray-400">{dBR(l.vencto)}</td>
                  <td className="p-2 text-center font-mono text-gray-400">{l.prorrogado !== l.vencto ? dBR(l.prorrogado) : '—'}</td>
                  <td className="p-2 text-right font-mono text-gray-400">{fmt(l.valor)}</td><td className="p-2 text-right font-mono text-gray-200">{fmt(l.saldo)}</td>
                  <td className="p-2 text-right font-mono"><span className={l.dias_atraso > 90 ? 'text-rose-400 font-bold' : l.dias_atraso > 0 ? 'text-amber-400' : 'text-gray-500'}>{l.dias_atraso > 0 ? `${fmtN(l.dias_atraso)}d` : '—'}</span></td>
                  <td className="p-2 pr-4 text-xs">{l.reconhecido ? <span className="text-emerald-400">reconhecido</span> : <span className="text-amber-300">não reconhecido</span>}</td>
                </tr>))}
                {r && !linhas.length && <tr><td colSpan={11} className="p-6 text-center text-gray-500">Nada nesta fatia.</td></tr>}
              </tbody>
            </table>
          )}
          {t === 'pagamentos' && (
            <table className="w-full text-sm">
              <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0"><tr>
                <th className="text-left p-2 pl-4">Data</th><th className="text-left p-2">Fornecedor</th><th className="text-left p-2">Documento</th><th className="text-center p-2">Filial</th><th className="text-center p-2">Vencto</th><th className="text-right p-2">Valor</th><th className="text-right p-2">Atraso</th><th className="text-left p-2 pr-4">Histórico</th></tr></thead>
              <tbody>{linhas.map((l, i) => (
                <tr key={i} className="border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer" onClick={() => nav(`/pagamentos/fornecedor/${l.agn_id}`)}>
                  <td className="p-2 pl-4 font-mono text-gray-300">{dBR(l.data)}</td><td className="p-2 text-gray-200">{l.fornecedor}</td><td className="p-2 font-mono text-gray-400">{l.documento}-{l.parcela}</td>
                  <td className="p-2 text-center font-mono text-gray-300">{l.fil_id}</td><td className="p-2 text-center font-mono text-gray-500">{dBR(l.vencto)}</td>
                  <td className="p-2 text-right font-mono text-gray-200">{fmt(l.valor)}</td>
                  <td className="p-2 text-right font-mono"><span className={l.atraso > 0 ? 'text-amber-400' : 'text-emerald-400'}>{l.atraso > 0 ? `+${l.atraso}d` : l.atraso < 0 ? `${l.atraso}d` : 'no dia'}</span></td>
                  <td className="p-2 pr-4 text-xs text-gray-500">{l.hist}</td></tr>))}</tbody>
            </table>
          )}
          {t === 'recebimento' && (
            <table className="w-full text-sm">
              <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0"><tr>
                <th className="text-left p-2 pl-4">Cliente</th><th className="text-left p-2">Documento</th><th className="text-center p-2">Tipo</th><th className="text-center p-2">Filial</th><th className="text-center p-2">Vencto</th><th className="text-right p-2 pr-4">Saldo</th></tr></thead>
              <tbody>{linhas.map((l, i) => (
                <tr key={i} className="border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer" onClick={() => nav(`/credito/cliente/${l.agn_id}`)}>
                  <td className="p-2 pl-4 text-gray-200">{l.cliente}<span className="text-[10px] text-gray-500 font-mono ml-2">cód. {l.agn_id}</span></td><td className="p-2 font-mono text-gray-400">{l.documento}-{l.parcela}</td>
                  <td className="p-2 text-center text-gray-400">{l.tipo}</td><td className="p-2 text-center font-mono text-gray-300">{l.fil_id}</td><td className="p-2 text-center font-mono text-gray-400">{dBR(l.vencto)}</td>
                  <td className="p-2 pr-4 text-right font-mono text-gray-200">{fmt(l.saldo)}</td></tr>))}</tbody>
            </table>
          )}
        </div>
        <div className="px-4 py-2 border-t border-ink-700 text-[11px] text-gray-500">Clique numa linha para abrir a ficha. Esc fecha.</div>
      </div>
    </div>
  );
}

// Resumo executivo (texto gerado pela API a partir dos numeros da tela)
export function ResumoExecutivo({ paragrafos, titulo = 'Resumo executivo' }) {
  const [aberto, setAberto] = useState(true);
  if (!paragrafos?.length) return null;
  return (
    <div className="card p-4 border-l-4 border-prim-500">
      <div className="flex items-center justify-between cursor-pointer" onClick={() => setAberto(a => !a)}>
        <div className="text-sm font-semibold text-prim-400">{titulo}</div>
        <span className="text-xs text-gray-500">{aberto ? 'recolher' : 'expandir'}</span>
      </div>
      {aberto && <div className="mt-2 space-y-1.5 text-sm text-gray-300 leading-relaxed">{paragrafos.map((p, i) => <p key={i}>{p}</p>)}</div>}
    </div>
  );
}
