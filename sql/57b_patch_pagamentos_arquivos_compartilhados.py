# [04/12/2026 - Alexandre Carvalho] insere o modulo Inteligencia de Pagamentos (fases 1 e 2) nos 4 arquivos compartilhados (idempotente; serve para o repo e para as copias da VPS)
import io, sys
root = sys.argv[1]
def patch(path, pares):
    p = root + '/' + path; s = io.open(p, encoding='utf-8').read(); orig = s
    for anc, novo, marca in pares:
        if marca in s: continue
        assert s.count(anc) == 1, (path, anc[:60], s.count(anc))
        s = s.replace(anc, anc + novo)
    if s != orig: io.open(p, 'w', encoding='utf-8').write(s); print('patch', path)
    else: print('ja tinha', path)
patch('web/src/modulos.js', [(
  "  CREDITO: {\n    label: 'Inteligência de Crédito',\n    rota:  '/credito/painel',\n    submenus: [\n      { rota: '/credito/painel',   label: 'Painel Executivo' },\n      { rota: '/credito/carteira', label: 'Carteira de Crédito' },\n    ],\n  },\n",
  "  // [04/12/2026 - Alexandre Carvalho] Inteligencia de Pagamentos: espelho do credito para o CONTAS A PAGAR (sql/57, modulo PAGAMENTOS)\n  PAGAMENTOS: {\n    label: 'Inteligência de Pagamentos',\n    rota:  '/pagamentos/painel',\n    submenus: [\n      { rota: '/pagamentos/painel',   label: 'Painel Executivo' },\n      { rota: '/pagamentos/carteira', label: 'Carteira de Fornecedores' },\n    ],\n  },\n", "PAGAMENTOS: {")])
patch('web/src/main.jsx', [
  ("import PainelExecutivo from './pages/credito/PainelExecutivo.jsx';\n",
   "// [04/12/2026 - Alexandre Carvalho] Inteligencia de Pagamentos (contas a pagar)\nimport PainelPagamentos from './pages/pagamentos/PainelPagamentos.jsx';\nimport CarteiraFornecedores from './pages/pagamentos/CarteiraFornecedores.jsx';\nimport FichaFornecedor from './pages/pagamentos/FichaFornecedor.jsx';\nimport ParametrosFornecedor from './pages/pagamentos/ParametrosFornecedor.jsx';\n", "PainelPagamentos from"),
  ("import ParametrosFornecedor from './pages/pagamentos/ParametrosFornecedor.jsx';\n", "import AjudaPagamentos from './pages/pagamentos/Ajuda.jsx';\n", "AjudaPagamentos from"),
  ("      <Route path=\"/credito/ajuda\"        element={<Protect modulo=\"CREDITO\"><AjudaCredito /></Protect>} />\n",
   "      {/* [04/12/2026 - Alexandre Carvalho] modulo Inteligencia de Pagamentos (permissao PAGAMENTOS, sql/57) */}\n      <Route path=\"/pagamentos/painel\"          element={<Protect modulo=\"PAGAMENTOS\"><PainelPagamentos /></Protect>} />\n      <Route path=\"/pagamentos/carteira\"        element={<Protect modulo=\"PAGAMENTOS\"><CarteiraFornecedores /></Protect>} />\n      <Route path=\"/pagamentos/fornecedor/:agn\" element={<Protect modulo=\"PAGAMENTOS\"><FichaFornecedor /></Protect>} />\n      <Route path=\"/pagamentos/parametros\"      element={<Protect modulo=\"PAGAMENTOS\" adminOnly><ParametrosFornecedor /></Protect>} />\n", "/pagamentos/painel"),
  ("      <Route path=\"/pagamentos/parametros\"      element={<Protect modulo=\"PAGAMENTOS\" adminOnly><ParametrosFornecedor /></Protect>} />\n",
   "      <Route path=\"/pagamentos/ajuda\"           element={<Protect modulo=\"PAGAMENTOS\"><AjudaPagamentos /></Protect>} />\n", "/pagamentos/ajuda")])
patch('web/src/api/client.js', [
  ("  creditoPainel:     ()    => req('/credito/painel'),\n",
   "  // [04/12/2026 - Alexandre Carvalho] inteligencia de pagamentos (contas a pagar)\n  pagPainel:     ()    => req('/pagamentos/painel'),\n  pagCarteira:   ()    => req('/pagamentos/carteira'),\n  pagFornecedor: (agn) => req(`/pagamentos/fornecedor/${agn}`),\n  pagParametros: ()    => req('/pagamentos/parametros'),\n  pagSalvarParametros: (parametros) => req('/pagamentos/parametros', { method: 'PUT', body: JSON.stringify({ parametros }) }),\n", "pagPainel:"),
  ("  pagParametros: ()    => req('/pagamentos/parametros'),\n", "  pagExemplo:    ()    => req('/pagamentos/exemplo'),\n", "pagExemplo:"),
  ("  pagExemplo:    ()    => req('/pagamentos/exemplo'),\n", "  pagAnalitico:  (tipo, chave) => req(`/pagamentos/analitico?tipo=${encodeURIComponent(tipo)}${chave != null ? `&chave=${encodeURIComponent(chave)}` : ''}`),\n", "pagAnalitico:")])
patch('api/src/server.js', [
  ("import creditoRoutes       from './routes/credito.js';\n",
   "// [04/12/2026 - Alexandre Carvalho] Inteligencia de Pagamentos (contas a pagar; sql/57)\nimport pagamentosRoutes    from './routes/pagamentos.js';\n", "pagamentosRoutes    from"),
  ("await app.register(creditoRoutes);\n", "await app.register(pagamentosRoutes);\n", "register(pagamentosRoutes)")])
