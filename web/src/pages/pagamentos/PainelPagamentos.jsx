// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Inteligencia de Pagamentos > Painel Executivo.
// Espelho do Painel Executivo de credito, aplicado ao CONTAS A PAGAR: compromisso real da
// semana/mes (terceiros com titulo reconhecido), nao reconhecidos e grupo SEMPRE separados,
// aging, classes, evolucao, desembolso por semana, gap de caixa, analise por filial, top credores.
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Wallet, Users, Gauge, Clock, CalendarClock, Building2, ListChecks, Activity, AlertTriangle, Scale } from 'lucide-react';
import { api } from '../../api/client';
import { CLASSE_COR } from '../credito/CarteiraCredito.jsx';
import ModalAnalitico, { ResumoExecutivo } from './ModalAnalitico.jsx';
import FiltroBI, { useFiltroBI, btnSeg } from './FiltroBI.jsx';
import { useOrdena } from './ordena.jsx';

const fmt  = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtK = v => Number(v || 0).toLocaleString('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
const fmtN = v => Number(v || 0).toLocaleString('pt-BR');
const MES = m => { const [a, b] = m.split('-'); return ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'][Number(b) - 1] + '/' + a.slice(2); };

function Spark({ valores, cor = '#10b981', altura = 48 }) {
  const v = (valores || []).filter(x => x != null);
  if (v.length < 2) return <div className="text-xs text-gray-600 py-3">histórico insuficiente — a série acumula a partir de 04/12/2026</div>;
  const min = Math.min(...v), max = Math.max(...v), span = max - min || 1, w = 600;
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * w},${altura - ((x - min) / span) * (altura - 6) - 3}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${altura}`} className="w-full" style={{ height: altura }} preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke={cor} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default function PainelPagamentos() {
  const nav = useNavigate();
  const [p, setP] = useState(null);
  const [busy, setBusy] = useState(true);
  const [erro, setErro] = useState('');
  const [modal, setModal] = useState(null);   // { tipo, chave }
  const abre = (tipo, chave) => setModal({ tipo, chave });
  // [11/12/2026 macmini] filtros do BI (Geral/PRO/Fiscal, empresas, grupo, periodo) - tudo ao vivo
  const filtro = useFiltroBI();
  const ordFil = useOrdena(p?.por_filial, { d1_30: x => x.aging.d1_30, d31_60: x => x.aging.d31_60, d61_90: x => x.aging.d61_90, d90p: x => x.aging.d90p });
  // [29/12/2026] "agrupando ou nao": a mesma tabela por filial ou por empresa (CNPJ raiz), devolutiva da Quality de 15/12 (topico 2)
  const [porEmp, setPorEmp] = useState(false);
  const ordEmp = useOrdena(p?.por_empresa || [], { d1_30: x => x.aging.d1_30, d31_60: x => x.aging.d31_60, d61_90: x => x.aging.d61_90, d90p: x => x.aging.d90p });
  const ordTop = useOrdena(p?.top_credores);

  useEffect(() => {
    setBusy(true); setErro('');
    api.pagPainel(filtro.qs).then(setP).catch(e => setErro(e.message || 'Erro ao carregar o painel')).finally(() => setBusy(false));
  }, [filtro.qs]);

  const avMax = useMemo(() => p?.aging_avencer ? Math.max(1, ...Object.values(p.aging_avencer)) : 1, [p]);
  const agMax = useMemo(() => p ? Math.max(1, p.aging.d1_30, p.aging.d31_60, p.aging.d61_90, p.aging.d91_180, p.aging.d180p) : 1, [p]);
  const semMax = useMemo(() => p ? Math.max(1, ...p.forecast.semanas.map(s => s.vl)) : 1, [p]);
  const mesMax = useMemo(() => p ? Math.max(1, ...p.pagamentos_mes.map(m => m.vl)) : 1, [p]);

  const barra = <FiltroBI filtro={filtro} nota="Saldos: títulos em aberto hoje (com período, só os que vencem/foram emitidos no intervalo). Pagamentos: data do pagamento (sem período, 12 meses). A evolução diária vem da fotografia e não muda com Geral/PRO/Fiscal, empresa nem período." />;
  if (busy && !p) return <div className="p-6 space-y-4 max-w-6xl mx-auto">{barra}<div className="text-gray-400 text-sm">Carregando painel executivo...</div></div>;
  if (erro) return <div className="p-6 space-y-4 max-w-6xl mx-auto">{barra}<div className="bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div></div>;
  if (!p) return null;

  const k = p.kpi, cx = p.caixa;
  const totClasse = Object.values(p.por_classe).reduce((s, x) => s + x.qt, 0) || 1;
  const gapOk = cx.gap_30 >= 0;

  return (
    <div className="p-6 space-y-6 max-w-6xl mx-auto">
      <div className="flex items-start justify-between">
       <div>
        <h1 className="text-xl font-bold text-prim-400 flex items-center gap-2">
          <Activity size={20} /> Inteligência de Pagamentos · Painel Executivo
        </h1>
        <p className="text-sm text-gray-400">
          Contas a pagar <b>real</b>: fornecedores com título reconhecido, ao vivo. Folha de pagamento e previsões de pedido de compra (PREVPDC)
          não entram. <b>Fiscal</b> = título de nota de entrada no Mega (NF-e, CT-e, NFS-e); <b>PRO</b> = recibo, despesa sem nota, adiantamento, guia.
          Vencimento em fim de semana ou feriado conta a partir do próximo dia útil.
        </p>
       </div>
       <button className="btn-ghost" onClick={() => nav('/pagamentos/ajuda')} title="Como funciona o score de fornecedor">? Ajuda</button>
      </div>

      {barra}
      {busy && <div className="text-xs text-gray-500">Atualizando…</div>}
      <ResumoExecutivo paragrafos={p.resumo} />

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <Kpi icon={<Wallet size={15} />} label="Compromisso da semana" value={fmtK(k.vl_semana)}
             sub={`${fmt(k.vl_vencido)} vencido + ${fmt(k.av7)} em 7 dias`} color="rose" onClick={() => abre('semana')} />
        <Kpi icon={<AlertTriangle size={15} />} label="Vencido real" value={`${k.pct_vencido}%`}
             sub={`${fmt(k.vl_vencido)} de ${fmt(k.vl_total)}`} color="rose" onClick={() => abre('vencido')} />
        <Kpi icon={<CalendarClock size={15} />} label="A vencer 30 dias" value={fmtK(k.av30)}
             sub={`total a vencer ${fmtK(k.vl_avencer)} · ${fmtK(k.av60)} em 31–60 · ${fmtK(k.av90)} em 61–90`} color="prim" onClick={() => abre('av30')} />
        <Kpi icon={<Users size={15} />} label="Fornecedores" value={fmtN(k.qt_fornecedores)}
             sub={`${fmtN(k.qt_com_vencido)} com vencido · ${fmtN(k.qt_prorrogados)} títulos prorrogados`} color="acc" onClick={() => nav(`/pagamentos/carteira${filtro.qs ? '?' + filtro.qs : ''}`)} />
        <Kpi icon={<Clock size={15} />} label={filtro.f.de || filtro.f.ate ? 'Pago no prazo (período)' : 'Pago no prazo (12 m)'} value={`${k.pct_prazo_12m}%`}
             sub={`${fmtK(k.pago_12m)} pagos · atraso médio ${fmtN(k.atraso_medio_12m)}d`} color={k.pct_prazo_12m >= 85 ? 'prim' : 'rose'}
             onClick={() => abre('mes', p.pagamentos_mes[p.pagamentos_mes.length - 1]?.mes)} />
        <Kpi icon={<Gauge size={15} />} label="Score médio" value={fmtN(k.score_medio)}
             sub="0–1000 · maior = mais atenção · A ≥ 450" color="acc" onClick={() => nav('/pagamentos/ajuda')} />
      </div>

      {/* [11/12/2026] Fiscal x PRO (resposta da Quality: PRO = recibo, Fiscal = com documento na SEFAZ) + nao reconhecidos + grupo
          [29/12/2026] + impostos e encargos (fora da visao de fornecedores, como a folha; devolutiva de 15/12) */}
      <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-5">
        <div className="card p-4 border-l-4 border-indigo-500">
          <div className="text-sm font-semibold text-indigo-300 mb-2">Fiscal × PRO (real em aberto)</div>
          <div className="grid grid-cols-2 gap-2">
            <div className="bg-ink-900 rounded p-2 cursor-pointer hover:bg-ink-700/60" onClick={() => abre('fiscal')} title="ver os títulos com nota">
              <div className="text-[11px] text-gray-500">Fiscal (com nota)</div><div className="text-lg font-bold font-mono text-sky-200">{fmtK(p.fiscal.fiscal.vl)}</div>
              <div className="text-[11px] text-gray-400 hover:underline" onClick={e => { e.stopPropagation(); abre('fiscal_venc'); }}>{fmtK(p.fiscal.fiscal.venc)} vencido</div></div>
            <div className="bg-ink-900 rounded p-2 cursor-pointer hover:bg-ink-700/60" onClick={() => abre('pro')} title="ver os títulos sem nota">
              <div className="text-[11px] text-gray-500">PRO (recibo / sem nota)</div><div className="text-lg font-bold font-mono text-gray-200">{fmtK(p.fiscal.pro.vl)}</div>
              <div className="text-[11px] text-gray-400 hover:underline" onClick={e => { e.stopPropagation(); abre('pro_venc'); }}>{fmtK(p.fiscal.pro.venc)} vencido</div></div>
          </div>
        </div>
        <div className="card p-4 border-l-4 border-amber-500 cursor-pointer hover:bg-ink-700/40" onClick={() => abre('nr')} title="ver os títulos">
          <div className="text-sm font-semibold text-amber-300 mb-1">Títulos não reconhecidos (fora do real)</div>
          <div className="text-2xl font-bold font-mono text-amber-200">{fmt(k.vl_nr)}</div>
          <div className="text-xs text-gray-400 mt-1">{fmtN(k.qt_nr)} título(s) sem reconhecimento no Mega; {fmt(k.venc_nr)} já vencidos.</div>
        </div>
        <div className="card p-4 border-l-4 border-sky-500 cursor-pointer hover:bg-ink-700/40" onClick={() => abre('grupo')} title="ver os títulos">
          <div className="text-sm font-semibold text-sky-300 mb-1">Empresas do grupo {p.grupo.incluido ? '(incluídas nos números)' : '(fora dos números)'}</div>
          <div className="text-2xl font-bold font-mono text-sky-200">{fmt(p.grupo.vl_total)}</div>
          <div className="text-xs text-gray-400 mt-1">
            {fmtN(p.grupo.qt)} empresa(s) da lista interna · {fmt(p.grupo.vl_vencido)} vencido · {fmt(p.grupo.vl_nr)} não reconhecido.
            {!p.grupo.incluido && ' Marque "considerar empresas do grupo" para somar.'}
          </div>
        </div>
        {p.fisco && (
          <div className="card p-4 border-l-4 border-stone-500 cursor-pointer hover:bg-ink-700/40" onClick={() => abre('fisco')} title="ver os títulos de impostos, guias e encargos">
            <div className="text-sm font-semibold text-stone-300 mb-1">Impostos e encargos {p.fisco.incluido ? '(incluídos nos números)' : '(fora dos números)'}</div>
            <div className="text-2xl font-bold font-mono text-stone-200">{fmt(p.fisco.vl_total)}</div>
            <div className="text-xs text-gray-400 mt-1">
              {fmtN(p.fisco.qt_agentes)} órgão(s) e conta(s) de tributo · {fmtN(p.fisco.qt)} título(s) · <span className="hover:underline" onClick={e => { e.stopPropagation(); abre('fisco_venc'); }}>{fmt(p.fisco.vl_vencido)} vencido</span>.
              {!p.fisco.incluido && ' Não são fornecedores; marque "considerar impostos e encargos" para somar.'}
            </div>
          </div>
        )}
      </div>

      {/* Gap de caixa */}
      <div className="card p-4">
        <div className="text-sm font-semibold text-prim-400 mb-3 flex items-center gap-1.5">
          <Scale size={16} /> Caixa dos próximos 30 dias
          <span className="ml-auto text-xs text-gray-500">recebimento = contas a receber de clientes externos (módulo de crédito)</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-center">
          {[['Desembolso 7 dias', cx.desembolso_7, 'text-rose-300', 'desembolso7'], ['Recebimento 7 dias', cx.recebimento_7, 'text-emerald-300', 'recebimento7'],
            ['Desembolso 30 dias', cx.desembolso_30, 'text-rose-300', 'desembolso30'], ['Recebimento 30 dias', cx.recebimento_30, 'text-emerald-300', 'recebimento30']].map(([l, v, c, tp]) => (
            <div key={l} className="bg-ink-900 rounded p-3 cursor-pointer hover:bg-ink-700/60" onClick={() => abre(tp)} title="ver os títulos">
              <div className="text-xs text-gray-500">{l}</div>
              <div className={`text-lg font-bold font-mono mt-1 ${c}`}>{fmt(v)}</div>
            </div>
          ))}
        </div>
        <div className={`mt-3 rounded p-3 text-sm ${gapOk ? 'bg-emerald-900/30 text-emerald-200' : 'bg-rose-900/40 text-rose-200'}`}>
          {gapOk ? 'Recebimento previsto cobre o desembolso dos 30 dias com folga de ' : 'Desembolso dos 30 dias supera o recebimento previsto em '}
          <b>{fmt(Math.abs(cx.gap_30))}</b>. Desembolso = vencido real + a vencer no período.
        </div>
      </div>

      {/* Aging + Classes */}
      <div className="grid md:grid-cols-2 gap-5">
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-1">Aging do contas a pagar real</div>
          <div className="text-xs text-gray-500 mb-2">Vencido, por dias de atraso · total {fmt(k.vl_vencido)}</div>
          <div className="space-y-2">
            {[['1 a 30 dias', p.aging.d1_30, 'bg-amber-500', 'd1_30'], ['31 a 60 dias', p.aging.d31_60, 'bg-orange-500', 'd31_60'],
              ['61 a 90 dias', p.aging.d61_90, 'bg-rose-500', 'd61_90'], ['91 a 180 dias', p.aging.d91_180, 'bg-rose-600', 'd91_180'],
              ['mais de 180 dias', p.aging.d180p, 'bg-rose-800', 'd180p']].map(([l, v, bg, tp]) => (
              <div key={l} className="cursor-pointer hover:bg-ink-700/40 rounded px-1" onClick={() => abre(tp)} title="ver os títulos">
                <div className="flex justify-between text-xs text-gray-400"><span>{l}</span><span className="font-mono text-gray-300">{fmt(v)}</span></div>
                <div className="h-2.5 bg-ink-700 rounded overflow-hidden mt-0.5"><div className={`h-full ${bg}`} style={{ width: `${(v / agMax) * 100}%` }} /></div>
              </div>
            ))}
          </div>
          {/* [11/12/2026] a vencer: o aging mostrava so o vencido e "nao batia" com a tendencia (devolutiva Quality) */}
          <div className="text-xs text-gray-500 mt-4 mb-2">A vencer, por dias até o vencimento · total {fmt(k.vl_avencer)}</div>
          <div className="space-y-2">
            {[['até 30 dias', p.aging_avencer?.d0_30, 'bg-emerald-500', 'av30'], ['31 a 60 dias', p.aging_avencer?.d31_60, 'bg-emerald-600', 'av60'],
              ['61 a 90 dias', p.aging_avencer?.d61_90, 'bg-teal-600', 'av90'], ['mais de 90 dias', p.aging_avencer?.d90p, 'bg-teal-700', 'av90p']].map(([l, v, bg, tp]) => (
              <div key={l} className="cursor-pointer hover:bg-ink-700/40 rounded px-1" onClick={() => abre(tp)} title="ver os títulos">
                <div className="flex justify-between text-xs text-gray-400"><span>{l}</span><span className="font-mono text-gray-300">{fmt(v)}</span></div>
                <div className="h-2.5 bg-ink-700 rounded overflow-hidden mt-0.5"><div className={`h-full ${bg}`} style={{ width: `${((v || 0) / avMax) * 100}%` }} /></div>
              </div>
            ))}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-3">Distribuição por classe de fornecedor</div>
          <div className="flex h-6 rounded overflow-hidden mb-3">
            {['A','B','C','D','E'].map(c => {
              const qt = p.por_classe[c]?.qt || 0, w = qt / totClasse * 100;
              if (!w) return null;
              const bg = { A:'bg-emerald-500', B:'bg-sky-500', C:'bg-amber-500', D:'bg-orange-500', E:'bg-rose-500' }[c];
              return <div key={c} className={bg} style={{ width: `${w}%` }} title={`${c}: ${qt}`} />;
            })}
          </div>
          <div className="space-y-1">
            {['A','B','C','D','E'].map(c => (
              <div key={c} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-ink-700/40 rounded px-1" onClick={() => nav(`/pagamentos/carteira?classe=${c}${filtro.qs ? '&' + filtro.qs : ''}`)} title="ver os fornecedores da classe">
                <span className={`w-6 text-center rounded font-bold ${CLASSE_COR[c] || 'bg-ink-700 text-gray-400'}`}>{c}</span>
                <span className="text-gray-300">{fmtN(p.por_classe[c]?.qt || 0)} fornecedor(es)</span>
                <span className="text-gray-500 ml-auto font-mono">{fmt(p.por_classe[c]?.vl_vencido || 0)} vencido</span>
              </div>
            ))}
          </div>
          <div className="text-[11px] text-gray-500 mt-2">A = estratégico (não pode atrasar) · E = pouca dependência. Cinco fatores: dependência (compras e alternativas), exposição, comportamento da Quality, condições comerciais e cadastro.</div>
        </div>
      </div>

      {/* Evolucao */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-2">
          <div className="text-sm font-semibold text-prim-400">Evolução do contas a pagar real <span className="text-[11px] text-gray-500 font-normal">(fotografia diária: sem folha{p.grupo.incluido ? ', com grupo' : ''}; não segue Geral/PRO/Fiscal, empresa nem período)</span></div>
          <div className="text-xs text-gray-500">{p.evolucao.length} dia(s) de histórico</div>
        </div>
        <div className="grid md:grid-cols-2 gap-4">
          <div><div className="text-xs text-gray-400 mb-0.5">Saldo vencido (R$)</div><Spark valores={p.evolucao.map(e => e.vl_vencido)} cor="#f43f5e" /></div>
          <div><div className="text-xs text-gray-400 mb-0.5">% vencido</div><Spark valores={p.evolucao.map(e => e.pct_vencido)} cor="#f59e0b" /></div>
        </div>
      </div>

      {/* Desembolso por semana + pagamentos por mes */}
      <div className="grid md:grid-cols-2 gap-5">
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-3 flex items-center gap-1.5"><CalendarClock size={16} /> Desembolso previsto por semana (a vencer, real)</div>
          <div className="space-y-1.5">
            {p.forecast.semanas.map(s => (
              <div key={s.semana} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-ink-700/40 rounded px-1" onClick={() => abre('semana_n', s.semana)} title="ver os títulos">
                <span className="w-16 text-gray-400">semana {s.semana}</span>
                <div className="flex-1 h-2.5 bg-ink-700 rounded overflow-hidden"><div className="h-full bg-prim-500" style={{ width: `${(s.vl / semMax) * 100}%` }} /></div>
                <span className="font-mono text-gray-300 w-28 text-right">{fmt(s.vl)}</span>
                <span className="text-gray-600 w-10 text-right">{s.qt}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-3">Pagamentos realizados por mês ({filtro.f.de || filtro.f.ate ? 'período' : '12 meses'})</div>
          <div className="space-y-1.5">
            {p.pagamentos_mes.map(m => (
              <div key={m.mes} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-ink-700/40 rounded px-1" onClick={() => abre('mes', m.mes)} title="ver os pagamentos">
                <span className="w-12 text-gray-400">{MES(m.mes)}</span>
                <div className="flex-1 h-2.5 bg-ink-700 rounded overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${(m.vl / mesMax) * 100}%` }} /></div>
                <span className="font-mono text-gray-300 w-28 text-right">{fmt(m.vl)}</span>
                <span className="text-gray-600 w-12 text-right">{fmtN(m.qt)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Por filial */}
      <div className="card overflow-hidden">
        <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 text-sm font-semibold flex items-center gap-1.5">
          <Building2 size={16} className="text-prim-400" /> Análise por {porEmp ? 'empresa' : 'filial'} (terceiros)
          <div className="flex gap-1 ml-3" title="Por empresa = filiais do mesmo CNPJ raiz somadas (Quality, Freedom, PRO Freedom…). Por filial = cada unidade separada.">
            {[[false, 'por filial'], [true, 'por empresa']].map(([v, l]) => <button key={l} className={btnSeg(porEmp === v)} onClick={() => setPorEmp(v)}>{l}</button>)}
          </div>
          <span className="ml-auto text-xs text-gray-400">{porEmp ? `${(p.por_empresa || []).length} empresa(s)` : `${p.por_filial.length} filial(is)`}</span>
        </div>
        <div className="overflow-auto max-h-[50vh]">
          <table className="w-full text-sm">
            <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0">
              <tr>
                {(porEmp ? ordEmp : ordFil).th(porEmp ? 'Empresa' : 'Filial', porEmp ? 'empresa_nome' : 'fil_id', 'text-left p-2 pl-4')}{(porEmp ? ordEmp : ordFil).th('Fornec.', 'qt_fornecedores', 'text-right p-2')}
                {(porEmp ? ordEmp : ordFil).th('Real em aberto', 'vl_total', 'text-right p-2')}{(porEmp ? ordEmp : ordFil).th('A vencer', 'vl_avencer', 'text-right p-2')}{(porEmp ? ordEmp : ordFil).th('Vencido', 'vl_vencido', 'text-right p-2')}
                {(porEmp ? ordEmp : ordFil).th('% vencido', 'pct_vencido', 'text-center p-2 w-[160px]')}
                {(porEmp ? ordEmp : ordFil).th('1-30', 'd1_30', 'text-right p-2', 'vencido há 1 a 30 dias')}{(porEmp ? ordEmp : ordFil).th('31-60', 'd31_60', 'text-right p-2')}{(porEmp ? ordEmp : ordFil).th('61-90', 'd61_90', 'text-right p-2')}{(porEmp ? ordEmp : ordFil).th('90+', 'd90p', 'text-right p-2')}
                {(porEmp ? ordEmp : ordFil).th('Não reconh.', 'vl_nr', 'text-right p-2 pr-4')}
              </tr>
            </thead>
            <tbody>
              {(porEmp ? ordEmp : ordFil).ordenadas.map(f => { const chave = porEmp ? f.filiais.join(',') : f.fil_id, tipo = porEmp ? 'filiais' : 'filial'; return (
                <tr key={porEmp ? f.empresa_id : f.fil_id} className="border-t border-ink-700 hover:bg-ink-800/40 cursor-pointer" onClick={() => abre(tipo, chave)} title={porEmp ? `ver os títulos das filiais ${f.filiais.join(', ')}` : 'ver os títulos da filial'}>
                  <td className="p-2 pl-4">
                    {porEmp
                      ? <><div className="text-gray-200 truncate max-w-[280px]" title={f.empresa_nome}>{f.empresa_nome}</div><div className="text-[10px] text-gray-500 font-mono">{f.qt_filiais} filial(is): {f.filiais.join(', ')}</div></>
                      : <><span className="font-mono text-gray-200">{f.fil_id}</span>{f.nome && <div className="text-[10px] text-gray-500 truncate max-w-[280px]" title={f.empresa_nome && f.empresa_nome !== f.nome ? `${f.nome} · ${f.empresa_nome}` : f.nome}>{f.nome}</div>}</>}
                  </td>
                  <td className="p-2 text-right font-mono text-gray-300">{fmtN(f.qt_fornecedores)}</td>
                  <td className="p-2 text-right font-mono text-gray-400">{fmt(f.vl_total)}</td>
                  <td className="p-2 text-right font-mono text-emerald-300/80">{fmt(f.vl_avencer)}</td>
                  <td className="p-2 text-right font-mono text-rose-300 font-semibold hover:underline" onClick={e => { e.stopPropagation(); abre(`${tipo}_vencido`, chave); }}>{fmt(f.vl_vencido)}</td>
                  <td className="p-2">
                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-2 bg-ink-700 rounded overflow-hidden">
                        <div className={`h-full ${f.pct_vencido >= 50 ? 'bg-rose-500' : f.pct_vencido >= 20 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${Math.min(100, f.pct_vencido)}%` }} />
                      </div>
                      <span className="text-xs font-mono text-gray-300 w-11 text-right">{f.pct_vencido}%</span>
                    </div>
                  </td>
                  <td className="p-2 text-right font-mono text-xs text-amber-300">{f.aging.d1_30 ? fmtK(f.aging.d1_30) : '—'}</td>
                  <td className="p-2 text-right font-mono text-xs text-amber-400">{f.aging.d31_60 ? fmtK(f.aging.d31_60) : '—'}</td>
                  <td className="p-2 text-right font-mono text-xs text-orange-400">{f.aging.d61_90 ? fmtK(f.aging.d61_90) : '—'}</td>
                  <td className="p-2 text-right font-mono text-xs text-rose-400 font-bold">{f.aging.d90p ? fmtK(f.aging.d90p) : '—'}</td>
                  <td className="p-2 pr-4 text-right font-mono text-xs text-amber-300 hover:underline" onClick={e => { e.stopPropagation(); abre(`${tipo}_nr`, chave); }}>{f.vl_nr ? fmtK(f.vl_nr) : '—'}</td>
                </tr>); })}
              {(porEmp ? ordEmp : ordFil).ordenadas.length === 0 && <tr><td colSpan={11} className="p-6 text-center text-gray-500">Sem dados por {porEmp ? 'empresa' : 'filial'}.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {/* Top credores */}
      <div className="card overflow-hidden">
        <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 text-sm font-semibold flex items-center gap-1.5">
          <ListChecks size={16} className="text-prim-400" /> Top 10 credores (vencido real)
        </div>
        <table className="w-full text-sm">
          <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs"><tr>
            <th className="text-left p-2 pl-4">#</th>{ordTop.th('Fornecedor', 'fornecedor', 'text-left p-2')}{ordTop.th('Classe · score', 'score', 'text-center p-2')}
            {ordTop.th('Maior atraso', 'maior_atraso', 'text-right p-2', 'dias do título vencido mais antigo')}
            {ordTop.th('A vencer em 30 dias', 'av30', 'text-right p-2', 'quanto vence nos próximos 30 dias (ainda não venceu)')}
            {ordTop.th('Vencido', 'vl_vencido', 'text-right p-2 pr-4')}</tr></thead>
          <tbody>
            {ordTop.ordenadas.map((d, i) => (
              <tr key={d.agn_id} className="border-t border-ink-700 hover:bg-ink-800/40 cursor-pointer" onClick={() => nav(`/pagamentos/fornecedor/${d.agn_id}`)}>
                <td className="p-2 pl-4 text-gray-600 font-mono w-8">{i + 1}</td>
                <td className="p-2"><div className="text-gray-200">{d.fornecedor}</div><div className="text-xs text-gray-500 font-mono">cód. {d.agn_id}</div></td>
                <td className="p-2 text-center"><span className={`px-1.5 py-0.5 rounded text-xs font-bold ${CLASSE_COR[d.classe] || 'bg-ink-700 text-gray-400'}`}>{d.classe || '—'} {d.score ?? ''}</span></td>
                <td className="p-2 text-right font-mono text-gray-400 text-xs">{fmtN(d.maior_atraso)} dias</td>
                <td className="p-2 text-right font-mono text-gray-400 text-xs">{fmt(d.av30)}</td>
                <td className="p-2 pr-4 text-right font-mono text-rose-300 font-semibold">{fmt(d.vl_vencido)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {modal && <ModalAnalitico tipo={modal.tipo} chave={modal.chave} qs={filtro.qs} onClose={() => setModal(null)} />}
    </div>
  );
}

function Kpi({ icon, label, value, sub, color = 'prim', onClick }) {
  const map = { prim: { border: 'border-prim-500', text: 'text-prim-400' }, acc: { border: 'border-acc-500', text: 'text-acc-500' }, rose: { border: 'border-rose-500', text: 'text-rose-400' } };
  const c = map[color] || map.prim;
  return (
    <div className={`kpi border-l-4 ${c.border} ${onClick ? 'cursor-pointer hover:bg-ink-700/40' : ''}`} onClick={onClick} title={onClick ? 'clique para ver o detalhe' : undefined}>
      <div className="kpi-label flex items-center gap-1 text-xs">{icon} {label}</div>
      <div className={`kpi-value ${c.text}`}>{value}</div>
      {sub && <div className="text-[11px] text-gray-500 mt-0.5">{sub}</div>}
    </div>
  );
}
