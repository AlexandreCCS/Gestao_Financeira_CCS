// [11/12/2026 macmini] Barra de filtros do BI de Pagamentos (respostas da Quality as perguntas da devolutiva de 08/12):
//   Visao Geral / PRO / Fiscal · empresas (filiais: uma, varias ou todas) · considerar empresas do grupo · periodo por vencimento ou emissao.
// O estado fica na URL (?vis=F&fil=200,400&grupo=S&de=...&ate=...&base=E): recarregar, voltar e trocar de tela mantem o filtro.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Filter, X } from 'lucide-react';
import { api } from '../../api/client';

// [29/12/2026 macbook] fisco=S soma impostos, guias e encargos (orgaos arrecadadores e contas de tributo), que por padrao ficam fora
const CHAVES = ['vis', 'fil', 'grupo', 'fisco', 'de', 'ate', 'base'];
let cacheFiliais = null;

export function useFiltroBI() {
  const [sp, setSp] = useSearchParams();
  const f = useMemo(() => ({
    vis: ['P', 'F'].includes(sp.get('vis')) ? sp.get('vis') : 'G',
    fil: (sp.get('fil') || '').split(',').filter(x => /^\d+$/.test(x)),
    grupo: sp.get('grupo') === 'S',
    fisco: sp.get('fisco') === 'S',
    de: sp.get('de') || '', ate: sp.get('ate') || '',
    base: sp.get('base') === 'E' ? 'E' : 'V'
  }), [sp]);
  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (f.vis !== 'G') p.set('vis', f.vis);
    if (f.fil.length) p.set('fil', f.fil.join(','));
    if (f.grupo) p.set('grupo', 'S');
    if (f.fisco) p.set('fisco', 'S');
    if (f.de) p.set('de', f.de);
    if (f.ate) p.set('ate', f.ate);
    if ((f.de || f.ate) && f.base === 'E') p.set('base', 'E');
    return p.toString();
  }, [f]);
  const set = (k, v) => setSp(old => {
    const p = new URLSearchParams(old);
    if (v == null || v === '' || v === false || (Array.isArray(v) && !v.length) || (k === 'vis' && v === 'G') || (k === 'base' && v === 'V')) p.delete(k);
    else p.set(k, Array.isArray(v) ? v.join(',') : v === true ? 'S' : v);
    return p;
  }, { replace: true });
  const limpar = () => setSp(old => { const p = new URLSearchParams(old); CHAVES.forEach(k => p.delete(k)); return p; }, { replace: true });
  const ativo = f.vis !== 'G' || f.fil.length > 0 || f.grupo || f.fisco || !!f.de || !!f.ate;
  return { f, qs, set, limpar, ativo };
}

// texto curto do filtro (para titulos e Excel)
export const descreveFiltroBI = f => [
  { G: 'Geral', P: 'PRO', F: 'Fiscal' }[f.vis],
  f.fil.length ? `filial ${f.fil.join(', ')}` : 'todas as filiais',
  f.grupo ? 'com grupo' : null,
  f.fisco ? 'com impostos' : null,
  (f.de || f.ate) ? `${f.base === 'E' ? 'emissão' : 'vencimento'} ${f.de ? f.de.split('-').reverse().join('/') : '…'} a ${f.ate ? f.ate.split('-').reverse().join('/') : '…'}` : null
].filter(Boolean).join(' · ');

