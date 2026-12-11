// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Relatórios › FINANCEIRO ANALÍTICO.
//
// O relatório "Financeiro Analítico" do Mega trazido para o Gestor, com os mesmos filtros da tela do
// Mega (print de 04/12: Emissão, Prorrogado, Entrada, Vencimento, Baixa, Data base, Situação do Saldo,
// Previsão, Pagamento suspenso) e o bloco "Fornecedores pagos com acréscimos" como resumo.
//
// O acréscimo (juros/multa pago) é o movimento TREF='JUROS' ligado ao título — ver a rota
// api/src/routes/financeiroAnalitico.js, que explica por que não sai de FIN_CONTASPAGAR.
//
// Tela só de consulta: não grava nada no Mega.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileBarChart, Filter, Search, Loader2, Download, RotateCcw, ChevronDown, ChevronUp,
  ArrowUpDown, X, Users, Receipt, Info, Calendar,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { api } from '../../api/client';
import { filtraBusca } from '../../utils/busca';

/* ---------- formatação ---------- */
const fmt   = v => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const moeda = v => 'R$ ' + fmt(v);
const pct   = v => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
const dBr   = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '—');
const hoje  = () => new Date().toISOString().slice(0, 10);
const addMeses = (d, n) => { const x = new Date(d + 'T00:00:00'); x.setMonth(x.getMonth() + n); return x.toISOString().slice(0, 10); };
const inicioMes = d => d.slice(0, 8) + '01';

const FILTROS_PADRAO = () => ({
  fil: '', origem: 'P',
  emissaoDe: '', emissaoAte: '',
  prorrogDe: '', prorrogAte: '',
  entradaDe: '', entradaAte: '',
  baixaDe: addMeses(inicioMes(hoje()), -3), baixaAte: hoje(),
  saldo: 'TODOS', previsao: 'S', soAcrescimo: 'S',
  agn: '', tpd: '', doc: '',
});

