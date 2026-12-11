// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Rotas do modulo Inteligencia de
// Pagamentos do Gestor Financeiro CCS - Fase 1 (espelho do modulo de credito,
// aplicado ao CONTAS A PAGAR). So leitura no Mega; tabelas proprias:
// CCS_TB_GFIN_FORN_SNAP (fotografia diaria), CCS_TB_GFIN_FORN_SCORE, CCS_TB_GFIN_FORN_PARAM (sql/57).
//   GET /pagamentos/painel           - KPIs, aging, classes, evolucao, forecast de desembolso,
//                                      gap de caixa, analise por filial, top credores, pagamentos por mes
//   GET /pagamentos/carteira         - todos os fornecedores pontuados
//   GET /pagamentos/fornecedor/:agn  - ficha do fornecedor (score, carteira ao vivo, serie, titulos, pagamentos)
//   GET /pagamentos/parametros (admin) / PUT - pesos e faixas
// [11/12/2026 macmini] PREVPDC (previsao de pedido de compra) fora de tudo e vencimento pelo proximo dia util
// (MEGA.CCS_F_GFIN_DIA_UTIL, sql/68) - devolutiva da Quality de 08/12.
// Regra de leitura: REAL = titulos reconhecidos (MOV_BO_TITRECONHECIDO='S'); NAO RECONHECIDOS
// ficam sempre separados (*_nr); GRUPO = whitelist interna (CH_GRUPO='S') fica fora das medias.
import { megaQuery, megaExec } from '../soap/mega.js';

async function adminOnly(req, reply) {
  if (req.user?.perm !== 'A') {
    return reply.code(403).send({ error: 'admin_only', message: 'Acesso restrito a administradores.' });
  }
}
const num = v => Number(v || 0);
const pct = (a, b) => b > 0 ? Math.round(a / b * 1000) / 10 : 0;
const fmtR = v => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qsafeN = v => { const n = parseInt(v, 10); return Number.isInteger(n) ? n : null; };

// whitelist interna do grupo (mesma lista do sql/57 e do modulo de credito)
const GRUPO = `(0,1,9,10,20,30,40,90,100,200,300,400,401,402,403,404,450,460,500,501,502,503,504,550,560,570,600,700,710,800,900,950,960,970,999,21574,21704,21703)`;
const SNAP_HOJE = `S.SNAP_DT = (SELECT MAX(SNAP_DT) FROM MEGA.CCS_TB_GFIN_FORN_SNAP)`;
const NOME = `NVL(G.AGN_ST_NOME, G.AGN_ST_FANTASIA)`;