// seletor de empresas/filiais (uma, varias ou todas). sel = ['200','400'] (strings); onChange(novaLista)
export function SeletorFiliais({ sel, onChange }) {
  const [filiais, setFiliais] = useState(cacheFiliais || []);
  const [abre, setAbre] = useState(false);
  const ref = useRef(null);
  useEffect(() => { if (!cacheFiliais) api.pagFiliais().then(r => { cacheFiliais = r; setFiliais(r); }).catch(() => {}); }, []);
  useEffect(() => {
    if (!abre) return;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setAbre(false); };
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h);
  }, [abre]);
  const marca = id => onChange(sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id].sort((a, b) => a - b));
  return (
    <div className="relative" ref={ref}>
      <button className="bg-ink-800 hover:bg-ink-700 text-gray-300 rounded px-3 py-1" onClick={() => setAbre(a => !a)}>
        Empresas: {sel.length ? (sel.length <= 3 ? sel.join(', ') : `${sel.length} filiais`) : 'todas'} ▾
      </button>
      {abre && (
        <div className="absolute z-40 mt-1 w-80 max-h-80 overflow-auto bg-ink-900 border border-ink-700 rounded shadow-xl p-2 space-y-0.5">
          <div className="flex justify-between px-1 pb-1 border-b border-ink-700 mb-1">
            <button className="text-prim-400 hover:underline" onClick={() => onChange([])}>todas</button>
            <button className="text-gray-400 hover:underline" onClick={() => setAbre(false)}>fechar</button>
          </div>
          {filiais.map(x => (
            <label key={x.fil_id} className="flex items-center gap-2 px-1 py-0.5 rounded hover:bg-ink-800 cursor-pointer">
              <input type="checkbox" checked={sel.includes(String(x.fil_id))} onChange={() => marca(String(x.fil_id))} />
              <span className="font-mono text-gray-400 w-10">{x.fil_id}</span><span className="text-gray-300 truncate">{x.nome}</span>
            </label>
          ))}
          {!filiais.length && <div className="text-gray-500 p-2">carregando…</div>}
        </div>
      )}
    </div>);
}

export const btnSeg = on => `px-3 py-1 rounded text-xs transition ${on ? 'bg-prim-600 text-white' : 'bg-ink-800 hover:bg-ink-700 text-gray-300'}`;

export default function FiltroBI({ filtro, nota }) {
  const { f, set, limpar, ativo } = filtro;
  const btn = btnSeg;
  return (
    <div className="card p-3 flex flex-wrap items-center gap-3 text-xs">
      <Filter size={14} className="text-prim-400" />
      <div className="flex gap-1" title="PRO = recibo / sem nota fiscal (impostos, guias e encargos ficam à parte) · Fiscal = título de nota de entrada (NF-e, CT-e, NFS-e) no Mega">
        {[['G', 'Geral'], ['P', 'PRO'], ['F', 'Fiscal']].map(([k, l]) => <button key={k} className={btn(f.vis === k)} onClick={() => set('vis', k)}>{l}</button>)}
      </div>
      <SeletorFiliais sel={f.fil} onChange={v => set('fil', v)} />
      <label className="flex items-center gap-1.5 text-gray-300 cursor-pointer" title="Empresas do grupo (lista interna da Quality). Desmarcado: ficam fora dos números e aparecem só no cartão 'Empresas do grupo'">
        <input type="checkbox" checked={f.grupo} onChange={e => set('grupo', e.target.checked)} /> considerar empresas do grupo
      </label>
      <label className="flex items-center gap-1.5 text-gray-300 cursor-pointer" title="Impostos, guias e encargos (DARF, GNRE, GARE, IPVA, INSS, ISS, IR, PIS/COFINS…) e órgãos arrecadadores (Receita Federal, Sefaz, prefeituras, Detran). Desmarcado: ficam fora dos números, como a folha, e aparecem só no cartão 'Impostos e encargos'">
        <input type="checkbox" checked={f.fisco} onChange={e => set('fisco', e.target.checked)} /> considerar impostos e encargos
      </label>
      <div className="flex items-center gap-1.5 text-gray-400">
        Período
        <select className="bg-ink-800 text-gray-300 rounded px-1.5 py-1" value={f.base} onChange={e => set('base', e.target.value)} title="Data usada para os títulos em aberto. Pagamentos usam a data do pagamento; compras, a data do pedido.">
          <option value="V">vencimento</option><option value="E">emissão</option>
        </select>
        <input type="date" className="bg-ink-800 text-gray-300 rounded px-1.5 py-0.5" value={f.de} onChange={e => set('de', e.target.value)} />
        a
        <input type="date" className="bg-ink-800 text-gray-300 rounded px-1.5 py-0.5" value={f.ate} onChange={e => set('ate', e.target.value)} />
      </div>
      {ativo && <button className="flex items-center gap-1 text-prim-400 hover:underline" onClick={limpar}><X size={12} /> limpar filtros</button>}
      {nota && <div className="w-full text-[11px] text-gray-500">{nota}</div>}
    </div>
  );
}
