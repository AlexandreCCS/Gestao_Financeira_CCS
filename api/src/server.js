// [05/05/2026 - Alexandre Carvalho] Gestor Financeiro CCS - API Fastify entrypoint
import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import IORedis from 'ioredis';

import { createMemRedis } from './redis-mem.js';
import { jwtConfig } from './auth/jwt.js';
import authRoutes         from './routes/auth.js';
import fluxoCaixaRoutes   from './routes/fluxoCaixa.js';
import saldosBancoRoutes  from './routes/saldosBanco.js';
import conciliacaoRoutes  from './routes/conciliacao.js';
import fluxoPrevioRoutes  from './routes/fluxoPrevio.js';
import fluxoDocsRoutes    from './routes/fluxoDocs.js';
import adminRoutes        from './routes/admin.js';
import inadimplenciaRoutes from './routes/inadimplencia.js';
import creditoRoutes       from './routes/credito.js';
// [04/12/2026 - Alexandre Carvalho] Inteligencia de Pagamentos (contas a pagar; sql/57)
import pagamentosRoutes    from './routes/pagamentos.js';
// [10/07/2026 - Alexandre Carvalho] modulo Liberacao de Data de Baixa
import liberacaoBaixaRoutes from './routes/liberacaoBaixa.js';
import calculadoraJurosRoutes from './routes/calculadoraJuros.js';   // [26/11/2026] Baixas/Conciliacao > Calculadora de juros e multa
// [06/08/2026 - Alexandre Carvalho] Liberacao de Agentes (flag de bloqueio por atraso)
import liberacaoAgentesRoutes from './routes/liberacaoAgentes.js';
// [09/10/2026 - Alexandre Carvalho] liberacao de troca de forma de recebimento
import liberacaoFormaRecRoutes from './routes/liberacaoFormaRec.js';
// [21/09/2026 - Alexandre Carvalho] Baixas/Conciliacao: baixa automatica de contas a pagar pelo extrato do banco
import baixasExtratoRoutes from './routes/baixasExtrato.js';
// [23/09/2026 - Alexandre Carvalho] BI Fechamento (grupo) - dashboard consolidado
import biFechamentoRoutes from './routes/biFechamento.js';
// [30/10/2026 - Alexandre Carvalho] menu Frete (Motoristas e Veiculos) saiu do Gestor: foi para o Portal de Dados da Industria, Expedicao > Motoristas / Veiculos (CCS_PCK_FRT_CAD_WEB, mesmas tabelas CCS_TB_GFIN_*)
// [30/10/2026 - Alexandre Carvalho] Frete > 2a aprovacao (fluxo novo do frete: titulo final com o adiantamento baixado)
import freteAprovacaoRoutes from './routes/freteAprovacao.js';
// [25/10/2026 - Alexandre Carvalho] Fase 2 Quality: Baixar e conciliar (motor, execucao, encargos, de-para, comprovante OCR, robo)
import baixarConciliarRoutes from './routes/baixarConciliar.js';
// [26/10/2026 - Alexandre Carvalho] Conciliacao bancaria: importacao do extrato + conferencia em niveis (Quality)
import conciliacaoBancariaRoutes from './routes/conciliacaoBancaria.js';
// [18/11/2026 - Alexandre Carvalho] Conciliacao bancaria - Cartao: importacao dos arquivos da Rede por filial
import conciliacaoCartaoRoutes from './routes/conciliacaoCartao.js';
// [27/11/2026 - Ronaldo Fajan] Conciliacao PIX I: lancamentos das contas PIX conciliados pelo comprovante (sql/46)
import conciliacaoPixRoutes from './routes/conciliacaoPix.js';
// [02/12/2026 - Alexandre Carvalho] Cheques no Gestor (customizacao "Cadastro de Cheque" do Mega; sql/52)
import chequesRoutes from './routes/cheques.js';

// [04/12/2026 - Alexandre Carvalho] Relatorios > Financeiro Analitico (o relatorio do Mega no Gestor)
import financeiroAnaliticoRoutes from './routes/financeiroAnalitico.js';

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'info' },
  bodyLimit: 10 * 1024 * 1024
});

await app.register(cors, {
  origin: (origin, cb) => cb(null, true),  // mesmo dominio via Caddy
  credentials: true
});
await app.register(cookie);
await app.register(jwt, jwtConfig);
// [09/07/2026 - Alexandre Carvalho] DEV LOCAL sem REDIS_URL: shim em memoria + rate-limit in-memory (so na copia ~/dev)
await app.register(rateLimit, {
  global: false,
  max: 200, timeWindow: '1 minute',
  ...(process.env.REDIS_URL ? { redis: new IORedis(process.env.REDIS_URL) } : {})
});

