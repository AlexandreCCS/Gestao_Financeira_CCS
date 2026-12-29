// [11/12/2026 macmini] Inteligencia de Pagamentos > Painel de Pagamentos (pedido da Quality na devolutiva "BI Financeiro - C Pagar e
// Orcamento" de 08/12; resposta 5: inclui PRO, empresas do grupo e folha). Periodo por data de PAGAMENTO (cada baixa) ou por VENCIMENTO
// (cada titulo, pago ou nao). Colunas do desenho da Quality: Documento | Fornecedor | Valor | Valor pago | Parcela | Tipo doc | Emissao |
// Vencimento | Pagamento | Atraso | Forma de pagto | Caixa de pagto | Historico. Totalizador do periodo. Pesquisa por fornecedor, classe
// financeira, centro de custo e projeto (titulo rateado entra com o valor proporcional). Linha abre o titulo.
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CreditCard, FileSpreadsheet, Search, RefreshCw, X } from 'lucide-react';
import * as XLSX from 'xlsx';
import { api } from '../../api/client';
import SearchableSelect from '../../components/SearchableSelect.jsx';
import { SeletorFiliais, btnSeg } from './FiltroBI.jsx';
import { useOrdena } from './ordena.jsx';
import ModalTitulo from './ModalTitulo.jsx';
import { filtraBusca } from '../../utils/busca.js';

const fmt = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN = v => Number(v || 0).toLocaleString('pt-BR');
const dBR = d => (d ? d.split('-').reverse().join('/') : '—');
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const MAX_TELA = 2000;

