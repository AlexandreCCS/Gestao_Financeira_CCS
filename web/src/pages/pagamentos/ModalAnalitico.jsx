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
import { filtraBusca } from '../../utils/busca.js';
import { useOrdena } from './ordena.jsx';
import ModalTitulo from './ModalTitulo.jsx';

const fmt  = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN = v => Number(v || 0).toLocaleString('pt-BR');
const dBR  = s => s ? s.split('-').reverse().join('/') : '—';
// [11/12/2026] "Filtrar nao pesquisa" (devolutiva Quality): busca unica do Gestor (utils/busca.js) - data dd/mm/aaaa, valor 1.234,56,
// sem acento, varias palavras. [11/12/2026 macmini] qs = filtros do BI (o numero clicado e a lista batem); colunas ordenaveis;
// clicar no documento abre o titulo (ModalTitulo), clicar no fornecedor abre a ficha.
export default function ModalAnalitico({ tipo, chave, onClose, titulo, qs = '' }) {
  const nav = useNavigate();
  const [r, setR] = useState(null); const [erro, setErro] = useState(''); const [busca, setBusca] = useState('');
  const [titAberto, setTitAberto] = useState(null);
  useEffect(() => { setR(null); setErro(''); if (!tipo) return; api.pagAnalitico(tipo, chave, qs).then(setR).catch(e => setErro(e.message || 'Erro ao carregar')); }, [tipo, chave, qs]);
  useEffect(() => { const h = e => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);

  const filtradas = useMemo(() => (r ? filtraBusca(r.linhas, busca) : []), [r, busca]);
  const { ordenadas: linhas, th } = useOrdena(filtradas, { documento: l => `${l.documento}-${l.parcela}`, situacao: l => (l.reconhecido ? 1 : 0) });
  const totalFiltro = useMemo(() => linhas.reduce((x, l) => x + Number(l.saldo ?? l.valor ?? 0), 0), [linhas]);

  function exportXlsx() {
    const ws = XLSX.utils.json_to_sheet(linhas); const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Analítico');
    XLSX.writeFile(wb, `analitico-${tipo}${chave ? '-' + chave : ''}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }
  if (!tipo) return null;
  const t = r?.tipo || 'titulos';
  const Doc = ({ l }) => (l.lancto
    ? <span className="font-mono text-prim-300 hover:underline cursor-pointer" title="abrir o título" onClick={e => { e.stopPropagation(); setTitAberto(l.lancto); }}>{l.documento}-{l.parcela}</span>
    : <span className="font-mono text-gray-400">{l.documento}-{l.parcela}</span>);
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-6xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-3">
          <div className="flex-1">
            <div className="text-sm font-semibold text-prim-400">{r?.titulo || titulo || 'Analítico'}</div>
            <div className="text-xs text-gray-400">{r ? <>{fmtN(r.qt)} linha(s) · total {fmt(r.total)}{busca && <> · filtro: {fmtN(linhas.length)} linha(s), {fmt(totalFiltro)}</>}{r.qt >= 3000 && ' · lista limitada a 3.000 linhas'}</> : 'Carregando...'}</div>
          </div>
          <div className="flex items-center gap-2 bg-ink-800 px-2 rounded"><Search size={14} className="text-gray-500" /><input className="bg-transparent outline-none py-1 text-sm w-56" placeholder="Filtrar (nome, documento, data, valor)..." value={busca} onChange={e => setBusca(e.target.value)} /></div>
          <button className="btn-ghost" onClick={exportXlsx} disabled={!linhas.length}><FileSpreadsheet size={16} /> Excel</button>
          <button className="btn-ghost" onClick={onClose}><X size={16} /></button>
        </div>
        {erro && <div className="m-4 bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div>}
        <div className="overflow-auto flex-1">
          {t === 'titulos' && (
            <table className="w-full text-sm">
              <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0"><tr>
                {th('Fornecedor', 'fornecedor', 'text-left p-2 pl-4')}{th('Classe', 'classe', 'text-center p-2')}{th('Documento', 'documento', 'text-left p-2')}{th('Tipo', 'tipo', 'text-center p-2')}
                {th('Doc. fiscal', 'doc_fiscal', 'text-center p-2', 'NF-E, NFS-E, DACTE... = Fiscal · PRO = sem nota de entrada')}{th('Filial', 'fil_id', 'text-center p-2')}
                {th('Emissão', 'emissao', 'text-center p-2')}{th('Vencto', 'vencto', 'text-center p-2')}{th('Prorrog.', 'prorrogado', 'text-center p-2')}
                {th('Valor', 'valor', 'text-right p-2')}{th('Saldo', 'saldo', 'text-right p-2')}{th('Atraso', 'dias_atraso', 'text-right p-2')}{th('Situação', 'situacao', 'text-left p-2 pr-4')}</tr></thead>
              <tbody>{linhas.map(l => (
                <tr key={l.lancto} className="border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer" onClick={() => setTitAberto(l.lancto)} title="abrir o título">
                  <td className="p-2 pl-4"><div className="text-gray-200 hover:underline" onClick={e => { e.stopPropagation(); nav(`/pagamentos/fornecedor/${l.agn_id}`); }} title="abrir a ficha do fornecedor">{l.fornecedor}</div><div className="text-[10px] text-gray-500 font-mono">cód. {l.agn_id}{l.hist ? ` · ${l.hist}` : ''}</div></td>
                  <td className="p-2 text-center"><ClasseBadge classe={l.classe} /></td>
                  <td className="p-2"><Doc l={l} /></td><td className="p-2 text-center text-gray-400">{l.tipo}</td>
                  <td className="p-2 text-center text-xs"><span className={l.doc_fiscal === 'PRO' ? 'text-gray-400' : 'text-sky-300'}>{l.doc_fiscal || '—'}</span></td>
                  <td className="p-2 text-center font-mono text-gray-300">{l.fil_id}</td><td className="p-2 text-center font-mono text-gray-500">{dBR(l.emissao)}</td><td className="p-2 text-center font-mono text-gray-400">{dBR(l.vencto)}</td>
                  <td className="p-2 text-center font-mono text-gray-400">{l.prorrogado !== l.vencto ? dBR(l.prorrogado) : '—'}</td>
                  <td className="p-2 text-right font-mono text-gray-400">{fmt(l.valor)}</td><td className="p-2 text-right font-mono text-gray-200">{fmt(l.saldo)}</td>
                  <td className="p-2 text-right font-mono"><span className={l.dias_atraso > 90 ? 'text-rose-400 font-bold' : l.dias_atraso > 0 ? 'text-amber-400' : 'text-gray-500'}>{l.dias_atraso > 0 ? `${fmtN(l.dias_atraso)}d` : '—'}</span></td>
                  <td className="p-2 pr-4 text-xs">{l.reconhecido ? <span className="text-emerald-400">reconhecido</span> : <span className="text-amber-300">não reconhecido</span>}</td>
                </tr>))}
                {r && !linhas.length && <tr><td colSpan={13} className="p-6 text-center text-gray-500">Nada nesta fatia.</td></tr>}
              </tbody>
            </table>
          )}
          {t === 'pagamentos' && (
            <table className="w-full text-sm">
              <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0"><tr>
                {th('Data', 'data', 'text-left p-2 pl-4')}{th('Fornecedor', 'fornecedor', 'text-left p-2')}{th('Documento', 'documento', 'text-left p-2')}{th('Filial', 'fil_id', 'text-center p-2')}
                {th('Vencto', 'vencto', 'text-center p-2')}{th('Valor', 'valor', 'text-right p-2')}{th('Atraso', 'atraso', 'text-right p-2')}{th('Histórico', 'hist', 'text-left p-2 pr-4')}</tr></thead>
              <tbody>{linhas.map((l, i) => (
                <tr key={i} className="border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer" onClick={() => l.lancto ? setTitAberto(l.lancto) : nav(`/pagamentos/fornecedor/${l.agn_id}`)} title="abrir o título">
                  <td className="p-2 pl-4 font-mono text-gray-300">{dBR(l.data)}</td>
                  <td className="p-2 text-gray-200"><span className="hover:underline" onClick={e => { e.stopPropagation(); nav(`/pagamentos/fornecedor/${l.agn_id}`); }} title="abrir a ficha do fornecedor">{l.fornecedor}</span></td>
                  <td className="p-2"><Doc l={l} /></td>
                  <td className="p-2 text-center font-mono text-gray-300">{l.fil_id}</td><td className="p-2 text-center font-mono text-gray-500">{dBR(l.vencto)}</td>
                  <td className="p-2 text-right font-mono text-gray-200">{fmt(l.valor)}</td>
                  <td className="p-2 text-right font-mono"><span className={l.atraso > 0 ? 'text-amber-400' : 'text-emerald-400'}>{l.atraso > 0 ? `+${l.atraso}d` : l.atraso < 0 ? `${l.atraso}d` : 'no dia'}</span></td>
                  <td className="p-2 pr-4 text-xs text-gray-500">{l.hist}</td></tr>))}</tbody>
            </table>
          )}
          {t === 'recebimento' && (
            <table className="w-full text-sm">
              <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0"><tr>
                {th('Cliente', 'cliente', 'text-left p-2 pl-4')}{th('Documento', 'documento', 'text-left p-2')}{th('Tipo', 'tipo', 'text-center p-2')}{th('Filial', 'fil_id', 'text-center p-2')}
                {th('Vencto', 'vencto', 'text-center p-2')}{th('Saldo', 'saldo', 'text-right p-2 pr-4')}</tr></thead>
              <tbody>{linhas.map((l, i) => (
                <tr key={i} className="border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer" onClick={() => nav(`/credito/cliente/${l.agn_id}`)}>
                  <td className="p-2 pl-4 text-gray-200">{l.cliente}<span className="text-[10px] text-gray-500 font-mono ml-2">cód. {l.agn_id}</span></td><td className="p-2 font-mono text-gray-400">{l.documento}-{l.parcela}</td>
                  <td className="p-2 text-center text-gray-400">{l.tipo}</td><td className="p-2 text-center font-mono text-gray-300">{l.fil_id}</td><td className="p-2 text-center font-mono text-gray-400">{dBR(l.vencto)}</td>
                  <td className="p-2 pr-4 text-right font-mono text-gray-200">{fmt(l.saldo)}</td></tr>))}</tbody>
            </table>
          )}
        </div>
        <div className="px-4 py-2 border-t border-ink-700 text-[11px] text-gray-500">Clique na linha para abrir o título; no fornecedor para abrir a ficha; no título da coluna para ordenar. Esc fecha.</div>
      </div>
      {titAberto && <ModalTitulo lancto={titAberto} onClose={() => setTitAberto(null)} />}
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
