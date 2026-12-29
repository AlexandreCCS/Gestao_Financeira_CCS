// [29/12/2026 macbook] BI FECHAMENTO > FATURAMENTO DIARIO (devolutiva da Quality "BI Financeiro - C Pagar e Orcamento", topico 4 de 15/12):
// "faturamento diario (totalizado e as notas) e as cargas que sairam, com valor de frete, impostos gerados, despesas".
// Duas visoes do desenho da Quality: DETALHADO (Data | NF | Pedido | Cliente | Valor | Impostos) e POR CARGA (Data | Carga | Valor | Frete |
// Impostos do frete | Descarrego...). Fontes e regras em api/src/routes/biFechamento.js (rota /bi/fatdiario).
import React, { useEffect, useMemo, useState } from 'react';
import { Truck, FileText, FileSpreadsheet, RefreshCw, Search, X, CalendarDays, Wallet } from 'lucide-react';
import * as XLSX from 'xlsx';
import { api } from '../../api/client';
import { SeletorFiliais, rotuloFiliais, useFiliais, btnSeg } from '../pagamentos/FiltroBI.jsx';
import { ResumoExecutivo } from '../pagamentos/ModalAnalitico.jsx';
import { useFiltroColunas } from '../cheques/filtroColunas.jsx';   // [29/12/2026] filtro por coluna + ordenacao (mesmo da tela de Cheques)
import { filtraBusca } from '../../utils/busca.js';

