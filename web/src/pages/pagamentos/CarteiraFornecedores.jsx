// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Inteligencia de Pagamentos > Carteira de Fornecedores.
// Grid de todos os fornecedores pontuados (score 0-1000 + classe A-E = prioridade/atencao),
// saldo real, vencido, a vencer, comportamento da Quality com ele. Linha abre a Ficha. Excel.
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FileSpreadsheet, Search, Gauge, AlertTriangle, SlidersHorizontal, Wallet } from 'lucide-react';
import * as XLSX from 'xlsx';
import { api, getSession } from '../../api/client';
import { ClasseBadge } from '../credito/CarteiraCredito.jsx';
import { ResumoExecutivo } from './ModalAnalitico.jsx';
import FiltroBI, { useFiltroBI, descreveFiltroBI } from './FiltroBI.jsx';
import { useOrdena } from './ordena.jsx';
import { filtraBusca } from '../../utils/busca.js';

const fmt  = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN = v => Number(v || 0).toLocaleString('pt-BR');
// barrinha de score com as faixas do modulo de pagamentos (calibradas 04/12/2026; ver Parametros)
export const FAIXAS_PAG = { A: 450, B: 320, C: 210, D: 140 };
export function ScoreBarPag({ score, faixas = FAIXAS_PAG }) {
  const s = Number(score || 0);
  const cor = s >= faixas.A ? 'bg-emerald-500' : s >= faixas.B ? 'bg-prim-500' : s >= faixas.C ? 'bg-amber-500' : s >= faixas.D ? 'bg-orange-500' : 'bg-rose-500';
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 h-2 bg-ink-700 rounded overflow-hidden min-w-[60px]"><div className={`h-full ${cor}`} style={{ width: `${Math.min(100, s / 7)}%` }} /></div>
      <span className="text-xs font-mono text-gray-300 w-9 text-right">{s || '—'}</span>
    </div>
  );
}

const FAIXAS = ['todas', 'A', 'B', 'C', 'D', 'E'];