// Redis client + decorator
const redis = process.env.REDIS_URL ? new IORedis(process.env.REDIS_URL) : createMemRedis();
app.decorate('redis', redis);

// [11/12/2026 - RONALDO FAJAN] Token aberto pelo Portal de Dados Quality (/auth/portal, origem 'portal'): so vale nas rotas
// das telas migradas para o portal (Cheques e Baixas/Conciliacao). Algumas rotas daqui so pedem login (sem modulo); sem esta
// trava o token do portal abriria o resto do Gestor. Tela nova migrada = prefixo novo aqui.
const PORTAL_ROTAS = ['/auth/', '/cheques', '/bxc/', '/baixas-conciliacao/', '/calculadora-juros/', '/cb/', '/cbc/', '/pix/',
                      '/fluxo-previo/extrato/'];
const casaRota = (p, r) => p === r.replace(/\/$/, '') || p.startsWith(r.endsWith('/') ? r : `${r}/`) || p === r;
// [11/12/2026 - RONALDO FAJAN] Liberacao e Frete no portal. As rotas destas telas so pedem login (no Gestor quem esconde e o
// menu); para o token do portal o modulo da tela e conferido aqui, senao quem tem so Cheques no portal chamaria a liberacao.
const PORTAL_ROTAS_MODULO = [
  ['/liberacao-baixa',   'LIBERACAO_BAIXA'],
  ['/liberacao-exc',     'LIBERACAO_BAIXA'],
  ['/liberacao-forma',   'LIBERACAO_BAIXA'],
  ['/liberacao-agentes', 'LIBERACAO_AGENTES'],
  ['/frete/',            'FRETE'],
];
const rotaDoPortal = (url) => {
  const p = String(url || '').split('?')[0];
  return PORTAL_ROTAS.some(r => casaRota(p, r));
};
const moduloDaRotaPortal = (url) => {
  const p = String(url || '').split('?')[0];
  const m = PORTAL_ROTAS_MODULO.find(([r]) => casaRota(p, r));
  return m ? m[1] : undefined;
};

// Auth middleware
app.decorate('authenticate', async (req, reply) => {
  try { await req.jwtVerify(); }
  catch { return reply.code(401).send({ error: 'unauthorized' }); }
  if (req.user?.origem === 'portal') {
    const mod = moduloDaRotaPortal(req.url);
    if (mod === undefined && !rotaDoPortal(req.url)) {
      return reply.code(403).send({ error: 'fora_do_portal', message: 'Esta rota nao faz parte das telas do Gestor no Portal de Dados.' });
    }
    if (mod && !(req.user.modulos || []).some(m => m.codigo === mod)) {
      return reply.code(403).send({ error: 'sem_modulo', message: 'Seu usuario nao tem esta tela no Controle de Acesso do Portal de Dados.' });
    }
  }
});

// Healthcheck
app.get('/health', async () => ({
  ok: true, version: '1.0.0',
  uptime_s: Math.floor(process.uptime()),
  ts: new Date().toISOString()
}));

// Rotas
await app.register(authRoutes);
await app.register(biFechamentoRoutes);
await app.register(saldosBancoRoutes);
await app.register(conciliacaoRoutes);
await app.register(fluxoPrevioRoutes);
await app.register(fluxoDocsRoutes);
await app.register(fluxoCaixaRoutes);
await app.register(adminRoutes);
await app.register(inadimplenciaRoutes);
await app.register(creditoRoutes);
await app.register(pagamentosRoutes);
await app.register(liberacaoBaixaRoutes);
await app.register(calculadoraJurosRoutes);
await app.register(liberacaoAgentesRoutes);
await app.register(liberacaoFormaRecRoutes);
await app.register(baixasExtratoRoutes);
await app.register(freteAprovacaoRoutes);
await app.register(baixarConciliarRoutes);
await app.register(conciliacaoBancariaRoutes);
await app.register(conciliacaoCartaoRoutes);
await app.register(conciliacaoPixRoutes);
await app.register(chequesRoutes);
await app.register(financeiroAnaliticoRoutes);

const port = parseInt(process.env.PORT || '3000', 10);
app.listen({ host: '0.0.0.0', port })
   .then(() => app.log.info(`gestor-financeiro API on :${port}`))
   .catch(err => { app.log.error(err); process.exit(1); });
