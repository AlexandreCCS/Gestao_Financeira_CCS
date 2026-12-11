// [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Relatórios > FINANCEIRO ANALÍTICO (Quality).
//
// Reproduz no Gestor o relatório "Financeiro Analítico" do Mega (o do print de 04/12: bloco
// "FORNECEDORES PAGOS COM ACRÉSCIMOS"), com os mesmos filtros da tela do Mega, cujos parâmetros
// ficam gravados em MEGA.FIN_FINANCANALITICOPARAM (a execução do print é o FAP_IN_SEQUENCIAL 298:
// org 200, origem P, data base 03/12/26, emissão 01/01-30/12/26, prorrogado 01/01/26-30/12/27,
// baixa 01/09-30/11/26, saldo TODOS, previsão S, pagamento suspenso N, sem filtro de fornecedor).
//
// ONDE FICA O ACRÉSCIMO (apurado em agenda_30_11_a_06_12/mm49h_04..09):
//   NÃO está em FIN_CONTASPAGAR.CPA_RE_VRMORAEFET / CPA_RE_VRMULTAEFET — na Quality esses campos são
//   zero em toda a base. O juros/multa efetivamente pago é um MOVIMENTO próprio, TREF_ST_CODIGO='JUROS'
//   (com o par 'BXJUROS' de mesmo valor), ligado ao título por FIN_REFERENCIAFIN.
//   Conferido contra o relatório do Mega: 6 dos 8 fornecedores batem ao centavo.
//
// FILTRO QUE MUDA TUDO: MOV_CH_ORIGEM = 'P'. Sem ele entram 927 lançamentos de juros (R$ 164 mil,
//   312 agentes) em vez dos 254 do contas a pagar — o relatório do Mega é por origem.
//
// Somente leitura: nenhuma rota aqui grava no Mega.
import { megaQuery } from '../soap/mega.js';

const MOD = 'FIN_ANALITICO';
const temModulo = (u, cod) => u?.perm === 'A' || (u?.modulos || []).some(m => m.codigo === cod);
const num = v => Number(v || 0);