export default function CarteiraFornecedores() {
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const isAdmin = getSession()?.user?.perm === 'A';
  const [resp, setResp] = useState(null);
  const [busy, setBusy] = useState(true);
  const [erro, setErro] = useState('');
  const [busca, setBusca] = useState('');
  const [classe, setClasse] = useState(['A','B','C','D','E'].includes(sp.get('classe')) ? sp.get('classe') : 'todas');
  const [soComSaldo, setSoComSaldo] = useState(true);
  // [11/12/2026 macmini] filtros do BI (Geral/PRO/Fiscal, empresas, grupo, periodo) e ordenacao por qualquer coluna
  const filtro = useFiltroBI();
  const incluirGrupo = filtro.f.grupo;

  async function carregar() {
    setBusy(true); setErro('');
    try { setResp(await api.pagCarteira(filtro.qs)); } catch (e) { setErro(e.message || 'Erro ao carregar carteira'); setResp(null); }
    finally { setBusy(false); }
  }
  useEffect(() => { carregar(); }, [filtro.qs]);   // eslint-disable-line react-hooks/exhaustive-deps

  const filtradas = useMemo(() => {
    if (!resp) return [];
    let arr = resp.fornecedores;
    if (!incluirGrupo) arr = arr.filter(f => !f.grupo);
    // [29/12/2026] mesma regra do cartao "Fornecedores com saldo" (titulo reconhecido): no video da Quality o cartao dizia 128 e a lista 133
    if (soComSaldo) arr = arr.filter(f => f.saldo_total > 0);
    if (classe !== 'todas') arr = arr.filter(f => f.classe === classe);
    return filtraBusca(arr, busca, ['agn_id', 'fornecedor', 'classe', 'score', 'saldo_total', 'saldo_vencido', 'av30', 'compras_12m', 'pago_12m']);
  }, [resp, incluirGrupo, soComSaldo, classe, busca]);
  const { ordenadas: linhas, th } = useOrdena(filtradas);
  const per = filtro.f.de || filtro.f.ate ? 'período' : '12m';

  function exportXlsx() {
    const dados = linhas.map(f => ({
      'Cód.': f.agn_id, Fornecedor: f.fornecedor, Score: f.score, Classe: f.classe,
      'Saldo real': f.saldo_total, 'Fiscal (com nota)': f.saldo_fiscal, 'PRO (sem nota)': f.saldo_pro, 'Vencido': f.saldo_vencido, 'A vencer': f.saldo_avencer, 'A vencer 7d': f.av7, 'A vencer 30d': f.av30,
      'Vencido 180+': f.vl_180p, 'Títulos': f.qt_tit_total, 'Títulos vencidos': f.qt_tit_vencidos, 'Maior atraso (d)': f.maior_atraso_dias,
      'Prorrogados': f.qt_prorrogados, 'Não reconhecido': f.saldo_nr, 'Pago 12m': f.pago_12m, 'Pagamentos 12m': f.qt_pag_12m,
      'Atraso médio da Quality (d)': f.atraso_medio_12m, '% pago no prazo': f.pct_prazo_12m, '% dos pagamentos': f.share_12m,
      'Compras 12m (pedidos)': f.compras_12m, 'Pedidos 12m': f.qt_ped_12m, '% das compras': f.share_compras, 'Itens comprados': f.qt_itens_12m,
      'Itens sem alternativa': f.qt_itens_excl, 'Média de fornecedores alternativos': f.media_alt, 'Juros/multa pagos 12m': f.juros_12m,
      'Descontos obtidos 12m': f.desc_12m, 'Prazo negociado médio (d)': f.prazo_neg, 'Status CNPJ': f.status_cgc, 'Últ. atualização cadastral': f.dt_ult_atu_cad,
      Condições: f.componentes.condicoes, Cadastro: f.componentes.cadastro,
      Dependência: f.componentes.dependencia, Exposição: f.componentes.exposicao, Comportamento: f.componentes.comportamento,
      'Empresa do grupo': f.grupo ? 'Sim' : 'Não'
    }));
    const ws = XLSX.utils.json_to_sheet(dados); const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Carteira de Fornecedores');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Filtro', descreveFiltroBI(filtro.f)], ['Compras e pagamentos', per === '12m' ? 'últimos 12 meses' : 'período do filtro']]), 'Filtro');
    XLSX.writeFile(wb, `carteira-fornecedores-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  const kpi = resp?.kpi;
  return (
    <div className="p-6 space-y-6 max-w-6xl mx-auto">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-xl font-bold text-prim-400">Inteligência de Pagamentos · Carteira de Fornecedores</h1>
          <p className="text-sm text-gray-400">Score 0–1000 e classe A–E de cada fornecedor: quanto a Quality depende dele e o que custa atrasá-lo. Recalculado diariamente; faixas calibradas pela base (A ≥ 450, B ≥ 320, C ≥ 210, D ≥ 140).</p>
        </div>
        <div className="flex gap-2">
          <button className="btn-ghost" onClick={() => nav('/pagamentos/ajuda')} title="Como funciona o score de fornecedor">? Ajuda</button>
          {isAdmin && <button className="btn-ghost" onClick={() => nav('/pagamentos/parametros')}><SlidersHorizontal size={16} /> Parâmetros do Score</button>}
        </div>
      </div>

      <FiltroBI filtro={filtro} nota="Saldos: títulos em aberto (com período, só os que vencem/foram emitidos no intervalo). Compras: pedidos emitidos no período; pagamentos: data do pagamento (sem período, 12 meses). Score e classe: cálculo diário." />
      {erro && <div className="bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div>}

      <ResumoExecutivo paragrafos={resp?.resumo} />

      {kpi && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Kpi icon={<Gauge size={16} />} label="Fornecedores com saldo" value={fmtN(kpi.qt_fornecedores)} sub="terceiros, título reconhecido" color="prim" />
          <Kpi icon={<Wallet size={16} />} label="Real em aberto" value={fmt(kpi.vl_total)} sub="terceiros reconhecidos" color="prim" />
          <Kpi icon={<AlertTriangle size={16} />} label="Vencido" value={fmt(kpi.vl_vencido)} sub="do contas a pagar real" color="rose" />
          <Kpi icon={<Gauge size={16} />} label="Score médio" value={fmtN(kpi.score_medio)} sub="maior = mais atenção" color="acc" />
        </div>
      )}
      {kpi && (
        <div className="card p-3 flex flex-wrap gap-2">
          {['A','B','C','D','E'].map(k => (
            <div key={k} className="flex items-center gap-1.5 text-xs">
              <ClasseBadge classe={k} />
              <span className="text-gray-300">{fmtN(kpi.por_classe?.[k]?.qt || 0)} fornec.</span>
              <span className="text-gray-500">· {fmt(kpi.por_classe?.[k]?.vl_vencido || 0)} vencido</span>
            </div>
          ))}
        </div>
      )}

      {resp && (
        <div className="card overflow-hidden">
          <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 flex flex-wrap gap-2 items-center">
            <span className="text-sm font-semibold mr-1">Fornecedores</span>
            <div className="flex gap-1">
              {FAIXAS.map(k => (
                <button key={k} className={`px-3 py-1 rounded text-xs transition ${classe === k ? 'bg-prim-600 text-white' : 'bg-ink-800 hover:bg-ink-700 text-gray-300'}`} onClick={() => setClasse(k)}>
                  {k === 'todas' ? 'Todas' : `Classe ${k}`}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1.5 text-xs text-gray-300 ml-2 cursor-pointer"><input type="checkbox" checked={soComSaldo} onChange={e => setSoComSaldo(e.target.checked)} /> só com saldo em aberto</label>
            <div className="ml-auto flex items-center gap-2 bg-ink-800 px-2 rounded">
              <Search size={14} className="text-gray-500" />
              <input className="bg-transparent outline-none py-1 text-sm w-52" placeholder="Buscar fornecedor, código, valor..." value={busca} onChange={e => setBusca(e.target.value)} />
            </div>
            <button className="btn-ghost" onClick={exportXlsx} disabled={linhas.length === 0}><FileSpreadsheet size={16} /> Excel</button>
          </div>
          <div className="px-4 py-2 bg-ink-900/50 border-b border-ink-700 text-xs text-gray-400">{fmtN(linhas.length)} fornecedor(es) — clique numa linha para abrir a ficha; no título da coluna para ordenar{busy && ' · atualizando…'}</div>
          <div className="overflow-auto max-h-[58vh]">
            <table className="w-full text-sm">
              <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0">
                <tr>
                  {th('Fornecedor', 'fornecedor', 'text-left p-2 pl-4')}{th('Classe', 'classe', 'text-center p-2 w-16')}{th('Score', 'score', 'text-left p-2 w-40')}
                  {th('Saldo real', 'saldo_total', 'text-right p-2')}{th('Vencido', 'saldo_vencido', 'text-right p-2')}{th('A vencer 30d', 'av30', 'text-right p-2')}
                  {th('Maior atraso', 'maior_atraso_dias', 'text-right p-2')}{th(`Compras ${per}`, 'compras_12m', 'text-right p-2')}{th('Altern.', 'media_alt', 'text-center p-2', 'média de fornecedores alternativos nos itens comprados')}
                  {th(`Pago ${per}`, 'pago_12m', 'text-right p-2')}{th('No prazo', 'pct_prazo_12m', 'text-right p-2 pr-4')}
                </tr>
              </thead>
              <tbody>
                {linhas.map(f => (
                  <tr key={f.agn_id} className="border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer" onClick={() => nav(`/pagamentos/fornecedor/${f.agn_id}`)}>
                    <td className="p-2 pl-4">
                      <div className="text-gray-200 flex items-center gap-1.5">
                        {f.fornecedor}
                        {f.grupo && <span className="text-[9px] px-1 py-0.5 rounded bg-ink-700 text-gray-400">GRUPO</span>}
                        {f.saldo_nr > 0 && <span className="text-[9px] px-1 py-0.5 rounded bg-amber-900/50 text-amber-300" title={`${fmt(f.saldo_nr)} em títulos não reconhecidos`}>NÃO RECONH.</span>}
                      </div>
                      <div className="text-xs text-gray-500 font-mono">cód. {f.agn_id} · {f.share_12m}% dos pagamentos</div>
                    </td>
                    <td className="p-2 text-center"><ClasseBadge classe={f.classe} /></td>
                    <td className="p-2"><ScoreBarPag score={f.score} /></td>
                    <td className="p-2 text-right font-mono text-gray-300">{fmt(f.saldo_total)}</td>
                    <td className="p-2 text-right font-mono text-rose-300">{f.saldo_vencido ? fmt(f.saldo_vencido) : '—'}</td>
                    <td className="p-2 text-right font-mono text-gray-300">{f.av30 ? fmt(f.av30) : '—'}</td>
                    <td className="p-2 text-right font-mono"><span className={f.maior_atraso_dias > 90 ? 'text-rose-400 font-bold' : f.maior_atraso_dias > 30 ? 'text-amber-400' : 'text-gray-400'}>{f.maior_atraso_dias ? `${fmtN(f.maior_atraso_dias)}d` : '—'}</span></td>
                    <td className="p-2 text-right font-mono text-gray-400">{f.compras_12m ? fmt(f.compras_12m) : '—'}</td>
                    <td className="p-2 text-center font-mono"><span className={f.media_alt == null ? 'text-gray-600' : f.media_alt < 1 ? 'text-rose-400 font-bold' : f.media_alt < 3 ? 'text-amber-400' : 'text-emerald-400'}>{f.media_alt == null ? '—' : f.media_alt}</span></td>
                    <td className="p-2 text-right font-mono text-gray-400">{f.pago_12m ? fmt(f.pago_12m) : '—'}</td>
                    <td className="p-2 pr-4 text-right font-mono"><span className={f.qt_pag_12m === 0 ? 'text-gray-600' : f.pct_prazo_12m >= 85 ? 'text-emerald-400' : 'text-amber-400'}>{f.qt_pag_12m ? `${f.pct_prazo_12m}%` : '—'}</span></td>
                  </tr>
                ))}
                {linhas.length === 0 && <tr><td colSpan={11} className="p-8 text-center text-gray-500">{busy ? 'Carregando...' : 'Nenhum fornecedor no filtro.'}</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {busy && !resp && <div className="text-gray-400 text-sm">Carregando carteira...</div>}
    </div>
  );
}

function Kpi({ icon, label, value, sub, color = 'prim' }) {
  const map = { prim: { border: 'border-prim-500', text: 'text-prim-400' }, acc: { border: 'border-acc-500', text: 'text-acc-500' }, rose: { border: 'border-rose-500', text: 'text-rose-400' } };
  const c = map[color] || map.prim;
  return (<div className={`kpi border-l-4 ${c.border}`}><div className="kpi-label flex items-center gap-1">{icon} {label}</div><div className={`kpi-value ${c.text}`}>{value}</div>{sub && <div className="text-xs text-gray-500 mt-0.5">{sub}</div>}</div>);
}
