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
  f.fil.length ? `empresas: ${rotuloFiliais(f.fil, cacheFiliais || [])}` : 'todas as filiais',
  f.grupo ? 'com grupo' : null,
  f.fisco ? 'com impostos' : null,
  (f.de || f.ate) ? `${f.base === 'E' ? 'emissão' : 'vencimento'} ${f.de ? f.de.split('-').reverse().join('/') : '…'} a ${f.ate ? f.ate.split('-').reverse().join('/') : '…'}` : null
].filter(Boolean).join(' · ');

// [29/12/2026 macbook] lista de filiais (com empresa = CNPJ raiz) vinda da API, com cache no modulo
export function useFiliais() {
  const [filiais, setFiliais] = useState(cacheFiliais || []);
  useEffect(() => { if (cacheFiliais) { setFiliais(cacheFiliais); return; } api.pagFiliais().then(r => { cacheFiliais = r; setFiliais(r); }).catch(() => {}); }, []);
  return filiais;
}
// nome curto da empresa para rotulos: "QUALITY IND DE ESQUADRIAS..." -> "QUALITY"
export const nomeCurto = s => { const t = String(s || '').trim(); const c = t.split(/\s+(?:IND\b|INDUSTRIA\b|INDÚSTRIA\b|COM\b|COMERCIO\b|COMÉRCIO\b|DIST\b|DISTRIBUIDORA\b|LTDA\b|EIRELI\b|ME\b|UNIPESSOAL\b|ADMINISTRADORA\b|-\s)/i)[0].trim(); return (c || t).slice(0, 24); };
export const agrupaEmpresas = filiais => { const m = new Map(); for (const f of filiais) { const g = m.get(f.empresa_id) || { id: f.empresa_id, nome: f.empresa_nome || f.nome, filiais: [] }; g.filiais.push(f); m.set(f.empresa_id, g); } return [...m.values()]; };
// rotulo das filiais selecionadas: empresas inteiras pelo nome, o resto pelo codigo
export function rotuloFiliais(sel, filiais) {
  if (!sel.length) return 'todas';
  const usados = new Set(), partes = [];
  for (const g of agrupaEmpresas(filiais || [])) {
    const ids = g.filiais.map(f => String(f.fil_id));
    if (g.filiais.length > 1 && ids.every(i => sel.includes(i))) { partes.push(nomeCurto(g.nome)); ids.forEach(i => usados.add(i)); }
  }
  const soltas = sel.filter(i => !usados.has(i));
  if (soltas.length) partes.push(soltas.length <= 3 ? soltas.join(', ') : `${soltas.length} filiais`);
  const t = partes.join(' + ');
  return t.length > 40 ? `${sel.length} filiais` : t;
}

// seletor de empresas/filiais em dois niveis: empresa (marca todas as filiais dela) > filial. sel = ['200','400'] (strings); onChange(novaLista)
// [29/12/2026 macbook] devolutiva da Quality de 15/12, topico 2 ("selecionar empresa (agrupando ou nao) x grupo"): antes era uma lista
// chapada de 27 codigos com nomes repetidos; escolher "a Freedom" exigia marcar 7 filiais uma a uma.
export function SeletorFiliais({ sel, onChange }) {
  const filiais = useFiliais();
  const [abre, setAbre] = useState(false);
  const [busca, setBusca] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    if (!abre) return;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setAbre(false); };
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h);
  }, [abre]);
  const empresas = useMemo(() => agrupaEmpresas(filiais), [filiais]);
  const ids = g => g.filiais.map(f => String(f.fil_id));
  const todasDe = g => ids(g).every(i => sel.includes(i));
  const algumaDe = g => ids(g).some(i => sel.includes(i));
  const marcaFil = id => onChange(sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id].sort((a, b) => a - b));
  const marcaEmp = g => { const i = ids(g); onChange(todasDe(g) ? sel.filter(x => !i.includes(x)) : [...new Set([...sel, ...i])].sort((a, b) => a - b)); };
  const q = busca.trim().toLowerCase();
  const casa = f => !q || String(f.fil_id).includes(q) || (f.nome || '').toLowerCase().includes(q) || (f.empresa_nome || '').toLowerCase().includes(q);
  return (
    <div className="relative" ref={ref}>
      <button className="bg-ink-800 hover:bg-ink-700 text-gray-300 rounded px-3 py-1" onClick={() => setAbre(a => !a)} title="Escolha uma empresa inteira (todas as filiais dela) ou filiais avulsas. Vazio = todas.">
        Empresas: {rotuloFiliais(sel, filiais)} ▾
      </button>
      {abre && (
        <div className="absolute z-40 mt-1 w-[26rem] max-h-96 overflow-auto bg-ink-900 border border-ink-700 rounded shadow-xl p-2 space-y-0.5">
          <div className="flex items-center gap-2 px-1 pb-1 border-b border-ink-700 mb-1">
            <input autoFocus className="flex-1 bg-ink-800 text-gray-300 rounded px-2 py-0.5 outline-none" placeholder="buscar empresa ou filial…" value={busca} onChange={e => setBusca(e.target.value)} />
            <button className="text-prim-400 hover:underline" onClick={() => onChange([])}>todas</button>
            <button className="text-gray-400 hover:underline" onClick={() => setAbre(false)}>fechar</button>
          </div>
          {empresas.map(g => {
            const vis = g.filiais.filter(casa); if (!vis.length) return null;
            const multi = g.filiais.length > 1;
            return (
              <div key={g.id}>
                {multi && (
                  <label className="flex items-center gap-2 px-1 py-0.5 rounded hover:bg-ink-800 cursor-pointer font-semibold text-gray-200" title={`marcar ou desmarcar as ${g.filiais.length} filiais de ${g.nome}`}>
                    <input type="checkbox" checked={todasDe(g)} ref={el => { if (el) el.indeterminate = !todasDe(g) && algumaDe(g); }} onChange={() => marcaEmp(g)} />
                    <span className="truncate">{g.nome}</span><span className="text-gray-500 font-normal whitespace-nowrap">({g.filiais.length} filiais)</span>
                  </label>)}
                {vis.map(x => (
                  <label key={x.fil_id} className={`flex items-center gap-2 py-0.5 rounded hover:bg-ink-800 cursor-pointer ${multi ? 'pl-6 pr-1' : 'px-1'}`} title={x.cnpj ? `${x.razao} · CNPJ ${x.cnpj}` : x.razao || x.nome}>
                    <input type="checkbox" checked={sel.includes(String(x.fil_id))} onChange={() => marcaFil(String(x.fil_id))} />
                    <span className="font-mono text-gray-400 w-10">{x.fil_id}</span><span className="text-gray-300 truncate">{x.nome}</span>
                  </label>))}
              </div>);
          })}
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