export default function PainelPagamentosPeriodo() {
  const nav = useNavigate();
  const hoje = new Date();
  const [modo, setModo] = useState('P');
  const [de, setDe] = useState(iso(new Date(hoje.getFullYear(), hoje.getMonth(), 1)));
  const [ate, setAte] = useState(iso(hoje));
  const [vis, setVis] = useState('G');
  const [fil, setFil] = useState([]);
  const [grupo, setGrupo] = useState(true);
  const [folha, setFolha] = useState(true);
  const [fisco, setFisco] = useState(true);   // [29/12/2026] impostos, guias e encargos: aqui entram por padrao (e pagamento de verdade)
  const [cla, setCla] = useState(0); const [cc, setCc] = useState(0); const [prj, setPrj] = useState(0);
  const [forn, setForn] = useState('');
  const [busca, setBusca] = useState('');
  const [opc, setOpc] = useState({ classes: [], centros: [], projetos: [] });
  const [r, setR] = useState(null); const [busy, setBusy] = useState(false); const [erro, setErro] = useState('');
  const [titAberto, setTitAberto] = useState(null);
  const [todas, setTodas] = useState(false);
  const [explode, setExplode] = useState(null);   // [29/12/2026] { dim: 'forma'|'conta'|'classe', chave, titulo } -> modal com os titulos por tras da barra

  useEffect(() => { api.pagRateioOpcoes().then(setOpc).catch(() => {}); }, []);
  const qs = useMemo(() => {
    const p = new URLSearchParams({ modo, de, ate, vis, grupo: grupo ? 'S' : 'N', folha: folha ? 'S' : 'N', fisco: fisco ? 'S' : 'N' });
    if (fil.length) p.set('fil', fil.join(','));
    if (cla) p.set('cla', cla); if (cc) p.set('cc', cc); if (prj) p.set('prj', prj);
    return p.toString();
  }, [modo, de, ate, vis, fil, grupo, folha, fisco, cla, cc, prj]);
  function carregar() {
    if (!de || !ate) return;
    setBusy(true); setErro(''); setTodas(false);
    api.pagPagos(qs).then(setR).catch(e => { setErro(e.message || 'Erro ao carregar'); setR(null); }).finally(() => setBusy(false));
  }
  useEffect(() => { carregar(); }, [qs]);   // eslint-disable-line react-hooks/exhaustive-deps

  const filtradas = useMemo(() => {
    if (!r) return [];
    let arr = r.linhas;
    if (forn.trim()) arr = filtraBusca(arr, forn, ['fornecedor', 'agn_id']);
    return filtraBusca(arr, busca);
  }, [r, forn, busca]);
  const { ordenadas, th } = useOrdena(filtradas, { documento: l => `${l.documento}-${l.parcela}` });
  const linhas = todas ? ordenadas : ordenadas.slice(0, MAX_TELA);

  const tot = useMemo(() => {
    const t = { qt: filtradas.length, valor: 0, pago: 0, saldo: 0, noPrazo: 0, comAtraso: 0, somaAtr: 0, nAtr: 0, forma: {}, conta: {}, classe: {} };
    for (const l of filtradas) {
      t.valor += l.valor; t.pago += l.pago; t.saldo += l.saldo;
      if (l.atraso != null && (l.pagamento || l.saldo > 0)) { t.nAtr++; t.somaAtr += Math.max(0, l.atraso); if (l.atraso <= 0) t.noPrazo++; else t.comAtraso++; }
      if (l.pago) {
        const kf = l.forma || '(sem forma)'; t.forma[kf] = (t.forma[kf] || 0) + l.pago;
        const kc = l.conta || '(sem conta)'; t.conta[kc] = (t.conta[kc] || 0) + l.pago;
      }
      const kl = l.classe || '(sem classe)'; t.classe[kl] = (t.classe[kl] || 0) + (modo === 'P' ? l.pago : l.valor);
    }
    const ord = o => Object.entries(o).sort((a, b) => b[1] - a[1]);
    return { ...t, forma: ord(t.forma), conta: ord(t.conta), classe: ord(t.classe).slice(0, 8) };
  }, [filtradas, modo]);

  function exportXlsx() {
    const dados = ordenadas.map(l => ({
      Documento: l.documento, Fornecedor: l.fornecedor, 'Cód.': l.agn_id, Filial: l.fil_id, Valor: l.valor, 'Valor pago': l.pago, ...(modo === 'V' ? { Saldo: l.saldo } : {}),
      Parcela: l.parcela, 'Tipo doc': l.tipo, 'Doc. fiscal': l.doc_fiscal, Emissão: dBR(l.emissao), Vencimento: dBR(l.vencto), Pagamento: dBR(l.pagamento),
      'Atraso (dias úteis)': l.atraso, 'Forma de pagto': l.forma, 'Caixa de pagto': l.conta, Histórico: l.hist,
      'Classe financeira': l.classe, 'Centro de custo': l.centro_custo, Projeto: l.projeto, 'Fator do rateio': l.fator, Grupo: l.grupo ? 'Sim' : 'Não', Folha: l.folha ? 'Sim' : 'Não', 'Imposto/encargo': l.fisco ? 'Sim' : 'Não'
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dados), 'Pagamentos');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Período', `${dBR(de)} a ${dBR(ate)}`], ['Por', modo === 'P' ? 'data de pagamento' : 'vencimento'], ['Visão', { G: 'Geral', P: 'PRO', F: 'Fiscal' }[vis]],
      ['Empresas', fil.length ? fil.join(', ') : 'todas'], ['Empresas do grupo', grupo ? 'sim' : 'não'], ['Folha', folha ? 'sim' : 'não'], ['Impostos e encargos', fisco ? 'sim' : 'não'],
      ['Classe', cla || 'todas'], ['Centro de custo', cc || 'todos'], ['Projeto', prj || 'todos'], [], ['Linhas', tot.qt], ['Valor', tot.valor], ['Pago', tot.pago]
    ]), 'Filtro e totais');
    XLSX.writeFile(wb, `painel-pagamentos-${de}-a-${ate}.xlsx`);
  }

  const Tot = ({ l, v, sub, cls = 'text-prim-400' }) => (<div className="kpi"><div className="kpi-label text-xs">{l}</div><div className={`kpi-value ${cls}`}>{v}</div>{sub && <div className="text-[11px] text-gray-500 mt-0.5">{sub}</div>}</div>);
  const Barras = ({ titulo, itens, total, dim }) => (
    <div className="card p-4">
      <div className="text-sm font-semibold text-prim-400 mb-2">{titulo} <span className="text-[10px] font-normal text-gray-500">· clique para abrir os títulos</span></div>
      <div className="space-y-1.5">{itens.map(([k, v]) => (
        <div key={k} className="text-xs cursor-pointer rounded hover:bg-ink-800/70 px-1 -mx-1" title="abrir os títulos desta barra" onClick={() => setExplode({ dim, chave: k, titulo })}>
          <div className="flex justify-between text-gray-400"><span className="truncate pr-2">{k}</span><span className="font-mono text-gray-300">{fmt(v)}</span></div>
          <div className="h-1.5 bg-ink-700 rounded overflow-hidden"><div className="h-full bg-prim-500" style={{ width: `${total ? (v / total) * 100 : 0}%` }} /></div>
        </div>))}
        {!itens.length && <div className="text-xs text-gray-500">—</div>}</div>
    </div>);

  return (
    <div className="p-6 space-y-5 max-w-7xl mx-auto">
      <div>
        <h1 className="text-xl font-bold text-prim-400 flex items-center gap-2"><CreditCard size={20} /> Inteligência de Pagamentos · Painel de Pagamentos</h1>
        <p className="text-sm text-gray-400">Pagamentos do período por <b>data de pagamento</b> (cada baixa) ou por <b>vencimento</b> (cada título, pago ou não).
          Inclui PRO, empresas do grupo, folha e impostos/encargos (desmarque para tirar). Atraso em dias úteis. Com classe, centro de custo ou projeto escolhido, o título rateado entra só com a parte rateada.</p>
      </div>

      <div className="card p-3 flex flex-wrap items-center gap-3 text-xs">
        <div className="flex items-center gap-1.5 text-gray-400">Período
          <input type="date" className="bg-ink-800 text-gray-300 rounded px-1.5 py-0.5" value={de} onChange={e => setDe(e.target.value)} /> a
          <input type="date" className="bg-ink-800 text-gray-300 rounded px-1.5 py-0.5" value={ate} onChange={e => setAte(e.target.value)} />
        </div>
        <div className="flex gap-1">{[['P', 'Pagamento'], ['V', 'Vencimento']].map(([k, l]) => <button key={k} className={btnSeg(modo === k)} onClick={() => setModo(k)}>{l}</button>)}</div>
        <div className="flex gap-1" title="PRO = recibo / sem nota · Fiscal = título de nota de entrada no Mega">{[['G', 'Geral'], ['P', 'PRO'], ['F', 'Fiscal']].map(([k, l]) => <button key={k} className={btnSeg(vis === k)} onClick={() => setVis(k)}>{l}</button>)}</div>
        <SeletorFiliais sel={fil} onChange={setFil} />
        <label className="flex items-center gap-1.5 text-gray-300 cursor-pointer"><input type="checkbox" checked={grupo} onChange={e => setGrupo(e.target.checked)} /> empresas do grupo</label>
        <label className="flex items-center gap-1.5 text-gray-300 cursor-pointer"><input type="checkbox" checked={folha} onChange={e => setFolha(e.target.checked)} /> folha</label>
        <label className="flex items-center gap-1.5 text-gray-300 cursor-pointer" title="DARF, GNRE, GARE, IPVA, INSS, ISS, IR, PIS/COFINS e órgãos arrecadadores"><input type="checkbox" checked={fisco} onChange={e => setFisco(e.target.checked)} /> impostos e encargos</label>
        <button className="btn-ghost" onClick={carregar} disabled={busy}><RefreshCw size={14} className={busy ? 'animate-spin' : ''} /> {busy ? 'carregando…' : 'atualizar'}</button>
        <div className="w-full grid md:grid-cols-4 gap-2">
          <div className="flex items-center gap-2 bg-ink-800 px-2 rounded"><Search size={13} className="text-gray-500" /><input className="bg-transparent outline-none py-1 text-xs w-full" placeholder="Fornecedor (nome ou código)" value={forn} onChange={e => setForn(e.target.value)} /></div>
          <SearchableSelect value={cla} onChange={v => setCla(v || 0)} options={opc.classes} placeholder="Classe financeira" allLabel="(todas as classes)" />
          <SearchableSelect value={cc} onChange={v => setCc(v || 0)} options={opc.centros} placeholder="Centro de custo" allLabel="(todos os centros de custo)" />
          <SearchableSelect value={prj} onChange={v => setPrj(v || 0)} options={opc.projetos} placeholder="Projeto" allLabel="(todos os projetos)" />
        </div>
      </div>

      {erro && <div className="bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div>}
      {r?.cortado && <div className="bg-amber-900/40 text-amber-200 text-xs rounded p-2">O período trouxe mais de {fmtN(r.limite)} linhas; a lista foi cortada. Diminua o período ou use os filtros.</div>}

      {r && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Tot l={modo === 'P' ? 'Pagamentos' : 'Títulos'} v={fmtN(tot.qt)} sub={`${dBR(r.de)} a ${dBR(r.ate)}`} />
            <Tot l="Valor dos títulos" v={fmt(tot.valor)} />
            <Tot l="Valor pago" v={fmt(tot.pago)} cls="text-emerald-400" />
            {modo === 'V' ? <Tot l="Saldo em aberto" v={fmt(tot.saldo)} cls="text-rose-400" /> : <Tot l="Atraso médio" v={`${tot.nAtr ? Math.round(tot.somaAtr / tot.nAtr * 10) / 10 : 0} d`} sub="dias úteis" cls="text-amber-400" />}
            <Tot l="No prazo" v={`${tot.nAtr ? Math.round(tot.noPrazo / tot.nAtr * 1000) / 10 : 0}%`} sub={`${fmtN(tot.comAtraso)} com atraso`} cls={tot.nAtr && tot.noPrazo / tot.nAtr >= 0.85 ? 'text-emerald-400' : 'text-amber-400'} />
          </div>
          <div className="grid md:grid-cols-3 gap-4">
            <Barras titulo="Por forma de pagamento" itens={tot.forma} total={tot.pago} dim="forma" />
            <Barras titulo="Por caixa de pagamento (conta)" itens={tot.conta.slice(0, 8)} total={tot.pago} dim="conta" />
            <Barras titulo={`Por classe financeira (${modo === 'P' ? 'pago' : 'valor'}, 8 maiores)`} itens={tot.classe} total={modo === 'P' ? tot.pago : tot.valor} dim="classe" />
          </div>
        </>
      )}

      <div className="card overflow-hidden">
        <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 flex flex-wrap gap-2 items-center">
          <span className="text-sm font-semibold">{modo === 'P' ? 'Pagamentos (baixas)' : 'Títulos por vencimento'}</span>
          <span className="text-xs text-gray-400">{fmtN(filtradas.length)} linha(s){busy && ' · carregando…'}</span>
          <div className="ml-auto flex items-center gap-2 bg-ink-800 px-2 rounded"><Search size={14} className="text-gray-500" />
            <input className="bg-transparent outline-none py-1 text-sm w-60" placeholder="Filtrar (documento, data, valor, histórico...)" value={busca} onChange={e => setBusca(e.target.value)} /></div>
          <button className="btn-ghost" onClick={exportXlsx} disabled={!filtradas.length}><FileSpreadsheet size={16} /> Excel</button>
        </div>
        <div className="overflow-auto max-h-[65vh]">
          <table className="w-full text-xs">
            <thead className="bg-ink-900/90 text-gray-400 uppercase text-[10px] sticky top-0"><tr>
              {th('Documento', 'documento', 'text-left p-2 pl-3')}{th('Fornecedor', 'fornecedor', 'text-left p-2')}{th('Valor', 'valor', 'text-right p-2')}{th('Valor pago', 'pago', 'text-right p-2')}
              {modo === 'V' && th('Saldo', 'saldo', 'text-right p-2')}
              {th('Parc.', 'parcela', 'text-center p-2')}{th('Tipo doc', 'tipo', 'text-center p-2')}{th('Fiscal', 'doc_fiscal', 'text-center p-2', 'NF-E, NFS-E, DACTE... = Fiscal · PRO = sem nota de entrada')}
              {th('Emissão', 'emissao', 'text-center p-2')}{th('Vencimento', 'vencto', 'text-center p-2')}{th('Pagamento', 'pagamento', 'text-center p-2')}
              {th('Atraso', 'atraso', 'text-right p-2', 'dias úteis: vencimento em fim de semana ou feriado conta a partir do próximo dia útil')}
              {th('Forma de pagto', 'forma', 'text-left p-2')}{th('Caixa de pagto', 'conta', 'text-left p-2')}{th('Classe financeira', 'classe', 'text-left p-2')}{th('Histórico', 'hist', 'text-left p-2 pr-3')}
            </tr></thead>
            <tbody>
              {linhas.map((l, i) => (
                <tr key={`${l.lancto}-${l.baixa ?? i}`} className="border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer" onClick={() => setTitAberto(l.lancto)} title="abrir o título">
                  <td className="p-2 pl-3 font-mono text-prim-300">{l.documento}</td>
                  <td className="p-2 text-gray-200"><span className="hover:underline" onClick={e => { e.stopPropagation(); nav(`/pagamentos/fornecedor/${l.agn_id}`); }} title="abrir a ficha">{l.fornecedor}</span>
                    <div className="text-[10px] text-gray-500 font-mono">cód. {l.agn_id} · fil. {l.fil_id}{l.grupo ? ' · GRUPO' : ''}{l.folha ? ' · FOLHA' : ''}{l.fisco ? ' · IMPOSTO' : ''}{l.fator < 1 ? ` · ${(l.fator * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% do título` : ''}</div></td>
                  <td className="p-2 text-right font-mono text-gray-400">{fmt(l.valor)}</td>
                  <td className="p-2 text-right font-mono text-gray-200">{l.pago ? fmt(l.pago) : '—'}</td>
                  {modo === 'V' && <td className="p-2 text-right font-mono text-rose-300">{l.saldo > 0 ? fmt(l.saldo) : '—'}</td>}
                  <td className="p-2 text-center font-mono text-gray-400">{l.parcela}</td><td className="p-2 text-center text-gray-400">{l.tipo}</td>
                  <td className="p-2 text-center"><span className={l.doc_fiscal === 'PRO' ? 'text-gray-400' : 'text-sky-300'}>{l.doc_fiscal}</span></td>
                  <td className="p-2 text-center font-mono text-gray-500">{dBR(l.emissao)}</td><td className="p-2 text-center font-mono text-gray-400">{dBR(l.vencto)}</td>
                  <td className="p-2 text-center font-mono text-gray-300">{dBR(l.pagamento)}</td>
                  <td className="p-2 text-right font-mono"><span className={l.atraso > 0 ? 'text-amber-400' : 'text-emerald-400'}>{l.atraso == null ? '—' : l.atraso > 0 ? `+${l.atraso}d` : l.atraso < 0 ? `${l.atraso}d` : 'no dia'}</span></td>
                  <td className="p-2 text-gray-300">{l.forma || '—'}</td><td className="p-2 text-gray-400">{l.conta || '—'}</td>
                  <td className="p-2 text-gray-400">{l.classe}{l.rateado && <span className="text-[9px] ml-1 px-1 rounded bg-ink-700 text-gray-400" title="título rateado em mais de uma classe/centro de custo">rateado</span>}</td>
                  <td className="p-2 pr-3 text-gray-500">{l.hist}</td>
                </tr>))}
              {r && !filtradas.length && <tr><td colSpan={17} className="p-8 text-center text-gray-500">Nada no período e filtros escolhidos.</td></tr>}
              {!r && busy && <tr><td colSpan={17} className="p-8 text-center text-gray-500">Carregando…</td></tr>}
            </tbody>
            {filtradas.length > 0 && (
              <tfoot className="bg-ink-900/90 text-gray-300 sticky bottom-0"><tr className="border-t-2 border-ink-600 font-semibold">
                <td className="p-2 pl-3" colSpan={2}>Total do período · {fmtN(filtradas.length)} linha(s)</td>
                <td className="p-2 text-right font-mono">{fmt(tot.valor)}</td><td className="p-2 text-right font-mono text-emerald-300">{fmt(tot.pago)}</td>
                {modo === 'V' && <td className="p-2 text-right font-mono text-rose-300">{fmt(tot.saldo)}</td>}
                <td colSpan={12} /></tr></tfoot>)}
          </table>
          {!todas && ordenadas.length > MAX_TELA && (
            <div className="p-3 text-center text-xs text-gray-400">Mostrando {fmtN(MAX_TELA)} de {fmtN(ordenadas.length)} linhas (o total e o Excel consideram todas).
              <button className="text-prim-400 hover:underline ml-2" onClick={() => setTodas(true)}>mostrar todas</button></div>)}
        </div>
      </div>
      {explode && <ModalExplode explode={explode} linhas={filtradas} modo={modo} periodo={`${dBR(de)} a ${dBR(ate)}`} cortado={r?.cortado}
        onClose={() => setExplode(null)} onTitulo={l => setTitAberto(l.lancto)} onFornecedor={l => nav(`/pagamentos/fornecedor/${l.agn_id}`)} />}
      {titAberto && <ModalTitulo lancto={titAberto} onClose={() => setTitAberto(null)} />}
    </div>
  );
}