const fmt = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtV = v => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtK = v => { const n = Number(v || 0); const a = Math.abs(n); return a >= 1e6 ? `${(n / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} mi` : a >= 1e3 ? `${(n / 1e3).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : fmt(n); };
const fmtN = v => Number(v || 0).toLocaleString('pt-BR');
const dBR = d => (d ? d.split('-').reverse().join('/') : '—');
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const DIAS_SEM = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const diaSem = d => { const [a, m, dd] = d.split('-').map(Number); return DIAS_SEM[new Date(a, m - 1, dd).getDay()]; };
const FRT = { EFETIVADO: 'efetivado', APROVADO: 'aprovado', AGUARDANDO_APROVACAO: 'aguardando aprovação', INCOMPLETO: 'incompleto', NAO_APLICA: 'sem frete (cliente retira)', SEM_FRETE: 'encerrou sem frete', REPROVADO: 'reprovado', CANCELADA: 'cancelada' };

export default function FaturamentoDiario() {
  const hoje = new Date(); const d7 = new Date(hoje); d7.setDate(d7.getDate() - 6);
  const [ini, setIni] = useState(iso(d7));
  const [fim, setFim] = useState(iso(hoje));
  const [fil, setFil] = useState([]);
  const [aba, setAba] = useState('notas');
  const [busca, setBusca] = useState('');
  const [r, setR] = useState(null); const [busy, setBusy] = useState(false); const [erro, setErro] = useState('');
  const [cargaAberta, setCargaAberta] = useState(null);
  const filiais = useFiliais();

  const qs = useMemo(() => { const p = new URLSearchParams({ ini, fim }); if (fil.length) p.set('fil', fil.join(',')); return p.toString(); }, [ini, fim, fil]);
  function carregar() {
    if (!ini || !fim) return;
    setBusy(true); setErro('');
    api.biFatDiario(qs).then(setR).catch(e => { setErro(e.message || 'Erro ao carregar'); setR(null); }).finally(() => setBusy(false));
  }
  useEffect(() => { carregar(); }, [qs]);   // eslint-disable-line react-hooks/exhaustive-deps
  const atalho = (de, ate) => { setIni(iso(de)); setFim(iso(ate)); };

  const notasF = useMemo(() => (r ? filtraBusca(r.notas, busca, ['nf', 'pedido', 'cliente', 'cli_id', 'fil_id', 'romaneio', 'uf', 'municipio']) : []), [r, busca]);
  const cargasF = useMemo(() => (r ? filtraBusca(r.cargas, busca, ['rom', 'descricao', 'motorista', 'placa', 'transportadora', 'fil_id', 'tipo']) : []), [r, busca]);
  const solF = useMemo(() => (r ? filtraBusca(r.solfins || [], busca, ['id', 'favorecido', 'classe_descr', 'classe', 'doc_interno', 'justificativa', 'fil_id', 'solicitante', 'status_descr']) : []), [r, busca]);
  // [29/12/2026] Devolutiva da Quality: "nas grids dos BI's do faturamento quero poder filtrar pela grid". Linha de filtros sob o cabecalho;
  // cada campo filtra a sua coluna no que ja esta carregado (sem ir ao banco); o Excel sai com o que ficou filtrado. ord = valor para ordenar.
  const ordD = useFiltroColunas(r?.dias || [], [
    { k: 'data', txt: d => `${dBR(d.data)} ${diaSem(d.data)}`, ord: d => d.data }, { k: 'notas', txt: d => String(d.notas ?? ''), ord: d => d.notas }, { k: 'vl_total', txt: d => fmtV(d.vl_total), ord: d => d.vl_total }, { k: 'impostos', txt: d => fmtV(d.impostos), ord: d => d.impostos },
    { k: 'cargas', txt: d => String(d.cargas ?? ''), ord: d => d.cargas }, { k: 'vl_carga', txt: d => fmtV(d.vl_carga), ord: d => d.vl_carga }, { k: 'frete', txt: d => fmtV(d.frete), ord: d => d.frete }, { k: 'vale', txt: d => fmtV(d.vale), ord: d => d.vale }, { k: 'liquido', txt: d => fmtV(d.liquido), ord: d => d.liquido },
    { k: 'despesas', txt: d => fmtV(d.despesas), ord: d => d.despesas }, { k: 'icms_frete', txt: d => fmtV(d.icms_frete), ord: d => d.icms_frete }, { k: 'custo_total', txt: d => fmtV(d.custo_total), ord: d => d.custo_total }, { k: 'solfin', txt: d => fmtV(d.solfin), ord: d => d.solfin }]);
  const ordN = useFiltroColunas(notasF, [
    { k: 'data', txt: n => dBR(n.data), ord: n => n.data }, { k: 'fil_id', txt: n => String(n.fil_id ?? ''), ord: n => n.fil_id }, { k: 'nf', txt: n => `${n.nf}/${n.serie}`, ord: n => n.nf }, { k: 'pedido', txt: n => n.pedido || '' }, { k: 'cliente', txt: n => `${n.cliente} ${n.cli_id} ${n.municipio || ''}` }, { k: 'uf', txt: n => n.uf || '' },
    { k: 'vl_merc', txt: n => fmtV(n.vl_merc), ord: n => n.vl_merc }, { k: 'vl_total', txt: n => fmtV(n.vl_total), ord: n => n.vl_total }, { k: 'icms', txt: n => fmtV(n.icms), ord: n => n.icms }, { k: 'st', txt: n => fmtV(n.st), ord: n => n.st }, { k: 'ipi', txt: n => fmtV(n.ipi), ord: n => n.ipi }, { k: 'impostos', txt: n => fmtV(n.impostos), ord: n => n.impostos },
    { k: 'romaneio', txt: n => String(n.romaneio ?? ''), ord: n => n.romaneio }, { k: 'sit_nfe', txt: n => n.sit_nfe || '' }]);
  const ordC = useFiltroColunas(cargasF, [
    { k: 'data', txt: c => dBR(c.data), ord: c => c.data }, { k: 'rom', txt: c => String(c.rom ?? ''), ord: c => c.rom }, { k: 'fil_id', txt: c => String(c.fil_id ?? ''), ord: c => c.fil_id }, { k: 'descricao', txt: c => `${c.descricao || ''} ${c.situacao || ''} ${c.mdfe || ''}` },
    { k: 'motorista', txt: c => `${c.motorista || ''} ${c.placa || ''} ${c.tipo || ''} ${c.pagador || ''} ${c.transportadora || ''}` }, { k: 'clientes', txt: c => String(c.clientes ?? ''), ord: c => c.clientes }, { k: 'qt_notas', txt: c => String(c.qt_notas ?? ''), ord: c => c.qt_notas }, { k: 'vl_total', txt: c => fmtV(c.vl_total), ord: c => c.vl_total },
    { k: 'frete', txt: c => fmtV(c.frete), ord: c => c.frete }, { k: 'vale', txt: c => fmtV(c.vale), ord: c => c.vale }, { k: 'liquido', txt: c => fmtV(c.liquido), ord: c => c.liquido }, { k: 'frt_status', txt: c => `${FRT[c.frt_status] || c.frt_status || (c.frete_lancado ? 'lançado' : '')} ${c.tit_status || ''}` },
    { k: 'descarga', txt: c => fmtV(c.descarga), ord: c => c.descarga }, { k: 'diaria', txt: c => fmtV(c.diaria), ord: c => c.diaria }, { k: 'pedagio', txt: c => fmtV(c.pedagio), ord: c => c.pedagio }, { k: 'solfin', txt: c => fmtV(c.solfin), ord: c => c.solfin }, { k: 'icms_frete', txt: c => fmtV(c.icms_frete), ord: c => c.icms_frete }, { k: 'custo_total', txt: c => fmtV(c.custo_total), ord: c => c.custo_total }]);
  const ordS = useFiltroColunas(solF, [
    { k: 'data', txt: s => dBR(s.data), ord: s => s.data }, { k: 'id', txt: s => String(s.id ?? ''), ord: s => s.id }, { k: 'fil_id', txt: s => String(s.fil_id ?? ''), ord: s => s.fil_id }, { k: 'classe_descr', txt: s => `${s.classe} ${s.classe_descr}` }, { k: 'favorecido', txt: s => s.favorecido || '' },
    { k: 'valor', txt: s => fmtV(s.valor), ord: s => s.valor }, { k: 'status_descr', txt: s => s.status_descr || '' }, { k: 'modalidade', txt: s => s.modalidade || '' }, { k: 'romaneio', txt: s => String(s.romaneio ?? ''), ord: s => s.romaneio }, { k: 'doc_interno', txt: s => s.doc_interno || '' }, { k: 'solicitante', txt: s => s.solicitante || '' }, { k: 'justificativa', txt: s => s.justificativa || '' }]);
  const t = r?.totais;

  function exportXlsx() {
    const wb = XLSX.utils.book_new();
    if (r) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(ordD.filtradas.map(d => ({ Data: dBR(d.data), Dia: diaSem(d.data), Notas: d.notas, 'Faturado (R$)': d.vl_total, 'Mercadoria (R$)': d.vl_merc, 'Impostos (R$)': d.impostos, ICMS: d.icms, ST: d.st, IPI: d.ipi,
        Cargas: d.cargas, 'Valor das cargas (R$)': d.vl_carga, 'Frete (R$)': d.frete, 'Vale-combustível': d.vale, 'Frete líquido': d.liquido, 'Despesas do romaneio': d.despesas, 'ICMS do frete (DAE)': d.icms_frete, 'Custo logístico': d.custo_total }))), 'Por dia');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(ordN.filtradas.map(n => ({ Data: dBR(n.data), Filial: n.fil_id, NF: n.nf, Série: n.serie, Pedido: n.pedido, 'Fonte do pedido': n.pedido_fonte || '', Cliente: n.cliente, 'Cód. cliente': n.cli_id, UF: n.uf, Município: n.municipio,
        'Mercadoria (R$)': n.vl_merc, 'Total da nota (R$)': n.vl_total, Desconto: n.desconto, 'Frete na nota': n.frete_nota, ICMS: n.icms, 'ICMS ST': n.st, IPI: n.ipi, PIS: n.pis, COFINS: n.cofins, 'FCP/DIFAL': n.fcp_difal, 'Impostos (R$)': n.impostos, 'ICMS do frete (DAE)': n.icms_frete,
        Carga: n.romaneio || '', 'Situação NF-e': n.sit_nfe || '', Ação: n.acao_descr, Chave: n.chave || '' }))), 'Detalhado');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(ordC.filtradas.map(c => ({ 'Data de saída': dBR(c.data), 'Data de expedição': dBR(c.dt_expedicao), Carga: c.rom, Filial: c.fil_id, Descrição: c.descricao, Situação: c.situacao, Clientes: c.clientes, Notas: c.qt_notas,
        'Valor da carga (R$)': c.vl_total, 'Valor das notas (R$)': c.vl_notas, 'Impostos das notas': c.imp_notas, 'Frete lançado': c.frete_lancado, 'Frete aprovado': c.frete_aprovado ?? '', 'Frete tabela': c.frete_tabela, 'Vale-combustível': c.vale, 'Frete líquido': c.liquido, 'Situação do frete': FRT[c.frt_status] || c.frt_status || '', 'Pago por': c.pagador, 'Título': c.tit_status || '',
        Descarrego: c.descarga, Diária: c.diaria, Pedágio: c.pedagio, Combustível: c.comb, Outros: c.outros, 'Despesas (R$)': c.despesas, 'ICMS do frete (DAE)': c.icms_frete, 'Guias DAE': c.qt_dae, 'Custo logístico (R$)': c.custo_total,
        'Solic. financeiras (R$)': c.solfin, Motorista: c.motorista, Placa: c.placa, Tipo: c.tipo, Transportadora: c.transportadora, Km: c.km, 'Peso (kg)': c.peso, 'MDF-e': c.mdfe }))), 'Por carga');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(ordS.filtradas.map(s => ({ 'Data de pagamento': dBR(s.data), Inclusão: dBR(s.inclusao), ID: s.id, Filial: s.fil_id, Classe: s.classe, 'Descrição da classe': s.classe_descr, 'Centro de custo': s.ccusto ?? '', Favorecido: s.favorecido,
        'Valor (R$)': s.valor, Vale: s.vale, Situação: s.status_descr, Tipo: s.modalidade, 'Documento interno': s.doc_interno, Carga: s.romaneio ?? '', 'Título': s.titulo ?? '', Forma: s.forma, Solicitante: s.solicitante, Justificativa: s.justificativa }))), 'Despesas SolFin');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Período', `${dBR(ini)} a ${dBR(fim)}`], ['Empresas', rotuloFiliais(fil, filiais)], ['Gerado em', new Date().toLocaleString('pt-BR')]]), 'Filtro');
    }
    XLSX.writeFile(wb, `faturamento-diario-${ini}-a-${fim}.xlsx`);
  }

  return (
    <div className="p-6 space-y-5 max-w-[1700px] mx-auto">
      <div>
        <h1 className="text-xl font-bold text-prim-400 flex items-center gap-2"><CalendarDays size={20} /> BI Fechamento · Faturamento diário</h1>
        <p className="text-sm text-gray-400">Notas que geram contas a receber, dia a dia, e as cargas que saíram no período com frete, impostos e despesas. Clique na carga para ver as notas dela.</p>
      </div>

      <div className="card p-3 flex flex-wrap items-center gap-3 text-xs">
        <div className="flex items-center gap-1.5 text-gray-400">Período
          <input type="date" className="bg-ink-800 text-gray-300 rounded px-1.5 py-0.5" value={ini} onChange={e => setIni(e.target.value)} /> a
          <input type="date" className="bg-ink-800 text-gray-300 rounded px-1.5 py-0.5" value={fim} onChange={e => setFim(e.target.value)} />
        </div>
        <div className="flex gap-1">
          <button className={btnSeg(false)} onClick={() => atalho(hoje, hoje)}>hoje</button>
          <button className={btnSeg(false)} onClick={() => { const d = new Date(hoje); d.setDate(d.getDate() - 1); atalho(d, d); }}>ontem</button>
          <button className={btnSeg(false)} onClick={() => atalho(d7, hoje)}>7 dias</button>
          <button className={btnSeg(false)} onClick={() => atalho(new Date(hoje.getFullYear(), hoje.getMonth(), 1), hoje)}>mês atual</button>
          <button className={btnSeg(false)} onClick={() => atalho(new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1), new Date(hoje.getFullYear(), hoje.getMonth(), 0))}>mês anterior</button>
        </div>
        <SeletorFiliais sel={fil} onChange={setFil} />
        <button className="btn-ghost" onClick={carregar} disabled={busy}><RefreshCw size={14} className={busy ? 'animate-spin' : ''} /> {busy ? 'carregando…' : 'atualizar'}</button>
        <button className="btn-ghost ml-auto" onClick={exportXlsx} disabled={!r}><FileSpreadsheet size={14} /> Excel (3 abas)</button>
      </div>

      {erro && <div className="bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div>}
      {!r && busy && <div className="text-gray-400 text-sm">Carregando faturamento...</div>}
      {r?.cortado && <div className="bg-amber-900/40 text-amber-200 text-xs rounded p-2">Lista cortada (muitas notas ou cargas no período): diminua o período ou escolha filiais.</div>}

      {r && t && (
        <>
          <ResumoExecutivo paragrafos={r.resumo} />
          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3">
            <Tot l="Notas" v={fmtN(t.notas)} sub={`${fmtN(t.notas_com_pedido)} com pedido`} />
            <Tot l="Faturado" v={fmtK(t.vl_total)} sub={`mercadoria ${fmtK(t.vl_merc)}`} cls="text-emerald-400" />
            <Tot l="Impostos das notas" v={fmtK(t.impostos)} sub={t.pct_impostos != null ? `${t.pct_impostos}% do faturado` : ''} cls="text-rose-300" />
            <Tot l="Cargas" v={fmtN(t.cargas)} sub={`${fmtN(t.cargas_com_frete)} com frete`} />
            <Tot l="Valor das cargas" v={fmtK(t.vl_carga)} sub={`${fmtN(t.notas_com_carga)} notas ligadas`} cls="text-sky-300" />
            <Tot l="Frete" v={fmtK(t.frete)} sub={`${t.pct_frete != null ? `${t.pct_frete}% da carga · ` : ''}líquido ${fmtK(t.liquido)}`} cls="text-amber-300" />
            <Tot l="ICMS do frete" v={fmtK(t.icms_frete)} sub={`${fmtN(t.qt_dae)} guias DAE-10`} cls="text-amber-300" />
            <Tot l="Despesas" v={fmtK(t.solfin)} sub={`${fmtN(t.solfin_qt)} solic. financeiras · ${fmtK(t.despesas)} ligadas às cargas`} cls="text-amber-300" />
          </div>

          <div className="card overflow-hidden">
            <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 text-sm font-semibold flex items-center gap-2"><CalendarDays size={16} className="text-prim-400" /> Totalizador por dia <span className="ml-auto text-xs text-gray-400 font-normal">{fmtN(r.dias.length)} dia(s) · valores em R$</span></div>
            <div className="overflow-auto max-h-[40vh]">
              <table className="w-full min-w-[1100px] text-xs whitespace-nowrap">
                <thead className="bg-ink-900 text-gray-400 uppercase text-[10px] sticky top-0 z-10"><tr>
                  {ordD.cab('Dia', 'data', 'text-left p-2 pl-3')}{ordD.cab('Notas', 'notas', 'text-right p-2')}{ordD.cab('Faturado', 'vl_total', 'text-right p-2')}{ordD.cab('Impostos', 'impostos', 'text-right p-2', 'ICMS + ST + IPI + PIS/COFINS + FCP/DIFAL destacados nas notas')}
                  {ordD.cab('Cargas', 'cargas', 'text-right p-2')}{ordD.cab('Valor das cargas', 'vl_carga', 'text-right p-2')}{ordD.cab('Frete', 'frete', 'text-right p-2')}{ordD.cab('Vale', 'vale', 'text-right p-2')}{ordD.cab('Frete líquido', 'liquido', 'text-right p-2')}
                  {ordD.cab('Desp. carga', 'despesas', 'text-right p-2', 'descarrego, diária, pedágio e outros do romaneio + solicitações financeiras com o número do romaneio')}{ordD.cab('ICMS frete', 'icms_frete', 'text-right p-2')}{ordD.cab('Custo logístico', 'custo_total', 'text-right p-2', 'frete + despesas da carga + ICMS do frete')}{ordD.cab('Solic. financ.', 'solfin', 'text-right p-2 pr-3', 'solicitações financeiras do portal pagas/aprovadas no dia (todas as classes)')}</tr>{ordD.linha()}</thead>
                <tbody>{ordD.filtradas.map(d => (
                  <tr key={d.data} className="border-t border-ink-700 hover:bg-ink-800/40">
                    <td className="p-2 pl-3 font-mono text-gray-200">{dBR(d.data)} <span className="text-gray-500">{diaSem(d.data)}</span></td><td className="p-2 text-right font-mono text-gray-300">{fmtN(d.notas)}</td>
                    <td className="p-2 text-right font-mono text-emerald-300">{fmtV(d.vl_total)}</td><td className="p-2 text-right font-mono text-rose-300">{fmtV(d.impostos)}</td>
                    <td className="p-2 text-right font-mono text-gray-300">{fmtN(d.cargas)}</td><td className="p-2 text-right font-mono text-sky-300">{fmtV(d.vl_carga)}</td>
                    <td className="p-2 text-right font-mono text-amber-300">{fmtV(d.frete)}</td><td className="p-2 text-right font-mono text-gray-400">{d.vale ? fmtV(d.vale) : '—'}</td><td className="p-2 text-right font-mono text-amber-200">{fmtV(d.liquido)}</td>
                    <td className="p-2 text-right font-mono text-gray-300">{d.despesas ? fmtV(d.despesas) : '—'}</td><td className="p-2 text-right font-mono text-gray-300">{d.icms_frete ? fmtV(d.icms_frete) : '—'}</td><td className="p-2 text-right font-mono text-gray-100 font-semibold">{fmtV(d.custo_total)}</td><td className="p-2 pr-3 text-right font-mono text-amber-300">{d.solfin ? fmtV(d.solfin) : '—'}</td>
                  </tr>))}
                  {!r.dias.length && <tr><td colSpan={13} className="p-6 text-center text-gray-500">Nada no período.</td></tr>}</tbody>
                <tfoot className="bg-ink-900 text-xs font-semibold sticky bottom-0"><tr className="border-t border-ink-600">
                  <td className="p-2 pl-3">TOTAL</td><td className="p-2 text-right font-mono">{fmtN(t.notas)}</td><td className="p-2 text-right font-mono text-emerald-300">{fmtV(t.vl_total)}</td><td className="p-2 text-right font-mono text-rose-300">{fmtV(t.impostos)}</td>
                  <td className="p-2 text-right font-mono">{fmtN(t.cargas)}</td><td className="p-2 text-right font-mono text-sky-300">{fmtV(t.vl_carga)}</td><td className="p-2 text-right font-mono text-amber-300">{fmtV(t.frete)}</td><td className="p-2 text-right font-mono">{fmtV(t.vale)}</td><td className="p-2 text-right font-mono text-amber-200">{fmtV(t.liquido)}</td>
                  <td className="p-2 text-right font-mono">{fmtV(t.despesas)}</td><td className="p-2 text-right font-mono">{fmtV(t.icms_frete)}</td><td className="p-2 text-right font-mono">{fmtV(t.custo_total)}</td><td className="p-2 pr-3 text-right font-mono text-amber-300">{fmtV(t.solfin)}</td></tr></tfoot>
              </table>
            </div>
          </div>
        </>
      )}

      <div className="card overflow-hidden">
        <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 flex flex-wrap gap-2 items-center">
          <div className="flex gap-1">
            <button className={btnSeg(aba === 'notas')} onClick={() => setAba('notas')}><FileText size={13} className="inline mr-1" />Detalhado (notas){r ? ` · ${fmtN(ordN.filtradas.length)}` : ''}</button>
            <button className={btnSeg(aba === 'cargas')} onClick={() => setAba('cargas')}><Truck size={13} className="inline mr-1" />Por carga{r ? ` · ${fmtN(ordC.filtradas.length)}` : ''}</button>
            <button className={btnSeg(aba === 'solfin')} onClick={() => setAba('solfin')}><Wallet size={13} className="inline mr-1" />Despesas (solic. financeiras){r ? ` · ${fmtN(ordS.filtradas.length)}` : ''}</button>
          </div>
          <span className="text-xs text-gray-400">{busy && 'carregando…'}</span>
          <div className="ml-auto flex items-center gap-2 bg-ink-800 px-2 rounded"><Search size={13} className="text-gray-500" /><input className="bg-transparent outline-none py-1 text-xs w-64" placeholder={aba === 'notas' ? 'NF, pedido, cliente, filial, carga, UF…' : aba === 'cargas' ? 'carga, rota, motorista, placa, transportadora…' : 'favorecido, classe, carga, justificativa…'} value={busca} onChange={e => setBusca(e.target.value)} /></div>
        </div>
        <div className="overflow-auto max-h-[65vh]">
          {aba === 'notas' && (
            <table className="w-full min-w-[1300px] text-xs whitespace-nowrap">
              <thead className="bg-ink-900 text-gray-400 uppercase text-[10px] sticky top-0 z-10"><tr>
                {ordN.cab('Data', 'data', 'text-left p-2 pl-3')}{ordN.cab('Fil.', 'fil_id', 'text-center p-2')}{ordN.cab('NF', 'nf', 'text-right p-2')}{ordN.cab('Pedido', 'pedido', 'text-left p-2', 'pedido(s) de venda atendidos pela nota')}{ordN.cab('Cliente', 'cliente', 'text-left p-2')}{ordN.cab('UF', 'uf', 'text-center p-2')}
                {ordN.cab('Mercadoria', 'vl_merc', 'text-right p-2')}{ordN.cab('Total da nota', 'vl_total', 'text-right p-2')}{ordN.cab('ICMS', 'icms', 'text-right p-2')}{ordN.cab('ST', 'st', 'text-right p-2')}{ordN.cab('IPI', 'ipi', 'text-right p-2')}{ordN.cab('Impostos', 'impostos', 'text-right p-2', 'ICMS + ST + IPI + PIS/COFINS + FCP/DIFAL')}
                {ordN.cab('Carga', 'romaneio', 'text-right p-2')}{ordN.cab('NF-e', 'sit_nfe', 'text-center p-2 pr-3')}</tr>{ordN.linha()}</thead>
              <tbody>{ordN.filtradas.map(n => (
                <tr key={`${n.org}-${n.ncod}`} className="border-t border-ink-700 hover:bg-ink-800/40">
                  <td className="p-2 pl-3 font-mono text-gray-300">{dBR(n.data)}</td><td className="p-2 text-center font-mono text-gray-400">{n.fil_id}</td>
                  <td className="p-2 text-right font-mono text-gray-200">{n.nf}<span className="text-gray-500">/{n.serie}</span></td>
                  <td className="p-2 font-mono text-gray-300 max-w-[160px]"><div className="truncate" title={n.pedido ? `${n.pedido} (${n.pedido_fonte})` : 'sem pedido ligado à nota'}>{n.pedido || <span className="text-gray-600">—</span>}</div></td>
                  <td className="p-2 text-gray-200 max-w-[260px]"><div className="truncate" title={`${n.cliente} · cód. ${n.cli_id}${n.municipio ? ` · ${n.municipio}` : ''}`}>{n.cliente}</div></td><td className="p-2 text-center text-gray-400">{n.uf}</td>
                  <td className="p-2 text-right font-mono text-gray-300">{fmtV(n.vl_merc)}</td><td className="p-2 text-right font-mono text-emerald-300 font-semibold">{fmtV(n.vl_total)}</td>
                  <td className="p-2 text-right font-mono text-gray-300">{n.icms ? fmtV(n.icms) : '—'}</td><td className="p-2 text-right font-mono text-gray-300">{n.st ? fmtV(n.st) : '—'}</td><td className="p-2 text-right font-mono text-gray-300">{n.ipi ? fmtV(n.ipi) : '—'}</td>
                  <td className="p-2 text-right font-mono text-rose-300">{n.impostos ? fmtV(n.impostos) : '—'}</td>
                  <td className="p-2 text-right font-mono text-sky-300">{n.romaneio ? <span className="hover:underline cursor-pointer" onClick={() => { const c = r.cargas.find(x => x.rom === n.romaneio); if (c) setCargaAberta(c); else setAba('cargas'); }}>{n.romaneio}</span> : '—'}</td>
                  <td className="p-2 pr-3 text-center text-gray-400" title="situação da NF-e no Mega">{n.sit_nfe || '—'}</td>
                </tr>))}
                {r && !ordN.filtradas.length && <tr><td colSpan={14} className="p-6 text-center text-gray-500">Nenhuma nota.</td></tr>}</tbody>
            </table>)}
          {aba === 'cargas' && (
            <table className="w-full min-w-[1500px] text-xs whitespace-nowrap">
              <thead className="bg-ink-900 text-gray-400 uppercase text-[10px] sticky top-0 z-10"><tr>
                {ordC.cab('Saída', 'data', 'text-left p-2 pl-3', 'data de saída do controle de saída; senão conferência do caminhão; senão expedição')}{ordC.cab('Carga', 'rom', 'text-right p-2')}{ordC.cab('Fil.', 'fil_id', 'text-center p-2')}{ordC.cab('Rota / descrição', 'descricao', 'text-left p-2')}
                {ordC.cab('Motorista · placa', 'motorista', 'text-left p-2')}{ordC.cab('Cli.', 'clientes', 'text-right p-2')}{ordC.cab('Notas', 'qt_notas', 'text-right p-2')}{ordC.cab('Valor da carga', 'vl_total', 'text-right p-2')}
                {ordC.cab('Frete', 'frete', 'text-right p-2', 'aprovado, senão lançado no romaneio')}{ordC.cab('Vale', 'vale', 'text-right p-2')}{ordC.cab('Líquido', 'liquido', 'text-right p-2')}{ordC.cab('Situação do frete', 'frt_status', 'text-left p-2')}
                {ordC.cab('Descarrego', 'descarga', 'text-right p-2')}{ordC.cab('Diária', 'diaria', 'text-right p-2')}{ordC.cab('Pedágio', 'pedagio', 'text-right p-2')}{ordC.cab('Solic. fin.', 'solfin', 'text-right p-2', 'solicitações financeiras do portal com o número deste romaneio no documento interno')}{ordC.cab('ICMS frete', 'icms_frete', 'text-right p-2', 'guias DAE-10 das notas da carga')}{ordC.cab('Custo logístico', 'custo_total', 'text-right p-2 pr-3')}</tr>{ordC.linha()}</thead>
              <tbody>{ordC.filtradas.map(c => (
                <tr key={c.rom} className="border-t border-ink-700 hover:bg-ink-800/40 cursor-pointer" onClick={() => setCargaAberta(c)} title="ver as notas desta carga">
                  <td className="p-2 pl-3 font-mono text-gray-300">{dBR(c.data)}</td><td className="p-2 text-right font-mono text-gray-200">{c.rom}</td><td className="p-2 text-center font-mono text-gray-400">{c.fil_id}</td>
                  <td className="p-2 text-gray-200 max-w-[220px]"><div className="truncate" title={c.descricao}>{c.descricao}</div><div className="text-[9px] text-gray-500">{c.situacao}{c.mdfe ? ` · MDF-e ${c.mdfe}` : ''}{c.km ? ` · ${fmtN(c.km)} km` : ''}</div></td>
                  <td className="p-2 text-gray-300 max-w-[200px]"><div className="truncate" title={c.transportadora ? `transportadora ${c.transportadora}` : ''}>{c.motorista || <span className="text-gray-600">—</span>}</div><div className="text-[9px] text-gray-500">{c.placa}{c.tipo ? ` · ${c.tipo}` : ''}{c.pagador ? ` · ${c.pagador}` : ''}</div></td>
                  <td className="p-2 text-right font-mono text-gray-400">{fmtN(c.clientes)}</td><td className="p-2 text-right font-mono text-gray-400">{c.qt_notas ? fmtN(c.qt_notas) : '—'}</td>
                  <td className="p-2 text-right font-mono text-sky-300 font-semibold">{fmtV(c.vl_total)}</td>
                  <td className="p-2 text-right font-mono text-amber-300">{c.frete ? fmtV(c.frete) : '—'}</td><td className="p-2 text-right font-mono text-gray-400">{c.vale ? fmtV(c.vale) : '—'}</td><td className="p-2 text-right font-mono text-amber-200">{c.frete ? fmtV(c.liquido) : '—'}</td>
                  <td className="p-2 text-gray-400 max-w-[150px]"><div className="truncate" title={c.tit_status ? `título: ${c.tit_status}` : ''}>{FRT[c.frt_status] || c.frt_status || (c.frete_lancado ? 'lançado' : '—')}</div></td>
                  <td className="p-2 text-right font-mono text-gray-300">{c.descarga ? fmtV(c.descarga) : '—'}</td><td className="p-2 text-right font-mono text-gray-300">{c.diaria ? fmtV(c.diaria) : '—'}</td><td className="p-2 text-right font-mono text-gray-300">{c.pedagio ? fmtV(c.pedagio) : '—'}</td>
                  <td className="p-2 text-right font-mono text-amber-300" title={c.qt_solfin ? `${c.qt_solfin} solicitação(ões)` : ''}>{c.solfin ? fmtV(c.solfin) : '—'}</td>
                  <td className="p-2 text-right font-mono text-gray-300">{c.icms_frete ? fmtV(c.icms_frete) : '—'}</td><td className="p-2 pr-3 text-right font-mono text-gray-100 font-semibold">{c.custo_total ? fmtV(c.custo_total) : '—'}</td>
                </tr>))}
                {r && !ordC.filtradas.length && <tr><td colSpan={18} className="p-6 text-center text-gray-500">Nenhuma carga saiu no período.</td></tr>}</tbody>
            </table>)}
          {aba === 'solfin' && (
            <table className="w-full min-w-[1300px] text-xs whitespace-nowrap">
              <thead className="bg-ink-900 text-gray-400 uppercase text-[10px] sticky top-0 z-10"><tr>
                {ordS.cab('Pagamento', 'data', 'text-left p-2 pl-3')}{ordS.cab('ID', 'id', 'text-right p-2')}{ordS.cab('Fil.', 'fil_id', 'text-center p-2')}{ordS.cab('Classe', 'classe_descr', 'text-left p-2')}{ordS.cab('Favorecido', 'favorecido', 'text-left p-2')}
                {ordS.cab('Valor', 'valor', 'text-right p-2')}{ordS.cab('Situação', 'status_descr', 'text-left p-2')}{ordS.cab('Tipo', 'modalidade', 'text-center p-2')}{ordS.cab('Carga', 'romaneio', 'text-right p-2', 'documento interno igual ao número de um romaneio do período')}{ordS.cab('Doc. interno', 'doc_interno', 'text-left p-2')}{ordS.cab('Solicitante', 'solicitante', 'text-left p-2')}{ordS.cab('Justificativa', 'justificativa', 'text-left p-2 pr-3')}</tr>{ordS.linha()}</thead>
              <tbody>{ordS.filtradas.map(s => (
                <tr key={s.id} className={`border-t border-ink-700 hover:bg-ink-800/40 ${s.efetiva ? '' : 'opacity-50'}`}>
                  <td className="p-2 pl-3 font-mono text-gray-300">{dBR(s.data)}</td><td className="p-2 text-right font-mono text-gray-400">{s.id}</td><td className="p-2 text-center font-mono text-gray-400">{s.fil_id}</td>
                  <td className="p-2 text-gray-300 max-w-[200px]"><div className="truncate" title={`${s.classe} ${s.classe_descr}`}><span className="font-mono text-gray-500">{s.classe}</span> {s.classe_descr}</div></td>
                  <td className="p-2 text-gray-200 max-w-[220px]"><div className="truncate" title={s.favorecido}>{s.favorecido || '—'}</div></td>
                  <td className="p-2 text-right font-mono text-amber-300">{fmtV(s.valor)}</td><td className="p-2 text-gray-300">{s.status_descr}</td><td className="p-2 text-center text-gray-400">{s.modalidade}</td>
                  <td className="p-2 text-right font-mono text-sky-300">{s.romaneio ? <span className="hover:underline cursor-pointer" onClick={() => { const c = r.cargas.find(x => x.rom === s.romaneio); if (c) setCargaAberta(c); }}>{s.romaneio}</span> : '—'}</td>
                  <td className="p-2 font-mono text-gray-400 max-w-[120px]"><div className="truncate" title={s.doc_interno}>{s.doc_interno || '—'}</div></td><td className="p-2 text-gray-400">{s.solicitante}</td>
                  <td className="p-2 pr-3 text-gray-400 max-w-[360px]"><div className="truncate" title={s.justificativa}>{s.justificativa}</div></td>
                </tr>))}
                {r && !ordS.filtradas.length && <tr><td colSpan={12} className="p-6 text-center text-gray-500">Nenhuma solicitação financeira com pagamento no período.</td></tr>}</tbody>
            </table>)}
        </div>
      </div>

      {cargaAberta && <ModalCarga carga={cargaAberta} notas={(r?.notas || []).filter(n => n.romaneio === cargaAberta.rom)} onClose={() => setCargaAberta(null)} />}
    </div>
  );
}

function Tot({ l, v, sub, cls = 'text-gray-100' }) {
  return <div className="card p-3"><div className="text-[11px] uppercase text-gray-500">{l}</div><div className={`text-lg font-bold font-mono ${cls}`}>{v}</div>{sub && <div className="text-[11px] text-gray-500 mt-0.5 truncate" title={sub}>{sub}</div>}</div>;
}

// notas da carga (das notas ja carregadas no periodo) + ficha do frete e das despesas
function ModalCarga({ carga: c, notas, onClose }) {
  useEffect(() => { const h = e => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  const { filtradas: ordenadas, cab: th, linha } = useFiltroColunas(notas, [
    { k: 'data', txt: n => dBR(n.data), ord: n => n.data }, { k: 'nf', txt: n => String(n.nf ?? ''), ord: n => n.nf }, { k: 'pedido', txt: n => n.pedido || '' }, { k: 'cliente', txt: n => n.cliente || '' }, { k: 'uf', txt: n => n.uf || '' },
    { k: 'vl_total', txt: n => fmtV(n.vl_total), ord: n => n.vl_total }, { k: 'impostos', txt: n => fmtV(n.impostos), ord: n => n.impostos }, { k: 'icms_frete', txt: n => fmtV(n.icms_frete), ord: n => n.icms_frete }]);
  const tot = notas.reduce((s, n) => ({ v: s.v + n.vl_total, i: s.i + n.impostos }), { v: 0, i: 0 });
  const Linha = ({ l, v, cls = 'text-gray-200' }) => <div className="flex justify-between gap-3"><span className="text-gray-500">{l}</span><span className={`font-mono ${cls}`}>{v}</span></div>;
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-6xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-3">
          <div className="flex-1">
            <div className="text-sm font-semibold text-prim-400">Carga {c.rom} · filial {c.fil_id} · {c.descricao}</div>
            <div className="text-xs text-gray-400">saída {dBR(c.data)} (expedição {dBR(c.dt_expedicao)}) · {c.situacao}{c.mdfe ? ` · MDF-e ${c.mdfe}` : ''} · {c.motorista || 'sem motorista'}{c.placa ? ` · ${c.placa}` : ''}{c.tipo ? ` · ${c.tipo}` : ''}{c.transportadora ? ` · ${c.transportadora}` : ''}</div>
          </div>
          <button className="btn-ghost" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="grid md:grid-cols-3 gap-3 p-4 text-xs border-b border-ink-700">
          <div className="bg-ink-900 rounded p-3 space-y-1"><div className="text-[11px] uppercase text-gray-500 mb-1">Carga</div>
            <Linha l="Valor da carga (romaneio)" v={fmt(c.vl_total)} cls="text-sky-300" /><Linha l="Faturado do romaneio" v={fmt(c.vl_faturado)} /><Linha l="Notas no controle de saída" v={`${fmtN(c.qt_notas)} · ${fmt(c.vl_notas)}`} /><Linha l="Impostos dessas notas" v={fmt(c.imp_notas)} cls="text-rose-300" /><Linha l="Clientes · peso · km" v={`${fmtN(c.clientes)} · ${fmtN(c.peso)} kg · ${fmtN(c.km)} km`} /></div>
          <div className="bg-ink-900 rounded p-3 space-y-1"><div className="text-[11px] uppercase text-gray-500 mb-1">Frete</div>
            <Linha l="Lançado no romaneio" v={fmt(c.frete_lancado)} /><Linha l="Tabela" v={c.frete_tabela ? fmt(c.frete_tabela) : '—'} /><Linha l="Aprovado" v={c.frete_aprovado != null ? fmt(c.frete_aprovado) : '—'} /><Linha l="Vale-combustível descontado" v={c.vale ? fmt(c.vale) : '—'} /><Linha l="Líquido a pagar" v={fmt(c.liquido)} cls="text-amber-200" />
            <Linha l="Situação" v={FRT[c.frt_status] || c.frt_status || '—'} /><Linha l="Pago por · título" v={`${c.pagador || '—'}${c.fil_pagamento ? ` (${c.fil_pagamento})` : ''}${c.tit_status ? ` · ${c.tit_status}` : ''}`} /></div>
          <div className="bg-ink-900 rounded p-3 space-y-1"><div className="text-[11px] uppercase text-gray-500 mb-1">Despesas e impostos do frete</div>
            <Linha l="Descarrego" v={c.descarga ? fmt(c.descarga) : '—'} /><Linha l="Diária" v={c.diaria ? fmt(c.diaria) : '—'} /><Linha l="Pedágio" v={c.pedagio ? fmt(c.pedagio) : '—'} /><Linha l="Combustível · outros" v={`${c.comb ? fmt(c.comb) : '—'} · ${c.outros ? fmt(c.outros) : '—'}`} />
            <Linha l={`Solicitações financeiras (${fmtN(c.qt_solfin)})`} v={c.solfin ? fmt(c.solfin) : '—'} cls="text-amber-300" />
            <Linha l={`ICMS do frete (${fmtN(c.qt_dae)} guias DAE-10)`} v={c.icms_frete ? fmt(c.icms_frete) : '—'} /><Linha l="Custo logístico total" v={fmt(c.custo_total)} cls="text-gray-100 font-semibold" /></div>
        </div>
        <div className="px-4 py-2 text-xs text-gray-400 border-b border-ink-700">{fmtN(notas.length)} nota(s) desta carga emitidas no período carregado · {fmt(tot.v)} · impostos {fmt(tot.i)}{c.qt_notas > notas.length ? ` · o controle de saída registra ${fmtN(c.qt_notas)} notas (as demais foram emitidas fora do período)` : ''}</div>
        <div className="overflow-auto flex-1">
          <table className="w-full min-w-[900px] text-xs whitespace-nowrap">
            <thead className="bg-ink-900 text-gray-400 uppercase text-[10px] sticky top-0 z-10"><tr>
              {th('Data', 'data', 'text-left p-2 pl-4')}{th('NF', 'nf', 'text-right p-2')}{th('Pedido', 'pedido', 'text-left p-2')}{th('Cliente', 'cliente', 'text-left p-2')}{th('UF', 'uf', 'text-center p-2')}{th('Total', 'vl_total', 'text-right p-2')}{th('Impostos', 'impostos', 'text-right p-2')}{th('ICMS frete', 'icms_frete', 'text-right p-2 pr-4')}</tr>{linha()}</thead>
            <tbody>{ordenadas.map(n => (
              <tr key={`${n.org}-${n.ncod}`} className="border-t border-ink-700 hover:bg-ink-800/40">
                <td className="p-2 pl-4 font-mono text-gray-300">{dBR(n.data)}</td><td className="p-2 text-right font-mono text-gray-200">{n.nf}</td><td className="p-2 font-mono text-gray-300">{n.pedido || '—'}</td>
                <td className="p-2 text-gray-200 max-w-[300px]"><div className="truncate" title={n.cliente}>{n.cliente}</div></td><td className="p-2 text-center text-gray-400">{n.uf}</td>
                <td className="p-2 text-right font-mono text-emerald-300">{fmtV(n.vl_total)}</td><td className="p-2 text-right font-mono text-rose-300">{n.impostos ? fmtV(n.impostos) : '—'}</td><td className="p-2 pr-4 text-right font-mono text-gray-300">{n.icms_frete ? fmtV(n.icms_frete) : '—'}</td>
              </tr>))}
              {!ordenadas.length && <tr><td colSpan={8} className="p-6 text-center text-gray-500">Nenhuma nota desta carga no período carregado.</td></tr>}</tbody>
          </table>
        </div>
      </div>
    </div>);
}
