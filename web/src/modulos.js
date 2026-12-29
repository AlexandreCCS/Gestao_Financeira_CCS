// [14/05/2026 - CRIADO POR ALEXANDRE CARVALHO] Mapa do codigo do modulo -> rota
// + rotulo de exibicao. O catalogo no banco (CCS_TB_GFIN_MODULO) e ASCII puro
// (deploy SOAP corrompe acento); o rotulo bonito da UI fica aqui.
//
// [14/05/2026 - Alexandre Carvalho] Um modulo pode ter `submenus`: nesse caso o
// menu vira um dropdown e `rota` e a tela default ao clicar no item pai.
// A permissao continua sendo por modulo: quem enxerga "Inadimplencia" enxerga
// todos os submenus dela.
export const MODULOS = {
  // [23/09/2026 - Alexandre Carvalho] BI Fechamento do grupo (briefing "BI Fechamento.xlsx").
  // Comeca pelo Faturamento; Financeiro, Despesas, Fiscal e Result entram como submenus.
  BI_FECHAMENTO: {
    label: 'BI Fechamento',
    rota:  '/bi/faturamento',
    submenus: [
      { rota: '/bi/faturamento', label: 'Faturamento' },
      { rota: '/bi/faturamento-diario', label: 'Faturamento diário' },   // [29/12/2026 macbook]
    ],
  },
  SALDOS:      { rota: '/saldos-banco', label: 'Saldos Bancários' },
  CONCILIACAO: { rota: '/conciliacao',  label: 'Conciliação Bancária' },
  FLUXO:       { rota: '/fluxo-caixa',  label: 'Fluxo de Caixa' },
  INADIMPLENCIA: {
    label: 'Inadimplência',
    rota:  '/inadimplencia/bloqueios',
    submenus: [
      { rota: '/inadimplencia/bloqueios',       label: 'Bloqueios' },
      { rota: '/inadimplencia/clientes-atraso', label: 'Clientes em Atraso' },
    ],
  },
  // [10/07/2026 - Alexandre Carvalho] Liberacao de Data de Baixa (titulos CR em aberto)
  // [23/07/2026 - Alexandre Carvalho] Virou menu "Liberação" com 2 telas
  // (mesma permissão de módulo cobre as duas, padrão Inadimplência).
  LIBERACAO_BAIXA: {
    label: 'Liberação',
    rota:  '/liberacao-baixa',
    submenus: [
      { rota: '/liberacao-baixa',   label: 'Liberação de Data de Baixa' },
      { rota: '/liberacao-exc-alt', label: 'Liberação de Exc./Alt.' },
      { rota: '/liberacao-forma-rec', label: 'Liberação de Forma de Recebimento' },
    ],
  },
  // [06/08/2026 - Alexandre Carvalho] Liberacao de Agentes: modulo com permissao
  // PROPRIA (separada da LIBERACAO_BAIXA), mas renderizado no MESMO dropdown
  // "Liberação" — o merge por label acontece em modulosDoUsuario().
  LIBERACAO_AGENTES: {
    label: 'Liberação',
    rota:  '/liberacao-agentes',
    submenus: [
      { rota: '/liberacao-agentes', label: 'Liberação de Agentes' },
    ],
  },
  // [21/09/2026 - Alexandre Carvalho] Baixas/Conciliacao: menu proprio (permissao BAIXAS_CONCILIACAO, sql/18) com a tela
  // de arrastar o extrato do banco e ver o que falta baixar e conciliar. Dropdown porque vai receber outras telas.
  // [25/10/2026 - Alexandre Carvalho] Fase 2 Quality: "Baixar e conciliar" vira a tela principal do menu (baixa pelo extrato,
  // ja conciliada; robo para o que e certo). "Configurar" e so para administrador (rota adminOnly em main.jsx).
  BAIXAS_CONCILIACAO: {
    label: 'Baixas/Conciliação',
    rota:  '/baixas-conciliacao/conciliacao',   // [26/10/2026] entrada do menu = Conciliacao bancaria
    submenus: [
      { rota: '/baixas-conciliacao/conciliacao', label: 'Conciliação bancária' },
      { rota: '/baixas-conciliacao/cartao',  label: 'Conciliação bancária · Cartão' },   // [18/11/2026] arquivos da Rede por filial
      { rota: '/baixas-conciliacao/baixar',  label: 'Baixar e conciliar' },
      { rota: '/baixas-conciliacao/extrato', label: 'Extrato do banco × Mega' },
      { rota: '/baixas-conciliacao/config',  label: 'Configurar' },
    ],
  },
  // [26/11/2026 - Alexandre Carvalho] Calculadora de juros e multa (baixa parcial no Mega): permissao PROPRIA (sql/45, modulo
  // CALC_JUROS), renderizada no mesmo dropdown "Baixas/Conciliação" (merge por label em modulosDoUsuario). Pedido: "cria uma
  // permissao especifica para calculadora". Quem tem so este modulo ve o dropdown apenas com a calculadora.
  CALC_JUROS: {
    label: 'Baixas/Conciliação',
    rota:  '/baixas-conciliacao/calculadora',
    submenus: [
      { rota: '/baixas-conciliacao/calculadora', label: 'Calculadora de juros e multa' },
    ],
  },
  // [27/11/2026 - Ronaldo Fajan] Conciliacao PIX I: permissao PROPRIA (sql/46, modulo PIX_CONCILIA), no mesmo dropdown
  // "Baixas/Conciliação" (merge por label). Conta PIX sem extrato: o usuario marca os lancamentos pelo comprovante.
  PIX_CONCILIA: {
    label: 'Baixas/Conciliação',
    rota:  '/baixas-conciliacao/pix',
    submenus: [
      { rota: '/baixas-conciliacao/pix', label: 'Conciliação PIX I' },
    ],
  },
  // [02/12/2026 - Alexandre Carvalho] Cheques: a customizacao "Cadastro de Cheque" do Mega levada para o Gestor (sql/52, modulo CHEQUES,
  // permissao PROPRIA). Mesmas tabelas do Mega (CUS_FIN_CHEQUESCRE); F1 cadastro/consulta + F6 posicao; baixas, repasse, deposito e
  // devolucao entram como submenus nas proximas fases.
  CHEQUES: {
    label: 'Cheques',
    rota:  '/cheques',
    submenus: [
      { rota: '/cheques',           label: 'Cheques' },
      { rota: '/cheques/painel',    label: 'Posição de cheques' },
      { rota: '/cheques/baixar-cr', label: 'Baixar contas a receber' },
      { rota: '/cheques/pagar-cp',  label: 'Pagar contas a pagar (repasse)' },
      { rota: '/cheques/depositos', label: 'Depósito em conta própria' },
      { rota: '/cheques/devolucoes', label: 'Devolução e reapresentação' },
    ],
  },
  // [25/10/2026 - Alexandre Carvalho] Liberacao de Encargos: permissao PROPRIA (sql/29, modulo LIBERA_ENCARGOS; Odette a
  // principio), renderizada no mesmo dropdown "Liberação" (merge por label em modulosDoUsuario). Quem tem o modulo edita
  // juros/multa/desconto direto na baixa; quem nao tem pede e o pedido cai aqui.
  LIBERA_ENCARGOS: {
    label: 'Liberação',
    rota:  '/liberacao-encargos',
    submenus: [
      { rota: '/liberacao-encargos', label: 'Liberação de Encargos' },
    ],
  },
  // [30/10/2026 - Alexandre Carvalho] menu Frete (Motoristas e Veiculos) saiu do Gestor: foi para o Portal de Dados da Industria, Expedicao > Motoristas / Veiculos (CCS_PCK_FRT_CAD_WEB, mesmas tabelas CCS_TB_GFIN_*)
  // [30/10/2026 - Alexandre Carvalho] Frete volta so com a 2a aprovacao do fluxo novo do frete (titulo final com o adiantamento baixado)
  FRETE: {
    label: 'Frete',
    rota:  '/frete/aprovacao',
    submenus: [
      { rota: '/frete/aprovacao', label: '2ª aprovação' },
    ],
  },
  // [04/12/2026 - Alexandre Carvalho] Relatórios: o "Financeiro Analítico" do Mega no Gestor, com os mesmos
  // filtros (Emissão, Prorrogado, Entrada, Baixa, Situação do saldo, Previsão) e o bloco de acréscimos por
  // fornecedor. Permissão PRÓPRIA (sql/56, módulo FIN_ANALITICO). Dropdown porque vai receber outros relatórios.
  FIN_ANALITICO: {
    label: 'Relatórios',
    rota:  '/relatorios/financeiro-analitico',
    submenus: [
      { rota: '/relatorios/financeiro-analitico', label: 'Financeiro Analítico' },
    ],
  },
  CREDITO: {
    label: 'Inteligência de Crédito',
    rota:  '/credito/painel',
    submenus: [
      { rota: '/credito/painel',   label: 'Painel Executivo' },
      { rota: '/credito/carteira', label: 'Carteira de Crédito' },
    ],
  },
  // [04/12/2026 - Alexandre Carvalho] Inteligencia de Pagamentos: espelho do credito para o CONTAS A PAGAR (sql/57, modulo PAGAMENTOS)
  PAGAMENTOS: {
    label: 'Inteligência de Pagamentos',
    rota:  '/pagamentos/painel',
    submenus: [
      { rota: '/pagamentos/painel',   label: 'Painel Executivo' },
      { rota: '/pagamentos/carteira', label: 'Carteira de Fornecedores' },
      { rota: '/pagamentos/pagos',    label: 'Painel de Pagamentos' },
      { rota: '/pagamentos/orcamento', label: 'Painel de Orçamento' },   // [29/12/2026 macbook]
    ],
  },
};

