// [29/12/2026 macbook] Inteligencia de Pagamentos > Painel de Orcamento (devolutiva da Quality "BI Financeiro - C Pagar e Orcamento",
// topico 3 de 15/12). Desenho pedido: periodo · empresa x grupo · conta (classe financeira) | Orcado | Realizado | Comprometido (R$ e %)
// | Saldo disponivel | Ajuste na verba | Saldo; opcao "so contas com ajuste de verba"; explodir o que compromete (pedidos) e o que
// realizou (titulos, com tipo de documento); grafico do % de comprometimento.
// Fontes: modulo ORC do Mega (verba, ajuste, transferencia, aprovacao) + contas a pagar por classe financeira (realizado). O orcado
// "padrao" de R$ 1.000.000 por conta/mes (carga de teste) fica oculto por padrao. Ver api/src/routes/pagamentos.js (rota /pagamentos/orcamento).
import React, { useEffect, useMemo, useState } from 'react';
import { PiggyBank, FileSpreadsheet, RefreshCw, Search, X } from 'lucide-react';
import * as XLSX from 'xlsx';
import { api } from '../../api/client';
import { SeletorFiliais, rotuloFiliais, useFiliais, btnSeg } from './FiltroBI.jsx';
import { useRef } from 'react';
import { ResumoExecutivo } from './ModalAnalitico.jsx';
import ModalTitulo from './ModalTitulo.jsx';
import { useOrdena } from './ordena.jsx';
import { filtraBusca } from '../../utils/busca.js';

const fmt = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtK = v => { const n = Number(v || 0); const a = Math.abs(n); return a >= 1e6 ? `${(n / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi` : a >= 1e3 ? `${(n / 1e3).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} mil` : fmt(n); };
const fmtN = v => Number(v || 0).toLocaleString('pt-BR');
const fmtV = v => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });   // sem "R$": a grade estava estourando
const dBR = d => (d ? d.split('-').reverse().join('/') : '—');
const mesBR = m => (m ? `${m.slice(5, 7)}/${m.slice(0, 4)}` : '—');
const SIT = { AA: 'em aprovação', PA: 'aberto', AO: 'aberto (parcial)', PB: 'baixado', PC: 'cancelado', PR: 'reprovado', PE: 'encerrado' };

