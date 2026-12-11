// [11/12/2026 - CRIADO POR ALEXANDRE CARVALHO · macmini] Inteligencia de Pagamentos > Ficha do fornecedor > coluna
// "Alternativos": clicar no numero abre este modal com TODOS os fornecedores que venderam o item nos ultimos 24 meses
// (mesma regra do numero: sem pedidos cancelados/reprovados), o resumo de compras de cada um e o ULTIMO pedido completo
// (cabecalho, condicao, item, impostos, totais). O fornecedor da Ficha aparece marcado como "atual" e o preco dos
// outros e comparado com o ultimo preco dele. Fonte: GET /pagamentos/item/:pro/fornecedores?agn=
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, FileSpreadsheet, ExternalLink } from 'lucide-react';
import * as XLSX from 'xlsx';
import { api } from '../../api/client';

const fmt  = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtP = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 4 });
const fmtN = v => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const dBR  = s => s ? s.split('-').reverse().join('/') : '—';
const SIT_PED = { PB: 'atendido', PA: 'aberto/aprovado', AA: 'em aprovação', PC: 'cancelado', PR: 'reprovado', PE: 'encerrado' };

export default function ModalAlternativos({ produto, descricao, agn, onClose }) {
  const nav = useNavigate();
  const [r, setR] = useState(null); const [erro, setErro] = useState('');
  useEffect(() => { setR(null); setErro(''); api.pagItemFornecedores(produto, agn).then(setR).catch(e => setErro(e.message || 'Erro ao carregar')); }, [produto, agn]);
  useEffect(() => { const h = e => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);

  const ref = r?.preco_atual || null;
  const diff = p => (ref && p) ? Math.round((p / ref - 1) * 1000) / 10 : null;

  function exportXlsx() {
    const linhas = r.fornecedores.map(f => ({
      Fornecedor: f.nome, Codigo: f.agn_id, CNPJ: f.cnpj, UF: f.uf, Municipio: f.municipio, Atual: f.atual ? 'sim' : '',
      'Pedidos 24m': f.pedidos, 'Qtd 24m': f.qtd, 'Valor 24m': f.valor, 'Preco medio': f.preco_medio, 'Menor preco': f.preco_min, 'Maior preco': f.preco_max,
      'Primeira compra': f.primeira_compra, 'Ultimo pedido': f.ultimo.pedido, Filial: f.ultimo.fil_id, Emissao: f.ultimo.data,
      Situacao: SIT_PED[f.ultimo.situacao] || f.ultimo.situacao, 'Cond. pagto': f.ultimo.cond_nome || f.ultimo.cond, Contato: f.ultimo.contato,
      Transportadora: f.ultimo.transportadora, Qtd: f.ultimo.qtd, Un: f.ultimo.un, 'Ultimo preco': f.ultimo.preco, Desconto: f.ultimo.desconto,
      'IPI %': f.ultimo.perc_ipi, IPI: f.ultimo.ipi, 'ICMS %': f.ultimo.perc_icms, ICMS: f.ultimo.icms, 'ICMS ST': f.ultimo.icms_st, Frete: f.ultimo.frete,
      'Total item': f.ultimo.total_item, 'Itens no pedido': f.ultimo.pedido_itens, 'Total pedido': f.ultimo.pedido_total
    }));
    const ws = XLSX.utils.json_to_sheet(linhas); const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Fornecedores');
    XLSX.writeFile(wb, `fornecedores-item-${produto}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-6xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold text-prim-400 truncate">Fornecedores do item · {r?.descricao || descricao || `produto ${produto}`} <span className="text-xs text-gray-500 font-mono ml-1">{produto}</span></div>
            <div className="text-xs text-gray-500">pedidos de compra dos últimos 24 meses (sem cancelados e reprovados) · preço = valor unitário do pedido, sem IPI/ICMS-ST{ref ? ` · comparação com o último preço do fornecedor atual (${fmtP(ref)})` : ''}</div>
          </div>
          {r && <button className="btn-ghost text-xs flex items-center gap-1" onClick={exportXlsx}><FileSpreadsheet size={14} /> Excel</button>}
          <button className="btn-ghost" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="overflow-auto p-4 space-y-3">
          {erro && <div className="bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div>}
          {!r && !erro && <div className="text-gray-400 text-sm">Carregando fornecedores...</div>}
          {r && r.fornecedores.length === 0 && <div className="text-gray-500 text-sm">Nenhum pedido deste item nos últimos 24 meses.</div>}
          {r && r.fornecedores.map(f => {
            const u = f.ultimo, d = f.atual ? null : diff(u.preco);
            return (
              <div key={f.agn_id} className={`rounded border ${f.atual ? 'border-prim-500 bg-prim-500/5' : 'border-ink-700 bg-ink-900/40'} p-3`}>
                <div className="flex items-start gap-3 flex-wrap">
                  <div className="flex-1 min-w-[260px]">
                    <div className="font-semibold text-gray-100 flex items-center gap-2">
                      {f.nome}
                      {f.atual && <span className="text-[10px] uppercase tracking-wide bg-prim-500/20 text-prim-300 rounded px-1.5 py-0.5">fornecedor atual</span>}
                      {!f.atual && <button className="text-gray-500 hover:text-prim-400" title="abrir a ficha deste fornecedor" onClick={() => { onClose(); nav(`/pagamentos/fornecedor/${f.agn_id}`); }}><ExternalLink size={13} /></button>}
                    </div>
                    <div className="text-xs text-gray-400">
                      cód. {f.agn_id}{f.fantasia && f.fantasia !== f.nome ? ` · ${f.fantasia}` : ''} · CNPJ <span className="font-mono">{f.cnpj || '—'}</span>
                      {!f.cnpj_ok && f.cnpj && <span className="text-amber-400"> (não validado)</span>}
                      {(f.municipio || f.uf) && ` · ${[f.municipio, f.uf].filter(Boolean).join('/')}`}{f.email && ` · ${f.email}`}
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-2 text-center">
                    {[['Último preço', `${fmtP(u.preco)}${u.un ? '/' + u.un : ''}`, d], ['Preço médio 24m', fmtP(f.preco_medio)], ['Faixa de preço', `${fmtP(f.preco_min)} – ${fmtP(f.preco_max)}`], ['Comprado 24m', fmt(f.valor)]].map(([l, v, dd]) => (
                      <div key={l} className="bg-ink-900 rounded px-2 py-1.5 min-w-[120px]">
                        <div className="text-[10px] text-gray-500">{l}</div>
                        <div className="text-sm font-bold font-mono text-gray-200">{v}</div>
                        {dd != null && <div className={`text-[10px] font-mono ${dd > 0 ? 'text-rose-400' : dd < 0 ? 'text-emerald-400' : 'text-gray-500'}`}>{dd > 0 ? '+' : ''}{dd.toLocaleString('pt-BR')}% vs atual</div>}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="text-[11px] text-gray-500 mt-1">{fmtN(f.pedidos)} pedido(s) · {fmtN(f.qtd)} {u.un} em 24 meses · primeira compra {dBR(f.primeira_compra)}</div>
                <div className="mt-2 border-t border-ink-700 pt-2">
                  <div className="text-xs font-semibold text-gray-300 mb-1">Último pedido: <span className="font-mono">{u.pedido}</span> · filial {u.fil_id} · {dBR(u.data)} · {SIT_PED[u.situacao] || u.situacao}</div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1 text-xs">
                    <Campo l="Quantidade" v={`${fmtN(u.qtd)} ${u.un}`} />
                    <Campo l="Preço unitário" v={fmtP(u.preco)} />
                    <Campo l="Desconto no item" v={fmt(u.desconto)} />
                    <Campo l="Total do item" v={fmt(u.total_item)} forte />
                    <Campo l="IPI" v={`${fmtN(u.perc_ipi)}% · ${fmt(u.ipi)}`} />
                    <Campo l="ICMS" v={`${fmtN(u.perc_icms)}% · ${fmt(u.icms)}`} />
                    <Campo l="ICMS ST" v={fmt(u.icms_st)} />
                    <Campo l="Frete no item" v={fmt(u.frete)} />
                    <Campo l="Condição de pagamento" v={u.cond_nome ? `${u.cond_nome}${u.cond_parcelas ? ` (${u.cond_parcelas} parc.)` : ''}` : (u.cond || '—')} />
                    <Campo l="Contato" v={u.contato || '—'} />
                    <Campo l="Transportadora" v={u.transportadora || '—'} />
                    <Campo l="Validade" v={u.validade_ini || u.validade_fim ? `${dBR(u.validade_ini)} a ${dBR(u.validade_fim)}` : '—'} />
                    <Campo l="Itens no pedido" v={fmtN(u.pedido_itens)} />
                    <Campo l="Mercadoria do pedido" v={fmt(u.pedido_mercadoria)} />
                    <Campo l="Descontos / frete do pedido" v={`${fmt(u.pedido_descontos)} / ${fmt(u.pedido_frete)}`} />
                    <Campo l="Total do pedido" v={fmt(u.pedido_total)} forte />
                    {(u.marca || u.referencia) && <Campo l="Marca / referência" v={[u.marca, u.referencia].filter(Boolean).join(' · ')} />}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Campo({ l, v, forte }) {
  return <div><span className="text-gray-500">{l}: </span><span className={`font-mono ${forte ? 'text-gray-100 font-semibold' : 'text-gray-300'}`}>{v}</span></div>;
}