// Modulos visiveis do usuario, ordenados, com rota+label resolvidos.
export function modulosDoUsuario(user) {
  if (!user) return [];
  const mods = (user.modulos || [])
    .slice()
    .sort((a, b) => (a.ordem || 0) - (b.ordem || 0))
    .filter(m => MODULOS[m.codigo])
    .map(m => ({ codigo: m.codigo, ...MODULOS[m.codigo] }));

  // [06/08/2026 - Alexandre Carvalho] modulos distintos com o MESMO label e
  // submenus viram UM dropdown so (caso "Liberação": LIBERACAO_BAIXA +
  // LIBERACAO_AGENTES, cada um com sua permissao no controle de acesso).
  const porLabel = new Map();
  const saida = [];
  for (const m of mods) {
    const chave = m.submenus ? m.label : null;
    if (chave && porLabel.has(chave)) {
      const alvo = porLabel.get(chave);
      for (const sm of m.submenus) {
        if (!alvo.submenus.some(x => x.rota === sm.rota)) alvo.submenus.push(sm);
      }
    } else {
      const copia = m.submenus ? { ...m, submenus: [...m.submenus] } : m;
      if (chave) porLabel.set(chave, copia);
      saida.push(copia);
    }
  }
  return saida;
}

// Usuario pode ver o modulo? Admin ('A') ve tudo.
export function podeVerModulo(user, codigo) {
  if (!user) return false;
  if (user.perm === 'A') return true;
  return (user.modulos || []).some(m => m.codigo === codigo);
}