export default function PainelOrcamento() {
  const ano = new Date().getFullYear();
  const [orc, setOrc] = useState(1);
  const [pers, setPers] = useState([]);        // codigos de periodo do Mega escolhidos; vazio = ano corrente (padrao da API)
  const [fil, setFil] = useState([]);
  // [29/12/2026] Alexandre: "tire esses filtros e traga tudo, apenas esconda eles por enquanto" -> padrao traz tudo e as caixas ficam ocultas
  const FILTROS_AVANCADOS = false;
  const [soAjuste, setSoAjuste] = useState(false);
  const [mostrarPadrao, setMostrarPadrao] = useState(true);
  const [todosGrupos, setTodosGrupos] = useState(true);
  const [busca, setBusca] = useState('');
  const [r, setR] = useState(null); const [busy, setBusy] = useState(false); const [erro, setErro] = useState('');
  const [aberta, setAberta] = useState(null);   // conta aberta no modal
  const filiais = useFiliais();

  const qs = useMemo(() => {
    const p = new URLSearchParams({ orc: String(orc), ajuste: soAjuste ? 'S' : 'N', padrao: mostrarPadrao ? 'S' : 'N', todos: todosGrupos ? 'S' : 'N' });
    if (pers.length) p.set('per', pers.join(','));
    if (fil.length) p.set('fil', fil.join(','));
    return p.toString();
  }, [orc, pers, fil, soAjuste, mostrarPadrao, todosGrupos]);
  const periodos = r?.periodos || [];
  const persSel = pers.length ? pers : (r?.filtro?.pers_sel || []);
  const rotuloPer = (() => { const sel = periodos.filter(p => persSel.includes(p.per)); if (!periodos.length) return 'carregando…'; if (!sel.length) return 'nenhum'; if (sel.length === 1) return sel[0].descr; if (sel.length <= 2) return sel.map(p => p.descr).join(', '); return `${sel[0].descr} a ${sel[sel.length - 1].descr} (${sel.length})`; })();
  function carregar() {
    setBusy(true); setErro('');
    api.pagOrcamento(qs).then(setR).catch(e => { setErro(e.message || 'Erro ao carregar o orçamento'); setR(null); }).finally(() => setBusy(false));
  }
  useEffect(() => { carregar(); }, [qs]);   // eslint-disable-line react-hooks/exhaustive-deps

  const filtradas = useMemo(() => (r ? filtraBusca(r.contas, busca, ['conta', 'descr']) : []), [r, busca]);
  const { ordenadas: linhas, th } = useOrdena(filtradas);
  const t = r?.totais;
  const grafico = useMemo(() => (r ? [...r.contas].filter(x => x.orcado_final > 0).sort((a, b) => b.orcado_final - a.orcado_final).slice(0, 15) : []), [r]);

  function exportXlsx() {
    const dados = linhas.map(x => ({ Conta: x.conta, Descrição: x.descr, Grupo: x.grupo_nome, 'Orçado': x.orcado_exibido, 'Ajuste de verba': x.ajuste, 'Transferências': x.transf_exibida, 'Orçado final': x.orcado_final,
      'Comprometido (pedidos abertos)': x.comprometido, 'Pedidos': x.qt_pedidos, 'Realizado (títulos)': x.realizado, 'Títulos': x.qt_titulos, 'Usado (R$)': x.usado, 'Usado (%)': x.pct_usado, 'Saldo disponível': x.saldo,
      'Orçado padrão (R$ 1 mi/mês)': x.orcado_padrao, 'Filiais': x.qt_fil, 'Meses com verba': x.qt_meses }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dados), 'Orçamento');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Orçamento', r.orcamentos.find(o => o.cod === orc)?.nome || orc], ['Períodos', periodos.filter(p => persSel.includes(p.per)).map(p => p.descr).join(', ')], ['Empresas', rotuloFiliais(fil, filiais)],
      ['Só contas com ajuste', soAjuste ? 'sim' : 'não'], ['Verba padrão/implausível', mostrarPadrao ? 'somada' : 'oculta'], ['Grupos', todosGrupos ? 'todos' : 'só 12 Saída de recursos'], ['Gerado em', new Date().toLocaleString('pt-BR')]]), 'Filtro');
    XLSX.writeFile(wb, `orcamento-${r.filtro.meses_sel?.[0] || ''}-a-${r.filtro.meses_sel?.at(-1) || ''}.xlsx`);
  }

  return (
    <div className="p-6 space-y-5 max-w-[1700px] mx-auto">
      <div>
        <h1 className="text-xl font-bold text-prim-400 flex items-center gap-2"><PiggyBank size={20} /> Inteligência de Pagamentos · Painel de Orçamento</h1>
        <p className="text-sm text-gray-400">Verba do módulo orçamentário do Mega por conta (classe financeira), contra o que já está <b>comprometido</b> em pedidos de compra abertos e o que foi <b>realizado</b> em títulos do contas a pagar no período. Clique na conta para ver os pedidos e os títulos.</p>
      </div>

      <div className="card p-3 flex flex-wrap items-center gap-3 text-xs">
        {/* [29/12/2026] so orcamentos com movimento (o "Orçamento 2027" existe no Mega mas esta vazio); com um so, vira rotulo */}
        {(() => { const ativos = (r?.orcamentos || []).filter(o => o.qt_pedidos > 0); if (ativos.length <= 1) return <span className="bg-ink-800 text-gray-300 rounded px-3 py-1" title={`No Mega: ${ativos[0]?.nome || 'Orçamento 2026'} (${ativos[0]?.ini ? ativos[0].ini.slice(0, 4) : '2026'} a ${ativos[0]?.fim ? ativos[0].fim.slice(0, 4) : '2027'})`}>Orçamento</span>;
          return <select className="bg-ink-800 text-gray-300 rounded px-2 py-1" value={orc} onChange={e => setOrc(Number(e.target.value))} title="Orçamento cadastrado no Mega">{ativos.map(o => <option key={o.cod} value={o.cod}>{o.nome}</option>)}</select>; })()}
        <SeletorPeriodos periodos={periodos} sel={persSel} onChange={setPers} rotulo={rotuloPer} />
        <SeletorFiliais sel={fil} onChange={setFil} />
        {FILTROS_AVANCADOS && <>
        <label className="flex items-center gap-1.5 text-gray-300 cursor-pointer" title="Mostra só as contas que receberam ajuste de verba no período"><input type="checkbox" checked={soAjuste} onChange={e => setSoAjuste(e.target.checked)} /> só contas com ajuste de verba</label>
        <label className="flex items-center gap-1.5 text-gray-300 cursor-pointer" title="O módulo tem lançamentos de exatamente R$ 1.000.000 por conta e mês em várias filiais (carga de teste), valores acima de R$ 1 bilhão e verbas gravadas com o próprio código da conta."><input type="checkbox" checked={mostrarPadrao} onChange={e => setMostrarPadrao(e.target.checked)} /> mostrar verba padrão/implausível</label>
        <label className="flex items-center gap-1.5 text-gray-300 cursor-pointer" title="Grupo 12 (Saída de recursos) e também Entrada de recursos (receitas e deduções) e Compensações."><input type="checkbox" checked={todosGrupos} onChange={e => setTodosGrupos(e.target.checked)} /> incluir entradas e compensações</label>
        </>}
        <button className="btn-ghost" onClick={carregar} disabled={busy}><RefreshCw size={14} className={busy ? 'animate-spin' : ''} /> {busy ? 'carregando…' : 'atualizar'}</button>
      </div>

      {erro && <div className="bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div>}
      {!r && busy && <div className="text-gray-400 text-sm">Carregando orçamento...</div>}

      {r && t && (
        <>
          <ResumoExecutivo paragrafos={r.resumo} />
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Tot l="Orçado final" v={fmt(t.orcado_final)} sub={`${fmtN(t.qt_contas)} conta(s)${Math.abs(t.ajuste) > 0.005 ? ` · ajuste ${fmtK(t.ajuste)}` : ''}${Math.abs(t.transf) > 0.005 ? ` · transf. ${fmtK(t.transf)}` : ''}`} />
            <Tot l="Comprometido" v={fmt(t.comprometido)} sub={`${fmtN(t.qt_pedidos)} pedido(s) em aberto`} cls="text-amber-400" />
            <Tot l="Realizado" v={fmt(t.realizado)} sub={`${fmtN(t.qt_titulos)} título(s) no período`} cls="text-sky-300" />
            <Tot l="Saldo disponível" v={fmt(t.saldo)} sub="orçado final − comprometido − realizado" cls={t.saldo >= 0 ? 'text-emerald-400' : 'text-rose-400'} />
            <Tot l="Verba usada" v={t.pct_usado != null ? `${t.pct_usado}%` : '—'} sub="comprometido + realizado ÷ orçado final" cls={t.pct_usado == null ? '' : t.pct_usado >= 100 ? 'text-rose-400' : t.pct_usado >= 80 ? 'text-amber-400' : 'text-emerald-400'} />
          </div>

          <div className="card p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="text-sm font-semibold text-prim-400">Comprometimento da verba por conta <span className="text-xs text-gray-500 font-normal">(15 maiores verbas · barra = % do orçado final; azul realizado, âmbar comprometido)</span></div>
            </div>
            <div className="space-y-1.5">
              {grafico.map(x => { const pr = Math.min(100, x.orcado_final > 0 ? x.realizado / x.orcado_final * 100 : 0), pc = Math.min(100 - pr, x.orcado_final > 0 ? x.comprometido / x.orcado_final * 100 : 0); return (
                <div key={x.conta} className="text-xs cursor-pointer hover:bg-ink-800/60 rounded px-1" onClick={() => setAberta(x)} title="ver pedidos e títulos">
                  <div className="flex justify-between text-gray-400"><span className="truncate pr-2"><span className="font-mono text-gray-500">{x.conta}</span> {x.descr}</span>
                    <span className={`font-mono ${x.pct_usado >= 100 ? 'text-rose-300' : x.pct_usado >= 80 ? 'text-amber-300' : 'text-gray-300'}`}>{x.pct_usado != null ? `${x.pct_usado}%` : '—'} <span className="text-gray-500">de {fmtK(x.orcado_final)}</span></span></div>
                  <div className="h-2 bg-ink-700 rounded overflow-hidden flex"><div className="h-full bg-sky-500" style={{ width: `${pr}%` }} /><div className="h-full bg-amber-500" style={{ width: `${pc}%` }} /></div>
                </div>); })}
              {!grafico.length && <div className="text-xs text-gray-500">Nenhuma conta com verba no período (talvez só exista o orçado padrão — marque "mostrar orçado padrão").</div>}
            </div>
          </div>
        </>
      )}

      <div className="card overflow-hidden">
        <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 flex flex-wrap gap-2 items-center">
          <span className="text-sm font-semibold">Contas do orçamento</span>
          <span className="text-xs text-gray-400">{fmtN(linhas.length)} conta(s){busy && ' · carregando…'}</span>
          <div className="ml-auto flex items-center gap-2">
            <div className="flex items-center gap-2 bg-ink-800 px-2 rounded"><Search size={13} className="text-gray-500" /><input className="bg-transparent outline-none py-1 text-xs w-56" placeholder="Buscar conta ou descrição…" value={busca} onChange={e => setBusca(e.target.value)} /></div>
            <button className="btn-ghost" onClick={exportXlsx} disabled={!linhas.length}><FileSpreadsheet size={14} /> Excel</button>
          </div>
        </div>
        <div className="overflow-auto max-h-[65vh]">
          <table className="w-full min-w-[1180px] text-xs whitespace-nowrap">
            <thead className="bg-ink-900/70 text-gray-400 uppercase text-[10px] sticky top-0">
              <tr>
                {th('Conta', 'conta', 'text-left p-2 pl-3 w-14')}{th('Descrição', 'descr', 'text-left p-2')}
                {th('Orçado (R$)', 'orcado_exibido', 'text-right p-2')}{th('Ajuste', 'ajuste', 'text-right p-2', 'ajuste de verba')}{th('Transf.', 'transf_exibida', 'text-right p-2', 'transferências')}{th('Orçado final', 'orcado_final', 'text-right p-2')}
                {th('Comprometido', 'comprometido', 'text-right p-2', 'pedidos de compra aprovados com item ainda não recebido')}{th('Realizado', 'realizado', 'text-right p-2', 'títulos do contas a pagar emitidos no período, por classe financeira')}
                {th('Usado %', 'pct_usado', 'text-center p-2 w-[120px]')}{th('Saldo disponível', 'saldo', 'text-right p-2 pr-3')}
              </tr>
            </thead>
            <tbody>
              {linhas.map(x => (
                <tr key={x.conta} className="border-t border-ink-700 hover:bg-ink-800/40 cursor-pointer" onClick={() => setAberta(x)} title="ver os pedidos e os títulos desta conta">
                  <td className="p-2 pl-3 font-mono text-gray-300">{x.conta > 0 ? x.conta : '—'}</td>
                  <td className="p-2 text-gray-200 max-w-[300px]">
                    <div className="truncate" title={`${x.descr}${x.qt_fil > 1 ? ` · ${x.qt_fil} filiais` : ''}`}>{x.descr}</div>
                    {(x.padrao || x.grupo !== '12' || x.tem_ajuste || x.qt_fil > 1) && <div className="flex gap-1 mt-0.5">
                      {x.padrao && <span className="text-[9px] px-1 rounded bg-ink-700 text-gray-400" title="só tem verba padrão/implausível (R$ 1 mi/mês, código da conta ou acima de R$ 1 bi)">PADRÃO</span>}
                      {x.grupo !== '12' && <span className="text-[9px] px-1 rounded bg-ink-700 text-gray-400" title="fora de Saída de recursos">{x.grupo_nome}</span>}
                      {x.tem_ajuste && <span className="text-[9px] px-1 rounded bg-indigo-900/60 text-indigo-200" title="recebeu ajuste de verba">AJUSTE</span>}
                      {x.qt_fil > 1 && <span className="text-[9px] text-gray-500">{x.qt_fil} filiais</span>}</div>}
                  </td>
                  <td className="p-2 text-right font-mono text-gray-300">{x.orcado_exibido ? fmtV(x.orcado_exibido) : '—'}</td>
                  <td className={`p-2 text-right font-mono ${x.ajuste ? 'text-indigo-200' : 'text-gray-600'}`}>{x.ajuste ? fmtV(x.ajuste) : '—'}</td>
                  <td className={`p-2 text-right font-mono ${x.transf_exibida ? 'text-gray-300' : 'text-gray-600'}`}>{x.transf_exibida ? fmtV(x.transf_exibida) : '—'}</td>
                  <td className="p-2 text-right font-mono text-gray-100 font-semibold">{fmtV(x.orcado_final)}</td>
                  <td className="p-2 text-right font-mono text-amber-300">{x.comprometido ? <>{fmtV(x.comprometido)}<div className="text-[9px] text-gray-500 font-sans">{fmtN(x.qt_pedidos)} ped.</div></> : '—'}</td>
                  <td className="p-2 text-right font-mono text-sky-300">{x.realizado ? <>{fmtV(x.realizado)}<div className="text-[9px] text-gray-500 font-sans">{fmtN(x.qt_titulos)} tít.</div></> : '—'}</td>
                  <td className="p-2">
                    {x.pct_usado != null ? (
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-2 bg-ink-700 rounded overflow-hidden"><div className={`h-full ${x.pct_usado >= 100 ? 'bg-rose-500' : x.pct_usado >= 80 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${Math.min(100, x.pct_usado)}%` }} /></div>
                        <span className="font-mono text-gray-300 w-12 text-right">{x.pct_usado}%</span>
                      </div>) : <div className="text-center text-gray-500" title="sem verba no período">sem verba</div>}
                  </td>
                  <td className={`p-2 pr-3 text-right font-mono font-semibold ${x.saldo < 0 ? 'text-rose-300' : 'text-emerald-300'}`}>{fmtV(x.saldo)}</td>
                </tr>))}
              {!linhas.length && !busy && <tr><td colSpan={10} className="p-6 text-center text-gray-500">Nenhuma conta para o filtro.</td></tr>}
            </tbody>
            {t && linhas.length > 0 && (
              <tfoot className="bg-ink-900/70 text-xs font-semibold sticky bottom-0">
                <tr className="border-t border-ink-600">
                  <td className="p-2 pl-3" colSpan={2}>TOTAL ({fmtN(linhas.length)} contas) — valores em R$</td>
                  <td className="p-2 text-right font-mono">{fmtV(linhas.reduce((s, x) => s + x.orcado_exibido, 0))}</td><td className="p-2 text-right font-mono">{fmtV(linhas.reduce((s, x) => s + x.ajuste, 0))}</td>
                  <td className="p-2 text-right font-mono">{fmtV(linhas.reduce((s, x) => s + x.transf_exibida, 0))}</td><td className="p-2 text-right font-mono">{fmtV(linhas.reduce((s, x) => s + x.orcado_final, 0))}</td>
                  <td className="p-2 text-right font-mono text-amber-300">{fmtV(linhas.reduce((s, x) => s + x.comprometido, 0))}</td><td className="p-2 text-right font-mono text-sky-300">{fmtV(linhas.reduce((s, x) => s + x.realizado, 0))}</td>
                  <td className="p-2" /><td className="p-2 pr-3 text-right font-mono">{fmtV(linhas.reduce((s, x) => s + x.saldo, 0))}</td>
                </tr>
              </tfoot>)}
          </table>
        </div>
      </div>

      {aberta && <ModalConta conta={aberta} qs={qs} onClose={() => setAberta(null)} />}
    </div>
  );
}