/* ---------- peças de UI ---------- */
function Segmented({ value, onChange, options, className = '' }) {
  return (
    <div className={`inline-flex p-0.5 bg-ink-900 border border-ink-700 rounded-lg ${className}`}>
      {options.map(o => (
        <button key={o.v} type="button" onClick={() => onChange(o.v)}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all duration-150 whitespace-nowrap
            ${value === o.v ? 'bg-prim-600 text-white shadow-sm' : 'text-gray-400 hover:text-gray-200'}`}>
          {o.l}
        </button>
      ))}
    </div>
  );
}

function Periodo({ label, de, ate, onDe, onAte }) {
  const ativo = !!(de || ate);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <label className="text-xs font-medium text-gray-400">{label}</label>
        {ativo && (
          <button type="button" onClick={() => { onDe(''); onAte(''); }}
            title="Limpar este período" className="text-gray-600 hover:text-gray-300 transition">
            <X size={11} />
          </button>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <input type="date" value={de} onChange={e => onDe(e.target.value)}
          className={`input py-1.5 text-xs ${ativo ? 'border-prim-600/50' : ''}`} />
        <span className="text-gray-600 text-xs shrink-0">até</span>
        <input type="date" value={ate} onChange={e => onAte(e.target.value)}
          className={`input py-1.5 text-xs ${ativo ? 'border-prim-600/50' : ''}`} />
      </div>
    </div>
  );
}

function Kpi({ label, valor, sub, destaque }) {
  return (
    <div className={`kpi ${destaque ? 'border-prim-600/40 bg-prim-600/5' : ''}`}>
      <span className="kpi-label">{label}</span>
      <span className={`kpi-value tabular-nums ${destaque ? 'text-prim-400' : 'text-white'}`}>{valor}</span>
      {sub && <span className="text-xs text-gray-500">{sub}</span>}
    </div>
  );
}

function Th({ children, campo, ordem, setOrdem, align = 'left' }) {
  const ativo = ordem.campo === campo;
  return (
    <th className={`px-3 py-2.5 font-medium text-gray-400 select-none text-${align}
                    ${campo ? 'cursor-pointer hover:text-gray-200 transition' : ''}`}
        onClick={campo ? () => setOrdem({ campo, asc: ativo ? !ordem.asc : false }) : undefined}>
      <span className={`inline-flex items-center gap-1 ${align === 'right' ? 'flex-row-reverse' : ''}`}>
        {children}
        {campo && <ArrowUpDown size={11} className={ativo ? 'text-prim-400' : 'text-gray-700'} />}
      </span>
    </th>
  );
}

/* ---------- tela ---------- */
export default function FinanceiroAnalitico() {
  const [f, setF]             = useState(FILTROS_PADRAO);
  const [filiais, setFiliais] = useState([]);
  const [tipos, setTipos]     = useState([]);
  const [abertos, setAbertos] = useState(true);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro]       = useState('');
  const [dados, setDados]     = useState(null);
  const [aba, setAba]         = useState('resumo');          // resumo | titulos
  const [busca, setBusca]     = useState('');
  const [ordem, setOrdem]     = useState({ campo: 'acrescimos', asc: false });
  const [agnBusca, setAgnBusca] = useState('');
  const [agnOpc, setAgnOpc]   = useState([]);
  const [agnNome, setAgnNome] = useState('');
  const [forma, setForma]     = useState('');               // [11/12/2026] filtro de forma de pagamento no resultado
  const [modal, setModal]     = useState('');               // [11/12/2026] modalidade: Oficial (nota na SEFAZ) | PRO (recibo)
  const buscaRef = useRef(null);

  useEffect(() => {
    api.faFiliais()
      .then(r => {
        const fl = r.filiais || [];
        setFiliais(fl);
        // começa na filial com mais movimento — é a que a pessoa quase sempre quer
        if (fl.length) {
          const padrao = [...fl].sort((a, b) => (b.qtd || 0) - (a.qtd || 0))[0];
          setF(x => (x.fil ? x : { ...x, fil: String(padrao.fil) }));
        }
      })
      .catch(e => setErro(e.message || 'Não foi possível carregar as filiais.'));
  }, []);

  useEffect(() => { api.faTiposDoc(f.origem).then(r => setTipos(r.tipos || [])).catch(() => setTipos([])); }, [f.origem]);

  // busca de agente com atraso, para não bater no banco a cada tecla
  useEffect(() => {
    if (agnBusca.trim().length < 2) { setAgnOpc([]); return; }
    const t = setTimeout(() => { api.faAgentes(agnBusca).then(r => setAgnOpc(r.agentes || [])).catch(() => setAgnOpc([])); }, 280);
    return () => clearTimeout(t);
  }, [agnBusca]);

  const set = (k, v) => setF(x => ({ ...x, [k]: v }));

  async function gerar(e) {
    e?.preventDefault();
    if (!f.fil) { setErro('Escolha a filial.'); return; }
    setErro(''); setCarregando(true);
    try {
      const r = await api.faRelatorio(f);
      setDados(r); setForma(''); setModal('');
      setAbertos(false);                       // depois de gerar, o relatório ganha a tela
    } catch (ex) {
      setErro(ex.message || 'Falha ao gerar o relatório.');
      setDados(null);
    } finally { setCarregando(false); }
  }

  function limpar() {
    setF(x => ({ ...FILTROS_PADRAO(), fil: x.fil, origem: x.origem }));
    setAgnNome(''); setAgnBusca(''); setDados(null); setErro('');
  }

  const qtdFiltros = useMemo(() => {
    const p = FILTROS_PADRAO();
    return Object.keys(p).filter(k => !['fil', 'origem'].includes(k) && String(f[k] || '') !== String(p[k] || '')).length;
  }, [f]);

  // [11/12/2026 macmini] forma de pagamento: filtra os titulos e refaz o resumo por fornecedor e os totais
  // no navegador (mesma conta da API), juntando em cada fornecedor as formas usadas.
  const vis = useMemo(() => {
    if (!dados) return null;
    const titulos = !forma ? dados.titulos
      : forma === '__SEM_BAIXA' ? dados.titulos.filter(t => !(t.formas || []).length)
      : dados.titulos.filter(t => (t.formas || []).includes(forma));
    const tit2 = modal ? titulos.filter(t => t.modalidade === modal) : titulos;
    const mapa = new Map();
    for (const t of tit2) {
      const a = mapa.get(t.agn) || { agn: t.agn, agente: t.agente, titulos: 0, valor: 0, acrescimos: 0, fset: new Set(), mset: new Set() };
      a.titulos += 1; a.valor += t.valor; a.acrescimos += t.acrescimos;
      (t.forma ? t.forma.split(' + ') : ['sem baixa']).forEach(x => a.fset.add(x));
      if (t.modalidade) a.mset.add(t.modalidade);
      mapa.set(t.agn, a);
    }
    const porAgente = [...mapa.values()].map(({ fset, mset, ...a }) => ({
      ...a, total: a.valor + a.acrescimos, perc: a.valor ? (a.acrescimos / a.valor) * 100 : 0, forma: [...fset].sort().join(' · '),
      modalidade: [...mset].sort().join(' · '),
    }));
    const valor = tit2.reduce((x, t) => x + t.valor, 0), acrescimos = tit2.reduce((x, t) => x + t.acrescimos, 0);
    return { titulos: tit2, porAgente, totais: { titulos: tit2.length, agentes: porAgente.length, valor, acrescimos, total: valor + acrescimos, perc: valor ? acrescimos / valor * 100 : 0 } };
  }, [dados, forma, modal]);

  const linhas = useMemo(() => {
    if (!vis) return [];
    const base = aba === 'resumo' ? vis.porAgente : vis.titulos;
    // [11/12/2026] busca pelo que a tela mostra (data dd/mm/aaaa, valor 1.234,56, sem acento, varias palavras)
    const filtrada = filtraBusca(base, busca);
    const c = ordem.campo, s = ordem.asc ? 1 : -1;
    return [...filtrada].sort((a, b) => {
      const va = a[c] ?? '', vb = b[c] ?? '';
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * s;
      return String(va).localeCompare(String(vb), 'pt-BR') * s;
    });
  }, [vis, aba, busca, ordem]);

  function exportar() {
    if (!dados) return;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(vis.porAgente.map(a => ({
      'Código': a.agn, 'Fornecedor': a.agente, 'Modalidade': a.modalidade, 'Forma de pagamento': a.forma, 'Títulos': a.titulos,
      'Valor': a.valor, 'Acréscimos': a.acrescimos, 'Total': a.total, '%': Number(a.perc.toFixed(2)),
    }))), 'Por fornecedor');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(vis.titulos.map(t => ({
      'Código': t.agn, 'Fornecedor': t.agente, 'Emissão': dBr(t.emissao), 'Prorrogado': dBr(t.prorrogado),
      'Entrada': dBr(t.entrada), 'Vencimento': dBr(t.vencimento), 'Baixa': dBr(t.dtBaixa),
      'Tipo Doc.': t.tpd, 'Número Doc.': t.docto, 'Parcela': t.parcela,
      'Modalidade': t.modalidade || '', 'Documento fiscal': t.docFiscal || '', 'Forma de pagamento': t.forma || 'sem baixa',
      'Valor': t.valor, 'Acréscimos': t.acrescimos, 'Total': t.valor + t.acrescimos,
      'Situação': t.quitado ? 'Quitado' : 'Em aberto',
    }))), 'Títulos');
    XLSX.writeFile(wb, `financeiro-analitico-${hoje()}.xlsx`);
  }

  const tot = vis?.totais;
  const filNome = filiais.find(x => String(x.fil) === String(f.fil))?.nome || '';

  return (
    <div className="max-w-[1500px] mx-auto px-6 py-7 space-y-5">

      {/* cabeçalho */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 p-2 rounded-xl bg-prim-600/10 border border-prim-600/25">
            <FileBarChart size={20} className="text-prim-400" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-white tracking-tight">Financeiro Analítico</h1>
            <p className="text-sm text-gray-500 mt-0.5">
              Títulos e acréscimos por fornecedor — os mesmos filtros do relatório do Mega.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {dados && (
            <button onClick={exportar} className="btn-ghost" title="Baixar em Excel (resumo + títulos)">
              <Download size={15} /> Excel
            </button>
          )}
          <button onClick={() => setAbertos(a => !a)} className="btn-ghost">
            <Filter size={15} /> Filtros
            {qtdFiltros > 0 && (
              <span className="ml-0.5 px-1.5 py-0.5 rounded-full bg-prim-600 text-white text-[10px] font-semibold leading-none">
                {qtdFiltros}
              </span>
            )}
            {abertos ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      </div>

      {/* filtros */}
      {abertos && (
        <form onSubmit={gerar} className="card p-5 space-y-5">

          <div className="flex flex-wrap items-end gap-5">
            <div className="space-y-1.5 min-w-[260px]">
              <label className="text-xs font-medium text-gray-400">Filial</label>
              <select value={f.fil} onChange={e => set('fil', e.target.value)} className="input py-1.5 text-xs">
                <option value="">Selecione…</option>
                {filiais.map(x => <option key={x.fil} value={x.fil}>{x.fil} — {x.nome}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-gray-400 block">Origem</label>
              <Segmented value={f.origem} onChange={v => set('origem', v)}
                options={[{ v: 'P', l: 'Contas a pagar' }, { v: 'R', l: 'Contas a receber' }]} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-gray-400 block">Situação do saldo</label>
              <Segmented value={f.saldo} onChange={v => set('saldo', v)}
                options={[{ v: 'TODOS', l: 'Todos' }, { v: 'ABERTO', l: 'Em aberto' }, { v: 'QUITADO', l: 'Quitados' }]} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-gray-400 block">Previsão</label>
              <Segmented value={f.previsao} onChange={v => set('previsao', v)}
                options={[{ v: 'S', l: 'Incluir' }, { v: 'N', l: 'Excluir' }]} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-gray-400 block">Acréscimos</label>
              <Segmented value={f.soAcrescimo} onChange={v => set('soAcrescimo', v)}
                options={[{ v: 'S', l: 'Só com acréscimo' }, { v: 'N', l: 'Todos os títulos' }]} />
            </div>
          </div>

          <div className="h-px bg-ink-700" />

          {/* períodos */}
          <div>
            <div className="flex items-center gap-2 mb-3">
              <Calendar size={13} className="text-gray-500" />
              <span className="text-xs font-medium text-gray-400">Períodos</span>
              <span className="text-xs text-gray-600">· deixe em branco para não filtrar</span>
              <div className="ml-auto flex gap-1.5">
                {[{ l: 'Este mês', m: 0 }, { l: '3 meses', m: -3 }, { l: '12 meses', m: -12 }].map(p => (
                  <button key={p.l} type="button"
                    onClick={() => setF(x => ({ ...x, baixaDe: addMeses(inicioMes(hoje()), p.m), baixaAte: hoje() }))}
                    className="px-2.5 py-1 rounded-md bg-ink-900 border border-ink-700 text-[11px] text-gray-400 hover:text-white hover:border-prim-600/50 transition">
                    {p.l}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              <Periodo label="Baixa"      de={f.baixaDe}   ate={f.baixaAte}   onDe={v => set('baixaDe', v)}   onAte={v => set('baixaAte', v)} />
              <Periodo label="Emissão"    de={f.emissaoDe} ate={f.emissaoAte} onDe={v => set('emissaoDe', v)} onAte={v => set('emissaoAte', v)} />
              <Periodo label="Prorrogado" de={f.prorrogDe} ate={f.prorrogAte} onDe={v => set('prorrogDe', v)} onAte={v => set('prorrogAte', v)} />
              <Periodo label="Entrada"    de={f.entradaDe} ate={f.entradaAte} onDe={v => set('entradaDe', v)} onAte={v => set('entradaAte', v)} />
            </div>
          </div>

          <div className="h-px bg-ink-700" />

          {/* fornecedor / documento */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5 relative">
              <label className="text-xs font-medium text-gray-400">Fornecedor</label>
              {f.agn ? (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-prim-600/10 border border-prim-600/40">
                  <span className="text-xs text-prim-400 truncate flex-1">{f.agn} — {agnNome}</span>
                  <button type="button" onClick={() => { set('agn', ''); setAgnNome(''); setAgnBusca(''); }}
                    className="text-gray-500 hover:text-white transition"><X size={13} /></button>
                </div>
              ) : (
                <>
                  <input value={agnBusca} onChange={e => setAgnBusca(e.target.value)}
                    placeholder="Nome ou código — todos, se vazio" className="input py-1.5 text-xs" />
                  {agnOpc.length > 0 && (
                    <div className="absolute z-20 left-0 right-0 top-full mt-1 max-h-56 overflow-auto card shadow-xl">
                      {agnOpc.map(a => (
                        <button key={a.agn} type="button"
                          onClick={() => { set('agn', String(a.agn)); setAgnNome(a.nome); setAgnOpc([]); setAgnBusca(''); }}
                          className="w-full text-left px-3 py-2 text-xs hover:bg-ink-700 transition border-b border-ink-700 last:border-0">
                          <div className="text-gray-200 truncate">{a.nome}</div>
                          <div className="text-gray-500 text-[11px]">{a.agn}{a.cnpj ? ` · ${a.cnpj}` : ''}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-gray-400">Tipo de documento</label>
              <select value={f.tpd} onChange={e => set('tpd', e.target.value)} className="input py-1.5 text-xs">
                <option value="">Todos</option>
                {tipos.map(t => <option key={t.tpd} value={t.tpd}>{t.tpd} — {t.descricao}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-gray-400">Número do documento</label>
              <input value={f.doc} onChange={e => set('doc', e.target.value)}
                placeholder="Todos" className="input py-1.5 text-xs" />
            </div>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button type="submit" disabled={carregando} className="btn-prim disabled:opacity-50">
              {carregando ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
              {carregando ? 'Gerando…' : 'Gerar relatório'}
            </button>
            <button type="button" onClick={limpar} className="btn-ghost"><RotateCcw size={15} /> Limpar</button>
          </div>
        </form>
      )}

      {erro && (
        <div className="card p-4 border-red-500/40 bg-red-500/5 text-sm text-red-300">{erro}</div>
      )}

      {/* esqueleto enquanto carrega */}
      {carregando && !dados && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[0, 1, 2, 3].map(i => <div key={i} className="kpi h-[88px] animate-pulse" />)}
          </div>
          <div className="card h-72 animate-pulse" />
        </div>
      )}

      {/* vazio */}
      {!carregando && dados && dados.totais.titulos === 0 && (
        <div className="card p-12 text-center">
          <Receipt size={30} className="mx-auto text-gray-700 mb-3" />
          <p className="text-gray-300 font-medium">Nenhum título no período</p>
          <p className="text-sm text-gray-500 mt-1">Reveja os filtros e gere de novo.</p>
        </div>
      )}

      {/* resultado */}
      {dados && dados.totais.titulos > 0 && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Kpi label="Valor" valor={moeda(tot.valor)} sub={`${tot.titulos} título${tot.titulos > 1 ? 's' : ''}`} />
            <Kpi label="Acréscimos" valor={moeda(tot.acrescimos)} sub={`${pct(tot.perc)} sobre o valor`} destaque />
            <Kpi label="Total" valor={moeda(tot.total)} sub="valor + acréscimos" />
            <Kpi label="Fornecedores" valor={String(tot.agentes)} sub={`Filial ${f.fil}${filNome ? ` · ${filNome}` : ''}`} />
          </div>

          {dados.limite && (
            <div className="card p-3 border-acc-500/40 bg-acc-500/5 text-xs text-acc-500 flex items-center gap-2">
              <Info size={14} /> O relatório parou em 5.000 títulos. Estreite o período para ver o restante.
            </div>
          )}

          <div className="card overflow-hidden">
            <div className="flex items-center gap-3 p-3 border-b border-ink-700 flex-wrap">
              <Segmented value={aba} onChange={v => { setAba(v); setOrdem(v === 'resumo' ? { campo: 'acrescimos', asc: false } : { campo: 'agente', asc: true }); }}
                options={[{ v: 'resumo', l: 'Por fornecedor' }, { v: 'titulos', l: 'Títulos' }]} />
              <div className="relative flex-1 min-w-[200px] max-w-sm">
                <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-600" />
                <input ref={buscaRef} value={busca} onChange={e => setBusca(e.target.value)}
                  placeholder="Filtrar por nome, código ou documento…" className="input py-1.5 text-xs pl-8" />
              </div>
              <select value={forma} onChange={e => setForma(e.target.value)} className="input py-1.5 text-xs w-auto" title="forma de pagamento: tipo do movimento da conta financeira que baixou o título">
                <option value="">Forma de pagamento: todas</option>
                {(dados.formas || []).map(x => <option key={x.codigo} value={x.codigo}>{x.descricao} ({x.codigo})</option>)}
                <option value="__SEM_BAIXA">Sem baixa</option>
              </select>
              {dados.titulos.some(t => t.modalidade) && (
                <select value={modal} onChange={e => setModal(e.target.value)} className="input py-1.5 text-xs w-auto"
                  title="Oficial = título de nota fiscal registrada na SEFAZ e lançada no Recebimento do Mega (NF-e, CT-e, NFS-e) · PRO = recibo / sem nota">
                  <option value="">Modalidade: todas</option>
                  <option value="Oficial">Oficial (nota na SEFAZ)</option>
                  <option value="PRO">PRO (recibo)</option>
                </select>)}
              <span className="text-xs text-gray-500 ml-auto">
                {linhas.length} {aba === 'resumo' ? 'fornecedor(es)' : 'título(s)'}
              </span>
            </div>

            <div className="overflow-auto max-h-[62vh]">
              {aba === 'resumo' ? (
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-ink-800 border-b border-ink-700 text-xs z-10">
                    <tr>
                      <Th campo="agente"     ordem={ordem} setOrdem={setOrdem}>Fornecedor</Th>
                      <Th campo="modalidade" ordem={ordem} setOrdem={setOrdem}>Modalidade</Th>
                      <Th campo="forma"      ordem={ordem} setOrdem={setOrdem}>Forma de pagamento</Th>
                      <Th campo="titulos"    ordem={ordem} setOrdem={setOrdem} align="right">Títulos</Th>
                      <Th campo="valor"      ordem={ordem} setOrdem={setOrdem} align="right">Valor</Th>
                      <Th campo="acrescimos" ordem={ordem} setOrdem={setOrdem} align="right">Acréscimos</Th>
                      <Th campo="total"      ordem={ordem} setOrdem={setOrdem} align="right">Total</Th>
                      <Th campo="perc"       ordem={ordem} setOrdem={setOrdem} align="right">%</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {linhas.map(a => (
                      <tr key={a.agn} className="border-b border-ink-700/50 hover:bg-ink-700/30 transition">
                        <td className="px-3 py-2.5">
                          <div className="text-gray-200">{a.agente}</div>
                          <div className="text-[11px] text-gray-600">{a.agn}</div>
                        </td>
                        <td className="px-3 py-2.5 text-xs text-gray-400">{a.modalidade || '—'}</td>
                        <td className="px-3 py-2.5 text-xs text-gray-400">{a.forma}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-gray-400">{a.titulos}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-gray-300">{fmt(a.valor)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-acc-500 font-medium">{fmt(a.acrescimos)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-gray-200">{fmt(a.total)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-gray-400">{pct(a.perc)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="sticky bottom-0 bg-ink-800 border-t-2 border-ink-700">
                    <tr className="font-semibold">
                      <td className="px-3 py-3 text-gray-300" colSpan={3}>Total geral</td>
                      <td className="px-3 py-3 text-right tabular-nums text-gray-400">{linhas.reduce((s, a) => s + a.titulos, 0)}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-white">{fmt(linhas.reduce((s, a) => s + a.valor, 0))}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-acc-500">{fmt(linhas.reduce((s, a) => s + a.acrescimos, 0))}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-white">{fmt(linhas.reduce((s, a) => s + a.total, 0))}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-gray-400">
                        {(() => { const v = linhas.reduce((s, a) => s + a.valor, 0); const c = linhas.reduce((s, a) => s + a.acrescimos, 0); return pct(v ? c / v * 100 : 0); })()}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              ) : (
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-ink-800 border-b border-ink-700 text-xs z-10">
                    <tr>
                      <Th campo="agente"     ordem={ordem} setOrdem={setOrdem}>Fornecedor</Th>
                      <Th campo="emissao"    ordem={ordem} setOrdem={setOrdem}>Emissão</Th>
                      <Th campo="prorrogado" ordem={ordem} setOrdem={setOrdem}>Prorrogado</Th>
                      <Th campo="entrada"    ordem={ordem} setOrdem={setOrdem}>Entrada</Th>
                      <Th campo="vencimento" ordem={ordem} setOrdem={setOrdem}>Vencimento</Th>
                      <Th campo="dtBaixa"    ordem={ordem} setOrdem={setOrdem}>Baixa</Th>
                      <Th campo="tpd"        ordem={ordem} setOrdem={setOrdem}>Tipo</Th>
                      <Th campo="docto"      ordem={ordem} setOrdem={setOrdem}>Documento</Th>
                      <Th campo="parcela"    ordem={ordem} setOrdem={setOrdem}>Parc.</Th>
                      <Th campo="modalidade" ordem={ordem} setOrdem={setOrdem}>Modalidade</Th>
                      <Th campo="forma"      ordem={ordem} setOrdem={setOrdem}>Forma de pagamento</Th>
                      <Th campo="valor"      ordem={ordem} setOrdem={setOrdem} align="right">Valor</Th>
                      <Th campo="acrescimos" ordem={ordem} setOrdem={setOrdem} align="right">Acréscimos</Th>
                      <Th                     ordem={ordem} setOrdem={setOrdem} align="right">Total</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {linhas.map((t, i) => (
                      <tr key={`${t.agn}-${t.docto}-${t.parcela}-${i}`} className="border-b border-ink-700/50 hover:bg-ink-700/30 transition">
                        <td className="px-3 py-2 max-w-[230px]">
                          <div className="text-gray-200 truncate" title={t.agente}>{t.agente}</div>
                        </td>
                        <td className="px-3 py-2 text-gray-400 whitespace-nowrap">{dBr(t.emissao)}</td>
                        <td className="px-3 py-2 text-gray-400 whitespace-nowrap">{dBr(t.prorrogado)}</td>
                        <td className="px-3 py-2 text-gray-400 whitespace-nowrap">{dBr(t.entrada)}</td>
                        <td className="px-3 py-2 text-gray-400 whitespace-nowrap">{dBr(t.vencimento)}</td>
                        <td className="px-3 py-2 text-gray-300 whitespace-nowrap">{dBr(t.dtBaixa)}</td>
                        <td className="px-3 py-2 text-gray-500">{t.tpd}</td>
                        <td className="px-3 py-2 text-gray-300">{t.docto}</td>
                        <td className="px-3 py-2 text-gray-500">{t.parcela}</td>
                        <td className="px-3 py-2 text-xs whitespace-nowrap">{t.modalidade === 'Oficial' ? <span className="text-sky-300" title={t.docFiscal || ''}>Oficial · {t.docFiscal}</span> : t.modalidade ? <span className="text-gray-400">PRO</span> : <span className="text-gray-600">—</span>}</td>
                        <td className="px-3 py-2 text-xs whitespace-nowrap">{t.forma ? <span className="text-gray-300">{t.forma}</span> : <span className="text-gray-600">sem baixa</span>}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-300">{fmt(t.valor)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-acc-500">{fmt(t.acrescimos)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-200">{fmt(t.valor + t.acrescimos)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="sticky bottom-0 bg-ink-800 border-t-2 border-ink-700">
                    <tr className="font-semibold">
                      <td className="px-3 py-3 text-gray-300" colSpan={11}>Total geral · {linhas.length} título(s)</td>
                      <td className="px-3 py-3 text-right tabular-nums text-white">{fmt(linhas.reduce((s, t) => s + t.valor, 0))}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-acc-500">{fmt(linhas.reduce((s, t) => s + t.acrescimos, 0))}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-white">{fmt(linhas.reduce((s, t) => s + t.valor + t.acrescimos, 0))}</td>
                    </tr>
                  </tfoot>
                </table>
              )}
            </div>
          </div>

          <p className="text-[11px] text-gray-600 flex items-start gap-1.5">
            <Users size={12} className="mt-0.5 shrink-0" />
            Acréscimo = juros e multa efetivamente pagos (movimento <code className="text-gray-500">JUROS</code> do
            título no Mega). Tela só de consulta.
          </p>
        </div>
      )}
    </div>
  );
}