export default async function pagamentosRoutes(app) {
  const guard = { preHandler: [app.authenticate] };

  // Painel Executivo --------------------------------------------------------
  app.get('/pagamentos/painel', guard, async () => {
    const [kpiR, grupoR, classeR, evolR, fcR, recR, filialR, topR, mesR, pagR] = await Promise.all([
      // KPIs do real (terceiros reconhecidos) + nao reconhecidos
      megaQuery(`
        SELECT COUNT(*) AS QT_FORN,
               SUM(CASE WHEN S.SALDO_VENCIDO > 0 THEN 1 ELSE 0 END) AS QT_COM_VENCIDO,
               SUM(S.SALDO_TOTAL) AS VL_TOTAL, SUM(S.SALDO_VENCIDO) AS VL_VENCIDO, SUM(S.SALDO_AVENCER) AS VL_AVENCER,
               SUM(S.VL_AVENCER_7) AS AV7, SUM(S.VL_AVENCER_30) AS AV30, SUM(S.VL_AVENCER_60) AS AV60, SUM(S.VL_AVENCER_90) AS AV90,
               SUM(S.VL_D1_30) AS D1_30, SUM(S.VL_D31_60) AS D31_60, SUM(S.VL_D61_90) AS D61_90,
               SUM(S.VL_D91_180) AS D91_180, SUM(S.VL_D180P) AS D180P,
               SUM(S.SALDO_NR) AS VL_NR, SUM(S.VENCIDO_NR) AS VENC_NR, SUM(S.QT_NR) AS QT_NR,
               SUM(S.QT_PRORROGADOS) AS QT_PRORROG,
               ROUND(AVG(SC.SCORE)) AS SCORE_MEDIO,
               TO_CHAR(MAX(S.SNAP_DT),'YYYY-MM-DD') AS SNAP_DT
          FROM MEGA.CCS_TB_GFIN_FORN_SNAP S, MEGA.CCS_TB_GFIN_FORN_SCORE SC
         WHERE SC.AGN_IN_CODIGO (+) = S.AGN_IN_CODIGO AND ${SNAP_HOJE} AND S.CH_GRUPO = 'N'`),
      // empresas do grupo (separado)
      megaQuery(`
        SELECT COUNT(*) AS QT, SUM(S.SALDO_TOTAL) AS VL_TOTAL, SUM(S.SALDO_VENCIDO) AS VL_VENCIDO, SUM(S.SALDO_NR) AS VL_NR
          FROM MEGA.CCS_TB_GFIN_FORN_SNAP S WHERE ${SNAP_HOJE} AND S.CH_GRUPO = 'S'`),
      megaQuery(`
        SELECT NVL(SC.CLASSE,'?') AS CLASSE, COUNT(*) AS QT, SUM(S.SALDO_TOTAL) AS VL_TOTAL, SUM(S.SALDO_VENCIDO) AS VL_VENCIDO
          FROM MEGA.CCS_TB_GFIN_FORN_SNAP S, MEGA.CCS_TB_GFIN_FORN_SCORE SC
         WHERE SC.AGN_IN_CODIGO (+) = S.AGN_IN_CODIGO AND ${SNAP_HOJE} AND S.CH_GRUPO = 'N'
         GROUP BY NVL(SC.CLASSE,'?')`),
      megaQuery(`
        SELECT TO_CHAR(SNAP_DT,'YYYY-MM-DD') AS DT, SUM(SALDO_TOTAL) AS VL_TOTAL, SUM(SALDO_VENCIDO) AS VL_VENCIDO,
               SUM(SALDO_NR) AS VL_NR, ROUND(AVG(SCORE)) AS SCORE_MEDIO
          FROM MEGA.CCS_TB_GFIN_FORN_SNAP
         WHERE SNAP_DT >= TRUNC(SYSDATE) - 90 AND CH_GRUPO = 'N'
         GROUP BY SNAP_DT ORDER BY SNAP_DT`),
      // forecast de desembolso por semana (8 semanas) + atraso medio ponderado - AO VIVO, real, terceiros
      megaQuery(`
        SELECT FLOOR((MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) - TRUNC(SYSDATE)) / 7) AS SEM,
               SUM(C.SALDO_EM_ABERTO) AS VL, COUNT(*) AS QT
          FROM MEGA.FIN_VW_CONTASPAGAR C
         WHERE C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC' AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'S'
           AND C.AGN_IN_CODIGO NOT IN ${GRUPO}
           AND MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) >= TRUNC(SYSDATE)
           AND MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) <  TRUNC(SYSDATE) + 56
         GROUP BY FLOOR((MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) - TRUNC(SYSDATE)) / 7)
         ORDER BY 1`),
      // recebimento previsto 30 dias (contas a receber, clientes externos do modulo de credito) para o gap de caixa
      megaQuery(`
        SELECT SUM(CASE WHEN C.MOV_DT_PRORROGADO >= TRUNC(SYSDATE) AND C.MOV_DT_PRORROGADO < TRUNC(SYSDATE)+30 THEN C.SALDO_EM_ABERTO ELSE 0 END) AS J30,
               SUM(CASE WHEN C.MOV_DT_PRORROGADO >= TRUNC(SYSDATE) AND C.MOV_DT_PRORROGADO < TRUNC(SYSDATE)+7  THEN C.SALDO_EM_ABERTO ELSE 0 END) AS J7
          FROM MEGA.FIN_VW_CONTASRECEBER C,
               (SELECT AGN_IN_CODIGO, CH_INTERNO, CH_GRUPO_ISENTO FROM MEGA.CCS_TB_GFIN_CARTEIRA_SNAP
                 WHERE SNAP_DT = (SELECT MAX(SNAP_DT) FROM MEGA.CCS_TB_GFIN_CARTEIRA_SNAP)) X
         WHERE X.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO
           AND C.SALDO_EM_ABERTO > 0 AND C.TPD_ST_CODIGO NOT IN ('PDV')
           AND NVL(X.CH_INTERNO,'N') = 'N' AND NVL(X.CH_GRUPO_ISENTO,'N') = 'N'`),
      // analise por filial (ao vivo, terceiros): real + nao reconhecido separado
      megaQuery(`
        SELECT C.FIL_IN_CODIGO AS FIL,
               COUNT(DISTINCT CASE WHEN NVL(C.MOV_BO_TITRECONHECIDO,'N')='S' THEN C.AGN_IN_CODIGO END) AS QT_FORN,
               SUM(CASE WHEN NVL(C.MOV_BO_TITRECONHECIDO,'N')='S' THEN C.SALDO_EM_ABERTO ELSE 0 END) AS VL_TOTAL,
               SUM(CASE WHEN NVL(C.MOV_BO_TITRECONHECIDO,'N')='S' AND MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) < TRUNC(SYSDATE) THEN C.SALDO_EM_ABERTO ELSE 0 END) AS VL_VENCIDO,
               SUM(CASE WHEN NVL(C.MOV_BO_TITRECONHECIDO,'N')='S' AND MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) < TRUNC(SYSDATE)
                         AND TRUNC(SYSDATE)-MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) <= 30 THEN C.SALDO_EM_ABERTO ELSE 0 END) AS D1_30,
               SUM(CASE WHEN NVL(C.MOV_BO_TITRECONHECIDO,'N')='S' AND TRUNC(SYSDATE)-MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) BETWEEN 31 AND 60 THEN C.SALDO_EM_ABERTO ELSE 0 END) AS D31_60,
               SUM(CASE WHEN NVL(C.MOV_BO_TITRECONHECIDO,'N')='S' AND TRUNC(SYSDATE)-MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) BETWEEN 61 AND 90 THEN C.SALDO_EM_ABERTO ELSE 0 END) AS D61_90,
               SUM(CASE WHEN NVL(C.MOV_BO_TITRECONHECIDO,'N')='S' AND TRUNC(SYSDATE)-MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) > 90 THEN C.SALDO_EM_ABERTO ELSE 0 END) AS D90P,
               SUM(CASE WHEN NVL(C.MOV_BO_TITRECONHECIDO,'N')='N' THEN C.SALDO_EM_ABERTO ELSE 0 END) AS VL_NR
          FROM MEGA.FIN_VW_CONTASPAGAR C
         WHERE C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC' AND C.AGN_IN_CODIGO NOT IN ${GRUPO}
         GROUP BY C.FIL_IN_CODIGO ORDER BY VL_VENCIDO DESC`),
      // top 10 credores por vencido real
      megaQuery(`
        SELECT * FROM (
          SELECT S.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, S.SALDO_TOTAL, S.SALDO_VENCIDO, S.MAIOR_ATRASO_DIAS,
                 S.VL_AVENCER_30, SC.SCORE, SC.CLASSE
            FROM MEGA.CCS_TB_GFIN_FORN_SNAP S, MEGA.CCS_TB_GFIN_FORN_SCORE SC, MEGA.GLO_AGENTES G
           WHERE SC.AGN_IN_CODIGO (+) = S.AGN_IN_CODIGO AND G.AGN_IN_CODIGO (+) = S.AGN_IN_CODIGO
             AND ${SNAP_HOJE} AND S.CH_GRUPO = 'N' AND S.SALDO_VENCIDO > 0
           ORDER BY S.SALDO_VENCIDO DESC
        ) WHERE ROWNUM <= 10`),
      // pagamentos por mes (12 meses, baixas BXCPA)
      megaQuery(`
        SELECT TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM') AS MES, COUNT(*) AS QT, SUM(B.MOV_RE_VALOR) AS VL
          FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B
         WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO
           AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(TRUNC(SYSDATE,'MM'), -11) AND B.MOV_DT_DATADOCTO < TRUNC(SYSDATE) + 1
         GROUP BY TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM') ORDER BY 1`),
      // comportamento agregado 12 m (do score)
      megaQuery(`
        SELECT SUM(VL_PAGO_12M) AS VL, SUM(QT_PAG_12M) AS QT,
               ROUND(SUM(NVL(ATRASO_MEDIO_12M,0) * NVL(QT_PAG_12M,0)) / NULLIF(SUM(QT_PAG_12M),0), 2) AS ATRASO,
               ROUND(SUM(NVL(PCT_PRAZO_12M,0) * NVL(QT_PAG_12M,0)) / NULLIF(SUM(QT_PAG_12M),0), 4) AS PCT
          FROM MEGA.CCS_TB_GFIN_FORN_SCORE WHERE AGN_IN_CODIGO NOT IN ${GRUPO}`)
    ]);

    const k = kpiR[0] || {}, g = grupoR[0] || {}, rec = recR[0] || {}, pg = pagR[0] || {};
    const vlTotal = num(k.VL_TOTAL), vlVenc = num(k.VL_VENCIDO);
    const porClasse = {};
    for (const r of classeR) porClasse[r.CLASSE] = { qt: num(r.QT), vl_total: num(r.VL_TOTAL), vl_vencido: num(r.VL_VENCIDO) };
    const semanas = [];
    for (let i = 0; i < 8; i++) {
      const r = fcR.find(x => num(x.SEM) === i);
      semanas.push({ semana: i + 1, vl: num(r?.VL), qt: num(r?.QT) });
    }
    const av7 = num(k.AV7), av30 = num(k.AV30);
    // [04/12/2026] resumo executivo (regras, sem IA): frases curtas que explicam os numeros
    const resumo = [];
    resumo.push(`O contas a pagar real de terceiros (títulos reconhecidos) é ${fmtR(vlTotal)} em ${num(k.QT_FORN)} fornecedores. Desse valor, ${fmtR(vlVenc)} (${pct(vlVenc, vlTotal)}%) já venceu e ${fmtR(num(k.VL_AVENCER))} está a vencer.`);
    resumo.push(`O compromisso da semana é ${fmtR(vlVenc + av7)}: o vencido mais ${fmtR(av7)} que vence em 7 dias. Nos próximos 30 dias o desembolso previsto é ${fmtR(vlVenc + av30)} contra ${fmtR(num(rec.J30))} de recebimento previsto de clientes externos${num(rec.J30) - (vlVenc + av30) >= 0 ? ', com folga de ' : ', um descoberto de '}${fmtR(Math.abs(num(rec.J30) - (vlVenc + av30)))}.`);
    const d180 = num(k.D180P), agingTot = num(k.D1_30) + num(k.D31_60) + num(k.D61_90) + num(k.D91_180) + d180;
    if (agingTot > 0) resumo.push(`Do vencido real, ${fmtR(d180)} (${pct(d180, agingTot)}%) tem mais de 180 dias e ${fmtR(num(k.D1_30))} venceu nos últimos 30 dias. Vencido antigo em volume indica títulos que precisam de decisão, não de caixa.`);
    resumo.push(`Fora do real: ${fmtR(num(k.VL_NR))} em ${num(k.QT_NR)} títulos não reconhecidos (sem documento confirmado) e ${fmtR(num(g.VL_TOTAL))} de empresas do próprio grupo. Esses dois blocos não entram nos indicadores.`);
    resumo.push(`Nos últimos 12 meses a Quality pagou ${fmtR(num(pg.VL))} em ${num(pg.QT)} títulos, ${Math.round(num(pg.PCT) * 1000) / 10}% deles até o vencimento, com atraso médio de ${Math.round(num(pg.ATRASO) * 10) / 10} dias. ${num(k.QT_PRORROG)} títulos em aberto já foram prorrogados.`);
    const top = topR[0];
    if (top) resumo.push(`Maior credor vencido: ${top.FORN} com ${fmtR(num(top.SALDO_VENCIDO))} vencidos (maior atraso ${num(top.MAIOR_ATRASO_DIAS)} dias). Os 10 maiores credores concentram ${fmtR(topR.reduce((x, r) => x + num(r.SALDO_VENCIDO), 0))} do vencido.`);
    const cA = porClasse.A?.qt || 0, cB = porClasse.B?.qt || 0;
    resumo.push(`${cA + cB} fornecedores estão nas classes A e B (mais atenção: dependência, exposição ou atraso da Quality com eles), somando ${fmtR((porClasse.A?.vl_vencido || 0) + (porClasse.B?.vl_vencido || 0))} vencidos. Clique em qualquer número para ver os títulos ou fornecedores por trás dele.`);
    return {
      snap_dt: k.SNAP_DT || null,
      resumo,
      kpi: {
        qt_fornecedores: num(k.QT_FORN), qt_com_vencido: num(k.QT_COM_VENCIDO),
        vl_total: vlTotal, vl_vencido: vlVenc, vl_avencer: num(k.VL_AVENCER),
        pct_vencido: pct(vlVenc, vlTotal),
        vl_semana: vlVenc + av7, av7, av30, av60: num(k.AV60), av90: num(k.AV90),
        vl_nr: num(k.VL_NR), venc_nr: num(k.VENC_NR), qt_nr: num(k.QT_NR),
        qt_prorrogados: num(k.QT_PRORROG),
        score_medio: num(k.SCORE_MEDIO),
        pago_12m: num(pg.VL), qt_pag_12m: num(pg.QT),
        atraso_medio_12m: Math.round(num(pg.ATRASO) * 10) / 10,
        pct_prazo_12m: Math.round(num(pg.PCT) * 1000) / 10
      },
      grupo: { qt: num(g.QT), vl_total: num(g.VL_TOTAL), vl_vencido: num(g.VL_VENCIDO), vl_nr: num(g.VL_NR) },
      aging: { d1_30: num(k.D1_30), d31_60: num(k.D31_60), d61_90: num(k.D61_90), d91_180: num(k.D91_180), d180p: num(k.D180P) },
      // [11/12/2026] faixas a vencer (fotografia): VL_AVENCER_30 = 0-29 d, _60 = 30-59, _90 = 60-89; o resto e 90+
      aging_avencer: { d0_30: av30, d31_60: num(k.AV60), d61_90: num(k.AV90),
                       d90p: Math.max(0, num(k.VL_AVENCER) - av30 - num(k.AV60) - num(k.AV90)) },
      por_classe: porClasse,
      evolucao: evolR.map(r => ({
        data: r.DT, vl_total: num(r.VL_TOTAL), vl_vencido: num(r.VL_VENCIDO), vl_nr: num(r.VL_NR),
        score_medio: num(r.SCORE_MEDIO), pct_vencido: pct(num(r.VL_VENCIDO), num(r.VL_TOTAL))
      })),
      forecast: { semanas },
      caixa: {
        desembolso_7: vlVenc + av7, recebimento_7: num(rec.J7),
        desembolso_30: vlVenc + av30, recebimento_30: num(rec.J30),
        gap_30: num(rec.J30) - (vlVenc + av30)
      },
      por_filial: filialR.map(r => ({
        fil_id: num(r.FIL), qt_fornecedores: num(r.QT_FORN), vl_total: num(r.VL_TOTAL), vl_vencido: num(r.VL_VENCIDO),
        pct_vencido: pct(num(r.VL_VENCIDO), num(r.VL_TOTAL)), vl_nr: num(r.VL_NR), vl_avencer: num(r.VL_TOTAL) - num(r.VL_VENCIDO),
        aging: { d1_30: num(r.D1_30), d31_60: num(r.D31_60), d61_90: num(r.D61_90), d90p: num(r.D90P) }
      })),
      top_credores: topR.map(r => ({
        agn_id: num(r.AGN), fornecedor: r.FORN || `Fornecedor ${r.AGN}`,
        vl_total: num(r.SALDO_TOTAL), vl_vencido: num(r.SALDO_VENCIDO), maior_atraso: num(r.MAIOR_ATRASO_DIAS),
        av30: num(r.VL_AVENCER_30), score: r.SCORE != null ? num(r.SCORE) : null, classe: r.CLASSE || null
      })),
      pagamentos_mes: mesR.map(r => ({ mes: r.MES, qt: num(r.QT), vl: num(r.VL) }))
    };
  });

  // Carteira de fornecedores -----------------------------------------------
  app.get('/pagamentos/carteira', guard, async () => {
    const rows = await megaQuery(`
      SELECT SC.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN,
             SC.SCORE, SC.CLASSE, SC.C_DEPENDENCIA, SC.C_EXPOSICAO, SC.C_COMPORTAMENTO, SC.C_CONDICOES, SC.C_CADASTRO,
             SC.VL_PAGO_12M, SC.QT_PAG_12M, SC.ATRASO_MEDIO_12M, SC.PCT_PRAZO_12M, SC.SHARE_12M,
             SC.VL_COMPRAS_12M, SC.QT_PED_12M, SC.QT_ITENS_12M, SC.QT_ITENS_EXCL, SC.MEDIA_ALT, SC.SHARE_COMPRAS,
             SC.VL_JUROS_12M, SC.VL_DESC_12M, SC.PRAZO_NEG_MEDIO, SC.CH_STATUS_CGC, TO_CHAR(SC.DT_ULT_ATU_CAD,'YYYY-MM-DD') AS DT_ULT_ATU_CAD, SC.PCT_NR,
             TO_CHAR(SC.DT_CALCULO,'YYYY-MM-DD HH24:MI') AS DT_CALCULO,
             S.SALDO_TOTAL, S.SALDO_VENCIDO, S.SALDO_AVENCER, S.QT_TIT_TOTAL, S.QT_TIT_VENCIDOS, S.MAIOR_ATRASO_DIAS,
             S.VL_AVENCER_7, S.VL_AVENCER_30, S.VL_D180P, S.SALDO_NR, S.QT_NR, S.QT_PRORROGADOS,
             NVL(S.CH_GRUPO, CASE WHEN SC.AGN_IN_CODIGO IN ${GRUPO} THEN 'S' ELSE 'N' END) AS CH_GRUPO
        FROM MEGA.CCS_TB_GFIN_FORN_SCORE SC,
             (SELECT * FROM MEGA.CCS_TB_GFIN_FORN_SNAP WHERE SNAP_DT = (SELECT MAX(SNAP_DT) FROM MEGA.CCS_TB_GFIN_FORN_SNAP)) S,
             MEGA.GLO_AGENTES G
       WHERE S.AGN_IN_CODIGO (+) = SC.AGN_IN_CODIGO
         AND G.AGN_IN_CODIGO (+) = SC.AGN_IN_CODIGO
       ORDER BY SC.SCORE DESC`);
    const fornecedores = rows.map(r => ({
      agn_id: num(r.AGN), fornecedor: r.FORN || `Fornecedor ${r.AGN}`,
      score: r.SCORE != null ? num(r.SCORE) : null, classe: r.CLASSE || null,
      componentes: { dependencia: num(r.C_DEPENDENCIA), exposicao: num(r.C_EXPOSICAO), comportamento: num(r.C_COMPORTAMENTO),
                     condicoes: num(r.C_CONDICOES), cadastro: num(r.C_CADASTRO) },
      saldo_total: num(r.SALDO_TOTAL), saldo_vencido: num(r.SALDO_VENCIDO), saldo_avencer: num(r.SALDO_AVENCER),
      qt_tit_total: num(r.QT_TIT_TOTAL), qt_tit_vencidos: num(r.QT_TIT_VENCIDOS), maior_atraso_dias: num(r.MAIOR_ATRASO_DIAS),
      av7: num(r.VL_AVENCER_7), av30: num(r.VL_AVENCER_30), vl_180p: num(r.VL_D180P),
      saldo_nr: num(r.SALDO_NR), qt_nr: num(r.QT_NR), qt_prorrogados: num(r.QT_PRORROGADOS),
      grupo: r.CH_GRUPO === 'S',
      pago_12m: num(r.VL_PAGO_12M), qt_pag_12m: num(r.QT_PAG_12M),
      atraso_medio_12m: Math.round(num(r.ATRASO_MEDIO_12M) * 10) / 10,
      pct_prazo_12m: Math.round(num(r.PCT_PRAZO_12M) * 1000) / 10,
      share_12m: Math.round(num(r.SHARE_12M) * 10000) / 100,
      // [04/12/2026] fase 2: compras, condicoes e cadastro
      compras_12m: num(r.VL_COMPRAS_12M), qt_ped_12m: num(r.QT_PED_12M), qt_itens_12m: num(r.QT_ITENS_12M), qt_itens_excl: num(r.QT_ITENS_EXCL),
      media_alt: r.MEDIA_ALT != null ? Math.round(num(r.MEDIA_ALT) * 10) / 10 : null, share_compras: Math.round(num(r.SHARE_COMPRAS) * 10000) / 100,
      juros_12m: num(r.VL_JUROS_12M), desc_12m: num(r.VL_DESC_12M), prazo_neg: r.PRAZO_NEG_MEDIO != null ? Math.round(num(r.PRAZO_NEG_MEDIO)) : null,
      status_cgc: r.CH_STATUS_CGC || null, dt_ult_atu_cad: r.DT_ULT_ATU_CAD || null, pct_nr: Math.round(num(r.PCT_NR) * 1000) / 10,
      dt_calculo: r.DT_CALCULO || null
    }));
    const terc = fornecedores.filter(f => !f.grupo && f.saldo_total > 0);
    const porClasse = {};
    for (const f of terc) { const c = f.classe || '?'; porClasse[c] = porClasse[c] || { qt: 0, vl_vencido: 0, vl_total: 0 }; porClasse[c].qt++; porClasse[c].vl_vencido += f.saldo_vencido; porClasse[c].vl_total += f.saldo_total; }
    const resumoC = [];
    { const vlT = terc.reduce((x, f) => x + f.saldo_total, 0), vlV = terc.reduce((x, f) => x + f.saldo_vencido, 0);
      const ab = terc.filter(f => f.classe === 'A' || f.classe === 'B'); const abV = ab.reduce((x, f) => x + f.saldo_vencido, 0);
      const semAlt = terc.filter(f => f.qt_itens_excl > 0); const nr = terc.filter(f => f.saldo_nr > 0);
      const cgcN = terc.filter(f => f.status_cgc && f.status_cgc !== 'C');
      resumoC.push(`${terc.length} fornecedores terceiros têm saldo reconhecido em aberto: ${fmtR(vlT)}, dos quais ${fmtR(vlV)} vencidos. O score vai de 0 a 1000 e mede atenção (dependência, exposição, atraso da Quality, condições e cadastro), não risco de calote.`);
      resumoC.push(`${ab.length} fornecedores estão nas classes A e B e concentram ${fmtR(abV)} do vencido. ${semAlt.length} fornecedores vendem pelo menos um item sem fornecedor alternativo nos últimos 24 meses.`);
      resumoC.push(`${nr.length} fornecedores têm títulos não reconhecidos além do saldo real e ${cgcN.length} estão com CNPJ não validado no cadastro do Mega. Clique na linha para abrir a ficha completa; os filtros e o Excel respeitam a lista exibida.`); }
    return {
      total: fornecedores.length,
      resumo: resumoC,
      kpi: {
        qt_fornecedores: terc.length,
        vl_total: terc.reduce((s, f) => s + f.saldo_total, 0),
        vl_vencido: terc.reduce((s, f) => s + f.saldo_vencido, 0),
        score_medio: terc.length ? Math.round(terc.reduce((s, f) => s + (f.score || 0), 0) / terc.length) : 0,
        por_classe: porClasse
      },
      fornecedores
    };
  });

  // Ficha do fornecedor ----------------------------------------------------
  app.get('/pagamentos/fornecedor/:agn', guard, async (req) => {
    const agn = parseInt(req.params.agn, 10);
    if (!agn) { const e = new Error('agn invalido'); e.statusCode = 400; throw e; }
    const [scoreR, cartR, serieR, titR, pagR, pagMesR, adtR, pedR, itensR] = await Promise.all([
      megaQuery(`
        SELECT SC.*, ${NOME} AS FORN, G.AGN_ST_FANTASIA, G.AGN_ST_CGC, G.AGN_CH_TIPOPESSOAFJ, G.UF_ST_SIGLA, G.AGN_CH_STATUSCGC,
               G.AGN_CH_STATUSINSCRESTADUAL, TO_CHAR(G.AGN_DT_ULTIMAATUCAD,'YYYY-MM-DD') AS DT_ATU_CAD,
               TO_CHAR(SC.DT_CALCULO,'YYYY-MM-DD HH24:MI') AS DT_CALC, TO_CHAR(SC.DT_ULT_ATU_CAD,'YYYY-MM-DD') AS DT_ULT_ATU
          FROM MEGA.CCS_TB_GFIN_FORN_SCORE SC, MEGA.GLO_AGENTES G
         WHERE SC.AGN_IN_CODIGO = ${agn} AND G.AGN_IN_CODIGO (+) = SC.AGN_IN_CODIGO`),
      // carteira AO VIVO (mesma regra da fotografia)
      megaQuery(`
        SELECT SUM(CASE WHEN REC='S' THEN S ELSE 0 END) AS SALDO_TOTAL,
               SUM(CASE WHEN REC='S' AND DV <  TRUNC(SYSDATE) THEN S ELSE 0 END) AS SALDO_VENCIDO,
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE) THEN S ELSE 0 END) AS SALDO_AVENCER,
               SUM(CASE WHEN REC='S' THEN 1 ELSE 0 END) AS QT_TIT, SUM(CASE WHEN REC='S' AND DV < TRUNC(SYSDATE) THEN 1 ELSE 0 END) AS QT_VENC,
               NVL(MAX(CASE WHEN REC='S' AND DV < TRUNC(SYSDATE) THEN TRUNC(SYSDATE) - DV END),0) AS MAIOR_ATRASO,
               SUM(CASE WHEN REC='S' AND DV < TRUNC(SYSDATE) AND TRUNC(SYSDATE)-DV <= 30 THEN S ELSE 0 END) AS D1_30,
               SUM(CASE WHEN REC='S' AND TRUNC(SYSDATE)-DV BETWEEN 31 AND 60 THEN S ELSE 0 END) AS D31_60,
               SUM(CASE WHEN REC='S' AND TRUNC(SYSDATE)-DV BETWEEN 61 AND 90 THEN S ELSE 0 END) AS D61_90,
               SUM(CASE WHEN REC='S' AND TRUNC(SYSDATE)-DV BETWEEN 91 AND 180 THEN S ELSE 0 END) AS D91_180,
               SUM(CASE WHEN REC='S' AND TRUNC(SYSDATE)-DV > 180 THEN S ELSE 0 END) AS D180P,
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE) AND DV < TRUNC(SYSDATE)+30 THEN S ELSE 0 END) AS AV30,
               -- [11/12/2026] faixas A VENCER (devolutiva: "aging nao bate com a tendencia" - o aging so mostrava vencido)
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE)+30 AND DV < TRUNC(SYSDATE)+60 THEN S ELSE 0 END) AS AV31_60,
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE)+60 AND DV < TRUNC(SYSDATE)+90 THEN S ELSE 0 END) AS AV61_90,
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE)+90 THEN S ELSE 0 END) AS AV90P,
               SUM(CASE WHEN REC='S' AND DV >= TRUNC(SYSDATE) THEN 1 ELSE 0 END) AS QT_AV,
               SUM(CASE WHEN REC='N' THEN S ELSE 0 END) AS SALDO_NR, SUM(CASE WHEN REC='N' THEN 1 ELSE 0 END) AS QT_NR
          FROM (SELECT NVL(C.MOV_BO_TITRECONHECIDO,'N') REC, MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) DV, C.SALDO_EM_ABERTO S
                  FROM MEGA.FIN_VW_CONTASPAGAR C WHERE C.AGN_IN_CODIGO = ${agn} AND C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC')`),
      megaQuery(`
        SELECT TO_CHAR(SNAP_DT,'YYYY-MM-DD') AS DT, SALDO_TOTAL, SALDO_VENCIDO, SCORE
          FROM MEGA.CCS_TB_GFIN_FORN_SNAP WHERE AGN_IN_CODIGO = ${agn} AND SNAP_DT >= TRUNC(SYSDATE) - 90 ORDER BY SNAP_DT`),
      megaQuery(`
        SELECT C.MOV_IN_NUMLANCTO AS LANCTO, C.MOV_ST_DOCUMENTO AS DOC, C.MOV_ST_PARCELA AS PARC, C.TPD_ST_CODIGO AS TPD, C.FIL_IN_CODIGO AS FIL,
               TO_CHAR(C.MOV_DT_VENCTO,'YYYY-MM-DD') AS VENCTO, TO_CHAR(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO),'YYYY-MM-DD') AS PRORROGADO,
               C.MOV_RE_VALOR AS VALOR, C.SALDO_EM_ABERTO AS SALDO,
               TRUNC(SYSDATE) - MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)) AS DIAS,
               NVL(C.MOV_BO_TITRECONHECIDO,'N') AS REC, SUBSTR(NVL(C.MOV_ST_COMPLHIST,''),1,60) AS HIST
          FROM MEGA.FIN_VW_CONTASPAGAR C
         WHERE C.AGN_IN_CODIGO = ${agn} AND C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC'
         ORDER BY NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO)`),
      megaQuery(`
        SELECT * FROM (
          SELECT TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS DT, B.MOV_RE_VALOR AS VALOR, T.MOV_ST_DOCUMENTO AS DOC, T.MOV_ST_PARCELA AS PARC,
                 TO_CHAR(NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO),'YYYY-MM-DD') AS VENCTO,
                 TRUNC(B.MOV_DT_DATADOCTO) - MEGA.CCS_F_GFIN_DIA_UTIL(NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO)) AS ATRASO,
                 SUBSTR(NVL(B.MOV_ST_COMPLHIST,''),1,50) AS HIST,
                 -- [11/12/2026] forma de pagamento e conta que pagou: mov. da conta ligado a baixa por BXFINCPA (ver Gestor_Financeiro_Analitico.md)
                 (SELECT MAX(SUBSTR(D.TPD_ST_DESCRICAO,1,40)) FROM MEGA.FIN_REFERENCIAFIN R2, MEGA.FIN_MOVIMENTO M, MEGA.FIN_TIPO_DOCUMENTO D
                   WHERE R2.ORG_IN_CODIGO = B.ORG_IN_CODIGO AND R2.MOV_SEQ_IN_CODIGO = B.MOV_SEQ_IN_CODIGO AND R2.MOV_IN_NUMLANCTO = B.MOV_IN_NUMLANCTO
                     AND R2.REF_ST_TIPO = 'BXFINCPA' AND M.MOV_SEQ_IN_CODIGO = R2.REF_MOV_SEQ_IN_CODIGO AND M.MOV_IN_NUMLANCTO = R2.REF_MOV_IN_NUMLANCTO
                     AND D.TPD_ST_CODIGO (+) = M.TPD_ST_CODIGO) AS FORMA,
                 (SELECT MAX(SUBSTR(NVL(A.AGN_ST_FANTASIA, A.AGN_ST_NOME),1,40)) FROM MEGA.FIN_REFERENCIAFIN R2, MEGA.FIN_MOVIMENTO M, MEGA.GLO_AGENTES A
                   WHERE R2.ORG_IN_CODIGO = B.ORG_IN_CODIGO AND R2.MOV_SEQ_IN_CODIGO = B.MOV_SEQ_IN_CODIGO AND R2.MOV_IN_NUMLANCTO = B.MOV_IN_NUMLANCTO
                     AND R2.REF_ST_TIPO = 'BXFINCPA' AND M.MOV_SEQ_IN_CODIGO = R2.REF_MOV_SEQ_IN_CODIGO AND M.MOV_IN_NUMLANCTO = R2.REF_MOV_IN_NUMLANCTO
                     AND A.AGN_IN_CODIGO (+) = M.AGN_IN_CODIGO) AS CONTA
            FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
           WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
             AND T.AGN_IN_CODIGO = ${agn} AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(TRUNC(SYSDATE), -12)
           ORDER BY B.MOV_DT_DATADOCTO DESC
        ) WHERE ROWNUM <= 25`),
      megaQuery(`
        SELECT TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM') AS MES, COUNT(*) AS QT, SUM(B.MOV_RE_VALOR) AS VL
          FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
         WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
           AND T.AGN_IN_CODIGO = ${agn} AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(TRUNC(SYSDATE,'MM'), -11)
         GROUP BY TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM') ORDER BY 1`),
      megaQuery(`
        SELECT COUNT(*) AS QT, NVL(SUM(SALDO),0) AS VL FROM MEGA.FIN_VW_ADIANTAMENTO
         WHERE AGN_IN_CODIGO = ${agn} AND AGN_TAU_ST_CODIGO = 'F' AND SALDO > 0`),
      // [04/12/2026] fase 2: ultimos pedidos de compra (12 m)
      megaQuery(`
        SELECT * FROM (
          SELECT P.PDC_IN_CODIGO AS PED, P.FIL_IN_CODIGO AS FIL, TO_CHAR(P.PDC_DT_EMISSAO,'YYYY-MM-DD') AS DT, P.PDC_ST_SITUACAO AS SIT,
                 P.PDC_RE_TOTALPEDIDO AS VL, (SELECT COUNT(*) FROM MEGA.EST_ITENSPEDCOMPRA I WHERE I.PDC_IN_CODIGO = P.PDC_IN_CODIGO AND I.ORG_IN_CODIGO = P.ORG_IN_CODIGO) AS ITENS
            FROM MEGA.EST_PEDCOMPRAS P
           WHERE P.AGN_IN_CODIGO = ${agn} AND P.PDC_DT_EMISSAO >= ADD_MONTHS(TRUNC(SYSDATE), -12)
           ORDER BY P.PDC_DT_EMISSAO DESC, P.PDC_IN_CODIGO DESC
        ) WHERE ROWNUM <= 12`),
      // principais itens comprados (12 m) com fornecedores alternativos (24 m)
      megaQuery(`
        SELECT * FROM (
          SELECT I.PRO_IN_CODIGO AS PRO, SUBSTR(NVL(PR.PRO_ST_DESCRICAO, ''), 1, 60) AS DESCR, SUM(I.ITP_RE_VLTOTAL) AS VL,
                 SUM(I.ITP_RE_QUANTIDADE) AS QTD, COUNT(DISTINCT P.PDC_IN_CODIGO) AS PED, NVL(MAX(ALT.N_FORN), 1) - 1 AS ALTERNATIVOS,
                 -- [11/12/2026 macmini] preco unitario do pedido (sem IPI/ICMS-ST): medio ponderado pela qtd e o do pedido mais recente
                 MAX(I.UNI_ST_UNIDADE) AS UN,
                 ROUND(SUM(I.ITP_RE_VLUNITARIO * I.ITP_RE_QUANTIDADE) / NULLIF(SUM(I.ITP_RE_QUANTIDADE), 0), 4) AS PRECO_MEDIO,
                 ROUND(MAX(I.ITP_RE_VLUNITARIO) KEEP (DENSE_RANK LAST ORDER BY P.PDC_DT_EMISSAO, P.PDC_IN_CODIGO, I.ITP_IN_SEQUENCIA), 4) AS ULT_PRECO,
                 TO_CHAR(MAX(P.PDC_DT_EMISSAO),'YYYY-MM-DD') AS ULT_DT
            FROM MEGA.EST_PEDCOMPRAS P, MEGA.EST_ITENSPEDCOMPRA I, MEGA.EST_PRODUTOS PR,
                 (SELECT I2.PRO_IN_CODIGO, COUNT(DISTINCT P2.AGN_IN_CODIGO) AS N_FORN
                    FROM MEGA.EST_PEDCOMPRAS P2, MEGA.EST_ITENSPEDCOMPRA I2
                   WHERE I2.PDC_IN_CODIGO = P2.PDC_IN_CODIGO AND I2.ORG_IN_CODIGO = P2.ORG_IN_CODIGO
                     AND P2.PDC_DT_EMISSAO >= ADD_MONTHS(TRUNC(SYSDATE), -24) AND P2.PDC_ST_SITUACAO NOT IN ('PC','PR')
                   GROUP BY I2.PRO_IN_CODIGO) ALT
           WHERE I.PDC_IN_CODIGO = P.PDC_IN_CODIGO AND I.ORG_IN_CODIGO = P.ORG_IN_CODIGO
             AND PR.PRO_IN_CODIGO (+) = I.PRO_IN_CODIGO AND PR.PRO_TAB_IN_CODIGO (+) = I.PRO_TAB_IN_CODIGO AND PR.PRO_PAD_IN_CODIGO (+) = I.PRO_PAD_IN_CODIGO
             AND ALT.PRO_IN_CODIGO (+) = I.PRO_IN_CODIGO
             AND P.AGN_IN_CODIGO = ${agn} AND P.PDC_DT_EMISSAO >= ADD_MONTHS(TRUNC(SYSDATE), -12) AND P.PDC_ST_SITUACAO NOT IN ('PC','PR')
           GROUP BY I.PRO_IN_CODIGO, SUBSTR(NVL(PR.PRO_ST_DESCRICAO, ''), 1, 60)
           ORDER BY VL DESC
        ) WHERE ROWNUM <= 10`)
    ]);
    if (!scoreR.length) { const e = new Error('fornecedor sem score'); e.statusCode = 404; throw e; }
    const s = scoreR[0], c = cartR[0] || {}, ad = adtR[0] || {};
    const resumoF = [];
    { const nome = s.FORN || `Fornecedor ${agn}`;
      resumoF.push(`${nome} está na classe ${s.CLASSE || '—'} com score ${s.SCORE ?? '—'}. Saldo real em aberto de ${fmtR(num(c.SALDO_TOTAL))} em ${num(c.QT_TIT)} títulos, ${fmtR(num(c.SALDO_VENCIDO))} vencidos${num(c.MAIOR_ATRASO) > 0 ? ` (maior atraso ${num(c.MAIOR_ATRASO)} dias)` : ''}, ${fmtR(num(c.AV30))} vencendo em 30 dias.`);
      if (num(s.VL_COMPRAS_12M) > 0) resumoF.push(`Nos últimos 12 meses a Quality comprou ${fmtR(num(s.VL_COMPRAS_12M))} deste fornecedor (${Math.round(num(s.SHARE_COMPRAS) * 1000) / 10}% das compras) em ${num(s.QT_PED_12M)} pedidos; ${num(s.QT_ITENS_EXCL)} dos ${num(s.QT_ITENS_12M)} itens não têm fornecedor alternativo.`);
      else resumoF.push('Sem pedidos de compra nos últimos 12 meses; a dependência foi estimada pela participação nos pagamentos.');
      if (num(s.QT_PAG_12M) > 0) resumoF.push(`A Quality pagou ${fmtR(num(s.VL_PAGO_12M))} em ${num(s.QT_PAG_12M)} títulos, ${Math.round(num(s.PCT_PRAZO_12M) * 1000) / 10}% até o vencimento, atraso médio de ${Math.round(num(s.ATRASO_MEDIO_12M) * 10) / 10} dias; juros/multa ${fmtR(num(s.VL_JUROS_12M))} e descontos obtidos ${fmtR(num(s.VL_DESC_12M))}.`);
      const sinais = [];
      if ((s.AGN_CH_STATUSCGC || '') !== 'C') sinais.push('CNPJ não validado no cadastro');
      if (num(c.SALDO_NR) > 0) sinais.push(`${fmtR(num(c.SALDO_NR))} em títulos não reconhecidos`);
      if (num(ad.VL) > 0) sinais.push(`${fmtR(num(ad.VL))} de crédito/adiantamento disponível para abater`);
      if (!s.DT_ATU_CAD) sinais.push('cadastro nunca atualizado');
      resumoF.push(sinais.length ? `Atenção: ${sinais.join('; ')}.` : 'Sem sinais cadastrais ou de crédito a destacar.'); }
    return {
      agn_id: agn, fornecedor: s.FORN || `Fornecedor ${agn}`, fantasia: s.AGN_ST_FANTASIA || '',
      resumo: resumoF,
      grupo: false,
      score: s.SCORE != null ? num(s.SCORE) : null, classe: s.CLASSE || null, dt_calculo: s.DT_CALC || null,
      componentes: { dependencia: num(s.C_DEPENDENCIA), exposicao: num(s.C_EXPOSICAO), comportamento: num(s.C_COMPORTAMENTO),
                     condicoes: num(s.C_CONDICOES), cadastro: num(s.C_CADASTRO) },
      pagamentos: {
        vl_12m: num(s.VL_PAGO_12M), qt_12m: num(s.QT_PAG_12M),
        atraso_medio: Math.round(num(s.ATRASO_MEDIO_12M) * 10) / 10,
        pct_prazo: Math.round(num(s.PCT_PRAZO_12M) * 1000) / 10,
        share: Math.round(num(s.SHARE_12M) * 10000) / 100,
        por_mes: pagMesR.map(r => ({ mes: r.MES, qt: num(r.QT), vl: num(r.VL) })),
        ultimos: pagR.map(r => ({ data: r.DT, valor: num(r.VALOR), documento: r.DOC, parcela: r.PARC, vencto: r.VENCTO, atraso: num(r.ATRASO), hist: r.HIST || '', forma: r.FORMA || '', conta: r.CONTA || '' }))
      },
      carteira: {
        saldo_total: num(c.SALDO_TOTAL), saldo_vencido: num(c.SALDO_VENCIDO), saldo_avencer: num(c.SALDO_AVENCER),
        qt_tit: num(c.QT_TIT), qt_vencidos: num(c.QT_VENC), maior_atraso: num(c.MAIOR_ATRASO), av30: num(c.AV30),
        aging: { d1_30: num(c.D1_30), d31_60: num(c.D31_60), d61_90: num(c.D61_90), d91_180: num(c.D91_180), d180p: num(c.D180P) },
        saldo_nr: num(c.SALDO_NR), qt_nr: num(c.QT_NR),
        qt_avencer: num(c.QT_AV),
        avencer: { d0_30: num(c.AV30), d31_60: num(c.AV31_60), d61_90: num(c.AV61_90), d90p: num(c.AV90P) }
      },
      creditos: { qt: num(ad.QT), vl: num(ad.VL) },
      // [04/12/2026] fase 2
      cadastro: {
        cnpj: s.AGN_ST_CGC || '', tipo_pessoa: s.AGN_CH_TIPOPESSOAFJ || '', uf: s.UF_ST_SIGLA || '',
        status_cgc: s.AGN_CH_STATUSCGC || '', status_ie: s.AGN_CH_STATUSINSCRESTADUAL || '',
        ult_atualizacao: s.DT_ATU_CAD || null, pct_nr: Math.round(num(s.PCT_NR) * 1000) / 10
      },
      compras: {
        vl_12m: num(s.VL_COMPRAS_12M), qt_ped_12m: num(s.QT_PED_12M), qt_itens_12m: num(s.QT_ITENS_12M), qt_itens_excl: num(s.QT_ITENS_EXCL),
        media_alt: s.MEDIA_ALT != null ? Math.round(num(s.MEDIA_ALT) * 10) / 10 : null, share: Math.round(num(s.SHARE_COMPRAS) * 10000) / 100,
        pedidos: pedR.map(r => ({ pedido: num(r.PED), fil_id: num(r.FIL), data: r.DT, situacao: r.SIT, vl: num(r.VL), itens: num(r.ITENS) })),
        itens: itensR.map(r => ({ produto: num(r.PRO), descricao: r.DESCR || '', vl: num(r.VL), qtd: num(r.QTD), pedidos: num(r.PED), alternativos: num(r.ALTERNATIVOS),
                                un: r.UN || '', preco_medio: num(r.PRECO_MEDIO), ult_preco: num(r.ULT_PRECO), ult_data: r.ULT_DT || null }))
      },
      condicoes: {
        juros_12m: num(s.VL_JUROS_12M), desc_12m: num(s.VL_DESC_12M), prazo_neg: s.PRAZO_NEG_MEDIO != null ? Math.round(num(s.PRAZO_NEG_MEDIO)) : null,
        pct_juros: num(s.VL_PAGO_12M) > 0 ? Math.round(num(s.VL_JUROS_12M) / num(s.VL_PAGO_12M) * 10000) / 100 : 0,
        pct_desc: num(s.VL_PAGO_12M) > 0 ? Math.round(num(s.VL_DESC_12M) / num(s.VL_PAGO_12M) * 10000) / 100 : 0
      },
      tendencia: serieR.map(r => ({ data: r.DT, saldo_total: num(r.SALDO_TOTAL), saldo_vencido: num(r.SALDO_VENCIDO), score: r.SCORE != null ? num(r.SCORE) : null })),
      titulos: titR.map(r => ({
        lancto: num(r.LANCTO), documento: r.DOC, parcela: r.PARC, tipo: r.TPD, fil_id: num(r.FIL), vencto: r.VENCTO, prorrogado: r.PRORROGADO,
        valor: num(r.VALOR), saldo: num(r.SALDO), dias_atraso: num(r.DIAS), reconhecido: r.REC === 'S', hist: r.HIST || ''
      }))
    };
  });

  // [11/12/2026 macmini] Fornecedores de um item (24 m) com o ULTIMO pedido de cada um - modal "Alternativos" da Ficha.
  // Mesma regra do numero de alternativos da Ficha: pedidos dos ultimos 24 meses, sem cancelados (PC) nem reprovados (PR).
  // ?agn= marca o fornecedor da Ficha (atual) para a comparacao de preco.
  app.get('/pagamentos/item/:pro/fornecedores', guard, async (req) => {
    const pro = qsafeN(req.params.pro), agn = qsafeN(req.query.agn);
    if (!pro) { const e = new Error('produto invalido'); e.statusCode = 400; throw e; }
    const [prodR, fornR] = await Promise.all([
      megaQuery(`SELECT MAX(PRO_ST_DESCRICAO) AS DESCR FROM MEGA.EST_PRODUTOS WHERE PRO_IN_CODIGO = ${pro}`),
      megaQuery(`
        WITH L AS (
          SELECT P.AGN_IN_CODIGO AGN, P.ORG_IN_CODIGO ORG, P.PDC_IN_CODIGO PDC, P.FIL_IN_CODIGO FIL, P.PDC_DT_EMISSAO DT, P.PDC_ST_SITUACAO SIT,
                 P.COND_ST_CODIGO COND, P.COND_TAB_IN_CODIGO COND_TAB, P.PDC_ST_CONTATO CONTATO, P.TRAN_IN_CODIGO TRAN,
                 P.PDC_RE_VLMERCADORIA P_MERC, P.PDC_RE_TOTALDESCONTOS P_DESC, P.PDC_RE_TOTALFRETE P_FRETE, P.PDC_RE_TOTALPEDIDO P_TOTAL,
                 P.PDC_DT_VALIDADEINICIO VAL_INI, P.PDC_DT_VALIDADEFIM VAL_FIM,
                 I.ITP_RE_QUANTIDADE QTD, I.UNI_ST_UNIDADE UN, I.ITP_RE_VLUNITARIO VLUNIT, I.ITP_RE_VLDESC VLDESC,
                 I.ITP_RE_PERCIPI PIPI, I.ITP_RE_VLIPI VLIPI, I.ITP_RE_PERCICM PICM, I.ITP_RE_VLICMS VLICM, I.ITP_RE_VLICMRETIDO VLST,
                 I.ITP_RE_VLFRETE VLFRETE, I.ITP_RE_VLTOTAL VLTOT, I.ITP_ST_MARCA MARCA, I.ITP_ST_REFERENCIA REF,
                 ROW_NUMBER() OVER (PARTITION BY P.AGN_IN_CODIGO ORDER BY P.PDC_DT_EMISSAO DESC, P.PDC_IN_CODIGO DESC, I.ITP_IN_SEQUENCIA DESC) RN,
                 COUNT(DISTINCT P.PDC_IN_CODIGO) OVER (PARTITION BY P.AGN_IN_CODIGO) N_PED,
                 SUM(I.ITP_RE_QUANTIDADE) OVER (PARTITION BY P.AGN_IN_CODIGO) S_QTD,
                 SUM(I.ITP_RE_VLTOTAL) OVER (PARTITION BY P.AGN_IN_CODIGO) S_VL,
                 SUM(I.ITP_RE_VLUNITARIO * I.ITP_RE_QUANTIDADE) OVER (PARTITION BY P.AGN_IN_CODIGO) S_VU,
                 MIN(I.ITP_RE_VLUNITARIO) OVER (PARTITION BY P.AGN_IN_CODIGO) MIN_VU, MAX(I.ITP_RE_VLUNITARIO) OVER (PARTITION BY P.AGN_IN_CODIGO) MAX_VU,
                 MIN(P.PDC_DT_EMISSAO) OVER (PARTITION BY P.AGN_IN_CODIGO) PRIM_DT
            FROM MEGA.EST_PEDCOMPRAS P, MEGA.EST_ITENSPEDCOMPRA I
           WHERE I.PDC_IN_CODIGO = P.PDC_IN_CODIGO AND I.ORG_IN_CODIGO = P.ORG_IN_CODIGO AND I.PRO_IN_CODIGO = ${pro}
             AND P.PDC_DT_EMISSAO >= ADD_MONTHS(TRUNC(SYSDATE), -24) AND P.PDC_ST_SITUACAO NOT IN ('PC','PR'))
        SELECT L.AGN, ${NOME} AS NOME, G.AGN_ST_FANTASIA AS FANT, G.AGN_ST_CGC AS CNPJ, G.UF_ST_SIGLA AS UF, G.AGN_ST_MUNICIPIO AS MUN,
               G.AGN_ST_EMAIL AS EMAIL, G.AGN_CH_STATUSCGC AS STCGC,
               L.N_PED, ROUND(L.S_QTD, 4) AS S_QTD, ROUND(L.S_VL, 2) AS S_VL, ROUND(L.S_VU / NULLIF(L.S_QTD, 0), 4) AS PRECO_MEDIO,
               ROUND(L.MIN_VU, 4) AS MIN_VU, ROUND(L.MAX_VU, 4) AS MAX_VU, TO_CHAR(L.PRIM_DT,'YYYY-MM-DD') AS PRIM_DT,
               L.ORG, L.PDC, L.FIL, TO_CHAR(L.DT,'YYYY-MM-DD') AS DT, L.SIT, L.COND, C.COND_ST_NOME AS COND_NOME, C.COND_IN_PARCELAS AS COND_PARC,
               L.CONTATO, NVL(T.AGN_ST_FANTASIA, T.AGN_ST_NOME) AS TRANSP,
               TO_CHAR(L.VAL_INI,'YYYY-MM-DD') AS VAL_INI, TO_CHAR(L.VAL_FIM,'YYYY-MM-DD') AS VAL_FIM,
               ROUND(L.P_MERC, 2) AS P_MERC, ROUND(L.P_DESC, 2) AS P_DESC, ROUND(L.P_FRETE, 2) AS P_FRETE, ROUND(L.P_TOTAL, 2) AS P_TOTAL,
               (SELECT COUNT(*) FROM MEGA.EST_ITENSPEDCOMPRA X WHERE X.PDC_IN_CODIGO = L.PDC AND X.ORG_IN_CODIGO = L.ORG) AS P_ITENS,
               ROUND(L.QTD, 4) AS QTD, L.UN, ROUND(L.VLUNIT, 4) AS VLUNIT, ROUND(L.VLDESC, 2) AS VLDESC,
               L.PIPI, ROUND(L.VLIPI, 2) AS VLIPI, L.PICM, ROUND(L.VLICM, 2) AS VLICM, ROUND(L.VLST, 2) AS VLST,
               ROUND(L.VLFRETE, 2) AS VLFRETE, ROUND(L.VLTOT, 2) AS VLTOT, L.MARCA, L.REF
          FROM L, MEGA.GLO_AGENTES G, MEGA.GLO_CONDPAGTO C, MEGA.GLO_AGENTES T
         WHERE L.RN = 1 AND G.AGN_IN_CODIGO (+) = L.AGN
           AND C.COND_ST_CODIGO (+) = L.COND AND C.COND_TAB_IN_CODIGO (+) = L.COND_TAB
           AND T.AGN_IN_CODIGO (+) = L.TRAN
         ORDER BY L.S_VL DESC`)
    ]);
    const forn = fornR.map(r => ({
      agn_id: num(r.AGN), nome: r.NOME || `Fornecedor ${r.AGN}`, fantasia: r.FANT || '', cnpj: r.CNPJ || '', uf: r.UF || '', municipio: r.MUN || '',
      email: r.EMAIL || '', cnpj_ok: r.STCGC === 'C', atual: agn != null && num(r.AGN) === agn,
      pedidos: num(r.N_PED), qtd: num(r.S_QTD), valor: num(r.S_VL), preco_medio: num(r.PRECO_MEDIO), preco_min: num(r.MIN_VU), preco_max: num(r.MAX_VU),
      primeira_compra: r.PRIM_DT || null,
      ultimo: {
        org: num(r.ORG), pedido: num(r.PDC), fil_id: num(r.FIL), data: r.DT, situacao: r.SIT || '',
        cond: r.COND || '', cond_nome: r.COND_NOME || '', cond_parcelas: r.COND_PARC != null ? num(r.COND_PARC) : null,
        contato: r.CONTATO || '', transportadora: r.TRANSP || '', validade_ini: r.VAL_INI || null, validade_fim: r.VAL_FIM || null,
        pedido_mercadoria: num(r.P_MERC), pedido_descontos: num(r.P_DESC), pedido_frete: num(r.P_FRETE), pedido_total: num(r.P_TOTAL), pedido_itens: num(r.P_ITENS),
        qtd: num(r.QTD), un: r.UN || '', preco: num(r.VLUNIT), desconto: num(r.VLDESC), perc_ipi: num(r.PIPI), ipi: num(r.VLIPI),
        perc_icms: num(r.PICM), icms: num(r.VLICM), icms_st: num(r.VLST), frete: num(r.VLFRETE), total_item: num(r.VLTOT),
        marca: r.MARCA || '', referencia: r.REF || ''
      }
    }));
    const atual = forn.find(f => f.atual);
    return { produto: pro, descricao: prodR[0]?.DESCR || `produto ${pro}`, agn_atual: agn, preco_atual: atual ? atual.ultimo.preco : null, fornecedores: forn };
  });

  // [04/12/2026] Modal analitico: os titulos (ou fornecedores/pagamentos) por tras de cada numero do painel.
  // tipo = fatia; chave = complemento (filial, semana, classe, mes). Dominio fechado: nada do request entra no SQL sem validacao.
  app.get('/pagamentos/analitico', guard, async (req) => {
    const tipo = String(req.query?.tipo || ''); const chave = String(req.query?.chave || '');
    const DV = `MEGA.CCS_F_GFIN_DIA_UTIL(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO))`;
    const REAL = `C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC' AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'S' AND C.AGN_IN_CODIGO NOT IN ${GRUPO}`;
    const fat = {
      vencido:     { t: 'Vencido real',                 w: `${REAL} AND ${DV} < TRUNC(SYSDATE)` },
      semana:      { t: 'Compromisso da semana',        w: `${REAL} AND ${DV} < TRUNC(SYSDATE) + 7` },
      av7:         { t: 'A vencer em 7 dias',           w: `${REAL} AND ${DV} >= TRUNC(SYSDATE) AND ${DV} < TRUNC(SYSDATE) + 7` },
      av30:        { t: 'A vencer em 30 dias',          w: `${REAL} AND ${DV} >= TRUNC(SYSDATE) AND ${DV} < TRUNC(SYSDATE) + 30` },
      av60:        { t: 'A vencer de 31 a 60 dias',     w: `${REAL} AND ${DV} >= TRUNC(SYSDATE) + 30 AND ${DV} < TRUNC(SYSDATE) + 60` },
      av90:        { t: 'A vencer de 61 a 90 dias',     w: `${REAL} AND ${DV} >= TRUNC(SYSDATE) + 60 AND ${DV} < TRUNC(SYSDATE) + 90` },
      av90p:       { t: 'A vencer depois de 90 dias',   w: `${REAL} AND ${DV} >= TRUNC(SYSDATE) + 90` },
      avencer:     { t: 'Total a vencer',               w: `${REAL} AND ${DV} >= TRUNC(SYSDATE)` },
      desembolso30:{ t: 'Desembolso dos próximos 30 dias (vencido + a vencer)', w: `${REAL} AND ${DV} < TRUNC(SYSDATE) + 30` },
      desembolso7: { t: 'Desembolso dos próximos 7 dias (vencido + a vencer)',  w: `${REAL} AND ${DV} < TRUNC(SYSDATE) + 7` },
      d1_30:       { t: 'Vencido de 1 a 30 dias',       w: `${REAL} AND ${DV} < TRUNC(SYSDATE) AND TRUNC(SYSDATE) - ${DV} <= 30` },
      d31_60:      { t: 'Vencido de 31 a 60 dias',      w: `${REAL} AND TRUNC(SYSDATE) - ${DV} BETWEEN 31 AND 60` },
      d61_90:      { t: 'Vencido de 61 a 90 dias',      w: `${REAL} AND TRUNC(SYSDATE) - ${DV} BETWEEN 61 AND 90` },
      d91_180:     { t: 'Vencido de 91 a 180 dias',     w: `${REAL} AND TRUNC(SYSDATE) - ${DV} BETWEEN 91 AND 180` },
      d180p:       { t: 'Vencido há mais de 180 dias',  w: `${REAL} AND TRUNC(SYSDATE) - ${DV} > 180` },
      d90p:        { t: 'Vencido há mais de 90 dias',   w: `${REAL} AND TRUNC(SYSDATE) - ${DV} > 90` },
      prorrogados: { t: 'Títulos prorrogados em aberto', w: `${REAL} AND C.MOV_DT_PRORROGADO IS NOT NULL AND TRUNC(C.MOV_DT_PRORROGADO) <> TRUNC(C.MOV_DT_VENCTO)` },
      nr:          { t: 'Títulos não reconhecidos (terceiros)', w: `C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC' AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'N' AND C.AGN_IN_CODIGO NOT IN ${GRUPO}` },
      grupo:       { t: 'Títulos de empresas do grupo',  w: `C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC' AND C.AGN_IN_CODIGO IN ${GRUPO}` },
      real:        { t: 'Contas a pagar real em aberto', w: REAL },
      fornecedor:  { t: 'Títulos em aberto do fornecedor', w: `C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC' AND C.AGN_IN_CODIGO = ${qsafeN(chave) ?? -1}` }
    };
    let where = null, titulo = '';
    if (fat[tipo]) { where = fat[tipo].w; titulo = fat[tipo].t; }
    else if (tipo === 'filial') { const f = qsafeN(chave); if (f == null) throw Object.assign(new Error('filial invalida'), { statusCode: 400 }); where = `${REAL} AND C.FIL_IN_CODIGO = ${f}`; titulo = `Contas a pagar real da filial ${f}`; }
    else if (tipo === 'filial_vencido') { const f = qsafeN(chave); if (f == null) throw Object.assign(new Error('filial invalida'), { statusCode: 400 }); where = `${REAL} AND C.FIL_IN_CODIGO = ${f} AND ${DV} < TRUNC(SYSDATE)`; titulo = `Vencido real da filial ${f}`; }
    else if (tipo === 'filial_nr') { const f = qsafeN(chave); if (f == null) throw Object.assign(new Error('filial invalida'), { statusCode: 400 }); where = `C.SALDO_EM_ABERTO > 0 AND NVL(C.TPD_ST_CODIGO,'#') <> 'PREVPDC' AND NVL(C.MOV_BO_TITRECONHECIDO,'N') = 'N' AND C.AGN_IN_CODIGO NOT IN ${GRUPO} AND C.FIL_IN_CODIGO = ${f}`; titulo = `Não reconhecidos da filial ${f}`; }
    else if (tipo === 'semana_n') { const n = qsafeN(chave); if (n == null || n < 1 || n > 8) throw Object.assign(new Error('semana invalida'), { statusCode: 400 }); where = `${REAL} AND ${DV} >= TRUNC(SYSDATE) + ${(n - 1) * 7} AND ${DV} < TRUNC(SYSDATE) + ${n * 7}`; titulo = `Desembolso previsto na semana ${n}`; }
    else if (tipo === 'mes') {
      if (!/^\d{4}-\d{2}$/.test(chave)) throw Object.assign(new Error('mes invalido'), { statusCode: 400 });
      const rows = await megaQuery(`
        SELECT * FROM (
          SELECT TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM-DD') AS DT, B.MOV_RE_VALOR AS VALOR, T.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN,
                 T.MOV_ST_DOCUMENTO AS DOC, T.MOV_ST_PARCELA AS PARC, T.FIL_IN_CODIGO AS FIL,
                 TO_CHAR(NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO),'YYYY-MM-DD') AS VENCTO,
                 TRUNC(B.MOV_DT_DATADOCTO) - MEGA.CCS_F_GFIN_DIA_UTIL(NVL(T.MOV_DT_PRORROGADO,T.MOV_DT_VENCTO)) AS ATRASO, SUBSTR(NVL(B.MOV_ST_COMPLHIST,''),1,50) AS HIST
            FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T, MEGA.GLO_AGENTES G
           WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
             AND G.AGN_IN_CODIGO (+) = T.AGN_IN_CODIGO
             AND TO_CHAR(B.MOV_DT_DATADOCTO,'YYYY-MM') = '${chave}'
           ORDER BY B.MOV_DT_DATADOCTO DESC, B.MOV_RE_VALOR DESC
        ) WHERE ROWNUM <= 3000`);
      return { titulo: `Pagamentos realizados em ${chave.split('-').reverse().join('/')}`, tipo: 'pagamentos', total: rows.reduce((x, r) => x + num(r.VALOR), 0), qt: rows.length,
        linhas: rows.map(r => ({ data: r.DT, valor: num(r.VALOR), agn_id: num(r.AGN), fornecedor: r.FORN || `Fornecedor ${r.AGN}`, documento: r.DOC, parcela: r.PARC, fil_id: num(r.FIL), vencto: r.VENCTO, atraso: num(r.ATRASO), hist: r.HIST || '' })) };
    }
    else if (tipo === 'recebimento7' || tipo === 'recebimento30') {
      const dias = tipo === 'recebimento7' ? 7 : 30;
      const rows = await megaQuery(`
        SELECT * FROM (
          SELECT C.AGN_IN_CODIGO AS AGN, NVL(G.AGN_ST_NOME, G.AGN_ST_FANTASIA) AS CLI, C.MOV_ST_DOCUMENTO AS DOC, C.MOV_ST_PARCELA AS PARC, C.FIL_IN_CODIGO AS FIL,
                 TO_CHAR(C.MOV_DT_PRORROGADO,'YYYY-MM-DD') AS VENCTO, C.SALDO_EM_ABERTO AS SALDO, C.TPD_ST_CODIGO AS TPD
            FROM MEGA.FIN_VW_CONTASRECEBER C, MEGA.GLO_AGENTES G,
                 (SELECT AGN_IN_CODIGO, CH_INTERNO, CH_GRUPO_ISENTO FROM MEGA.CCS_TB_GFIN_CARTEIRA_SNAP
                   WHERE SNAP_DT = (SELECT MAX(SNAP_DT) FROM MEGA.CCS_TB_GFIN_CARTEIRA_SNAP)) X
           WHERE X.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO AND G.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO
             AND C.SALDO_EM_ABERTO > 0 AND C.TPD_ST_CODIGO NOT IN ('PDV')
             AND NVL(X.CH_INTERNO,'N') = 'N' AND NVL(X.CH_GRUPO_ISENTO,'N') = 'N'
             AND C.MOV_DT_PRORROGADO >= TRUNC(SYSDATE) AND C.MOV_DT_PRORROGADO < TRUNC(SYSDATE) + ${dias}
           ORDER BY C.MOV_DT_PRORROGADO, C.SALDO_EM_ABERTO DESC
        ) WHERE ROWNUM <= 3000`);
      return { titulo: `Recebimento previsto em ${dias} dias (clientes externos)`, tipo: 'recebimento', total: rows.reduce((x, r) => x + num(r.SALDO), 0), qt: rows.length,
        linhas: rows.map(r => ({ agn_id: num(r.AGN), cliente: r.CLI || `Cliente ${r.AGN}`, documento: r.DOC, parcela: r.PARC, fil_id: num(r.FIL), vencto: r.VENCTO, saldo: num(r.SALDO), tipo: r.TPD })) };
    }
    else throw Object.assign(new Error('tipo invalido'), { statusCode: 400 });

    const rows = await megaQuery(`
      SELECT * FROM (
        SELECT C.MOV_IN_NUMLANCTO AS LANCTO, C.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, C.MOV_ST_DOCUMENTO AS DOC, C.MOV_ST_PARCELA AS PARC, C.TPD_ST_CODIGO AS TPD,
               C.FIL_IN_CODIGO AS FIL, TO_CHAR(C.MOV_DT_VENCTO,'YYYY-MM-DD') AS VENCTO, TO_CHAR(NVL(C.MOV_DT_PRORROGADO,C.MOV_DT_VENCTO),'YYYY-MM-DD') AS PRORROGADO,
               C.MOV_RE_VALOR AS VALOR, C.SALDO_EM_ABERTO AS SALDO, TRUNC(SYSDATE) - ${DV} AS DIAS, NVL(C.MOV_BO_TITRECONHECIDO,'N') AS REC,
               SUBSTR(NVL(C.MOV_ST_COMPLHIST,''),1,50) AS HIST, SC.CLASSE, SC.SCORE
          FROM MEGA.FIN_VW_CONTASPAGAR C, MEGA.GLO_AGENTES G, MEGA.CCS_TB_GFIN_FORN_SCORE SC
         WHERE ${where}
           AND G.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO AND SC.AGN_IN_CODIGO (+) = C.AGN_IN_CODIGO
         ORDER BY C.SALDO_EM_ABERTO DESC
      ) WHERE ROWNUM <= 3000`);
    return { titulo, tipo: 'titulos', total: rows.reduce((x, r) => x + num(r.SALDO), 0), qt: rows.length,
      linhas: rows.map(r => ({ lancto: num(r.LANCTO), agn_id: num(r.AGN), fornecedor: r.FORN || `Fornecedor ${r.AGN}`, documento: r.DOC, parcela: r.PARC, tipo: r.TPD, fil_id: num(r.FIL),
        vencto: r.VENCTO, prorrogado: r.PRORROGADO, valor: num(r.VALOR), saldo: num(r.SALDO), dias_atraso: num(r.DIAS), reconhecido: r.REC === 'S', hist: r.HIST || '', classe: r.CLASSE || null, score: r.SCORE != null ? num(r.SCORE) : null })) };
  });

  // [04/12/2026] Fornecedor aleatorio para o exemplo da tela de Ajuda: terceiro, com saldo, compras e pagamentos
  app.get('/pagamentos/exemplo', guard, async () => {
    const rows = await megaQuery(`
      SELECT * FROM (
        SELECT SC.AGN_IN_CODIGO AS AGN, ${NOME} AS FORN, SC.SCORE, SC.CLASSE,
               SC.C_DEPENDENCIA, SC.C_EXPOSICAO, SC.C_COMPORTAMENTO, SC.C_CONDICOES, SC.C_CADASTRO,
               SC.VL_PAGO_12M, SC.QT_PAG_12M, SC.ATRASO_MEDIO_12M, SC.PCT_PRAZO_12M, SC.SHARE_12M,
               SC.VL_COMPRAS_12M, SC.MEDIA_ALT, SC.SHARE_COMPRAS, SC.VL_JUROS_12M, SC.VL_DESC_12M, SC.PRAZO_NEG_MEDIO,
               SC.CH_STATUS_CGC, TO_CHAR(SC.DT_ULT_ATU_CAD,'YYYY-MM-DD') AS DT_ATU, SC.PCT_NR,
               S.SALDO_TOTAL, S.SALDO_VENCIDO, S.SALDO_NR
          FROM MEGA.CCS_TB_GFIN_FORN_SCORE SC, MEGA.CCS_TB_GFIN_FORN_SNAP S, MEGA.GLO_AGENTES G
         WHERE S.AGN_IN_CODIGO = SC.AGN_IN_CODIGO AND S.SNAP_DT = (SELECT MAX(SNAP_DT) FROM MEGA.CCS_TB_GFIN_FORN_SNAP)
           AND G.AGN_IN_CODIGO (+) = SC.AGN_IN_CODIGO
           AND S.CH_GRUPO = 'N' AND S.SALDO_TOTAL > 50000 AND SC.VL_COMPRAS_12M > 0 AND SC.QT_PAG_12M >= 5
         ORDER BY DBMS_RANDOM.VALUE
      ) WHERE ROWNUM = 1`);
    if (!rows.length) return { disponivel: false };
    const r = rows[0];
    const par = await megaQuery(`SELECT PARAM_ST_CHAVE, PARAM_RE_VALOR FROM MEGA.CCS_TB_GFIN_FORN_PARAM`);
    const parametros = {}; for (const p of par) parametros[p.PARAM_ST_CHAVE] = Number(p.PARAM_RE_VALOR);
    return {
      disponivel: true,
      fornecedor: { agn_id: num(r.AGN), nome: r.FORN || `Fornecedor ${r.AGN}`, score: num(r.SCORE), classe: r.CLASSE,
        componentes: { dependencia: num(r.C_DEPENDENCIA), exposicao: num(r.C_EXPOSICAO), comportamento: num(r.C_COMPORTAMENTO), condicoes: num(r.C_CONDICOES), cadastro: num(r.C_CADASTRO) } },
      dados: {
        saldo_total: num(r.SALDO_TOTAL), saldo_vencido: num(r.SALDO_VENCIDO), saldo_nr: num(r.SALDO_NR),
        pago_12m: num(r.VL_PAGO_12M), qt_pag_12m: num(r.QT_PAG_12M), atraso_medio: num(r.ATRASO_MEDIO_12M), pct_prazo: num(r.PCT_PRAZO_12M), share_pag: num(r.SHARE_12M),
        compras_12m: num(r.VL_COMPRAS_12M), media_alt: r.MEDIA_ALT != null ? num(r.MEDIA_ALT) : null, share_compras: num(r.SHARE_COMPRAS),
        juros_12m: num(r.VL_JUROS_12M), desc_12m: num(r.VL_DESC_12M), prazo_neg: r.PRAZO_NEG_MEDIO != null ? num(r.PRAZO_NEG_MEDIO) : null,
        status_cgc: r.CH_STATUS_CGC || '', dt_ult_atu_cad: r.DT_ATU || null, pct_nr: num(r.PCT_NR)
      },
      parametros
    };
  });

  // Parametros --------------------------------------------------------------
  app.get('/pagamentos/parametros', { preHandler: [app.authenticate, adminOnly] }, async () => {
    const rows = await megaQuery(`SELECT PARAM_ST_CHAVE, PARAM_RE_VALOR, PARAM_ST_DESCRICAO FROM MEGA.CCS_TB_GFIN_FORN_PARAM ORDER BY PARAM_ST_CHAVE`);
    return rows.map(r => ({ chave: r.PARAM_ST_CHAVE, valor: Number(r.PARAM_RE_VALOR), descricao: r.PARAM_ST_DESCRICAO || '' }));
  });
  app.put('/pagamentos/parametros', {
    preHandler: [app.authenticate, adminOnly],
    schema: { body: { type: 'object', required: ['parametros'], properties: { parametros: { type: 'array', items: {
      type: 'object', required: ['chave', 'valor'], properties: { chave: { type: 'string' }, valor: { type: 'number' } } } } } } }
  }, async (req) => {
    const cat = await megaQuery(`SELECT PARAM_ST_CHAVE FROM MEGA.CCS_TB_GFIN_FORN_PARAM`);
    const validas = new Set(cat.map(r => r.PARAM_ST_CHAVE));
    const ups = req.body.parametros.filter(p => validas.has(p.chave))
      .map(p => `  UPDATE MEGA.CCS_TB_GFIN_FORN_PARAM SET PARAM_RE_VALOR = ${Number(p.valor)} WHERE PARAM_ST_CHAVE = '${String(p.chave).replace(/'/g, "''")}';`);
    if (ups.length) await megaExec(`BEGIN\n${ups.join('\n')}\n  MEGA.CCS_P_GFIN_FORN_CALC;\n  COMMIT;\nEND;`);
    return { ok: true, atualizados: ups.length };
  });
}