function Tot({ l, v, sub, cls = 'text-gray-100' }) {
  return <div className="card p-3"><div className="text-[11px] uppercase text-gray-500">{l}</div><div className={`text-lg font-bold font-mono ${cls}`}>{v}</div>{sub && <div className="text-[11px] text-gray-500 mt-0.5">{sub}</div>}</div>;
}

// pedidos em aberto (comprometido) e titulos do periodo (realizado) de uma conta
function ModalConta({ conta, qs, onClose }) {
  const [r, setR] = useState(null); const [erro, setErro] = useState(''); const [aba, setAba] = useState(conta.comprometido > 0 && !conta.realizado ? 'pedidos' : 'titulos'); const [busca, setBusca] = useState('');
  const [titAberto, setTitAberto] = useState(null);
  useEffect(() => { setR(null); setErro(''); api.pagOrcamentoConta(`${qs}&conta=${conta.conta}`).then(setR).catch(e => setErro(e.message || 'Erro ao carregar')); }, [qs, conta.conta]);
  useEffect(() => { const h = e => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  const lista = useMemo(() => (r ? filtraBusca(aba === 'pedidos' ? r.pedidos : r.titulos, busca) : []), [r, aba, busca]);
  const { ordenadas, th } = useOrdena(lista);
  const total = useMemo(() => ordenadas.reduce((s, l) => s + Number(aba === 'pedidos' ? l.valor : l.valor_classe), 0), [ordenadas, aba]);
  // tipo de documento que compromete / realiza (pedido da Quality: "especificar o tipo de Doc")
  const porTipo = useMemo(() => { const m = new Map(); for (const l of ordenadas) { const k = aba === 'pedidos' ? 'Pedido de compra' : (l.tipo || '(sem tipo)'); m.set(k, (m.get(k) || 0) + Number(aba === 'pedidos' ? l.valor : l.valor_classe)); } return [...m.entries()].sort((a, b) => b[1] - a[1]); }, [ordenadas, aba]);
  function exportXlsx() {
    const ws = XLSX.utils.json_to_sheet(ordenadas); const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, aba === 'pedidos' ? 'Pedidos' : 'Títulos');
    XLSX.writeFile(wb, `orcamento-conta-${conta.conta}-${aba}.xlsx`);
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-6xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-3 flex-wrap">
          <div className="flex-1 min-w-[260px]">
            <div className="text-sm font-semibold text-prim-400"><span className="font-mono text-gray-400">{conta.conta > 0 ? conta.conta : ''}</span> {conta.descr}</div>
            <div className="text-xs text-gray-400">orçado final {fmt(conta.orcado_final)} · comprometido {fmt(conta.comprometido)} · realizado {fmt(conta.realizado)} · saldo <span className={conta.saldo < 0 ? 'text-rose-300' : 'text-emerald-300'}>{fmt(conta.saldo)}</span></div>
          </div>
          <div className="flex gap-1">
            <button className={btnSeg(aba === 'pedidos')} onClick={() => setAba('pedidos')}>Pedidos em aberto {r ? `(${fmtN(r.pedidos.length)})` : ''}</button>
            <button className={btnSeg(aba === 'titulos')} onClick={() => setAba('titulos')}>Títulos do período {r ? `(${fmtN(r.titulos.length)})` : ''}</button>
          </div>
          <div className="flex items-center gap-2 bg-ink-800 px-2 rounded"><Search size={14} className="text-gray-500" /><input className="bg-transparent outline-none py-1 text-sm w-48" placeholder="Filtrar…" value={busca} onChange={e => setBusca(e.target.value)} /></div>
          <button className="btn-ghost" onClick={exportXlsx} disabled={!ordenadas.length}><FileSpreadsheet size={16} /> Excel</button>
          <button className="btn-ghost" onClick={onClose}><X size={16} /></button>
        </div>
        {erro && <div className="m-4 bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div>}
        {r && (
          <div className="px-4 py-2 text-xs text-gray-400 border-b border-ink-700 flex flex-wrap gap-x-4 gap-y-1">
            <span>{fmtN(ordenadas.length)} linha(s) · {fmt(total)}{r.pedidos.length >= r.limite || r.titulos.length >= r.limite ? ` · lista limitada a ${fmtN(r.limite)}` : ''}</span>
            <span className="text-gray-500">Por tipo de documento:</span>{porTipo.slice(0, 6).map(([k, v]) => <span key={k}><span className="text-gray-300">{k}</span> {fmtK(v)}</span>)}
          </div>)}
        <div className="overflow-auto flex-1">
          {!r && !erro && <div className="p-6 text-gray-400 text-sm">Carregando...</div>}
          {r && aba === 'pedidos' && (
            <table className="w-full min-w-[1100px] text-xs whitespace-nowrap">
              <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0"><tr>
                {th('Pedido', 'pedido', 'text-left p-2 pl-4')}{th('Emissão', 'emissao', 'text-center p-2')}{th('Período (Mega)', 'periodo', 'text-center p-2')}{th('Filial', 'fil_id', 'text-center p-2')}{th('Fornecedor', 'fornecedor', 'text-left p-2')}
                {th('Item', 'produto_descr', 'text-left p-2')}{th('Qtd', 'qtd', 'text-right p-2')}{th('Situação', 'sit_item', 'text-center p-2')}{th('Valor na verba', 'valor', 'text-right p-2 pr-4')}</tr></thead>
              <tbody>{ordenadas.map((l, i) => (
                <tr key={`${l.org}-${l.pedido}-${l.item}-${i}`} className="border-t border-ink-700 hover:bg-ink-800/40">
                  <td className="p-2 pl-4 font-mono text-gray-200">{l.pedido}<span className="text-gray-500">/{l.item}</span></td><td className="p-2 text-center font-mono text-gray-400">{dBR(l.emissao)}</td>
                  <td className="p-2 text-center text-xs text-gray-400" title={mesBR(l.mes)}>{l.periodo}</td><td className="p-2 text-center font-mono text-gray-400">{l.fil_id}</td>
                  <td className="p-2 text-gray-300 max-w-[240px]"><div className="truncate" title={l.fornecedor}>{l.fornecedor}</div><div className="text-[10px] text-gray-500">cód. {l.agn_id}</div></td>
                  <td className="p-2 text-gray-300 max-w-[260px]"><div className="truncate" title={l.produto_descr}>{l.produto_descr}</div><div className="text-[10px] text-gray-500">{l.produto}</div></td><td className="p-2 text-right font-mono text-gray-400">{fmtN(l.qtd)}</td>
                  <td className="p-2 text-center text-xs text-amber-300">{SIT[l.sit_item] || l.sit_item}</td><td className="p-2 pr-4 text-right font-mono text-amber-200">{fmt(l.valor)}</td>
                </tr>))}
                {!ordenadas.length && <tr><td colSpan={9} className="p-6 text-center text-gray-500">Nenhum pedido em aberto nesta conta no período.</td></tr>}</tbody>
            </table>)}
          {r && aba === 'titulos' && (
            <table className="w-full min-w-[1200px] text-xs whitespace-nowrap">
              <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0"><tr>
                {th('Documento', 'documento', 'text-left p-2 pl-4')}{th('Tipo', 'tipo', 'text-center p-2')}{th('Emissão', 'emissao', 'text-center p-2')}{th('Vencimento', 'vencto', 'text-center p-2')}{th('Filial', 'fil_id', 'text-center p-2')}
                {th('Fornecedor', 'fornecedor', 'text-left p-2')}{th('Classe', 'classe_descr', 'text-left p-2')}{th('Valor título', 'valor', 'text-right p-2')}{th('Na conta', 'valor_classe', 'text-right p-2')}{th('Saldo', 'saldo', 'text-right p-2 pr-4')}</tr></thead>
              <tbody>{ordenadas.map((l, i) => (
                <tr key={`${l.lancto}-${l.classe}-${i}`} className="border-t border-ink-700 hover:bg-ink-800/40">
                  <td className="p-2 pl-4"><span className="font-mono text-prim-300 hover:underline cursor-pointer" title="abrir o título" onClick={() => setTitAberto(l.lancto)}>{l.documento}-{l.parcela}</span></td>
                  <td className="p-2 text-center text-xs text-gray-400">{l.tipo}</td><td className="p-2 text-center font-mono text-gray-400">{dBR(l.emissao)}</td><td className="p-2 text-center font-mono text-gray-400">{dBR(l.vencto)}</td>
                  <td className="p-2 text-center font-mono text-gray-400">{l.fil_id}</td><td className="p-2 text-gray-300 max-w-[240px]"><div className="truncate" title={l.fornecedor}>{l.fornecedor}</div><div className="text-[10px] text-gray-500 truncate" title={l.ccusto}>cód. {l.agn_id}{l.ccusto ? ` · CC ${l.ccusto}` : ''}</div></td>
                  <td className="p-2 text-gray-400 max-w-[180px]"><div className="truncate" title={l.classe_descr}>{l.classe_descr}</div></td><td className="p-2 text-right font-mono text-gray-400">{fmt(l.valor)}</td>
                  <td className="p-2 text-right font-mono text-sky-200">{fmt(l.valor_classe)}</td><td className={`p-2 pr-4 text-right font-mono ${l.saldo > 0 ? 'text-rose-300' : 'text-gray-500'}`}>{l.saldo > 0 ? fmt(l.saldo) : '—'}</td>
                </tr>))}
                {!ordenadas.length && <tr><td colSpan={10} className="p-6 text-center text-gray-500">Nenhum título nesta conta no período.</td></tr>}</tbody>
            </table>)}
        </div>
        {titAberto && <ModalTitulo lancto={titAberto} onClose={() => setTitAberto(null)} />}
      </div>
    </div>);
}

// [29/12/2026] seletor de periodos como estao cadastrados no Mega (ORC_PERIODO nivel 2): marca varios, atalhos por ano
function SeletorPeriodos({ periodos, sel, onChange, rotulo }) {
  const [abre, setAbre] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!abre) return;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setAbre(false); };
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h);
  }, [abre]);
  const anos = [...new Set(periodos.map(p => p.mes.slice(0, 4)))];
  const marca = per => onChange(sel.includes(per) ? sel.filter(x => x !== per) : [...sel, per].sort((a, b) => a - b));
  const marcaAno = ano => { const ids = periodos.filter(p => p.mes.startsWith(ano)).map(p => p.per); const todas = ids.every(i => sel.includes(i)); onChange(todas ? sel.filter(x => !ids.includes(x)) : [...new Set([...sel, ...ids])].sort((a, b) => a - b)); };
  return (
    <div className="relative" ref={ref}>
      <button className="bg-ink-800 hover:bg-ink-700 text-gray-300 rounded px-3 py-1" onClick={() => setAbre(a => !a)} title="Períodos do orçamento, com o nome cadastrado no Mega. Marque um, vários ou um ano inteiro.">
        Períodos: {rotulo} ▾
      </button>
      {abre && (
        <div className="absolute z-40 mt-1 w-80 max-h-96 overflow-auto bg-ink-900 border border-ink-700 rounded shadow-xl p-2 space-y-0.5">
          <div className="flex items-center gap-2 px-1 pb-1 border-b border-ink-700 mb-1 flex-wrap">
            {anos.map(a => <button key={a} className="text-prim-400 hover:underline" onClick={() => marcaAno(a)} title={`marcar/desmarcar todos os períodos de ${a}`}>ano {a}</button>)}
            <button className="text-gray-400 hover:underline ml-auto" onClick={() => onChange(periodos.map(p => p.per))}>todos</button>
            <button className="text-gray-400 hover:underline" onClick={() => setAbre(false)}>fechar</button>
          </div>
          {periodos.map(p => (
            <label key={p.per} className="flex items-center gap-2 px-1 py-0.5 rounded hover:bg-ink-800 cursor-pointer" title={`código ${p.per} · ${mesBR(p.mes)}`}>
              <input type="checkbox" checked={sel.includes(p.per)} onChange={() => marca(p.per)} />
              <span className="text-gray-300">{p.descr}</span><span className="text-gray-500 font-mono text-[10px] ml-auto">{mesBR(p.mes)}</span>
            </label>))}
          {!periodos.length && <div className="text-gray-500 p-2">carregando…</div>}
        </div>
      )}
    </div>);
}
