import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import './index.css';
import { getSession } from './api/client';
import { modulosDoUsuario, podeVerModulo } from './modulos';
import Login         from './pages/Login.jsx';
import SaldosBanco   from './pages/SaldosBanco.jsx';
import Conciliacao   from './pages/Conciliacao.jsx';
import FluxoCaixa    from './pages/FluxoCaixa.jsx';
import AdminUsuarios from './pages/AdminUsuarios.jsx';
import Bloqueios     from './pages/inadimplencia/Bloqueios.jsx';
import ClientesAtraso from './pages/inadimplencia/ClientesAtraso.jsx';
import CarteiraCredito from './pages/credito/CarteiraCredito.jsx';
import FichaCliente    from './pages/credito/FichaCliente.jsx';
import ParametrosScore from './pages/credito/ParametrosScore.jsx';
import AjudaCredito    from './pages/credito/Ajuda.jsx';
import PainelExecutivo from './pages/credito/PainelExecutivo.jsx';
// [04/12/2026 - Alexandre Carvalho] Inteligencia de Pagamentos (contas a pagar)
import PainelPagamentos from './pages/pagamentos/PainelPagamentos.jsx';
import CarteiraFornecedores from './pages/pagamentos/CarteiraFornecedores.jsx';
import FichaFornecedor from './pages/pagamentos/FichaFornecedor.jsx';
import ParametrosFornecedor from './pages/pagamentos/ParametrosFornecedor.jsx';
import AjudaPagamentos from './pages/pagamentos/Ajuda.jsx';
import PainelPagamentosPeriodo from './pages/pagamentos/PainelPagamentosPeriodo.jsx';   // [11/12/2026 macmini] Painel de Pagamentos
import PainelOrcamento from './pages/pagamentos/PainelOrcamento.jsx';   // [29/12/2026 macbook] Painel de Orcamento
import FaturamentoDiario from './pages/bi/FaturamentoDiario.jsx';   // [29/12/2026 macbook] BI Fechamento > Faturamento diario
// [10/07/2026 - Alexandre Carvalho] modulo Liberacao de Data de Baixa
import LiberacaoBaixa from './pages/LiberacaoBaixa.jsx';
import LiberacaoExcAlt from './pages/LiberacaoExcAlt.jsx';
import LiberacaoFormaRec from './pages/LiberacaoFormaRec.jsx';
// [06/08/2026 - Alexandre Carvalho] modulo Liberacao de Agentes
import LiberacaoAgentes from './pages/LiberacaoAgentes.jsx';
// [21/09/2026 - Alexandre Carvalho] menu Baixas/Conciliacao
import ExtratoBancoPage from './pages/baixas/ExtratoBancoPage.jsx';
// [25/10/2026 - Alexandre Carvalho] Fase 2 Quality: Baixar e conciliar + Configurar + Liberacao de Encargos
import BaixarConciliar from './pages/baixas/BaixarConciliar.jsx';
import ConciliacaoBancaria from './pages/baixas/ConciliacaoBancaria.jsx';   // [26/10/2026] importacao do extrato + conferencia em niveis
import ConciliacaoCartao from './pages/baixas/ConciliacaoCartao.jsx';       // [18/11/2026] Cartao: importacao dos arquivos da Rede por filial
import ConfigBaixarConciliar from './pages/baixas/ConfigBaixarConciliar.jsx';
import LiberacaoEncargos from './pages/baixas/LiberacaoEncargos.jsx';
import CalculadoraJuros from './pages/baixas/CalculadoraJuros.jsx';   // [26/11/2026] baixa parcial no Mega: Valor da Baixa pelo valor pago
import ConciliacaoPix from './pages/baixas/ConciliacaoPix.jsx';       // [27/11/2026 - Ronaldo Fajan] conta PIX I conciliada pelo comprovante
import BiFaturamento from './pages/bi/Faturamento.jsx';
// [02/12/2026 - Alexandre Carvalho] modulo Cheques (customizacao do Mega no Gestor, sql/52)
import Cheques from './pages/cheques/Cheques.jsx';
import PainelCheques from './pages/cheques/PainelCheques.jsx';
import BaixaCheques from './pages/cheques/BaixaCheques.jsx';   // [02/12/2026] F2 baixar CR / F3 pagar CP com cheque (mesma tela, tipo R/P)
import DepositosCheques from './pages/cheques/DepositosCheques.jsx';   // [02/12/2026] F4 lotes de deposito em conta propria
import DevolucoesCheques from './pages/cheques/DevolucoesCheques.jsx'; // [02/12/2026] F5 devolucao, reapresentacao e reabertura do titulo
// [30/10/2026 - Alexandre Carvalho] Frete > 2a aprovacao (fluxo novo do frete)
import AprovacaoFrete from './pages/frete/AprovacaoFrete.jsx';
// [04/12/2026 - Alexandre Carvalho] Relatorios > Financeiro Analitico
import FinanceiroAnalitico from './pages/relatorios/FinanceiroAnalitico.jsx';
import Shell         from './components/Shell.jsx';

