// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Inteligencia de Pagamentos > Ficha do fornecedor (fase 1).
// Score e componentes, carteira AO VIVO, tendencia, pagamentos de 12 meses (como a Quality paga esse
// fornecedor), creditos/adiantamentos e titulos em aberto (reconhecidos e nao reconhecidos, com filial).
import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Gauge, Wallet, Clock, Coins, AlertTriangle } from 'lucide-react';
import { api } from '../../api/client';
import { ClasseBadge } from '../credito/CarteiraCredito.jsx';
import { ScoreBarPag } from './CarteiraFornecedores.jsx';
import ModalAnalitico, { ResumoExecutivo } from './ModalAnalitico.jsx';
import ModalAlternativos from './ModalAlternativos.jsx';
import ModalTitulo from './ModalTitulo.jsx';
import { useOrdena } from './ordena.jsx';

const fmt  = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN = v => Number(v || 0).toLocaleString('pt-BR');
const fmtP = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 4 });
const dBR  = s => s ? s.split('-').reverse().join('/') : '—';
const MES = m => { const [a, b] = m.split('-'); return ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'][Number(b) - 1] + '/' + a.slice(2); };

const COMP = [
  ['dependencia', 'Dependência de suprimento', 'participação do fornecedor nos pagamentos de 12 meses'],
  ['exposicao', 'Exposição financeira', 'saldo em aberto frente às compras mensais e parcela vencida, pesada pelo tamanho do saldo'],
  ['comportamento', 'Comportamento da Quality com ele', 'atraso médio e fração paga fora do prazo nos últimos 12 meses'],
  ['condicoes', 'Condições comerciais', 'juros e multa pagos, descontos obtidos e prazo negociado curto'],
  ['cadastro', 'Sinais cadastrais e fiscais', 'CNPJ não consistente no cadastro, títulos não reconhecidos e cadastro sem atualização']
];
const SIT_PED = { PB: 'atendido', PA: 'aberto/aprovado', AA: 'em aprovação', PC: 'cancelado', PR: 'reprovado', PE: 'encerrado' };

export default function FichaFornecedor() {
  const { agn } = useParams();
  const nav = useNavigate();
  const [f, setF] = useState(null);
  const [erro, setErro] = useState('');
  const [modal, setModal] = useState(false);
  const [altItem, setAltItem] = useState(null); // [11/12/2026] item cujo modal de fornecedores esta aberto
  // [11/12/2026 macmini] abrir o titulo (em aberto ou pago) e ordenar todas as tabelas pelo cabecalho
  const [titAberto, setTitAberto] = useState(null);
  const oItens = useOrdena(f?.compras?.itens, { variacao: i => (i.preco_medio ? i.ult_preco / i.preco_medio : null) });
  const oPed = useOrdena(f?.compras?.pedidos);
  const oTit = useOrdena(f?.titulos, { situacao: t => (t.reconhecido ? 1 : 0) });
  const oPag = useOrdena(f?.pagamentos?.ultimos, { documento: u => `${u.documento}-${u.parcela}` });
  useEffect(() => { setF(null); setErro(''); api.pagFornecedor(agn).then(setF).catch(e => setErro(e.message || 'Erro ao carregar a ficha')); }, [agn]);

  if (erro) return <div className="p-6"><div className="bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div></div>;
  if (!f) return <div className="p-6 text-gray-400 text-sm">Carregando ficha...</div>;
  const c = f.carteira, pg = f.pagamentos;
  const avMax = Math.max(1, ...Object.values(c.avencer || {}));
  const agMax = Math.max(1, c.aging.d1_30, c.aging.d31_60, c.aging.d61_90, c.aging.d91_180, c.aging.d180p);
  const mesMax = Math.max(1, ...pg.por_mes.map(m => m.vl));

  return (
    <div className="p-6 space-y-6 max-w-6xl mx-auto">
      <div className="flex items-start gap-3">
        <button className="btn-ghost" onClick={() => nav(-1)}><ArrowLeft size={16} /></button>
        <div>
          <h1 className="text-xl font-bold text-prim-400 flex items-center gap-2">{f.fornecedor} <ClasseBadge classe={f.classe} /></h1>
          <p className="text-sm text-gray-400">cód. {f.agn_id}{f.fantasia ? ` · ${f.fantasia}` : ''} · score calculado em {f.dt_calculo ? f.dt_calculo.replace('T', ' ') : '—'}</p>
        </div>
      </div>

      <ResumoExecutivo paragrafos={f.resumo} titulo="Resumo executivo do fornecedor" />

      <div className="grid grid-cols-2 md:grid-cols-5 gap-4" onClick={() => setModal(true)} title="clique para ver os títulos em modal analítico" style={{ cursor: 'pointer' }}>
        <Kpi icon={<Gauge size={16} />} label="Score" value={f.score ?? '—'} sub="0–1000 · maior = mais atenção" color="acc" />
        <Kpi icon={<Wallet size={16} />} label="Saldo real" value={fmt(c.saldo_total)} sub={`${fmtN(c.qt_tit)} título(s) · ${fmt(c.av30)} em 30 dias`} color="prim" />
        <Kpi icon={<Clock size={16} />} label="A vencer" value={fmt(c.saldo_avencer)} sub={`${fmtN(c.qt_avencer)} título(s) · ${fmt(c.av30)} em 30 dias`} color="prim" />
        <Kpi icon={<AlertTriangle size={16} />} label="Vencido" value={fmt(c.saldo_vencido)} sub={`${fmtN(c.qt_vencidos)} título(s) · maior atraso ${fmtN(c.maior_atraso)}d`} color="rose" />
        <Kpi icon={<Coins size={16} />} label="Crédito disponível" value={fmt(f.creditos.vl)} sub={`${fmtN(f.creditos.qt)} adiantamento(s) não usado(s)`} color="prim" />
      </div>

      <div className="grid md:grid-cols-2 gap-5">
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-3">Componentes do score</div>
          <div className="mb-3"><ScoreBarPag score={f.score} /></div>
          <div className="space-y-2">
            {COMP.map(([k, l, d]) => (
              <div key={k}>
                <div className="flex justify-between text-xs"><span className="text-gray-300">{l}</span><span className="font-mono text-gray-400">{(f.componentes[k] * 100).toFixed(0)}%</span></div>
                <div className="h-2 bg-ink-700 rounded overflow-hidden mt-0.5"><div className="h-full bg-prim-500" style={{ width: `${f.componentes[k] * 100}%` }} /></div>
                <div className="text-[11px] text-gray-500">{d}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-3 flex items-center gap-1.5"><Clock size={16} /> Como a Quality paga este fornecedor (12 meses)</div>
          <div className="grid grid-cols-2 gap-3 text-center mb-3">
            {[['Pago', fmt(pg.vl_12m)], ['Pagamentos', fmtN(pg.qt_12m)], ['Atraso médio', `${fmtN(pg.atraso_medio)} dias`], ['No prazo', `${pg.pct_prazo}%`]].map(([l, v]) => (
              <div key={l} className="bg-ink-900 rounded p-2"><div className="text-xs text-gray-500">{l}</div><div className="text-base font-bold font-mono text-gray-200">{v}</div></div>
            ))}
          </div>
          <div className="text-xs text-gray-500 mb-2">{pg.share}% de tudo que a Quality pagou a fornecedores no período.</div>
          <div className="space-y-1">
            {pg.por_mes.map(m => (
              <div key={m.mes} className="flex items-center gap-2 text-xs">
                <span className="w-12 text-gray-400">{MES(m.mes)}</span>
                <div className="flex-1 h-2 bg-ink-700 rounded overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${(m.vl / mesMax) * 100}%` }} /></div>
                <span className="font-mono text-gray-300 w-24 text-right">{fmt(m.vl)}</span>
              </div>
            ))}
            {pg.por_mes.length === 0 && <div className="text-xs text-gray-600">sem pagamentos nos últimos 12 meses</div>}
          </div>
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-5">
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-1">Aging do contas a pagar real</div>
          <div className="text-xs text-gray-500 mb-2">Vencido, por dias de atraso · total {fmt(c.saldo_vencido)}</div>
          <div className="space-y-2">
            {[['1 a 30 dias', c.aging.d1_30, 'bg-amber-500'], ['31 a 60', c.aging.d31_60, 'bg-orange-500'], ['61 a 90', c.aging.d61_90, 'bg-rose-500'], ['91 a 180', c.aging.d91_180, 'bg-rose-600'], ['180+', c.aging.d180p, 'bg-rose-800']].map(([l, v, bg]) => (
              <div key={l}><div className="flex justify-between text-xs text-gray-400"><span>{l}</span><span className="font-mono text-gray-300">{fmt(v)}</span></div>
                <div className="h-2 bg-ink-700 rounded overflow-hidden mt-0.5"><div className={`h-full ${bg}`} style={{ width: `${(v / agMax) * 100}%` }} /></div></div>
            ))}
          </div>
          {/* [11/12/2026] a vencer (devolutiva: "aging nao bate com a tendencia" - o aging so mostrava vencido) */}
          <div className="text-xs text-gray-500 mt-4 mb-2">A vencer, por dias até o vencimento · total {fmt(c.saldo_avencer)}</div>
          <div className="space-y-2">
            {[['até 30 dias', c.avencer?.d0_30, 'bg-emerald-500'], ['31 a 60', c.avencer?.d31_60, 'bg-emerald-600'], ['61 a 90', c.avencer?.d61_90, 'bg-teal-600'], ['mais de 90', c.avencer?.d90p, 'bg-teal-700']].map(([l, v, bg]) => (
              <div key={l}><div className="flex justify-between text-xs text-gray-400"><span>{l}</span><span className="font-mono text-gray-300">{fmt(v)}</span></div>
                <div className="h-2 bg-ink-700 rounded overflow-hidden mt-0.5"><div className={`h-full ${bg}`} style={{ width: `${((v || 0) / avMax) * 100}%` }} /></div></div>
            ))}
          </div>
          {c.saldo_nr > 0 && <div className="mt-3 text-xs text-amber-300">+ {fmt(c.saldo_nr)} em {fmtN(c.qt_nr)} título(s) não reconhecido(s), fora do real.</div>}
        </div>
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-3">Tendência (fotografia diária)</div>
          {f.tendencia.length < 2
            ? <div className="text-xs text-gray-600">histórico insuficiente — a série acumula a partir de 04/12/2026</div>
            : <table className="w-full text-xs">
                <thead className="text-gray-500 uppercase text-[10px]"><tr><th className="text-left p-1">Data</th><th className="text-right p-1">Saldo em aberto</th><th className="text-right p-1">Vencido</th><th className="text-right p-1" title="0 a 1000; quanto maior, mais atenção">Score</th></tr></thead>
                <tbody>{f.tendencia.slice(-10).map(t => (
                <tr key={t.data} className="border-t border-ink-700"><td className="p-1 text-gray-400">{dBR(t.data)}</td><td className="p-1 text-right font-mono text-gray-300">{fmt(t.saldo_total)}</td><td className="p-1 text-right font-mono text-rose-300">{fmt(t.saldo_vencido)}</td><td className="p-1 text-right font-mono text-gray-400">{t.score ?? '—'}</td></tr>))}</tbody></table>}
        </div>
      </div>

      {/* [04/12/2026] fase 2: compras, condicoes e cadastro */}
      <div className="grid md:grid-cols-3 gap-5">
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-2">Compras (12 meses)</div>
          <div className="text-xl font-bold font-mono text-gray-200">{fmt(f.compras.vl_12m)}</div>
          <div className="text-xs text-gray-400 mt-1">{fmtN(f.compras.qt_ped_12m)} pedido(s) · {f.compras.share}% das compras da Quality · {fmtN(f.compras.qt_itens_12m)} item(ns)</div>
          <div className={`text-xs mt-2 ${f.compras.qt_itens_excl > 0 ? 'text-rose-300' : 'text-gray-500'}`}>
            {f.compras.qt_itens_excl > 0 ? `${fmtN(f.compras.qt_itens_excl)} item(ns) sem fornecedor alternativo nos últimos 24 meses` : 'todos os itens têm fornecedor alternativo'}
            {f.compras.media_alt != null && ` · média de ${f.compras.media_alt} alternativo(s) por item`}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-2">Condições comerciais (12 meses)</div>
          <div className="grid grid-cols-3 gap-2 text-center">
            {[['Juros/multa pagos', fmt(f.condicoes.juros_12m), `${f.condicoes.pct_juros}% do pago`], ['Descontos obtidos', fmt(f.condicoes.desc_12m), `${f.condicoes.pct_desc}% do pago`], ['Prazo negociado', f.condicoes.prazo_neg != null ? `${f.condicoes.prazo_neg} d` : '—', 'vencto − emissão']].map(([l, v, sub]) => (
              <div key={l} className="bg-ink-900 rounded p-2"><div className="text-[11px] text-gray-500">{l}</div><div className="text-sm font-bold font-mono text-gray-200">{v}</div><div className="text-[10px] text-gray-600">{sub}</div></div>
            ))}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-sm font-semibold text-prim-400 mb-2">Cadastro</div>
          <div className="text-xs space-y-1 text-gray-300">
            <div>CNPJ/CPF: <span className="font-mono">{f.cadastro.cnpj || '—'}</span> · {f.cadastro.tipo_pessoa === 'J' ? 'pessoa jurídica' : f.cadastro.tipo_pessoa === 'F' ? 'pessoa física' : ''} {f.cadastro.uf && `· ${f.cadastro.uf}`}</div>
            <div>Status do CNPJ no cadastro: <span className={f.cadastro.status_cgc === 'C' ? 'text-emerald-400' : 'text-rose-400 font-semibold'}>{f.cadastro.status_cgc === 'C' ? 'consistente' : f.cadastro.status_cgc === 'E' ? 'com erro' : 'não validado'}</span></div>
            <div>Última atualização cadastral: <span className={!f.cadastro.ult_atualizacao ? 'text-rose-400' : 'text-gray-200'}>{dBR(f.cadastro.ult_atualizacao)}</span></div>
            <div>Títulos não reconhecidos: <span className={f.cadastro.pct_nr > 0 ? 'text-amber-300' : 'text-gray-400'}>{f.cadastro.pct_nr}% do saldo</span></div>
          </div>
        </div>
      </div>

      {f.compras.itens.length > 0 && (
        <div className="card overflow-hidden">
          <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 text-sm font-semibold">Principais itens comprados (12 meses) <span className="text-xs text-gray-400 font-normal ml-2">alternativos = outros fornecedores dos mesmos itens em 24 meses</span></div>
          <table className="w-full text-sm"><thead className="bg-ink-900/70 text-gray-400 uppercase text-xs"><tr>
            {oItens.th('Item', 'descricao', 'text-left p-2 pl-4')}{oItens.th('Qtd', 'qtd', 'text-right p-2')}{oItens.th('Pedidos', 'pedidos', 'text-right p-2')}{oItens.th('Preço médio', 'preco_medio', 'text-right p-2', 'média do valor unitário dos pedidos, ponderada pela quantidade (sem IPI/ICMS-ST)')}{oItens.th('Último preço', 'ult_preco', 'text-right p-2', 'valor unitário do pedido mais recente')}{oItens.th('Valor', 'vl', 'text-right p-2')}{oItens.th('Alternativos', 'alternativos', 'text-center p-2 pr-4')}</tr></thead>
            <tbody>{oItens.ordenadas.map(i => (
              <tr key={i.produto} className="border-t border-ink-700"><td className="p-2 pl-4 text-gray-200">{i.descricao || `produto ${i.produto}`}<span className="text-xs text-gray-500 font-mono ml-2">{i.produto}</span></td>
                <td className="p-2 text-right font-mono text-gray-400">{fmtN(i.qtd)}{i.un && <span className="text-[10px] text-gray-500 ml-1">{i.un}</span>}</td><td className="p-2 text-right font-mono text-gray-400">{fmtN(i.pedidos)}</td>
                <td className="p-2 text-right font-mono text-gray-300">{fmtP(i.preco_medio)}</td>
                <td className="p-2 text-right font-mono text-gray-200">{fmtP(i.ult_preco)}<div className={`text-[10px] ${i.ult_preco > i.preco_medio ? 'text-rose-400' : i.ult_preco < i.preco_medio ? 'text-emerald-400' : 'text-gray-500'}`}>{dBR(i.ult_data)}{i.preco_medio > 0 && i.ult_preco !== i.preco_medio ? ` · ${i.ult_preco > i.preco_medio ? '+' : ''}${(Math.round((i.ult_preco / i.preco_medio - 1) * 1000) / 10).toLocaleString('pt-BR')}% vs média` : ''}</div></td>
                <td className="p-2 text-right font-mono text-gray-200">{fmt(i.vl)}</td>
                <td className="p-2 pr-4 text-center font-mono"><button type="button" className={`hover:underline ${i.alternativos === 0 ? 'text-rose-400 font-bold' : i.alternativos < 3 ? 'text-amber-400' : 'text-emerald-400'}`} title="ver os fornecedores deste item e o último pedido de cada um" onClick={() => setAltItem(i)}>{i.alternativos === 0 ? 'exclusivo' : i.alternativos}</button></td></tr>))}</tbody></table>
        </div>
      )}

      {f.compras.pedidos.length > 0 && (
        <div className="card overflow-hidden">
          <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 text-sm font-semibold">Últimos pedidos de compra (12 meses)</div>
          <table className="w-full text-sm"><thead className="bg-ink-900/70 text-gray-400 uppercase text-xs"><tr>
            {oPed.th('Pedido', 'pedido', 'text-left p-2 pl-4')}{oPed.th('Filial', 'fil_id', 'text-center p-2')}{oPed.th('Emissão', 'data', 'text-center p-2')}{oPed.th('Situação', 'situacao', 'text-left p-2')}{oPed.th('Itens', 'itens', 'text-right p-2')}{oPed.th('Valor', 'vl', 'text-right p-2 pr-4')}</tr></thead>
            <tbody>{oPed.ordenadas.map(pd => (
              <tr key={`${pd.fil_id}-${pd.pedido}`} className="border-t border-ink-700"><td className="p-2 pl-4 font-mono text-gray-300">{pd.pedido}</td><td className="p-2 text-center font-mono text-gray-400">{pd.fil_id}</td>
                <td className="p-2 text-center font-mono text-gray-400">{dBR(pd.data)}</td><td className="p-2 text-xs text-gray-300">{SIT_PED[pd.situacao] || pd.situacao}</td>
                <td className="p-2 text-right font-mono text-gray-400">{fmtN(pd.itens)}</td><td className="p-2 pr-4 text-right font-mono text-gray-200">{fmt(pd.vl)}</td></tr>))}</tbody></table>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 text-sm font-semibold">Títulos em aberto <span className="text-xs text-gray-400 font-normal ml-2">{fmtN(f.titulos.length)} título(s) · toda lista de títulos mostra a filial</span></div>
        <div className="overflow-auto max-h-[50vh]">
          <table className="w-full text-sm">
            <thead className="bg-ink-900/70 text-gray-400 uppercase text-xs sticky top-0"><tr>
              {oTit.th('Documento', 'documento', 'text-left p-2 pl-4')}{oTit.th('Parc.', 'parcela', 'text-center p-2')}{oTit.th('Tipo', 'tipo', 'text-center p-2')}{oTit.th('Doc. fiscal', 'doc_fiscal', 'text-center p-2', 'NF-E, NFS-E, DACTE... = Fiscal · PRO = sem nota de entrada')}{oTit.th('Filial', 'fil_id', 'text-center p-2')}
              {oTit.th('Vencto', 'vencto', 'text-center p-2')}{oTit.th('Prorrogado', 'prorrogado', 'text-center p-2')}{oTit.th('Valor', 'valor', 'text-right p-2')}{oTit.th('Saldo', 'saldo', 'text-right p-2')}{oTit.th('Atraso', 'dias_atraso', 'text-right p-2')}{oTit.th('Situação', 'situacao', 'text-left p-2 pr-4')}</tr></thead>
            <tbody>
              {oTit.ordenadas.map(t => (
                <tr key={t.lancto} className={`border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer ${t.reconhecido ? '' : 'opacity-70'}`} onClick={() => setTitAberto(t.lancto)} title="abrir o título">
                  <td className="p-2 pl-4 font-mono text-prim-300">{t.documento}<div className="text-[10px] text-gray-500">{t.hist}</div></td>
                  <td className="p-2 text-center font-mono text-gray-400">{t.parcela}</td><td className="p-2 text-center text-gray-400">{t.tipo}</td>
                  <td className="p-2 text-center text-xs"><span className={t.doc_fiscal === 'PRO' ? 'text-gray-400' : 'text-sky-300'}>{t.doc_fiscal || '—'}</span></td>
                  <td className="p-2 text-center font-mono text-gray-300">{t.fil_id}</td>
                  <td className="p-2 text-center font-mono text-gray-400">{dBR(t.vencto)}</td>
                  <td className="p-2 text-center font-mono text-gray-400">{t.prorrogado !== t.vencto ? dBR(t.prorrogado) : '—'}</td>
                  <td className="p-2 text-right font-mono text-gray-400">{fmt(t.valor)}</td>
                  <td className="p-2 text-right font-mono text-gray-200">{fmt(t.saldo)}</td>
                  <td className="p-2 text-right font-mono"><span className={t.dias_atraso > 90 ? 'text-rose-400 font-bold' : t.dias_atraso > 0 ? 'text-amber-400' : 'text-gray-500'}>{t.dias_atraso > 0 ? `${fmtN(t.dias_atraso)}d` : '—'}</span></td>
                  <td className="p-2 pr-4 text-xs">{t.reconhecido ? <span className="text-emerald-400">reconhecido</span> : <span className="text-amber-300">não reconhecido</span>}</td>
                </tr>
              ))}
               {f.titulos.length === 0 && <tr><td colSpan={11} className="p-6 text-center text-gray-500">Nenhum título em aberto.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="bg-ink-900 px-4 py-3 border-b border-ink-700 text-sm font-semibold">Últimos pagamentos (12 meses)</div>
        <table className="w-full text-sm"><thead className="bg-ink-900/70 text-gray-400 uppercase text-xs"><tr>
          {oPag.th('Data', 'data', 'text-left p-2 pl-4')}{oPag.th('Documento', 'documento', 'text-left p-2')}{oPag.th('Vencto', 'vencto', 'text-center p-2')}{oPag.th('Valor', 'valor', 'text-right p-2')}{oPag.th('Atraso', 'atraso', 'text-right p-2', 'em dias úteis: vencimento em fim de semana ou feriado conta a partir do próximo dia útil')}{oPag.th('Forma de pagamento', 'forma', 'text-left p-2')}{oPag.th('Conta', 'conta', 'text-left p-2')}{oPag.th('Histórico', 'hist', 'text-left p-2 pr-4')}</tr></thead>
          <tbody>{oPag.ordenadas.map((u, i) => (
            <tr key={i} className="border-t border-ink-700 hover:bg-ink-800/50 cursor-pointer" onClick={() => u.lancto && setTitAberto(u.lancto)} title="abrir o título"><td className="p-2 pl-4 font-mono text-gray-300">{dBR(u.data)}</td><td className="p-2 font-mono text-prim-300">{u.documento}-{u.parcela}</td>
              <td className="p-2 text-center font-mono text-gray-500">{dBR(u.vencto)}</td><td className="p-2 text-right font-mono text-gray-200">{fmt(u.valor)}</td>
              <td className="p-2 text-right font-mono"><span className={u.atraso > 0 ? 'text-amber-400' : 'text-emerald-400'}>{u.atraso > 0 ? `+${u.atraso}d` : u.atraso < 0 ? `${u.atraso}d` : 'no dia'}</span></td>
              <td className="p-2 text-xs text-gray-300">{u.forma || '—'}</td><td className="p-2 text-xs text-gray-400">{u.conta || '—'}</td>
              <td className="p-2 pr-4 text-xs text-gray-500">{u.hist}</td></tr>))}
            {pg.ultimos.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-gray-500">Sem pagamentos no período.</td></tr>}</tbody></table>
      </div>
      {modal && <ModalAnalitico tipo="fornecedor" chave={f.agn_id} onClose={() => setModal(false)} />}
      {titAberto && <ModalTitulo lancto={titAberto} onClose={() => setTitAberto(null)} />}
      {altItem && <ModalAlternativos produto={altItem.produto} descricao={altItem.descricao} agn={f.agn_id} onClose={() => setAltItem(null)} />}
    </div>
  );
}

function Kpi({ icon, label, value, sub, color = 'prim' }) {
  const map = { prim: { border: 'border-prim-500', text: 'text-prim-400' }, acc: { border: 'border-acc-500', text: 'text-acc-500' }, rose: { border: 'border-rose-500', text: 'text-rose-400' } };
  const c = map[color] || map.prim;
  return (<div className={`kpi border-l-4 ${c.border}`}><div className="kpi-label flex items-center gap-1">{icon} {label}</div><div className={`kpi-value ${c.text}`}>{value}</div>{sub && <div className="text-xs text-gray-500 mt-0.5">{sub}</div>}</div>);
}
