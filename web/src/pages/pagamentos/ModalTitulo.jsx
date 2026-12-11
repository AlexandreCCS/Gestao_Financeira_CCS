// [11/12/2026 macmini] Abrir o titulo (devolutiva da Quality: "abrir o titulo - titulos em aberto e ultimos pagamentos").
// Documento e parcelas, nota fiscal de origem (chave de acesso), baixas com forma e conta, rateio por classe / centro de custo / projeto.
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, FileText, Copy } from 'lucide-react';
import { api } from '../../api/client';

const fmt = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dBR = d => (d ? d.slice(0, 10).split('-').reverse().join('/') : '—');

export default function ModalTitulo({ lancto, onClose }) {
  const nav = useNavigate();
  const [t, setT] = useState(null); const [erro, setErro] = useState('');
  useEffect(() => { setT(null); setErro(''); if (lancto) api.pagTitulo(lancto).then(setT).catch(e => setErro(e.message || 'Erro ao carregar o título')); }, [lancto]);
  useEffect(() => { const h = e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }; window.addEventListener('keydown', h, true); return () => window.removeEventListener('keydown', h, true); }, [onClose]);
  if (!lancto) return null;
  const Campo = ({ l, v, mono, cls = '' }) => (<div><div className="text-[10px] uppercase text-gray-500">{l}</div><div className={`text-sm ${mono ? 'font-mono' : ''} text-gray-200 ${cls}`}>{v ?? '—'}</div></div>);
  return (
    <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-5xl max-h-[92vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-3">
          <FileText size={18} className="text-prim-400" />
          <div className="flex-1">
            <div className="text-sm font-semibold text-prim-400">{t ? `Título ${t.documento}-${t.parcela} · ${t.tipo_desc || t.tipo}` : 'Título'}</div>
            {t && <div className="text-xs text-gray-400">
              <span className="hover:underline cursor-pointer text-gray-300" onClick={() => { onClose(); nav(`/pagamentos/fornecedor/${t.agn_id}`); }}>{t.fornecedor}</span>
              {' '}· cód. {t.agn_id}{t.cnpj ? ` · ${t.cnpj}` : ''} · filial {t.fil_id} · lançamento {t.lancto}</div>}
          </div>
          {t && <span className={`px-2 py-0.5 rounded text-xs font-semibold ${t.situacao === 'Pago' ? 'bg-emerald-900/50 text-emerald-300' : t.situacao === 'Pago parcial' ? 'bg-amber-900/50 text-amber-300' : 'bg-rose-900/40 text-rose-300'}`}>{t.situacao}</span>}
          {t && <span className={`px-2 py-0.5 rounded text-xs font-semibold ${t.fiscal.sigla ? 'bg-sky-900/50 text-sky-300' : 'bg-ink-700 text-gray-300'}`} title={t.fiscal.sigla ? 'Título de nota de entrada lançada no Mega' : 'Sem nota fiscal de entrada (recibo, despesa, adiantamento, guia)'}>{t.fiscal.visao}{t.fiscal.sigla ? ` · ${t.fiscal.sigla}` : ''}</span>}
          <button className="btn-ghost" onClick={onClose}><X size={16} /></button>
        </div>
        {erro && <div className="m-4 bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div>}
        {!t && !erro && <div className="p-6 text-sm text-gray-400">Carregando…</div>}
        {t && (
          <div className="overflow-auto p-4 space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
              <Campo l="Valor" v={fmt(t.valor)} mono /><Campo l="Saldo" v={fmt(t.saldo)} mono cls={t.saldo > 0 ? 'text-rose-300' : ''} /><Campo l="Pago" v={fmt(t.pago)} mono />
              <Campo l="Emissão" v={dBR(t.emissao)} mono /><Campo l="Entrada" v={dBR(t.entrada)} mono /><Campo l="Vencimento" v={dBR(t.vencto)} mono />
              <Campo l="Prorrogado" v={t.prorrogado && t.prorrogado !== t.vencto ? dBR(t.prorrogado) : '—'} mono />
              <Campo l="Vence (dia útil)" v={dBR(t.dia_util)} mono />
              <Campo l={t.saldo > 0 ? 'Atraso hoje' : 'Atraso no pagamento'} v={t.atraso == null ? '—' : t.atraso > 0 ? `${t.atraso} dia(s)` : t.atraso === 0 ? 'no dia' : `${-t.atraso} dia(s) antes`} cls={t.atraso > 0 ? 'text-amber-300' : 'text-emerald-300'} />
              <Campo l="Reconhecido" v={t.reconhecido ? 'sim' : 'não'} /><Campo l="Aprovado" v={t.aprovado ? 'sim' : 'não'} /><Campo l="Incluído em" v={t.incluido_em ? `${dBR(t.incluido_em)} ${t.incluido_em.slice(11)}` : '—'} mono />
            </div>
            {t.historico && <div className="text-xs text-gray-400"><span className="text-gray-500 uppercase text-[10px]">Histórico </span>{t.historico}</div>}

            <div className="grid md:grid-cols-2 gap-4">
              <div className="bg-ink-900 rounded p-3 text-xs space-y-1">
                <div className="text-gray-400 font-semibold mb-1">Documento de origem</div>
                <div>Documento {t.documento_origem.numero ?? '—'} · tipo {t.documento_origem.tipo || '—'}{t.documento_origem.serie ? ` · série ${t.documento_origem.serie}` : ''}</div>
                <div>Emissão {dBR(t.documento_origem.emissao)} · valor {fmt(t.documento_origem.valor)}{t.documento_origem.parcelas ? ` · ${t.documento_origem.parcelas} parcela(s)` : ''}</div>
                {t.fiscal.nota && <div>Nota fiscal {t.fiscal.nota}{t.fiscal.sigla ? ` (${t.fiscal.sigla})` : ''}{t.fiscal.pedido ? ` · pedido de compra ${t.fiscal.pedido}` : ''}</div>}
                {t.fiscal.chave && <div className="font-mono text-[11px] text-gray-300 break-all flex items-start gap-1">chave {t.fiscal.chave}
                  <button className="text-gray-500 hover:text-prim-400" title="copiar a chave" onClick={() => navigator.clipboard?.writeText(t.fiscal.chave)}><Copy size={12} /></button></div>}
                {!t.fiscal.nota && <div className="text-gray-500">Sem nota fiscal de entrada no Mega: entra na visão PRO.</div>}
                {t.codigo_barras && <div className="font-mono text-[11px] text-gray-400 break-all">boleto {t.codigo_barras}</div>}
              </div>
              <div className="bg-ink-900 rounded p-3 text-xs">
                <div className="text-gray-400 font-semibold mb-1">Parcelas do documento</div>
                <table className="w-full"><thead className="text-gray-500"><tr><th className="text-left">Parc.</th><th className="text-center">Vencto</th><th className="text-right">Valor</th><th className="text-right">Saldo</th></tr></thead>
                  <tbody>{t.parcelas.map(p => (
                    <tr key={p.lancto} className={p.atual ? 'text-prim-300 font-semibold' : 'text-gray-300'}><td className="font-mono">{p.parcela}</td><td className="text-center font-mono">{dBR(p.prorrogado || p.vencto)}</td>
                      <td className="text-right font-mono">{fmt(p.valor)}</td><td className="text-right font-mono">{p.saldo > 0 ? fmt(p.saldo) : 'pago'}</td></tr>))}
                    {!t.parcelas.length && <tr><td colSpan={4} className="text-gray-500 py-1">—</td></tr>}</tbody></table>
              </div>
            </div>

            <div>
              <div className="text-xs text-gray-400 font-semibold mb-1">Baixas (pagamentos)</div>
              <table className="w-full text-xs"><thead className="bg-ink-900/70 text-gray-500 uppercase"><tr>
                <th className="text-left p-1.5">Data</th><th className="text-right p-1.5">Valor</th><th className="text-left p-1.5">Forma de pagamento</th><th className="text-left p-1.5">Conta que pagou</th><th className="text-left p-1.5">Histórico</th></tr></thead>
                <tbody>{t.baixas.map(b => (
                  <tr key={b.lancto} className="border-t border-ink-700 text-gray-300"><td className="p-1.5 font-mono">{dBR(b.data)}</td><td className="p-1.5 text-right font-mono">{fmt(b.valor)}</td>
                    <td className="p-1.5">{b.forma || '—'}</td><td className="p-1.5">{b.conta || '—'}</td><td className="p-1.5 text-gray-500">{b.historico}</td></tr>))}
                  {!t.baixas.length && <tr><td colSpan={5} className="p-2 text-gray-500">Nenhuma baixa: título em aberto.</td></tr>}</tbody></table>
            </div>

            <div>
              <div className="text-xs text-gray-400 font-semibold mb-1">Classe financeira · centro de custo · projeto</div>
              <table className="w-full text-xs"><thead className="bg-ink-900/70 text-gray-500 uppercase"><tr>
                <th className="text-left p-1.5">Classe financeira</th><th className="text-left p-1.5">Centro de custo</th><th className="text-left p-1.5">Projeto</th><th className="text-right p-1.5">Valor</th><th className="text-right p-1.5">%</th></tr></thead>
                <tbody>{t.rateio.map((r, i) => (
                  <tr key={i} className="border-t border-ink-700 text-gray-300"><td className="p-1.5">{r.classe}<span className="text-gray-500 font-mono ml-1">{r.classe_cod}</span></td>
                    <td className="p-1.5">{r.centro_custo}<span className="text-gray-500 font-mono ml-1">{r.cc_cod}</span></td><td className="p-1.5">{r.projeto}<span className="text-gray-500 font-mono ml-1">{r.projeto_cod}</span></td>
                    <td className="p-1.5 text-right font-mono">{fmt(r.valor)}</td><td className="p-1.5 text-right font-mono">{t.valor ? (r.valor / t.valor * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%' : '—'}</td></tr>))}
                  {!t.rateio.length && <tr><td colSpan={5} className="p-2 text-gray-500">Sem classificação no Mega.</td></tr>}</tbody></table>
            </div>
          </div>
        )}
        <div className="px-4 py-2 border-t border-ink-700 text-[11px] text-gray-500">Clique no fornecedor para abrir a ficha. Esc fecha.</div>
      </div>
    </div>
  );
}