// [29/12/2026] Devolutiva da Quality (15/12: "Tem como explodir os titulos?"): clique numa barra de "Por forma de pagamento", "Por caixa
// de pagamento" ou "Por classe financeira" abre esta lista com os titulos que compoem aquele valor. Nao vai ao servidor: filtra as mesmas
// linhas ja carregadas na tela (por isso bate ao centavo com a barra). Forma e caixa consideram so as linhas com valor pago (como o grafico);
// classe soma o pago (modo Pagamento) ou o valor (modo Vencimento). Linha abre o titulo; fornecedor abre a ficha; Excel exporta a lista.
function ModalExplode({ explode, linhas, modo, periodo, cortado, onClose, onTitulo, onFornecedor }) {
  const { dim, chave, titulo } = explode;
  const [busca, setBusca] = useState('');
  const semKey = { forma: '(sem forma)', conta: '(sem conta)', classe: '(sem classe)' }[dim];
  const base = useMemo(() => linhas.filter(l => (dim === 'classe' || l.pago) && (l[dim] || semKey) === chave), [linhas, dim, chave, semKey]);
  const lista = useMemo(() => filtraBusca(base, busca), [base, busca]);
  const { ordenadas, th } = useOrdena(lista, { documento: l => `${l.documento}-${l.parcela}` });
  const tot = useMemo(() => {
    const t = { valor: 0, pago: 0, saldo: 0, forn: new Set() };
    for (const l of lista) { t.valor += l.valor; t.pago += l.pago; t.saldo += l.saldo; t.forn.add(l.agn_id); }
    return { ...t, forn: t.forn.size };
  }, [lista]);
  const rotuloDim = { forma: 'Forma de pagamento', conta: 'Caixa de pagamento', classe: 'Classe financeira' }[dim];
  useEffect(() => { const h = e => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);

  function exportXlsx() {
    const dados = ordenadas.map(l => ({
      Documento: l.documento, Fornecedor: l.fornecedor, 'Cód.': l.agn_id, Filial: l.fil_id, Valor: l.valor, 'Valor pago': l.pago, ...(modo === 'V' ? { Saldo: l.saldo } : {}),
      Parcela: l.parcela, 'Tipo doc': l.tipo, 'Doc. fiscal': l.doc_fiscal, Emissão: dBR(l.emissao), Vencimento: dBR(l.vencto), Pagamento: dBR(l.pagamento),
      'Atraso (dias úteis)': l.atraso, 'Forma de pagto': l.forma, 'Caixa de pagto': l.conta, 'Classe financeira': l.classe, 'Centro de custo': l.centro_custo, Projeto: l.projeto, Histórico: l.hist
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dados), 'Títulos');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[rotuloDim, chave], ['Período', periodo], ['Por', modo === 'P' ? 'data de pagamento' : 'vencimento'], [], ['Linhas', lista.length], ['Fornecedores', tot.forn], ['Valor', tot.valor], ['Pago', tot.pago]]), 'Filtro e totais');
    XLSX.writeFile(wb, `titulos-${dim}-${chave.replace(/[^\w.-]+/g, '_').slice(0, 40)}.xlsx`);
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-7xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-3 flex-wrap">
          <div className="flex-1 min-w-[260px]">
            <div className="text-[10px] uppercase text-gray-500">{titulo}</div>
            <div className="text-sm font-semibold text-prim-400">{rotuloDim}: <span className="text-gray-100">{chave}</span></div>
            <div className="text-xs text-gray-400">{periodo} · {fmtN(lista.length)} título(s) · {fmtN(tot.forn)} fornecedor(es) · valor {fmt(tot.valor)} · pago <span className="text-emerald-300">{fmt(tot.pago)}</span>{modo === 'V' && <> · saldo <span className="text-rose-300">{fmt(tot.saldo)}</span></>}</div>
          </div>
          <div className="flex items-center gap-2 bg-ink-800 px-2 rounded"><Search size={14} className="text-gray-500" />
            <input className="bg-transparent outline-none py-1 text-sm w-56" placeholder="Filtrar (fornecedor, documento, valor...)" value={busca} onChange={e => setBusca(e.target.value)} autoFocus /></div>
          <button className="btn-ghost" onClick={exportXlsx} disabled={!lista.length}><FileSpreadsheet size={16} /> Excel</button>
          <button className="btn-ghost" onClick={onClose} title="fechar (Esc)"><X size={16} /></button>
        </div>
        {cortado && <div className="mx-4 mt-2 bg-amber-900/40 text-amber-200 text-xs rounded p-2">A lista do período foi cortada pelo limite de linhas; este detalhe considera só o que está carregado na tela (o mesmo que o gráfico).</div>}
        <div className="overflow-auto flex-1">
          <table className="w-full text-xs">
            <thead className="bg-ink-900/90 text-gray-400 uppercase text-[10px] sticky top-0"><tr>
              {th('Documento', 'documento', 'text-left p-2 pl-3')}{th('Fornecedor', 'fornecedor', 'text-left p-2')}{th('Valor', 'valor', 'text-right p-2')}{th('Valor pago', 'pago', 'text-right p-2')}
              {modo === 'V' && th('Saldo', 'saldo', 'text-right p-2')}
              {th('Parc.', 'parcela', 'text-center p-2')}{th('Tipo doc', 'tipo', 'text-center p-2')}{th('Fiscal', 'doc_fiscal', 'text-center p-2')}
              {th('Vencimento', 'vencto', 'text-center p-2')}{th('Pagamento', 'pagamento', 'text-center p-2')}{th('Atraso', 'atraso', 'text-right p-2')}
              {dim !== 'forma' && th('Forma de pagto', 'forma', 'text-left p-2')}{dim !== 'conta' && th('Caixa de pagto', 'conta', 'text-left p-2')}{dim !== 'classe' && th('Classe financeira', 'classe', 'text-left p-2')}
              {th('Histórico', 'hist', 'text-left p-2 pr-3')}
            </tr></thead>
            <tbody>
              {ordenadas.map((l, i) => (
                <tr key={`${l.lancto}-${l.baixa ?? i}`} className="border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer" onClick={() => onTitulo(l)} title="abrir o título">
                  <td className="p-2 pl-3 font-mono text-prim-300">{l.documento}</td>
                  <td className="p-2 text-gray-200"><span className="hover:underline" onClick={e => { e.stopPropagation(); onFornecedor(l); }} title="abrir a ficha">{l.fornecedor}</span>
                    <div className="text-[10px] text-gray-500 font-mono">cód. {l.agn_id} · fil. {l.fil_id}{l.grupo ? ' · GRUPO' : ''}{l.folha ? ' · FOLHA' : ''}{l.fisco ? ' · IMPOSTO' : ''}{l.fator < 1 ? ` · ${(l.fator * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% do título` : ''}</div></td>
                  <td className="p-2 text-right font-mono text-gray-400">{fmt(l.valor)}</td>
                  <td className="p-2 text-right font-mono text-gray-200">{l.pago ? fmt(l.pago) : '—'}</td>
                  {modo === 'V' && <td className="p-2 text-right font-mono text-rose-300">{l.saldo > 0 ? fmt(l.saldo) : '—'}</td>}
                  <td className="p-2 text-center font-mono text-gray-400">{l.parcela}</td><td className="p-2 text-center text-gray-400">{l.tipo}</td>
                  <td className="p-2 text-center"><span className={l.doc_fiscal === 'PRO' ? 'text-gray-400' : 'text-sky-300'}>{l.doc_fiscal}</span></td>
                  <td className="p-2 text-center font-mono text-gray-400">{dBR(l.vencto)}</td><td className="p-2 text-center font-mono text-gray-300">{dBR(l.pagamento)}</td>
                  <td className="p-2 text-right font-mono"><span className={l.atraso > 0 ? 'text-amber-400' : 'text-emerald-400'}>{l.atraso == null ? '—' : l.atraso > 0 ? `+${l.atraso}d` : l.atraso < 0 ? `${l.atraso}d` : 'no dia'}</span></td>
                  {dim !== 'forma' && <td className="p-2 text-gray-300">{l.forma || '—'}</td>}{dim !== 'conta' && <td className="p-2 text-gray-400">{l.conta || '—'}</td>}
                  {dim !== 'classe' && <td className="p-2 text-gray-400">{l.classe}{l.rateado && <span className="text-[9px] ml-1 px-1 rounded bg-ink-700 text-gray-400">rateado</span>}</td>}
                  <td className="p-2 pr-3 text-gray-500">{l.hist}</td>
                </tr>))}
              {!lista.length && <tr><td colSpan={16} className="p-8 text-center text-gray-500">Nada encontrado.</td></tr>}
            </tbody>
            {lista.length > 0 && (
              <tfoot className="bg-ink-900/90 text-gray-300 sticky bottom-0"><tr className="border-t-2 border-ink-600 font-semibold">
                <td className="p-2 pl-3" colSpan={2}>Total · {fmtN(lista.length)} título(s)</td>
                <td className="p-2 text-right font-mono">{fmt(tot.valor)}</td><td className="p-2 text-right font-mono text-emerald-300">{fmt(tot.pago)}</td>
                {modo === 'V' && <td className="p-2 text-right font-mono text-rose-300">{fmt(tot.saldo)}</td>}
                <td colSpan={11} /></tr></tfoot>)}
          </table>
        </div>
      </div>
    </div>
  );
}
