-- ============================================================================
-- [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Inteligencia de Pagamentos - Fase 2 "Pontuar"
-- Score completo: dependencia passa a usar COMPRAS (pedidos de compra + fornecedores
-- alternativos por produto), condicoes comerciais (juros/multa pagos, descontos obtidos,
-- prazo negociado) e sinais cadastrais (status do CNPJ no cadastro, titulos nao
-- reconhecidos, cadastro desatualizado). Colunas novas no SCORE + parametros + CALC v2.
-- Fontes: EST_PEDCOMPRAS / EST_ITENSPEDCOMPRA (chave ORG_IN_CODIGO + PDC_IN_CODIGO),
-- FIN_REFERENCIAFIN (BXCPA, JUROS, MULTA, DESC), GLO_AGENTES (AGN_CH_STATUSCGC, AGN_DT_ULTIMAATUCAD).
-- ============================================================================
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (VL_COMPRAS_12M NUMBER(16,2))
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (QT_PED_12M NUMBER(7))
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (QT_ITENS_12M NUMBER(7))
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (QT_ITENS_EXCL NUMBER(7))
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (MEDIA_ALT NUMBER(8,2))
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (SHARE_COMPRAS NUMBER(8,6))
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (VL_JUROS_12M NUMBER(16,2))
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (VL_DESC_12M NUMBER(16,2))
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (PRAZO_NEG_MEDIO NUMBER(8,2))
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (CH_STATUS_CGC VARCHAR2(1))
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (DT_ULT_ATU_CAD DATE)
/
ALTER TABLE MEGA.CCS_TB_GFIN_FORN_SCORE ADD (PCT_NR NUMBER(6,4))
/

BEGIN
  MERGE INTO MEGA.CCS_TB_GFIN_FORN_PARAM D
  USING (
    SELECT 'PESO_DEPENDENCIA' AS CH, 0.30 AS VL, 'Peso: dependencia de suprimento (participacao nas compras de 12 meses e falta de fornecedores alternativos)' AS DS FROM DUAL UNION ALL
    SELECT 'PESO_CONDICOES',     0.15, 'Peso: condicoes comerciais (juros/multa pagos, descontos obtidos, prazo negociado curto)' FROM DUAL UNION ALL
    SELECT 'PESO_CADASTRO',      0.10, 'Peso: sinais cadastrais (CNPJ nao consistente, titulos nao reconhecidos, cadastro desatualizado)' FROM DUAL UNION ALL
    SELECT 'NORM_ALTERNATIVOS',  3,    'Media de fornecedores alternativos por produto a partir da qual a dependencia por falta de alternativa e zero' FROM DUAL UNION ALL
    SELECT 'NORM_JUROS_PCT',     0.01, 'Juros+multa pagos / total pago (fracao) a partir do qual o custo do atraso vale 1,0' FROM DUAL UNION ALL
    SELECT 'NORM_DESC_PCT',      0.03, 'Descontos obtidos / total pago (fracao) a partir do qual o ganho por antecipar vale 1,0' FROM DUAL UNION ALL
    SELECT 'NORM_PRAZO_NEG',     45,   'Prazo negociado medio (dias) a partir do qual a pressao de prazo e zero' FROM DUAL UNION ALL
    SELECT 'NORM_CAD_ANOS',      3,    'Anos sem atualizacao cadastral a partir dos quais o cadastro conta como desatualizado' FROM DUAL
  ) S
  ON (D.PARAM_ST_CHAVE = S.CH)
  WHEN MATCHED THEN UPDATE SET D.PARAM_ST_DESCRICAO = S.DS
  WHEN NOT MATCHED THEN INSERT (PARAM_ST_CHAVE, PARAM_RE_VALOR, PARAM_ST_DESCRICAO) VALUES (S.CH, S.VL, S.DS);
  COMMIT;
END;
/

CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_FORN_CALC(pDATA IN DATE DEFAULT NULL) IS
  vDT    DATE := TRUNC(NVL(pDATA, SYSDATE));
  pDep NUMBER; pExp NUMBER; pCom NUMBER; pCon NUMBER; pCad NUMBER;
  fA NUMBER; fB NUMBER; fC NUMBER; fD NUMBER;
  nShare NUMBER; nMeses NUMBER; nAtraso NUMBER; nMat NUMBER; nQtMin NUMBER;
  nAlt NUMBER; nJuros NUMBER; nDesc NUMBER; nPrazo NUMBER; nCadAnos NUMBER;
  vTotal12 NUMBER; vCompras12 NUMBER;
  FUNCTION par(pCh VARCHAR2, pDef NUMBER) RETURN NUMBER IS
    v NUMBER;
  BEGIN
    SELECT PARAM_RE_VALOR INTO v FROM MEGA.CCS_TB_GFIN_FORN_PARAM WHERE PARAM_ST_CHAVE = pCh;
    RETURN NVL(v, pDef);
  EXCEPTION WHEN OTHERS THEN RETURN pDef;
  END;
BEGIN
  pDep := par('PESO_DEPENDENCIA', 0.30);  pExp := par('PESO_EXPOSICAO', 0.25);
  pCom := par('PESO_COMPORTAMENTO', 0.20); pCon := par('PESO_CONDICOES', 0.15);
  pCad := par('PESO_CADASTRO', 0.10);
  fA := par('FAIXA_A', 800); fB := par('FAIXA_B', 600); fC := par('FAIXA_C', 400); fD := par('FAIXA_D', 200);
  nShare := par('NORM_SHARE_DEP', 0.10); nMeses := par('NORM_EXPO_MESES', 3); nAtraso := par('NORM_ATRASO_MEDIO', 30);
  nMat := par('NORM_SALDO_MAT', 50000); nQtMin := par('NORM_QT_PAG_MIN', 5);
  nAlt := par('NORM_ALTERNATIVOS', 3); nJuros := par('NORM_JUROS_PCT', 0.01); nDesc := par('NORM_DESC_PCT', 0.03);
  nPrazo := par('NORM_PRAZO_NEG', 45); nCadAnos := par('NORM_CAD_ANOS', 3);

  SELECT NVL(SUM(B.MOV_RE_VALOR), 0) INTO vTotal12
    FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B
   WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO
     AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(vDT, -12) AND B.MOV_DT_DATADOCTO < vDT + 1;
  SELECT NVL(SUM(P.PDC_RE_TOTALPEDIDO), 0) INTO vCompras12
    FROM MEGA.EST_PEDCOMPRAS P
   WHERE P.PDC_DT_EMISSAO >= ADD_MONTHS(vDT, -12) AND P.PDC_DT_EMISSAO < vDT + 1 AND P.PDC_ST_SITUACAO NOT IN ('PC','PR');

  MERGE INTO MEGA.CCS_TB_GFIN_FORN_SCORE D
  USING (
    SELECT Y.*,
           -- dependencia: com compras = 70% participacao + 30% falta de alternativa; sem compras = participacao nos pagamentos
           CASE WHEN Y.VL_COMPRAS > 0
                THEN 0.7 * LEAST(1, Y.SHR_COMPRAS / nShare) + 0.3 * (1 - LEAST(1, NVL(Y.MEDIA_ALT, 0) / nAlt))
                ELSE LEAST(1, Y.SHR / nShare) END AS C_DEP,
           CASE WHEN Y.SALDO <= 0 THEN 0
                ELSE (0.6 * LEAST(1, Y.SALDO / GREATEST(Y.VL_PAGO / 12 * nMeses, 1))
                      + 0.4 * (Y.VENCIDO / Y.SALDO)) * LEAST(1, Y.SALDO / GREATEST(nMat, 1)) END AS C_EXP,
           CASE WHEN Y.QT_PAG = 0 THEN 0.5
                ELSE (Y.QT_PAG / (Y.QT_PAG + nQtMin)) * (0.6 * LEAST(1, Y.ATRASO / nAtraso) + 0.4 * (1 - Y.PCT))
                     + (nQtMin / (Y.QT_PAG + nQtMin)) * 0.5 END AS C_COM,
           -- condicoes: custo do atraso (juros/multa), ganho por antecipar (descontos), pressao de prazo curto
           CASE WHEN Y.VL_PAGO <= 0 THEN 0.5
                ELSE 0.5 * LEAST(1, (Y.JUROS / Y.VL_PAGO) / nJuros)
                   + 0.3 * LEAST(1, (Y.DESCONTO / Y.VL_PAGO) / nDesc)
                   + 0.2 * (1 - LEAST(1, NVL(Y.PRAZO_NEG, 0) / nPrazo)) END AS C_CON,
           -- cadastro: CNPJ nao consistente, parcela nao reconhecida, cadastro parado
           0.4 * (CASE WHEN NVL(Y.STATUS_CGC, 'N') <> 'C' THEN 1 ELSE 0 END)
             + 0.4 * Y.PCT_NR
             + 0.2 * (CASE WHEN Y.DT_ATU IS NULL OR Y.DT_ATU < ADD_MONTHS(vDT, -12 * nCadAnos) THEN 1 ELSE 0 END) AS C_CAD
      FROM (
        SELECT U.AGN,
               NVL(S.SALDO_TOTAL, 0) AS SALDO, NVL(S.SALDO_VENCIDO, 0) AS VENCIDO,
               CASE WHEN NVL(S.SALDO_TOTAL, 0) + NVL(S.SALDO_NR, 0) > 0
                    THEN NVL(S.SALDO_NR, 0) / (NVL(S.SALDO_TOTAL, 0) + NVL(S.SALDO_NR, 0)) ELSE 0 END AS PCT_NR,
               NVL(P.VL, 0) AS VL_PAGO, NVL(P.QT, 0) AS QT_PAG, NVL(P.ATRASO, 0) AS ATRASO, NVL(P.PCT, 0) AS PCT,
               CASE WHEN vTotal12 > 0 THEN NVL(P.VL, 0) / vTotal12 ELSE 0 END AS SHR,
               NVL(C.VL, 0) AS VL_COMPRAS, NVL(C.PED, 0) AS QT_PED, NVL(C.ITENS, 0) AS QT_ITENS, NVL(C.EXCL, 0) AS QT_EXCL, C.MEDIA_ALT,
               CASE WHEN vCompras12 > 0 THEN NVL(C.VL, 0) / vCompras12 ELSE 0 END AS SHR_COMPRAS,
               NVL(F.JUROS, 0) AS JUROS, NVL(F.DESCONTO, 0) AS DESCONTO, F.PRAZO_NEG,
               A.AGN_CH_STATUSCGC AS STATUS_CGC, A.AGN_DT_ULTIMAATUCAD AS DT_ATU
          FROM (SELECT AGN_IN_CODIGO AS AGN FROM MEGA.CCS_TB_GFIN_FORN_SNAP WHERE SNAP_DT = vDT
                UNION
                SELECT T.AGN_IN_CODIGO
                  FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
                 WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO
                   AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
                   AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(vDT, -12) AND B.MOV_DT_DATADOCTO < vDT + 1
                UNION
                SELECT P3.AGN_IN_CODIGO FROM MEGA.EST_PEDCOMPRAS P3
                 WHERE P3.PDC_DT_EMISSAO >= ADD_MONTHS(vDT, -12) AND P3.PDC_DT_EMISSAO < vDT + 1 AND P3.PDC_ST_SITUACAO NOT IN ('PC','PR')) U,
               (SELECT AGN_IN_CODIGO, SALDO_TOTAL, SALDO_VENCIDO, SALDO_NR
                  FROM MEGA.CCS_TB_GFIN_FORN_SNAP WHERE SNAP_DT = vDT) S,
               (SELECT T.AGN_IN_CODIGO AS AGN,
                       SUM(B.MOV_RE_VALOR) AS VL, COUNT(*) AS QT,
                       AVG(GREATEST(TRUNC(B.MOV_DT_DATADOCTO) - TRUNC(NVL(T.MOV_DT_PRORROGADO, T.MOV_DT_VENCTO)), 0)) AS ATRASO,
                       SUM(CASE WHEN TRUNC(B.MOV_DT_DATADOCTO) <= TRUNC(NVL(T.MOV_DT_PRORROGADO, T.MOV_DT_VENCTO)) THEN 1 ELSE 0 END) / COUNT(*) AS PCT
                  FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
                 WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO
                   AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
                   AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(vDT, -12) AND B.MOV_DT_DATADOCTO < vDT + 1
                 GROUP BY T.AGN_IN_CODIGO) P,
               (SELECT PC.AGN_IN_CODIGO AS AGN, COUNT(DISTINCT PC.PDC_IN_CODIGO) AS PED, SUM(I.ITP_RE_VLTOTAL) AS VL,
                       COUNT(DISTINCT I.PRO_IN_CODIGO) AS ITENS,
                       COUNT(DISTINCT CASE WHEN ALT.N_FORN = 1 THEN I.PRO_IN_CODIGO END) AS EXCL,
                       AVG(ALT.N_FORN - 1) AS MEDIA_ALT
                  FROM MEGA.EST_PEDCOMPRAS PC, MEGA.EST_ITENSPEDCOMPRA I,
                       (SELECT I2.PRO_IN_CODIGO, COUNT(DISTINCT P2.AGN_IN_CODIGO) AS N_FORN
                          FROM MEGA.EST_PEDCOMPRAS P2, MEGA.EST_ITENSPEDCOMPRA I2
                         WHERE I2.PDC_IN_CODIGO = P2.PDC_IN_CODIGO AND I2.ORG_IN_CODIGO = P2.ORG_IN_CODIGO
                           AND P2.PDC_DT_EMISSAO >= ADD_MONTHS(vDT, -24) AND P2.PDC_ST_SITUACAO NOT IN ('PC','PR')
                         GROUP BY I2.PRO_IN_CODIGO) ALT
                 WHERE I.PDC_IN_CODIGO = PC.PDC_IN_CODIGO AND I.ORG_IN_CODIGO = PC.ORG_IN_CODIGO
                   AND ALT.PRO_IN_CODIGO = I.PRO_IN_CODIGO
                   AND PC.PDC_DT_EMISSAO >= ADD_MONTHS(vDT, -12) AND PC.PDC_DT_EMISSAO < vDT + 1 AND PC.PDC_ST_SITUACAO NOT IN ('PC','PR')
                 GROUP BY PC.AGN_IN_CODIGO) C,
               (SELECT T.AGN_IN_CODIGO AS AGN,
                       SUM(CASE WHEN R.REF_ST_TIPO IN ('JUROS','MULTA') THEN M.MOV_RE_VALOR ELSE 0 END) AS JUROS,
                       SUM(CASE WHEN R.REF_ST_TIPO = 'DESC' THEN M.MOV_RE_VALOR ELSE 0 END) AS DESCONTO,
                       AVG(CASE WHEN R.REF_ST_TIPO = 'BXCPA' THEN GREATEST(T.MOV_DT_VENCTO - T.MOV_DT_DATADOCTO, 0) END) AS PRAZO_NEG
                  FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO M, MEGA.FIN_MOVIMENTO T
                 WHERE M.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
                   AND T.MOV_CH_NATUREZA = 'C' AND R.REF_ST_TIPO IN ('BXCPA','JUROS','MULTA','DESC')
                   AND M.MOV_DT_DATADOCTO >= ADD_MONTHS(vDT, -12) AND M.MOV_DT_DATADOCTO < vDT + 1
                 GROUP BY T.AGN_IN_CODIGO) F,
               MEGA.GLO_AGENTES A
         WHERE S.AGN_IN_CODIGO (+) = U.AGN
           AND P.AGN (+) = U.AGN
           AND C.AGN (+) = U.AGN
           AND F.AGN (+) = U.AGN
           AND A.AGN_IN_CODIGO (+) = U.AGN) Y
  ) X
  ON (D.AGN_IN_CODIGO = X.AGN)
  WHEN MATCHED THEN UPDATE SET
    D.C_DEPENDENCIA = X.C_DEP, D.C_EXPOSICAO = X.C_EXP, D.C_COMPORTAMENTO = X.C_COM, D.C_CONDICOES = X.C_CON, D.C_CADASTRO = X.C_CAD,
    D.VL_PAGO_12M = X.VL_PAGO, D.QT_PAG_12M = X.QT_PAG, D.ATRASO_MEDIO_12M = X.ATRASO, D.PCT_PRAZO_12M = X.PCT, D.SHARE_12M = X.SHR,
    D.VL_COMPRAS_12M = X.VL_COMPRAS, D.QT_PED_12M = X.QT_PED, D.QT_ITENS_12M = X.QT_ITENS, D.QT_ITENS_EXCL = X.QT_EXCL,
    D.MEDIA_ALT = X.MEDIA_ALT, D.SHARE_COMPRAS = X.SHR_COMPRAS, D.VL_JUROS_12M = X.JUROS, D.VL_DESC_12M = X.DESCONTO,
    D.PRAZO_NEG_MEDIO = X.PRAZO_NEG, D.CH_STATUS_CGC = X.STATUS_CGC, D.DT_ULT_ATU_CAD = X.DT_ATU, D.PCT_NR = X.PCT_NR,
    D.DT_CALCULO = SYSDATE
  WHEN NOT MATCHED THEN INSERT
    (AGN_IN_CODIGO, C_DEPENDENCIA, C_EXPOSICAO, C_COMPORTAMENTO, C_CONDICOES, C_CADASTRO,
     VL_PAGO_12M, QT_PAG_12M, ATRASO_MEDIO_12M, PCT_PRAZO_12M, SHARE_12M,
     VL_COMPRAS_12M, QT_PED_12M, QT_ITENS_12M, QT_ITENS_EXCL, MEDIA_ALT, SHARE_COMPRAS, VL_JUROS_12M, VL_DESC_12M,
     PRAZO_NEG_MEDIO, CH_STATUS_CGC, DT_ULT_ATU_CAD, PCT_NR, DT_CALCULO)
    VALUES
    (X.AGN, X.C_DEP, X.C_EXP, X.C_COM, X.C_CON, X.C_CAD,
     X.VL_PAGO, X.QT_PAG, X.ATRASO, X.PCT, X.SHR,
     X.VL_COMPRAS, X.QT_PED, X.QT_ITENS, X.QT_EXCL, X.MEDIA_ALT, X.SHR_COMPRAS, X.JUROS, X.DESCONTO,
     X.PRAZO_NEG, X.STATUS_CGC, X.DT_ATU, X.PCT_NR, SYSDATE);

  UPDATE MEGA.CCS_TB_GFIN_FORN_SCORE
     SET SCORE = ROUND(1000 * (pDep * C_DEPENDENCIA + pExp * C_EXPOSICAO + pCom * C_COMPORTAMENTO
                               + pCon * C_CONDICOES + pCad * C_CADASTRO));
  UPDATE MEGA.CCS_TB_GFIN_FORN_SCORE
     SET CLASSE = CASE WHEN SCORE >= fA THEN 'A' WHEN SCORE >= fB THEN 'B' WHEN SCORE >= fC THEN 'C'
                       WHEN SCORE >= fD THEN 'D' ELSE 'E' END;

  UPDATE MEGA.CCS_TB_GFIN_FORN_SNAP S
     SET (SCORE, CLASSE) = (SELECT SC.SCORE, SC.CLASSE FROM MEGA.CCS_TB_GFIN_FORN_SCORE SC
                             WHERE SC.AGN_IN_CODIGO = S.AGN_IN_CODIGO)
   WHERE S.SNAP_DT = vDT;

  COMMIT;
END CCS_P_GFIN_FORN_CALC;
/

-- Faixas das classes calibradas pelos percentis medidos em 04/12/2026 (terceiros com saldo:
-- p97 = 425, p90 = 307, p70 = 206, p40 = 139). A/B/C/D/E = ~3% / 7% / 20% / 30% / 40%.
BEGIN
  UPDATE MEGA.CCS_TB_GFIN_FORN_PARAM SET PARAM_RE_VALOR = 450, PARAM_ST_DESCRICAO = 'Score minimo para classe A (estrategico) - calibrado 04/12/2026 (~3% dos fornecedores)' WHERE PARAM_ST_CHAVE = 'FAIXA_A';
  UPDATE MEGA.CCS_TB_GFIN_FORN_PARAM SET PARAM_RE_VALOR = 320, PARAM_ST_DESCRICAO = 'Score minimo para classe B (importante) - calibrado 04/12/2026 (~10%)' WHERE PARAM_ST_CHAVE = 'FAIXA_B';
  UPDATE MEGA.CCS_TB_GFIN_FORN_PARAM SET PARAM_RE_VALOR = 210, PARAM_ST_DESCRICAO = 'Score minimo para classe C (regular) - calibrado 04/12/2026 (~30%)' WHERE PARAM_ST_CHAVE = 'FAIXA_C';
  UPDATE MEGA.CCS_TB_GFIN_FORN_PARAM SET PARAM_RE_VALOR = 140, PARAM_ST_DESCRICAO = 'Score minimo para classe D (atencao); abaixo, classe E - calibrado 04/12/2026 (~60%)' WHERE PARAM_ST_CHAVE = 'FAIXA_D';
  COMMIT;
END;
/
