-- ============================================================================
-- [04/12/2026 - CRIADO POR ALEXANDRE CARVALHO] Inteligencia de Pagamentos - Fase 1
-- Modelo de dados + fotografia diaria do contas a pagar por fornecedor + score
-- simplificado. Espelho do modulo Inteligencia de Credito (sql/10, 11, 12),
-- aplicado ao CONTAS A PAGAR (FIN_VW_CONTASPAGAR). So tabelas CCS_*: nada e
-- gravado em tabela do Mega.
--
--   1. CCS_TB_GFIN_FORN_SNAP   - fotografia diaria por fornecedor
--   2. CCS_TB_GFIN_FORN_SCORE  - score atual por fornecedor (0..1000, classes A-E)
--   3. CCS_TB_GFIN_FORN_PARAM  - pesos/faixas configuraveis
--   4. CCS_P_GFIN_FORN_SNAPSHOT(pDATA) - grava a fotografia do dia
--   5. CCS_P_GFIN_FORN_CALC(pDATA)     - calcula o score e marca o snapshot
--   6. CCS_JOB_GFIN_FORN_SNAPSHOT      - job diario 03:35 (apos o de credito 03:30)
--   7. modulo PAGAMENTOS no catalogo CCS_TB_GFIN_MODULO
--
-- Classificacao (decisao da proposta de 04/12/2026):
--   RECONHECIDO = MOV_BO_TITRECONHECIDO = 'S' -> e o contas a pagar REAL (colunas principais)
--   NAO RECONHECIDO (= 'N')                   -> colunas *_NR, nunca somadas ao real
--   CH_GRUPO = 'S'                            -> fornecedor da whitelist interna do grupo
--                                               (mesma lista do modulo de credito)
-- Score: 1 = mais atencao/prioridade (dependencia alta, exposicao alta, a Quality
-- atrasa com ele). Fase 1 calcula dependencia, exposicao e comportamento; condicoes
-- comerciais e sinais cadastrais ficam neutros (0,5) ate a fase 2.
-- ============================================================================

-- 1. Fotografia diaria por fornecedor ------------------------------------------
CREATE TABLE MEGA.CCS_TB_GFIN_FORN_SNAP (
  SNAP_DT            DATE          NOT NULL,
  AGN_IN_CODIGO      NUMBER        NOT NULL,
  SALDO_TOTAL        NUMBER(16,2)  DEFAULT 0 NOT NULL,   -- titulos RECONHECIDOS em aberto
  SALDO_VENCIDO      NUMBER(16,2)  DEFAULT 0 NOT NULL,   -- NVL(prorrogado, vencto) < SNAP_DT
  SALDO_AVENCER      NUMBER(16,2)  DEFAULT 0 NOT NULL,
  QT_TIT_TOTAL       NUMBER(7)     DEFAULT 0 NOT NULL,
  QT_TIT_VENCIDOS    NUMBER(7)     DEFAULT 0 NOT NULL,
  MAIOR_ATRASO_DIAS  NUMBER(6)     DEFAULT 0 NOT NULL,
  VL_D1_30           NUMBER(16,2)  DEFAULT 0 NOT NULL,   -- aging do VENCIDO reconhecido
  VL_D31_60          NUMBER(16,2)  DEFAULT 0 NOT NULL,
  VL_D61_90          NUMBER(16,2)  DEFAULT 0 NOT NULL,
  VL_D91_180         NUMBER(16,2)  DEFAULT 0 NOT NULL,
  VL_D180P           NUMBER(16,2)  DEFAULT 0 NOT NULL,
  VL_AVENCER_7       NUMBER(16,2)  DEFAULT 0 NOT NULL,   -- a vencer nos proximos 7 dias
  VL_AVENCER_30      NUMBER(16,2)  DEFAULT 0 NOT NULL,   -- 0..30
  VL_AVENCER_60      NUMBER(16,2)  DEFAULT 0 NOT NULL,   -- 31..60
  VL_AVENCER_90      NUMBER(16,2)  DEFAULT 0 NOT NULL,   -- 61..90
  QT_PRORROGADOS     NUMBER(7)     DEFAULT 0 NOT NULL,
  SALDO_NR           NUMBER(16,2)  DEFAULT 0 NOT NULL,   -- titulos NAO reconhecidos
  VENCIDO_NR         NUMBER(16,2)  DEFAULT 0 NOT NULL,
  QT_NR              NUMBER(7)     DEFAULT 0 NOT NULL,
  CH_GRUPO           CHAR(1)       DEFAULT 'N' NOT NULL, -- whitelist interna do grupo
  SCORE              NUMBER(4),
  CLASSE             VARCHAR2(1),
  CONSTRAINT PK_CCS_TB_GFIN_FORN_SNAP PRIMARY KEY (SNAP_DT, AGN_IN_CODIGO)
)
/

