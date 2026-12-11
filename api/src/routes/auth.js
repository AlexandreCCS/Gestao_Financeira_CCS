// [05/05/2026 - Alexandre Carvalho] Rotas de autenticacao via Mega
import crypto from 'node:crypto';
import { loginMega, getModulosUsuario, getAcessoPortal } from '../soap/mega.js';
import { newRefreshToken, REFRESH_TTL_SEC, setSession, getSession, delSession } from '../auth/jwt.js';

export default async function authRoutes(app) {

  app.post('/auth/login', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', required: ['login','senha'],
        properties: { login: { type:'string', minLength:2 }, senha: { type:'string', minLength:1 } }
      }
    }
  }, async (req, reply) => {
    const { login, senha } = req.body;
    const u = await loginMega(login, senha);
    // [14/05/2026 - Alexandre Carvalho] Gate explicito: so 'A' (admin) ou 'U'
    // (usuario). Qualquer outro valor (inclusive 'N'/vazio) = sem acesso.
    if (!['A','U'].includes(u.PERM_GFIN)) {
      return reply.code(403).send({ error: 'sem_acesso',
        message: 'Voce nao tem acesso ao Gestor Financeiro CCS. Solicite ao admin liberar GRU_CH_GFIN_CCS.'
      });
    }
    // [14/05/2026 - Alexandre Carvalho] Modulos visiveis: admin ve todos os
    // ativos, usuario so os liberados em CCS_TB_GFIN_PERM_USU.
    const modulos = await getModulosUsuario(u.GRU_IN_CODIGO, u.PERM_GFIN);
    const jti = crypto.randomUUID();
    const payload = {
      sub:   String(u.GRU_IN_CODIGO),
      login: u.GRU_ST_NOME,
      nome:  u.GRU_ST_NOMECOMPLETO,
      email: u.GRU_ST_EMAIL,
      perm:  u.PERM_GFIN,   // 'A' admin / 'U' usuario
      modulos,              // [{codigo,nome,ordem}] visiveis no menu
      jti
    };
    const accessToken = await reply.jwtSign(payload);
    const refresh     = newRefreshToken();
    await setSession(app.redis, jti, { ...payload, refresh });
    reply.setCookie('gf_rt', refresh, {
      httpOnly: true, sameSite: 'strict', secure: true, path: '/', maxAge: REFRESH_TTL_SEC
    });
    return { user: payload, accessToken };
  });

  // [11/12/2026 - RONALDO FAJAN] Login pelo Portal de Dados Quality (nginx do portal: /api/gfin/* -> gf-api). Mesma senha do
  // Mega (loginMega), mas a permissao vem do Controle de Acesso do PORTAL (telas 'gfin_*', getAcessoPortal), nao do
  // GRU_CH_GFIN_CCS: o usuario nao precisa ter acesso ao Gestor. Token com perm 'U' + origem 'portal' + admMods; o
  // authenticate (server.js) so deixa esse token nas rotas das telas migradas. O /auth/login do Gestor nao muda.
  // Limite por LOGIN (pelo proxy todos os usuarios do portal chegam com o mesmo IP).
  app.post('/auth/portal', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute',
      keyGenerator: (req) => `portal:${String(req.body?.login || '').trim().toUpperCase()}` } },
    schema: {
      body: {
        type: 'object', required: ['login','senha'],
        properties: { login: { type:'string', minLength:2 }, senha: { type:'string', minLength:1 } }
      }
    }
  }, async (req, reply) => {
    const { login, senha } = req.body;
    const u = await loginMega(login, senha);
    const ac = await getAcessoPortal(u.GRU_IN_CODIGO);
    if (!ac.modulos.length) {
      return reply.code(403).send({ error: 'sem_acesso',
        message: 'Sem permissao para as telas do Gestor Financeiro no Portal de Dados. Solicite no Controle de Acesso do portal.'
      });
    }
    const jti = crypto.randomUUID();
    const payload = {
      sub:     String(u.GRU_IN_CODIGO),
      login:   u.GRU_ST_NOME,
      nome:    u.GRU_ST_NOMECOMPLETO,
      email:   u.GRU_ST_EMAIL,
      perm:    'U',
      modulos: ac.modulos,
      admMods: ac.admMods,
      origem:  'portal',
      jti
    };
    const accessToken = await reply.jwtSign(payload);
    const refresh     = newRefreshToken();
    await setSession(app.redis, jti, { ...payload, refresh });
    reply.setCookie('gf_rt', refresh, {
      httpOnly: true, sameSite: 'strict', secure: true, path: '/', maxAge: REFRESH_TTL_SEC
    });
    return { user: payload, accessToken };
  });

  app.post('/auth/refresh', async (req, reply) => {
    const rt = req.cookies?.gf_rt;
    if (!rt) return reply.code(401).send({ error: 'no_refresh' });
    const jti = req.headers['x-jti'];
    if (!jti) return reply.code(401).send({ error: 'missing_jti' });
    const sess = await getSession(app.redis, jti);
    if (!sess || sess.refresh !== rt) return reply.code(401).send({ error: 'invalid_refresh' });
    const newRt = newRefreshToken();
    sess.refresh = newRt;
    // [14/05/2026 - Alexandre Carvalho] Reconsulta modulos a cada refresh para
    // mudancas de permissao do admin propagarem sem exigir novo login.
    // [11/12/2026 - RONALDO FAJAN] sessao aberta pelo Portal de Dados: reconsulta o Controle de Acesso do PORTAL; sem
    // nenhuma tela 'gfin_*' a sessao cai (permissao retirada vale em ate 15 min, o tempo do access token).
    let extra = {};
    if (sess.origem === 'portal') {
      const ac = await getAcessoPortal(Number(sess.sub));
      if (!ac.modulos.length) {
        await delSession(app.redis, jti);
        reply.clearCookie('gf_rt', { path: '/' });
        return reply.code(401).send({ error: 'sem_acesso' });
      }
      sess.modulos = ac.modulos;
      sess.admMods = ac.admMods;
      extra = { admMods: sess.admMods, origem: 'portal' };
    } else {
      sess.modulos = await getModulosUsuario(Number(sess.sub), sess.perm);
    }
    await setSession(app.redis, jti, sess);
    const accessToken = await reply.jwtSign({
      sub: sess.sub, login: sess.login, nome: sess.nome,
      email: sess.email, perm: sess.perm, modulos: sess.modulos, ...extra, jti
    });
    reply.setCookie('gf_rt', newRt, {
      httpOnly: true, sameSite: 'strict', secure: true, path: '/', maxAge: REFRESH_TTL_SEC
    });
    return { accessToken };
  });

  app.post('/auth/logout', { preHandler: [app.authenticate] }, async (req, reply) => {
    await delSession(app.redis, req.user.jti);
    reply.clearCookie('gf_rt', { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', { preHandler: [app.authenticate] }, async (req) => {
    return { user: req.user };
  });
}