// [14/05/2026 - Alexandre Carvalho] Tela exibida quando o usuario logou mas nao
// tem permissao para o recurso/modulo acessado.
function SemAcesso({ msg }) {
  return (
    <div className="flex items-center justify-center h-[70vh]">
      <div className="card p-8 max-w-md text-center">
        <h2 className="text-lg font-bold text-prim-400 mb-2">Sem acesso</h2>
        <p className="text-sm text-gray-300">{msg || 'Você não tem permissão para este recurso.'}</p>
        <p className="text-xs text-gray-500 mt-3">
          Solicite a um administrador do Gestor Financeiro CCS.
        </p>
      </div>
    </div>
  );
}

// Protege rota: exige login; opcionalmente exige modulo liberado ou ser admin.
function Protect({ children, modulo, adminOnly }) {
  const s = getSession();
  if (!s?.accessToken) return <Navigate to="/login" replace />;
  const u = s.user;
  if (adminOnly && u?.perm !== 'A')
    return <Shell><SemAcesso msg="Esta área é restrita a administradores." /></Shell>;
  if (modulo && !podeVerModulo(u, modulo))
    return <Shell><SemAcesso msg="Você não tem acesso a este módulo do portal." /></Shell>;
  return <Shell>{children}</Shell>;
}

// Landing: vai pro primeiro modulo disponivel; admin sem modulo vai pra /admin;
// usuario sem nada ve a tela de "sem modulos liberados".
function Home() {
  const s = getSession();
  if (!s?.accessToken) return <Navigate to="/login" replace />;
  const u = s.user;
  const mods = modulosDoUsuario(u);
  if (mods.length > 0) return <Navigate to={mods[0].rota} replace />;
  if (u?.perm === 'A')  return <Navigate to="/admin" replace />;
  return <Shell><SemAcesso msg="Nenhum módulo liberado para o seu usuário ainda." /></Shell>;
}

