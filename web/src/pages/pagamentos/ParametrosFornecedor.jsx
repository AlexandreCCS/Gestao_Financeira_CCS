// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Inteligencia de Pagamentos > Parametros do score (admin).
// Pesos, faixas e normalizacoes em linguagem de negocio. Salvar recalcula o score na hora.
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Save } from 'lucide-react';
import { api } from '../../api/client';

const META = {
  PESO_DEPENDENCIA:  { rotulo: 'Peso · dependência de suprimento', ajuda: 'Participação do fornecedor no que a Quality pagou em 12 meses.', unidade: 'fração' },
  PESO_EXPOSICAO:    { rotulo: 'Peso · exposição financeira', ajuda: 'Saldo em aberto frente às compras mensais e parcela vencida.', unidade: 'fração' },
  PESO_COMPORTAMENTO:{ rotulo: 'Peso · comportamento da Quality com ele', ajuda: 'Atraso médio e fração paga fora do prazo.', unidade: 'fração' },
  PESO_CONDICOES:    { rotulo: 'Peso · condições comerciais', ajuda: 'Neutro (0,5) até a fase 2.', unidade: 'fração' },
  PESO_CADASTRO:     { rotulo: 'Peso · sinais cadastrais e fiscais', ajuda: 'Neutro (0,5) até a fase 2.', unidade: 'fração' },
  FAIXA_A: { rotulo: 'Classe A a partir de', unidade: 'pontos' }, FAIXA_B: { rotulo: 'Classe B a partir de', unidade: 'pontos' },
  FAIXA_C: { rotulo: 'Classe C a partir de', unidade: 'pontos' }, FAIXA_D: { rotulo: 'Classe D a partir de (abaixo, E)', unidade: 'pontos' },
  NORM_SHARE_DEP:    { rotulo: 'Participação que já vale dependência máxima', ajuda: 'Ex.: 0,10 = fornecedor com 10% dos pagamentos tem dependência 1,0.', unidade: 'fração' },
  NORM_EXPO_MESES:   { rotulo: 'Meses de compra que valem exposição máxima', ajuda: 'Saldo igual a N meses de compras = exposição 1,0.', unidade: 'meses' },
  NORM_ATRASO_MEDIO: { rotulo: 'Atraso médio que vale comportamento máximo', unidade: 'dias' },
  NORM_SALDO_MAT:    { rotulo: 'Saldo a partir do qual a exposição conta por inteiro', ajuda: 'Abaixo disso a exposição é reduzida proporcionalmente (materialidade).', unidade: 'R$' },
  NORM_QT_PAG_MIN:   { rotulo: 'Pagamentos mínimos para o comportamento valer cheio', ajuda: 'Com poucos pagamentos o componente é puxado para o neutro.', unidade: 'pagamentos' }
};

export default function ParametrosFornecedor() {
  const nav = useNavigate();
  const [par, setPar] = useState(null);
  const [erro, setErro] = useState(''); const [ok, setOk] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { api.pagParametros().then(setPar).catch(e => setErro(e.message)); }, []);
  if (erro && !par) return <div className="p-6 text-red-200 text-sm">{erro}</div>;
  if (!par) return <div className="p-6 text-gray-400 text-sm">Carregando...</div>;
  const somaPesos = par.filter(p => p.chave.startsWith('PESO_')).reduce((s, p) => s + Number(p.valor || 0), 0);
  const pesosOk = Math.abs(somaPesos - 1) < 0.001;
  async function salvar() {
    setBusy(true); setErro(''); setOk('');
    try { const r = await api.pagSalvarParametros(par.map(p => ({ chave: p.chave, valor: Number(p.valor) }))); setOk(`${r.atualizados} parâmetro(s) salvos e score recalculado.`); }
    catch (e) { setErro(e.message || 'Erro ao salvar'); } finally { setBusy(false); }
  }
  return (
    <div className="p-6 space-y-5 max-w-3xl mx-auto">
      <div className="flex items-center gap-3">
        <button className="btn-ghost" onClick={() => nav('/pagamentos/carteira')}><ArrowLeft size={16} /></button>
        <div><h1 className="text-xl font-bold text-prim-400">Parâmetros do score de fornecedor</h1><p className="text-sm text-gray-400">Os pesos precisam somar 1,0. Salvar recalcula o score de todos os fornecedores.</p></div>
      </div>
      {erro && <div className="bg-red-900/40 text-red-200 text-sm rounded p-3">{erro}</div>}
      {ok && <div className="bg-emerald-900/40 text-emerald-200 text-sm rounded p-3">{ok}</div>}
      <div className="card divide-y divide-ink-700">
        {par.map((p, i) => { const m = META[p.chave] || { rotulo: p.chave }; return (
          <div key={p.chave} className="p-3 flex items-center gap-3">
            <div className="flex-1"><div className="text-sm text-gray-200">{m.rotulo}</div><div className="text-xs text-gray-500">{m.ajuda || p.descricao}</div></div>
            <input type="number" step="any" className="bg-ink-900 border border-ink-700 rounded px-2 py-1 text-sm font-mono w-32 text-right" value={p.valor}
                   onChange={e => { const v = [...par]; v[i] = { ...p, valor: e.target.value }; setPar(v); }} />
            <span className="text-xs text-gray-500 w-20">{m.unidade || ''}</span>
          </div>); })}
      </div>
      <div className="flex items-center gap-3">
        <span className={`text-xs ${pesosOk ? 'text-emerald-400' : 'text-rose-400'}`}>soma dos pesos: {somaPesos.toFixed(2)}</span>
        <button className="btn ml-auto" disabled={busy || !pesosOk} onClick={salvar}><Save size={16} /> {busy ? 'Salvando...' : 'Salvar e recalcular'}</button>
      </div>
    </div>
  );
}
