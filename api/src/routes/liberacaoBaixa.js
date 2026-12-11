// [10/07/2026 - CRIADO POR ALEXANDRE CARVALHO] Rotas do modulo Liberacao de
// Data de Baixa do Gestor Financeiro CCS.
//   GET /liberacao-baixa/titulos?pdv=S|N - todos os titulos do contas a receber
//        com saldo em aberto (FIN_VW_CONTASRECEBER, SALDO_EM_ABERTO > 0), com
//        cliente, forma de recebimento (HCOB), datas e dias de atraso.
//        PDV (previstos do varejo, ~15 mil linhas) fica fora por padrao e entra
//        com pdv=S. KPIs calculados sobre o conjunto retornado.
// Contexto: a trava CCS_T_DATA_BAIXA (FIN_MOVIMENTO) bloqueia baixa de credito
// com data retroativa para quem nao tem a flag GRU_ST_BAIXA_DATAANT — esta tela
// e o ponto unico de visao dos titulos em aberto para gestao dessas liberacoes.
import { megaQuery, megaExec } from '../soap/mega.js';

// [23/07/2026 - Alexandre Carvalho] preHandler: bloqueia quem nao for admin
// (mesmo padrao do modulo de credito) - usado no PUT de parametros.
async function adminOnly(req, reply) {
  // [11/12/2026 - RONALDO FAJAN] ou administrador da Liberacao vindo do Portal de Dados (admMods, tela gfin_lib_baixa_param)
  if (req.user?.perm !== 'A' && !(req.user?.admMods || []).includes('LIBERACAO_BAIXA')) {
    return reply.code(403).send({ error: 'admin_only',
      message: 'Acesso restrito a administradores.' });
  }
}