// saneamento: datas só no formato ISO, inteiros só dígitos, texto sem aspas
const dataOk = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
const intOk  = v => (/^\d{1,10}$/.test(String(v ?? '')) ? Number(v) : null);
const txtOk  = (v, n = 30) => String(v ?? '').replace(/'/g, "''").slice(0, n);

export default async function financeiroAnaliticoRoutes(app) {
  const guard = { preHandler: [app.authenticate] };
  const semModulo = reply => reply.code(403).send({
    error: 'sem_modulo', message: 'Seu usuario nao tem o modulo Financeiro Analitico.',
  });

  // filiais disponíveis, para o seletor
  app.get('/financeiro-analitico/filiais', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return semModulo(reply);
    // nao existe MEGA.GLO_FILIAL nesta base: a filial e um agente (AGN_TAB_IN_CODIGO 53).
    // Listamos as que de fato tem movimento financeiro nos ultimos 24 meses.
    const rows = await megaQuery(`
      SELECT M.FIL_IN_CODIGO AS FIL,
             SUBSTR(NVL(A.AGN_ST_FANTASIA, A.AGN_ST_NOME), 1, 60) AS NOME,
             COUNT(*) AS QTD
        FROM MEGA.FIN_MOVIMENTO M, MEGA.GLO_AGENTES A
       WHERE M.MOV_DT_DATADOCTO >= ADD_MONTHS(TRUNC(SYSDATE), -24)
         AND A.AGN_TAB_IN_CODIGO (+) = 53 AND A.AGN_PAD_IN_CODIGO (+) = 1
         AND A.AGN_IN_CODIGO (+) = M.FIL_IN_CODIGO
       GROUP BY M.FIL_IN_CODIGO, SUBSTR(NVL(A.AGN_ST_FANTASIA, A.AGN_ST_NOME), 1, 60)
       ORDER BY M.FIL_IN_CODIGO`);
    return { filiais: rows.map(r => ({ fil: num(r.FIL), nome: r.NOME || `Filial ${r.FIL}`, qtd: num(r.QTD) })) };
  });

  // tipos de documento presentes no contas a pagar/receber, para o seletor
  app.get('/financeiro-analitico/tipos-doc', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return semModulo(reply);
    const origem = req.query?.origem === 'R' ? 'R' : 'P';
    const rows = await megaQuery(`
      SELECT DISTINCT M.TPD_ST_CODIGO AS TPD, SUBSTR(D.TPD_ST_DESCRICAO, 1, 60) AS DESCRICAO
        FROM MEGA.FIN_MOVIMENTO M, MEGA.FIN_TIPO_DOCUMENTO D
       WHERE M.MOV_CH_ORIGEM = '${origem}'
         AND M.MOV_DT_DATADOCTO >= ADD_MONTHS(TRUNC(SYSDATE), -24)
         AND D.TPD_ST_CODIGO (+) = M.TPD_ST_CODIGO
       ORDER BY 1`);
    return { tipos: rows.map(r => ({ tpd: r.TPD, descricao: r.DESCRICAO || r.TPD })) };
  });

  // busca de agente (fornecedor/cliente) pelo nome ou código
  app.get('/financeiro-analitico/agentes', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return semModulo(reply);
    const q = txtOk(req.query?.q, 60).toUpperCase().trim();
    if (q.length < 2) return { agentes: [] };
    const rows = await megaQuery(`
      SELECT A.AGN_IN_CODIGO AS AGN, NVL(A.AGN_ST_NOME, A.AGN_ST_FANTASIA) AS NOME, A.AGN_ST_CGC AS CNPJ
        FROM MEGA.GLO_AGENTES A
       WHERE A.AGN_TAB_IN_CODIGO = 53 AND A.AGN_PAD_IN_CODIGO = 1
         AND (UPPER(A.AGN_ST_NOME) LIKE '%${q}%' OR UPPER(A.AGN_ST_FANTASIA) LIKE '%${q}%'
              ${/^\d+$/.test(q) ? `OR A.AGN_IN_CODIGO = ${q}` : ''})
       ORDER BY A.AGN_ST_NOME
       FETCH FIRST 40 ROWS ONLY`);
    return { agentes: rows.map(r => ({ agn: num(r.AGN), nome: r.NOME || '', cnpj: r.CNPJ || '' })) };
  });

  // o relatório
  app.get('/financeiro-analitico', guard, async (req, reply) => {
    if (!temModulo(req.user, MOD)) return semModulo(reply);
    const q = req.query || {};

    const fil    = intOk(q.fil);
    if (!fil) return reply.code(400).send({ error: 'fil_obrigatoria', message: 'Escolha a filial.' });
    const origem = q.origem === 'R' ? 'R' : 'P';
    const saldo  = ['TODOS', 'ABERTO', 'QUITADO'].includes(q.saldo) ? q.saldo : 'TODOS';
    const previsao = q.previsao === 'N' ? 'N' : 'S';
    const soAcresc = String(q.soAcrescimo ?? 'S') !== 'N';
    const agn = intOk(q.agn);
    const tpd = q.tpd ? txtOk(q.tpd, 10).toUpperCase() : null;
    const doc = q.doc ? txtOk(q.doc, 30).toUpperCase() : null;

    const per = (p) => ({ de: dataOk(q[`${p}De`]), ate: dataOk(q[`${p}Ate`]) });
    const emissao = per('emissao'), prorrog = per('prorrog'), entrada = per('entrada'), baixa = per('baixa');

    // o acréscimo é um movimento TREF='JUROS' amarrado ao título por FIN_REFERENCIAFIN;
    // a baixa é o TREF='BXCPA' (pagar) / 'BXCRE' (receber) do mesmo título.
    const trefBaixa = origem === 'P' ? 'BXCPA' : 'BXCRE';
    const ge = (c, v) => (v ? `   AND ${c} >= DATE '${v}'\n` : '');
    const le = (c, v) => (v ? `   AND ${c} <= DATE '${v}'\n` : '');

    const sql = `
WITH ACR AS (
  SELECT R.REF_MOV_SEQ_IN_CODIGO AS SEQ, R.REF_MOV_IN_NUMLANCTO AS LANC,
         SUM(J.MOV_RE_VALOR) AS ACRESC, MAX(J.MOV_DT_DATADOCTO) AS DT_ACR
    FROM MEGA.FIN_MOVIMENTO J
    JOIN MEGA.FIN_REFERENCIAFIN R
      ON R.ORG_IN_CODIGO = J.ORG_IN_CODIGO AND R.MOV_SEQ_IN_CODIGO = J.MOV_SEQ_IN_CODIGO
     AND R.MOV_IN_NUMLANCTO = J.MOV_IN_NUMLANCTO AND R.REF_ST_TIPO = J.TREF_ST_CODIGO
   WHERE J.TREF_ST_CODIGO = 'JUROS' AND J.FIL_IN_CODIGO = ${fil}
   GROUP BY R.REF_MOV_SEQ_IN_CODIGO, R.REF_MOV_IN_NUMLANCTO
), BXA AS (
  SELECT R.REF_MOV_SEQ_IN_CODIGO AS SEQ, R.REF_MOV_IN_NUMLANCTO AS LANC,
         SUM(B.MOV_RE_VALOR) AS PAGO, MAX(B.MOV_DT_DATADOCTO) AS DT_BAIXA
    FROM MEGA.FIN_MOVIMENTO B
    JOIN MEGA.FIN_REFERENCIAFIN R
      ON R.ORG_IN_CODIGO = B.ORG_IN_CODIGO AND R.MOV_SEQ_IN_CODIGO = B.MOV_SEQ_IN_CODIGO
     AND R.MOV_IN_NUMLANCTO = B.MOV_IN_NUMLANCTO AND R.REF_ST_TIPO = B.TREF_ST_CODIGO
   WHERE B.TREF_ST_CODIGO = '${trefBaixa}' AND B.FIL_IN_CODIGO = ${fil}
   GROUP BY R.REF_MOV_SEQ_IN_CODIGO, R.REF_MOV_IN_NUMLANCTO
), FRM AS (
  -- [11/12/2026 macmini] FORMA DE PAGAMENTO: tipo de documento do movimento da conta financeira que pagou.
  -- Cadeia medida no OCPDB493: titulo <-(${trefBaixa}) baixa (TPD DEBITO) -(BXFIN${origem === 'P' ? 'CPA' : 'CRE'})-> mov. da conta (PGTOM, CHP,
  -- DINCP, DOCTEDP... no pagar; COB, DEPR, PIX, CARCRED... no receber). Titulo com mais de uma baixa lista as formas distintas.
  SELECT X.SEQ, X.LANC, LISTAGG(X.TPD, ',') WITHIN GROUP (ORDER BY X.TPD) AS FORMAS
    FROM (SELECT DISTINCT R.REF_MOV_SEQ_IN_CODIGO AS SEQ, R.REF_MOV_IN_NUMLANCTO AS LANC, C.TPD_ST_CODIGO AS TPD
            FROM MEGA.FIN_MOVIMENTO B
            JOIN MEGA.FIN_REFERENCIAFIN R
              ON R.ORG_IN_CODIGO = B.ORG_IN_CODIGO AND R.MOV_SEQ_IN_CODIGO = B.MOV_SEQ_IN_CODIGO
             AND R.MOV_IN_NUMLANCTO = B.MOV_IN_NUMLANCTO AND R.REF_ST_TIPO = B.TREF_ST_CODIGO
            JOIN MEGA.FIN_REFERENCIAFIN R2
              ON R2.ORG_IN_CODIGO = B.ORG_IN_CODIGO AND R2.MOV_SEQ_IN_CODIGO = B.MOV_SEQ_IN_CODIGO
             AND R2.MOV_IN_NUMLANCTO = B.MOV_IN_NUMLANCTO AND R2.REF_ST_TIPO = 'BXFIN${origem === 'P' ? 'CPA' : 'CRE'}'
            JOIN MEGA.FIN_MOVIMENTO C
              ON C.MOV_SEQ_IN_CODIGO = R2.REF_MOV_SEQ_IN_CODIGO AND C.MOV_IN_NUMLANCTO = R2.REF_MOV_IN_NUMLANCTO
           WHERE B.TREF_ST_CODIGO = '${trefBaixa}' AND B.FIL_IN_CODIGO = ${fil} AND C.TPD_ST_CODIGO IS NOT NULL) X
   GROUP BY X.SEQ, X.LANC
)
SELECT T.AGN_IN_CODIGO                              AS AGN,
       NVL(AG.AGN_ST_NOME, AG.AGN_ST_FANTASIA)      AS AGENTE,
       TO_CHAR(T.MOV_DT_DATADOCTO , 'YYYY-MM-DD')   AS EMISSAO,
       TO_CHAR(T.MOV_DT_PRORROGADO, 'YYYY-MM-DD')   AS PRORROGADO,
       TO_CHAR(T.MOV_DT_ENTRADA   , 'YYYY-MM-DD')   AS ENTRADA,
       TO_CHAR(T.MOV_DT_VENCTO    , 'YYYY-MM-DD')   AS VENCIMENTO,
       TO_CHAR(BXA.DT_BAIXA       , 'YYYY-MM-DD')   AS DT_BAIXA,
       T.TPD_ST_CODIGO                              AS TPD,
       T.MOV_ST_DOCUMENTO                           AS DOCTO,
       T.MOV_ST_PARCELA                             AS PARCELA,
       T.MOV_RE_VALOR                               AS VALOR,
       NVL(ACR.ACRESC, 0)                           AS ACRESCIMOS,
       NVL(BXA.PAGO, 0)                             AS PAGO,
       NVL(T.MOV_BO_SALDOZERADO, 'N')               AS QUITADO,
       NVL(T.MOV_BO_PREVISAO, 'N')                  AS PREVISAO,
       FRM.FORMAS                                   AS FORMAS,
       -- [11/12/2026 macmini] MODALIDADE (Quality: "oficial, com registro no SEFAZ, ou PRO (recibo)"): sigla da nota de entrada
       -- que gerou o titulo (sql/69, MEGA.CCS_F_GFIN_DOCFISCAL). NULL = PRO. So contas a pagar.
       ${origem === 'P' ? `MEGA.CCS_F_GFIN_DOCFISCAL(T.ORG_TAB_IN_CODIGO, T.ORG_PAD_IN_CODIGO, T.ORG_IN_CODIGO, T.ORG_TAU_ST_CODIGO,
                                  T.MOV_TAB_IN_CODIGO, T.MOV_SEQ_IN_CODIGO, T.MOV_IN_NUMLANCTO)` : 'NULL'} AS DOCF
  FROM MEGA.FIN_MOVIMENTO T
  ${soAcresc ? 'JOIN' : 'LEFT JOIN'} ACR ON ACR.SEQ = T.MOV_SEQ_IN_CODIGO AND ACR.LANC = T.MOV_IN_NUMLANCTO
  LEFT JOIN BXA ON BXA.SEQ = T.MOV_SEQ_IN_CODIGO AND BXA.LANC = T.MOV_IN_NUMLANCTO
  LEFT JOIN FRM ON FRM.SEQ = T.MOV_SEQ_IN_CODIGO AND FRM.LANC = T.MOV_IN_NUMLANCTO
  LEFT JOIN MEGA.GLO_AGENTES AG
    ON AG.AGN_TAB_IN_CODIGO = T.AGN_TAB_IN_CODIGO AND AG.AGN_PAD_IN_CODIGO = T.AGN_PAD_IN_CODIGO
   AND AG.AGN_IN_CODIGO = T.AGN_IN_CODIGO
 WHERE T.FIL_IN_CODIGO = ${fil}
   AND T.MOV_CH_ORIGEM = '${origem}'
${ge('T.MOV_DT_DATADOCTO', emissao.de)}${le('T.MOV_DT_DATADOCTO', emissao.ate)}` +
`${ge('T.MOV_DT_PRORROGADO', prorrog.de)}${le('T.MOV_DT_PRORROGADO', prorrog.ate)}` +
`${ge('T.MOV_DT_ENTRADA', entrada.de)}${le('T.MOV_DT_ENTRADA', entrada.ate)}` +
`${ge('BXA.DT_BAIXA', baixa.de)}${le('BXA.DT_BAIXA', baixa.ate)}` +
`${saldo === 'ABERTO'  ? "   AND NVL(T.MOV_BO_SALDOZERADO,'N') <> 'S'\n" : ''}` +
`${saldo === 'QUITADO' ? "   AND T.MOV_BO_SALDOZERADO = 'S'\n" : ''}` +
`${previsao === 'N'    ? "   AND NVL(T.MOV_BO_PREVISAO,'N') <> 'S'\n" : ''}` +
`${agn ? `   AND T.AGN_IN_CODIGO = ${agn}\n` : ''}` +
`${tpd ? `   AND T.TPD_ST_CODIGO = '${tpd}'\n` : ''}` +
`${doc ? `   AND UPPER(T.MOV_ST_DOCUMENTO) LIKE '%${doc}%'\n` : ''}` +
` ORDER BY AGENTE, T.MOV_ST_DOCUMENTO, T.MOV_ST_PARCELA
 FETCH FIRST 5000 ROWS ONLY`;

    const rows = await megaQuery(sql);
    // [11/12/2026] descricao das formas de pagamento presentes no resultado (FIN_TIPO_DOCUMENTO)
    const codForma = [...new Set(rows.flatMap(r => String(r.FORMAS || '').split(',').filter(Boolean)))]
      .filter(c => /^[A-Za-z0-9_-]{1,20}$/.test(c));
    const descForma = {};
    if (codForma.length) {
      const ds = await megaQuery(`SELECT TPD_ST_CODIGO AS C, SUBSTR(TPD_ST_DESCRICAO, 1, 60) AS D FROM MEGA.FIN_TIPO_DOCUMENTO
                                   WHERE TPD_ST_CODIGO IN (${codForma.map(c => `'${c}'`).join(',')})`);
      for (const d of ds) descForma[d.C] = d.D || d.C;
    }
    const formasDe = r => String(r.FORMAS || '').split(',').filter(Boolean);
    const titulos = rows.map(r => ({
      agn: num(r.AGN), agente: r.AGENTE || `Agente ${num(r.AGN)}`,
      emissao: r.EMISSAO || null, prorrogado: r.PRORROGADO || null,
      entrada: r.ENTRADA || null, vencimento: r.VENCIMENTO || null, dtBaixa: r.DT_BAIXA || null,
      tpd: r.TPD || '', docto: r.DOCTO || '', parcela: r.PARCELA || '',
      valor: num(r.VALOR), acrescimos: num(r.ACRESCIMOS), pago: num(r.PAGO),
      quitado: r.QUITADO === 'S', previsao: r.PREVISAO === 'S',
      formas: formasDe(r),
      forma: formasDe(r).map(c => descForma[c] || c).join(' + '),
      docFiscal: r.DOCF || null,
      modalidade: origem === 'P' ? (r.DOCF ? 'Oficial' : 'PRO') : null,
    }));

    // resumo por agente (o bloco "FORNECEDORES PAGOS COM ACRÉSCIMOS" do relatório do Mega)
    const mapa = new Map();
    for (const t of titulos) {
      const a = mapa.get(t.agn) || { agn: t.agn, agente: t.agente, titulos: 0, valor: 0, acrescimos: 0 };
      a.titulos += 1; a.valor += t.valor; a.acrescimos += t.acrescimos;
      mapa.set(t.agn, a);
    }
    const porAgente = [...mapa.values()]
      .map(a => ({ ...a, total: a.valor + a.acrescimos, perc: a.valor ? (a.acrescimos / a.valor) * 100 : 0 }))
      .sort((x, y) => y.acrescimos - x.acrescimos);

    const valor = titulos.reduce((s, t) => s + t.valor, 0);
    const acrescimos = titulos.reduce((s, t) => s + t.acrescimos, 0);

    return {
      titulos, porAgente,
      formas: codForma.map(c => ({ codigo: c, descricao: descForma[c] || c })).sort((a, b) => a.descricao.localeCompare(b.descricao, 'pt-BR')),
      totais: {
        titulos: titulos.length, agentes: porAgente.length,
        valor, acrescimos, total: valor + acrescimos,
        perc: valor ? (acrescimos / valor) * 100 : 0,
      },
      limite: titulos.length >= 5000,
    };
  });
}