CREATE INDEX MEGA.IX_CCS_GFIN_FORNSNAP_AGN
  ON MEGA.CCS_TB_GFIN_FORN_SNAP (AGN_IN_CODIGO, SNAP_DT)
/

-- 2. Score atual por fornecedor ------------------------------------------------
CREATE TABLE MEGA.CCS_TB_GFIN_FORN_SCORE (
  AGN_IN_CODIGO     NUMBER        NOT NULL,
  SCORE             NUMBER(4),                           -- 0..1000
  CLASSE            VARCHAR2(1),                          -- A/B/C/D/E
  C_DEPENDENCIA     NUMBER(6,4),                          -- componentes 0..1 (1 = mais atencao)
  C_EXPOSICAO       NUMBER(6,4),
  C_COMPORTAMENTO   NUMBER(6,4),
  C_CONDICOES       NUMBER(6,4),
  C_CADASTRO        NUMBER(6,4),
  VL_PAGO_12M       NUMBER(16,2),                         -- pagamentos (baixas BXCPA) ultimos 12 meses
  QT_PAG_12M        NUMBER(7),
  ATRASO_MEDIO_12M  NUMBER(8,2),                          -- dias entre vencimento e pagamento (so atrasos)
  PCT_PRAZO_12M     NUMBER(6,4),                          -- fracao paga ate o vencimento
  SHARE_12M         NUMBER(8,6),                          -- participacao nos pagamentos do periodo
  DT_CALCULO        DATE,
  CONSTRAINT PK_CCS_TB_GFIN_FORN_SCORE PRIMARY KEY (AGN_IN_CODIGO)
)
/

-- 3. Parametros configuraveis --------------------------------------------------
CREATE TABLE MEGA.CCS_TB_GFIN_FORN_PARAM (
  PARAM_ST_CHAVE      VARCHAR2(40)  NOT NULL,
  PARAM_RE_VALOR      NUMBER        NOT NULL,
  PARAM_ST_DESCRICAO  VARCHAR2(200),
  CONSTRAINT PK_CCS_TB_GFIN_FORN_PARAM PRIMARY KEY (PARAM_ST_CHAVE)
)
/

BEGIN
  MERGE INTO MEGA.CCS_TB_GFIN_FORN_PARAM D
  USING (
    SELECT 'PESO_DEPENDENCIA' AS CH, 0.30 AS VL, 'Peso: dependencia de suprimento (participacao do fornecedor nos pagamentos de 12 meses)' AS DS FROM DUAL UNION ALL
    SELECT 'PESO_EXPOSICAO',     0.25, 'Peso: exposicao financeira (saldo em aberto x compras mensais, parcela vencida)' FROM DUAL UNION ALL
    SELECT 'PESO_COMPORTAMENTO', 0.20, 'Peso: comportamento da Quality com o fornecedor (atraso medio, % pago no prazo)' FROM DUAL UNION ALL
    SELECT 'PESO_CONDICOES',     0.15, 'Peso: condicoes comerciais (prazo, desconto, juros) - neutro ate a fase 2' FROM DUAL UNION ALL
    SELECT 'PESO_CADASTRO',      0.10, 'Peso: sinais cadastrais e fiscais - neutro ate a fase 2' FROM DUAL UNION ALL
    SELECT 'FAIXA_A',            800,  'Score minimo para classe A (estrategico)' FROM DUAL UNION ALL
    SELECT 'FAIXA_B',            600,  'Score minimo para classe B (importante)' FROM DUAL UNION ALL
    SELECT 'FAIXA_C',            400,  'Score minimo para classe C (regular)' FROM DUAL UNION ALL
    SELECT 'FAIXA_D',            200,  'Score minimo para classe D (atencao); abaixo, classe E' FROM DUAL UNION ALL
    SELECT 'NORM_SHARE_DEP',     0.10, 'Participacao nos pagamentos (fracao) a partir da qual a dependencia vale 1,0' FROM DUAL UNION ALL
    SELECT 'NORM_EXPO_MESES',    3,    'Saldo em aberto equivalente a N meses de compras a partir do qual a exposicao vale 1,0' FROM DUAL UNION ALL
    SELECT 'NORM_ATRASO_MEDIO',  30,   'Atraso medio (dias) a partir do qual o comportamento vale 1,0' FROM DUAL UNION ALL
    SELECT 'NORM_SALDO_MAT',     50000, 'Saldo em aberto (R$) a partir do qual a exposicao conta por inteiro (materialidade)' FROM DUAL UNION ALL
    SELECT 'NORM_QT_PAG_MIN',    5,    'Quantidade de pagamentos abaixo da qual o comportamento e puxado para o neutro (0,5)' FROM DUAL
  ) S
  ON (D.PARAM_ST_CHAVE = S.CH)
  WHEN MATCHED THEN UPDATE SET D.PARAM_ST_DESCRICAO = S.DS
  WHEN NOT MATCHED THEN INSERT (PARAM_ST_CHAVE, PARAM_RE_VALOR, PARAM_ST_DESCRICAO)
                        VALUES (S.CH, S.VL, S.DS);
  COMMIT;
