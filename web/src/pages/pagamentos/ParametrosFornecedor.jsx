// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Inteligencia de Pagamentos > Parametros do score (admin).
// Pesos, faixas e normalizacoes em linguagem de negocio. Salvar recalcula o score na hora.
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Save } from 'lucide-react';
import { api } from '../../api/client';

const META = {
  PESO_DEPENDENCIA:  { grupo: 'Pesos dos fatores (somam 1,0)', rotulo: 'Peso · dependência de suprimento', ajuda: 'Quanto a Quality depende do fornecedor: participação dele nas compras de 12 meses e falta de fornecedores alternativos para os itens.', unidade: 'fração' },
  PESO_EXPOSICAO:    { grupo: 'Pesos dos fatores (somam 1,0)', rotulo: 'Peso · exposição financeira', ajuda: 'Quanto a Quality deve a ele: saldo em aberto frente às compras mensais e parcela já vencida.', unidade: 'fração' },
  PESO_COMPORTAMENTO:{ grupo: 'Pesos dos fatores (somam 1,0)', rotulo: 'Peso · comportamento da Quality com ele', ajuda: 'Como a Quality paga esse fornecedor: atraso médio e fração paga fora do prazo.', unidade: 'fração' },
  PESO_CONDICOES:    { grupo: 'Pesos dos fatores (somam 1,0)', rotulo: 'Peso · condições comerciais', ajuda: 'Custo de atrasar (juros e multa pagos), ganho por antecipar (descontos obtidos) e prazo negociado curto.', unidade: 'fração' },
  PESO_CADASTRO:     { grupo: 'Pesos dos fatores (somam 1,0)', rotulo: 'Peso · sinais cadastrais', ajuda: 'CNPJ não validado no cadastro, títulos não reconhecidos e cadastro sem atualização há anos.', unidade: 'fração' },
  FAIXA_A: { grupo: 'Faixas das classes', rotulo: 'Classe A (estratégico) a partir de', ajuda: 'Calibrado em 04/12/2026 pelos percentis da base: cerca de 3% dos fornecedores.', unidade: 'pontos' },
  FAIXA_B: { grupo: 'Faixas das classes', rotulo: 'Classe B (importante) a partir de', ajuda: 'Cerca de 10% dos fornecedores ficam em A ou B.', unidade: 'pontos' },
  FAIXA_C: { grupo: 'Faixas das classes', rotulo: 'Classe C (regular) a partir de', ajuda: 'Cerca de 30% dos fornecedores ficam de A a C.', unidade: 'pontos' },
  FAIXA_D: { grupo: 'Faixas das classes', rotulo: 'Classe D (atenção) a partir de', ajuda: 'Abaixo deste valor o fornecedor fica na classe E (pouca dependência).', unidade: 'pontos' },
  NORM_SHARE_DEP:    { grupo: 'Dependência', rotulo: 'Participação nas compras que já vale dependência máxima', ajuda: 'Fração das compras de 12 meses. Ex.: 0,10 = um fornecedor com 10% das compras tem dependência cheia (1,0); com 5%, metade.', unidade: 'fração' },
  NORM_ALTERNATIVOS: { grupo: 'Dependência', rotulo: 'Fornecedores alternativos que zeram a dependência por falta de opção', ajuda: 'Média de outros fornecedores dos mesmos itens nos últimos 24 meses. Com 0 alternativos a parcela vale 1,0; a partir deste número vale 0.', unidade: 'fornecedores' },
  NORM_EXPO_MESES:   { grupo: 'Exposição', rotulo: 'Meses de compra que valem exposição máxima', ajuda: 'Saldo em aberto igual a N meses de compras = exposição cheia (1,0).', unidade: 'meses' },
  NORM_SALDO_MAT:    { grupo: 'Exposição', rotulo: 'Saldo a partir do qual a exposição conta por inteiro', ajuda: 'Materialidade: abaixo deste saldo a exposição é reduzida proporcionalmente, para um fornecedor de R$ 100 não pesar como um de R$ 1 milhão.', unidade: 'R$' },
  NORM_ATRASO_MEDIO: { grupo: 'Comportamento da Quality', rotulo: 'Atraso médio que vale comportamento máximo', ajuda: 'Dias de atraso médio da Quality com o fornecedor a partir dos quais o fator vale 1,0.', unidade: 'dias' },
  NORM_QT_PAG_MIN:   { grupo: 'Comportamento da Quality', rotulo: 'Pagamentos mínimos para o comportamento valer cheio', ajuda: 'Com menos pagamentos que isso no ano, o fator é puxado para o neutro (0,5), para não julgar por 1 ou 2 títulos.', unidade: 'pagamentos' },
  NORM_JUROS_PCT:    { grupo: 'Condições comerciais', rotulo: 'Juros e multa pagos que valem custo de atraso máximo', ajuda: 'Fração do total pago no ano. Ex.: 0,01 = quando juros e multa chegam a 1% do que foi pago, o custo de atrasar vale 1,0.', unidade: 'fração' },
  NORM_DESC_PCT:     { grupo: 'Condições comerciais', rotulo: 'Descontos obtidos que valem ganho por antecipar máximo', ajuda: 'Fração do total pago no ano. Ex.: 0,03 = descontos de 3% do pago valem 1,0 (vale a pena antecipar esse fornecedor).', unidade: 'fração' },
  NORM_PRAZO_NEG:    { grupo: 'Condições comerciais', rotulo: 'Prazo negociado que zera a pressão de prazo', ajuda: 'Dias entre emissão e vencimento. Prazo 0 (à vista) = pressão 1,0; a partir deste prazo a pressão é 0.', unidade: 'dias' },
  NORM_CAD_ANOS:     { grupo: 'Sinais cadastrais', rotulo: 'Anos sem atualização que marcam o cadastro como desatualizado', ajuda: 'Conta a data da última atualização cadastral no Mega. Sem data nenhuma também conta como desatualizado.', unidade: 'anos' }
};
const ORDEM = Object.keys(META);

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
        {[...par].sort((x, y) => (ORDEM.indexOf(x.chave) + 1 || 99) - (ORDEM.indexOf(y.chave) + 1 || 99)).map((p, idx, arr) => {
          const i = par.indexOf(p); const m = META[p.chave] || { rotulo: p.chave, grupo: 'Outros' };
          const novoGrupo = idx === 0 || (META[arr[idx - 1].chave]?.grupo || 'Outros') !== (m.grupo || 'Outros');
          return (
          <React.Fragment key={p.chave}>
            {novoGrupo && <div className="px-3 pt-3 pb-1 text-xs font-semibold uppercase tracking-wider text-prim-400 bg-ink-900/40">{m.grupo || 'Outros'}</div>}
            <div className="p-3 flex items-center gap-3">
              <div className="flex-1"><div className="text-sm text-gray-200">{m.rotulo}</div><div className="text-xs text-gray-500">{m.ajuda || p.descricao}</div></div>
              <input type="number" step="any" className="bg-ink-900 border border-ink-700 rounded px-2 py-1 text-sm font-mono w-32 text-right" value={p.valor}
                     onChange={e => { const v = [...par]; v[i] = { ...p, valor: e.target.value }; setPar(v); }} />
              <span className="text-xs text-gray-500 w-24">{m.unidade || ''}{m.unidade === 'fração' && Number(p.valor) <= 1 ? ` (${Math.round(Number(p.valor) * 1000) / 10}%)` : ''}</span>
            </div>
          </React.Fragment>); })}
      </div>
      <div className="flex items-center gap-3">
        <span className={`text-xs ${pesosOk ? 'text-emerald-400' : 'text-rose-400'}`}>soma dos pesos: {somaPesos.toFixed(2)}</span>
        <button className="btn ml-auto" disabled={busy || !pesosOk} onClick={salvar}><Save size={16} /> {busy ? 'Salvando...' : 'Salvar e recalcular'}</button>
      </div>
    </div>
  );
}