const num = v => Number(v || 0);
const RX_DATA = /^\d{4}-\d{2}-\d{2}$/;
// sanitiza texto que entra em literal SQL (dobra aspas, corta tamanho)
const lit = (s, max) => String(s ?? '').slice(0, max).replace(/'/g, "''");

export default async function liberacaoBaixaRoutes(app) {
  const guard = { preHandler: [app.authenticate] };

  // [10/07/2026 - Alexandre Carvalho] PDV (previstos do varejo) SEMPRE fora,
  // sem toggle - pedido do Alexandre em 10/07.
  // [23/07/2026 - Alexandre Carvalho] IMPCREC fora por padrao; parametro
  // LIB_BAIXA_MOSTRA_IMPCREC = 1 (modal Parametros) volta a exibir.
  // [23/07/2026 - Alexandre Carvalho] Empresas do grupo (agente com TAU 'G' no
  // GLO_AGENTES_ID: 100/200/300/400/401...) fora por padrao; parametro
  // LIB_BAIXA_MOSTRA_GRUPO = 1 volta a exibir.
  app.get('/liberacao-baixa/titulos', guard, async () => {
    const par = await megaQuery(`
      SELECT PARAM_ST_CHAVE CHAVE, PARAM_RE_VALOR V FROM MEGA.CCS_TB_GFIN_PARAM
       WHERE PARAM_ST_CHAVE IN ('LIB_BAIXA_MOSTRA_IMPCREC','LIB_BAIXA_MOSTRA_GRUPO')`);
    const pv = Object.fromEntries(par.map(r => [r.CHAVE, num(r.V)]));
    const filtroImpcrec = pv.LIB_BAIXA_MOSTRA_IMPCREC === 1 ? '' : `AND C.TPD_ST_CODIGO <> 'IMPCREC'`;
    // grupo = TAU 'G' no cadastro OU agente incluido manualmente na tabela de
    // extensao CCS_TB_GFIN_LIB_GRUPO_AGN (cadastros-cliente das empresas do grupo)
    const filtroGrupo = pv.LIB_BAIXA_MOSTRA_GRUPO === 1 ? '' : `
         AND NOT EXISTS (SELECT 1 FROM MEGA.GLO_AGENTES_ID GI
                          WHERE GI.AGN_IN_CODIGO = C.AGN_IN_CODIGO
                            AND GI.AGN_TAU_ST_CODIGO = 'G')
         AND NOT EXISTS (SELECT 1 FROM MEGA.CCS_TB_GFIN_LIB_GRUPO_AGN GX
                          WHERE GX.AGN_IN_CODIGO = C.AGN_IN_CODIGO)`;
    const rows = await megaQuery(`
      SELECT C.AGN_IN_CODIGO                                   AS AGN,
             NVL(G.AGN_ST_NOME, G.AGN_ST_FANTASIA)             AS CLIENTE,
             C.FIL_IN_CODIGO                                   AS FIL,
             C.MOV_ST_DOCUMENTO                                AS DOC,
             C.MOV_ST_PARCELA                                  AS PARC,
             C.TPD_ST_CODIGO                                   AS TPD,
             SUBSTR(NVL(C.HCOB_ST_DESCRICAO, ''), 1, 60)       AS FORMA_RECEB,
             TO_CHAR(C.MOV_DT_DATADOCTO, 'YYYY-MM-DD')         AS EMISSAO,
             TO_CHAR(C.MOV_DT_VENCTO,    'YYYY-MM-DD')         AS VENCTO,
             TO_CHAR(C.MOV_DT_PRORROGADO,'YYYY-MM-DD')         AS PRORROGADO,
             TRUNC(SYSDATE) - TRUNC(C.MOV_DT_PRORROGADO)       AS DIAS,
             C.MOV_RE_VALOR                                    AS VALOR,
             C.SALDO_EM_ABERTO                                 AS SALDO
        FROM MEGA.FIN_VW_CONTASRECEBER C,
             MEGA.GLO_AGENTES           G
       WHERE C.SALDO_EM_ABERTO > 0
         AND C.TPD_ST_CODIGO <> 'PDV'
         ${filtroImpcrec}
         ${filtroGrupo}
         AND G.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO
       ORDER BY C.MOV_DT_PRORROGADO, C.AGN_IN_CODIGO`);

    const titulos = rows.map(r => ({
      agn_id:      num(r.AGN),
      cliente:     r.CLIENTE || `Cliente ${r.AGN}`,
      fil_id:      num(r.FIL),
      documento:   r.DOC || '',
      parcela:     r.PARC || '',
      tipo:        r.TPD || '',
      forma_receb: r.FORMA_RECEB || '',
      emissao:     r.EMISSAO || null,
      vencto:      r.VENCTO || null,
      prorrogado:  r.PRORROGADO || null,
      dias_atraso: num(r.DIAS),          // positivo = vencido; negativo = a vencer
      valor:       num(r.VALOR),
      saldo:       num(r.SALDO)
    }));

    const venc = titulos.filter(t => t.dias_atraso > 0);
    const avenc = titulos.filter(t => t.dias_atraso <= 0);
    return {
      total: titulos.length,
      kpi: {
        qt_titulos:    titulos.length,
        saldo_total:   titulos.reduce((s, t) => s + t.saldo, 0),
        qt_clientes:   new Set(titulos.map(t => t.agn_id)).size,
        qt_vencidos:   venc.length,
        saldo_vencido: venc.reduce((s, t) => s + t.saldo, 0),
        qt_avencer:    avenc.length,
        saldo_avencer: avenc.reduce((s, t) => s + t.saldo, 0),
        maior_atraso:  venc.reduce((m, t) => Math.max(m, t.dias_atraso), 0)
      },
      titulos
    };
  });

  // [10/07/2026 - Alexandre Carvalho] Libera uma DATA de baixa retroativa para
  // um titulo (FIL+AGN+DOC+PARCELA). A trigger CCS_T_DATA_BAIXA passa a aceitar
  // baixa de credito com MOV_DT_DATADOCTO = data liberada e loga a execucao.
  app.post('/liberacao-baixa/liberar', {
    ...guard,
    schema: {
      body: {
        type: 'object',
        required: ['fil', 'agn', 'documento', 'data'],
        properties: {
          fil:       { type: 'integer', minimum: 1 },
          agn:       { type: 'integer', minimum: 1 },
          documento: { type: 'string',  minLength: 1, maxLength: 20 },
          parcela:   { type: 'string',  maxLength: 6 },
          data:      { type: 'string',  pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          motivo:    { type: 'string',  maxLength: 200 }
        }
      }
    }
  }, async (req, reply) => {
    const { fil, agn, data } = req.body;
    const documento = lit(req.body.documento, 20);
    const parcela   = lit(req.body.parcela || '', 6);
    const motivo    = lit(req.body.motivo || '', 200);
    if (data >= new Date().toISOString().slice(0, 10)) {
      return reply.code(400).send({ error: 'data_invalida',
        message: 'A data liberada precisa ser anterior a hoje (baixa retroativa).' });
    }

    // ja existe liberacao ativa identica?
    const dup = await megaQuery(`
      SELECT COUNT(*) N FROM MEGA.CCS_TB_LIBERA_DATA_BAIXA
       WHERE FIL_IN_CODIGO = ${num(fil)} AND AGN_IN_CODIGO = ${num(agn)}
         AND LIB_ST_DOCUMENTO = '${documento}'
         AND NVL(LIB_ST_PARCELA,'~') = NVL('${parcela}','~')
         AND LIB_DT_BAIXA = TO_DATE('${data}','YYYY-MM-DD')
         AND LIB_CH_STATUS = 'A'`);
    if (num(dup[0]?.N) > 0) {
      return reply.code(409).send({ error: 'ja_liberado',
        message: 'Este título já tem uma liberação ativa para esta data.' });
    }

    await megaExec(`
      BEGIN
        INSERT INTO MEGA.CCS_TB_LIBERA_DATA_BAIXA
          (LIB_IN_CODIGO, FIL_IN_CODIGO, AGN_IN_CODIGO, LIB_ST_DOCUMENTO, LIB_ST_PARCELA,
           LIB_DT_BAIXA, LIB_ST_MOTIVO, LIB_CH_STATUS, LIB_IN_USU_LIBEROU, LIB_ST_USU_LIBEROU)
        VALUES
          (MEGA.CCS_SEQ_LIBERA_DATA_BAIXA.NEXTVAL, ${num(fil)}, ${num(agn)},
           '${documento}', ${parcela ? `'${parcela}'` : 'NULL'},
           TO_DATE('${data}','YYYY-MM-DD'), ${motivo ? `'${motivo}'` : 'NULL'},
           'A', ${num(req.user.sub)}, '${lit(req.user.login, 60)}');
        COMMIT;
      END;`);
    return { ok: true };
  });

  // [23/07/2026 - Alexandre Carvalho] Liberacao de Exc./Alt. — titulos BAIXADOS
  // (total ou parcial) SOMENTE das filiais da industria (varejo 401-404/501-504
  // fora). Periodo por data de EMISSAO (ini/fim, default ultimos 60 dias) para
  // nao carregar o historico inteiro (~114 mil titulos). PDV fora; IMPCREC
  // segue o mesmo parametro da tela de Data de Baixa.
  // [02/10/2026 - Alexandre Carvalho] tipo=cp -> titulos do CONTAS A PAGAR baixados (trava V9 cobre o
  // vinculo BXCPA). Mesma liberacao (CCS_TB_LIBERA_EXC_ALT, chave FIL+AGN+DOC+PARCELA do titulo). Sem forma
  // de recebimento no CP: a coluna vira PAGAMENTOS (tipo + documento das linhas de pagamento ligadas pelo
  // BXCPA, ex.: "PGTOM 151"), que e o que o usuario ve na tela de movimento do Mega.
  app.get('/liberacao-baixa/baixados', guard, async (req) => {
    const cp   = req.query.tipo === 'cp';
    const hoje = new Date();
    const d60  = new Date(hoje.getTime() - 60 * 86400000);
    const ini  = RX_DATA.test(req.query.ini || '') ? req.query.ini : d60.toISOString().slice(0, 10);
    const fim  = RX_DATA.test(req.query.fim || '') ? req.query.fim : hoje.toISOString().slice(0, 10);

    const par = await megaQuery(`
      SELECT PARAM_RE_VALOR V FROM MEGA.CCS_TB_GFIN_PARAM
       WHERE PARAM_ST_CHAVE = 'LIB_BAIXA_MOSTRA_IMPCREC'`);
    const filtroImpcrec = num(par[0]?.V) === 1 || cp ? '' : `AND C.TPD_ST_CODIGO <> 'IMPCREC'`;

    const colForma = cp
      ? `(SELECT SUBSTR(LISTAGG(TRIM(P.TPD_ST_CODIGO) || ' ' || TRIM(P.MOV_ST_DOCUMENTO), ', ' ON OVERFLOW TRUNCATE)
                         WITHIN GROUP (ORDER BY P.MOV_DT_DATADOCTO), 1, 120)
                FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO P
               WHERE R.REF_ST_TIPO = 'BXCPA'
                 AND R.REF_ORG_IN_CODIGO = C.ORG_IN_CODIGO AND R.REF_MOV_TAB_IN_CODIGO = C.MOV_TAB_IN_CODIGO
                 AND R.REF_MOV_SEQ_IN_CODIGO = C.MOV_SEQ_IN_CODIGO AND R.REF_MOV_IN_NUMLANCTO = C.MOV_IN_NUMLANCTO
                 AND P.ORG_IN_CODIGO = R.ORI_ORG_IN_CODIGO AND P.MOV_TAB_IN_CODIGO = R.ORI_MOV_TAB_IN_CODIGO
                 AND P.MOV_SEQ_IN_CODIGO = R.ORI_MOV_SEQ_IN_CODIGO AND P.MOV_IN_NUMLANCTO = R.ORI_MOV_IN_NUMLANCTO)`
      : `SUBSTR(NVL(C.HCOB_ST_DESCRICAO, ''), 1, 60)`;

    const rows = await megaQuery(`
      SELECT C.AGN_IN_CODIGO                                   AS AGN,
             NVL(G.AGN_ST_NOME, G.AGN_ST_FANTASIA)             AS CLIENTE,
             C.FIL_IN_CODIGO                                   AS FIL,
             C.MOV_ST_DOCUMENTO                                AS DOC,
             C.MOV_ST_PARCELA                                  AS PARC,
             C.TPD_ST_CODIGO                                   AS TPD,
             ${colForma}                                       AS FORMA_RECEB,
             TO_CHAR(C.MOV_DT_DATADOCTO, 'YYYY-MM-DD')         AS EMISSAO,
             TO_CHAR(C.MOV_DT_VENCTO,    'YYYY-MM-DD')         AS VENCTO,
             TO_CHAR(C.MOV_DT_PRORROGADO,'YYYY-MM-DD')         AS PRORROGADO,
             C.MOV_RE_VALOR                                    AS VALOR,
             NVL(C.SALDO_EM_ABERTO, 0)                         AS SALDO
        FROM MEGA.${cp ? 'FIN_VW_CONTASPAGAR' : 'FIN_VW_CONTASRECEBER'} C,
             MEGA.GLO_AGENTES           G
       WHERE (C.MOV_RE_VALOR - NVL(C.SALDO_EM_ABERTO, 0)) > 0.005
         AND C.FIL_IN_CODIGO NOT IN (401,402,403,404,501,502,503,504)
         AND C.TPD_ST_CODIGO <> 'PDV'
         ${filtroImpcrec}
         AND NVL(C.MOV_CH_SITUACAO,'A') <> 'C'
         AND TRUNC(C.MOV_DT_DATADOCTO) BETWEEN TO_DATE('${ini}','YYYY-MM-DD')
                                           AND TO_DATE('${fim}','YYYY-MM-DD')
         AND G.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO
       ORDER BY C.MOV_DT_DATADOCTO DESC, C.AGN_IN_CODIGO`);

    const titulos = rows.map(r => {
      const valor = num(r.VALOR), saldo = num(r.SALDO);
      return {
        agn_id:      num(r.AGN),
        cliente:     r.CLIENTE || `Cliente ${r.AGN}`,
        fil_id:      num(r.FIL),
        documento:   r.DOC || '',
        parcela:     r.PARC || '',
        tipo:        r.TPD || '',
        forma_receb: r.FORMA_RECEB || '',
        emissao:     r.EMISSAO || null,
        vencto:      r.VENCTO || null,
        prorrogado:  r.PRORROGADO || null,
        valor,
        recebido:    Math.round((valor - saldo) * 100) / 100,
        saldo,
        baixa_total: saldo <= 0.005
      };
    });

    const tot  = titulos.filter(t => t.baixa_total);
    const parc = titulos.filter(t => !t.baixa_total);
    return {
      tipo: cp ? 'cp' : 'cr',
      periodo: { ini, fim },
      total: titulos.length,
      kpi: {
        qt_titulos:      titulos.length,
        vl_recebido:     titulos.reduce((s, t) => s + t.recebido, 0),
        qt_baixa_total:  tot.length,
        vl_baixa_total:  tot.reduce((s, t) => s + t.recebido, 0),
        qt_parcial:      parc.length,
        vl_parcial:      parc.reduce((s, t) => s + t.recebido, 0),
        saldo_parcial:   parc.reduce((s, t) => s + t.saldo, 0),
        qt_clientes:     new Set(titulos.map(t => t.agn_id)).size
      },
      titulos
    };
  });

  // [23/07/2026 - Alexandre Carvalho] Liberacao de Exc./Alt. — libera alteracao/
  // exclusao de titulo baixado (trigger CCS_T_LIBERA_EXC_ALT em FIN_MOVIMENTO).
  app.post('/liberacao-exc/liberar', {
    ...guard,
    schema: {
      body: {
        type: 'object',
        required: ['fil', 'agn', 'documento'],
        properties: {
          fil:       { type: 'integer', minimum: 1 },
          agn:       { type: 'integer', minimum: 1 },
          documento: { type: 'string',  minLength: 1, maxLength: 20 },
          parcela:   { type: 'string',  maxLength: 6 },
          motivo:    { type: 'string',  maxLength: 200 }
        }
      }
    }
  }, async (req, reply) => {
    const { fil, agn } = req.body;
    const documento = lit(req.body.documento, 20);
    const parcela   = lit(req.body.parcela || '', 6);
    const motivo    = lit(req.body.motivo || '', 200);

    const dup = await megaQuery(`
      SELECT COUNT(*) N FROM MEGA.CCS_TB_LIBERA_EXC_ALT
       WHERE FIL_IN_CODIGO = ${num(fil)} AND AGN_IN_CODIGO = ${num(agn)}
         AND LIB_ST_DOCUMENTO = '${documento}'
         AND NVL(LIB_ST_PARCELA,'~') = NVL('${parcela}','~')
         AND LIB_CH_STATUS = 'A'`);
    if (num(dup[0]?.N) > 0) {
      return reply.code(409).send({ error: 'ja_liberado',
        message: 'Este título já tem uma liberação de exclusão/alteração ativa.' });
    }

    await megaExec(`
      BEGIN
        INSERT INTO MEGA.CCS_TB_LIBERA_EXC_ALT
          (LIB_IN_CODIGO, FIL_IN_CODIGO, AGN_IN_CODIGO, LIB_ST_DOCUMENTO, LIB_ST_PARCELA,
           LIB_ST_MOTIVO, LIB_CH_STATUS, LIB_IN_USU_LIBEROU, LIB_ST_USU_LIBEROU)
        VALUES
          (MEGA.CCS_SEQ_LIBERA_EXC_ALT.NEXTVAL, ${num(fil)}, ${num(agn)},
           '${documento}', ${parcela ? `'${parcela}'` : 'NULL'},
           ${motivo ? `'${motivo}'` : 'NULL'},
           'A', ${num(req.user.sub)}, '${lit(req.user.login, 60)}');
        COMMIT;
      END;`);
    return { ok: true };
  });

  app.post('/liberacao-exc/revogar', {
    ...guard,
    schema: { body: { type: 'object', required: ['id'],
      properties: { id: { type: 'integer', minimum: 1 } } } }
  }, async (req) => {
    const id = num(req.body.id);
    await megaExec(`
      BEGIN
        UPDATE MEGA.CCS_TB_LIBERA_EXC_ALT
           SET LIB_CH_STATUS = 'C',
               LIB_IN_USU_CANCELOU = ${num(req.user.sub)},
               LIB_DT_CANCELAMENTO = SYSDATE
         WHERE LIB_IN_CODIGO = ${id}
           AND LIB_CH_STATUS = 'A';
        COMMIT;
      END;`);
    return { ok: true };
  });

  app.get('/liberacao-exc/liberacoes', guard, async (req) => {
    const agn = num(req.query.agn);
    const doc = lit(req.query.documento || '', 20);
    const filtro = agn && doc
      ? `AND L.AGN_IN_CODIGO = ${agn} AND L.LIB_ST_DOCUMENTO = '${doc}'` : '';

    const [libs, execs] = await Promise.all([
      megaQuery(`
        SELECT L.LIB_IN_CODIGO ID, L.FIL_IN_CODIGO FIL, L.AGN_IN_CODIGO AGN,
               NVL(G.AGN_ST_NOME, G.AGN_ST_FANTASIA) CLIENTE,
               L.LIB_ST_DOCUMENTO DOC, L.LIB_ST_PARCELA PARC,
               L.LIB_ST_MOTIVO MOTIVO, L.LIB_CH_STATUS STATUS,
               L.LIB_IN_USU_LIBEROU USU_LIB, L.LIB_ST_USU_LIBEROU USU_LIB_NOME,
               TO_CHAR(L.LIB_DT_LIBERACAO,'YYYY-MM-DD HH24:MI') LIBERADO_EM,
               UC.GRU_ST_NOME USU_CANC_NOME,
               TO_CHAR(L.LIB_DT_CANCELAMENTO,'YYYY-MM-DD HH24:MI') CANCELADO_EM
          FROM MEGA.CCS_TB_LIBERA_EXC_ALT L,
               MEGA.GLO_AGENTES G,
               MEGA.GLO_GRUPO_USUARIO UC
         WHERE G.AGN_IN_CODIGO (+) = L.AGN_IN_CODIGO
           AND UC.GRU_IN_CODIGO (+) = L.LIB_IN_USU_CANCELOU
           ${filtro}
         ORDER BY L.LIB_DT_LIBERACAO DESC`),
      megaQuery(`
        SELECT E.LIB_IN_CODIGO ID, E.LIBE_CH_OPERACAO OPER, E.MOV_IN_NUMLANCTO LANC,
               E.LIBE_IN_USU_EXECUTOU USU_EXEC,
               NVL(U.GRU_ST_NOMECOMPLETO, U.GRU_ST_NOME) USU_EXEC_NOME,
               TO_CHAR(E.LIBE_DT_EXECUCAO,'YYYY-MM-DD HH24:MI') EXECUTADO_EM,
               E.LIBE_RE_VALOR VALOR
          FROM MEGA.CCS_TB_LIBERA_EXC_ALT_EXEC E,
               MEGA.GLO_GRUPO_USUARIO U
         WHERE U.GRU_IN_CODIGO (+) = E.LIBE_IN_USU_EXECUTOU
         ORDER BY E.LIBE_DT_EXECUCAO DESC`)
    ]);

    const porLib = new Map();
    for (const e of execs) {
      const k = num(e.ID);
      if (!porLib.has(k)) porLib.set(k, []);
      porLib.get(k).push({
        operacao:      e.OPER,                    // U=alteração / D=exclusão
        lancamento:    num(e.LANC),
        usu_exec:      num(e.USU_EXEC),
        usu_exec_nome: e.USU_EXEC_NOME || `Usuário ${e.USU_EXEC}`,
        executado_em:  e.EXECUTADO_EM,
        valor:         num(e.VALOR)
      });
    }

    return {
      liberacoes: libs.map(l => ({
        id:            num(l.ID),
        fil_id:        num(l.FIL),
        agn_id:        num(l.AGN),
        cliente:       l.CLIENTE || `Cliente ${l.AGN}`,
        documento:     l.DOC,
        parcela:       l.PARC || '',
        motivo:        l.MOTIVO || '',
        status:        l.STATUS,
        usu_liberou:   num(l.USU_LIB),
        usu_liberou_nome: l.USU_LIB_NOME,
        liberado_em:   l.LIBERADO_EM,
        usu_cancelou_nome: l.USU_CANC_NOME || null,
        cancelado_em:  l.CANCELADO_EM || null,
        execucoes:     porLib.get(num(l.ID)) || []
      }))
    };
  });

  // [23/07/2026 - Alexandre Carvalho] Parametros do modulo (CCS_TB_GFIN_PARAM).
  // GET aberto a autenticados (o modal exibe o valor); PUT restrito a admin.
  app.get('/liberacao-baixa/parametros', guard, async () => {
    const rows = await megaQuery(`
      SELECT PARAM_ST_CHAVE                                AS CHAVE,
             PARAM_RE_VALOR                                AS VALOR,
             TO_CHAR(PARAM_DT_ALTERACAO,'YYYY-MM-DD HH24:MI') AS ALTERADO_EM,
             PARAM_ST_USU                                  AS ALTERADO_POR
        FROM MEGA.CCS_TB_GFIN_PARAM
       WHERE PARAM_ST_CHAVE IN ('LIB_BAIXA_DIAS_UTEIS','LIB_BAIXA_MOSTRA_IMPCREC','LIB_BAIXA_MOSTRA_GRUPO')`);
    const por = Object.fromEntries(rows.map(r => [r.CHAVE, r]));
    const ult = rows
      .filter(r => r.ALTERADO_EM)
      .sort((a, b) => (b.ALTERADO_EM || '').localeCompare(a.ALTERADO_EM || ''))[0];
    return {
      dias_uteis_baixa: num(por.LIB_BAIXA_DIAS_UTEIS?.VALOR ?? 3),
      mostrar_impcrec:  num(por.LIB_BAIXA_MOSTRA_IMPCREC?.VALOR) === 1,
      mostrar_grupo:    num(por.LIB_BAIXA_MOSTRA_GRUPO?.VALOR) === 1,
      alterado_em:      ult?.ALTERADO_EM  || null,
      alterado_por:     ult?.ALTERADO_POR || null
    };
  });

  // [23/07/2026 - Alexandre Carvalho] Historico de alteracoes do parametro
  // (CCS_TB_GFIN_PARAM_HIST, alimentado por trigger a cada mudanca de valor).
  // Resolve o nome completo do usuario no GLO_GRUPO_USUARIO quando possivel.
  app.get('/liberacao-baixa/parametros/historico', guard, async () => {
    const rows = await megaQuery(`
      SELECT H.PARAM_ST_CHAVE                                 AS CHAVE,
             H.HIST_RE_VALOR_ANT                              AS DE,
             H.HIST_RE_VALOR_NOVO                             AS PARA,
             H.HIST_IN_USU                                    AS USU,
             NVL(NVL(U.GRU_ST_NOMECOMPLETO, U.GRU_ST_NOME), H.HIST_ST_USU) AS USUARIO,
             TO_CHAR(H.HIST_DT_ALTERACAO,'YYYY-MM-DD HH24:MI') AS QUANDO
        FROM MEGA.CCS_TB_GFIN_PARAM_HIST H,
             MEGA.GLO_GRUPO_USUARIO      U
       WHERE H.PARAM_ST_CHAVE IN ('LIB_BAIXA_DIAS_UTEIS','LIB_BAIXA_MOSTRA_IMPCREC','LIB_BAIXA_MOSTRA_GRUPO')
         AND U.GRU_IN_CODIGO (+) = H.HIST_IN_USU
       ORDER BY H.HIST_IN_CODIGO DESC
       FETCH FIRST 500 ROWS ONLY`);
    const bool = v => (num(v) === 1 ? 'Sim' : 'Não');
    const LABELS = {
      LIB_BAIXA_DIAS_UTEIS:     { rotulo: 'Dias úteis p/ baixa',      booleano: false },
      LIB_BAIXA_MOSTRA_IMPCREC: { rotulo: 'Mostrar IMPCREC',          booleano: true },
      LIB_BAIXA_MOSTRA_GRUPO:   { rotulo: 'Mostrar empresas do grupo', booleano: true }
    };
    return {
      historico: rows.map(r => {
        const cfg = LABELS[r.CHAVE] || { rotulo: r.CHAVE, booleano: false };
        return {
          parametro: cfg.rotulo,
          de:      r.DE === '' || r.DE == null ? null : (cfg.booleano ? bool(r.DE) : num(r.DE)),
          para:    cfg.booleano ? bool(r.PARA) : num(r.PARA),
          usuario: r.USUARIO || (r.USU ? `Usuário ${r.USU}` : '—'),
          quando:  r.QUANDO
        };
      })
    };
  });

  app.put('/liberacao-baixa/parametros', {
    preHandler: [app.authenticate, adminOnly],
    schema: {
      body: {
        type: 'object', required: ['dias_uteis_baixa'],
        properties: {
          dias_uteis_baixa: { type: 'integer', minimum: 0, maximum: 365 },
          mostrar_impcrec:  { type: 'boolean' },
          mostrar_grupo:    { type: 'boolean' }
        }
      }
    }
  }, async (req) => {
    const dias = num(req.body.dias_uteis_baixa);
    // so grava valor DIFERENTE (a trigger de historico ja ignora igual, mas o
    // UPDATE cego carimbaria PARAM_DT_ALTERACAO/USU sem mudanca real)
    const sets = [
      { chave: 'LIB_BAIXA_DIAS_UTEIS', valor: dias },
      ...(typeof req.body.mostrar_impcrec === 'boolean'
        ? [{ chave: 'LIB_BAIXA_MOSTRA_IMPCREC', valor: req.body.mostrar_impcrec ? 1 : 0 }] : []),
      ...(typeof req.body.mostrar_grupo === 'boolean'
        ? [{ chave: 'LIB_BAIXA_MOSTRA_GRUPO', valor: req.body.mostrar_grupo ? 1 : 0 }] : [])
    ];
    const ups = sets.map(s => `
        UPDATE MEGA.CCS_TB_GFIN_PARAM
           SET PARAM_RE_VALOR     = ${s.valor},
               PARAM_DT_ALTERACAO = SYSDATE,
               PARAM_IN_USU       = ${num(req.user.sub)},
               PARAM_ST_USU       = '${lit(req.user.login, 60)}'
         WHERE PARAM_ST_CHAVE = '${s.chave}'
           AND PARAM_RE_VALOR <> ${s.valor};`).join('');
    await megaExec(`BEGIN${ups}\n        COMMIT;\n      END;`);
    return { ok: true, dias_uteis_baixa: dias,
             mostrar_impcrec: !!req.body.mostrar_impcrec,
             mostrar_grupo:   !!req.body.mostrar_grupo };
  });

  // Revoga (cancela) uma liberacao ativa.
  app.post('/liberacao-baixa/revogar', {
    ...guard,
    schema: { body: { type: 'object', required: ['id'],
      properties: { id: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    const id = num(req.body.id);
    await megaExec(`
      BEGIN
        UPDATE MEGA.CCS_TB_LIBERA_DATA_BAIXA
           SET LIB_CH_STATUS = 'C',
               LIB_IN_USU_CANCELOU  = ${num(req.user.sub)},
               LIB_DT_CANCELAMENTO  = SYSDATE
         WHERE LIB_IN_CODIGO = ${id}
           AND LIB_CH_STATUS = 'A';
        COMMIT;
      END;`);
    return { ok: true };
  });

  // Historico: liberacoes + execucoes, com nomes de quem liberou/executou.
  // Tambem serve o modal (liberacoes de um titulo) via filtros agn/documento.
  app.get('/liberacao-baixa/liberacoes', guard, async (req) => {
    const agn = num(req.query.agn);
    const doc = lit(req.query.documento || '', 20);
    const filtro = agn && doc
      ? `AND L.AGN_IN_CODIGO = ${agn} AND L.LIB_ST_DOCUMENTO = '${doc}'` : '';

    const [libs, execs] = await Promise.all([
      megaQuery(`
        SELECT L.LIB_IN_CODIGO ID, L.FIL_IN_CODIGO FIL, L.AGN_IN_CODIGO AGN,
               NVL(G.AGN_ST_NOME, G.AGN_ST_FANTASIA) CLIENTE,
               L.LIB_ST_DOCUMENTO DOC, L.LIB_ST_PARCELA PARC,
               TO_CHAR(L.LIB_DT_BAIXA,'YYYY-MM-DD') DATA_LIBERADA,
               L.LIB_ST_MOTIVO MOTIVO, L.LIB_CH_STATUS STATUS,
               L.LIB_IN_USU_LIBEROU USU_LIB, L.LIB_ST_USU_LIBEROU USU_LIB_NOME,
               TO_CHAR(L.LIB_DT_LIBERACAO,'YYYY-MM-DD HH24:MI') LIBERADO_EM,
               L.LIB_IN_USU_CANCELOU USU_CANC,
               UC.GRU_ST_NOME USU_CANC_NOME,
               TO_CHAR(L.LIB_DT_CANCELAMENTO,'YYYY-MM-DD HH24:MI') CANCELADO_EM
          FROM MEGA.CCS_TB_LIBERA_DATA_BAIXA L,
               MEGA.GLO_AGENTES G,
               MEGA.GLO_GRUPO_USUARIO UC
         WHERE G.AGN_IN_CODIGO (+) = L.AGN_IN_CODIGO
           AND UC.GRU_IN_CODIGO (+) = L.LIB_IN_USU_CANCELOU
           ${filtro}
         ORDER BY L.LIB_DT_LIBERACAO DESC`),
      megaQuery(`
        SELECT E.LIB_IN_CODIGO ID, E.MOV_IN_NUMLANCTO LANC,
               E.LIBE_IN_USU_EXECUTOU USU_EXEC,
               NVL(U.GRU_ST_NOMECOMPLETO, U.GRU_ST_NOME) USU_EXEC_NOME,
               TO_CHAR(E.LIBE_DT_EXECUCAO,'YYYY-MM-DD HH24:MI') EXECUTADO_EM,
               E.LIBE_RE_VALOR VALOR
          FROM MEGA.CCS_TB_LIBERA_DATA_BAIXA_EXEC E,
               MEGA.GLO_GRUPO_USUARIO U
         WHERE U.GRU_IN_CODIGO (+) = E.LIBE_IN_USU_EXECUTOU
         ORDER BY E.LIBE_DT_EXECUCAO DESC`)
    ]);

    const porLib = new Map();
    for (const e of execs) {
      const k = num(e.ID);
      if (!porLib.has(k)) porLib.set(k, []);
      porLib.get(k).push({
        lancamento:   num(e.LANC),
        usu_exec:     num(e.USU_EXEC),
        usu_exec_nome: e.USU_EXEC_NOME || `Usuário ${e.USU_EXEC}`,
        executado_em: e.EXECUTADO_EM,
        valor:        num(e.VALOR)
      });
    }

    return {
      liberacoes: libs.map(l => ({
        id:            num(l.ID),
        fil_id:        num(l.FIL),
        agn_id:        num(l.AGN),
        cliente:       l.CLIENTE || `Cliente ${l.AGN}`,
        documento:     l.DOC,
        parcela:       l.PARC || '',
        data_liberada: l.DATA_LIBERADA,
        motivo:        l.MOTIVO || '',
        status:        l.STATUS,                       // A=ativa, C=cancelada
        usu_liberou:   num(l.USU_LIB),
        usu_liberou_nome: l.USU_LIB_NOME,
        liberado_em:   l.LIBERADO_EM,
        usu_cancelou_nome: l.USU_CANC_NOME || null,
        cancelado_em:  l.CANCELADO_EM || null,
        execucoes:     porLib.get(num(l.ID)) || []
      }))
    };
  });
}
