// [23/09/2026 - Alexandre Carvalho] BI FECHAMENTO (GRUPO) - a primeira tela: FATURAMENTO.
//
// Vem do briefing "BI Fechamento.xlsx". A descoberta que sustenta o modelo: "NF" e "PRO" nao sao tipo
// de documento, sao PARES DE FILIAIS - a filial com CNPJ real emite nota, a espelho (CNPJ fake, o proprio
// numero) e a operacao PRO. O cadastro do par esta em MEGA.CCS_TB_GFIN_BI_EMPRESA.
// [23/09/2026] REGRA DO ALEXANDRE: o termo e sempre PRO - nunca escrever "sem nota".
//
// Regras fechadas com o Alexandre em 23/09:
//   - faturamento = nota cuja ACAO gera contas a receber (ACAO_BO_CREC='S'), saida, nao cancelada;
//   - total do GRUPO e LIQUIDO (sem venda entre empresas do grupo), com o intragrupo mostrado a parte;
//   - JR, Procolor e NLS vendem 100% para dentro: saem do total e viram bloco "empresas internas";
//   - periodo padrao = mes anterior fechado;
//   - linha de produto usa a NOMENCLATURA DO MEGA (prefixo do nome do grupo: HOM, HOB, ESC, RQL...).
//
// Motor no banco: MEGA.CCS_F_GFIN_BI_FAT e MEGA.CCS_F_GFIN_BI_LINHA (pipelined, padrao da casa).
import { megaQuery } from '../soap/mega.js';

const dataOk = s => /^\d{4}-\d{2}-\d{2}$/.test(s);
const num = v => Number(v || 0);
const fmtBRL = v => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtNum = v => Number(v || 0).toLocaleString('pt-BR');
// mes anterior fechado
function periodoPadrao() {
  const h = new Date();
  const ini = new Date(h.getFullYear(), h.getMonth() - 1, 1);
  const fim = new Date(h.getFullYear(), h.getMonth(), 0);
  const iso = d => d.toISOString().slice(0, 10);
  return { ini: iso(ini), fim: iso(fim) };
}
function lerPeriodo(req) {
  const p = periodoPadrao();
  const ini = dataOk(String(req.query.ini || '')) ? req.query.ini : p.ini;
  const fim = dataOk(String(req.query.fim || '')) ? req.query.fim : p.fim;
  if (fim < ini) { const e = new Error('Periodo invertido: a data final e anterior a inicial.'); e.statusCode = 400; throw e; }
  return { ini, fim };
}
const SEGMENTOS = ['IND', 'VAR', 'CD', 'DIST', 'SERV'];