createRoot(document.getElementById('root')).render(
  <BrowserRouter>
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/"             element={<Home />} />
      <Route path="/saldos-banco" element={<Protect modulo="SALDOS"><SaldosBanco /></Protect>} />
      <Route path="/conciliacao"  element={<Protect modulo="CONCILIACAO"><Conciliacao /></Protect>} />
      <Route path="/fluxo-caixa"  element={<Protect modulo="FLUXO"><FluxoCaixa /></Protect>} />
      <Route path="/relatorios/financeiro-analitico" element={<Protect modulo="FIN_ANALITICO"><FinanceiroAnalitico /></Protect>} />
      {/* [14/05/2026 - Alexandre Carvalho] modulo Inadimplencia: menu com submenus */}
      <Route path="/inadimplencia/bloqueios"       element={<Protect modulo="INADIMPLENCIA"><Bloqueios /></Protect>} />
      <Route path="/inadimplencia/clientes-atraso" element={<Protect modulo="INADIMPLENCIA"><ClientesAtraso /></Protect>} />
      {/* [14/05/2026 - Alexandre Carvalho] modulo Inteligencia de Credito */}
      <Route path="/credito/painel"       element={<Protect modulo="CREDITO"><PainelExecutivo /></Protect>} />
      <Route path="/credito/carteira"     element={<Protect modulo="CREDITO"><CarteiraCredito /></Protect>} />
      <Route path="/credito/cliente/:agn" element={<Protect modulo="CREDITO"><FichaCliente /></Protect>} />
      <Route path="/credito/parametros"   element={<Protect modulo="CREDITO" adminOnly><ParametrosScore /></Protect>} />
      <Route path="/credito/ajuda"        element={<Protect modulo="CREDITO"><AjudaCredito /></Protect>} />
      {/* [04/12/2026 - Alexandre Carvalho] modulo Inteligencia de Pagamentos (permissao PAGAMENTOS, sql/57) */}
      <Route path="/pagamentos/painel"          element={<Protect modulo="PAGAMENTOS"><PainelPagamentos /></Protect>} />
      <Route path="/pagamentos/carteira"        element={<Protect modulo="PAGAMENTOS"><CarteiraFornecedores /></Protect>} />
      <Route path="/pagamentos/pagos"           element={<Protect modulo="PAGAMENTOS"><PainelPagamentosPeriodo /></Protect>} />
      <Route path="/pagamentos/orcamento"       element={<Protect modulo="PAGAMENTOS"><PainelOrcamento /></Protect>} />
      <Route path="/pagamentos/fornecedor/:agn" element={<Protect modulo="PAGAMENTOS"><FichaFornecedor /></Protect>} />
      <Route path="/pagamentos/parametros"      element={<Protect modulo="PAGAMENTOS" adminOnly><ParametrosFornecedor /></Protect>} />
      <Route path="/pagamentos/ajuda"           element={<Protect modulo="PAGAMENTOS"><AjudaPagamentos /></Protect>} />
      {/* [10/07/2026 - Alexandre Carvalho] modulo Liberacao de Data de Baixa */}
      <Route path="/liberacao-baixa" element={<Protect modulo="LIBERACAO_BAIXA"><LiberacaoBaixa /></Protect>} />
      <Route path="/liberacao-exc-alt" element={<Protect modulo="LIBERACAO_BAIXA"><LiberacaoExcAlt /></Protect>} />
      <Route path="/liberacao-forma-rec" element={<Protect modulo="LIBERACAO_BAIXA"><LiberacaoFormaRec /></Protect>} />
      {/* [06/08/2026 - Alexandre Carvalho] Liberacao de Agentes — permissao propria */}
      <Route path="/liberacao-agentes" element={<Protect modulo="LIBERACAO_AGENTES"><LiberacaoAgentes /></Protect>} />
      <Route path="/baixas-conciliacao/extrato" element={<Protect modulo="BAIXAS_CONCILIACAO"><ExtratoBancoPage /></Protect>} />
      {/* [25/10/2026 - Alexandre Carvalho] Fase 2 Quality */}
      <Route path="/baixas-conciliacao/conciliacao" element={<Protect modulo="BAIXAS_CONCILIACAO"><ConciliacaoBancaria /></Protect>} />
      <Route path="/baixas-conciliacao/cartao" element={<Protect modulo="BAIXAS_CONCILIACAO"><ConciliacaoCartao /></Protect>} />
      <Route path="/baixas-conciliacao/baixar" element={<Protect modulo="BAIXAS_CONCILIACAO"><BaixarConciliar /></Protect>} />
      {/* [26/11/2026 - Alexandre Carvalho] Calculadora: permissao propria CALC_JUROS (sql/45), separada da BAIXAS_CONCILIACAO */}
      <Route path="/baixas-conciliacao/calculadora" element={<Protect modulo="CALC_JUROS"><CalculadoraJuros /></Protect>} />
      {/* [27/11/2026 - Ronaldo Fajan] Conciliacao PIX I: permissao propria PIX_CONCILIA (sql/46) */}
      <Route path="/baixas-conciliacao/pix" element={<Protect modulo="PIX_CONCILIA"><ConciliacaoPix /></Protect>} />
      <Route path="/baixas-conciliacao/config" element={<Protect modulo="BAIXAS_CONCILIACAO" adminOnly><ConfigBaixarConciliar /></Protect>} />
      <Route path="/liberacao-encargos" element={<Protect modulo="LIBERA_ENCARGOS"><LiberacaoEncargos /></Protect>} />
      {/* [30/10/2026 - Alexandre Carvalho] menu Frete (Motoristas e Veiculos) saiu do Gestor: foi para o Portal de Dados da Industria, Expedicao > Motoristas / Veiculos (CCS_PCK_FRT_CAD_WEB, mesmas tabelas CCS_TB_GFIN_*) */}
      {/* [30/10/2026 - Alexandre Carvalho] Frete > 2a aprovacao (fluxo novo do frete) */}
      <Route path="/frete/aprovacao" element={<Protect modulo="FRETE"><AprovacaoFrete /></Protect>} />
      {/* [23/09/2026 - Alexandre Carvalho] BI Fechamento do grupo */}
      <Route path="/bi/faturamento" element={<Protect modulo="BI_FECHAMENTO"><BiFaturamento /></Protect>} />
      <Route path="/bi/faturamento-diario" element={<Protect modulo="BI_FECHAMENTO"><FaturamentoDiario /></Protect>} />
      {/* [02/12/2026 - Alexandre Carvalho] modulo Cheques: permissao propria CHEQUES (sql/52) */}
      <Route path="/cheques"        element={<Protect modulo="CHEQUES"><Cheques /></Protect>} />
      <Route path="/cheques/painel" element={<Protect modulo="CHEQUES"><PainelCheques /></Protect>} />
      <Route path="/cheques/baixar-cr" element={<Protect modulo="CHEQUES"><BaixaCheques tipo="R" /></Protect>} />
      <Route path="/cheques/pagar-cp"  element={<Protect modulo="CHEQUES"><BaixaCheques tipo="P" /></Protect>} />
      <Route path="/cheques/depositos" element={<Protect modulo="CHEQUES"><DepositosCheques /></Protect>} />
      <Route path="/cheques/devolucoes" element={<Protect modulo="CHEQUES"><DevolucoesCheques /></Protect>} />
      <Route path="/admin"        element={<Protect adminOnly><AdminUsuarios /></Protect>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  </BrowserRouter>
);
