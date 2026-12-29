// [05/05/2026 - Alexandre Carvalho] Cliente API do Gestor Financeiro CCS
const KEY = 'gf.session';

export function getSession() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}
export function setSession(s) { localStorage.setItem(KEY, JSON.stringify(s)); }
export function clearSession() { localStorage.removeItem(KEY); }

// [21/09/2026 - Alexandre Carvalho] O /auth/refresh RECALCULA os modulos do usuario e manda dentro do token novo
// (auth.js, 14/05: "mudancas de permissao propagarem sem exigir novo login"), mas o front guardava so o accessToken e o
// menu continuava lendo user.modulos do LOGIN. Resultado: menu novo (ex.: Baixas/Conciliacao) so aparecia saindo e
// entrando de novo. Agora a sessao local acompanha o que vem no token.
function lerToken(jwt) {
  try {
    const b = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(b + '='.repeat((4 - b.length % 4) % 4)), c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch { return null; }
}
function sessaoComToken(s, accessToken) {
  const p = lerToken(accessToken);
  const user = (p && Array.isArray(p.modulos)) ? { ...s.user, perm: p.perm ?? s.user?.perm, modulos: p.modulos } : s.user;
  return { ...s, accessToken, user };
}
// Renova o token AGORA e devolve true se a lista de modulos (ou a permissao) mudou. Usado pelo Shell ao abrir o portal.
export async function sincronizarSessao() {
  const s = getSession();
  if (!s?.accessToken || !s?.user?.jti) return false;
  try {
    const r = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include', headers: { 'X-JTI': s.user.jti } });
    if (!r.ok) return false;                          // sem refresh valido: o fluxo normal do req() cuida
    const { accessToken } = await r.json();
    const nova = sessaoComToken(getSession() || s, accessToken);
    const assin = u => JSON.stringify([u?.perm, (u?.modulos || []).map(m => m.codigo).sort()]);
    const mudou = assin(nova.user) !== assin(s.user);
    setSession(nova);
    return mudou;
  } catch { return false; }
}

async function req(path, opts = {}) {
  const s = getSession();
  const headers = { ...(opts.headers || {}) };
  const m = (opts.method || 'GET').toUpperCase();
  if (['POST','PUT','PATCH'].includes(m)) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    if (opts.body == null) opts = { ...opts, body: '{}' };
  } else if (opts.body) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
  }
  if (s?.accessToken) headers['Authorization'] = `Bearer ${s.accessToken}`;
  if (s?.user?.jti)   headers['X-JTI'] = s.user.jti;
  const res = await fetch(`/api${path}`, { ...opts, headers, credentials: 'include' });
  if (res.status === 401) {
    const r = await fetch('/api/auth/refresh', {
      method:'POST', credentials:'include',
      headers: { 'X-JTI': s?.user?.jti || '' }
    });
    if (r.ok) {
      const { accessToken } = await r.json();
      setSession(sessaoComToken(s, accessToken));     // [21/09/2026] leva junto os modulos recalculados pelo servidor
      return req(path, opts);
    }
    clearSession();
    if (location.pathname !== '/login') location.href = '/login';
    throw new Error('unauthorized');
  }
  if (!res.ok) {
    // [03/11/2026] message continua sendo o codigo (telas comparam 'ja_liberado' etc.); o texto legivel vai em detalhe
    const j = await res.json().catch(() => ({}));
    throw Object.assign(new Error(j.error || res.statusText), { detalhe: j.message || '' });
  }
  return res.headers.get('content-type')?.includes('json') ? res.json() : res.text();
}