export default async function biFechamentoRoutes(app) {

  // GET /bi/faturamento?ini=&fim=&segmento=  -> uma linha por empresa (par NF+PRO consolidado)
  app.get('/bi/faturamento', { preHandler: [app.authenticate] }, async (req) => {
    const { ini, fim } = lerPeriodo(req);
    const seg = SEGMENTOS.includes(String(req.query.segmento)) ? `'${req.query.segmento}'` : 'NULL';
    const linhas = await megaQuery(`
      SELECT SIGLA, NOME, SEGMENTO, NO_TOTAL, FILIAIS_NF, FILIAIS_PRO,
             VL_TOTAL, VL_NF, VL_PRO, VL_INTRA, VL_LIQUIDO, QT_NOTAS, VL_ANT_TOTAL, VL_ANT_LIQ
        FROM TABLE(MEGA.CCS_F_GFIN_BI_FAT(TO_DATE('${ini}','YYYY-MM-DD'), TO_DATE('${fim}','YYYY-MM-DD'), ${seg}))`);

    const emp = linhas.map(r => ({
      sigla: r.SIGLA, nome: r.NOME, segmento: r.SEGMENTO, noTotal: r.NO_TOTAL === 'S',
      filiaisNf: (r.FILIAIS_NF || '').trim(), filiaisPro: (r.FILIAIS_PRO || '').trim(),
      total: num(r.VL_TOTAL), nf: num(r.VL_NF), pro: num(r.VL_PRO),
      intra: num(r.VL_INTRA), liquido: num(r.VL_LIQUIDO), notas: num(r.QT_NOTAS),
      anterior: num(r.VL_ANT_TOTAL), anteriorLiq: num(r.VL_ANT_LIQ),
    }));
    const soma = (arr, c) => arr.reduce((s, x) => s + x[c], 0);
    const doGrupo = emp.filter(e => e.noTotal);
    const internas = emp.filter(e => !e.noTotal);
    const t = {
      total: soma(doGrupo, 'total'), nf: soma(doGrupo, 'nf'), pro: soma(doGrupo, 'pro'),
      intra: soma(doGrupo, 'intra'), liquido: soma(doGrupo, 'liquido'),
      notas: soma(doGrupo, 'notas'), anterior: soma(doGrupo, 'anterior'), anteriorLiq: soma(doGrupo, 'anteriorLiq'),
    };
    t.variacao = t.anterior > 0 ? (t.total / t.anterior - 1) : null;
    t.variacaoLiq = t.anteriorLiq > 0 ? (t.liquido / t.anteriorLiq - 1) : null;
    t.percPro = t.total > 0 ? t.pro / t.total : 0;
    return {
      filtro: { ini, fim, segmento: req.query.segmento || null, padrao: periodoPadrao() },
      grupo: t,
      empresas: doGrupo,
      internas: { linhas: internas, total: soma(internas, 'total'), intra: soma(internas, 'intra') },
    };
  });

  // GET /bi/faturamento/linha?ini=&fim=&linha=&segmento=  -> por linha de produto; com "linha", desce nos grupos
  app.get('/bi/faturamento/linha', { preHandler: [app.authenticate] }, async (req) => {
    const { ini, fim } = lerPeriodo(req);
    const seg = SEGMENTOS.includes(String(req.query.segmento)) ? `'${req.query.segmento}'` : 'NULL';
    const linha = req.query.linha ? `'${String(req.query.linha).replace(/'/g, "''").slice(0, 60)}'` : 'NULL';
    const rows = await megaQuery(`
      SELECT LINHA, DETALHE, VL_TOTAL, VL_NF, VL_PRO, QTDE, VL_ANT, GRUPOS
        FROM TABLE(MEGA.CCS_F_GFIN_BI_LINHA(TO_DATE('${ini}','YYYY-MM-DD'), TO_DATE('${fim}','YYYY-MM-DD'), ${linha}, ${seg}))`);
    return {
      filtro: { ini, fim, linha: req.query.linha || null, segmento: req.query.segmento || null },
      linhas: rows.map(r => ({
        linha: r.LINHA, detalhe: r.DETALHE || null,
        total: num(r.VL_TOTAL), nf: num(r.VL_NF), pro: num(r.VL_PRO),
        qtde: num(r.QTDE), anterior: num(r.VL_ANT), grupos: num(r.GRUPOS),
      })),
    };
  });

  // GET /bi/empresas -> o cadastro (para a tela de parametros e para explicar o par NF/PRO)

  // =========================================================================================================
  // [29/12/2026 macbook] FATURAMENTO DIARIO (devolutiva da Quality de 15/12, topico 4): "faturamento diario (totalizado e as
  // notas) e as cargas que sairam, com frete, impostos gerados e despesas". Duas visoes: DETALHADO (nota a nota) e POR CARGA (romaneio).
  // Fontes medidas em 29/12:
  //   notas  = VEN_NOTAFISCAL com acao que gera contas a receber (GLO_ACAO.ACAO_BO_CREC='S'), situacao <> C (mesma regra do BI Fechamento);
  //            impostos nas colunas NOT_RE_* da propria nota (ICMS, ST, IPI, PIS/COFINS, FCP/DIFAL); PIS/COFINS vem zerado nas notas da Quality.
  //   pedido = INT_TRANSACAO.TRN_ST_PKMEGA = 'ORG_TAB;ORG_PAD;ORG;TAU;SEQ_TAB;SEQ;NOT_IN_CODIGO' -> REFEXTERNO 'PEDAUT=|PEDTRI=|PEDKG=<ped>'
  //            ou 'OE=<exp>' -> VEN_EXPEDICAO.PED_IN_CODIGO (cobre a industria: 200 94%, 800 91%, 700 87%); sem isso, pedidos das OEs do
  //            romaneio do MESMO cliente (lista). Lojas 401-404/50x faturam no balcao: sem pedido e sem carga, por natureza.
  //   carga  = CCS_VW_ROMANEIO_EXP (valor, motorista, placa, tipo, MDF-e; 0,2 s) + CUS_TB_ROMANEIO_EXP (descarga, diaria, pedagio, comb, outros)
  //            + CCS_TB_FRT_EFETIVACAO vigente (frete lancado/aprovado, vale, liquido, status, MEI x PRO, titulo)
  //            + CCS_TB_DAE_LOG (ICMS do frete = guia DAE-10, uma por nota da carga; status G gerado / P pendente)
  //            + CCS_TB_CONTROLE_SAIDA_CAPA/ITENS (nota <-> romaneio e a DATA REAL DE SAIDA; cobre 90% das notas da 200, 100% da 800).
  //   data da carga = controle de saida, senao conferencia do caminhao, senao data de expedicao (ha ROM_DT_EXPEDICAO lixo, ano 1900).
  // NOT_IN_CODIGO e PED_IN_CODIGO repetem entre organizacoes: toda ligacao leva ORG junto (Comissao_Quality_Sistema.md).
  const qsN = v => { const n = parseInt(v, 10); return Number.isInteger(n) ? n : null; };
  const PK_NOTA = `N.ORG_TAB_IN_CODIGO||';'||N.ORG_PAD_IN_CODIGO||';'||N.ORG_IN_CODIGO||';'||N.ORG_TAU_ST_CODIGO||';'||N.SEQ_TAB_IN_CODIGO||';'||N.SEQ_IN_CODIGO||';'||N.NOT_IN_CODIGO`;
  function filtroFatDiario(req) {
    const h = new Date(); const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const fim = dataOk(String(req.query.fim || '')) ? req.query.fim : iso(h);
    const d7 = new Date(h); d7.setDate(d7.getDate() - 6);
    const ini = dataOk(String(req.query.ini || '')) ? req.query.ini : iso(d7);
    const fils = [...new Set(String(req.query.fil || '').split(',').map(qsN).filter(n => n != null))].slice(0, 200);
    return { ini: ini <= fim ? ini : fim, fim: ini <= fim ? fim : ini, fils };
  }
  const NOTAS_BASE = f => `
        FROM MEGA.VEN_NOTAFISCAL N, MEGA.GLO_ACAO A
       WHERE A.ACAO_TAB_IN_CODIGO = N.ACAO_TAB_IN_CODIGO AND A.ACAO_PAD_IN_CODIGO = N.ACAO_PAD_IN_CODIGO AND A.ACAO_IN_CODIGO = N.ACAO_IN_CODIGO
         AND A.ACAO_BO_CREC = 'S' AND N.NOT_CH_SITUACAO <> 'C'
         AND N.NOT_DT_EMISSAO >= TO_DATE('${f.ini}','YYYY-MM-DD') AND N.NOT_DT_EMISSAO < TO_DATE('${f.fim}','YYYY-MM-DD') + 1
         ${f.fils.length ? `AND N.FIL_IN_CODIGO IN (${f.fils.join(',')})` : ''}`;
  const DT_CARGA = `COALESCE((SELECT MIN(CS.CTRLSD_DT_SAIDA) FROM MEGA.CCS_TB_CONTROLE_SAIDA_CAPA CS WHERE CS.ROM_IN_CODIGO_EXP = V.ROM_IN_CODIGO_EXP), R.ROM_DT_ENCERRADO_CONF_CAM, V.ROM_DT_EXPEDICAO)`;

  app.get('/bi/fatdiario', { preHandler: [app.authenticate] }, async (req) => {
    const f = filtroFatDiario(req);
    const LIM_N = 6000, LIM_C = 2000;
    const [notR, pedMegaR, pedR, pedRomR, carR, solR] = await Promise.all([
      megaQuery(`
        SELECT * FROM (
          SELECT N.ORG_IN_CODIGO AS ORG, N.NOT_IN_CODIGO AS NCOD, N.FIL_IN_CODIGO AS FIL, N.NOT_IN_NUMERO AS NF, N.SER_ST_CODIGO AS SERIE,
                 TO_CHAR(N.NOT_DT_EMISSAO,'YYYY-MM-DD') AS DATA, N.AGN_IN_CODIGO AS CLI, NVL(G.AGN_ST_FANTASIA, G.AGN_ST_NOME) AS CLI_NOME, G.UF_ST_SIGLA AS UF, G.AGN_ST_MUNICIPIO AS MUN,
                 N.NOT_RE_VALORMERCADORIA AS VL_MERC, N.NOT_RE_VALORTOTAL AS VL_TOTAL, N.NOT_RE_VALORDESCONTO AS DESCONTO, N.NOT_RE_VALORFRETE AS FRETE_NOTA,
                 N.NOT_RE_VALORICMS AS ICMS, N.NOT_RE_ICMSRETIDO AS ST, N.NOT_RE_VALORIPI AS IPI, N.NOT_RE_VALORPIS AS PIS, N.NOT_RE_VALORCOFINS AS COFINS,
                 NVL(N.NOT_RE_VALORFCP,0) + NVL(N.NOT_RE_VLDIFALDEST,0) + NVL(N.NOT_RE_VALORFCPST,0) AS FCP_DIFAL,
                 N.NOT_ST_CHAVEACESSO AS CHAVE, N.NOT_CH_SITUACAONFE AS SIT_NFE, A.ACAO_IN_CODIGO AS ACAO, SUBSTR(A.ACAO_ST_NOME,1,40) AS ACAO_DESCR,
                 (SELECT MIN(I.ROM_IN_CODIGO_EXP) FROM MEGA.CCS_TB_CONTROLE_SAIDA_ITENS I WHERE I.NOT_IN_NUMERO = N.NOT_IN_NUMERO AND I.FIL_IN_CODIGO = N.FIL_IN_CODIGO AND I.SER_ST_CODIGO = N.SER_ST_CODIGO) AS ROM,
                 (SELECT NVL(SUM(D.DAL_RE_VALOR_ICMS),0) FROM MEGA.CCS_TB_DAE_LOG D WHERE D.NOT_IN_NUMERO = N.NOT_IN_NUMERO AND D.FIL_IN_CODIGO = N.FIL_IN_CODIGO AND D.DAL_ST_STATUS IN ('G','P')) AS ICMS_FRETE
            ${NOTAS_BASE(f)}
             AND G.AGN_TAB_IN_CODIGO (+) = N.AGN_TAB_IN_CODIGO AND G.AGN_PAD_IN_CODIGO (+) = N.AGN_PAD_IN_CODIGO AND G.AGN_IN_CODIGO (+) = N.AGN_IN_CODIGO
           ORDER BY N.NOT_DT_EMISSAO DESC, N.FIL_IN_CODIGO, N.NOT_IN_NUMERO DESC
        ) WHERE ROWNUM <= ${LIM_N}`.replace('FROM MEGA.VEN_NOTAFISCAL N, MEGA.GLO_ACAO A', 'FROM MEGA.VEN_NOTAFISCAL N, MEGA.GLO_ACAO A, MEGA.GLO_AGENTES G')),
      // [29/12/2026] pedido pela tabela do Mega VEN_ITEMPEDI_VEN_ITEMNOT (item da nota <-> item do pedido; dica do Alexandre):
      // indexada pela chave da nota (0,2 s), cobre 200 786/793, 800 98/98, 700 82/85 e parte das lojas. Fonte principal.
      megaQuery(`
        SELECT N.ORG_IN_CODIGO AS ORG, N.NOT_IN_CODIGO AS NCOD, X.PE_PED_IN_CODIGO AS PED, X.PE_SER_ST_CODIGO AS SER
          ${NOTAS_BASE(f)}
           AND X.NF_ORG_TAB_IN_CODIGO = N.ORG_TAB_IN_CODIGO AND X.NF_ORG_PAD_IN_CODIGO = N.ORG_PAD_IN_CODIGO AND X.NF_ORG_IN_CODIGO = N.ORG_IN_CODIGO AND X.NF_ORG_TAU_ST_CODIGO = N.ORG_TAU_ST_CODIGO
           AND X.NF_SEQ_TAB_IN_CODIGO = N.SEQ_TAB_IN_CODIGO AND X.NF_SEQ_IN_CODIGO = N.SEQ_IN_CODIGO AND X.NF_NOT_IN_CODIGO = N.NOT_IN_CODIGO AND X.PE_PED_IN_CODIGO IS NOT NULL
         GROUP BY N.ORG_IN_CODIGO, N.NOT_IN_CODIGO, X.PE_PED_IN_CODIGO, X.PE_SER_ST_CODIGO`.replace('FROM MEGA.VEN_NOTAFISCAL N, MEGA.GLO_ACAO A', 'FROM MEGA.VEN_NOTAFISCAL N, MEGA.GLO_ACAO A, MEGA.VEN_ITEMPEDI_VEN_ITEMNOT X')),
      // pedido pelo integrador (PEDAUT/PEDTRI/PEDKG = pedido; OE = expedicao -> pedido) - segunda fonte
      megaQuery(`
        SELECT N.ORG_IN_CODIGO AS ORG, N.NOT_IN_CODIGO AS NCOD, T.TRN_ST_REFEXTERNO AS REF,
               CASE WHEN T.TRN_ST_REFEXTERNO LIKE 'OE=%' THEN (SELECT MIN(E.PED_IN_CODIGO) FROM MEGA.VEN_EXPEDICAO E
                      WHERE E.EXP_IN_CODIGO = TO_NUMBER(REGEXP_SUBSTR(T.TRN_ST_REFEXTERNO,'[0-9]+')) AND E.ORG_IN_CODIGO = N.ORG_IN_CODIGO) END AS PED_OE
          ${NOTAS_BASE(f)}
           AND T.TRN_ST_PKMEGA = ${PK_NOTA}`.replace('FROM MEGA.VEN_NOTAFISCAL N, MEGA.GLO_ACAO A', 'FROM MEGA.VEN_NOTAFISCAL N, MEGA.GLO_ACAO A, MEGA.INT_TRANSACAO T')),
      // fallback: pedidos das OEs do romaneio da nota, do mesmo cliente
      megaQuery(`
        SELECT N.ORG_IN_CODIGO AS ORG, N.NOT_IN_CODIGO AS NCOD, E.PED_IN_CODIGO AS PED
          ${NOTAS_BASE(f)}
           AND I.NOT_IN_NUMERO = N.NOT_IN_NUMERO AND I.FIL_IN_CODIGO = N.FIL_IN_CODIGO AND I.SER_ST_CODIGO = N.SER_ST_CODIGO
           AND X.ROM_IN_CODIGO_EXP = I.ROM_IN_CODIGO_EXP AND E.EXP_IN_CODIGO = X.EXP_IN_CODIGO AND E.ORG_IN_CODIGO = X.ORG_IN_CODIGO
           AND P.ORG_IN_CODIGO = E.ORG_IN_CODIGO AND P.SER_ST_CODIGO = E.SER_ST_CODIGO AND P.PED_IN_CODIGO = E.PED_IN_CODIGO AND P.CLI_IN_CODIGO = N.AGN_IN_CODIGO
         GROUP BY N.ORG_IN_CODIGO, N.NOT_IN_CODIGO, E.PED_IN_CODIGO`.replace('FROM MEGA.VEN_NOTAFISCAL N, MEGA.GLO_ACAO A', 'FROM MEGA.VEN_NOTAFISCAL N, MEGA.GLO_ACAO A, MEGA.CCS_TB_CONTROLE_SAIDA_ITENS I, MEGA.CCS_TB_EXPEDICAO X, MEGA.VEN_EXPEDICAO E, MEGA.VEN_PEDIDOVENDA P')),
      // cargas: romaneios que sairam no periodo (data de saida do controle > conferencia do caminhao > expedicao)
      megaQuery(`
        SELECT * FROM (
          SELECT V.ROM_IN_CODIGO_EXP AS ROM, V.FIL_IN_CODIGO AS FIL, TO_CHAR(${DT_CARGA},'YYYY-MM-DD') AS DATA, TO_CHAR(V.ROM_DT_EXPEDICAO,'YYYY-MM-DD') AS DT_EXP,
                 SUBSTR(V.ROM_ST_DESCRICAO,1,80) AS DESCR, V.ROM_ST_SITUACAO AS SIT, V.ROM_BO_ENCERRADO AS ENC, V.QTDE_CLIENTES AS CLIENTES,
                 V.ROM_RE_VL_TOTAL AS VL_TOTAL, V.ROM_RE_VL_FATURADO AS VL_FAT, V.ROM_RE_PESO_B AS PESO, V.ROM_RE_DISTANCIA AS KM,
                 SUBSTR(V.CDT_ST_XNOME,1,40) AS MOTORISTA, V.VCL_ST_PLACA AS PLACA, V.VCL_TIPO_CAMINHAO AS TIPO, V.MDFE_STATUS AS MDFE,
                 V.ROM_IN_TRANSPORTADORA AS TRANSP, (SELECT MAX(NVL(TA.AGN_ST_FANTASIA, TA.AGN_ST_NOME)) FROM MEGA.GLO_AGENTES TA WHERE TA.AGN_IN_CODIGO = V.ROM_IN_TRANSPORTADORA) AS TRANSP_NOME,
                 R.ROM_RE_VLRFRETE AS FRETE_LANCADO, R.ROM_RE_DESCARGA AS DESCARGA, R.ROM_RE_DIARIA AS DIARIA, R.ROM_RE_PEDAGIO AS PEDAGIO, R.ROM_RE_COMB AS COMB, R.ROM_RE_OUTROS AS OUTROS,
                 E.STATUS AS FRT_STATUS, E.VLR_APROVADO AS FRETE_APROVADO, E.VALE_VALOR AS VALE, E.VALE_DESCONTA, E.FRETE_LIQUIDO AS LIQUIDO, E.MEI_FLAG AS MEI, E.FIL_PAGAMENTO AS FIL_PAG, E.TIT_STATUS, E.FRETE_TABELA,
                 (SELECT COUNT(DISTINCT I.NOT_IN_NUMERO||'/'||I.FIL_IN_CODIGO) FROM MEGA.CCS_TB_CONTROLE_SAIDA_ITENS I WHERE I.ROM_IN_CODIGO_EXP = V.ROM_IN_CODIGO_EXP) AS QT_NOTAS,
                 (SELECT NVL(SUM(NN.NOT_RE_VALORTOTAL),0) FROM MEGA.CCS_TB_CONTROLE_SAIDA_ITENS I, MEGA.VEN_NOTAFISCAL NN
                   WHERE I.ROM_IN_CODIGO_EXP = V.ROM_IN_CODIGO_EXP AND NN.NOT_IN_NUMERO = I.NOT_IN_NUMERO AND NN.FIL_IN_CODIGO = I.FIL_IN_CODIGO AND NN.SER_ST_CODIGO = I.SER_ST_CODIGO AND NN.NOT_CH_SITUACAO <> 'C') AS VL_NOTAS,
                 (SELECT NVL(SUM(NN.NOT_RE_VALORICMS + NN.NOT_RE_ICMSRETIDO + NN.NOT_RE_VALORIPI + NN.NOT_RE_VALORPIS + NN.NOT_RE_VALORCOFINS + NVL(NN.NOT_RE_VALORFCP,0) + NVL(NN.NOT_RE_VLDIFALDEST,0)),0)
                    FROM MEGA.CCS_TB_CONTROLE_SAIDA_ITENS I, MEGA.VEN_NOTAFISCAL NN
                   WHERE I.ROM_IN_CODIGO_EXP = V.ROM_IN_CODIGO_EXP AND NN.NOT_IN_NUMERO = I.NOT_IN_NUMERO AND NN.FIL_IN_CODIGO = I.FIL_IN_CODIGO AND NN.SER_ST_CODIGO = I.SER_ST_CODIGO AND NN.NOT_CH_SITUACAO <> 'C') AS IMP_NOTAS,
                 (SELECT NVL(SUM(D.DAL_RE_VALOR_ICMS),0) FROM MEGA.CCS_TB_DAE_LOG D WHERE D.ROM_IN_CODIGO_EXP = V.ROM_IN_CODIGO_EXP AND D.DAL_ST_STATUS IN ('G','P')) AS ICMS_FRETE,
                 (SELECT COUNT(*) FROM MEGA.CCS_TB_DAE_LOG D WHERE D.ROM_IN_CODIGO_EXP = V.ROM_IN_CODIGO_EXP AND D.DAL_ST_STATUS IN ('G','P')) AS QT_DAE,
                 (SELECT NVL(SUM(S.SOL_RE_VALOR),0) FROM MEGA.CCS_TB_SOLFIN S WHERE S.SOL_ST_DOCTOINTERNO = TO_CHAR(V.ROM_IN_CODIGO_EXP) AND S.SOL_CH_STATUS NOT IN ('CA','RP')) AS SOLFIN_VL,
                 (SELECT COUNT(*) FROM MEGA.CCS_TB_SOLFIN S WHERE S.SOL_ST_DOCTOINTERNO = TO_CHAR(V.ROM_IN_CODIGO_EXP) AND S.SOL_CH_STATUS NOT IN ('CA','RP')) AS SOLFIN_QT
            FROM MEGA.CCS_VW_ROMANEIO_EXP V, MEGA.CUS_TB_ROMANEIO_EXP R, MEGA.CCS_TB_FRT_EFETIVACAO E
           WHERE R.ROM_IN_CODIGO_EXP = V.ROM_IN_CODIGO_EXP
             AND E.ROM_IN_CODIGO_EXP (+) = V.ROM_IN_CODIGO_EXP AND E.DT_CANCELAMENTO (+) IS NULL
             AND (V.ROM_BO_ENCERRADO = 'S' OR EXISTS (SELECT 1 FROM MEGA.CCS_TB_CONTROLE_SAIDA_CAPA CS WHERE CS.ROM_IN_CODIGO_EXP = V.ROM_IN_CODIGO_EXP))
             AND ${DT_CARGA} >= TO_DATE('${f.ini}','YYYY-MM-DD') AND ${DT_CARGA} < TO_DATE('${f.fim}','YYYY-MM-DD') + 1
             ${f.fils.length ? `AND V.FIL_IN_CODIGO IN (${f.fils.join(',')})` : ''}
           ORDER BY ${DT_CARGA} DESC, V.ROM_IN_CODIGO_EXP DESC
        ) WHERE ROWNUM <= ${LIM_C}`),
      // [29/12/2026] despesas pela SOLICITACAO FINANCEIRA do portal (CCS_TB_SOLFIN, "a customizacao que gera o financeiro" - Alexandre):
      // diarias (316), fretes (711/712/520/751/752/817), manutencao de veiculo, alimentacao... pela data de pagamento; o documento interno
      // leva o numero do romaneio nas solicitacoes de frete (23 de 27 preenchidos sao romaneios). Status: PE pendente, AP aprovada,
      // PC pagamento confirmado, BX baixada (paga), CA cancelada, RP reprovada.
      megaQuery(`
        SELECT S.SOL_IN_ID AS ID, S.FIL_IN_CODIGO AS FIL, TO_CHAR(S.SOL_DT_PAGAMENTO,'YYYY-MM-DD') AS DATA, TO_CHAR(S.SOL_DT_INCLUSAO,'YYYY-MM-DD') AS INCLUSAO,
               S.CLA_IN_REDUZIDO AS CLASSE, SUBSTR(C.CLA_ST_DESCRICAO,1,50) AS CLASSE_DESCR, S.CCF_IN_REDUZIDO AS CCUSTO, S.AGN_IN_CODIGO AS AGN,
               NVL(G.AGN_ST_FANTASIA, G.AGN_ST_NOME) AS FAVORECIDO, S.SOL_RE_VALOR AS VALOR, S.SOL_RE_VALOR_VALE AS VALE, S.SOL_CH_STATUS AS ST, S.SOL_ST_TIPO_OPER AS OPER,
               S.SOL_CH_MODALIDADE AS MODALIDADE, S.SOL_ST_DOCTOINTERNO AS DOC_INT, SUBSTR(S.SOL_ST_JUSTIFICATIVA,1,160) AS JUST, S.MOV_IN_NUMLANCTO AS TITULO, S.PAG_TPD_ST_CODIGO AS FORMA,
               (SELECT MAX(U.GRU_ST_NOME) FROM MEGA.GLO_GRUPO_USUARIO U WHERE U.GRU_IN_CODIGO = S.GRU_IN_SOLICITANTE) AS SOLICITANTE
          FROM MEGA.CCS_TB_SOLFIN S, MEGA.FIN_CLASSE C, MEGA.GLO_AGENTES G
         WHERE C.CLA_TAB_IN_CODIGO (+) = S.CLA_TAB_IN_CODIGO AND C.CLA_PAD_IN_CODIGO (+) = S.CLA_PAD_IN_CODIGO AND C.CLA_IDE_ST_CODIGO (+) = S.CLA_IDE_ST_CODIGO AND C.CLA_IN_REDUZIDO (+) = S.CLA_IN_REDUZIDO
           AND G.AGN_TAB_IN_CODIGO (+) = S.AGN_TAB_IN_CODIGO AND G.AGN_PAD_IN_CODIGO (+) = S.AGN_PAD_IN_CODIGO AND G.AGN_IN_CODIGO (+) = S.AGN_IN_CODIGO
           AND S.SOL_DT_PAGAMENTO >= TO_DATE('${f.ini}','YYYY-MM-DD') AND S.SOL_DT_PAGAMENTO < TO_DATE('${f.fim}','YYYY-MM-DD') + 1
           ${f.fils.length ? `AND S.FIL_IN_CODIGO IN (${f.fils.join(',')})` : ''}
         ORDER BY S.SOL_DT_PAGAMENTO DESC, S.SOL_IN_ID DESC`)
    ]);
    // pedidos por nota: tabela do Mega primeiro, depois integrador, depois OEs do romaneio do mesmo cliente
    const pedMap = new Map(), pedFonte = new Map();
    const key = r => `${num(r.ORG)}|${num(r.NCOD)}`;
    for (const r of pedMegaR) { const k = key(r); if (!pedMap.has(k)) { pedMap.set(k, new Set()); pedFonte.set(k, 'mega'); } pedMap.get(k).add(num(r.PED)); }
    for (const r of pedR) {
      if (pedFonte.get(key(r)) === 'mega') continue;
      const ref = String(r.REF || ''); let ped = null;
      if (/^PED(AUT|TRI|KG)=/.test(ref)) ped = qsN((ref.match(/=(\d+)/) || [])[1]);
      else if (/^OE=/.test(ref)) ped = r.PED_OE != null ? num(r.PED_OE) : null;
      if (ped == null) continue;
      const k = key(r); if (!pedMap.has(k)) { pedMap.set(k, new Set()); pedFonte.set(k, 'integrador'); } pedMap.get(k).add(ped);
    }
    for (const r of pedRomR) { const k = key(r); if (pedMap.has(k) && pedFonte.get(k) !== 'romaneio') continue; if (!pedMap.has(k)) { pedMap.set(k, new Set()); pedFonte.set(k, 'romaneio'); } pedMap.get(k).add(num(r.PED)); }
    const notas = notR.map(r => { const k = key(r); const peds = pedMap.has(k) ? [...pedMap.get(k)].sort((a, b) => a - b) : [];
      const imp = num(r.ICMS) + num(r.ST) + num(r.IPI) + num(r.PIS) + num(r.COFINS) + num(r.FCP_DIFAL);
      return { org: num(r.ORG), ncod: num(r.NCOD), fil_id: num(r.FIL), nf: num(r.NF), serie: r.SERIE, data: r.DATA, cli_id: num(r.CLI), cliente: r.CLI_NOME || `Cliente ${r.CLI}`, uf: r.UF || '', municipio: r.MUN || '',
        pedidos: peds, pedido: peds.join(', '), pedido_fonte: pedFonte.get(k) || null,
        vl_merc: num(r.VL_MERC), vl_total: num(r.VL_TOTAL), desconto: num(r.DESCONTO), frete_nota: num(r.FRETE_NOTA),
        icms: num(r.ICMS), st: num(r.ST), ipi: num(r.IPI), pis: num(r.PIS), cofins: num(r.COFINS), fcp_difal: num(r.FCP_DIFAL), impostos: imp, icms_frete: num(r.ICMS_FRETE),
        romaneio: r.ROM != null ? num(r.ROM) : null, chave: r.CHAVE || null, sit_nfe: r.SIT_NFE || null, acao: num(r.ACAO), acao_descr: r.ACAO_DESCR || '' }; });
    const cargas = carR.map(r => { const vale = r.VALE_DESCONTA === 'S' ? num(r.VALE) : 0; const frete = r.FRETE_APROVADO != null ? num(r.FRETE_APROVADO) : num(r.FRETE_LANCADO);
      const despesas = num(r.DESCARGA) + num(r.DIARIA) + num(r.PEDAGIO) + num(r.COMB) + num(r.OUTROS);
      const solfin = num(r.SOLFIN_VL);
      return { rom: num(r.ROM), fil_id: num(r.FIL), data: r.DATA, dt_expedicao: r.DT_EXP, solfin, qt_solfin: num(r.SOLFIN_QT), descricao: r.DESCR || '', situacao: r.SIT || (r.ENC === 'S' ? 'ENCERRADO' : 'ABERTO'), encerrado: r.ENC === 'S',
        clientes: num(r.CLIENTES), qt_notas: num(r.QT_NOTAS), vl_total: num(r.VL_TOTAL), vl_faturado: num(r.VL_FAT), vl_notas: num(r.VL_NOTAS), imp_notas: num(r.IMP_NOTAS), peso: num(r.PESO), km: num(r.KM),
        motorista: r.MOTORISTA || '', placa: r.PLACA || '', tipo: r.TIPO || '', mdfe: r.MDFE || '', transp_id: r.TRANSP != null ? num(r.TRANSP) : null, transportadora: r.TRANSP_NOME || '',
        frete_lancado: num(r.FRETE_LANCADO), frete_aprovado: r.FRETE_APROVADO != null ? num(r.FRETE_APROVADO) : null, frete_tabela: num(r.FRETE_TABELA), frete, vale, liquido: r.LIQUIDO != null ? num(r.LIQUIDO) : frete - vale,
        frt_status: r.FRT_STATUS || null, mei: r.MEI === 'S', fil_pagamento: r.FIL_PAG != null ? num(r.FIL_PAG) : null, pagador: r.FIL_PAG == null ? '' : (r.MEI === 'S' ? 'MEI' : 'PRÓ'), tit_status: r.TIT_STATUS || null,
        descarga: num(r.DESCARGA), diaria: num(r.DIARIA), pedagio: num(r.PEDAGIO), comb: num(r.COMB), outros: num(r.OUTROS), despesas: despesas + solfin, despesas_romaneio: despesas, icms_frete: num(r.ICMS_FRETE), qt_dae: num(r.QT_DAE),
        custo_total: frete + despesas + solfin + num(r.ICMS_FRETE) }; });
    const SOL_ST = { PE: 'pendente', AP: 'aprovada', PC: 'pagamento confirmado', BX: 'paga (baixada)', CA: 'cancelada', RP: 'reprovada' };
    const romSet = new Set(cargas.map(c => c.rom));
    const solfins = solR.map(r => { const doc = r.DOC_INT || ''; const rom = /^\d+$/.test(doc) && romSet.has(Number(doc)) ? Number(doc) : null;
      return { id: num(r.ID), fil_id: num(r.FIL), data: r.DATA, inclusao: r.INCLUSAO, classe: r.CLASSE != null ? num(r.CLASSE) : null, classe_descr: r.CLASSE_DESCR || '', ccusto: r.CCUSTO != null ? num(r.CCUSTO) : null,
        agn_id: r.AGN != null ? num(r.AGN) : null, favorecido: r.FAVORECIDO || '', valor: num(r.VALOR), vale: num(r.VALE), status: r.ST, status_descr: SOL_ST[r.ST] || r.ST, oper: r.OPER || '', modalidade: r.MODALIDADE === 'V' ? 'vale' : 'solicitação',
        doc_interno: doc, romaneio: rom, justificativa: r.JUST || '', titulo: r.TITULO != null ? num(r.TITULO) : null, forma: r.FORMA || '', solicitante: r.SOLICITANTE || '', efetiva: !['CA', 'RP'].includes(r.ST) }; });
    // totalizador diario
    const dias = new Map();
    const dia = d => { if (!dias.has(d)) dias.set(d, { data: d, notas: 0, vl_merc: 0, vl_total: 0, impostos: 0, icms: 0, st: 0, ipi: 0, frete_nota: 0, cargas: 0, vl_carga: 0, vl_carga_notas: 0, frete: 0, vale: 0, liquido: 0, despesas: 0, icms_frete: 0, custo_total: 0, solfin: 0, solfin_qt: 0 }); return dias.get(d); };
    for (const n of notas) { const d = dia(n.data); d.notas++; d.vl_merc += n.vl_merc; d.vl_total += n.vl_total; d.impostos += n.impostos; d.icms += n.icms; d.st += n.st; d.ipi += n.ipi; d.frete_nota += n.frete_nota; }
    for (const c of cargas) { if (!c.data) continue; const d = dia(c.data); d.cargas++; d.vl_carga += c.vl_total; d.vl_carga_notas += c.vl_notas; d.frete += c.frete; d.vale += c.vale; d.liquido += c.liquido; d.despesas += c.despesas; d.icms_frete += c.icms_frete; d.custo_total += c.custo_total; }
    for (const s of solfins) { if (!s.efetiva || !s.data) continue; const d = dia(s.data); d.solfin += s.valor; d.solfin_qt++; }
    const diasArr = [...dias.values()].sort((a, b) => b.data.localeCompare(a.data));
    const soma = (arr, k) => arr.reduce((s, x) => s + num(x[k]), 0);
    const tot = { notas: notas.length, vl_merc: soma(notas, 'vl_merc'), vl_total: soma(notas, 'vl_total'), impostos: soma(notas, 'impostos'), icms: soma(notas, 'icms'), st: soma(notas, 'st'), ipi: soma(notas, 'ipi'), pis_cofins: soma(notas, 'pis') + soma(notas, 'cofins'), fcp_difal: soma(notas, 'fcp_difal'), frete_nota: soma(notas, 'frete_nota'),
      notas_com_pedido: notas.filter(n => n.pedidos.length).length, notas_com_carga: notas.filter(n => n.romaneio).length,
      cargas: cargas.length, vl_carga: soma(cargas, 'vl_total'), vl_carga_notas: soma(cargas, 'vl_notas'), frete: soma(cargas, 'frete'), vale: soma(cargas, 'vale'), liquido: soma(cargas, 'liquido'), despesas: soma(cargas, 'despesas'), icms_frete: soma(cargas, 'icms_frete'), custo_total: soma(cargas, 'custo_total'),
      cargas_com_frete: cargas.filter(c => c.frete > 0).length, qt_dae: soma(cargas, 'qt_dae'),
      solfin: solfins.filter(s => s.efetiva).reduce((x, s) => x + s.valor, 0), solfin_qt: solfins.filter(s => s.efetiva).length, solfin_carga: soma(cargas, 'solfin'), despesas_romaneio: soma(cargas, 'despesas_romaneio') };
    tot.pct_frete = tot.vl_carga > 0 ? Math.round(tot.frete / tot.vl_carga * 1000) / 10 : null;
    tot.pct_impostos = tot.vl_total > 0 ? Math.round(tot.impostos / tot.vl_total * 1000) / 10 : null;
    const dBR = d => d.split('-').reverse().join('/');
    const resumo = [
      `${dBR(f.ini)} a ${dBR(f.fim)}, ${f.fils.length ? `filial ${f.fils.join(', ')}` : 'todas as filiais'}: ${fmtNum(tot.notas)} notas que geram contas a receber, ${fmtBRL(tot.vl_total)} faturados (${fmtBRL(tot.vl_merc)} em mercadoria), com ${fmtBRL(tot.impostos)} de impostos destacados${tot.pct_impostos != null ? ` (${tot.pct_impostos}% do faturado)` : ''}: ICMS ${fmtBRL(tot.icms)}, ST ${fmtBRL(tot.st)}, IPI ${fmtBRL(tot.ipi)}${tot.fcp_difal > 0 ? `, FCP/DIFAL ${fmtBRL(tot.fcp_difal)}` : ''}.`,
      `${fmtNum(tot.cargas)} cargas saíram no período, ${fmtBRL(tot.vl_carga)} de mercadoria (${fmtNum(tot.cargas_com_frete)} com frete lançado). Frete ${fmtBRL(tot.frete)}${tot.pct_frete != null ? ` (${tot.pct_frete}% da carga)` : ''}, vale-combustível descontado ${fmtBRL(tot.vale)}, líquido a pagar ${fmtBRL(tot.liquido)}; despesas ligadas às cargas ${fmtBRL(tot.despesas)} (${fmtBRL(tot.despesas_romaneio)} nos campos do romaneio e ${fmtBRL(tot.solfin_carga)} em solicitações financeiras com o número do romaneio); ICMS do frete em guias DAE-10 ${fmtBRL(tot.icms_frete)} (${fmtNum(tot.qt_dae)} guias). Custo logístico total ${fmtBRL(tot.custo_total)}.`,
      `Solicitações financeiras do portal com pagamento no período: ${fmtNum(tot.solfin_qt)} (${fmtBRL(tot.solfin)}, sem canceladas e reprovadas) — diárias, fretes, manutenção de veículo, alimentação e outras despesas; só entram na carga quando a solicitação traz o número do romaneio no documento interno.`,
      `Como ler: nota = emissão; carga = data de saída registrada no controle de saída (senão a conferência do caminhão, senão a data de expedição). O pedido vem da ligação item da nota × item do pedido do Mega (${fmtNum(tot.notas_com_pedido)} de ${fmtNum(tot.notas)} notas com pedido; completado pelo integrador e pelas OEs do romaneio do mesmo cliente); as lojas faturam no balcão e por isso ficam sem pedido e sem carga. ${fmtNum(tot.notas_com_carga)} notas estão ligadas a uma carga.`
    ];
    if (notR.length >= LIM_N || carR.length >= LIM_C) resumo.push(`Lista cortada em ${fmtNum(LIM_N)} notas / ${fmtNum(LIM_C)} cargas: diminua o período ou escolha filiais.`);
    return { filtro: f, resumo, totais: tot, dias: diasArr, notas, cargas, solfins, cortado: notR.length >= LIM_N || carR.length >= LIM_C };
  });

  app.get('/bi/empresas', { preHandler: [app.authenticate] }, async () => {
    const rows = await megaQuery(`
      SELECT FIL_IN_CODIGO, EMP_ST_NOME, EMP_ST_SIGLA, EMP_CH_TIPO, EMP_IN_FIL_PAR,
             EMP_ST_SEGMENTO, EMP_BO_TOTAL_GRUPO, EMP_ST_CNPJ, EMP_IN_ORDEM
        FROM MEGA.CCS_TB_GFIN_BI_EMPRESA ORDER BY EMP_IN_ORDEM`);
    return rows.map(r => ({
      fil: num(r.FIL_IN_CODIGO), nome: r.EMP_ST_NOME, sigla: r.EMP_ST_SIGLA, tipo: r.EMP_CH_TIPO,
      par: r.EMP_IN_FIL_PAR ? num(r.EMP_IN_FIL_PAR) : null, segmento: r.EMP_ST_SEGMENTO,
      noTotal: r.EMP_BO_TOTAL_GRUPO === 'S', cnpj: (r.EMP_ST_CNPJ || '').trim(), ordem: num(r.EMP_IN_ORDEM),
    }));
  });
}