END;
/

-- 4. Fotografia diaria (idempotente: DELETE + INSERT da data) --------------------
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_FORN_SNAPSHOT(pDATA IN DATE DEFAULT NULL) IS
  vDT DATE := TRUNC(NVL(pDATA, SYSDATE));
BEGIN
  DELETE FROM MEGA.CCS_TB_GFIN_FORN_SNAP WHERE SNAP_DT = vDT;

  INSERT INTO MEGA.CCS_TB_GFIN_FORN_SNAP
    (SNAP_DT, AGN_IN_CODIGO, SALDO_TOTAL, SALDO_VENCIDO, SALDO_AVENCER,
     QT_TIT_TOTAL, QT_TIT_VENCIDOS, MAIOR_ATRASO_DIAS,
     VL_D1_30, VL_D31_60, VL_D61_90, VL_D91_180, VL_D180P,
     VL_AVENCER_7, VL_AVENCER_30, VL_AVENCER_60, VL_AVENCER_90,
     QT_PRORROGADOS, SALDO_NR, VENCIDO_NR, QT_NR, CH_GRUPO)
  SELECT vDT,
         X.AGN_IN_CODIGO,
         SUM(CASE WHEN X.REC = 'S' THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND X.DV <  vDT THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND X.DV >= vDT THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' THEN 1 ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND X.DV < vDT THEN 1 ELSE 0 END),
         NVL(MAX(CASE WHEN X.REC = 'S' AND X.DV < vDT THEN vDT - X.DV END), 0),
         SUM(CASE WHEN X.REC = 'S' AND X.DV < vDT AND vDT - X.DV <= 30  THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND vDT - X.DV BETWEEN 31 AND 60      THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND vDT - X.DV BETWEEN 61 AND 90      THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND vDT - X.DV BETWEEN 91 AND 180     THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND vDT - X.DV > 180                  THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND X.DV >= vDT AND X.DV < vDT + 7    THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND X.DV >= vDT AND X.DV < vDT + 30   THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND X.DV >= vDT + 30 AND X.DV < vDT + 60 THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND X.DV >= vDT + 60 AND X.DV < vDT + 90 THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'S' AND X.PRORROG = 'S' THEN 1 ELSE 0 END),
         SUM(CASE WHEN X.REC = 'N' THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'N' AND X.DV < vDT THEN X.S ELSE 0 END),
         SUM(CASE WHEN X.REC = 'N' THEN 1 ELSE 0 END),
         -- whitelist interna do grupo (mesma lista do modulo de credito / CCS_P_BLOQUEIA_CLIENTE_RESERVA)
         CASE WHEN X.AGN_IN_CODIGO IN
                (0,1,9,10,20,30,40,90,100,200,300,400,401,402,403,404,450,460,
                 500,501,502,503,504,550,560,570,600,700,710,800,900,950,960,970,
                 999,21574,21704,21703)
              THEN 'S' ELSE 'N' END
    FROM (SELECT C.AGN_IN_CODIGO,
                 NVL(C.MOV_BO_TITRECONHECIDO, 'N') AS REC,
                 TRUNC(NVL(C.MOV_DT_PRORROGADO, C.MOV_DT_VENCTO)) AS DV,
                 C.SALDO_EM_ABERTO AS S,
                 CASE WHEN C.MOV_DT_PRORROGADO IS NOT NULL
                       AND TRUNC(C.MOV_DT_PRORROGADO) <> TRUNC(C.MOV_DT_VENCTO) THEN 'S' ELSE 'N' END AS PRORROG
            FROM MEGA.FIN_VW_CONTASPAGAR C
           WHERE C.SALDO_EM_ABERTO > 0) X
   GROUP BY X.AGN_IN_CODIGO;

  COMMIT;
END CCS_P_GFIN_FORN_SNAPSHOT;
/

-- 5. Score simplificado (fase 1) -----------------------------------------------
-- Pagamentos dos ultimos 12 meses = baixas do contas a pagar (FIN_REFERENCIAFIN
-- REF_ST_TIPO = 'BXCPA': MOV = baixa, REF_MOV = titulo). Fornecedor = agente do titulo.
CREATE OR REPLACE PROCEDURE MEGA.CCS_P_GFIN_FORN_CALC(pDATA IN DATE DEFAULT NULL) IS
  vDT    DATE := TRUNC(NVL(pDATA, SYSDATE));
  pDep NUMBER; pExp NUMBER; pCom NUMBER; pCon NUMBER; pCad NUMBER;
  fA NUMBER; fB NUMBER; fC NUMBER; fD NUMBER;
  nShare NUMBER; nMeses NUMBER; nAtraso NUMBER; nMat NUMBER; nQtMin NUMBER;
  vTotal12 NUMBER;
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

  SELECT NVL(SUM(B.MOV_RE_VALOR), 0) INTO vTotal12
    FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B
   WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO
     AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(vDT, -12) AND B.MOV_DT_DATADOCTO < vDT + 1;

  -- componentes calculados uma vez no USING; MATCHED / NOT MATCHED so copiam
  MERGE INTO MEGA.CCS_TB_GFIN_FORN_SCORE D
  USING (
    SELECT Y.*,
           -- dependencia: participacao nos pagamentos de 12 meses (nShare = 1,0)
           LEAST(1, Y.SHR / nShare) AS C_DEP,
           -- exposicao: saldo x compras mensais (60%) + parcela vencida (40%), pesada pela materialidade do saldo
           CASE WHEN Y.SALDO <= 0 THEN 0
                ELSE (0.6 * LEAST(1, Y.SALDO / GREATEST(Y.VL_PAGO / 12 * nMeses, 1))
                      + 0.4 * (Y.VENCIDO / Y.SALDO)) * LEAST(1, Y.SALDO / GREATEST(nMat, 1)) END AS C_EXP,
           -- comportamento da Quality com o fornecedor: atraso medio (60%) + fracao fora do prazo (40%),
           -- puxado para o neutro quando ha poucos pagamentos
           CASE WHEN Y.QT_PAG = 0 THEN 0.5
                ELSE (Y.QT_PAG / (Y.QT_PAG + nQtMin)) * (0.6 * LEAST(1, Y.ATRASO / nAtraso) + 0.4 * (1 - Y.PCT))
                     + (nQtMin / (Y.QT_PAG + nQtMin)) * 0.5 END AS C_COM
      FROM (
        SELECT U.AGN,
               NVL(S.SALDO_TOTAL, 0)   AS SALDO,
               NVL(S.SALDO_VENCIDO, 0) AS VENCIDO,
               NVL(P.VL, 0) AS VL_PAGO, NVL(P.QT, 0) AS QT_PAG,
               NVL(P.ATRASO, 0) AS ATRASO, NVL(P.PCT, 0) AS PCT,
               CASE WHEN vTotal12 > 0 THEN NVL(P.VL, 0) / vTotal12 ELSE 0 END AS SHR
          FROM (SELECT AGN_IN_CODIGO AS AGN FROM MEGA.CCS_TB_GFIN_FORN_SNAP WHERE SNAP_DT = vDT
                UNION
                SELECT T.AGN_IN_CODIGO
                  FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
                 WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO
                   AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
                   AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(vDT, -12) AND B.MOV_DT_DATADOCTO < vDT + 1) U,
               (SELECT AGN_IN_CODIGO, SALDO_TOTAL, SALDO_VENCIDO
                  FROM MEGA.CCS_TB_GFIN_FORN_SNAP WHERE SNAP_DT = vDT) S,
               (SELECT T.AGN_IN_CODIGO AS AGN,
                       SUM(B.MOV_RE_VALOR) AS VL, COUNT(*) AS QT,
                       AVG(GREATEST(TRUNC(B.MOV_DT_DATADOCTO) - TRUNC(NVL(T.MOV_DT_PRORROGADO, T.MOV_DT_VENCTO)), 0)) AS ATRASO,
                       SUM(CASE WHEN TRUNC(B.MOV_DT_DATADOCTO) <= TRUNC(NVL(T.MOV_DT_PRORROGADO, T.MOV_DT_VENCTO)) THEN 1 ELSE 0 END) / COUNT(*) AS PCT
                  FROM MEGA.FIN_REFERENCIAFIN R, MEGA.FIN_MOVIMENTO B, MEGA.FIN_MOVIMENTO T
                 WHERE R.REF_ST_TIPO = 'BXCPA' AND B.MOV_IN_NUMLANCTO = R.MOV_IN_NUMLANCTO
                   AND T.MOV_IN_NUMLANCTO = R.REF_MOV_IN_NUMLANCTO
                   AND B.MOV_DT_DATADOCTO >= ADD_MONTHS(vDT, -12) AND B.MOV_DT_DATADOCTO < vDT + 1
                 GROUP BY T.AGN_IN_CODIGO) P
         WHERE S.AGN_IN_CODIGO (+) = U.AGN
           AND P.AGN (+) = U.AGN) Y
  ) X
  ON (D.AGN_IN_CODIGO = X.AGN)
  WHEN MATCHED THEN UPDATE SET
    D.C_DEPENDENCIA = X.C_DEP, D.C_EXPOSICAO = X.C_EXP, D.C_COMPORTAMENTO = X.C_COM,
    D.C_CONDICOES = 0.5, D.C_CADASTRO = 0.5,
    D.VL_PAGO_12M = X.VL_PAGO, D.QT_PAG_12M = X.QT_PAG, D.ATRASO_MEDIO_12M = X.ATRASO,
    D.PCT_PRAZO_12M = X.PCT, D.SHARE_12M = X.SHR, D.DT_CALCULO = SYSDATE
  WHEN NOT MATCHED THEN INSERT
    (AGN_IN_CODIGO, C_DEPENDENCIA, C_EXPOSICAO, C_COMPORTAMENTO, C_CONDICOES, C_CADASTRO,
     VL_PAGO_12M, QT_PAG_12M, ATRASO_MEDIO_12M, PCT_PRAZO_12M, SHARE_12M, DT_CALCULO)
    VALUES
    (X.AGN, X.C_DEP, X.C_EXP, X.C_COM, 0.5, 0.5,
     X.VL_PAGO, X.QT_PAG, X.ATRASO, X.PCT, X.SHR, SYSDATE);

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

-- 6. Job diario 03:35 (apos o snapshot de credito das 03:30) -------------------
BEGIN
  BEGIN
    DBMS_SCHEDULER.DROP_JOB('MEGA.CCS_JOB_GFIN_FORN_SNAPSHOT', TRUE);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  DBMS_SCHEDULER.CREATE_JOB(
    JOB_NAME        => 'MEGA.CCS_JOB_GFIN_FORN_SNAPSHOT',
    JOB_TYPE        => 'PLSQL_BLOCK',
    JOB_ACTION      => 'BEGIN MEGA.CCS_P_GFIN_FORN_SNAPSHOT; MEGA.CCS_P_GFIN_FORN_CALC; END;',
    START_DATE      => TRUNC(SYSDATE) + 1 + 3.5833/24,
    REPEAT_INTERVAL => 'FREQ=DAILY; BYHOUR=3; BYMINUTE=35; BYSECOND=0',
    ENABLED         => TRUE,
    AUTO_DROP       => FALSE,
    COMMENTS        => 'Gestor Financeiro CCS - fotografia diaria do contas a pagar + score de fornecedor (Inteligencia de Pagamentos)'
  );
END;
/

-- 7. Modulo no catalogo (ASCII puro; a UI exibe o rotulo bonito) ---------------
BEGIN
  MERGE INTO MEGA.CCS_TB_GFIN_MODULO D
  USING (
    SELECT 'PAGAMENTOS' AS COD, 'Inteligencia de Pagamentos' AS NOME, 16 AS ORD FROM DUAL
  ) S
  ON (D.MOD_ST_CODIGO = S.COD)
  WHEN MATCHED THEN UPDATE SET D.MOD_ST_NOME = S.NOME, D.MOD_IN_ORDEM = S.ORD
  WHEN NOT MATCHED THEN INSERT (MOD_ST_CODIGO, MOD_ST_NOME, MOD_IN_ORDEM, MOD_CH_ATIVO)
                        VALUES (S.COD, S.NOME, S.ORD, 'S');
  COMMIT;
END;
/