export const api = {
  // auth
  login:  (login, senha) => fetch('/api/auth/login', {
    method:'POST', credentials:'include',
    headers: { 'Content-Type':'application/json' },
    body: JSON.stringify({ login, senha })
  }).then(r => r.ok ? r.json() : r.json().then(j => Promise.reject(j))),
  logout: () => req('/auth/logout', { method:'POST' }),
  me:     () => req('/auth/me'),

  // [23/09/2026 - Alexandre Carvalho] BI Fechamento (grupo)
  biFaturamento: (ini, fim, segmento = '') =>
    req(`/bi/faturamento?ini=${ini}&fim=${fim}${segmento ? `&segmento=${segmento}` : ''}`),
  biFaturamentoLinha: (ini, fim, linha = '', segmento = '') =>
    req(`/bi/faturamento/linha?ini=${ini}&fim=${fim}${linha ? `&linha=${encodeURIComponent(linha)}` : ''}${segmento ? `&segmento=${segmento}` : ''}`),
  biEmpresas: () => req('/bi/empresas'),
  // [29/12/2026 macbook] Faturamento diario (notas + cargas) - devolutiva Quality 15/12, topico 4
  biFatDiario: (qs) => req(`/bi/fatdiario?${qs}`),

  // fluxo de caixa
  fluxoCaixa: (data_ini, data_fim, periodo, fil = 0) =>
    req(`/fluxo-caixa?data_ini=${data_ini}&data_fim=${data_fim}&periodo=${periodo}&fil=${fil}`),
  filiais: () => req('/fluxo-caixa/filiais'),

  // saldos bancarios
  saldosBanco: (data, fil = 0, agn = 0) =>
    req(`/saldos-banco?data=${data}&fil=${fil}&agn=${agn}`),
  saldosBancoFiliais: () => req('/saldos-banco/filiais'),
  saldosBancoContas:  () => req('/saldos-banco/contas'),
  saldosBancoLancamentos: (agn, fil, data_ini, data_fim) =>
    // [07/05/2026 - Alexandre Carvalho] V2: fil=0 traz todas as filiais (extrato bancario completo da conta)
    req(`/saldos-banco/lancamentos?agn=${agn}&fil=${fil || 0}&data_ini=${data_ini}&data_fim=${data_fim}`),

  // conciliacao
  conciliacao: (data_ini, data_fim, fil = 0) =>
    req(`/conciliacao?data_ini=${data_ini}&data_fim=${data_fim}&fil=${fil}`),
  // [01/07/2026 - Alexandre Carvalho] drill-down: lancamentos pendentes de conciliar de uma conta
  conciliacaoPendentes: (agn, fil, data_ini, data_fim) =>
    req(`/conciliacao/pendentes?agn=${agn}&fil=${fil || 0}&data_ini=${data_ini}&data_fim=${data_fim}`),

  // fluxo previo
  // [21/09/2026 - Alexandre Carvalho] v3 = { grupo:'S'|'N', classes:'C,D,E', d1:'S'|'N' } (pedido Renata/Quality)
  fluxoPrevio: (data_ini, data_fim, filiais = '0', sim = 'S', prev = 'N', v3 = {}) =>
    req(`/fluxo-previo?data_ini=${data_ini}&data_fim=${data_fim}&filiais=${filiais}&sim=${sim}&prev=${prev}`
      + `&grupo=${v3.grupo || 'S'}&classes=${v3.classes || ''}&d1=${v3.d1 || 'N'}`),
  // [21/09/2026 - Alexandre Carvalho] resumo sintetico (por tipo de cobranca e por agente) do dia ou do periodo
  fluxoResumo: (data_ini, data_fim, tipo, filiais = '0', prev = 'N', v3 = {}) =>
    req(`/fluxo-previo/resumo?data_ini=${data_ini}&data_fim=${data_fim}&tipo=${tipo}&filiais=${filiais}&prev=${prev}`
      + `&grupo=${v3.grupo || 'S'}&classes=${v3.classes || ''}&d1=${v3.d1 || 'N'}`),
  // [21/09/2026 - Alexandre Carvalho] contas a pagar do periodo: pago x em aberto x conta que pagou
  fluxoPagarBase:    () => req('/fluxo-previo/pagar-periodo/base'),
  fluxoPagarPeriodo: (data_ini, data_fim, filiais = '0', cmp = null) =>
    req(`/fluxo-previo/pagar-periodo?data_ini=${data_ini}&data_fim=${data_fim}&filiais=${filiais}`
      + (cmp ? `&cmp_ini=${cmp.ini}&cmp_fim=${cmp.fim}` : '')),
  // [21/09/2026 - Alexandre Carvalho] extrato do banco (CNAB 240 lido no navegador) x Mega: o que falta baixar e conciliar
  fluxoExtratoAnalisar: (contas) => req('/fluxo-previo/extrato/analisar', { method: 'POST', body: JSON.stringify({ contas }) }),
  // [21/09/2026 - Alexandre Carvalho] Baixas/Conciliacao: baixa automatica de contas a pagar pelo extrato (simular = valida sem gravar)
  baixasBaixar:   (body)   => req('/baixas-conciliacao/baixar',   { method: 'POST', body: JSON.stringify(body) }),
  baixasEstornar: (log_id) => req('/baixas-conciliacao/estornar', { method: 'POST', body: JSON.stringify({ log_id }) }),
  baixasListar:   (dias = 7) => req(`/baixas-conciliacao/baixas?dias=${dias}`),
  baixasConciliar:    (body)   => req('/baixas-conciliacao/conciliar',    { method: 'POST', body: JSON.stringify(body) }),
  baixasDesconciliar: (log_id) => req('/baixas-conciliacao/desconciliar', { method: 'POST', body: JSON.stringify({ log_id }) }),
  baixasConciliacoes: (dias = 7) => req(`/baixas-conciliacao/conciliacoes?dias=${dias}`),
  fluxoPrazos:    () => req('/fluxo-previo/prazos'),
  fluxoPrazosSet: (itens) => req('/fluxo-previo/prazos', { method:'PUT', body: JSON.stringify({ itens }) }),
  fluxoContasConfig:    () => req('/fluxo-previo/contas-config'),
  fluxoContasConfigSet: (ids) => req('/fluxo-previo/contas-config', { method:'POST', body: JSON.stringify({ ids }) }),
  fluxoSimulacoes:      () => req('/fluxo-previo/simulacoes'),
  fluxoSimulacaoCriar:  (b) => req('/fluxo-previo/simulacoes', { method:'POST', body: JSON.stringify(b) }),
  fluxoSimulacaoApagar: (id) => req(`/fluxo-previo/simulacoes/${id}`, { method:'DELETE' }),

  // drilldown de documentos do fluxo (Recebimento ou Pagamento)
  fluxoDocs: (data, tipo, filiais = '0', prev = 'N', v3 = {}) =>
    req(`/fluxo-previo/docs?data=${data}&tipo=${tipo}&filiais=${filiais}&prev=${prev}`
      + `&grupo=${v3.grupo || 'S'}&classes=${v3.classes || ''}&d1=${v3.d1 || 'N'}`),

  // [14/05/2026 - Alexandre Carvalho] administracao de usuarios (admin only)
  adminModulos:  () => req('/admin/modulos'),
  adminUsuarios: () => req('/admin/usuarios'),
  adminSalvarUsuario: (gru, perm, modulos) =>
    req(`/admin/usuarios/${gru}`, { method: 'PUT', body: JSON.stringify({ perm, modulos }) }),

  // [14/05/2026 - Alexandre Carvalho] inadimplencia
  inadBloqueios:      (data) => req(`/inadimplencia/bloqueios?data=${data}`),
  inadDesbloqueios:   (data) => req(`/inadimplencia/desbloqueios?data=${data}`),
  inadClientesAtraso: (receita = 'geral') => req(`/inadimplencia/clientes-atraso?receita=${receita}`),

  // [14/05/2026 - Alexandre Carvalho] inteligencia de credito
  creditoCarteira:   ()    => req('/credito/carteira'),
  creditoCliente:    (agn) => req(`/credito/cliente/${agn}`),
  creditoParametros: ()    => req('/credito/parametros'),
  creditoSalvarParametros: (parametros) =>
    req('/credito/parametros', { method: 'PUT', body: JSON.stringify({ parametros }) }),
  creditoExemplo:    ()    => req('/credito/exemplo'),
  creditoPainel:     ()    => req('/credito/painel'),
  // [04/12/2026 - Alexandre Carvalho] inteligencia de pagamentos (contas a pagar)
  // [11/12/2026 macmini] qs = filtros do BI (vis, fil, grupo, de, ate, base) ja montados por FiltroBI.jsx
  pagPainel:     (qs = '') => req(`/pagamentos/painel${qs ? '?' + qs : ''}`),
  pagCarteira:   (qs = '') => req(`/pagamentos/carteira${qs ? '?' + qs : ''}`),
  pagFiliais:    ()    => req('/pagamentos/filiais'),
  pagTitulo:     (lancto) => req(`/pagamentos/titulo/${lancto}`),
  pagPagos:      (qs) => req(`/pagamentos/pagos?${qs}`),
  pagRateioOpcoes: () => req('/pagamentos/rateio-opcoes'),
  // [29/12/2026 macbook] Painel de Orcamento (devolutiva Quality 15/12, topico 3)
  pagOrcamento:      (qs) => req(`/pagamentos/orcamento?${qs}`),
  pagOrcamentoConta: (qs) => req(`/pagamentos/orcamento/conta?${qs}`),
  pagFornecedor: (agn) => req(`/pagamentos/fornecedor/${agn}`),
  // [11/12/2026 macmini] fornecedores de um item (24 m) com o ultimo pedido de cada um - modal Alternativos da Ficha
  pagItemFornecedores: (pro, agn) => req(`/pagamentos/item/${pro}/fornecedores${agn ? `?agn=${agn}` : ''}`),
  pagParametros: ()    => req('/pagamentos/parametros'),
  pagExemplo:    ()    => req('/pagamentos/exemplo'),
  pagAnalitico:  (tipo, chave, qs = '') => req(`/pagamentos/analitico?tipo=${encodeURIComponent(tipo)}${chave != null ? `&chave=${encodeURIComponent(chave)}` : ''}${qs ? '&' + qs : ''}`),
  pagSalvarParametros: (parametros) => req('/pagamentos/parametros', { method: 'PUT', body: JSON.stringify({ parametros }) }),

  // [10/07/2026 - Alexandre Carvalho] liberacao de data de baixa
  liberacaoBaixaTitulos: () => req('/liberacao-baixa/titulos'),
  // [26/11/2026] Calculadora de juros e multa: parcelas em aberto do documento, com cliente e encargos do titulo
  calcJurosTitulos: (doc) => req(`/calculadora-juros/titulos?doc=${encodeURIComponent(doc)}`),
  // [27/11/2026 - Ronaldo Fajan] Conciliacao PIX I (sql/46)
  pixPainel:    (grp, de, ate) => req(`/pix/painel?grp=${grp}${de ? `&de=${de}` : ''}${ate ? `&ate=${ate}` : ''}`),
  pixConciliar: (dados) => req('/pix/conciliar', { method: 'POST', body: JSON.stringify(dados) }),
  pixDesfazer:  (dados) => req('/pix/desfazer',  { method: 'POST', body: JSON.stringify(dados) }),
  pixConfig:    (dados) => req('/pix/config',    { method: 'PUT',  body: JSON.stringify(dados) }),
  liberacaoBaixaLiberar: (dados) =>
    req('/liberacao-baixa/liberar', { method: 'POST', body: JSON.stringify(dados) }),
  liberacaoBaixaRevogar: (id) =>
    req('/liberacao-baixa/revogar', { method: 'POST', body: JSON.stringify({ id }) }),
  liberacaoBaixaLiberacoes: (agn, documento) =>
    req(`/liberacao-baixa/liberacoes${agn ? `?agn=${agn}&documento=${encodeURIComponent(documento)}` : ''}`),
  // [23/07/2026 - Alexandre Carvalho] parametros do modulo (dias uteis p/ baixa)
  liberacaoBaixaParametros: () => req('/liberacao-baixa/parametros'),
  liberacaoBaixaSalvarParametros: (dados) =>
    req('/liberacao-baixa/parametros', { method: 'PUT', body: JSON.stringify(dados) }),
  liberacaoBaixaParametrosHistorico: () => req('/liberacao-baixa/parametros/historico'),
  // [23/07/2026 - Alexandre Carvalho] Liberacao de Exc./Alt. — titulos baixados (industria)
  // [02/10/2026 - Alexandre Carvalho] tipo 'cp' = contas a pagar (aba nova da Liberação de Exc./Alt.)
  liberacaoBaixaBaixados: (ini, fim, tipo = 'cr') =>
    req(`/liberacao-baixa/baixados?ini=${ini || ''}&fim=${fim || ''}&tipo=${tipo}`),
  liberacaoExcLiberar: (dados) =>
    req('/liberacao-exc/liberar', { method: 'POST', body: JSON.stringify(dados) }),
  liberacaoExcRevogar: (id) =>
    req('/liberacao-exc/revogar', { method: 'POST', body: JSON.stringify({ id }) }),
  liberacaoExcLiberacoes: (agn, documento) =>
    req(`/liberacao-exc/liberacoes${agn ? `?agn=${agn}&documento=${encodeURIComponent(documento)}` : ''}`),

  // [09/10/2026 - Alexandre Carvalho] liberacao de troca de forma de recebimento (trigger CCS_T_LIBERA_FORMA_REC)
  liberacaoFormaTitulos: () => req('/liberacao-forma/titulos'),
  liberacaoFormaFormas: (fil) => req(`/liberacao-forma/formas?fil=${fil}`),
  liberacaoFormaLiberar: (dados) =>
    req('/liberacao-forma/liberar', { method: 'POST', body: JSON.stringify(dados) }),
  liberacaoFormaRevogar: (id) =>
    req('/liberacao-forma/revogar', { method: 'POST', body: JSON.stringify({ id }) }),
  liberacaoFormaLiberacoes: (org, lanc) =>
    req(`/liberacao-forma/liberacoes${org ? `?org=${org}&lanc=${lanc}` : ''}`),
  liberacaoFormaTrocas: (ini, fim) => req(`/liberacao-forma/trocas?ini=${ini || ''}&fim=${fim || ''}`),

  // [30/10/2026 - Alexandre Carvalho] menu Frete (Motoristas e Veiculos) saiu do Gestor: foi para o Portal de Dados da Industria, Expedicao > Motoristas / Veiculos (CCS_PCK_FRT_CAD_WEB, mesmas tabelas CCS_TB_GFIN_*)
  // [30/10/2026 - Alexandre Carvalho] Frete > 2a aprovacao (fluxo novo do frete)
  freteAprovacao: (dias) => req(`/frete/aprovacao?dias=${dias || 30}`),
  freteAprovar: (efe) => req(`/frete/aprovacao/${efe}`, { method: 'POST' }),

  // [06/08/2026 - Alexandre Carvalho] liberacao de agentes (flag de bloqueio por atraso)
  liberacaoAgnLiberados: () => req('/liberacao-agentes/liberados'),
  liberacaoAgnBusca: (q) => req(`/liberacao-agentes/busca?q=${encodeURIComponent(q)}`),
  liberacaoAgnLiberar: (dados) =>
    req('/liberacao-agentes/liberar', { method: 'POST', body: JSON.stringify(dados) }),
  liberacaoAgnRevogar: (dados) =>
    req('/liberacao-agentes/revogar', { method: 'POST', body: JSON.stringify(dados) }),
  liberacaoAgnHistorico: (dias, ini, fim) => req(`/liberacao-agentes/historico?dias=${dias || 30}${ini ? `&ini=${ini}` : ''}${fim ? `&fim=${fim}` : ''}`),

  // [25/10/2026 - Alexandre Carvalho] Fase 2 Quality: Baixar e conciliar (api/src/routes/baixarConciliar.js)
  bxcContas: () => req('/bxc/contas'),
  // [26/10/2026] Conciliacao bancaria: importacao do extrato + conferencia em niveis
  cbAnalisar: (body) => req('/cb/analisar', { method: 'POST', body: JSON.stringify(body) }),
  cbPreparar: (body) => req('/cb/preparar', { method: 'POST', body: JSON.stringify(body) }),
  cbImportar: (id) => req(`/cb/arquivos/${id}/importar`, { method: 'POST' }),
  cbArquivos: (conta) => req(`/cb/arquivos${conta ? `?conta=${conta}` : ''}`),
  cbArquivo: (id) => req(`/cb/arquivos/${id}`),
  cbConferencia: (p) => req(`/cb/conferencia?${new URLSearchParams(p)}`),
  cbCandidatos: (p) => req(`/cb/candidatos?${new URLSearchParams(p)}`),
  cbConciliar: (body) => req('/cb/conciliar', { method: 'POST', body: JSON.stringify(body) }),
  // [18/11/2026 - Alexandre Carvalho] Conciliacao bancaria - Cartao (arquivos da Rede, por filial)
  cbcFiliais: () => req('/cbc/filiais'),
  cbcAnalisar: (body) => req('/cbc/analisar', { method: 'POST', body: JSON.stringify(body) }),
  cbcPreparar: (body) => req('/cbc/preparar', { method: 'POST', body: JSON.stringify(body) }),
  cbcImportar: (id) => req(`/cbc/arquivos/${id}/importar`, { method: 'POST' }),
  cbcArquivos: (filial) => req(`/cbc/arquivos${filial ? `?filial=${filial}` : ''}`),
  cbcArquivo: (id) => req(`/cbc/arquivos/${id}`),
  cbcPendentes: (filial) => req(`/cbc/efetivar/pendentes?filial=${filial}`),                                   // [18/11/2026] Efetivar na conta REDE
  cbcEfetivar: (body) => req('/cbc/efetivar', { method: 'POST', body: JSON.stringify(body) }),
  cbcEfetivacoes: (filial) => req(`/cbc/efetivacoes${filial ? `?filial=${filial}` : ''}`),
  cbcConfCredito: (filial) => req(`/cbc/conferencia/credito?filial=${filial}`),                                // [19/11/2026] conferencia do credito
  cbcDepositos: (filial, escolhas, per) => req(`/cbc/depositos?filial=${filial}${per?.ini ? `&ini=${per.ini}&fim=${per.fim}` : ''}${escolhas && Object.keys(escolhas).length ? `&escolhas=${encodeURIComponent(JSON.stringify(escolhas))}` : ''}`),
  cbcDepResumo: (per) => req(`/cbc/depositos/resumo?ini=${per.ini}&fim=${per.fim}`),                       // [27/11/2026] chips de filial
  cbcDepExecutar: (body) => req('/cbc/depositos/executar', { method: 'POST', body: JSON.stringify(body) }),  // [27/11/2026] botao unico
  cbcIgnorar: (body) => req('/cbc/ignorar', { method: 'POST', body: JSON.stringify(body) }),
  cbcIgnorarVoltar: (id) => req(`/cbc/ignorar/${id}/voltar`, { method: 'POST', body: '{}' }),
  cbcHistorico: (filial, per) => req(`/cbc/historico?filial=${filial}&ini=${per.ini}&fim=${per.fim}`),   // [27/11/2026] + escolhas {nsu: 'seq:lancto'}                                            // [20/11/2026] perna do Mega (extrato Itau)
  cbcDepConciliar: (body) => req('/cbc/depositos/conciliar', { method: 'POST', body: JSON.stringify(body) }),
  cbcDepBaixar: (body) => req('/cbc/depositos/baixar', { method: 'POST', body: JSON.stringify(body) }),   // [27/11/2026] baixar agora, conciliar depois
  bxcPendentes: (params) => req(`/bxc/pendentes?${new URLSearchParams(Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v != null && v !== '')))}`),
  bxcTitulos: (params) => req(`/bxc/titulos?${new URLSearchParams(Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v != null && v !== '')))}`),
  bxcExecutar: (body) => req('/bxc/executar', { method: 'POST', body: JSON.stringify(body) }),
  bxcConciliar: (body) => req('/bxc/conciliar', { method: 'POST', body: JSON.stringify(body) }),
  bxcReal: (body) => req('/bxc/real', { method: 'POST', body: JSON.stringify(body) }),
  bxcLancar: (body) => req('/bxc/lancar', { method: 'POST', body: JSON.stringify(body) }),
  bxcDepdin: (body) => req('/bxc/depdin', { method: 'POST', body: JSON.stringify(body) }),   // [23/11/2026] deposito em dinheiro do dia (loja)
  bxcContasOrg: (org) => req(`/bxc/contas-org?org=${encodeURIComponent(org || '')}`),   // [03/11/2026]
  bxcRecRegras: () => req('/bxc/recdesp-regras'),   // [03/11/2026] regras da recuperacao de despesas (711)
  bxcRecRegraSalvar: (body) => req('/bxc/recdesp-regras', { method: 'POST', body: JSON.stringify(body) }),
  bxcRecRegraExcluir: (id) => req(`/bxc/recdesp-regras/${id}`, { method: 'DELETE' }),
  bxcFiliais: (org) => req(`/bxc/filiais?org=${encodeURIComponent(org || '')}`),   // [03/11/2026]
  bxcChdev: (body) => req('/bxc/chdev', { method: 'POST', body: JSON.stringify(body) }),   // [03/11/2026] cheque recebido devolvido
  bxcAgentes: (params) => req(`/bxc/agentes?${new URLSearchParams(params || {})}`),
  bxcEstornar: (log_id) => req('/bxc/estornar', { method: 'POST', body: JSON.stringify({ log_id }) }),
  bxcFeitas: (params) => req(`/bxc/feitas?${new URLSearchParams(Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v != null && v !== '')))}`),
  bxcIgnorar: (cba, motivo) => req('/bxc/ignorar', { method: 'POST', body: JSON.stringify({ cba, motivo }) }),
  bxcDesignorar: (cba) => req(`/bxc/ignorar/${cba}`, { method: 'DELETE' }),
  bxcIgnoradas: (conta) => req(`/bxc/ignoradas${conta ? `?conta=${conta}` : ''}`),
  bxcDepara: () => req('/bxc/depara'),
  bxcDeparaSalvar: (row) => req('/bxc/depara', { method: 'POST', body: JSON.stringify(row) }),
  bxcDeparaExcluir: (id) => req(`/bxc/depara/${id}`, { method: 'DELETE' }),
  bxcConfig: () => req('/bxc/config'),
  bxcConfigSalvar: (body) => req('/bxc/config', { method: 'PUT', body: JSON.stringify(body) }),
  bxcContasMega: (q) => req(`/bxc/contas-mega?q=${encodeURIComponent(q || '')}`),
  bxcPedidos: (status, dias) => req(`/bxc/pedidos?status=${status || 'P'}${dias ? `&dias=${dias}` : ''}`),
  bxcPedidoCriar: (body) => req('/bxc/pedidos', { method: 'POST', body: JSON.stringify(body) }),
  bxcPedidoLiberar: (id, body) => req(`/bxc/pedidos/${id}/liberar`, { method: 'POST', body: JSON.stringify(body || {}) }),
  bxcPedidoNegar: (id, body) => req(`/bxc/pedidos/${id}/negar`, { method: 'POST', body: JSON.stringify(body || {}) }),
  // multipart: o navegador define o Content-Type com o boundary (req() forcaria JSON), por isso o fetch e direto, com o mesmo token
  bxcComprovante: async (formData) => {
    const s = getSession(); const headers = {};
    if (s?.accessToken) headers['Authorization'] = `Bearer ${s.accessToken}`;
    if (s?.user?.jti)   headers['X-JTI'] = s.user.jti;
    const res = await fetch('/api/bxc/comprovante', { method: 'POST', body: formData, headers, credentials: 'include' });
    if (res.status === 401) { clearSession(); if (location.pathname !== '/login') location.href = '/login'; throw new Error('unauthorized'); }
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || (await res.text().catch(() => '')) || res.statusText);
    return res.json();
  },
  bxcComprovanteUrl: (id) => `/api/bxc/comprovante/${id}`,
  bxcRoboRodar: () => req('/bxc/robo/rodar', { method: 'POST' }),
  // [02/12/2026 - Alexandre Carvalho] Cheques no Gestor (modulo CHEQUES, sql/52): cadastro, consulta e posicao
  chqFiltros: () => req('/cheques/filtros'),
  chqLista: (params) => req(`/cheques?${new URLSearchParams(Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v != null && v !== '')))}`),
  chqPainel: (params) => req(`/cheques/painel?${new URLSearchParams(Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v != null && v !== '')))}`),
  chqAgentes: (q, tau) => req(`/cheques/agentes?q=${encodeURIComponent(q || '')}${tau ? `&tau=${tau}` : ''}`),
  chqTitulos: (params) => req(`/cheques/titulos?${new URLSearchParams(Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v != null && v !== '')))}`),
  chqBaixa: (body) => req('/cheques/baixa', { method: 'POST', body: JSON.stringify(body) }),
  chqBaixas: (tipo, dias) => req(`/cheques/baixas?tipo=${tipo}${dias ? `&dias=${dias}` : ''}`),
  chqContas: () => req('/cheques/contas'),
  chqLotes: (dias) => req(`/cheques/lotes${dias ? `?dias=${dias}` : ''}`),
  chqLote: (id) => req(`/cheques/lotes/${id}`),
  chqLoteCriar: (body) => req('/cheques/lotes', { method: 'POST', body: JSON.stringify(body) }),
  chqLoteDesfazer: (id, motivo) => req(`/cheques/lotes/${id}`, { method: 'DELETE', body: JSON.stringify({ motivo }) }),
  chqDevolucao: (body) => req('/cheques/devolucao', { method: 'POST', body: JSON.stringify(body) }),
  chqDevolucoes: (dias) => req(`/cheques/devolucoes${dias ? `?dias=${dias}` : ''}`),
  chqDetalhe: (seq) => req(`/cheques/${seq}`),
  chqIncluir: (body) => req('/cheques', { method: 'POST', body: JSON.stringify(body) }),
  chqAlterar: (seq, body) => req(`/cheques/${seq}`, { method: 'PUT', body: JSON.stringify(body) }),
  chqExcluir: (seq, motivo) => req(`/cheques/${seq}`, { method: 'DELETE', body: JSON.stringify({ motivo }) }),

  // [04/12/2026 - Alexandre Carvalho] Relatorios > Financeiro Analitico
  faFiliais:  () => req('/financeiro-analitico/filiais'),
  faTiposDoc: (origem) => req(`/financeiro-analitico/tipos-doc?origem=${origem || 'P'}`),
  faAgentes:  (q) => req(`/financeiro-analitico/agentes?q=${encodeURIComponent(q || '')}`),
  faRelatorio: (params) => req(`/financeiro-analitico?${new URLSearchParams(
    Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v != null && v !== '')))}`),
};
