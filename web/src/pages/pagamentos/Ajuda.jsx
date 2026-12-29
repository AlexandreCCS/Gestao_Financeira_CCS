// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Inteligencia de Pagamentos > Ajuda.
// Explica o score de fornecedor com um exemplo REAL sorteado (GET /pagamentos/exemplo) e recalcula
// cada componente na tela a partir dos dados brutos e dos parametros vigentes, igual a Ajuda do credito.
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { api, getSession } from '../../api/client';
import { ClasseBadge } from '../credito/CarteiraCredito.jsx';

const fmt  = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct  = v => `${(Number(v || 0) * 100).toFixed(1)}%`;
const r2   = v => Math.round(Number(v || 0) * 100) / 100;
const least1 = v => Math.min(1, Number(v || 0));

export default function AjudaPagamentos() {
  const nav = useNavigate();
  const isAdmin = getSession()?.user?.perm === 'A';
  const [ex, setEx] = useState(null); const [busy, setBusy] = useState(false); const [erro, setErro] = useState('');
  async function sortear() { setBusy(true); setErro(''); try { setEx(await api.pagExemplo()); } catch (e) { setErro(e.message || 'Erro'); } finally { setBusy(false); } }
  useEffect(() => { sortear(); }, []);

  let calc = null;
  if (ex?.disponivel) {
    const d = ex.dados, P = ex.parametros;
    const dep = d.compras_12m > 0
      ? 0.7 * least1(d.share_compras / P.NORM_SHARE_DEP) + 0.3 * (1 - least1((d.media_alt || 0) / P.NORM_ALTERNATIVOS))
      : least1(d.share_pag / P.NORM_SHARE_DEP);
    const expo = d.saldo_total <= 0 ? 0
      : (0.6 * least1(d.saldo_total / Math.max(d.pago_12m / 12 * P.NORM_EXPO_MESES, 1)) + 0.4 * (d.saldo_vencido / d.saldo_total)) * least1(d.saldo_total / P.NORM_SALDO_MAT);
    const bruto = 0.6 * least1(d.atraso_medio / P.NORM_ATRASO_MEDIO) + 0.4 * (1 - d.pct_prazo);
    const comp = d.qt_pag_12m === 0 ? 0.5 : (d.qt_pag_12m / (d.qt_pag_12m + P.NORM_QT_PAG_MIN)) * bruto + (P.NORM_QT_PAG_MIN / (d.qt_pag_12m + P.NORM_QT_PAG_MIN)) * 0.5;
    const cond = d.pago_12m <= 0 ? 0.5
      : 0.5 * least1((d.juros_12m / d.pago_12m) / P.NORM_JUROS_PCT) + 0.3 * least1((d.desc_12m / d.pago_12m) / P.NORM_DESC_PCT) + 0.2 * (1 - least1((d.prazo_neg || 0) / P.NORM_PRAZO_NEG));
    const desatual = !d.dt_ult_atu_cad || (new Date() - new Date(d.dt_ult_atu_cad)) / 86400000 > 365 * P.NORM_CAD_ANOS;
    const cad = 0.4 * (d.status_cgc !== 'C' ? 1 : 0) + 0.4 * d.pct_nr + 0.2 * (desatual ? 1 : 0);
    const score = Math.round(1000 * (P.PESO_DEPENDENCIA * dep + P.PESO_EXPOSICAO * expo + P.PESO_COMPORTAMENTO * comp + P.PESO_CONDICOES * cond + P.PESO_CADASTRO * cad));
    calc = { dep, expo, comp, cond, cad, score, desatual };
  }

  return (
    <div className="p-6 space-y-5 max-w-4xl mx-auto">
      <div className="flex items-center gap-3">
        <button className="btn-ghost" onClick={() => nav(-1)}><ArrowLeft size={16} /></button>
        <div className="flex-1"><h1 className="text-xl font-bold text-prim-400">Como funciona o score de fornecedor</h1>
          <p className="text-sm text-gray-400">0 a 1000. Quanto maior, mais atenção o fornecedor pede: a Quality depende dele, deve muito a ele, costuma atrasá-lo, custa caro atrasar ou o cadastro inspira cuidado. Não é risco de calote.</p></div>
        {isAdmin && <button className="btn-ghost" onClick={() => nav('/pagamentos/parametros')} title="Pesos, faixas e normalizações usados neste cálculo"><SlidersHorizontal size={16} /> Parâmetros do Score</button>}
      </div>

      <div className="card p-4 space-y-3 text-sm text-gray-300">
        <div><b className="text-gray-100">Cinco fatores, somados com pesos ajustáveis</b> (Carteira › Parâmetros do Score). Cada fator vai de 0 a 1.</div>
        <ol className="list-decimal pl-5 space-y-1.5">
          <li><b>Dependência de suprimento (30%)</b>: participação do fornecedor nas compras de 12 meses (pedidos de compra) e falta de fornecedores alternativos para os itens que ele vende. Sem compras no período, usa a participação nos pagamentos.</li>
          <li><b>Exposição financeira (25%)</b>: saldo em aberto frente a N meses de compras e a parcela já vencida, reduzida quando o saldo é pequeno (materialidade).</li>
          <li><b>Comportamento da Quality com ele (20%)</b>: atraso médio com que a Quality paga esse fornecedor e fração paga fora do prazo. Com poucos pagamentos, o fator é puxado para o neutro (0,5).</li>
          <li><b>Condições comerciais (15%)</b>: juros e multa pagos (custo do atraso), descontos obtidos (ganho por antecipar) e prazo negociado curto (pressão).</li>
          <li><b>Sinais cadastrais (10%)</b>: CNPJ não consistente no cadastro do Mega, parcela do saldo em títulos não reconhecidos e cadastro sem atualização há anos.</li>
        </ol>
        <div>Classes (faixas ajustáveis em Parâmetros; calibradas pela própria base em 04/12/2026): <ClasseBadge classe="A" /> estratégico (≥ {ex?.parametros?.FAIXA_A ?? 450}) · <ClasseBadge classe="B" /> importante (≥ {ex?.parametros?.FAIXA_B ?? 320}) · <ClasseBadge classe="C" /> regular (≥ {ex?.parametros?.FAIXA_C ?? 210}) · <ClasseBadge classe="D" /> atenção (≥ {ex?.parametros?.FAIXA_D ?? 140}) · <ClasseBadge classe="E" /> pouca dependência. Como dois fatores raramente chegam a 1 ao mesmo tempo, o score máximo observado fica perto de 700.</div>
        <div className="text-xs text-gray-500">Empresas do grupo, folha de pagamento, impostos e encargos (guias como DARF, GNRE, GARE, IPVA e órgãos arrecadadores como Receita Federal, Sefaz e prefeituras — não são fornecedores) e títulos não reconhecidos ficam fora das médias e da visão de fornecedores; grupo e impostos podem ser somados pelo filtro. Visão PRO = título sem nota fiscal de entrada no Mega (recibo, despesa, adiantamento); Fiscal = com nota. A fotografia é diária (03:35) e o score é recalculado junto. Fonte: contas a pagar, baixas, pedidos de compra e cadastro de agentes do Mega.</div>
      </div>

      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="text-sm font-semibold text-prim-400">Exemplo real, passo a passo</div>
          <button className="btn-ghost" disabled={busy} onClick={sortear}><RefreshCw size={14} /> {busy ? 'Sorteando...' : 'Sortear outro'}</button>
        </div>
        {erro && <div className="text-rose-300 text-sm">{erro}</div>}
        {ex && !ex.disponivel && <div className="text-gray-500 text-sm">Nenhum fornecedor atende aos critérios do exemplo.</div>}
        {ex?.disponivel && calc && (() => { const d = ex.dados, P = ex.parametros, f = ex.fornecedor; return (
          <div className="text-sm text-gray-300 space-y-3">
            <div className="text-gray-100"><b>{f.nome}</b> (cód. {f.agn_id}) · score <b>{f.score}</b> <ClasseBadge classe={f.classe} /></div>
            <Passo t="1. Dependência" v={calc.dep}>
              {d.compras_12m > 0 ? <>Comprou {fmt(d.compras_12m)} em 12 meses = {pct(d.share_compras)} das compras da Quality → mín(1, {pct(d.share_compras)} ÷ {pct(P.NORM_SHARE_DEP)}) = {r2(least1(d.share_compras / P.NORM_SHARE_DEP))} × 0,7. Seus itens têm em média {d.media_alt ?? 0} fornecedor(es) alternativo(s) → (1 − mín(1, {d.media_alt ?? 0} ÷ {P.NORM_ALTERNATIVOS})) = {r2(1 - least1((d.media_alt || 0) / P.NORM_ALTERNATIVOS))} × 0,3.</>
                : <>Sem pedidos de compra no período: usa {pct(d.share_pag)} dos pagamentos ÷ {pct(P.NORM_SHARE_DEP)}.</>}
            </Passo>
            <Passo t="2. Exposição" v={calc.expo}>
              Saldo real {fmt(d.saldo_total)} contra {P.NORM_EXPO_MESES} meses de compras ({fmt(d.pago_12m / 12 * P.NORM_EXPO_MESES)}) → {r2(least1(d.saldo_total / Math.max(d.pago_12m / 12 * P.NORM_EXPO_MESES, 1)))} × 0,6; vencido {fmt(d.saldo_vencido)} = {pct(d.saldo_total ? d.saldo_vencido / d.saldo_total : 0)} do saldo × 0,4; tudo × materialidade mín(1, saldo ÷ {fmt(P.NORM_SALDO_MAT)}) = {r2(least1(d.saldo_total / P.NORM_SALDO_MAT))}.
            </Passo>
            <Passo t="3. Comportamento da Quality" v={calc.comp}>
              {d.qt_pag_12m} pagamentos, atraso médio {r2(d.atraso_medio)} dias → mín(1, {r2(d.atraso_medio)} ÷ {P.NORM_ATRASO_MEDIO}) × 0,6; {pct(1 - d.pct_prazo)} pagos fora do prazo × 0,4. Suavizado pela quantidade: {d.qt_pag_12m} ÷ ({d.qt_pag_12m} + {P.NORM_QT_PAG_MIN}) do valor bruto, o resto puxa para 0,5.
            </Passo>
            <Passo t="4. Condições comerciais" v={calc.cond}>
              Juros/multa {fmt(d.juros_12m)} = {pct(d.pago_12m ? d.juros_12m / d.pago_12m : 0)} do pago ÷ {pct(P.NORM_JUROS_PCT)} × 0,5; descontos {fmt(d.desc_12m)} = {pct(d.pago_12m ? d.desc_12m / d.pago_12m : 0)} ÷ {pct(P.NORM_DESC_PCT)} × 0,3; prazo negociado {d.prazo_neg ?? 0} dias → (1 − mín(1, {d.prazo_neg ?? 0} ÷ {P.NORM_PRAZO_NEG})) × 0,2.
            </Passo>
            <Passo t="5. Cadastro" v={calc.cad}>
              CNPJ {d.status_cgc === 'C' ? 'consistente (0)' : 'não consistente (1)'} × 0,4; {pct(d.pct_nr)} do saldo em títulos não reconhecidos × 0,4; cadastro {calc.desatual ? `sem atualização há mais de ${P.NORM_CAD_ANOS} anos (1)` : `atualizado em ${d.dt_ult_atu_cad ? d.dt_ult_atu_cad.split('-').reverse().join('/') : '—'} (0)`} × 0,2.
            </Passo>
            <div className="bg-ink-900 rounded p-3 font-mono text-xs">
              score = 1000 × ({P.PESO_DEPENDENCIA} × {r2(calc.dep)} + {P.PESO_EXPOSICAO} × {r2(calc.expo)} + {P.PESO_COMPORTAMENTO} × {r2(calc.comp)} + {P.PESO_CONDICOES} × {r2(calc.cond)} + {P.PESO_CADASTRO} × {r2(calc.cad)}) = <b className="text-prim-300">{calc.score}</b>
              <span className="text-gray-500"> (gravado: {f.score}; diferença de arredondamento é normal)</span>
            </div>
          </div>); })()}
      </div>
    </div>
  );
}

function Passo({ t, v, children }) {
  return (
    <div className="border-l-2 border-ink-700 pl-3">
      <div className="flex items-center justify-between"><span className="font-semibold text-gray-200">{t}</span><span className="font-mono text-prim-300">{Math.round(Number(v) * 100) / 100}</span></div>
      <div className="text-xs text-gray-400 mt-0.5">{children}</div>
    </div>
  );
}
